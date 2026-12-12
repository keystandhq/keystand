// The native-prompt lab's browser (docs/native-prompts.md): Playwright's own Chromium build, HEADLESS ONLY
// (--headless=new: the full browser with the headless platform, so extensions, tab-modal JS dialogs, the permission
// manager and the download system are the real ones; native bubbles are simply not drawn), the unpacked extension
// loaded, started WITHOUT Playwright's automation client. Playwright attaches to every page and auto-dismisses
// JavaScript dialogs (and beforeunload) when no listener is set, which hides exactly what this lab measures. Here the
// lab talks raw CDP over --remote-debugging-pipe to the browser target and attaches only to the extension's service
// worker; no automation client touches a page, so pages behave as in the person's Chrome. Everything a page sees
// comes from the extension (chrome.* APIs, its own chrome.debugger), driven by evaluating code in the worker.
//
// Hygiene (the maintainer's rules): one browser at a time, a fresh temp user-data-dir per run, the fixture servers on
// 127.0.0.1 random ports, everything stopped and deleted in stop(), and leakCheck() fails loudly if any process that
// names this run's profile folder is still alive afterwards (it is killed first, then reported).
//
// Certificates: the fixture server's certificate is trusted by its SPKI hash only (--ignore-certificate-errors-spki-
// list), not --ignore-certificate-errors, so badcert.keylab.test (another key) shows Chrome's real interstitial, and
// clientcert.keylab.test asks for a client certificate.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { FixtureServer } = require("../lib/server.js");
const { FakeHelper } = require("../lib/helper.js");
const { LAB_HOSTS, copyExtension, PROFILE } = require("../lib/lab.js");
const { nativeHandler, idpHandler } = require("./pages.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const spki = (pem) => crypto.createHash("sha256").update(new crypto.X509Certificate(pem).publicKey.export({ type: "spki", format: "der" })).digest("base64");

function selfSigned(dir, name, cn) {
  const key = path.join(dir, `${name}.key`), crt = path.join(dir, `${name}.crt`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", `/CN=${cn}`], { stdio: "ignore" });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
}

async function listen(srv) { await new Promise((r) => srv.listen(0, "127.0.0.1", r)); return srv.address().port; }

// Processes whose command line names `marker` (this run's temp profile folder): [{pid, cmd}].
function procsWith(marker) {
  let out = "";
  try { out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }); } catch (_) { return []; }
  return out.split("\n").map((l) => l.trim()).filter((l) => l && l.includes(marker))
    .map((l) => ({ pid: Number(l.split(/\s+/)[0]), cmd: l.slice(l.indexOf(" ") + 1).slice(0, 140) }))
    .filter((p) => p.pid && p.pid !== process.pid);
}

// CDP over --remote-debugging-pipe (fd 3 in, fd 4 out, NUL-separated JSON).
class CDP {
  constructor(proc) { this.proc = proc; this.id = 0; this.waits = new Map(); this.listeners = []; this.buf = ""; }
  open() {
    this.proc.stdio[4].on("data", (d) => {
      this.buf += d.toString("utf8");
      let i;
      while ((i = this.buf.indexOf("\0")) >= 0) {
        const raw = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        let msg; try { msg = JSON.parse(raw); } catch (_) { continue; }
        if (msg.id && this.waits.has(msg.id)) {
          const w = this.waits.get(msg.id); this.waits.delete(msg.id);
          msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result);
        } else if (msg.method) for (const l of this.listeners) l(msg);
      }
    });
    this.proc.stdio[4].on("error", () => {});
    this.proc.stdio[3].on("error", () => {});
    return this;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    try { this.proc.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0"); } catch (_) {}
    return new Promise((res, rej) => this.waits.set(id, { res, rej }));
  }
}

class NativeBrowser {
  // o: {helper: bool (pair + consent so jobs run), extDir: use this extension folder instead of a copy of extension/}
  static async start(o = {}) {
    const b = new NativeBrowser();
    try { await b.init(o); } catch (e) { await b.stop().catch(() => {}); throw e; }
    return b;
  }

