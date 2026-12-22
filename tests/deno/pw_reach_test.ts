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
    // shadow: answering a question is not in the recovery's narrow table, so nothing is pressed and the step's own
    // failure stands; the report says the full loop had a move
    await withSite({ "/keys": `${REC}${KEYS}${SURVEY}` }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "canary",
        stepTimeoutMs: 3000,
        engineLoop: { mode: "shadow", report: true, recover: false, settings: { sign_in: true } },
      });
      assertEquals(r.status, "error");
      assert(/could not be pressed|covered|not found/.test(r.error ?? ""), r.error);
      assertEquals(await clicksOf(page), []);
      const at = r.engineShadow!.find((l) => l.step === 1)!;
      assertEquals([at.kind, at.would, at.did, at.agree], ["survey", "choose", "fail", "loop-would-help"]);
      assertEquals(shadowSummary(r.engineShadow!).help, 1);
      assert(!r.engineReach, "report only: the loop is not run");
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

// ---- 1.0.38: the loop acts as a recovery in the default mode (shadow), with its narrow table ----
// Stand-in pages shaped like what the shadow report said of three real 1.0.37 runs. The words are made up.
const SHADOW = (settings: Record<string, boolean> = {}) => ({
  mode: "shadow" as const,
  report: true,
  settings: { sign_in: true, ...settings },
});
const FULL = (id: string, label: string, inner: string) =>
  `<div id=${id} role=dialog aria-modal=true aria-label="${label}" style="position:fixed;inset:0;background:#fff;z-index:9">${inner}</div>`;
const MADE = "gsk_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
const readKey = { type: "customStep", name: "keystand.readKey", parameters: { prefix: "gsk_" } };

pwTest({
  name:
    "recovery (shadow, the default): a first-run dialog that comes up over the create button is skipped by its plain word BEFORE the create press; create is pressed once and the key is read",
  ignore: !HAVE,
  async fn() {
    // the dialog appears when the form opens, so it is the CREATE button that is covered (a tokens page after sign-up)
    // clicks are kept across a reload here (the run looks at the list again after the key is made)
    const KEEP =
      `<script>document.addEventListener('click',e=>{const a=JSON.parse(sessionStorage.c||'[]');a.push((e.target.innerText||e.target.id||'').trim().slice(0,40));sessionStorage.c=JSON.stringify(a)},true);</script>`;
    const kept = (page: Any): Promise<string[]> => page.evaluate(() => JSON.parse(sessionStorage.c || "[]"));
    const html = `${KEEP}<h1>API Keys</h1><button id=open>Create API Key</button>
<div id=form style="display:none"><input name=keyName placeholder="Key name"><button id=submit>Submit</button></div><div id=out></div>
<script>let n=0;document.getElementById('open').onclick=()=>{document.getElementById('form').style.display='block';
document.body.insertAdjacentHTML('beforeend', ${
      JSON.stringify(
        FULL(
          "fr",
          "Welcome",
          `<h2>Welcome to your new workspace</h2><p>Take a quick look around.</p><button onclick="document.getElementById('fr').remove()">Skip for now</button><button>Take the tour</button>`,
        ),
      )
    })};
document.getElementById('submit').onclick=()=>{n++;document.getElementById('out').innerHTML='<p>Your key (shown once): <code>${MADE}</code></p><i id=n>'+n+'</i>'};</script>`;
    const recipe = () => plan([click("Create API Key"), mint("Submit"), readKey]);
    // engine_loop off (no option): the run fails as 1.0.37 did, and Submit is never pressed
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "mint",
        stepTimeoutMs: 3000,
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(r.status, "error");
      assert(/could not be pressed \(covered/.test(r.error ?? ""), r.error);
      assertEquals(await kept(page), ["Create API Key"]);
    });
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "mint",
        stepTimeoutMs: 3000,
        approveMint: () => Promise.resolve(true),
        engineLoop: SHADOW(),
      });
      assertEquals([r.status, r.error], ["minted", undefined]);
      assertEquals(await kept(page), ["Create API Key", "Skip for now", "Submit"]); // created once
      assertEquals(r.engineReach?.length, 1);
      assert(/^where=fallback step=1 moves=1 end=\S+ on=\S+ kinds=\S+$/.test(r.engineReach![0]), r.engineReach![0]);
      assert(!JSON.stringify(r).includes(MADE.slice(4, 20)), "the key is not in the result");
    });
  },
});

