// The signed feed: Ed25519 (WebCrypto) against the RFC 8032 vectors, bundle verify (signature + hashes),
// anti-rollback, and a cross-check with the Python build (Python bundles and signs, TS verifies; and back).
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, PY_SCRIPT, readJson, ROOT, tempHome } from "./_helpers.ts";
import {
  ed25519Verify,
  FeedError,
  recipeMinEngine,
  stripFreeText,
  verifyBundle,
  versionOk,
} from "../../src/core/feed.ts";
import { recipeHash } from "../../src/core/pyjson.ts";

allowTestRoots();
const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const L = 2n ** 252n + 27742317777372353535851937790883648493n;

Deno.test("RFC 8032 7.1 vectors verify with WebCrypto; a flipped bit, S+L and wrong lengths don't", async () => {
  const { vectors } = await readJson(`${ROOT}/tests/vectors/ed25519.json`);
  assertEquals(vectors.length, 3);
  for (const v of vectors) {
    const pub = hex(v.publicKey), msg = hex(v.message), sig = hex(v.signature);
    assert(await ed25519Verify(pub, msg, sig), v.name);
    const bad = sig.slice();
    bad[5] ^= 1;
    assert(!(await ed25519Verify(pub, msg, bad)), v.name + " flipped");
    // malleability: same R, S + L (non-canonical) must be refused
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(sig[32 + i]);
    s += L;
    const mal = sig.slice();
    for (let i = 0; i < 32; i++) {
      mal[32 + i] = Number(s & 255n);
      s >>= 8n;
    }
    assert(!(await ed25519Verify(pub, msg, mal)), v.name + " S+L");
    assert(!(await ed25519Verify(pub.slice(0, 31), msg, sig)), "short key");
    assert(!(await ed25519Verify(pub, msg, sig.slice(0, 63))), "short sig");
  }
});

async function keypair() {
  const k = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const sign = async (d: Uint8Array) =>
    new Uint8Array(await crypto.subtle.sign("Ed25519", k.privateKey, d as BufferSource));
  return { pub, sign };
}

async function bundle(version = 202612050000) {
  const r = stripFreeText(await readJson(`${ROOT}/recipes/groq.json`)) as Record<string, any>;
  const b = {
    format: 1,
    version,
    generatedAt: "x",
    commit: "c",
    minEngine: 2,
    recipes: { groq: { hash: await recipeHash(r), minEngine: recipeMinEngine(r), verified: "lifecycle", recipe: r } },
  };
  return new TextEncoder().encode(JSON.stringify(b));
}

Deno.test("verifyBundle: good signature passes; wrong key, tampered bytes, bad hash, bad format, placeholder keys fail", async () => {
  const k = await keypair(), other = await keypair();
  const data = await bundle();
  const sig = JSON.stringify({ format: 1, sigs: [{ keyId: "k1", alg: "Ed25519", sig: b64(await k.sign(data)) }] });
  const trusted = { k1: b64(k.pub) };
  assertEquals((await verifyBundle(data, sig, trusted)).version, 202612050000);
  // any one listed signature under a pinned key is enough
  const two = JSON.stringify({
    sigs: [{ keyId: "kx", alg: "Ed25519", sig: "AAAA" }, { keyId: "k1", alg: "Ed25519", sig: b64(await k.sign(data)) }],
  });
  assertEquals((await verifyBundle(data, two, trusted)).format, 1);
  await assertRejects(() => verifyBundle(data, sig, { k1: b64(other.pub) }), "no valid signature");
  await assertRejects(() => verifyBundle(data, sig, { UNSET: "" }), "feed disabled");
  await assertRejects(() => verifyBundle(data, sig), "no valid signature"); // shipped TRUSTED_KEYS pins keystand-main-1, not local test keys
  await assertRejects(() => verifyBundle(data, "{", trusted), "malformed");
  const t = data.slice();
  t[t.length - 2] ^= 1;
  await assertRejects(() => verifyBundle(t, sig, trusted), "no valid signature");
  const forged = JSON.parse(new TextDecoder().decode(data));
  forged.recipes.groq.recipe.startUrl = "https://console.groq.com/evil";
  const fb = new TextEncoder().encode(JSON.stringify(forged));
  await assertRejects(
    () => verifyBundle(fb, JSON.stringify({ sigs: [{ keyId: "k1", alg: "Ed25519", sig: "" }] }), trusted),
    "no valid signature",
  );
  const fsig = async (x: Uint8Array) =>
    JSON.stringify({ sigs: [{ keyId: "k1", alg: "Ed25519", sig: b64(await k.sign(x)) }] });
  await assertRejects(async () => verifyBundle(fb, await fsig(fb), trusted), "hash mismatch for groq");
  const fmt = new TextEncoder().encode(JSON.stringify({ format: 2, version: 1, recipes: {} }));
  await assertRejects(async () => verifyBundle(fmt, await fsig(fmt), trusted), "unknown bundle format");
  const site = new TextEncoder().encode(
    JSON.stringify({ format: 1, version: 1, recipes: { x: { recipe: { site: "y" } } } }),
  );
  await assertRejects(async () => verifyBundle(site, await fsig(site), trusted), "bad entry for x");
  assert((await assertRejects(() => verifyBundle(data, sig, { k1: "not base64!" }), "no valid signature"), true));
  assert(FeedError.prototype instanceof Error);
});

