// navmodel-engine (dev branch only, never merged). Browser tests (KEYSTAND_PW_CORE; skipped otherwise): the OpenStatus
// "row-not-pinned" stop (S5 loop 2, revoke 1). A shadcn-style keys table (name, description, prefix, scope badge, expires date,
// one menu, a type-the-name confirm) whose row is drawn once and then drawn AGAIN with different text a little later (a late
// client re-render: a date formatted again after hydration). The engine's last look before the press sees a different row text
// and stops before any press. With the marker NAV_REPIN the engine waits for the list to hold still once more and pins the row
// again (looks only; nothing is pressed between); the press stays one press, the confirm one confirm.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const FLAG = new URL("../../../navmodel/s5/run/NAV_REPIN", import.meta.url).pathname;

const html = (redrawMs: number, other: boolean, deleted: boolean) =>
  `<!doctype html><title>API Keys</title><h1>API Keys</h1>
<button>Create API Key</button><div id=list></div>
<div id=menu role=menu style="display:none"><div role=menuitem id=del>Delete</div></div>
<div id=dlg role=alertdialog style="display:none"><h2>Are you absolutely sure?</h2><p>Type <b>ks-sim-a7</b> to confirm.</p>
<input id=inp aria-label="Key name"><button id=cancel>Cancel</button><button id=cf disabled style="pointer-events:none">Delete</button></div>
<script>
 let gone=${deleted}, date='2027-01-26';
 const row=(n,d,p)=>'<tr><td>'+n+'</td><td>made by keystand</td><td>'+p+'</td><td><span>read</span></td><td>'+d+'</td><td><button aria-label="Open menu" class=m><svg></svg></button></td></tr>';
 const draw=()=>{
  const rows=[]; if(!gone) rows.push(row('ks-sim-a7',date,'os_ab12...'));
  ${other ? "rows.push(row('production',date,'os_zz99...'));" : ""}
  list.innerHTML=rows.length?'<table><thead><tr><th>Name</th><th>Description</th><th>Prefix</th><th>Scope</th><th>Expires</th><th></th></tr></thead><tbody>'+rows.join('')+'</tbody></table>':'<p>No API keys yet</p>';
  list.querySelectorAll('button.m').forEach((b,i)=>b.onclick=()=>{ if(i!==0||gone) return; menu.style.display='block'; });
 };
 draw();
 ${redrawMs >= 0 ? `setTimeout(()=>{date='Jan 26, 2027'; draw();}, ${redrawMs});` : ""}
 del.onclick=()=>{menu.style.display='none'; dlg.style.display='block';};
 inp.oninput=()=>{ const ok=inp.value==='ks-sim-a7'; cf.disabled=!ok; cf.style.pointerEvents=ok?'auto':'none'; };
 cancel.onclick=()=>{dlg.style.display='none'};
 cf.onclick=async()=>{ window.__presses=(window.__presses||0)+1; await fetch('/api/delete',{method:'POST'}); gone=true; dlg.style.display='none'; draw(); };
</script>`;

async function run(redrawMs: number, other: boolean, repin: boolean) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  let deletes = 0;
  if (repin) await Deno.writeTextFile(FLAG, "");
  try {
    // deno-lint-ignore no-explicit-any
    const page = s.page as any;
    // deno-lint-ignore no-explicit-any
    await page.context().route("https://demo.test/**", (r: any) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/api/delete") {
        deletes++;
        return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      return r.fulfill({ status: 200, contentType: "text/html", body: html(redrawMs, other, deletes > 0) });
    });
    const out = await revokeRow(page, (await loadEngineSource())!, {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      name: "ks-sim-a7",
      display: null,
      method: "auto",
      // deno-lint-ignore no-explicit-any
    } as any);
    return { out, deletes };
  } finally {
    if (repin) await Deno.remove(FLAG).catch(() => {});
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

// the re-render lands between the first still look and the last look (the list loop needs about 2 s to see it still)
const LATE = 2600;

pwTest({
  name:
    "repin sim: a row drawn again with new text before the press stops row-not-pinned without the marker (product behaviour)",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(LATE, true, false);
    assertEquals(deletes, 0, JSON.stringify(out));
    assert(JSON.stringify(out).includes("row-not-pinned"), JSON.stringify(out));
  },
});

pwTest({
  name:
    "repin sim: with NAV_REPIN the list is looked at again until still, the row pinned again, one press, one confirm, revoked",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(LATE, true, true);
    assertEquals(deletes, 1, JSON.stringify(out));
    assert("revoked" in out && out.revoked === true, JSON.stringify(out));
  },
});

pwTest({
  name: "repin sim: no re-render: revoked either way (the marker changes nothing on a still list)",
  ignore: !HAVE,
  async fn() {
    for (const repin of [false, true]) {
      const { out, deletes } = await run(-1, true, repin);
      assertEquals(deletes, 1, JSON.stringify(out));
      assert("revoked" in out && out.revoked === true, JSON.stringify(out));
    }
  },
});
