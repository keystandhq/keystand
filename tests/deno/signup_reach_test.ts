// The reach loop as a sign-up's finisher (src/playwright/signup_reach.ts) and the rules it leans on, on the screens a
// fresh profile met on real sites on 2026-12-18 (tests/fixtures/screens, "live 2026-12-18"). Pure: listed screens and a
// fake page; the browser side is tests/deno/pw_signup_finish_test.ts.
import { assert, assertEquals } from "./_assert.ts";
import { loadScreens } from "./_screens.ts";
import { parseLines, type Snap } from "../../src/playwright/snapshot.ts";
import { classifyScreen } from "../../src/playwright/screen.ts";
import { decideReach, type ReachCtx, type ReachIO, type ReachMove } from "../../src/playwright/reach.ts";
import { finishSignUp, SOFT_STOP } from "../../src/playwright/signup_reach.ts";
import { loginPath } from "../../src/playwright/run.ts";
import { nextMove } from "../../src/playwright/welcome.ts";

const live = (start: string) => loadScreens("tuned").find((f) => f.name.startsWith(start))!;
const ctx = (o: ReachCtx["settings"]): ReachCtx => ({
  settings: o,
  domains: ["example.test"],
  keysPage: "https://app.example.test/settings/api",
});
const ALL = { sign_in: true, sign_up: true, accept_terms: true };

/** A fake page: a list of screens; `on` says which screen a move leads to. Records every move made. */
function fake(screens: Snap[], on: (m: ReachMove, at: number) => number) {
  let at = 0;
  const made: string[] = [];
  const io: ReachIO = {
    look: () => Promise.resolve(screens[at] ?? null),
    act: (m) => {
      made.push(`${m.act}:${m.node?.name ?? ""}`);
      at = on(m, at);
      return Promise.resolve();
    },
  };
  return { io, made };
}

Deno.test("sign-up finish: the stops it takes over are the routine's soft ones, never a person's", () => {
  for (const r of ["no-route", "sso-no-effect", "signup-form", "too-many-steps", "no-submit", "terms-not-signup"]) {
    assert(SOFT_STOP.test(r), r);
  }
  for (
    const r of [
      "captcha",
      "passkey",
      "phone",
      "payment",
      "password-empty",
      "password-signup",
      "off-domain",
      "policy",
      "consent-not-basic",
      "authenticator",
      "age-statement",
      "needs-gesture",
      "page-error",
      "",
    ]
  ) assert(!SOFT_STOP.test(r), r);
});

Deno.test("sign-up finish: one terms box over a disabled Continue is ticked, then Continue pressed once, said as the terms step", async () => {
  const a = live("roboflow live 2026-12-18: confirm your account info").snap;
  const b = live("roboflow live 2026-12-18: the same page once").snap;
  const keys = parseLines([`heading "API Keys"`, `[1] button "Generate New Key"`], {
    host: "app.example.test",
    path: "/settings/api",
  });
  const p = fake([a, b, keys], (_m, at) => at + 1);
  const r = await finishSignUp(p.io, ctx(ALL));
  assertEquals(p.made, [
    "tick:I agree to the Terms of Service, Credit Terms and Privacy Policy",
    "advance:Continue",
  ]);
  assertEquals(r.moved, true);
  assertEquals(r.steps, ["site -> terms/clicked", "reach -> ended reached-keys-page"]);
  assertEquals(r.human, undefined);
});

Deno.test("sign-up finish: without accept_terms, or without sign_up, the terms page is not touched", async () => {
  for (const s of [{ ...ALL, accept_terms: false }, { ...ALL, sign_up: false }, {}]) {
    for (
      const name of [
        "roboflow live 2026-12-18: confirm your account info",
        "roboflow live 2026-12-18: the same page once",
        "soniox live 2026-12-18",
      ]
    ) {
      const p = fake([live(name).snap], (_m, at) => at + 1);
      const r = await finishSignUp(p.io, ctx(s));
      assertEquals(p.made, [], `${name} ${JSON.stringify(s)}`);
      assertEquals([r.moved, r.stop], [false, "blocked-by-setting"], name);
    }
  }
});

