// "I am 18 or over" during a sign-up (decided 2026-12-16): pressed only when the person's consent carries the age
// statement ("You are 18 or older", extension consent automation-3 / terminal-2; the helper puts age_confirmed in the
// job policy). Without it the run stops at that control, nothing pressed. No browser, no network.
const test = require("node:test");
const assert = require("node:assert");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

mini.Element.prototype.styleOf = function () { return null; };
mini.Element.prototype.getBoundingClientRect = function () {
  return this.isVisible ? { top: 0, left: 0, width: 300, height: 100, bottom: 100, right: 300 } : { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
};
globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", position: "static", cursor: "auto" });

const URL0 = "https://app.agetest.test/signup";
const POL = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: false, sso_providers: ["google"] };
const ARG = { where: "site", profile: "jane.doe@example.com", providers: ["google"], listed: ["google"], domains: ["agetest.test"], tried: {}, signup: true };
const boxPage = () => ["body", ["main", ["h1", "Create your account"],
  ["label", ["input", { type: "checkbox", id: "age" }], "I am 18 or over"], ["button", { id: "go" }, "Continue"]]];
const btnPage = () => ["body", ["main", ["h1", "Create your account"], ["button", { id: "yes" }, "I am 18 or over"]]];
function look(tree, policy) {
  const doc = mini.install(tree, { url: URL0 });
  const clicks = [];
  for (const b of doc.querySelectorAll("button, a, input")) b.addEventListener("click", () => clicks.push(b.id));
  return { res: S.signInPage({ ...ARG, policy }), clicks };
}

test("age box: pressed only with age_confirmed (and sign_up + accept_terms)", () => {
  let r = look(boxPage(), { ...POL, age_confirmed: true });
  assert.strictEqual(r.res.age, true, JSON.stringify(r.res));
  assert.deepStrictEqual(r.clicks, ["age"]);
  r = look(boxPage(), { ...POL, age_confirmed: false });
  assert.deepStrictEqual([r.res.outcome, r.res.reason, r.clicks], ["stopped", "age-statement", []]);
  r = look(boxPage(), POL); // a job from a helper that doesn't know the flag
  assert.deepStrictEqual([r.res.reason, r.clicks], ["age-statement", []]);
  r = look(boxPage(), { ...POL, age_confirmed: "true" }); // only a real true counts
  assert.deepStrictEqual([r.res.reason, r.clicks], ["age-statement", []]);
  r = look(boxPage(), { ...POL, age_confirmed: true, accept_terms: false });
  assert.deepStrictEqual([r.res.reason, r.clicks], ["policy", []]);
});

test("age button: the same rule", () => {
  let r = look(btnPage(), { ...POL, age_confirmed: true });
  assert.deepStrictEqual([r.res.age, r.clicks], [true, ["yes"]]);
  r = look(btnPage(), { ...POL, age_confirmed: false });
  assert.deepStrictEqual([r.res.reason, r.clicks], ["age-statement", []]);
});

test("the stop reason is a fixed kind the extension knows", () => {
  assert.ok(S.SIGNIN_REASONS.includes("age-statement"));
});