Deno.test("anti-rollback", () => {
  assert(versionOk(202612050000, null));
  assert(versionOk(202612050000, 202612050000));
  assert(!versionOk(202612040000, 202612050000));
});

async function sh(cmd: string[], env: Record<string, string>, cwd = ROOT) {
  const o = await new Deno.Command(cmd[0], { args: cmd.slice(1), env, cwd, stdout: "piped", stderr: "piped" }).output();
  return { code: o.code, out: new TextDecoder().decode(o.stdout), err: new TextDecoder().decode(o.stderr) };
}

Deno.test("cross-check: Python bundles + signs, TS verifies; TS signs, Python verifies (pure and cryptography)", async () => {
  const home = await tempHome(), d = await Deno.makeTempDir();
  const env = { HOME: home, PATH: Deno.env.get("PATH") ?? "" };
  let r = await sh(["python3", PY_SCRIPT, "recipe", "bundle", "--out", d, "--version", "202612050000"], env);
  assertEquals(r.code, 0, r.err);
  const seed = crypto.getRandomValues(new Uint8Array(32));
  r = await sh(["python3", `${ROOT}/tools/sign_bundle.py`, "sign", `${d}/recipes.json`], {
    ...env,
    KEYRACK_FEED_SIGNING_KEY: `ci:${b64(seed)}`,
  });
  if (r.code !== 0 && r.err.includes("cryptography")) return; // the cross-check needs pyca/cryptography
  assertEquals(r.code, 0, r.err);
  const pub = JSON.parse(
    (await sh(["python3", `${ROOT}/tools/sign_bundle.py`, "pubkey"], {
      ...env,
      KEYRACK_FEED_SIGNING_KEY: `ci:${b64(seed)}`,
    })).out,
  ).ci;
  const data = await Deno.readFile(`${d}/recipes.json`);
  const b = await verifyBundle(data, await Deno.readTextFile(`${d}/recipes.json.sig`), { ci: pub });
  assertEquals(b.version, 202612050000);
  let shipped = 0;
  for await (const e of Deno.readDir(`${ROOT}/recipes`)) {
    if (e.name.endsWith(".json") && (await readJson(`${ROOT}/recipes/${e.name}`)).verified.level !== "docs-only") {
      shipped++;
    }
  }
  assertEquals(Object.keys(b.recipes).length, shipped); // every recipe hash recomputed in TS matched Python's
  // and back: TS signs, both Python verifiers accept
  const k = await keypair();
  await Deno.writeTextFile(
    `${d}/recipes.json.sig`,
    JSON.stringify({ format: 1, sigs: [{ keyId: "ts", alg: "Ed25519", sig: b64(await k.sign(data)) }] }),
  );
  for (const extra of [[], ["--pure"]]) {
    r = await sh([
      "python3",
      `${ROOT}/tools/sign_bundle.py`,
      "verify",
      `${d}/recipes.json`,
      "--pub",
      `ts:${b64(k.pub)}`,
      ...extra,
    ], env);
    assertEquals(r.code, 0, r.err + r.out);
  }
});
