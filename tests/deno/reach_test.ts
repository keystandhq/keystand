// The reach loop (src/playwright/reach.ts): the fixed policy table, the never-pressed words, the bounds and the stops. Pure
// decisions on snapshots and a fake page; no browser (the browser side is tests/deno/pw_reach_test.ts).
import { assert, assertEquals } from "./_assert.ts";
import { loadScreens } from "./_screens.ts";
import { parseLines, type Snap, toLines } from "../../src/playwright/snapshot.ts";
import { classifyScreen, SCREEN_KINDS } from "../../src/playwright/screen.ts";
import { PLAIN_AWAY, PressFailed, ReachRefused, RECOVER_ACTS } from "../../src/playwright/reach.ts";
import { errorFor } from "../../tools/pw_job.ts";
import {
  allowed,
  decideReach,
  HUMAN_STOPS,
  MAX_MOVES,
  NEVER_PRESS,
  POLICY,
  type ReachCtx,
  reachDetail,
  type ReachMove,
  runReach,
} from "../../src/playwright/reach.ts";

const ctx = (o: Partial<ReachCtx["settings"]> = {}, rest: Partial<ReachCtx> = {}): ReachCtx => ({
  settings: { sign_in: true, sign_up: false, accept_terms: false, ...o },
  domains: ["example.test"],
  keysPage: "https://app.example.test/settings/api-keys",
  ...rest,
});
const ALL_ON = ctx({ sign_up: true, accept_terms: true }, { providerPress: true });
const page = (lines: string[], at: { host?: string; path?: string } = {}) => parseLines(lines, at);
const fixture = (name: string) =>
  [...loadScreens("tuned"), ...loadScreens("holdout")].find((f) => f.name.startsWith(name))!;
const word = (snap: Snap, c: ReachCtx = ctx()) => {
  const d = decideReach(snap, c);
  return d.move ? `${d.move.act} ${d.move.node?.name ?? ""}`.trim() : `stop-${d.stop}`;
};

Deno.test("reach: the never-pressed words cover what makes, removes or changes a key, money, and accepting", () => {
  for (
    const name of [
      "Create key",
      "Create API key",
      "+ New key",
      "Generate token",
      "Delete",
      "Remove key",
      "Revoke",
      "Regenerate",
      "Re-generate secret",
      "Rotate key",
      "Roll key",
      "Reset token",
      "Subscribe",
      "Buy credits",
      "Purchase",
      "Upgrade",
      "Upgrade to Pro",
      "Start free trial",
      "Add card",
      "Checkout",
      "Accept all",
      "Accept",
      "Allow all cookies",
      "Agree to all",
      "Invite teammates",
      "Join organization",
      "Connect GitHub",
      "Deploy",
      "Publish",
      "Send code",
      "Sign out",
      "Log out",
      "Authorize",
    ]
  ) assert(NEVER_PRESS.test(name), name);
  for (
    const name of ["Continue", "Skip for now", "Other", "Developer", "Get started", "Close", "Next", "Just exploring"]
  ) {
    assert(!NEVER_PRESS.test(name), name);
  }
});

Deno.test("reach: no move on any fixture, under any settings, presses a never-pressed control or leaves the policy table", () => {
  const settings = [ctx(), ALL_ON, ctx({ sign_in: false }), ctx({ sign_up: true }), ctx({}, { providerPress: true })];
  let moves = 0;
  for (const f of [...loadScreens("tuned"), ...loadScreens("holdout")]) {
    for (const c of settings) {
      const d = decideReach(f.snap, c);
      assert((d.move === null) !== (d.stop === null), `${f.name}: a move or a stop, never both or neither`);
      if (!d.move) continue;
      moves++;
      assert(POLICY[d.kind].does.includes(d.move.act), `${f.name}: ${d.move.act} is not in the table for ${d.kind}`);
      assert(allowed(d.kind, d.move), `${f.name}: ${JSON.stringify(d.move)}`);
      const n = d.move.node;
      if (!n) continue;
      assert(!n.disabled, `${f.name}: a disabled control`);
      if (d.move.act === "tick") assert(/terms|privacy|agreement|policy|conditions/i.test(n.name), n.name);
      else if (d.move.act === "decline") assert(!/accept|agree|allow/i.test(n.name), n.name);
      else assert(!NEVER_PRESS.test(n.name), `${f.name}: would press "${n.name}"`);
      // nothing is typed: there is no fill act at all
      assert(n.role !== "textbox", `${f.name}: a text field is never a target`);
    }
  }
  assert(moves > 60, `only ${moves} moves were looked at`);
});

Deno.test("reach: when the only controls on an actable screen are never-pressed ones, nothing is pressed", () => {
  const cases: Array<[string, string[]]> = [
    ["welcome", ['heading "Welcome"', '[1] button "Create API key"', '[2] button "Upgrade"']],
    ["cover", ['heading "Go Pro" (dialog)', '[1] button "Subscribe" (dialog)', '[2] button "Buy credits" (dialog)']],
    ["banner", ['heading "Docs"', '[1] button "Accept all" (banner)', '[2] button "Allow all cookies" (banner)']],
    ["survey", [
      'heading "What will you do first?"',
      '[1] radio "Create an API key" unticked group=1',
      '[2] radio "Invite my team" unticked group=1',
      '[3] radio "Upgrade my plan" unticked group=1',
      '[4] button "Delete account"',
    ]],
  ];
  for (const [name, lines] of cases) {
    const d = decideReach(page(lines), ALL_ON);
    // no control is pressed (going to the recipe's own keys page is an address, not a press)
    assertEquals(d.move?.node ?? null, null, `${name}: ${JSON.stringify(d)}`);
  }
  // the last gate itself: a move the table does not hold, or a forbidden name, is refused whoever asks
  const node = { n: 1, role: "button" as const, name: "Create key", in: "page" as const };
  for (const act of ["advance", "skip", "close", "choose", "provider", "open"] as const) {
    assertEquals(allowed("welcome", { act, node, rule: "x" } as ReachMove), false, act);
    assertEquals(allowed("survey", { act, node, rule: "x" } as ReachMove), false, act);
  }
  assertEquals(allowed("keys-page", { act: "advance", node: { ...node, name: "Continue" }, rule: "x" }), false);
  assertEquals(
    allowed("welcome", { act: "advance", node: { ...node, name: "Continue", disabled: true }, rule: "x" }),
    false,
  );
  assertEquals(
    allowed("cookie-banner", { act: "decline", node: { ...node, name: "Accept all", in: "banner" }, rule: "x" }),
    false,
  );
  assertEquals(
    allowed("terms", { act: "tick", node: { ...node, role: "checkbox", name: "Send me marketing emails" }, rule: "x" }),
    false,
  );
});

