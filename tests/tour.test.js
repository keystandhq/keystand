// The first-run tour in the extension (docs/cli.md "The first-run tour"): extension/tour.js (the view logic), step 4 of
// welcome.html / welcome.js, the popup banner, and background.js's two reads (the tour status from the helper's
// /ext/settings, the tour audio from /ext/tour/audio; nothing else is fetched, nothing carries a key).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT = path.join(__dirname, "..", "extension");
const read = (f) => fs.readFileSync(path.join(EXT, f), "utf8");

// ---- tour.js on its own
function tourCtx() {
  const ctx = vm.createContext({ atob });
  vm.runInContext(read("tour.js"), ctx);
  return (code) => vm.runInContext(code, ctx);
}
const S = (tour, extra = {}) => ({ paired: true, tour, ...extra });
const T = (o) => ({ state: "not-started", stage: null, site: null, keys: 0, firstTime: true, result: null, ...o });

test("tourView: waits until paired, then offers the choice", () => {
  const run = tourCtx();
  const v = (s) => JSON.parse(JSON.stringify(run(`tourView(${JSON.stringify(s)})`)));
  assert.strictEqual(v(null).phase, "wait");
  assert.strictEqual(v({ paired: false, tour: T({}) }).phase, "wait");
  assert.strictEqual(v(S(null)).phase, "wait", "an older helper sends no tour");
  assert.deepStrictEqual([v(S(T({}))).phase, v(S(T({}))).banner], ["choose", true]);
});

test("tourView: progress follows the stage; failures say what to do; done collapses and carries the result", () => {
  const run = tourCtx();
  const v = (s) => JSON.parse(JSON.stringify(run(`tourView(${JSON.stringify(s)})`)));
  const g = v(S(T({ state: "in-progress", stage: "getting-key", site: "deepgram" })));
  assert.deepStrictEqual([g.phase, g.steps], ["progress", ["active", "todo", "todo"]]);
  const d = v(S(T({ state: "in-progress", stage: "demo" })));
  assert.deepStrictEqual(d.steps, ["done", "active", "todo"]);
  const nh = v(S(T({ state: "in-progress", stage: "needs-human" })));
  assert.ok(nh.phase === "choose" && nh.note.includes("keystand tour"));
  const df = v(S(T({ state: "in-progress", stage: "demo-failed" })));
  assert.ok(df.note.includes("delivered and works"));
  const done = v(S(T({ state: "done", stage: "done", result: { kind: "weather", line: "It's 11°C." } })));
  assert.deepStrictEqual([done.phase, done.banner, done.result.line], ["done", false, "It's 11°C."]);
  assert.deepStrictEqual(done.steps, ["done", "done", "done"]);
});

test("tourBytes decodes the helper's base64 audio", () => {
  const run = tourCtx();
  assert.deepStrictEqual(Array.from(run(`tourBytes(${JSON.stringify(Buffer.from([0x49, 0x44, 0x33, 1]).toString("base64"))})`)), [0x49, 0x44, 0x33, 1]);
});

test("the two commands and the agent line are the ones the CLI has", () => {
  const run = tourCtx();
  assert.strictEqual(run("TOUR_CMD.deepgram"), "keystand tour deepgram");
  assert.strictEqual(run("TOUR_CMD.weatherapi"), "keystand tour weather");
  const html = read("welcome.html");
  assert.ok(html.includes("<code id=\"tour-cmd-deepgram\">keystand tour deepgram</code>"));
  assert.ok(html.includes("<code id=\"tour-cmd-weather\">keystand tour weather</code>"));
  assert.ok(html.includes("Hear your agent talk") && html.includes("Ask your agent about the weather"));
  assert.ok(html.includes("Then run keystand tour."), "the install prompt ends with the tour (the last command)");
  assert.ok(html.includes('src="tour.js"') && read("popup.html").includes('src="tour.js"'));
});

