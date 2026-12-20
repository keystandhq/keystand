// Provider sign-in in a popup window (docs/agent-sign-in.md "Popup sign-in"): background.js with a fake chrome.
// 1. sso_popups: chrome.contentSettings.popups allows the site's exact https origin for the one provider press and is
//    put back right after (the previous value kept, restored on failure, timeout and a worker restart; never for a
//    provider, mail or off-domain host; the setting off changes nothing).
// 2. A provider popup already open from the run's tab (the person's own press) is adopted and driven; never a popup
//    another tab opened or one on a non-provider host; while a get job waits for the person, too.
// No browser, no network; emails are example.com placeholders.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ME = "agent.user@example.com";
const SITE_LOGIN = "https://app.example.com/login";
const CHOOSER = "https://accounts.google.com/v3/signin/accountchooser";
const POLICY = { sign_in: true, sign_up: false, accept_terms: false, email_codes: false, magic_links: false, sso_providers: ["google", "github", "microsoft"], consent: "basic_only", trusted_clicks: "delete_only" };
const ON = { ...POLICY, sso_popups: "on" };
const RECIPE = { site: "example", domains: ["example.com"], loginPatterns: ["/login"], signIn: { sso: ["google"] } };

// The fake browser. o.page(tab, arg, w) answers signInPage on the site's tab, o.popupPage on a popup; o.prev is the
// pop-up setting Chrome reports for the site before Keystand touches it; o.stored is chrome.storage.local at start.
function harness(o = {}) {
  const tabs = new Map();
  const run = { id: 7, windowId: 1, url: o.url || SITE_LOGIN, status: "complete" };
  tabs.set(7, run);
  const store = { consent: { version: "automation-4" }, ...(o.stored || {}) };
  const created = [], log = [], timers = new Map();
  let timerId = 0;
  const cs = { rules: [], gets: [], sets: [], clears: 0, fail: o.setFails === true };
  const w = {
    tabs, run, store, cs, log, timers, pressed: 0,
    // a popup the site's window.open makes (onCreated fires before the press returns, as in Chrome)
    openPopup(id = 20, opener = 7, url = CHOOSER) {
      const t = { id, windowId: 2, url, status: "complete", openerTabId: opener };
      tabs.set(id, t);
      for (const f of created) f(t);
      return t;
    },
    closePopup(id = 20) { tabs.delete(id); },
  };
  const chrome = {
    storage: {
      local: {
        get: async (k) => (k == null ? { ...store } : typeof k === "string" ? { [k]: store[k] } : Object.fromEntries(k.map((x) => [x, store[x]]))),
        set: async (d) => { Object.assign(store, d); log.push(["store-set", Object.keys(d).join()]); },
        remove: async (k) => { for (const x of [].concat(k)) delete store[x]; log.push(["store-remove", [].concat(k).join()]); },
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    permissions: { contains: async () => false },
    windows: { update: async () => ({}) },
    tabs: {
      get: async (id) => { const t = tabs.get(id); if (!t) throw new Error("No tab with id: " + id); return { ...t }; },
      query: async () => [...tabs.values()].map((t) => ({ ...t })),
      update: async (id) => ({ ...tabs.get(id) }),
      remove: async (id) => { tabs.delete(id); },
      create: async () => { throw new Error("no new tabs here"); },
      onCreated: { addListener: (f) => created.push(f) },
    },
    scripting: { executeScript: async (x) => {
      const name = x.func && x.func.name, id = x.target.tabId, arg = x.args && x.args[0];
      if (name === "signInPage") {
        if (arg && arg.probe) return [{ result: {} }];
        const fn = id === 7 ? o.page : o.popupPage;
        log.push(["signInPage", id, cs.rules.length ? cs.rules[0].primaryPattern : null]);
        return [{ result: fn ? fn(tabs.get(id), arg, w) : { route: "none", outcome: "stopped", reason: "no-route" } }];
      }
      if (name === "signInPopupWatch") return [{ result: arg === "peek" ? { calls: 1, blocked: o.blocked ? 1 : 0 } : null }];
      return [{ result: null }];
    } },
    ...(o.dbg ? { debugger: o.dbg } : {}),
    ...(o.noContentSettings ? {} : { contentSettings: { popups: {
      get: async (d) => { cs.gets.push(d.primaryUrl); return { setting: cs.rules.length ? cs.rules[0].setting : (o.prev || "block") }; },
      set: async (d) => { if (cs.fail) throw new Error("set failed"); cs.sets.push(d); cs.rules = [d]; log.push(["cs-set", d.primaryPattern]); },
      clear: async (d) => { cs.clears++; cs.rules = []; log.push(["cs-clear", d && d.scope]); },
    } } }),
  };
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, Uint8Array, Uint32Array, atob, btoa, crypto: globalThis.crypto,
    navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); },
    // the pop-up rule's 20 s cap is held here for the test to fire; every other wait resolves at once
    setTimeout: (f, ms) => { if (ms >= 20000) { timers.set(++timerId, f); return timerId; } return setImmediate(f); },
    clearTimeout: (h) => { if (typeof h === "number") timers.delete(h); else clearImmediate(h); },
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  w.ctx = ctx;
  w.fn = (n) => vm.runInContext(n, ctx);
  w.events = () => vm.runInContext("tabEvents", ctx).get(7) || [];
  return w;
}

