// Why a control that is there cannot be pressed, and the bounded recovery for it (src/playwright/press_why.ts, `press` in
// run.ts). A throwaway Chromium on stand-in pages only (no network, no real site); skipped without a browser.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { RECOVERABLE, runPlan } from "../../src/playwright/run.ts";
import { PRESS_WHYS, pressDetail, whyNot } from "../../src/playwright/press_why.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

// deno-lint-ignore no-explicit-any
type Any = any;

const plan = (steps: Any[]) =>
  planRecipe({
    format: "keystand.recipe/2",
    site: "pressdemo",
    domains: ["demo.test"],
    startUrl: "https://demo.test/keys",
    keysPage: "https://demo.test/keys",
    steps,
  } as Any);
const click = (sel: string) => ({ type: "click", selectors: [[sel]] });
const mint = (t: string) => ({ type: "customStep", name: "keystand.mint", parameters: { selectors: [[`text/${t}`]] } });

async function withSite(pages: Record<string, string>, fn: (page: Any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as Any).context();
    await ctx.route("https://demo.test/**", (r: Any) => {
      const body = pages[new URL(r.request().url()).pathname];
      return body === undefined
        ? r.fulfill({ status: 404, body: "" })
        : r.fulfill({ status: 200, contentType: "text/html", body });
    });
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

// what was really activated (click events, however they were made), by element id
const REC =
  `<script>window.__clicks=[];document.addEventListener('click',e=>window.__clicks.push(e.target.id||e.target.tagName),true);</script>`;
const clicksOf = (page: Any): Promise<string[]> => page.evaluate(() => (window as Any).__clicks);
const FORM =
  `<div id=form style="display:none"><input name=keyName placeholder="Key name"><button id=submit>Submit</button></div>`;
const OPEN = `document.getElementById('form').style.display='block'`;
const MOVING = `<style>@keyframes ks{from{margin-left:0}to{margin-left:220px}}</style>`;
const SHADOW = { mode: "shadow" as const, report: false, settings: { sign_up: true, accept_terms: true } };

pwTest({
  name: "press why: one look names each reason in one fixed word, in the order Playwright checks",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "/keys": `${MOVING}<h1>API Keys</h1>
<button id=ok>Fine</button>
<button id=dis disabled>Greyed</button>
<button id=aria aria-disabled=true>Aria greyed</button>
<fieldset disabled><button id=fs>In a held form</button></fieldset>
<button id=pe style="pointer-events:none">Inert</button>
<button id=mov style="animation:ks .4s linear infinite alternate">Moving</button>
<div style="height:60px;overflow:hidden"><div style="height:400px"></div><button id=clip>Clipped</button></div>
<div style="position:relative;height:40px"><button id=cov>Under</button><div style="position:absolute;inset:0"></div></div>
<label id=lab style="position:relative;display:inline-block"><input id=box type=checkbox style="position:absolute;inset:0;opacity:0;width:100%;height:100%"><span id=face>I agree</span></label>
<button id=hid style="visibility:hidden">Hidden</button>
<button id=gone>Gone</button>
<div style="height:3000px"></div><button id=far>Far down</button>`,
    }, async (page) => {
      await page.goto("https://demo.test/keys");
      const why = (id: string) => whyNot(page.locator(`#${id}`));
      assertEquals(await why("ok"), "none");
      assertEquals(await why("dis"), "disabled");
      assertEquals(await why("aria"), "disabled");
      assertEquals(await why("fs"), "disabled");
      assertEquals(await why("pe"), "pointer-events");
      assertEquals(await why("mov"), "unstable");
      assertEquals(await why("clip"), "offscreen");
      assertEquals(await why("far"), "offscreen");
      assertEquals(await why("cov"), "covered");
      assertEquals(await why("face"), "none"); // the label's own input sits on its text: pressing there presses the label
      assertEquals(await why("hid"), "hidden");
      const gone = page.locator("#gone");
      await page.evaluate(() => document.getElementById("gone")!.remove());
      assertEquals(await whyNot(gone), "not-attached");
      for (const w of PRESS_WHYS) {
        assert(/^[a-z0-9_ ,:=.+-]{1,200}$/.test(pressDetail(6, w, ["wait", "scroll"], "failed", false)));
      }
      assertEquals(
        pressDetail(6, "disabled", ["wait", "Page Text!"], "failed", true),
        "step=6 why=disabled tried=wait end=failed mint=1",
      );
    });
  },
});

