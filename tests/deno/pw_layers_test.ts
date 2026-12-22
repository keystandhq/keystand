// The Playwright runner's awareness of layers (src/playwright/layers.ts): popups and new tabs, native dialogs, open dialogs,
// consent banners, promo modals, frames, frame chains, and the report of what covered a control. Live Chromium on stand-in
// pages (no network, no real site); skipped without a browser (KEYSTAND_PW_LIVE=1).
import { pwTest } from "./_pw_tier.ts";
import { declineBanners, keepInTab, type LayerPage, watchLayers } from "../../src/playwright/layers.ts";
import { assert, assertEquals } from "./_assert.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { cleanLayers, layersWords } from "../../src/core/layers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

// deno-lint-ignore no-explicit-any
type Any = any;

const plan = (steps: Any[]) =>
  planRecipe({
    format: "keystand.recipe/2",
    site: "layerdemo",
    domains: ["demo.test"],
    startUrl: "https://demo.test/keys",
    keysPage: "https://demo.test/keys",
    steps,
  } as Any);
const click = (t: string) => ({ type: "click", selectors: [[`text/${t}`]] });
const mint = (t: string) => ({ type: "customStep", name: "keystand.mint", parameters: { selectors: [[`text/${t}`]] } });

/** `pages`: path -> html for https://demo.test and https://evil.test. Calls fn with the page and the browser context. */
async function withSite(pages: Record<string, string>, fn: (page: Any, ctx: Any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as Any).context();
    for (const host of ["demo.test", "evil.test"]) {
      await ctx.route(`https://${host}/**`, (r: Any) => {
        const path = new URL(r.request().url()).pathname;
        const body = pages[`${host}${path}`] ?? pages[`${host}/*`];
        return body === undefined
          ? r.fulfill({ status: 404, body: "" })
          : r.fulfill({ status: 200, contentType: "text/html", body });
      });
    }
    await fn(s.page, ctx);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const DONE = `<button id=go>Go create</button>`;

Deno.test("cleanLayers / layersWords: the fixed shape and one fixed sentence, whatever came in", () => {
  assertEquals(cleanLayers(null), null);
  assertEquals(cleanLayers("page text"), null);
  const l = cleanLayers({
    dialogs: 500,
    modal: "yes",
    banners: 2,
    overlays: -1,
    frames: 1.5,
    secret: "sk_live_abcd...wxyz",
    coveredBy: "<b>",
  });
  assertEquals(l, { dialogs: 99, modal: false, banners: 2, overlays: 0, frames: 0, offFrames: 0, scrollLock: false });
  assertEquals(layersWords(l), "99 dialogs were open; a cookie or consent banner was showing");
  assertEquals(
    layersWords(cleanLayers({ coveredBy: "overlay" })),
    "the control was covered by a overlay".replace("a overlay", "a overlay"),
  );
  assertEquals(layersWords(cleanLayers({})), null);
});

pwTest({
  name: "layers: a native confirm and an alert are answered Cancel and stop the run with the prompt's kind only",
  ignore: !HAVE,
  async fn() {
    for (const kind of ["confirm", "alert"]) {
      await withSite({
        "demo.test/keys":
          `<button onclick="${kind}('secret words the page says')">Open thing</button><button id=n>Next thing</button>`,
      }, async (page) => {
        const r = await runPlan(page, plan([click("Open thing"), click("Next thing"), mint("Go create")]), {
          mode: "canary",
        });
        assertEquals(r.status, "error");
        assertEquals(r.prompt, kind);
        assert(!String(r.error).includes("secret words"), "the prompt's text never reaches the result");
      });
    }
  },
});

pwTest({
  name: "layers: a new tab on the recipe's domains is followed; one on another domain is closed",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "demo.test/keys":
        `<button onclick="window.open('/second')">Open second</button><button onclick="window.open('https://evil.test/x')">Open evil</button>`,
      "demo.test/second": `<h1>second</h1>${DONE}`,
      "evil.test/*": `<h1>evil</h1>`,
    }, async (page, ctx) => {
      const r = await runPlan(page, plan([click("Open second"), mint("Go create")]), { mode: "canary" });
      assertEquals(r.status, "canary-ok", String(r.error)); // the create button was found in the followed tab
      assertEquals(ctx.pages().length, 1, "the followed tab is closed when the run ends");
      await page.goto("https://demo.test/keys");
      const r2 = await runPlan(page, plan([click("Open evil"), mint("Go create")]), { mode: "canary" });
      assertEquals(r2.status, "error"); // the evil tab was closed, and the page has no create button
      assert(!ctx.pages().some((p: Any) => p.url().includes("evil.test")), "the off-domain tab is closed");
    });
  },
});

