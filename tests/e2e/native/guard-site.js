// A tiny keys dashboard for the native-prompt guard tests (native/guard.test.js), on https://dlg.keylab.test/m/<mode>/keys.
// "Prepare" brings up the native thing named by <mode>, then shows "Create key"; the create click mints a fake key
// (lab_ + 40 base62, made at run time) shown in a dialog with "Done". mode:
//   plain      nothing native (control)
//   alert      alert() on Prepare: the run should get past it
//   confirm    confirm() on Prepare: Cancelled, Prepare stops, the run stops (native-prompt, confirm)
//   prompt     prompt() on Prepare: same, prompt
//   hang       Prepare blocks the page's thread for 60 s: the watchdog stops the run (unresponsive)
//   loadalert  alert() as the page loads: answered by the guard, or Chrome closes it on the escape
"use strict";
const { fakeKey } = require("../lib/fixtures/keylab.js");

function guardSite() {
  const state = { mints: 0, keys: [] };
  const page = (mode) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>keys</title></head><body>
<h1>API keys</h1>
<button id="prep" data-lab="prep">Prepare</button>
<button id="mint" data-lab="mint" style="display:none">Create key</button>
<div id="out"></div>
<script>
const mode = ${JSON.stringify(mode)};
document.getElementById("prep").addEventListener("click", () => {
  if (mode === "alert") alert("Heads up from the lab");
  if (mode === "confirm" && !confirm("Really prepare a key?")) { document.body.dataset.cancelled = "1"; return; }
  if (mode === "prompt" && prompt("Name it", "x") === null) { document.body.dataset.cancelled = "1"; return; }
  if (mode === "hang") { const t = Date.now(); while (Date.now() - t < 60000) {} }
  document.getElementById("mint").style.display = "";
});
document.getElementById("mint").addEventListener("click", async () => {
  const r = await fetch("/mint", { method: "POST" });
  const k = await r.text();
  const d = document.createElement("div"); d.setAttribute("role", "dialog");
  const c = document.createElement("code"); c.textContent = k;
  const b = document.createElement("button"); b.textContent = "Done"; b.onclick = () => d.remove();
  d.append(c, b); document.getElementById("out").append(d);
});
if (mode === "loadalert") alert("Welcome from the lab");
</script></body></html>`;
  const handler = async (req) => {
    const m = req.url.pathname.match(/^\/m\/([a-z]+)\/keys$/);
    if (m) return page(m[1]);
    if (req.url.pathname === "/mint" && req.method === "POST") {
      state.mints++;
      const k = fakeKey();
      state.keys.push(k);
      return { headers: { "content-type": "text/plain" }, body: k };
    }
    return null;
  };
  return { state, handler };
}

// The v1 recipe for one mode.
function guardRecipe(mode) {
  return {
    site: "dlglab", domains: ["keylab.test"], envVar: "DLGLAB_API_KEY",
    startUrl: `https://dlg.keylab.test/m/${mode}/keys`, keysPage: `https://dlg.keylab.test/m/${mode}/keys`,
    loginPatterns: ["/login"],
    steps: [
      { action: "click", selector: null, text: "Prepare" },
      { action: "click", selector: null, text: "Create key", mints: true },
      { action: "readKey", prefix: "lab_", selector: null },
      { action: "click", selector: null, text: "Done" },
    ],
  };
}

module.exports = { guardSite, guardRecipe };
