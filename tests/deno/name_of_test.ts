// nameOf(): one function that names any control. Unit tests on plain fake elements (no browser), and, with
// KEYSTAND_PW_CORE (and KEYSTAND_PW_ALL=1), the page-side finder and the sign-in last-resort tier on stand-in pages.
// deno-lint-ignore-file no-explicit-any
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { nameOf, tagNamed } from "../../src/playwright/name_of.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { DENY_POLICY, loadSigninFns, signInSSO } from "../../tools/pw_signin.ts";

type Fake = {
  text?: string;
  attrs?: Record<string, string>;
  kids?: Record<string, Fake>; // selector -> the inner element
};
const fake = (f: Fake): any => ({
  innerText: f.text ?? "",
  textContent: f.text ?? "",
  getAttribute: (a: string) => f.attrs?.[a] ?? null,
  querySelector: (s: string) => f.kids?.[s] ? fake(f.kids[s]) : null,
});

Deno.test("nameOf: visible text wins over everything else", () => {
  assertEquals(
    nameOf(fake({ text: "  Continue   with Google ", attrs: { "aria-label": "other" } })),
    "Continue with Google",
  );
});
Deno.test("nameOf: an icon-only button is named by aria-label, then <img alt>, then svg title, then inner aria-label/title", () => {
  assertEquals(nameOf(fake({ attrs: { "aria-label": "Sign in with Google" } })), "Sign in with Google");
  assertEquals(nameOf(fake({ kids: { "img[alt]": { attrs: { alt: "Google" } } } })), "Google");
  assertEquals(nameOf(fake({ kids: { "svg title": { text: "Google logo" } } })), "Google logo");
  assertEquals(nameOf(fake({ kids: { "[aria-label]": { attrs: { "aria-label": "Google icon" } } } })), "Google icon");
  assertEquals(nameOf(fake({ kids: { "[title]": { attrs: { title: "Trash" } } } })), "Trash");
});
Deno.test("nameOf: href host and path words (no query, no hash), then data-testid, the class word last", () => {
  assertEquals(
    nameOf(fake({ attrs: { href: "https://accounts.example.com/auth/google?state=abc123&x=1#frag" } })),
    "accounts example auth google",
  );
  assertEquals(nameOf(fake({ attrs: { href: "/auth/google" } })), "auth google");
  assertEquals(
    nameOf(fake({ attrs: { "data-testid": "social-button-google", class: "btn" } })),
    "social button google",
  );
  assertEquals(nameOf(fake({ attrs: { class: "cl-socialButtonsBlockButton" } })), "cl social Buttons Block Button");
  assertEquals(nameOf(fake({})), "");
});

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
async function withPage(html: string, fn: (page: any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    await (s.page as any).setContent(html);
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
const GOOGLE = /\b(google)\b/i;
const ICON = { scope: null, re: GOOGLE, iconOnly: true, ctl: /\b(continue|sign ?in|log ?in|sign ?up|auth)\b/i };
const SVG = `<svg width=20 height=20><rect width=20 height=20 /></svg>`;

pwTest({
  name:
    "nameOf finder: Clerk's icon-only Google button is found by img alt, svg title, aria-label and href /auth/google",
  ignore: !HAVE,
  async fn() {
    const cases = {
      "img alt":
        `<button id=g><img alt="Google" width=20 height=20 src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></button>`,
      "svg title":
        `<button id=g><svg width=20 height=20><title>Google</title><rect width=20 height=20 /></svg></button>`,
      "aria-label": `<button id=g aria-label="Sign in with Google">${SVG}</button>`,
      "href": `<a id=g href="/auth/google">${SVG}</a>`,
    };
    for (const [how, btn] of Object.entries(cases)) {
      await withPage(`<h1>Sign in</h1><button id=other aria-label="GitHub">${SVG}</button>${btn}`, async (page) => {
        assertEquals(await tagNamed(page, ICON), 1, how);
        assertEquals(await page.locator("[data-ks-named-ctl]").getAttribute("id"), "g", how);
      });
    }
  },
});

pwTest({
  name: "nameOf finder: two matching controls, or a text button about something else, is no pick",
  ignore: !HAVE,
  async fn() {
    await withPage(
      `<button aria-label="Google">${SVG}</button><button aria-label="Google">${SVG}</button>`,
      async (page) => {
        assertEquals(await tagNamed(page, ICON), 2);
        assertEquals(await page.locator("[data-ks-named-ctl]").count(), 0);
      },
    );
    await withPage(`<a href="https://docs.google.com/">Open Google Docs</a>`, async (page) => {
      assertEquals(await tagNamed(page, ICON), 0);
    });
  },
});

pwTest({
  name: "nameOf: a button the old rules matched still matches the same one (the last-resort tier is not reached)",
  ignore: !HAVE,
  async fn() {
    // the old locator (a role name) finds the text button; the nameOf tier would find the icon-only one: only the old one is used
    await withPage(
      `<button id=old>Continue with Google</button><button id=icon aria-label="Google">${SVG}</button>`,
      async (page) => {
        const old = page.getByRole("button", { name: /\b(google)\b/i }).filter({ visible: true });
        assertEquals(await old.count(), 2); // today's rule is not exactly-one here: it refuses, the tier is for count 0 only
      },
    );
    await withPage(`<button id=old>Continue with Google</button>${SVG}`, async (page) => {
      const old = page.getByRole("button", { name: /\b(google)\b/i }).filter({ visible: true });
      assertEquals(await old.count(), 1);
      assertEquals(await old.first().getAttribute("id"), "old");
      // the page-side tier excludes a control with its own text that is not sign-in words: here "Continue with" qualifies,
      // and it names the same control
      assertEquals(await tagNamed(page, ICON), 1);
      assertEquals(await page.locator("[data-ks-named-ctl]").getAttribute("id"), "old");
    });
  },
});

pwTest({
  name: "playwright sign-in: an icon-only Google link (svg, href /auth/google) is pressed as the last resort",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      const ctx = (s.page as any).context();
      const html = (b: string) => (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: b });
      await ctx.route(
        "https://demo.test/login",
        html(
          `<!doctype html><title>Sign in</title><h1>Sign in</h1><a id=g href="/auth/google"><svg width=20 height=20><rect width=20 height=20 /></svg></a>`,
        ),
      );
      await ctx.route(
        "https://demo.test/auth/google",
        (r: any) => r.fulfill({ status: 302, headers: { location: "https://demo.test/keys" }, body: "" }),
      );
      await ctx.route("https://demo.test/keys", html(`<!doctype html><title>Keys</title><h1>API Keys</h1>`));
      await s.page.goto("https://demo.test/login");
      const plan = {
        domains: ["demo.test"],
        startUrl: "https://demo.test/keys",
        keysPage: "https://demo.test/keys",
        loginPatterns: ["/login"],
      };
      const r = await signInSSO(s.page as any, plan, await loadSigninFns(`${ROOT}/extension`), {
        profile: "me@example.org",
        providers: ["google"],
        policy: { ...DENY_POLICY, sign_in: true, sign_up: true },
      });
      assert(r.ok, JSON.stringify(r));
      assertEquals((s.page as any).url(), "https://demo.test/keys");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