// ---- the setup page, with a stub DOM
function page(status) {
  const els = {};
  const listeners = {};
  const el = (id) => els[id] ||= {
    id, textContent: "", hidden: false, disabled: false, dataset: {}, classes: new Set(),
    classList: { toggle(c, on) { (on === undefined ? !els[id].classes.has(c) : on) ? els[id].classes.add(c) : els[id].classes.delete(c); }, add() {}, remove() {} },
    setAttribute() {}, addEventListener(t, f) { listeners[id + ":" + t] = f; },
  };
  const sent = [];
  const chrome = {
    runtime: { id: "x", sendMessage: async (m) => { sent.push(m); return m.type === "status" ? status : { ok: true, audio: Buffer.from([0x49, 0x44, 0x33, 1, 2, 3]).toString("base64") }; } },
    storage: { local: { set: async () => {}, remove: async () => ({}) } },
  };
  let played = 0;
  const audio = el("tour-audio");
  audio.play = async () => { played++; };
  const blobs = [];
  const ctx = vm.createContext({
    document: { getElementById: el, querySelectorAll: () => [] },
    navigator: { platform: "MacIntel", userAgent: "" },
    chrome, setInterval: () => 0, setTimeout: () => 0, console, atob, Blob: class { constructor(p, o) { blobs.push([p, o]); } },
    URL: { createObjectURL: () => "blob:fake" },
  });
  vm.runInContext(read("tour.js"), ctx);
  vm.runInContext(read("welcome.js"), ctx);
  return { els, ctx, sent, listeners, played: () => played, blobs };
}
const settle = () => new Promise((r) => setImmediate(r));
const base = { consent: { version: "automation-2" }, nextServer: true, paired: true };

test("welcome step 4: before pairing it waits; after, the two cards show; no key text anywhere", async () => {
  let p = page({ ...base, paired: false, tour: null });
  await settle();
  assert.strictEqual(p.els["tour-wait"].hidden, false);
  assert.strictEqual(p.els["tour-ask"].hidden, true);
  p = page({ ...base, tour: T({}) });
  await settle();
  assert.strictEqual(p.els["tour-ask"].hidden, false);
  assert.strictEqual(p.els["tour-wait"].hidden, true);
  assert.strictEqual(p.els["ready"].hidden, true);
  assert.strictEqual(p.els["steps"].hidden, false);
});

test("welcome step 4: live progress while the CLI works", async () => {
  const p = page({ ...base, tour: T({ state: "in-progress", stage: "demo", site: "deepgram" }) });
  await settle();
  assert.strictEqual(p.els["tour-progress"].hidden, false);
  assert.ok(p.els["prog-1"].classes.has("done") && p.els["prog-2"].classes.has("active") && !p.els["prog-3"].classes.has("done"));
});

test("welcome: done collapses to the ready panel; the weather line shows; no Play button", async () => {
  const p = page({ ...base, tour: T({ state: "done", stage: "done", site: "weatherapi", keys: 1, result: { kind: "weather", line: "It's 11°C and cloudy in Chicago." } }) });
  await settle();
  assert.strictEqual(p.els["ready"].hidden, false);
  assert.strictEqual(p.els["steps"].hidden, true);
  assert.strictEqual(p.els["tour-line"].hidden, false);
  assert.strictEqual(p.els["tour-line"].textContent, "It's 11°C and cloudy in Chicago.");
  assert.strictEqual(p.els["tour-play-row"].hidden, true);
  p.listeners["show-steps:click"]();
  assert.strictEqual(p.els["steps"].hidden, false, "the steps are one click away");
});

test("welcome: done with audio shows Play; the click fetches the mp3 through the background and plays it", async () => {
  const p = page({ ...base, tour: T({ state: "done", stage: "done", site: "deepgram", keys: 1, result: { kind: "audio" } }) });
  await settle();
  assert.strictEqual(p.els["tour-play-row"].hidden, false);
  assert.strictEqual(p.els["tour-line"].hidden, true);
  await p.listeners["tour-play:click"]();
  assert.ok(p.sent.some((m) => m.type === "tour-audio"));
  assert.strictEqual(p.played(), 1);
  assert.strictEqual(p.blobs[0][1].type, "audio/mpeg");
  assert.strictEqual(p.els["tour-audio"].src, "blob:fake");
  await p.listeners["tour-play:click"](); // the second press doesn't fetch again
  assert.strictEqual(p.sent.filter((m) => m.type === "tour-audio").length, 1);
  assert.strictEqual(p.played(), 2);
});

