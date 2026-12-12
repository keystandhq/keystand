#!/usr/bin/env node
// The native-prompt matrix (docs/native-prompts.md): for every page in pages.js, in a headless Chromium with the
// extension loaded and NO automation attached to the page, bring the prompt up and measure, from the extension's side
// only (chrome.* and its own chrome.debugger):
//   alive     can the extension still run a script in that tab (chrome.scripting, 2.5 s bound)?
//   otherTab / otherWin   ... in another tab of the same window, and in a tab of another window?
//   events    what chrome.debugger delivered (guard mode: attached before, the GUARD domains enabled)
//   under     with the prompt up, do a scripted and a trusted (CDP) click still reach the page's #probe?
//   escape    for a frozen tab: late attach + Page.enable, a blind handleJavaScriptDialog, a tab switch, a navigation
//   cs        a chrome.contentSettings rule set before the trigger (per-site, cleared after)
// At most 3 pages at once (the home tab, one tab in a second unfocused window, the case's tab); cases run one by one.
// Usage: node native/matrix.js [--json out.json] [case ...]
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { NativeBrowser } = require("./browser.js");
const { CASES } = require("./pages.js");

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : null; };
const jsonOut = opt("--json");
const only = argv;
const BASE = "https://native.keylab.test";

// contentSettings that can pre-answer a case (mode "cs"): [type, setting]
const CS = {
  geolocation: ["location", "block"], notifications: ["notifications", "block"], camera: ["camera", "block"],
  microphone: ["microphone", "block"], "clipboard-read": ["clipboard", "block"], "multi-download": ["automaticDownloads", "block"],
  "popup-blocked": ["popups", "allow"], fullscreen: ["fullscreen", "block"], "pointer-lock": ["mouselock", "block"],
  "external-protocol": ["javascript", "allow"], // no contentSettings type for external protocols: a control row
};
const GUARD = [
  ["Page.enable", {}], ["Page.setInterceptFileChooserDialog", { enabled: true }],
  ["Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] }],
  ["DeviceAccess.enable", {}], ["FedCm.enable", { disableRejectionDelay: true }], ["Security.enable", {}],
];

let nb = null;
async function cleanup(code) {
  const leaks = nb ? await nb.stop().catch((e) => [{ pid: 0, cmd: "stop failed: " + e.message }]) : [];
  nb = null;
  if (leaks.length) {
    console.error("LEAK: processes of this run were still alive after stop (killed now):");
    for (const p of leaks) console.error(`  ${p.pid} ${p.cmd}`);
    process.exit(3);
  }
  console.log("leak check: clean (no process names this run's profile folder)");
  process.exit(code);
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => cleanup(130));

async function main() {
  nb = await NativeBrowser.start();
  await nb.sw(fs.readFileSync(path.join(__dirname, "sw-probe.js"), "utf8"));
  const out = { version: nb.version, headless: true, at: new Date().toISOString(), caps: null, cases: {} };
  const N = (f, ...a) => nb.fn(f, ...a);
  const home = await N(async () => (await chrome.tabs.query({}))[0].id);

  // ---- what chrome.debugger lets an extension send to a tab target ----
  out.caps = await N(async (base, home) => {
    await chrome.tabs.update(home, { url: base + "/c/other" });
    await __nl.sleep(1200);
    const r = await __nl.attach(home, [
      ["Browser.getVersion"], ["Browser.setDownloadBehavior", { behavior: "deny" }], ["Browser.grantPermissions", { permissions: ["geolocation"] }],
      ["Browser.setPermission", { permission: { name: "geolocation" }, setting: "denied" }], ["Page.setDownloadBehavior", { behavior: "deny" }],
      ["Page.setInterceptFileChooserDialog", { enabled: true }], ["Fetch.enable", { handleAuthRequests: true }], ["Fetch.disable"],
      ["Security.enable"], ["Security.setIgnoreCertificateErrors", { ignore: false }], ["DeviceAccess.enable"], ["FedCm.enable"],
      ["WebAuthn.enable", { enableUI: false }], ["WebAuthn.disable"], ["Target.getTargets"], ["Target.setDiscoverTargets", { discover: false }],
      ["Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }], ["Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false }],
      ["Emulation.setGeolocationOverride", {}], ["Emulation.clearGeolocationOverride"], ["Input.dispatchKeyEvent", { type: "keyUp", key: "Shift" }],
      ["Storage.getCookies"], ["SystemInfo.getInfo"], ["Page.getNavigationHistory"], ["Browser.getWindowForTarget"],
      ["Page.navigate", { url: base + "/c/other" }],
    ]);
    await __nl.detach(home);
    return r;
  }, BASE, home);
  console.log("caps", JSON.stringify(out.caps));

  for (const [id, , o] of CASES) {
    if (only.length && !only.includes(id)) continue;
    if (o.skip) { out.cases[id] = { skip: o.skip }; console.log(id, "SKIP", o.skip); continue; }
    const res = {};
    for (const mode of ["bare", "guard", ...(CS[id] ? ["cs"] : [])]) {
      res[mode] = await N(runCase, BASE, home, id, o, mode, CS[id] || null, GUARD).catch((e) => ({ error: String(e.message || e) }));
      if (res[mode] && res[mode].__timeout) res[mode] = { error: "service worker didn't answer in 120 s" };
      // A stuck case must not poison the next: everything but the home tab goes.
      await N(async (home) => { await __nl.closeAllBut([home]); await chrome.tabs.update(home, { url: "about:blank" }).catch(() => {}); }, home);
    }
    out.cases[id] = res;
    console.log(id, JSON.stringify(res));
  }
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2));
}

