// A provider press that came back to the very sign-in screen it was made on is not a sign-in (Anchor Browser and Blaxel,
// 2026-12-19: the routine said "signed in" there, the recipe found the sign-in page again, and Google was gone through twice).
import {
  offersProvider,
  phoneStepPage,
  pressAddress,
  signInControls,
  type SigninFns,
  type SigninPolicy,
  signInSSO,
  SSO_BUTTON_NAME,
} from "../../tools/pw_signin.ts";
import { setupAfterSignIn } from "../../tools/pw_get.ts";
import { assertEquals } from "./_assert.ts";

const G = ["google", "github", "microsoft"];
const c = (name: string, link = false) => ({ name, link });

Deno.test("offersProvider: a control named for signing in with a provider, by any common wording", () => {
  assertEquals(offersProvider([c("Continue with Google", true)], G), true);
  assertEquals(offersProvider([c("Log in using GitHub")], G), true);
  assertEquals(offersProvider([c("Sign in via Microsoft")], G), true);
  assertEquals(offersProvider([c("Google sign in")], G), true);
  assertEquals(offersProvider([c("Google")], G), true); // a button named only for the provider
});

Deno.test("offersProvider: a signed-in page's own controls are not a sign-in offer", () => {
  assertEquals(offersProvider([c("GitHub", true)], G), false); // a link to the site's code
  assertEquals(offersProvider([c("Connect GitHub")], G), false);
  assertEquals(offersProvider([c("Create key"), c("Docs", true)], G), false);
  assertEquals(offersProvider([c("Continue with Google")], ["github"]), false); // not a provider this run may use
  assertEquals(offersProvider([c(`Continue with Google ${"x".repeat(60)}`)], G), false); // a sentence, not a control
  assertEquals(offersProvider(null, G), false);
  assertEquals(offersProvider([c("Continue with Google")], []), false);
});

Deno.test("pressAddress: origin and path, no query, fragment or trailing slash", () => {
  assertEquals(pressAddress("https://app.demo.test/login?next=/keys#x"), "https://app.demo.test/login");
  assertEquals(pressAddress("https://app.demo.test/"), "https://app.demo.test");
  assertEquals(pressAddress("not a url"), "");
});

Deno.test("setupAfterSignIn: a new account's setup the recipe reads as signed out goes to the welcome answers", () => {
  const made = ["site -> sso/clicked", "provider:google -> chooser/clicked", "provider:google -> consent/clicked"];
  // Anthropic: consent, then the setup screen sits at an address the recipe lists as a login pattern
  assertEquals(
    setupAfterSignIn("needs-login", [...made, "signed in at platform.demo.test/", "site -> terms/clicked"]),
    true,
  );
  assertEquals(setupAfterSignIn("needs-login", ["signed in at demo.test/onboarding"]), true);
  assertEquals(setupAfterSignIn("needs-login", ["welcome: skip"]), true);
  // an existing account that signed in: still a sign-in problem, not a setup
  assertEquals(
    setupAfterSignIn("needs-login", [
      "site -> sso/clicked",
      "provider:google -> chooser/clicked",
      "signed in at demo.test/",
    ]),
    false,
  );
  assertEquals(setupAfterSignIn("needs-login", null), false);
  assertEquals(setupAfterSignIn("error", made), false);
});

