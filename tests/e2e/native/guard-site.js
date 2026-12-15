// A tiny keys dashboard for the native-prompt guard tests (native/guard.test.js), on https://dlg.keylab.test/m/<mode>/keys.
// "Prepare" brings up the native thing named by <mode>, then shows "Create key"; the create click mints a fake key
// (lab_ + 40 base62, made at run time) shown in a dialog with "Done". mode:
//   plain      nothing native (control)
//   alert      alert() on Prepare: the run should get past it
//   confirm    confirm() on Prepare: Cancelled, Prepare stops, the run stops (native-prompt, confirm)
//   prompt     prompt() on Prepare: same, prompt
//   hang       Prepare blocks the page's thread for 60 s: the watchdog stops the run (unresponsive)
//   loadalert  alert() as the page loads: answered by the guard, or Chrome closes it on the escape
//   copy       engine 10 (Comet's shape): the account's one existing key (kslab_ + 40 base62, made at run time) sits in
//              an input; "Copy" calls prompt("Copy to clipboard: Ctrl+C, Enter", key), the copy-to-clipboard fallback
//   copyframe  the same Copy, but the prompt comes from a frame on prompt.otherlab.test (not the recipe's domains)
"use strict";
const { fakeKey } = require("../lib/fixtures/keylab.js");

function guardSite() {
  const state = { mints: 0, keys: [], existing: "kslab_" + fakeKey().slice(4) };
  const page = (mode) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>keys</title></head><body>
<h1>API keys</h1>
<button id="prep" data-lab="prep">Prepare</button>
<button id="mint" data-lab="mint" style="display:none">Create key</button>
<div id="out"></div>
${mode === "copy" || mode === "copyframe" ? `<p>Your current API key</p><input id="key" type="text" readonly value="${state.existing}">
<button id="copy">Copy</button>${mode === "copyframe" ? `<iframe id="fr" src="https://prompt.otherlab.test/frame"></iframe>` : ""}` : ""}
<script>
const mode = ${JSON.stringify(mode)};
const cp = document.getElementById("copy");
if (cp) cp.addEventListener("click", () => {
  if (mode === "copy") {
    const r = prompt("Copy to clipboard: Ctrl+C, Enter", document.getElementById("key").value);
    document.body.dataset.prompt = String(r);
  } else { // the frame (another site) opens the prompt while this click is still running
    document.getElementById("fr").contentWindow.postMessage("copy", "*");
    const t = Date.now(); while (Date.now() - t < 1500) {}
  }
});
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
  // prompt.otherlab.test/frame: a frame from another site that answers "copy" with a prompt carrying the key
  const frameHandler = async (req) => req.url.pathname === "/frame" ? `<!doctype html><html><body><script>
addEventListener("message", () => { prompt("Copy to clipboard: Ctrl+C, Enter", ${JSON.stringify(state.existing)}); });
</script></body></html>` : null;
  return { state, handler, frameHandler };
}

// The v1 recipe for one mode. copy*: the engine-10 Comet shape (capture: false drops capturePrompt).
function guardRecipe(mode, o = {}) {
  if (mode === "copy" || mode === "copyframe") {
    return {
      site: "dlglab", domains: ["keylab.test"], envVar: "DLGLAB_API_KEY",
      startUrl: `https://dlg.keylab.test/m/${mode}/keys`, keysPage: `https://dlg.keylab.test/m/${mode}/keys`,
      loginPatterns: ["/login"],
      steps: [
        { action: "click", selector: null, text: "Copy", mints: true, ...(o.capture === false ? {} : { capturePrompt: true }) },
        { action: "readKey", prefix: null, selector: null, existing: true },
      ],
    };
  }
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
