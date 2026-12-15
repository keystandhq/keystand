// Job supervision (docs/job-supervision.md): extension/background.js in a sandbox with a fake `chrome`, a fake keepalive
// WebSocket and a fake helper. Proves a job that never ends is abandoned at its deadline (not held forever), that the
// helper's abort and reload arrive over the socket even while the job loop is stuck, that the pulse tells the truth, and
// that an abandoned run can't act again. Time is compressed in the sandbox (a 90 s deadline is 90 ms) so the real
// deadlines are what is tested.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SPEED = 1000; // sandbox clock: setTimeout(f, ms) fires after ms / SPEED

function load({ fetchImpl, store: extra } = {}) {
  const store = { consent: { version: "automation-2" }, ...(extra || {}) };
  const calls = { reload: 0, detach: [], sent: [] };
  const pick = (k) => (k === null || k === undefined ? { ...store } : Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] });
  const tabs = new Map();
  const chrome = {
    storage: { local: { get: async (k) => pick(k), set: async (o) => Object.assign(store, o), remove: async (k) => { for (const x of Array.isArray(k) ? k : [k]) delete store[x]; } }, onChanged: { addListener: () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), reload: () => { calls.reload++; } },
    identity: { getProfileUserInfo: async () => ({ email: "me@example.com" }) },
    debugger: { onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach: async () => {}, detach: async (t) => { calls.detach.push(t.tabId); }, sendCommand: async () => ({}) },
    tabs: { get: async (id) => tabs.get(id), query: async () => [...tabs.values()], remove: async () => {}, create: async (o) => ({ id: 1, url: o.url }), update: async () => ({}), onUpdated: { addListener: () => {} } },
    windows: { getLastFocused: async () => ({ id: 1, focused: true }), update: async () => ({}) },
    scripting: { executeScript: async () => [{ result: null }] },
    permissions: { contains: async () => false },
  };
  class FakeSocket {
    constructor(url) { this.url = url; this.readyState = 1; FakeSocket.last = this; setTimeout(() => this.onopen && this.onopen(), 0); }
    send(m) { calls.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; }
  }
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, clearTimeout, clearInterval, Uint8Array, Uint32Array, atob, btoa, AbortSignal,
    setTimeout: (f, ms, ...a) => setTimeout(f, Math.ceil((ms || 0) / SPEED), ...a),
    setInterval: (f, ms, ...a) => { const t = setInterval(f, Math.max(1, Math.ceil((ms || 0) / SPEED)), ...a); t.unref(); return t; }, // repeating timers never hold the test process open
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, WebSocket: FakeSocket,
    fetch: fetchImpl || (async () => { throw new Error("helper down"); }),
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  const g = (name) => vm.runInContext(name, ctx);
  const set = (code) => vm.runInContext(code, ctx);
  return { ctx, store, calls, g, set, FakeSocket };
}
const never = () => new Promise(() => {});
const settle = (p) => p.then((v) => ({ ok: v }), (e) => ({ err: e }));

test("a job that never ends is abandoned at its deadline, with a clear error", async () => {
  const b = load();
  const t0 = Date.now();
  const r = await settle(b.g("superviseJob")({ id: "j1", cmd: "revoke", site: "maptiler", deadlineMs: 30000 }, never));
  assert.strictEqual(r.err.kind, "job-timeout");
  assert.match(r.err.message, /revoke gave up after 90 s/, "the helper's 30 s wait plus the 60 s grace");
  assert.ok(Date.now() - t0 < 2000, "sandbox time is compressed");
  assert.strictEqual(b.g("currentJob"), null, "the supervisor is free again");
});

test("without a deadline from the helper, a generous per-command backstop applies", async () => {
  const b = load();
  const r = await settle(b.g("superviseJob")({ id: "j2", cmd: "get" }, never));
  assert.match(r.err.message, /get gave up after 780 s/, "12 minutes plus the grace for a get run");
  const r2 = await settle(b.g("superviseJob")({ id: "j3", cmd: "snapshot" }, never));
  assert.match(r2.err.message, /snapshot gave up after 300 s/, "4 minutes plus the grace for anything else");
});

