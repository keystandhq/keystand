// What page the run is on, across the sign-in routine's passes (Windows run on fresh accounts, 2026-12-15):
// 1. a sign-up this run started is remembered by the run's tab into the next pass (a new account's terms page comes up
//    after the start page is reopened: Fireworks, Anthropic "terms-not-signup"); a new tab starts without it;
// 2. "signed in" only once the address has settled off the sign-in page (Clerk's /sso-callback shows the app, then goes
//    back to /sign-in: Cartesia, Braintrust);
// 3. a site's first-time page is known by a path segment anywhere (/app/onboarding: ElevenLabs, Google AI Studio).
// background.js with a fake chrome; no browser, no network; emails are example.com placeholders.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ME = "agent.user@example.com";
const LOGIN = "https://app.example.com/login";
const RECIPE = { site: "example", domains: ["example.com"], loginPatterns: ["/login"], startUrl: "https://app.example.com/keys", signIn: { sso: ["google"] } };
const POLICY = { sign_in: true, sign_up: true, accept_terms: true, email_codes: false, magic_links: false, sso_providers: ["google"], consent: "basic_only", trusted_clicks: "delete_only" };

function harness(page, urls = null) {
  const tabs = new Map();
  const removed = [];
  const run = { id: 7, windowId: 1, url: LOGIN, status: "complete" };
  tabs.set(7, run);
  const calls = [];
  const w = { run, calls, gets: 0, urls };
  const chrome = {
    storage: {
      local: { get: async () => ({ consent: { version: "automation-4" } }), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    permissions: { contains: async () => false },
    windows: { update: async () => ({}) },
    tabs: {
      get: async (id) => {
        const t = tabs.get(id);
        if (!t) throw new Error("No tab with id: " + id);
        // a scripted address: each read takes the next one, the last one stays
        if (id === 7 && w.urls && w.urls.length) t.url = w.urls.length > 1 ? w.urls.shift() : w.urls[0];
        return { ...t };
      },
      query: async () => [...tabs.values()].map((t) => ({ ...t })),
      update: async (id) => ({ ...tabs.get(id) }),
      remove: async (id) => { tabs.delete(id); },
      create: async () => { throw new Error("no new tabs here"); },
      onCreated: { addListener: () => {} },
      onRemoved: { addListener: (f) => removed.push(f) },
    },
    scripting: { executeScript: async (x) => {
      const name = x.func && x.func.name, arg = x.args && x.args[0];
      if (name === "signInPage") {
        if (arg && arg.probe) return [{ result: {} }];
        calls.push({ url: run.url, signup: arg.signup, signupFallback: arg.signupFallback === true });
        return [{ result: page(run, arg, w) }];
      }
      return [{ result: null }];
    } },
  };
  const ctx = vm.createContext({
    chrome, console, URL, TextEncoder, TextDecoder, Uint8Array, Uint32Array, atob, btoa, crypto: globalThis.crypto,
    navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); },
    setTimeout: (f) => setImmediate(f), clearTimeout: (h) => clearImmediate(h),
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  w.fn = (n) => vm.runInContext(n, ctx);
  w.closeTab = (id) => { for (const f of removed) f(id); };
  w.sign = async () => { const log = []; const ok = await w.fn("trySignIn")(7, RECIPE, POLICY, log); return { ok, log }; };
  return w;
}

test("a sign-up this run started carries into the next pass (the new account's terms page), not into a new tab", async () => {
  // pass 1: the provider press lands on a page the routine stops on (as a new account's /onboarding did)
  const w = harness((tab, arg) => {
    if (tab.url === LOGIN) { tab.url = "https://app.example.com/onboarding"; return { route: "sso", outcome: "clicked", provider: "google" }; }
    return { route: "terms", outcome: "stopped", reason: arg.signup ? "policy" : "terms-not-signup" };
  });
  await w.sign();
  // pass 2: the start page reopened, the same tab on the terms page again
  w.calls.length = 0;
  await w.sign();
  assert.strictEqual(w.calls[0].signup, true, "the second pass knows this run signed up");
  w.closeTab(7);
  w.calls.length = 0;
  await w.sign();
  assert.strictEqual(w.calls[0].signup, false, "a closed tab's sign-up is forgotten");
});

test("no sign-up pressed in this run: the next pass still starts without one (an existing account's terms stay the human's)", async () => {
  const w = harness(() => ({ route: "terms", outcome: "stopped", reason: "terms-not-signup" }));
  w.run.url = "https://app.example.com/onboarding";
  await w.sign();
  await w.sign();
  assert.ok(w.calls.every((c) => c.signup === false));
});

test("signed in only once the address settles: a callback that shows the app and goes back to the sign-in page is not success", async () => {
  // after the press: the app for a moment, then the sign-in page again (Clerk's 'External Account was not found')
  let pressed = false;
  const w = harness((tab) => {
    if (!pressed) { pressed = true; w.urls = [...Array(12).fill("https://app.example.com/keys"), LOGIN]; return { route: "sso", outcome: "clicked", provider: "google" }; }
    return { route: "none", outcome: "stopped", reason: "no-route" };
  });
  const { ok } = await w.sign();
  assert.strictEqual(ok, false, "not reported as signed in");
  const looks = w.calls.filter((c) => !c.signupFallback);
  assert.strictEqual(looks.length, 2, "the sign-in page was looked at again");
  assert.strictEqual(looks[1].url, LOGIN);
  assert.ok(w.calls.length - looks.length <= 1, "the sign-up page is asked for at most once");
});

test("signed in when the app stays: one look, success", async () => {
  const w = harness((tab) => { tab.url = "https://app.example.com/keys"; return { route: "sso", outcome: "clicked", provider: "google" }; });
  const { ok } = await w.sign();
  assert.strictEqual(ok, true);
  assert.strictEqual(w.calls.length, 1);
});

test("first-time pages by a path segment anywhere; look-alikes are not", () => {
  const w = harness(() => ({}));
  const setup = w.fn("setupPage");
  for (const u of ["https://elevenlabs.io/app/onboarding?redirect=%2Fapp", "https://aistudio.google.com/app/onboarding", "https://x.example.com/welcome",
    "https://dashboard.cohere.com/welcome/about-you", "https://app.example.com/getting-started/"]) assert.ok(setup(u), u);
  for (const u of ["https://app.example.com/keys", "https://app.example.com/welcome-back", "https://docs.example.com/onboarding-guide",
    "https://app.example.com/keys?next=/onboarding", "not a url"]) assert.ok(!setup(u), u);
});

test("urlKind agrees with every labelled address from real runs (tests/fixtures/page-kinds.json)", () => {
  const w = harness(() => ({}));
  const kind = w.fn("urlKind");
  const { pages } = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "page-kinds.json"), "utf8"));
  const wrong = pages.filter(([u, want]) => kind(u) !== want).map(([u, want]) => `${u}: want ${want}, got ${kind(u)}`);
  assert.deepStrictEqual(wrong, []);
  assert.ok(pages.length >= 75);
});

