// The emailed-code reader (background.js gmailFetch: the keystand.gmailCode step, the 8798 `gmail-code` job and the
// sign-in email-code route) against fixture Gmail pages, no network. The in-page functions are serialised and
// re-created here the way chrome.scripting does it, then run on a minidom page: a search list, and the one
// conversation the row opens. The code comes from the list snippet when it is there, else from the NEWEST message's
// body; nothing else in Gmail is clicked, and the body never leaves gmailFetch.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");

const SENDER = "donotreply@sender.example";
const ME = "me@example.org";
const dateTitle = (ms) => new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const listRow = ({ email = SENDER, name = "Sender", subject, snippet, at = Date.now() - 60000, thread = "18c0ffee12345678" }) =>
  ["tr", { class: "zA" },
    ["td", ["div", { class: "yW" }, ["span", { email }, name]]],
    ["td", ["div", { role: "link" }, ["span", { "data-legacy-thread-id": thread }, subject], ["span", " - " + snippet]]],
    ["td", { class: "xW" }, ["span", { title: dateTitle(at) }, "11:58"]]];
const listPage = (rows) => ["body", ["table", ["tbody", ...rows.map(listRow)]]];

// A conversation: messages oldest first; an expanded one has its body in div.a3s, a collapsed one only a header.
const threadPage = (msgs) => ["body", ["div", { role: "main" }, ["div", { role: "list" },
  ...msgs.map((m) => m.collapsed
    ? ["div", { role: "listitem" }, ["div", { class: "kv" }, "Sender  Use the code to sign in"]]
    : ["div", { role: "listitem" }, ["div", { class: "adn" }, ["span", { class: "gD", email: m.email || SENDER }, "Sender"], ["div", { class: "ii gt" }, ["div", { class: "a3s" }, ...m.body]]]])]]];

// The sign-in email whose list snippet has no code: the code sits in its own table cell (textContent would glue it
// to the words around it).
const signInBody = (code) => [
  ["style", ".x{color:#123456}"],
  ["table", ["tbody",
    ["tr", ["td", "Here's your one-time sign-in code"]],
    ["tr", ["td", ["span", code]]],
    ["tr", ["td", "Use the code to sign in. This code expires in 20 minutes."]]]],
  ["div", "Questions? Call 480-505-8877 any time. Order 7730 ships today."]];

// chrome.scripting serialises the function and runs it in the page: re-create it from its source in this realm
// (where minidom's document lives). Proves it is self-contained.
const inPage = (func) => vm.runInThisContext(`(${func.toString()})`);