// A stand-in page: the routine's own look (signInPage) answers from `answers`; the controls look from `controls`.
function stand(
  o: { url: string; controls: () => { name: string; link: boolean }[]; answers: unknown[]; phone?: () => boolean },
) {
  let i = 0;
  const loc: Record<string, unknown> = {};
  for (const k of ["or", "filter", "first", "nth"]) loc[k] = () => loc;
  loc.count = () => Promise.resolve(0);
  loc.isVisible = () => Promise.resolve(false);
  loc.click = () => Promise.resolve();
  const page = {
    url: () => o.url,
    waitForTimeout: () => Promise.resolve(),
    isClosed: () => false,
    close: () => Promise.resolve(),
    context: () => ({ pages: () => [page] }),
    getByRole: () => loc,
    locator: () => loc,
    evaluate: (f: unknown) => {
      if (f === signInControls) return Promise.resolve(o.controls());
      if (f === phoneStepPage) return Promise.resolve(o.phone?.() ?? false);
      if (typeof f === "string" && f.includes("signInPageStandIn")) {
        const r = o.answers[Math.min(i, o.answers.length - 1)];
        i++;
        return Promise.resolve(r);
      }
      return Promise.resolve(null);
    },
  };
  return page;
}
const fns = {
  signInWhere: (u: string) => new URL(u).hostname === "accounts.google.com" ? "provider" : "site",
  signInProvider: () => "google",
  signInPasskeyPage: () => false,
  signInPage: function signInPageStandIn() {
    return null;
  },
} as unknown as SigninFns;
const policy: SigninPolicy = {
  sign_in: true,
  sign_up: true,
  accept_terms: true,
  email_codes: false,
  magic_links: false,
  consent: "basic_only",
};
const plan = {
  domains: ["demo.test"],
  keysPage: "https://demo.test/keys",
  startUrl: "https://demo.test/keys",
  loginPatterns: [],
};
const pressed = { route: "sso", outcome: "clicked" };
const noEffect = { route: "sso", outcome: "stopped", reason: "sso-no-effect" };

Deno.test("sign-in: back on the address of our press with Google still offered is no effect, never 'signed in'", async () => {
  const page = stand({
    url: "https://demo.test/",
    controls: () => [c("Continue with Google", true)],
    answers: [pressed, noEffect],
  });
  // deno-lint-ignore no-explicit-any
  const r = await signInSSO(page as any, plan, fns, { profile: "a@example.com", policy });
  assertEquals([r.ok, r.reason], [false, "sso-no-effect"], JSON.stringify(r));
  assertEquals(r.steps.some((x) => x.startsWith("signed in at")), false);
  assertEquals(r.steps.filter((x) => x === "site -> sso/clicked").length, 1); // the button is pressed once
});

Deno.test("sign-in: the same address once the sign-in offer is gone is signed in", async () => {
  let n = 0;
  const page = stand({
    url: "https://demo.test/",
    controls: () => (n++ < 2 ? [c("Continue with Google", true)] : [c("Create key"), c("GitHub", true)]),
    answers: [pressed, noEffect],
  });
  // deno-lint-ignore no-explicit-any
  const r = await signInSSO(page as any, plan, fns, { profile: "a@example.com", policy });
  assertEquals(r.ok, true, JSON.stringify(r));
  assertEquals(r.steps.at(-1), "signed in at demo.test/");
});

Deno.test("sign-in: a phone number asked for after the provider (WorkOS Radar) stops as 'phone' at once, never 'signed in'", async () => {
  let n = 0;
  const page = stand({
    url: "https://demo.test/radar-challenge/send",
    controls: () => [c("Continue"), c("Use a different method")],
    answers: [pressed],
    phone: () => n++ > 0, // drawn a moment after the landing
  });
  // deno-lint-ignore no-explicit-any
  const r = await signInSSO(page as any, plan, fns, { profile: "a@example.com", policy });
  assertEquals([r.ok, r.route, r.reason], [false, "sso", "phone"], JSON.stringify(r));
  assertEquals(r.steps.some((x) => x.startsWith("signed in at")), false);
  assertEquals(r.steps.at(-1), "site -> sso/stopped (phone)");
  assertEquals(r.steps.filter((x) => x === "site -> sso/clicked").length, 1); // Google is gone through once
});

Deno.test("sign-in: the keys page itself is signed in, whatever words it has", async () => {
  const page = stand({
    url: "https://demo.test/keys",
    controls: () => [c("Create key")],
    answers: [pressed],
    phone: () => true,
  });
  // deno-lint-ignore no-explicit-any
  const r = await signInSSO(page as any, plan, fns, { profile: "a@example.com", policy });
  assertEquals(r.ok, true, JSON.stringify(r));
});

// phoneStepPage on a stand-in DOM: only what it reads (location, title, shown headings and phone-like inputs)
function withDom<T>(
  d: { path: string; title?: string; heads?: string[]; inputs?: { maxLength: number }[] },
  f: () => T,
): T {
  const g = globalThis as Record<string, unknown>;
  const keep = { location: g.location, document: g.document };
  const el = (x: Record<string, unknown>) => ({ getClientRects: () => [1], ...x });
  g.location = { pathname: d.path };
  g.document = {
    title: d.title ?? "",
    querySelectorAll: (sel: string) =>
      sel.startsWith("input") ? (d.inputs ?? []).map((i) => el(i)) : (d.heads ?? []).map((t) => el({ innerText: t })),
  };
  try {
    return f();
  } finally {
    g.location = keep.location;
    g.document = keep.document;
  }
}

