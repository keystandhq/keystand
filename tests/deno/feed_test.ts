// The signed feed: Ed25519 (WebCrypto) against the RFC 8032 vectors, bundle verify (signature + hashes),
// anti-rollback, and the feed's bytes and signatures against frozen fixtures (tests/fixtures/feed).
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, readJson, ROOT } from "./_helpers.ts";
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

// tests/fixtures/feed: recipes.json, recipes.drafts.json and recipes.json.sig were written by the Python bundler and
// tools/sign_bundle.py (the test seed below, not a secret) over the four recipes beside them, before the Python build
// was removed. The Deno bundler and signer must keep producing those exact bytes: the feed format never drifts.
const FEED = `${ROOT}/tests/fixtures/feed`;
const TEST_SEED = "test-k1:" + btoa("keystand-test-seed-not-a-secret!");
const TEST_PUB = { "test-k1": "ak2WEJlf6CEKEzP6Sw9ya+dgdQX0KwV2I8+DU2i1NfA=" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const dec = new TextDecoder();

function run(cmd: string, args: string[], home: string) {
  return new Deno.Command(cmd, {
    args,
    env: { PATH: Deno.env.get("PATH") ?? "", HOME: home, KEYSTAND_FEED_SIGNING_KEY: TEST_SEED },
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  }).output();
}
const signTool = (...a: string[]) => [Deno.execPath(), "run", "-A", "--quiet", `${ROOT}/tools/sign_bundle.ts`, ...a];

Deno.test("feed bytes: the Deno bundler writes the frozen Python-era bundle byte for byte (with and without drafts)", async () => {
  const { buildBundle } = await import("../../tools/feed_publish.ts");
  for (const [includeDrafts, file] of [[false, "recipes.json"], [true, "recipes.drafts.json"]] as const) {
    const b = await buildBundle({
      recipesDir: `${FEED}/recipes`,
      version: 202612080000,
      commit: COMMIT,
      includeDrafts,
    });
    assertEquals(dec.decode(b.bytes), await Deno.readTextFile(`${FEED}/${file}`), file);
  }
});

Deno.test("feed signature: tools/sign_bundle.ts signs to the frozen .sig; both verifiers accept it", async () => {
  const d = await Deno.makeTempDir();
  try {
    await Deno.copyFile(`${FEED}/recipes.json`, `${d}/recipes.json`);
    let [cmd, ...args] = signTool("sign", `${d}/recipes.json`);
    let o = await run(cmd, args, d);
    assertEquals(o.code, 0, dec.decode(o.stderr));
    assertEquals(await Deno.readTextFile(`${d}/recipes.json.sig`), await Deno.readTextFile(`${FEED}/recipes.json.sig`));
    [cmd, ...args] = signTool("pubkey");
    assertEquals(JSON.parse(dec.decode((await run(cmd, args, d)).stdout)), TEST_PUB);
    const b = await verifyBundle(
      await Deno.readFile(`${FEED}/recipes.json`),
      await Deno.readTextFile(`${FEED}/recipes.json.sig`),
      TEST_PUB,
    );
    assertEquals(Object.keys(b.recipes).sort(), ["anthropic", "cloudflare", "groq"]); // cerebras is docs-only
    const pub = `test-k1:${TEST_PUB["test-k1"]}`;
    for (const v of [signTool("verify"), ["node", `${ROOT}/tools/verify_bundle.js`]]) {
      o = await run(v[0], [...v.slice(1), `${FEED}/recipes.json`, "--pub", pub], d);
      assertEquals(o.code, 0, dec.decode(o.stderr));
    }
    [cmd, ...args] = signTool("verify", `${FEED}/recipes.json`); // not under the pinned TRUSTED_KEYS
    assertEquals((await run(cmd, args, d)).code, 1);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("feed: the bundle of the real recipes/ ships every non-docs-only recipe; signature and hashes verify", async () => {
  const { buildBundle } = await import("../../tools/feed_publish.ts");
  const b = await buildBundle({ version: 202612050000, commit: COMMIT });
  let shipped = 0;
  for await (const e of Deno.readDir(`${ROOT}/recipes`)) {
    if (e.name.endsWith(".json") && (await readJson(`${ROOT}/recipes/${e.name}`)).verified.level !== "docs-only") {
      shipped++;
    }
  }
  assertEquals(b.shipped.length, shipped);
  const k = await keypair();
  const sig = JSON.stringify({ format: 1, sigs: [{ keyId: "ts", alg: "Ed25519", sig: b64(await k.sign(b.bytes)) }] });
  const v = await verifyBundle(b.bytes, sig, { ts: b64(k.pub) }); // every recipe hash recomputed and matched
  assertEquals(Object.keys(v.recipes).length, shipped);
});
