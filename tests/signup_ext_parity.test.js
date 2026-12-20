// Sign-up rules parity (CLAUDE.md "What a sign-up asks"; docs/extension-parity.md): the corpus of real sign-up and
// first-run screens (tests/fixtures/consent/corpus.json, whose `want` is src/core/consent.ts's decision, the rule set the
// Playwright runner imports whole) is drawn as a page and handed to the extension's own sign-in routine
// (extension/signin.js signInPage, a few passes). What the routine did to the entry's target control is compared with
// `want`.
// - TRUST, a hard rule: where the rules say leave it, or it is the human's, or nothing may be pressed, the extension never
//   ticks or presses that control. Any such case fails the test.
// - REACH: where the rules tick or press and the extension does not, the extension is stricter. Those are listed in
//   KNOWN (each a finding); the test fails on a new one, and on a KNOWN one that the extension now does.
// No browser, no network; labels only, no addresses or keys.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

// Layout from inline style, as tests/signin.test.js (other suites keep minidom's layout-free behaviour, which the engine's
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
const TEST_ACCOUNT = { sign_up: true, accept_terms: true, age_confirmed: true, test_account: true };
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "consent", "corpus.json"), "utf8")).entries;

function draw(screen, hits) {
  const kids = [];
  if (screen.text) kids.push(["p", screen.text]);
  screen.controls.forEach((c, i) => {
    const id = `c${i}`;
    const on = () => hits.push(i);
    const label = String(c.label || "");
    if (c.kind === "checkbox" || c.kind === "radio") {
      kids.push(["label", { for: id }, ["input", { type: c.kind, id, ...(c.ticked ? { checked: "" } : {}), ...(c.disabled ? { disabled: "" } : {}), "on:click": on }], label]);
    } else if (c.kind === "switch") {
      kids.push(["button", { role: "switch", id, "aria-checked": c.ticked ? "true" : "false", "on:click": on }, label]);
    } else if (c.kind === "field") {
      kids.push(["label", { for: id }, label], ["input", { type: "text", id, ...(c.empty === false ? { value: "x" } : {}) }]);
    } else if (c.kind === "link") {
      kids.push(["a", { href: "#", id, "on:click": on }, label]);
    } else {
      kids.push(["button", { id, ...(c.disabled ? { disabled: "" } : {}), "on:click": on }, label]);
    }
  });
  return ["body", ["main", ["form", ...kids]]];
}

function extAct(e) {
  const hits = [];
  const doc = mini.install(draw(e.screen, hits), { url: "https://app.example.com/signup" });
  const s = e.settings || TEST_ACCOUNT;
  const policy = { sign_in: true, sign_up: s.sign_up === true, accept_terms: s.accept_terms === true, email_codes: false,
    magic_links: false, sso_providers: [], consent: "basic_only", age_confirmed: s.age_confirmed === true };
  for (let pass = 0; pass < 4; pass++) {
    try {
      S.signInPage({ where: "site", provider: null, profile: ME, providers: [], domains: ["example.com"], policy, tried: {} });
    } catch (_) { break; }
  }
  const el = doc.querySelector(`#c${e.target}`);
  const c = e.screen.controls[e.target];
  const ticked = el && (c.kind === "switch" ? el.getAttribute("aria-checked") === "true" : !!el.checked);
  const acted = hits.includes(e.target) || (["checkbox", "radio", "switch"].includes(c.kind) && ticked !== !!c.ticked);
  return acted;
}

const ACT = new Set(["tick", "press"]);
const HANDS_OFF = new Set(["leave", "human", "none", "blocked"]);
const entries = corpus.filter((e) => e.check === "control" && e.screen && Array.isArray(e.screen.controls) && Number.isInteger(e.target));

// Filled from the first run: entries the rules act on and the extension's routine leaves alone (the extension stricter).
// None is a trust difference: in each the extension does less than the rules allow.
const KNOWN = [
  "aistudio-acknowledge", // Google AI Studio's 18+ acknowledgement is a TERMS_MINTS page in the Playwright runner only
  "asana-api-terms", // an API-terms box inside a create-token form: a recipe step, not the sign-in routine's page
  "dub-sign-up", // a choose-how page whose Sign up the rules press; the routine takes a provider or email route instead
  "loops-sign-up",
  "northflank-sign-up",
  "required-marketing-test-account", // the test-account tier (Muse) ticks a required marketing box; users never have it
  "roboflow-terms-cut-label", // a terms box whose label the page cut short: the routine's words do not reach it
  "soniox-complete",
  "typeform-accept", // an unnamed (icon) terms box and its accept: the routine needs words on the control
  "typeform-unnamed-terms-box",
];

test("sign-up parity: the extension never ticks or presses what the rules leave alone, the human's, or blocked", () => {
  const bad = entries.filter((e) => HANDS_OFF.has(e.want) && extAct(e)).map((e) => `${e.id} (want ${e.want})`);
  assert.deepStrictEqual(bad, []);
});

test("sign-up parity: where the rules act and the extension does not, the case is a listed finding", () => {
  const gaps = entries.filter((e) => ACT.has(e.want) && !extAct(e)).map((e) => e.id).sort();
  console.log(`sign-up parity: ${gaps.length} of ${entries.filter((e) => ACT.has(e.want)).length} acting cases left alone by the extension`);
  for (const g of gaps) console.log(`  ${g}`);
  assert.deepStrictEqual(gaps, [...KNOWN].sort());
});