pwTest({
  name:
    "recovery (shadow): a terms dialog over the create button: 18+ is said only when the consent has it, the required box ticked and Continue pressed only with sign_up and accept_terms; the marketing box is never ticked",
  ignore: !HAVE,
  async fn() {
    const html = `${REC}${KEYS.replace('style="display:none"', "")}${
      FULL(
        "t",
        "Terms",
        `<h2>Before you continue</h2>
<label><input type=checkbox id=tos required> I agree to the Terms of Service and Privacy Policy</label>
<label><input type=checkbox id=mkt> Send me product news and offers</label>
<label><input type=checkbox id=age required> I am over 18</label>
<button id=tgo disabled>Continue</button>
<script>const g=(i)=>document.getElementById(i);for(const i of ['tos','age'])g(i).onchange=()=>{g('tgo').disabled=!(g('tos').checked&&g('age').checked)};
g('tgo').onclick=()=>{window.__mkt=g('mkt').checked;g('t').remove()};</script>`,
      )
    }`;
    const recipe = () => plan([mint("Submit")]);
    const boxes = (page: Any) =>
      page.evaluate(() =>
        ["tos", "mkt", "age"].map((i) => (document.getElementById(i) as HTMLInputElement | null)?.checked)
      );
    // nothing is ticked without the settings, and nothing without the person's own 18+ consent
    const partial: Record<string, boolean>[] = [{}, { sign_up: true, accept_terms: true }, { age_confirmed: true }];
    for (const settings of partial) {
      await withSite({ "/keys": html }, async (page) => {
        const r = await runPlan(page, recipe(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: SHADOW(settings) });
        assertEquals(await boxes(page), [false, false, false], JSON.stringify(settings));
        assertEquals(await clicksOf(page), []);
        assert(/^where=fallback step=0 moves=0 /.test(r.engineReach![0]), r.engineReach![0]);
      });
    }
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "canary",
        stepTimeoutMs: 3000,
        engineLoop: SHADOW({ sign_up: true, accept_terms: true, age_confirmed: true }),
      });
      assertEquals(r.status, "canary-ok", JSON.stringify(r.log));
      assertEquals(await page.evaluate(() => (window as Any).__mkt), false); // left off when Continue was pressed
      const clicks = await clicksOf(page);
      assertEquals(clicks.length, 3, JSON.stringify(clicks)); // 18+, the terms box, Continue: nothing else, never Submit
      assert(clicks.includes("I am over 18") && clicks[2] === "Continue", JSON.stringify(clicks));
      assert(/^where=fallback step=0 moves=3 /.test(r.engineReach![0]), r.engineReach![0]);
    });
  },
});

