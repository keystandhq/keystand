// Node tests for extension/bundled.js (the verified snapshot shipped in the extension): `node --test tests/`.
// Ephemeral keys only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const nodeCrypto = require("node:crypto");
const feed = require("../extension/bundled.js");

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
  assert.strictEqual(feed.feedEnabled(), true); // shipped TRUSTED_KEYS pins keystand-main-1
});

test("loadBundled: missing snapshot is fine; a signed one verifies", async () => {
  const kp = keypair();
  assert.strictEqual(await feed.loadBundled({ fetch: served({}), keys: kp.keys, url: "x/recipes.json" }), null);
  const data = bundle(202601010000);
  const b = await feed.loadBundled({ fetch: served({ "x/recipes.json": data, "x/recipes.json.sig": kp.sign(data) }), keys: kp.keys, url: "x/recipes.json" });
  assert.strictEqual(b.version, 202601010000);
  assert.strictEqual(await feed.loadBundled({ fetch: served({ "x/recipes.json": data, "x/recipes.json.sig": kp.sign(data) }), url: "x/recipes.json" }), null);
});

test("officialRecipe: the bundled copy only, and only when this engine can run it", () => {
  const b = JSON.parse(bundle(202601010000, "/bundled"));
  let r = feed.officialRecipe("example", { bundled: b, engine: 2 });
  assert.deepStrictEqual([r.meta.source, r.recipe.startUrl], ["bundled", "https://app.example.com/bundled"]);
  const tooNew = JSON.parse(bundle(202602010000, "/bundled", 3));
  assert.strictEqual(feed.officialRecipe("example", { bundled: tooNew, engine: 2 }), null);
  assert.strictEqual(feed.officialRecipe("nope", { bundled: b, engine: 2 }), null);
  assert.strictEqual(feed.officialRecipe("example", { bundled: null, engine: 2 }), null);
});

// Chrome Web Store "remote code" rule: the extension never fetches recipes or the feed itself; the helper does and
// sends the resolved recipe inside a job. Nothing in the package names the feed URL or fetches off 127.0.0.1.
test("the extension never fetches the feed: no feed URL, no refresh, no github.io host", () => {
  const dir = path.join(__dirname, "..", "extension");
  assert.strictEqual(feed.refreshFeed, undefined);
  assert.strictEqual(feed.FEED_URL, undefined);
  for (const f of fs.readdirSync(dir).filter((x) => /\.(js|json|html)$/.test(x))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    assert.ok(!/github\.io|keystand-recipes/.test(src), `${f} names the feed host`);
    assert.ok(!/refreshFeed|FEED_URL/.test(src), `${f} refreshes the feed`);
  }
  const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  assert.ok(!JSON.stringify(m).includes("github.io"), "no feed host in the manifest");
  assert.strictEqual(m.content_scripts, undefined, "no always-on content scripts");
});
