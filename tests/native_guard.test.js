// The native-prompt guard (docs/native-prompts.md): background.js with a fake chrome. How a JavaScript dialog is
// answered (never accepted blindly), beforeunload only when Keystand leaves the tab itself, the watchdog's stop with
// a fixed kind (no page text), nothing more run in a stopped tab, and the helper's needs_human mapping input.
// The real-browser proof is tests/e2e/native/guard.test.js; this file needs no browser.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function harness(o = {}) {
  const tabs = new Map([[7, { id: 7, windowId: 1, url: "https://app.example.com/keys", status: "complete", active: true }], [8, { id: 8, windowId: 1, url: "https://example.org/", status: "complete" }]]);
  const listeners = { event: [], detach: [] };
  const calls = [];
  const w = { tabs, calls, hang: new Set(o.hang || []), activations: [] };
  const chrome = {
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: {
      onEvent: { addListener: (f) => listeners.event.push(f) },
      onDetach: { addListener: (f) => listeners.detach.push(f) },
      attach: async (t) => { calls.push(["attach", t.tabId]); },
      detach: async (t) => { calls.push(["detach", t.tabId]); },
      sendCommand: async (t, m, p) => { calls.push([m, t.tabId, p]); if (m === "Page.enable" && o.enableHangs) return new Promise(() => {}); return {}; },
    },
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: "agent.user@example.com" }) },
    permissions: { contains: async () => false },
    windows: { update: async () => ({}) },
    tabs: {
      get: async (id) => { const t = tabs.get(id); if (!t) throw new Error("No tab with id: " + id); return { ...t }; },
      query: async (q = {}) => [...tabs.values()].filter((t) => q.windowId == null || t.windowId === q.windowId).map((t) => ({ ...t })),
      update: async (id, u) => { if (u.active) { w.activations.push(id); if (o.switchCures) w.hang.delete(7); } return { ...tabs.get(id) }; },
      remove: async (id) => { tabs.delete(id); },
      create: async () => ({ id: 99, windowId: 1 }),
      onCreated: { addListener: () => {} },
    },
    scripting: { executeScript: async (x) => (w.hang.has(x.target.tabId) ? new Promise(() => {}) : [{ result: 1 }]) },
  };
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, Uint8Array, Uint32Array, atob, btoa, crypto: globalThis.crypto,
    navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); }, clearTimeout, clearInterval,
    // background.js starts its own loops at load: unref its long timers so the test process can end
    setTimeout: (f, ms) => { const h = setTimeout(f, ms); if (ms > 3000) h.unref(); return h; },
    setInterval: (f, ms) => { const h = setInterval(f, ms); if (ms > 3000) h.unref(); return h; },
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  w.fn = (n) => vm.runInContext(n, ctx);
  w.fn("Object.assign(GUARD_T, { every: 20, probe: 30, strikes: 3, strikesLoading: 8 })");
  w.event = async (tabId, method, params) => { for (const f of listeners.event) await f({ tabId }, method, params); };
  w.dialog = (tabId, type, message) => w.event(tabId, "Page.javascriptDialogOpening", { type, message });
  w.answers = () => calls.filter((c) => c[0] === "Page.handleJavaScriptDialog").map((c) => c[2].accept);
  return w;
}

