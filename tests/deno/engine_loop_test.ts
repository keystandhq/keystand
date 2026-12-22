// The look -> classify -> act -> verify loop (src/playwright/loop.ts): pure decisions on a PageSnapshot, tested offline.
// The first classifier's tests, and the shadow report that sets it beside the new one (screen.ts, reach.ts).
import { assert, assertEquals } from "./_assert.ts";
import {
  agreeWord,
  classify,
  decide,
  decideOn,
  FORBIDDEN,
  type LoopCtx,
  type Move,
  nameFromEmail,
  type PageSnapshot,
  runLoop,
  SCREEN_KINDS,
  type ScreenKind,
  shadowDetail,
  type ShadowLine,
  shadowLine,
  shadowOf,
  shadowSummary,
  type SnapControl,
  summaryDetail,
  toLegacy,
} from "../../src/playwright/loop.ts";
import { nameOf } from "../../src/playwright/name_of.ts";
import { fromAria, fromDom, parseLines } from "../../src/playwright/snapshot.ts";

const c = (role: SnapControl["role"], name: string, o: Partial<SnapControl> = {}): SnapControl => ({
  role,
  name,
  zone: "page",
  ...o,
});
const snap = (controls: SnapControl[], o: Partial<PageSnapshot> = {}): PageSnapshot => ({
  host: "app.example.com",
  path: "/",
  headings: [],
  controls,
  captchaFrame: false,
  ...o,
});
const ctx = (o: Partial<LoopCtx["settings"]> = {}, rest: Partial<LoopCtx> = {}): LoopCtx => ({
  settings: { sign_in: true, sign_up: false, accept_terms: false, email_codes: true, magic_links: false, ...o },
  email: "jane.doe@example.org",
  ...rest,
});
const kindOf = (s: PageSnapshot) => classify(s);

Deno.test("loop: the fixed kinds are the ~15 the design names", () => {
  assertEquals(SCREEN_KINDS.length, 15);
});

Deno.test("loop: terminal screens stop with a fixed kind and make no move", () => {
  const cases: Array<[PageSnapshot, ScreenKind, string]> = [
    [snap([c("button", "Submit")], { captchaFrame: true }), "captcha", "captcha"],
    [snap([c("checkbox", "I'm not a robot")]), "captcha", "captcha"],
    [
      snap([c("textbox", "Email", { type: "email" }), c("textbox", "Password", { type: "password" })]),
      "password-form",
      "password",
    ],
    [snap([c("textbox", "Mobile phone", { type: "tel" })]), "human-step", "human-step"],
    [snap([c("button", "Use a passkey")]), "human-step", "human-step"],
    [snap([], { path: "/waitlist", headings: ["Join the waitlist"] }), "wall", "wall"],
    [snap([c("textbox", "Work email", { type: "email" })]), "wall", "wall"],
    [snap([c("textbox", "Job title", { empty: true }), c("button", "Continue")]), "person-question", "person-question"],
    [snap([c("textbox", "Company", { empty: true })]), "person-question", "person-question"],
    [snap([c("textbox", "Date of birth", { empty: true })]), "person-question", "person-question"],
  ];
  for (const [s, kind, stop] of cases) {
    assertEquals(kindOf(s), kind);
    const d = decide(s, ctx({ sign_up: true, accept_terms: true }));
    assertEquals([d.kind, d.move, d.stop], [kind, null, stop]);
  }
});

Deno.test("loop: a cookie banner is declined or closed, never accepted", () => {
  const s = snap([
    c("button", "Accept all", { zone: "banner" }),
    c("button", "Reject all", { zone: "banner" }),
    c("button", "Sign in"),
  ]);
  assertEquals(kindOf(s), "cookie-banner");
  assertEquals(decide(s, ctx()).move, { act: "press", target: "Reject all" });
  // only an accept button: nothing is pressed
  const only = snap([c("button", "Accept all", { zone: "banner" }), c("button", "Got it", { zone: "banner" })]);
  assertEquals([decide(only, ctx()).move, decide(only, ctx()).stop], [null, "no-safe-move"]);
  // "Accept necessary only" is an accept word: not pressed either
  const odd = snap([c("button", "Accept necessary only", { zone: "banner" })]);
  assertEquals(decide(odd, ctx()).move, null);
  assertEquals(decide(snap([c("button", "×", { zone: "banner" })]), ctx()).move, { act: "press", target: "×" });
});

