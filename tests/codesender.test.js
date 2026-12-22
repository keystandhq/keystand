// Emailed-code sender discovery (extension/signin.js signInCodeSender / signInGmailRows, background.js
// signInCodeDiscover; docs/agent-sign-in.md "Finding the code's sender"): with no sender named, the code is taken only
// from exactly one message received after the run's own send-code press whose sender or subject names the site, with
// exactly one code-shaped token in its subject or list snippet. Fixture Gmail result lists on minidom, no network,
// no real inbox. Nothing in Gmail is opened or clicked; only the code and the sender's domain leave.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

const SITE = "kimi", DOMAINS = ["platform.kimi.test", "moonshot.test"];
const dateTitle = (ms) => new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

// Gmail's result-list markup: the sender span (email + name), subject in .bog, the snippet in .y2, the date's title.
const row = ({ email = "noreply@mail.moonshot.test", name = "Kimi", subject = "Kimi verification code", snippet = "Your code is 482913. It expires in 10 minutes.", at, spam = false }) =>
  ["tr", { class: "zA" },
    ["td", ["div", { class: "yW" }, ["span", { email, name, class: "zF" }, name]]],
    ["td", ["div", { role: "link" },
      ...(spam ? [["div", { class: "ar as" }, "Spam"]] : []),
      ["div", { class: "y6" }, ["span", { class: "bog" }, ["span", subject]]],
      ["span", { class: "y2" }, " - " + snippet]]],
    ["td", { class: "xW" }, ["span", { title: dateTitle(at) }, "11:58"]]];
const page = (rows) => ["body", ["div", { role: "main" }, ["table", ["tbody", ...rows.map(row)]]]];
const GMAIL = "https://mail.google.com/mail/u/0/#search/placeholder";

// The press a moment ago (at the start of its minute, so the fixtures' minute-precision dates stay on the right side).
const NOW = Date.now();
const PRESS = NOW - (NOW % 60000) + 1000;
const read = (rows) => { mini.install(page(rows), { url: GMAIL }); return S.signInGmailRows(); };
const decide = (rows, o = {}) => S.signInCodeSender(read(rows).rows, { site: SITE, domains: DOMAINS, sentAt: PRESS, now: PRESS + 30000, ...o });

test("discover: the row reader returns sender(s), name, subject, snippet and date, and clicks nothing", () => {
  mini.install(page([{ at: PRESS + 20000 }]), { url: GMAIL });
  const out = S.signInGmailRows();
  assert.strictEqual(out.signedIn, true);
  assert.deepStrictEqual(Object.keys(out.rows[0]).sort(), ["at", "emails", "name", "snippet", "subject"]);
  assert.deepStrictEqual(out.rows[0].emails, ["noreply@mail.moonshot.test"]);
  assert.strictEqual(out.rows[0].subject, "Kimi verification code");
  assert.ok(out.rows[0].snippet.startsWith("Your code is"), "the snippet without Gmail's leading dash");
  assert.ok(Number.isFinite(out.rows[0].at));
});

test("discover: one message from the site after the press -> its code and the sender's domain (never the address)", () => {
  const r = decide([{ at: PRESS + 20000 }, { email: "news@shop.example", name: "Shop", subject: "Sale", snippet: "Order 7730 ships", at: PRESS + 10000 }]);
  assert.deepStrictEqual(r, { code: "482913", sender: "mail.moonshot.test" });
  // the site named only in the sender's address
  assert.deepStrictEqual(decide([{ name: "Platform", subject: "Verification", email: "no-reply@kimi.test", at: PRESS + 5000 }]), { code: "482913", sender: "kimi.test" });
  // the code only in the subject
  assert.deepStrictEqual(decide([{ subject: "651204 is your Kimi code", snippet: "Use it to sign in.", at: PRESS + 5000 }]).code, "651204");
});

test("discover: two messages that name the site -> code-sender-ambiguous, nothing taken", () => {
  const r = decide([{ at: PRESS + 20000 }, { subject: "Welcome to Kimi", snippet: "Thanks for joining", at: PRESS + 25000 }]);
  assert.deepStrictEqual(r, { reason: "code-sender-ambiguous" });
});

test("discover: a message from before the press -> not taken (no-code)", () => {
  assert.deepStrictEqual(decide([{ at: PRESS - 5 * 60000 }]), { reason: "no-code" });
  // and an undated row is never taken either
  mini.install(page([{ at: PRESS + 20000 }]), { url: GMAIL });
  const rows = S.signInGmailRows().rows.map((r) => ({ ...r, at: null }));
  assert.deepStrictEqual(S.signInCodeSender(rows, { site: SITE, domains: DOMAINS, sentAt: PRESS, now: PRESS + 30000 }), { reason: "no-code" });
  // nor one far beyond the window
  assert.deepStrictEqual(decide([{ at: PRESS + 20 * 60000 }], { now: PRESS + 21 * 60000 }), { reason: "no-code" });
});

