// Live: Google sign-in through Playwright on stand-in pages (needs Chrome and KEYSTAND_PW_CORE; skipped otherwise). The pages
// mimic the three steps: the site's button, Google's account chooser, Google's consent screen.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { loadSigninFns, signInSSO } from "../../tools/pw_signin.ts";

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
const KEYS = `<!doctype html><title>Keys</title><h1>API Keys</h1>`;

// deno-lint-ignore no-explicit-any
async function withSite(pages: { chooser: string; consent: string }, fn: (page: any, fns: any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const ctx = (s.page as any).context();
    const html = (b: string) => (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: b });
    await ctx.route("https://demo.test/login", html(SITE_LOGIN));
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

Deno.test({
  name: "playwright sign-in: the site's Google button, the profile's own account, basic consent, back on the site",
  ignore: !HAVE,
  async fn() {
    await withSite({
      chooser: chooser("me@example.org"),
      consent: consent(
        "To continue, Google will share your name, email address, language preference, and profile picture with Demo.",
      ),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org", providers: ["google"] });
      assert(r.ok, JSON.stringify(r));
      assertEquals(page.url(), "https://demo.test/keys");
    });
  },
});

Deno.test({
  name: "playwright sign-in: broad consent stops it; a chooser without the profile's account stops it",
  ignore: !HAVE,
  async fn() {
    await withSite({
      chooser: chooser("me@example.org"),
      consent: consent("Demo wants to see, edit, create, and delete all of your Google Drive files."),
    }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org" });
      assertEquals(r.ok, false);
      assert(/consent/.test(r.reason ?? ""), JSON.stringify(r));
      assertEquals(new URL(page.url()).pathname !== "/keys", true);
    });
    await withSite({ chooser: chooser("someone-else@example.org"), consent: consent("x") }, async (page, fns) => {
      const r = await signInSSO(page, plan, fns, { profile: "me@example.org" });
      assertEquals(r.ok, false);
      assert(/chooser/.test(r.reason ?? ""), JSON.stringify(r));
    });
  },
});