// The site's provider button: one press opens Google's chooser in a popup (window.open), unless Chrome blocks it.
const sitePress = (allowOpen = true) => (tab, arg, w) => {
  if (w.pressed++) return { route: "none", outcome: "stopped", reason: "no-route" };
  if (allowOpen) w.openPopup();
  return { route: "sso", outcome: "clicked", provider: "google" };
};
// The popup's chooser: the profile's row pressed; the site takes the sign-in, the popup closes itself.
const chooserPress = (tab, arg, w) => {
  w.log.push(["chooser", tab.id]);
  w.closePopup(tab.id);
  w.run.url = "https://app.example.com/keys";
  return { route: "chooser", outcome: "clicked", provider: "google" };
};
const lines = (log) => log.filter((e) => e.event === "signin").map((e) => e.line);
const trySignIn = async (w, policy, only = null) => {
  const log = [];
  const ok = await w.fn("trySignIn")(7, RECIPE, policy, log, only);
  return { ok, log };
};

// ---------- sso_popups: chrome.contentSettings.popups for one press ----------

test("sso_popups on: pop-ups allowed for the site's exact origin during the press only, then cleared", async () => {
  const w = harness({ page: sitePress(), popupPage: chooserPress });
  const { ok, log } = await trySignIn(w, ON);
  assert.strictEqual(ok, true, JSON.stringify(log));
  assert.deepStrictEqual(lines(log), ["signin: sso ok"]);
  assert.deepStrictEqual(w.cs.gets, ["https://app.example.com/"], "the previous value is read first");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w.cs.sets)), [{ primaryPattern: "https://app.example.com/*", setting: "allow", scope: "regular" }]);
  const press = w.log.find((e) => e[0] === "signInPage" && e[1] === 7);
  assert.strictEqual(press[2], "https://app.example.com/*", "the rule is in place when the provider button is pressed");
  const i = (k) => w.log.findIndex((e) => e[0] === k);
  assert.ok(i("store-set") < i("cs-set"), "the restore record is written before the rule exists");
  assert.ok(i("cs-clear") < i("chooser"), "the rule is gone as soon as the popup is open, before anything in it is pressed");
  assert.strictEqual(w.cs.rules.length, 0, "no rule left");
  assert.strictEqual(w.store.popupRule, undefined, "no restore record left");
  assert.strictEqual(w.timers.size, 0, "the safety timer is cancelled");
  assert.ok(w.events().includes("popup-opened"));
});

test("sso_popups on, the site already allowed pop-ups: nothing set, nothing cleared (the person's own setting stays)", async () => {
  const w = harness({ page: sitePress(), popupPage: chooserPress, prev: "allow" });
  const { ok } = await trySignIn(w, ON);
  assert.strictEqual(ok, true);
  assert.deepStrictEqual([w.cs.sets.length, w.cs.clears], [0, 0]);
  assert.strictEqual(w.store.popupRule, undefined);
});

