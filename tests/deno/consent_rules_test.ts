// The one consent rule set (src/core/consent.ts) against the labelled corpus of real sign-up screens
// (tests/fixtures/consent/corpus.json): a table test, plus the rules that must hold whatever the words.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import {
  boxKind,
  type ConsentControl,
  type ConsentScreen,
  type ConsentSettings,
  decideBox,
  decideControl,
  fieldAsks,
  hardStop,
  nextTick,
  signupSubmit,
  termsBoxLabel,
  whoAnswers,
} from "../../src/core/consent.ts";
import { requiredTerms } from "../../src/playwright/screen.ts";

interface Entry {
  id: string;
  check: "control" | "field" | "hard" | "survey";
  screen?: ConsentScreen;
  target?: number | string;
  want?: string;
  settings?: ConsentSettings;
  words?: string[];
  asks?: string | null;
  who?: string;
  control?: ConsentControl;
  stop?: string | null;
  guide: "allow" | "refuse";
}
const corpus: { entries: Entry[] } = JSON.parse(Deno.readTextFileSync(`${ROOT}/tests/fixtures/consent/corpus.json`));
const TEST_ACCOUNT: ConsentSettings = { sign_up: true, accept_terms: true, age_confirmed: true, test_account: true };

Deno.test("consent: every corpus screen gets the labelled decision", () => {
  const wrong: string[] = [];
  let n = 0;
  for (const e of corpus.entries) {
    if (e.check === "control") {
      n++;
      const got = decideControl(e.screen!, e.target as number, e.settings ?? TEST_ACCOUNT);
      if (got.act !== e.want) wrong.push(`${e.id}: want ${e.want}, got ${got.act} (${got.rule})`);
      // what the Muse guide answers follows from the act alone
      const allow = got.act === "tick" || got.act === "press" || got.act === "none";
      if (allow !== (e.guide === "allow")) wrong.push(`${e.id}: guide ${e.guide}, act ${got.act}`);
    } else if (e.check === "field") {
      n++;
      const asks = fieldAsks(e.words!);
      if (asks !== e.asks) wrong.push(`${e.id}: asks ${e.asks}, got ${asks}`);
      if (whoAnswers(asks, e.settings ?? TEST_ACCOUNT) !== e.who) {
        wrong.push(`${e.id}: who ${e.who}, got ${whoAnswers(asks, e.settings ?? TEST_ACCOUNT)}`);
      }
    } else if (e.check === "hard") {
      n++;
      if (hardStop(e.control!) !== (e.stop ?? null)) wrong.push(`${e.id}: stop ${e.stop}, got ${hardStop(e.control!)}`);
    }
  }
  assertEquals(wrong, []);
  assert(n >= 40, `corpus has ${n} consent decisions`);
  console.log(
    `consent corpus: ${n - wrong.length}/${n} decisions (survey entries are the Muse guide's own: ${
      corpus.entries.length - n
    })`,
  );
});

Deno.test("consent: nothing is ticked or pressed with sign_up or accept_terms off", () => {
  for (
    const s of [{}, { sign_up: true }, { accept_terms: true }, {
      sign_up: false,
      accept_terms: false,
      age_confirmed: true,
    }]
  ) {
    for (const e of corpus.entries.filter((e) => e.check === "control")) {
      const got = decideControl(e.screen!, e.target as number, s);
      assert(got.act !== "tick", `${e.id} ticked with ${JSON.stringify(s)}`);
      assert(
        got.act !== "press" || (got.kind === "signup-submit" && (s as ConsentSettings).sign_up === true),
        `${e.id} pressed with ${JSON.stringify(s)}`,
      );
      assertEquals(nextTick(e.screen!, s)?.decision.act ?? "blocked", "blocked");
    }
  }
});

Deno.test("consent: marketing, research, data, age, robot, cookie and remember-me boxes are never ticked", () => {
  const on: ConsentSettings = { sign_up: true, accept_terms: true, age_confirmed: true };
  const never = [
    "Send me product updates and offers",
    "Subscribe to our newsletter",
    "I agree to receive marketing emails",
    "I agree to take part in research",
    "Share my usage data with partners",
    "Use my data to improve the models",
    "I'm not a robot",
    "Accept analytics cookies",
    "Remember me",
    "I agree to the Terms and I am over 18",
    "I agree to the Terms of Service and to share my data with third parties",
    "I agree to the Privacy Policy and Cookie Policy cookies",
    "I confirm I am a parent or guardian",
  ];
  for (const label of never) {
    const got = decideBox(
      { controls: [{ kind: "checkbox", label, ticked: false }, { kind: "button", label: "Continue", disabled: true }] },
      0,
      on,
    );
    assert(got.act !== "tick", `${label}: ${got.act} (${got.rule})`);
    assert(!termsBoxLabel(label), label);
    assert(!requiredTerms({ n: 1, role: "checkbox", name: label, ticked: false } as never), label);
  }
  // only an unambiguous first-person statement, and only with the person's own consent
  const age = { controls: [{ kind: "checkbox", label: "I am 18 or over", ticked: false }] };
  assertEquals(decideBox(age, 0, on).act, "tick");
  assertEquals(decideBox(age, 0, { sign_up: true, accept_terms: true }).act, "human");
});