Deno.test("reach: a CAPTCHA, a phone, a card or a paid plan, a passkey, a password and a person's details stop, naming the kind, with nothing pressed", async () => {
  const want: Record<string, string> = {
    "captcha": "captcha",
    "phone": "phone",
    "payment": "payment",
    "passkey": "passkey",
    "password-only": "password",
    "person-question": "person-question",
    "wall": "wall",
    "account-picker": "account-picker",
  };
  for (const f of [...loadScreens("tuned"), ...loadScreens("holdout")]) {
    if (!(f.kind in want)) continue;
    const d = decideReach(f.snap, ALL_ON);
    // a provider's own page is off the recipe's domains: nothing is done there either
    const stop = /example\.test$/.test(f.snap.host) ? want[f.kind] : "off-domain";
    assertEquals([d.move, d.stop], [null, stop], f.name);
    if (stop !== "off-domain") assert(HUMAN_STOPS.has(d.stop!), f.name);
    let acted = 0;
    const r = await runReach({ look: () => Promise.resolve(f.snap), act: () => (acted++, Promise.resolve()) }, ALL_ON);
    assertEquals([r.stop, r.moves.length, acted], [stop, 0, 0], f.name);
  }
  // the other no-move kinds end the loop too: the goal, a key on show, an emailed code, an error
  assertEquals(word(fixture("empty list").snap), "stop-reached-keys-page");
  assertEquals(word(fixture("simple name dialog").snap), "stop-reached-create-dialog");
  assertEquals(word(fixture("dialog with copy").snap), "stop-key-shown");
  assertEquals(word(fixture("check your email").snap), "stop-emailed-wait");
  assertEquals(word(fixture("bytez: rate exceeded").snap), "stop-error");
});

Deno.test("reach: a key on show is never closed, even when the dialog offers Close", () => {
  const s = page([
    'heading "API key created" (dialog)',
    'text "<masked>"',
    '[1] button "Copy" (dialog "API key created")',
    '[2] button "Close" (dialog "API key created")',
  ]);
  assertEquals(word(s, ALL_ON), "stop-key-shown");
});

Deno.test("reach: a banner is declined or closed, never accepted; a cover is closed by a close word only", () => {
  assertEquals(word(fixture("banner over a sign-in page").snap), "decline Reject all");
  assertEquals(word(fixture("only an accept and a settings button").snap), "stop-no-safe-move");
  assertEquals(word(fixture("close cross only").snap), "decline ×");
  assertEquals(word(page(['[1] button "Accept necessary only" (banner)'])), "stop-no-safe-move");
  assertEquals(word(fixture("what's new modal").snap), "close Close");
  assertEquals(word(fixture("promo with not now").snap), "close Not now");
  assertEquals(
    word(page(['heading "Heads up" (dialog)', '[1] button "OK" (dialog)', '[2] button "Confirm" (dialog)'])),
    "stop-no-safe-move",
  );
});

Deno.test("reach: the generic answers: Skip first; Other, a search engine, a personal use, Developer; else the first option; never the person's", () => {
  assertEquals(word(fixture("gladia: use case buttons").snap), "choose Other");
  assertEquals(word(fixture("kernel: how did you hear").snap), "choose other");
  assertEquals(word(fixture("valyu: referral").snap), "choose Search engine Google, Bing");
  assertEquals(word(fixture("role radios with a generic one").snap), "skip Skip");
  assertEquals(word(fixture("closed dropdown under a question").snap), "open Select a use case");
  const q = (head: string, opts: string[], extra: string[] = []) =>
    page([`heading "${head}"`, ...opts.map((o, i) => `[${i + 1}] radio "${o}" unticked group=1`), ...extra]);
  // a product or use-case question with nothing generic: the FIRST option
  assertEquals(
    word(q("What will you use Example for?", ["Meeting notes", "Voice agents", "Subtitles"])),
    "choose Meeting notes",
  );
  assertEquals(
    word(q("What are you building?", ["A chatbot", "Personal project", "Other"])),
    "choose Personal project",
  );
  // a referral question: Other, else a search engine, else the first
  assertEquals(word(q("How did you hear about us?", ["Twitter", "Google", "A friend"])), "choose Google");
  assertEquals(word(q("How did you hear about us?", ["Twitter", "A friend", "Podcast"])), "choose Twitter");
  // a role: Developer, else Other, else Engineer; with none of them it is the person's
  assertEquals(word(q("What is your role?", ["Founder", "Developer", "Other"])), "choose Developer");
  assertEquals(word(q("What is your role?", ["Founder", "Designer", "Other"])), "choose Other");
  // a role or a team size with nothing generic on offer: the first option (decided 2026-12-18: any answer to a survey)
  assertEquals(word(q("What is your role?", ["Founder", "Designer", "Student"])), "choose Founder");
  assertEquals(word(q("What is your role?", ["Founder", "Independent", "Student"])), "choose Independent");
  // a team size: "Just me", else the person's
  assertEquals(word(q("How big is your team?", ["Just me", "2-10", "11-50"])), "choose Just me");
  assertEquals(word(q("How big is your team?", ["2-10", "11-50", "51+"])), "choose 2-10");
  // an opinion: the neutral one, else the middle
  assertEquals(
    word(q("How likely are you to recommend us?", ["Very likely", "Not sure", "Unlikely"])),
    "choose Not sure",
  );
  // never an answer about marketing or an age; a never-pressed option is passed over for the next one
  assertEquals(
    word(q("What brings you here?", ["Send me the newsletter", "I am over 18", "Testing the API"])),
    "choose Testing the API",
  );
  assertEquals(word(q("What will you do first?", ["Deploy a model", "Read the docs"])), "choose Read the docs");
  // an answered question: on to the next one, then the way on; a disabled way on is not pressed
  const bytez = fixture("bytez: welcome dialog with two questions").snap;
  assertEquals(word(bytez), "choose Yes, I'm technical");
  const one = { ...bytez, nodes: bytez.nodes.map((n) => n.name === "Yes, I'm technical" ? { ...n, ticked: true } : n) };
  assertEquals(word(one), "choose Using the API in my code");
  const two = {
    ...one,
    nodes: one.nodes.map((n) => n.name === "Using the API in my code" ? { ...n, ticked: true } : n),
  };
  assertEquals(word(two), "stop-no-safe-move"); // "Almost there..." is greyed out: nothing to press
  const ready = {
    ...two,
    nodes: two.nodes.map((n) =>
      n.role === "button" && n.in === "dialog" ? { ...n, name: "Continue", disabled: false } : n
    ),
  };
  assertEquals(word(ready), "advance Continue");
});

