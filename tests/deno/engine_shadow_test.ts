// engine_loop shadow mode (src/core/engineloop.ts, src/playwright/loop_log.ts, the hook in src/playwright/run.ts): report only.
// The browser test needs Chrome and KEYSTAND_PW_CORE (and KEYSTAND_PW_ALL=1); skipped otherwise.
import { assert, assertEquals } from "./_assert.ts";
import { pwTest } from "./_pw_tier.ts";
import { ROOT } from "./_helpers.ts";
import { Config } from "../../src/core/config.ts";
import { engineLoop, loopMode, shadowOn } from "../../src/core/engineloop.ts";
import { logEngineShadow, shadowRecord } from "../../src/playwright/loop_log.ts";
import { shadowDetail } from "../../src/playwright/loop.ts";
import { classify, type ShadowLine, snapshotPage, toLegacy } from "../../src/playwright/loop.ts";
import { type SnapPage, takeSnapshot } from "../../src/playwright/snapshot.ts";
import { classifyScreen } from "../../src/playwright/screen.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const home = async (cfg?: string) => {
  const d = await Deno.makeTempDir({ prefix: "ks-shadow-" });
  if (cfg !== undefined) await Deno.writeTextFile(`${d}/config.json`, cfg);
  return d;
};

Deno.test("engine_loop: shadow by default; off, shadow, on as written; anything else reads as off", async () => {
  assertEquals(engineLoop(await home()), "shadow"); // no config file
  assertEquals(engineLoop(await home("{}")), "shadow");
  for (const v of ["off", "shadow", "on"]) assertEquals(engineLoop(await home(`{"engine_loop":"${v}"}`)), v);
  for (const bad of ['{"engine_loop":"ON"}', '{"engine_loop":true}', '{"engine_loop":null}', "not json", "[]"]) {
    assertEquals(engineLoop(await home(bad)), bad === "[]" ? "shadow" : "off", bad);
  }
});

Deno.test("engine_loop: the shadow run happens only where the dev log file exists and the setting is not off", async () => {
  const d = await home('{"engine_loop":"shadow"}');
  assertEquals(shadowOn(d), false);
  await Deno.writeTextFile(`${d}/devlog.jsonl`, "");
  assertEquals(shadowOn(d), true);
  await Deno.writeTextFile(`${d}/config.json`, '{"engine_loop":"off"}');
  assertEquals(shadowOn(d), false);
  await Deno.writeTextFile(`${d}/config.json`, '{"engine_loop":"on"}');
  assertEquals(shadowOn(d), true); // on: the shadow line is still written
  assertEquals(loopMode(d), { mode: "on", report: true });
  // on and shadow both work without a dev log (nothing is reported then; the loop still recovers a stuck step); off is off
  const bare = await home('{"engine_loop":"on"}');
  assertEquals(loopMode(bare), { mode: "on", report: false });
  assertEquals(loopMode(await home('{"engine_loop":"shadow"}')), { mode: "shadow", report: false });
  assertEquals(loopMode(await home()), { mode: "shadow", report: false });
  await Deno.writeTextFile(`${bare}/config.json`, '{"engine_loop":"off"}');
  assertEquals(loopMode(bare), null);
  // a broken setting is the strictest: off
  assertEquals(loopMode(await home('{"engine_loop":"On"}')), null);
  // a link in place of the file is not the log
  const l = await home();
  await Deno.writeTextFile(`${l}/elsewhere`, "");
  await Deno.symlink(`${l}/elsewhere`, `${l}/devlog.jsonl`);
  assertEquals(shadowOn(l), false);
});

Deno.test("engine_loop: the dev log line is fixed words and counts, and is written only into an existing log", async () => {
  const line: ShadowLine = { step: 2, recipe: "click", screen: "cookie-banner", move: "press", controls: 7, ms: 41 };
  const rec = shadowRecord("example", line)!;
  assertEquals([rec.action, rec.outcome, rec.target], ["engine-shadow", "skipped", "example"]);
  assertEquals(rec.detail, "step=2 recipe=click screen=cookie-banner move=press n=7");
  const d = await home();
  await logEngineShadow("example", [line], d);
  assertEquals(await Deno.stat(`${d}/devlog.jsonl`).catch(() => null), null); // no log, nothing written
  await Deno.writeTextFile(`${d}/devlog.jsonl`, "");
  await logEngineShadow("example", [line, { ...line, step: 3, screen: "off-domain", move: "none" }], d);
  const lines = (await Deno.readTextFile(`${d}/devlog.jsonl`)).trim().split("\n").map((x) => JSON.parse(x));
  assertEquals(lines.length, 2);
  assertEquals(lines[1].detail, "step=3 recipe=click screen=off-domain move=none n=7");
});

