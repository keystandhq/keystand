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

// Logfire after a Google sign-up (Mac run, 2026-12-17): the terms sentence names the button that makes the account.
test("a terms page whose button is Create account: pressed only with sign_up and accept_terms, on an accept-terms address", () => {
  const page = (sentence) => ["body", ["main", ["h1", "Finish creating your account"],
    ["form", ["button", { id: "make", type: "submit" }, "Create account"],
      ["p", sentence, ["a", { href: "/tos" }, "Terms of Service"], " and Privacy Policy."]]]];
  const p = page(" By selecting Create account, you agree to the ");
  const U = "https://dashboard.voyage.test/auth/accept-tos";
  let r = look(p, VOY, U);
  assert.deepStrictEqual([r.res.route, r.res.outcome, r.clicks], ["terms", "clicked", ["make"]]);
  for (const off of [{ sign_up: false }, { accept_terms: false }]) {
    r = look(p, { ...VOY, policy: { ...POL, ...off } }, U);
    assert.deepStrictEqual([r.res.reason, r.clicks], ["policy", []]);
  }
  r = look(p, VOY, "https://dashboard.voyage.test/home");
  assert.ok(!r.clicks.includes("make"), "not off an accept-terms address");
  r = look(page("Read our "), VOY, U);
  assert.ok(!r.clicks.includes("make"), "not without the sentence that says pressing it agrees");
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

// Anthropic's /onboarding after an earlier run's Google sign-up (Windows run, 2026-12-15): "Start building with Claude",
// an empty full-name field, one "I am at least 18 ... agree to the Commercial Terms" box, Continue. This run pressed no
// provider button (the Google session was already there): the first-time page with a terms box is the sign-up's last step.
const ANT = { domains: ["claude.test"] };
const antPage = (...extra) => ["body", ["main", ["h1", "Start building with Claude"],
  ["form", ["label", { for: "nm" }, "What's your full name?"], ["input", { type: "text", id: "nm", placeholder: "Claude Shannon" }],
    ["label", ["input", { type: "checkbox", id: "tos" }], "I am at least 18 years old, agree to Anthropic's ", ["a", { href: "/legal/commercial-terms" }, "Commercial Terms"], " and acknowledge their Privacy Policy"],
    ...extra, ["button", { id: "go", type: "submit" }, "Continue"]]]];
test("a first-time page with a terms box: the name filled, the terms box ticked, Continue pressed (no provider press this run)", () => {
  const { res, clicks, doc } = look(antPage(), ANT, "https://platform.claude.test/onboarding");
  assert.strictEqual(res.route, "terms", JSON.stringify(res));
  assert.strictEqual(doc.querySelector("#nm").value, "Jane Doe");
  assert.strictEqual(doc.querySelector("#tos").checked, true);
  assert.ok(clicks.includes("go"));
});
test("the same page: sign_up or accept_terms off stops; another required field stops; off a first-time address it isn't a sign-up", () => {
  for (const off of [{ sign_up: false }, { accept_terms: false }]) {
    const r = look(antPage(), { ...ANT, policy: { ...POL, ...off } }, "https://platform.claude.test/onboarding");
    assert.deepStrictEqual([r.res.reason, r.clicks.includes("go")], ["policy", false]);
  }
  const r2 = look(antPage(["input", { type: "tel", id: "ph", name: "phone", required: "" }]), ANT, "https://platform.claude.test/onboarding");
  assert.deepStrictEqual([r2.res.reason, r2.clicks.includes("go")], ["phone", false], "a phone number is always the human's");
  const r4 = look(antPage(["input", { type: "text", id: "co", name: "company", required: "" }]), ANT, "https://platform.claude.test/onboarding");
  assert.deepStrictEqual([r4.res.reason, r4.clicks.includes("go")], ["signup-form", false]);
  const r3 = look(antPage(), ANT, "https://platform.claude.test/settings");
  assert.deepStrictEqual([r3.res.reason, r3.clicks.includes("go")], ["terms-not-signup", false]);
});

// Google AI Studio's /app/onboarding (Windows run, 2026-12-15): a splash that asks nothing, one "Get started".
test("a first-time splash that asks nothing: its one start button is pressed; a page with a choice or two starts is not", () => {
  const splash = (...extra) => ["body", ["main", ["h1", "Welcome to Google AI Studio"], ["p", "The fastest way to build with Gemini."], ["button", { id: "go" }, "Get started →"], ...extra]];
  const U = "https://aistudio.google.test/app/onboarding";
  let r = look(splash(), { domains: ["google.test"] }, U);
  assert.deepStrictEqual([r.res.route, r.clicks], ["onboarding", ["go"]]);
  r = look(splash(["input", { type: "radio", name: "use", id: "r1" }]), { domains: ["google.test"] }, U);
  assert.ok(!r.clicks.includes("go"), "a choice is the human's");
  r = look(splash(["button", { id: "go2" }, "Continue"]), { domains: ["google.test"] }, U);
  assert.ok(!r.clicks.includes("go") && !r.clicks.includes("go2"), "two start buttons: neither");
  r = look(splash(), { domains: ["google.test"] }, "https://aistudio.google.test/app/api-keys");
  assert.ok(!r.clicks.includes("go"), "not a first-time address");
});

// Cartesia after a Google sign-up (Windows run, 2026-12-15): Clerk's /sign-in/create/continue, "Finish creating your
// account", one empty Last name, Continue, and "By continuing, you agree to our Terms" in the page's footer.
test("a sign-up's 'finish creating your account' step: the last name filled, Continue pressed, the terms recorded (accept_terms)", () => {
  const page = ["body", ["main", ["h1", "Finish creating your account"], ["p", "jane.doe@example.com"],
    ["label", { for: "ln" }, "Last name"], ["input", { type: "text", id: "ln", name: "lastName" }], ["button", { id: "go" }, "Continue"], ["p", ["a", { href: "/back" }, "Back"]]],
    ["footer", "By continuing, you agree to our ", ["a", { href: "https://cartesia.test/terms" }, "Terms"], " and Privacy Policy."]];
  const U = "https://play.cartesia.test/sign-in/create/continue";
  let r = look(page, { domains: ["cartesia.test"] }, U);
  assert.deepStrictEqual([r.res.route, r.res.terms, r.res.termsUrl, r.clicks], ["onboarding", true, "https://cartesia.test/terms", ["go"]]);
  assert.strictEqual(r.doc.querySelector("#ln").value, "Doe");
  r = look(page, { domains: ["cartesia.test"], policy: { ...POL, accept_terms: false } }, U);
  assert.deepStrictEqual([r.res.reason, r.clicks], ["policy", []]);
  r = look(page, { domains: ["cartesia.test"], policy: { ...POL, sign_up: false } }, U);
  assert.deepStrictEqual([r.res.reason, r.clicks], ["policy", []]);
});

// Mixedbread after a Google sign-up (Windows run, 2026-12-15): /onboarding "Create your organization", Name and URL
// slug both filled by the site, neither marked required, one Continue.
test("an organization form the site filled with no field marked required: Continue; an empty field still stops", () => {
  const org = (slug) => ["body", ["main", ["h1", "Create your organization"], ["label", "Name"], ["input", { type: "text", name: "name", value: "Jane's Workspace" }],
    ["label", "URL Slug"], ["input", { type: "text", name: "slug", ...(slug ? { value: slug } : {}) }], ["button", { id: "go" }, "Continue"]]];
  const U = "https://www.platform.mixedbread.test/onboarding";
  let r = look(org("janes-workspace"), { domains: ["mixedbread.test"] }, U);
  assert.deepStrictEqual([r.res, r.clicks], [{ route: "onboarding", outcome: "clicked", filled: 0 }, ["go"]]);
  r = look(org(null), { domains: ["mixedbread.test"] }, U);
  assert.deepStrictEqual([r.res.reason, r.clicks], ["signup-form", []]);
});

// A Google account with a one-word display name, and a site that requires a last name (AgentMail, 2026-12-16).
test("a display name with no last name takes it from the email; an email with none either stops", () => {
  const page = ["body", ["main", ["h1", "Fill in missing fields"],
    ["label", { for: "ln" }, "Last name"], ["input", { type: "text", id: "ln", name: "lastName", required: "" }], ["button", { id: "go" }, "Continue"]]];
  const U = "https://accounts.console.agentmail.test/sign-up/continue";
  let r = look(page, { domains: ["agentmail.test"], name: "Jane", profile: "jane.doe@example.com" }, U);
  assert.deepStrictEqual([r.res.route, r.clicks], ["onboarding", ["go"]]);
  assert.strictEqual(r.doc.querySelector("#ln").value, "Doe");
  r = look(page, { domains: ["agentmail.test"], name: "Jane", profile: "jane@example.com" }, U);
  assert.deepStrictEqual([r.res.reason, r.clicks], ["signup-form", []]);
});

// Cohere's /welcome/about-you as the Muse recording of 2026-12-16 shows it (#name "First name", #lastName "Last name",
// a submit "Continue"); here its Continue is disabled until the form has the names (whether Cohere's is was not captured
// in the extension run of 2026-12-21: inferred from the Playwright click's wait for an enabled button).
test("names typed, the one Continue still disabled: nothing pressed this look, the next look presses it", () => {
  const page = ["body", ["main", ["h1", "Let's get to know you better"],
    ["input", { type: "text", id: "name", name: "name", placeholder: "First name" }],
    ["input", { type: "text", id: "lastName", name: "lastName", placeholder: "Last name" }],
    ["label", ["input", { type: "checkbox", id: "mkt" }], "I would like to receive email updates and marketing materials"],
    ["button", { id: "go", type: "submit", disabled: "" }, "Continue"]]];
  const doc = mini.install(page, { url: URL0 });
  const clicks = [];
  for (const b of doc.querySelectorAll("button, a, input")) b.addEventListener("click", () => clicks.push(b.id));
  let res = S.signInPage({ ...ARG });
  assert.deepStrictEqual(res, { route: "onboarding", outcome: "filled", filled: 2 });
  assert.deepStrictEqual([doc.querySelector("#name").value, doc.querySelector("#lastName").value], ["Jane", "Doe"]);
  assert.deepStrictEqual(clicks, []);
  // the site takes the values and enables its button
  doc.querySelector("#go").removeAttribute("disabled");
  res = S.signInPage({ ...ARG });
  assert.deepStrictEqual(res, { route: "onboarding", outcome: "clicked", filled: 0 });
  assert.deepStrictEqual(clicks, ["go"]);
  assert.strictEqual(doc.querySelector("#mkt").checked, false);
});

test("a disabled Continue with nothing to fill this look: stopped as before (no-submit), nothing pressed", () => {
  const page = ["body", ["main", ["h1", "Let's get to know you better"],
    ["input", { type: "text", id: "name", name: "name", placeholder: "First name", value: "Jane" }],
    ["input", { type: "text", id: "lastName", name: "lastName", placeholder: "Last name", value: "Doe" }],
    ["button", { id: "go", type: "submit", disabled: "" }, "Continue"]]];
  const { res, clicks } = look(page);
  assert.deepStrictEqual([res, clicks], [{ route: "onboarding", outcome: "stopped", reason: "no-submit" }, []]);
});