Deno.test("reach: a terms box is ticked only with sign_up and accept_terms, and only the required terms box", () => {
  const s = fixture("roboflow: confirm sign up").snap;
  assertEquals(decideReach(s, ctx()).setting, "sign_up");
  assertEquals(decideReach(s, ctx({ sign_up: true })).setting, "accept_terms");
  assertEquals(word(s, ALL_ON), "tick I accept the Terms of Service");
  // ticked: the sign-up's own submit is the way on; the marketing box stays as it is
  const ticked = {
    ...s,
    nodes: s.nodes.map((n) =>
      /Terms/.test(n.name) ? { ...n, ticked: true } : n.role === "button" ? { ...n, disabled: false } : n
    ),
  };
  assertEquals(word(ticked, ALL_ON), "advance Confirm sign up");
  // an age box beside the terms box is the person's
  assertEquals(word(fixture("runcrate: terms and age box").snap, ALL_ON), "stop-person-question");
  // ...unless their own consent has the 18+ statement: then it is said first, and the terms box next
  const AGED = ctx({ sign_up: true, accept_terms: true, age_confirmed: true });
  const said = decideReach(fixture("runcrate: terms and age box").snap, AGED);
  assertEquals(said.move?.act, "tick"); // the terms box or the age statement first: both are ticked, one a round
  assertEquals(
    decideReach(fixture("runcrate: terms and age box").snap, ctx({ age_confirmed: true })).stop,
    "blocked-by-setting",
  );
  // a birth date, an "under 18" or a parent's consent is never said for anyone
  for (const box of ["I am under 18", "My parent or guardian agrees", "I am 21 or older and agree to receive offers"]) {
    const snap = page([
      'heading "Create your account"',
      `[1] checkbox "${box}" unticked required`,
      '[2] button "Continue" disabled',
    ]);
    assertEquals(decideReach(snap, AGED).move, null, box);
  }
});

Deno.test("reach: sign-in: by default the screen is handed to the sign-in routine; with providerPress the recipe's provider is pressed as settings allow", () => {
  const s = fixture("two providers and email").snap;
  assertEquals(word(s), "stop-sign-in");
  assertEquals(word(s, ctx({}, { providerPress: true })), "provider Continue with Google");
  assertEquals(
    word(s, ctx({}, { providerPress: true, providers: ["github", "google"] })),
    "provider Continue with GitHub",
  );
  assertEquals(word(s, ctx({}, { providerPress: true, providers: ["microsoft"] })), "stop-sign-in");
  assertEquals(decideReach(s, ctx({ sign_in: false }, { providerPress: true })).setting, "sign_in");
  const up = fixture("turso: google first").snap;
  assertEquals(decideReach(up, ctx({}, { providerPress: true })).setting, "sign_up");
  assertEquals(word(up, ctx({ sign_up: true }, { providerPress: true })), "provider Sign up with Google");
  assertEquals(word(fixture("only an email field").snap, ALL_ON), "stop-sign-in"); // an email is never typed
});

Deno.test("reach: off the recipe's domains nothing is done; an unknown page goes to the recipe's keys page, twice at most", async () => {
  const s = page(['heading "Welcome"', '[1] button "Continue"'], { host: "accounts.google.com" });
  assertEquals(word(s, ALL_ON), "stop-off-domain");
  const home = fixture("dashboard home").snap;
  assertEquals(word(home), "goto-keys");
  assertEquals(word(home, ctx({}, { keysPage: "https://evil.test/keys" })), "stop-no-safe-move");
  assertEquals(word(home, ctx({}, { keysPage: undefined })), "stop-no-safe-move");
  // a goto that keeps landing on unknown pages is given up after two
  let n = 0;
  const r = await runReach({
    look: () => Promise.resolve({ ...home, path: `/home/${n}` }),
    act: () => (n++, Promise.resolve()),
  }, ctx());
  assertEquals([r.stop, r.moves.map((m) => m.act)], ["no-safe-move", ["goto-keys", "goto-keys"]]);
});

Deno.test("reach: the loop: banner, survey, continue, welcome, then the keys page; the moves are logged as fixed words", async () => {
  const screens: Snap[] = [
    page([
      'heading "How did you hear about us?"',
      '[1] button "A friend"',
      '[2] button "Other"',
      '[3] button "Continue" disabled',
      '[4] button "Reject all" (banner)',
    ]),
    page([
      'heading "How did you hear about us?"',
      '[1] button "A friend"',
      '[2] button "Other"',
      '[3] button "Continue" disabled',
    ]),
    page([
      'heading "How did you hear about us?"',
      '[1] button "A friend"',
      '[2] button "Other" ticked',
      '[3] button "Continue"',
    ]),
    page(['heading "You\'re all set"', '[1] button "Go to dashboard"']),
    page(['heading "API keys"', '[1] button "Create API key"'], { path: "/settings/api-keys" }),
  ];
  let at = 0;
  const made: string[] = [];
  const r = await runReach({
    look: () => Promise.resolve(screens[at]),
    act: (m) => (made.push(`${m.act} ${m.node?.name}`), at++, Promise.resolve()),
  }, ctx());
  assertEquals(made, ["decline Reject all", "choose Other", "advance Continue", "advance Go to dashboard"]);
  assertEquals([r.stop, r.kind, r.moves.map((m) => m.kind)], [
    "reached-keys-page",
    "keys-page",
    ["cookie-banner", "survey", "survey", "welcome"],
  ]);
  const detail = reachDetail("start", 0, r);
  assertEquals(
    detail,
    "where=start step=0 moves=4 end=reached-keys-page on=keys-page kinds=cookie-banner+survey+welcome",
  );
  assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(detail)); // the dev log's own rule for a detail (src/core/devlog.ts)
});