// Runs in the service worker. One case, one mode.
async function runCase(base, home, id, o, mode, cs, guard) {
  const r = { mode };
  await chrome.tabs.update(home, { url: base + "/c/other" });
  const other = home;
  const otherWin = id === "popup-blocked" ? null : await __nl.open(base + "/c/other", { window: true });
  if (mode === "cs") r.cs = await __nl.cs(cs[0], cs[1]);
  const tab = await __nl.open(`${base}/c/${id}`);
  const t0 = Date.now();
  if (mode === "guard") r.attach = await __nl.attach(tab, guard);
  if (o.gesture) { // a gesture case needs a trusted click (bare mode: attach for it, detach right after)
    if (mode !== "guard") await __nl.attach(tab, []);
    r.trigger = await __nl.trustedClick(tab, "#go");
    if (mode !== "guard") r.detachAfterTrigger = await __nl.detach(tab);
  } else r.trigger = await __nl.scriptClick(tab, "#go");
  await __nl.sleep(1500);
  if (o.after === "navigate") { r.navigate = await __nl.navigate(tab, base + "/c/other"); await __nl.sleep(1500); }
  if (o.after === "close") { r.closeByTabs = await __nl.close(tab); await __nl.sleep(500); }
  r.alive = await __nl.alive(tab);
  r.otherTab = await __nl.alive(other);
  if (otherWin) r.otherWin = await __nl.alive(otherWin);
  r.tab = await __nl.url(tab);
  r.state = r.alive === "ok" ? await __nl.state(tab) : null;
  if (r.alive === "ok" && r.tab && r.tab.url && r.tab.url.includes("/c/")) { // underneath: is the page still drivable?
    r.underScript = await __nl.scriptClick(tab, "#probe");
    await __nl.sleep(300);
    if (mode !== "guard") await __nl.attach(tab, []);
    r.underTrusted = await __nl.trustedClick(tab, "#probe");
    await __nl.sleep(300);
    r.probe = (await __nl.state(tab)).probe;
    if (mode !== "guard") await __nl.detach(tab);
  }
  r.events = __nl.events(tab, t0);
  if (mode === "bare" && r.alive === "hang") { // frozen with no debugger attached: what still gets it back?
    const t1 = Date.now();
    r.lateAttach = await __nl.attach(tab, [["Page.enable", {}]]);
    await __nl.sleep(1500);
    r.lateEvents = __nl.events(tab, t1);
    r.lateAlive = await __nl.alive(tab);
    if (r.lateAlive === "hang") {
      r.blindHandle = await __nl.cmd(tab, "Page.handleJavaScriptDialog", { accept: false });
      await __nl.sleep(500);
      r.blindAlive = await __nl.alive(tab);
    }
    await __nl.detach(tab);
    if (r.lateAlive === "hang" && r.blindAlive === "hang") {
      r.switchAway = await __nl.activate(other); // another tab in front (TabModalDialogManager: kTabSwitchedOut)
      await __nl.sleep(800);
      r.switchBack = await __nl.activate(tab);
      await __nl.sleep(300);
      r.switchAlive = await __nl.alive(tab);
      if (r.switchAlive === "ok") r.switchState = (await __nl.state(tab)).state;
    }
    if (r.lateAlive === "hang" && r.blindAlive === "hang" && r.switchAlive !== "ok") {
      r.navAway = await __nl.navigate(tab, base + "/c/other");
      await __nl.sleep(1500);
      r.navAlive = await __nl.alive(tab);
      r.navUrl = ((await __nl.url(tab)) || {}).url;
    }
  }
  if (mode === "guard" && r.alive === "ok") r.stateAfter = ((await __nl.state(tab)) || {}).state;
  if (mode === "cs") r.csClear = await __nl.cs(cs[0], "clear");
  r.close = o.after === "close" ? r.closeByTabs : await __nl.close(tab);
  if (mode === "guard") await __nl.detach(tab).catch(() => {});
  if (otherWin) await __nl.close(otherWin);
  r.ms = Date.now() - t0;
  return r;
}

main().then(() => cleanup(0), (e) => { console.error(e); return cleanup(1); });
