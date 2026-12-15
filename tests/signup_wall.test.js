// A sign-up form on the site's front page (console.deepgram.com for a profile with no account, 2026-12-15): a password
// box, a "Create account" button, provider buttons and a "Log in" link, at a URL that says nothing about signing in.
const test = require("node:test");
const assert = require("node:assert");
const mini = require("./minidom.js");
const { looksLikeLogin, signInSignals } = require("../extension/engine.js");
const S = require("../extension/signin.js");

const URL_ = "https://console.example.com/";
const form = (...extra) => ["body", ["h1", "Create an account"],
  ["form", ["input", { type: "email", name: "email" }], ["input", { type: "password", autocomplete: "new-password" }],
    ["button", { disabled: "" }, "Create account"]], ...extra];
const looks = (tree) => { mini.install(tree, { url: URL_ }); return looksLikeLogin(); };

test("a sign-up form with provider buttons or a Log in link is a sign-in wall", () => {
  assert.strictEqual(looks(form(["button", "Google"], ["button", "GitHub"], ["a", { href: "/x" }, "Log in"])), true);
  assert.strictEqual(looks(form(["button", "Continue with Google"])), true);
  assert.strictEqual(looks(form(["a", { href: "/x" }, "Log in"])), true);
});

test("an app page that creates accounts for others is not", () => {
  assert.strictEqual(looks(form()), false, "no provider, no Log in: not enough");
  assert.strictEqual(looks(form(["button", "Sign out"], ["button", "Google"])), false);
  const nav = ["nav", ...[1, 2, 3, 4].map((i) => ["a", { href: `/${i}` }, `Item ${i}`])];
  assert.strictEqual(looks(form(nav, ["a", { href: "/x" }, "Log in"])), false);
});

test("the sign-in routine takes the provider button there when sign_up is on", () => {
  const clicks = [];
  mini.install(form(["button", { "on:click": () => clicks.push("Google") }, "Google"], ["a", { href: "/x" }, "Log in"]), { url: URL_ });
  const res = S.signInPage({ where: "site", provider: null, profile: "a@example.com", providers: ["google"], domains: ["example.com"],
    policy: { sign_in: true, sign_up: true, accept_terms: true, sso_providers: ["google"] }, tried: {} });
  assert.deepStrictEqual(clicks, ["Google"], JSON.stringify(res));
});

// Groq's /keys when signed out (Windows run, 2026-12-15): the app's own nav links, a "Log In" link, four
// "Continue with ..." buttons, no dialog, no password field, an app URL.
test("a sign-in screen drawn in an app page (several provider buttons and Log In) is a sign-in wall", () => {
  const nav = ["nav", ...["Playground", "API Keys", "Dashboard", "Docs"].map((t) => ["a", { href: "/" + t }, t])];
  const screen = (...extra) => ["body", nav, ["a", { href: "/login" }, "Log In"],
    ["main", ["button", "Continue with Google"], ["button", "Continue with GitHub"], ["button", "Continue with SSO"],
      ["button", "Continue with email"], ...extra]];
  assert.strictEqual(looks(screen()), true);
  assert.strictEqual(looks(["body", nav, ["main", ["h1", "Integrations"], ["button", "Continue with GitHub"]]]), false, "one provider button on an app page");
  assert.strictEqual(looks(screen(["button", "Sign out"])), false, "signed in");
});

// The weaker check a failed step asks (extension/background.js stepFailed): sign-in controls and no Sign out.
test("sign-in signals: a Log in link or a provider button with no Sign out", () => {
  const sig = (tree) => { mini.install(tree, { url: "https://console.example.com/keys" }); return signInSignals(); };
  assert.strictEqual(sig(["body", ["a", { href: "/login" }, "Log In"]]), true);
  assert.strictEqual(sig(["body", ["button", "Continue with Google"]]), true);
  assert.strictEqual(sig(["body", ["button", "Sign up"]]), true);
  assert.strictEqual(sig(["body", ["a", { href: "/login" }, "Log In"], ["button", "Sign out"]]), false, "signed in");
  assert.strictEqual(sig(["body", ["h1", "API Keys"], ["button", "Create API Key"]]), false);
  assert.strictEqual(sig(["body", ["p", "Log in to see more"], ["button", "Connect GitHub"]]), false, "words in text aren't controls");
});