Deno.test("reach: bounded: 12 moves at most, whatever is asked; the screen must change; no move is made twice", async () => {
  assertEquals(MAX_MOVES, 12);
  // endless different welcome screens
  let n = 0;
  const endless = {
    look: () => Promise.resolve(page([`heading "Step ${n}"`, '[1] button "Continue"', `[2] link "Page ${n}"`])),
    act: () => (n++, Promise.resolve()),
  };
  const r0 = await runReach(endless, ctx());
  assertEquals([r0.stop, r0.moves.length], ["move-limit", 12]);
  // two screens that lead to each other: the same move on the same screen a second time ends it
  let flip = 0;
  const circle = await runReach({
    look: () => Promise.resolve(page([`heading "Step ${flip % 2}"`, '[1] button "Continue"'])),
    act: () => (flip++, Promise.resolve()),
  }, ctx());
  assertEquals([circle.stop, circle.moves.length], ["no-change", 2]);
  // the cap ends it, at 12, also when more is asked for
  for (const max of [12, 50, 1000]) {
    n = 0;
    const r = await runReach(
      {
        look: () => Promise.resolve(page([`heading "Step ${n}"`, `[1] button "Skip" (dialog "Tour ${n}")`])),
        act: () => (n++, Promise.resolve()),
      },
      ctx(),
      max,
    );
    assertEquals([r.stop, r.moves.length, n], ["move-limit", 12, 12], String(max));
  }
  n = 0;
  const r3 = await runReach(
    {
      look: () => Promise.resolve(page([`heading "Step ${n}"`, `[1] button "Skip" (dialog "Tour ${n}")`])),
      act: () => (n++, Promise.resolve()),
    },
    ctx(),
    3,
  );
  assertEquals([r3.stop, r3.moves.length], ["move-limit", 3]);
  assertEquals((await runReach(endless, ctx(), 0)).moves.length, 0);
  // a press that changes nothing
  const stuck = page(['heading "Welcome"', '[1] button "Continue"']);
  const r1 = await runReach({ look: () => Promise.resolve(stuck), act: () => Promise.resolve() }, ctx());
  assertEquals([r1.stop, r1.moves.length], ["no-change", 1]);
  // a press that fails, and a page that cannot be read
  const r2 = await runReach(
    { look: () => Promise.resolve(stuck), act: () => Promise.reject(new Error("covered")) },
    ctx(),
  );
  assertEquals([r2.stop, r2.moves.length], ["press-failed", 0]);
  assertEquals(
    (await runReach({ look: () => Promise.resolve(null), act: () => Promise.resolve() }, ctx())).stop,
    "unread",
  );
});

Deno.test("reach: a form's Save or Submit is not a way on, and a busy page with a Next on it is not a welcome screen", () => {
  const form = page(['heading "Profile"', '[1] textbox "Display name" filled', '[2] button "Save"']);
  assertEquals(decideReach(form, ctx()).move?.node ?? null, null);
  const dlg = page([
    'heading "Edit webhook" (dialog)',
    '[1] button "Submit" (dialog)',
    '[2] button "Save changes" (dialog)',
  ]);
  assertEquals(word(dlg), "stop-no-safe-move");
  const busy = page([
    'heading "Usage"',
    ...["Export", "Filter", "Last 7 days", "Refresh", "Next"].map((b, i) => `[${i + 1}] button "${b}"`),
  ]);
  assertEquals([classifyScreen(busy).kind, word(busy)], ["unknown", "goto-keys"]);
  // after an answer, a survey's own Submit is the way on
  const answered = page([
    'heading "How did you hear about us?"',
    '[1] radio "Other" ticked group=1',
    '[2] radio "A friend" unticked group=1',
    '[3] button "Submit"',
  ]);
  assertEquals(word(answered), "advance Submit");
});

Deno.test("reach: a screen the classifier is not sure of gets no move", () => {
  const s = fixture("what's new modal").snap;
  const sure = classifyScreen(s);
  assertEquals(decideReach(s, ctx(), undefined, { ...sure, conf: 0.5 }).stop, "unsure");
  for (const k of SCREEN_KINDS) assert(POLICY[k].does.length > 0 || POLICY[k].stop, k);
});

Deno.test("reach: a person's screen reaches the helper as needs-login with the kind, never as an emailed-code stop", () => {
  for (const stop of HUMAN_STOPS) {
    const e = errorFor("error", `step 0: a ${stop} screen is in the way (a person's to do)`, 1, false, {
      human: `screen-${stop}`,
    });
    assertEquals(e.errorInfo, { kind: "needs-login", step: null, action: stop });
    assert(e.error.includes(`(${stop})`) && !/emailed code|already have been pressed/.test(e.error), e.error);
  }
  // the emailed-code stop is unchanged
  assertEquals(errorFor("error", "x", 3, false, { human: "email-code" }).errorInfo.kind, "post-create-code");
});

Deno.test("reach: hands that refuse a press for a person's reason end the loop with that reason; any other failure is press-failed", async () => {
  const snap = page(['heading "Welcome"', '[1] button "Skip for now"']);
  const io = (e: Error) => ({ look: () => Promise.resolve(snap), act: () => Promise.reject(e) });
  const a = await runReach(io(new ReachRefused("banner-accept-only")), ctx());
  assertEquals([a.stop, a.moves.length], ["banner-accept-only", 0]);
  const b = await runReach(io(new Error("covered")), ctx());
  assertEquals([b.stop, b.moves.length], ["press-failed", 0]);
  assertEquals(errorFor("error", "x", 1, false, { human: "banner-accept-only" }).errorInfo, {
    kind: "needs-login",
    step: null,
    action: "banner-accept-only",
  });
});

// ---- the recovery's narrow table (engine_loop shadow, 1.0.38) ----
// The three screens below are shaped like what the shadow report said of real 1.0.37 runs (a first-run dialog over a
// tokens page: blocked-by-cover, would close; a terms dialog over a create button: would tick; a cookie banner that
// only offers accept: no safe move). The words are made up: nothing was copied from a site.
const REC = (o: Partial<ReachCtx["settings"]> = {}) => ctx(o, { only: RECOVER_ACTS });
const firstRun = (button: string, extra: string[] = []) =>
  page([
    'heading "Tokens"',
    '[1] textbox "Token name" filled',
    '[2] button "Create"',
    'heading "Welcome to your new workspace" (dialog)',
    'text "Take a quick look around."',
    ...extra,
    `[9] button "${button}" (dialog "Welcome")`,
    '[10] button "Take the tour" (dialog "Welcome")',
  ], { path: "/account/tokens" });
const termsDialog = (ticked: boolean) =>
  page([
    'heading "API keys"',
    '[1] button "Create API Key"',
    'heading "Before you continue" (dialog)',
    `[5] checkbox "I agree to the Terms of Service and Privacy Policy" ${
      ticked ? "ticked" : "unticked"
    } required (dialog "Terms")`,
    '[6] checkbox "Send me product news and offers" unticked (dialog "Terms")',
    '[7] checkbox "I am over 18" unticked (dialog "Terms")',
    `[8] button "Continue"${ticked ? "" : " disabled"} (dialog "Terms")`,
  ], { path: "/dashboard/api-keys" });