function fakeGmail({ rows, thread, clickOpens = true }) {
  const gmailTab = { id: 9, windowId: 1, url: "", status: "complete" };
  const state = { page: "list", expanded: false, opened: false, hash: "" };
  const execs = [], removed = [];
  const show = () => {
    const msgs = state.expanded ? thread.map((m, i) => (i === thread.length - 1 ? { body: m.body } : m)) : thread;
    mini.install(state.page === "list" ? listPage(rows) : threadPage(msgs), { url: gmailTab.url });
    globalThis.location.hash = state.hash;
    if (state.page === "thread") { // a collapsed header expands its message when clicked
      for (const kv of document.querySelectorAll(".kv")) kv.addEventListener("click", () => { state.expanded = true; });
    }
    if (state.page === "list" && clickOpens) {
      for (const tr of document.querySelectorAll("tr.zA")) tr.addEventListener("click", () => { state.opened = true; });
    }
  };
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } }, // agreed to automation
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    // the profile's own Google account, shown in Gmail slot 0 (security review 2026-12-21 M7: only that slot is read)
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    tabs: {
      get: async () => gmailTab,
      create: async (o) => { gmailTab.url = o.url; state.hash = "#" + o.url.split("#")[1]; return gmailTab; },
      // the reader opens the inbox first, then moves the tab to its slot's search
      update: async (_id, o) => { if (o && o.url) { gmailTab.url = o.url; state.hash = "#" + o.url.split("#")[1]; state.page = "list"; } return gmailTab; },
      remove: async (id) => { removed.push(id); },
      query: async () => [gmailTab],
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      // the account check (which slot is the profile's) is answered first and not counted as a read of the mail
      if (o.func && o.func.name === "gmailAccount") return [{ result: ME }];
      execs.push(o.func && o.func.name);
      show();
      const result = inPage(o.func)(...(o.args || []));
      // the page reacts: a row click or a thread-id hash opens the conversation
      if (state.page === "list" && (state.opened || globalThis.location.hash !== state.hash)) {
        state.page = "thread";
        state.hash = globalThis.location.hash;
        gmailTab.url = gmailTab.url.split("#")[0] + state.hash;
      }
      return [{ result }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  // the person's switches (security review 2026-12-21 H3): a code needs email_codes, a link magic_links
  const fetch = (op) => vm.runInContext("gmailFetch", ctx)({ want: "code", since: 20, policy: { email_codes: true, magic_links: true }, ...op }, {});
  const job = (args) => vm.runInContext("handleNextJob", ctx)({ cmd: "gmailcode", args });
  return { fetch, job, execs, removed, state };
}

const BODY_ONLY = /one-time sign-in code|480-505|Order 7730|color/;

test("gmail code: in the list snippet -> read from the row, the conversation never opened", async () => {
  const g = fakeGmail({ rows: [{ subject: "Your verification code", snippet: "Your verification code is 482913" }], thread: [] });
  const out = await g.fetch({ from: "sender" });
  assert.strictEqual(out.code, "482913");
  assert.strictEqual(out.from, SENDER);
  assert.deepStrictEqual([...new Set(g.execs)], ["gmailSearchRows"], "no row opened, nothing clicked");
  assert.deepStrictEqual(g.removed, [9], "the Gmail tab is closed");
});

test("gmail code: only in the body -> that one conversation opened, the code read, the body never returned", async () => {
  const g = fakeGmail({
    rows: [{ subject: "Here's your one-time sign-in code", snippet: "Use the code to sign in. This code expires in 20 minutes" }],
    thread: [{ body: signInBody("615204") }],
  });
  const out = await g.fetch({ from: "sender", since: 20 });
  assert.strictEqual(out.code, "615204");
  assert.ok(!/480-505|Order 7730|color|This code expires/.test(JSON.stringify(out)), "no body or row text in the answer");
  assert.deepStrictEqual([...new Set(g.execs)], ["gmailSearchRows", "gmailOpenRow", "gmailOpenedSender", "gmailBodyText"], "the one row click and reads only");
  assert.deepStrictEqual(g.removed, [9], "the Gmail tab is closed afterwards");
});

test("gmail code: a 2-message thread -> the code of the newest message, never the older one", async () => {
  const rows = [{ subject: "Here's your one-time sign-in code", snippet: "Use the code to sign in." }];
  const both = fakeGmail({ rows, thread: [{ body: signInBody("111111") }, { body: signInBody("615204") }] });
  assert.strictEqual((await both.fetch({ from: "sender" })).code, "615204");
  // the newest is collapsed (the older one expanded): its header is clicked once, then its body is read
  const col = fakeGmail({ rows, thread: [{ body: signInBody("111111") }, { collapsed: true, body: signInBody("615204") }] });
  assert.strictEqual((await col.fetch({ from: "sender" })).code, "615204");
  assert.strictEqual(col.execs.filter((n) => n === "gmailExpandNewest").length, 1, "expanded once");
});

test("gmail code: the row click doesn't open it -> the same conversation by its thread id, no click", async () => {
  const g = fakeGmail({
    rows: [{ subject: "Here's your one-time sign-in code", snippet: "Use the code to sign in." }],
    thread: [{ body: signInBody("615204") }],
    clickOpens: false,
  });
  const out = await g.fetch({ from: "sender" });
  assert.strictEqual(out.code, "615204");
  assert.ok(g.execs.includes("gmailOpenThread"));
  assert.ok(g.state.hash.endsWith("/18c0ffee12345678"));
});

test("gmail code: wrong sender or too old -> not found, nothing opened", async () => {
  const wrong = fakeGmail({ rows: [{ email: "someone@else.example", name: "Someone", subject: "Your code", snippet: "Use the code to sign in." }], thread: [{ body: signInBody("615204") }] });
  await assert.rejects(wrong.fetch({ from: "sender" }), (e) => e.kind === "no-email");
  assert.ok(!wrong.execs.includes("gmailOpenRow"), "a message from someone else is never opened");
  const old = fakeGmail({ rows: [{ subject: "Your code", snippet: "Use the code to sign in.", at: Date.now() - 3 * 3600000 }], thread: [{ body: signInBody("615204") }] });
  await assert.rejects(old.fetch({ from: "sender", since: 20 }), (e) => e.kind === "no-email");
  assert.ok(!old.execs.includes("gmailOpenRow"), "a stale message is never opened");
  assert.deepStrictEqual([wrong.removed, old.removed], [[9], [9]]);
});

test("gmail code: a body with several numbers -> the one next to 'code'", async () => {
  const body = [["p", "Order 4411 shipped on 2026-12-07. Call 480-505-8877."], ["p", "Your verification code is"], ["p", ["b", "730215"]], ["p", "Ref 99887766"]];
  const g = fakeGmail({ rows: [{ subject: "Verify", snippet: "Verify your email" }], thread: [{ body }] });
  assert.strictEqual((await g.fetch({ from: "sender" })).code, "730215");
});

test("gmail code: a message with no code -> code null (found:false), nothing of the body returned", async () => {
  const g = fakeGmail({ rows: [{ subject: "Welcome", snippet: "Thanks for signing up" }], thread: [{ body: [["p", "Welcome aboard. Order 4411."]] }] });
  const out = await g.fetch({ from: "sender" });
  assert.strictEqual(out.code, null);
  assert.ok(!/aboard/.test(JSON.stringify(out)));
});

test("gmailcode job: refused whatever the sender; Gmail is never opened for a caller", async () => {
  for (const from of ["noreply@example.com", "github.com", "sender", ""]) {
    const g = fakeGmail({ rows: [{ subject: "Your code", snippet: "Your verification code is 482913" }], thread: [] });
    await assert.rejects(g.job({ from }), (e) => e.kind === "refused" && !/482913/.test(e.message), JSON.stringify(from));
    assert.deepStrictEqual(g.execs, [], "no Gmail tab was read");
  }
});

test("gmail code: the conversation that opened is from someone else -> refused, its body never read", async () => {
  const g = fakeGmail({
    rows: [{ subject: "Here's your one-time sign-in code", snippet: "Use the code to sign in." }],
    thread: [{ email: "attacker@evil.example", body: signInBody("999111") }],
  });
  await assert.rejects(g.fetch({ from: "sender" }), (e) => e.kind === "no-email" && /someone else/.test(e.message));
  assert.ok(!g.execs.includes("gmailBodyText"), "the body was not read");
  assert.deepStrictEqual(g.removed, [9]);
});
