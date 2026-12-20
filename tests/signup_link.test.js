// A site that answers a provider sign-in with "no account here yet" (OpenRouter / Clerk: "The External Account was not
// found.", Windows run 2026-12-15): with sign_up, signInPage follows the page's own sign-up link once; without it, or
// with no single on-domain link, it stops. No browser, no network.
const test = require("node:test");
const assert = require("node:assert");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

// Layout from inline style (as tests/signin.test.js does): 300x100 when visible.
mini.Element.prototype.styleOf = function (prop) {
  const m = String(this.getAttribute("style") || "").match(new RegExp("(?:^|;)\\s*" + prop + "\\s*:\\s*([^;]+)", "i"));
  return m ? m[1].trim() : null;
};
mini.Element.prototype.getBoundingClientRect = function () {
  if (!this.isVisible) return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  return { top: 0, left: 0, width: 300, height: 100, bottom: 100, right: 300 };
};
globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", position: "static", cursor: "auto" });

const URL0 = "https://openrouter.test/sign-in?redirect_url=x";
const POL = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: false, sso_providers: ["google"] };
const ARG = { where: "site", profile: "me@example.com", providers: ["google"], listed: ["google"], domains: ["openrouter.test"], policy: POL, tried: { sso: true } };
const page = (msg, links = [["a", { href: "https://openrouter.test/sign-up#/", id: "up" }, "Sign up"]]) => ["body",
  ["nav", ["a", { href: "/sign-up", id: "navup" }, "Sign up"]],
  ["main", ["h1", "Sign in to OpenRouter"], ["p", msg], ["button", { id: "g" }, "Continue with Google"],
    ["input", { type: "email" }], ["input", { type: "password" }], ["p", "Don't have an account? ", ...links]]];
function look(tree, arg = {}) {
  const doc = mini.install(tree, { url: URL0 });
  const clicks = [];
  for (const b of doc.querySelectorAll("a, button")) b.addEventListener("click", () => clicks.push(b.id));
  return { res: S.signInPage({ ...ARG, ...arg }), clicks };
}

test("no account after SSO: the page's own sign-up link is clicked once (not the nav one)", () => {
  const { res, clicks } = look(page("The External Account was not found."));
  assert.deepStrictEqual(res, { route: "signup-link", outcome: "clicked" });
  assert.deepStrictEqual(clicks, ["up"]);
});

test("no account: other wordings", () => {
  for (const m of ["No account found with this email.", "This account does not exist", "We couldn't find an account"]) {
    assert.strictEqual(look(page(m)).res.route, "signup-link", m);
  }
});

test("no account: sign_up off stops, nothing clicked", () => {
  const { res, clicks } = look(page("The External Account was not found."), { policy: { ...POL, sign_up: false } });
  assert.deepStrictEqual(res, { route: "sso", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(clicks, []);
});

test("no account: only once, then stop", () => {
  const { res, clicks } = look(page("The External Account was not found."), { tried: { sso: true, signupLink: true } });
  assert.deepStrictEqual(res, { route: "sso", outcome: "stopped", reason: "sso-no-effect" });
  assert.deepStrictEqual(clicks, []);
});

test("no account: a sign-up link off the recipe's domains is never followed", () => {
  const off = [["a", { href: "https://evil.test/sign-up", id: "evil" }, "Sign up"]];
  const { res, clicks } = look(page("The External Account was not found.", off));
  assert.deepStrictEqual(res, { route: "sso", outcome: "stopped", reason: "no-link" });
  assert.deepStrictEqual(clicks, []);
});

test("no message: no sign-up link is followed", () => {
  assert.notStrictEqual(look(page("Welcome back")).res.route, "signup-link");
});

test("the site refuses the sign-up (network block): stop at once, nothing clicked", () => {
  const tree = ["body", ["main", ["h1", "We couldn't complete your sign-up"], ["p", "Sign-ups from this network aren't allowed."],
    ["button", { id: "g" }, "Continue with Google"]]];
  const { res, clicks } = look(tree, { tried: {} });
  assert.deepStrictEqual(res, { route: "sso", outcome: "stopped", reason: "signup-refused" });
  assert.deepStrictEqual(clicks, []);
  assert.match(S.signInEvent("signin", { route: "sso", outcome: "stopped", reason: "signup-refused" }).line, /refused the sign-up/);
});

// Hyperbolic (Windows run, 2026-12-15): the login box itself says "Not registered yet? Create an account" under its
// Google button. Before any provider press of this run that is an invitation, not the site saying there's no account:
// the Google button is pressed.
test("a login page's standing 'Not registered yet? Create an account' before our provider press: the provider button, not the link", () => {
  const page = ["body", ["div", { role: "dialog" }, ["button", { id: "g" }, "Continue with Google"], ["button", { id: "gh" }, "Continue with GitHub"],
    ["input", { type: "email", id: "em" }], ["input", { type: "password", id: "pw" }], ["button", { id: "login" }, "Log In"],
    ["p", "Not registered yet? ", ["a", { id: "create", href: "/signup" }, "Create an account"]]]];
  const { res, clicks } = look(page, { tried: {} });
  assert.strictEqual(res.route, "sso", JSON.stringify(res));
  assert.deepStrictEqual(clicks, ["g"]);
});

// LLM Gateway (eve run, 2026-12-20): a new Google account came back to /login with its password form, and the page's
// only sign-up link is one <a> holding the whole question, "Don't have an account? Sign up". The fallback (signing in
// did not get the run in) follows it once; a stray "Don't have an account? Learn more" is not a sign-up link.
test("sign-up fallback: a link whose words are the whole 'Don't have an account? Sign up' is followed once", () => {
  const tree = ["body", ["main", ["h1", "Sign in"], ["input", { type: "email" }], ["input", { type: "password" }],
    ["button", { id: "g" }, "Google"],
    ["p", ["a", { href: "/signup", id: "up" }, "Don\u2019t have an account? Sign up"]]]];
  const { res, clicks } = look(tree, { signupFallback: true });
  assert.deepStrictEqual(res, { route: "signup-link", outcome: "clicked", fallback: true });
  assert.deepStrictEqual(clicks, ["up"]);
  const other = ["body", ["main", ["h1", "Sign in"], ["input", { type: "password" }],
    ["p", ["a", { href: "/help", id: "help" }, "Don't have an account? Learn more"]]]];
  const r2 = look(other, { signupFallback: true });
  assert.deepStrictEqual(r2.res, { route: "sso", outcome: "stopped", reason: "no-link" });
  assert.deepStrictEqual(r2.clicks, []);
});
