// A sign-up form on the site's front page (console.deepgram.com for a profile with no account, 2026-12-15): a password
// box, a "Create account" button, provider buttons and a "Log in" link, at a URL that says nothing about signing in.
const test = require("node:test");
const assert = require("node:assert");
const mini = require("./minidom.js");
const { looksLikeLogin } = require("../extension/engine.js");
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
