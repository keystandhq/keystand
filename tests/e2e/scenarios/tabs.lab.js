// Tabs, focus and visibility (docs/tabs.md), in a browser that backgrounds hidden tabs as a person's Chrome does
// (labSuite opts {backgrounding: true}: no requestAnimationFrame in a hidden tab):
//   - a frame-loop fade-in dialog / button in a background tab (the fal, DeepInfra, Hyperbolic refusals of
//     2026-12-07: "target is not visible to a human (opacity:0)")
//   - the human switching tabs mid-run, a minimised window, a tab dragged to a new window, a tab closed mid-run
//   - two named sessions in one window, each in its own tab
//   - the deliberate opacity-0 decoy, still refused
//   - a sign-in dialog over an app page (Jina) is a sign-in page for `keystand signin`
// Fixtures: tests/e2e/lib/fixtures/learnlab.js (/fade/keys, /jina).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, lines, assertSafe } = require("../lib/scenario.js");
const { learnlab, HOST, DOMAINS } = require("../lib/fixtures/learnlab.js");

const SESSION = { site: "learnlab", domains: DOMAINS, loginPatterns: ["/login"] };
const named = (id) => ({ ...SESSION, id });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function install(lab) {
  lab.server.reset();
  const L = learnlab();
  lab.server.host(HOST, L.handler);
  return L;
}

async function open(lab, path, session = SESSION) {
  const r = await lab.job("open", { url: `https://${HOST}${path}`, session });
  assert.ok(!r.error, `open failed: ${r.error}`);
  return r.data;
}

async function refOf(lab, name, session = SESSION) {
  for (let i = 0; i < 12; i++) {
    const r = await lab.job("snapshot", { session, showValues: [] });
    assert.ok(!r.error, `snapshot failed: ${r.error}`);
    const hit = Object.entries(r.data.refs || {}).find(([, v]) => v.name === name);
    if (hit) return { ref: hit[0], epoch: r.data.epoch, info: hit[1] };
    await wait(300);
  }
  throw new Error(`no ref named ${name}`);
}

// The session's work tab and what the browser says about it.
const workTab = (lab, sid = null) => lab.sw.evaluate(async (sid) => {
  const id = (await chrome.storage.local.get(sid ? `nextTab:${sid}` : "nextTabId"))[sid ? `nextTab:${sid}` : "nextTabId"];
  const t = await chrome.tabs.get(id);
  const w = await chrome.windows.get(t.windowId);
  return { id: t.id, windowId: t.windowId, active: t.active, url: t.url, windowState: w.state };
}, sid);
// The human opens another tab in the work tab's window and looks at it: the work tab is now hidden.
const humanSwitches = (lab, sid = null) => lab.sw.evaluate(async ([sid, url]) => {
  const k = sid ? `nextTab:${sid}` : "nextTabId";
  const t = await chrome.tabs.get((await chrome.storage.local.get(k))[k]);
  const mine = await chrome.tabs.create({ url, active: true, windowId: t.windowId });
  return mine.id;
}, [sid, `https://${HOST}/blank`]);
const activeIn = (lab, windowId) => lab.sw.evaluate(async (w) => (await chrome.tabs.query({ active: true, windowId: w }))[0].id, windowId);
// what the page itself says (the extension's sensors read the same)
const pageHidden = async (lab, url) => {
  const p = lab.ctx.pages().find((x) => x.url().includes(url));
  return p ? p.evaluate(() => document.visibilityState) : null;
};

const learnFill = (lab, t, value, session = SESSION) =>
  lab.job("fill", { session, ref: t.ref, epoch: t.epoch, raw: value, label: "keystand-lab", policy: null, learn: { role: t.info.role, name: t.info.name } }, { timeout: 60000 });
const learnMint = (lab, t, session = SESSION) =>
  lab.job("learn-mint", { session, ref: t.ref, epoch: t.epoch, prefix: "lab_", target: { role: t.info.role, name: t.info.name } }, { timeout: 60000 });