  async init(o) {
    let exe = null;
    try { exe = require("playwright").chromium.executablePath(); } catch (_) { /* not installed */ }
    if (!exe || !fs.existsSync(exe)) throw new Error("Playwright's Chromium isn't installed (cd tests/e2e && npm run setup)");
    if (!/ms-playwright/.test(exe)) throw new Error(`refusing a browser outside Playwright's cache: ${exe}`);
    this.server = await new FixtureServer().start();
    for (const h of ["native.keylab.test", "other.keylab.test"]) this.server.host(h, nativeHandler());
    this.server.host("idp.otherlab.test", idpHandler());
    const good = { key: fs.readFileSync(path.join(this.server.dir, "lab.key")), cert: fs.readFileSync(path.join(this.server.dir, "lab.crt")) };
    const bad = selfSigned(this.server.dir, "bad", "badcert.keylab.test");
    const page = (res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>tls</title><h1>tls page</h1>"); };
    this.badSrv = https.createServer(bad, (q, r) => page(r));
    this.ccSrv = https.createServer({ ...good, requestCert: true, rejectUnauthorized: false }, (q, r) => page(r));
    const badPort = await listen(this.badSrv), ccPort = await listen(this.ccSrv);
    this.next = await new FakeHelper("next").start();
    this.extDir = o.extDir ? null : copyExtension(this.next.port);
    this.userDir = fs.mkdtempSync(path.join(os.tmpdir(), "keystand-native-profile-"));
    const port = this.server.port;
    const rules = [`MAP badcert.keylab.test 127.0.0.1:${badPort}`, `MAP clientcert.keylab.test 127.0.0.1:${ccPort}`,
      ...LAB_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${port}`), "EXCLUDE 127.0.0.1", "MAP * ~NOTFOUND"].join(", ");
    const ext = o.extDir || this.extDir;
    const args = [
      `--user-data-dir=${this.userDir}`, "--remote-debugging-pipe", "--headless=new",
      `--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
      `--host-resolver-rules=${rules}`, `--ignore-certificate-errors-spki-list=${spki(good.cert)}`,
      "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking",
      "--disable-component-update", "--password-store=basic", "--use-mock-keychain", "--disable-search-engine-choice-screen",
      "--window-size=1280,860", ...(o.args || []), "about:blank",
    ];
    if (!args.includes("--headless=new")) throw new Error("the native lab runs headless only");
    this.proc = spawn(exe, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    this.proc.on("exit", () => { this.exited = true; });
    this.cdp = new CDP(this.proc).open();
    const v = await Promise.race([this.cdp.send("Browser.getVersion"), sleep(40000).then(() => null)]);
    if (!v) throw new Error("Chromium didn't answer on the DevTools pipe");
    this.version = v.product;
    for (let i = 0; i < 100 && !this.swSession; i++) {
      const { targetInfos } = await this.cdp.send("Target.getTargets");
      for (const t of targetInfos.filter((x) => x.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(x.url))) {
        const s = (await this.cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
        const r = await this.cdp.send("Runtime.evaluate", { expression: "chrome.runtime.getManifest().name + '|' + typeof self.__LAB", returnByValue: true }, s).catch(() => null);
        if (r && r.result && r.result.value === "Keystand|object") { this.swSession = s; this.extId = t.url.split("/")[2]; break; }
        await this.cdp.send("Target.detachFromTarget", { sessionId: s }).catch(() => {});
      }
      if (!this.swSession) await sleep(150);
    }
    if (!this.swSession) throw new Error("the extension didn't load");
    await this.sw(`self.__LAB.profile = ${JSON.stringify(PROFILE)}`);
    if (o.helper) {
      await this.sw(`chrome.storage.local.set({ consent: { version: "automation-1", at: new Date().toISOString(), termsVersion: "lab" } })`);
      const info = await this.next.run("info", {}, { timeout: 45000 });
      if (!info || !info.data) throw new Error(`info job answered ${JSON.stringify(info)}`);
    }
  }

  // Evaluate an expression (or an async IIFE) in the extension's service worker; returns its value.
  async sw(expr, timeout = 30000) {
    const p = this.cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: false }, this.swSession);
    const r = await Promise.race([p, sleep(timeout).then(() => ({ timedOut: true }))]);
    if (r.timedOut) return { __timeout: true };
    if (r.exceptionDetails) throw new Error(`sw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }
  fn(f, ...args) { return this.sw(`(${f.toString()})(...${JSON.stringify(args)})`, 120000); }
  job(cmd, args = {}, o = {}) { return this.next.run(cmd, args, o); }

  // Close the browser (Browser.close over CDP, then signals), stop the servers, delete the temp folders, and check
  // nothing that names this run's profile folder is still running. Returns the leak report ([] = clean).
  async stop() {
    if (this.proc && !this.exited) {
      await Promise.race([this.cdp.send("Browser.close").catch(() => {}), sleep(3000)]);
      for (let i = 0; i < 30 && !this.exited; i++) await sleep(100);
      if (!this.exited) { try { this.proc.kill("SIGTERM"); } catch (_) {} await sleep(500); }
      if (!this.exited) { try { this.proc.kill("SIGKILL"); } catch (_) {} await sleep(300); }
    }
    await this.server?.stop().catch(() => {});
    for (const s of [this.badSrv, this.ccSrv]) if (s) await new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });
    await this.next?.stop().catch(() => {});
    this.leaks = this.userDir ? leakCheck(this.userDir) : [];
    for (const d of [this.extDir, this.userDir, this.server && this.server.dir]) if (d) fs.rmSync(d, { recursive: true, force: true });
    return this.leaks;
  }
}

// Kill and report every process still naming `marker` (a temp profile folder). Waits briefly for helpers (renderer,
// GPU, network service) that exit on their own after the browser process.
function leakCheck(marker) {
  let left = procsWith(marker);
  for (let i = 0; i < 20 && left.length; i++) { execFileSync("sleep", ["0.2"]); left = procsWith(marker); }
  for (const p of left) { try { process.kill(p.pid, "SIGKILL"); } catch (_) {} }
  return left;
}

module.exports = { NativeBrowser, CDP, sleep, procsWith, leakCheck };
