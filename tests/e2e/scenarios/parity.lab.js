// Parity: the Keystand extension and the Playwright runner (src/playwright/) must do the same thing on the same page.
// Each scenario builds one fixture dashboard, runs a get through the extension (the helper's way), resets the world, and
// runs the same recipe (v2) through the Playwright runner in the same browser. Both must make exactly one key, read the
// key the site made, and pin exactly one new row that shows it. A rule one engine has and the other lacks fails here.
// The runner is TypeScript for Deno: it is bundled with `deno bundle` first (skips when deno is missing).
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { labSuite } = require("../lib/suite.js");
const { POLICY, world, HOST } = require("../lib/scenario.js");

const root = path.resolve(__dirname, "../../..");
let rt = null;
function runner() {
  if (rt) return rt;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keystand-parity-"));
  const entry = path.join(dir, "entry.ts");
  const out = path.join(dir, "runner.mjs");
  fs.writeFileSync(entry, ["run", "plan", "rows"].map((f) => `export * from ${JSON.stringify(path.join(root, "src/playwright", f + ".ts"))};`).join("\n"));
  const r = spawnSync("deno", ["bundle", "--quiet", "-o", out, entry], { encoding: "utf8" });
  if (r.error || r.status !== 0) return (rt = { skip: `deno bundle unavailable: ${String(r.error || r.stderr).split("\n")[0]}` });
  return (rt = { mod: import(pathToFileURL(out).href), engine: fs.readFileSync(path.join(root, "extension/engine.js"), "utf8") });
}

const signedIn = (lab) => lab.cookie(HOST, "lab_session", "lab");

// One scenario: both engines on the same dashboard config.
async function both(lab, t, cfg) {
  const R = runner();
  if (R.skip) return t.skip(R.skip);
  const { runPlan, planRecipe } = await R.mod;

  // 1. the extension
  let w = world(lab, { keylab: cfg });
  await signedIn(lab);
  const ext = await lab.job("get", { recipe: w.site.recipe(), label: "lab-agent-1", policy: POLICY.signIn }, { site: "keylab", timeout: 90000 });
  assert.ok(!ext.error, `extension get failed: ${ext.error}`);
  const extMade = w.site.state.keys[w.site.state.keys.length - 1];
  assert.equal(w.site.state.minted, 1, "extension: exactly one key minted");
  assert.equal(ext.key, extMade.key, "extension: read the key the site made");
  assert.equal((ext.newRows || []).length, 1, "extension: one new row");

  // 2. the Playwright runner, a fresh world
  w = world(lab, { keylab: cfg });
  await signedIn(lab);
  const page = await lab.ctx.newPage();
  let res;
  try {
    res = await runPlan(page, planRecipe(w.site.recipeV2()), { mode: "mint", label: "lab-agent-1", approveMint: async () => true, engineSource: R.engine, stepTimeoutMs: 8000 });
  } finally { await page.close().catch(() => {}); }
  const made = w.site.state.keys[w.site.state.keys.length - 1];
  assert.equal(res.status, "minted", `playwright: ${res.status} ${res.error || ""}`);
  assert.equal(w.site.state.minted, 1, "playwright: exactly one key minted");
  assert.equal(res.takeKey(), made.key, "playwright: read the key the site made");
  assert.equal(res.pin && res.pin.sawBefore, true, "playwright: a before picture of the same list");
  assert.equal(((res.pin && res.pin.newRows) || []).length, 1, "playwright: one new row");

  // 3. each engine's pinned row shows the key its own world made (the keys differ between the two worlds)
  const tailOf = (r) => (r.display || "").replace(/^.*[•…*]/, "");
  assert.ok(extMade.key.endsWith(tailOf(ext.newRows[0])), "extension: the pinned row shows its key");
  assert.ok(made.key.endsWith(tailOf(res.pin.newRows[0])), "playwright: the pinned row shows its key");
}

labSuite("extension and Playwright runner agree on the same dashboard (2026-12-16)", (test) => {
  test("plain dashboard", (lab, t) => both(lab, t, {}));
  test("a list that draws 1.5 s late, ticking times, no row ids", (lab, t) =>
    both(lab, t, { seedRows: [{ name: "production-backend" }, { name: "ci" }], dash: { lazyRows: 1500, relTime: true, noRowIds: true } }));
  test("first-click mint, key masked until Show key, rows show the last 4", (lab, t) =>
    both(lab, t, { seedRows: [{ name: "Secret key" }], dash: { firstClickMint: true, reveal: "show", rowDisplay: "last4", relTime: true, noRowIds: true } }));
  test("a cookie banner over the page", (lab, t) => both(lab, t, { dash: { cookieBanner: true } }));
  test("a promo modal that opens late", (lab, t) => both(lab, t, { dash: { promo: true, promoDelay: 600 } }));
});
