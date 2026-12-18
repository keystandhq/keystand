// A new account's last screens that the sign-in routine has no route for, as seen on real sites on 2026-12-18 with a
// profile that had never been there (stand-in pages; needs Chrome and KEYSTAND_PW_CORE):
//   - Soniox: "Almost there! By clicking the 'Complete sign up' button, you will create an account and agree to ...
//     terms" with no box at all (the default path presses it once, with sign_up and accept_terms)
//   - Roboflow: "Confirm Your Account Info", one terms box over a disabled Continue (the reach loop, engine_loop on)
//   - Weaviate: a sign-in widget that draws nothing for over ten seconds (the routine waits instead of "no-route")
// Nothing here presses a create button: every run is a canary.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { getKey } from "../../tools/pw_get.ts";
import { DENY_POLICY, type SigninPolicy } from "../../tools/pw_signin.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const ALLOW: SigninPolicy = { ...DENY_POLICY, sign_in: true, sign_up: true, accept_terms: true };

// the groq recipe's keys page: a new account is sent to the sign-up's last step until that is done
const keys = (to: string) =>
  `<!doctype html><title>Keys</title><script>if (!localStorage.done) location.replace("${to}")</script>
<h1>API Keys</h1><button id=open>Create API Key</button>
<div id=dlg style="display:none"><input name="keyName"><button role="combobox" data-state="closed" id=cb>No expiration</button>
<div role="listbox" id=lb style="display:none"><div role=option id=o30>30 days (Jan 14)</div></div><button id=submit>Submit</button></div>
<script>const $=(i)=>document.getElementById(i);
if ($('open')) { $('open').onclick=()=>{$('dlg').style.display='block'};
$('cb').onclick=()=>{$('lb').style.display='block';$('cb').setAttribute('data-state','open')};
$('o30').onclick=()=>{$('lb').style.display='none';$('cb').setAttribute('data-state','closed');$('cb').textContent='30 days'}; }</script>`;

const ALMOST = `<!doctype html><title>Sign in</title><h1>Almost there!</h1>
<p>By clicking the "Complete sign up" button, you will create a Demo account and agree to Demo's
<a href="https://console.groq.com/terms">terms and conditions</a>.</p>
<button type=button id=go>Complete sign up</button>
<script>document.getElementById("go").onclick = () => {
  localStorage.presses = String(Number(localStorage.presses || 0) + 1); localStorage.done = "1"; location.href = "/keys"; };</script>`;

const CONFIRM = `<!doctype html><title>Login</title><h1>Confirm Your Account Info</h1>
<label><input type=checkbox id=tos> I agree to the <a href="/tos">Terms of Service</a>, <a href="/credit">Credit Terms</a> and
<a href="/privacy">Privacy Policy</a></label>
<label><input type=checkbox id=news> Send me product news and offers</label>
<button id=cancel>Cancel</button> <button id=go disabled>Continue</button>
<script>const t = document.getElementById("tos"), g = document.getElementById("go");
t.onchange = () => { g.disabled = !t.checked; };
document.getElementById("cancel").onclick = () => { localStorage.cancelled = "1"; };
g.onclick = () => { localStorage.presses = String(Number(localStorage.presses || 0) + 1);
  localStorage.news = String(document.getElementById("news").checked); localStorage.done = "1"; location.href = "/keys"; };</script>`;

