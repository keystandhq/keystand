// Live: the Playwright runner and an emailed code or sign-in link (needs Chrome and KEYSTAND_PW_CORE; skipped otherwise).
// Stand-in pages and a fake Gmail page; no real site, mail or profile. What is proven: a code prompt that shows after the
// create press is filled without a second create press; a missing, refused or unread code is the person's (the create press
// is never repeated); with the setting off nothing is read; a sign-in link is followed only with magic_links on and only
// on the recipe's domains.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { DENY_POLICY, loadSigninFns, type SigninPolicy, signInSSO } from "../../tools/pw_signin.ts";
import { emailCodeReader, magicLinkReader } from "../../tools/pw_gmail.ts";
import { errorFor } from "../../tools/pw_job.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

// deno-lint-ignore no-explicit-any
type Any = any;

async function withPage(
  routes: Record<string, string | ((r: Any) => Promise<void> | void)>,
  fn: (page: Any) => Promise<void>,
) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as Any).context();
    for (const [url, h] of Object.entries(routes)) {
      await ctx.route(
        url,
        (r: Any) => typeof h === "string" ? r.fulfill({ status: 200, contentType: "text/html", body: h }) : h(r),
      );
    }
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const clerkPlan = () =>
  planRecipe({
    format: "keystand.recipe/2",
    site: "clerk",
    domains: ["clerk.test"],
    startUrl: "https://clerk.test/keys",
    loginPatterns: ["/login"],
    steps: [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
      { type: "customStep", name: "keystand.gmailCode", parameters: { from: "clerk.test", since: 15, want: "code" } },
      { type: "customStep", name: "keystand.fill", parameters: { selectors: [["input"]], value: "{code}" } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sk_", reveal: { text: "Show key" } } },
    ],
    // deno-lint-ignore no-explicit-any
  } as any);

// the create press counts itself (in localStorage, which a reload keeps); a code prompt opens after it; 123456 is the one good code
const MINT_PAGE = `<!doctype html><title>t</title><button id=mk>Create key</button><div id=v style="display:none">
  <input aria-label="Enter verification code"><div id=o></div></div>
  <script>
  mk.onclick=()=>{localStorage.presses=Number(localStorage.presses||0)+1;v.style.display='block'};
  document.querySelector('input').oninput=(e)=>{
    if(e.target.value==='123456') o.innerHTML='<button id=rv>Show key</button><span id=k></span>';
    else e.target.setAttribute('aria-invalid','true'); };
  document.addEventListener('click',(e)=>{ if(e.target.id==='rv') document.getElementById('k').textContent='sk_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'; });</script>`;

const presses = (page: Any): Promise<number> => page.evaluate(() => Number(localStorage.presses || 0));
const fresh = async (page: Any) => {
  await page.goto("https://clerk.test/keys");
  await page.evaluate(() => localStorage.setItem("presses", "0"));
};

pwTest({
  name: "playwright mail: a code prompt after the create press is filled, the key read, create pressed once",
  ignore: !HAVE,
  async fn() {
    await withPage({ "https://clerk.test/**": MINT_PAGE }, async (page) => {
      await fresh(page);
      const asked: unknown[] = [];
      const r = await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: (q) => (asked.push(q), Promise.resolve("123456")),
      });
      assertEquals(r.status, "minted");
      assertEquals(r.human, undefined);
      assertEquals(await presses(page), 1);
      assertEquals(asked.length, 1);
      assert(!JSON.stringify(r).includes("Zz9Yy8Xx"));
    });
  },
});

pwTest({
  name:
    "playwright mail: no code, a refused code, or mail kept closed is the person's, and create is never pressed twice",
  ignore: !HAVE,
  async fn() {
    await withPage({ "https://clerk.test/**": MINT_PAGE }, async (page) => {
      await fresh(page);
      let r = await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: () => Promise.resolve(null),
      });
      assertEquals([r.status, r.human], ["error", "email-code"]);
      assertEquals(await presses(page), 1);
      await fresh(page);
      r = await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: () => Promise.resolve("999999"),
      });
      assertEquals([r.status, r.human], ["error", "email-code-rejected"]);
      assertEquals(await presses(page), 1);
      // setting off: no reader is given, so there is nothing that could read mail
      await fresh(page);
      r = await runPlan(page, clerkPlan(), { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals([r.status, r.human], ["error", "email-code"]);
      assertEquals(await presses(page), 1);
      assertEquals(r.takeKey(), null);
    });
    // what the helper sees: a person's step, not a retry, and it says the create was pressed
    const e = errorFor("error", "x", 3, false, { human: "email-code" });
    assertEquals(e.errorInfo.kind, "needs-login");
    assert(/already pressed/.test(e.error));
  },
});

