// Two first-time shapes from the robot's sites (2026-12-27), against fixture pages in tests/minidom.js: no browser, no
// network, example.com placeholders, no password value ever set or read.
//  - Healthchecks.io: the login page has a magic-link form AND a password form; a new account signs up in a dialog the
//    nav "Sign Up" (href="#", data-target) opens, which asks only an email and emails a sign-in link.
//  - Typebot: /onboarding is a chat drawn in an open shadow root whose first bubble is the terms with one "I agree"
//    button; the page's own Skip is greyed until the terms are accepted.
const test = require("node:test");
const assert = require("node:assert");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

mini.Element.prototype.getBoundingClientRect = function () {
  if (!this.isVisible) return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  return { top: 0, left: 0, width: 300, height: 100, bottom: 100, right: 300 };
};
globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", position: "static", cursor: "auto" });

const ME = "agent.user@example.com";
const POL = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: true, sso_providers: [] };
const HC = "https://hc.example.com/accounts/login/";
const ARG = { where: "site", profile: ME, providers: [], listed: [], domains: ["hc.example.com"], policy: POL, tried: {},
  only: "auto", emailCode: { from: "hc.example.com" } };

function install(tree, url) {
  const doc = mini.install(tree, { url });
  for (const pw of doc.querySelectorAll('input[type="password"]')) {
    Object.defineProperty(pw, "value", { get() { throw new Error("password value read"); }, set() { throw new Error("password value written"); } });
  }
  const clicks = [];
  const hook = (root) => {
    for (const b of root.querySelectorAll("a, button, input")) b.addEventListener("click", () => clicks.push(b.id || b.innerText));
    for (const h of root.querySelectorAll("*")) if (h.shadowRoot) hook(h.shadowRoot);
  };
  hook(doc);
  return { doc, clicks };
}

// open: the sign-up dialog is shown (Bootstrap's .modal, no role); result: its line after the send press
const hcPage = ({ open = false, result = "", value = "" } = {}) => ["body",
  ["nav", ["a", { id: "nav-sign-up", href: "#", "data-toggle": "modal", "data-target": "#signup-modal" }, ["span", "Sign Up"]],
    ["a", { id: "nav-login", href: "/accounts/login/" }, "Log In"]],
  ["main", ["h1", "Log In to Healthchecks.io"],
    ["form", { id: "magic-link-form", method: "post" }, ["p", "Enter your email address."],
      ["input", { type: "email", name: "identity", id: "magic-email", autocomplete: "email" }],
      ["p", "We will email you a magic log in link."], ["button", { type: "submit", id: "magic-go" }, "Email Me a Link"]],
    ["form", { id: "login-form", method: "post" }, ["p", "Enter your email address and password."],
      ["input", { type: "email", name: "email", id: "login-email", autocomplete: "email" }],
      ["input", { type: "password", name: "password", id: "login-password" }],
      ["a", { href: "#", id: "lost", "data-toggle": "modal", "data-target": "#lost-password-modal" }, "Lost your password?"],
      ["button", { type: "submit", id: "login-go" }, "Log In"]]],
  ["div", { id: "signup-modal", class: "modal", ...(open ? {} : { hidden: "" }) },
    ["div", { class: "modal-body" }, ["div", { class: "title" }, "Create Your Account"],
      ["label", { for: "signup-email" }, "Enter your email address."],
      ["input", { type: "email", id: "signup-email", autocomplete: "off", ...(value ? { value } : {}) }],
      ["p", "We will email you a magic log in link."],
      ["button", { id: "signup-go" }, "Email Me a Link"],
      ["div", { id: "signup-result" }, ...(result ? [["p", result]] : [])]]],
  ["div", { id: "lost-password-modal", class: "modal", hidden: "" }, ["h4", "Lost Password?"], ["p", "Set Password"],
    ["button", { id: "got-it" }, "Got it"]]];

test("healthchecks: the login page with a password form beside the magic-link form stops (nothing typed or pressed)", () => {
  const { clicks } = install(hcPage(), HC);
  const res = S.signInPage(ARG);
  assert.deepStrictEqual(res, { route: "autofill", outcome: "stopped", reason: "password-empty" });
  assert.deepStrictEqual(clicks, []);
});