Deno.test("engine_loop: a run's dev log records: each step with what the recipe did, one summary, one line per reach run", async () => {
  const d = await home();
  await Deno.writeTextFile(`${d}/devlog.jsonl`, "");
  const base: ShadowLine = { step: 0, recipe: "click", screen: "other", move: "none", controls: 4, ms: 20 };
  const lines: ShadowLine[] = [
    { ...base, kind: "survey", conf: 88, would: "choose", src: "aria", did: "fail", agree: "loop-would-help" },
    {
      ...base,
      step: 1,
      kind: "keys-page",
      conf: 95,
      would: "stop-reached-keys-page",
      src: "dom",
      did: "ok",
      agree: "both-goal",
    },
  ];
  await logEngineShadow("example", lines, d, [
    "where=fallback step=0 moves=2 end=reached-keys-page on=keys-page kinds=survey",
  ]);
  const recs = (await Deno.readTextFile(`${d}/devlog.jsonl`)).trim().split("\n").map((x) => JSON.parse(x));
  assertEquals(recs.map((r) => [r.action, r.outcome, r.target]), [
    ["engine-shadow", "skipped", "example"],
    ["engine-shadow", "skipped", "example"],
    ["engine-shadow-run", "skipped", "example"],
    ["engine-reach", "skipped", "example"],
  ]);
  assertEquals(
    recs[0].detail,
    "step=0 recipe=click screen=other move=none n=4 kind=survey conf=88 would=choose src=aria did=fail agree=loop-would-help",
  );
  assertEquals(recs[2].detail, "steps=2 agree=1 disagree=0 help=1 blind=0 falsestop=0 nolook=0");
  assertEquals(recs[3].detail, "where=fallback step=0 moves=2 end=reached-keys-page on=keys-page kinds=survey");
  // a detail that is not fixed words (a name, an address) never reaches the log: the record keeps no detail
  await logEngineShadow("example", [], d, ["pressed https://example.com/Secret Button"]);
  const last = JSON.parse((await Deno.readTextFile(`${d}/devlog.jsonl`)).trim().split("\n").at(-1)!);
  assertEquals([last.action, last.detail], ["engine-reach", null]);
  // a reach line alone (engine_loop on with the report off) and no dev log: nothing is written, nothing throws
  const none = await home();
  await logEngineShadow("example", undefined, none, ["where=start step=0 moves=0 end=unsure on=unknown kinds=none"]);
  assertEquals(await Deno.stat(`${none}/devlog.jsonl`).catch(() => null), null);
});

Deno.test("engine_loop: a snapshot that hangs or throws gives up inside its budget and never throws", async () => {
  const t0 = Date.now();
  const url = () => "https://app.example.test/";
  assertEquals(await snapshotPage({ url, evaluate: () => new Promise(() => {}) }, 120), null);
  assert(Date.now() - t0 < 1000);
  assertEquals(await snapshotPage({ url, evaluate: () => Promise.reject(new Error("closed")) }), null);
});

// the stand-in keys page of pw_run_test.ts, with a consent banner and a click recorder added
const HTML = `<!doctype html><title>Keys</title><body>
<div id="cookie-banner"><p>We use cookies</p><button>Accept all</button><button>Reject all</button></div>
<h1>API Keys</h1>
<button id=open>Create API Key</button>
<div id=dlg style="display:none"><input name="keyName">
 <button role="combobox" data-state="closed" id=cb>No expiration</button>
 <div role="listbox" id=lb style="display:none"><div role=option id=o30>30 days (Jan 14)</div><div role=option>7 days</div></div>
 <button id=submit>Submit</button></div><div id=out></div>
<script>window.__clicks=[];document.addEventListener('click',e=>window.__clicks.push(e.target.textContent),true);
const $=(i)=>document.getElementById(i);
$('open').onclick=()=>{$('dlg').style.display='block'};
$('cb').onclick=()=>{$('lb').style.display='block';$('cb').setAttribute('data-state','open')};
$('o30').onclick=()=>{$('lb').style.display='none';$('cb').setAttribute('data-state','closed');$('cb').textContent='30 days'};
$('submit').onclick=()=>{$('dlg').style.display='none';$('out').innerHTML='<p>Your key (shown once): <code>gsk_'+'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'+'</code></p>'};</script>`;

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