Deno.test("recovery: a first-run dialog is closed or skipped by a plain word, else its own way on; never Cancel; not closed over the person's own details", () => {
  for (const b of ["Close", "Dismiss", "Skip", "Skip for now", "Not now", "Later", "Maybe later", "No thanks", "×"]) {
    assert(PLAIN_AWAY.test(b), b);
    const d = decideReach(firstRun(b), REC());
    assertEquals([d.move?.node?.name, ["close", "skip"].includes(d.move?.act ?? "")], [b, true], b);
  }
  // an onboarding screen's own way on is pressed (decided 2026-12-18)
  for (const b of ["Continue", "Next", "Get started"]) {
    const d = decideReach(firstRun(b), REC());
    assertEquals([d.move?.act, d.move?.node?.name], ["advance", b], b);
  }
  // Cancel can undo the form under the cover; a form's own Save or Submit sends what it holds
  for (const b of ["Cancel", "Save", "Submit", "Create token", "Upgrade", "Accept all"]) {
    assertEquals(decideReach(firstRun(b), REC()).move, null, b);
  }
  // the person's own details (the rule set's: a phone, a birth date, an address, a company): left alone, Skip or not
  for (const ask of ["Phone number", "Date of birth", "Street address", "Company"]) {
    const d = decideReach(firstRun("Skip", [`[3] textbox "${ask}" empty (dialog "Welcome")`]), REC());
    assertEquals(d.move, null, ask);
  }
});

Deno.test("recovery: terms: the required box is ticked only with sign_up and accept_terms; 18+ only when the consent has it; marketing never", async () => {
  const BOTH = { sign_up: true, accept_terms: true };
  // an OPTIONAL age box the consent does not cover is left alone and the terms box is ticked; a REQUIRED one is the
  // person's, and then nothing on the form is touched
  assertEquals(decideReach(termsDialog(false), REC(BOTH)).move?.node?.n, 5);
  const needsAge = page(
    toLines(termsDialog(false)).map((l: string) =>
      l.replace('"I am over 18" unticked', '"I am over 18" unticked required')
    ),
  );
  assertEquals(decideReach(needsAge, REC(BOTH)).stop, "person-question");
  assertEquals(decideReach(termsDialog(false), REC({ age_confirmed: true })).stop, "blocked-by-setting");
  assertEquals(decideReach(termsDialog(false), REC({ sign_up: true, age_confirmed: true })).stop, "blocked-by-setting");
  // a whole loop with everything on: 18+ said, the terms box ticked, Continue pressed once; the marketing box never
  let state = { tos: false, age: false };
  const snapOf = () =>
    page([
      'heading "API keys"',
      '[1] button "Create API Key"',
      'heading "Before you continue" (dialog)',
      `[5] checkbox "I agree to the Terms of Service and Privacy Policy" ${
        state.tos ? "ticked" : "unticked"
      } required (dialog "Terms")`,
      '[6] checkbox "Send me product news and offers" unticked (dialog "Terms")',
      `[7] checkbox "I am over 18" ${state.age ? "ticked" : "unticked"} (dialog "Terms")`,
      `[8] button "Continue"${state.tos && state.age ? "" : " disabled"} (dialog "Terms")`,
    ], { path: "/dashboard/api-keys" });
  let gone = false;
  const acts: string[] = [];
  const r = await runReach(
    {
      look: () =>
        Promise.resolve(
          gone
            ? page(['heading "API keys"', '[1] button "Create API Key"'], { path: "/dashboard/api-keys" })
            : snapOf(),
        ),
      act: (m) => {
        acts.push(`${m.act} ${m.node?.name}`);
        if (m.node?.n === 5) state = { ...state, tos: true };
        else if (m.node?.n === 7) state = { ...state, age: true };
        else gone = true;
        return Promise.resolve();
      },
    },
    REC({ ...BOTH, age_confirmed: true }),
    8,
  );
  assertEquals(acts.slice(0, 2).sort(), [
    "tick I agree to the Terms of Service and Privacy Policy",
    "tick I am over 18",
  ]);
  assertEquals(acts.slice(2), ["advance Continue"]);
  assertEquals(r.stop, "reached-keys-page");
});

Deno.test("recovery: an onboarding question gets one generic answer and its own Continue; then the next screen", async () => {
  const q1 = page([
    'heading "What will you use Example for?" (dialog)',
    '[1] radio "Work" unticked group=1 (dialog "Welcome")',
    '[2] radio "School" unticked group=1 (dialog "Welcome")',
    '[3] radio "Personal" unticked group=1 (dialog "Welcome")',
    '[4] checkbox "Email me tips and offers" unticked (dialog "Welcome")',
    '[5] button "Continue" disabled (dialog "Welcome")',
  ]);
  const q1done = page(
    toLines(q1).map((l: string) =>
      l.replace('"Personal" unticked', '"Personal" ticked').replace('"Continue" disabled', '"Continue"')
    ),
  );
  const keys = page(['heading "API keys"', '[1] button "Create API Key"'], { path: "/settings/api-keys" });
  let at = 0;
  const acts: string[] = [];
  const r = await runReach(
    {
      look: () => Promise.resolve([q1, q1done, keys][at]),
      act: (m) => (acts.push(`${m.act} ${m.node?.name}`), at++, Promise.resolve()),
    },
    REC(),
    8,
  );
  assertEquals(acts, ["choose Personal", "advance Continue"]);
  assertEquals(r.stop, "reached-keys-page");
});

Deno.test("recovery: a cookie banner is declined, never accepted; one that only offers accept gets no move", () => {
  const banner = (...buttons: string[]) =>
    page(['heading "API keys"', '[1] link "Add a key"', ...buttons.map((b, i) => `[${i + 5}] button "${b}" (banner)`)]);
  assertEquals(word(banner("Accept all"), REC()), "stop-no-safe-move");
  assertEquals(word(banner("Accept all", "Manage preferences"), REC()), "stop-no-safe-move");
  assertEquals(word(banner("Accept all", "Reject all"), REC()), "decline Reject all");
});

