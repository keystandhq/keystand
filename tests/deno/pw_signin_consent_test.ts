// After the consent press, the provider's page is on its way out for a few seconds and shows no accept button.
import { type SigninFns, type SigninPolicy, signInSSO } from "../../tools/pw_signin.ts";
import { assertEquals } from "./_assert.ts";

function run(looks: { url: string; r: unknown }[], pressed: string[] = []) {
  let i = 0, at = looks[0].url;
  const page = {
    url: () => at,
    waitForTimeout: () => Promise.resolve(),
    isClosed: () => false,
    close: () => Promise.resolve(),
    locator: (css: string) => ({
      first: () => ({
        click: () => {
          pressed.push(css);
          return Promise.resolve();
        },
      }),
    }),
    getByRole: () => ({
      count: () => Promise.resolve(0),
      or: () => ({ count: () => Promise.resolve(0) }),
      first: () => ({ isVisible: () => Promise.resolve(false) }),
    }),
    context: () => ({ pages: () => [page] }),
    evaluate: () => {
      const r = looks[i].r;
      i = Math.min(i + 1, looks.length - 1);
      at = looks[i].url;
      return Promise.resolve(r);
    },
  };
  const fns = {
    signInWhere: (u: string) => new URL(u).hostname === "accounts.google.com" ? "provider" : "site",
    signInProvider: () => "google",
    signInPasskeyPage: () => false,
    signInPage: () => null,
    signInGmailRows: () => null,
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
    loginPatterns: ["/login"],
  };
  // deno-lint-ignore no-explicit-any
  return signInSSO(page as any, plan, fns, { profile: "a@example.com", policy });
}

const G = "https://accounts.google.com/consent";
const gone = { route: "consent", outcome: "stopped", reason: "no-accept-button" };

Deno.test("sign-in: a consent page without its button after our press is waited out", async () => {
  const r = await run([
    { url: G, r: { route: "consent", outcome: "clicked" } },
    { url: G, r: gone },
    { url: G, r: gone },
    { url: G, r: { route: "none", outcome: "waiting" } },
    { url: "https://demo.test/keys", r: { route: "none", outcome: "waiting" } },
  ]);
  assertEquals(r.ok, true, JSON.stringify(r));
});

Deno.test("sign-in: a consent page with no accept button before any press is still a stop", async () => {
  const r = await run([{ url: G, r: gone }]);
  assertEquals([r.ok, r.reason], [false, "no-accept-button"]);
});

Deno.test("sign-in: sent back to the login page well after the provider press, the site's sign-up link is followed once", async () => {
  const L = "https://demo.test/login";
  const stuck = { url: L, r: { route: "sso", outcome: "stopped", reason: "sso-no-effect" } };
  const pressed: string[] = [];
  await run([
    { url: L, r: { route: "sso", outcome: "clicked" } },
    { url: G, r: { route: "consent", outcome: "clicked" } },
    ...Array(40).fill(stuck),
  ], pressed);
  assertEquals(pressed.filter((x) => /signup/.test(x)).length, 1);
  const early: string[] = [];
  await run([
    { url: L, r: { route: "sso", outcome: "clicked" } },
    ...Array(4).fill(stuck),
    { url: "https://demo.test/keys", r: { route: "none", outcome: "waiting" } },
  ], early);
  assertEquals(early, []);
});