test("sso_popups off (the default), or no policy value: no content setting is read, set or cleared", async () => {
  for (const pol of [POLICY, { ...POLICY, sso_popups: "yes" }, { ...POLICY, sso_popups: true }]) {
    const w = harness({ page: sitePress(), popupPage: chooserPress });
    await trySignIn(w, pol);
    assert.deepStrictEqual([w.cs.gets.length, w.cs.sets.length, w.cs.clears], [0, 0, 0], JSON.stringify(pol));
  }
  const none = harness({ page: sitePress() });
  const r = await trySignIn(none, undefined);
  assert.deepStrictEqual(lines(r.log), ["signin: none stopped (policy)"]);
  assert.deepStrictEqual([none.cs.gets.length, none.cs.sets.length], [0, 0], "no policy: nothing");
});

test("sso_popups on, Chrome still blocks the window: popup-blocked as before, the rule taken away", async () => {
  const w = harness({ page: sitePress(false), blocked: true });
  const { ok, log } = await trySignIn(w, ON);
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(lines(log), ["signin: sso stopped (popup-blocked)"]);
  assert.strictEqual(w.cs.sets.length, 1);
  assert.deepStrictEqual([w.cs.rules.length, w.store.popupRule, w.timers.size], [0, undefined, 0]);
  assert.ok(w.events().includes("popup-blocked"));
});

test("sso_popups on: a step that presses no provider button, or a page error, still takes the rule away", async () => {
  const quiet = harness({ page: () => ({ route: "none", outcome: "stopped", reason: "no-route" }) });
  await trySignIn(quiet, ON);
  assert.deepStrictEqual([quiet.cs.sets.length, quiet.cs.rules.length, quiet.store.popupRule], [1, 0, undefined]);
  const broken = harness({ page: () => { throw new Error("page gone"); } });
  const r = await trySignIn(broken, ON);
  assert.deepStrictEqual(lines(r.log), ["signin: none stopped (page-error)"]);
  assert.deepStrictEqual([broken.cs.sets.length, broken.cs.rules.length, broken.store.popupRule], [1, 0, undefined]);
});

test("sso_popups on: the rule never outlives its cap, and set() failing leaves nothing behind", async () => {
  const w = harness();
  const got = await w.fn("allowSitePopups")(SITE_LOGIN, ["example.com"], { sso_popups: "on" });
  assert.ok(got && got.rule && w.cs.rules.length === 1 && w.store.popupRule);
  assert.strictEqual(w.timers.size, 1, "a 20 s cap is armed");
  for (const f of w.timers.values()) f(); // the routine hung: the cap fires
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual([w.cs.rules.length, w.store.popupRule], [0, undefined]);
  const bad = harness({ setFails: true });
  assert.strictEqual(await bad.fn("allowSitePopups")(SITE_LOGIN, ["example.com"], { sso_popups: "on" }), null);
  assert.deepStrictEqual([bad.cs.rules.length, bad.store.popupRule, bad.timers.size], [0, undefined, 0]);
});

test("sso_popups on: one rule at a time; a second run's press goes without and can't clear the first run's rule", async () => {
  const w = harness();
  const first = await w.fn("allowSitePopups")(SITE_LOGIN, ["example.com"], { sso_popups: "on" });
  assert.ok(first && first.rule);
  assert.strictEqual(await w.fn("allowSitePopups")("https://other.example.org/login", ["example.org"], { sso_popups: "on" }), null);
  await w.fn("restoreSitePopups")({ pattern: "https://other.example.org/*" });
  assert.strictEqual(w.cs.rules.length, 1, "only the run that set the rule takes it away");
  await w.fn("restoreSitePopups")(first.rule);
  assert.deepStrictEqual([w.cs.rules.length, w.store.popupRule], [0, undefined]);
});

test("a worker restart with a restore record left behind: the rule is cleared before anything else", async () => {
  const w = harness({ stored: { popupRule: { pattern: "https://app.example.com/*", host: "app.example.com", at: 1 } } });
  await w.fn("popupRuleBoot");
  assert.strictEqual(w.cs.clears, 1);
  assert.strictEqual(w.store.popupRule, undefined);
  const clean = harness();
  await clean.fn("popupRuleBoot");
  assert.strictEqual(clean.cs.clears, 0, "nothing recorded: nothing cleared");
});