Deno.test("phoneStepPage: a phone number or an SMS code to give, by address, words or a phone field", () => {
  // Anchor Browser (WorkOS Radar): the title says it
  assertEquals(withDom({ path: "/radar-challenge/send", title: "Enter your phone number" }, phoneStepPage), true);
  // Blaxel: the address says it
  assertEquals(withDom({ path: "/sms-challenge", title: "Blaxel" }, phoneStepPage), true);
  assertEquals(withDom({ path: "/verify", heads: ["Verify your phone"] }, phoneStepPage), true);
  assertEquals(
    withDom({ path: "/verify", heads: ["Mobile number"], inputs: [{ maxLength: -1 }] }, phoneStepPage),
    true,
  );
});

Deno.test("phoneStepPage: an emailed code's boxes, a keys page, a plain sign-in are not a phone step", () => {
  const six = Array.from({ length: 6 }, () => ({ maxLength: 1 }));
  assertEquals(withDom({ path: "/verify", heads: ["Check your email"], inputs: six }, phoneStepPage), false);
  assertEquals(withDom({ path: "/settings/api-keys", heads: ["API keys"] }, phoneStepPage), false);
  assertEquals(withDom({ path: "/login", title: "Sign in", heads: ["Sign in"] }, phoneStepPage), false);
  // a profile page's phone field the page does not ask about
  assertEquals(withDom({ path: "/dashboard", heads: ["Welcome"], inputs: [{ maxLength: -1 }] }, phoneStepPage), false);
});

// Prefect, 2026-12-20: "Sign in with Google, last used". The badge before or after, by any separator, is still the button.
Deno.test("SSO_BUTTON_NAME: a provider button with a remembered-provider badge before or after its words", () => {
  for (
    const n of [
      "Sign in with Google",
      "Sign in with Google, last used",
      "Sign in with Google (Last used)",
      "Sign in with Google - last used",
      "Sign in with Google last used",
      "Continue with GitHub Recent",
      "Last used Continue with Google",
      "Last used: Continue with Google",
      "Recently used, Sign in with Microsoft",
      "Google Sign in with Google",
    ]
  ) assertEquals(SSO_BUTTON_NAME.test(n), true, n);
  for (const n of ["Last used", "Delete Google, last used", "Sign in with Google Drive", "Sign in with Googlerecent"]) {
    assertEquals(SSO_BUTTON_NAME.test(n), false, n);
  }
});

Deno.test("FINISH_PATH: the step that finishes a provider's new account is a sign-up page (Neuralwatt's /auth/oauth/finish)", async () => {
  const { FINISH_PATH } = await import("../../tools/pw_signin.ts");
  for (
    const p of ["/auth/oauth/finish", "/oauth/finish", "/auth/finish-signup", "/signup/finish", "/finish-registration"]
  ) {
    assertEquals(FINISH_PATH.test(p), true, p);
  }
  for (const p of ["/auth/complete/google-oauth2/", "/finished", "/keys", "/login", "/docs/finish-line"]) {
    assertEquals(FINISH_PATH.test(p), false, p);
  }
});

Deno.test("pressedProvider: this run's own provider press, in the page or as a real click", async () => {
  const { pressedProvider } = await import("../../tools/pw_get.ts");
  assertEquals(pressedProvider(["site -> sso/clicked"]), true);
  assertEquals(pressedProvider(["site -> sso/native-click (sign-up page)"]), true);
  assertEquals(pressedProvider(["site -> none/stopped (no-route)", "signed in at a.test/keys"]), false);
});

