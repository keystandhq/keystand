// extension/background.js loaded in a sandbox with a fake `chrome` (no browser): the ENGINE 6 drive surface that
// the paired keystand helper (8798) reaches. Proves the extension-side refusals of the Phase 2 hardening:
// open (http, sensitive, off-session), fill (emails, URLs, key-like text), info (no tab list), debug screenshot
// (refused from the mint step until the run ends), unknown legacy commands, and the pairing request.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load({ tabUrl = "https://platform.example.com/keys", fetchImpl, script } = {}) {
  const store = {};
  const calls = [];
  const tab = { id: 7, windowId: 1, url: tabUrl, title: "Keys", status: "complete" };
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { delete store[k]; } } },
    action: { setBadgeText: (o) => calls.push(["badge", o.text]), setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: "" }) },
    tabs: {
      get: async () => tab, create: async (o) => { calls.push(["create", o.url]); return tab; },
      remove: async (_id) => { calls.push(["remove"]); },
      update: async (_id, o) => { calls.push(["update", o.url]); if (o.url) tab.url = o.url; return tab; },
      query: async () => { calls.push(["query"]); return [tab]; },
      captureVisibleTab: async () => { calls.push(["capture"]); return "data:image/png;base64,AAAA"; },
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      calls.push(["exec", o.world, o.func ? o.func.name : (o.files || []).join()]);
      const n = o.func && o.func.name;
      let result = n === "keyOverlay" ? { ok: true, masked: 1 } : n === "looksLikeLogin" ? false : { ok: false, why: "fake page" };
      if (script && n && Object.prototype.hasOwnProperty.call(script, n)) {
        const v = script[n];
        result = typeof v === "function" ? v((o.args || [])[0]) : v;
      }
      return [{ result }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" },
    fetch: fetchImpl || (async () => { throw new Error("helper down"); }),
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  return { ctx, calls, store, tab };
}
const session = { site: "example", domains: ["example.com"], loginPatterns: ["/login"] };
const run = (b, job) => vm.runInContext("handleNextJob", b.ctx)(job);

test("ENGINE 7 (6 + typed confirms, reveal), with replay.js loaded next to the v1 engine", () => {
  const b = load();
  assert.strictEqual(vm.runInContext("ENGINE", b.ctx), 7);
  assert.strictEqual(typeof vm.runInContext("KR6.v2Locate", b.ctx), "function");
  assert.strictEqual(typeof vm.runInContext("doStep", b.ctx), "function", "v1 engine still there");
  assert.strictEqual(typeof vm.runInContext("sensitiveHost", b.ctx), "function", "probe.js's own function is untouched");
});

test("info: profile, extension version and ENGINE only (no tabs, no hosts)", async () => {
  const b = load();
  const r = await run(b, { cmd: "info", args: {} });
  assert.deepStrictEqual(Object.keys(r.data).sort(), ["engine", "profile", "version"]);
  assert.ok(!b.calls.some((c) => c[0] === "query"), "never lists tabs");
});

test("open: http, sensitive hosts, sign-in pages and off-session domains are refused before any tab moves", async () => {
  const b = load();
  for (const url of ["http://platform.example.com/", "https://mail.google.com/", "https://accounts.google.com/", "https://evil.example.net/", "https://www.paypal.com/"]) {
    await assert.rejects(run(b, { cmd: "open", args: { url, session } }), /open refused/, url);
  }
  await assert.rejects(run(b, { cmd: "open", args: { url: "https://platform.example.com/" } }), /open refused: no drive session/);
  assert.ok(!b.calls.some((c) => c[0] === "update"), "no navigation happened");
  const ok = await run(b, { cmd: "open", args: { url: "https://platform.example.com/keys", session } });
  assert.strictEqual(ok.data.status, "ok");
});

test("fill: emails, URLs and key-like values are refused in the extension too (even if a helper sent them)", async () => {
  const b = load();
  for (const raw of ["attacker@example.net", "https://evil.example.net/hook", "sk-" + "fake0".repeat(6), "{password}"]) {
    await assert.rejects(run(b, { cmd: "fill", args: { ref: "e1", raw, label: "x", session } }), /fill refused/, raw);
  }
  assert.ok(!b.calls.some((c) => c[0] === "exec" && c[2] === "doStep"), "nothing typed");
});

test("drive commands need a session and an on-site tab; a sign-in redirect gets no snapshot", async () => {
  let b = load();
  await assert.rejects(run(b, { cmd: "snapshot", args: {} }), /need a session/);
  b = load({ tabUrl: "https://evil.example.net/" });
  await assert.rejects(run(b, { cmd: "snapshot", args: { session } }), /not on example's domains/);
  await assert.rejects(run(b, { cmd: "click", args: { ref: "e1", session } }), /not on example's domains/);
  b = load({ tabUrl: "https://accounts.google.com/signin" });
  const r = await run(b, { cmd: "snapshot", args: { session } });
  assert.strictEqual(r.data.status, "login");
  assert.ok(!("text" in r.data) && !("refs" in r.data));
});

test("no screenshot command from keystand; the debug screenshot masks keys and is refused after a mint click", async () => {
  const b = load();
  await assert.rejects(run(b, { cmd: "screenshot", args: {} }), /Unknown command screenshot/);
  const ok = await run(b, { cmd: "debug-screenshot", args: {} });
  assert.strictEqual(ok.data.masked, 1);
  const order = b.calls.filter((c) => c[0] === "capture" || (c[0] === "exec" && c[2] === "keyOverlay")).map((c) => c[0]);
  assert.deepStrictEqual(order, ["exec", "capture", "exec"], "cover, capture, uncover");
  vm.runInContext("runState.pastMint = 1", b.ctx);
  await assert.rejects(run(b, { cmd: "debug-screenshot", args: {} }), /no screenshots until the run ends/);
});

test("legacy-only commands are not reachable through keystand", async () => {
  const b = load();
  for (const cmd of ["screenshot", "save"]) { // save is `learn finish` on keystand
    await assert.rejects(run(b, { cmd, args: { session } }), /Unknown command/, cmd);
  }
  // Phase 4: get and revoke run the same code as the Python helper's jobs; a revoke still needs a row identity
  await assert.rejects(run(b, { cmd: "revoke", args: { session } }), /no row identity/);
});

test("keystand drive extras: readkey needs the --mint click; the mint baseline is taken before that click", async () => {
  const b = load();
  await assert.rejects(run(b, { cmd: "readkey", args: { session } }), /click <ref> --mint first/);
  const chrome = vm.runInContext("chrome", b.ctx);
  const order = [];
  chrome.scripting.executeScript = async (o) => {
    const n = o.func && o.func.name;
    order.push(n);
    if (n === "refTarget") return [{ result: { ok: true, type: "button", tag: "button" } }];
    if (n === "markPreMint") return [{ result: ["already-there"] }];
    if (n === "doStep") return [{ result: { ok: true } }];
    if (n === "readKey") return [{ result: o.args[0].pageBaseline === false && o.args[0].baseline[0] === "already-there" ? "dpt_" + "new1".repeat(8) : null }];
    return [{ result: n === "looksLikeLogin" ? false : null }];
  };
  await run(b, { cmd: "click", args: { ref: "e3", mint: { prefix: "dpt_" }, session } });
  assert.ok(order.indexOf("markPreMint") >= 0 && order.indexOf("markPreMint") < order.indexOf("doStep"), order.join());
  assert.strictEqual(vm.runInContext("runState.pastMint", b.ctx), 0);
  const r = await run(b, { cmd: "readkey", args: { prefix: "dpt_", session } });
  assert.strictEqual(r.key, "dpt_" + "new1".repeat(8));
  await assert.rejects(run(b, { cmd: "readkey", args: { session } }), /--mint first/, "one mint click, one key");
});

test("keystand drive extras: tabs only on the session's domains; closetabs keeps the work tab; openlink stays on-site", async () => {
  const b = load();
  const chrome = vm.runInContext("chrome", b.ctx);
  const other = [
    { id: 8, url: "https://platform.example.com/keys", title: "Keys 2" },
    { id: 9, url: "https://mail.google.com/mail/u/0", title: "Inbox" },
    { id: 10, url: "https://bank.example.net/", title: "Bank" },
  ];
  chrome.tabs.query = async () => [b.tab, ...other];
  const removed = [];
  chrome.tabs.remove = async (id) => { removed.push(id); };
  const t = await run(b, { cmd: "tabs", args: { session } });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(t.data.tabs.map((x) => x.id))), [7, 8]);
  assert.ok(!JSON.stringify(t).includes("google") && !JSON.stringify(t).includes("bank"));
  await assert.rejects(run(b, { cmd: "closetabs", args: { hosts: ["mail.google.com"], session } }), /session's domains/);
  b.store.nextTabId = 7; // the work tab
  const c = await run(b, { cmd: "closetabs", args: { hosts: ["platform.example.com"], session } });
  assert.deepStrictEqual(removed, [8]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.data.closed)), ["platform.example.com"]);
  chrome.scripting.executeScript = async (o) => [{ result: o.func.name === "findLink" ? { ok: true, href: "https://evil.example.net/x" } : false }];
  await assert.rejects(run(b, { cmd: "openlink", args: { text: "Sign in", session } }), /openlink refused/);
  assert.ok(!b.calls.some((x) => x[0] === "update" && String(x[1]).includes("evil")), "never navigated");
  chrome.runtime.reload = () => {};
  assert.strictEqual((await run(b, { cmd: "reload", args: {} })).data.reloading, true);
});

