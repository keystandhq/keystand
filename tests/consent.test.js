// Chrome Web Store readiness (docs/store-listing.md): the real extension/background.js under a fake `chrome`.
// - Nothing happens before the person agreed to automation on welcome.html: no pairing, no jobs, no runs, no Gmail.
// - That one consent covers reading emailed codes (the CLI's email_codes / magic_links settings are the switches).
// - The toolbar shows one state at a glance (icon variant + badge), and the setup page lists the disclosure.
// - No always-on content scripts: net-hook/clipboard-hook are registered on demand for the sites Keystand runs on
//   (never Gmail or the sign-in providers); recorder.js is injected into the recording tab only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT = path.join(__dirname, "..", "extension");

function load(seed = {}, opt = {}) {
  const store = { ...seed };
  const calls = [];
  const registered = [];
  let fetched = 0;
  const tab = { id: 3, windowId: 1, url: "https://app.example.com/keys", status: "complete" };
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { for (const x of [].concat(k)) delete store[x]; } } },
    action: { setBadgeText: (o) => calls.push(["badge", o.text]), setBadgeBackgroundColor: () => {}, getBadgeText: async () => "",
      setIcon: async (o) => { calls.push(["icon", o.path[16]]); }, setTitle: (o) => calls.push(["title", o.title]) },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "1.0.1" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: "" }) },
    tabs: {
      get: async () => tab, create: async (o) => { calls.push(["create", o.url]); return tab; },
      update: async (_id, o) => { calls.push(["update", o.url]); return tab; }, query: async () => [tab], remove: async () => {},
    },
    windows: { update: async () => ({}) },
    scripting: {
      executeScript: async (o) => { calls.push(["exec", o.world || "ISOLATED", o.func ? o.func.name : (o.files || []).join()]); return [{ result: null }]; },
      registerContentScripts: async (list) => { registered.splice(0, registered.length, ...list); },
      getRegisteredContentScripts: async () => registered.slice(),
      unregisterContentScripts: async () => { registered.length = 0; },
    },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" },
    fetch: async () => { fetched++; throw new Error("helper down"); },
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx, { filename: f }); };
  let src = fs.readFileSync(path.join(EXT, "background.js"), "utf8");
  // opt.fast: sleeps clamped to 5 ms (as tests/revoke_ext_realrun.test.js): the waits are the same, only shorter
  if (opt.fast) src = src.replace("const sleep = (ms) => new Promise((r) => setTimeout(r, ms));", "const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)));");
  vm.runInContext(src, ctx, { filename: "background.js" });
  return { ctx, calls, store, registered, fetched: () => fetched };
}
const AGREED = { consent: { version: "automation-4", at: "2026-12-07T10:00:00.000Z", termsVersion: "2026-12-07" } };
const recipe = { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys", steps: [{ action: "readKey" }] };

test("manifest: Keystand at deno.json's version, no always-on content scripts, no feed host", () => {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  assert.strictEqual(m.name, "Keystand");
  assert.strictEqual(m.version, JSON.parse(require("node:fs").readFileSync(__dirname + "/../deno.json", "utf8")).version);
  assert.strictEqual(m.content_scripts, undefined);
  assert.deepStrictEqual(m.host_permissions, ["<all_urls>"]);
  assert.ok(m.permissions.includes("debugger"), "debugger can't be optional in Chrome");
  for (const p of m.permissions) assert.ok(["tabs", "scripting", "storage", "alarms", "identity", "identity.email", "debugger", "contentSettings"].includes(p), p);
  // every permission is justified in docs/store-listing.md
  const doc = fs.readFileSync(path.join(__dirname, "..", "docs", "store-listing.md"), "utf8");
  for (const p of [...m.permissions, ...(m.optional_permissions || []), ...m.host_permissions]) assert.ok(doc.includes("`" + p + "`"), `store-listing.md justifies ${p}`);
});

test("before consent: no pairing or job polling, runs and Gmail refused", async () => {
  const b = load();
  await vm.runInContext("pollNextLoop", b.ctx)();
  await new Promise((r) => setTimeout(r, 50)); // the loops started at load finish too
  assert.strictEqual(b.fetched(), 0, "the helper is never contacted");
  assert.ok(b.calls.some((c) => c[0] === "badge" && c[1] === "!"));
  await assert.rejects(vm.runInContext("runRecipe", b.ctx)("example", { recipe }), (e) => e.kind === "needs-consent");
  await assert.rejects(vm.runInContext("gmailFetch", b.ctx)({ from: "x@example.com", since: 10 }), (e) => e.kind === "needs-consent");
  assert.ok(!b.calls.some((c) => c[0] === "create" || c[0] === "update"), "no tab opened");
  assert.ok(b.calls.some((c) => c[0] === "icon" && c[1] === "icons/icon-off-16.png"), "the grey icon until agreed");
  // the pre-1.0 welcome page doesn't count
  const old = load({ consentedAt: "2026-12-01T00:00:00Z", textVersion: "welcome-2" });
  assert.strictEqual(await vm.runInContext("consented", old.ctx)(), false);
  // automation-2 added the debugger-bar line (2026-12-12): every earlier consent asks once more
  const v1 = load({ consent: { version: "automation-1" } });
  assert.strictEqual(await vm.runInContext("consented", v1.ctx)(), false);
  // automation-4 (2026-12-21) names the Gmail read: automation-2 and automation-3 ask once more (decided by the maintainer)
  const v4 = load({ consent: { version: "automation-4" } });
  assert.strictEqual(await vm.runInContext("consented", v4.ctx)(), true);
  assert.strictEqual(vm.runInContext("CONSENT_VERSION", load().ctx), "automation-4");
  const split = load({ consent: { version: "disclosure-1" }, gmailConsent: { version: "gmail-1", on: true } });
  assert.strictEqual(await vm.runInContext("consented", split.ctx)(), false);
});

test("an older agreement (automation-2/3) asks again: runs and Gmail refused with a renew reason until agreed", async () => {
  for (const v of ["automation-2", "automation-3"]) {
    const b = load({ consent: { version: v, at: "2026-12-17T10:00:00.000Z", termsVersion: "2026-12-17" } });
    assert.strictEqual(await vm.runInContext("consented", b.ctx)(), false, v);
    assert.strictEqual(await vm.runInContext("consentRenew", b.ctx)(), true, v);
    await vm.runInContext("pollNextLoop", b.ctx)();
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(b.fetched(), 0, "the helper is never contacted until renewed");
    await assert.rejects(vm.runInContext("runRecipe", b.ctx)("example", { recipe }),
      (e) => e.kind === "needs-consent" && /agree again/.test(e.message) && /Gmail/.test(e.message));
    await assert.rejects(vm.runInContext("gmailFetch", b.ctx)({ from: "x@example.com", since: 10 }), (e) => e.kind === "needs-consent");
    // the record is kept (not deleted), so the setup page and the popup can say it needs renewing
    assert.strictEqual(b.store.consent.version, v);
    // renewed: works
    b.store.consent = { version: "automation-4", at: "2026-12-21T10:00:00.000Z", termsVersion: "2026-12-17" };
    assert.strictEqual(await vm.runInContext("consented", b.ctx)(), true);
    assert.strictEqual(await vm.runInContext("consentRenew", b.ctx)(), false);
  }
  // never agreed at all is not "renew"
  assert.strictEqual(await vm.runInContext("consentRenew", load().ctx)(), false);
});

test("one consent covers emailed codes: no separate Gmail switch; without consent Gmail is never opened", async () => {
  const none = load();
  const m0 = await vm.runInContext("signInMagicLinkFetch", none.ctx)({ from: "x@example.com" }, ["example.com"]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(m0)), { reason: "policy" });
  assert.ok(!none.calls.some((c) => c[0] === "create"), "Gmail never opened before consent");
  const b = load(AGREED);
  assert.strictEqual(vm.runInContext("typeof gmailConsented", b.ctx), "undefined");
  // agreed and email_codes on: Gmail opens (on the inbox first: this fake profile has no address, so no slot is its own
  // and nothing is searched)
  await assert.rejects(vm.runInContext("gmailFetch", b.ctx)({ from: "x@example.com", since: 10, timeout: 10, policy: { email_codes: true } }), (e) => e.kind === "needs-login");
  assert.ok(b.calls.some((c) => c[0] === "create" && /^https:\/\/mail\.google\.com\//.test(c[1])));
});

test("toolbar: one state at a glance, from the facts (pure), painted as icon + badge + tooltip", async () => {
  const b = load(AGREED);
  const st = (f) => vm.runInContext("toolbarState", b.ctx)({ consent: true, next: null, paired: false, runs: 0, ...f });
  assert.strictEqual(st({ consent: false, runs: 2 }).state, "consent", "nothing before consent");
  assert.strictEqual(st({ next: false }).state, "setup");
  assert.strictEqual(st({ next: true }).state, "pair");
  assert.strictEqual(st({ next: true, paired: true }).state, "ready");
  assert.strictEqual(st({ next: true, paired: true }).state, "ready");
  assert.strictEqual(st({ next: true, paired: true, runs: 1 }).state, "working");
  assert.deepStrictEqual({ ...st({ runs: 1, human: "LOGIN" }) }, { state: "you", badge: "LOGIN" });
  assert.deepStrictEqual({ ...st({ approvals: 1 }) }, { state: "you", badge: "OK?" });
  assert.deepStrictEqual({ ...st({ manual: 1 }) }, { state: "you", badge: "KEY" });
  assert.strictEqual(st({ next: true, paired: true, error: { kind: "no-key" } }).state, "error");
  assert.strictEqual(st({ next: false, error: { kind: "no-key" } }).state, "setup", "setup beats an old error");
  assert.strictEqual(st({ recording: true, runs: 1 }).state, "rec");
  // every state has a badge colour, a tooltip and an icon that ships in every size the manifest uses
  const T = vm.runInContext("TOOLBAR", b.ctx);
  for (const [name, t] of Object.entries(T)) {
    assert.ok(t.title.startsWith("Keystand: ") && /^#[0-9a-f]{6}$/.test(t.color), name);
    for (const n of [16, 32, 48, 128]) assert.ok(fs.existsSync(path.join(EXT, "icons", `icon${t.icon ? "-" + t.icon : ""}-${n}.png`)), `${name} ${n}`);
  }
  assert.strictEqual(new Set(Object.values(T).map((t) => t.badge)).size, Object.keys(T).length, "every state has its own badge");
  // paint: an agreed, paired, idle extension is "ready" (brand icon, no badge); a run is "working" until it ends,
  // and a failed run is "error" until dismissed
  await new Promise((r) => setTimeout(r, 50)); // the loops started at load found no helper (setup) and stopped
  b.store.nextToken = "ab".repeat(32);
  const look = vm.runInContext("look", b.ctx);
  look.next = true;
  assert.strictEqual(await vm.runInContext("paint", b.ctx)(), "ready");
  assert.deepStrictEqual(b.calls.filter((c) => c[0] === "icon").pop(), ["icon", "icons/icon-16.png"]);
  let during;
  await assert.rejects(vm.runInContext("asRun", b.ctx)("example", async () => {
    during = await vm.runInContext("paint", b.ctx)();
    throw Object.assign(new Error("x"), { kind: "no-key" });
  }));
  assert.strictEqual(during, "working");
  assert.strictEqual(await vm.runInContext("paint", b.ctx)(), "error");
  assert.deepStrictEqual(b.calls.filter((c) => c[0] === "badge").pop(), ["badge", "ERR"]);
  assert.deepStrictEqual({ ...look.error, at: 0 }, { kind: "no-key", site: "example", at: 0 });
});

test("Stop: the next step boundary of a key run throws 'stopped' (not an error state); nothing to stop when idle", async () => {
  const b = load(AGREED);
  const look = vm.runInContext("look", b.ctx);
  const checkStop = vm.runInContext("checkStop", b.ctx);
  look.stop = true;
  checkStop(); // idle: no run, nothing thrown
  await assert.rejects(vm.runInContext("asRun", b.ctx)("example", async () => { look.stop = true; checkStop({ step: 2, action: "click" }); }),
    (e) => e.kind === "stopped" && e.step === 2);
  assert.strictEqual(look.error, null, "a stop isn't shown as an error");
  assert.strictEqual(look.stop, false, "cleared when the last run ended");
});

test("consent record: once paired, {version, at, termsVersion} goes to the helper's POST /consent once per agreement", async () => {
  const b = load(AGREED);
  const seen = [];
  b.ctx.fetch = async (url, o = {}) => {
    if (!String(url).endsWith("/consent")) throw new Error("helper down"); // the poll loops stop, never spin
    seen.push([url, o.method, o.body ? JSON.parse(o.body) : null]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const auth = { "X-Keystand": "1", "X-Keystand-Token": "ab".repeat(32) };
  assert.strictEqual(await vm.runInContext("recordConsent", b.ctx)(auth), true);
  assert.strictEqual(await vm.runInContext("recordConsent", b.ctx)(auth), true);
  assert.strictEqual(seen.length, 1, "sent once");
  assert.deepStrictEqual(seen[0], ["http://127.0.0.1:8798/consent", "POST", { version: "automation-4", at: "2026-12-07T10:00:00.000Z", termsVersion: "2026-12-07" }]);
  const none = load();
  none.ctx.fetch = b.ctx.fetch;
  assert.strictEqual(await vm.runInContext("recordConsent", none.ctx)(auth), false, "nothing to record before consent");
  assert.strictEqual(seen.length, 1);
});

test("hooks are registered on demand for the run's domains, never for Gmail or the providers", async () => {
  const b = load(AGREED);
  const hook = vm.runInContext("hookSites", b.ctx), origins = vm.runInContext("domainOrigins", b.ctx);
  assert.deepStrictEqual([...origins(["example.com", "bad host", "*.x.io"])], ["https://example.com/*", "https://*.example.com/*", "https://x.io/*", "https://*.x.io/*"]);
  await hook(origins(["example.com"]));
  assert.strictEqual(b.registered.length, 1);
  const r = b.registered[0];
  assert.deepStrictEqual([r.runAt, r.world, [...r.js]], ["document_start", "MAIN", ["clipboard-hook.js", "net-hook.js"]]);
  assert.deepStrictEqual([...r.matches], ["https://*.example.com/*", "https://example.com/*"]);
  assert.ok(r.excludeMatches.includes("https://mail.google.com/*") && r.excludeMatches.includes("https://accounts.google.com/*"));
  await hook(["https://mail.google.com/*", "https://accounts.google.com/*"]);
  assert.deepStrictEqual([...b.registered[0].matches], ["https://*.example.com/*", "https://example.com/*"]);
  await hook(origins(["other.dev"]));
  assert.strictEqual(b.registered[0].matches.length, 4, "sites accumulate (kept in storage across restarts)");
  assert.strictEqual(b.store.hookOrigins.length, 4);
});

test("learn mode injects recorder.js into the recording tab only, after consent", async () => {
  const b = load();
  await assert.rejects(vm.runInContext("startRecording", b.ctx)({ id: 3, url: "https://app.example.com/keys" }), (e) => e.kind === "needs-consent");
  b.store.consent = AGREED.consent;
  const r = await vm.runInContext("startRecording", b.ctx)({ id: 3, url: "https://app.example.com/keys" });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(b.calls.filter((c) => c[0] === "exec").map((c) => c.slice(1)), [["MAIN", "clipboard-hook.js"], ["MAIN", "learnClipOn"], ["ISOLATED", "recorder.js"]]);
  const bad = await vm.runInContext("startRecording", b.ctx)({ id: 3, url: "chrome://newtab/" });
  assert.strictEqual(bad.ok, false);
});

test("welcome.js and background.js agree on the consent version; the setup page has the three steps and the disclosure", () => {
  const ver = (f, name) => (fs.readFileSync(path.join(EXT, f), "utf8").match(new RegExp(`${name} = "([^"]+)"`)) || [])[1];
  assert.strictEqual(ver("welcome.js", "CONSENT_VERSION"), ver("background.js", "CONSENT_VERSION"));
  assert.ok(!/gmailConsent|GMAIL_CONSENT/.test(fs.readFileSync(path.join(EXT, "popup.js"), "utf8")), "no separate Gmail switch");
  const html = fs.readFileSync(path.join(EXT, "welcome.html"), "utf8");
  for (const s of ["Install and start Keystand", "install.sh", "Do it yourself", "Give instructions to your agent", "Allow automation", "Allow automation",
    "Automation includes signing in, signing up, and reading email codes to sign up.", "never a password",
    "You are 18 or older. When a site asks during sign-up, Keystand confirms that for you.",
    // automation-4 (2026-12-21): the two approved sentences of docs/store-listing.md, word for word
    "Reading emailed sign-in codes from Gmail is part of the automation you agree to when you set it up: to take a sign-in code or link, or the one confirmation a site emails to finish a delete Keystand pressed.",
    "Used once in the run; never stored, never sent anywhere but that site.", 'id="renew"',
    "Keys go into your project's .env file by default, which any agent on this computer can read;",
    "Your keys never come to us. Only anonymous usage counts from the command-line tool.",
    "keystand settings set anonymous_telemetry off", "is set in a terminal: <code>keystand setup</code>",
    "or each switch with <code>keystand settings</code>.", "This is the same agreement.", 'href="https://keystand.dev/terms/"', 'href="https://keystand.dev/privacy/"', "Pair this browser",
    "Action needed", "keystand pair"]) assert.ok(html.includes(s), s);
  // the affirmative action is a real button, before the pairing step
  assert.ok(html.indexOf('id="agree"') < html.indexOf("Pair this browser"));
  // the disclosure comes before the button that agrees to it
  assert.ok(html.indexOf("or each switch with <code>keystand settings</code>.") < html.indexOf('id="agree"'));
  // never a fixed claim about sign-up: the page reads it from the helper (welcome.js showSettings)
  assert.ok(!html.includes("Signing up stays off"));
  // the paste-to-agent prompt includes keystand setup, explained first
  assert.ok(/run keystand setup: explain each step to me/.test(fs.readFileSync(path.join(EXT, "welcome.js"), "utf8")));
});

// ---- security review 2026-12-21: the person's mail switches (H3), the strict magic-link reader (H4), the own account (M7) ----
test("H3: consent alone never opens Gmail: a code needs email_codes, a link needs magic_links (gmailFetch, signInMagicLinkFetch)", async () => {
  const b = load(AGREED);
  const gf = vm.runInContext("gmailFetch", b.ctx);
  await assert.rejects(gf({ from: "x@example.com", want: "code", policy: { email_codes: false, magic_links: true } }), (e) => e.kind === "mail-closed");
  await assert.rejects(gf({ from: "x@example.com", want: "link", policy: { email_codes: true, magic_links: false } }), (e) => e.kind === "mail-closed");
  await assert.rejects(gf({ from: "x@example.com", want: "code" }), (e) => e.kind === "mail-closed"); // no policy = off
  const m = await vm.runInContext("signInMagicLinkFetch", b.ctx)({ from: "x@example.com" }, ["example.com"], { policy: { magic_links: false }, after: Date.now() });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(m)), { reason: "policy" });
  assert.ok(!b.calls.some((c) => c[0] === "create"), "Gmail never opened with the switches off");
});

// a fake Gmail for the magic-link reader: the profile's account in slot 0, the given search rows and opened message
function gmailFake(rows, msg, profile = "me@example.org") {
  const b = load(AGREED, { fast: true });
  const opened = [];
  b.ctx.chrome.identity.getProfileUserInfo = async () => ({ email: profile });
  b.ctx.chrome.tabs.get = async () => ({ id: 3, windowId: 1, url: "https://mail.google.com/mail/u/0/#inbox", status: "complete" });
  b.ctx.chrome.scripting.executeScript = async (o) => {
    const n = o.func ? o.func.name : "";
    if (n === "gmailAccount") return [{ result: profile }];
    if (n === "gmailSearchRows") return [{ result: { signedIn: true, rows } }];
    if (n === "gmailOpenRow") { opened.push(o.args[0]); return [{ result: true }]; }
    if (n === "gmailOpenedMessage") return [{ result: msg }];
    return [{ result: null }];
  };
  return { b, opened, fetch: (after) => vm.runInContext("signInMagicLinkFetch", b.ctx)({ from: "example.com", since: 10 }, ["example.com"], { policy: { magic_links: true }, after }) };
}
const LINK = [{ href: "https://app.example.com/auth/magic?t=fake", text: "Sign in" }];

test("H4: the magic-link reader takes only dated rows newer than the request, every participant the sender", async () => {
  const now = Date.now();
  const msg = { who: "auth@example.com", at: now, links: LINK };
  for (const [rows, why] of [
    [[{ email: "auth@example.com", emails: ["auth@example.com"], at: null, thread: "aaaaaaaa1", text: "x" }], "undated"],
    [[{ email: "auth@example.com", emails: ["auth@example.com"], at: now - 5 * 60000, thread: "aaaaaaaa2", text: "x" }], "older than the request"],
    [[{ email: "auth@example.com", emails: ["auth@example.com", "someone@evil.test"], at: now, thread: "aaaaaaaa3", text: "x" }], "another participant"],
  ]) {
    const g = gmailFake(rows, msg);
    const r = await g.fetch(now - 60000);
    assert.ok(!r.url, why);
    assert.deepStrictEqual(g.opened, [], `${why}: never opened`);
  }
  const ok = gmailFake([{ email: "auth@example.com", emails: ["auth@example.com"], at: now, thread: "aaaaaaaa4", text: "x" }], msg);
  assert.strictEqual((await ok.fetch(now - 60000)).url, LINK[0].href);
  // no request time: nothing is read
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await ok.fetch(0))), { reason: "no-start" });
});