pwTest({
  name:
    "press why disabled: a step's button greyed until the terms box beside it is ticked: the loop ticks that one box (settings allow), the step goes on; without the settings nothing is ticked and the wait is the recipe's own",
  ignore: !HAVE,
  async fn() {
    const html = `${REC}<h1>API Keys</h1><form onsubmit="return false">
<label><input id=terms type=checkbox required onchange="document.getElementById('open').disabled=!this.checked"> I agree to the Terms of Service</label>
<label><input id=news type=checkbox> Send me product news</label>
<button id=open disabled onclick="${OPEN}">Create API Key</button></form>${FORM}`;
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), {
        mode: "canary",
        stepTimeoutMs: 4000,
        engineLoop: SHADOW,
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined]);
      assertEquals(await clicksOf(page), ["terms", "open"]);
      assertEquals(await page.locator("#news").isChecked(), false);
      assertEquals(r.pressWhy, ["step=0 why=disabled tried=wait+tick end=unblocked"]);
    });
  },
});

pwTest({
  name:
    "press why disabled, the create button: greyed until terms are ticked: the box is ticked BEFORE the press, create is pressed once; with accept_terms off nothing is ticked and the failure says disabled",
  ignore: !HAVE,
  async fn() {
    const html = `${REC}<h1>API Keys</h1><button id=open onclick="${OPEN}">Create API Key</button>
<div id=form style="display:none"><h2>Create a personal access token</h2><input name=keyName placeholder="Token name">
<label><input id=terms type=checkbox required onchange="document.getElementById('submit').disabled=!this.checked"> I agree to the API Terms of Service</label>
<button id=submit disabled onclick="window.__made=(window.__made||0)+1">Submit</button></div>`;
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        stepTimeoutMs: 4000,
        engineLoop: SHADOW,
      });
      const clicks = await clicksOf(page);
      assertEquals(clicks.filter((c) => c === "submit").length, 1, JSON.stringify([clicks, r.error, r.pressWhy]));
      assertEquals(clicks.slice(0, 3), ["open", "terms", "submit"]);
      assertEquals(await page.evaluate(() => (window as Any).__made), 1);
      assertEquals(r.pressWhy?.[0], "step=1 why=disabled tried=wait+tick end=unblocked mint=1");
    });
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        stepTimeoutMs: 4000,
        engineLoop: { mode: "shadow" as const, report: false, settings: {} },
      });
      assertEquals(await clicksOf(page), ["open"]);
      assertEquals(r.status, "error");
      assert(/could not be pressed \(disabled\)/.test(r.error ?? ""), r.error);
      assert(RECOVERABLE.test(r.error ?? ""));
      assert(
        r.pressWhy?.some((l) => /^step=1 why=disabled tried=\S+ end=failed mint=1$/.test(l)),
        JSON.stringify(r.pressWhy),
      );
    });
  },
});