pwTest({
  name:
    "recovery (shadow): an accept-only cookie banner stops for a person; an onboarding question gets a generic answer and Continue, a welcome screen its Continue, then the recipe goes on",
  ignore: !HAVE,
  async fn() {
    const banner =
      `<div id="cookie-banner" style="position:fixed;inset:0;z-index:99;background:#fff"><p>We use cookies.</p><button>Accept all</button></div>`;
    await withSite({ "/keys": `${REC}${KEYS}${banner}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: SHADOW() });
      assertEquals([r.status === "canary-ok", r.human], [false, "banner-accept-only"]);
      assertEquals(await clicksOf(page), []);
    });
    const onward = FULL(
      "w",
      "Welcome",
      `<h2>Welcome to Demo</h2><button onclick="document.getElementById('w').remove()">Continue</button>`,
    );
    for (
      const [cover, want] of [[onward, ["Continue", "Create API Key"]], [SURVEY, [
        "Meeting notes",
        "Continue",
        "Create API Key",
      ]]] as const
    ) {
      await withSite({ "/keys": `${REC}${KEYS}${cover}` }, async (page) => {
        const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: SHADOW() });
        assertEquals(r.status, "canary-ok", JSON.stringify(r.log));
        assertEquals(await clicksOf(page), [...want]);
      });
    }
  },
});

pwTest({
  name:
    "recovery (shadow): a person's screen gets no move and does not change how the run ends (the step's own failure stands); only mode on names the kind",
  ignore: !HAVE,
  async fn() {
    const html =
      `${REC}<h1>Add a payment method</h1><form><input autocomplete="cc-number" placeholder="Card number"><button>Save card</button></form>`;
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals([r.status, r.human], ["error", undefined]);
      assert(/click target not found/.test(r.error ?? ""), r.error);
      assertEquals(await clicksOf(page), []);
      assertEquals(r.engineReach, ["where=fallback step=0 moves=0 end=payment on=payment kinds=none"]);
    });
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: ON });
      assertEquals(r.human, "screen-payment");
      assertEquals(await clicksOf(page), []);
    });
  },
});

pwTest({
  name:
    "recovery (shadow): a first-run dialog whose own close control cannot be pressed is closed with Escape; one that ignores Escape ends as press-failed with a fixed word, nothing else pressed",
  ignore: !HAVE,
  async fn() {
    // shaped like a 1.0.38 run's words (welcome dialog over a tokens page: would close, the press failed). The dialog's
    // backdrop is a sibling that also lies over the dialog's own X: nothing in it can be clicked.
    const dialog = (esc: boolean) =>
      `<div id=bd style="position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.4)"></div>
<div id=wd role=dialog aria-modal=true aria-label="Welcome" style="position:fixed;left:80px;top:60px;width:420px;height:220px;z-index:50;background:#fff">
<h2>Welcome to your new workspace</h2><p>Take a quick look around.</p><button aria-label="Close">×</button></div>
${
        esc
          ? `<script>document.addEventListener('keydown',e=>{if(e.key==='Escape'){document.getElementById('wd').remove();document.getElementById('bd').remove()}})</script>`
          : ""
      }`;
    await withSite({ "/keys": `${REC}${KEYS}${dialog(true)}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: SHADOW() });
      assertEquals(r.status, "canary-ok", JSON.stringify(r.log));
      assertEquals(await clicksOf(page), ["Create API Key"]);
      assert(/^where=fallback step=0 moves=1 /.test(r.engineReach![0]), r.engineReach![0]);
    });
    await withSite({ "/keys": `${REC}${KEYS}${dialog(false)}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 3000, engineLoop: SHADOW() });
      assertEquals(r.status, "error");
      assertEquals(await clicksOf(page), []);
      assert(/ end=(no-change|press-failed) /.test(r.engineReach![0] + " "), r.engineReach![0]);
    });
  },
});

pwTest({
  name:
    "recovery (shadow): a terms dialog over the keys page whose Dismiss does nothing (Railway, 2026-12-19): Agree and continue is pressed with sign_up and accept_terms, then the recipe's step; without them neither button is pressed",
  ignore: !HAVE,
  async fn() {
    const TOS = FULL(
      "tos",
      "Terms of Service",
      `<h2>Terms of Service and Acceptable Use Policy</h2><p>You must accept the <a href="/tos">Terms of Service</a> and <a href="/aup">Acceptable Use Policy</a> before you can use Demo.</p>
<button>Dismiss</button><button onclick="document.getElementById('tos').remove()">Agree and continue</button>`,
    );
    const recipe = () => plan([click("Create API Key"), mint("Submit")]);
    await withSite({ "/keys": `${REC}${KEYS}${TOS}` }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "canary",
        stepTimeoutMs: 3000,
        engineLoop: { mode: "shadow", report: false, settings: { sign_up: true, accept_terms: true } },
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined]);
      // the layer watcher (layers.ts) tries the dialog's Dismiss first, which does nothing here; the loop's accept is what
      // clears it, once, and then the recipe's own step is pressed once
      const clicks = await clicksOf(page);
      assertEquals(clicks.filter((c) => c !== "Dismiss"), ["Agree and continue", "Create API Key"]);
      assert(r.terms, "the acceptance is recorded");
    });
    await withSite({ "/keys": `${REC}${KEYS}${TOS}` }, async (page) => {
      const r = await runPlan(page, recipe(), {
        mode: "canary",
        stepTimeoutMs: 3000,
        engineLoop: { mode: "shadow", report: false, settings: {} },
      });
      assertEquals(r.status, "error");
      const clicks = await clicksOf(page);
      assert(!clicks.includes("Agree and continue") && !clicks.includes("Create API Key"), JSON.stringify(clicks));
    });
  },
});

// ---- a recipe's click target that is not there (2026-12-19) ----
// Stand-in pages shaped like the words of real failed runs on new accounts: "step N: click target not found" with the
// recovery making no move (a first-project screen with no Skip, a terms box greyed until its agreement is scrolled), and
// a keys page whose create button has other words. Made-up words; no real site.
const KEEP2 =
  `<script>document.addEventListener('click',e=>{const a=JSON.parse(sessionStorage.c||'[]');a.push((e.target.innerText||(e.target.labels&&e.target.labels[0]&&e.target.labels[0].innerText)||e.target.id||'').trim().slice(0,40));sessionStorage.c=JSON.stringify(a)},true);</script>`;
const kept2 = (page: Any): Promise<string[]> => page.evaluate(() => JSON.parse(sessionStorage.c || "[]"));
const RENAMED = `<h1>API Keys</h1>
<table><tbody><tr><td>prod</td><td>Created Nov 2</td><td><button>Delete</button></td></tr></tbody></table>
<button id=open onclick="document.getElementById('form').style.display='block'">Generate new token</button>
<div id=form style="display:none"><input name=keyName placeholder="Key name"><button id=submit>Submit</button></div>`;

pwTest({
  name:
    "target not found: a new account sent to its setup (a first-project screen with no Skip, an invite screen, then a project page) is walked with nothing typed, the keys page is gone back to, and the recipe's own step is pressed once; without sign_up nothing is pressed",
  ignore: !HAVE,
  async fn() {
    const pages = {
      "/keys": `${KEEP2}<script>if(!sessionStorage.setup)location.replace('/setup')</script>${KEYS}`,
      "/setup": `${KEEP2}<div id=s1><h1>Let's create your first project</h1>
<textarea placeholder="e.g. Track refactoring work"></textarea><button disabled>Continue</button>
<button onclick="document.getElementById('s1').remove();document.getElementById('s2').style.display='block'">Start with blank project</button><button>Back</button></div>
<div id=s2 style="display:none"><h1>Invite a teammate to try Demo together</h1>
<input placeholder="Teammate's email"><input placeholder="Teammate's email">
<button onclick="sessionStorage.setup='1';location.href='/project'">Go to Demo</button></div>`,
      "/project":
        `${KEEP2}<h1>My first project</h1><button>Add task</button><button>Share</button><button>Filter</button>
<button>Sort</button><button>Customize</button><p>Tasks capture everything that needs to get done in this project.</p>`,
    };
    await withSite(pages, async (page) => {
      const r = await runPlan(page, RECIPE(), {
        mode: "canary",
        stepTimeoutMs: 2500,
        engineLoop: SHADOW({ sign_up: true }),
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await kept2(page), ["Start with blank project", "Go to Demo", "Create API Key"]);
      assertEquals(await page.evaluate(() => location.pathname), "/keys");
      assert(/^where=fallback step=0 moves=3 end=reached-keys-page /.test(r.engineReach![0]), r.engineReach![0]);
    });
    await withSite(pages, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals(r.status, "error");
      assert(/click target not found/.test(r.error ?? ""), r.error);
      assertEquals(await kept2(page), []);
    });
  },
});

pwTest({
  name:
    "target not found: once the recipe itself has pressed something, a recovery never leaves the page for the keys page",
  ignore: !HAVE,
  async fn() {
    const pages = {
      "/keys": `${KEEP2}<h1>Projects</h1><button onclick="location.href='/project'">Open project</button>`,
      "/project":
        `${KEEP2}<h1>My first project</h1><button>Add task</button><button>Share</button><button>Filter</button>
<button>Sort</button><button>Customize</button>`,
    };
    await withSite(pages, async (page) => {
      const r = await runPlan(page, plan([click("Open project"), click("Create API Key"), mint("Submit")]), {
        mode: "canary",
        stepTimeoutMs: 2000,
        engineLoop: SHADOW({ sign_up: true }),
      });
      assertEquals(r.status, "error");
      assert(/step 1: click target not found/.test(r.error ?? ""), r.error);
      assertEquals(await page.evaluate(() => location.pathname), "/project");
      assertEquals(await kept2(page), ["Open project"]);
    });
  },
});

pwTest({
  name:
    "target not found: the create button under other words on the keys page is pressed once in its place (never the row's Delete), also when a welcome dialog had to go first; a page with only delete-like buttons gets no press",
  ignore: !HAVE,
  async fn() {
    await withSite({ "/keys": `${REC}${RENAMED}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await clicksOf(page), ["Generate new token"]);
      assert(r.pressWhy?.includes("step=0 why=not-found alt=create-synonym"), JSON.stringify(r.pressWhy));
    });
    const welcome = FULL(
      "w",
      "Welcome",
      `<h2>Welcome to Demo</h2><button onclick="document.getElementById('w').remove()">Continue</button>`,
    );
    await withSite({ "/keys": `${REC}${RENAMED}${welcome}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await clicksOf(page), ["Continue", "Generate new token"]);
    });
    const only = `${REC}<h1>API Keys</h1><table><tbody><tr><td>prod</td><td><button>Regenerate API key</button>
<button>Delete API key</button></td></tr></tbody></table>`;
    await withSite({ "/keys": only }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals(r.status, "error");
      assert(/click target not found/.test(r.error ?? ""), r.error);
      assertEquals(await clicksOf(page), []);
      assert(r.pressWhy?.includes("step=0 why=not-found alt=none"), JSON.stringify(r.pressWhy));
    });
    // engine_loop off: nothing of this runs
    await withSite({ "/keys": `${REC}${RENAMED}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000 });
      assertEquals(r.status, "error");
      assertEquals(await clicksOf(page), []);
    });
  },
});