test("H4: the opened message's sender fails CLOSED; an undated message, or a tracked off-domain link, is never followed", async () => {
  const now = Date.now();
  const row = [{ email: "auth@example.com", emails: ["auth@example.com"], at: now, thread: "bbbbbbbb1", text: "x" }];
  const judge = vm.runInContext("magicLinkJudge", load(AGREED).ctx);
  const j = (m) => JSON.parse(JSON.stringify(judge(m, "example.com", ["example.com"], now - 60000)));
  assert.deepStrictEqual(j({ who: "", at: now, links: LINK }), { reason: "wrong-sender" });
  assert.deepStrictEqual(j({ who: "x@evil.test", at: now, links: LINK }), { reason: "wrong-sender" });
  assert.deepStrictEqual(j({ who: "auth@example.com", at: null, links: LINK }), { reason: "message-stale" });
  assert.deepStrictEqual(j({ who: "auth@example.com", at: now, links: [{ href: "https://click.mailer.test/c/abc123", text: "Sign in" }] }), { reason: "link-off-domain" });
  assert.deepStrictEqual(j({ who: "auth@example.com", at: now, links: [{ href: "http://app.example.com/auth/magic", text: "Sign in" }] }).url, undefined);
  const g = gmailFake(row, { who: "", at: now, links: LINK });
  assert.ok(!(await g.fetch(now - 60000)).url, "an unread sender is no sender");
});

