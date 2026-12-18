// The snapshot and the reach loop on real pages (src/playwright/snapshot.ts, reach.ts, reach_page.ts, the hooks in run.ts).
// A throwaway Chromium on stand-in pages only (no network, no real site); skipped without a browser (KEYSTAND_PW_CORE, and
// KEYSTAND_PW_ALL=1 for the full tier).
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { plainReach, runPlan } from "../../src/playwright/run.ts";
import { diffLines, diffSnaps, type SnapPage, takeSnapshot, toLines } from "../../src/playwright/snapshot.ts";
import { classifyScreen } from "../../src/playwright/screen.ts";
import { runReach } from "../../src/playwright/reach.ts";
import { pageIO, type ReachPage } from "../../src/playwright/reach_page.ts";
import { resolveCover } from "../../src/playwright/cover.ts";
import { errorFor } from "../../tools/pw_job.ts";
import { shadowSummary } from "../../src/playwright/loop.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

// deno-lint-ignore no-explicit-any
type Any = any;

const plan = (steps: Any[]) =>
  planRecipe({
    format: "keystand.recipe/2",
    site: "reachdemo",
    domains: ["demo.test"],
    startUrl: "https://demo.test/keys",
    keysPage: "https://demo.test/keys",
    steps,
  } as Any);
const click = (t: string) => ({ type: "click", selectors: [[`text/${t}`]] });
const mint = (t: string) => ({ type: "customStep", name: "keystand.mint", parameters: { selectors: [[`text/${t}`]] } });
const RECIPE = () => plan([click("Create API Key"), mint("Submit")]);
const ON = { mode: "on" as const, report: true, settings: { sign_in: true } };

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

const REC =
  `<script>window.__clicks=[];document.addEventListener('click',e=>window.__clicks.push((e.target.innerText||(e.target.labels&&e.target.labels[0]&&e.target.labels[0].innerText)||e.target.id||'').trim().slice(0,40)),true);</script>`;
const KEYS =
  `<h1>API Keys</h1><button id=open onclick="document.getElementById('form').style.display='block'">Create API Key</button>
<div id=form style="display:none"><input name=keyName placeholder="Key name"><button id=submit>Submit</button></div>`;
const clicksOf = (page: Any): Promise<string[]> => page.evaluate(() => (window as Any).__clicks);

const KEY = "sk_live_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";

pwTest({
  name:
    "snapshot in a real page: both sources name the controls, keep containment and states, and carry no typed value or key",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "/frame": `<button>Inner frame button</button>`,
      "/keys": `<h1>API keys</h1>
<label>Email <input type=email value="someone@example.org"></label>
<label>Password <input type=password value="hunter2-typed"></label>
<label><input type=checkbox required> I agree to the Terms of Service</label>
<label><input type=checkbox checked> Remember me</label>
<button disabled>Continue</button>
<a href="/auth/google"><img alt="Google" src="data:,"></a>
<table><tbody><tr><td>prod</td><td>${KEY}</td><td><button>Revoke</button></td></tr></tbody></table>
<div role=dialog aria-modal=true aria-label="Create API Key"><input placeholder="Key name" value="typed-name"><button>Create key</button>
<div role=menu><div role=menuitem tabindex=0>Viewer</div></div></div>
<iframe src="/frame"></iframe>`,
    }, async (page) => {
      await page.goto("https://demo.test/keys");
      await page.waitForTimeout(300);
      const lines: Record<string, string[]> = {};
      for (const prefer of ["aria", "dom"] as const) {
        const snap = await takeSnapshot(page as SnapPage, { prefer, tag: true });
        assert(snap, prefer);
        assertEquals(snap.source, prefer);
        const text = JSON.stringify(snap) + toLines(snap).join("\n");
        for (const leak of ["someone@example.org", "hunter2", "typed-name", KEY]) {
          assert(!text.includes(leak), `${prefer}: ${leak}`);
        }
        const l = lines[prefer] = toLines(snap);
        const has = (re: RegExp) => assert(l.some((x) => re.test(x)), `${prefer}: ${re}\n${l.join("\n")}`);
        has(/^\[\d+\] textbox "Password" type=password filled$/);
        has(/^\[\d+\] textbox "Email" type=email filled$/);
        has(/^\[\d+\] checkbox "I agree to the Terms of Service" unticked required$/);
        has(/^\[\d+\] checkbox "Remember me" ticked$/);
        has(/^\[\d+\] button "Continue" disabled$/);
        has(/^\[\d+\] link "Google"$/);
        has(/^\[\d+\] button "Create key" \(dialog "Create API Key"\)$/);
        has(/^\[\d+\] menuitem "Viewer" \(menu\)$/);
        has(/^row "prod <masked> Revoke"$/);
        assertEquals(snap.signs.cover, true, prefer);
        assertEquals(classifyScreen(snap).kind, "create-key-dialog", prefer);
      }
      // only the aria snapshot looks inside a frame
      assert(lines.aria.some((x) => /button "Inner frame button" \(iframe\)/.test(x)), lines.aria.join("\n"));
      assert(!lines.dom.some((x) => /Inner frame button/.test(x)));
    });
  },
});

