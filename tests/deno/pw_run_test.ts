// Live: needs Chrome and a playwright-core module (KEYSTAND_PW_CORE=<path to playwright-core/index.mjs>); skipped otherwise.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!Deno.env.get("KEYSTAND_PW_CORE");

const HTML = `<!doctype html><title>Keys</title><body><h1>API Keys</h1>
<button id=open>Create API Key</button>
<div id=dlg style="display:none"><input name="keyName">
 <button role="combobox" data-state="closed" id=cb>No expiration</button>
 <div role="listbox" id=lb style="display:none"><div role=option id=o30>30 days (Jan 14)</div><div role=option>7 days</div></div>
 <button id=submit>Submit</button></div><div id=out></div>
<script>const $=(i)=>document.getElementById(i);
$('open').onclick=()=>{$('dlg').style.display='block'};
$('cb').onclick=()=>{$('lb').style.display='block';$('cb').setAttribute('data-state','open')};
$('o30').onclick=()=>{$('lb').style.display='none';$('cb').setAttribute('data-state','closed');$('cb').textContent='30 days'};
$('submit').onclick=()=>{$('dlg').style.display='none';$('out').innerHTML='<p>Your key (shown once): <code>gsk_'+'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'+'</code></p>'};</script>`;

Deno.test({
  name:
    "playwright run: the groq recipe on a stand-in keys page (canary never clicks create; mint needs approval; key stays in memory)",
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

      const canary = await runPlan(s.page, plan, { mode: "canary" });
      assertEquals(canary.status, "canary-ok");
      assertEquals(canary.log.map((l) => l.op), ["click", "fill", "click", "click", "mint"]);
      assertEquals(await s.page.evaluate(() => document.getElementById("out")!.innerHTML), ""); // nothing was created

      const denied = await runPlan(s.page, plan, { mode: "mint", approveMint: async () => false });
      assertEquals(denied.status, "error");
      assert(/not approved/.test(denied.error!));

      const made = await runPlan(s.page, plan, { mode: "mint", approveMint: async () => true });
      assertEquals(made.status, "minted");
      assertEquals(made.keyLength, 36);
      assert(!JSON.stringify(made).includes("A1b2C3d4E5f6G7h8"), "the key must not appear in the result");
      const k = made.takeKey();
      assert(k?.startsWith("gsk_"));
      assertEquals(made.takeKey(), null); // handed over once

      const off = await runPlan(s.page, { ...plan, startUrl: "https://example.com/" }, { mode: "canary" });
      assertEquals(off.status, "error");
      assert(/domains/.test(off.error!));
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