pwTest({
  name:
    "target not found: the create form is already open, so the step that opens it is done and its create button is left for the create step; a page whose create button makes the key at once ends as create-pressed, pressed once",
  ignore: !HAVE,
  async fn() {
    const open = `${REC}<h1>API Keys</h1>
<div role=dialog aria-modal=true aria-label="Create API key" style="position:fixed;inset:40px;background:#fff">
<input name=keyName placeholder="Key name"><button>Cancel</button><button id=submit>Create key</button></div>`;
    await withSite({ "/keys": open }, async (page) => {
      const r = await runPlan(page, plan([click("+ New key"), mint("Create key")]), {
        mode: "canary",
        stepTimeoutMs: 2000,
        engineLoop: SHADOW(),
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await clicksOf(page), []);
      assert(r.pressWhy?.includes("step=0 why=not-found alt=form-open"), JSON.stringify(r.pressWhy));
    });
    const atOnce =
      `${REC}<h1>API Keys</h1><button onclick="document.getElementById('made').style.display='block'">Generate new token</button>
<div id=made role=dialog aria-modal=true aria-label="Your new token" style="display:none;position:fixed;inset:40px;background:#fff">
<p>Copy your token now. You won't be able to see it again.</p><code>${MADE}</code><button>Copy</button><button>Done</button></div>`;
    await withSite({ "/keys": atOnce }, async (page) => {
      const r = await runPlan(page, RECIPE(), {
        mode: "mint",
        stepTimeoutMs: 2000,
        approveMint: () => Promise.resolve(true),
        engineLoop: SHADOW(),
      });
      assertEquals([r.status, r.human], ["error", "create-pressed"]);
      assertEquals(await clicksOf(page), ["Generate new token"]);
      const e = errorFor(r.status, r.error, r.log.length, false, { human: r.human });
      assertEquals([e.errorInfo.kind, e.errorInfo.createPressed, e.errorInfo.retry], ["post-create-code", true, false]);
      assert(!JSON.stringify(r).includes(MADE.slice(4, 20)), "the key is not in the result");
    });
  },
});

pwTest({
  name:
    "target not found: a setup's terms box that is greyed until its agreement is scrolled: the page's scroll button, the tick and Finish setup with sign_up and accept_terms, then the recipe's step; nothing without them",
  ignore: !HAVE,
  async fn() {
    const wizard = FULL(
      "wz",
      "Read and accept",
      `<h2>Read and accept.</h2><p>Scroll through the platform agreement to finish signing up.</p>
<button onclick="document.getElementById('tb').disabled=false">SCROLL TO BOTTOM</button>
<label><input type=checkbox id=tb disabled onchange="document.getElementById('fin').disabled=!this.checked"> I have read and agree to the Platform Service Agreement and Acceptable Use Policy</label>
<button>Back</button><button id=fin disabled onclick="document.getElementById('wz').remove()">Finish setup</button>`,
    );
    await withSite({ "/keys": `${REC}${KEYS}${wizard}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), {
        mode: "canary",
        stepTimeoutMs: 2500,
        engineLoop: SHADOW({ sign_up: true, accept_terms: true }),
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      const clicks = await clicksOf(page);
      assertEquals(clicks.length, 4, JSON.stringify(clicks));
      assertEquals([clicks[0], clicks[2], clicks[3]], ["SCROLL TO BOTTOM", "Finish setup", "Create API Key"]);
      assert(r.terms, "the acceptance is recorded");
    });
    await withSite({ "/keys": `${REC}${KEYS}${wizard}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals(r.status, "error");
      assertEquals(await clicksOf(page), []);
    });
  },
});

// ---- 1.0.43 on a first visit (2026-12-19): what the three pages really showed (one read-only look each) ----
pwTest({
  name:
    "first visit: an offer with no close control over the keys page is turned down by its 'Try it free first' (never 'See plans'), then the recipe's own step is pressed",
  ignore: !HAVE,
  async fn() {
    const offer = FULL(
      "of",
      "Welcome to Demo. A one-time offer:",
      `<h2>Welcome to Demo. A one-time offer:</h2><p>Half off your first month, any plan. Cancel anytime.</p>
<button>See plans</button><button onclick="document.getElementById('of').remove()">Try it free first</button>`,
    );
    await withSite({ "/keys": `${REC}${KEYS}${offer}` }, async (page) => {
      const r = await runPlan(page, RECIPE(), { mode: "canary", stepTimeoutMs: 2500, engineLoop: SHADOW() });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await clicksOf(page), ["Try it free first", "Create API Key"]);
    });
  },
});

