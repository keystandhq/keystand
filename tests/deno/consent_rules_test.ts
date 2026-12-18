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