test("a job that finishes normally is not aborted later", async () => {
  const b = load();
  const r = await settle(b.g("superviseJob")({ id: "j4", cmd: "check", deadlineMs: 20000 }, async () => ({ data: { ok: 1 } })));
  assert.deepStrictEqual(r.ok, { data: { ok: 1 } });
  assert.strictEqual(b.g("abortCurrentJob")(null, "job-aborted", "x"), false, "nothing is running to abort");
  await new Promise((r2) => setTimeout(r2, 120)); // past the old deadline: no late rejection, no stray state
  assert.strictEqual(b.g("currentJob"), null);
});

test("abort by id stops the right job at once; another id leaves it running", async () => {
  const b = load();
  const p = settle(b.g("superviseJob")({ id: "j5", cmd: "revoke", site: "maptiler", deadlineMs: 120000 }, never));
  assert.strictEqual(b.g("abortCurrentJob")("some-other-job", "job-aborted", "x"), false);
  assert.strictEqual(b.g("currentJob").id, "j5", "still running");
  assert.strictEqual(b.g("abortCurrentJob")("j5", "job-aborted", "the caller stopped waiting"), true);
  const r = await p;
  assert.strictEqual(r.err.kind, "job-aborted");
  assert.match(r.err.message, /caller stopped waiting/);
});

test("an abandoned run can't act again: its tabs are refused, the debugger detached, the counters reset", async () => {
  const b = load();
  b.set("look.runs = 3; look.stop = true; runState.active = 2; runState.pastMint = 1; revokeBusy = {}; jobTabs.add(7); dbgAttached.add(7);");
  const p = settle(b.g("superviseJob")({ id: "j6", cmd: "revoke", deadlineMs: 60000 }, async () => { b.g("claimTab")(7); return never(); }));
  await new Promise((r) => setTimeout(r, 5));
  b.g("abortCurrentJob")("j6", "job-aborted", "stuck");
  await p;
  assert.strictEqual(b.g("stuckTabs").has(7), true, "refuseIfStuck now refuses anything in that tab");
  assert.throws(() => b.g("refuseIfStuck")(7), /nothing more runs in it/);
  assert.strictEqual(b.g("jobTabs").has(7), false);
  assert.deepStrictEqual(b.calls.detach, [7]);
  assert.strictEqual(b.g("revokeBusy"), false);
  assert.deepStrictEqual([b.g("look.runs"), b.g("look.stop"), b.g("runState.active"), b.g("runState.pastMint")], [0, false, 0, 0]);
});

test("a late answer from an abandoned job is swallowed (no unhandled rejection)", async () => {
  const b = load();
  let unhandled = 0;
  const on = () => { unhandled++; };
  process.on("unhandledRejection", on);
  let rejectLate;
  const p = settle(b.g("superviseJob")({ id: "j7", cmd: "revoke", deadlineMs: 10000 }, () => new Promise((_, rej) => { rejectLate = rej; })));
  b.g("abortCurrentJob")("j7", "job-aborted", "x");
  await p;
  rejectLate(new Error("the page finally answered"));
  await new Promise((r) => setTimeout(r, 30));
  process.off("unhandledRejection", on);
  assert.strictEqual(unhandled, 0);
});

test("asRun never takes the run counter below zero (an abandoned run's late finally)", async () => {
  const b = load();
  await b.g("asRun")("x", async () => { b.set("look.runs = 0"); }); // the supervisor already reset it
  assert.strictEqual(b.g("look.runs"), 0);
});

test("the pulse tells the truth: idle, then the job's id, command, site and start; always under the 512-byte limit", async () => {
  const b = load();
  assert.strictEqual(b.g("pulseState")().j, null, "idle");
  const p = settle(b.g("superviseJob")({ id: "a".repeat(32), cmd: "revoke", site: "maptiler", deadlineMs: 60000 }, never));
  const s = b.g("pulseState")();
  assert.deepStrictEqual([s.t, s.j.id, s.j.c, s.j.s], ["ka", "a".repeat(32), "revoke", "maptiler"]);
  assert.ok(Math.abs(s.j.at - Date.now()) < 1000);
  assert.ok(JSON.stringify(s).length < 200);
  b.g("abortCurrentJob")(null, "job-aborted", "x");
  await p;
  assert.strictEqual(b.g("pulseState")().j, null, "idle again");
});