test("healthchecks: the sign-up fallback opens the page's own sign-up dialog (the nav link names it), once", () => {
  const { clicks } = install(hcPage(), HC);
  const res = S.signInPage({ ...ARG, signupFallback: true });
  assert.deepStrictEqual(res, { route: "signup-link", outcome: "clicked", fallback: true, dialog: true });
  assert.deepStrictEqual(clicks, ["nav-sign-up"]);
  install(hcPage(), HC);
  assert.deepStrictEqual(S.signInPage({ ...ARG, signupFallback: true, tried: { signupLink: true } }),
    { route: "sso", outcome: "stopped", reason: "sso-no-effect" });
  install(hcPage(), HC);
  assert.deepStrictEqual(S.signInPage({ ...ARG, signupFallback: true, policy: { ...POL, sign_up: false } }),
    { route: "sso", outcome: "stopped", reason: "policy" });
});

test("healthchecks: a dialog with a password field, or one shown already, is not a sign-up dialog to open", () => {
  const withPw = hcPage();
  withPw[3][2].push(["input", { type: "password", id: "su-pw" }]);
  install(withPw, HC);
  assert.notStrictEqual(S.signInPage({ ...ARG, signupFallback: true }).dialog, true);
  install(hcPage({ open: true }), HC);
  assert.notStrictEqual(S.signInPage({ ...ARG, signupFallback: true }).dialog, true);
});

test("healthchecks: in the dialog our sign-up press opened, its email box gets the profile's email and its link button one press", () => {
  const { doc, clicks } = install(hcPage({ open: true }), HC);
  const res = S.signInPage({ ...ARG, signup: true, tried: { signupLink: true } });
  assert.deepStrictEqual(res, { route: "email-code", outcome: "clicked", layer: true });
  assert.deepStrictEqual(clicks, ["signup-go"]);
  assert.strictEqual(doc.getElementById("signup-email").value, ME);
  assert.strictEqual(doc.getElementById("login-email").value || "", "", "the login form behind is never typed into");
  assert.strictEqual(doc.getElementById("magic-email").value || "", "");
});

test("healthchecks: without our own sign-up press (or without sign_up) the open dialog changes nothing", () => {
  install(hcPage({ open: true }), HC);
  assert.strictEqual(S.signInPage({ ...ARG, signup: true, tried: {} }).reason, "password-empty");
  install(hcPage({ open: true }), HC);
  assert.strictEqual(S.signInPage({ ...ARG, signup: false, tried: { signupLink: true } }).reason, "password-empty");
  install(hcPage({ open: true }), HC);
  assert.deepStrictEqual(S.signInPage({ ...ARG, signup: true, tried: { signupLink: true }, policy: { ...POL, sign_up: false } }),
    { route: "email-code", outcome: "stopped", reason: "policy" });
});

test("healthchecks: 'Please check your email!' in the dialog after our one press is the link sent; never a second press", () => {
  const { clicks } = install(hcPage({ open: true, value: ME, result: "Please check your email!" }), HC);
  const res = S.signInPage({ ...ARG, signup: true, tried: { signupLink: true, email: true } });
  assert.deepStrictEqual(res, { route: "magic-link", outcome: "need-link" });
  assert.deepStrictEqual(clicks, []);
  install(hcPage({ open: true, value: ME, result: "Please check your email!" }), HC);
  assert.deepStrictEqual(S.signInPage({ ...ARG, signup: true, tried: { signupLink: true, email: true }, policy: { ...POL, magic_links: false } }),
    { route: "magic-link", outcome: "stopped", reason: "policy" });
  // sent, but no result line yet: nothing pressed again
  const r2 = install(hcPage({ open: true, value: ME }), HC);
  assert.notStrictEqual(S.signInPage({ ...ARG, signup: true, tried: { signupLink: true, email: true } }).outcome, "clicked");
  assert.deepStrictEqual(r2.clicks, []);
});

test("a dialog that talks about passwords is never the sign-up dialog", () => {
  const t = hcPage({ open: true });
  t[3][2].splice(2, 0, ["p", "Choose a password next."]);
  const { clicks } = install(t, HC);
  assert.strictEqual(S.signInPage({ ...ARG, signup: true, tried: { signupLink: true } }).reason, "password-empty");
  assert.deepStrictEqual(clicks, []);
});