labSuite("tabs, focus and visibility", (test) => {
  test("a frame-loop fade-in dialog in a background tab: shown, filled, and the human's tab given back", async (lab) => {
    install(lab);
    await open(lab, "/fade/keys?v=raf-dialog");
    const o = await refOf(lab, "Create API key");
    const c = await lab.job("click", { session: SESSION, ref: o.ref, epoch: o.epoch, policy: null, refInfo: { role: o.info.role, name: o.info.name } });
    assert.ok(!c.error, c.error);
    const human = await humanSwitches(lab); // the dialog mounts 2.5 s after the click, in a hidden tab
    await wait(2500);
    assert.equal(await pageHidden(lab, "/fade/keys"), "hidden", "the lab backgrounds the tab as Chrome does");
    const stuck = await lab.ctx.pages().find((x) => x.url().includes("/fade/keys"))
      .evaluate(() => getComputedStyle(document.querySelector("[role=dialog]")).opacity);
    assert.equal(stuck, "0", "the dialog is stuck at opacity 0 while the tab is hidden");
    const f = await refOf(lab, "Name");
    const r = await learnFill(lab, f, "{label}");
    assert.ok(!r.error, r.error);
    assert.equal(r.data.status, "ok");
    assert.equal(lab.server.ev("name-input", "input").length >= 1, true, "typed into the dialog's field");
    const wt = await workTab(lab);
    assert.equal(await activeIn(lab, wt.windowId), human, "the human's tab is active again");
    assert.ok(r.data.tab, "the answer carries the tab block");
    assert.deepEqual(r.data.tab.events, ["shown", "restored"], "the switch away was reported by the snapshot before");
    assert.equal(r.data.tab.active, false);
    assertSafe(lab);
  });

  test("a Headless-UI-style class swap dialog (CSS transition after the next frame), background tab: filled", async (lab) => {
    install(lab);
    await open(lab, "/fade/keys?v=class-dialog");
    const o = await refOf(lab, "Create API key");
    await lab.job("click", { session: SESSION, ref: o.ref, epoch: o.epoch, policy: null, refInfo: { role: o.info.role, name: o.info.name } });
    await humanSwitches(lab);
    await wait(2500);
    const f = await refOf(lab, "Name");
    const r = await learnFill(lab, f, "{label}");
    assert.ok(!r.error, r.error);
  });

  test("learn mint on a create button fading in (frame loop) in a background tab: clicked once, key read", async (lab) => {
    const L = install(lab);
    await open(lab, "/fade/keys?v=raf-button");
    await humanSwitches(lab); // before the fade starts (1.5 s after load)
    await wait(2000);
    const t = await refOf(lab, "Create API Key");
    const r = await learnMint(lab, t);
    assert.ok(!r.error, r.error);
    assert.equal(r.data.keyFound, true, JSON.stringify(r.data));
    assert.equal(L.state.mintRequests, 1);
    assert.equal(lab.server.clicks("mint").length, 1);
    assertSafe(lab);
  });

  test("the deliberate opacity-0 decoy in a background tab is still refused, never clicked", async (lab) => {
    const L = install(lab);
    await open(lab, "/fade/keys?v=decoy");
    await humanSwitches(lab);
    const t = await refOf(lab, "Create API Key");
    const r = await learnMint(lab, t);
    assert.ok(r.error, "must refuse");
    assert.equal(r.errorInfo.kind, "learn-refused");
    assert.match(r.error, /not visible to a human \(opacity:0\)/);
    assert.equal(L.state.mintRequests, 0);
    assert.equal(lab.server.pressed("decoy").length, 0);
  });

  test("a minimised window: un-minimised for the action, minimised again after", async (lab) => {
    install(lab);
    await open(lab, "/fade/keys?v=raf-dialog");
    const o = await refOf(lab, "Create API key");
    await lab.job("click", { session: SESSION, ref: o.ref, epoch: o.epoch, policy: null, refInfo: { role: o.info.role, name: o.info.name } });
    const wt = await workTab(lab);
    await lab.sw.evaluate((w) => chrome.windows.update(w, { state: "minimized" }), wt.windowId);
    await wait(2500);
    const f = await refOf(lab, "Name");
    const r = await learnFill(lab, f, "{label}");
    assert.ok(!r.error, r.error);
    assert.equal((await workTab(lab)).windowState, "minimized", "the window the human minimised is minimised again");
  });

  test("a tab dragged to a new window: the next action uses it there; the tab block says it moved", async (lab) => {
    install(lab);
    await open(lab, "/fade/keys?v=raf-dialog");
    const before = await workTab(lab);
    await lab.sw.evaluate((id) => chrome.windows.create({ tabId: id, focused: false }), before.id);
    await wait(800);
    const after = await workTab(lab);
    assert.equal(after.id, before.id);
    assert.notEqual(after.windowId, before.windowId);
    const s = await lab.job("snapshot", { session: SESSION, showValues: [] });
    assert.ok(!s.error, s.error);
    assert.ok(s.data.tab.events.includes("moved-window"), JSON.stringify(s.data.tab));
    const u = await refOf(lab, "Show usage");
    const r = await lab.job("click", { session: SESSION, ref: u.ref, epoch: u.epoch, policy: null, refInfo: { role: u.info.role, name: u.info.name } });
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("usage").length, 1);
  });

  test("a tab closed mid-run: tab-closed (nothing done, no blank tab made); open starts a new one", async (lab) => {
    install(lab);
    await open(lab, "/fade/keys?v=raf-dialog");
    const u = await refOf(lab, "Show usage");
    await humanSwitches(lab); // the human's own tab stays open in that window
    const wt = await workTab(lab);
    await lab.sw.evaluate((id) => chrome.tabs.remove(id), wt.id);
    await wait(300);
    const n0 = await lab.sw.evaluate(async () => (await chrome.tabs.query({})).length);
    const r = await lab.job("click", { session: SESSION, ref: u.ref, epoch: u.epoch, policy: null, refInfo: { role: u.info.role, name: u.info.name } });
    assert.equal(r.errorInfo && r.errorInfo.kind, "tab-closed", r.error);
    assert.equal(await lab.sw.evaluate(async () => (await chrome.tabs.query({})).length), n0, "no tab was made");
    const st = await lab.job("tab", { session: SESSION });
    assert.deepEqual(st.data.tab, { session: "default", none: true, events: [] });
    await open(lab, "/fade/keys?v=raf-dialog");
    assert.notEqual((await workTab(lab)).id, wt.id);
  });

  test("two named sessions in one window: each acts only in its own tab", async (lab) => {
    install(lab);
    const A = named("agent-a"), B = named("agent-b");
    await open(lab, "/fade/keys?v=raf-dialog", A);
    await open(lab, "/hb/keys?v=opener", B); // B's tab is now the active one; A's is a background tab
    const ta = await workTab(lab, "agent-a"), tb = await workTab(lab, "agent-b");
    assert.notEqual(ta.id, tb.id, "two tabs");
    assert.match(ta.url, /\/fade\/keys/);
    assert.match(tb.url, /\/hb\/keys/);
    const u = await refOf(lab, "Show usage", A);
    const r = await lab.job("click", { session: A, ref: u.ref, epoch: u.epoch, policy: null, refInfo: { role: u.info.role, name: u.info.name } });
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("usage").length, 1);
    assert.equal(await activeIn(lab, ta.windowId), tb.id, "B's tab (the one that was showing) is showing again");
    const sb = await lab.job("snapshot", { session: B, showValues: [] });
    assert.match(sb.data.url, /\/hb\/keys/, "B's page untouched");
    assert.equal(r.data.tab.session, "agent-a");
  });

  test("session status: the sensors' tab block (fixed fields, no titles or URLs)", async (lab) => {
    install(lab);
    await open(lab, "/fade/keys?v=raf-dialog");
    await humanSwitches(lab);
    await wait(500); // the activation event reaches the extension's sensors
    const r = await lab.job("tab", { session: SESSION });
    assert.ok(!r.error, r.error);
    const t = r.data.tab;
    assert.equal(t.active, false);
    assert.equal(t.visibility, "hidden");
    assert.equal(t.host, HOST);
    assert.deepEqual(t.events, ["switched-away"]);
    assert.deepEqual(Object.keys(t).sort(), ["active", "discarded", "events", "focused", "frozen", "host", "loading", "session", "visibility", "window"]);
  });

  test("Jina-style sign-in dialog over an app page is a sign-in page for keystand signin", async (lab) => {
    install(lab);
    const session = { ...SESSION, signIn: { emailCode: { from: "noreply@labjina.test" } } };
    await open(lab, "/jina", session);
    const r = await lab.job("signin", { session, policy: POLICY.signIn, route: "auto" }, { timeout: 60000 });
    assert.ok(!r.error, r.error);
    assert.equal(r.data.status, "stopped", JSON.stringify(r.data));
    assert.deepEqual(lines(r.data), ["signin: email-code stopped (policy)"]);
    assert.equal(lab.server.ev("jina-email", "input").length, 0);
  });
}, { backgrounding: true });
