#!/usr/bin/env node
// The native-prompt lab's visible-window pass (macOS only; docs/native-prompts.md "Still needs a visible-window run").
// Headless draws no native UI and answers permission requests and print() at once, so these few cases need a real
// window. To keep the person's focus: Playwright's own Chromium (never an installed browser) is launched in the
// background with `open -g -n -a`, driven over CDP (a WebSocket to the browser target, then the extension's service
// worker only: no automation client on any page), and `lsappinfo front` is compared before the launch and after every
// case. If focus moved even once, the visible pass stops at once and the remaining cases are reported "needs
// maintainer run". The browser is closed with Browser.close, then anything naming its temp profile is killed.
// Usage: node native/visible.js [--json out.json] [case ...]
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { FixtureServer } = require("../lib/server.js");
const { FakeHelper } = require("../lib/helper.js");
const { LAB_HOSTS, copyExtension, PROFILE } = require("../lib/lab.js");
const { nativeHandler, idpHandler, CASES } = require("./pages.js");
const { leakCheck, sleep } = require("./browser.js");

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : null; };
const jsonOut = opt("--json");
const DEFAULT = ["geolocation", "notifications", "camera", "clipboard-read", "http-auth", "external-protocol", "print", "download", "multi-download", "risky-download", "password-save", "usb", "display-media", "webauthn"];
const only = argv.length ? argv : DEFAULT;
const BASE = "https://native.keylab.test";
const CS = { geolocation: ["location", "block"], notifications: ["notifications", "block"], camera: ["camera", "block"], "clipboard-read": ["clipboard", "block"], "multi-download": ["automaticDownloads", "block"] };

const front = () => { try { return execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim(); } catch (_) { return "?"; } };
const frontName = () => { try { return execFileSync("lsappinfo", ["info", "-only", "name", front()], { encoding: "utf8" }).trim(); } catch (_) { return "?"; } };
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const spki = (pem) => crypto.createHash("sha256").update(new crypto.X509Certificate(pem).publicKey.export({ type: "spki", format: "der" })).digest("base64");

class WSCDP {
  constructor(url) { this.url = url; this.id = 0; this.waits = new Map(); }
  open() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => res(this);
      this.ws.onerror = (e) => rej(new Error("ws error " + (e && e.message)));
      this.ws.onmessage = (m) => {
        let msg; try { msg = JSON.parse(m.data); } catch (_) { return; }
        if (msg.id && this.waits.has(msg.id)) { const w = this.waits.get(msg.id); this.waits.delete(msg.id); msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result); }
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => this.waits.set(id, { res, rej }));
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

