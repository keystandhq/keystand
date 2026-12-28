// Agent sign-in and sign-up (extension/signin.js; docs/agent-sign-in.md) against fixture pages in tests/minidom.js:
// no browser, no network. Emails are example.com placeholders; no password value is ever set or read.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

// Layout from inline style, for this file only (other suites keep minidom's layout-free behaviour, which the engine's
// click aiming relies on): top/left add up the tree, width/height default to 300x100 when visible; computed style:
// visibility inherits, display/opacity are the element's own.
mini.Element.prototype.styleOf = function (prop) {
  const m = new RegExp("(?:^|;)\\s*" + prop + "\\s*:\\s*([^;]+)", "i").exec(this.getAttribute("style") || "");
  return m ? m[1].trim() : null;
};
mini.Element.prototype.getBoundingClientRect = function () {
  if (!this.isVisible) return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  let top = 0, left = 0;
  for (let n = this; n; n = n.parentElement) { top += parseFloat(n.styleOf("top")) || 0; left += parseFloat(n.styleOf("left")) || 0; }
  const width = parseFloat(this.styleOf("width")) || 300, height = parseFloat(this.styleOf("height")) || 100;
  return { top, left, width, height, bottom: top + height, right: left + width };
};
globalThis.getComputedStyle = (el) => {
  let visibility = "visible";
  for (let n = el; n; n = n.parentElement) { const v = n.styleOf && n.styleOf("visibility"); if (v) { visibility = v; break; } }
  let cursor = "auto"; // inherits too
  for (let n = el; n; n = n.parentElement) { const v = n.styleOf && n.styleOf("cursor"); if (v) { cursor = v; break; } }
  return { display: (el.styleOf && el.styleOf("display")) || "block", visibility, opacity: (el.styleOf && el.styleOf("opacity")) || "1",
    position: (el.styleOf && el.styleOf("position")) || "static", cursor };
};

const ME = "agent.user@example.com";
const OTHER = "someone.else@example.com";
const ALL = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, sso_providers: ["google", "github", "microsoft"] };
const DEFAULTS = { sign_in: true, sign_up: false, accept_terms: false, email_codes: true, sso_providers: ["google", "github", "microsoft"] };

// Run signInPage on a fixture page. Returns the result and every click it made (element ids/text).
function run(tree, url, arg = {}) {
  const clicks = [];
  const tag = (t) => t.map((x) => {
    if (!Array.isArray(x)) return x;
    const [name, maybe, ...rest] = x;
    if (maybe && typeof maybe === "object" && !Array.isArray(maybe)) {
      const label = maybe.id || maybe["aria-label"] || (typeof rest[0] === "string" ? rest[0] : name);
      return [name, { ...maybe, "on:click": maybe["on:click"] || (() => clicks.push(label)) }, ...tag(rest)];
    }
    return [name, ...tag([maybe, ...rest].filter((y) => y !== undefined))];
  });
  const doc = mini.install(tag(tree), { url });
  // A password field's value must never be read: any read throws.
  for (const pw of doc.querySelectorAll('input[type="password"]')) {
    Object.defineProperty(pw, "value", { get() { throw new Error("password value read"); }, set() { throw new Error("password value written"); } });
  }
  const where = arg.where || S.signInWhere(url, arg.domains || ["example.com"]);
  const res = S.signInPage({ where, provider: S.signInProvider(url), profile: ME, providers: ["google", "github", "microsoft"],
    domains: ["example.com"], policy: ALL, tried: {}, ...arg });
  return { res, clicks, doc };
}

const GOOGLE_CHOOSER = "https://accounts.google.com/o/oauth2/auth/oauthchooseaccount?client_id=placeholder";
const chooser = (...emails) => ["body",
  ["h1", "Choose an account"], ["p", "to continue to Example App"],
  ["ul", ...emails.map((e, i) => ["li", ["div", { role: "link", tabindex: "0", "data-identifier": e, id: `acct${i}` }, ["div", "Agent User"], ["div", e]]]),
    ["li", ["div", { role: "link", tabindex: "0", id: "another" }, "Use another account"]]],
  ["footer", ["ul", ["li", ["a", { href: "https://policies.example.com/help" }, "Help"]], ["li", ["a", { href: "https://policies.example.com/privacy" }, "Privacy"]]]]];

test("provider pages: Google, GitHub's login/authorize, Microsoft; anything else is off-domain", () => {
  assert.strictEqual(S.signInProvider(GOOGLE_CHOOSER), "google");
  assert.strictEqual(S.signInProvider("https://github.com/login/oauth/authorize?client_id=x"), "github");
  assert.strictEqual(S.signInProvider("https://github.com/login"), "github");
  assert.strictEqual(S.signInProvider("https://github.com/settings/tokens"), null, "the rest of github.com is off-domain");
  assert.strictEqual(S.signInProvider("https://login.microsoftonline.com/common/oauth2/v2.0/authorize"), "microsoft");
  assert.strictEqual(S.signInProvider("https://login.live.com/oauth20_authorize.srf"), "microsoft");
  assert.strictEqual(S.signInProvider("http://accounts.google.com/"), null, "https only");
  assert.strictEqual(S.signInProvider("https://accounts.google.com.evil.example/"), null);
  assert.strictEqual(S.signInWhere("https://app.example.com/login", ["example.com"]), "site");
  assert.strictEqual(S.signInWhere("https://evil.example.net/login", ["example.com"]), null);
});

test("off-domain page that isn't a provider: refused, nothing clicked", () => {
  const { res, clicks } = run(["body", ["h1", "Sign in"], ["button", { id: "g" }, "Continue with Google"]], "https://phish.example.net/login");
  assert.deepStrictEqual(res, { route: "none", outcome: "stopped", reason: "off-domain" });
  assert.deepStrictEqual(clicks, []);
});

test("Google chooser with the profile's account: clicks exactly that account", () => {
  const { res, clicks } = run(chooser(OTHER, ME), GOOGLE_CHOOSER);
  assert.strictEqual(res.outcome, "clicked");
  assert.strictEqual(res.route, "chooser");
  assert.deepStrictEqual(clicks, ["acct1"]);
});

test("Google chooser where the profile's account appears twice: stops (never guesses)", () => {
  const { res, clicks } = run(chooser(ME, ME), GOOGLE_CHOOSER);
  assert.deepStrictEqual(res, { route: "chooser", outcome: "stopped", reason: "chooser-several" });
  assert.deepStrictEqual(clicks, []);
});

test("Google chooser with two other accounts and not the profile's: stops", () => {
  const { res, clicks } = run(chooser(OTHER, "third.person@example.com"), GOOGLE_CHOOSER);
  assert.deepStrictEqual(res, { route: "chooser", outcome: "stopped", reason: "chooser-none" });
  assert.deepStrictEqual(clicks, []);
});

test("chooser with no Chrome profile email: stops", () => {
  const { res, clicks } = run(chooser(ME), GOOGLE_CHOOSER, { profile: null });
  assert.strictEqual(res.reason, "no-profile");
  assert.deepStrictEqual(clicks, []);
});

const consent = (...items) => ["body",
  ["h1", "Example App wants to access your Google Account"], ["div", ME],
  ["p", "This will allow Example App to:"], ["ul", ...items.map((t) => ["li", t])],
  ["p", "Make sure you trust Example App"],
  ["button", { id: "cancel" }, "Cancel"], ["button", { id: "allow" }, "Continue"],
  ["footer", ["ul", ["li", ["a", { href: "https://policies.example.com/terms" }, "Terms"]]]]];
const CONSENT_URL = "https://accounts.google.com/signin/oauth/consent?authuser=0";

test("basic-identity consent: accepted (Continue), recorded as an event", () => {
  const { res, clicks } = run(consent("See your primary Google Account email address", "See your personal info, including any personal info you've made publicly available", "Associate you with your personal info on Google"), CONSENT_URL);
  assert.deepStrictEqual(clicks, ["allow"]);
  assert.strictEqual(res.route, "consent");
  const ev = S.signInEvent("consent", { site: "example", provider: res.provider });
  assert.strictEqual(ev.event, "consent accepted (basic identity)");
  assert.strictEqual(ev.line, "consent accepted (basic identity): example google");
});

test("broad-scope consent (mail, drive): stops, nothing clicked", () => {
  const { res, clicks } = run(consent("See your primary Google Account email address", "Read, compose, and send emails from your Gmail account", "See, edit, create, and delete all of your Google Drive files"), CONSENT_URL);
  assert.deepStrictEqual(res, { route: "consent", outcome: "stopped", reason: "consent-not-basic" });
  assert.deepStrictEqual(clicks, []);
});

test("2026 personalised consent rows (display name / account email as prefix): accepted as basic identity", () => {
  const { res, clicks } = run(consent("Agent User name and profile picture", `${ME} email address`), CONSENT_URL);
  assert.deepStrictEqual(clicks, ["allow"]);
  assert.strictEqual(res.route, "consent");
});

test("a verb-prefixed name row is not basic: the broad scan stops it before the item check", () => {
  const { res, clicks } = run(consent("Edit your name and profile picture", `${ME} email address`), CONSENT_URL);
  assert.deepStrictEqual(res, { route: "consent", outcome: "stopped", reason: "consent-not-basic" });
  assert.deepStrictEqual(clicks, []);
});

test("consent = any (a setting only the human turns on): a broad consent is accepted and recorded as broad", () => {
  const broad = consent("See your primary Google Account email address", "Read, compose, and send emails from your Gmail account");
  const off = run(broad, CONSENT_URL, { policy: { ...ALL, consent: "basic_only" } });
  assert.deepStrictEqual(off.res, { route: "consent", outcome: "stopped", reason: "consent-not-basic" });
  assert.deepStrictEqual(off.clicks, []);
  const on = run(broad, CONSENT_URL, { policy: { ...ALL, consent: "any" } });
  assert.deepStrictEqual(on.clicks, ["allow"]);
  assert.deepStrictEqual(on.res, { route: "consent", outcome: "clicked", provider: "google", broad: true });
  const ev = S.signInEvent("consent", { site: "example", provider: "google", broad: true });
  assert.strictEqual(ev.line, "consent accepted (broad, by setting): example google");
  // still needs sign_up and accept_terms
  const noTerms = run(broad, CONSENT_URL, { policy: { ...ALL, accept_terms: false, consent: "any" } });
  assert.deepStrictEqual(noTerms.res, { route: "consent", outcome: "stopped", reason: "policy" });
  // a basic one under consent = any is not marked broad
  const basic = run(consent("See your primary Google Account email address"), CONSENT_URL, { policy: { ...ALL, consent: "any" } });
  assert.strictEqual(basic.res.broad, false);
});

test("consent with an unknown permission line: stops (unknown is never basic)", () => {
  const { res, clicks } = run(consent("See your primary Google Account email address", "Know where you are when you sign in"), CONSENT_URL);
  assert.deepStrictEqual(res, { route: "consent", outcome: "stopped", reason: "consent-unknown" });
  assert.deepStrictEqual(clicks, []);
});

test("consent with no permission list at all: stops", () => {
  const { res } = run(["body", ["h1", "Example App wants to access your Google Account"], ["p", "Something we can't parse"], ["button", "Continue"]], CONSENT_URL);
  assert.strictEqual(res.reason, "consent-unknown");
});

test("consent needs sign_up and accept_terms; chooser needs sign_in and the provider", () => {
  const items = ["See your primary Google Account email address"];
  for (const policy of [DEFAULTS, { ...ALL, accept_terms: false }, { ...ALL, sign_up: false }]) {
    const { res, clicks } = run(consent(...items), CONSENT_URL, { policy });
    assert.deepStrictEqual(res, { route: "consent", outcome: "stopped", reason: "policy" });
    assert.deepStrictEqual(clicks, []);
  }
  assert.strictEqual(run(chooser(ME), GOOGLE_CHOOSER, { policy: { ...ALL, sign_in: false } }).res.reason, "policy");
  assert.strictEqual(run(chooser(ME), GOOGLE_CHOOSER, { providers: ["github"] }).res.reason, "policy");
  assert.strictEqual(run(chooser(ME), GOOGLE_CHOOSER, { policy: DEFAULTS }).res.outcome, "clicked", "sign-in alone is the default");
});

// GitHub App authorize page: the header lines are always there; "Resources on your account" decides.
const GH_AUTH = "https://github.com/login/oauth/authorize?client_id=placeholder";
const ghApp = (...resources) => ["body",
  ["h2", "Authorize Example App"],
  ["p", "Example App by example-co would like permission to:"],
  ["ul", ["li", "Verify your GitHub identity (agent-user)"], ["li", "Know which resources you can access"],
    ["li", "Act on your behalf ", ["a", { href: "https://docs.example.com/apps" }, "Learn more"]]],
  ...(resources.length ? [["h3", "Resources on your account"], ["ul", ...resources.map((r) => ["li", r])]] : []),
  ["button", { id: "cancel" }, "Cancel"], ["button", { id: "allow" }, "Authorize Example App"],
  ["p", "Authorizing will redirect to https://app.example.com"],
  ["footer", ["ul", ["li", ["a", { href: "https://policies.example.com/terms" }, "Terms"]]]]];

test("GitHub App with email-only resources (or none): accepted; the header lines are boilerplate only here", () => {
  for (const page of [ghApp("Email addresses (read)"), ghApp()]) {
    const { res, clicks } = run(page, GH_AUTH);
    assert.deepStrictEqual(clicks, ["allow"]);
    assert.strictEqual(res.route, "consent");
    assert.strictEqual(res.provider, "github");
  }
});

test("GitHub App with repository, organization or write resources: stops, nothing clicked", () => {
  for (const r of ["Repository contents (read)", "Organization members (read)", "Email addresses (read and write)", "Followers (read)", "Gists (read)"]) {
    const { res, clicks } = run(ghApp("Email addresses (read)", r), GH_AUTH);
    assert.deepStrictEqual(res, { route: "consent", outcome: "stopped", reason: "consent-not-basic" }, r);
    assert.deepStrictEqual(clicks, [], r);
  }
  // the header lines are no exception on another provider's page
  const { res } = run(ghApp(), "https://accounts.google.com/signin/oauth/consent");
  assert.strictEqual(res.reason, "consent-not-basic");
});

test("GitHub OAuth app asking for user:email only: accepted; with repo scope: stops", () => {
  const oauth = (...scopes) => ["body",
    ["h2", "Authorize Example App"], ["p", "Example App by example-co wants to access your agent-user account"],
    ["h3", "Personal user data"], ["ul", ...scopes.map((s) => ["li", s])],
    ["button", { id: "cancel" }, "Cancel"], ["button", { id: "allow" }, "Authorize example-co"],
    ["p", "Authorizing will redirect to https://app.example.com"]];
  const ok = run(oauth("Email addresses (read-only)"), GH_AUTH);
  assert.deepStrictEqual(ok.clicks, ["allow"]);
  const no = run(oauth("Email addresses (read-only)", "Public and private repositories"), GH_AUTH);
  assert.strictEqual(no.res.reason, "consent-not-basic");
  assert.deepStrictEqual(no.clicks, []);
});

const MS_CONSENT = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=placeholder";
const msConsent = (...perms) => ["body",
  ["h1", "Permissions requested"], ["div", ME], ["p", "Example App"],
  ["p", "This app would like to:"], ["ul", ...perms.map((p) => ["li", p])],
  ["p", "Accepting these permissions means that you allow this app to use your data as specified in their terms of service and privacy statement."],
  ["button", { id: "cancel" }, "Cancel"], ["button", { id: "allow" }, "Accept"]];

test("Microsoft: profile + offline access is accepted; with Mail.Read it stops", () => {
  const ok = run(msConsent("Sign you in and read your profile", "Maintain access to data you have given it access to"), MS_CONSENT);
  assert.deepStrictEqual(ok.clicks, ["allow"]);
  assert.strictEqual(ok.res.provider, "microsoft");
  for (const extra of ["Read your mail", "Read your files", "Read your calendars", "Read your contacts", "Read and write your profile"]) {
    const no = run(msConsent("Sign you in and read your profile", "Maintain access to data you have given it access to", extra), MS_CONSENT);
    assert.strictEqual(no.res.reason, "consent-not-basic", extra);
    assert.deepStrictEqual(no.clicks, [], extra);
  }
  // offline access alone, or outside Microsoft's page: never an exception
  assert.strictEqual(run(msConsent("Maintain access to data you have given it access to"), MS_CONSENT).res.reason, "consent-not-basic");
  assert.strictEqual(run(msConsent("Sign you in and read your profile", "Maintain access to data you have given it access to"), GH_AUTH).res.reason, "consent-not-basic");
});

test("first sign-up chooser with Google's share sentence: consent, so it needs sign_up + accept_terms", () => {
  const page = [...chooser(ME), ["p", "To continue, Google will share your name, email address, language preference, and profile picture with Example App."]];
  assert.strictEqual(run(page, GOOGLE_CHOOSER, { policy: DEFAULTS }).res.reason, "policy");
  const ok = run(page, GOOGLE_CHOOSER);
  assert.strictEqual(ok.res.outcome, "clicked");
  assert.strictEqual(ok.res.consent, true);
});

test("a provider's password page: never typed into, stops", () => {
  const { res, clicks } = run(["body", ["h1", "Welcome"], ["form", ["input", { type: "password", name: "Passwd" }], ["button", "Next"]]], "https://accounts.google.com/v3/signin/challenge/pwd");
  assert.deepStrictEqual(res, { route: "chooser", outcome: "stopped", reason: "provider-password" });
  assert.deepStrictEqual(clicks, []);
});

const LOGIN = "https://app.example.com/login";
const loginPage = (...extra) => ["body", ["h1", "Sign in to Example"],
  ["button", { id: "google" }, "Continue with Google"], ["button", { id: "github" }, "Continue with GitHub"],
  ["form", ["input", { type: "email", name: "email" }], ["button", { id: "cont", type: "submit" }, "Continue"]], ...extra,
  ["footer", ["a", { href: "https://github.com/example/app", id: "footer-gh" }, "GitHub"]]];

test("SSO: clicks the first allowed provider's button (recipe order, then policy)", () => {
  assert.deepStrictEqual(run(loginPage(), LOGIN).clicks, ["google"]);
  const gh = run(loginPage(), LOGIN, { providers: ["github"] });
  assert.deepStrictEqual(gh.clicks, ["github"]);
  assert.strictEqual(gh.res.provider, "github");
  const none = run(loginPage(), LOGIN, { providers: [] });
  assert.ok(!none.clicks.includes("google") && !none.clicks.includes("github"));
});

