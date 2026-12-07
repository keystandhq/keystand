// The click lab: a real Chromium with the unpacked extension loaded, the fixture server, and the fake helper.
//
//   const lab = await Lab.start();             // browser from LAB_BROWSER (chromium | chrome | msedge | path:<exe>)
//   lab.server.host("app.keylab.test", handler)
//   const out = await lab.job("signin", {...})  // a job through the fake 8798 helper, as `keystand` sends it
//   await lab.stop();
//
// The extension under test is a copy of extension/ in a temp folder with exactly two changes, both made here and
// both asserted: the helper URLs point at the fake helper's random ports (instead of 8799 / 8798, so a real helper
// on this machine is never touched), and lab-shim.js gives the profile an email (a lab Chromium isn't signed in to
// Chrome, so chrome.identity has none). Nothing else in the product code changes.
//
// Network: --host-resolver-rules maps every fixture hostname to the fixture server's port and every other name to
// NOTFOUND, so the browser cannot reach the real internet (feed pulls, Google services, ...). The profile is a fresh
// temp folder: no ~/.keystand, no real cookies, no real keys.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { FixtureServer } = require("./server.js");
const { FakeHelper } = require("./helper.js");

const REPO = path.resolve(__dirname, "..", "..", "..");
// LAB_EXTENSION=/path/to/an/extension/folder runs the lab against another build (e.g. an older commit's, to check
// that a regression scenario fails without its fix).
const EXT_SRC = process.env.LAB_EXTENSION ? path.resolve(process.env.LAB_EXTENSION) : path.join(REPO, "extension");
const PROFILE = "lab.user@example.com";

// Hostnames the fixtures answer for. Provider and payment hosts are the real names (the extension decides by exact
// hostname); sites live under .test. All of them resolve to 127.0.0.1 inside the lab browser only.
const LAB_HOSTS = [
  "accounts.google.com", "github.com", "login.microsoftonline.com", "login.live.com",
  "www.google.com", "www.recaptcha.net", "js.stripe.com", "m.stripe.network", "www.paypal.com",
  "js.hcaptcha.com", "newassets.hcaptcha.com", "challenges.cloudflare.com",
  "*.keylab.test", "keylab.test", "*.otherlab.test",
];

function loadPlaywright() {
  try { return require("playwright"); } catch (_) { return null; }
}

function copyExtension(pyPort, nextPort) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keystand-lab-ext-"));
  fs.cpSync(EXT_SRC, dir, { recursive: true });
  const bgPath = path.join(dir, "background.js");
  let bg = fs.readFileSync(bgPath, "utf8");
  const swaps = [
    ['const SERVER = "http://127.0.0.1:8799";', `const SERVER = "http://127.0.0.1:${pyPort}";`],
    ['const NEXT = "http://127.0.0.1:8798";', `const NEXT = "http://127.0.0.1:${nextPort}";`],
  ];
  for (const [from, to] of swaps) {
    if (!bg.includes(from)) throw new Error(`click lab: background.js no longer has ${from} (update tests/e2e/lib/lab.js)`);
    bg = bg.replace(from, to);
  }
  bg = 'importScripts("lab-shim.js"); // click lab only (tests/e2e)\n' + bg;
  fs.writeFileSync(bgPath, bg);
  fs.copyFileSync(path.join(__dirname, "lab-shim.js"), path.join(dir, "lab-shim.js"));
  return dir;
}

// Which browser to launch: LAB_BROWSER = chromium (Playwright's build, default) | chrome | msedge | path:/abs/exe.
function browserSpec(name) {
  if (!name || name === "chromium") return { label: "chromium", opts: { channel: "chromium" } };
  if (name === "chrome" || name === "msedge" || name.startsWith("chrome-") || name.startsWith("msedge-")) {
    // Branded Chrome/Edge 137+ ignore --load-extension unless this feature is disabled (and later builds may drop
    // even that); lab.start() fails with "extension didn't load" and run.js reports the browser as skipped.
    return { label: name, opts: { channel: name }, extraArgs: ["--disable-features=DisableLoadExtensionCommandLineSwitch"] };
  }
  if (name.startsWith("path:")) return { label: name, opts: { executablePath: name.slice(5) } };
  throw new Error(`unknown LAB_BROWSER ${name}`);
}

class Lab {
  static async start(o = {}) {
    const lab = new Lab();
    await lab.init(o);
    return lab;
  }