async function main() {
  if (process.platform !== "darwin") { console.log("visible pass: macOS only"); return { skipped: "not macOS" }; }
  const exe = require("playwright").chromium.executablePath();
  const app = exe.slice(0, exe.indexOf(".app/") + 4);
  if (!/ms-playwright/.test(app) || !fs.existsSync(app)) throw new Error(`no Playwright Chromium app at ${app}`);
  const out = { app: path.basename(app), at: new Date().toISOString(), focus: { before: frontName() }, cases: {}, stoppedBecause: null };
  const st = { server: null, next: null, extDir: null, userDir: null, cdp: null };
  try {
    st.server = await new FixtureServer().start();
    for (const h of ["native.keylab.test", "other.keylab.test"]) st.server.host(h, nativeHandler());
    st.server.host("idp.otherlab.test", idpHandler());
    st.next = await new FakeHelper("next").start();
    st.extDir = copyExtension(st.next.port);
    st.userDir = fs.mkdtempSync(path.join(os.tmpdir(), "keystand-visible-profile-"));
    const cert = fs.readFileSync(path.join(st.server.dir, "lab.crt"));
    const rules = [...LAB_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${st.server.port}`), "EXCLUDE 127.0.0.1", "MAP * ~NOTFOUND"].join(", ");
    const port = await freePort();
    const f0 = front();
    execFileSync("open", ["-g", "-n", "-a", app, "--args", `--user-data-dir=${st.userDir}`, `--remote-debugging-port=${port}`,
      `--disable-extensions-except=${st.extDir}`, `--load-extension=${st.extDir}`, `--host-resolver-rules=${rules}`,
      `--ignore-certificate-errors-spki-list=${spki(cert)}`, "--no-first-run", "--no-default-browser-check", "--disable-sync",
      "--disable-background-networking", "--disable-component-update", "--password-store=basic", "--use-mock-keychain",
      "--disable-search-engine-choice-screen", "--window-size=1100,800", "about:blank"]);
    let ver = null;
    for (let i = 0; i < 100 && !ver; i++) { await sleep(200); ver = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => null); }
    if (!ver) throw new Error("the visible Chromium didn't open its DevTools port");
    await sleep(1500);
    out.focus.afterLaunch = frontName();
    if (front() !== f0) { out.stoppedBecause = `focus moved at launch (to ${out.focus.afterLaunch})`; return out; }
    st.cdp = await new WSCDP(ver.webSocketDebuggerUrl).open();
    let sw = null;
    for (let i = 0; i < 80 && !sw; i++) {
      const { targetInfos } = await st.cdp.send("Target.getTargets");
      for (const t of targetInfos.filter((x) => x.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(x.url))) {
        const s = (await st.cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
        const r = await st.cdp.send("Runtime.evaluate", { expression: "chrome.runtime.getManifest().name + '|' + typeof self.__LAB", returnByValue: true }, s).catch(() => null);
        if (r && r.result && r.result.value === "Keystand|object") { sw = s; break; }
        await st.cdp.send("Target.detachFromTarget", { sessionId: s }).catch(() => {});
      }
      if (!sw) await sleep(150);
    }
    if (!sw) throw new Error("extension didn't load in the visible Chromium");
    const ev = async (expr, ms = 90000) => {
      const r = await Promise.race([st.cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sw), sleep(ms).then(() => ({ timedOut: true }))]);
      if (r.timedOut) return { __timeout: true };
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    await ev(`self.__LAB.profile = ${JSON.stringify(PROFILE)}`);
    await ev(fs.readFileSync(path.join(__dirname, "sw-probe.js"), "utf8"));
    const home = await ev(`(async () => (await chrome.tabs.query({}))[0].id)()`);
    for (const id of only) {
      const c = CASES.find(([x]) => x === id);
      if (!c) continue;
      if (out.stoppedBecause) { out.cases[id] = "needs maintainer run (visible pass stopped)"; continue; }
      const res = {};
      for (const mode of ["bare", ...(CS[id] ? ["cs"] : [])]) {
        const f1 = front();
        res[mode] = await ev(`(${visibleCase.toString()})(${JSON.stringify([BASE, home, id, c[2], mode, CS[id] || null])})`).catch((e) => ({ error: String(e.message || e) }));
        await ev(`(async () => { await __nl.closeAllBut([${home}]); await chrome.tabs.update(${home}, { url: "about:blank" }).catch(() => {}); })()`, 20000).catch(() => {});
        await sleep(500);
        if (front() !== f1) { out.stoppedBecause = `focus moved during ${id}/${mode} (to ${frontName()})`; break; }
      }
      out.cases[id] = res;
      console.log(id, JSON.stringify(res));
    }
    out.focus.end = frontName();
    return out;
  } finally {
    if (st.cdp) { await Promise.race([st.cdp.send("Browser.close").catch(() => {}), sleep(3000)]); st.cdp.close(); }
    await sleep(1500);
    out.leaks = st.userDir ? leakCheck(st.userDir) : [];
    await st.server?.stop().catch(() => {});
    await st.next?.stop().catch(() => {});
    for (const d of [st.extDir, st.userDir, st.server && st.server.dir]) if (d) fs.rmSync(d, { recursive: true, force: true });
  }
}

// In the service worker: one case, bare (nothing attached) or with a contentSettings block rule for the lab origin.
async function visibleCase([base, home, id, o, mode, cs]) {
  const r = { mode };
  await chrome.tabs.update(home, { url: base + "/c/other" });
  if (mode === "cs") r.cs = await __nl.cs(cs[0], cs[1]);
  const tab = await __nl.open(`${base}/c/${id}`);
  if (o.gesture) { await __nl.attach(tab, []); r.trigger = await __nl.trustedClick(tab, "#go"); await __nl.detach(tab); }
  else r.trigger = await __nl.scriptClick(tab, "#go");
  await __nl.sleep(2500);
  r.alive = await __nl.alive(tab);
  r.otherTab = await __nl.alive(home);
  r.tab = await __nl.url(tab);
  r.state = r.alive === "ok" ? ((await __nl.state(tab)) || {}).state : null;
  if (r.alive === "ok" && r.tab && /\/c\//.test(r.tab.url)) {
    r.underScript = await __nl.scriptClick(tab, "#probe");
    await __nl.sleep(300);
    await __nl.attach(tab, []);
    r.underTrusted = await __nl.trustedClick(tab, "#probe");
    await __nl.detach(tab);
    await __nl.sleep(300);
    r.probe = ((await __nl.state(tab)) || {}).probe;
  }
  if (r.alive === "hang") { // the guard's escape, as background.js does it
    r.escape = await nativeEscape(tab);
  }
  if (mode === "cs") r.csClear = await __nl.cs(cs[0], "clear");
  r.close = await __nl.close(tab);
  return r;
}

main().then((out) => {
  if (jsonOut && out) fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2));
  console.log("focus:", JSON.stringify(out && out.focus), out && out.stoppedBecause ? `STOPPED: ${out.stoppedBecause}` : "");
  const leaks = (out && out.leaks) || [];
  if (leaks.length) { console.error("LEAK:", JSON.stringify(leaks)); process.exit(3); }
  console.log("leak check: clean");
}, (e) => { console.error(e); console.log("focus now:", frontName()); process.exit(1); });