test("discover: the search is inbox only, so a message in Spam is never even listed (the rows decide the rest)", () => {
  assert.deepStrictEqual(decide([{ at: PRESS + 20000 }]), { code: "482913", sender: "mail.moonshot.test" });
});

test("discover: a message that doesn't name the site -> no-code (another service's code is never taken)", () => {
  const r = decide([{ email: "noreply@other-service.example", name: "Other", subject: "Your verification code", snippet: "Your code is 482913", at: PRESS + 20000 }]);
  assert.deepStrictEqual(r, { reason: "no-code" });
  // a free-mail sender that names the site in its display name is a person, not the site
  const fm = decide([{ email: "kimi.fan" + "@" + "gmail.com", name: "Kimi", at: PRESS + 20000 }]);
  assert.deepStrictEqual([fm.reason, fm.final], ["no-code", true]);
});

test("discover: two codes in one message -> code-sender-ambiguous; none -> no-code (final, the body is never opened)", () => {
  assert.deepStrictEqual(decide([{ snippet: "Your code is 482913 (request 77310021)", at: PRESS + 20000 }]), { reason: "code-sender-ambiguous" });
  const none = decide([{ snippet: "Use the code in this email to sign in", at: PRESS + 20000 }]);
  assert.deepStrictEqual(none, { reason: "no-code", final: true });
  // the same code in subject and snippet is one code
  assert.strictEqual(decide([{ subject: "Kimi code 482913", snippet: "Your code is 482913", at: PRESS + 20000 }]).code, "482913");
});

test("discover: site labels are the site name and each domain's registrable label, minus generic words", () => {
  assert.deepStrictEqual(S.signInSiteLabels("kimi", ["platform.kimi.test", "moonshot.test"]), ["kimi", "moonshot"]);
  assert.deepStrictEqual(S.signInSiteLabels("acme", ["app.acme.co.uk", "api.github.com"]), ["acme"]);
  assert.deepStrictEqual(S.signInSiteLabels("x", ["x.ai"]), []);
  assert.deepStrictEqual(S.signInCodeSender([], { site: "x", domains: ["x.ai"], sentAt: PRESS }), { reason: "no-code" });
  assert.strictEqual(S.signInSenderDomain("Person.Name@Mail.Moonshot.TEST"), "mail.moonshot.test");
  assert.strictEqual(S.signInSenderDomain("not a domain"), null);
});

test("events: the sender event carries a domain only", () => {
  assert.strictEqual(S.signInEvent("sender", { domain: "noreply@mail.moonshot.test" }).line, "sender: mail.moonshot.test");
  assert.strictEqual(S.signInEvent("sender", { domain: "<script>" }), null);
  assert.ok(S.SIGNIN_REASONS.includes("code-sender-ambiguous"));
});

test("signInPage: with discover and email_codes, the email route runs without a sender; without, it stops", () => {
  const LOGIN = "https://platform.kimi.test/login";
  const form = ["body", ["h1", "Sign in"], ["form", ["input", { type: "email", name: "email" }], ["button", { type: "submit", id: "go" }, "Send code"]]];
  const pol = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: false, sso_providers: [] };
  const go = (extra) => {
    mini.install(form, { url: LOGIN });
    const clicks = [];
    for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => clicks.push(b.id));
    return { res: S.signInPage({ where: "site", profile: "me@example.com", providers: [], listed: [], domains: ["kimi.test"], policy: pol, tried: {}, ...extra }), clicks };
  };
  const on = go({ discover: true });
  assert.deepStrictEqual([on.res.route, on.res.outcome, on.clicks], ["email-code", "clicked", ["go"]]);
  const off = go({ discover: true, policy: { ...pol, email_codes: false } });
  assert.deepStrictEqual(off.clicks, [], "email_codes off: nothing typed or pressed");
  const no = go({});
  assert.deepStrictEqual(no.clicks, [], "neither a sender nor discovery: the email route doesn't start");
});