test("H4: the opened message's links leave quoted text out (KR6.gmailOpenedMessage)", () => {
  const mini = require("./minidom.js");
  const c = load().ctx;
  const KR6 = vm.runInContext("KR6", c);
  mini.install(["body", ["div", { role: "listitem" },
    ["span", { class: "gD", email: "auth@example.com" }, "Auth"], ["span", { class: "g3", title: "Dec 21, 2026, 10:00 AM" }, "10:00"],
    ["div", { class: "a3s" }, ["a", { href: "https://app.example.com/auth/magic" }, "Sign in"],
      ["div", { class: "gmail_quote" }, ["a", { href: "https://app.example.com/invite/old" }, "Join the team"]]]]]);
  c.document = globalThis.document;
  const m = KR6.gmailOpenedMessage(null);
  assert.strictEqual(m.who, "auth@example.com");
  assert.strictEqual(JSON.stringify(m.links.map((l) => l.href)), JSON.stringify(["https://app.example.com/auth/magic"]));
});

test("M7: Gmail is read only in the profile's own account slot; another account's mailbox is never searched", async () => {
  const g = gmailFake([], null, "me@example.org");
  g.b.ctx.chrome.scripting.executeScript = async (o) => [{ result: o.func && o.func.name === "gmailAccount" ? "someone.else@example.org" : null }];
  const r = await g.fetch(Date.now());
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { reason: "wrong-account" });
  assert.ok(!g.b.calls.some((c) => c[0] === "update" && /#search\//.test(c[1] || "")), "no search in another account's slot");
});
