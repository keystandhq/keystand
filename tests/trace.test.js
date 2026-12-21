// A browser run's trace for the CLI's anonymous usage event (extension/trace.js; docs/telemetry.md): fixed page-kind
// words, the route, the stop reason, milliseconds and small counts. No browser, no network. The values are checked
// again by the helper and the CLI (src/core/telemetry_schema.ts cleanTrace; tests/deno/telemetry_test.ts).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const X = require("../extension/trace.js");

const ME = "agent.user@example.com";
const SENDER = "login@example.com";
const MAGIC = "https://app.example.com/auth/magic?token=placeholder";

test("tracePage: only listed words, no repeat of the last one, at most 20", () => {
  const tr = X.traceNew(0);
  for (const k of ["login", "login", "https://app.example.com/login", "Login", "provider-chooser", "me@example.com", "signed-in"]) X.tracePage(tr, k);
  assert.deepStrictEqual(tr.pages, ["login", "provider-chooser", "signed-in"]);
  for (let i = 0; i < 50; i++) X.tracePage(tr, i % 2 ? "keys-page" : "create-dialog");
  assert.strictEqual(tr.pages.length, X.TRACE_MAX_PAGES);
  X.tracePage(null, "login"); // an untraced run: nothing happens
});

test("traceRouteOf: one word per route; an unknown provider is sso-other; anything else is nothing", () => {
  assert.deepStrictEqual(
    [["sso", "google"], ["chooser", "github"], ["consent", "microsoft"], ["sso", "okta"], ["sso", null], ["email-code"], ["magic-link"], ["autofill"], ["none"], ["terms"], ["https://x"]]
      .map(([r, p]) => X.traceRouteOf(r, p)),
    ["sso-google", "sso-github", "sso-microsoft", "sso-other", "sso-other", "email-code", "magic-link", "autofill", "none", null, null],
  );
});

test("tracePageOf: the page kind from where the routine was and what it answered", () => {
  const P = (where, r, hint) => X.tracePageOf(where, r, hint);
  assert.strictEqual(P("site", null), "page-error");
  assert.strictEqual(P("site", { route: "sso", outcome: "clicked", provider: "google" }), "login");
  assert.strictEqual(P("site", { route: "sso", outcome: "clicked" }, { signup: true }), "signup");
  assert.strictEqual(P("site", { route: "email-code", outcome: "clicked" }), "login");
  assert.strictEqual(P("site", { route: "email-code", outcome: "need-code" }), "email-code-form");
  assert.strictEqual(P("site", { route: "email-code", outcome: "filled" }, { boxes: true }), "code-boxes");
  assert.strictEqual(P("site", { route: "magic-link", outcome: "need-link" }), "magic-link-sent");
  assert.strictEqual(P("site", { route: "terms", outcome: "clicked" }), "terms");
  assert.strictEqual(P("provider", { route: "chooser", outcome: "clicked" }), "provider-chooser");
  assert.strictEqual(P("provider", { route: "consent", outcome: "clicked" }), "provider-consent");
  assert.strictEqual(P("provider", { route: "none", outcome: "stopped", reason: "passkey" }), "provider-passkey");
  assert.strictEqual(P("provider", { route: "none", outcome: "stopped", reason: "phone" }), "provider-2fa");
  assert.strictEqual(P("site", { route: "none", outcome: "stopped", reason: "authenticator" }), "2fa");
  assert.strictEqual(P("site", { route: "none", outcome: "stopped", reason: "captcha" }), "captcha");
  assert.strictEqual(P("site", { route: "none", outcome: "stopped", reason: "payment", signal: "card-field" }), "paywall");
  assert.strictEqual(P("site", { route: "autofill", outcome: "stopped", reason: "password-empty" }), "password-form");
  assert.strictEqual(P("provider", { route: "chooser", outcome: "stopped", reason: "provider-password" }), "provider-login");
  assert.strictEqual(P("site", { route: "none", outcome: "stopped", reason: "no-route" }), "unknown");
  for (const w of ["site", "provider"]) {
    for (const r of [{ route: "sso", outcome: "clicked" }, { route: "x", outcome: "y", reason: "z" }, { outcome: "stopped", reason: "https://x" }]) {
      assert.ok(X.TRACE_PAGES.includes(P(w, r, {})), "always a listed word");
    }
  }
});