test("SSO with sign_in off: stopped (policy); on a sign-up page it also needs sign_up", () => {
  assert.deepStrictEqual(run(loginPage(), LOGIN, { policy: { ...ALL, sign_in: false } }).res, { route: "sso", outcome: "stopped", reason: "policy" });
  const signup = ["body", ["h1", "Create your account"], ["button", { id: "google" }, "Sign up with Google"]];
  const r = run(signup, "https://app.example.com/signup", { policy: DEFAULTS });
  assert.deepStrictEqual(r.res, { route: "sso", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(r.clicks, []);
});

test("generic SSO (provider not in the recipe's signIn.sso) is a sign-up: needs sign_up; a listed provider needs sign_in only", () => {
  const generic = run(loginPage(), LOGIN, { policy: DEFAULTS, listed: [] });
  assert.deepStrictEqual(generic.res, { route: "sso", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(generic.clicks, []);
  const listed = run(loginPage(), LOGIN, { policy: DEFAULTS, listed: ["google"] });
  assert.deepStrictEqual(listed.clicks, ["google"]);
  assert.deepStrictEqual(run(loginPage(), LOGIN, { listed: [] }).clicks, ["google"], "sign_up on: generic SSO allowed");
});

test("a Chrome-filled password is tried before SSO; an empty one doesn't block SSO", () => {
  const both = ["body", ["h1", "Log in"], ["button", { id: "google" }, "Continue with Google"],
    ["form", ["input", { type: "email", name: "email" }], ["input", { type: "password", name: "password", "is:autofill": true }],
      ["button", { id: "signin", type: "submit" }, "Sign in"]]];
  assert.deepStrictEqual(run(both, LOGIN).clicks, ["signin"]);
  const empty = JSON.parse(JSON.stringify(both).replace(',"is:autofill":true', ""));
  assert.deepStrictEqual(run(empty, LOGIN).clicks, ["google"]);
  assert.strictEqual(run(empty, LOGIN, { providers: [] }).res.reason, "password-empty");
});

test("an invisible reCAPTCHA (badge, script, data-size=invisible, hidden iframe) is not a stop", () => {
  for (const quiet of [
    ["div", { class: "grecaptcha-badge" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=invisible" }]],
    ["div", { class: "g-recaptcha", "data-size": "invisible", "data-sitekey": "placeholder" }],
    ["iframe", { src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder", hidden: "" }],
    ["script", { src: "https://www.google.com/recaptcha/api.js?render=placeholder" }],
  ]) {
    const { res, clicks } = run(loginPage(quiet), LOGIN);
    assert.notStrictEqual(res.reason, "captcha", JSON.stringify(quiet));
    assert.deepStrictEqual(clicks, ["google"]);
  }
});

test("reCAPTCHA's parked challenge frame (hidden container at top:-10000px) is not a stop", () => {
  // The markup reCAPTCHA puts on every page that loads it (e.g. Webshare's login): the challenge iframe sits in a
  // visibility:hidden, opacity:0 container far above the page until a challenge is actually needed.
  const parked = ["div", { style: "visibility: hidden; position: absolute; width: 100%; top: -10000px; left: 0px; opacity: 0;" },
    ["div", { style: "width: 100%; height: 100%; position: fixed; top: 0px; left: 0px; opacity: 0.05;" }],
    ["div", { style: "position: absolute; top: -10000px;" },
      ["iframe", { title: "recaptcha challenge expires in two minutes", src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder", style: "width: 400px; height: 580px;" }]]];
  const { res, clicks } = run(loginPage(parked), LOGIN);
  assert.notStrictEqual(res.reason, "captcha");
  assert.deepStrictEqual(clicks, ["google"]);
  // only opacity 0 (no visibility), or only off-page: still not shown
  for (const style of ["opacity: 0;", "position: absolute; top: -10000px;"]) {
    const r = run(loginPage(["div", { style }, ["iframe", { title: "recaptcha challenge expires in two minutes", src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder" }]]), LOGIN);
    assert.notStrictEqual(r.res.reason, "captcha", style);
  }
  // the same frame once the challenge is opened (visible, on the page): stop
  const opened = ["div", { style: "visibility: visible; position: absolute; top: 40px; left: 10px; opacity: 1;" },
    ["iframe", { title: "recaptcha challenge expires in two minutes", src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder", style: "width: 400px; height: 580px;" }]];
  const o = run(loginPage(opened), LOGIN);
  assert.deepStrictEqual(o.res, { route: "none", outcome: "stopped", reason: "captcha" });
  assert.deepStrictEqual(o.clicks, []);
});

test("Google chooser: the account row gets the full press (down/up events) and exactly one click", () => {
  const seen = [];
  const orig = { P: globalThis.PointerEvent, M: globalThis.MouseEvent };
  class Ev { constructor(type, o) { this.type = type; this.bubbles = !!(o && o.bubbles); } }
  globalThis.PointerEvent = Ev; globalThis.MouseEvent = Ev;
  try {
    const doc = mini.install(["body", ["h1", "Choose an account"],
      ["ul", ["li", ["div", { role: "link", "data-identifier": ME, id: "mine" }, ME]], ["li", ["div", { role: "link", "data-identifier": OTHER }, OTHER]]]],
    { url: GOOGLE_CHOOSER });
    const mine = doc.querySelector("#mine");
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) mine.addEventListener(t, () => seen.push(t));
    const res = S.signInPage({ where: "provider", provider: "google", profile: ME, providers: ["google"], domains: ["example.com"], policy: ALL, tried: {} });
    assert.strictEqual(res.outcome, "clicked");
    assert.deepStrictEqual(seen, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
  } finally {
    globalThis.PointerEvent = orig.P; globalThis.MouseEvent = orig.M;
  }
});

test("Google 'You're signing back in to <app>': presses Continue (not the account row), with sign_in only", () => {
  const page = () => ["body", ["h1", "You're signing back in to Example"],
    ["div", { role: "link", "data-identifier": ME, id: "acct" }, ME],
    ["button", { id: "cancel" }, "Cancel"], ["button", { id: "continue" }, "Continue"]];
  const url = "https://accounts.google.com/signin/oauth/id?authuser=0&client_id=placeholder";
  const r = run(page(), url, { where: "provider", provider: "google", policy: { ...ALL, sign_up: false, accept_terms: false } });
  assert.deepStrictEqual([r.res.route, r.res.outcome, r.res.returning], ["consent", "clicked", true]);
  assert.deepStrictEqual(r.clicks, ["continue"]);
  const off = run(page(), url, { where: "provider", provider: "google", policy: { ...ALL, sign_in: false } });
  assert.deepStrictEqual([off.res.reason, off.clicks], ["policy", []]);
});

const SIGN_IN_TERMS = { ...ALL, sign_up: false };
const updated = (extra = [], button = "Accept") => ["body", ["h1", "We've updated our Terms of Service"],
  ["p", "Please review the ", ["a", { href: "/legal/terms" }, "Terms of Service"]], ...extra, ["button", { id: "go" }, button]];
const GATE = "https://app.example.com/review";

test("updated terms on an existing account: sign_in + accept_terms, no sign_up", () => {
  const r = run(updated(), GATE, { policy: SIGN_IN_TERMS });
  assert.strictEqual(r.res.route, "terms");
  assert.strictEqual(r.res.termsUrl, "https://app.example.com/legal/terms");
  assert.deepStrictEqual(r.clicks, ["go"]);
  for (const policy of [DEFAULTS, { ...ALL, sign_in: false }]) {
    const no = run(updated(), GATE, { policy });
    assert.strictEqual(no.res.reason, "policy");
    assert.deepStrictEqual(no.clicks, []);
  }
});

test("updated terms: marketing boxes stay unticked; bundled consent or two buttons are not clicked", () => {
  const box = (id, text) => ["label", ["input", { type: "checkbox", id }], text];
  const r = run(updated([box("tos", "I agree to the Terms"), box("news", "Send me the newsletter")]), GATE, { policy: SIGN_IN_TERMS });
  assert.deepStrictEqual(r.clicks, ["tos", "go"]);
  assert.deepStrictEqual(run(updated([["p", "You agree to receive offers."]]), GATE).clicks, []);
  assert.deepStrictEqual(run(updated([["button", { id: "other" }, "Continue"]]), GATE).clicks, []);
});

test("updated terms: only a page without app navigation is a gate", () => {
  const gate = (tree) => run(tree, GATE, { probe: true }).res.termsGate;
  assert.strictEqual(gate(updated()), true);
  assert.strictEqual(gate(updated([["nav", ["a", { href: "/keys" }, "Keys"]]])), false);
});

test("Google 'Sign in to <app>' with only terms and privacy links: Continue; with access listed it is a consent", () => {
  const page = (...extra) => ["body", ["h1", "Sign in to Example"],
    ["p", "Review Example's ", ["a", { href: "https://example.com/privacy" }, "Privacy Policy"], " and ",
      ["a", { href: "https://example.com/terms" }, "Terms of Service"]], ...extra, ["button", { id: "go" }, "Continue"]];
  const r = run(page(), CONSENT_URL, { policy: SIGN_IN_TERMS });
  assert.strictEqual(r.res.terms, true);
  assert.deepStrictEqual(r.clicks, ["go"]);
  assert.deepStrictEqual(run(page(), CONSENT_URL, { policy: DEFAULTS }).clicks, []);
  assert.deepStrictEqual(run(page(["ul", ["li", "Read your Gmail"]]), CONSENT_URL).clicks, []);
  assert.deepStrictEqual(run(page(["p", "Example wants access to your account"]), CONSENT_URL, { policy: SIGN_IN_TERMS }).clicks, []);
});

test("a code field named only by its <label> ('6-digit code', GoDaddy's Verify it's you) is a code field", () => {
  const { res } = run(["body", ["h1", "Verify it's you"], ["label", { for: "c1" }, "6-digit code"], ["input", { id: "c1", type: "text" }],
    ["button", { id: "verify", disabled: "" }, "Verify code"]], LOGIN, { code: "123456" });
  assert.notStrictEqual(res.reason, "no-route", JSON.stringify(res));
});

test("CAPTCHA anywhere on the page: stops before any click", () => {
  for (const cap of [["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder" }], ["div", { class: "h-captcha", "data-sitekey": "placeholder" }],
    ["div", { class: "cf-turnstile" }], ["iframe", { src: "https://client-api.arkoselabs.com/fc/gt2" }]]) {
    const { res, clicks } = run(loginPage(cap), LOGIN);
    assert.deepStrictEqual(res, { route: "none", outcome: "stopped", reason: "captcha" });
    assert.deepStrictEqual(clicks, []);
  }
});

test("payment: hidden Stripe/PayPal helper frames on a login page are not a stop; shown ones are, with the signal", () => {
  const hidden = [["iframe", { src: "https://js.stripe.com/v3/m-outer-placeholder.html", style: "width: 1px; height: 1px;" }],
    ["div", { style: "display: none;" }, ["iframe", { src: "https://js.stripe.com/v3/controller-placeholder.html" }]],
    ["iframe", { src: "https://www.paypal.com/sdk/placeholder", hidden: "" }]];
  for (const h of hidden) {
    const { res, clicks } = run(loginPage(h), LOGIN);
    assert.notStrictEqual(res.reason, "payment", JSON.stringify(h));
    assert.deepStrictEqual(clicks, ["google"]);
  }
  const card = run(loginPage(["iframe", { src: "https://js.stripe.com/v3/elements-inner-card-placeholder.html", style: "width: 300px; height: 40px;" }]), LOGIN);
  assert.strictEqual(card.res.reason, "payment");
  assert.strictEqual(card.res.signal, "stripe-frame");
  assert.deepStrictEqual(card.clicks, []);
  // Stripe's one-line Card Element: the frame is one text line tall (19.2px at 16px; click lab 2026-12-07)
  const line = run(loginPage(["iframe", { src: "https://js.stripe.com/v3/elements-inner-card-placeholder.html", style: "width: 360px; height: 19.2px;" }]), LOGIN);
  assert.strictEqual(line.res.reason, "payment");
  assert.deepStrictEqual(line.clicks, []);
  assert.strictEqual(run(["body", ["h1", "Choose a plan"], ["button", "Continue"]], "https://app.example.com/onboarding").res.signal, "heading");
  const ev = S.signInEvent("signin", { route: "none", outcome: "stopped", reason: "payment", signal: "heading" });
  assert.strictEqual(ev.line, "signin: none stopped (payment: heading)");
  assert.strictEqual(S.signInEvent("signin", { route: "none", outcome: "stopped", reason: "payment", signal: "Pay $5 now" }).signal, undefined);
});

test("phone, passkey, authenticator and payment pages: stop", () => {
  assert.strictEqual(run(["body", ["h1", "Verify your phone number"], ["input", { type: "tel" }], ["button", "Send code"]], LOGIN).res.reason, "phone");
  assert.strictEqual(run(["body", ["h1", "Use your passkey"], ["button", "Continue"]], LOGIN).res.reason, "passkey");
  assert.strictEqual(run(["body", ["h1", "Two-factor authentication"], ["p", "Enter the code from your authenticator app"], ["input", { autocomplete: "one-time-code" }], ["button", "Verify"]], LOGIN).res.reason, "authenticator");
  assert.strictEqual(run(["body", ["h1", "Choose a plan"], ["button", "Continue"]], "https://app.example.com/onboarding").res.reason, "payment");
  assert.strictEqual(run(["body", ["h1", "Welcome"], ["input", { autocomplete: "cc-number" }]], LOGIN).res.reason, "payment");
});

// ---- a new account's plan picker: the free plan, never a paid one (Kan's /onboarding/select-plan, robot five 2026-12-27) ----
const KAN_PLANS = "https://kan.example.com/onboarding/select-plan?plan=solo&billing=annual&returnUrl=%2Fboards";
const planPage = (soloOn, extra = []) => ["body",
  ["h2", "Choose a plan"], ["p", "Pick a plan to get started. All paid plans include a 14-day free trial."],
  ["div", { role: "radiogroup" }, ["div", { role: "radio", id: "monthly", "aria-checked": "false" }, "Monthly"], ["div", { role: "radio", id: "annual", "aria-checked": "true" }, "Annual"]],
  ["button", { id: "solo", type: "button", "aria-pressed": soloOn ? "true" : "false" }, ["span", "Solo"], ["span", "Free"], ["p", "Good for individuals starting out who just need the essentials."]],
  ["button", { id: "team", type: "button", "aria-pressed": soloOn ? "false" : "true" }, ["span", "Team"], ["span", "$8/user/mo"], ["span", "-20%"], ["p", "Best for teams who want to collaborate and move faster together."]],
  ["button", { id: "cancel" }, "Cancel"], ["button", { id: "go" }, "Continue"], ...extra];
const OURS = { domains: ["kan.example.com"], signup: true, tried: { sso: true } };

test("plan picker after our own sign-up: the free plan already chosen, the one Continue is pressed", () => {
  const r = run(planPage(true), KAN_PLANS, OURS);
  assert.deepStrictEqual(r.res, { route: "onboarding", outcome: "clicked", filled: 0, plan: "free" });
  assert.deepStrictEqual(r.clicks, ["go"]);
});

test("plan picker: a paid plan shown as chosen: the free plan is chosen first (one press), never Continue with the paid one", () => {
  const r = run(planPage(false), KAN_PLANS, OURS);
  assert.deepStrictEqual(r.res, { route: "onboarding", outcome: "clicked", filled: 1, plan: "free" });
  assert.deepStrictEqual(r.clicks, ["solo"]);
});

test("plan picker: still the human's without our sign-up, without sign_up, with a card, two free plans, a field or no plain Continue", () => {
  const stopped = (r) => { assert.strictEqual(r.res.reason, "payment", JSON.stringify(r.res)); assert.deepStrictEqual(r.clicks, []); };
  stopped(run(planPage(true), KAN_PLANS, { domains: ["kan.example.com"], tried: { sso: true } }));
  stopped(run(planPage(true), KAN_PLANS, { ...OURS, policy: { ...ALL, sign_up: false } }));
  stopped(run(planPage(true, [["input", { autocomplete: "cc-number" }]]), KAN_PLANS, OURS));
  stopped(run(planPage(true, [["iframe", { src: "https://js.stripe.com/v3/elements-inner-card-placeholder.html", style: "width: 300px; height: 40px;" }]]), KAN_PLANS, OURS));
  stopped(run(planPage(true, [["button", { id: "hobby", "aria-pressed": "false" }, "Hobby Free forever"]]), KAN_PLANS, OURS));
  stopped(run(planPage(true, [["input", { type: "text", placeholder: "Company" }]]), KAN_PLANS, OURS));
  const noGo = planPage(true).filter((x) => !(Array.isArray(x) && x[1] && x[1].id === "go"));
  stopped(run([...noGo, ["button", { id: "up" }, "Upgrade"]], KAN_PLANS, OURS));
  stopped(run([...noGo, ["button", { id: "trial" }, "Start free trial"]], KAN_PLANS, OURS));
  // a page that only says "Choose a plan" with no free plan on it: unchanged
  stopped(run(["body", ["h1", "Choose a plan"], ["button", { id: "pro" }, "Pro $20/mo"], ["button", "Continue"]], KAN_PLANS, OURS));
  // a free trial of a paid plan is no free plan here
  stopped(run(["body", ["h1", "Choose a plan"], ["button", { id: "t", "aria-pressed": "true" }, "Pro free trial"], ["button", { id: "p" }, "Pro $20/mo"], ["button", "Continue"]], KAN_PLANS, OURS));
});

// ---- passkey / WebAuthn / Touch ID pages on the providers (Kimi, 2026-12-08: Google's /v3/signin/challenge/pk) ----
const PASSKEY_URLS = [
  "https://accounts.google.com/v3/signin/challenge/pk?TL=placeholder&checkConnection=youtube&flowName=GlifWebSignIn",
  "https://accounts.google.com/signin/v2/challenge/pk?flowName=GlifWebSignIn",
  "https://accounts.google.com/v3/signin/challenge/sk?TL=placeholder",
  "https://github.com/sessions/two-factor/webauthn",
  "https://login.microsoftonline.com/common/fido/get?uiflavor=Web",
  "https://login.live.com/fido/get",
];
const NOT_PASSKEY_URLS = [
  GOOGLE_CHOOSER,
  "https://accounts.google.com/v3/signin/accountchooser?continue=placeholder",
  "https://accounts.google.com/v3/signin/challenge/pwd?TL=placeholder",
  "https://accounts.google.com/v3/signin/challenge/pkx",
  "https://github.com/login",
  "https://github.com/sessions/two-factor/app",
  "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x",
  "https://accounts.google.com.evil.example/v3/signin/challenge/pk",
  "http://accounts.google.com/v3/signin/challenge/pk",
  "https://app.example.com/challenge/pk",
];

test("passkey pages by URL: Google challenge/pk and /sk, GitHub webauthn, Microsoft FIDO; nothing else", () => {
  for (const u of PASSKEY_URLS) assert.strictEqual(S.signInPasskeyPage(u), true, u);
  for (const u of NOT_PASSKEY_URLS) assert.strictEqual(S.signInPasskeyPage(u), false, u);
  assert.strictEqual(S.signInPasskeyPage(null), false);
});

test("Google's passkey challenge (account chip shown, no passkey heading): stops with passkey, the chip is never pressed", () => {
  // what the run saw: the account's email in a chip (data-email), a vague heading, a Try another way link
  const pk = ["body", ["h1", "Verify it's you"],
    ["div", { "data-email": ME, role: "link", tabindex: "0", id: "chip" }, ["div", ME]],
    ["p", "Use your fingerprint, face or screen lock to verify it's you"],
    ["button", { id: "cont" }, "Continue"], ["button", { id: "other" }, "Try another way"]];
  for (const url of PASSKEY_URLS.slice(0, 3)) {
    const r = run(pk, url, { where: "provider", provider: "google" });
    assert.deepStrictEqual([r.res.outcome, r.res.reason, r.clicks], ["stopped", "passkey", []], url);
  }
  // the same words on a provider page with an unrecognised URL: still a passkey stop (no password field, no account list)
  const r2 = run(pk, "https://accounts.google.com/v3/signin/challenge/unknown", { where: "provider", provider: "google" });
  assert.deepStrictEqual([r2.res.reason, r2.clicks], ["passkey", []]);
  // GitHub's webauthn page isn't a provider sign-in page, but the stop line runs first there too
  const gh = run(["body", ["h1", "Two-factor authentication"], ["button", "Use security key"]], "https://github.com/sessions/two-factor/webauthn", { where: "provider", provider: "github" });
  assert.deepStrictEqual([gh.res.reason, gh.clicks], ["passkey", []]);
  // Microsoft's "Face, fingerprint, PIN or security key"
  const ms = run(["body", ["div", { role: "heading" }, "Sign in with a passkey"], ["p", "Face, fingerprint, PIN or security key"], ["button", "Next"]],
    "https://login.microsoftonline.com/common/fido/get", { where: "provider", provider: "microsoft" });
  assert.deepStrictEqual([ms.res.reason, ms.clicks], ["passkey", []]);
  // the chooser itself is still a chooser, and a GitHub login page's "Sign in with a passkey" button beside a password
  // field is the password stop, not a passkey one
  assert.deepStrictEqual(run(chooser(ME), GOOGLE_CHOOSER).clicks, ["acct0"]);
  const ghLogin = run(["body", ["h1", "Sign in to GitHub"], ["form", ["input", { type: "text", name: "login" }], ["input", { type: "password", name: "password" }],
    ["button", { type: "submit" }, "Sign in"]], ["button", { id: "pk" }, "Sign in with a passkey"]], "https://github.com/login");
  assert.deepStrictEqual([ghLogin.res.reason, ghLogin.clicks], ["provider-password", []]);
});

test("a passkey stop's event line says the human finishes it", () => {
  const ev = S.signInEvent("signin", { route: "none", outcome: "stopped", reason: "passkey" });
  assert.strictEqual(ev.reason, "passkey");
  assert.strictEqual(ev.line, "signin: none stopped (passkey: the human finishes with Touch ID / a passkey)");
});

// background.js trySignIn: chooser -> challenge/pk once, then stop; a later try in the same run presses nothing.
async function passkeyRun(pkUrl) {
  const CHOOSE = "https://accounts.google.com/v3/signin/accountchooser?continue=placeholder";
  const tab = { id: 7, windowId: 1, url: CHOOSE, status: "complete" };
  const pages = [];
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    tabs: { get: async () => tab, update: async () => tab, create: async () => tab, query: async () => [tab] },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      const name = o.func && o.func.name;
      if (name !== "signInPage") return [{ result: null }];
      pages.push(tab.url);
      // the chooser press sends the tab to the passkey page (and, before the fix, the page there was pressed again)
      if (tab.url === CHOOSE) { tab.url = pkUrl; return [{ result: { route: "chooser", outcome: "clicked", provider: "google" } }]; }
      tab.url = CHOOSE;
      return [{ result: { route: "chooser", outcome: "clicked", provider: "google" } }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  const log = [];
  const recipe = { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys", signIn: { sso: ["google"] } };
  const trySignIn = vm.runInContext("trySignIn", ctx);
  const ok = await trySignIn(7, recipe, ALL, log);
  const pagesFirst = pages.length;
  tab.url = CHOOSE; // the human (or Google) shows the chooser again later in the same run
  const again = await trySignIn(7, recipe, ALL, log);
  return { ok, again, log, pagesFirst, pagesAfter: pages.length };
}

test("background: Google sends the run to challenge/pk -> passkey stop after one chooser press; never pressed again in the run", async () => {
  const r = await passkeyRun("https://accounts.google.com/v3/signin/challenge/pk?TL=placeholder");
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.pagesFirst, 1, "one chooser press, the passkey page itself is never handed to signInPage");
  const lines = r.log.filter((e) => e.event === "signin").map((e) => e.line);
  assert.deepStrictEqual(lines, ["signin: none stopped (passkey: the human finishes with Touch ID / a passkey)"]);
  assert.ok(!lines.some((l) => l.includes("too-many-steps")));
  assert.strictEqual(r.again, false);
  assert.strictEqual(r.pagesAfter, 1, "a later sign-in try in the same run presses nothing (not the chooser either)");
  const gh = await passkeyRun("https://github.com/sessions/two-factor/webauthn");
  assert.deepStrictEqual(gh.log.filter((e) => e.event === "signin").map((e) => e.reason), ["passkey"], "not off-domain");
});

const pwPage = (autofill, extra = []) => ["body", ["h1", "Log in"],
  ["form", ["input", { type: "email", name: "email" }], ["input", { type: "password", name: "password", ...(autofill ? { "is:autofill": true } : {}) }],
    ["button", { id: "signin", type: "submit" }, "Sign in"], ...extra]];

test("Chrome-filled password: clicks the form's sign-in button, never reads the value", () => {
  const { res, clicks } = run(pwPage(true), LOGIN, { providers: [] });
  assert.deepStrictEqual(res, { route: "autofill", outcome: "clicked" });
  assert.deepStrictEqual(clicks, ["signin"]);
});

test("autofilled password still there after our click: needs-gesture (Chrome withheld it), stop", () => {
  const { res, clicks } = run(pwPage(true), LOGIN, { providers: [], tried: { autofill: true } });
  assert.deepStrictEqual(res, { route: "autofill", outcome: "stopped", reason: "needs-gesture" });
  assert.deepStrictEqual(clicks, []);
});

test("empty password field: waits for the human", () => {
  const { res, clicks } = run(pwPage(false), LOGIN, { providers: [] });
  assert.deepStrictEqual(res, { route: "autofill", outcome: "stopped", reason: "password-empty" });
  assert.deepStrictEqual(clicks, []);
});

test("autofill with sign_in off: stopped (policy)", () => {
  assert.strictEqual(run(pwPage(true), LOGIN, { providers: [], policy: { ...ALL, sign_in: false } }).res.reason, "policy");
});

test("a sign-up form with a password: never filled, stops", () => {
  const page = ["body", ["h1", "Create an account"], ["form", ["input", { type: "email" }], ["input", { type: "password", autocomplete: "new-password" }], ["button", "Sign up"]]];
  assert.strictEqual(run(page, "https://app.example.com/signup", { providers: [] }).res.reason, "password-signup");
});

const terms = (label, extra = []) => ["body", ["h1", "Almost there"],
  ["form", ["label", { for: "tos" }, label[0], ["a", { href: "/legal/terms?ref=signup" }, label[1]]], ["input", { type: "checkbox", id: "tos" }],
    ...extra, ["button", { id: "create", type: "submit" }, "Create account"]]];
const WELCOME = "https://app.example.com/welcome";

test("terms checkbox in a sign-up this run started: checked, submitted, recorded with the terms URL", () => {
  const { res, clicks, doc } = run(terms(["I agree to the ", "Terms of Service"]), WELCOME, { signup: true });
  assert.strictEqual(res.route, "terms");
  assert.deepStrictEqual(clicks, ["tos", "create"]);
  assert.strictEqual(doc.querySelector("#tos").checked, true);
  const ev = S.signInEvent("terms", { site: "example", url: res.termsUrl, domains: ["example.com"] });
  assert.strictEqual(ev.url, "https://app.example.com/legal/terms", "origin + path only");
  assert.strictEqual(ev.line, "terms accepted: example https://app.example.com/legal/terms");
  assert.strictEqual(S.signInEvent("terms", { site: "example", url: "https://other.example.net/terms", domains: ["example.com"] }).url, undefined, "off-domain terms URL dropped");
});

test("newsletter checkbox: never ticked; terms not in a sign-up we started, or without accept_terms: stop", () => {
  const news = run(["body", ["h1", "Almost there"], ["form", ["label", { for: "nl" }, "Send me product updates and the newsletter"], ["input", { type: "checkbox", id: "nl" }], ["button", "Continue"]]], WELCOME, { signup: true });
  assert.deepStrictEqual(news.clicks, []);
  assert.strictEqual(news.res.outcome, "stopped");
  const mixed = run(terms(["I agree to the Terms and to receive marketing emails ", "Terms"]), WELCOME, { signup: true });
  assert.deepStrictEqual(mixed.clicks, [], "terms bundled with marketing: never");
  assert.strictEqual(run(terms(["I agree to the ", "Terms of Service"]), WELCOME).res.reason, "terms-not-signup");
  const pol = run(terms(["I agree to the ", "Terms of Service"]), WELCOME, { signup: true, policy: DEFAULTS });
  assert.deepStrictEqual(pol.res, { route: "terms", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(pol.clicks, []);
});

test("an OAuth sign-up step by its URL (Novita's ...oauth_signup, 2026-12-07) is a sign-up page for the terms route", () => {
  for (const u of ["https://novita.example.com/user/oauth_signup", "https://app.example.com/user/login?type=oauth_signup", "https://app.example.com/signup/finish"]) {
    const { res, clicks } = run(terms(["I agree to the ", "Terms of Service"]), u);
    assert.strictEqual(res.route, "terms", u);
    assert.deepStrictEqual(clicks, ["tos", "create"], u);
  }
  // still only with sign_up + accept_terms
  const pol = run(terms(["I agree to the ", "Terms of Service"]), "https://novita.example.com/user/oauth_signup", { policy: DEFAULTS });
  assert.deepStrictEqual(pol.res, { route: "terms", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(pol.clicks, []);
  // a /welcome or /oauth/callback page is not a sign-up by its URL
  assert.strictEqual(run(terms(["I agree to the ", "Terms of Service"]), "https://app.example.com/oauth/callback?x=1").res.reason, "terms-not-signup");
});

test("terms on a form with other required fields: stops (the human fills the questionnaire)", () => {
  const r = run(terms(["I accept the ", "Privacy Policy"], [["input", { type: "text", name: "company", required: "" }]]), WELCOME, { signup: true });
  assert.strictEqual(r.res.reason, "signup-form");
  assert.deepStrictEqual(r.clicks, []);
});

test("cookie banner checkboxes are never treated as terms", () => {
  const page = ["body", ["h1", "Sign in"], ["div", { id: "cookie-banner" }, ["label", { for: "c" }, "I accept the privacy policy"], ["input", { type: "checkbox", id: "c" }], ["button", "Accept all"]]];
  const r = run(page, LOGIN, { signup: true, providers: [] });
  assert.deepStrictEqual(r.clicks, []);
});

const codePage = ["body", ["h1", "Check your email"], ["p", "We sent a code to your email"],
  ["form", ["input", { name: "code", id: "code", autocomplete: "one-time-code" }], ["button", { id: "verify", type: "submit" }, "Verify"]]];

test("email code: asks for the code, then types it and submits; needs the recipe's sender and email_codes", () => {
  assert.deepStrictEqual(run(codePage, LOGIN, { emailCode: true }).res, { route: "email-code", outcome: "need-code" });
  const typed = run(codePage, LOGIN, { emailCode: true, code: "123456" });
  assert.deepStrictEqual(typed.res, { route: "email-code", outcome: "filled" });
  assert.strictEqual(typed.doc.querySelector("#code").value, "123456");
  assert.deepStrictEqual(typed.clicks, ["verify"]);
  assert.strictEqual(run(codePage, LOGIN, { emailCode: false }).res.reason, "email-code-unconfigured");
  assert.strictEqual(run(codePage, LOGIN, { emailCode: true, policy: { ...ALL, email_codes: false } }).res.reason, "policy");
  assert.strictEqual(run(codePage, LOGIN, { emailCode: true, tried: { code: true, codeMs: 9000 } }).res.reason, "code-rejected");
});

test("email entry for a code: the profile email, only with a configured sender", () => {
  const page = ["body", ["h1", "Sign in"], ["form", ["input", { type: "email", name: "email", id: "em" }], ["button", { id: "send", type: "submit" }, "Continue"]]];
  const r = run(page, LOGIN, { emailCode: true, providers: [] });
  assert.deepStrictEqual(r.res, { route: "email-code", outcome: "clicked" });
  assert.strictEqual(r.doc.querySelector("#em").value, ME);
  assert.deepStrictEqual(run(page, LOGIN, { emailCode: false, providers: [] }).clicks, []);
});

test("email and code boxes on one form (Kimi): the code is asked for first, then the run waits for it", () => {
  const page = ["body", ["h1", "Log in"], ["form", ["input", { type: "email", name: "email", id: "em" }],
    ["input", { name: "code", id: "code", autocomplete: "one-time-code" }],
    ["button", { id: "send", type: "button" }, "Send code"], ["button", { id: "login", type: "submit", disabled: "" }, "Log in"]]];
  const r = run(page, LOGIN, { emailCode: true, providers: [] });
  assert.deepStrictEqual(r.res, { route: "email-code", outcome: "clicked" });
  assert.strictEqual(r.doc.querySelector("#em").value, ME);
  assert.deepStrictEqual(r.clicks, ["send"]);
  // once the code was asked for (tried.email), it waits for the code instead of asking again
  assert.deepStrictEqual(run(page, LOGIN, { emailCode: true, providers: [], tried: { email: true } }).res, { route: "email-code", outcome: "need-code" });
});

// Kimi (2026-12-08): one page for logging in and signing up; "Send code" stays disabled until the terms box is ticked
const kimi = (o = {}) => ["body", ["h1", "Log in"], ["main", ["form",
  ["input", { type: "email", name: "email", id: "em" }], ["input", { name: "code", id: "code", autocomplete: "one-time-code" }],
  ["button", { id: "send", type: "button", ...(o.enabled ? {} : { disabled: "" }) }, "Send code"],
  ["label", ["input", { type: "checkbox", id: "agree", ...(o.ticked ? { checked: "" } : {}) }], o.box || "Agree to ", ["a", { href: "/legal/terms" }, "Platform Terms"]],
  ...(o.extra || []),
  ["button", { id: "login", type: "submit", disabled: "" }, "Log in"]]],
  ["section", ["button", { id: "google", type: "button" }, "Continue with Google"]]];

test("Kimi: a terms box gating the emailed-code submit makes a combined page; ticked first with sign_up + accept_terms", () => {
  const r = run(kimi(), LOGIN, { emailCode: true, providers: [] });
  assert.deepStrictEqual(r.res, { route: "terms", outcome: "clicked", termsUrl: "https://app.example.com/legal/terms", combined: true });
  assert.deepStrictEqual(r.clicks, ["agree"]);
  assert.strictEqual(r.doc.querySelector("#agree").checked, true);
  assert.ok(!r.doc.querySelector("#em").value, "the email waits for the next look");
  // the next look: the box held and the button woke up, so the email goes in and Send code is pressed
  const next = run(kimi({ ticked: true, enabled: true }), LOGIN, { emailCode: true, providers: [], tried: { terms: 1 } });
  assert.deepStrictEqual(next.res, { route: "email-code", outcome: "clicked" });
  assert.deepStrictEqual(next.clicks, ["send"]);
  assert.strictEqual(next.doc.querySelector("#em").value, ME);
  // the drive probe calls it combined (so `click` on the box is allowed with sign_up + accept_terms)
  assert.strictEqual(run(kimi(), LOGIN, { probe: true }).res.combined, true);
  assert.strictEqual(run(kimi({ enabled: true }), LOGIN, { probe: true }).res.combined, undefined, "a box that gates nothing: not combined");
});

test("Kimi: the terms box in a role=contentinfo block inside main still counts (not the page footer)", () => {
  const page = (inMain) => ["body", ["h1", "Log in"], ["main", ["form",
    ["input", { type: "email", name: "email", id: "em" }], ["input", { name: "code", id: "code", autocomplete: "one-time-code" }],
    ["button", { id: "send", type: "button", disabled: "" }, "Send code"], ["button", { id: "login", type: "submit", disabled: "" }, "Log in"]],
    ["div", { role: "contentinfo" }, ["label", ["input", { type: "checkbox", id: "agree" }], "Agree to ", ["a", { href: "/legal/terms" }, "Platform Terms"]]]]];
  const r = run(page(), LOGIN, { emailCode: true, providers: [] });
  assert.strictEqual(r.clicks[0], "agree");
  assert.strictEqual(r.res.combined, true);
});

test("Kimi: terms ticked but Send code still disabled until the email is typed: the email goes in first, no click", () => {
  const r = run(kimi({ ticked: true }), LOGIN, { emailCode: true, providers: [], tried: { terms: 1 } });
  assert.deepStrictEqual(r.res, { route: "email-code", outcome: "typed" });
  assert.strictEqual(r.doc.querySelector("#em").value, ME);
  assert.ok(!r.clicks.includes("send"));
});

test("Kimi: with sign_up or accept_terms off it stops (policy), nothing ticked or typed; other limits", () => {
  for (const policy of [DEFAULTS, { ...ALL, sign_up: false }, { ...ALL, accept_terms: false }]) {
    const r = run(kimi(), LOGIN, { emailCode: true, providers: [], policy });
    assert.deepStrictEqual(r.res, { route: "terms", outcome: "stopped", reason: "policy" }, JSON.stringify(policy));
    assert.deepStrictEqual(r.clicks, []);
    assert.strictEqual(r.doc.querySelector("#agree").checked, false);
  }
  // a tick that didn't hold twice is the human's
  assert.strictEqual(run(kimi(), LOGIN, { emailCode: true, providers: [], tried: { terms: 2 } }).res.reason, "needs-gesture");
  // another required box beside it: a sign-up form
  const extra = [["label", ["input", { type: "checkbox", id: "age", required: "" }], "I am over 18"]];
  assert.strictEqual(run(kimi({ extra }), LOGIN, { emailCode: true, providers: [] }).res.reason, "signup-form");
  // a marketing box is never a terms box: nothing gates, so no route (the human's)
  const mk = run(kimi({ box: "Send me marketing emails and the " }), LOGIN, { emailCode: true, providers: [] });
  assert.deepStrictEqual(mk.res, { route: "email-code", outcome: "stopped", reason: "no-submit" });
  assert.deepStrictEqual(mk.clicks, []);
  // a password field in the form: not ours
  const pwForm = run(kimi({ extra: [["input", { type: "password", id: "pw" }]] }), LOGIN, { probe: true });
  assert.strictEqual(pwForm.res.combined, undefined);
});

test("routes and reasons: the same fixed lists as the helper's re-validation (src/core/signin.ts)", () => {
  const strs = (src, name) => {
    const code = src.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n"); // comment lines out
    const m = code.match(new RegExp(`${name} = [\\[(]([\\s\\S]*?)[\\])]`));
    return m[1].match(/"([^"]+)"/g).map((x) => x.slice(1, -1));
  };
  for (const f of ["src/core/signin.ts"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    assert.deepStrictEqual(strs(src, "ROUTES"), S.SIGNIN_ROUTES, f);
    assert.deepStrictEqual(strs(src, "REASONS"), S.SIGNIN_REASONS, f);
  }
});

test("events: fixed kinds only, never page text", () => {
  const e = S.signInEvent("signin", { route: "sso", outcome: "stopped", reason: "Click here <script>" });
  assert.strictEqual(e.line, "signin: sso stopped (no-route)");
  assert.strictEqual(S.signInEvent("signin", { route: "autofill", outcome: "stopped", reason: "needs-gesture" }).line, "signin: autofill stopped (needs-gesture)");
  assert.strictEqual(S.signInEvent("signin", { route: "chooser", outcome: "ok" }).line, "signin: chooser ok");
  assert.strictEqual(S.signInEvent("terms", { site: "Bad Site!" }).site, "unknown");
});

test("policy: a job without one is a default deny; unknown providers are dropped", () => {
  assert.deepStrictEqual(S.signInPolicy(undefined), { sign_in: false, sign_up: false, accept_terms: false, email_codes: false, magic_links: false, sso_providers: [], consent: "basic_only", age_confirmed: false });
  assert.strictEqual(S.signInPolicy({ consent: "everything" }).consent, "basic_only", "only the exact 'any' loosens consent");
  assert.strictEqual(S.signInPolicy({ consent: "any" }).consent, "any");
  assert.deepStrictEqual(S.signInPolicy({ sign_in: "yes", sso_providers: ["google", "evil", "google"] }).sso_providers, ["google"]);
  assert.strictEqual(S.signInPolicy({ sign_in: "yes" }).sign_in, false, "only true is on");
  assert.deepStrictEqual(S.signInProviders({ signIn: { sso: ["github", "google"] } }, S.signInPolicy({ sso_providers: ["google"] })), ["google"]);
});

// background.js: a job with no policy never runs a sign-in route; it waits for the human (badge LOGIN).
test("background: no policy on the job -> signin: none stopped (policy), then the human", async () => {
  const calls = [];
  const tab = { id: 7, windowId: 1, url: "https://app.example.com/login", status: "complete" };
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } }, // agreed to automation
    action: { setBadgeText: (o) => calls.push(["badge", o.text]), setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    tabs: { get: async () => tab, update: async () => tab, create: async () => tab, query: async () => [tab] },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => { calls.push(["exec", o.world, o.func && o.func.name]); return [{ result: null }]; } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  const log = [];
  const ok = await vm.runInContext("trySignIn", ctx)(7, { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys" }, undefined, log);
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(log.map((e) => e.line), ["signin: none stopped (policy)"]);
  assert.ok(!calls.some((c) => c[2] === "signInPage"), "no in-page sign-in ran");
});

// ---------------- magic links (policy magic_links) ----------------
const SENDER = "login@example.com";
const MAGIC = "https://app.example.com/auth/magic?token=placeholder";
const linkSentPage = ["body", ["h1", "Check your email"], ["p", "We sent a sign-in link to your email address."],
  ["form", ["input", { type: "email", name: "email", id: "em" }], ["button", { id: "resend", type: "submit" }, "Resend"]]];

test("magic link: the site said it sent a link -> need-link only with magic_links and the recipe's sender", () => {
  const on = { ...ALL, magic_links: true };
  assert.deepStrictEqual(run(linkSentPage, LOGIN, { emailCode: true, policy: on }).res, { route: "magic-link", outcome: "need-link" });
  const off = run(linkSentPage, LOGIN, { emailCode: true, policy: ALL });
  assert.deepStrictEqual(off.res, { route: "magic-link", outcome: "stopped", reason: "policy" }, "policy off (the default)");
  assert.deepStrictEqual(off.clicks, []);
  assert.strictEqual(run(linkSentPage, LOGIN, { emailCode: false, policy: on }).res.reason, "email-code-unconfigured");
  assert.strictEqual(run(linkSentPage, LOGIN, { emailCode: true, policy: on, tried: { email: true, link: true } }).res.reason, "link-rejected");
  assert.strictEqual(S.signInPolicy({ magic_links: "yes" }).magic_links, false, "only true is on");
});

test("magic link: the profile email goes in with magic_links on even when email_codes is off; neither -> policy", () => {
  const page = ["body", ["h1", "Sign in"], ["form", ["input", { type: "email", name: "email", id: "em" }], ["button", { id: "send", type: "submit" }, "Send me a magic link"]]];
  const r = run(page, LOGIN, { emailCode: true, providers: [], policy: { ...ALL, email_codes: false, magic_links: true } });
  assert.deepStrictEqual(r.res, { route: "email-code", outcome: "clicked" });
  assert.deepStrictEqual(r.clicks, ["send"]);
  assert.strictEqual(run(page, LOGIN, { emailCode: true, providers: [], policy: { ...ALL, email_codes: false, magic_links: false } }).res.reason, "policy");
});

test("magic link: the message must be from the recipe's sender and recent", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const cfg = { from: SENDER, since: 10, now };
  assert.strictEqual(S.signInMagicMessage({ rows: 1, email: SENDER, at: now - 60000 }, cfg), null);
  assert.strictEqual(S.signInMagicMessage({ rows: 1, email: SENDER, at: null }, cfg), null, "no row date: Gmail's after: search decides");
  assert.strictEqual(S.signInMagicMessage({ rows: 1, email: SENDER, at: now - 11 * 60000 }, cfg), "message-stale");
  assert.strictEqual(S.signInMagicMessage({ rows: 1, email: "someone.else@example.net", at: now }, cfg), "wrong-sender");
  assert.strictEqual(S.signInMagicMessage({ rows: 1, email: "login@example.com.evil.example", at: now }, { ...cfg, from: "example.com" }), "wrong-sender");
  assert.strictEqual(S.signInMagicMessage({ rows: 1, email: "login@mail.example.com", at: now }, { ...cfg, from: "example.com" }), null, "a sender domain covers its subdomains");
  assert.strictEqual(S.signInMagicMessage({ rows: 0 }, cfg), "no-email");
  assert.strictEqual(S.signInMagicMessage(null, cfg), "no-email");
});

test("magic link (navmodel-engine, opt-in selfFirst): an on-domain sign-in link carrying an encoded callbackUrl is the link itself", () => {
  const D = ["example.com"];
  const CB = "https://app.example.com/api/auth/callback/resend?callbackUrl=https%3A%2F%2Fapp.example.com%2Foverview&token=placeholder&email=x%40example.com";
  const links = [{ href: CB, text: "Sign in" }, { href: CB, text: CB }, { href: "https://www.example.com/", text: "example" }];
  assert.deepStrictEqual(S.signInMagicPick(links, D), { url: "https://app.example.com/overview" }, "default (extension): unchanged, the old unwrap");
  assert.deepStrictEqual(S.signInMagicPick(links, D, { selfFirst: true }), { url: CB }, "selfFirst: the callback link itself, token kept");
  // a real on-domain click tracker (no sign-in word in its own path) is still unwrapped under selfFirst
  const AH = "https://app.example.com/ahoy/messages/abc/click?url=https%3A%2F%2Fapp.example.com%2Fauth%2Fmagic%3Ftoken%3Dp";
  assert.deepStrictEqual(S.signInMagicPick([{ href: AH, text: "Sign in" }], D, { selfFirst: true }), { url: "https://app.example.com/auth/magic?token=p" });
  // off-domain stays off-domain; http stays refused
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://example.com.evil.example/api/auth/callback/x?callbackUrl=https%3A%2F%2Fapp.example.com%2F", text: "Sign in" }], D, { selfFirst: true }).url, "https://app.example.com/", "off-domain wrapper: old tracker rule, destination gate");
  assert.deepStrictEqual(S.signInMagicPick([{ href: "http://app.example.com/api/auth/callback/x?token=p", text: "Sign in" }], D, { selfFirst: true }), { reason: "link-not-https" });
});

test("magic link (navmodel-engine, selfFirst): of several on-domain sign-in-worded links, the ONE sign-in path with a token parameter", () => {
  const D = ["example.cc"];
  const V = "https://app.example.cc/api/auth/magic-link/verify?token=abcdefghijklmnopqrstuvwx&callbackURL=https%3A%2F%2Fapp.example.cc%2Fhome";
  const links = [{ href: V, text: "Sign in" }, { href: V, text: V }, { href: "https://app.example.cc/login", text: "Log in to your dashboard" }];
  assert.deepStrictEqual(S.signInMagicPick(links, D, { selfFirst: true }), { url: V });
  assert.deepStrictEqual(S.signInMagicPick(links, D), { reason: "links-several" }, "default (extension): unchanged");
  const two = [...links, { href: "https://app.example.cc/api/auth/magic-link/verify?token=zyxwvutsrqponmlkjihgfedcba", text: "Sign in" }];
  assert.deepStrictEqual(S.signInMagicPick(two, D, { selfFirst: true }), { reason: "links-several" }, "two token links: no guess");
  const short = [{ href: "https://app.example.cc/auth/verify?token=abc", text: "Sign in" }, { href: "https://app.example.cc/login", text: "Log in" }];
  assert.deepStrictEqual(S.signInMagicPick(short, D, { selfFirst: true }), { reason: "links-several" }, "a short value is no one-time token");
  const reset = [{ href: "https://app.example.cc/reset-password?token=abcdefghijklmnopqrstuvwx", text: "Reset" }, { href: "https://app.example.cc/login", text: "Log in" }];
  assert.strictEqual(S.signInMagicPick(reset, D, { selfFirst: true }).url, "https://app.example.cc/login", "a reset link is never a sign-in link (BAD), the one left stands");
});

test("magic link: exactly one https sign-in link on the recipe's domains; several, off-domain or http stop", () => {
  const D = ["example.com"];
  const footer = [{ href: "https://app.example.com/unsubscribe?u=placeholder", text: "Unsubscribe" }, { href: "https://www.example.com/privacy", text: "Privacy" }];
  assert.deepStrictEqual(S.signInMagicPick([{ href: MAGIC, text: "Sign in to Example" }, { href: MAGIC, text: MAGIC }, ...footer], D), { url: MAGIC },
    "the button and its plain-text copy are one link");
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://auth.app.example.com/l/placeholder", text: "Log in" }], D), { url: "https://auth.app.example.com/l/placeholder" }, "a subdomain of the recipe's domain");
  assert.deepStrictEqual(S.signInMagicPick([{ href: MAGIC, text: "Sign in" }, { href: "https://app.example.com/auth/magic?token=other", text: "Sign in" }], D), { reason: "links-several" });
  // ESP click-trackers: the lone tracked https CTA is picked (tracked: true) and the landing check
  // (trySignIn's runSignin, and the drive's --email-from session) verifies the destination is on
  // the recipe's domains - the domain gate applies to the destination, not the tracker wrapper.
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://click.mailer.example.net/ls/placeholder", text: "Sign in to Example" }], D),
    { url: "https://click.mailer.example.net/ls/placeholder", tracked: true });
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://click.mailer.example.net/ls/one", text: "Sign in to Example" }, { href: "https://click.mailer.example.net/ls/two", text: "Sign in" }], D),
    { reason: "links-several" }, "several tracked CTAs stay ambiguous");
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://example.com.evil.example/auth/magic", text: "Sign in" }], D), { reason: "link-off-domain" });
  assert.deepStrictEqual(S.signInMagicPick([{ href: "http://app.example.com/auth/magic?token=placeholder", text: "Sign in" }], D), { reason: "link-not-https" });
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://app.example.com:8443/auth/magic", text: "Sign in" }], D), { reason: "link-off-domain" });
  assert.deepStrictEqual(S.signInMagicPick(footer, D), { reason: "no-link" });
  assert.deepStrictEqual(S.signInMagicPick([{ href: "https://app.example.com/reset-password?t=placeholder", text: "Reset your password" }], D), { reason: "no-link" });
  assert.deepStrictEqual(S.signInMagicPick(null, D), { reason: "no-link" });
});

test("magic link: the Gmail readers return the newest row's sender and date (no text) and the last message's links", () => {
  mini.install(["body", ["table", ["tbody",
    ["tr", { class: "zA" }, ["td", ["div", { class: "yW" }, ["span", { email: SENDER }, "Example"]]], ["td", "Your sign-in link - Click to sign in"], ["td", { class: "xW" }, ["span", { title: "Mon, Dec 7, 2026, 11:58 AM" }, "11:58"]]],
    ["tr", { class: "zA" }, ["td", ["div", { class: "yW" }, ["span", { email: "older@example.com" }, "Older"]]]]]]], { url: "https://mail.google.com/mail/u/0/#search/placeholder" });
  const top = S.signInGmailNewest();
  assert.deepStrictEqual(Object.keys(top).sort(), ["at", "email", "rows", "signedIn", "thread"], "never the row's text");
  assert.strictEqual(top.email, SENDER);
  assert.strictEqual(top.rows, 2);
  assert.ok(Number.isFinite(top.at));
  mini.install(["body",
    ["div", { class: "a3s" }, ["a", { href: "https://app.example.com/auth/magic?token=older" }, "Sign in"]],
    ["div", { class: "a3s" }, ["a", { href: MAGIC }, "Sign in"], ["a", { href: "https://app.example.com/unsubscribe" }, "Unsubscribe"]]], { url: "https://mail.google.com/mail/u/0/#search/placeholder" });
  const links = S.signInGmailLinks();
  assert.deepStrictEqual(links.map((l) => l.href), [MAGIC, "https://app.example.com/unsubscribe"], "only the newest open message");
  assert.deepStrictEqual(S.signInMagicPick(links, ["example.com"]), { url: MAGIC });
});

// background.js trySignIn with a fake chrome: the Gmail tab, the run tab, scripted page answers.
async function magicRun({ links, landing, top, policy = { ...ALL, magic_links: true } }) {
  const runTab = { id: 7, windowId: 1, url: "https://app.example.com/login/check-email", status: "complete" };
  const gmailTab = { id: 9, windowId: 1, url: "", status: "complete" };
  const updates = [], removed = [], calls = [];
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } }, // agreed to automation
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    tabs: {
      get: async (id) => (id === 9 ? gmailTab : runTab),
      create: async (o) => { gmailTab.url = o.url; calls.push(["create", o.active]); return gmailTab; },
      update: async (id, o) => { if (o.url) { updates.push([id, o.url]); if (id === 7) runTab.url = landing || o.url; } return id === 9 ? gmailTab : runTab; },
      remove: async (id) => { removed.push(id); },
      query: async () => [runTab],
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      const name = o.func && o.func.name;
      calls.push(["exec", o.target.tabId, o.world, name]);
      if (name === "signInPage") return [{ result: runTab.url.includes("check-email") ? { route: "magic-link", outcome: "need-link" } : { route: "none", outcome: "stopped", reason: "no-route" } }];
      // the strict reader (security review 2026-12-21 H4, M7): the profile's own account, the search rows (dated, every
      // participant), the one row opened, then its newest message (sender and date read, links outside quotes)
      const t = top || { signedIn: true, rows: 1, email: SENDER, at: Date.now() - 60000 };
      if (name === "gmailAccount") return [{ result: ME }];
      if (name === "gmailSearchRows") return [{ result: { signedIn: true, rows: [{ email: t.email, emails: [t.email], at: t.at, thread: "abcdef0123", text: "Sign in" }] } }];
      if (name === "gmailOpenRow") return [{ result: true }];
      if (name === "gmailOpenedMessage") return [{ result: { who: t.email, at: t.at, links } }];
      return [{ result: null }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  // the reader's bounded waits on a fast clock: each look at the time is 200 ms later (sleeps are immediate here)
  vm.runInContext("{ const real = Date.now; let t = real(); Date.now = () => (t += 200); }", ctx);
  const log = [];
  const recipe = { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys", signIn: { emailCode: { from: SENDER, since: 10 } } };
  const ok = await vm.runInContext("trySignIn", ctx)(7, recipe, policy, log);
  // the Gmail tab's own moves (inbox, then the profile's slot's search) are not navigation of the run's tab
  return { ok, log, updates: updates.filter((u) => u[0] !== 9), removed, calls, runTab };
}

test("background magic link: one valid link -> opened in the run's tab, the Gmail tab closed, nothing of it logged", async () => {
  const r = await magicRun({ links: [{ href: MAGIC, text: "Sign in" }], landing: "https://app.example.com/dashboard" });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.log.filter((e) => e.event !== "signin-step").map((e) => e.line), ["signin: magic-link ok"]);
  assert.deepStrictEqual(r.updates, [[7, MAGIC]], "the run's own tab, nothing else navigated");
  assert.deepStrictEqual(r.removed, [9], "the Gmail tab is closed");
  assert.ok(r.calls.some((c) => c[0] === "create" && c[1] === false), "Gmail opened in a background tab");
  assert.ok(!JSON.stringify(r.log).includes("token"), "the link is never in the events");
  const gm = r.calls.filter((c) => c[1] === 9).map((c) => c[3]);
  assert.deepStrictEqual([...new Set(gm)], ["gmailAccount", "gmailSearchRows", "gmailOpenRow", "gmailOpenedMessage"], "only the minimal Gmail reads and the one row click");
});

test("background magic link: two links, wrong sender, stale, off-domain landing -> stopped with a fixed reason", async () => {
  const two = await magicRun({ links: [{ href: MAGIC, text: "Sign in" }, { href: "https://app.example.com/auth/magic?token=other", text: "Sign in" }] });
  assert.deepStrictEqual([two.ok, two.log.filter((e) => e.event !== "signin-step").map((e) => e.line), two.updates], [false, ["signin: magic-link stopped (links-several)"], []]);
  const wrong = await magicRun({ links: [{ href: MAGIC, text: "Sign in" }], top: { signedIn: true, rows: 1, email: "someone.else@example.net", at: Date.now() } });
  // another sender's row is never picked (KR6.pickGmailRow): no message of ours arrives in the bounded wait
  assert.deepStrictEqual([wrong.log.filter((e) => e.event !== "signin-step").map((e) => e.line), wrong.updates], [["signin: magic-link stopped (no-email)"], []]);
  assert.ok(!wrong.calls.some((c) => c[3] === "gmailOpenRow"), "a message from someone else is never opened");
  const stale = await magicRun({ links: [{ href: MAGIC, text: "Sign in" }], top: { signedIn: true, rows: 1, email: SENDER, at: Date.now() - 3600000 } });
  assert.deepStrictEqual(stale.log.filter((e) => e.event !== "signin-step").map((e) => e.line), ["signin: magic-link stopped (no-email)"]);
  const off = await magicRun({ links: [{ href: MAGIC, text: "Sign in" }], landing: "https://phish.example.net/landing" });
  assert.deepStrictEqual([off.ok, off.log.filter((e) => e.event !== "signin-step").map((e) => e.line)], [false, ["signin: magic-link stopped (off-domain)"]]);
  assert.ok(!JSON.stringify(off.log).includes("phish"), "never the landing URL either");
});

// ---- drive on sign-in pages (background.js loginGate / loginTargetProblem): signInPage's probe mode ----
const probe = (tree, url, mark) => {
  const { res, clicks } = run(tree, url, { probe: true, mark });
  assert.deepStrictEqual(clicks, [], "a probe clicks nothing");
  return res;
};
const SIGNIN_FORM = (extra = []) => ["body", ["h1", "Sign in to Example"],
  ["form", ["input", { type: "email", name: "email", "data-keystand-t": "m-email" }],
    ["input", { type: "password", name: "password", "data-keystand-t": "m-pw" }],
    ["input", { type: "text", name: "code", autocomplete: "one-time-code", "data-keystand-t": "m-code" }],
    ["button", { type: "submit", "data-keystand-t": "m-submit" }, "Sign in"],
    ["button", { "data-keystand-t": "m-google" }, "Continue with Google"],
    ["button", { "data-keystand-t": "m-passkey" }, "Sign in with a passkey"],
    ["label", ["input", { type: "checkbox", "data-keystand-t": "m-terms" }], "I agree to the Terms of Service"]], ...extra];

test("probe: classifies the marked element (never reads a password value) and acts on nothing", () => {
  const url = "https://app.example.com/login";
  const kind = (m) => probe(SIGNIN_FORM(), url, m);
  assert.strictEqual(kind("m-pw").el, "password");
  assert.strictEqual(kind("m-email").el, "email");
  assert.strictEqual(kind("m-code").el, "code");
  assert.strictEqual(kind("m-submit").el, "control");
  assert.deepStrictEqual([kind("m-google").el, kind("m-google").provider], ["sso", "google"]);
  assert.strictEqual(kind("m-passkey").el, "passkey");
  assert.strictEqual(kind("m-terms").el, "terms");
  const r = kind(null);
  assert.deepStrictEqual([r.probe, r.stop, r.signup, r.el], [true, null, false, null]);
});

test("probe: stop lines and sign-up pages", () => {
  const cap = probe(SIGNIN_FORM([["iframe", { src: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/placeholder" }]]), "https://app.example.com/login");
  assert.strictEqual(cap.stop, "captcha");
  const tel = probe(["body", ["h1", "Sign in"], ["input", { type: "tel", name: "phone" }]], "https://app.example.com/login");
  assert.strictEqual(tel.stop, "phone");
  const up = probe(["body", ["h1", "Create your account"], ["button", "Continue with Google"]], "https://app.example.com/signup");
  assert.deepStrictEqual([up.stop, up.signup], [null, true]);
});

test("route filter (keystand signin --route): email skips SSO, sso skips the email entry", () => {
  const page = ["body", ["h1", "Sign in"], ["button", { id: "g" }, "Continue with Google"],
    ["form", ["input", { type: "email", name: "email" }], ["button", { type: "submit", id: "go" }, "Continue"]]];
  const url = "https://app.example.com/login";
  const viaEmail = run(page, url, { only: "email", emailCode: true, listed: ["google"] });
  assert.deepStrictEqual([viaEmail.res.route, viaEmail.res.outcome, viaEmail.clicks], ["email-code", "clicked", ["go"]]);
  const viaSso = run(page, url, { only: "sso", emailCode: true, listed: ["google"] });
  assert.deepStrictEqual([viaSso.res.route, viaSso.res.outcome, viaSso.clicks], ["sso", "clicked", ["g"]]);
  const auto = run(page, url, { emailCode: true, listed: ["google"] });
  assert.strictEqual(auto.res.route, "sso", "auto keeps the documented order");
  const prov = run(chooser(ME), GOOGLE_CHOOSER, { only: "email" });
  assert.deepStrictEqual([prov.res.outcome, prov.clicks], ["stopped", []], "a provider page is the sso route's only");
});

test("password page with a 'Send me a login code' fallback: click it, switch to the email-code route", () => {
  const page = ["body", ["h1", "Log in"],
    ["form", ["input", { type: "password", name: "password" }],
      ["a", { href: "#" }, "Send me a login code"], ["button", "Continue"]]];
  const { res, clicks } = run(page, LOGIN, { providers: [] });
  assert.deepStrictEqual(res, { route: "email-code", outcome: "clicked" });
  assert.deepStrictEqual(clicks, ["Send me a login code"]);
});

test("password page without a code fallback: still stops for the human", () => {
  const page = ["body", ["h1", "Log in"],
    ["form", ["input", { type: "password", name: "password" }], ["button", "Continue"]]];
  const { res, clicks } = run(page, LOGIN, { providers: [] });
  assert.deepStrictEqual(res, { route: "autofill", outcome: "stopped", reason: "password-empty" });
  assert.deepStrictEqual(clicks, []);
});

// ---- Jina (2026-12-08): a login modal over an app page, provider buttons that are clickable divs with icon-font text,
// and Google in a popup window ----
const engine = require("../extension/engine.js");
const APP_NAV = ["nav", ...["Reader", "Embeddings", "Reranker", "Usage", "Docs"].map((t) => ["a", { href: "/" + t.toLowerCase() }, t])];
const jinaModal = (o = {}) => ["div", { style: "position: fixed; top: 0px; left: 0px; width: 1000px; height: 800px" },
  ["div", { class: "card" },
    ["div", o.ask || "Log in to Lab"],
    ["div", { id: "g", ...(o.attrs || { onclick: "go()" }), ...(o.style ? { style: o.style } : {}) },
      ["i", { class: "q-icon material-icons", "aria-hidden": "true" }, "login"], ["span", o.label || "Login with Google"]],
    ["div", { id: "gh", onclick: "go()" }, ["span", "Login with GitHub"]]]];
const JINA_URL = "https://app.example.com/api-dashboard/reader";

test("Jina: a plain fixed login overlay (no role=dialog) over an app page is a sign-in page; icon glyph names are not label", () => {
  mini.install(["body", APP_NAV, ["main", ["h1", "Reader"], ["button", "Log in"]], jinaModal()], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), true);
  // "Continue with Google" under a "Log in to Lab" line, the control a div found by where its pointer cursor starts
  mini.install(["body", APP_NAV, ["main", ["h1", "Reader"]], jinaModal({ label: "Continue with Google", attrs: {}, style: "cursor: pointer" })], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), true);
  // not: the same app page with the overlay closed, or an overlay that doesn't ask to sign in ("Connect GitHub")
  mini.install(["body", APP_NAV, ["main", ["h1", "Reader"], ["button", "Log in"]]], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), false);
  mini.install(["body", APP_NAV, ["main", ["h1", "Integrations"]], ["div", { style: "position: fixed; width: 600px; height: 400px" },
    ["div", "Add an integration"], ["div", { onclick: "x()" }, "Connect GitHub"]]], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), false);
  // not: a signed-in page's overlay (Sign out visible)
  mini.install(["body", APP_NAV, ["button", "Sign out"], jinaModal()], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), false);
  // a small fixed strip (a sticky banner with a sign-in button) is no overlay
  mini.install(["body", APP_NAV, ["div", { style: "position: fixed; width: 1000px; height: 60px" }, ["div", "Log in to save"], ["div", { onclick: "x()" }, "Login with Google"]]], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), false);
});

test("Jina: a role=dialog login modal inside an open shadow root is a sign-in page", () => {
  mini.install(["body", APP_NAV, ["lab-app", { shadow: [["div", { role: "dialog" }, ["h2", "Sign in"], ["button", "Continue with Google"]]] }]], { url: JINA_URL });
  assert.strictEqual(engine.looksLikeLogin(), true);
});

test("Jina: signInPage presses the clickable-div provider button in the overlay (icon text ignored), once", () => {
  const { res, clicks } = run(["body", APP_NAV, jinaModal()], JINA_URL, { listed: ["google"] });
  assert.deepStrictEqual([res.route, res.outcome, res.provider], ["sso", "clicked", "google"]);
  assert.deepStrictEqual(clicks.filter((c) => c !== "div"), ["g"], "one press, on the Google control (the rest is bubbling)");
  // a clickable wrapper round the real button with the same words: one press, on the button
  const wrapped = ["body", APP_NAV, ["div", { style: "position: fixed; width: 900px; height: 600px" }, ["div", "Log in to Lab"],
    ["div", { id: "wrap", onclick: "x()" }, ["button", { id: "btn" }, "Continue with Google"]]]];
  const w = run(wrapped, JINA_URL, { listed: ["google"] });
  assert.deepStrictEqual([w.res.outcome, w.clicks[0]], ["clicked", "btn"]);
  // sign_in off: nothing pressed
  const off = run(["body", APP_NAV, jinaModal()], JINA_URL, { listed: ["google"], policy: { ...ALL, sign_in: false } });
  assert.deepStrictEqual([off.res.outcome, off.res.reason, off.clicks], ["stopped", "policy", []]);
  // the probe names the div a provider button (so drive click gets the SSO rules, not "any control")
  const mark = ["body", APP_NAV, jinaModal({ attrs: { onclick: "go()", "data-keystand-t": "m1" } })];
  const p = run(mark, JINA_URL, { probe: true, mark: "m1" });
  assert.deepStrictEqual([p.res.el, p.res.provider], ["sso", "google"]);
});

test("signInPopupWatch: counts the page's window.open calls and the blocked (null) ones; never the URL; restores open", () => {
  const orig = function (u) { return u.includes("blocked") ? null : { closed: false }; };
  const ctx = {};
  ctx.open = orig;
  const inner = new vm.Script(`(${S.signInPopupWatch.toString()})`).runInNewContext({ window: ctx });
  const fn = (m) => JSON.parse(JSON.stringify(inner(m)));
  assert.deepStrictEqual(fn("on"), { calls: 0, blocked: 0 });
  ctx.open("https://accounts.google.com/o/oauth2/v2/auth?x=1");
  assert.deepStrictEqual(fn("peek"), { calls: 1, blocked: 0 });
  ctx.open("https://blocked.example/");
  const out = fn("off");
  assert.deepStrictEqual(out, { calls: 2, blocked: 1 });
  assert.ok(!JSON.stringify(out).includes("google"), "no URL in the answer");
  assert.strictEqual(ctx.open, orig, "the page's own window.open is back");
  assert.strictEqual(fn("peek"), null);
});

test("popup reasons are in the fixed list", () => {
  for (const r of ["popup-blocked", "popup-closed"]) assert.ok(S.SIGNIN_REASONS.includes(r), r);
});

// ---- a one-time code split over one-digit boxes (Zilliz, 2026-12-08) ----
// Six boxes that each take one digit are ONE code field: the code goes one digit per box (input events), never the
// whole code into box 1; boxes typed tel are a code group, not a phone number; two groups or stray boxes stay unknown.
const box = (i, o = {}) => ["div", { class: "cell" }, ["input", { id: `d${i}`, maxlength: "1", inputmode: "numeric", type: o.type || "text", "aria-label": `Digit ${i + 1}` }]];
const splitPage = (n = 6, o = {}) => ["body", ["h1", "Check your email"], ["p", "Enter the 6-digit code we emailed you"],
  ["form", ["div", { class: "otp" }, ...Array.from({ length: n }, (_, i) => box(i, o))], ["button", { id: "verify", type: "submit" }, "Verify"]]];
const digits = (doc, n = 6) => Array.from({ length: n }, (_, i) => doc.querySelector(`#d${i}`).value).join("");

test("split code boxes: one group is the code field; one digit per box, then Verify once", () => {
  assert.deepStrictEqual(run(splitPage(), LOGIN, { emailCode: true }).res, { route: "email-code", outcome: "need-code" });
  const typed = run(splitPage(), LOGIN, { emailCode: true, code: "482913" });
  assert.deepStrictEqual(typed.res, { route: "email-code", outcome: "filled" });
  assert.strictEqual(digits(typed.doc), "482913", "each box holds its own digit");
  assert.strictEqual(typed.doc.querySelector("#d0").value, "4", "never the whole code in the first box");
  assert.deepStrictEqual(typed.clicks, ["verify"]);
});

test("split code boxes typed tel are a code group, not a phone stop", () => {
  const typed = run(splitPage(6, { type: "tel" }), LOGIN, { emailCode: true, code: "482913" });
  assert.deepStrictEqual(typed.res, { route: "email-code", outcome: "filled" });
  assert.strictEqual(digits(typed.doc), "482913");
  // a real phone field next to the boxes still stops
  const withPhone = ["body", ["h1", "Verify"], ["form", ["input", { type: "tel", name: "phone" }], ["div", ...Array.from({ length: 6 }, (_, i) => box(i))]]];
  assert.strictEqual(run(withPhone, LOGIN, { emailCode: true, code: "482913" }).res.reason, "phone");
});

test("split code boxes: a code of the wrong length, two groups, or a group beside another code field stay the human's", () => {
  assert.strictEqual(run(splitPage(), LOGIN, { emailCode: true, code: "48291" }).res.reason, "code-field-unknown");
  const two = ["body", ["h1", "Check your email"], ["form", ["div", ...Array.from({ length: 4 }, (_, i) => box(i))], ["input", { type: "text", name: "other" }], ["div", ...Array.from({ length: 4 }, (_, i) => box(i + 4))]]];
  assert.strictEqual(run(two, LOGIN, { emailCode: true, code: "4829" }).res.reason, "code-field-unknown");
  const beside = ["body", ["h1", "Check your email"], ["form", ["input", { name: "code", autocomplete: "one-time-code" }], ["div", ...Array.from({ length: 6 }, (_, i) => box(i))]]];
  assert.strictEqual(run(beside, LOGIN, { emailCode: true, code: "482913" }).res.reason, "code-field-unknown");
  // an authenticator page with split boxes is still a stop line
  const totp = ["body", ["h1", "Two-factor authentication"], ["p", "Enter the code from your authenticator app"], ["form", ["div", ...Array.from({ length: 6 }, (_, i) => box(i))]]];
  assert.strictEqual(run(totp, LOGIN, { emailCode: true, code: "482913" }).res.reason, "authenticator");
});

test("split code boxes: a site that spreads a pasted code over its boxes gets one paste into the first box", () => {
  const { doc } = run(splitPage(), LOGIN, { emailCode: true });
  let pastes = 0;
  doc.querySelector("#d0").addEventListener("paste", (e) => {
    pastes++;
    const t = e.clipboardData && e.clipboardData.getData("text/plain");
    [...String(t || "")].forEach((ch, i) => { const el = doc.querySelector(`#d${i}`); if (el) el.value = ch; });
  });
  const hadDT = typeof globalThis.DataTransfer === "function", hadCE = typeof globalThis.ClipboardEvent === "function";
  if (!hadDT) globalThis.DataTransfer = class { constructor() { this.d = {}; } setData(k, v) { this.d[k] = v; } getData(k) { return this.d[k]; } };
  if (!hadCE) globalThis.ClipboardEvent = class { constructor(type, o = {}) { Object.assign(this, o); this.type = type; this.bubbles = !!o.bubbles; } };
  try {
    const res = S.signInPage({ where: "site", provider: null, profile: ME, providers: [], domains: ["example.com"], policy: ALL, tried: {}, emailCode: true, code: "482913" });
    assert.deepStrictEqual(res, { route: "email-code", outcome: "filled" });
    assert.strictEqual(pastes, 1);
    assert.strictEqual(digits(doc), "482913");
  } finally {
    if (!hadDT) delete globalThis.DataTransfer;
    if (!hadCE) delete globalThis.ClipboardEvent;
  }
});

test("drive fill {code} on one box of a split code fills the whole group, one digit per box", () => {
  const { doc } = run(splitPage(), LOGIN, { emailCode: true });
  doc.querySelector("#d2").setAttribute("data-keystand-t", "kfill1");
  const probe = S.signInPage({ where: "site", probe: true, mark: "kfill1", policy: ALL });
  assert.strictEqual(probe.el, "code", "one box of the group is a code field");
  const r = S.signInPage({ where: "site", fillCode: "482913", mark: "kfill1", policy: ALL });
  assert.deepStrictEqual(r, { filled: true, boxes: 6 });
  assert.strictEqual(digits(doc), "482913");
  // a plain (non-code) field is refused
  const page2 = ["body", ["h1", "Sign in"], ["form", ["input", { id: "n", name: "nickname" }], ["button", "Continue"]]];
  const d2 = run(page2, LOGIN, {}).doc;
  d2.querySelector("#n").setAttribute("data-keystand-t", "kfill2");
  assert.deepStrictEqual(S.signInPage({ where: "site", fillCode: "482913", mark: "kfill2", policy: ALL }), { filled: false, why: "not-a-code-field" });
  assert.strictEqual(d2.querySelector("#n").value, "");
});

test("a postcode, zip or promo box beside a 'use an authenticator app' banner is not an authenticator page", () => {
  const banner = ["p", "Protect your account and API keys. Add a passkey or an authenticator app."];
  for (const attrs of [
    { type: "text", id: "wad-try-q", "aria-label": "Location", placeholder: "City, postcode, lat,lon or IP" },
    { type: "text", name: "zipcode" },
    { type: "text", id: "postal-code" },
    { type: "text", placeholder: "Promo code" },
    { type: "text", "aria-label": "Referral code" },
    { type: "text", name: "country_code" },
  ]) {
    assert.notStrictEqual(run(["body", ["h1", "Welcome back"], banner, ["input", attrs], ["button", "Save"]], LOGIN).res.reason, "authenticator", JSON.stringify(attrs));
  }
  // real code boxes still stop, also one that declares itself
  for (const attrs of [{ name: "code" }, { placeholder: "6-digit code" }, { id: "totpPin", "aria-label": "Enter code" }, { name: "postcode", autocomplete: "one-time-code" }]) {
    assert.strictEqual(run(["body", ["h1", "Two-factor authentication"], ["p", "Enter the code from your authenticator app"], ["input", attrs], ["button", "Verify"]], LOGIN).res.reason, "authenticator", JSON.stringify(attrs));
  }
});

// Clerk draws a "Last used" badge inside the button of the provider this browser used last (context7, 2026-12-16): the
// run skipped Google and pressed GitHub, which asked for a password.
test("a 'Last used' badge inside the Google button: Google is pressed, not the next listed provider", () => {
  for (const words of ["Last used Continue with Google", "Continue with Google Last used", "Continue with Google (Last used)"]) {
    const { res, clicks } = run(["body", ["h1", "Sign in"],
      ["button", { id: "gh" }, "Continue with GitHub"], ["button", { id: "g" }, words]], "https://example.com/sign-in");
    assert.deepStrictEqual(res, { route: "sso", outcome: "clicked", provider: "google" }, words);
    assert.deepStrictEqual(clicks, ["g"], words);
  }
});

test("a 'Last used' badge does not make other words a provider button", () => {
  for (const words of ["Last used Connect Google Drive", "Last used", "Delete Google Last used"]) {
    const { res, clicks } = run(["body", ["h1", "Sign in"], ["button", { id: "g" }, words]], "https://example.com/sign-in");
    assert.notStrictEqual(res.route, "sso", words);
    assert.deepStrictEqual(clicks, [], words);
  }
});

// VLM Run draws its providers as three logos with no words or labels, under "or continue with" (2026-12-17).
const logo = (id, fills) => ["button", { id }, ["svg", ...fills.map((f) => ["path", { fill: f }])]];
const G = ["#4285F4", "#34A853", "#FBBC05", "#EA4335"], MS = ["#F25022", "#00A4EF", "#7FBA00", "#FFB900"];
test("a provider button that is only Google's logo is pressed as Google; another logo is not", () => {
  const { res, clicks } = run(["body", ["h1", "Welcome back"], ["p", "or continue with"], logo("ms", MS), logo("g", G)], "https://example.com/sign-in");
  assert.deepStrictEqual(res, { route: "sso", outcome: "clicked", provider: "google" });
  assert.deepStrictEqual(clicks, ["g"]);
  for (const tree of [["body", ["h1", "Welcome back"], ["p", "or continue with"], logo("ms", MS)], ["body", ["h1", "Integrations"], logo("g", G)]]) {
    const r = run(tree, "https://example.com/sign-in");
    assert.notStrictEqual(r.res.route, "sso");
    assert.deepStrictEqual(r.clicks, []);
  }
});

// Prefect labels the remembered provider "Sign in with Google, last used" (2026-12-20): the comma kept it from being
// Google's button and the run stopped no-route. Every common badge wording and separator, before or after.
test("a remembered-provider badge in any wording or separator: Google is still pressed", () => {
  for (const words of ["Sign in with Google, last used", "Sign in with Google - Last used", "Sign in with Google \u2014 last used",
    "Sign in with Google \u00b7 Last used", "Sign in with Google | Last used", "Sign in with Google [Last used]",
    "Sign in with Google(last used)", "Sign in with Google last-used", "Continue with Google Recent", "Continue with Google (Recently used)",
    "Recent: Continue with Google", "Previously used - Continue with Google", "(Last used) Continue with Google", "Continue with Google Last used."]) {
    const { res, clicks } = run(["body", ["h1", "Sign in"],
      ["button", { id: "gh" }, "Continue with GitHub"], ["button", { id: "g" }, words]], "https://example.com/sign-in");
    assert.deepStrictEqual(res, { route: "sso", outcome: "clicked", provider: "google" }, words);
    assert.deepStrictEqual(clicks, ["g"], words);
  }
  // the badge in its own element inside the button, and in the button's aria-label
  const { res, clicks } = run(["body", ["h1", "Sign in"], ["button", { id: "g" }, "Sign in with Google", ["span", ", last used"]]], "https://example.com/sign-in");
  assert.deepStrictEqual([res.provider, clicks], ["google", ["g"]]);
  const r2 = run(["body", ["h1", "Sign in"], ["button", { id: "g", "aria-label": "Sign in with Google, last used" }, ["svg"]]], "https://example.com/sign-in");
  assert.deepStrictEqual([r2.res.provider, r2.clicks], ["google", ["g"]]);
});

test("badge words that are not a badge do not make a provider button", () => {
  for (const words of ["Recent", "Recent, Last used", "Delete Google, last used", "Recent Google Drive files", "Remove Google (Recent)", "Sign in with Googlerecent"]) {
    const { res, clicks } = run(["body", ["h1", "Sign in"], ["button", { id: "g" }, words]], "https://example.com/sign-in");
    assert.notStrictEqual(res.route, "sso", words);
    assert.deepStrictEqual(clicks, [], words);
  }
});

// ImageRouter draws Google's sign-in as a logo-only link (2026-12-20): no words, an image, and an address that goes to
// Google's OAuth host or the site's /auth/google. Recognised like a logo-only button; never another provider's or a
// delete-ish link.
const glink = (id, href, inner = ["svg", ["path", { fill: "#000" }]], extra = {}) => ["a", { id, href, ...extra }, inner];
test("a logo-only Google link is pressed as Google, by its address or its picture", () => {
  const pages = [
    glink("g", "/auth/google"),
    glink("g", "/api/auth/google?next=/keys"),
    glink("g", "https://example.com/auth/google"),
    glink("g", "/auth/google-oauth2/"),
    glink("g", "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fexample.com%2Fcb&scope=openid%20email"),
    glink("g", "/start", ["img", { src: "/img/google.svg" }]),
    glink("g", "/start", ["img", { alt: "Google logo", src: "/img/g.png" }]),
    glink("g", "/start", ["svg"], { "aria-label": "Google" }),
    glink("g", "/start", ["svg", ...G.map((f) => ["path", { fill: f }])]),
  ];
  for (const link of pages) {
    const { res, clicks } = run(["body", ["h1", "Sign in"], ["p", "Sign in to continue"], link], "https://example.com/login", { domains: ["example.com"] });
    assert.deepStrictEqual(res, { route: "sso", outcome: "clicked", provider: "google" }, JSON.stringify(link));
    assert.deepStrictEqual(clicks, ["g"], JSON.stringify(link));
  }
});

test("a logo-only link to another provider, a Google product, or anything delete-ish is not pressed as Google", () => {
  const pages = [
    glink("x", "/auth/github"),
    glink("x", "/auth/google/disconnect"),
    glink("x", "/settings/integrations/google/delete", ["img", { alt: "Google" }]),
    glink("x", "/auth/google", ["img", { alt: "Remove Google" }]),
    glink("x", "/auth/google-drive"),
    glink("x", "/start", ["img", { alt: "Google Drive" }]),
    glink("x", "https://accounts.google.com/Logout"),
    glink("x", "https://accounts.google.com/o/oauth2/auth?scope=https://www.googleapis.com/auth/drive"),
    glink("x", "/start", ["img", { alt: "Microsoft logo" }]),
    glink("x", "/start", ["svg", ...MS.map((f) => ["path", { fill: f }])]),
    glink("x", "/blog/google"),
    ["a", { id: "x", href: "/auth/google" }, "Read about our Google partnership"],
  ];
  for (const link of pages) {
    const r = run(["body", ["h1", "Sign in"], ["p", "Sign in to continue"], link], "https://example.com/login", { domains: ["example.com"] });
    assert.notStrictEqual(r.res.route, "sso", JSON.stringify(link));
    assert.deepStrictEqual(r.clicks, [], JSON.stringify(link));
  }
  // a GitHub logo link whose picture file also names Google is GitHub's (by its alt), never Google's
  const gh = run(["body", ["h1", "Sign in"], glink("x", "/auth/github", ["img", { alt: "GitHub", src: "/img/google-and-github.svg" }])],
    "https://example.com/login", { domains: ["example.com"], providers: ["google"] });
  assert.deepStrictEqual(gh.clicks, []);
  // a nameless Google picture link (its file says google) on a page that offers no sign-in at all is not a sign-in
  const r = run(["body", ["h1", "Partners"], glink("x", "/partners/g", ["img", { src: "/img/google.svg" }])], "https://example.com/partners");
  assert.deepStrictEqual(r.clicks, []);
});

test("the same Google button on the page and in the sign-in dialog over it: the dialog's is pressed; two on the page stay ambiguous", () => {
  const { res, clicks } = run(["body", ["h1", "Sign in"], ["button", { id: "page" }, "Sign in with Google"],
    ["div", { role: "dialog" }, ["button", { id: "dlg" }, "Sign in with Google"]]], "https://example.com/sign-in");
  assert.deepStrictEqual(res, { route: "sso", outcome: "clicked", provider: "google" });
  assert.strictEqual(clicks[0], "dlg");
  assert.ok(!clicks.includes("page"));
  const two = run(["body", ["h1", "Sign in"], ["button", { id: "a" }, "Sign in with Google"], ["button", { id: "b" }, "Sign in with Google"]], "https://example.com/sign-in");
  assert.strictEqual(two.res.reason, "sso-ambiguous");
  assert.deepStrictEqual(two.clicks, []);
});

test("a 'Create your account' confirmation after this run's provider press: its one button is pressed; not without the press or accept_terms", () => {
  const page = ["body", ["h1", "Create your account"], ["p", "By signing up, I accept the Customer Agreement and acknowledge the Privacy Policy."], ["button", { id: "go" }, "Sign up"]];
  const url = "https://id.example.com/login/social/confirmation";
  let r = run(page, url, { signup: true, tried: { sso: true } });
  assert.strictEqual(r.res.route, "terms");
  assert.deepStrictEqual(r.clicks, ["go"]);
  r = run(page, url, { tried: { sso: true } });
  assert.deepStrictEqual(r.clicks, []);
  r = run(page, url, { signup: true, tried: { sso: true }, policy: { ...ALL, accept_terms: false } });
  assert.deepStrictEqual(r.clicks, []);
});

test("'We couldn't find a Sentry account': its one New Organization button is pressed with sign_up, not without", () => {
  const page = ["body", ["p", "We couldn't find a Sentry account with a verified email matching your Google email."], ["button", { id: "new" }, "New Organization"]];
  const url = "https://example.com/extensions/google/setup/";
  assert.deepStrictEqual(run(page, url).clicks, ["new"]);
  assert.deepStrictEqual(run(page, url, { policy: { ...ALL, sign_up: false } }).clicks, []);
  assert.deepStrictEqual(run(["body", ["p", "Your organizations"], ["button", { id: "new" }, "New Organization"]], url).clicks.includes("new"), false);
});

test("a sign-up's own 'I accept ... Terms' step with one I Agree button: pressed with accept_terms, not without, not off the sign-up path", () => {
  const page = ["body", ["p", "I accept Acme's Terms of Service and have read Acme's Privacy Policy"], ["button", { id: "ok" }, "I Agree"]];
  assert.deepStrictEqual(run(page, "https://example.com/signup/get_started").clicks, ["ok"]);
  assert.deepStrictEqual(run(page, "https://example.com/signup/get_started", { policy: { ...ALL, accept_terms: false } }).clicks, []);
  assert.deepStrictEqual(run(page, "https://example.com/billing").clicks.includes("ok"), false);
});

// ---- a new account's terms wall: one dialog, one agree button (Mistral, Railway; 2026-12-17) ----
const wall = (text, extra = [], button = "Accept and continue") => ["body", ["main", ["h1", "API keys"], ["button", "New key"]],
  ["div", { role: "dialog" }, ["h2", "Terms of Service"], ["p", text], ...extra,
    ["a", { href: "https://app.example.com/legal/terms" }, "Terms of Service"], ["button", { id: "agree" }, button]]];
const MISTRAL = "You must accept our Terms of Service and Privacy Policy to start using AI Studio.";
const RAILWAY = "You must accept the Terms of Service and Acceptable Use Policy before you can use Railway.";
test("terms wall after this run's sign-up: the dialog's one agree button is pressed", () => {
  for (const [text, button] of [[MISTRAL, "Accept and continue"], [RAILWAY, "Agree and continue"]]) {
    const { res, clicks } = run(wall(text, [], button), "https://app.example.com/keys", { signup: true });
    assert.strictEqual(res.route, "terms", text);
    assert.strictEqual(res.outcome, "clicked", text);
    assert.deepStrictEqual(clicks.filter((c) => c !== "div"), ["agree"], text); // a click bubbles to the dialog
  }
});
test("terms wall drawn twice, or inside a consent-named box, beside a cookie dialog: the topmost one's agree button is pressed once", () => {
  const dlg = (id) => ["div", { role: "dialog" }, ["h2", "Terms of Service"], ["p", RAILWAY],
    ["a", { href: "https://app.example.com/legal/terms" }, "Terms of Service"], ["button", { id }, "Agree and continue"]];
  const cookie = ["div", { role: "dialog", "aria-label": "Cookie consent" }, ["p", "We use cookies."], ["button", { id: "deny" }, "Deny"]];
  for (const layers of [[dlg("a"), cookie, dlg("b")], [cookie, ["div", { class: "consent-root" }, dlg("a")]]]) {
    const { res, clicks } = run(["body", ["main", ["h1", "API keys"]], ...layers], "https://app.example.com/keys", { signup: true });
    assert.strictEqual(res.route, "terms");
    assert.strictEqual(res.outcome, "clicked");
    const pressed = clicks.filter((c) => c !== "div");
    assert.strictEqual(pressed.length, 1);
    assert.ok(["a", "b"].includes(pressed[0]), "never the cookie dialog's Deny");
  }
});
test("terms wall on an account that was already there: pressed with sign_in + accept_terms (sign_up not needed), nothing else", () => {
  for (const [text, button] of [[MISTRAL, "Accept and continue"], [RAILWAY, "Agree and continue"]]) {
    const { res, clicks } = run(wall(text, [], button), "https://app.example.com/keys");
    assert.strictEqual(res.route, "terms", text);
    assert.strictEqual(res.outcome, "clicked", text);
    assert.deepStrictEqual(clicks.filter((c) => c !== "div"), ["agree"], text);
  }
  const noSignUp = run(wall(RAILWAY), "https://app.example.com/keys", { policy: { ...ALL, sign_up: false } });
  assert.deepStrictEqual(noSignUp.clicks.filter((c) => c !== "div"), ["agree"]);
});
test("terms wall: not without accept_terms, not without sign_in (existing account) or sign_up (this run's sign-up)", () => {
  for (const policy of [{ ...ALL, accept_terms: false }, { ...ALL, sign_in: false }]) {
    const r = run(wall(MISTRAL), "https://app.example.com/keys", { policy });
    assert.deepStrictEqual(r.res, { route: "terms", outcome: "stopped", reason: "policy" });
    assert.deepStrictEqual(r.clicks, []);
  }
  for (const policy of [{ ...ALL, accept_terms: false }, { ...ALL, sign_up: false }]) {
    const r = run(wall(MISTRAL), "https://app.example.com/keys", { signup: true, policy });
    assert.deepStrictEqual(r.res, { route: "terms", outcome: "stopped", reason: "policy" });
    assert.deepStrictEqual(r.clicks, []);
  }
});
test("terms wall: a dialog that asks for more, or does not demand the terms, is not pressed", () => {
  const cases = [
    wall(MISTRAL + " Your subscription renews at $20 per month."),
    wall(MISTRAL + " You confirm that you are at least 18."),
    wall(MISTRAL + " We will also send you marketing emails."),
    wall(MISTRAL, [["label", ["input", { type: "checkbox", id: "x" }], "Share my data"]]),
    wall(MISTRAL, [["input", { type: "text", name: "company" }]]),
    wall(MISTRAL, [["button", "Agree"]]),
    wall("Grant this app access to your organisation."),
  ];
  for (const t of cases) {
    const { clicks } = run(t, "https://app.example.com/keys", { signup: true });
    assert.ok(!clicks.includes("agree") && !clicks.includes("Agree"), JSON.stringify(t));
  }
});

// Upstage's /term: separate 18+, terms and privacy boxes, and a button that says Complete signup (2026-12-17).
const finishPage = (button) => ["body", ["h1", "Terms and privacy policy"],
  ["label", ["input", { type: "checkbox", id: "age" }], "I am 18 years of age or older."],
  ["label", ["input", { type: "checkbox", id: "tos" }], "I agree to Upstage's Terms of use"],
  ["button", { id: "go" }, button]];
test("a Complete signup page is a sign-up for its age box, without a sign-up address or this run's provider press", () => {
  const url = "https://console.example.com/term";
  const aged = { ...ALL, age_confirmed: true }; // the consent carries "You are 18 or older"
  const r = run(finishPage("Complete signup"), url, { policy: aged });
  assert.deepStrictEqual([r.res.route, r.res.outcome, r.res.age, r.clicks], ["terms", "clicked", true, ["age"]]);
  const noAge = run(finishPage("Complete signup"), url); // no age statement in the consent: the human answers it
  assert.deepStrictEqual([noAge.res.reason, noAge.clicks], ["age-statement", []]);
  const off = run(finishPage("Complete signup"), url, { policy: { ...aged, accept_terms: false } });
  assert.deepStrictEqual([off.res.reason, off.clicks], ["policy", []]);
  const other = run(finishPage("Continue"), url);
  assert.ok(!other.clicks.includes("age") && !other.clicks.includes("tos"));
});

test("a details or organization page whose Continue accepts the terms: pressed only with accept_terms, and recorded", () => {
  const url = "https://id.example.com/oauth2/authresp";
  const arg = { signup: true, tried: { sso: true } };
  const form = (...extra) => ["body", ["p", "Please provide the following details."], ["input", { id: "dn", value: "Jane", required: "" }], ...extra, ["button", { id: "go" }, "Continue"]];
  for (const extra of [
    [["p", "By clicking Continue you agree to the Terms of Service."]],
    [["p", "I accept the Privacy Policy by continuing."]],
    [["label", ["input", { type: "checkbox", id: "tos" }], "Terms of Service"]],
  ]) {
    let r = run(form(...extra), url, { ...arg, policy: { ...ALL, accept_terms: false } });
    assert.deepStrictEqual(r.res, { route: "terms", outcome: "stopped", reason: "policy" }, JSON.stringify(extra));
    assert.deepStrictEqual(r.clicks, [], JSON.stringify(extra));
    r = run(form(...extra), url, arg);
    assert.ok(r.clicks.includes("go") && r.res.terms === true, JSON.stringify(extra));
  }
  const plain = run(form(), url, { ...arg, policy: { ...ALL, accept_terms: false } });
  assert.deepStrictEqual(plain.clicks, ["go"]);
});

test("background: a New Organization button that leads nowhere is pressed at most twice in a run", async () => {
  const tab = { id: 7, windowId: 1, url: "https://app.example.com/login", status: "complete" };
  let presses = 0, looks = 0;
  const page = ["body", ["p", "We couldn't find a Sentry account with a verified email matching your Google email."], ["button", { id: "new" }, "New Organization"]];
  const chrome = {
    storage: { local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} } },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: ME }) },
    cookies: { getAll: async () => [] },
    tabs: { get: async () => tab, update: async () => tab, create: async () => tab, query: async () => [tab] },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      if (!o.func || o.func.name !== "signInPage") return [{ result: null }];
      const a = (o.args || [])[0];
      if (!a || a.signupFallback) return [{ result: null }];
      looks++;
      const r = run(page, tab.url, { tried: a.tried });
      presses += r.clicks.filter((c) => c === "new").length;
      return [{ result: JSON.parse(JSON.stringify(r.res)) }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  ctx.captchaAfterPress = async () => false;
  ctx.ssoAfterClick = async () => ({ nav: true });
  await vm.runInContext("trySignIn", ctx)(7, { site: "example", domains: ["example.com"], startUrl: "https://app.example.com/keys" }, ALL, []);
  assert.ok(looks > 2, `looks ${looks}`);
  assert.strictEqual(presses, 2);
});

test("email code: the old code screen right after the code went in is waited out, not code-rejected", () => {
  const r = run(codePage, LOGIN, { emailCode: true, tried: { code: true, codeMs: 800 } });
  assert.deepStrictEqual(r.res, { route: "email-code", outcome: "waiting" });
  assert.deepStrictEqual(r.clicks, []);
});

test("email code: rejected by an error at the code field at once, or by the same screen after the grace", () => {
  const errPage = ["body", ["h1", "Check your email"], ["form", ["input", { name: "code", id: "code", autocomplete: "one-time-code" }], ["div", { role: "alert" }, "Invalid code"], ["button", { id: "verify", type: "submit" }, "Verify"]]];
  assert.strictEqual(run(errPage, LOGIN, { emailCode: true, tried: { code: true, codeMs: 500 } }).res.reason, "code-rejected");
  assert.strictEqual(run(codePage, LOGIN, { emailCode: true, tried: { code: true, codeMs: 7000 } }).res.reason, "code-rejected");
  // an "invalid" text elsewhere on the page (outside the code form) is not a rejection
  const other = ["body", ["div", { role: "alert" }, "Invalid promo"], ...codePage.slice(1)];
  assert.strictEqual(run(other, LOGIN, { emailCode: true, tried: { code: true, codeMs: 500 } }).res.outcome, "waiting");
});

// ---- Google first on a sign-up page that also has a password form (Turso, 1.0.33: stopped password-signup) ----
const SIGNUP = "https://app.example.com/signup";
const pwForm = ["form", ["input", { type: "email", name: "email" }], ["input", { type: "password", autocomplete: "new-password" }], ["button", { id: "create" }, "Create account"]];
const gVariants = {
  "text button": ["button", { id: "g" }, "Continue with Google"],
  "icon-only aria-label": ["button", { id: "g", "aria-label": "Google" }, ["svg", ["path"]]],
  "icon with img alt": ["button", { id: "g" }, ["img", { alt: "Google", src: "/g.svg" }]],
  "icon with title": ["button", { id: "g", title: "Google" }, ["svg", ["path"]]],
  "link with text": ["a", { id: "g", href: "/auth/google" }, "Sign up with Google"],
  "in a container": ["div", { class: "social" }, ["div", ["button", { id: "g" }, ["span", "Continue with Google"]]]],
};
for (const [name, btn] of Object.entries(gVariants)) {
  test(`sign-up page with a password form and a Google button (${name}): Google is pressed, the password form is left alone`, () => {
    const page = ["body", ["h1", "Create your account"], btn, ["p", "or"], pwForm];
    const r = run(page, SIGNUP, { listed: ["google"], providers: ["google"] });
    assert.deepStrictEqual(r.res, { route: "sso", outcome: "clicked", provider: "google" });
    assert.ok(r.clicks.length >= 1 && !r.clicks.includes("create"), "pressed the Google control, never the password form's button");
  });
}

test("sign-up page with only a password form: still stops password-signup (hard limit)", () => {
  const r = run(["body", ["h1", "Create your account"], pwForm], SIGNUP, { listed: ["google"], providers: ["google"] });
  assert.deepStrictEqual(r.res, { route: "autofill", outcome: "stopped", reason: "password-signup" });
  assert.deepStrictEqual(r.clicks, []);
});

test("Google pressed, back on the sign-up page with only the password form: sso-no-effect, nothing else pressed", () => {
  const page = ["body", ["h1", "Create your account"], gVariants["text button"], pwForm];
  const r = run(page, SIGNUP, { listed: ["google"], providers: ["google"], tried: { sso: true } });
  assert.deepStrictEqual(r.res, { route: "sso", outcome: "stopped", reason: "sso-no-effect" });
  assert.deepStrictEqual(r.clicks, []);
});

// ---- the sign-in pages of 2026-12-19 (1.0.43, fresh profiles), as fake DOMs: what each offers and what the routine does ----
// Read from the real signed-out pages; nothing here is a site's own text beyond its button words.
const REAL = {
  // Replicate: one link, GitHub only (the recipe names no provider)
  githubOnly: ["body", ["h1", "Welcome to Example."], ["a", { id: "gh", href: "/login/github/?next=/account/api-tokens" }, "Sign in with GitHub"],
    ["p", "By signing in you agree to our ", ["a", { href: "/terms" }, "terms of service"]]],
  // Turso (Clerk): provider buttons drawn as icons, named only by the image's alt; a password form beside them
  iconButtons: ["body", ["h1", "Sign in to Example"],
    ["button", { id: "agent" }, ["img", { alt: "Sign in with AgentID" }]],
    ["button", { id: "gh" }, ["img", { alt: "Sign in with GitHub" }]],
    ["button", { id: "google" }, ["img", { alt: "Sign in with Google" }]],
    ["form", ["input", { type: "text", name: "identifier" }], ["input", { type: "password", name: "password" }], ["button", { id: "cont" }, "Continue"]],
    ["a", { href: "https://app.example.com/signup", id: "up" }, "Sign up"]],
  // OpenAI: an email form first, then the providers, one of them a phone
  emailThenProviders: ["body", ["h1", "Build on the Example API Platform"],
    ["form", ["input", { type: "email", name: "email" }], ["button", { id: "cont", type: "submit" }, "Continue"]],
    ["button", { id: "google" }, "Continue with Google"], ["button", { id: "apple" }, "Continue with Apple"],
    ["button", { id: "ms" }, "Continue with Microsoft"], ["button", { id: "phone" }, "Continue with phone"]],
  // Doppler, GitLab: the button says only the provider's name
  bareNames: ["body", ["h1", "Log in"], ["button", { id: "google" }, "Google"], ["button", { id: "gh" }, "GitHub"],
    ["form", ["input", { type: "email", name: "email" }], ["button", { id: "login" }, "Log in"]], ["a", { href: "/register", id: "up" }, "Sign up"]],
  // DeepSeek: divs with role=button, a password form beside them
  roleButtons: ["body", ["h1", "Build your application with Example API"],
    ["input", { type: "text", name: "id" }], ["input", { type: "password", name: "password" }],
    ["div", { role: "button", id: "login" }, "Log in"], ["div", { role: "button", id: "google" }, "Log in with Google"],
    ["div", { role: "button", id: "apple" }, "Login with Apple"]],
  // Better Stack: an emailed link or a password, no provider at all
  magicOnly: ["body", ["h1", "Welcome back"], ["a", { href: "/users/sign-up", id: "up" }, "Sign up for free"],
    ["form", ["input", { type: "email", name: "user[email]" }], ["button", { id: "magic", type: "submit" }, "Send me a magic link"]],
    ["a", { href: "/users/sign-in/sso", id: "sso" }, "Single Sign-On (SSO)"]],
};
const NO_LIST = { providers: ["google", "github", "microsoft"], listed: ["google"], only: "sso" };

test("real pages: GitHub only, in a recipe that names no provider: pressed as a sign-up, never without sign_up", () => {
  const off = run(REAL.githubOnly, "https://example.com/signin", { ...NO_LIST, policy: DEFAULTS });
  assert.deepStrictEqual(off.res, { route: "sso", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(off.clicks, []);
  const on = run(REAL.githubOnly, "https://example.com/signin", NO_LIST);
  assert.deepStrictEqual(on.res, { route: "sso", outcome: "clicked", provider: "github" });
  assert.deepStrictEqual(on.clicks, ["gh"]);
  // with only Google to try (what the Playwright path sent before): nothing to press, the old no-route
  const before = run(REAL.githubOnly, "https://example.com/signin", { providers: ["google"], listed: ["google"], only: "sso" });
  assert.deepStrictEqual(before.res, { route: "none", outcome: "stopped", reason: "no-route" });
  // the person's own narrowing (sso_providers without GitHub) is the caller's list: nothing is pressed
  assert.deepStrictEqual(run(REAL.githubOnly, "https://example.com/signin", { ...NO_LIST, providers: ["google", "microsoft"] }).clicks, []);
});

test("real pages: Google is found when it is an icon, a bare name, a role=button div, or below an email form; never the phone or Apple button", () => {
  for (const [name, tree] of [["iconButtons", REAL.iconButtons], ["emailThenProviders", REAL.emailThenProviders],
    ["bareNames", REAL.bareNames], ["roleButtons", REAL.roleButtons]]) {
    const r = run(tree, LOGIN, NO_LIST);
    assert.deepStrictEqual(r.clicks, ["google"], name);
    assert.strictEqual(r.res.provider, "google", name);
  }
});

test("real pages: an emailed link is the only way in: no provider is invented; with the mail route closed it is no-route to the routine (the runner names the setting)", () => {
  const r = run(REAL.magicOnly, "https://example.com/users/sign-in", NO_LIST);
  assert.deepStrictEqual(r.res, { route: "none", outcome: "stopped", reason: "no-route" });
  assert.deepStrictEqual(r.clicks, []);
  // the mail route open but magic_links off: nothing is typed or sent
  const closed = run(REAL.magicOnly, "https://example.com/users/sign-in", { ...NO_LIST, only: "auto", emailCode: { from: "example.com" },
    policy: { ...ALL, email_codes: false, magic_links: false } });
  assert.strictEqual(closed.res.outcome, "stopped");
  assert.deepStrictEqual(closed.clicks, []);
});

// A sign-up's last form after the provider, with no terms box (Loops' /register, 2026-12-20: "Signing up as <email>",
// First Name and Company, one "Sign up"; before, nothing was done and Google was pressed again and again).
const REGISTER = "https://app.example.com/register";
const nowall = (...fields) => ["body", ["h1", "Sign up"], ["p", "Signing up as ", ME],
  ["form", ...fields, ["button", { id: "go", type: "submit" }, "Sign up"]],
  ["footer", ["label", { for: "nl" }, "Send me the newsletter"], ["input", { type: "checkbox", id: "nl" }]]];
const field = (lab, attrs = {}) => ["div", ["label", lab], ["input", { type: "text", ...attrs }]];

test("post-provider sign-up form, no terms box (Loops): name from the email, company generic, one Sign up press", () => {
  const { res, clicks, doc } = run(nowall(field("First Name", { id: "fn" }), field("Company", { id: "co" })), REGISTER, { signup: true, tried: { sso: true } });
  assert.deepStrictEqual(res, { route: "onboarding", outcome: "clicked", filled: 2 });
  assert.deepStrictEqual(clicks, ["go"]);
  assert.strictEqual(doc.querySelector("#fn").value, "Agent");
  assert.strictEqual(doc.querySelector("#co").value, "Independent");
  assert.strictEqual(doc.querySelector("#nl").checked, false, "a newsletter box stays off");
  // the profile email on the page is enough to know the provider answered (a run that did not press it itself)
  const shown = run(nowall(field("First Name", { id: "fn" }), field("Company", { id: "co" })), REGISTER);
  assert.deepStrictEqual(shown.clicks, ["go"]);
  // role, use case, team name, last name by their attributes; a select gets a generic option
  const more = run(nowall(["input", { type: "text", name: "lastName", id: "ln" }], ["input", { type: "text", placeholder: "Team name", id: "tn" }],
    ["input", { type: "text", "aria-label": "Your role", id: "ro" }], ["input", { type: "text", "aria-label": "What are you building? Use case", id: "uc" }],
    ["select", { "aria-label": "Team size", id: "ts" }, ["option", { value: "" }, "Choose"], ["option", { value: "1" }, "Just me"], ["option", { value: "2-10" }, "2-10"]]),
  REGISTER, { signup: true, tried: { sso: true } });
  assert.strictEqual(more.res.outcome, "clicked", JSON.stringify(more.res));
  assert.deepStrictEqual(["ln", "tn", "ro", "uc", "ts"].map((i) => more.doc.querySelector("#" + i).value), ["User", "Independent", "Developer", "Personal project", "1"]);
  // "By signing up you agree to the Terms": accept_terms too, recorded
  const agree = run([...nowall(field("First Name", { id: "fn" })), ["p", "By signing up you agree to our ", ["a", { href: "/terms" }, "Terms of Service"], "."]], REGISTER, { signup: true, tried: { sso: true } });
  assert.strictEqual(agree.res.terms, true);
  assert.strictEqual(agree.res.termsUrl, "https://app.example.com/terms");
  assert.deepStrictEqual(run([...nowall(field("First Name"))], REGISTER, { signup: true, tried: { sso: true }, policy: { ...ALL, accept_terms: false } }).clicks, ["go"], "no terms sentence: accept_terms not needed");
  // sign_up off: nothing typed or pressed
  const pol = run(nowall(field("First Name", { id: "fn" }), field("Company")), REGISTER, { signup: true, tried: { sso: true }, policy: DEFAULTS });
  assert.deepStrictEqual(pol.res, { route: "onboarding", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(pol.clicks, []);
  assert.strictEqual(pol.doc.querySelector("#fn").value, "");
  assert.strictEqual(run(nowall(field("First Name")), REGISTER, { signup: true, tried: { sso: true, onboard: 4 } }).res.reason, "too-many-steps");
});

test("post-provider sign-up form with a password, phone, birth date, address or unknown required field: never filled", () => {
  const bad = {
    password: ["input", { type: "password", autocomplete: "new-password" }],
    phone: field("Phone number", { name: "phone" }),
    birth: field("Date of birth", { name: "dob" }),
    dateInput: ["input", { type: "date", "aria-label": "Birthday" }],
    address: field("Street address", { name: "street" }),
    unknownRequired: field("Favourite colour", { required: "" }),
    requiredChoice: ["div", ["input", { type: "radio", name: "plan", required: "" }], ["label", "Hobby plan"]],
  };
  for (const [k, f] of Object.entries(bad)) {
    const { res, clicks, doc } = run(nowall(field("First Name", { id: "fn" }), field("Company", { id: "co" }), f), REGISTER, { signup: true, tried: { sso: true } });
    assert.strictEqual(res.outcome, "stopped", k);
    assert.deepStrictEqual(clicks, [], k);
    assert.strictEqual(doc.querySelector("#fn").value, "", k);
    assert.strictEqual(doc.querySelector("#co").value, "", k);
  }
  assert.strictEqual(run(nowall(field("First Name"), bad.birth), REGISTER, { signup: true, tried: { sso: true } }).res.reason, "signup-form");
  assert.strictEqual(run(nowall(field("First Name"), bad.phone), REGISTER, { signup: true, tried: { sso: true } }).res.reason, "phone");
});

test("not a post-provider sign-up form: a sign-in page, an empty email box, a page before the provider", () => {
  // a sign-in page, even right after the provider press, with name-like fields: nothing typed or pressed
  const signin = run(["body", ["h1", "Log in to Example"], ["p", "Continuing as ", ME], ["form", field("First Name", { id: "fn" }), field("Company"), ["button", "Log in"]]],
    "https://app.example.com/login", { signup: true, tried: { sso: true } });
  assert.deepStrictEqual(signin.clicks, []);
  assert.strictEqual(signin.doc.querySelector("#fn").value, "");
  // a sign-up form that still wants the email typed: the provider has not answered; its Google button is the way
  const before = run(["body", ["h1", "Sign up"], ["form", field("First Name", { id: "fn" }), ["input", { type: "email", id: "em" }], ["button", "Sign up"]], ["button", { id: "g" }, "Sign up with Google"]],
    REGISTER, { signup: true });
  assert.deepStrictEqual(before.clicks, ["g"]);
  assert.strictEqual(before.doc.querySelector("#fn").value, "");
  // no provider press this run and the profile's email nowhere on the page: not ours to fill
  const cold = run(["body", ["h1", "Sign up"], ["form", field("First Name", { id: "fn" }), field("Company"), ["button", "Sign up"]]], REGISTER, { providers: [] });
  assert.deepStrictEqual(cold.clicks, []);
  assert.strictEqual(cold.doc.querySelector("#fn").value, "");
  // a lone newsletter box with a fixed email and nothing to answer: not this route, never ticked
  const news = run(["body", ["h1", "Sign up"], ["p", "Signing up as ", ME], ["form", ["label", { for: "nl" }, "Email me product news"], ["input", { type: "checkbox", id: "nl" }], ["button", "Sign up"]]], REGISTER, { signup: true, tried: { sso: true } });
  assert.strictEqual(news.doc.querySelector("#nl").checked, false);
  assert.notStrictEqual(news.res.route, "onboarding");
});

// Atlas Cloud (2026-12-20): the agreement box sits above the provider buttons; its <label> holds only "By continuing, you
// agree to our" and the Terms links follow outside it, inside the element its aria-labelledby names. The box is a terms
// box by that sentence, ticked first (sign_up + accept_terms); the provider button waits for the next look.
const atlas = (o = {}) => ["body", ["main", ["div",
  ["div", ["input", { type: "checkbox", id: "agree", "aria-labelledby": "agreeText", ...(o.ticked ? { checked: "" } : {}) }],
    ["div", { id: "agreeText" }, ["label", { for: "agree" }, "By continuing, you agree to our "],
      ["a", { href: "/privacy" }, o.words || "Privacy & Terms"], ", ", ["a", { href: "/acceptable-use" }, "Acceptable Use Policy"]]],
  ["h2", "Welcome to Example"],
  ["div", ["button", { id: "google", type: "button" }, "Sign up with Google"], ["button", { id: "github", type: "button" }, "Sign up with GitHub"]]]]];

test("Atlas Cloud: a terms box named by aria-labelledby (label holds only the start) is ticked before the provider press", () => {
  const r = run(atlas(), LOGIN, { providers: ["google"] });
  assert.strictEqual(r.res.route, "terms");
  assert.strictEqual(r.res.combined, true);
  assert.deepStrictEqual(r.clicks, ["agree"]);
  // the next look: the box held, so Google is pressed
  const next = run(atlas({ ticked: true }), LOGIN, { providers: ["google"], tried: { terms: 1 } });
  assert.deepStrictEqual(next.res, { route: "sso", outcome: "clicked", provider: "google" });
  assert.deepStrictEqual(next.clicks, ["google"]);
  // without sign_up + accept_terms nothing is ticked
  const pol = run(atlas(), LOGIN, { providers: ["google"], policy: DEFAULTS });
  assert.deepStrictEqual(pol.clicks, []);
  // a marketing sentence behind aria-labelledby is never a terms box: the box is left alone
  const mk = run(atlas({ words: "marketing emails and Terms" }), LOGIN, { providers: ["google"] });
  assert.ok(!mk.clicks.includes("agree"));
});

// Bitrise (2026-12-20): after Google, /users/sign-up/finalize asks a REQUIRED Username beside a terms box. A username is
// not personal data: it is made from the email's local part (+tag cut, dots dropped, lowercased), the terms box is ticked
// only with accept_terms, and a username the site says is taken stops (never a second guess).
const FINALIZE = "https://app.example.com/users/sign-up/finalize";
const bitrise = (o = {}) => ["body", ["h1", "Almost there"],
  ["form",
    ["div", ["label", { for: "user" }, "Username"], ["input", { type: "text", id: "user", name: "user[username]", required: "", ...(o.value ? { value: o.value } : {}), ...(o.attrs || {}) }],
      ...(o.error ? [["span", { class: "error" }, o.error]] : [])],
    ...(o.extra || []),
    ["div", ["input", { type: "checkbox", id: "tos", required: "" }], ["label", { for: "tos" }, "I agree to the ", ["a", { href: "/terms" }, "Terms of Service"]]],
    ["button", { id: "go", type: "submit" }, "Create account"]]];

test("Bitrise-like finalize form: a required username from the email, the terms box ticked with accept_terms, one press", () => {
  const { res, clicks, doc } = run(bitrise(), FINALIZE, { signup: true, tried: { sso: true } });
  assert.strictEqual(res.route, "terms", JSON.stringify(res));
  assert.strictEqual(res.outcome, "clicked");
  assert.strictEqual(res.termsUrl, "https://app.example.com/terms");
  assert.deepStrictEqual(clicks, ["tos", "go"]);
  assert.strictEqual(doc.querySelector("#user").value, "agentuser", "agent.user@… -> agentuser, never a person name");
  // a +tag is cut, dots dropped, case lowered; only letters, digits, hyphen and underscore stay
  const tagged = run(bitrise(), FINALIZE, { signup: true, tried: { sso: true }, profile: "Jane.Doe+keys@example.com" });
  assert.strictEqual(tagged.doc.querySelector("#user").value, "janedoe");
  // too short, over its maxlength, or outside its pattern: stopped, nothing typed, nothing ticked
  for (const [k, arg, attrs] of [["short", { profile: "jd@example.com" }, {}], ["maxlength", {}, { maxlength: "5" }], ["pattern", {}, { pattern: "[0-9]+" }]]) {
    const r = run(bitrise({ attrs }), FINALIZE, { signup: true, tried: { sso: true }, ...arg });
    assert.deepStrictEqual(r.res, { route: "terms", outcome: "stopped", reason: "signup-form" }, k);
    assert.deepStrictEqual(r.clicks, [], k);
    assert.strictEqual(r.doc.querySelector("#user").value, "", k);
  }
  // a field marked by autocomplete=username alone, on the no-terms-box route after the provider, is filled the same way
  const bare = run(nowall(["input", { type: "text", id: "h", autocomplete: "username", required: "" }]), REGISTER, { signup: true, tried: { sso: true } });
  assert.deepStrictEqual(bare.res, { route: "onboarding", outcome: "clicked", filled: 1 });
  assert.strictEqual(bare.doc.querySelector("#h").value, "agentuser");
});

test("Bitrise-like form: a taken username stops, accept_terms off stops, a hard-limit field stops; nothing ticked", () => {
  // the site says the name we typed is taken: stop, no second name, no press
  const taken = run(bitrise({ value: "agentuser", error: "Username has already been taken" }), FINALIZE, { signup: true, tried: { sso: true } });
  assert.deepStrictEqual(taken.res, { route: "terms", outcome: "stopped", reason: "signup-form" });
  assert.deepStrictEqual(taken.clicks, []);
  assert.strictEqual(taken.doc.querySelector("#tos").checked, false);
  const invalid = run(bitrise({ value: "agentuser", attrs: { "aria-invalid": "true" } }), FINALIZE, { signup: true, tried: { sso: true } });
  assert.strictEqual(invalid.res.reason, "signup-form");
  // and on the no-terms-box route
  const takenToo = run(nowall(["div", ["label", { for: "h" }, "Username"], ["input", { type: "text", id: "h", value: "agentuser" }], ["span", "That username is not available"]]),
    REGISTER, { signup: true, tried: { sso: true } });
  assert.deepStrictEqual(takenToo.res, { route: "onboarding", outcome: "stopped", reason: "signup-form" });
  assert.deepStrictEqual(takenToo.clicks, []);
  // accept_terms off: the terms box is never ticked and the username never typed
  const pol = run(bitrise(), FINALIZE, { signup: true, tried: { sso: true }, policy: { ...ALL, accept_terms: false } });
  assert.deepStrictEqual(pol.res, { route: "terms", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(pol.clicks, []);
  assert.strictEqual(pol.doc.querySelector("#user").value, "");
  // sign_up off: the same
  assert.deepStrictEqual(run(bitrise(), FINALIZE, { signup: true, tried: { sso: true }, policy: DEFAULTS }).clicks, []);
  // a password, phone, birth date or address beside the username: stopped, nothing typed or ticked
  const bad = {
    password: ["input", { type: "password", autocomplete: "new-password" }],
    phone: field("Phone number", { name: "phone", required: "" }),
    phoneType: ["input", { type: "tel", "aria-label": "Mobile" }],
    birth: field("Date of birth", { name: "dob", required: "" }),
    address: field("Street address", { name: "street", required: "" }),
  };
  for (const [k, f] of Object.entries(bad)) {
    const r = run(bitrise({ extra: [f] }), FINALIZE, { signup: true, tried: { sso: true } });
    assert.strictEqual(r.res.outcome, "stopped", k);
    assert.deepStrictEqual(r.clicks, [], k);
    assert.strictEqual(r.doc.querySelector("#tos").checked, false, k);
  }
  // and beside a username on the no-terms-box route
  for (const [k, f] of Object.entries({ ...bad, dateInput: ["input", { type: "date", "aria-label": "Birthday" }] })) {
    const r = run(nowall(field("Username", { id: "h" }), f), REGISTER, { signup: true, tried: { sso: true } });
    assert.strictEqual(r.res.outcome, "stopped", k);
    assert.deepStrictEqual(r.clicks, [], k);
    assert.strictEqual(r.doc.querySelector("#h").value, "", k);
  }
});

// ClearML (2026-12-20): after Google, /login/signup (under the login pages) asks Company / Institution name and three
// Angular Material menus (job type, ML interest, project stage), then SIGN UP, under "By proceeding with registration,
// you ... agree to ClearML's Privacy Policy and Terms of Use". A drawn menu takes two looks: open it, pick its option.
const CLEAR = "https://app.example.com/login/signup";
const menu = (id, q, o = {}) => ["div",
  ["span", { id: `${id}-label` }, q],
  ["div", { role: "combobox", id, "aria-labelledby": `${id}-label`, "aria-required": "true", placeholder: "Please select", "aria-controls": `${id}-panel`,
    ...(o.open ? { "aria-expanded": "true" } : { "aria-expanded": "false" }) }, ["span", o.chosen || "Please select"]],
  ...(o.open ? [["div", { role: "listbox", id: `${id}-panel` }, ...o.options.map((t, i) => ["div", { role: "option", id: `${id}-opt${i}` }, t])]] : [])];
const JOBS = ["Data Scientist", "ML Engineer", "Researcher", "Student", "Other"];
const KINDS = ["Computer Vision", "NLP", "Other (please specify)"];
const STAGES = ["Idea", "I'm just learning / basic research", "POC", "Production"];
const clearml = (o = {}) => ["body",
  ["form",
    ["div", ["label", { for: "company" }, "Company / Institution name"], ["input", { type: "text", id: "company", name: "company", required: "", ...(o.company ? { value: o.company } : {}) }]],
    menu("job_type", "Job type", o.job || {}),
    menu("ml_kind", "What kind of machine learning are you interested in?", o.kind || {}),
    menu("stage", "What stage is your project or product at?", o.stage || {}),
    ...(o.extra || []),
    ["button", { id: "app_submit_signup", type: "submit" }, "SIGN UP"]],
  ["p", "By proceeding with registration, you acknowledge that you have read and agree to ClearML's ", ["a", { href: "/legal/privacy" }, "Privacy Policy"], " and ", ["a", { href: "/legal/terms" }, "Terms of Use"], "."]];
const AFTER = { signup: true, tried: { sso: true } };

test("ClearML-like form: company typed, each drawn menu opened then its generic option picked, then SIGN UP with terms", () => {
  // look 1: Company typed, the first empty menu opened; nothing submitted
  const one = run(clearml(), CLEAR, AFTER);
  assert.deepStrictEqual(one.res, { route: "onboarding", outcome: "clicked", filled: 0, opened: true });
  assert.deepStrictEqual(one.clicks, ["job_type"]);
  assert.strictEqual(one.doc.querySelector("#company").value, "Independent");
  // look 2: the job menu open: its engineer option (no Developer offered), never "Other" first
  const two = run(clearml({ company: "Independent", job: { open: true, options: JOBS } }), CLEAR, { ...AFTER, tried: { sso: true, onboard: 1 } });
  assert.deepStrictEqual(two.res, { route: "onboarding", outcome: "clicked", filled: 1, picked: true });
  // (the test page records a click on every element it bubbles through: the list's own entry is that echo)
  const picked = (r) => r.clicks.filter((c) => !/-panel$/.test(c));
  assert.deepStrictEqual(picked(two), ["job_type-opt1"]);
  // the interest menu: no known generic choice, so its first neutral one; never "Other (please specify)"
  const three = run(clearml({ company: "Independent", job: { chosen: "ML Engineer" }, kind: { open: true, options: ["Other (please specify)", ...KINDS.slice(0, 2)] } }), CLEAR, AFTER);
  assert.deepStrictEqual(picked(three), ["ml_kind-opt1"]);
  // the stage menu: "just learning"
  const four = run(clearml({ company: "Independent", job: { chosen: "ML Engineer" }, kind: { chosen: "Computer Vision" }, stage: { open: true, options: STAGES } }), CLEAR, AFTER);
  assert.deepStrictEqual(picked(four), ["stage-opt1"]);
  // last look: everything answered, SIGN UP once, the terms sentence recorded
  const done = run(clearml({ company: "Independent", job: { chosen: "ML Engineer" }, kind: { chosen: "Computer Vision" }, stage: { chosen: STAGES[1] } }), CLEAR, AFTER);
  assert.deepStrictEqual(done.res, { route: "onboarding", outcome: "clicked", filled: 0, terms: true, termsUrl: "https://app.example.com/legal/terms" });
  assert.deepStrictEqual(done.clicks, ["app_submit_signup"]);
  // a menu offering only "Other, please specify": no generic choice, stopped
  const typedOnly = run(clearml({ company: "Independent", job: { open: true, options: ["Other, please specify"] } }), CLEAR, AFTER);
  assert.deepStrictEqual(typedOnly.res, { route: "onboarding", outcome: "stopped", reason: "signup-form" });
  assert.deepStrictEqual(typedOnly.clicks, []);
  // accept_terms off: the terms sentence stops it before anything is typed or opened
  const pol = run(clearml(), CLEAR, { ...AFTER, policy: { ...ALL, accept_terms: false } });
  assert.deepStrictEqual(pol.res, { route: "terms", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(pol.clicks, []);
  assert.strictEqual(pol.doc.querySelector("#company").value, "");
  // sign_up off: nothing
  assert.deepStrictEqual(run(clearml(), CLEAR, { ...AFTER, policy: DEFAULTS }).res, { route: "onboarding", outcome: "stopped", reason: "policy" });
  // a required menu with an unknown question, or one that asks a country: stopped
  for (const q of ["Preferred region", "Country of residence"]) {
    const r = run(clearml({ extra: [menu("x", q)] }), CLEAR, AFTER);
    assert.deepStrictEqual(r.res, { route: "onboarding", outcome: "stopped", reason: "signup-form" }, q);
    assert.deepStrictEqual(r.clicks, [], q);
  }
  // bounded: two looks per menu on top of the usual four
  assert.strictEqual(run(clearml(), CLEAR, { ...AFTER, tried: { sso: true, onboard: 10 } }).res.reason, "too-many-steps");
});

test("ClearML-like form as native selects and radio groups: generic options chosen, unknown required choice stops", () => {
  const sel = (id, q, opts, attrs = {}) => ["div", ["label", { for: id }, q], ["select", { id, ...attrs }, ["option", { value: "" }, "Please select"], ...opts.map((t) => ["option", { value: t }, t])]];
  const page = (...more) => nowall(field("Company / Institution name", { id: "co", required: "" }),
    sel("job", "Job type", ["Data Scientist", "Software Developer", "Other"], { required: "" }),
    sel("kind", "What kind of machine learning are you interested in?", ["Other (please specify)", "Computer Vision", "NLP"], { required: "" }),
    sel("stage", "What stage is your project or product at?", STAGES, { required: "" }), ...more);
  const r = run(page(), REGISTER, AFTER);
  assert.strictEqual(r.res.outcome, "clicked", JSON.stringify(r.res));
  assert.deepStrictEqual(r.clicks, ["go"]);
  assert.deepStrictEqual(["co", "job", "kind", "stage"].map((i) => r.doc.querySelector("#" + i).value),
    ["Independent", "Software Developer", "Computer Vision", "I'm just learning / basic research"]);
  // radio groups: by a fieldset legend, and a drawn role=radiogroup named by aria-label
  const radios = run(nowall(
    ["fieldset", ["legend", "What is your job type?"],
      ["label", ["input", { type: "radio", name: "job", id: "r-student", required: "" }], "Student"],
      ["label", ["input", { type: "radio", name: "job", id: "r-dev", required: "" }], "Developer"],
      ["label", ["input", { type: "radio", name: "job", id: "r-other", required: "" }], "Other"]],
    ["div", { role: "radiogroup", "aria-label": "What stage is your project at?", "aria-required": "true" },
      ["div", { role: "radio", "aria-checked": "false", id: "s-prod" }, "Production"],
      ["div", { role: "radio", "aria-checked": "false", id: "s-learn" }, "Just learning"]]), REGISTER, AFTER);
  assert.strictEqual(radios.res.outcome, "clicked", JSON.stringify(radios.res));
  // (the test page records a click on every element it bubbles through: the radiogroup's own entry is that echo)
  assert.deepStrictEqual(radios.clicks.filter((c) => c !== "What stage is your project at?"), ["r-dev", "s-learn", "go"]);
  assert.strictEqual(radios.doc.querySelector("#r-dev").checked, true);
  // a required radio group with an unknown question: stopped, nothing chosen
  const unknown = run(page(["fieldset", ["legend", "Favourite colour"],
    ["label", ["input", { type: "radio", name: "c", id: "c1", required: "" }], "Red"], ["label", ["input", { type: "radio", name: "c", id: "c2", required: "" }], "Blue"]]), REGISTER, AFTER);
  assert.deepStrictEqual(unknown.res, { route: "onboarding", outcome: "stopped", reason: "signup-form" });
  assert.deepStrictEqual(unknown.clicks, []);
  assert.strictEqual(unknown.doc.querySelector("#co").value, "");
  // a required select with no known generic answer: stopped
  assert.strictEqual(run(page(sel("reg", "Preferred region", ["EU", "US"], { required: "" })), REGISTER, AFTER).res.reason, "signup-form");
  // the ClearML address under /login is still a sign-up by its URL; a plain /login page is not
  assert.strictEqual(run(page(), "https://app.example.com/login/signup", AFTER).res.outcome, "clicked");
});

// Judgment Labs (app.judgmentlabs.ai/welcome, read 2026-12-20): after Google, "What's your name?" with First and Last
// name already filled and "How did you hear about us?" as a drawn menu (a shadcn/Radix select: a <button role=combobox
// aria-haspopup=listbox data-placeholder> showing "Select one", beside a hidden aria-hidden input that holds its value),
// and a Continue that stays disabled until the menu is answered. No sign-up words on the page; its address is /welcome.
const JL_URL = "https://app.example.com/welcome";
const JL_HEARD = ["Twitter / X", "LinkedIn", "Search engine (Google, Bing)", "Friend or colleague", "Other"];
// o.trigger: the trigger's own attributes (default: the Radix one); o.listRole / o.optRole: the list it opens
const jl = (o = {}) => {
  const open = !!o.open;
  const trigger = o.trigger || { role: "combobox", "aria-haspopup": "listbox", "aria-expanded": open ? "true" : "false", ...(open ? { "aria-controls": "f2-list" } : {}) };
  return ["body", ["main", ["form",
    ["h1", "What’s your name?"],
    ["div", ["label", { for: "f0" }, "First name"], ["input", { id: "f0", name: "firstName", autocomplete: "given-name", value: "Agent" }]],
    ["div", ["label", { for: "f1" }, "Last name"], ["input", { id: "f1", name: "lastName", autocomplete: "family-name", value: "User" }]],
    ["div", ["label", { for: "f2" }, o.q || "How did you hear about us?"],
      ["button", { type: "button", id: "f2", ...trigger, ...(o.chosen ? {} : { "data-placeholder": "" }) },
        ["span", o.chosen || o.prompt || "Select one"], ["span", { "aria-hidden": "true" }, "v"]],
      ["input", { tabindex: "-1", "aria-hidden": "true", id: "held", name: o.name || "heardAboutUs", value: o.chosen ? "x" : "" }]],
    ...(o.extra || []),
    ["button", { type: "submit", id: "go", ...(o.chosen ? {} : { disabled: "" }) }, "Continue"]]],
    ...(o.terms ? [["p", "By continuing you agree to our ", ["a", { href: "/terms" }, "Terms of Service"], "."]] : []),
    ...(open ? [["div", { role: o.listRole || "listbox", id: "f2-list" }, ...o.options.map((t, i) => ["div", { role: o.optRole || "option", id: `opt${i}` }, t])]] : [])];
};
const ownClicks = (r) => r.clicks.filter((c) => c !== "f2-list");

test("Judgment-Labs-like /welcome: the drawn how-did-you-hear menu opened, Search picked, then Continue", () => {
  // look 1: the menu opened (names already there, the hidden value holder never typed into); nothing submitted
  const one = run(jl(), JL_URL, AFTER);
  assert.deepStrictEqual(one.res, { route: "onboarding", outcome: "clicked", filled: 0, opened: true });
  assert.deepStrictEqual(one.clicks, ["f2"]);
  assert.strictEqual(one.doc.querySelector("#held").value, "");
  assert.strictEqual(one.doc.querySelector("#f0").value, "Agent");
  // look 2: the list it opened: the search option
  const two = run(jl({ open: true, options: JL_HEARD }), JL_URL, { ...AFTER, tried: { sso: true, onboard: 1 } });
  assert.deepStrictEqual(two.res, { route: "onboarding", outcome: "clicked", filled: 1, picked: true });
  assert.deepStrictEqual(ownClicks(two), ["opt2"]);
  // no search on offer: a plain "Other", never "Other, please specify"
  const other = run(jl({ open: true, options: ["Twitter", "Other, please specify", "Other"] }), JL_URL, AFTER);
  assert.deepStrictEqual(ownClicks(other), ["opt2"]);
  // "Internet" when that is the word
  assert.deepStrictEqual(ownClicks(run(jl({ open: true, options: ["Podcast", "Internet", "Other"] }), JL_URL, AFTER)), ["opt1"]);
  // only "Other, please specify" (words to type): stopped, nothing pressed
  const typed = run(jl({ open: true, options: ["Other (please specify)"] }), JL_URL, AFTER);
  assert.deepStrictEqual(typed.res, { route: "onboarding", outcome: "stopped", reason: "signup-form" });
  assert.deepStrictEqual(ownClicks(typed), []);
  // last look: answered, Continue enabled: pressed once
  const done = run(jl({ chosen: "Search engine (Google, Bing)" }), JL_URL, AFTER);
  assert.deepStrictEqual(done.res, { route: "onboarding", outcome: "clicked", filled: 0 });
  assert.deepStrictEqual(done.clicks, ["go"]);
  // a "by continuing you agree" sentence: recorded, and needs accept_terms
  const terms = run(jl({ chosen: "Search engine (Google, Bing)", terms: true }), JL_URL, AFTER);
  assert.deepStrictEqual(terms.res, { route: "onboarding", outcome: "clicked", filled: 0, terms: true, termsUrl: "https://app.example.com/terms" });
  for (const policy of [{ ...ALL, accept_terms: false }, DEFAULTS]) {
    const r = run(jl({ terms: true }), JL_URL, { ...AFTER, policy });
    assert.strictEqual(r.res.outcome, "stopped", JSON.stringify(policy));
    assert.ok(["policy"].includes(r.res.reason), JSON.stringify(r.res));
    assert.deepStrictEqual(r.clicks, [], JSON.stringify(policy));
  }
  // sign_up off, no terms sentence: still nothing
  const off = run(jl(), JL_URL, { ...AFTER, policy: DEFAULTS });
  assert.deepStrictEqual(off.res, { route: "onboarding", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(off.clicks, []);
  // bounded: two looks per menu on top of the usual four
  assert.strictEqual(run(jl(), JL_URL, { ...AFTER, tried: { sso: true, onboard: 6 } }).res.reason, "too-many-steps");
});

test("Judgment-Labs-like /welcome: unknown required menus and hard limits stop; no provider sign-up in this run, not this route", () => {
  const req = (id, q, attrs = {}) => ["div", ["label", { for: id }, q],
    ["button", { type: "button", id, role: "combobox", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-required": "true", "data-placeholder": "", ...attrs }, ["span", "Select one"]]];
  const stops = {
    "unknown required menu": [req("x", "Preferred region")],
    "country menu": [req("x", "Country of residence")],
    "age menu": [req("x", "Your age")],
    "birth date": [["div", ["label", { for: "b" }, "Date of birth"], ["input", { type: "date", id: "b" }]]],
    "phone": [["div", ["label", { for: "ph" }, "Phone number"], ["input", { type: "tel", id: "ph" }]]],
    "address": [["div", ["label", { for: "ad" }, "Street address"], ["input", { type: "text", id: "ad", required: "" }]]],
    "card": [["div", ["label", { for: "cc" }, "Card number"], ["input", { type: "text", id: "cc" }]]],
    "required box": [["label", ["input", { type: "checkbox", id: "bx", required: "" }], "Send me product news"]],
  };
  for (const [k, extra] of Object.entries(stops)) {
    const r = run(jl({ extra }), JL_URL, AFTER);
    // (a phone box is stopped earlier, by the phone route: route none, reason phone)
    assert.deepStrictEqual(r.res, k === "phone" ? { route: "none", outcome: "stopped", reason: "phone" } : { route: "onboarding", outcome: "stopped", reason: "signup-form" }, k);
    assert.deepStrictEqual(r.clicks, [], k);
  }
  // a password on the page: never this route, the menu is not touched
  const pw = run(jl({ extra: [["div", ["label", { for: "pw" }, "Password"], ["input", { type: "password", id: "pw" }]]] }), JL_URL, AFTER);
  assert.ok(!pw.clicks.includes("f2"), JSON.stringify(pw.res));
  // no provider sign-up in this run (an account that already existed, or no provider press): the menu is the person's
  for (const arg of [{ tried: {} }, { signup: false, tried: { sso: true } }]) {
    const r = run(jl(), JL_URL, arg);
    assert.ok(!r.clicks.includes("f2") && !r.res.opened, JSON.stringify(r.res));
  }
  // an optional menu with an unknown question is left alone (the known one is still opened)
  const optional = run(jl({ extra: [["div", ["label", { for: "y" }, "Favourite colour"], ["button", { type: "button", id: "y", role: "combobox", "aria-haspopup": "listbox", "data-placeholder": "" }, ["span", "Select one"]]]] }), JL_URL, AFTER);
  assert.deepStrictEqual(optional.clicks, ["f2"]);
});

test("Other drawn menus on a first-time page: an aria-haspopup button, a plain 'Choose…' button over a role=menu", () => {
  // a Headless-UI-like listbox button (no role=combobox): team size, the smallest
  const hl = (open) => ({ "aria-haspopup": "listbox", "aria-expanded": open ? "true" : "false", ...(open ? { "aria-controls": "f2-list" } : {}) });
  const t1 = run(jl({ q: "Company size", name: "size", trigger: hl(false) }), JL_URL, AFTER);
  assert.deepStrictEqual(t1.clicks, ["f2"]);
  const t2 = run(jl({ q: "Company size", name: "size", trigger: hl(true), open: true, options: ["11-50", "1-10", "51-200"] }), JL_URL, AFTER);
  assert.deepStrictEqual(ownClicks(t2), ["opt1"]);
  assert.deepStrictEqual(ownClicks(run(jl({ q: "How big is your team?", trigger: hl(true), open: true, options: ["2-5", "Just me", "6+"] }), JL_URL, AFTER)), ["opt1"]);
  // a plain button that shows only "Choose…", no aria state: opened, then its role=menu answered (the role: engineer)
  const c1 = run(jl({ q: "What best describes your role?", name: "role", trigger: {}, prompt: "Choose…" }), JL_URL, AFTER);
  assert.deepStrictEqual(c1.clicks, ["f2"]);
  const c2 = run(jl({ q: "What best describes your role?", name: "role", trigger: {}, prompt: "Choose…", open: true, listRole: "menu", optRole: "menuitem",
    options: ["Founder", "Software Engineer", "Other"] }), JL_URL, AFTER);
  assert.deepStrictEqual(c2.res, { route: "onboarding", outcome: "clicked", filled: 1, picked: true });
  assert.deepStrictEqual(ownClicks(c2), ["opt1"]);
  // use case: personal / learning / exploring
  assert.deepStrictEqual(ownClicks(run(jl({ q: "What will you use it for?", open: true, options: ["Production app", "Learning", "Enterprise"] }), JL_URL, AFTER)), ["opt1"]);
  // a "Select all" button is no menu prompt
  const sa = run(jl({ chosen: "Search", extra: [["div", ["p", "How did you find us?"], ["button", { type: "button", id: "sa" }, "Select all"]]] }), JL_URL, AFTER);
  assert.ok(!sa.clicks.includes("sa"), JSON.stringify(sa.clicks));
});

// ---- io.net's provider choices (2026-12-20): <a> tags with no href and a click handler, under "Login with Email" ----
const IO_URL = "https://ai.example.com/login";
const ioPage = (google, extra = []) => ["body", ["div", ["h2", "Welcome to IO Intelligence"], ...extra,
  google,
  ["a", { id: "apple" }, ["img", { alt: "Apple" }], "Apple"],
  ["a", { id: "github" }, ["img", { alt: "GitHub" }], "GitHub"],
  ["a", { id: "email" }, "Login with Email"]]];

test("io.net: a provider <a> with no href is pressed by its bare name, aria-label or picture (Google first)", () => {
  const shapes = {
    words: ["a", { id: "g" }, ["img", { alt: "Google" }], "Google"],
    hook: ["a", { id: "g", "aria-label": "google-login" }, "Google"], // an aria-label that is a test hook
    badge: ["a", { id: "g" }, ["img", { alt: "Google" }], ["span", "Google"], ["span", "Recommended"]], // extra words: the alt names it
    logo: ["a", { id: "g" }, ["img", { alt: "Google logo" }]],
    login: ["a", { id: "g" }, "Login with Google"],
  };
  for (const [k, g] of Object.entries(shapes)) {
    const r = run(ioPage(g), IO_URL);
    assert.deepStrictEqual(r.res, { route: "sso", outcome: "clicked", provider: "google" }, k);
    assert.deepStrictEqual(r.clicks, ["g"], k);
  }
  // only GitHub may be used: GitHub's anchor, never Google's or Apple's
  const gh = run(ioPage(shapes.badge), IO_URL, { providers: ["github"] });
  assert.deepStrictEqual(gh.clicks, ["github"]);
  // sign_in off: nothing pressed
  const off = run(ioPage(shapes.badge), IO_URL, { policy: { ...ALL, sign_in: false } });
  assert.deepStrictEqual(off.res, { route: "sso", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(off.clicks, []);
});

test("io.net: a roleless control named only by its picture or a hook is no provider button off a sign-in page or beside a password", () => {
  const g = ["a", { id: "g" }, ["img", { alt: "Google" }], ["span", "Google"], ["span", "Recommended"]];
  // a password form shown: the bare-name rule stays out (the password stops have the page)
  const pw = run(ioPage(g, [["form", ["input", { type: "email", name: "email" }], ["input", { type: "password", id: "pw" }], ["button", { id: "li" }, "Log in"]]]), IO_URL);
  assert.ok(!pw.clicks.includes("g"), JSON.stringify(pw.res));
  // not a sign-in or sign-up page (no such address, no such heading): never pressed
  const dash = run(["body", ["h2", "Integrations"], g], "https://ai.example.com/settings/integrations");
  assert.ok(!dash.clicks.includes("g"), JSON.stringify(dash.res));
  // an <a> that only mentions Google, on the sign-in page: not a provider button
  const docs = run(ioPage(["a", { id: "g" }, "How to continue with Google Cloud"]), IO_URL);
  assert.ok(!docs.clicks.includes("g"), JSON.stringify(docs.res));
});

// ---- Neuralwatt's /auth/oauth/finish after a Google sign-up (2026-12-20) ----
const NW_URL = "https://portal.example.com/auth/oauth/finish";
const NW_AFTER = { signup: true, tried: { sso: true } };
const nwPage = ({ extra = [], button = "Create account", said = "By continuing you agree to the " } = {}) => ["body",
  ["h1", "Finish creating your account"],
  ["p", "Signed in with Google."],
  ...extra,
  ["label", ["input", { type: "checkbox", id: "news" }], "Send me product updates and offers"],
  ["div", ["button", { type: "submit", id: "go" }, button]],
  ["p", said, ["a", { href: "/terms" }, "Terms of service"], " and ", ["a", { href: "/privacy" }, "Privacy policy"], "."]];

test("Neuralwatt: 'Create account' under 'By continuing you agree to the Terms' after this run's Google sign-up: pressed once, marketing box off", () => {
  const r = run(nwPage(), NW_URL, NW_AFTER);
  assert.deepStrictEqual(r.res, { route: "terms", outcome: "clicked", termsUrl: "https://portal.example.com/terms", finish: true });
  assert.deepStrictEqual(r.clicks, ["go"]);
  assert.strictEqual(r.doc.getElementById("news").checked, false, "the marketing box stays unticked");
  // "Finish" and "by clicking ... you agree" word it the same way
  const fin = run(nwPage({ button: "Finish", said: "By clicking Finish, you agree to our " }), NW_URL, NW_AFTER);
  assert.deepStrictEqual(fin.clicks, ["go"]);
  // the finish address is a sign-up page, never a login page
  assert.strictEqual(run(nwPage(), NW_URL, { ...NW_AFTER, probe: true }).res.signup, true);
  // pressed once: a second look at the same step is the person's
  const again = run(nwPage(), NW_URL, { signup: true, tried: { sso: true, terms: 1 } });
  assert.deepStrictEqual(again.res, { route: "terms", outcome: "stopped", reason: "needs-gesture" });
  assert.deepStrictEqual(again.clicks, []);
});

test("Neuralwatt: the finish press needs sign_up + accept_terms and this run's provider sign-up; fail-closed on anything else", () => {
  for (const policy of [{ ...ALL, sign_up: false }, { ...ALL, accept_terms: false }]) {
    const r = run(nwPage(), NW_URL, { ...NW_AFTER, policy });
    assert.deepStrictEqual(r.res, { route: "terms", outcome: "stopped", reason: "policy" });
    assert.deepStrictEqual(r.clicks, []);
  }
  // no provider press this run (an old account's page, or a person's own tab): nothing pressed
  for (const arg of [{ tried: {} }, { signup: false, tried: { sso: true } }]) {
    assert.ok(!run(nwPage(), NW_URL, arg).clicks.includes("go"));
  }
  // no agreement sentence: not this route
  assert.ok(!run(nwPage({ said: "Thanks for joining " }), NW_URL, NW_AFTER).clicks.includes("go"));
  // a field to fill or a hard limit on the page: never pressed
  const field = (lab, attrs) => [["div", ["label", { for: "f" }, lab], ["input", { id: "f", ...attrs }]]];
  const stops = {
    unknown: field("Invite token", { type: "text", required: "" }),
    phone: field("Phone number", { type: "tel" }),
    birth: field("Date of birth", { type: "date" }),
    address: field("Street address", { type: "text" }),
    password: field("Password", { type: "password" }),
    required: [["label", ["input", { type: "checkbox", id: "req", required: "" }], "I will use this for research only"]],
    captcha: [["div", { class: "g-recaptcha", "data-sitekey": "x" }]],
  };
  for (const [k, extra] of Object.entries(stops)) {
    const r = run(nwPage({ extra }), NW_URL, NW_AFTER);
    assert.ok(!r.clicks.includes("go"), `${k}: ${JSON.stringify(r.res)}`);
    assert.strictEqual(r.res.outcome, "stopped", `${k}: ${JSON.stringify(r.res)}`);
  }
  // a terms box of its own: the existing terms route has it (ticks that box, never the marketing one), not this press
  const tos = run(nwPage({ extra: [["label", ["input", { type: "checkbox", id: "tos", required: "" }], "I agree to the Terms of Service"]] }), NW_URL, NW_AFTER);
  assert.strictEqual(tos.clicks[0], "tos");
  assert.ok(!tos.res.finish, JSON.stringify(tos.res));
  assert.strictEqual(tos.doc.getElementById("news").checked, false);
});

// Tolgee (1.1.9): the provider's name first, then the verb, in capitals ("GOOGLE LOGIN"), beside a password form, an
// "SSO LOGIN" and a passkey button. Google's button is the one pressed; the password form and the passkey are left alone.
test("SSO: a provider button named first, then the verb (GOOGLE LOGIN), is pressed before the password form stops", () => {
  const tolgee = ["body", ["h1", "Login"],
    ["form", ["input", { type: "email", name: "username" }], ["input", { type: "password", name: "password" }],
      ["button", { id: "login", type: "submit" }, "LOGIN"]],
    ["button", { id: "passkey" }, "SIGN IN WITH A PASSKEY"], ["a", { id: "sso", href: "/sso" }, "SSO LOGIN"],
    ["a", { id: "github", href: "/oauth2/github" }, "GITHUB LOGIN"], ["a", { id: "google", href: "/oauth2/google" }, "GOOGLE LOGIN"]];
  const r = run(tolgee, "https://app.example.com/login");
  assert.deepStrictEqual(r.clicks, ["google"]);
  assert.strictEqual(r.res.provider, "google");
  // GitHub only: its own "GITHUB LOGIN"
  assert.deepStrictEqual(run(tolgee, "https://app.example.com/login", { providers: ["github"] }).clicks, ["github"]);
  // the verb alone, or the name inside a sentence, is no provider button
  const not = ["body", ["h1", "Login"], ["form", ["input", { type: "password", name: "password" }]],
    ["button", { id: "x" }, "Google login help"], ["button", { id: "y" }, "LOGIN"]];
  assert.deepStrictEqual(run(not, "https://app.example.com/login").clicks, []);
});