// background.js trySignIn with a fake chrome: the run's tab answers from a script, the Gmail tab is a minidom page.
async function discoverRun({ rows, policy, recipeSignIn, gmailFetchRows, host = "platform.moonshot.test" }) {
  const runTab = { id: 7, windowId: 1, url: `https://${host}/login`, status: "complete" };
  const gmailTab = { id: 9, windowId: 1, url: "", status: "complete" };
  const created = [], removed = [], gmailCalls = [], typed = [];
  let step = 0, pressAt = 0;
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: "me@example.com" }) },
    cookies: { getAll: async () => [] },
    tabs: {
      get: async (id) => (id === 9 ? gmailTab : runTab),
      create: async (o) => { gmailTab.url = o.url; created.push(o); return gmailTab; },
      update: async (id) => (id === 9 ? gmailTab : runTab),
      reload: async () => {},
      remove: async (id) => { removed.push(id); },
      query: async () => [runTab],
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      const name = o.func && o.func.name;
      if (o.target.tabId === 9) {
        gmailCalls.push(name);
        if (name === "gmailSearchRows") { // the named-sender search (gmailFetch): nothing from that sender
          mini.install(page(gmailFetchRows || []), { url: GMAIL });
          return [{ result: vm.runInThisContext(`(${o.func.toString()})`)(null) }];
        }
        mini.install(page(rows(pressAt)), { url: GMAIL });
        return [{ result: vm.runInThisContext(`(${o.func.toString()})`)(...(o.args || [])) }];
      }
      if (name === "signInPage") {
        const a = o.args[0];
        step++;
        if (a.code) { typed.push(a.code); runTab.url = `https://${host}/console/api-keys`; return [{ result: { route: "email-code", outcome: "filled" } }]; }
        if (!a.tried.email) { pressAt = Date.now(); return [{ result: a.emailCode || a.discover ? { route: "email-code", outcome: "clicked" } : { route: "none", outcome: "stopped", reason: "no-route" } }]; }
        return [{ result: { route: "email-code", outcome: "need-code" } }];
      }
      return [{ result: null }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  const log = [];
  const recipe = { site: SITE, domains: ["kimi.test", "moonshot.test"], startUrl: "https://platform.kimi.test/console", ...(recipeSignIn ? { signIn: recipeSignIn } : {}) };
  const ok = await vm.runInContext("trySignIn", ctx)(7, recipe, policy || { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: false, sso_providers: [] }, log, "email");
  return { ok, log, lines: log.filter((e) => e.event !== "signin-step").map((e) => e.line), created, removed, gmailCalls, typed };
}

test("background discover: no sender named -> the one site message after the press gives the code; the sender's domain is an event", async () => {
  const r = await discoverRun({ rows: (at) => [{ at: at + 1000 }, { email: "news@shop.example", name: "Shop", subject: "Sale", snippet: "Order 7730", at: at + 1000 }] });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.typed, ["482913"]);
  assert.deepStrictEqual(r.lines, ["sender: mail.moonshot.test", "signin: email-code ok"]);
  const q = decodeURIComponent(r.created[0].url.split("#search/")[1].replace(/\+/g, " "));
  assert.match(q, /^in:inbox -in:spam -in:trash after:\d+$/, "inbox only (never Spam), after the press, no sender filter");
  assert.strictEqual(r.created[0].active, false, "a background tab");
  assert.deepStrictEqual([...new Set(r.gmailCalls)], ["signInGmailRows"], "the result list only: no row opened, nothing clicked");
  assert.deepStrictEqual(r.removed, [9], "the Gmail tab is closed");
  assert.ok(!/Order 7730|Your code is|Sale/.test(JSON.stringify(r.log)), "no mail text in the events");
});

test("background discover: two candidates or wrong site -> stopped with a fixed reason, nothing typed", async () => {
  const two = await discoverRun({ rows: (at) => [{ at: at + 1000 }, { subject: "Welcome to Kimi", snippet: "Hello", at: at + 1000 }] });
  assert.deepStrictEqual([two.ok, two.typed, two.lines], [false, [], ["signin: email-code stopped (code-sender-ambiguous)"]]);
  const none = await discoverRun({ rows: (at) => [{ email: "noreply@other.example", name: "Other", subject: "Your code", at: at + 1000 }] });
  assert.deepStrictEqual([none.ok, none.typed, none.lines], [false, [], ["signin: email-code stopped (no-code)"]]);
  assert.deepStrictEqual(none.removed, [9]);
});

test("background discover: the named sender showed nothing -> discovery after the press; email_codes off -> no Gmail at all", async () => {
  const named = await discoverRun({ recipeSignIn: { emailCode: { from: "moonshot.example" } }, gmailFetchRows: [{ email: "news@shop.example", name: "Shop", subject: "Sale", snippet: "Order 7730", at: Date.now() }], rows: (at) => [{ at: at + 1000 }] });
  assert.deepStrictEqual([named.ok, named.typed], [true, ["482913"]]);
  assert.ok(named.lines.includes("sender: mail.moonshot.test"));
  const off = await discoverRun({ policy: { sign_in: true, sign_up: true, accept_terms: true, email_codes: false, magic_links: false, sso_providers: [] }, rows: (at) => [{ at: at + 1000 }] });
  assert.deepStrictEqual([off.ok, off.typed, off.created], [false, [], []]);
});

test("background discover: a code from another domain than the page's is never typed", async () => {
  const r = await discoverRun({ host: "platform.kimi.test", rows: (at) => [{ at: at + 1000 }] });
  assert.deepStrictEqual([r.ok, r.typed], [false, []]);
});
