// A site's first-time questions after a sign-up (Cohere's /welcome/about-you, Windows run 2026-12-15): with sign_up,
// fill empty name fields (the account's chooser name, else one made from the email prefix), never tick a box, Skip
// when offered else the one Continue; any other required field stops. No browser, no network.
const test = require("node:test");
const assert = require("node:assert");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

mini.Element.prototype.styleOf = function () { return null; };
mini.Element.prototype.getBoundingClientRect = function () {
  return this.isVisible ? { top: 0, left: 0, width: 300, height: 100, bottom: 100, right: 300 } : { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
};
globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", position: "static", cursor: "auto" });

const URL0 = "https://dashboard.cohere.test/welcome/about-you";
const POL = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: false, sso_providers: ["google"] };
const ARG = { where: "site", profile: "jane.doe@example.com", providers: ["google"], listed: ["google"], domains: ["cohere.test"], policy: POL, tried: {} };
const form = (...extra) => ["body", ["main", ["h1", "Let's get to know you better"],
  ["input", { type: "text", name: "name", placeholder: "First name", id: "first" }],
  ["input", { type: "text", name: "lastName", placeholder: "Last name", id: "last" }],
  ["label", ["input", { type: "checkbox", id: "mkt" }], "I would like to receive email updates and marketing materials"],
  ["button", { id: "go" }, "Continue"], ...extra]];
function look(tree, arg = {}, url = URL0) {
  const doc = mini.install(tree, { url });
  const clicks = [];
  for (const b of doc.querySelectorAll("button, a, input")) b.addEventListener("click", () => clicks.push(b.id));
  const res = S.signInPage({ ...ARG, ...arg });
  return { res, clicks, doc };
}

test("the account's own name goes in, the marketing box stays unticked, Continue is pressed once", () => {
  const { res, clicks, doc } = look(form(), { name: "Jane Test" });
  assert.deepStrictEqual(res, { route: "onboarding", outcome: "clicked", filled: 2 });
  assert.strictEqual(doc.querySelector("#first").value, "Jane");
  assert.strictEqual(doc.querySelector("#last").value, "Test");
  assert.strictEqual(doc.querySelector("#mkt").checked, false);
  assert.deepStrictEqual(clicks, ["go"]);
});

test("no chooser name: one made from the email prefix", () => {
  const { doc } = look(form());
  assert.strictEqual(doc.querySelector("#first").value, "Jane");
  assert.strictEqual(doc.querySelector("#last").value, "Doe");
  const d2 = look(form(), { profile: "j_smith42@example.com" }).doc;
  assert.strictEqual(d2.querySelector("#first").value, "Smith", "one-letter pieces and digits dropped");
});

test("Skip wins over Continue when the page offers it", () => {
  const { clicks } = look(form(["button", { id: "skip" }, "Skip for now"]));
  assert.deepStrictEqual(clicks, ["skip"]);
});

test("a required field that isn't a name (role, company) is the human's", () => {
  const { res, clicks } = look(form(["input", { type: "text", name: "company", required: "" }]));
  assert.deepStrictEqual(res, { route: "onboarding", outcome: "stopped", reason: "signup-form" });
  assert.deepStrictEqual(clicks, []);
});

test("sign_up off: stop, nothing filled or pressed", () => {
  const { res, clicks, doc } = look(form(), { policy: { ...POL, sign_up: false } });
  assert.deepStrictEqual(res, { route: "onboarding", outcome: "stopped", reason: "policy" });
  assert.strictEqual(doc.querySelector("#first").value, "");
  assert.deepStrictEqual(clicks, []);
});

test("at most four questionnaire pages, then stop", () => {
  assert.deepStrictEqual(look(form(), { tried: { onboard: 4 } }).res, { route: "onboarding", outcome: "stopped", reason: "too-many-steps" });
});

test("an ordinary app page is not a questionnaire", () => {
  const { res } = look(["body", ["main", ["h1", "API keys"], ["button", { id: "new" }, "New key"]]], {}, "https://dashboard.cohere.test/api-keys");
  assert.notStrictEqual(res.route, "onboarding");
});

// Voyage after a Google sign-up (Windows run, 2026-12-15): /accept-tos says "By clicking below, you agree to the Terms
// of Service" over one Agree button, then /create-default-org with the organization name the site filled in.
const VOY = { domains: ["voyage.test"] };
test("a click-to-agree terms page: the one Agree is pressed (accept_terms), recorded with its terms link", () => {
  const page = ["body", ["main", ["h1", "Tell us about you"], ["input", { type: "text", name: "fullName", value: "Jane Doe" }],
    ["p", "By clicking below, you agree to the ", ["a", { href: "/tos" }, "Terms of Service"], " and Privacy Policy."],
    ["button", { id: "agree" }, "Agree"]]];
  let r = look(page, VOY, "https://dashboard.voyage.test/accept-tos");
  assert.strictEqual(r.res.route, "terms");
  assert.deepStrictEqual(r.clicks, ["agree"]);
  r = look(page, { ...VOY, policy: { ...POL, accept_terms: false } }, "https://dashboard.voyage.test/accept-tos");
  assert.deepStrictEqual([r.res.reason, r.clicks], ["policy", []]);
  // the sentence alone, on another address, is not this route
  r = look(page, VOY, "https://dashboard.voyage.test/home");
  assert.notStrictEqual(r.res && r.res.route, "terms");
});

test("an organization step the site filled: its one Create is pressed; an empty name stops", () => {
  const org = (value) => ["body", ["main", ["h1", "Create a new organization as an admin"],
    ["input", { type: "text", name: "orgName", required: "", ...(value ? { value } : {}) }], ["button", { id: "create" }, "Create"]]];
  let r = look(org("Jane's Org"), VOY, "https://dashboard.voyage.test/create-default-org");
  assert.deepStrictEqual([r.res, r.clicks], [{ route: "onboarding", outcome: "clicked", filled: 0 }, ["create"]]);
  r = look(org(null), VOY, "https://dashboard.voyage.test/create-default-org");
  assert.deepStrictEqual([r.res.reason, r.clicks], ["signup-form", []]);
  r = look(org("Jane's Org"), { ...VOY, policy: { ...POL, sign_up: false } }, "https://dashboard.voyage.test/create-default-org");
  assert.deepStrictEqual([r.res.reason, r.clicks], ["policy", []]);
});
