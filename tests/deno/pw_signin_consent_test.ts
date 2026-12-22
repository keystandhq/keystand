// After the consent press, the provider's page is on its way out for a few seconds and shows no accept button.
import { type SigninFns, type SigninPolicy, signInSSO } from "../../tools/pw_signin.ts";
import { assertEquals } from "./_assert.ts";

function run(looks: { url: string; r: unknown }[]) {
  let i = 0, at = looks[0].url;
  const page = {
    url: () => at,
    waitForTimeout: () => Promise.resolve(),
    isClosed: () => false,
    close: () => Promise.resolve(),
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

const waiting = { route: "none", outcome: "waiting" };

Deno.test("sign-in: looks at a page that hasn't changed don't use up the step budget", async () => {
  const r = await run([
    ...Array(50).fill({ url: G, r: waiting }),
    { url: G, r: { route: "consent", outcome: "clicked" } },
    { url: G, r: waiting },
    { url: "https://demo.test/keys", r: waiting },
  ]);
  assertEquals(r.ok, true, JSON.stringify(r));
});

Deno.test("sign-in: a page that never changes still ends as too-many-steps", async () => {
  const r = await run([{ url: G, r: waiting }]);
  assertEquals([r.ok, r.reason], [false, "too-many-steps"]);
  assertEquals(r.steps.length, 90);
});