// ---- background.js: the reads
function bg(fetchImpl) {
  const fetched = [];
  const listeners = {};
  const store = { consent: { version: "automation-2", at: "2026-12-07T10:00:00.000Z" }, nextToken: "ab".repeat(32) };
  const ev = (name) => ({ addListener: (f) => { listeners[name] = f; } });
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async () => {} } },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {}, getBadgeText: async () => "", setIcon: async () => {}, setTitle() {} },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { onStartup: ev("startup"), onInstalled: ev("installed"), onMessage: ev("message"), onUpdateAvailable: ev("u"), getManifest: () => ({ version: "1.0.0" }), id: "fakeid" },
    debugger: { onEvent: ev("e"), onDetach: ev("d"), attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
    identity: { getProfileUserInfo: async () => ({ email: "" }) },
    tabs: { get: async () => ({}), create: async () => ({}), update: async () => ({}), query: async () => [], remove: async () => {}, onUpdated: ev("t"), onRemoved: ev("r") },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async () => [{ result: null }], registerContentScripts: async () => {}, getRegisteredContentScripts: async () => [], unregisterContentScripts: async () => {} },
    permissions: { contains: async () => false },
    contentSettings: { popups: { get: async () => ({ setting: "block" }), set: async () => {}, clear: async () => {} } },
  };
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" },
    fetch: async (url, o) => { fetched.push([String(url), o]); if (!String(url).includes("/ext/tour/audio")) throw new Error("helper down"); return fetchImpl(String(url), o); },
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(read(f), ctx, { filename: f }); };
  vm.runInContext(read("background.js"), ctx, { filename: "background.js" });
  return { ctx, fetched: () => fetched, listeners, fn: (n) => vm.runInContext(n, ctx) };
}
const json = (o, status = 200) => ({ ok: status < 400, status, json: async () => o });

test("background: cleanTour keeps only the fixed fields; firstTime = not done and no keys", () => {
  const b = bg(async () => { throw new Error("down"); });
  const clean = (s) => JSON.parse(JSON.stringify(b.fn("cleanTour")(s)));
  assert.strictEqual(clean(null), null);
  assert.strictEqual(clean({ tour: { state: "weird" } }), null);
  const c = clean({ tour: { state: "in-progress", stage: "demo", site: "evil", at: "x" }, keys: 0, tourResult: { kind: "weather", line: "L".repeat(500), extra: "k" } });
  assert.deepStrictEqual(Object.keys(c).sort(), ["firstTime", "keys", "result", "site", "stage", "state"]);
  assert.deepStrictEqual([c.site, c.firstTime, c.result.line.length], [null, true, 300]);
  assert.strictEqual(clean({ tour: { state: "done" }, keys: 2 }).firstTime, false);
  assert.strictEqual(clean({ tour: { state: "not-started" }, keys: 1 }).firstTime, false);
  assert.deepStrictEqual(clean({ tour: { state: "done" }, tourResult: { kind: "audio", audio: true } }).result, { kind: "audio" });
  assert.strictEqual(clean({ tour: { state: "done" }, tourResult: { kind: "audio", audio: false } }).result, null);
});

test("background: the tour audio is one GET to the helper's /ext/tour/audio with the pairing token; our own pages only", async () => {
  const b = bg(async (url) => url.includes("/ext/tour/audio") ? json({ type: "audio/mpeg", audio: "SUQz" }) : json({}, 404));
  const reply = () => new Promise((resolve) => {
    const keep = b.listeners.message({ type: "tour-audio" }, { id: "fakeid" }, resolve);
    void keep;
  });
  const r = await reply();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, audio: "SUQz" });
  const call = b.fetched().find((f) => f[0].includes("/ext/tour/audio"));
  assert.ok(call[0].startsWith("http://127.0.0.1:"));
  assert.strictEqual(call[1].headers["X-Keystand-Token"], "ab".repeat(32));
  const web = await new Promise((resolve) => b.listeners.message({ type: "tour-audio" }, { tab: { id: 1 }, id: "fakeid" }, resolve));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(web)), { ok: false });
  const wrong = bg(async () => json({ type: "text/html", audio: "SUQz" }));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await new Promise((resolve) => wrong.listeners.message({ type: "tour-audio" }, { id: "fakeid" }, resolve)))), { ok: false });
});
