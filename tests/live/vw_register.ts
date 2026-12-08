// Register a throwaway account on a LOCAL Vaultwarden (tools/live_stores.sh only).
//
//     KG_BW_EMAIL=... KG_BW_PW=... DENO_CERT=<test CA> deno run -A tests/live/vw_register.ts https://127.0.0.1:<port>
//
// The email and password come from the environment (the script that generated them keeps them in a 0700 scratch dir)
// and are never printed. Only 127.0.0.1 / localhost servers are accepted; the throwaway test CA (DENO_CERT, the same
// one bw gets as NODE_EXTRA_CA_CERTS) is trusted for its TLS. Does the client-side Bitwarden key derivation
// (PBKDF2-SHA256 600k, HKDF-expanded stretch key, AES-256-CBC + HMAC-SHA256 type-2 EncStrings, RSA-2048 key pair) with
// WebCrypto, because the bw CLI can't register.

const ITER = 600000;
const enc = new TextEncoder();
const subtle = crypto.subtle;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const cat = (...xs: Uint8Array[]) => {
  const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of xs) out.set(x, (i += x.length) - x.length);
  return out;
};

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", k, data as BufferSource));
}

async function pbkdf2(pw: Uint8Array, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  const k = await subtle.importKey("raw", pw as BufferSource, "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: iter }, k, 256),
  );
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length = 32): Promise<Uint8Array> {
  let out: Uint8Array = new Uint8Array(0), t: Uint8Array = new Uint8Array(0);
  for (let i = 1; out.length < length; i++) {
    t = await hmac(prk, cat(t, info, new Uint8Array([i])));
    out = cat(out, t);
  }
  return out.slice(0, length);
}

/** A type-2 EncString: AES-256-CBC (PKCS#7, which WebCrypto applies) + HMAC-SHA256 over iv|ct. */
async function encString(data: Uint8Array, encKey: Uint8Array, macKey: Uint8Array): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const k = await subtle.importKey("raw", encKey as BufferSource, "AES-CBC", false, ["encrypt"]);
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-CBC", iv }, k, data as BufferSource));
  const mac = await hmac(macKey, cat(iv, ct));
  return `2.${b64(iv)}|${b64(ct)}|${b64(mac)}`;
}

async function post(url: string, body: unknown): Promise<[number, string]> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  return [r.status, await r.text()];
}

async function main() {
  const base = Deno.args[0].replace(/\/+$/, "");
  if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) {
    throw new Error("refusing: only a local Vaultwarden");
  }
  const email = Deno.env.get("KG_BW_EMAIL")!.toLowerCase(), pw = enc.encode(Deno.env.get("KG_BW_PW")!);
  const master = await pbkdf2(pw, enc.encode(email), ITER);
  const mpHash = b64(await pbkdf2(master, pw, 1));
  const encK = await hkdfExpand(master, enc.encode("enc")), macK = await hkdfExpand(master, enc.encode("mac"));
  const userKey = crypto.getRandomValues(new Uint8Array(64));
  const protectedKey = await encString(userKey, encK, macK);
  const kp = await subtle.generateKey(
    { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" },
    true,
    ["encrypt", "decrypt"],
  ) as CryptoKeyPair;
  const pubDer = new Uint8Array(await subtle.exportKey("spki", kp.publicKey));
  const privDer = new Uint8Array(await subtle.exportKey("pkcs8", kp.privateKey));
  const keys = {
    publicKey: b64(pubDer),
    encryptedPrivateKey: await encString(privDer, userKey.slice(0, 32), userKey.slice(32)),
  };
  const body = {
    email,
    name: "Keystand live test",
    masterPasswordHash: mpHash,
    masterPasswordHint: null,
    key: protectedKey,
    kdf: 0,
    kdfIterations: ITER,
    keys,
  };
  let [code] = await post(`${base}/identity/accounts/register`, body);
  if (code >= 300) { // newer flow: verification token (returned directly when mail is off), then finish
    const [c2, tok] = await post(`${base}/identity/accounts/register/send-verification-email`, {
      email,
      name: "Keystand live test",
      receiveMarketingEmails: false,
    });
    if (c2 >= 300) throw new Error(`register failed: HTTP ${code} / ${c2}`);
    [code] = await post(`${base}/identity/accounts/register/finish`, {
      email,
      emailVerificationToken: tok.startsWith('"') ? JSON.parse(tok) : tok,
      masterPasswordHash: mpHash,
      masterPasswordHint: null,
      userSymmetricKey: protectedKey,
      userAsymmetricKeys: keys,
      kdf: 0,
      kdfIterations: ITER,
    });
    if (code >= 300) throw new Error(`register/finish failed: HTTP ${code}`);
  }
  console.log("registered");
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error((e as Error).message);
    Deno.exit(1);
  }
}

export { encString, hkdfExpand, pbkdf2 };