Deno.test("loop: sign-in screens: one provider is pressed only as settings allow; several methods are the human's", () => {
  const one = snap([c("button", "Continue with Google")], { path: "/login" });
  assertEquals(kindOf(one), "provider-button");
  assertEquals(decide(one, ctx()).move, { act: "press", target: "Continue with Google" });
  assertEquals(decide(one, ctx({ sign_in: false })).setting, "sign_in");
  const up = snap([c("button", "Sign up with GitHub")], { path: "/signup" });
  assertEquals(decide(up, ctx()).stop, "blocked-by-setting");
  assertEquals(decide(up, ctx()).setting, "sign_up");
  assertEquals(decide(up, ctx({ sign_up: true })).move, { act: "press", target: "Sign up with GitHub" });
  const many = snap([c("button", "Continue with Google"), c("button", "Continue with GitHub")]);
  assertEquals(kindOf(many), "sign-in-chooser");
  assertEquals([decide(many, ctx()).move, decide(many, ctx()).stop], [null, "ambiguous-chooser"]);
  const mixed = snap([c("button", "Continue with Google"), c("textbox", "Email", { type: "email" })]);
  assertEquals(decide(mixed, ctx()).stop, "ambiguous-chooser");
  const mail = snap([c("textbox", "Email address", { type: "email" }), c("button", "Continue")]);
  assertEquals(decide(mail, ctx()).stop, "email-entry");
});

Deno.test("loop: icon-only buttons are named by name_of.ts's nameOf (the stub is gone): alt, svg title, href, class", () => {
  // deno-lint-ignore no-explicit-any
  const el = (attrs: Record<string, string>, inner: Record<string, any> = {}, text = "") => ({
    innerText: text,
    getAttribute: (a: string) => attrs[a] ?? null,
    querySelector: (s: string) => inner[s] ?? null,
  });
  const img = { getAttribute: (a: string) => a === "alt" ? "Google" : null };
  assertEquals(nameOf(el({}, { "img[alt]": img })), "Google");
  assertEquals(nameOf(el({}, { "svg title": { textContent: "GitHub" } })), "GitHub");
  assertEquals(
    nameOf(el({ href: "https://accounts.google.com/o/oauth2/v2/auth" })),
    "accounts google o oauth2 v2 auth",
  );
  assertEquals(nameOf(el({ class: "btn btn-google" })), "btn btn google");
  assertEquals(nameOf(el({ "aria-label": "x" }, {}, "  Sign   in ")), "Sign in");
  // the same names reach the snapshot from either source: a link that holds only a picture, a link with only an address
  const aria = fromAria(
    [{ role: "link", url: "/auth/google", children: [{ role: "img", name: "Google" }] }, {
      role: "link",
      url: "/auth/github",
    }],
    { host: "app.example.test", path: "/login" },
  );
  assertEquals(aria.nodes.map((n) => n.name), ["Google", "auth github"]);
});

Deno.test("loop: emailed codes and links are gated by email_codes and magic_links", () => {
  const code = snap([c("textbox", "Verification code", { autocomplete: "one-time-code" })]);
  assertEquals(kindOf(code), "emailed-code");
  assertEquals(decide(code, ctx({ email_codes: true })).stop, "emailed-code");
  assertEquals(decide(code, ctx({ email_codes: false })).stop, "blocked-by-setting");
  assertEquals(decide(code, ctx({ email_codes: false })).setting, "email_codes");
  const link = snap([], { headings: ["Check your email: we sent a sign-in link"] });
  assertEquals(kindOf(link), "emailed-code");
  assertEquals(decide(link, ctx({ magic_links: false })).setting, "magic_links");
  assertEquals(decide(link, ctx({ magic_links: true })).stop, "emailed-code");
});

Deno.test("loop: terms: only a required terms/privacy box, only with sign_up and accept_terms; marketing, age, robot never", () => {
  const s = snap([
    c("checkbox", "Send me product news and offers"),
    c("checkbox", "I am 18 or older"),
    c("checkbox", "I agree to the Terms of Service and Privacy Policy", { required: true }),
    c("button", "Continue"),
  ]);
  assertEquals(kindOf(s), "terms-box");
  assertEquals(decide(s, ctx()).setting, "sign_up");
  assertEquals(decide(s, ctx({ sign_up: true })).setting, "accept_terms");
  assertEquals(decide(s, ctx({ sign_up: true, accept_terms: true })).move, {
    act: "check",
    target: "I agree to the Terms of Service and Privacy Policy",
  });
  const marketing = snap([
    c("checkbox", "Send me marketing emails and the privacy newsletter"),
    c("button", "Continue"),
  ]);
  assert(kindOf(marketing) !== "terms-box");
  const ticked = snap([c("checkbox", "I agree to the Terms", { checked: true }), c("button", "Continue")]);
  assert(kindOf(ticked) !== "terms-box");
});