test("nativeAnswer: confirm accepted only for an expected text it contains; alert closed; prompt never filled", () => {
  const w = harness();
  const a = w.fn("nativeAnswer");
  const pick = (r) => ({ accept: r.accept, stop: r.stop, kind: r.kind });
  assert.deepStrictEqual(pick(a("confirm", "Revoke this API key?", { expect: { text: "revoke this API key" } })), { accept: true, stop: false, kind: "confirm" });
  assert.deepStrictEqual(pick(a("confirm", "Delete everything?", { expect: { text: "revoke this API key" } })), { accept: false, stop: false, kind: "confirm" }, "expected but another text: Cancel (the revoke's own check reports it)");
  assert.deepStrictEqual(pick(a("confirm", "Delete everything?", {})), { accept: false, stop: true, kind: "confirm" }, "unexpected: Cancel and stop");
  for (const t of ["OK", "true", "yes", "", "ok "]) assert.strictEqual(a("confirm", "OK to delete?", { expect: { text: t } }).accept, false, `"${t}" never accepts`);
  assert.deepStrictEqual(pick(a("alert", "hi", {})), { accept: false, stop: false, kind: "alert" });
  assert.deepStrictEqual(pick(a("prompt", "name?", { expect: { text: "name" } })), { accept: false, stop: false, kind: "prompt" });
  assert.deepStrictEqual(pick(a("prompt", "name?", {})), { accept: false, stop: true, kind: "prompt" });
  assert.deepStrictEqual(pick(a("beforeunload", "", { leaving: true })), { accept: true, stop: false, kind: "beforeunload" });
  assert.deepStrictEqual(pick(a("beforeunload", "", { leaving: false })), { accept: false, stop: true, kind: "beforeunload" });
});

test("guard: attaches at once, answers dialogs by the rule, stops with the prompt's kind only, detaches on release", async () => {
  const w = harness();
  const g = await w.fn("guardTab")(7);
  assert.deepStrictEqual(w.calls.slice(0, 3).map((c) => c[0]), ["attach", "Page.enable", "Page.setInterceptFileChooserDialog"]);
  await w.dialog(7, "alert", "Saved!");
  assert.strictEqual(g.stopped, null, "an alert doesn't stop the run");
  w.fn("expectNativeDialog")(7, "revoke this API key");
  await w.dialog(7, "confirm", "Revoke this API key? It can't be undone.");
  assert.strictEqual(g.stopped, null);
  await w.dialog(7, "confirm", "Delete the whole project?");
  assert.deepStrictEqual(w.answers(), [false, true, false], "alert closed, the expected confirm accepted, the next one (expectation used up) Cancelled");
  const e = await g.failed.then(() => null, (x) => x);
  assert.strictEqual(e.kind, "native-prompt");
  assert.strictEqual(e.prompt, "confirm");
  assert.ok(!/project/i.test(e.message), "no page text in the error");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w.fn("errorInfo")(e))), { kind: "native-prompt", step: null, action: null, prompt: "confirm" });
  await assert.rejects(w.fn("inPage")(7, () => 1), (x) => x.kind === "native-prompt", "nothing more runs in a stopped tab");
  await g.release();
  assert.ok(w.calls.some((c) => c[0] === "detach" && c[1] === 7));
});

test("beforeunload: Leave only while Keystand navigates or closes the tab itself", async () => {
  const w = harness();
  const g = await w.fn("guardTab")(7);
  w.fn("leavingTab")(7);
  await w.dialog(7, "beforeunload", "");
  assert.strictEqual(g.stopped, null);
  w.fn("leaving").clear();
  await w.dialog(7, "beforeunload", "");
  assert.deepStrictEqual(w.answers(), [true, false]);
  assert.strictEqual(g.stopped, "beforeunload");
  await g.release();
});

test("watchdog: a tab that stops answering is escaped by a tab switch (debugger detached first) and the run stops", async () => {
  const w = harness({ hang: [7], switchCures: true });
  const g = await w.fn("guardTab")(7);
  const e = await g.failed.then(() => null, (x) => x);
  assert.strictEqual(e.kind, "native-prompt");
  assert.strictEqual(e.prompt, "dialog", "a hang the tab switch cured was a dialog Chrome closed");
  const detachAt = w.calls.findIndex((c) => c[0] === "detach");
  assert.ok(detachAt > 0, "detached before the switch (Chrome leaves a dialog alone while a debugger is attached)");
  assert.deepStrictEqual(w.activations, [8, 7], "another tab of the window, then back to the run's tab");
  await g.release();
});