// no browser needed: what is asked of the page, and when
Deno.test("layers: a press that would open a new tab on the recipe's domains is aimed at this tab; any other is left", async () => {
  const cur = { url: () => "https://demo.test/keys", on: () => {} } as unknown as LayerPage;
  const off = watchLayers(cur, { domains: ["demo.test"], engine: null, background: false });
  let asked = false;
  await off.sameTab({ evaluate: () => Promise.resolve(void (asked = true)) } as Any);
  assert(!asked, "with background tabs off the page is left as it is");
  const w = watchLayers(cur, { domains: ["demo.test"], engine: null, background: true });
  for (
    const [to, changed] of [
      ["https://demo.test/keys/new", true],
      ["https://app.demo.test/keys", true],
      ["https://evil.test/keys", false],
      ["http://demo.test/keys", false],
      ["javascript:void(0)", false],
      [null, false],
    ] as const
  ) {
    let kept = false;
    const el = {
      evaluate: (fn: unknown) => {
        if (fn === keepInTab) kept = true;
        return Promise.resolve(fn === keepInTab ? undefined : to);
      },
    };
    await w.sameTab(el as Any);
    assertEquals(kept, changed, String(to));
  }
});

Deno.test("layers: a followed tab is brought to the front, except with background tabs on", async () => {
  for (const background of [false, true]) {
    let fronted = 0;
    let popup: (p: unknown) => void = () => {};
    const first = {
      url: () => "https://demo.test/keys",
      on: (ev: string, fn: (p: unknown) => void) => {
        if (ev === "popup") popup = fn;
      },
    } as unknown as LayerPage;
    const w = watchLayers(first, { domains: ["demo.test"], engine: null, background });
    popup({ url: () => "https://demo.test/second", on: () => {}, bringToFront: () => Promise.resolve(void fronted++) });
    await w.settle();
    assertEquals(w.counts().followed, 1);
    assertEquals(fronted, background ? 0 : 1);
  }
});

pwTest({
  name: "layers: a target=_blank link and form on the recipe's domains open in the run's own tab",
  ignore: !HAVE,
  async fn() {
    const home = await Deno.makeTempDir(), had = Deno.env.get("KEYSTAND_HOME");
    await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ background_tabs: true }));
    for (
      const opener of [
        `<a href="/second" target="_blank">Open second</a>`,
        `<base target="_blank"><a href="/second">Open second</a>`,
        `<form action="/second" target="_blank"><button>Open second</button></form>`,
      ]
    ) {
      await withSite({
        "demo.test/keys": opener,
        "demo.test/second": `<h1>second</h1>${DONE}`,
      }, async (page, ctx) => {
        let opened = 0;
        ctx.on("page", () => opened++);
        Deno.env.set("KEYSTAND_HOME", home);
        const r = await runPlan(page, plan([click("Open second"), mint("Go create")]), { mode: "canary" });
        assertEquals(r.status, "canary-ok", String(r.error));
        assertEquals(opened, 0, opener);
      }).finally(() => had === undefined ? Deno.env.delete("KEYSTAND_HOME") : Deno.env.set("KEYSTAND_HOME", had));
    }
    await Deno.remove(home, { recursive: true });
  },
});

pwTest({
  name: "layers: a control is looked for in an open dialog first (the page behind has one with the same words)",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "demo.test/keys": `<button onclick="window.hit='page'">Create thing</button>
        <div role=dialog style="position:fixed;top:50px;left:50px;background:#fff;padding:20px">
          <button onclick="document.title='dialog'">Create thing</button></div>`,
    }, async (page) => {
      await runPlan(page, plan([click("Create thing"), mint("Create thing")]), { mode: "canary" });
      assertEquals(await page.title(), "dialog");
      assertEquals(await page.evaluate(() => (window as Any).hit ?? null), null);
    });
  },
});