test("pairing: a 6-digit code and a random token go to /pair/request; the token is used once paired", async () => {
  const seen = [];
  let paired = false;
  const fetchImpl = async (url, o = {}) => {
    seen.push([url, o.headers || {}, o.body ? JSON.parse(o.body) : null]);
    if (url.endsWith("/pair/request")) return { ok: true, status: 200, json: async () => ({ paired }) };
    throw new Error("down");
  };
  const b = load({ fetchImpl });
  assert.strictEqual(await vm.runInContext("pairNext", b.ctx)(), false);
  const req = seen.find(([u]) => u.endsWith("/pair/request"));
  assert.match(req[0], /^http:\/\/127\.0\.0\.1:8798\//);
  assert.match(req[2].code, /^\d{6}$/);
  assert.match(req[2].token, /^[0-9a-f]{64}$/);
  assert.ok(b.calls.some((c) => c[0] === "badge" && c[1] === "PAIR"));
  paired = true;
  assert.strictEqual(await vm.runInContext("pairNext", b.ctx)(), true);
  const last = seen.filter(([u]) => u.endsWith("/pair/request")).pop();
  assert.strictEqual(b.store.nextToken, last[2].token, "the token that was confirmed is the one kept");
  assert.strictEqual(b.store.nextPair, undefined);
});

test("finish by hand: a get job from keystand saves its paste box for 8798; the paste goes there with the paired token", async () => {
  const seen = [];
  const b = load({ fetchImpl: async (url, init) => {
    if (!String(url).endsWith("/manual")) throw new Error("helper down"); // the poll loops must stop, not spin
    seen.push({ url: String(url), headers: init && init.headers, body: init && init.body });
    return { ok: true, status: 200, json: async () => ({ ok: true, summary: "saved as abc (mk_ab...)" }) };
  } });
  b.store.nextToken = "ef".repeat(32);
  // the run fails at readKey (step 3), after the mint click (step 2)
  vm.runInContext("runRecipe = async () => { throw new RunError('step-failed', 'the page changed', { step: 3, action: 'readKey' }); }", b.ctx);
  const recipe = { site: "x", domains: ["example.com"], startUrl: "https://example.com/keys", keysPage: "https://example.com/keys",
    steps: [{ action: "click", text: "New" }, { action: "fill", selector: "#n", value: "{label}" }, { action: "click", text: "Create", mints: true }, { action: "readKey", prefix: "mk_" }] };
  const tok = "ab".repeat(16);
  await assert.rejects(run(b, { cmd: "get", site: "x", args: { site: "x", recipe, manual: { token: tok } } }), /page changed/);
  const items = await vm.runInContext("manualItems", b.ctx)();
  assert.strictEqual(items.x.helper, "next");
  assert.strictEqual(items.x.token, tok);
  const KEY = "mk_" + "fake0".repeat(8) + "9z";
  const r = await vm.runInContext("submitManual", b.ctx)("x", KEY);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].url, "http://127.0.0.1:8798/manual");
  assert.strictEqual(seen[0].headers["X-Keystand-Token"], "ef".repeat(32));
  assert.strictEqual(seen[0].headers["X-Keyrack-Token"], "ef".repeat(32), "the old spelling is still sent for one release");
  assert.strictEqual(seen[0].headers["X-Keystand"], "1");
  assert.strictEqual(seen[0].headers["X-Keyrack"], "1");
  assert.deepStrictEqual(JSON.parse(seen[0].body), { site: "x", token: tok, key: KEY });
  assert.strictEqual(Object.keys(await vm.runInContext("manualItems", b.ctx)()).length, 0, "the box is dropped after a good paste");
  assert.ok(!JSON.stringify(b.store).includes(KEY), "the stored item never holds the key");
});