// ---- the sign-in link ----
const GMAIL = (link: string, from = "hello@demo.test") =>
  `<!doctype html><title>Inbox</title><body>Inbox
  <table><tr class="zA"><td class="yW"><span email="${from}">Demo</span></td>
  <td><div class="xS"><span data-legacy-thread-id="abc123">Sign in to Demo</span></div></td></tr></table>
  <div id=msg></div>
  <script>document.querySelector('.xS').onclick=()=>{
    document.getElementById('msg').innerHTML='<div role=listitem><span class="gD" email="${from}">Demo</span><div class="a3s"><a href="${link}">Sign in to Demo</a></div></div>';
  };</script></body>`;
const LOGIN = `<!doctype html><title>Sign in</title><h1>Sign in</h1>
  <form onsubmit="event.preventDefault();document.body.innerHTML='<p>We have emailed you a sign-in link. Check your inbox for the link.</p>'">
  <input type=email name=email><button type=submit>Send me a magic link</button></form>`;
const KEYS = `<!doctype html><title>Keys</title><h1>API Keys</h1><button>New key</button>`;
const plan = {
  domains: ["demo.test"],
  startUrl: "https://demo.test/keys",
  keysPage: "https://demo.test/keys",
  loginPatterns: ["/login"],
};
const ALLOW: SigninPolicy = { ...DENY_POLICY, sign_in: true, sign_up: true, accept_terms: true };

async function linkRun(link: string, policy: SigninPolicy) {
  let mailLooks = 0;
  let out: Any = null;
  await withPage({
    "https://demo.test/login": LOGIN,
    "https://demo.test/keys": KEYS,
    "https://demo.test/magic*": `<!doctype html><script>location='https://demo.test/keys'</script>`,
    "https://evil.test/**": `<!doctype html><title>evil</title>`,
    "https://mail.google.com/**": (r: Any) => {
      mailLooks++;
      return r.fulfill({ status: 200, contentType: "text/html", body: GMAIL(link) });
    },
  }, async (page) => {
    await page.goto("https://demo.test/login");
    const fns = await loadSigninFns(`${ROOT}/extension`);
    const tab = () => page.context().newPage();
    out = await signInSSO(page, plan, fns, {
      profile: "me@example.org",
      providers: [],
      policy,
      emailRoute: true,
      mail: {
        from: "demo.test",
        since: 10,
        ...(policy.email_codes ? { code: emailCodeReader(tab, fns.signInGmailRows.toString(), 0, plan.domains) } : {}),
        ...(policy.magic_links ? { link: magicLinkReader(tab, fns, 0, plan.domains) } : {}),
      },
    });
    out.url = page.url();
  });
  return { ...out, mailLooks };
}

pwTest({
  name: "playwright mail: a sign-in link from the site's own mail signs in with magic_links on",
  ignore: !HAVE,
  async fn() {
    const r = await linkRun("https://demo.test/magic?token=t1", { ...ALLOW, magic_links: true });
    assertEquals(r.ok, true, JSON.stringify(r));
    assertEquals(r.url, "https://demo.test/keys");
    assert(r.steps.some((x: string) => /magic-link\/clicked/.test(x)));
  },
});

pwTest({
  name: "playwright mail: with magic_links off the link route stops and no mail is looked at",
  ignore: !HAVE,
  async fn() {
    const r = await linkRun("https://demo.test/magic?token=t1", { ...ALLOW, email_codes: true });
    assertEquals(r.ok, false);
    assertEquals(r.mailLooks, 0);
    assertEquals(r.url, "https://demo.test/login");
  },
});

pwTest({
  name: "playwright mail: a sign-in link to another domain is refused and never opened",
  ignore: !HAVE,
  async fn() {
    const r = await linkRun("https://evil.test/signin?token=t1", { ...ALLOW, magic_links: true });
    assertEquals(r.ok, false);
    assertEquals(r.reason, "link-off-domain");
    assert(r.mailLooks > 0);
    assertEquals(r.url, "https://demo.test/login"); // still the sign-in page
  },
});
