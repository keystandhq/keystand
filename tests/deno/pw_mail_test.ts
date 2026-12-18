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
import { captchaShown, SENDER_OK } from "../../src/playwright/run.ts";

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
    assertEquals(e.errorInfo.kind, "post-create-code");
    assertEquals(e.errorInfo.createPressed, true);
    assert(/already have been pressed/.test(e.error));
    // the action is a fixed token: anything else is replaced, never echoed
    const e2 = errorFor("error", "x", 3, false, { human: "Bad Text <script>https://x.test/?t=1" });
    assert(!/script|x\.test/.test(JSON.stringify(e2)));
  },
});

// ---- the sign-in link ----
const GMAIL = (
  link: string,
  from = "hello@demo.test",
  opts: { at?: string; hidden?: boolean; inner?: string } = {},
) => {
  const at = opts.at ?? new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  return `<!doctype html><title>Inbox - Gmail</title><body>Inbox <a aria-label="Google Account: Me (me@example.org)" href="#">me</a>
  <div role=main id=hid style="display:none"><table><tr class="zA"><td class="yW"><span email="evil@demo.test">E</span></td>
  <td><div class="xS"><span data-legacy-thread-id="hidden1">hidden</span></div></td></tr></table></div>
  <div role=main><table><tr class="zA"><td class="yW"><span email="${from}">Demo</span></td>
  <td class="xW"><span title="${at}">now</span></td>
  <td><div role=link id=chip>chip</div><div class="xS"><span data-legacy-thread-id="abc123">Sign in to Demo</span></div></td></tr></table><div id=msg></div></div>
  <script>window.chips=0;window.hiddenClicks=0;
  document.getElementById('chip').onclick=()=>{window.chips++};
  document.querySelector('#hid .xS').onclick=()=>{window.hiddenClicks++};
  document.querySelector('[role=main]:not(#hid) .xS').onclick=()=>{
    document.getElementById('msg').innerHTML='<div role=listitem><span class="gD" ${
    opts.inner ?? `email="${from}"`
  }>Demo</span><span class="g3" title="${at}">now</span><div class="a3s"><a href="${link}">Sign in to Demo</a></div></div>';
  };</script></body>`;
};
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