Deno.test("sign-up finish: a clickwrap 'Complete sign up' is pressed once with both settings, and never Cancel", async () => {
  const snap = live("soniox live 2026-12-18").snap;
  assertEquals(classifyScreen(snap).rule, "signup-submit");
  const d = decideReach(snap, ctx(ALL));
  assertEquals([d.move?.act, d.move?.rule, d.move?.node?.name], ["advance", "signup-submit", "Complete sign up"]);
  const onboarding = parseLines([`heading "Welcome"`, `[1] button "Skip"`], {
    host: "console.example.test",
    path: "/onboarding/",
  });
  const done = parseLines([`heading "API keys"`, `[1] button "Create API key"`], {
    host: "console.example.test",
    path: "/api/keys/",
  });
  const p = fake([snap, onboarding, done], (_m, at) => at + 1);
  const r = await finishSignUp(p.io, ctx(ALL));
  assertEquals(p.made, ["advance:Complete sign up", "skip:Skip"]);
  assertEquals(r.steps[0], "site -> terms/clicked");
  // the ticked-terms rule presses only a way on, with exactly one on the page
  const two = parseLines([
    `[1] checkbox "I agree to the Terms of Service" ticked`,
    `[2] button "Continue"`,
    `[3] button "Next"`,
  ], { host: "app.example.test", path: "/login" });
  assertEquals(decideReach(two, ctx(ALL)).stop, "no-safe-move");
  const acceptAll = parseLines([
    `[1] checkbox "I agree to the Terms of Service" ticked`,
    `[2] button "Accept all"`,
    `[3] button "Cancel"`,
  ], { host: "app.example.test", path: "/login" });
  assertEquals(decideReach(acceptAll, ctx(ALL)).move?.node, undefined); // no control is pressed
});

Deno.test("sign-up finish: a CAPTCHA beside the provider links is a person's, a region choice gets no answer, a provider page is never pressed", async () => {
  const captcha = live("recraft live 2026-12-18").snap;
  assertEquals(classifyScreen(captcha).kind, "captcha");
  const c = fake([captcha], (_m, at) => at);
  const rc = await finishSignUp(c.io, { ...ctx(ALL), domains: ["example.test"] });
  assertEquals([c.made, rc.moved, rc.human], [[], false, "captcha"]);

  const region = live("gladia live 2026-12-18").snap;
  const d = decideReach(region, ctx(ALL));
  // neither "Europe" nor "United States" is ever chosen: the only move is the recipe's own keys page
  assertEquals([d.move?.act, d.move?.node], ["goto-keys", undefined]);

  const chooser = live("hunter live 2026-12-18").snap;
  assertEquals(classifyScreen(chooser).kind, "sign-in-chooser");
  const h = fake([chooser], (_m, at) => at);
  const rh = await finishSignUp(h.io, { ...ctx(ALL), providerPress: true } as ReachCtx);
  assertEquals([h.made, rh.stop], [[], "sign-in"]);
});

Deno.test("signed in is never said on a sign-in or sign-up address, whatever the recipe's login patterns list", () => {
  const plan = { keysPage: "https://hunter.example/api-keys", startUrl: "https://hunter.example/api-keys" };
  for (
    const u of [
      "/users/sign_in",
      "/users/sign_up",
      "/sign-in",
      "/signup",
      "/login",
      "/log_in",
      "/register",
      "/auth/login/",
      "/Users/Sign_Up?x=1",
    ]
  ) {
    assert(loginPath(`https://hunter.example${u}`, plan), u);
  }
  for (
    const u of [
      "/api-keys",
      "/dashboard",
      "/designing",
      "/blog/how-to-login-faster",
      "/loginhistory",
      "/settings/signing-keys",
      "/",
    ]
  ) {
    assert(!loginPath(`https://hunter.example${u}`, plan), u);
  }
  // the recipe's own keys page is never a login page, even on an odd address
  assert(
    !loginPath("https://x.example/login", { keysPage: "https://x.example/login", startUrl: "https://x.example/login" }),
  );
  assert(!loginPath("not a url", plan));
});

Deno.test("welcome answers: 'I'll add this later' is a skip (Soniox's onboarding)", () => {
  assertEquals(nextMove({ options: [], buttons: ["Add payment method", "I'll add this later"] }), {
    kind: "skip",
    text: "I'll add this later",
  });
  assertEquals(nextMove({ options: [], buttons: ["I’ll do this later"] })?.kind, "skip");
});