pwTest({
  name: "snapshot diff in a real page: a press opens a dialog and adds a row, and the diff says so",
  ignore: !HAVE,
  async fn() {
    await withSite({
      "/keys":
        `<h1>API keys</h1><button id=open>New key</button><table><tbody id=t><tr><td>prod</td></tr></tbody></table>
<script>document.getElementById('open').onclick=()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Name it');
d.innerHTML='<input placeholder="Name"><button>Save</button>';document.body.appendChild(d);
const r=document.createElement('tr');r.innerHTML='<td>ks-new</td>';document.getElementById('t').appendChild(r)}</script>`,
    }, async (page) => {
      await page.goto("https://demo.test/keys");
      for (const prefer of ["aria", "dom"] as const) {
        await page.reload();
        const a = await takeSnapshot(page as SnapPage, { prefer });
        await page.click("#open");
        const b = await takeSnapshot(page as SnapPage, { prefer });
        const d = diffSnaps(a!, b!);
        assertEquals([d.changed, d.opened, d.newRows], [true, [{ in: "dialog", name: "Name it" }], ["ks-new"]], prefer);
        assert(diffLines(d).includes('opened dialog "Name it"') && diffLines(d).includes('new row "ks-new"'), prefer);
      }
    });
  },
});

// a survey over the keys page: the page's own button is covered until the question is answered and Continue pressed
const SURVEY =
  `<div id=cover role=dialog aria-modal=true aria-label="One quick question" style="position:fixed;inset:0;background:#fff;z-index:9">
<h2>What will you use Demo for?</h2>
<label><input type=radio name=use> Meeting notes</label><label><input type=radio name=use> Voice agents</label>
<button id=go disabled>Continue</button></div>
<script>document.querySelectorAll('input[name=use]').forEach(r=>r.onchange=()=>document.getElementById('go').disabled=false);
document.getElementById('go').onclick=()=>document.getElementById('cover').remove();</script>`;

pwTest({
  name:
    "reach loop in a real page (both sources): banner declined, the survey's first option, Continue, and it ends at the keys page with nothing else pressed",
  ignore: !HAVE,
  async fn() {
    for (const prefer of ["aria", "dom"] as const) {
      await withSite({
        "/keys":
          `${REC}${KEYS}${SURVEY}<div id="cookie-banner" style="position:fixed;bottom:0;z-index:99"><button onclick="this.parentNode.remove()">Accept all</button><button onclick="this.parentNode.remove()">Reject all</button></div>`,
      }, async (page) => {
        await page.goto("https://demo.test/keys");
        const r = await runReach(
          pageIO(() => page as ReachPage, { domains: ["demo.test"], keysPage: "https://demo.test/keys", prefer }),
          { settings: { sign_in: true }, domains: ["demo.test"], keysPage: "https://demo.test/keys" },
        );
        assertEquals(
          [r.stop, r.moves.map((m) => m.act)],
          ["reached-keys-page", ["decline", "choose", "advance"]],
          prefer,
        );
        assertEquals(await clicksOf(page), ["Reject all", "Meeting notes", "Continue"], prefer);
      });
    }
  },
});