test("never for a provider, mail or bank host, http, a port, credentials or a host off the recipe's domains", () => {
  const w = harness();
  const host = w.fn("popupHost");
  assert.strictEqual(host(SITE_LOGIN, ["example.com"]), "app.example.com");
  assert.strictEqual(host("https://platform.kimi.ai/login", ["kimi.ai"]), "platform.kimi.ai");
  for (const [url, domains] of [
    ["https://accounts.google.com/signin", ["google.com"]],
    ["https://aistudio.google.com/apikey", ["google.com"]],
    ["https://github.com/login", ["github.com"]],
    ["https://login.microsoftonline.com/common", ["microsoftonline.com"]],
    ["https://login.live.com/", ["live.com"]],
    ["https://mail.example.com/login", ["example.com"]],
    ["https://webmail.example.com/", ["example.com"]],
    ["https://www.paypal.com/signin", ["paypal.com"]],
    ["http://app.example.com/login", ["example.com"]],
    ["https://app.example.com:8443/login", ["example.com"]],
    ["https://user:pw@app.example.com/login", ["example.com"]],
    ["https://app.example.net/login", ["example.com"]],
    ["not a url", ["example.com"]],
  ]) assert.strictEqual(host(url, domains), null, url);
});

test("no contentSettings API (an older build's permissions): the press goes ahead as before", async () => {
  const w = harness({ page: sitePress(false), blocked: true, noContentSettings: true });
  const { log } = await trySignIn(w, ON);
  assert.deepStrictEqual(lines(log), ["signin: sso stopped (popup-blocked)"]);
});

// ---------- a provider popup already open (the person's own press) ----------

test("a provider popup the person opened from the run's tab: adopted, the chooser pressed in it, nothing pressed on the site", async () => {
  const w = harness({ page: sitePress(), popupPage: chooserPress });
  w.openPopup(20, 7, CHOOSER);
  const { ok, log } = await trySignIn(w, POLICY);
  assert.strictEqual(ok, true, JSON.stringify(log));
  assert.deepStrictEqual(lines(log), ["signin: sso ok"]);
  assert.strictEqual(w.pressed, 0, "the site's provider button is never pressed");
  assert.deepStrictEqual(w.log.filter((e) => e[0] === "chooser").map((e) => e[1]), [20]);
  assert.ok(w.events().includes("popup-adopted") && w.events().includes("popup-closed"), JSON.stringify(w.events()));
  assert.strictEqual(w.cs.sets.length, 0, "no pop-up rule: the popup is already open");
});

test("the adopted popup gets the same rules: the policy's providers (Google off -> stopped in it)", async () => {
  let seen = null;
  const w = harness({ popupPage: (tab, arg) => { seen = arg; return { route: "chooser", outcome: "stopped", reason: "policy" }; } });
  w.openPopup(20, 7, CHOOSER);
  const { ok, log } = await trySignIn(w, { ...POLICY, sso_providers: ["github"] });
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(lines(log), ["signin: chooser stopped (policy)"]);
  assert.deepStrictEqual([seen.where, seen.provider, seen.providers, seen.profile], ["provider", "google", [], ME]);
  assert.ok(w.tabs.has(20), "a stop leaves the popup open for the person");
});

test("never adopted: a popup another tab opened, a popup on a non-provider host, or with --route email", async () => {
  for (const [opener, url, only] of [[99, CHOOSER, null], [7, "https://phish.example.net/accounts.google.com", null],
    [7, "https://accounts.google.com.example.net/signin", null], [7, CHOOSER, "email"]]) {
    const w = harness({ page: () => ({ route: "none", outcome: "stopped", reason: "no-route" }), popupPage: chooserPress });
    w.openPopup(20, opener, url);
    await trySignIn(w, POLICY, only);
    assert.ok(!w.log.some((e) => e[0] === "signInPage" && e[1] === 20), `${opener} ${url} ${only}: never driven`);
    assert.ok(!w.events().includes("popup-adopted"));
  }
});

test("a get job waiting for the person: the provider popup their own press opens is adopted, once", async () => {
  // the routine stopped (popup-blocked); the person then presses the button themselves and Chrome opens the popup
  const w = harness({ page: sitePress(false), blocked: true, popupPage: chooserPress });
  const log = [];
  let polls = 0;
  const realGet = w.ctx.chrome.tabs.get;
  w.ctx.chrome.tabs.get = async (id) => { if (id === 7 && w.events().includes("popup-blocked") && ++polls === 3) w.openPopup(21, 7, CHOOSER); return realGet(id); };
  await w.fn("signInOrWait")(7, RECIPE, { policy: POLICY, signinLog: log });
  assert.deepStrictEqual(lines(log), ["signin: sso stopped (popup-blocked)", "signin: sso ok"]);
  assert.deepStrictEqual(w.log.filter((e) => e[0] === "chooser").map((e) => e[1]), [21]);
  assert.strictEqual(w.pressed, 1, "the site's button is never pressed again");
});