Deno.test("consent: a terms box with a marketing clause is ticked only as the sole box before a disabled way on, and says so", () => {
  const on = { sign_up: true, accept_terms: true };
  const label = "I agree to the Terms of Service and to receive product updates";
  const sole = {
    controls: [{ kind: "checkbox", label, ticked: false }, { kind: "button", label: "Continue", disabled: true }],
  };
  assertEquals([decideBox(sole, 0, on).act, decideBox(sole, 0, on).bundled], ["tick", true]);
  const open = { controls: [{ kind: "checkbox", label, ticked: false }, { kind: "button", label: "Continue" }] };
  assertEquals(decideBox(open, 0, on).act, "human");
  // the product's own loop never takes a bundled box (requiredTerms is terms only)
  assert(!requiredTerms({ n: 1, role: "checkbox", name: label, ticked: false } as never));
  assertEquals(boxKind(label), "terms+marketing");
});

Deno.test("consent: the test-account tier keeps the hard limits and optional consents, and no product file names it", () => {
  const t: ConsentSettings = { sign_up: true, accept_terms: true, age_confirmed: true, test_account: true };
  const way = { kind: "button", label: "Continue", disabled: true };
  const one = (label: string, more: Partial<ConsentControl> = {}, s = t) =>
    decideBox({ controls: [{ kind: "checkbox", label, ...more }, way] }, 0, s).act;
  assertEquals(one("I'm not a robot", { required: true }), "human");
  assertEquals(one("Analytics cookies", { inCookie: true, required: true }), "leave");
  assertEquals(
    decideBox(
      { controls: [{ kind: "checkbox", label: "Subscribe to our newsletter" }, { kind: "button", label: "Continue" }] },
      0,
      t,
    ).act,
    "leave",
  );
  assertEquals(one("Subscribe to our newsletter", { required: true }), "tick");
  assertEquals(one("Subscribe to our newsletter", { required: true }, { ...t, test_account: false }), "human");
  assertEquals(one("Subscribe to our newsletter", { required: true }, { test_account: true }), "blocked");
  for (const k of ["phone", "birthday", "address", "linkedin"] as const) assertEquals(whoAnswers(k, t), "human");
  for (const dir of ["src", "extension", "tools"]) {
    for (const f of walk(`${ROOT}/${dir}`)) {
      if (f.endsWith("src/core/consent.ts") || !/\.(ts|js)$/.test(f)) continue;
      assert(!Deno.readTextFileSync(f).includes("test_account"), `${f} names test_account`);
    }
  }
});
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of Deno.readDirSync(dir)) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    if (e.isDirectory) out.push(...walk(`${dir}/${e.name}`));
    else if (e.isFile) out.push(`${dir}/${e.name}`);
  }
  return out;
}

Deno.test("consent: the reach loop's sign-up submit is the strict wording only", () => {
  assert(
    signupSubmit("Complete sign up", true) && signupSubmit("Complete signup", true) &&
      signupSubmit("Finish registration", true),
  );
  assert(!signupSubmit("Sign up", true) && !signupSubmit("Create account", true));
  assert(
    signupSubmit("Sign up") && signupSubmit("Create account") && !signupSubmit("Sign in") && !signupSubmit("Continue"),
  );
});

// ---- the reach loop reads the same rule set (decided 2026-12-18: docs/invariants.md "What a sign-up asks") ----
import { parseLines } from "../../src/playwright/snapshot.ts";
import { classifyScreen } from "../../src/playwright/screen.ts";
import { decideReach } from "../../src/playwright/reach.ts";
const snapOf = (lines: string[], path = "/onboarding") => parseLines(lines, { host: "app.example.test", path });
const ON = { sign_in: true, sign_up: true, accept_terms: true };
const said = (lines: string[], settings: Record<string, boolean> = ON, path?: string) => {
  const d = decideReach(snapOf(lines, path), { settings });
  return d.move
    ? `${d.move.act} ${d.move.node?.name ?? ""}`.trim()
    : `stop ${d.stop}${d.setting ? ` ${d.setting}` : ""}`;
};

