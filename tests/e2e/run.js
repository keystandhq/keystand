#!/usr/bin/env node
// The click lab runner (`deno task e2e`, or `npm test` here). Runs scenarios/*.lab.js once per browser:
//   chromium (Playwright's build; always, when downloaded), plus Google Chrome and Microsoft Edge when installed
//   (branded builds may refuse --load-extension; then they are reported as skipped), plus any extra Chromium
//   executables in LAB_CHROMIUM_PATHS (colon-separated: an older or newer Chromium build).
// LAB_BROWSERS=chromium,chrome picks the list explicitly. Arguments are test-file filters (e.g. `node run.js signin`).
// Exits 0 with a "skipped" line when there is no browser to run (playwright or its Chromium not installed).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const here = __dirname;
const skip = (why) => { console.log(`click lab skipped: ${why}`); process.exit(0); };

let pw;
try { pw = require("playwright"); } catch (_) { skip("playwright isn't installed (cd tests/e2e && npm run setup)"); }
try { if (!fs.existsSync(pw.chromium.executablePath())) skip("Playwright's Chromium isn't downloaded (cd tests/e2e && npx playwright install chromium)"); }
catch (_) { skip("Playwright's Chromium isn't downloaded (cd tests/e2e && npx playwright install chromium)"); }
try { spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0 || skip("openssl isn't on PATH (the lab makes a throwaway TLS certificate)"); }
catch (_) { skip("openssl isn't on PATH"); }

const installed = (name) => {
  const mac = { chrome: "/Applications/Google Chrome.app", msedge: "/Applications/Microsoft Edge.app" }[name];
  const linux = { chrome: ["/usr/bin/google-chrome", "/opt/google/chrome/chrome"], msedge: ["/usr/bin/microsoft-edge", "/opt/microsoft/msedge/msedge"] }[name];
  const win = { chrome: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", msedge: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" }[name];
  return [mac, ...linux, win].some((p) => p && fs.existsSync(p));
};
let browsers = process.env.LAB_BROWSERS ? process.env.LAB_BROWSERS.split(",").map((s) => s.trim()).filter(Boolean)
  : ["chromium", ...["chrome", "msedge"].filter(installed)];
for (const p of (process.env.LAB_CHROMIUM_PATHS || "").split(":").filter(Boolean)) browsers.push(`path:${p}`);

const filters = process.argv.slice(2);
const files = fs.readdirSync(path.join(here, "scenarios")).filter((f) => f.endsWith(".lab.js"))
  .filter((f) => !filters.length || filters.some((x) => f.includes(x))).map((f) => path.join("scenarios", f));
if (!files.length) skip(`no scenario matches ${filters.join(" ")}`);

// Can this browser load the unpacked extension at all? (Branded Chrome/Edge may not.)
async function probe(name) {
  const { Lab } = require("./lib/lab.js");
  try { const lab = await Lab.start({ browser: name }); const v = lab.browserVersion; await lab.stop(); return { ok: true, version: v }; }
  catch (e) { return { ok: false, why: String(e && e.message || e).split("\n")[0] }; }
}

(async () => {
  const summary = [];
  let failed = false;
  for (const b of browsers) {
    const p = await probe(b);
    if (!p.ok) { summary.push(`${b}: skipped (${p.why})`); continue; }
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=spec", ...files], {
      cwd: here, stdio: "inherit", env: { ...process.env, LAB_BROWSER: b },
    });
    const s = Math.round((Date.now() - t0) / 1000);
    summary.push(`${b} ${p.version}: ${r.status === 0 ? "pass" : "FAIL"} (${s} s)`);
    if (r.status !== 0) failed = true;
  }
  console.log("\nclick lab:\n  " + summary.join("\n  "));
  process.exit(failed ? 1 : 0);
})();