for (const words of ["Reject Non-Essential", "Reject optional", "Reject All, Except Strictly Necessary"]) {
  pwTest({
    name: `layers: a banner whose decline button says "${words}" is declined`,
    ignore: !HAVE,
    async fn() {
      const core = await import(Deno.env.get("KEYSTAND_PW_CORE") ?? ["npm:playwright-core", "1.66.0"].join("@"));
      const b = await (core.chromium ?? core.default.chromium).launch({ channel: "chrome", headless: true });
      try {
        const page = await b.newPage();
        await page.setContent(`<div id=cookie-banner style="position:fixed;inset:0">
          <button onclick="document.title='accepted'">Accept All</button>
          <button onclick="document.title='rejected';this.parentElement.remove()">${words}</button></div>`);
        assertEquals(await declineBanners(page), 1);
        assertEquals(await page.title(), "rejected");
      } finally {
        await b.close();
      }
    },
  });
}

pwTest({
  name: "layers: a cookie dialog known only by its words is declined; a dialog that is not about cookies is left alone",
  ignore: !HAVE,
  async fn() {
    const core = await import(Deno.env.get("KEYSTAND_PW_CORE") ?? ["npm:playwright-core", "1.66.0"].join("@"));
    const b = await (core.chromium ?? core.default.chromium).launch({ channel: "chrome", headless: true });
    try {
      const page = await b.newPage();
      await page.setContent(`<div role=dialog><h2>Privacy choices</h2><p>We use cookies to keep you signed in.</p>
        <button onclick="document.title='accepted'">Accept all</button>
        <button onclick="document.title='rejected';this.parentElement.remove()">Reject optional</button></div>`);
      assertEquals(await declineBanners(page), 1);
      assertEquals(await page.title(), "rejected");
      await page.setContent(`<title>x</title><div role=dialog><p>Decline the invitation to this team?</p>
        <button onclick="document.title='pressed'">Decline</button></div>`);
      assertEquals(await declineBanners(page), 0);
      assertEquals(await page.title(), "x");
    } finally {
      await b.close();
    }
  },
});

pwTest({
  name:
    "layers: a floating cookie box known only by its words is declined; a Decline that is not about cookies is not pressed",
  ignore: !HAVE,
  async fn() {
    const core = await import(Deno.env.get("KEYSTAND_PW_CORE") ?? ["npm:playwright-core", "1.66.0"].join("@"));
    const b = await (core.chromium ?? core.default.chromium).launch({ channel: "chrome", headless: true });
    try {
      const page = await b.newPage();
      const box = (words: string, pos = "fixed", extra = "") =>
        `<title>x</title><div style="position:${pos};bottom:8px;right:8px"><div><h3>We care about your privacy</h3><p>${words}</p>${extra}
          <button onclick="document.title='rejected'">Decline</button>
          <button>Settings</button>
          <button onclick="document.title='accepted'">Accept all</button></div></div>`;
      await page.setContent(box("We use cookies for essential functionality."));
      assertEquals(await declineBanners(page), 1);
      assertEquals(await page.title(), "rejected");
      for (
        const html of [
          box("You were invited to join a team."), // not about cookies
          box("We use cookies for essential functionality.", "static"), // part of the page, not a layer
          box("We use cookies for essential functionality.", "fixed", "<input name=email>"), // it asks for something
        ]
      ) {
        await page.setContent(html);
        assertEquals(await declineBanners(page), 0);
        assertEquals(await page.title(), "x");
      }
    } finally {
      await b.close();
    }
  },
});

pwTest({
  name: "layers: a consent banner is declined, never accepted, and the control it covered is pressed",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "demo.test/keys": `<button id=go onclick="document.title='created-step'">Make it</button>
        <div id=cookie-banner style="position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.4);z-index:99">
          <div style="background:#fff;margin:40px;padding:20px">We use cookies
          <button onclick="document.title='accepted';this.closest('#cookie-banner').remove()">Accept all</button>
          <button onclick="document.title='rejected';this.closest('#cookie-banner').remove()">Reject all</button></div></div>`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("Make it"), mint("Make it")]), { mode: "canary" });
      assertEquals(r.status, "canary-ok", String(r.error));
      assert((await page.title()) !== "accepted", "a banner is never accepted");
    });
  },
});