Deno.test("reach + consent (stability, openai): an age statement is ticked with the person's own age consent, and is theirs without it", () => {
  const lines = [
    'heading "Almost there"',
    '[1] checkbox "I am 18 or over" unticked required',
    '[2] button "Continue" disabled',
  ];
  assertEquals(classifyScreen(snapOf(lines)).kind, "terms");
  assertEquals(said(lines, { ...ON, age_confirmed: true }), "tick I am 18 or over");
  assertEquals(said(lines), "stop person-question");
  assertEquals(said(lines, { sign_up: true, age_confirmed: true }), "stop blocked-by-setting accept_terms");
  // a birth DATE is never an age statement
  const birth = [
    'heading "Almost there"',
    '[1] textbox "Date of birth" empty required',
    '[2] button "Continue" disabled',
  ];
  assertEquals(said(birth, { ...ON, age_confirmed: true }), "stop person-question");
});

Deno.test("reach + consent (typeform): a terms screen's one accept button is pressed; optional switches are never touched; a cookie accept never", () => {
  const lines = [
    'heading "Review our terms"',
    '[1] link "Terms of Service"',
    '[2] link "Privacy Policy"',
    '[3] switch "Help improve the product with my data" unticked',
    '[4] button "Accept and continue"',
  ];
  assertEquals(classifyScreen(snapOf(lines)).rule, "accept-button");
  assertEquals(said(lines), "accept Accept and continue");
  assertEquals(said(lines, { sign_up: true }), "stop blocked-by-setting accept_terms");
  // a field to fill in, or another way on, and it is not the loop's press
  assert(!said([...lines, '[5] textbox "Company" empty']).startsWith("accept"));
  assert(!said([...lines, '[5] button "Skip for now"']).startsWith("accept"));
  // "Accept all" is a cookie matter: never
  const all = ['heading "We value your privacy"', '[1] link "Privacy Policy"', '[2] button "Accept all"'];
  assert(!said(all).startsWith("accept"));
});

Deno.test("reach (atlassian): a code box typed tel on an emailed-code screen is a code box, not a phone step", () => {
  const code = [
    'heading "We\'ve emailed you a code"',
    'text "Enter the 6-digit verification code we sent"',
    '[1] textbox "" empty tel',
    '[2] button "Verify"',
  ];
  assertEquals(classifyScreen(snapOf(code, "/verify")).kind, "emailed-wait");
  const phone = [
    'heading "Verify your phone"',
    '[1] textbox "Phone number" empty tel required',
    '[2] button "Send code"',
  ];
  assertEquals(classifyScreen(snapOf(phone, "/verify")).kind, "phone");
});

Deno.test("reach: a phone field stops only when the page needs it; a 'Work email' label is not a wall, a page refusing personal addresses is", () => {
  const optional = [
    'heading "Your profile"',
    '[1] textbox "Display name" filled',
    '[2] textbox "Phone" empty',
    '[3] textbox "Website" empty',
    '[4] button "Continue"',
  ];
  assert(classifyScreen(snapOf(optional)).kind !== "phone");
  const required = [
    'heading "Your profile"',
    '[1] textbox "Display name" filled',
    '[2] textbox "Phone" empty required',
    '[3] button "Continue"',
  ];
  assertEquals(classifyScreen(snapOf(required)).kind, "phone");
  const only = ['heading "Finish setting up"', '[1] textbox "Mobile number" empty', '[2] button "Continue"'];
  assertEquals(classifyScreen(snapOf(only)).kind, "phone");
  const label = ['heading "Sign in"', '[1] textbox "Work email" empty email', '[2] button "Continue with Google"'];
  assert(classifyScreen(snapOf(label, "/login")).kind !== "wall");
  const wall = [
    'heading "Sign up"',
    'text "Please use your work email. Personal email addresses are not accepted."',
    '[1] textbox "Email" empty email',
    '[2] button "Continue"',
  ];
  assertEquals(classifyScreen(snapOf(wall, "/signup")).kind, "wall");
});

Deno.test("reach (synap): a company, country or industry question is a survey like any other; phone or birth questions stay the person's", () => {
  const q = [
    'heading "Which industry are you in?"',
    '[1] radio "Finance" unticked',
    '[2] radio "Healthcare" unticked',
    '[3] radio "Retail" unticked',
    '[4] button "Continue" disabled',
  ];
  assertEquals(classifyScreen(snapOf(q)).kind, "survey");
  assertEquals(said(q), "choose Finance");
});
