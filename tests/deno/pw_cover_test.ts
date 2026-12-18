// The covered-control resolver (src/playwright/cover.ts): what sits on a control, and how it is cleared. The words are tested
// without a browser; the page cases run in live Chromium on stand-in pages (no network, no real site; KEYSTAND_PW_LIVE=1).
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { type Ctl, FORBIDDEN_RE, pickControl, resolveCover } from "../../src/playwright/cover.ts";
import { cleanLayers, layersWords } from "../../src/core/layers.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
// deno-lint-ignore no-explicit-any
type Any = any;

const names = (...n: string[]): Ctl[] => n.map((name, i) => ({ i, name }));

Deno.test("cover words: decline and close are pressed; accept and anything destructive never are", () => {
  assertEquals(pickControl(names("Accept all", "Reject all"), "banner"), { i: 1 });
  assertEquals(pickControl(names("Allow all", "Necessary only"), "banner"), { i: 1 });
  assertEquals(pickControl(names("Accept all cookies"), "banner"), { refused: "only-accept" });
  assertEquals(pickControl(names("OK", "Got it"), "banner"), { refused: "only-accept" });
  assertEquals(pickControl(names("Allow necessary only"), "banner"), { refused: "only-accept" });
  assertEquals(pickControl(names("Accept", "Close"), "banner"), { i: 1 });
  assertEquals(pickControl(names("Manage preferences"), "banner"), { refused: "no-control" });
  assertEquals(pickControl(names("Subscribe", "No thanks"), "modal"), { i: 1 });
  assertEquals(pickControl(names("Subscribe", "Upgrade"), "modal"), { refused: "forbidden-name" });
  assertEquals(pickControl(names("Minimize"), "widget"), { i: 0 });
  assertEquals(pickControl(names("No, thanks", "Accept"), "banner"), { refused: "only-accept" }); // no-thanks needs a marked box
  assertEquals(pickControl(names("No, thanks"), "banner", { noThanks: true }), { i: 0 });
  assertEquals(pickControl(names("Close"), "banner", { noClose: true }), { refused: "no-control" });
  for (
    const w of [
      "Create key",
      "Delete",
      "Revoke",
      "Remove",
      "Regenerate",
      "Rotate",
      "Subscribe",
      "Buy",
      "Upgrade",
      "Accept",
      "Agree",
      "Allow",
    ]
  ) {
    assert(FORBIDDEN_RE.test(w), w);
  }
});

Deno.test("cover report: the new fields are fixed words only", () => {
  const l = cleanLayers({ coverCleared: "menu", coverRefused: "<script>" });
  assertEquals(l?.coverCleared, "menu");
  assertEquals(l?.coverRefused, undefined);
  assertEquals(
    layersWords(cleanLayers({ coverRefused: "only-accept" })),
    "the banner on top of it only offers accept, so it was left for a person",
  );
  assertEquals(layersWords(cleanLayers({ coverCleared: "scrolled" })), "the control was scrolled into view");
});

