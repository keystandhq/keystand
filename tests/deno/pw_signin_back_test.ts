// A provider press that came back to the very sign-in screen it was made on is not a sign-in (Anchor Browser and Blaxel,
// 2026-12-19: the routine said "signed in" there, the recipe found the sign-in page again, and Google was gone through twice).
import {
  offersProvider,
  pressAddress,
  signInControls,
  type SigninFns,
  type SigninPolicy,
  signInSSO,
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
function stand(o: { url: string; controls: () => { name: string; link: boolean }[]; answers: unknown[] }) {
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
