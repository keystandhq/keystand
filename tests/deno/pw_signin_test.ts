// Live: Google sign-in through Playwright on stand-in pages (needs Chrome and KEYSTAND_PW_CORE; skipped otherwise). The pages
// mimic the three steps: the site's button, Google's account chooser, Google's consent screen.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import {
  acceptTermsGate,
  ageGateSteps,
  cleanPolicy,
  DENY_POLICY,
  loadSigninFns,
  type SigninPolicy,
  signInSSO,
} from "../../tools/pw_signin.ts";
import { accountOf } from "../../tools/pw_signin.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const plan = {
  domains: ["demo.test"],
  startUrl: "https://demo.test/keys",
  keysPage: "https://demo.test/keys",
  loginPatterns: ["/login"],
};
const SITE_LOGIN = `<!doctype html><title>Sign in</title><h1>Sign in</h1>
  <button id=g onclick="location='https://accounts.google.com/v3/signin/accountchooser'">Continue with Google</button>`;
const chooser = (email: string) =>
  `<!doctype html><title>Choose an account</title><h1>Choose an account</h1><ul><li><div role=link tabindex=0 data-identifier="${email}"
   onclick="location='https://accounts.google.com/signin/oauth/consent'">Someone ${email}</div></li></ul>`;
const consent = (lines: string) =>
  `<!doctype html><title>Sign in to Demo</title><h1>Sign in to Demo</h1><p>${lines}</p>
   <button onclick="location='https://demo.test/keys'">Continue</button>`;
// what a user's settings allow; a run without one is refused (DENY_POLICY), never given a looser default
const ALLOW: SigninPolicy = { ...DENY_POLICY, sign_in: true, sign_up: true, accept_terms: true };
const KEYS = `<!doctype html><title>Keys</title><h1>API Keys</h1>`;

