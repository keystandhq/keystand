// navmodel-engine (dev branch only, never merged). Browser tests (KEYSTAND_PW_CORE; skipped otherwise): the Kan revoke stop (S5 loop 6).
// Kan's revoke dialog keeps "Revoke API key" disabled until one checkbox is ticked; the box has no label, no aria name and an empty
// parent: its sentence ("I acknowledge that this API key will be permanently revoked") is in a sibling element. Without the marker
// method auto stops (confirm-not-found) and nothing is deleted. With NAV_BOX_UP the one box is read by its nearest ancestor's sentence,
// ticked, and the confirm pressed once. A box beside a sentence about other keys is never ticked.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const FLAG = new URL("../../../navmodel/s5/run/NAV_BOX_UP", import.meta.url).pathname;

const page = (deleted: boolean, sentence: string) =>
  `<!doctype html><title>API keys</title><h1>API keys</h1>
<table><thead><tr><th>Name</th><th>Key</th><th></th></tr></thead><tbody>
${
    deleted
      ? ""
      : `<tr><td>ks-sim-kan1</td><td>kan_abc...</td><td><button aria-label="API key options" id=o1>...</button></td></tr>`
  }
<tr><td>my laptop</td><td>kan_xyz...</td><td><button aria-label="API key options" id=o2>...</button></td></tr></tbody></table>
<div id=menu role=menu style="display:none"><button role=menuitem id=rv>Revoke</button></div>
<div id=dlg role=dialog style="display:none"><h2>Are you sure you want to revoke this API key: ks-sim-kan1?</h2>
<p>Keep in mind that this action is irreversible.</p>
<div class=row><div class=box><input type=checkbox id=ack aria-describedby="missing-id"></div><div class=t><p>${sentence}</p></div></div>
<button id=cancel>Cancel</button><button id=cf disabled>Revoke API key</button></div>
<script>
 o1?.addEventListener('click',()=>{menu.style.display='block'});
 o2.addEventListener('click',()=>{window.__wrong=(window.__wrong||0)+1});
 rv.onclick=()=>{menu.style.display='none';dlg.style.display='block'};
 ack.onchange=()=>{cf.disabled=!ack.checked};
 cancel.onclick=()=>{dlg.style.display='none'};
 cf.onclick=async()=>{ await fetch('/api/delete',{method:'POST'}); dlg.style.display='none'; o1?.closest('tr')?.remove(); };
</script>`;

const ACK = "I acknowledge that this API key will be permanently revoked and want to proceed.";

async function run(flag: boolean, sentence = ACK) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  let deletes = 0;
  const had = await Deno.stat(FLAG).then(() => true, () => false);
  if (flag && !had) await Deno.writeTextFile(FLAG, "");
  if (!flag && had) await Deno.remove(FLAG);
  try {
    // deno-lint-ignore no-explicit-any
    const pg = s.page as any;
    // deno-lint-ignore no-explicit-any
    await pg.context().route("https://demo.test/**", (r: any) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/api/delete") {
        deletes++;
        return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      return r.fulfill({ status: 200, contentType: "text/html", body: page(deletes > 0, sentence) });
    });
    const out = await revokeRow(pg, (await loadEngineSource())!, {
      url: "https://demo.test/settings/api",
      domains: ["demo.test"],
      name: "ks-sim-kan1",
      method: "auto",
      simple: true,
      // deno-lint-ignore no-explicit-any
    } as any);
    return { out, deletes };
  } finally {
    if (flag && !had) await Deno.remove(FLAG).catch(() => {});
    if (!flag && had) await Deno.writeTextFile(FLAG, "");
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "box-up sim: a label-less acknowledge box: without the marker auto stops, nothing deleted",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(false);
    assertEquals(deletes, 0, JSON.stringify(out));
    assert(!(out as { revoked?: boolean }).revoked, JSON.stringify(out));
  },
});

pwTest({
  name: "box-up sim: with NAV_BOX_UP the box is read by its sibling sentence, ticked, our row deleted once",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(true);
    assertEquals(deletes, 1, JSON.stringify(out));
    assert((out as { revoked?: boolean }).revoked === true, JSON.stringify(out));
  },
});

pwTest({
  name: "box-up sim: with NAV_BOX_UP a sentence about all other keys is never ticked",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(true, "I understand this also revokes all other API keys.");
    assertEquals(deletes, 0, JSON.stringify(out));
  },
});