// recipes that start on their sign-in or sign-up page on purpose (the old login patterns read it as one too; a sign-up
// page is "login" by design, see braintrust /signup in fixtures/page-kinds.json). nylas: /login bounces a new account,
// so it starts on /register. llmgateway: Google on /login refuses a new account, so it starts on /signup.
// ionet: signed in, the keys page alone lands on cloud.io.net's dashboard, so it starts at /login?r=/ai/api-keys.
// healthchecks: its keys live under a per-project address, so the recipe starts at /accounts/login/ (the emailed-link
// sign-in) and openVia "Settings" opens the project's keys (published 2026-12-27, a075471).
const START_AT_LOGIN = ["healthchecks https://healthchecks.io/accounts/login/", "comet https://www.comet.com/login?from=llm", "nylas https://dashboard-v3.nylas.com/register", "llmgateway https://llmgateway.io/signup", "prefect https://app.prefect.cloud/auth/sign-in", "ionet https://ai.io.net/login?r=%2Fai%2Fapi-keys"];
test("no recipe's own start or keys page reads as anything but the app (no false sign-in or setup pages)", (t) => {
  const dir = path.join(__dirname, "..", "recipes");
  if (!fs.existsSync(dir)) return t.skip("recipes/ not fetched (deno task recipes)");
  const w = harness(() => ({}));
  const kind = w.fn("urlKind");
  const wrong = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const u of [r.startUrl, r.keysPage]) if (typeof u === "string" && /^https:/.test(u) && kind(u, r) !== "app" && !START_AT_LOGIN.includes(`${r.site} ${u}`)) wrong.push(`${f}: ${u} -> ${kind(u, r)}`);
  }
  assert.deepStrictEqual(wrong, []);
});

test("a late sign-in page re-runs the steps only before anything acted: never after a step acted, at/after a key, or past the mint", async () => {
  const w = harness(() => ({ route: "none", outcome: "stopped", reason: "no-route" }));
  const late = w.fn("lateSignIn");
  const st = () => ({ late: false, acted: false });
  w.run.url = LOGIN;
  assert.strictEqual(await late(7, RECIPE, {}, null, { late: false, acted: true }, 0, 3, false), false, "a step already acted");
  assert.strictEqual(await late(7, RECIPE, {}, null, { late: true, acted: false }, 0, 3, false), false, "only once");
  assert.strictEqual(await late(7, RECIPE, {}, null, st(), 0, 3, true), false, "a key already read");
  assert.strictEqual(await late(7, RECIPE, {}, null, st(), 4, 3, false), false, "past the mint");
  w.run.url = "https://app.example.com/keys";
  assert.strictEqual(await late(7, RECIPE, {}, null, st(), 0, 3, false), false, "not a sign-in page: the old failure stands");
});