// deno-lint-ignore no-explicit-any
type Any = any;
async function withPages(pages: Record<string, string>, fn: (session: Any, page: Any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const session = await launchFresh(dir);
  try {
    const page = session.page as Any;
    await page.context().route("https://console.groq.com/**", (r: Any) => {
      const path = new URL(r.request().url()).pathname;
      return r.fulfill({ status: 200, contentType: "text/html", body: pages[path] ?? pages["*"] });
    });
    await fn(session, page);
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
const get = (session: Any, policy: SigninPolicy, engineLoop: "on" | "off") =>
  getKey({
    site: "groq",
    label: "ks-test-groq",
    mode: "fresh",
    session,
    mint: false,
    profileEmail: "jane.doe@example.com",
    policy,
    engineLoop,
  });
const state = (page: Any) =>
  page.evaluate(() => ({
    presses: Number(localStorage.presses || 0),
    news: localStorage.news ?? null,
    cancelled: localStorage.cancelled ?? null,
  }));

for (
  const c of [
    { name: "pressed once with sign_up and accept_terms (engine loop off: the default path)", policy: ALLOW, ok: true },
    { name: "not pressed without accept_terms", policy: { ...ALLOW, accept_terms: false }, ok: false },
    { name: "not pressed without sign_up", policy: { ...ALLOW, sign_up: false }, ok: false },
  ]
) {
  pwTest({
    name: `playwright sign-up finish: a clickwrap "Complete sign up" with no box is ${c.name}`,
    ignore: !HAVE,
    async fn() {
      await withPages({ "/keys": keys("/signin/"), "*": ALMOST }, async (session, page) => {
        const r = await get(session, c.policy, "off");
        const got = await state(page);
        const why = JSON.stringify({ r, got, url: page.url() });
        if (c.ok) {
          assertEquals(got.presses, 1, why);
          assertEquals(r.status, "canary-ok", why);
          assert(r.signin?.some((x: string) => x.endsWith("terms/clicked")), why);
        } else {
          assertEquals(got.presses, 0, why);
          assertEquals(r.status, "signin-stopped", why);
          assertEquals(new URL(page.url()).pathname, "/signin/", why);
        }
      });
    },
  });
}

pwTest({
  name:
    "playwright sign-up finish: a page that only names the button, without saying the press agrees to terms, is not pressed",
  ignore: !HAVE,
  async fn() {
    const plain = ALMOST.replace(/<p>[\s\S]*?<\/p>/, "<p>One more step.</p>");
    await withPages({ "/keys": keys("/signin/"), "*": plain }, async (session, page) => {
      const r = await get(session, ALLOW, "off");
      const got = await state(page);
      assertEquals(got.presses, 0, JSON.stringify(r));
      assertEquals(r.status, "signin-stopped");
    });
  },
});

for (
  const c of [
    {
      name: "engine_loop on: the box is ticked, Continue pressed once, the marketing box left alone",
      loop: "on",
      policy: ALLOW,
      ok: true,
    },
    { name: "engine_loop off: nothing is touched", loop: "off", policy: ALLOW, ok: false },
    {
      name: "engine_loop on without accept_terms: nothing is touched",
      loop: "on",
      policy: { ...ALLOW, accept_terms: false },
      ok: false,
    },
    {
      name: "engine_loop on without sign_up: nothing is touched",
      loop: "on",
      policy: { ...ALLOW, sign_up: false },
      ok: false,
    },
  ] as const
) {
  pwTest({
    name: `playwright sign-up finish: one terms box over a disabled Continue, ${c.name}`,
    ignore: !HAVE,
    async fn() {
      await withPages({ "/keys": keys("/login"), "*": CONFIRM }, async (session, page) => {
        const r = await get(session, c.policy, c.loop);
        const got = await state(page);
        const why = JSON.stringify({ r, got, url: page.url() });
        assertEquals(got.cancelled, null, why);
        if (c.ok) {
          assertEquals(got, { presses: 1, news: "false", cancelled: null }, why);
          assertEquals(r.status, "canary-ok", why);
          assert(r.signin?.includes("site -> terms/clicked"), why);
          assert(r.signin?.some((x: string) => x.startsWith("reach -> ended")), why);
        } else {
          assertEquals(got.presses, 0, why);
          assert(r.status === "signin-stopped" || r.status === "needs-login", why);
          assertEquals(
            await page.evaluate(() => (document.getElementById("tos") as HTMLInputElement | null)?.checked ?? false),
            false,
            why,
          );
        }
      });
    },
  });
}
