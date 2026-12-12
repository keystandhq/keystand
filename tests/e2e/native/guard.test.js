// The native-prompt guard in a real (headless) Chromium, with NO automation client on any page (Playwright would
// auto-dismiss dialogs and hide the bug): background.js's own code answers or escapes every prompt. docs/native-prompts.md.
//   node --test --test-concurrency=1 native/guard.test.js        (or: npm run native)
// One browser for the file, cases one by one, at most 3 pages; the browser is closed and its profile deleted in
// after(), which also fails the run if any process of it is still alive.
"use strict";
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { NativeBrowser } = require("./browser.js");
const { guardSite, guardRecipe } = require("./guard-site.js");
const { POLICY } = require("../lib/scenario.js");

const NATIVE = "https://native.keylab.test";

describe("native-prompt guard (headless Chromium)", () => {
  let nb = null, site = null, skip = null;
  before(async () => {
    try { nb = await NativeBrowser.start({ helper: true }); }
    catch (e) { if (/isn't installed/.test(String(e.message))) { skip = e.message; return; } throw e; }
    site = guardSite();
    nb.server.host("dlg.keylab.test", site.handler);
    nb.server.host("prompt.otherlab.test", site.frameHandler);
  });
  after(async () => {
    if (!nb) return;
    const leaks = await nb.stop();
    assert.deepEqual(leaks, [], `processes left behind: ${JSON.stringify(leaks)}`);
  });
  const test = (title, fn, timeout = 90000) => it(title, { timeout }, async (t) => {
    if (skip) return t.skip(skip);
    try { await fn(); } finally { // every tab but one goes, whatever happened
      await nb.fn(async () => {
        const all = await chrome.tabs.query({});
        for (const x of all.slice(1)) await Promise.race([chrome.tabs.remove(x.id).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
      }).catch(() => {});
    }
  });
  const get = (mode, o) => nb.job("get", { recipe: guardRecipe(mode, o), label: "lab-agent-1", policy: POLICY.signIn }, { site: "dlglab", timeout: 80000 });

  // ---- get jobs end to end (the fake helper's /result is what the real helper turns into keystand.result/1) ----
  test("control: no native prompt, the key is read", async () => {
    const before = site.state.mints;
    const r = await get("plain");
    assert.ok(!r.error, r.error);
    assert.equal(site.state.mints, before + 1);
    assert.equal(r.key, site.state.keys.at(-1));
  });

  test("alert() on a step: the guard closes it and the run goes on", async () => {
    const t0 = Date.now();
    const r = await get("alert");
    assert.ok(!r.error, `run failed: ${r.error}`);
    assert.equal(r.key, site.state.keys.at(-1));
    assert.ok(Date.now() - t0 < 40000);
  });

  test("confirm() before the create click: Cancelled, the run stops with native-prompt/confirm, nothing minted", async () => {
    const before = site.state.mints, t0 = Date.now();
    const r = await get("confirm");
    assert.equal(r.errorInfo && r.errorInfo.kind, "native-prompt", JSON.stringify(r));
    assert.equal(r.errorInfo.prompt, "confirm");
    assert.equal(site.state.mints, before, "never minted");
    assert.ok(!/Really prepare/.test(r.error), "no page text in the error");
    assert.ok(Date.now() - t0 < 30000, `stopped after ${Date.now() - t0} ms`);
    // the stopped run's tab is left for the human, and nothing more runs in it
    const stuck = await nb.fn(async () => [...stuckTabs].length);
    assert.ok(stuck >= 1);
  });

  test("prompt(): never filled, Cancelled, the run stops with native-prompt/prompt", async () => {
    const before = site.state.mints;
    const r = await get("prompt");
    assert.equal(r.errorInfo && r.errorInfo.kind, "native-prompt", JSON.stringify(r));
    assert.equal(r.errorInfo.prompt, "prompt");
    assert.equal(site.state.mints, before);
  });

  test("a page that blocks its own thread: the watchdog stops the run (native-prompt/unresponsive) instead of hanging", async () => {
    const before = site.state.mints, t0 = Date.now();
    const r = await get("hang");
    assert.equal(r.errorInfo && r.errorInfo.kind, "native-prompt", JSON.stringify(r));
    assert.ok(["unresponsive", "dialog"].includes(r.errorInfo.prompt), r.errorInfo.prompt);
    assert.equal(site.state.mints, before);
    assert.ok(Date.now() - t0 < 50000, `stopped after ${Date.now() - t0} ms`);
  }, 120000);

  test("alert() while the page loads (maybe before the guard attached): answered or escaped, never a hang", async () => {
    const t0 = Date.now();
    const r = await get("loadalert");
    if (r.error) assert.equal(r.errorInfo && r.errorInfo.kind, "native-prompt", JSON.stringify(r));
    else assert.equal(r.key, site.state.keys.at(-1));
    assert.ok(Date.now() - t0 < 45000);
  });

  // ---- engine 10: click.capturePrompt + readKey.existing (Comet's copy fallback) ----
  const promptResult = () => nb.fn(async () => {
    const [t] = (await chrome.tabs.query({})).filter((x) => /\/m\/copy\/keys$/.test(x.url || ""));
    if (!t) return "no tab";
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN", func: () => document.body.dataset.prompt || "" });
    return result;
  });

  test("capturePrompt: the Copy click's prompt on the recipe's domain gives the existing key; the prompt is Cancelled", async () => {
    const before = site.state.mints;
    const r = await get("copy");
    assert.ok(!r.error, r.error);
    assert.equal(r.key, site.state.existing, "the account's one key, from the prompt's default text");
    assert.equal(site.state.mints, before, "nothing minted");
  });

  test("capturePrompt: without the flag the same prompt is Cancelled and stops the run (native-prompt/prompt), no key", async () => {
    const r = await get("copy", { capture: false });
    assert.equal(r.errorInfo && r.errorInfo.kind, "native-prompt", JSON.stringify(r));
    assert.equal(r.errorInfo.prompt, "prompt");
    assert.ok(!r.key);
    assert.ok(!String(r.error).includes(site.state.existing) && !JSON.stringify(r).includes(site.state.existing), "the key is nowhere in the result");
    assert.equal(await promptResult(), "null", "the page got Cancel (null), never a filled value");
  });

  test("capturePrompt: a prompt from a frame on another site is never captured; Cancelled, the run stops", async () => {
    const r = await get("copyframe");
    assert.equal(r.errorInfo && r.errorInfo.kind, "native-prompt", JSON.stringify(r));
    assert.equal(r.errorInfo.prompt, "prompt");
    assert.ok(!r.key);
    assert.ok(!JSON.stringify(r).includes(site.state.existing), "the key is nowhere in the result");
  });

  // ---- the guard's pieces, called in the worker on real tabs ----
  test("beforeunload: Keystand's own navigation leaves; a navigation Keystand didn't start stays and stops the run", async () => {
    const out = await nb.fn(async (base) => {
      const open = async (url) => {
        const t = await chrome.tabs.create({ url, active: true });
        for (let i = 0; i < 60 && (await chrome.tabs.get(t.id)).status !== "complete"; i++) await sleep(150);
        await sleep(300);
        return t.id;
      };
      const arm = async (id) => { // a trusted click gives the page the user activation beforeunload needs
        const [{ result: at }] = await chrome.scripting.executeScript({ target: { tabId: id }, world: "MAIN", func: () => { const b = document.querySelector("#go").getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } });
        await trustedClick(id, at);
        await sleep(300);
      };
      const res = {};
      // 1. not ours: Stay, the run is stopped with the prompt's kind
      let id = await open(base + "/c/beforeunload-nav");
      let g = await guardTab(id);
      await arm(id);
      let stop = null;
      g.failed.catch((e) => { stop = { kind: e.kind, prompt: e.prompt }; });
      await chrome.tabs.update(id, { url: base + "/c/other" });
      await sleep(1500);
      res.stay = { url: (await chrome.tabs.get(id)).url, answers: await tabAnswers(id), stop };
      await g.release();
      stuckTabs.delete(id);
      // 2. Keystand navigates its own tab: Leave
      g = await guardTab(id);
      await arm(id);
      stop = null;
      g.failed.catch((e) => { stop = { kind: e.kind, prompt: e.prompt }; });
      leavingTab(id);
      await chrome.tabs.update(id, { url: base + "/c/other" });
      await sleep(1500);
      res.leave = { url: (await chrome.tabs.get(id)).url, answers: await tabAnswers(id), stop };
      await g.release();
      // 3. Keystand closes its own tab: Leave, the tab goes
      await chrome.tabs.update(id, { url: base + "/c/beforeunload-close" });
      await sleep(1500);
      g = await guardTab(id);
      await arm(id);
      leavingTab(id);
      await chrome.tabs.remove(id);
      await sleep(1000);
      res.closed = !(await chrome.tabs.get(id).catch(() => null));
      await g.release();
      return res;
    }, NATIVE);
    assert.deepEqual(out.stay.stop, { kind: "native-prompt", prompt: "beforeunload" }, JSON.stringify(out));
    assert.match(out.stay.url, /beforeunload-nav$/);
    assert.equal(out.stay.answers, "ok", "the tab still answers after Stay");
    assert.equal(out.leave.stop, null);
    assert.match(out.leave.url, /\/c\/other$/);
    assert.equal(out.closed, true);
  });

  test("a dialog opened before any debugger: Page.enable can't see it, the tab switch closes it (Cancel)", async () => {
    const out = await nb.fn(async (base) => {
      const t = await chrome.tabs.create({ url: base + "/c/confirm", active: true });
      for (let i = 0; i < 60 && (await chrome.tabs.get(t.id)).status !== "complete"; i++) await sleep(150);
      await sleep(300);
      await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN", func: () => { setTimeout(() => document.querySelector("#go").click(), 30); } });
      await sleep(800);
      const before = await tabAnswers(t.id);
      const t0 = Date.now();
      const g = await guardTab(t.id); // attach works; Page.enable hangs (bounded): the watchdog takes over
      let stop = null;
      await g.failed.catch((e) => { stop = { kind: e.kind, prompt: e.prompt, ms: Date.now() - t0 }; });
      await g.release();
      const [{ result: state }] = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN", func: () => window.__state });
      return { before, stop, state };
    }, NATIVE);
    assert.equal(out.before, "hang", "the tab is frozen by the dialog");
    assert.equal(out.stop.kind, "native-prompt");
    assert.equal(out.stop.prompt, "dialog");
    assert.ok(out.stop.ms < 25000, `stopped after ${out.stop.ms} ms`);
    assert.equal(out.state, "closed:false", "Chrome closed the confirm as Cancel");
  }, 60000);

  test("HTTP Basic auth: the challenge is cancelled (no credentials) and the run stops (http-auth)", async () => {
    const out = await nb.fn(async (base) => {
      const t = await chrome.tabs.create({ url: base + "/c/other", active: true });
      for (let i = 0; i < 60 && (await chrome.tabs.get(t.id)).status !== "complete"; i++) await sleep(150);
      const g = await guardTab(t.id);
      let stop = null;
      g.failed.catch((e) => { stop = { kind: e.kind, prompt: e.prompt }; });
      leavingTab(t.id);
      await chrome.tabs.update(t.id, { url: base + "/auth/basic" });
      await sleep(2500);
      const [{ result: text }] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => document.body.innerText.trim() });
      await g.release();
      return { stop, text };
    }, NATIVE);
    assert.deepEqual(out.stop, { kind: "native-prompt", prompt: "http-auth" });
    assert.equal(out.text, "401", "Chrome shows the 401 page: the challenge was cancelled, nothing was sent");
  });

  test("a certificate error interstitial is detected and reported (error-page), never bypassed", async () => {
    const out = await nb.fn(async (base) => {
      const t = await chrome.tabs.create({ url: base + "/c/other", active: true });
      for (let i = 0; i < 60 && (await chrome.tabs.get(t.id)).status !== "complete"; i++) await sleep(150);
      const g = await guardTab(t.id);
      let stop = null;
      const t0 = Date.now();
      g.failed.catch((e) => { stop = { kind: e.kind, prompt: e.prompt, ms: Date.now() - t0 }; });
      await chrome.tabs.update(t.id, { url: "https://badcert.keylab.test/" });
      for (let i = 0; i < 60 && !stop; i++) await sleep(250);
      await g.release();
      return stop;
    }, NATIVE);
    assert.equal(out && out.prompt, "error-page", JSON.stringify(out));
    assert.ok(out.ms < 15000);
  });

  test("an <input type=file> picker is intercepted (no OS picker) and stops the run", async () => {
    const out = await nb.fn(async (base) => {
      const t = await chrome.tabs.create({ url: base + "/c/file-input", active: true });
      for (let i = 0; i < 60 && (await chrome.tabs.get(t.id)).status !== "complete"; i++) await sleep(150);
      await sleep(300);
      const g = await guardTab(t.id);
      let stop = null;
      g.failed.catch((e) => { stop = { kind: e.kind, prompt: e.prompt }; });
      const [{ result: at }] = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN", func: () => { const b = document.querySelector("#go").getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } });
      await trustedClick(t.id, at);
      await sleep(800);
      const answers = await tabAnswers(t.id);
      await g.release();
      return { stop, answers };
    }, NATIVE);
    assert.deepEqual(out.stop, { kind: "native-prompt", prompt: "file-chooser" });
    assert.equal(out.answers, "ok");
  });
});