pwTest({
  name:
    "press why unstable, pointer-events, covered by a neighbour, offscreen: each is pressed once after the fitting recovery, and the run's lines say which",
  ignore: !HAVE,
  async fn() {
    const cases: Array<[string, string, string, RegExp]> = [
      [
        "unstable",
        `${MOVING}<button id=open style="animation:ks .5s linear infinite alternate" onclick="${OPEN}">Create API Key</button>`,
        "#open",
        /^step=0 why=unstable tried=settle\S* end=pressed$/,
      ],
      [
        "pointer-events",
        `<div style="position:relative;display:inline-block"><input id=open type=checkbox onchange="${OPEN}" style="position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0"><span id=face style="pointer-events:none;position:relative">Enable API access</span></div>`,
        "#face",
        /^step=0 why=pointer-events tried=control end=pressed$/,
      ],
      [
        "covered",
        `<button id=open style="display:block;height:30px" onclick="${OPEN}">Create API Key</button><div id=veil style="position:relative;margin-top:-30px;height:30px"></div>`,
        "#open",
        /^step=0 why=covered tried=cover\+hover\S* end=pressed$/,
      ],
    ];
    for (const [word, body, sel, line] of cases) {
      await withSite({ "/keys": `${REC}<h1>API Keys</h1>${body}${FORM}` }, async (page) => {
        const r = await runPlan(page, plan([click(sel), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
        const clicks = await clicksOf(page);
        assertEquals([r.status, r.error], ["canary-ok", undefined], `${word}: ${JSON.stringify([clicks, r.pressWhy])}`);
        assertEquals(await page.locator("#form").isVisible(), true, word);
        assert(
          r.pressWhy?.length === 1 && line.test(r.pressWhy[0]),
          `${word}: ${JSON.stringify([clicks, r.pressWhy])}`,
        );
        assert(!clicks.includes("submit"), word);
      });
    }
    // off-screen in a scrolling container: Playwright's own scroll is enough, so no line is written
    await withSite({
      "/keys": `${REC}<h1>API Keys</h1><div style="height:120px;overflow:auto"><div style="height:900px"></div>
<button id=open onclick="${OPEN}">Create API Key</button></div>${FORM}`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
      assertEquals([r.status, r.pressWhy], ["canary-ok", undefined]);
    });
  },
});

pwTest({
  name:
    "press why, the limits: a create button that cannot be pressed gets NO scripted click and no second press; a control with delete words is refused; a control that left the page fails as not-attached",
  ignore: !HAVE,
  async fn() {
    // the create button under a veil nothing can clear: one try, then the failure. Never a scripted click.
    await withSite({
      "/keys": `${REC}<h1>API Keys</h1><button id=open onclick="${OPEN}">Create API Key</button>
<div id=form style="display:none"><input name=keyName placeholder="Key name">
<div style="position:relative;display:inline-block"><button id=submit>Submit</button><div id=veil style="position:absolute;inset:0"></div></div></div>`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        stepTimeoutMs: 4000,
      });
      const clicks = await clicksOf(page);
      assertEquals(r.status, "error");
      assert(!clicks.includes("submit"), JSON.stringify(clicks));
      assert(
        /step 1: the control was there but could not be pressed \(covered by an? [a-z ]+\)/.test(r.error ?? ""),
        r.error,
      );
      assertEquals(r.pressWhy, ["step=1 why=covered tried=none end=failed mint=1"]);
    });
    // a decoration inside a delete button: the real control is never pressed for it
    await withSite({
      "/keys":
        `${REC}<h1>API Keys</h1><div style="position:relative;display:inline-block"><button id=del style="position:absolute;inset:0;opacity:0">Delete key</button><span id=face style="pointer-events:none;position:relative">Remove</span></div>${FORM}`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("#face"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
      assertEquals(r.status, "error");
      assertEquals(await clicksOf(page), []);
      assert(/refused, destructive wording/.test(r.error ?? ""), r.error);
    });
    // it moves, then leaves the page: nothing to press
    await withSite({
      "/keys":
        `${REC}${MOVING}<h1>API Keys</h1><button id=open style="animation:ks .5s linear infinite alternate">Create API Key</button>
<script>setTimeout(()=>document.getElementById('open').remove(),3000)</script>${FORM}`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
      assertEquals(r.status, "error");
      assertEquals(await clicksOf(page), []);
      assert(/step 0: the control was there but could not be pressed \(not-attached\)/.test(r.error ?? ""), r.error);
      assertEquals(r.pressWhy, ["step=0 why=not-attached tried=none end=failed"]);
    });
  },
});

pwTest({
  name:
    "press why not-attached: the control left before it could be pressed: an optional step is skipped (gone) and the run goes on; one drawn anew is looked up again and pressed once",
  ignore: !HAVE,
  async fn() {
    const opt = (sel: string) => ({ type: "click", selectors: [[sel]], keystand: { optional: true } });
    // a first-run control that goes when the page moves on (Sanity's "All organizations" as a new project opens)
    await withSite({
      "/keys":
        `${REC}${MOVING}<h1>API Keys</h1><button id=org style="animation:ks .5s linear infinite alternate">All organizations</button>
<button id=open onclick="${OPEN}">Create API Key</button>
<script>setTimeout(()=>document.getElementById('org').remove(),3000)</script>${FORM}`,
    }, async (page) => {
      const r = await runPlan(page, plan([opt("#org"), click("#open"), mint("Submit")]), {
        mode: "canary",
        stepTimeoutMs: 4000,
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined]);
      assertEquals(await clicksOf(page), ["open"]);
      assertEquals(r.pressWhy, ["step=0 why=not-attached tried=none end=failed"]);
    });
    // the same control, drawn anew after the first one left: found again, pressed once
    await withSite({
      "/keys":
        `${REC}${MOVING}<h1>API Keys</h1><span id=slot><button id=open style="animation:ks .5s linear infinite alternate">Create API Key</button></span>
<script>setTimeout(()=>document.getElementById('open').remove(),3000);
setTimeout(()=>{document.getElementById('slot').innerHTML='<button id=open>Create API Key</button>';
document.getElementById('open').onclick=()=>{${OPEN}}},10500)</script>${FORM}`,
    }, async (page) => {
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
      assertEquals([r.status, r.error], ["canary-ok", undefined]);
      assertEquals(await clicksOf(page), ["open"]);
    });
  },
});

// ---- a control the page holds (pointer-events: none from a wrapper), 2026-12-19: Magic Hour step 6, AI21 step 0 ----
import { HELD_BY, heldByInPage } from "../../src/playwright/press_why.ts";

pwTest({
  name:
    "press why pointer-events: who holds it is read (the control's own decoration, a wrapper of the page, an open dialog); a page-held control is pressed once the page lets go, and never through a dialog or while still held",
  ignore: !HAVE,
  async fn() {
    const OPEN_ = `document.getElementById('form').style.display='block';rec('open')`;
    const FORM_ = `<div id=form style="display:none"><button onclick="rec('submit')">Submit</button></div>`;
    const REC_ = `<!doctype html><title>t</title><script>function rec(n){(window.__c=window.__c||[]).push(n)}</script>`;
    const held = async (page: Any, sel: string) => {
      if (!page.url().startsWith("https://demo.test/keys")) await page.goto("https://demo.test/keys");
      return await page.locator(sel).evaluate(heldByInPage);
    };
    // 1. the page holds the part while it loads, and lets go after 11 s (longer than the old tries lasted together)
    await withSite({
      "/keys":
        `${REC_}<h1>API Keys</h1><div id=wrap style="pointer-events:none;opacity:.5"><button id=open onclick="${OPEN_}">Create API Key</button></div>
        <div id=spin role=progressbar>&nbsp;</div><script>setTimeout(() => { wrap.style.pointerEvents = ''; wrap.style.opacity = 1 }, 11000)</script>${FORM_}`,
    }, async (page) => {
      assertEquals(await held(page, "#open"), "page");
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.pressWhy));
      assertEquals(await page.evaluate("window.__c"), ["open"]); // once
      assert(
        /^step=0 why=pointer-events tried=wait-held end=pressed$/.test(r.pressWhy?.[0] ?? ""),
        JSON.stringify(r.pressWhy),
      );
      assertEquals(await held(page, "#open"), "no");
    });
    // 2. the `inert` attribute is the same hold
    await withSite(
      { "/keys": `${REC_}<h1>API Keys</h1><main inert><button id=open>Create API Key</button></main>` },
      async (page) => {
        assertEquals(await held(page, "#open"), "page");
      },
    );
    // 3. behind an open dialog: nothing is pressed, no long wait, and the answer says so
    await withSite({
      "/keys":
        `${REC_}<h1>API Keys</h1><div style="pointer-events:none"><button id=open onclick="${OPEN_}">Create API Key</button></div>
        <div role=dialog aria-modal=true style="position:fixed;left:30%;top:30%;width:300px;height:200px;background:#fff;border:1px solid"><h2>Before you go on</h2>
        <button onclick="rec('dialog')">Tell us more</button></div>${FORM_}`,
    }, async (page) => {
      assertEquals(await held(page, "#open"), "dialog");
      const t0 = Date.now();
      const r = await runPlan(page, plan([click("#open"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 4000 });
      assertEquals(r.status, "error");
      assert(/could not be pressed \(pointer-events: an open dialog holds the page\)/.test(r.error ?? ""), r.error);
      assert(!((await page.evaluate("window.__c")) ?? []).includes("open"));
      assert(
        r.pressWhy?.some((x: string) => /why=pointer-events tried=held-dialog end=failed/.test(x)),
        JSON.stringify(r.pressWhy),
      );
      assert(Date.now() - t0 < 60_000);
    });
    // 4. a decoration inside its own button is the control's own (the real control is pressed, as before)
    await withSite({
      "/keys":
        `${REC_}<h1>API Keys</h1><button id=open onclick="${OPEN_}"><span id=face style="pointer-events:none">Create API Key</span></button>${FORM_}`,
    }, async (page) => {
      assertEquals(await held(page, "#face"), "self");
      assertEquals(HELD_BY.includes(await held(page, "#open")), true);
    });
  },
});