// notte, 2026-12-22: console.notte.cc/signin's buttons read "Use Google", "Use GitHub" (no "with"); sign-in stopped
// no-route. "Use <provider>" is a provider button in every matcher; "Use Google Drive" and the like are not.
Deno.test('"Use Google": a provider sign-in button in the extension routine, the Playwright matchers and offersProvider', async () => {
  // Tolgee, 2026-12-28 (1.1.9): "GOOGLE LOGIN", the provider's name first, then the verb
  const yes = [
    "Use Google",
    "use google",
    "Use Google account",
    "Continue with Google",
    "Sign in with Google",
    "GOOGLE LOGIN",
    "Google sign in",
  ];
  const no = [
    "Use Google Drive",
    "Use Google to deploy",
    "Used Google",
    "Use",
    "Reuse Google",
    "LOGIN",
    "SSO LOGIN",
  ];
  // the in-page label rules only (offersProvider is a looser "the page offers it" signal and never presses)
  const noLabel = [...no, "Google login help"];
  // the in-page label rule, each copy as written (extension/signin.js twice, tools/pw_signin.ts's bare-control finder)
  const sources = [
    ...((await Deno.readTextFile(new URL("../../extension/signin.js", import.meta.url))).match(
      /new RegExp\(`(\^\(+continue[^`]*)`/g,
    ) ?? []),
    ...((await Deno.readTextFile(new URL("../../tools/pw_signin.ts", import.meta.url))).match(
      /`(\^\(+continue[^`]*)`/g,
    ) ?? []),
  ].map((m) => m.replace(/^new RegExp\(/, "").slice(1, -1));
  assertEquals(sources.length, 3, "two copies in signin.js, one in pw_signin.ts");
  for (const src of sources) {
    const re = new RegExp(src.replaceAll("${name}", "google"), "i");
    for (const n of yes) assertEquals(re.test(n), true, `${n}: ${src}`);
    for (const n of noLabel) assertEquals(re.test(n), false, `${n}: ${src}`);
  }
  for (const n of yes) assertEquals(offersProvider([c(n)], G), true, n);
  for (const n of no) assertEquals(offersProvider([c(n)], G), false, n);
  assertEquals(offersProvider([c("Use Google")], ["github"]), false, "not a provider this run may use");
  for (const n of ["Use Google", "Use GitHub, last used", "Last used Use Microsoft"]) {
    assertEquals(SSO_BUTTON_NAME.test(n), true, n);
  }
  for (const n of ["Use Google Drive", "Use", "Use Gmail"]) assertEquals(SSO_BUTTON_NAME.test(n), false, n);
});

Deno.test("sign-in: a provider popup that closes while it is read hands back to the site's tab, never 'page-error'", async () => {
  // Fish Audio, 2026-12-28: Google's consent, then the GSI popup closed itself while the routine read it
  let pressedOnce = false;
  let popupClosed = false;
  const pages: unknown[] = [];
  const site = stand({
    url: "https://demo.test/",
    controls: () => (pressedOnce ? [c("Create key")] : [c("Continue with Google", true)]),
    answers: [pressed, { route: "none", outcome: "idle" }],
  });
  const popup = {
    url: () => "https://accounts.google.com/gsi/transform",
    waitForTimeout: () => popupClosed ? Promise.reject(new Error("closed")) : Promise.resolve(),
    isClosed: () => popupClosed,
    close: () => Promise.resolve(),
    context: () => ({ pages: () => pages }),
    evaluate: () => {
      popupClosed = true; // gone mid-read
      return Promise.reject(new Error("Target page, context or browser has been closed"));
    },
  };
  const siteEval = site.evaluate;
  site.evaluate = (f: unknown) => {
    const r = siteEval(f);
    if (typeof f === "string" && f.includes("signInPageStandIn") && !pressedOnce) {
      pressedOnce = true;
      pages.push(popup); // the press opened the popup
    }
    return r;
  };
  pages.push(site);
  // deno-lint-ignore no-explicit-any
  site.context = (() => ({ pages: () => pages })) as any;
  // deno-lint-ignore no-explicit-any
  const r = await signInSSO(site as any, plan, fns, { profile: "a@example.com", policy });
  assertEquals(r.reason === "page-error", false, JSON.stringify(r));
  assertEquals(r.steps.includes("provider popup closed"), true, JSON.stringify(r));
  assertEquals(r.ok, true, JSON.stringify(r));
  assertEquals(r.steps.filter((x) => x === "site -> sso/clicked").length, 1); // Google is pressed once
});
