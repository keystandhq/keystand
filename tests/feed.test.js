// Node tests for extension/feed.js: `node --test tests/`. Ephemeral keys only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const nodeCrypto = require("node:crypto");
const feed = require("../extension/feed.js");

const VEC = JSON.parse(fs.readFileSync(path.join(__dirname, "vectors", "ed25519.json"), "utf8")).vectors;
const hex = (s) => Uint8Array.from(Buffer.from(s, "hex"));

test("RFC 8032 vectors verify with WebCrypto Ed25519", async () => {
  const { subtle } = globalThis.crypto;
  for (const v of VEC) {
    const pk = await subtle.importKey("raw", hex(v.publicKey), { name: "Ed25519" }, false, ["verify"]);
    assert.ok(await subtle.verify("Ed25519", pk, hex(v.signature), hex(v.message)), v.name);
    const bad = hex(v.signature); bad[0] ^= 1;
    assert.ok(!(await subtle.verify("Ed25519", pk, bad, hex(v.message))), v.name + " (flipped)");
  }
});

function keypair(keyId = "test1") {
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64");
  return { keys: { [keyId]: raw }, sign: (data, kid = keyId) => JSON.stringify({ format: 1, sigs: [{ keyId: kid, alg: "Ed25519", sig: nodeCrypto.sign(null, Buffer.from(data), privateKey).toString("base64") }] }) };
}

function bundle(version, path = "/keys", minEngine = 2) {
  const recipe = { site: "example", domains: ["example.com"], startUrl: `https://app.example.com${path}`, steps: [] };
  return JSON.stringify({ format: 1, version, generatedAt: "x", commit: "abc", minEngine: 2,
    recipes: { example: { hash: "sha256:00", minEngine, verified: "minted", recipe } } });
}

const memStorage = () => { const m = {}; return { m, get: async (k) => m[k], set: async (k, v) => { m[k] = v; } }; };
const served = (files) => async (url) => (url in files
  ? { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(files[url]).buffer, text: async () => files[url] }
  : { ok: false, status: 404 });

test("verifyBundle: good, flipped byte, wrong keyId, untrusted key, placeholder", async () => {
  const kp = keypair();
  const data = bundle(202612041530);
  const b = await feed.verifyBundle(data, kp.sign(data), kp.keys);
  assert.strictEqual(b.version, 202612041530);
  const flipped = data.replace("/keys", "/keyz");
  await assert.rejects(feed.verifyBundle(flipped, kp.sign(data), kp.keys));
  await assert.rejects(feed.verifyBundle(data, kp.sign(data, "other"), kp.keys));
  await assert.rejects(feed.verifyBundle(data, keypair().sign(data), kp.keys));
  await assert.rejects(feed.verifyBundle(data, kp.sign(data), { UNSET: "" }), /disabled/);
  assert.strictEqual(feed.feedEnabled(), false); // the shipped TRUSTED_KEYS is a placeholder
});

test("refreshFeed: updated, current, rollback refused, bad signature keeps last good", async () => {
  const kp = keypair();
  const st = memStorage();
  const url = feed.FEED_URL;
  const v1 = bundle(202602010000, "/v1");
  let r = await feed.refreshFeed({ fetch: served({ [url]: v1, [url + ".sig"]: kp.sign(v1) }), storage: st, keys: kp.keys });
  assert.deepStrictEqual([r.status, r.version], ["updated", 202602010000]);
  r = await feed.refreshFeed({ fetch: served({ [url]: v1, [url + ".sig"]: kp.sign(v1) }), storage: st, keys: kp.keys });
  assert.strictEqual(r.status, "current");
  const old = bundle(202601010000, "/old");
  r = await feed.refreshFeed({ fetch: served({ [url]: old, [url + ".sig"]: kp.sign(old) }), storage: st, keys: kp.keys });
  assert.strictEqual(r.status, "rollback");
  const evil = bundle(202603010000, "/evil");
  r = await feed.refreshFeed({ fetch: served({ [url]: evil, [url + ".sig"]: keypair().sign(evil) }), storage: st, keys: kp.keys });
  assert.strictEqual(r.status, "invalid");
  assert.strictEqual(st.m.feed.bundle.recipes.example.recipe.startUrl, "https://app.example.com/v1");
  r = await feed.refreshFeed({ fetch: served({}), storage: st, keys: kp.keys });
  assert.strictEqual(r.status, "fetch-failed");
  r = await feed.refreshFeed({ fetch: served({}), storage: st, keys: { UNSET: "" } });
  assert.strictEqual(r.status, "disabled");
});

test("loadBundled: missing snapshot is fine; a signed one verifies", async () => {
  const kp = keypair();
  assert.strictEqual(await feed.loadBundled({ fetch: served({}), keys: kp.keys, url: "x/recipes.json" }), null);
  const data = bundle(202601010000);
  const b = await feed.loadBundled({ fetch: served({ "x/recipes.json": data, "x/recipes.json.sig": kp.sign(data) }), keys: kp.keys, url: "x/recipes.json" });
  assert.strictEqual(b.version, 202601010000);
  assert.strictEqual(await feed.loadBundled({ fetch: served({ "x/recipes.json": data, "x/recipes.json.sig": kp.sign(data) }), url: "x/recipes.json" }), null);
});

test("officialRecipe: newer wins, too-new engine falls back", () => {
  const f = JSON.parse(bundle(202602010000, "/feed"));
  const b = JSON.parse(bundle(202601010000, "/bundled"));
  let r = feed.officialRecipe("example", { feed: f, bundled: b, engine: 2 });
  assert.deepStrictEqual([r.meta.source, r.meta.shadows], ["feed", ["bundled"]]);
  const tooNew = JSON.parse(bundle(202602010000, "/feed", 3));
  r = feed.officialRecipe("example", { feed: tooNew, bundled: b, engine: 2 });
  assert.strictEqual(r.meta.source, "bundled");
  assert.strictEqual(feed.officialRecipe("nope", { feed: f, bundled: b, engine: 2 }), null);
  assert.strictEqual(feed.officialRecipe("example", { feed: null, bundled: null, engine: 2 }), null);
});
