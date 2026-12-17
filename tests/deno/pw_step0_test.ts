// "step 0: click target not found" on pages that are not the keys page (seen on new accounts, 2026-12-17): a login page
// reached by a late client-side redirect (Weaviate), a sign-up that lands on the site's setup page (Logfire), and a setup
// page only a person can finish (Fireworks' phone). Browser tests on stand-in pages (KEYSTAND_PW_CORE).
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { DENY_POLICY, loadSigninFns, type SigninPolicy, signInSSO } from "../../tools/pw_signin.ts";
import { setupBlock } from "../../tools/pw_get.ts";
import { errorFor } from "../../tools/pw_job.ts";
import { lateLogin, type PwPage, runPlan, setupPath } from "../../src/playwright/run.ts";
import type { PwPlan, PwStep } from "../../src/playwright/plan.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const ALLOW: SigninPolicy = { ...DENY_POLICY, sign_in: true, sign_up: true, accept_terms: true };

// deno-lint-ignore no-explicit-any
async function withPages(pages: Record<string, string>, fn: (page: any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const ctx = (s.page as any).context();
    // deno-lint-ignore no-explicit-any
    await ctx.route("**/*", (r: any) => {
      const u = new URL(r.request().url());
      const body = pages[u.origin + u.pathname];
      return body === undefined ? r.abort() : r.fulfill({ status: 200, contentType: "text/html", body });
    });
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const text = (t: string): PwStep => ({ op: "click", locs: [{ kind: "text", text: t }] });
const doorPlan = (steps: PwStep[]): PwPlan => ({
  site: "demo",
  domains: ["demo.test"],
  startUrl: "https://demo.test/",
  keysPage: "https://demo.test/",
  loginPatterns: ["/signin", "accounts.google.com"],
  permsAllowed: [],
  perms: [],
  steps,
  unsupported: [],
});
const LOGIN = `<!doctype html><p>Consolidated billing is available via cloud marketplaces</p>
  <a href="#gcp" onclick="window.pressed=(window.pressed||0)+1">GCP</a>`;

Deno.test("step 0: a login pattern under a front-door keys page is a login page; nothing else is", () => {
  const p = doorPlan([]);
  assert(lateLogin("https://demo.test/signin?next=%2F", p));
  assert(lateLogin("https://demo.test/signin/sso", p));
  assert(!lateLogin("https://demo.test/", p));
  assert(!lateLogin("https://demo.test/signing-keys", p));
  assert(!lateLogin("https://other.test/signin", p));
  assert(!lateLogin("https://demo.test/signin", { ...p, keysPage: "https://demo.test/settings/keys" }));
});

Deno.test("step 0: setup addresses, and addresses that only look like them", () => {
  for (const path of ["/onboarding", "/organizations/new", "/create-org", "/app/welcome", "/workspaces/create"]) {
    assert(setupPath("https://demo.test" + path), path);
  }
  for (
    const path of ["/", "/keys", "/organizations/acme/keys", "/onboarding-docs", "/settings/api-keys", "/keys/new"]
  ) {
    assert(!setupPath("https://demo.test" + path), path);
  }
});

pwTest({
  name: "step 0 (a): a client-side redirect to the login page after the first look is signed out, not a missing button",
  ignore: !HAVE,
  async fn() {
    const home = `<!doctype html><p>Loading the console, one moment please</p>
      <script>setTimeout(() => location.replace("/signin?next=%2F"), 3500)</script>`;
    await withPages({ "https://demo.test/": home, "https://demo.test/signin": LOGIN }, async (page) => {
      const r = await runPlan(page as PwPage, doorPlan([text("Open")]), { mode: "canary", stepTimeoutMs: 6000 });
      assertEquals(r.status, "needs-login", JSON.stringify(r));
      assertEquals(new URL(page.url()).pathname, "/signin");
      assertEquals(await page.evaluate(() => (window as unknown as { pressed?: number }).pressed ?? 0), 0);
    });
  },
});

pwTest({
  name: "step 0 (a): once a step has pressed something, landing on the login page is not answered with a retry",
  ignore: !HAVE,
  async fn() {
    const home = `<!doctype html><p>A console with a button that leads away from here</p>
      <button onclick="location='/signin'">Open</button>`;
    await withPages({ "https://demo.test/": home, "https://demo.test/signin": LOGIN }, async (page) => {
      const r = await runPlan(page as PwPage, doorPlan([text("Open"), text("New key")]), {
        mode: "canary",
        stepTimeoutMs: 2500,
      });
      assertEquals(r.status, "error", JSON.stringify(r));
    });
  },
});

pwTest({
  name: "step 0 (a): at or after the create click a login page is never signed out and retried",
  ignore: !HAVE,
  async fn() {
    const home = `<!doctype html><p>A console with a button that makes a key and then leaves</p>
      <button onclick="location='/signin'">Create</button>`;
    let asked = 0;
    await withPages({ "https://demo.test/": home, "https://demo.test/signin": LOGIN }, async (page) => {
      const steps: PwStep[] = [
        { op: "mint", locs: [{ kind: "text", text: "Create" }] },
        { op: "readKey", prefix: "zz_", locs: [], from: "dom" },
      ];
      const r = await runPlan(page as PwPage, doorPlan(steps), {
        mode: "mint",
        stepTimeoutMs: 2000,
        approveMint: () => Promise.resolve(++asked > 0),
      });
      assertEquals(r.status, "error", JSON.stringify(r));
      assertEquals(r.untouched, undefined);
      assertEquals(asked, 1);
    });
  },
});

const G = "https://accounts.google.com";
const signupPages = (setup: string, keys: string): Record<string, string> => ({
  "https://demo.test/login": `<!doctype html><h1>Sign in</h1>
    <button onclick="location='${G}/v3/signin/accountchooser'">Continue with Google</button>`,
  [`${G}/v3/signin/accountchooser`]:
    `<!doctype html><h1>Choose an account</h1><ul><li><div role=link tabindex=0 data-identifier="me@example.org"
     onclick="location='${G}/signin/oauth/consent'">Someone me@example.org</div></li></ul>`,
  [`${G}/signin/oauth/consent`]: `<!doctype html><h1>Sign in to Demo</h1>
    <p>To continue, Google will share your name, email address, language preference, and profile picture with Demo.</p>
    <button onclick="location='https://demo.test/organizations/new'">Continue</button>`,
  "https://demo.test/organizations/new": setup,
  "https://demo.test/keys": keys,
});
const ssoPlan = {
  domains: ["demo.test"],
  startUrl: "https://demo.test/keys",
  keysPage: "https://demo.test/keys",
  loginPatterns: ["/login"],
};
const BACK = `<!doctype html><script>location.replace("/organizations/new")</script>`;

pwTest({
  name: "step 0 (b): a sign-up that lands on a prefilled Create organization page presses it once and reaches the keys",
  ignore: !HAVE,
  async fn() {
    const setup =
      `<!doctype html><h1>Set up Demo</h1><p>Organization: me. First project: starter. Free plan, $0, no credit card required.</p>
      <form onsubmit="event.preventDefault(); location='/keys'"><button type=button>Edit</button>
      <button type=submit>Create organization</button></form>`;
    await withPages(signupPages(setup, `<!doctype html><h1>API Keys</h1>`), async (page) => {
      await page.goto("https://demo.test/login");
      const r = await signInSSO(page, ssoPlan, await loadSigninFns(`${ROOT}/extension`), {
        profile: "me@example.org",
        providers: ["google"],
        policy: ALLOW,
      });
      assert(r.ok, JSON.stringify(r));
      assert(!r.steps.some((x) => x.includes("organizations/new")), JSON.stringify(r));
      assertEquals(r.steps.at(-1), "signed in at demo.test/keys");
    });
  },
});

for (
  const [what, body] of [
    [
      "a question about the person",
      `<label>Your role <select required><option></option><option>CEO</option></select></label>
      <button type=submit>Create organization</button>`,
    ],
    [
      "a phone number",
      `<label>Phone number <input type=tel required></label><button type=submit>Create organization</button>`,
    ],
    ["a paid plan", `<p>Team plan, $20 per month</p><button type=submit>Create organization</button>`],
  ] as const
) {
  pwTest({
    name: `step 0 (b): a setup page with ${what} is not pressed and is not "signed in"`,
    ignore: !HAVE,
    async fn() {
      const setup = `<!doctype html><h1>Set up Demo</h1>
        <form onsubmit="event.preventDefault(); document.title='sent'">${body}</form>`;
      await withPages(signupPages(setup, BACK), async (page) => {
        await page.goto("https://demo.test/login");
        const r = await signInSSO(page, ssoPlan, await loadSigninFns(`${ROOT}/extension`), {
          profile: "me@example.org",
          providers: ["google"],
          policy: ALLOW,
        });
        assert(!r.steps.some((x) => x.startsWith("signed in at")), JSON.stringify(r));
        assert(await page.title() !== "sent", JSON.stringify(r));
      });
    },
  });
}

pwTest({
  name: "step 0 (c): a phone screen is reported as phone, a setup page as onboarding, an ordinary page as neither",
  ignore: !HAVE,
  async fn() {
    await withPages({
      "https://demo.test/onboarding":
        `<!doctype html><h2>Create Account</h2><label>Phone number <input></label><button>Send code</button>`,
      "https://demo.test/organizations/new": `<!doctype html><h1>Set up Demo</h1><button>Create organization</button>`,
      "https://demo.test/keys":
        `<!doctype html><h1>API keys</h1><input placeholder="Search"><button>New token</button>`,
    }, async (page) => {
      await page.goto("https://demo.test/onboarding");
      assertEquals(await setupBlock(page, ["demo.test"]), "phone");
      await page.goto("https://demo.test/organizations/new");
      assertEquals(await setupBlock(page, ["demo.test"]), "onboarding");
      await page.goto("https://demo.test/keys");
      assertEquals(await setupBlock(page, ["demo.test"]), null);
    });
  },
});

Deno.test("step 0 (c): phone and onboarding reach the person as needs-login with their own words, never step-failed", () => {
  for (const d of ["phone", "onboarding"]) {
    const e = errorFor("signin-stopped", d, 0, false);
    assertEquals(e.errorInfo.kind, "needs-login");
    assertEquals(e.errorInfo.action, d);
    assert(e.error.includes(`(${d})`));
  }
});

pwTest({
  name: "step 0: a login page with nothing on it for six seconds is waited for, and its late Google button is pressed",
  ignore: !HAVE,
  async fn() {
    const pages = signupPages("", `<!doctype html><h1>API Keys</h1>`);
    pages[`${G}/signin/oauth/consent`] = pages[`${G}/signin/oauth/consent`].replace("/organizations/new", "/keys");
    pages["https://demo.test/login"] = `<!doctype html><div id=w></div><script>setTimeout(() => {
      document.getElementById("w").innerHTML = '<button onclick="location=\\'${G}/v3/signin/accountchooser\\'">Continue with Google</button>'; }, 6000);</script>`;
    await withPages(pages, async (page) => {
      await page.goto("https://demo.test/login");
      const r = await signInSSO(page, ssoPlan, await loadSigninFns(`${ROOT}/extension`), {
        profile: "me@example.org",
        providers: ["google"],
        policy: ALLOW,
      });
      assert(r.ok, JSON.stringify(r));
      assertEquals(r.steps.at(-1), "signed in at demo.test/keys");
    });
  },
});

// Zilliz (Auth0 Lock): the provider button is an <a> with no href, drawn after the password form.
for (
  const [name, button, pressed] of [
    [
      "an <a> with no href that takes only a real click is pressed",
      `<a id=g type=button>Continue with Google</a>`,
      true,
    ],
    [
      "an <a href> with the same words is not given the real click",
      `<a id=g href="#docs">Continue with Google</a>`,
      false,
    ],
    [
      "an <a> with no href that only mentions Google is not pressed",
      `<a id=g>How to continue with Google Cloud</a>`,
      false,
    ],
  ] as const
) {
  pwTest({
    name: `sign-in: under a password form, ${name}`,
    ignore: !HAVE,
    async fn() {
      const pages = signupPages("", `<!doctype html><h1>API Keys</h1>`);
      pages[`${G}/signin/oauth/consent`] = pages[`${G}/signin/oauth/consent`].replace("/organizations/new", "/keys");
      pages["https://demo.test/login"] = `<!doctype html><h1>Log in</h1>
        <form onsubmit="return false"><input type=email name=email><input type=password><button>Log In</button></form>
        <div id=w></div><script>setTimeout(() => {
          document.getElementById("w").innerHTML = ${JSON.stringify(button)};
          document.getElementById("g").addEventListener("click", (e) => {
            if (e.isTrusted) location = "${G}/v3/signin/accountchooser"; else e.preventDefault(); }); }, 2500);</script>`;
      await withPages(pages, async (page) => {
        await page.goto("https://demo.test/login");
        const r = await signInSSO(page, ssoPlan, await loadSigninFns(`${ROOT}/extension`), {
          profile: "me@example.org",
          providers: ["google"],
          policy: ALLOW,
        });
        assertEquals(r.ok, pressed, JSON.stringify(r));
        assertEquals(new URL(page.url()).hostname === "demo.test", true);
        if (pressed) assertEquals(r.steps.at(-1), "signed in at demo.test/keys");
      });
    },
  });
}