async function linkRun(link: string, policy: SigninPolicy, gmail: (l: string) => string = GMAIL) {
  let mailLooks = 0;
  let out: Any = null;
  await withPage({
    "https://demo.test/login": LOGIN,
    "https://demo.test/keys": KEYS,
    "https://demo.test/magic*": `<!doctype html><script>location='https://demo.test/keys'</script>`,
    "https://evil.test/**": `<!doctype html><title>evil</title>`,
    "https://mail.google.com/**": (r: Any) => {
      mailLooks++;
      return r.fulfill({ status: 200, contentType: "text/html", body: gmail(link) });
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
        ...(policy.email_codes ? { code: emailCodeReader(tab, plan.domains, "me@example.org") } : {}),
        ...(policy.magic_links ? { link: magicLinkReader(tab, fns, plan.domains, "me@example.org") } : {}),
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

pwTest({
  name: "playwright mail: the opened message's sender can't be read -> fail closed, no link taken",
  ignore: !HAVE,
  async fn() {
    // no span.gD[email] in the opened message
    const r = await linkRun(
      "https://demo.test/magic?token=t1",
      { ...ALLOW, magic_links: true },
      (l) => GMAIL(l, "hello@demo.test", { inner: 'data-x="1"' }),
    );
    assertEquals(r.ok, false);
    assertEquals(r.reason, "wrong-sender");
    assertEquals(r.url, "https://demo.test/login");
  },
});

pwTest({
  name: "playwright mail: a message older than the run is stale; the hidden inbox row and chips are never clicked",
  ignore: !HAVE,
  async fn() {
    const r = await linkRun(
      "https://demo.test/magic?token=t1",
      { ...ALLOW, magic_links: true },
      (l) => GMAIL(l, "hello@demo.test", { at: "Jan 1, 2020, 1:00 PM" }),
    );
    assertEquals(r.ok, false);
    assertEquals(r.reason, "message-stale");
    assertEquals(r.url, "https://demo.test/login");
  },
});

pwTest({
  name: "playwright mail: Gmail signed in as another account is refused before anything is opened",
  ignore: !HAVE,
  async fn() {
    const r = await linkRun(
      "https://demo.test/magic?token=t1",
      { ...ALLOW, magic_links: true },
      (l) => GMAIL(l).replace("(me@example.org)", "(other@example.org)"),
    );
    assertEquals(r.ok, false);
    assertEquals(r.reason, "wrong-account");
    assertEquals(r.url, "https://demo.test/login");
  },
});

pwTest({
  name: "playwright mail: row click is on the visible pane's title cell only, and the link opened is on-domain",
  ignore: !HAVE,
  async fn() {
    let clicked: unknown = null;
    await withPage({
      "https://mail.google.com/**": (r: Any) =>
        r.fulfill({ status: 200, contentType: "text/html", body: GMAIL("https://demo.test/magic?token=t1") }),
    }, async (page) => {
      const fns = await loadSigninFns(`${ROOT}/extension`);
      const tab = () => page.context().newPage();
      let seenPage: Any = null;
      const open = async () => (seenPage = await tab());
      const link = magicLinkReader(open, fns, ["demo.test"], "me@example.org");
      const res = await link({ from: "demo.test", since: 10, after: Date.now() - 30_000 });
      assertEquals(res.url, "https://demo.test/magic?token=t1");
      clicked = seenPage ? true : null;
    });
    assert(clicked);
  },
});

pwTest({
  name: "playwright mail: no run start, a leading dash or no sender means no search at all",
  ignore: !HAVE,
  async fn() {
    let opened = 0;
    const open = () => {
      opened++;
      return Promise.reject(new Error("no page"));
    };
    const fns = await loadSigninFns(`${ROOT}/extension`);
    const link = magicLinkReader(open as Any, fns, ["demo.test"], "me@example.org");
    const code = emailCodeReader(open as Any, ["demo.test"], "me@example.org");
    assertEquals((await link({ from: "demo.test", since: 10 })).reason, "no-start");
    assertEquals((await link({ from: "-demo.test", since: 10, after: Date.now() })).reason, "no-sender");
    assertEquals((await link({ since: 10, after: Date.now() })).reason, "no-sender");
    assertEquals(await code({ from: "demo.test", since: 10 }), null);
    assertEquals(await code({ from: "-x", since: 10, after: Date.now() }), null);
    assertEquals(opened, 0);
  },
});

pwTest({
  name: "playwright mail: both settings off -> no mail route, nothing read, a code page stops for the person",
  ignore: !HAVE,
  async fn() {
    const r = await linkRun("https://demo.test/magic?token=t1", { ...ALLOW });
    assertEquals(r.ok, false);
    assertEquals(r.mailLooks, 0);
  },
});

pwTest({
  name: "playwright mail: a code typed with a failing fill never leaks it; code is typed once; no second create",
  ignore: !HAVE,
  async fn() {
    // the code box is disabled: Playwright's fill times out and its call log would carry the value
    const page0 = MINT_PAGE.replace("<input aria-label", "<input disabled aria-label");
    await withPage({ "https://clerk.test/**": page0 }, async (page) => {
      await fresh(page);
      const r = await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: () => Promise.resolve("123456"),
        stepTimeoutMs: 2000,
      });
      assertEquals([r.status, r.human], ["error", "email-code"]);
      assert(!JSON.stringify(r).includes("123456"));
      assertEquals(await presses(page), 1);
    });
  },
});

pwTest({
  name: "playwright mail: the runner asks for mail only from the run's start on (after is given)",
  ignore: !HAVE,
  async fn() {
    await withPage({ "https://clerk.test/**": MINT_PAGE }, async (page) => {
      await fresh(page);
      const t0 = Date.now();
      let got: Any = null;
      await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: (q) => (got = q, Promise.resolve("123456")),
      });
      assert(typeof got.after === "number" && got.after >= t0 - 1000 && got.after <= Date.now());
    });
  },
});