pwTest({
  name:
    "engine_loop shadow in a real page: the snapshot reads names, the banner is seen but not clicked, the run is the same",
  ignore: !HAVE,
  async fn() {
    const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/groq.json`));
    const plan = planRecipe(recipe);
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const ctx = (s.page as any).context();
      await ctx.route(
        "https://console.groq.com/**",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: HTML }),
      );
      await s.page.goto("https://console.groq.com/keys", { waitUntil: "domcontentloaded" });
      // both sources see the banner and name its controls; neither carries a value
      for (const prefer of ["aria", "dom"] as const) {
        const taken = await takeSnapshot(s.page as unknown as SnapPage, { prefer });
        assert(taken, prefer);
        assertEquals(taken.source, prefer);
        assertEquals(classifyScreen(taken).kind, "cookie-banner", prefer);
        const snap = toLegacy(taken);
        assertEquals(classify(snap), "cookie-banner");
        assert(
          snap.controls.some((c) => c.zone === "banner" && c.name === "Reject all"),
          JSON.stringify(snap.controls),
        );
        assert(!JSON.stringify(taken).includes("gsk_"));
      }

      const plain = await runPlan(s.page, plan, { mode: "canary" });
      const shadow = await runPlan(s.page, plan, {
        mode: "canary",
        engineShadow: { settings: { sign_in: true } },
      });
      assertEquals(plain.status, "canary-ok");
      assertEquals(shadow.status, plain.status);
      assertEquals(shadow.log.map((l) => [l.op, l.ok]), plain.log.map((l) => [l.op, l.ok]));
      assert(!plain.engineShadow, "no shadow asked, no lines");
      assert(shadow.engineShadow && shadow.engineShadow.length >= 3, JSON.stringify(shadow.engineShadow));
      for (const l of shadow.engineShadow!) assert(l.ms < 2000, `${l.ms}`);
      assert(!JSON.stringify(shadow.engineShadow).includes("Reject"), "no control text in a line");
      // each line says what the loop would do and what the recipe then did (step 0 is the recipe's goto: nothing to compare)
      for (const l of shadow.engineShadow!) {
        assert(l.kind && l.would && l.src && l.did && l.agree, JSON.stringify(l));
        assert(/^[a-z0-9_ ,:=.+-]{1,200}$/i.test(shadowDetail(l)), shadowDetail(l));
      }
      // the loop pressed nothing of its own: only the recipe's clicks (the recipe tidies the banner itself, never accepts it)
      const clicks: string[] = await s.page.evaluate(() => (window as any).__clicks);
      assert(!clicks.includes("Accept all"), clicks.join("|"));
      assertEquals(await s.page.evaluate(() => document.getElementById("out")!.innerHTML), "");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test("engine_loop: a known global config key (a bad value is not an error: it reads as off)", () => {
  for (const v of ["off", "shadow", "on", "junk"]) new Config("/nowhere", { version: 1, engine_loop: v });
});

Deno.test("press why: a run's lines reach the dev log as press-why records, fixed words only", async () => {
  const d = await home();
  await Deno.writeTextFile(`${d}/devlog.jsonl`, "");
  await logEngineShadow("example", undefined, d, undefined, [
    "step=6 why=disabled tried=wait+tick end=unblocked",
    "step=1 why=covered tried=cover+hover end=failed mint=1",
    "step=2 why=<b>Page text</b>",
  ]);
  const recs = (await Deno.readTextFile(`${d}/devlog.jsonl`)).trim().split("\n").map((x) => JSON.parse(x));
  assertEquals(recs.map((r) => [r.action, r.outcome, r.detail ?? null]), [
    ["press-why", "skipped", "step=6 why=disabled tried=wait+tick end=unblocked"],
    ["press-why", "skipped", "step=1 why=covered tried=cover+hover end=failed mint=1"],
    ["press-why", "skipped", null], // words that are not the fixed ones never reach the log
  ]);
});