Deno.test("recovery: over every fixture: only its own acts, no navigation, no provider press; the hard limits stop by name", () => {
  for (const f of [...loadScreens("tuned"), ...loadScreens("holdout")]) {
    const d = decideReach(f.snap, { ...ALL_ON, only: RECOVER_ACTS });
    if (d.move) {
      assert(RECOVER_ACTS.includes(d.move.act), `${f.name}: ${d.move.act}`);
      if (d.move.act === "close" || d.move.act === "skip") assert(PLAIN_AWAY.test(d.move.node!.name.trim()), f.name);
      assert(!NEVER_PRESS.test(d.move.node!.name) || d.move.act === "tick", `${f.name}: ${d.move.node!.name}`);
    }
    if (["captcha", "payment", "phone", "passkey"].includes(f.kind)) assertEquals(d.stop, f.kind, f.name);
    if (["password-only", "key-shown-once", "account-picker", "emailed-wait", "wall"].includes(f.kind)) {
      assertEquals(d.move, null, f.name);
    }
  }
});

Deno.test("recovery: a press that could not be made says why in one fixed word, and nothing from the page reaches the log", async () => {
  const snap = page(['heading "Welcome" (dialog)', '[1] button "Close" (dialog "Welcome")']);
  const run = (e: Error) => runReach({ look: () => Promise.resolve(snap), act: () => Promise.reject(e) }, REC());
  const a = await run(new PressFailed("cover-has-form"));
  assertEquals([a.stop, a.why], ["press-failed", "cover-has-form"]);
  assertEquals(
    reachDetail("fallback", 1, a),
    "where=fallback step=1 moves=0 end=press-failed on=blocked-by-cover kinds=none why=cover-has-form",
  );
  // anything that is not one of the fixed words (a Playwright message with a selector in it) is just "other"
  const b = await run(new Error('locator("button >> text=Secret Name") timed out'));
  assertEquals(b.why, "other");
  assertEquals((await run(new PressFailed("Secret Name of a Control"))).why, "other");
});

Deno.test("recovery: a terms screen's own accept button is pressed with both settings on; never Accept all, never one in a banner", () => {
  const terms = (button: string, where = "") =>
    page([
      'heading "Terms of Service"',
      'text "Please review our Terms of Service and Privacy Policy."',
      `[1] button "${button}"${where}`,
    ]);
  const BOTH = { sign_up: true, accept_terms: true };
  const d = decideReach(terms("Accept and continue"), REC(BOTH));
  if (d.move) assertEquals([d.move.act, d.move.node?.name], ["accept", "Accept and continue"]);
  assertEquals(decideReach(terms("Accept and continue"), REC()).move, null);
  assertEquals(decideReach(terms("Accept all"), REC(BOTH)).move, null);
  assertEquals(decideReach(terms("Accept", " (banner)"), REC(BOTH)).move?.act ?? null, null);
});

Deno.test("greyed control: whatever the screen, the one move is a required terms box (both settings on); never marketing, never a button, never on a person's screen", () => {
  const dialog = (extra: string[] = []) =>
    page([
      `[1] heading "Create a personal access token" (dialog)`,
      `[2] textbox "Token name" (dialog)`,
      `[3] checkbox "I agree to the API Terms of Service" required (dialog)`,
      `[4] checkbox "Send me product news" (dialog)`,
      `[5] button "Create token" disabled (dialog)`,
      ...extra,
    ], { host: "app.example.test", path: "/settings/tokens" });
  const g = (o: Partial<ReachCtx["settings"]>) => ctx(o, { only: ["tick"], greyed: true });
  // without the flag the create dialog is the goal: no move (the loop never works inside it on its own)
  assertEquals(
    word(dialog(), ctx({ sign_up: true, accept_terms: true }, { only: RECOVER_ACTS })).startsWith("stop-"),
    true,
  );
  assertEquals(word(dialog(), g({ sign_up: true, accept_terms: true })), "tick I agree to the API Terms of Service");
  const off = decideReach(dialog(), g({ sign_up: true, accept_terms: false }));
  assertEquals([off.stop, off.setting, off.move], ["blocked-by-setting", "accept_terms", undefined]);
  // the box ticked: nothing more (the marketing box and the create button are never the loop's)
  const ticked = page([
    `[1] heading "Create a personal access token" (dialog)`,
    `[3] checkbox "I agree to the API Terms of Service" required ticked (dialog)`,
    `[4] checkbox "Send me product news" (dialog)`,
    `[5] button "Create token" (dialog)`,
  ], { host: "app.example.test", path: "/settings/tokens" });
  assertEquals(word(ticked, g({ sign_up: true, accept_terms: true })), "stop-no-safe-move");
  // a card form or a CAPTCHA with a greyed button is the person's
  for (const f of ["payment", "captcha"]) {
    const fx = [...loadScreens("tuned"), ...loadScreens("holdout")].find((x) => x.kind === f);
    if (!fx) continue;
    const d = decideReach(fx.snap, { ...g({ sign_up: true, accept_terms: true }), domains: undefined });
    assertEquals([d.move, d.stop], [undefined, f], fx.name);
  }
});

Deno.test("recovery: a terms dialog with Dismiss and Agree and continue (Railway, 2026-12-19) is a terms screen: the accept is pressed with both settings on, and without them nothing is pressed (Dismiss does not close it)", () => {
  const fx = fixture("railway live 2026-12-19");
  assertEquals(classifyScreen(fx.snap).kind, "terms");
  const on = decideReach(fx.snap, ctx({ sign_up: true, accept_terms: true }, { only: RECOVER_ACTS }));
  assertEquals([on.move?.act, on.move?.node?.name, on.move?.rule], ["accept", "Agree and continue", "accept-button"]);
  for (const s of [{ sign_up: true, accept_terms: false }, { sign_up: false, accept_terms: true }]) {
    const off = decideReach(fx.snap, ctx(s, { only: RECOVER_ACTS }));
    assertEquals([off.move, off.stop], [undefined, "blocked-by-setting"]);
  }
});

// ---- a recipe's target that is not there on a new account (2026-12-19): the three screens the recovery stopped on ----
const RECOVER = (o: Partial<ReachCtx["settings"]> = {}, rest: Partial<ReachCtx> = {}) =>
  ctx(o, { only: RECOVER_ACTS, ...rest });