// ---- Typebot's chat onboarding
const TB = "https://app.tb.example.com/onboarding";
const TARG = { where: "site", profile: ME, providers: ["google"], listed: ["google"], domains: ["tb.example.com"], policy: POL,
  tried: { sso: true }, signup: true };
const chat = (bubbles, { skipOn = false, extra = [] } = {}) => ["body",
  ["div", ["button", { id: "skip", ...(skipOn ? {} : { disabled: "" }) }, "Skip", ["svg", { "aria-hidden": "true" }, ["title", "icon"]]]],
  ["div", ["typebot-standard", { id: "host", shadow: [["div", { class: "chat" }, ...bubbles, ...extra]] }]]];
const termsBubble = [["p", "Before we start, please accept our ", ["a", { href: "https://tb.example.com/terms", id: "tos" }, "Terms of Service"],
  " and ", ["a", { href: "https://tb.example.com/privacy", id: "pp" }, "Privacy Policy"], "."],
["button", { id: "agree" }, "I agree"]];

test("typebot: the chat's one 'I agree' beside the terms is pressed once (sign_up + accept_terms), recorded as terms", () => {
  const { doc, clicks } = install(chat(termsBubble), TB);
  const res = S.signInPage(TARG);
  assert.deepStrictEqual(res, { route: "terms", outcome: "clicked", termsUrl: "https://tb.example.com/terms", chat: true });
  assert.deepStrictEqual(clicks, ["agree"]);
  // the same chat still showing it (the page has not moved on): never pressed again
  const again = S.signInPage(TARG);
  assert.deepStrictEqual(again, { route: "onboarding", outcome: "stopped", reason: "no-submit" });
  assert.deepStrictEqual(clicks, ["agree"]);
  assert.ok(doc.getElementById("host"));
});

test("typebot: once Skip wakes up it is pressed (the usual onboarding route)", () => {
  const { clicks } = install(chat(termsBubble, { skipOn: true }), TB);
  const res = S.signInPage(TARG);
  assert.strictEqual(res.route, "onboarding");
  assert.strictEqual(res.outcome, "clicked");
  assert.deepStrictEqual(clicks, ["skip"]);
});

test("typebot: without accept_terms it stops (policy), nothing pressed", () => {
  const { clicks } = install(chat(termsBubble), TB);
  assert.deepStrictEqual(S.signInPage({ ...TARG, policy: { ...POL, accept_terms: false } }), { route: "terms", outcome: "stopped", reason: "policy" });
  assert.deepStrictEqual(clicks, []);
});

test("typebot: a chat that asks something to type, or names no terms, or offers two accepts: nothing pressed", () => {
  const box = [["input", { type: "text", placeholder: "Type your answer...", id: "ans" }]];
  for (const [tree, why] of [
    [chat(termsBubble, { extra: box }), "an empty answer box"],
    [chat([["p", "Ready?"], ["button", { id: "agree" }, "I agree"]]), "no terms named"],
    [chat([...termsBubble, ["button", { id: "agree2" }, "Accept"]]), "two accept buttons"],
    [chat([...termsBubble, ["input", { type: "password", id: "cpw" }]]), "a password field"],
  ]) {
    const { clicks } = install(tree, TB);
    globalThis.window.__ksChatWait = 99;
    const res = S.signInPage(TARG);
    assert.notStrictEqual(res.outcome, "clicked", why);
    assert.deepStrictEqual(clicks, [], why);
  }
  delete globalThis.window.__ksChatWait;
});

test("typebot: the chat not drawn yet waits a few looks (nothing pressed), then stops", () => {
  const { clicks } = install(chat([["p", "Loading"]]), TB);
  globalThis.window.__ksChatWait = 0; // the page's own window: the count lives as long as the page
  for (let i = 0; i < 6; i++) {
    assert.deepStrictEqual(S.signInPage(TARG), { route: "onboarding", outcome: "waiting" }, `look ${i}`);
  }
  assert.deepStrictEqual(S.signInPage(TARG), { route: "onboarding", outcome: "stopped", reason: "no-submit" });
  assert.deepStrictEqual(clicks, []);
  delete globalThis.window.__ksChatWait;
});