Deno.test("loop: first-run: name from the email, neutral answers, referral falls to the first option, never a person's details", () => {
  assertEquals(nameFromEmail("jane.doe+x1@example.org"), { first: "Jane", last: "Doe" });
  assertEquals(nameFromEmail("bob99@example.org"), { first: "Bob", last: "Test" });
  assertEquals(nameFromEmail(undefined), { first: "Test", last: "Test" });
  const name = snap([
    c("textbox", "First name", { empty: true }),
    c("textbox", "Last name", { empty: true }),
    c("button", "Continue"),
  ]);
  assertEquals(kindOf(name), "first-run");
  assertEquals(decide(name, ctx()).move, { act: "fill", target: "First name", value: "Jane" });
  const filled = snap([c("textbox", "First name"), c("textbox", "Last name"), c("button", "Continue")]);
  assertEquals(decide(filled, ctx()).move, { act: "press", target: "Continue" });
  const survey = snap([
    c("radio", "Marketing"),
    c("radio", "Not sure yet"),
    c("radio", "Sales"),
    c("button", "Continue"),
  ]);
  assertEquals(decide(survey, ctx()).move, { act: "choose", target: "Not sure yet" });
  const referral = snap(
    [c("radio", "A friend"), c("radio", "Podcast"), c("radio", "Other"), c("button", "Continue")],
    { headings: ["How did you hear about us?"] },
  );
  assertEquals(decide(referral, ctx()).move, { act: "choose", target: "Other" });
  const referral2 = snap([c("radio", "A friend"), c("radio", "Podcast")], { headings: ["How did you hear about us?"] });
  assertEquals(decide(referral2, ctx()).move, { act: "choose", target: "A friend" });
  const nobody = snap([c("radio", "Marketing"), c("radio", "Sales")]);
  assertEquals([decide(nobody, ctx()).move, decide(nobody, ctx()).stop], [null, "no-safe-move"]);
});

Deno.test("loop: welcome screens: skip first, then continue; never plans, cards, invites or keys", () => {
  const w = snap([c("button", "Skip for now"), c("button", "Continue")]);
  assertEquals(kindOf(w), "welcome");
  assertEquals(decide(w, ctx()).move, { act: "press", target: "Skip for now" });
  const cont = snap([c("button", "Get started")]);
  assertEquals(decide(cont, ctx()).move, { act: "press", target: "Get started" });
  assertEquals(kindOf(snap([c("button", "Upgrade plan"), c("button", "Add payment card")])), "other");
});

Deno.test("loop: a keys page and a create dialog are reached, not pressed", () => {
  const keys = snap([c("button", "Create API key")], { headings: ["API keys"], path: "/settings/keys" });
  assertEquals(kindOf(keys), "keys-page");
  assertEquals(decide(keys, ctx()).stop, "reached-keys-page");
  const dlg = snap([c("textbox", "Name", { zone: "dialog" }), c("button", "Create key", { zone: "dialog" })]);
  assertEquals(kindOf(dlg), "create-dialog");
  const d = decide(dlg, ctx());
  assertEquals([d.move, d.stop], [null, "reached-create-dialog"]);
});

Deno.test("loop: no move ever presses a create/mint/delete control", () => {
  for (
    const name of [
      "Create key",
      "Generate token",
      "Delete",
      "Revoke",
      "Regenerate secret",
      "Upgrade",
      "Invite teammate",
    ]
  ) {
    assert(FORBIDDEN.test(name), name);
    // even if it were the only 'skip-like' button, a name matching FORBIDDEN is never a move
    const s = snap([c("button", name)]);
    const d = decide(s, ctx({ sign_up: true, accept_terms: true }));
    assert(!d.move || !FORBIDDEN.test(d.move.target), `${name}: ${JSON.stringify(d)}`);
  }
});

Deno.test("loop: off the recipe's domains nothing is done (a provider's page is not driven)", () => {
  const s = snap([c("button", "Continue")], { host: "accounts.google.com" });
  assertEquals(decideOn(s, ctx({}, { domains: ["example.com"] })).stop, "off-domain");
  assertEquals(
    decideOn(snap([c("button", "Skip")], { host: "app.example.com" }), ctx({}, { domains: ["example.com"] })).move,
    {
      act: "press",
      target: "Skip",
    },
  );
});