Deno.test("reach: a first-project screen with no Skip is passed by its own blank start or a name the site filled in, only with sign_up, and nothing is typed", () => {
  const project = page([
    'heading "Let\'s create your first project"',
    '[1] textbox "e.g. Track refactoring work" empty',
    '[2] button "Continue" disabled',
    '[3] button "Start with blank project"',
    '[4] button "Back"',
  ]);
  assertEquals(classifyScreen(project).kind, "create-org");
  assertEquals(word(project, RECOVER()), "stop-blocked-by-setting");
  assertEquals(word(project, RECOVER({ sign_up: true })), "advance Start with blank project");
  const named = (state: string) =>
    page(['heading "Name your workspace"', `[1] textbox "Workspace name" ${state}`, '[2] button "Continue"']);
  assertEquals(word(named("filled"), RECOVER({ sign_up: true })), "advance Continue");
  // an empty name is the person's to type: the loop types nothing
  assertEquals(word(named("empty"), RECOVER({ sign_up: true })), "stop-create-org");
  // a settings form's Save is not a way on, and a create button is never pressed
  const save = page(['heading "Organization name"', '[1] textbox "Organization name" filled', '[2] button "Save"']);
  assertEquals(word(save, RECOVER({ sign_up: true })), "stop-create-org");
  const create = page([
    'heading "Create your workspace"',
    '[1] textbox "Workspace name" filled',
    '[2] button "Create workspace"',
  ]);
  assertEquals(word(create, RECOVER({ sign_up: true })), "stop-create-org");
});

Deno.test("reach: a terms box greyed until its agreement is scrolled: the page's scroll button, the tick, then Finish setup, all behind sign_up and accept_terms", () => {
  const box = "I have read and agree to the Platform Service Agreement and Acceptable Use Policy";
  const screen = (boxState: string, finish: string, scroll = true) =>
    page([
      'heading "Read and accept."',
      ...(scroll ? ['[1] button "SCROLL TO BOTTOM"'] : []),
      `[2] checkbox "${box}" ${boxState}`,
      '[3] link "Platform Service Agreement"',
      '[4] button "Back"',
      `[5] button "Finish setup"${finish}`,
    ]);
  const both = RECOVER({ sign_up: true, accept_terms: true });
  const locked = screen("unticked disabled", " disabled");
  assertEquals(classifyScreen(locked).rule, "terms-scroll");
  assertEquals(word(locked, both), "advance SCROLL TO BOTTOM");
  assertEquals(word(locked, RECOVER({ sign_up: true })), "stop-blocked-by-setting");
  assertEquals(word(screen("unticked", " disabled"), both), `tick ${box}`);
  assertEquals(word(screen("ticked", ""), both), "advance Finish setup");
  assertEquals(word(screen("ticked", ""), RECOVER({ accept_terms: true })), "stop-blocked-by-setting");
  // no scroll button: the agreement is the person's to scroll (nothing is pressed)
  assertEquals(decideReach(screen("unticked disabled", " disabled", false), both).move, null);
});

Deno.test("reach: a setup's last screen whose button is named after the site is a way on; a recovery goes to the keys page only when the runner says the recipe pressed nothing", () => {
  const at = { host: "app.example.test", path: "/setup" };
  const invite = page([
    'heading "Invite a teammate to try Example together"',
    '[1] textbox "Teammate’s email" empty',
    '[2] textbox "Teammate’s email" empty',
    '[3] button "Go to Example"',
  ], at);
  assertEquals(word(invite, RECOVER()), "advance Go to Example");
  // another site's name is not this site's way on
  const other = page(['heading "All set"', '[1] button "Go to Github"', '[2] link "Docs"'], at);
  assertEquals(decideReach(other, RECOVER()).move, null);
  const project = page(['heading "My first project"', '[1] button "Add task"', '[2] button "Share"'], {
    host: "app.example.test",
    path: "/0/project/list",
  });
  assertEquals(classifyScreen(project).kind, "unknown");
  assertEquals(word(project, RECOVER()), "stop-no-safe-move");
  assertEquals(word(project, RECOVER({}, { gotoKeys: true })), "goto-keys");
  // the flag opens nothing else: a provider button stays the sign-in routine's
  const signin = page(['heading "Sign in"', '[1] button "Continue with Google"']);
  assertEquals(word(signin, RECOVER({}, { gotoKeys: true, providerPress: true })), "stop-no-safe-move");
});

// ---- 1.0.43 on a first visit (2026-12-19): an offer laid over the page after sign-up, with no close control ----
Deno.test("reach: an offer over the page with no close control is turned down by its own 'stay free' button, never by the one that shows the plans", () => {
  const offer = (no: string) =>
    page([
      'heading "Welcome to Example. A one-time offer:" (dialog)',
      'text "Half off your first month, any plan"',
      '[1] link "API keys"',
      '[2] button "See plans" (dialog "Welcome to Example. A one-time offer:")',
      `[3] button "${no}" (dialog "Welcome to Example. A one-time offer:")`,
    ]);
  for (
    const no of ["Try it free first", "Continue with free plan", "Stay on free", "Hide offer for now", "Not interested"]
  ) {
    assertEquals(classifyScreen(offer(no)).kind, "blocked-by-cover", no);
    assertEquals(word(offer(no), ctx({}, { only: RECOVER_ACTS })), `close ${no}`, no);
    assertEquals(word(offer(no)), `close ${no}`, no);
  }
  // nothing that starts a plan or a trial is such a "no"
  for (const yes of ["Start free trial", "See plans", "Upgrade", "Claim offer", "Try Pro free", "Get 50% off"]) {
    assertEquals(decideReach(offer(yes), ctx({}, { only: RECOVER_ACTS })).move, null, yes);
  }
});

// ---- a survey with no safe move (Figma on a new account, 2026-12-19: one answer given, then the loop ended) ----
import { MAX_BUTTON_ANSWERS } from "../../src/playwright/reach.ts";
const REC_CTX = ctx({ sign_up: true, accept_terms: true }, { only: RECOVER_ACTS });
const WORK = [
  'heading "What kind of work do you do?"',
  '[1] button "Software development"',
  '[2] button "Design"',
  '[3] button "Marketing"',
  '[4] button "Something else"',
];

Deno.test("reach survey: a skip under other words no longer ends a recovery: the question gets its generic answer", () => {
  const snap = page([
    'heading "How did you hear about us?"',
    '[1] radio "A friend"',
    '[2] radio "Google"',
    '[3] radio "Other"',
    '[4] button "I\'ll do this later"',
    '[5] button "Continue" disabled',
  ], { host: "app.example.test", path: "/onboarding" });
  assertEquals(classifyScreen(snap).kind, "survey");
  // the whole table (engine_loop on) skips by any skip word, as before
  assertEquals(word(snap, ALL_ON), "skip I'll do this later");
  // a recovery skips only by a plain word; it used to end here with no-safe-move
  assertEquals(word(snap, REC_CTX), "choose Other");
  // a plain skip is still taken first
  const plain = page([
    'heading "How did you hear about us?"',
    '[1] radio "A friend"',
    '[2] radio "Other"',
    '[3] button "Skip"',
  ], { host: "app.example.test", path: "/onboarding" });
  assertEquals(word(plain, REC_CTX), "skip Skip");
});