// deno-lint-ignore no-explicit-any
async function withSite(
  pages: { chooser: string; consent: string; login?: string },
  fn: (page: any, fns: any) => Promise<void>,
) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const ctx = (s.page as any).context();
    const html = (b: string) => (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: b });
    await ctx.route("https://demo.test/login", html(pages.login ?? SITE_LOGIN));
    await ctx.route("https://demo.test/keys", html(KEYS));
    await ctx.route("https://accounts.google.com/v3/signin/accountchooser", html(pages.chooser));
    await ctx.route("https://accounts.google.com/signin/oauth/consent", html(pages.consent));
    await s.page.goto("https://demo.test/login");
    await fn(s.page, await loadSigninFns(`${ROOT}/extension`));
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "playwright sign-in: the site's Google button, the profile's own account, basic consent, back on the site",
  ignore: !HAVE,
  async fn() {
    await withSite({
      chooser: chooser("me@example.org"),
      consent: consent(
        "To continue, Google will share your name, email address, language preference, and profile picture with Demo.",
      ),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: broad consent stops it; a chooser without the profile's account stops it",
  ignore: !HAVE,
  async fn() {
    await withSite({
      chooser: chooser("me@example.org"),
      consent: consent("Demo wants to see, edit, create, and delete all of your Google Drive files."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", policy: ALLOW });
      assertEquals(r.ok, false);
      assert(/consent/.test(r.reason ?? ""), JSON.stringify(r));
      assertEquals(new URL(page.url()).pathname !== "/keys", true);
    });
    await withSite({ chooser: chooser("someone-else@example.org"), consent: consent("x") }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", policy: ALLOW });
      assertEquals(r.ok, false);
      assert(/chooser/.test(r.reason ?? ""), JSON.stringify(r));
    });
  },
});

Deno.test("cleanPolicy: anything that is not an explicit true is off, a missing or broken policy is the strictest", () => {
  assertEquals(cleanPolicy(undefined), DENY_POLICY);
  assertEquals(cleanPolicy("yes"), DENY_POLICY);
  assertEquals(cleanPolicy({ sign_in: "true", sign_up: 1, consent: "everything" }), DENY_POLICY);
  assertEquals(
    cleanPolicy({ sign_in: true, sign_up: false, accept_terms: true, mint_approval: "trusted", extra: 1 }),
    { ...DENY_POLICY, sign_in: true, accept_terms: true },
  );
  assertEquals(cleanPolicy({ consent: "any" }).consent, "any");
});

pwTest({
  name: "playwright sign-in: with no policy nothing is pressed (the strictest), whatever the page offers",
  ignore: !HAVE,
  async fn() {
    await withSite({
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"] });
      assertEquals(r.ok, false, JSON.stringify(r));
      assertEquals(new URL(page.url()).hostname, "demo.test"); // never left the site's own page
      assertEquals(new URL(page.url()).pathname, "/login");
    });
  },
});

pwTest({
  name: "playwright sign-in: a login button a script draws 3 seconds late is waited for, not reported as no route",
  ignore: !HAVE,
  async fn() {
    const late = `<!doctype html><title>Sign in</title><h1>Sign in</h1><div id=w></div><script>
      setTimeout(() => { document.getElementById("w").innerHTML =
        '<button onclick="location=\\'https://accounts.google.com/v3/signin/accountchooser\\'">Continue with Google</button>'; }, 3000);</script>`;
    await withSite({
      login: late,
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name:
    "playwright sign-in: Google's chooser draws the account seconds after its page opens; a blank page is waited for",
  ignore: !HAVE,
  async fn() {
    // the live page: blank at 2 s, the account row a few seconds later (ember on agentmail, 2026-12-16)
    const late = `<!doctype html><div id=w></div><script>setTimeout(() => {
      document.title = "Choose an account";
      document.getElementById("w").innerHTML = ${
      JSON.stringify(chooser("me@example.org").replace(/^<!doctype html><title>Choose an account<\/title>/, ""))
    }; }, 7000);</script>`;
    await withSite({
      chooser: late,
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: a button that turns into a spinner and redirects 12 seconds later is waited for",
  ignore: !HAVE,
  async fn() {
    // Clerk: after the press the button loses its label while the site fetches the provider's address
    const spin = `<!doctype html><title>Sign in</title><h1>Sign in</h1>
      <button onclick="this.textContent = ''; this.style.width = '120px'; setTimeout(() => { location = 'https://accounts.google.com/v3/signin/accountchooser'; }, 12000)">Continue with Google</button>`;
    await withSite({
      login: spin,
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: a Google button beside an empty password form that redirects seconds later is waited for",
  ignore: !HAVE,
  async fn() {
    // Token Harbor: after the press the page still shows its email and password form, which read as password-empty
    const both = `<!doctype html><title>Sign in</title><h1>Sign in</h1>
      <button type=button onclick="setTimeout(() => { location = 'https://accounts.google.com/v3/signin/accountchooser'; }, 9000)">Continue with Google</button>
      <form onsubmit="window.submitted = true; return false"><label>Email <input type=email name=email></label>
      <label>Password <input type=password name=password></label><button>Sign in</button></form>`;
    await withSite({
      login: both,
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: a callback page that takes 5 seconds to set the session is not called signed in",
  ignore: !HAVE,
  async fn() {
    // Clerk: the provider sends the browser to /sso-callback, which finishes the session and only then opens the app
    const toCallback = consent("To continue, Google will share your name, email address with Demo.").replace(
      "https://demo.test/keys",
      "https://demo.test/sso-callback",
    );
    await withSite({ chooser: chooser("me@example.org"), consent: toCallback }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/sso-callback", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><p>Signing you in<script>setTimeout(() => location = "/keys", 5000)</script>`,
        }));
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name:
    "playwright sign-in: a sign-up's 'fill in missing fields' page is not signed in; the last name comes from the email",
  ignore: !HAVE,
  async fn() {
    const email = "jane.doe@example.org";
    const toContinue = consent("To continue, Google will share your name, email address with Demo.").replace(
      "https://demo.test/keys",
      "https://demo.test/sign-up/continue",
    );
    await withSite({ chooser: chooser(email), consent: toContinue }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/sign-up/continue", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body:
            `<!doctype html><h1>Fill in missing fields</h1><label for=ln>Last name</label><input id=ln name=lastName required>
            <button onclick="if (document.getElementById('ln').value === 'Doe') location = '/keys'">Continue</button>`,
        }));
      const r = await signInSSO(page, plan, fns, { profile: email, providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: a sign-up's accept-terms page is not signed in; its terms box is ticked and submitted",
  ignore: !HAVE,
  async fn() {
    const email = "jane.doe@example.org";
    const toTerms = consent("To continue, Google will share your name, email address with Demo.").replace(
      "https://demo.test/keys",
      "https://demo.test/auth/accept-tos",
    );
    await withSite({ chooser: chooser(email), consent: toTerms }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/auth/accept-tos", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><h1>Almost there</h1><form onsubmit="return false">
            <label><input type=checkbox id=t> I agree to the Terms of Service and Privacy Policy</label>
            <button onclick="if (document.getElementById('t').checked) location = '/keys'">Continue</button></form>`,
        }));
      const r = await signInSSO(page, plan, fns, { profile: email, providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assert(r.steps.some((x) => x.includes("terms/clicked")), JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: a second look at a terms page is this run's sign-up only when the caller says so",
  ignore: !HAVE,
  async fn() {
    const terms = `<!doctype html><h1>Almost there</h1><form onsubmit="return false">
      <label><input type=checkbox id=t> I agree to the Terms of Service and Privacy Policy</label>
      <button onclick="if (document.getElementById('t').checked) location = '/keys'">Continue</button></form>`;
    await withSite(
      { chooser: chooser("me@example.org"), consent: consent("x"), login: terms },
      async (page, fns) => {
        const no = await signInSSO(page, plan, fns, { profile: "me@example.org", policy: ALLOW });
        assertEquals(no.ok, false, JSON.stringify(no));
        assertEquals(await page.evaluate(() => document.querySelector("input")!.checked), false);
        const yes = await signInSSO(page, plan, fns, { profile: "me@example.org", policy: ALLOW, signup: true });
        assert(yes.ok, JSON.stringify(yes));
        assertEquals(page.url(), "https://demo.test/keys");
      },
    );
  },
});

pwTest({
  name: "playwright sign-in: a new account's drawn terms checkbox is ticked on its button, then submitted (Novita)",
  ignore: !HAVE,
  async fn() {
    const email = "jane.doe@example.org";
    const to = consent("To continue, Google will share your name, email address with Demo.").replace(
      "https://demo.test/keys",
      "https://demo.test/login?oauth_signup=1",
    );
    const terms = `<!doctype html><h1>Review our terms</h1><form onsubmit="return false">
      <div><button type=button role=checkbox aria-checked=false style="width:16px;height:16px"
        onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true')"></button>
        <input type=checkbox aria-hidden=true tabindex=-1 style="opacity:0.01;width:16px;height:16px" name=agreementAccepted>
        <label>I agree to the Terms of Service and Privacy Policy</label></div>
      <button onclick="if (document.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'true') location = '/keys'">Agree and continue</button></form>`;
    await withSite({ chooser: chooser(email), consent: to }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.context().route(
        "https://demo.test/login?oauth_signup=1",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: terms }),
      );
      const r = await signInSSO(page, plan, fns, { profile: email, providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name:
    "playwright sign-in: a terms wall over the keys page is accepted only with the person's settings (sign-up, or sign_in for an existing account)",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const page = s.page as any;
      await page.context().route("https://demo.test/keys", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><h1>API keys</h1><button>New key</button>
            <div role=dialog><h2>Terms of Service</h2><p>You must accept the Terms of Service and Acceptable Use Policy before you can use Demo.</p>
            <button onclick="this.closest('[role=dialog]').remove(); document.title = 'accepted'">Agree and continue</button></div>`,
        }));
      await page.goto("https://demo.test/keys");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      const gate = (signup: boolean, policy: SigninPolicy) =>
        acceptTermsGate(page, ["demo.test"], fns, { profile: "me@example.org", policy, signup });
      assertEquals(await gate(false, { ...ALLOW, accept_terms: false }), false);
      assertEquals(await gate(true, { ...ALLOW, accept_terms: false }), false);
      assertEquals(await gate(false, { ...ALLOW, sign_in: false }), false);
      assert((await page.title()) !== "accepted");
      // an account that was already there: sign_in + accept_terms, sign_up not needed
      assertEquals(await gate(false, { ...ALLOW, sign_up: false }), true);
      assertEquals(await page.title(), "accepted");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name: "playwright sign-in: a terms wall with its own checkbox is ticked and then pressed, in one look at the gate",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const page = s.page as any;
      // AssemblyAI: a drawn checkbox inside its label, the real input hidden beside it, the button dead until it is ticked
      await page.context().route("https://demo.test/keys", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><h1>API keys</h1><button>New key</button>
            <div role=dialog><h2>Complete your signup</h2>
            <label><button type=button role=checkbox aria-checked=false aria-required=true style="width:16px;height:16px"></button>
              <input type=checkbox aria-hidden=true required tabindex=-1 style="opacity:0;width:16px;height:16px">
              I have read and agree to the <a href="/tos">Terms of Service</a> and Privacy Policy.</label>
            <button id=go disabled>Agree and continue</button></div>
            <script>
              const b = document.querySelector('[role=checkbox]'), i = document.querySelector('input'), go = document.querySelector('#go');
              i.addEventListener('click', (e) => e.stopPropagation());
              b.addEventListener('click', (e) => {
                e.preventDefault();
                const on = b.getAttribute('aria-checked') !== 'true';
                b.setAttribute('aria-checked', String(on)); i.checked = on;
                setTimeout(() => go.disabled = !on, 400);
              });
              go.onclick = () => { document.querySelector('[role=dialog]').remove(); document.title = 'accepted'; };
            </script>`,
        }));
      await page.goto("https://demo.test/keys");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      const gate = (policy: SigninPolicy) =>
        acceptTermsGate(page, ["demo.test"], fns, { profile: "me@example.org", policy, signup: true });
      assertEquals(await gate({ ...ALLOW, accept_terms: false }), false);
      assertEquals(
        await page.evaluate(() => document.querySelector("[role=checkbox]")!.getAttribute("aria-checked")),
        "false",
      );
      assertEquals(await gate(ALLOW), true);
      assertEquals(await page.title(), "accepted");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name: "playwright sign-in: 'no account here yet' follows the site's sign-up link and presses Google again there",
  ignore: !HAVE,
  async fn() {
    // Clerk on context7: Google on /login comes back "The External Account was not found."; /signup has its own button
    const login = `<!doctype html><title>Sign in</title><h1>Sign in</h1><div id=m></div>
      <button onclick="document.getElementById('m').textContent = 'The External Account was not found.'">Continue with Google</button>
      <p>No account? <a href="https://demo.test/signup">Sign up</a></p>`;
    await withSite({
      login,
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.context().route(
        "https://demo.test/signup",
        (r: any) =>
          r.fulfill({ status: 200, contentType: "text/html", body: SITE_LOGIN.replaceAll("Sign in", "Sign up") }),
      );
      const r = await signInSSO(page, { ...plan, loginPatterns: ["/login", "/signup"] }, fns, {
        profile: "me@example.org",
        providers: ["google"],
        policy: ALLOW,
      });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

// With sign_up on, the site's sign-up link is tried once per run when signing in does not get in, whether the site said
// there is no account or said nothing at all (the person's decision, 2026-12-17: an account is better than none).
for (const said of [null, "No account found"]) {
  pwTest({
    name: said
      ? "playwright sign-in: 'no account found' after the Google press presses the site's sign-up link once"
      : "playwright sign-in: a login page where the Google press does nothing gets its sign-up link pressed once, never twice",
    ignore: !HAVE,
    async fn() {
      const login = `<!doctype html><title>Sign in</title><h1>Sign in</h1><div id=m></div>
        <button onclick="document.getElementById('m').textContent = ${
        JSON.stringify(said ?? "").replaceAll('"', "'")
      }">Continue with Google</button>
        <a href="https://demo.test/signup">Sign up</a>`;
      await withSite({ login, chooser: chooser("me@example.org"), consent: consent("") }, async (page, fns) => {
        let asked = 0;
        // the sign-up page says the same again: the link is not followed a second time
        // deno-lint-ignore no-explicit-any
        await page.context().route("https://demo.test/signup", (r: any) => {
          asked++;
          return r.fulfill({ status: 200, contentType: "text/html", body: login });
        });
        const r = await signInSSO(page, plan, fns, {
          profile: "me@example.org",
          providers: ["google"],
          policy: ALLOW,
        });
        assertEquals(r.ok, false, JSON.stringify(r));
        assertEquals(asked, 1, JSON.stringify(r));
        assertEquals(r.steps.filter((x) => /signup-link\/clicked/.test(x)).length, 1);
      });
    },
  });
}

for (const policy of [ALLOW, { ...ALLOW, accept_terms: false }]) {
  pwTest({
    name: policy.accept_terms
      ? "playwright sign-in: the terms box a site shows right after the Google press is this run's sign-up, ticked"
      : "playwright sign-in: the terms box after the Google press stays unticked without accept_terms",
    ignore: !HAVE,
    async fn() {
      // nothing in this address says sign-up: only the provider press before it does. A provider account that has
      // consented before comes straight back, so no consent screen (which has its own accept_terms rule) is in between.
      const straight = chooser("me@example.org").replace(
        "https://accounts.google.com/signin/oauth/consent",
        "https://demo.test/start",
      );
      await withSite({ chooser: straight, consent: consent("") }, async (page, fns) => {
        // deno-lint-ignore no-explicit-any
        await page.context().route("https://demo.test/start", (r: any) =>
          r.fulfill({
            status: 200,
            contentType: "text/html",
            body:
              `<!doctype html><h1>One last step</h1><form onsubmit="event.preventDefault(); if (t.checked) location = '/keys'">
              <label><input type=checkbox id=t required> I agree to the Terms of Service</label>
              <button>Continue</button></form>`,
          }));
        const p = { ...plan, loginPatterns: ["/login", "/start"] };
        const r = await signInSSO(page, p, fns, { profile: "me@example.org", providers: ["google"], policy });
        if (policy.accept_terms) {
          assert(r.ok, JSON.stringify(r));
          assertEquals(page.url(), "https://demo.test/keys");
        } else {
          assertEquals(r.ok, false, JSON.stringify(r));
          assertEquals(await page.locator("#t").isChecked(), false);
        }
      });
    },
  });
}

pwTest({
  name: "playwright sign-in: a password form whose Google button is drawn 3 seconds late is waited for",
  ignore: !HAVE,
  async fn() {
    const late = `<!doctype html><title>Sign in</title><h1>Welcome back</h1><div id=w></div>
      <form><input type=email name=email><input type=password name=password><button>Sign in</button></form><script>
      setTimeout(() => { document.getElementById("w").innerHTML =
        '<button onclick="location=\\'https://accounts.google.com/v3/signin/accountchooser\\'">Sign in with Google</button>'; }, 3000);</script>`;
    await withSite({
      login: late,
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name:
    "playwright sign-in: a terms dialog over the keys page is accepted with accept_terms and left alone without it; a page with no terms is not touched",
  ignore: !HAVE,
  async fn() {
    const gate =
      `<!doctype html><title>Keys</title><h1>API Keys</h1><button onclick="window.other = 1">Create Key</button>
      <div role=dialog id=d><h2>Review our terms to continue</h2>
        <p>Before using the API, please review and accept our latest Terms of Service and Privacy Policy.</p>
        <label><input type=checkbox id=t> I have read and agree to the Terms of Service and Privacy Policy.</label>
        <button onclick="if (t.checked) d.remove()">Agree and continue</button></div>`;
    await withSite({ login: gate, chooser: "", consent: "" }, async (page, fns) => {
      const who = { profile: "me@example.org", signup: false };
      assertEquals(await acceptTermsGate(page, plan.domains, fns, who), false);
      assertEquals(
        await acceptTermsGate(page, plan.domains, fns, { ...who, policy: { ...ALLOW, accept_terms: false } }),
        false,
      );
      assertEquals(await page.locator("#t").isChecked(), false);
      assertEquals(await acceptTermsGate(page, plan.domains, fns, { ...who, policy: ALLOW }), true);
      assertEquals(await page.locator("#d").count(), 0);
      assertEquals(await acceptTermsGate(page, plan.domains, fns, { ...who, policy: ALLOW }), false);
      assertEquals(await page.evaluate(() => (window as unknown as { other?: number }).other ?? 0), 0);
    });
  },
});

const AGE_LABEL =
  "By checking this box, you confirm you have reached the age of 18 years old (or the age of legal majority where you live).";
const agePage = (inner: string) =>
  `<!doctype html><title>Welcome</title><h1>Welcome! Let's create your profile.</h1>
   <form onsubmit="event.preventDefault(); if (document.querySelector('#age')?.checked) document.body.innerHTML = '<h1>done</h1>'">
     <label for=fn>What's your name? Optional</label><input id=fn placeholder="First name" value="Jane">${inner}
     <label><input type=checkbox id=mk> I want to receive updates, special offers, and promotional emails. I am 18 or over.</label>
     <label><input type=checkbox id=other> Show me around the product</label>
     <button>Continue</button></form>`;
const AGE_BOX = `<label><input type=checkbox id=age> ${AGE_LABEL}</label>`;

async function atPath(path: string, html: string, fn: (page: any, fns: any) => Promise<void>) { // deno-lint-ignore-line
  await withSite({ chooser: "", consent: "" }, async (page, fns) => {
    // deno-lint-ignore no-explicit-any
    await page.context().route(
      `https://demo.test${path}`,
      (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: html }),
    );
    await page.goto(`https://demo.test${path}`);
    await fn(page, fns);
  });
}
const who = { profile: "jane.doe@example.org", signup: false, policy: ALLOW };
// the age statement is the person's: ticked only when their recorded consent has it (`age_confirmed`, src/helper/policy.ts;
// `keystand consent` records it). The tick cases carry it; without it ageGate stops with age-statement (extension/signin.js).
const whoAge = { ...who, policy: { ...ALLOW, age_confirmed: true } };
const domains = ["demo.test"];

pwTest({
  name: "playwright sign-up: an 18-or-over box on the first-time page is ticked and recorded; no other box is touched",
  ignore: !HAVE,
  async fn() {
    await atPath("/app/onboarding", agePage(AGE_BOX), async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.evaluate(() => {
        (window as any).clicked = [];
        document.addEventListener("change", (e) => (window as any).clicked.push((e.target as any).id), true);
      });
      const steps = await ageGateSteps(page, domains, fns, whoAge);
      assertEquals(steps[0], "site -> terms/clicked (age 18+)", JSON.stringify(steps));
      // deno-lint-ignore no-explicit-any
      const touched: string[] = await page.evaluate(() => (window as any).clicked);
      assert(touched.includes("age") && !touched.includes("mk") && !touched.includes("other"), JSON.stringify(touched));
    });
  },
});

pwTest({
  name: "playwright sign-up: an 18-or-over confirm button is pressed, once",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><h1>Before you start</h1>
      <button onclick="this.remove()">I am 18 or over</button><button onclick="window.no = 1">I am under 18</button>`;
    await atPath("/signup", html, async (page, fns) => {
      assertEquals(await ageGateSteps(page, domains, fns, whoAge), ["site -> terms/clicked (age 18+)"]);
      assertEquals(await page.evaluate(() => (window as unknown as { no?: number }).no ?? 0), 0);
    });
  },
});

pwTest({
  name:
    "playwright sign-up: no 18-or-over click without accept_terms or sign_up, beside a birth-date field, on a marketing box, or outside a sign-up",
  ignore: !HAVE,
  async fn() {
    const untouched = async (page: any) =>
      // deno-lint-ignore-line
      assertEquals(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).filter((x) => x.checked)
            .map((x) => x.id)
        ),
        [],
      );
    await atPath("/app/onboarding", agePage(AGE_BOX), async (page, fns) => {
      for (
        const policy of [
          { ...ALLOW, age_confirmed: true, accept_terms: false },
          { ...ALLOW, age_confirmed: true, sign_up: false },
          { ...ALLOW, age_confirmed: false },
          DENY_POLICY,
        ]
      ) {
        assertEquals(await ageGateSteps(page, domains, fns, { ...who, policy }), []);
      }
      await untouched(page);
    });
    for (
      const dob of [
        `<label for=d>Date of birth</label><input id=d>`,
        `<input type=date name=d>`,
        `<select name=birth_year><option>1990</option></select>`,
      ]
    ) {
      await atPath("/app/onboarding", agePage(AGE_BOX + dob), async (page, fns) => {
        assertEquals(await ageGateSteps(page, domains, fns, whoAge), [], dob);
        await untouched(page);
      });
    }
    // only the marketing box mentions 18
    await atPath("/app/onboarding", agePage(""), async (page, fns) => {
      assertEquals(await ageGateSteps(page, domains, fns, whoAge), []);
      await untouched(page);
    });
    // the same box in the product, not a sign-up
    await atPath("/app/settings", agePage(AGE_BOX), async (page, fns) => {
      assertEquals(await ageGateSteps(page, domains, fns, whoAge), []);
      await untouched(page);
    });
  },
});

pwTest({
  name: "playwright sign-up: an 18-or-over checkbox drawn as a button is ticked; the drawn marketing box is not",
  ignore: !HAVE,
  async fn() {
    const box = (id: string, words: string) =>
      `<label><button type=button role=checkbox id=${id} aria-checked=false style="width:20px;height:20px"
         onclick="event.preventDefault(); this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true')"></button>
         <input type=checkbox aria-hidden=true tabindex=-1 style="opacity:0"> ${words}</label>`;
    const html = `<!doctype html><title>Welcome</title><h1>Create your profile</h1><input placeholder="First name">
      ${box("age", AGE_LABEL)}${box("mk", "I want to receive updates, special offers, and promotional emails")}
      <button type=button onclick="window.went = 1">Continue</button>`;
    await atPath("/app/onboarding", html, async (page, fns) => {
      const steps = await ageGateSteps(page, domains, fns, whoAge);
      assertEquals(steps[0], "site -> terms/clicked (age 18+)", JSON.stringify(steps));
      assertEquals(await page.locator("#age").getAttribute("aria-checked"), "true");
      assertEquals(await page.locator("#mk").getAttribute("aria-checked"), "false");
    });
  },
});

pwTest({
  name:
    "playwright sign-in: a keys page that draws itself signed out (sample keys, a Sign in button, no provider button) is not called signed in; its own Sign in is pressed",
  ignore: !HAVE,
  async fn() {
    let signedIn = false;
    const out =
      `<!doctype html><title>Keys</title><h1>API Keys</h1><p>Sample keys. Sign in and this panel lists yours.</p>
      <button onclick="setTimeout(() => d.innerHTML = g, 2500)">SIGN IN</button><button>REGISTER</button><div id=d></div>
      <script>const g = '<button onclick="location=\\'https://accounts.google.com/v3/signin/accountchooser\\'">Continue with Google</button>';</script>`;
    await withSite({
      chooser: chooser("me@example.org"),
      consent: consent("To continue, Google will share your name, email address with Demo."),
    }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      const ctx = page.context() as any;
      // deno-lint-ignore no-explicit-any
      await ctx.route(
        "https://demo.test/keys",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: signedIn ? KEYS : out }),
      );
      // deno-lint-ignore no-explicit-any
      page.on("request", (q: any) => {
        if (q.url().startsWith("https://accounts.google.com/signin/oauth/consent")) signedIn = true;
      });
      await page.goto("https://demo.test/keys");
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assert(r.steps.includes("site -> sign-in-control/clicked"), JSON.stringify(r.steps));
      assertEquals(signedIn, true);
    });
  },
});

for (
  const [what, value] of [["an empty password form", ""], [
    "a filled password form",
    ' value="filled-by-chrome"',
  ]] as const
) {
  pwTest({
    name: `playwright sign-in: the Sign in of ${what} is never pressed`,
    ignore: !HAVE,
    async fn() {
      const form = `<!doctype html><title>Keys</title><h1>Welcome back</h1>
        <form onsubmit="event.preventDefault(); window.pressed = true">
          <input type=email${
        value ? ' value="me@example.org"' : ""
      }><input type=password${value}><button>Sign in</button>
        </form>
        <a href="#" onclick="window.pressed = true; return false">Log in</a>`;
      await withSite({ chooser: chooser("me@example.org"), consent: consent("x") }, async (page, fns) => {
        // deno-lint-ignore no-explicit-any
        await (page.context() as any).route(
          "https://demo.test/keys",
          (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: form }),
        );
        await page.goto("https://demo.test/keys");
        const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
        assertEquals(r.ok, false, JSON.stringify(r));
        assert(!r.steps.includes("site -> sign-in-control/clicked"), JSON.stringify(r.steps));
        assertEquals(await page.evaluate(() => (globalThis as any).pressed ?? false), false);
        assertEquals(page.url(), "https://demo.test/keys");
      });
    },
  });
}

// "You have no account here yet" must not read as a password wall (Render, New Relic; 2026-12-17). Two shapes: the site
// sends the provider press back to its own sign-up page with the sentence on it, or back to its login page with the
// sentence and an inline "sign up" link. Both sign-up pages make the account with their Google button and no password.
const PW = `<input type=email placeholder=Email><input type=password placeholder=Password>`;
function noAccountSite(shape: "register" | "login-link", said: boolean) {
  const g = (to: string, words = "Continue with Google") =>
    `<button onclick="location.href='https://accounts.google.com/v3/signin/accountchooser?to=${to}'">${words}</button>`;
  const register = `<!doctype html><title>Start building</title><h1>Start building</h1>
    ${said ? "<div>Google account does not exist. Please sign up.</div>" : ""}
    <form onsubmit="document.title='submitted';return false">${PW}<button>Create account</button></form>${g("new")}`;
  const login = `<!doctype html><title>Log in</title><h1>Log in to see your data</h1>
    ${
    said
      ? '<p>No user found. Contact your administrator to grant you access, or you can <a href="https://demo.test/signup">sign up</a> for a new organization.</p>'
      : '<p>New here? You can <a href="https://demo.test/signup">sign up</a> for a new organization.</p>'
  }
    <form onsubmit="return false">${PW}<button>Log in</button></form>${g("back", "Sign in with Google")}
    <a href="https://demo.test/signup">Create a free account</a>`;
  const signup =
    `<!doctype html><title>Sign up</title><h1>Create your free account.</h1><input type=email placeholder="Company Email">
    ${g("new", "<span>Sign up with Google</span> <span>Sign up with Google</span>")}`;
  return { register, login, signup, back: shape === "register" ? "/register" : "/login" };
}
for (const shape of ["register", "login-link"] as const) {
  for (const [said, signUp] of [[true, true], [true, false], [false, true]] as const) {
    pwTest({
      name: `playwright sign-in: no account yet (${shape}), ${said ? "the site says so" : "nothing said"}, sign_up ${
        signUp ? "on: the sign-up's Google button makes the account" : "off: nothing more is pressed"
      }`,
      ignore: !HAVE,
      async fn() {
        const site = noAccountSite(shape, said);
        const dir = await Deno.makeTempDir({ prefix: "keystand-pw-signin-" });
        const s = await launchFresh(dir);
        try {
          // deno-lint-ignore no-explicit-any
          const page = s.page as any;
          let made = 0, asked = 0;
          const html = (body: string) => ({ status: 200, contentType: "text/html", body });
          // deno-lint-ignore no-explicit-any
          await page.context().route("https://accounts.google.com/**", (r: any) => {
            const to = new URL(r.request().url()).searchParams.get("to");
            if (to === "new") made++;
            asked++;
            const next = to === "new"
              ? "https://demo.test/keys"
              : `https://demo.test${site.back}${shape === "register" ? "" : "?again=1"}`;
            return r.fulfill(
              html(
                chooser("me@example.org").replace(
                  /https:\/\/accounts\.google\.com\/signin\/oauth\/consent[^"']*/g,
                  next,
                ),
              ),
            );
          });
          // deno-lint-ignore no-explicit-any
          await page.context().route("https://demo.test/**", (r: any) => {
            const u = new URL(r.request().url());
            if (u.pathname === "/keys") return r.fulfill(html(KEYS));
            if (u.pathname === "/signup") return r.fulfill(html(site.signup));
            if (u.pathname === "/register") return r.fulfill(html(site.register));
            if (shape === "register") {
              return r.fulfill(html(`<!doctype html><title>Sign in</title><h1>Sign in</h1>${PW}
                <button onclick="location.href='https://accounts.google.com/v3/signin/accountchooser?to=back'">Continue with Google</button>`));
            }
            // before the press the login page says nothing
            return r.fulfill(html(u.searchParams.has("again") ? site.login : noAccountSite(shape, false).login));
          });
          await page.goto("https://demo.test/login");
          const fns = await loadSigninFns(`${ROOT}/extension`);
          const r = await signInSSO(page, { ...plan, loginPatterns: ["/login", "/register", "/signup"] }, fns, {
            profile: "me@example.org",
            providers: ["google"],
            policy: { ...ALLOW, sign_up: signUp },
          });
          const note = JSON.stringify(r);
          if (signUp) {
            assert(r.ok, note);
            assertEquals(made, 1, note);
            // the register page's own Google button is pressed by the signup-link step, or by the one real re-click
            // when the in-page press did nothing (sso-no-effect): either way one press that makes the account
            assertEquals(
              r.steps.filter((x) => /signup-link\/clicked|native-click \(sign-up page\)/.test(x)).length,
              1,
              note,
            );
            assertEquals(accountOf(r.steps), said ? "signed_up" : "unknown", note);
          } else {
            assertEquals(r.ok, false, note);
            assertEquals(made, 0, note);
            assertEquals(r.steps.filter((x) => /signup-link\/clicked/.test(x)).length, 0, note);
          }
          assert(asked >= 1, note);
          assert(await page.title() !== "submitted", note);
        } finally {
          await s.close();
          await Deno.remove(dir, { recursive: true }).catch(() => {});
        }
      },
    });
  }
}

// A login page whose Google button the site ignores (an untrusted click does nothing): sso-no-effect. The one real
// re-click either works (no sign-up link is followed) or does nothing too (then, with sign_up, the site's sign-up link
// is followed once and its Google button makes the account).
for (const [reclick, signUp] of [[false, true], [false, false], [true, true]] as const) {
  pwTest({
    name: `playwright sign-in: Google press ignored on the login page, re-click ${
      reclick ? "works: no sign-up link followed" : "does nothing too"
    }, sign_up ${signUp ? "on: falls back to the sign-up link" : "off: stops"}`,
    ignore: !HAVE,
    async fn() {
      const dir = await Deno.makeTempDir({ prefix: "keystand-pw-signin-" });
      const s = await launchFresh(dir);
      try {
        // deno-lint-ignore no-explicit-any
        const page = s.page as any;
        let made = 0, signupHits = 0;
        const html = (body: string) => ({ status: 200, contentType: "text/html", body });
        const go = (to: string) => `location.href='https://accounts.google.com/v3/signin/accountchooser?to=${to}'`;
        // deno-lint-ignore no-explicit-any
        await page.context().route("https://accounts.google.com/**", (r: any) => {
          const to = new URL(r.request().url()).searchParams.get("to");
          if (to === "new") made++;
          return r.fulfill(
            html(
              chooser("me@example.org").replace(
                /https:\/\/accounts\.google\.com\/signin\/oauth\/consent[^"']*/g,
                "https://demo.test/keys",
              ),
            ),
          );
        });
        // deno-lint-ignore no-explicit-any
        await page.context().route("https://demo.test/**", (r: any) => {
          const u = new URL(r.request().url());
          if (u.pathname === "/keys") return r.fulfill(html(KEYS));
          if (u.pathname === "/signup") {
            signupHits++;
            return r.fulfill(html(`<!doctype html><title>Sign up</title><h1>Create your free account.</h1>
              <button onclick="${go("new")}">Sign up with Google</button>`));
          }
          // the page ignores a script's click (not trusted); a real click goes on only when the site is meant to allow it
          return r.fulfill(html(`<!doctype html><title>Log in</title><h1>Log in</h1>${PW}
            <button onclick="if(event.isTrusted && ${reclick}){${go("back")}}">Sign in with Google</button>
            <a href="https://demo.test/signup">Create a free account</a>`));
        });
        await page.goto("https://demo.test/login");
        const fns = await loadSigninFns(`${ROOT}/extension`);
        const r = await signInSSO(page, { ...plan, loginPatterns: ["/login", "/signup"] }, fns, {
          profile: "me@example.org",
          providers: ["google"],
          policy: { ...ALLOW, sign_up: signUp },
        });
        const note = JSON.stringify(r);
        const natives = r.steps.filter((x) => /native-click/.test(x)).length;
        const links = r.steps.filter((x) => /signup-link\/clicked/.test(x)).length;
        assertEquals(natives >= 1, true, note); // the real re-click is still made first
        if (reclick) {
          assert(r.ok, note);
          assertEquals(links, 0, note);
          assertEquals(signupHits, 0, note);
          assertEquals(made, 0, note);
        } else if (signUp) {
          assert(r.ok, note);
          assertEquals(links, 1, note);
          assertEquals(made, 1, note);
          assertEquals(accountOf(r.steps), "unknown", note);
        } else {
          assertEquals(r.ok, false, note);
          assertEquals(links, 0, note);
          assertEquals(signupHits, 0, note);
          assertEquals(made, 0, note);
        }
      } finally {
        await s.close();
        await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    },
  });
}

Deno.test("pw sign-in: what a run did about the account, from its fixed-word steps", () => {
  assertEquals(accountOf(null), "session");
  assertEquals(accountOf(["signed in at demo.test/keys"]), "session");
  assertEquals(accountOf(["site -> sso/clicked", "provider:google -> chooser/clicked", "signed in at x"]), "signed_in");
  assertEquals(accountOf(["site -> sso/clicked", "provider:google -> consent/clicked"]), "signed_up");
  assertEquals(accountOf(["site -> sso/clicked", "site -> signup-link/clicked", "site -> sso/clicked"]), "signed_up");
  assertEquals(accountOf(["site -> signup-link/clicked (tried sign-up)", "site -> sso/clicked"]), "unknown");
  assertEquals(
    accountOf(["site -> signup-link/clicked (tried sign-up)", "site -> sso/clicked", "site -> onboarding/clicked"]),
    "signed_up",
  );
  assertEquals(accountOf(["site -> sso/clicked", "welcome: skip"]), "signed_up");
});

pwTest({
  name:
    "playwright sign-in: a sign-up's 'please provide the following details' page, everything already filled, is continued (New Relic)",
  ignore: !HAVE,
  async fn() {
    const email = "jane.doe@example.org";
    const toDetails = consent("To continue, Google will share your name, email address with Demo.").replace(
      "https://demo.test/keys",
      "https://demo.test/oauth2/authresp",
    );
    await withSite({ chooser: chooser(email), consent: toDetails }, async (page, fns) => {
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/oauth2/authresp", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><div>Please provide the following details.</div>
            <label for=dn>Display Name</label><input id=dn value="Jane">
            <label for=rg>Account Region</label><select id=rg><option value="" disabled>Account Region</option>
            <option value=us01 selected>United States</option><option value=eu01>Europe</option></select>
            <button onclick="location = '/keys'">Continue</button><button>Cancel</button>
            <a href="/register">Create account</a> <a href="/login">Log in</a>`,
        }));
      const r = await signInSSO(page, plan, fns, { profile: email, providers: ["google"], policy: ALLOW });
      assert(r.ok, JSON.stringify(r));
      assert(r.steps.some((x) => x.includes("onboarding/clicked")), JSON.stringify(r));
      assertEquals(accountOf(r.steps), "signed_up");
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: 'Welcome to <site>' over provider buttons with Skip for now is the login page (Z.ai)",
  ignore: !HAVE,
  async fn() {
    const email = "jane.doe@example.org";
    const login = `<!doctype html><h1>Welcome to Demo</h1><p>Unlock all features by logging in</p>
      <button onclick="location = 'https://accounts.google.com/v3/signin/accountchooser'">Continue with Google</button>
      <button>Continue with Email</button>
      <button onclick="location = 'https://demo.test/guest'">Skip for now</button>`;
    await withSite(
      {
        chooser: chooser(email),
        consent: consent("To continue, Google will share your name, email address with Demo."),
        login,
      },
      async (page, fns) => {
        const r = await signInSSO(page, plan, fns, { profile: email, providers: ["google"], policy: ALLOW });
        assert(!r.steps.some((x) => x.includes("onboarding/clicked")), JSON.stringify(r));
        assert(r.ok, JSON.stringify(r));
        assertEquals(page.url(), "https://demo.test/keys");
      },
    );
  },
});

pwTest({
  name: "playwright sign-in: a New Organization button that leads nowhere is pressed at most twice",
  ignore: !HAVE,
  async fn() {
    const login =
      `<!doctype html><p>We couldn't find a Sentry account with a verified email matching your Google email.</p>
      <button onclick="fetch('/pressed')">New Organization</button>`;
    await withSite({ login, chooser: "", consent: "" }, async (page, fns) => {
      let presses = 0;
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/pressed", (r: any) => {
        presses++;
        return r.fulfill({ status: 200, body: "" });
      });
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assertEquals(r.ok, false, JSON.stringify(r));
      assertEquals(presses, 2, JSON.stringify(r));
    });
  },
});

pwTest({
  name: "playwright sign-in: a provider button that reads only 'With Google' is the provider button (Tomorrow.io)",
  ignore: !HAVE,
  async fn() {
    const email = "jane.doe@example.org";
    const login = `<!doctype html><h1>Create Account</h1><button>With SSO</button>
      <button onclick="location = 'https://accounts.google.com/v3/signin/accountchooser'">With Google</button>
      <button>With GitHub</button>`;
    await withSite(
      {
        chooser: chooser(email),
        consent: consent("To continue, Google will share your name, email address with Demo."),
        login,
      },
      async (page, fns) => {
        const r = await signInSSO(page, plan, fns, { profile: email, providers: ["google"], policy: ALLOW });
        assert(r.ok, JSON.stringify(r));
        assertEquals(page.url(), "https://demo.test/keys");
      },
    );
  },
});

// An already signed-in account (Railway): the site's terms dialog over the keys page. Real Chromium, so the dialog really
// covers the New key button; nothing here touches a real site.
const COVERED = (dialog: string) =>
  `<!doctype html><title>Keys</title><h1>API keys</h1><button id=new onclick="document.title='minted'">New key</button>
   <div id=veil style="position:fixed;inset:0;background:#0008"></div>${dialog}`;
const TERMS_DIALOG =
  `<div role=dialog aria-modal=true style="position:fixed;top:20%;left:20%;z-index:9"><h2>Terms of Service and Acceptable Use Policy</h2>
   <p>You must accept the Terms of Service and Acceptable Use Policy before you can use Demo.</p>
   <button onclick="document.getElementById('veil').remove(); this.closest('[role=dialog]').remove(); document.title='accepted'">Agree and continue</button></div>`;

// deno-lint-ignore no-explicit-any
async function overKeys(body: string, fn: (page: any, fns: any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const page = s.page as any;
    await page.context().route(
      "https://demo.test/keys",
      (r: any) => r.fulfill({ status: 200, contentType: "text/html", body }),
    );
    await page.goto("https://demo.test/keys");
    await fn(page, await loadSigninFns(`${ROOT}/extension`));
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "playwright sign-in: terms dialog over the keys page of a signed-in account: accepted with accept_terms, then the page is free",
  ignore: !HAVE,
  async fn() {
    await overKeys(COVERED(TERMS_DIALOG), async (page, fns) => {
      const pressed = await acceptTermsGate(page, ["demo.test"], fns, {
        profile: "me@example.org",
        policy: { ...ALLOW, sign_up: false },
        signup: false,
      });
      assertEquals(pressed, true);
      assertEquals(await page.title(), "accepted"); // the terms button, never the New key (mint) button
      assertEquals(await page.locator("#veil").count(), 0);
    });
  },
});

pwTest({
  name: "playwright sign-in: terms dialog with accept_terms off: nothing is pressed",
  ignore: !HAVE,
  async fn() {
    await overKeys(COVERED(TERMS_DIALOG), async (page, fns) => {
      const pressed = await acceptTermsGate(page, ["demo.test"], fns, {
        profile: "me@example.org",
        policy: { ...ALLOW, accept_terms: false },
        signup: false,
      });
      assertEquals(pressed, false);
      assertEquals(await page.title(), "Keys");
      assertEquals(await page.locator("[role=dialog]").count(), 1);
    });
  },
});

pwTest({
  name: "playwright sign-in: a cookie banner over the keys page is never accepted by the terms routine",
  ignore: !HAVE,
  async fn() {
    const cookie =
      `<div role=dialog id=cookie-banner style="position:fixed;bottom:0"><p>We use cookies and agree to the Terms and Privacy Policy.</p>
      <button onclick="document.title='accepted'">Accept and continue</button><button onclick="document.title='declined'">Reject all</button></div>`;
    await overKeys(COVERED(cookie), async (page, fns) => {
      const pressed = await acceptTermsGate(page, ["demo.test"], fns, {
        profile: "me@example.org",
        policy: { ...ALLOW, sign_up: false },
        signup: false,
      });
      assertEquals(pressed, false);
      assertEquals(await page.title(), "Keys");
    });
  },
});

pwTest({
  name: "playwright sign-in: a dialog about something else over the keys page is left alone",
  ignore: !HAVE,
  async fn() {
    const other =
      `<div role=dialog style="position:fixed;top:20%;left:20%;z-index:9"><h2>Welcome back</h2><p>Try our new dashboard.</p>
      <button onclick="document.title='accepted'">Agree and continue</button></div>`;
    await overKeys(COVERED(other), async (page, fns) => {
      assertEquals(
        await acceptTermsGate(page, ["demo.test"], fns, { profile: "me@example.org", policy: ALLOW, signup: false }),
        false,
      );
      assertEquals(await page.title(), "Keys");
    });
  },
});

// Railway's /account/tokens for a new account (2026-12-18): a cookie dialog, the terms dialog and a full-screen overlay that
// goes after a moment, all at once
const THREE_LAYERS = `<!doctype html><h1>Tokens</h1><button>New Token</button>
  <div role=dialog aria-label="Cookie consent" style="position:fixed;bottom:0;left:0;z-index:50"><p>We use cookies.</p>
    <button onclick="this.closest('[role=dialog]').remove(); window.cookieAnswer = 'declined'">Deny</button>
    <button onclick="window.cookieAnswer = 'ACCEPTED'">Accept all</button></div>
  <div role=dialog id=terms style="position:fixed;top:20%;left:30%;z-index:60"><h2>Terms of Service</h2><h3>WELCOME TO RAILWAY</h3>
    <p>Terms of Service and Acceptable Use Policy</p>
    <p>You must accept the Terms of Service and Acceptable Use Policy before you can use Railway.</p>
    <a href="/terms">Terms of Service</a> <a href="/aup">Acceptable Use Policy</a>
    <button type=submit onclick="window.dismissed = 1">Dismiss</button>
    <button onclick="this.closest('[role=dialog]').remove(); document.title = 'accepted'">Agree and continue</button></div>
  <div id=veil role=dialog style="position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.3)"></div>
  <script>setTimeout(() => document.getElementById('veil').remove(), 300)</script>`;

for (const accept of [true, false]) {
  pwTest({
    name: `playwright sign-in: a terms wall under a cookie banner and a passing overlay is ${
      accept ? "accepted" : "left alone without accept_terms"
    }`,
    ignore: !HAVE,
    async fn() {
      const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
      const s = await launchFresh(dir);
      try {
        // deno-lint-ignore no-explicit-any
        const page = s.page as any;
        await page.context().route(
          "https://demo.test/keys",
          (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: THREE_LAYERS }),
        );
        await page.goto("https://demo.test/keys");
        const fns = await loadSigninFns(`${ROOT}/extension`);
        const policy = { ...ALLOW, accept_terms: accept };
        const got = await acceptTermsGate(page, ["demo.test"], fns, {
          profile: "me@example.org",
          policy,
          signup: true,
        });
        assertEquals(got, accept);
        assertEquals(await page.title() === "accepted", accept);
        const w = page.evaluate(() => (window as unknown as { cookieAnswer?: string; dismissed?: number }));
        assert((await w).cookieAnswer !== "ACCEPTED", "the banner is never accepted");
        assert(!(await w).dismissed, "Dismiss is never pressed");
      } finally {
        await s.close();
        await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    },
  });
}

// ---- routes the routine did not find on real sign-in pages (1.0.43, fresh profiles, 2026-12-19) ----
import { emailOnlyPage, providersFor, securityCheckPage } from "../../tools/pw_signin.ts";
import { signinDetail } from "../../src/playwright/loop_log.ts";
import { errorFor as jobError } from "../../tools/pw_job.ts";

Deno.test("pw sign-in: which providers a run tries: the recipe's own, else Google first and then the others, narrowed by the person's setting", () => {
  // the recipe names them: those and nothing else, in its order
  assertEquals(providersFor(["github"]), { providers: ["github"], listed: ["github"] });
  assertEquals(providersFor(["github", "google"]), { providers: ["github", "google"], listed: ["github", "google"] });
  // it names none: Google first, then the rest; only Google counts as the recipe's (any other is a sign-up to the routine)
  assertEquals(providersFor(undefined), { providers: ["google", "github", "microsoft"], listed: ["google"] });
  assertEquals(providersFor(null), { providers: ["google", "github", "microsoft"], listed: ["google"] });
  // it names an empty list (the email route is the sign-in): no provider at all
  assertEquals(providersFor([]), { providers: [], listed: [] });
  // the person's sso_providers only narrows; an unknown provider is never tried
  assertEquals(providersFor(undefined, { sso_providers: ["google"] }), { providers: ["google"], listed: ["google"] });
  assertEquals(providersFor(undefined, { sso_providers: ["github"] }), { providers: ["github"], listed: [] });
  assertEquals(providersFor(["google", "okta"], { sso_providers: [] }), { providers: [], listed: [] });
  assertEquals(providersFor(["okta", "google"]), { providers: ["google"], listed: ["google"] });
  // the setting crosses the process boundary cleaned: known names only; absent stays absent (not "none")
  assertEquals(cleanPolicy({ sign_in: true, sso_providers: ["github", "evil", 7] }).sso_providers, ["github"]);
  assertEquals("sso_providers" in cleanPolicy({ sign_in: true }), false);
  assertEquals(cleanPolicy({ sign_in: true, sso_providers: "google" }).sso_providers, undefined);
});

Deno.test("pw sign-in: the routine's steps for the dev log are fixed words: no address, no answer, no page text", () => {
  const d = signinDetail([
    "site -> sso/clicked",
    "provider:google -> chooser/clicked",
    "provider:google -> consent/clicked",
    "site -> none/stopped (no-route)",
    "site -> none/stopped (no-route)",
    "site -> none/stopped (no-route)",
    "signed in at app.secret-tenant.example/org/acme-12345/keys",
    "welcome: chose Something Private",
    "site -> sso/native-click (sign-up page)",
    "reach -> ended no-safe-move",
    "<script>alert(1)</script>",
  ], "no-route");
  assertEquals(
    d,
    "end=no-route n=11 steps=site.sso.clicked,google.chooser.clicked,google.consent.clicked,site.none.stopped.no-route x3,signed-in,welcome,site.sso.native-click,reach.ended.no-safe-move,other",
  );
  assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(d), d);
  assert(!/acme|tenant|private|script/i.test(d), d);
  // a long run keeps its newest steps and stays inside the log's line
  const long = signinDetail(
    Array.from({ length: 40 }, (_, i) => `site -> ${i % 2 ? "terms" : "onboarding"}/clicked`),
    "too-many-steps",
  );
  assert(long.length <= 200 && long.startsWith("end=too-many-steps n=40 steps="), long);
  assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(long), long);
  assertEquals(signinDetail(["x"], "Bad Reason!"), "end=other n=1 steps=other");
});

Deno.test("pw sign-in: a stop at a setting says which settings there are, and stays a needs-login stop", () => {
  const e = jobError("signin-stopped", "policy", 0, false);
  assertEquals(e.errorInfo, { kind: "needs-login", step: null, action: "signin" });
  assert(/settings do not allow/.test(e.error) && /magic_links/.test(e.error) && /sign_up/.test(e.error), e.error);
});

const GITHUB_ONLY = `<!doctype html><title>Sign in</title><h1>Welcome to Demo.</h1>
  <a class="form-button" href="/login/github/">Sign in with GitHub</a><p>By signing in you agree to our <a href="/terms">terms</a>.</p>`;
const MAGIC_ONLY =
  `<!doctype html><title>Sign in</title><h1>Welcome back</h1><a href="/users/sign-up">Sign up for free</a>
  <form action="/users/link" method="post"><label>E-mail <input type=email name="user[email]"></label>
  <button type=submit>Send me a magic link</button></form><a href="/sso">Single Sign-On (SSO)</a>`;
const MAGIC_UP = `<!doctype html><title>Sign up</title><h1>Sign up for free</h1><a href="/login">Sign in</a>
  <form action="/users" method="post"><label>E-mail <input type=email name="user[email]"></label>
  <button type=submit>Continue with email</button></form>`;
const CF = `<!doctype html><title>Just a moment...</title><h1>demo.test</h1><h2>Performing security verification</h2>
  <form id="challenge-form"><input type=hidden name="cf-turnstile-response"></form>
  <a href="https://www.cloudflare.com">Cloudflare</a>`;

// deno-lint-ignore no-explicit-any
async function onLogin(login: string, fn: (page: any, fns: any) => Promise<void>, extra: Record<string, string> = {}) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const ctx = (s.page as any).context();
    // deno-lint-ignore no-explicit-any
    await ctx.route("https://demo.test/**", (r: any) => {
      const path = new URL(r.request().url()).pathname;
      const body = path === "/login" ? login : extra[path];
      return body === undefined
        ? r.fulfill({ status: 404, body: "" })
        : r.fulfill({ status: 200, contentType: "text/html", body });
    });
    // deno-lint-ignore no-explicit-any
    await ctx.route("https://github.com/**", (r: any) =>
      r.fulfill({
        status: 200,
        contentType: "text/html",
        body:
          `<!doctype html><title>Sign in to GitHub</title><h1>Sign in to GitHub</h1><form><input name=login><input type=password name=password><button>Sign in</button></form>`,
      }));
    await s.page.goto("https://demo.test/login");
    await fn(s.page, await loadSigninFns(`${ROOT}/extension`));
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "playwright sign-in: a page that offers only GitHub, in a recipe that names no provider: pressed as a sign-up (sign_up on), never without it; the provider's password page is the person's",
  ignore: !HAVE,
  async fn() {
    const gh = `<!doctype html><title>x</title><script>location='https://github.com/login'</script>`;
    // sign_up off: GitHub is not the recipe's provider, so nothing is pressed and the reason is the setting
    await onLogin(GITHUB_ONLY, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: { ...DENY_POLICY, sign_in: true },
      });
      assertEquals([r.ok, r.reason], [false, "policy"], JSON.stringify(r));
      assertEquals(new URL(page.url()).pathname, "/login");
    }, { "/login/github/": gh });
    // the person's sso_providers leaves GitHub out: never tried, whatever else is on
    await onLogin(GITHUB_ONLY, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined, { sso_providers: ["google"] }),
        policy: ALLOW,
      });
      assertEquals(r.ok, false, JSON.stringify(r));
      assert(!r.steps.some((x) => /sso\/(clicked|native-click)/.test(x)), JSON.stringify(r.steps));
      assertEquals(new URL(page.url()).hostname, "demo.test");
    }, { "/login/github/": gh });
    // sign_up on: the one GitHub button is pressed once; GitHub asks for a password, which is the person's (never typed)
    await onLogin(GITHUB_ONLY, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: ALLOW,
      });
      assertEquals([r.ok, r.reason], [false, "provider-password"], JSON.stringify(r));
      assertEquals(r.steps.filter((x) => /sso\/clicked/.test(x)).length, 1, JSON.stringify(r.steps));
      assertEquals(
        await page.evaluate(() => (document.querySelector("input[type=password]") as HTMLInputElement).value),
        "",
      );
    }, { "/login/github/": gh });
  },
});

pwTest({
  name:
    "playwright sign-in: a page whose only way in is an emailed link says the setting (or the missing sender), not no-route; a bot-check page that stays is a captcha stop; nothing is pressed on either",
  ignore: !HAVE,
  async fn() {
    await onLogin(MAGIC_ONLY, async (page, fns) => {
      assertEquals(await page.evaluate(emailOnlyPage), true);
      // the recipe names the sender, magic_links is off: the setting
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: { ...ALLOW },
        mail: { from: "demo.test" },
      });
      assertEquals([r.ok, r.route, r.reason], [false, "email-code", "policy"], JSON.stringify(r));
      assertEquals(
        await page.evaluate(() => (document.querySelector("input[type=email]") as HTMLInputElement).value),
        "",
      );
      // (with sign_up on, the site's own sign-up page got its one look first: the same email-only form)
      assert(["/login", "/users/sign-up"].includes(new URL(page.url()).pathname), page.url());
    }, { "/users/sign-up": MAGIC_UP });
    await onLogin(MAGIC_ONLY, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: ALLOW,
      });
      assertEquals([r.ok, r.reason], [false, "email-code-unconfigured"], JSON.stringify(r));
    }, { "/users/sign-up": MAGIC_UP });
    // a page with a provider button beside its email field is not this
    await onLogin(`${MAGIC_ONLY}<button>Continue with Apple</button>`, async (page) => {
      assertEquals(await page.evaluate(emailOnlyPage), false);
    });
    await onLogin(CF, async (page, fns) => {
      assertEquals(await page.evaluate(securityCheckPage), true);
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: ALLOW,
      });
      assertEquals([r.ok, r.reason], [false, "captcha"], JSON.stringify(r));
      assertEquals(new URL(page.url()).pathname, "/login");
    });
    // an ordinary sign-in page that merely loads the bot-check script is not one
    await onLogin(`${SITE_LOGIN}<script src="/cdn-cgi/challenge-platform/x.js"></script>`, async (page) => {
      assertEquals(await page.evaluate(securityCheckPage), false);
    });
  },
});

// ---- a provider press with "no effect" (Apify on a slow Mac, DeepSeek; 2026-12-19) ----
import { GSI_BUTTON, popupWatch } from "../../tools/pw_signin.ts";

// deno-lint-ignore no-explicit-any
async function withProvider(
  login: string,
  fn: (page: any, fns: any) => Promise<void>,
  o: { gsi?: string; slowMs?: number } = {},
) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const ctx = (s.page as any).context();
    // deno-lint-ignore no-explicit-any
    const html = (b: string) => (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: b });
    await ctx.route("https://demo.test/login", html(login));
    await ctx.route("https://demo.test/keys", html(KEYS));
    // the popup's first page is the site's own redirect page: it shows the provider only after a while
    await ctx.route(
      "https://demo.test/oauth/start",
      html(
        `<!doctype html><title>Redirecting</title><p>Redirecting</p><script>setTimeout(() => location = 'https://accounts.google.com/v3/signin/accountchooser', ${
          o.slowMs ?? 6000
        })</script>`,
      ),
    );
    await ctx.route(
      "https://demo.test/oauth/done",
      html(
        `<!doctype html><title>Done</title><script>try { opener.postMessage('signed-in', '*') } catch (_) {} setTimeout(() => window.close(), 300)</script>`,
      ),
    );
    await ctx.route(
      "https://accounts.google.com/v3/signin/accountchooser",
      html(
        `<!doctype html><title>Choose an account</title><h1>Choose an account</h1><ul><li><div role=link tabindex=0 data-identifier="me@example.org"
        onclick="location='https://demo.test/oauth/done'">Someone me@example.org</div></li></ul>`,
      ),
    );
    if (o.gsi) await ctx.route("https://accounts.google.com/gsi/button**", html(o.gsi));
    await s.page.goto("https://demo.test/login");
    await fn(s.page, await loadSigninFns(`${ROOT}/extension`));
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "playwright sign-in: a provider popup that shows the provider only seconds after the press is still followed (it used to end sso-no-effect)",
  ignore: !HAVE,
  async fn() {
    const login = `<!doctype html><title>Sign in</title><h1>Log in to Demo</h1>
      <button onclick="window.open('https://demo.test/oauth/start', '_blank', 'width=500,height=600')">Continue with Google</button>
      <script>addEventListener('message', () => location = '/keys')</script>
      <button>Continue with GitHub</button>`;
    await withProvider(login, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: ALLOW,
      });
      assertEquals(r.ok, true, JSON.stringify(r));
      assert(r.steps.some((x: string) => x === "provider:google -> chooser/clicked"), JSON.stringify(r.steps));
      assertEquals(
        r.steps.filter((x: string) => /sso\/(clicked|native-click)/.test(x)).length,
        1,
        JSON.stringify(r.steps),
      );
      assertEquals(new URL(page.url()).pathname, "/keys");
    });
  },
});

pwTest({
  name:
    "playwright sign-in: Google's own rendered button (a frame) is the site's Google button: one real click, by the same settings; two such frames or sign_in off is nobody's",
  ignore: !HAVE,
  async fn() {
    const frame =
      `<!doctype html><title>b</title><body style="margin:0"><div role=button tabindex=0 style="width:240px;height:40px"
      onclick="window.open('https://demo.test/oauth/start', '_blank', 'width=500,height=600')">Sign in with Google</div>
      <script>addEventListener('message', () => parent.postMessage('signed-in', '*'))</script>`;
    const gsi =
      `<iframe src="https://accounts.google.com/gsi/button?client_id=placeholder" style="width:240px;height:40px;border:0"></iframe>`;
    const login = (n: number) =>
      `<!doctype html><title>Sign in</title><h1>Log in to Demo</h1>${gsi.repeat(n)}<p>or use your work email</p>
      <script>addEventListener('message', () => location = '/keys')</script>`;
    await withProvider(login(1), async (page, fns) => {
      assertEquals(await page.locator(GSI_BUTTON).count(), 1);
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: ALLOW,
      });
      assertEquals(r.ok, true, JSON.stringify(r));
      assertEquals(r.steps.filter((x: string) => /sso\/native-click/.test(x)).length, 1, JSON.stringify(r.steps));
      assert(r.steps.some((x: string) => x === "provider:google -> chooser/clicked"), JSON.stringify(r.steps));
    }, { gsi: frame, slowMs: 500 });
    // no policy: nothing is pressed
    await withProvider(login(1), async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", ...providersFor(undefined) });
      assertEquals(r.ok, false);
      assert(!r.steps.some((x: string) => /native-click|sso\/clicked/.test(x)), JSON.stringify(r.steps));
      assertEquals(page.context().pages().length, 1);
    }, { gsi: frame, slowMs: 500 });
    // Google is not among the providers the person allows: never pressed
    await withProvider(login(1), async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined, { sso_providers: ["github"] }),
        policy: ALLOW,
      });
      assertEquals(r.ok, false);
      assertEquals(page.context().pages().length, 1);
    }, { gsi: frame, slowMs: 500 });
    // two such frames: not guessed
    await withProvider(login(2), async (page, fns) => {
      const r = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        ...providersFor(undefined),
        policy: ALLOW,
      });
      assertEquals(r.ok, false);
      assertEquals(page.context().pages().length, 1);
    }, { gsi: frame, slowMs: 500 });
  },
});

pwTest({
  name:
    "playwright sign-in: the window.open watch counts calls and blocked ones, never an argument, and puts the page's own back",
  ignore: !HAVE,
  async fn() {
    await withProvider(`<!doctype html><title>x</title><h1>x</h1>`, async (page) => {
      await page.evaluate(() => {
        // deno-lint-ignore no-explicit-any
        (globalThis as any).__real = globalThis.open = (() => null) as any; // a blocked popup answers null
      });
      await page.evaluate(`(${popupWatch.toString()})("on")`);
      await page.evaluate(
        () => (globalThis.open("https://demo.test/secret?token=abc"), globalThis.open("about:blank")),
      );
      const w = await page.evaluate(`(${popupWatch.toString()})("off")`);
      assertEquals(w, { calls: 2, blocked: 2 });
      // deno-lint-ignore no-explicit-any
      assertEquals(await page.evaluate(() => globalThis.open === (globalThis as any).__real), true);
      assertEquals(await page.evaluate(`(${popupWatch.toString()})("off")`), null);
    });
  },
});

pwTest({
  name:
    "playwright sign-in: an account chooser that ignores the press is pressed once, then the run stops with chooser-no-effect (GitBook: 28 presses, five minutes)",
  ignore: !HAVE,
  async fn() {
    const dead =
      `<!doctype html><title>Choose an account</title><h1>Choose an account</h1><script>window.__n=0</script><ul><li>
      <div role=link tabindex=0 data-identifier="me@example.org" onclick="window.__n++">Someone me@example.org</div></li></ul>`;
    await withSite({ chooser: dead, consent: consent("x") }, async (page, fns) => {
      const t0 = Date.now();
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"], policy: ALLOW });
      assertEquals([r.ok, r.reason], [false, "chooser-no-effect"], JSON.stringify(r));
      assertEquals(await page.evaluate("window.__n"), 1, "the account row is pressed once");
      assert(Date.now() - t0 < 60000, "it stops in well under a minute");
      assertEquals(r.steps.filter((x: string) => /chooser\/clicked/.test(x)).length, 1);
    });
  },
});
