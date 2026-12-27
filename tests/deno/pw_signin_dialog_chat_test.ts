// Live: two first-time shapes through the Playwright sign-in loop on stand-in pages (needs Chrome and KEYSTAND_PW_CORE;
// skipped otherwise). No real site, mail or profile; example.org placeholders.
//  - Healthchecks.io's shape: a login page with a magic-link form AND a password form; a new account signs up in a dialog
//    the nav "Sign Up" opens (href="#" + data-target), which asks only an email and emails a sign-in link. Proven: the
//    password form is never typed into, the dialog's send is pressed once, the link is read and opened, signed in.
//  - Typebot's shape: /onboarding is a chat in an open shadow root whose first bubble is the terms with one "I agree";
//    the page's Skip stays greyed until the terms are accepted. Proven: "I agree" pressed once, then Skip, then the app.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { DENY_POLICY, loadSigninFns, type SigninPolicy, signInSSO } from "../../tools/pw_signin.ts";
import { magicLinkReader } from "../../tools/pw_gmail.ts";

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

const ALLOW: SigninPolicy = {
  ...DENY_POLICY,
  sign_in: true,
  sign_up: true,
  accept_terms: true,
  email_codes: true,
  magic_links: true,
};

// ---- Healthchecks.io's shape
const HC_LOGIN = `<!doctype html><title>Log In - Healthchecks.io</title>
<style>.modal{display:none;position:fixed;inset:0;z-index:10;background:#fff}.modal.in{display:block}</style>
<nav><a id=nav-sign-up href="#" data-toggle=modal data-target="#signup-modal"><span>Sign Up</span></a>
<a href="/accounts/login/">Log In</a></nav>
<main><h1>Log In to Healthchecks.io</h1>
<form id=magic-link-form method=post onsubmit="event.preventDefault();window.magicPress=(window.magicPress||0)+1">
<p>Enter your <strong>email address</strong>.</p><input type=email name=identity autocomplete=email>
<p>We will email you a magic log in link.</p><button type=submit>Email Me a Link</button></form>
<form id=login-form method=post onsubmit="event.preventDefault();window.loginPress=(window.loginPress||0)+1">
<p>Enter your <strong>email address</strong> and <strong>password</strong>.</p>
<input type=email name=email autocomplete=email id=login-email><input id=login-password type=password name=password>
<p><a href="#" data-toggle=modal data-target="#lost-password-modal">Lost your password?</a></p>
<button type=submit>Log In</button></form></main>
<div id=signup-modal class=modal><div class=modal-dialog><div class=modal-content><div class=modal-body>
<div class=title>Create Your Account</div><label for=signup-email>Enter your <strong>email address</strong>.</label>
<input type=email id=signup-email autocomplete=off><p>We will email you a magic log in link.</p>
<button id=signup-go>Email Me a Link</button><div id=signup-result></div></div></div></div></div>
<div id=lost-password-modal class=modal><h4>Lost Password?</h4><p>Account Settings, Set Password</p>
<button data-dismiss=modal>Got it</button></div>
<script>
for (const a of document.querySelectorAll('[data-toggle=modal]')) a.onclick = (e) => { e.preventDefault();
  document.querySelector(a.getAttribute('data-target')).classList.add('in'); };
document.getElementById('signup-go').onclick = () => {
  fetch('/accounts/signup/', { method: 'POST', body: document.getElementById('signup-email').value })
    .then((r) => r.text()).then((t) => { document.getElementById('signup-result').innerHTML = t; });
};
</script>`;
const GMAIL = (link: string, from = "noreply@hc.test") => {
  const at = new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  return `<!doctype html><title>Inbox - Gmail</title><body>Inbox <a aria-label="Google Account: Me (me@example.org)" href="#">me</a>
  <div role=main><table><tr class="zA"><td class="yW"><span email="${from}">Healthchecks</span></td>
  <td class="xW"><span title="${at}">now</span></td>
  <td><div class="xS"><span data-legacy-thread-id="abc123">Log in to Healthchecks.io</span></div></td></tr></table><div id=msg></div></div>
  <script>document.querySelector('.xS').onclick=()=>{
    document.getElementById('msg').innerHTML='<div role=listitem><span class="gD" email="${from}">Healthchecks</span><span class="g3" title="${at}">now</span><div class="a3s"><a href="${link}">Log In</a></div></div>';
  };</script></body>`;
};