pwTest({
  name: "layers: a promo modal is closed with its own close control; a dialog with a form field is left alone",
  ignore: !HAVE,
  async fn() {
    const promo = (withForm: boolean) =>
      `<button onclick="document.title='pressed'">Make it</button>
       <div id=promo role=dialog style="position:fixed;inset:0;background:rgba(255,255,255,.95);z-index:99">
         <p>Upgrade now!</p>${withForm ? "<input name=email>" : ""}
         <button aria-label="Close" onclick="document.getElementById('promo').remove()">×</button>
         <button onclick="document.title='bought'">Buy now</button></div>`;
    await withSite({ "demo.test/keys": promo(false) }, async (page) => {
      const r = await runPlan(page, plan([click("Make it"), mint("Make it")]), { mode: "canary" });
      assertEquals(r.status, "canary-ok", String(r.error));
      assertEquals(await page.title(), "pressed"); // not "bought": nothing but the close control was clicked
    });
    await withSite({ "demo.test/keys": promo(true) }, async (page) => {
      const r = await runPlan(page, plan([click("Make it"), mint("Make it")]), { stepTimeoutMs: 4000, mode: "canary" });
      assertEquals(r.status, "error"); // the dialog asks for something: it is the site's step, not a promo
      assert((await page.title()) !== "bought");
    });
  },
});

pwTest({
  name: "layers: a control inside a same-origin frame is found; a frame chain in a recipe is run",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "demo.test/keys": `<h1>keys</h1><iframe id=f src="/inner" width=400 height=200></iframe>`,
      "demo.test/inner": `<button onclick="parent.document.title='from-frame'">Frame create</button>`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("Frame create"), mint("Frame create")]), { mode: "canary" });
      assertEquals(r.status, "canary-ok", String(r.error));
      assertEquals(await page.title(), "from-frame");
    });
    // the same control through a recipe's frame chain
    const p = plan([{ type: "click", selectors: [["iframe#f", "text/Frame create"]] }, mint("Frame create")]);
    assertEquals(p.unsupported, []);
    await withSite({
      "demo.test/keys": `<h1>keys</h1><iframe id=f src="/inner" width=400 height=200></iframe>`,
      "demo.test/inner": `<button onclick="parent.document.title='chain'">Frame create</button>`,
    }, async (page) => {
      const r = await runPlan(page, p, { mode: "canary" });
      assertEquals(r.status, "canary-ok", String(r.error));
      assertEquals(await page.title(), "chain");
    });
  },
});

pwTest({
  name: "layers: a control under a full-screen overlay that cannot be closed is reported as covered, with no page text",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "demo.test/keys": `<button>Make it</button>
        <div style="position:fixed;inset:0;background:rgba(0,0,0,.2);z-index:99">please wait, secret words the page says</div>`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("Make it"), mint("Make it")]), { stepTimeoutMs: 3000, mode: "canary" });
      assertEquals(r.status, "error");
      assertEquals(r.layers?.coveredBy, "overlay");
      assertEquals(r.layers?.overlays, 1);
      assert(String(r.error).includes("covered by a overlay") || String(r.error).includes("covered by an overlay"));
      assert(!String(r.error).includes("secret words"), "page text never reaches the result");
    });
  },
});

Deno.test("layers: the page word is one of the fixed words or nothing, and leads the sentence", () => {
  assertEquals(cleanLayers({ page: "Welcome jane.doe@example.com" })?.page, undefined);
  assertEquals(cleanLayers({ page: "unknown" })?.page, undefined);
  assertEquals(cleanLayers({ page: "onboarding" })?.page, "onboarding");
  assertEquals(
    layersWords(cleanLayers({ page: "terms", dialogs: 1 })),
    "the site was asking to accept its terms or privacy policy; a dialog was open",
  );
});

Deno.test("a run's tab is closed when it worked and left open when it failed", async () => {
  const { endSession } = await import("../../tools/pw_connect.ts");
  const seen: string[] = [];
  const s = {
    page: {} as never,
    close: () => Promise.resolve(void seen.push("close")),
    detach: () => Promise.resolve(void seen.push("detach")),
  };
  await endSession(s, true, true);
  await endSession(s, false, true);
  await endSession(s, false, false); // the canary: it never leaves tabs behind
  assertEquals(seen, ["close", "detach", "close"]);
});