pwTest({
  name:
    "first visit: an optional step's word inside a longer link elsewhere on the page is not pressed (the page is not left); a link that says about the same is",
  ignore: !HAVE,
  async fn() {
    const home = `${REC}<h1>Home</h1><a href="/docs" id=docs>Use Demo with LangChain and other frameworks</a>
<a href="#" id=skip onclick="this.remove();return false">Skip for now</a>${KEYS}`;
    const pages = { "/keys": home, "/docs": `<h1>Docs</h1><p>Set up API keys for both services.</p>` };
    const opt = (t: string) => ({ ...click(t), keystand: { optional: true } });
    await withSite(pages, async (page) => {
      const r = await runPlan(page, plan([opt("Other"), opt("Skip"), click("Create API Key"), mint("Submit")]), {
        mode: "canary",
        stepTimeoutMs: 2000,
        engineLoop: SHADOW(),
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await page.evaluate(() => location.pathname), "/keys");
      assertEquals(await clicksOf(page), ["Skip for now", "Create API Key"]);
    });
    // a step that is not optional keeps its loose match, as before
    await withSite(pages, async (page) => {
      await runPlan(page, plan([click("other"), mint("Submit")]), { mode: "canary", stepTimeoutMs: 2000 });
      assertEquals(await page.evaluate(() => location.pathname), "/docs");
    });
  },
});

pwTest({
  name:
    "first visit: after the create click, the recipe's reveal that lies under the dialog showing the key is not pressed and does not end the run: the key is read from the dialog",
  ignore: !HAVE,
  async fn() {
    const html =
      `${REC}<h1>API Keys</h1><div id=list></div><button id=open onclick="document.getElementById('form').style.display='block'">Create API Key</button>
<div id=form style="display:none"><input name=keyName placeholder="Key name"><button id=submit>Submit</button></div>
<script>document.getElementById('submit').onclick=()=>{
document.getElementById('list').innerHTML='<div>my token <button>View details</button></div>';
document.body.insertAdjacentHTML('beforeend','<div role=dialog aria-modal=true aria-label="Your new token" style="position:fixed;inset:0;background:#fff;z-index:9"><p>Copy your token now. It is shown once.</p><code>${MADE}</code><button>Copy</button><button>Done</button></div>')};</script>`;
    const reveal = {
      type: "customStep",
      name: "keystand.readKey",
      parameters: { prefix: "gsk_", reveal: { text: "View details" } },
    };
    await withSite({ "/keys": html }, async (page) => {
      const r = await runPlan(page, plan([click("Create API Key"), mint("Submit"), reveal]), {
        mode: "mint",
        stepTimeoutMs: 3000,
        approveMint: () => Promise.resolve(true),
        engineLoop: SHADOW(),
      });
      assertEquals([r.status, r.error], ["minted", undefined], JSON.stringify(r.log));
      assertEquals(r.keyLength, MADE.length);
      const clicks = await clicksOf(page).catch(() => [] as string[]);
      assert(!clicks.includes("View details"), JSON.stringify(clicks));
      assertEquals(clicks.filter((c) => c === "Submit").length <= 1, true);
      assert(!JSON.stringify(r).includes(MADE.slice(4, 20)), "the key is not in the result");
    });
  },
});

// Doppler, 2026-12-19: the run was on the keys page (the reader was sure) and the recipe's second click, a tab on the way
// there, was not on this account's page: the get ended "click target not found" with the create button in front of it.
const TOKENS_PAGE = `<h1>Tokens</h1>
<table><tbody><tr><td>ci</td><td>dp.pt.••••••••</td><td>Created Nov 2</td><td><button>Delete</button></td></tr></tbody></table>
<button id=open onclick="document.getElementById('form').style.display='block'">Create a personal token</button>
<div id=form style="display:none"><input name=keyName placeholder="Token name"><button id=submit>Submit</button></div>`;

pwTest({
  name:
    "target not found: a leading click that only leads to the keys page is passed over when the page already is the keys page; a step that picks a scope is not, and after a pass nothing is pressed under other words",
  ignore: !HAVE,
  async fn() {
    const steps = (second: string, opener = "Create a personal token") =>
      plan([click("Tokens"), click(second), click(opener), mint("Submit")]);
    const NAV = `<nav><a href="#">Tokens</a></nav>`;
    await withSite({ "/keys": `${REC}${NAV}${TOKENS_PAGE}` }, async (page) => {
      const r = await runPlan(page, steps("Personal Personal"), {
        mode: "canary",
        stepTimeoutMs: 2000,
        engineLoop: SHADOW(),
      });
      assertEquals([r.status, r.error], ["canary-ok", undefined], JSON.stringify(r.log));
      assertEquals(await clicksOf(page), ["Tokens", "Create a personal token"]);
      assert(r.pressWhy?.includes("step=1 why=not-found alt=nav-passed"), JSON.stringify(r.pressWhy));
    });
    // a step that picks something for the key is never passed over: the run fails where it did, nothing more is pressed
    await withSite({ "/keys": `${REC}${NAV}${TOKENS_PAGE}` }, async (page) => {
      const r = await runPlan(page, steps("Read-only"), { mode: "canary", stepTimeoutMs: 2000, engineLoop: SHADOW() });
      assertEquals(r.status, "error");
      assert(/step 1: click target not found/.test(r.error ?? ""), r.error);
      assertEquals(await clicksOf(page), ["Tokens"]);
    });
    // after a pass, the recipe's own opener must be there as written: another wording of "create" is not pressed
    await withSite({ "/keys": `${REC}${NAV}${TOKENS_PAGE}` }, async (page) => {
      const r = await runPlan(page, steps("Personal Personal", "Generate service token"), {
        mode: "canary",
        stepTimeoutMs: 2000,
        engineLoop: SHADOW(),
      });
      assertEquals(r.status, "error");
      assert(/step 2: click target not found/.test(r.error ?? ""), r.error);
      assertEquals(await clicksOf(page), ["Tokens"]);
    });
    // not the keys page (a home page with the same missing step): nothing is passed over
    await withSite({ "/keys": `${REC}${NAV}<h1>Home</h1><button>Docs</button>` }, async (page) => {
      const r = await runPlan(page, steps("Personal Personal"), {
        mode: "canary",
        stepTimeoutMs: 2000,
        engineLoop: SHADOW(),
      });
      assertEquals(r.status, "error");
      assert(/step 1: click target not found/.test(r.error ?? ""), r.error);
    });
  },
});

// ---- several new key-like strings after the create click (Astra on 1.0.44, 2026-12-19) ----
// The create dialog shows a client id, a client secret and the token made of them, joined by colons. All values fake.
const SEV_ID = "fakeFAKEfakeFAKEfakeFAKE";
const SEV_SECRET = "fake0,fake1+fakefake2fake3fake4.fake5fake6fake7";
const SEV_TOKEN = `FakeCS:${SEV_ID}:${"feedface0".repeat(8).slice(0, 64)}`;
const several = (rows: string) =>
  `${REC}${KEYS}<script>document.getElementById('submit').onclick=()=>{
document.body.insertAdjacentHTML('beforeend','<div role=dialog aria-modal=true aria-label="Token details" style="position:fixed;inset:0;background:#fff;z-index:9"><p>Save these now. They are shown once.</p>${rows}<button>Close</button></div>')}</script>`;
const SEV_ROWS = `<div><label>Client ID</label><div><span>${SEV_ID}</span></div></div>` +
  `<div><label>Client Secret</label><div><span>${SEV_SECRET}</span></div></div>` +
  `<div><label>Token</label><div><span>${SEV_TOKEN}</span></div></div>`;
const sevRun = (page: Any, parameters: Record<string, unknown>) =>
  runPlan(
    page,
    plan([click("Create API Key"), mint("Submit"), { type: "customStep", name: "keystand.readKey", parameters }]),
    { mode: "mint", stepTimeoutMs: 3000, approveMint: () => Promise.resolve(true), engineLoop: SHADOW() },
  );

pwTest({
  name:
    "several new values: a dialog with a client id, a client secret and a colon-joined token gives the token, whole (the one the page calls Token)",
  ignore: !HAVE,
  async fn() {
    await withSite({ "/keys": several(SEV_ROWS) }, async (page) => {
      const r = await sevRun(page, {});
      assertEquals([r.status, r.error], ["minted", undefined], JSON.stringify(r.log));
      assertEquals(r.keyLength, SEV_TOKEN.length);
      assert(!JSON.stringify(r).includes(SEV_ID), "no part of the key is in the result");
      const clicks = await clicksOf(page).catch(() => [] as string[]); // the keys page may have been loaded again
      assertEquals(clicks.filter((c) => c === "Submit").length <= 1, true);
    });
  },
});

pwTest({
  name: "several new values: with the recipe's own prefix the colon-joined token is the only candidate",
  ignore: !HAVE,
  async fn() {
    await withSite(
      { "/keys": several(SEV_ROWS.replaceAll("<label>Token</label>", "<label>Value</label>")) },
      async (page) => {
        const r = await sevRun(page, { prefix: "FakeCS:" });
        assertEquals([r.status, r.error], ["minted", undefined], JSON.stringify(r.log));
        assertEquals(r.keyLength, SEV_TOKEN.length);
      },
    );
  },
});

pwTest({
  name: "several new values: two values the page does not tell apart still stop the run, with no second create click",
  ignore: !HAVE,
  async fn() {
    const rows = `<div><label>Access key</label><span>fake0fake0fake0fake0fake0</span></div>` +
      `<div><label>Secret key</label><span>fake1fake1fake1fake1fake1</span></div>`;
    await withSite({ "/keys": several(rows) }, async (page) => {
      const r = await sevRun(page, {});
      assert(/2 new key-like strings; not guessing/.test(String(r.error)), JSON.stringify([r.status, r.error]));
      assertEquals((await clicksOf(page)).filter((c) => c === "Submit").length, 1);
    });
  },
});
