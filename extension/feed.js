// Keystand recipe feed, extension side. background.js loads this with importScripts();
// Node tests load it with require(). It mirrors the helper (keystand-py): same URL, same
// pinned keys, same checks. Recipes are data only; nothing here runs remote code.

const FEED_URL = "https://indraneelk.github.io/keystand-recipes/v1/recipes.json";
// Public keys allowed to sign the feed: {keyId: base64 raw Ed25519 public key}. Keep in step
// with TRUSTED_KEYS in the keystand-py script. "UNSET" is a placeholder: with no real key listed the
// feed is disabled and only your own (and the helper's) recipes are used. keystand-main-1 comes
// from tools/feed_publish.ts --keygen (its seed lives in ~/.keystand/, never committed).
const TRUSTED_KEYS = { UNSET: "", "keystand-main-1": "9C0uEoevqa6dHpbR2VmkhZmt/tQYGWPX73sMlzkJ8zk=" };
const FEED_FORMAT = 1;

function activeKeys(keys) {
  return Object.fromEntries(Object.entries(keys || TRUSTED_KEYS).filter(([k, v]) => k !== "UNSET" && v));
}
const feedEnabled = (keys) => Object.keys(activeKeys(keys)).length > 0;
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const versionOk = (v, last) => last == null || Number(v) >= Number(last); // anti-rollback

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

// Fetch -> verify -> anti-rollback -> store. storage: {get(k), set(k, v)} (async). Never throws.
async function refreshFeed({ fetch: fetchFn = fetch, storage, keys, url = FEED_URL } = {}) {
  if (!feedEnabled(keys)) return { ok: false, status: "disabled" };
  let data, sig;
  try {
    const [r1, r2] = await Promise.all([fetchFn(url, { cache: "no-cache" }), fetchFn(url + ".sig", { cache: "no-cache" })]);
    if (!r1.ok || !r2.ok) return { ok: false, status: "fetch-failed", error: `HTTP ${r1.ok ? r2.status : r1.status}` };
    [data, sig] = [await r1.arrayBuffer(), await r2.text()];
  } catch (e) {
    return { ok: false, status: "fetch-failed", error: String((e && e.name) || e) };
  }
  let b;
  try { b = await verifyBundle(data, sig, keys); } catch (e) { return { ok: false, status: "invalid", error: e.message }; }
  const last = await storage.get("feedLastVersion");
  if (!versionOk(b.version, last)) return { ok: false, status: "rollback", error: `feed version ${b.version} is older than ${last}` };
  await storage.set("feed", { bundle: b, fetchedAt: new Date().toISOString() });
  await storage.set("feedLastVersion", b.version);
  return { ok: true, status: last === b.version ? "current" : "updated", version: b.version, previous: last ?? null };
}

// The verified snapshot shipped inside the extension (recipes.json + .sig), or null if there isn't one.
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

// Newest compatible official copy of a site's recipe: {recipe, meta} or null.
function officialRecipe(site, { feed, bundled, engine }) {
  const cands = [["feed", feed], ["bundled", bundled]]
    .filter(([, b]) => b && b.recipes && b.recipes[site] && (b.recipes[site].minEngine || 1) <= engine)
    .sort((x, y) => y[1].version - x[1].version);
  if (!cands.length) return null;
  const [source, b] = cands[0];
  const e = b.recipes[site];
  return { recipe: e.recipe, meta: { source, version: b.version, hash: e.hash, level: e.verified, shadows: cands.slice(1).map((c) => c[0]) } };
}

if (typeof module !== "undefined") {
  module.exports = { FEED_URL, TRUSTED_KEYS, activeKeys, feedEnabled, versionOk, verifyBundle, refreshFeed, loadBundled, officialRecipe };
}