pwTest({
  name:
    "engine_loop on: a click whose button is covered by a survey is recovered by the loop, then the recipe's own step goes through; shadow only reports",
  ignore: !HAVE,
  async fn() {
    // the recipe carries an optional step of its own, so the loop does not run before step 0: only the recovery does
    const recipe = () =>
      plan([{ ...click("Dismiss tour"), keystand: { optional: true } }, click("Create API Key"), mint("Submit")]);
    assertEquals(plainReach(recipe()), false);
    // shadow: the run fails as it does today, and the report says the loop had a move
    await withSite({ "/keys": `${REC}${KEYS}${SURVEY}` }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "canary",
        stepTimeoutMs: 3000,
        engineLoop: { mode: "shadow", report: true, settings: { sign_in: true } },
      });
      assertEquals(r.status, "error");
      assert(/could not be pressed|covered|not found/.test(r.error ?? ""), r.error);
      assertEquals(await clicksOf(page), []);
      const at = r.engineShadow!.find((l) => l.step === 1)!;
      assertEquals([at.kind, at.would, at.did, at.agree], ["survey", "choose", "fail", "loop-would-help"]);
      assertEquals(shadowSummary(r.engineShadow!).help, 1);
      assert(!r.engineReach, "shadow never runs the loop");
    });
    // on: the loop answers the survey (first option, Continue), then the SAME step runs once more and the canary ends
    // before the create click
    await withSite({ "/keys": `${REC}${KEYS}${SURVEY}` }, async (page) => {
      const r = await runPlan(page, recipe(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: ON });
      assertEquals([r.status, r.error], ["canary-ok", undefined]);
      assertEquals(await clicksOf(page), ["Meeting notes", "Continue", "Create API Key"]);
      assertEquals(r.engineReach, ["where=fallback step=1 moves=2 end=reached-keys-page on=keys-page kinds=survey"]);
      assert(r.log.some((l) => l.op === "reach" && /fallback: 2 moves/.test(l.note ?? "")), JSON.stringify(r.log));
    });
    // engine_loop off (no option): exactly today's failure
    await withSite({ "/keys": `${REC}${KEYS}${SURVEY}` }, async (page) => {
      const r = await runPlan(page, recipe(), { mode: "canary", stepTimeoutMs: 3000 });
      assertEquals([r.status, r.engineReach, r.engineShadow], ["error", undefined, undefined]);
      assertEquals(await clicksOf(page), []);
    });
  },
});

pwTest({
  name:
    "engine_loop on, a plain recipe: the loop clears a welcome screen before step 0; the create button is the recipe's, pressed once",
  ignore: !HAVE,
  async fn() {
    assertEquals(plainReach(RECIPE()), true);
    const WELCOME =
      `<div id=w role=dialog aria-modal=true aria-label="Welcome to Demo" style="position:fixed;inset:0;background:#fff;z-index:9">
<h2>Welcome to Demo</h2><button onclick="document.getElementById('w').remove()">Skip for now</button><button>Take the tour</button></div>`;
    await withSite({ "/keys": `${REC}${KEYS}${WELCOME}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), {
        mode: "mint",
        approveMint: () => Promise.resolve(false),
        engineLoop: ON,
      });
      assertEquals(
        r.engineReach?.[0],
        "where=start step=0 moves=1 end=reached-keys-page on=keys-page kinds=blocked-by-cover",
      );
      const clicks = await clicksOf(page);
      assertEquals(clicks, ["Skip for now", "Create API Key"]); // the mint was not approved: Submit is never pressed
      assert(!clicks.includes("Submit"));
    });
  },
});

pwTest({
  name:
    "engine_loop on: a CAPTCHA, a card form and a phone screen end the run for a person, naming the kind; nothing is pressed",
  ignore: !HAVE,
  async fn() {
    const cases: Array<[string, string]> = [
      [
        "screen-captcha",
        `<h1>One more step</h1><iframe title="captcha challenge" src="about:blank"></iframe><button>Continue</button>`,
      ],
      [
        "screen-payment",
        `<h1>Add a payment method</h1><label>Card number <input autocomplete="cc-number"></label><button>Continue</button>`,
      ],
      [
        "screen-phone",
        `<h1>Verify your phone number</h1><label>Phone <input type=tel></label><button>Continue</button>`,
      ],
    ];
    for (const [human, html] of cases) {
      await withSite({ "/keys": `${REC}${html}` }, async (page) => {
        const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: ON });
        assertEquals([r.status, r.human], ["error", human]);
        assertEquals(await clicksOf(page), [], human);
        assert(/a (captcha|payment|phone) screen is in the way/.test(r.error ?? ""), r.error);
      });
    }
  },
});

pwTest({
  name:
    "engine_loop on: the loop never presses a create, upgrade or accept control, even when they are all a screen offers",
  ignore: !HAVE,
  async fn() {
    const html = `<h1>Welcome</h1><button>Create API key now</button><button>Upgrade</button><button>Accept all</button>
<div id=d role=dialog aria-modal=true aria-label="Go Pro" style="position:fixed;inset:0;background:#fff;z-index:9"><button>Subscribe</button><button>Buy credits</button></div>`;
    await withSite({ "/keys": `${REC}${html}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: ON });
      assertEquals(r.status, "error");
      assertEquals(await clicksOf(page), []);
      assert(r.engineReach?.every((l) => /moves=0/.test(l)), JSON.stringify(r.engineReach));
    });
  },
});