Deno.test("loop: the screen must change after a move; a no-op, a repeat or too many moves stop it", async () => {
  // a fake page: cookie banner -> welcome -> arrives at the keys page
  const pages: PageSnapshot[] = [
    snap([c("button", "Reject all", { zone: "banner" }), c("button", "Skip")]),
    snap([c("button", "Skip")]),
    snap([c("button", "Create API key")], { headings: ["API keys"], path: "/keys" }),
  ];
  let at = 0;
  const log: Move[] = [];
  const r = await runLoop({
    look: () => Promise.resolve(pages[at]),
    act: (m) => (log.push(m), at++, Promise.resolve()),
  }, ctx());
  assertEquals([r.stop, r.kind, r.moves.length], ["reached-keys-page", "keys-page", 2]);
  assertEquals(log.map((m) => m.target), ["Reject all", "Skip"]);
  // a press that changes nothing
  const stuck = snap([c("button", "Skip")]);
  const r2 = await runLoop({ look: () => Promise.resolve(stuck), act: () => Promise.resolve() }, ctx());
  assertEquals([r2.stop, r2.moves.length], ["no-change", 1]);
  // a human's screen at the start: no act at all
  let acted = 0;
  const r3 = await runLoop({
    look: () => Promise.resolve(snap([c("textbox", "Password", { type: "password" })])),
    act: () => (acted++, Promise.resolve()),
  }, ctx());
  assertEquals([r3.stop, acted], ["password", 0]);
  // endless different screens: the move limit
  let n = 0;
  const r4 = await runLoop(
    {
      look: () =>
        Promise.resolve(
          snap([c("button", `Skip ${n}`.replace(/\d/g, "")), c("button", "Continue"), c("radio", "x" + n)]),
        ),
      act: () => (n++, Promise.resolve()),
    },
    ctx(),
    3,
  );
  assert(["loop-limit", "no-change", "no-safe-move"].includes(r4.stop), r4.stop);
});

Deno.test("shadow: one line of fixed words and counts; no control name, address or text in it", () => {
  const s = snap([c("button", "Reject all", { zone: "banner" }), c("button", "Secret Project Alpha")], {
    path: "/acct/12345",
  });
  const l = shadowOf(s, ctx(), 3, "click", 12);
  assertEquals([l.screen, l.move, l.step, l.recipe, l.controls], ["cookie-banner", "press", 3, "click", 2]);
  const text = JSON.stringify(l) + shadowDetail(l);
  for (const leak of ["Reject", "Secret", "Alpha", "12345", "example.com"]) assert(!text.includes(leak), leak);
  assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(shadowDetail(l)), shadowDetail(l));
  const off = shadowOf(snap([], { host: "accounts.google.com" }), ctx({}, { domains: ["example.com"] }), 0, "goto");
  assertEquals(off.screen, "off-domain");
});

Deno.test("loop: toLegacy carries names, kinds and flags from a snapshot, and never a value", () => {
  const snapshot = toLegacy(fromDom({
    host: "h.example.com",
    path: "/p",
    captcha: false,
    cover: false,
    fields: [],
    banner: [],
    headings: [{ text: "Hi", in: "page" }],
    texts: [],
    rows: [],
    truncated: false,
    nodes: [
      { role: "link", name: "github login oauth", type: "", autocomplete: "", in: "page" },
      { role: "textbox", name: "Email", type: "email", autocomplete: "email", in: "page", required: true, empty: true },
      { role: "textbox", name: "Code", type: "text", autocomplete: "one-time-code", in: "dialog", empty: true },
      { role: "switch", name: "Dark mode", type: "", autocomplete: "", in: "page", ticked: true },
      { role: "button", name: "Reject all", type: "", autocomplete: "", in: "banner" },
    ],
  }));
  assertEquals(snapshot.controls.map((x) => [x.role, x.name, x.zone]), [
    ["link", "github login oauth", "page"],
    ["textbox", "Email", "page"],
    ["textbox", "Code", "dialog"],
    ["checkbox", "Dark mode", "page"],
    ["button", "Reject all", "banner"],
  ]);
  assertEquals([snapshot.controls[1].type, snapshot.controls[2].autocomplete], ["email", "one-time-code"]);
  assertEquals(snapshot.headings, ["Hi"]);
  assert(!JSON.stringify(snapshot).includes("value"));
});