test("pulseNow sends over the keepalive socket, and a job start and finish each send one at once", async () => {
  const b = load();
  const sock = new b.FakeSocket("ws://x"); // readyState 1
  b.set("kaSocket = null"); // set below through the sandbox's own binding
  vm.runInContext("var __s = null;", b.ctx);
  b.ctx.__s = sock;
  b.set("kaSocket = __s");
  const before = b.calls.sent.length;
  await b.g("superviseJob")({ id: "j8", cmd: "check", deadlineMs: 10000 }, async () => ({}));
  const pulses = b.calls.sent.slice(before).filter((m) => m.t === "ka");
  assert.strictEqual(pulses.length, 2, "one when the job starts, one when it ends");
  assert.strictEqual(pulses[0].j.id, "j8");
  assert.strictEqual(pulses[1].j, null);
});

test("control messages over the socket: abort lands while the loop is stuck; reload reloads; a ping is only answered", async () => {
  const b = load();
  const sock = new b.FakeSocket("ws://x");
  b.ctx.__s = sock; vm.runInContext("kaSocket = __s", b.ctx);
  const p = settle(b.g("superviseJob")({ id: "j9", cmd: "revoke", site: "maptiler", deadlineMs: 120000 }, never));
  const n = () => b.calls.sent.length;
  let before = n();
  b.g("onKeepaliveMessage")({ data: '{"t":"ping"}' });
  assert.strictEqual(b.calls.sent.length, before + 1, "a ping is answered with the pulse");
  assert.strictEqual(b.g("currentJob").id, "j9", "and changes nothing");
  b.g("onKeepaliveMessage")({ data: "not json at all" }); // garbage is ignored
  assert.strictEqual(b.g("currentJob").id, "j9");
  b.g("onKeepaliveMessage")({ data: JSON.stringify({ t: "abort", job: "j9", why: "the caller stopped waiting" }) });
  const r = await p;
  assert.strictEqual(r.err.kind, "job-aborted");
  before = b.calls.reload;
  b.g("onKeepaliveMessage")({ data: '{"t":"reload"}' });
  await new Promise((r2) => setTimeout(r2, 20));
  assert.strictEqual(b.calls.reload, before + 1);
});

test("a page call that never answers becomes an ordinary error after its deadline", async () => {
  const b = load();
  b.ctx.chrome.scripting.executeScript = () => never();
  const t0 = Date.now();
  const r = await settle(b.g("inPage")(5, function f() {}, null));
  assert.strictEqual(r.err.kind, "page-timeout");
  assert.match(r.err.message, /the page did not answer within 90 s/);
  assert.ok(Date.now() - t0 < 2000);
  b.ctx.chrome.scripting.executeScript = async () => [{ result: 42 }];
  assert.strictEqual(await b.g("inPage")(5, function f() {}, null), 42, "a call that answers is untouched");
});

test("the poll loop: a hung job is answered with job-timeout and the loop goes straight back to polling", async () => {
  const posted = [];
  const polls = [];
  let handedOut = false;
  const job = { id: "b".repeat(32), cmd: "info", site: "maptiler", args: {}, deadlineMs: 20000 };
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    const res = (status, body) => ({ status, ok: status < 400, json: async () => body ?? {}, text: async () => "" });
    if (u.endsWith("/next")) {
      polls.push(Date.now());
      if (!handedOut) { handedOut = true; return res(200, job); }
      if (posted.length) throw new Error("test over: stop the loop"); // after the answer, a poll then an exit
      await new Promise((r) => setTimeout(r, 5));
      return res(204);
    }
    if (u.endsWith("/result")) { posted.push(JSON.parse(opts.body)); return res(200); }
    return res(200);
  };
  const b = load({ fetchImpl, store: { nextToken: "t".repeat(64) } });
  vm.runInContext("handleNextJob = async () => new Promise(() => {});", b.ctx); // the job that never answers
  await new Promise((r) => setTimeout(r, 400)); // 80 s of sandbox time passes: the deadline is 20 s + 60 s grace
  assert.strictEqual(posted.length, 1, "the answer was posted");
  assert.strictEqual(posted[0].id, job.id);
  assert.strictEqual(posted[0].errorInfo.kind, "job-timeout");
  assert.strictEqual(posted[0].errorInfo.action, "info");
  assert.ok(polls.length >= 2, "and the loop polled again afterwards");
});