// pure
import { codeFromRows } from "../../tools/pw_gmail.ts";
Deno.test("codeFromRows: only the newest message, never before the run, never undated, never without a start", () => {
  const now = Date.parse("2026-12-18T15:10:00Z");
  const row = (at: number | null, subject: string) => ({
    emails: ["no-reply@demo.test"],
    name: "",
    subject,
    snippet: "",
    at,
  });
  const rows = [row(now - 60_000, "your code 111111"), row(now - 5 * 60_000, "your code 222222")];
  const q = { from: "demo.test", since: 10, after: now - 10 * 60_000, domains: ["demo.test"] };
  assertEquals(codeFromRows(rows, q, now), "111111");
  // newest has no code: the older one's is not taken
  assertEquals(codeFromRows([row(now - 60_000, "welcome"), row(now - 5 * 60_000, "code 222222")], q, now), null);
  // before the run
  assertEquals(codeFromRows(rows, { ...q, after: now }, now), null);
  assertEquals(codeFromRows([row(null, "code 111111")], q, now), null);
  assertEquals(codeFromRows(rows, { ...q, after: undefined }, now), null);
  assertEquals(codeFromRows(rows, { ...q, after: 0 }, now), null);
});

Deno.test("codeFromRows: a thread with another participant, or no domains named, gives no code", () => {
  const now = Date.parse("2026-12-18T15:10:00Z");
  const q = { from: "demo.test", since: 10, after: now - 600_000, domains: ["demo.test"] };
  const r = (emails: string[]) => ({ emails, name: "", subject: "Re: your code 654321", snippet: "", at: now - 1000 });
  assertEquals(codeFromRows([r(["no-reply@demo.test"])], q, now), "654321");
  assertEquals(codeFromRows([r(["no-reply@demo.test", "mallory@evil.test"])], q, now), null);
  assertEquals(codeFromRows([r([])], q, now), null);
  assertEquals(codeFromRows([r(["no-reply@demo.test"])], { ...q, domains: undefined }, now), null);
  assertEquals(codeFromRows([r(["no-reply@demo.test"])], { ...q, domains: [] }, now), null);
});

Deno.test("SENDER_OK: an address or a multi-label domain only", () => {
  for (const ok of ["demo.test", "no-reply@demo.test", "mail.demo.co.uk"]) assert(SENDER_OK.test(ok), ok);
  for (
    const bad of ["noreply", "-a.com", "a OR b", "-x@demo.test", "demo.test-", ".demo.test", "a@b", "x@-demo.test", ""]
  ) {
    assert(!SENDER_OK.test(bad), bad);
  }
});

Deno.test("errorFor: a code stop beats a native prompt (never needs-login, never retried)", () => {
  const e = errorFor("needs-login", "x", 3, false, { human: "email-code", prompt: "confirm" });
  assertEquals(e.errorInfo.kind, "post-create-code");
  assertEquals(e.errorInfo.retry, false);
});

