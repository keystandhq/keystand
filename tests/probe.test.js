// Profile scan decisions (extension/probe.js): pure, no browser. `node --test tests/`.
const test = require("node:test");
const assert = require("node:assert");
const { sensitiveHost, matchesLogin, classifyProbe } = require("../extension/probe.js");

test("a cookie decides without a page", () => {
  assert.strictEqual(classifyProbe({ cookie: true }), "signed-in");
  assert.strictEqual(classifyProbe({ cookie: false }), "signed-out");
});

test("a login page beats a stale cookie", () => {
  assert.strictEqual(classifyProbe({ cookie: true, urlLogin: true }), "signed-out");
  // Deepgram's console rendered an empty body in a background tab: no text proves nothing.
  assert.strictEqual(classifyProbe({ urlLogin: false, onSite: true, decisive: true, blank: true }), "unknown");
  assert.strictEqual(classifyProbe({ urlLogin: false, onSite: true, decisive: true }), "signed-in");
  assert.strictEqual(classifyProbe({ cookie: true, urlLogin: false, domLogin: true }), "signed-out");
});

test("no cookie info: the keys page loading normally means signed in", () => {
  assert.strictEqual(classifyProbe({ cookie: null, urlLogin: false, onSite: true, decisive: true }), "signed-in");
});

test("no cookie info: a start page that may be public is only 'unknown' unless it shows a login", () => {
  assert.strictEqual(classifyProbe({ cookie: null, urlLogin: false, onSite: true, decisive: false }), "unknown");
  assert.strictEqual(classifyProbe({ cookie: null, urlLogin: true, onSite: true, decisive: false }), "signed-out");
});

test("redirected off the site, or never opened a tab: unknown", () => {
  assert.strictEqual(classifyProbe({ cookie: null, urlLogin: false, onSite: false, decisive: true }), "unknown");
  assert.strictEqual(classifyProbe({}), "unknown");
});

test("matchesLogin uses the recipe's patterns", () => {
  assert.ok(matchesLogin("https://x.example.com/sign-in?next=/keys", ["/login", "/sign-in"]));
  assert.ok(!matchesLogin("https://x.example.com/keys", ["/login", "/sign-in"]));
  assert.ok(!matchesLogin("https://x.example.com/login", []));
});

test("mail, calendar and banking hosts are never scanned", () => {
  for (const u of ["https://mail.google.com/mail", "https://calendar.google.com/", "https://www.paypal.com/", "https://bank.example.com/", "not a url"]) {
    assert.ok(sensitiveHost(u), u);
  }
  for (const u of ["https://platform.openai.com/api-keys", "https://dash.cloudflare.com/profile/api-tokens", "https://console.example.com/keys"]) {
    assert.ok(!sensitiveHost(u), u);
  }
});