// A welcome screen whose Skip sits under something else. The cover is drawn over the button's centre; its own control is clear.
const WELCOME =
  `<div id=w><h1>Welcome to Demo</h1><p>Take the tour.</p><button id=skip style="position:fixed;left:40px;top:120px;width:160px;height:40px" onclick="document.getElementById('w').remove();document.getElementById('k').style.display='block'">Skip for now</button></div>`;
const LATER = `<div id=k style="display:none">${KEYS}</div>`;
const OVER = (attrs: string, inner: string) =>
  `<div ${attrs} style="position:fixed;left:20px;top:100px;width:400px;height:160px;z-index:50;background:#eee">${inner}</div>`;

pwTest({
  name:
    "reach + cover resolver: a covered press is recovered (the cover is closed by its own control, the target is pressed once); without the resolver it is press-failed",
  ignore: !HAVE,
  async fn() {
    const site = {
      "/keys": `${REC}${LATER}${WELCOME}${
        OVER(
          'class="intercom-launcher"',
          `<p>Chat with us</p><button id=wx aria-label="Close" onclick="this.parentNode.remove()" style="position:absolute;right:4px;bottom:4px">x</button>`,
        )
      }`,
    };
    const ctx = { settings: { sign_in: true }, domains: ["demo.test"], keysPage: "https://demo.test/keys" };
    const io = (page: Any, withCover: boolean) =>
      pageIO(() => page as ReachPage, {
        domains: ["demo.test"],
        keysPage: "https://demo.test/keys",
        ...(withCover ? { cover: (el: unknown) => resolveCover(page, el as Any) } : {}),
      });
    await withSite(site, async (page) => {
      await page.goto("https://demo.test/keys");
      const r = await runReach(io(page, false), ctx);
      assertEquals([r.stop, r.moves.length], ["press-failed", 0]);
      assertEquals(await clicksOf(page), []);
    });
    await withSite(site, async (page) => {
      await page.goto("https://demo.test/keys");
      const r = await runReach(io(page, true), ctx);
      assertEquals([r.stop, r.moves.map((m) => m.act)], ["reached-keys-page", ["skip"]]);
      const clicks = await clicksOf(page);
      assertEquals(clicks.filter((c) => c === "Skip for now").length, 1, JSON.stringify(clicks));
      assertEquals(clicks.length, 2, JSON.stringify(clicks)); // the widget's own close, then the target: nothing else
    });
    // the same through a run (engine_loop on, a plain recipe): the loop clears the way, the recipe makes its key
    await withSite(site, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: ON });
      const clicks = await clicksOf(page);
      assertEquals(clicks.filter((c) => c === "Skip for now").length, 1, JSON.stringify(clicks));
      assert(
        r.engineReach?.[0]?.startsWith("where=start step=0 moves=1 end=reached-keys-page"),
        JSON.stringify(r.engineReach),
      );
    });
  },
});

pwTest({
  name:
    "reach + cover resolver: a banner that only offers accept over the control stops for a person (banner-accept-only); nothing is pressed, never the accept",
  ignore: !HAVE,
  async fn() {
    // no banner markup the snapshot knows: only the resolver, asked when the press could not be made, sees what it is
    const site = {
      "/keys": `${REC}${LATER}${WELCOME}${
        OVER("", `<p>We use cookies to improve your experience.</p><button>Accept all</button>`)
      }`,
    };
    await withSite(site, async (page) => {
      await page.goto("https://demo.test/keys");
      const r = await runReach(
        pageIO(() => page as ReachPage, {
          domains: ["demo.test"],
          keysPage: "https://demo.test/keys",
          cover: (el: unknown) => resolveCover(page, el as Any),
        }),
        { settings: { sign_in: true }, domains: ["demo.test"], keysPage: "https://demo.test/keys" },
      );
      assertEquals([r.stop, r.moves.length], ["banner-accept-only", 0]);
      assertEquals(await clicksOf(page), []);
    });
    await withSite(site, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: ON });
      assertEquals([r.status === "minted", r.human], [false, "banner-accept-only"]);
      assertEquals(await clicksOf(page), []);
      const e = errorFor(r.status, r.error, 1, false, { human: r.human });
      assertEquals(e.errorInfo, { kind: "needs-login", step: null, action: "banner-accept-only" });
      assert(!/emailed code|already have been pressed/.test(e.error), e.error);
    });
  },
});