  async init(o) {
    const pw = loadPlaywright();
    if (!pw) throw new Error("playwright is not installed (cd tests/e2e && npm run setup)");
    this.server = await new FixtureServer().start();
    this.py = await new FakeHelper("py").start();
    this.next = await new FakeHelper("next").start();
    this.extDir = copyExtension(this.py.port, this.next.port);
    this.userDir = fs.mkdtempSync(path.join(os.tmpdir(), "keystand-lab-profile-"));
    const spec = browserSpec(o.browser || process.env.LAB_BROWSER);
    this.browserLabel = spec.label;
    const port = this.server.port;
    const rules = [...LAB_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${port}`), "EXCLUDE 127.0.0.1", "MAP * ~NOTFOUND"].join(", ");
    const args = [
      `--disable-extensions-except=${this.extDir}`,
      `--load-extension=${this.extDir}`,
      `--host-resolver-rules=${rules}`,
      "--ignore-certificate-errors",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-component-update",
      ...(spec.extraArgs || []),
    ];
    if (o.backgrounding) await this.launchBackgrounding(pw, spec, args);
    else {
      this.ctx = await pw.chromium.launchPersistentContext(this.userDir, {
        ...spec.opts,
        headless: process.env.LAB_HEADED !== "1",
        viewport: o.viewport || { width: 1280, height: 800 },
        deviceScaleFactor: o.deviceScaleFactor || 1,
        colorScheme: o.colorScheme || "light",
        ignoreHTTPSErrors: true,
        args,
      });
    }
    const ours = (w) => w && /background\.js$/.test(w.url());
    this.sw = this.ctx.serviceWorkers().find(ours) ||
      await this.ctx.waitForEvent("serviceworker", { predicate: ours, timeout: 15000 }).catch(() => null);
    if (!this.sw) { await this.stop(); throw new Error(`extension didn't load in ${spec.label}`); }
    this.browserVersion = this.ctx.browser() ? this.ctx.browser().version() : await this.sw.evaluate(() => navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] || "?");
    await this.profile(PROFILE);
    // The person agreed on welcome.html (and turned Gmail codes on): until then the extension takes no job. Setting it
    // starts the poll loops (storage.onChanged), exactly as clicking "I agree" does.
    await this.sw.evaluate(() => chrome.storage.local.set({
      consent: { version: "automation-1", at: new Date().toISOString(), termsVersion: "lab" },
    }));
    // Paired with the fake 8798 helper and polling: the first info job proves the whole wire works.
    const info = await this.job("info", {}, { timeout: 45000 });
    if (!info || !info.data || info.data.profile !== PROFILE) throw new Error(`lab: info job answered ${JSON.stringify(info)}`);
    this.engine = info.data.engine;
  }

  // A browser Playwright launches stays visible in every tab (focus emulation keeps each page it attaches to
  // "captured", and its default switches turn renderer backgrounding off), so a hidden tab never stalls a fade-in.
  // For the backgrounding scenarios the browser is started here as a person's Chrome would run (no such switches)
  // and Playwright connects over CDP with noDefaults (no focus emulation in the default context).
  async launchBackgrounding(pw, spec, args) {
    const { spawn } = require("node:child_process");
    const exe = spec.opts.executablePath || pw.chromium.executablePath();
    const headless = process.env.LAB_HEADED !== "1";
    this.proc = spawn(exe, [
      ...args, `--user-data-dir=${this.userDir}`, "--remote-debugging-port=0", "--window-size=1280,800",
      "--password-store=basic", "--use-mock-keychain", "--disable-default-apps", "--disable-search-engine-choice-screen",
      "--disable-component-extensions-with-background-pages", "--disable-field-trial-config",
      ...(headless ? ["--headless=new"] : []), "about:blank",
    ], { stdio: "ignore" });
    const portFile = path.join(this.userDir, "DevToolsActivePort");
    for (let i = 0; i < 150 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    const [cdpPort] = fs.existsSync(portFile) ? fs.readFileSync(portFile, "utf8").split("\n") : [];
    if (!cdpPort) throw new Error(`browserType.launch: ${spec.label} didn't open a DevTools port`);
    this.browser = await pw.chromium.connectOverCDP(`http://127.0.0.1:${cdpPort.trim()}`, { noDefaults: true });
    this.ctx = this.browser.contexts()[0];
  }

  // The Chrome profile's email as the extension sees it (chrome.identity, via lab-shim.js).
  async profile(email) { await this.sw.evaluate((e) => { self.__LAB.profile = e; }, email); }

  // A job through the fake keystand helper (8798 protocol). Returns the result body.
  job(cmd, args = {}, o = {}) { return this.next.run(cmd, args, o); }

  // Between scenarios: fixture state and pages cleared, one blank tab left.
  async reset() {
    this.server.reset();
    await this.ctx.clearCookies();
    // Tabs are cleaned up from the extension's side: a tab Chrome never loaded (status "unloaded") has no renderer,
    // so Playwright can't see or close it, and a session tab left in that state never loads the next URL.
    // The session tab (8798 drive) is opened here by Playwright and handed to the extension as its nextTabId: a tab
    // the extension creates and navigates in the same breath sometimes never starts its renderer while Playwright is
    // attaching to it (status "unloaded" forever; a lab artefact, not a product behaviour).
    const page = await this.ctx.newPage();
    await page.goto("about:blank");
    await page.bringToFront();
    await this.sw.evaluate(async () => {
      const [mine] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      for (const o of await chrome.tabs.query({})) if (!mine || o.id !== mine.id) await chrome.tabs.remove(o.id).catch(() => {});
      await chrome.storage.session.clear().catch(() => {});
      if (mine) await chrome.storage.local.set({ nextTabId: mine.id }); else await chrome.storage.local.remove(["nextTabId"]);
    });
  }

  // Cookies for a fixture host (e.g. a signed-in session), set in the browser profile directly.
  async cookie(host, name, value) {
    await this.ctx.addCookies([{ name, value, domain: host, path: "/", secure: true, httpOnly: false, sameSite: "Lax" }]);
  }

  async stop() {
    await this.ctx?.close().catch(() => {});
    if (this.proc) {
      await this.browser?.close().catch(() => {});
      this.proc.kill();
      await new Promise((r) => setTimeout(r, 300));
    }
    await this.server?.stop();
    await this.py?.stop();
    await this.next?.stop();
    for (const d of [this.extDir, this.userDir, this.server && this.server.dir]) {
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  }
}

module.exports = { Lab, PROFILE, loadPlaywright, browserSpec };
