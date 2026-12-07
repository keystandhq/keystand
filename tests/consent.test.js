// Chrome Web Store readiness (docs/store-listing.md): the real extension/background.js under a fake `chrome`.
// - Nothing happens before the person agreed on welcome.html: no pairing, no jobs, no runs, no Gmail.
// - Gmail is read only with the extension's own Gmail consent on (on top of the CLI's email_codes setting).
// - No always-on content scripts: net-hook/clipboard-hook are registered on demand for the sites Keystand runs on
//   (never Gmail or the sign-in providers); recorder.js is injected into the recording tab only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT = path.join(__dirname, "..", "extension");

function load(seed = {}) {
  const store = { ...seed };
  const calls = [];
  const registered = [];
  let fetched = 0;
  const tab = { id: 3, windowId: 1, url: "https://app.example.com/keys", status: "complete" };
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { for (const x of [].concat(k)) delete store[x]; } } },
    action: { setBadgeText: (o) => calls.push(["badge", o.text]), setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "1.0.0" }), id: "fakeid" },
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
  vm.runInContext(fs.readFileSync(path.join(EXT, "background.js"), "utf8"), ctx, { filename: "background.js" });
  return { ctx, calls, store, registered, fetched: () => fetched };
}
const AGREED = { consent: { version: "disclosure-1" } };
const recipe = { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys", steps: [{ action: "readKey" }] };

test("manifest: Keystand 1.0.0, no always-on content scripts, no feed host", () => {
  const m = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  assert.strictEqual(m.name, "Keystand");
  assert.strictEqual(m.version, "1.0.0");
  assert.strictEqual(m.content_scripts, undefined);
  assert.deepStrictEqual(m.host_permissions, ["<all_urls>"]);
  assert.ok(m.permissions.includes("debugger"), "debugger can't be optional in Chrome");
  for (const p of m.permissions) assert.ok(["tabs", "scripting", "storage", "alarms", "identity", "identity.email", "debugger"].includes(p), p);
  // every permission is justified in docs/store-listing.md
  const doc = fs.readFileSync(path.join(__dirname, "..", "docs", "store-listing.md"), "utf8");
  for (const p of [...m.permissions, ...(m.optional_permissions || []), ...m.host_permissions]) assert.ok(doc.includes("`" + p + "`"), `store-listing.md justifies ${p}`);
});

test("before consent: no pairing or job polling, runs and Gmail refused", async () => {
  const b = load();
  await vm.runInContext("pollLoop", b.ctx)();
  await vm.runInContext("pollNextLoop", b.ctx)();
  await new Promise((r) => setTimeout(r, 50)); // the loops started at load finish too
  assert.strictEqual(b.fetched(), 0, "the helper is never contacted");
  assert.ok(b.calls.some((c) => c[0] === "badge" && c[1] === "!"));
  await assert.rejects(vm.runInContext("runRecipe", b.ctx)("example", { recipe }), (e) => e.kind === "needs-consent");
  await assert.rejects(vm.runInContext("gmailFetch", b.ctx)({ from: "x@example.com", since: 10 }), (e) => e.kind === "needs-consent");
  assert.ok(!b.calls.some((c) => c[0] === "create" || c[0] === "update"), "no tab opened");
  // an older consent (the pre-1.0 welcome page) doesn't count
  const old = load({ consentedAt: "2026-12-01T00:00:00Z", textVersion: "welcome-2" });
  assert.strictEqual(await vm.runInContext("consented", old.ctx)(), false);
});

test("Gmail needs the extension's own consent, even when the CLI policy allows emailed codes", async () => {
  const b = load(AGREED);
  await assert.rejects(vm.runInContext("gmailFetch", b.ctx)({ from: "x@example.com", since: 10 }), (e) => e.kind === "gmail-off");
  assert.ok(!b.calls.some((c) => c[0] === "create"), "Gmail never opened");
  const m = await vm.runInContext("signInMagicLinkFetch", b.ctx)({ from: "x@example.com" }, ["example.com"]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(m)), { reason: "policy" });
  b.store.gmailConsent = { version: "gmail-1", on: false };
  assert.strictEqual(await vm.runInContext("gmailConsented", b.ctx)(), false);
  b.store.gmailConsent = { version: "gmail-1", on: true };
  assert.strictEqual(await vm.runInContext("gmailConsented", b.ctx)(), true);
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
  assert.deepStrictEqual(b.calls.filter((c) => c[0] === "exec").map((c) => c.slice(1)), [["MAIN", "clipboard-hook.js"], ["ISOLATED", "recorder.js"]]);
  const bad = await vm.runInContext("startRecording", b.ctx)({ id: 3, url: "chrome://newtab/" });
  assert.strictEqual(bad.ok, false);
});

test("welcome.js, popup.js and background.js agree on the consent versions; welcome lists the disclosure", () => {
  const ver = (f, name) => (fs.readFileSync(path.join(EXT, f), "utf8").match(new RegExp(`${name} = "([^"]+)"`)) || [])[1];
  assert.strictEqual(ver("welcome.js", "CONSENT_VERSION"), ver("background.js", "CONSENT_VERSION"));
  assert.strictEqual(ver("welcome.js", "GMAIL_CONSENT_VERSION"), ver("background.js", "GMAIL_CONSENT_VERSION"));
  assert.ok(fs.readFileSync(path.join(EXT, "popup.js"), "utf8").includes(`version: "${ver("background.js", "GMAIL_CONSENT_VERSION")}"`));
  const html = fs.readFileSync(path.join(EXT, "welcome.html"), "utf8");
  for (const s of ["127.0.0.1", "Gmail", "password", "debugging this browser", "Nothing is sent to Keystand's authors", "I agree"]) assert.ok(html.includes(s), s);
});