test("traceOut: page kinds, route, stop, milliseconds and capped counts; the run's tabs are let go", () => {
  const tr = X.traceNew(1000);
  X.traceBind(tr, 7);
  assert.strictEqual(X.traceAt(7), tr);
  X.traceLogin(tr, 2000);
  X.traceAdd(tr, "mailMs", 4000);
  X.traceAdd(tr, "humanMs", -5);
  X.traceAdd(tr, "url", 5);
  X.traceSignedIn(tr, 9000);
  tr.route = "email-code";
  tr.steps = 99;
  tr.retries = 2;
  const out = X.traceOut(tr);
  assert.deepStrictEqual(out, { pages: ["signed-in"], route: "email-code", stop: null, signin_ms: 7000, mail_ms: 4000, human_ms: null, steps: 40, retries: 2 });
  assert.strictEqual(X.traceAt(7), null);
  assert.deepStrictEqual(Object.keys(out).sort(), ["human_ms", "mail_ms", "pages", "retries", "route", "signin_ms", "steps", "stop"]);
});

// background.js trySignIn with a fake chrome and a trace bound to the run's tab (the magic-link route: scripted page
// answers, a Gmail tab): the trace gets fixed words and numbers only, never the link, the sender or a URL.
async function run({ links, landing, trace = true }) {
  const runTab = { id: 7, windowId: 1, url: "https://app.example.com/login/check-email", status: "complete" };
  const gmailTab = { id: 9, windowId: 1, url: "", status: "complete" };
  const calls = [];
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    tabs: {
      get: async (id) => (id === 9 ? gmailTab : runTab),
      create: async (o) => { gmailTab.url = o.url; return gmailTab; },
      update: async (id, o) => { if (o.url && id === 7) runTab.url = landing || o.url; return id === 9 ? gmailTab : runTab; },
      remove: async () => {},
      query: async () => [runTab],
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      const name = o.func && o.func.name;
      calls.push([o.target.tabId, name]);
      if (name === "signInPage") return [{ result: runTab.url.includes("check-email") ? { route: "magic-link", outcome: "need-link" } : { route: "none", outcome: "stopped", reason: "no-route" } }];
      if (name === "signInPageHints") return [{ result: { signup: false, boxes: false } }];
      // the strict magic-link reader (security review 2026-12-21 H4, M7): the profile's own account slot, a dated search
      // row whose every participant is the sender, the one row opened, then its newest message (sender, date, links)
      const at = Date.now() - 30000;
      if (name === "gmailAccount") return [{ result: ME }];
      if (name === "gmailSearchRows") return [{ result: { signedIn: true, rows: [{ email: SENDER, emails: [SENDER], at, thread: "abcdef0123", text: "Sign in" }] } }];
      if (name === "gmailOpenRow") return [{ result: true }];
      if (name === "gmailOpenedMessage") return [{ result: { who: SENDER, at, links } }];
      return [{ result: null }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  const tr = trace ? vm.runInContext("traceNew()", ctx) : null;
  if (tr) vm.runInContext("traceBind", ctx)(tr, 7);
  const recipe = { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys", signIn: { emailCode: { from: SENDER, since: 10 } } };
  const log = [];
  const ok = await vm.runInContext("trySignIn", ctx)(7, recipe, { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: true, sso_providers: ["google"] }, log);
  return { ok, out: tr ? JSON.parse(JSON.stringify(vm.runInContext("traceOut", ctx)(tr))) : null, calls }; // out of the vm realm
}

test("background trySignIn, traced: the magic-link route signs in -> its page kinds, route, mail time, steps", async () => {
  const r = await run({ links: [{ href: MAGIC, text: "Sign in" }], landing: "https://app.example.com/dashboard" });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.out.pages, ["magic-link-sent", "signed-in"]);
  assert.strictEqual(r.out.route, "magic-link");
  assert.strictEqual(r.out.stop, null);
  assert.ok(r.out.steps >= 1 && Number.isInteger(r.out.signin_ms));
  const s = JSON.stringify(r.out);
  for (const bad of ["token", "example.com", "http", SENDER, ME]) assert.ok(!s.includes(bad), `no ${bad} in the trace`);
});

test("background trySignIn, traced: a stop -> its fixed reason; untraced runs never look at the page for it", async () => {
  const r = await run({ links: [{ href: MAGIC, text: "a" }, { href: "https://app.example.com/auth/magic?token=other", text: "b" }] });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual([r.out.pages, r.out.route, r.out.stop], [["magic-link-sent"], "magic-link", "links-several"]);
  const plain = await run({ links: [{ href: MAGIC, text: "Sign in" }], landing: "https://app.example.com/dashboard", trace: false });
  assert.strictEqual(plain.ok, true);
  assert.ok(!plain.calls.some((c) => c[1] === "signInPageHints"), "no extra page read without a trace");
});

test("signInPageHints: self-contained (serialised into the page): two booleans", () => {
  const src = X.signInPageHints.toString();
  assert.ok(!/\b(chrome|traceTabs|TRACE_PAGES|fetch)\b/.test(src), "uses nothing outside itself but the page");
});