test("a get job waiting with no policy (an older helper): a popup is left to the person", async () => {
  const w = harness({ page: sitePress(false), blocked: true, popupPage: chooserPress });
  let polls = 0;
  const realGet = w.ctx.chrome.tabs.get;
  w.ctx.chrome.tabs.get = async (id) => {
    polls++;
    if (polls === 5) w.openPopup(21, 7, CHOOSER);
    if (polls === 40) w.run.url = "https://app.example.com/keys"; // the person finished in the popup
    return realGet(id);
  };
  await w.fn("waitForHumanLogin")(7, RECIPE, null, []);
  assert.ok(!w.log.some((e) => e[0] === "signInPage" && e[1] === 21), "never driven without a policy");
});

// ---------- trusted_clicks chooser: the one real click lands only on the page that was checked ----------
test("trusted chooser click: the tab moved to another page between the check and the click -> no real click at all", async () => {
  const dbg = { calls: [], attach: async (t) => { dbg.calls.push(["attach", t.tabId]); }, detach: async () => {}, sendCommand: async (t, m) => { dbg.calls.push([m]); } };
  const w = harness({
    url: CHOOSER, dbg,
    page: (tab, arg, w) => {
      if (!arg.trustedAt) return { route: "chooser", outcome: "clicked", provider: "google" }; // a page press that did nothing
      w.run.url = "https://app.example.com/billing"; // the tab moves on before the background's real click
      return { route: "chooser", outcome: "trusted", provider: "google", needTrusted: { x: 10, y: 10 } };
    },
  });
  const { ok, log } = await trySignIn(w, { ...POLICY, trusted_clicks: "chooser" });
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(dbg.calls, [], "the debugger was never attached");
  assert.ok(lines(log).some((l) => l.includes("chooser stopped (chooser-no-effect)")), JSON.stringify(lines(log)));
});

// ---------- a provider press that navigated only after the routine judged it had done nothing ----------
// Segmind, extension run 2026-12-21: the site's Google press looked like no effect (sso-no-effect), then the run's own tab
// reached Google's account chooser and sat there for 4 minutes, nothing pressed. Now the routine takes the provider page
// up, once, under the same rules; nothing else changes. (Segmind's recipe lists accounts.google.com as a login page.)
const SEG = { ...RECIPE, loginPatterns: ["/login", "accounts.google.com"] };
test("the run's tab reaches the provider after an sso-no-effect stop: the chooser is pressed there, once", async () => {
  const seen = [];
  const w = harness({
    page: (tab, arg, w) => {
      seen.push(arg.where);
      if (arg.where === "provider") { w.log.push(["chooser", tab.id]); w.run.url = "https://app.example.com/keys"; return { route: "chooser", outcome: "clicked", provider: "google" }; }
      if (w.pressed++) return { route: "sso", outcome: "stopped", reason: "sso-no-effect" };
      return { route: "sso", outcome: "clicked", provider: "google" };
    },
  });
  const log = [];
  let polls = 0;
  const realGet = w.ctx.chrome.tabs.get;
  w.ctx.chrome.tabs.get = async (id) => {
    if (id === 7 && log.some((e) => e.reason === "sso-no-effect") && w.run.url === SITE_LOGIN && ++polls === 3) w.run.url = CHOOSER;
    return realGet(id);
  };
  await w.fn("signInOrWait")(7, SEG, { policy: POLICY, signinLog: log });
  assert.ok(log.some((e) => e.event === "signin" && e.reason === "sso-no-effect"), JSON.stringify(lines(log)));
  assert.deepStrictEqual(w.log.filter((e) => e[0] === "chooser").map((e) => e[1]), [7], "the chooser pressed once, in the run's own tab " + JSON.stringify(lines(log)) + w.run.url);
  assert.strictEqual(w.pressed, 2, "the site's provider button is not pressed again");
  assert.strictEqual(w.run.url, "https://app.example.com/keys");
});