pwTest({
  name:
    "playwright sign-up: a login page with a password form, the nav's sign-up dialog, one send press, the emailed link, signed in",
  ignore: !HAVE,
  async fn() {
    const plan = {
      domains: ["hc.test"],
      startUrl: "https://hc.test/accounts/login/",
      keysPage: "https://hc.test/projects/",
      loginPatterns: ["/accounts/login"],
    };
    const posts: string[] = [];
    let out: Any = null;
    let after: Any = null;
    await withPage({
      "https://hc.test/accounts/login/": HC_LOGIN,
      "https://hc.test/accounts/signup/": async (r: Any) => {
        posts.push(String(r.request().postData() ?? ""));
        await r.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<p class="text-success">Please check your email!</p>`,
        });
      },
      "https://hc.test/accounts/check_token/**":
        `<!doctype html><script>location='https://hc.test/projects/p1/checks/'</script>`,
      "https://hc.test/projects/**":
        `<!doctype html><title>My Project</title><nav><a href="/projects/p1/settings/">Settings</a></nav><h1>Checks</h1>`,
      "https://mail.google.com/**": (r: Any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: GMAIL("https://hc.test/accounts/check_token/me-example/abcdefghijklmnopqrstuvwx/"),
        }),
    }, async (page) => {
      await page.goto("https://hc.test/accounts/login/");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      const tab = () => page.context().newPage();
      out = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        providers: [],
        policy: ALLOW,
        emailRoute: true,
        mail: { from: "hc.test", since: 10, link: magicLinkReader(tab, fns, plan.domains, "me@example.org") },
      });
      out.url = page.url();
      after = await page.evaluate(() => ({ m: (window as Any).magicPress ?? 0, l: (window as Any).loginPress ?? 0 }))
        .catch(() => null);
    });
    assertEquals(out.ok, true, JSON.stringify(out));
    assertEquals(out.url, "https://hc.test/projects/p1/checks/");
    assertEquals(posts, ["me@example.org"], "the dialog's send pressed once, with the profile's email");
    assert(out.steps.some((x: string) => /signup-link\/clicked/.test(x)), JSON.stringify(out.steps));
    assert(out.steps.some((x: string) => /magic-link\/clicked/.test(x)), JSON.stringify(out.steps));
    // the login page's own forms (the password one included) were never submitted
    assert(!out.steps.some((x: string) => /autofill\/clicked/.test(x)));
    assert(after === null || (after.m === 0 && after.l === 0));
  },
});

pwTest({
  name: "playwright sign-up: without sign_up the password page stops; nothing is opened, typed or sent",
  ignore: !HAVE,
  async fn() {
    const plan = {
      domains: ["hc.test"],
      startUrl: "https://hc.test/accounts/login/",
      keysPage: "https://hc.test/projects/",
      loginPatterns: ["/accounts/login"],
    };
    const posts: string[] = [];
    let out: Any = null;
    let shown: Any = null;
    await withPage({
      "https://hc.test/accounts/login/": HC_LOGIN,
      "https://hc.test/accounts/signup/": async (r: Any) => {
        posts.push("x");
        await r.fulfill({ status: 200, contentType: "text/html", body: "<p>Please check your email!</p>" });
      },
    }, async (page) => {
      await page.goto("https://hc.test/accounts/login/");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      out = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        providers: [],
        policy: { ...ALLOW, sign_up: false },
        emailRoute: true,
        mail: { from: "hc.test", since: 10, link: () => Promise.resolve({ reason: "no-mail" }) },
      });
      shown = await page.evaluate(() => document.getElementById("signup-modal")!.classList.contains("in"));
    });
    assertEquals(out.ok, false);
    assertEquals(out.reason, "password-empty");
    assertEquals(posts, []);
    assertEquals(shown, false);
  },
});

// ---- Typebot's shape
const TB_ONBOARDING = (draw = 800) =>
  `<!doctype html><title>Typebot</title>
<div><button id=skip disabled onclick="location='https://tb.test/typebots'">Skip <svg aria-hidden=true width=8 height=8><title>icon</title></svg></button></div>
<div><typebot-standard id=host style="display:block;width:600px;height:400px"></typebot-standard></div>
<script>
window.agreed = 0;
const root = document.getElementById('host').attachShadow({ mode: 'open' });
setTimeout(() => {
  root.innerHTML = '<div class=chat><p>Before we start, please accept our <a href="https://tb.test/terms">Terms of Service</a> and <a href="https://tb.test/privacy">Privacy Policy</a>.</p><button id=agree>I agree</button></div>';
  root.getElementById('agree').onclick = () => {
    window.agreed++;
    root.querySelector('.chat').innerHTML = '<p>I agree</p><p>Great! What is your name?</p><input placeholder="Type your answer...">';
    setTimeout(() => { document.getElementById('skip').disabled = false; }, 300);
  };
}, ${draw});
</script>`;

pwTest({
  name:
    "playwright onboarding: a chat in a shadow root, its one 'I agree' pressed once, then the woken Skip, then the app",
  ignore: !HAVE,
  async fn() {
    const plan = {
      domains: ["tb.test"],
      startUrl: "https://tb.test/typebots",
      keysPage: "https://tb.test/typebots",
      loginPatterns: ["/signin"],
    };
    let out: Any = null;
    let agreed: Any = null;
    await withPage({
      "https://tb.test/onboarding": TB_ONBOARDING(),
      "https://tb.test/typebots":
        `<!doctype html><title>Typebots</title><h1>My typebots</h1><button>Settings &amp; Members</button>`,
    }, async (page) => {
      await page.goto("https://tb.test/onboarding");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      out = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        providers: ["google"],
        policy: ALLOW,
        signup: true,
      });
      out.url = page.url();
      if (out.url.endsWith("/onboarding")) agreed = await page.evaluate(() => (window as Any).agreed);
    });
    assert(out.steps.some((x: string) => /terms\/clicked/.test(x)), JSON.stringify(out));
    assert(out.steps.some((x: string) => /onboarding\/clicked/.test(x)), JSON.stringify(out));
    assertEquals(out.url, "https://tb.test/typebots", JSON.stringify(out));
    assertEquals(agreed, null);
  },
});

pwTest({
  name: "playwright onboarding: the chat's terms without accept_terms: nothing pressed, Skip stays greyed",
  ignore: !HAVE,
  async fn() {
    const plan = {
      domains: ["tb.test"],
      startUrl: "https://tb.test/typebots",
      keysPage: "https://tb.test/typebots",
      loginPatterns: ["/signin"],
    };
    let out: Any = null;
    let agreed: Any = null;
    await withPage({
      "https://tb.test/onboarding": TB_ONBOARDING(100),
      "https://tb.test/typebots": `<!doctype html><script>location='https://tb.test/onboarding'</script>`,
    }, async (page) => {
      await page.goto("https://tb.test/onboarding");
      const fns = await loadSigninFns(`${ROOT}/extension`);
      out = await signInSSO(page, plan, fns, {
        profile: "me@example.org",
        providers: ["google"],
        policy: { ...ALLOW, accept_terms: false },
        signup: true,
      });
      agreed = await page.evaluate(() => (window as Any).agreed).catch(() => null);
    });
    assert(!out.steps.some((x: string) => /terms\/clicked|onboarding\/clicked/.test(x)), JSON.stringify(out));
    assert(agreed === 0 || agreed === null, String(agreed));
  },
});