async function withPage(html: string, fn: (page: Any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as Any).context();
    await ctx.route(
      "https://demo.test/**",
      (r: Any) => r.fulfill({ status: 200, contentType: "text/html", body: html }),
    );
    await s.page.goto("https://demo.test/keys");
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const CSS = `<style>body{margin:0;height:3000px}.fix{position:fixed;left:0;right:0;z-index:99;background:#eee}</style>`;
const TARGET =
  `<button id=t style="position:absolute;top:300px;left:100px;width:120px;height:40px" onclick="window.hit=1">Open API</button>`;
const cover = (html: string) => `${CSS}${TARGET}${html}`;
const run = (page: Any) => resolveCover(page, page.locator("#t"));
const hit = (page: Any) => page.evaluate(() => (window as Any).hit === 1);
const wide = `style="top:280px;height:80px"`;

pwTest({
  name: "cover: a banner with Reject is declined; one with only Accept is left and reported",
  ignore: !HAVE,
  async fn() {
    await withPage(
      cover(
        `<div class=fix id=cookie-banner ${wide}>We use cookies <button>Accept all</button><button onclick="this.closest('.fix').remove()">Reject all</button></div>`,
      ),
      async (p) => {
        const r = await run(p);
        assertEquals([r.cleared, r.refused], ["banner", null]);
        assert(
          !(await p.locator("#cookie-banner").isVisible()) ||
            (await p.evaluate(() => document.elementFromPoint(160, 320)?.id)) === "t",
        );
      },
    );
    await withPage(
      cover(`<div class=fix id=cookie-banner ${wide}>We use cookies <button>Accept all</button></div>`),
      async (p) => {
        const r = await run(p);
        assertEquals([r.cleared, r.refused], [null, "only-accept"]);
        assert(await p.locator("#cookie-banner").isVisible(), "the accept-only banner is untouched");
      },
    );
  },
});

pwTest({
  name: "cover: a banner known only by its words, and an icon-only Close named by aria-label, are cleared",
  ignore: !HAVE,
  async fn() {
    await withPage(
      cover(
        `<div class=fix ${wide}>We use cookies to improve things. <button onclick="this.closest('.fix').remove()">Necessary only</button></div>`,
      ),
      async (p) => {
        assertEquals((await run(p)).cleared, "banner");
      },
    );
    await withPage(
      cover(
        `<div class="fix cc-consent" ${wide}>Privacy notice <button aria-label="Close" onclick="this.closest('.fix').remove()"><svg width=10 height=10></svg></button><button>Accept</button></div>`,
      ),
      async (p) => {
        const r = await run(p);
        assertEquals([r.cleared, r.refused], ["banner", null]);
        assert(
          !(await p.evaluate(() => document.body.innerText.includes("Privacy notice")) &&
            (await p.locator(".cc-consent").isVisible())),
        );
      },
    );
  },
});

pwTest({
  name: "cover: a promo modal with an X is closed; one holding a form field is never closed",
  ignore: !HAVE,
  async fn() {
    const modal = (inner: string) =>
      `<div role=dialog aria-modal=true id=m class=fix style="top:0;bottom:0;background:#fffd">${inner}</div>`;
    await withPage(
      cover(
        modal(
          `Join our list <button aria-label="Close dialog" onclick="this.closest('.fix').remove()">x</button><button>Subscribe</button>`,
        ),
      ),
      async (p) => {
        const r = await run(p);
        assertEquals([r.cleared, r.refused], ["modal", null]);
        assert(!(await p.locator("#m").isVisible()));
      },
    );
    await withPage(cover(modal(`Your email <input name=email><button>Close</button>`)), async (p) => {
      const r = await run(p);
      assertEquals([r.cleared, r.refused], [null, "has-form"]);
      assert(await p.locator("#m").isVisible(), "the form-bearing modal stays");
    });
    await withPage(cover(modal(`Sale! <button>Subscribe</button><button>Buy now</button>`)), async (p) => {
      const r = await run(p);
      assertEquals(r.cleared, null);
      assertEquals(r.refused, "forbidden-name");
    });
  },
});

pwTest({
  name: "cover: an open profile menu is closed by Escape; an open dropdown portal over its opener too",
  ignore: !HAVE,
  async fn() {
    const menu =
      `<button id=prof aria-haspopup=menu aria-expanded=true style="position:absolute;top:10px;left:600px">Me</button>
      <div role=menu id=pm class=fix style="top:280px;left:80px;width:200px;height:80px;right:auto"><div role=menuitem>Settings</div></div>
      <script>addEventListener("keydown",e=>{if(e.key==="Escape"){document.getElementById("pm").remove();document.getElementById("prof").setAttribute("aria-expanded","false")}})</script>`;
    await withPage(cover(menu), async (p) => {
      const r = await run(p);
      assertEquals([r.cleared, r.refused], ["menu", null]);
    });
    // no Escape handler: the opener is pressed again
    const stuck = `<button id=prof aria-haspopup=menu aria-expanded=true style="position:absolute;top:10px;left:600px"
        onclick="document.getElementById('pm').remove();this.setAttribute('aria-expanded','false')">Me</button>
      <div role=menu id=pm class=fix style="top:280px;left:80px;width:200px;height:80px;right:auto"><div role=menuitem>Settings</div></div>`;
    await withPage(cover(stuck), async (p) => {
      const r = await run(p);
      assertEquals([r.cleared, r.refused], ["menu", null]);
    });
    // the target is the opener, its list in a portal at the end of the body
    const portal =
      `<script>addEventListener("keydown",e=>{if(e.key==="Escape")document.getElementById("pl").remove()})</script>
      <div id=pl role=listbox class=fix style="top:280px;left:80px;width:200px;height:80px;right:auto"><div role=option>One</div></div>`;
    await withPage(
      `${CSS}<button id=t aria-expanded=true aria-haspopup=listbox style="position:absolute;top:300px;left:100px;width:120px;height:40px">Pick</button>${portal}`,
      async (p) => {
        const r = await run(p);
        assertEquals([r.cleared, r.refused], ["menu", null]);
      },
    );
  },
});

pwTest({
  name: "cover: a sticky footer bar is scrolled past; the control's own label is not a cover",
  ignore: !HAVE,
  async fn() {
    await withPage(
      `${CSS}<div style="height:1500px"></div><button id=t style="margin-left:100px;width:120px;height:40px">Open API</button>
      <div class=fix style="bottom:0;height:900px;pointer-events:auto;top:auto;height:60px">Promo bar</div><div style="height:400px"></div>`
        .replace("height:3000px", ""),
      async (p) => {
        await p.evaluate(() => scrollTo(0, 1200));
        await p.evaluate(() => {
          const t = document.getElementById("t")!;
          t.style.position = "relative";
        });
        const r = await run(p);
        assert(r.cleared === "scrolled" || r.cleared === null && r.refused === null, JSON.stringify(r));
      },
    );
    await withPage(
      `${CSS}<label id=lab for=chk style="position:absolute;top:290px;left:90px;width:200px;height:60px;background:#ddd;z-index:5">Terms</label><input id=chk type=checkbox style="position:absolute;top:310px;left:120px">`,
      async (p) => {
        const r = await resolveCover(p, p.locator("#chk"));
        assertEquals([r.cleared, r.refused, r.log.length], [null, null, 0]);
      },
    );
  },
});

pwTest({
  name: "cover: in a run, a banner is cleared and the press made once; accept-only stops for a person with the report",
  ignore: !HAVE,
  async fn() {
    const plan = planRecipe({
      format: "keystand.recipe/2",
      site: "coverdemo",
      domains: ["demo.test"],
      startUrl: "https://demo.test/keys",
      keysPage: "https://demo.test/keys",
      steps: [{ type: "click", selectors: [["text/Open API"]] }],
    } as Any);
    const late = (btns: string, at: number) =>
      `${CSS}${
        TARGET.replace("absolute", "fixed")
      }<script>setTimeout(()=>{document.body.insertAdjacentHTML("beforeend",'<div class="fix" style="top:280px;height:80px">Your privacy choices ${btns}</div>')},${at})</script>`;
    await withPage(late(`<button onclick="this.parentNode.remove()">Reject all</button>`, 100), async (p) => {
      const r = await runPlan(p, plan, { mode: "canary" });
      assert(await hit(p), JSON.stringify(r));
      assertEquals(r.status, "ran", JSON.stringify(r));
    });
    await withPage(late("<button>Accept all</button>", 0), async (p) => {
      const r = await runPlan(p, plan, { mode: "canary" });
      assert(!(await hit(p)), "nothing was pressed under the banner");
      assertEquals(r.status, "error");
      assertEquals(r.human, "banner-accept-only");
      assertEquals(r.layers?.coverRefused, "only-accept");
    });
  },
});
