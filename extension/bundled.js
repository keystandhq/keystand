// Keystand's official recipes, extension side: the verified snapshot shipped INSIDE this extension package
// (recipes.json + recipes.json.sig next to this file). background.js loads this with importScripts(); Node tests and
// tools/verify_bundle.js load it with require().
//
// This extension never fetches recipes, the feed or any other code or data from the network. Newer official recipes
// reach it only inside a job from the local helper (keystand / keystand-py on 127.0.0.1), which pulls and verifies the
// signed feed itself and sends the one recipe it resolved (your own > dev > official). Recipes are declarative data
// that the engine in this package interprets; nothing here runs remote code.
//
// The snapshot is checked against the same pinned keys as the helpers' feed (keep TRUSTED_KEYS in step with
// keystand-py and src/core/feed.ts): the Python helper reads this same file as its bundled fallback, so it ships signed.
// "UNSET" is a placeholder: with no real key listed the snapshot is ignored.

const TRUSTED_KEYS = { UNSET: "", "keystand-main-1": "9C0uEoevqa6dHpbR2VmkhZmt/tQYGWPX73sMlzkJ8zk=" };
const FEED_FORMAT = 1;

function activeKeys(keys) {
  return Object.fromEntries(Object.entries(keys || TRUSTED_KEYS).filter(([k, v]) => k !== "UNSET" && v));
}
const feedEnabled = (keys) => Object.keys(activeKeys(keys)).length > 0;
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// The parsed bundle if a listed signature verifies under a pinned key (WebCrypto Ed25519).
// Recipe hashes are computed by the Python side; here we only read them.
async function verifyBundle(data, sigText, keys) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const trusted = activeKeys(keys);
  if (!Object.keys(trusted).length) throw new Error("no trusted feed key configured (feed disabled)");
  let sigs;
  try { sigs = JSON.parse(sigText).sigs; } catch (_) { throw new Error("signature file is malformed"); }
  let ok = false;
  for (const s of Array.isArray(sigs) ? sigs : []) {
    if (!s || s.alg !== "Ed25519" || !trusted[s.keyId]) continue;
    try {
      const pk = await crypto.subtle.importKey("raw", fromB64(trusted[s.keyId]), { name: "Ed25519" }, false, ["verify"]);
      if (await crypto.subtle.verify("Ed25519", pk, fromB64(s.sig), bytes)) { ok = true; break; }
    } catch (_) { /* bad key or signature encoding: try the next one */ }
  }
  if (!ok) throw new Error("no valid signature from a trusted key");
  let b;
  try { b = JSON.parse(new TextDecoder().decode(bytes)); } catch (_) { throw new Error("bundle is not JSON"); }
  if (!b || b.format !== FEED_FORMAT || !Number.isInteger(b.version) || typeof b.recipes !== "object" || !b.recipes) {
    throw new Error("unknown bundle format");
  }
  for (const [site, e] of Object.entries(b.recipes)) {
    if (!e || !e.recipe || e.recipe.site !== site || typeof e.hash !== "string") throw new Error(`bad entry for ${site}`);
  }
  return b;
}

// The verified snapshot shipped inside the extension, or null if there isn't one. Only a file of this package is read
// (chrome.runtime.getURL); tests pass their own `url` and `fetch`.
async function loadBundled({ fetch: fetchFn = fetch, keys, url } = {}) {
  if (!feedEnabled(keys)) return null;
  try {
    const base = url || chrome.runtime.getURL("recipes.json");
    const [r1, r2] = await Promise.all([fetchFn(base), fetchFn(base + ".sig")]);
    if (!r1.ok || !r2.ok) return null;
    return await verifyBundle(await r1.arrayBuffer(), await r2.text(), keys);
  } catch (_) {
    return null;
  }
}

// A site's recipe from the bundled snapshot, if this engine can run it: {recipe, meta} or null.
function officialRecipe(site, { bundled, engine }) {
  const e = bundled && bundled.recipes && bundled.recipes[site];
  if (!e || (e.minEngine || 1) > engine) return null;
  return { recipe: e.recipe, meta: { source: "bundled", version: bundled.version, hash: e.hash, level: e.verified } };
}

if (typeof module !== "undefined") {
  module.exports = { TRUSTED_KEYS, activeKeys, feedEnabled, verifyBundle, loadBundled, officialRecipe };
}