// ---------- the shadow report: what the loop WOULD do, beside what the recipe did ----------
const sctx = { settings: { sign_in: true }, domains: ["example.test"], keysPage: "https://app.example.test/keys" };

Deno.test("shadow report: a line carries both classifiers, the would-be move, the source and (after the step) what the recipe did", () => {
  const banner = parseLines([
    'heading "API keys"',
    '[1] button "Create API key"',
    '[2] button "Reject all" (banner)',
    '[3] button "Secret Project Alpha"',
  ], { path: "/acct/12345" });
  const { line, d } = shadowLine(banner, sctx, 3, "click", 12);
  assertEquals(
    [
      line.step,
      line.recipe,
      line.screen,
      line.move,
      line.kind,
      line.conf,
      line.would,
      line.src,
      line.controls,
      line.ms,
    ],
    [3, "click", "cookie-banner", "press", "cookie-banner", 90, "decline", "lines", 3, 12],
  );
  assertEquals(d.move?.node?.name, "Reject all"); // in memory only, for the comparison
  line.did = "ok";
  line.agree = agreeWord(line, "ok", false);
  const text = JSON.stringify(line) + shadowDetail(line);
  for (const leak of ["Reject", "Secret", "Alpha", "12345", "example.test", "Create"]) {
    assert(!text.includes(leak), leak);
  }
  assertEquals(
    shadowDetail(line),
    "step=3 recipe=click screen=cookie-banner move=press n=3 kind=cookie-banner conf=90 would=decline src=lines did=ok agree=loop-extra",
  );
  assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(shadowDetail(line)));
  // off the recipe's domains: nothing is judged
  const off = shadowLine(parseLines(['[1] button "Continue"'], { host: "accounts.google.com" }), sctx, 0, "goto").line;
  assertEquals([off.kind, off.would, agreeWord(off, "ok", false)], ["off-domain", "stop-off-domain", "no-look"]);
});

Deno.test("shadow report: agreement is a fixed word per case, and a run's lines are counted", () => {
  const l = (kind: ShadowLine["kind"], would: string): ShadowLine => ({
    step: 0,
    recipe: "click",
    screen: "other",
    move: "none",
    controls: 1,
    ms: 1,
    kind,
    conf: 90,
    would,
    src: "aria",
  });
  const cases: Array<[ShadowLine, "ok" | "skip" | "fail", boolean, string]> = [
    [l("keys-page", "stop-reached-keys-page"), "ok", false, "both-goal"],
    [l("create-key-dialog", "stop-reached-create-dialog"), "ok", false, "both-goal"],
    [l("key-shown-once", "stop-key-shown"), "ok", false, "both-goal"],
    [l("welcome", "skip"), "ok", true, "same-target"],
    [l("welcome", "skip"), "ok", false, "loop-extra"],
    [l("survey", "choose"), "skip", false, "loop-extra"],
    [l("captcha", "stop-captcha"), "ok", false, "loop-false-stop"],
    [l("unknown", "stop-no-safe-move"), "ok", false, "loop-blind"],
    [l("unknown", "stop-no-safe-move"), "skip", false, "both-idle"],
    [l("survey", "choose"), "fail", false, "loop-would-help"],
    [l("blocked-by-cover", "close"), "fail", false, "loop-would-help"],
    [l("payment", "stop-payment"), "fail", false, "both-stop"],
    [l("unknown", "stop-no-safe-move"), "fail", false, "both-stuck"],
    [l("keys-page", "stop-reached-keys-page"), "fail", false, "loop-missed"],
    [l("unread", "stop-none"), "ok", false, "no-look"],
  ];
  const lines: ShadowLine[] = [];
  for (const [line, did, same, want] of cases) {
    assertEquals(agreeWord(line, did, same), want, `${line.kind} ${line.would} ${did}`);
    lines.push({ ...line, did, agree: agreeWord(line, did, same) });
  }
  assertEquals(shadowSummary(lines), { steps: 15, agree: 7, disagree: 4, help: 2, blind: 1, falsestop: 1, nolook: 1 });
  assertEquals(summaryDetail(lines), "steps=15 agree=7 disagree=4 help=2 blind=1 falsestop=1 nolook=1");
  assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(summaryDetail(lines)));
  // a line nobody judged (the run stopped before its step ran) is not counted
  assertEquals(shadowSummary([l("welcome", "skip")]).steps, 0);
});