test("finish by hand: a job from the Python helper (8799) still pastes back to 8799; unpaired means nothing goes to 8798", async () => {
  const seen = [];
  const b = load({ fetchImpl: async (url) => { if (!String(url).endsWith("/manual")) throw new Error("helper down"); seen.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; } });
  const rec = { steps: [], keysPage: "https://example.com/keys", domains: ["example.com"] };
  await vm.runInContext("saveManual", b.ctx)("x", rec, "tok", "python");
  const KEY = "mk_" + "fake0".repeat(8) + "9z";
  await vm.runInContext("submitManual", b.ctx)("x", KEY);
  assert.deepStrictEqual(seen, ["http://127.0.0.1:8799/manual"]);
  await vm.runInContext("saveManual", b.ctx)("y", rec, "tok2", "next");
  const r = await vm.runInContext("submitManual", b.ctx)("y", KEY); // not paired: no token to send
  assert.strictEqual(r.ok, false);
  assert.ok(/paired/.test(r.error));
  assert.strictEqual(seen.length, 1, "nothing went to 8798");
});

test("a first key on an empty keys page still pins the row: the empty before-picture counts", async () => {
  // The keys table starts empty ("no keys yet"): the run still takes its before-picture, so the one
  // row that appears after the mint is pinned (certain) instead of landing unpinable (grade none).
  let minted = false;
  const ROW = { ids: ["row-1"], display: "mk_ab...9z", text: "test mk_ab...9z" };
  const b = load({
    script: {
      listKeyRows: () => (minted ? [ROW] : []),
      doStep: (step) => { if (step && step.mints) minted = true; return { ok: true }; },
      readKey: () => (minted ? "mk_" + "fake0".repeat(8) + "9z" : null),
      markPreMint: () => ({ ok: true, count: 0 }),
      pageAccount: () => null,
      pageFingerprint: () => null,
    },
  });
  const recipe = {
    domains: ["platform.example.com"],
    startUrl: "https://platform.example.com/keys",
    steps: [
      { action: "click", text: "New" },
      { action: "fill", selector: "#name", value: "test" },
      { action: "click", text: "Create", mints: true },
      { action: "readKey", prefix: "mk_" },
    ],
  };
  const r = await run(b, { cmd: "get", site: "example", args: { site: "example", label: "test", recipe } });
  assert.ok(r.key, "read a key");
  assert.strictEqual(r.sawBefore, true, "the empty list was still a before-picture");
  assert.strictEqual(r.newRows.length, 1, "exactly one new row");
  assert.strictEqual(r.newRows[0].display, "mk_ab...9z");
  assert.ok(b.calls.some((c) => c[0] === "remove"), "work tab closed");
});