test("not taken up: a provider page after any other stop, or a provider the policy leaves out", async () => {
  for (const [reason, pol] of [["no-route", POLICY], ["sso-no-effect", { ...POLICY, sso_providers: ["github"] }]]) {
    const w = harness({
      page: (tab, arg, w) => {
        if (arg.where === "provider") { w.log.push(["chooser", tab.id]); return { route: "chooser", outcome: "clicked", provider: "google" }; }
        if (w.pressed++) return { route: "sso", outcome: "stopped", reason };
        return { route: "sso", outcome: "clicked", provider: "google" };
      },
    });
    const log = [];
    let polls = 0;
    const realGet = w.ctx.chrome.tabs.get;
    w.ctx.chrome.tabs.get = async (id) => {
      if (id === 7 && log.some((e) => e.event === "signin" && e.outcome === "stopped")) {
        polls++;
        if (polls === 3) w.run.url = CHOOSER;
        if (polls === 60) w.run.url = "https://app.example.com/keys"; // the person finished it
      }
      return realGet(id);
    };
    await w.fn("signInOrWait")(7, SEG, { policy: pol, signinLog: log });
    assert.deepStrictEqual(w.log.filter((e) => e[0] === "chooser"), [], `${reason}: nothing pressed on the provider page ${JSON.stringify(lines(log))}`);
  }
});

// ---------- several first-time screens on one address (Cohere's /welcome/about-you) ----------
// Muse recording 2026-12-16: the names and Continue, a role question with Skip, one more Skip, then the dashboard, all on
// /welcome/about-you. Before, the routine called the run signed in after the first press (the address is not a sign-in
// page) and the start page sent the run back to the questions; extension run 2026-12-21 timed out there.
test("first-time questions on one address: each screen answered in the same routine, then signed in", async () => {
  const ABOUT = "https://dashboard.example.com/welcome/about-you";
  const screens = [
    () => ({ route: "onboarding", outcome: "filled", filled: 2 }), // names typed, Continue not yet enabled
    () => ({ route: "onboarding", outcome: "clicked", filled: 0 }), // Continue
    () => ({ route: "onboarding", outcome: "clicked", filled: 0 }), // the role screen's Skip
    (w) => { w.run.url = "https://dashboard.example.com/"; return { route: "onboarding", outcome: "clicked", filled: 0 }; }, // Skip
  ];
  let i = 0;
  const w = harness({ url: ABOUT, page: (tab, arg, w) => (i < screens.length ? screens[i++](w) : { route: "none", outcome: "stopped", reason: "no-route" }) });
  const { ok, log } = await trySignIn(w, { ...POLICY, sign_up: true });
  assert.strictEqual(ok, true, JSON.stringify(lines(log)));
  assert.strictEqual(i, 4, "every screen looked at, none after the dashboard");
  assert.strictEqual(w.run.url, "https://dashboard.example.com/");
});

test("first-time address, the look after a press finds nothing to do: signed in as before (no stop recorded)", async () => {
  let i = 0;
  const w = harness({ url: "https://dashboard.example.com/onboarding", page: () => (i++ ? { route: "none", outcome: "stopped", reason: "no-route" } : { route: "onboarding", outcome: "clicked", filled: 0 }) });
  const { ok, log } = await trySignIn(w, { ...POLICY, sign_up: true });
  assert.strictEqual(ok, true, JSON.stringify(lines(log)));
  assert.strictEqual(i, 2);
  assert.ok(!log.some((e) => e.event === "signin" && e.outcome === "stopped"), JSON.stringify(lines(log)));
});

test("first-time address, the look after a press finds a plan to pay for: that stop stands", async () => {
  let i = 0;
  const w = harness({ url: "https://dashboard.example.com/onboarding", page: () => (i++ ? { route: "terms", outcome: "stopped", reason: "payment" } : { route: "onboarding", outcome: "clicked", filled: 0 }) });
  const { ok, log } = await trySignIn(w, { ...POLICY, sign_up: true });
  assert.strictEqual(ok, false);
  assert.ok(log.some((e) => e.event === "signin" && e.reason === "payment"), JSON.stringify(lines(log)));
});