test("watchdog: still frozen after the escape with a working guard = unresponsive; Page.enable hanging is bounded", async () => {
  const w = harness({ hang: [7], enableHangs: true });
  const t0 = Date.now();
  const g = await w.fn("guardTab")(7);
  assert.ok(Date.now() - t0 < 5000, "guardTab returns although Page.enable never answers");
  const e = await g.failed.then(() => null, (x) => x);
  assert.strictEqual(e.prompt, "unresponsive");
  await g.release();
});

test("file chooser: intercepted by the guard (never answered with a file) and the run stops", async () => {
  const w = harness();
  const g = await w.fn("guardTab")(7);
  await w.event(7, "Page.fileChooserOpened", { mode: "selectSingle" });
  assert.strictEqual(g.stopped, "file-chooser");
  assert.ok(!w.calls.some((c) => /FileChooser|setFileInputFiles/.test(c[0]) && c[0] !== "Page.setInterceptFileChooserDialog"), "no file is ever given");
  assert.ok(w.calls.some((c) => c[0] === "Page.setInterceptFileChooserDialog" && c[2].enabled === true));
  await g.release();
});

// Engine 10, click.capturePrompt (Comet's copy fallback window.prompt(msg, key)). The fake key is an obvious placeholder.
const FAKE_PROMPT_KEY = "kslab_" + "fake0".repeat(5);
const promptAt = (w, tabId, url, type = "prompt", defaultPrompt = FAKE_PROMPT_KEY) =>
  w.event(tabId, "Page.javascriptDialogOpening", { type, message: "Copy to clipboard: Ctrl+C, Enter", url, defaultPrompt });

test("capturePrompt: an armed prompt on the recipe's domains is captured once, Cancelled, and the run goes on", async () => {
  const w = harness();
  const g = await w.fn("guardTab")(7);
  const cap = w.fn("armPromptCapture")(7, ["example.com"]);
  assert.ok(cap && cap.armed);
  await promptAt(w, 7, "https://app.example.com/keys");
  assert.strictEqual(g.stopped, null, "the captured prompt doesn't stop the run");
  assert.deepStrictEqual(w.answers(), [false], "Cancelled, never accepted or filled");
  assert.strictEqual(cap.armed, false, "one prompt only");
  assert.deepStrictEqual([...w.fn("takePromptCapture")(7)], [FAKE_PROMPT_KEY]);
  // a second prompt (the capture is used up) stops the run like any unexpected prompt
  await promptAt(w, 7, "https://app.example.com/keys");
  assert.strictEqual(g.stopped, "prompt");
  await g.release();
  assert.strictEqual(g.capture, null, "the captured text doesn't outlive the run");
  assert.deepStrictEqual([...w.fn("takePromptCapture")(7)], []);
});

test("capturePrompt: never off the recipe's domains, never for confirm/alert, never unarmed or disarmed", async () => {
  for (const [label, arm, url, type, disarm] of [
    ["another domain", true, "https://evil.example.org/x", "prompt", false],
    ["a lookalike suffix", true, "https://notexample.com/x", "prompt", false],
    ["http", true, "http://app.example.com/keys", "prompt", false],
    ["a confirm", true, "https://app.example.com/keys", "confirm", false],
    ["not armed", false, "https://app.example.com/keys", "prompt", false],
    ["disarmed after the click", true, "https://app.example.com/keys", "prompt", true],
  ]) {
    const w = harness();
    const g = await w.fn("guardTab")(7);
    const cap = arm ? w.fn("armPromptCapture")(7, ["example.com"]) : null;
    if (disarm) w.fn("disarmPromptCapture")(cap);
    await promptAt(w, 7, url, type);
    assert.deepStrictEqual(w.answers(), [false], `${label}: Cancelled`);
    assert.strictEqual(g.stopped, type === "confirm" ? "confirm" : "prompt", `${label}: the run stops`);
    assert.deepStrictEqual([...w.fn("takePromptCapture")(7)], [], `${label}: nothing captured`);
    await g.release();
  }
});

test("capturePrompt: no guard attached = nothing armed (the prompt then stops the run as before)", async () => {
  const w = harness();
  assert.strictEqual(w.fn("armPromptCapture")(7, ["example.com"]), null);
});