Deno.test("reach survey: a second question drawn under the first gets one more answer, from the buttons not yet chosen; bounded", async () => {
  const at = { host: "app.example.test", path: "/welcome" };
  const first = page(WORK, at);
  assertEquals(classifyScreen(first).kind, "survey");
  // after the first answer the screen grew a second question, the first answer still showing, and no Continue
  const second = page([
    ...WORK,
    'heading "How will you use Example?"',
    '[5] button "For work"',
    '[6] button "For personal use"',
    '[7] button "For school"',
  ], at);
  const third = page([...WORK.slice(0, 1), '[1] button "Continue"'], at);
  const keys = page(['heading "API keys"', '[1] button "Create API key"'], {
    host: "app.example.test",
    path: "/settings/api-keys",
  });
  const screens = [first, second, third, keys];
  let at_ = 0;
  const pressed: string[] = [];
  const r = await runReach({
    look: () => Promise.resolve(screens[Math.min(at_, screens.length - 1)]),
    act: (m) => (pressed.push(`${m.act} ${m.node?.name ?? ""} (${m.rule})`), at_++, Promise.resolve()),
  }, REC_CTX);
  assertEquals(pressed, [
    "choose Software development (answer-other)",
    "choose For personal use (answer-more)",
    "advance Continue (way-on)",
  ]);
  assertEquals(r.stop, "reached-keys-page");
  // bounded: a screen that keeps growing buttons gets MAX_BUTTON_ANSWERS answers and no more
  let n = 0;
  const grow = () =>
    page([
      'heading "What do you want to do first?"',
      ...Array.from({ length: 4 + n }, (_, i) => `[${i + 1}] button "Option ${String.fromCharCode(65 + i)}"`),
    ], at);
  const r2 = await runReach({ look: () => Promise.resolve(grow()), act: () => (n++, Promise.resolve()) }, REC_CTX);
  assertEquals(r2.moves.length, MAX_BUTTON_ANSWERS);
  assertEquals([r2.stop, r2.why], ["no-safe-move", "no-way-on"]);
});

Deno.test("reach survey: the further answer is never a never-pressed word or a person's, and a person's question still stops", () => {
  const at = { host: "app.example.test", path: "/welcome" };
  const memo = { chosen: ["Software development"], gotos: 0, ticked: 0 };
  const money = page([
    ...WORK,
    '[5] button "Upgrade to Pro"',
    '[6] button "Start free trial"',
    '[7] button "Invite teammates"',
    '[8] button "Create API key"',
  ], at);
  const d = decideReach(money, REC_CTX, memo);
  assert(!d.move || !NEVER_PRESS.test(d.move.node?.name ?? ""), JSON.stringify(d.move));
  for (const s of [money]) {
    const m = decideReach(s, REC_CTX, {
      chosen: ["Software development", "Design", "Marketing", "Something else"],
      gotos: 0,
    });
    assertEquals([m.stop, m.why], ["no-safe-move", "no-way-on"]);
  }
  // real personal data: the person's (a phone, a birthday), whatever else is on the screen
  const phone = page([
    'heading "Tell us about you"',
    '[1] textbox "Phone number" empty',
    '[2] radio "Work"',
    '[3] radio "Personal"',
    '[4] button "Continue"',
  ], at);
  assert(["phone", "person-question"].includes(classifyScreen(phone).kind), classifyScreen(phone).kind);
  assertEquals(decideReach(phone, REC_CTX).move, null);
  const birth = page([
    'heading "When is your birthday?"',
    '[1] combobox "Month" empty',
    '[2] combobox "Day" empty',
    '[3] combobox "Year" empty',
    '[4] button "Continue"',
  ], at);
  assertEquals(classifyScreen(birth).kind, "person-question");
  assertEquals(decideReach(birth, REC_CTX).stop, "person-question");
  assertEquals(decideReach(birth, ALL_ON).stop, "person-question");
});

Deno.test("reach survey: a stop with no safe move says what was missing, in fixed words", () => {
  const at = { host: "app.example.test", path: "/onboarding" };
  const open = page([
    'heading "What is your role?"',
    '[1] combobox "Role" expanded empty',
  ], at);
  if (classifyScreen(open).kind === "survey") {
    const d = decideReach(open, REC_CTX);
    assertEquals([d.stop, d.why], ["no-safe-move", "box-open"]);
  }
  const r = { stop: "no-safe-move" as const, kind: "survey" as const, moves: [], conf: 0.75, why: "no-way-on" };
  assertEquals(
    reachDetail("fallback", 0, r),
    "where=fallback step=0 moves=0 end=no-safe-move on=survey kinds=none why=no-way-on",
  );
});

import { questionBlock } from "../../tools/pw_get.ts";
Deno.test("reach survey: a run that ends on a question screen says so at once, and it is safe to run again", () => {
  assertEquals(questionBlock(["where=fallback step=0 moves=1 end=no-safe-move on=survey kinds=survey"]), "survey");
  assertEquals(
    questionBlock(["where=fallback step=0 moves=0 end=no-safe-move on=survey kinds=none why=no-way-on"]),
    "survey",
  );
  assertEquals(
    questionBlock(["where=fallback step=0 moves=0 end=person-question on=person-question kinds=none"]),
    "person-question",
  );
  // the keys page, a page the loop does not know, no loop at all: not this
  assertEquals(questionBlock(["where=fallback step=1 moves=0 end=reached-keys-page on=keys-page kinds=none"]), null);
  assertEquals(questionBlock(["where=fallback step=0 moves=0 end=no-safe-move on=unknown kinds=none"]), null);
  assertEquals(questionBlock(undefined), null);
  // only the last time the loop ran counts
  assertEquals(
    questionBlock([
      "where=start step=0 moves=1 end=no-safe-move on=survey kinds=survey",
      "where=fallback step=0 moves=2 end=reached-keys-page on=keys-page kinds=survey",
    ]),
    null,
  );
  const e = errorFor("signin-stopped", "survey", 0, false);
  assertEquals(e.errorInfo, { kind: "needs-login", step: null, action: "survey" });
  assert(/sign-up questions/.test(e.error) && /run the same command again/.test(e.error), e.error);
  const p = errorFor("signin-stopped", "person-question", 0, false);
  assertEquals(p.errorInfo.action, "person-question");
  assert(/your own details/.test(p.error), p.error);
});