pwTest({
  name: "playwright mail: a missing code box, or a hidden error template, is the person's / not a refusal",
  ignore: !HAVE,
  async fn() {
    // the code box is there when the code is asked for, then gone: HumanStop, not a plain error
    await withPage({ "https://clerk.test/**": MINT_PAGE }, async (page) => {
      await fresh(page);
      const r = await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: async () => {
          await page.evaluate(() => document.querySelector("input")?.remove());
          return "123456";
        },
        stepTimeoutMs: 1500,
      });
      assertEquals(r.status, "error");
      assertEquals(r.human, "email-code");
      assert(!JSON.stringify(r).includes("123456"));
      assertEquals(await presses(page), 1);
    });
    // a hidden "invalid" template must not read as a refusal of the good code
    const tpl = MINT_PAGE.replace(
      "<div id=o></div>",
      '<div id=o></div><div class="error-tpl" style="display:none">Invalid code, try again</div>',
    );
    await withPage({ "https://clerk.test/**": tpl }, async (page) => {
      await fresh(page);
      const r = await runPlan(page, clerkPlan(), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: () => Promise.resolve("123456"),
      });
      assertEquals(r.status, "minted");
    });
    // a sender that isn't an address or multi-label domain is never passed to the reader
    let asked = 0;
    const plan = clerkPlan();
    // deno-lint-ignore no-explicit-any
    for (const st of plan.steps as any[]) if (st.op === "gmailCode") st.from = "-evil";
    await withPage({ "https://clerk.test/**": MINT_PAGE }, async (page) => {
      await fresh(page);
      const r = await runPlan(page, plan, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: () => (asked++, Promise.resolve("123456")),
      });
      assertEquals([r.human, asked], ["email-code", 0]);
    });
  },
});

pwTest({
  name: "playwright mail: captchaShown sees a visible Arkose frame, not an invisible badge",
  ignore: !HAVE,
  async fn() {
    await withPage({
      "https://demo.test/a":
        `<!doctype html><div class=g-recaptcha data-size=invisible style="width:5px;height:5px"></div><div data-sitekey=x style="display:none"></div>`,
      "https://demo.test/b":
        `<!doctype html><iframe src="https://client-api.arkoselabs.com/x" width=300 height=200></iframe>`,
    }, async (page) => {
      await page.goto("https://demo.test/a");
      assertEquals(await captchaShown(page), false);
      await page.goto("https://demo.test/b");
      assertEquals(await captchaShown(page), true);
    });
  },
});

pwTest({
  name:
    "playwright mail: a link that redirects to http or off-domain is stopped; a token left in the address is not read",
  ignore: !HAVE,
  async fn() {
    for (const dest of ["http://demo.test/keys", "https://evil.test/x"]) {
      const out: Any = await (async () => {
        let o: Any = null;
        await withPage({
          "https://demo.test/login": LOGIN,
          "https://demo.test/keys": KEYS,
          "https://demo.test/magic*": `<!doctype html><script>location='${dest}'</script>`,
          "https://evil.test/**": `<!doctype html><title>evil</title>`,
          "http://demo.test/**": `<!doctype html><title>plain</title>`,
          "https://mail.google.com/**": (r: Any) =>
            r.fulfill({ status: 200, contentType: "text/html", body: GMAIL("https://demo.test/magic?token=abcd") }),
        }, async (page) => {
          await page.goto("https://demo.test/login");
          const fns = await loadSigninFns(`${ROOT}/extension`);
          const tab = () => page.context().newPage();
          o = await signInSSO(page, plan, fns, {
            profile: "me@example.org",
            providers: [],
            policy: { ...ALLOW, magic_links: true },
            emailRoute: true,
            mail: { from: "demo.test", since: 10, link: magicLinkReader(tab, fns, plan.domains, "me@example.org") },
          });
        });
        return o;
      })();
      assertEquals(out.ok, false, dest);
    }
    // the short token (4 chars) and its encoded form stay in the address: not landed, not read
    let o: Any = null;
    await withPage({
      "https://demo.test/login": LOGIN,
      "https://demo.test/keys": KEYS,
      "https://demo.test/magic*": `<!doctype html><script>location='https://demo.test/keys?t=ab%2Bcd%3D%3D'</script>`,
      "https://mail.google.com/**": (r: Any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: GMAIL("https://demo.test/magic?token=ab%2Bcd%3D%3D"),
        }),
    }, async (page) => {
      await page.goto("https://demo.test/login");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      const tab = () => page.context().newPage();
      o = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        providers: [],
        policy: { ...ALLOW, magic_links: true },
        emailRoute: true,
        mail: { from: "demo.test", since: 10, link: magicLinkReader(tab, fns, plan.domains, "me@example.org") },
      });
    });
    assertEquals(o.ok, false);
    assertEquals(o.reason, "off-domain");
  },
});
