// navmodel-engine (dev branch only, never merged). Browser tests (KEYSTAND_PW_CORE; skipped otherwise): the Typebot revoke stop (S5 loop 6).
// The keys list sits behind a "Settings & Members" button whose icon is an <svg><title>icon</title></svg>, so the exact text match of
// revoke.openVia never draws. Without the marker the product presses nothing there and the page behind (a dashboard with no rows) was read
// as "already gone" (the stored key's check caught it: nothing deleted). With the marker NAV_OPENVIA: the ONE button whose own text without
// its icons is exactly the words is pressed, and a link that never draws is "the list was not opened" (needs-human), never "gone".
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const FLAG = new URL("../../../navmodel/s5/run/NAV_OPENVIA", import.meta.url).pathname;

const dash = (btn: boolean) =>
  `<!doctype html><title>Typebots</title><header>${
    btn ? `<button id=s><svg><title>icon</title><path/></svg>Settings &amp; Members</button>` : ""
  }
<button>My workspace</button></header><main><button>Create a typebot</button></main>
<script>document.getElementById('s')?.addEventListener('click',()=>{location.href='/w/abc/settings/account'});</script>`;
const settings = (deleted: boolean) =>
  `<!doctype html><title>Settings</title><div role=dialog><h2>My account</h2><label>Name: <input value="x"></label>
<h2>API tokens</h2><p>These tokens allow other apps to control your whole account.</p><button id=create>Create</button>
<table><thead><tr><th>Name</th><th>Created</th><th></th></tr></thead><tbody>
${deleted ? "" : `<tr><td>ks-sim-tb1</td><td>2m ago</td><td><button class=d>Delete</button></td></tr>`}
<tr><td>zapier</td><td>3d ago</td><td><button class=d2>Delete</button></td></tr></tbody></table></div>
<div id=dlg role=alertdialog style="display:none"><h2>Are you sure?</h2><p>The token <strong>ks-sim-tb1</strong> will be permanently revoked, are you sure you want to continue?</p>
<button id=cancel>Cancel</button><button id=cf>Delete</button></div>
<script>
 document.querySelector('button.d')?.addEventListener('click',()=>{dlg.style.display='block'});
 document.querySelector('button.d2').addEventListener('click',()=>{window.__wrong=(window.__wrong||0)+1});
 cancel.onclick=()=>{dlg.style.display='none'};
 cf.onclick=async()=>{ await fetch('/api/delete',{method:'POST'}); location.reload(); };
</script>`;

async function run(flag: boolean, btn = true) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  let deletes = 0;
  // a marker the driver left on (live runs) is put back as it was: off for the no-marker case, kept for the marker case
  const had = await Deno.stat(FLAG).then(() => true, () => false);
  if (flag && !had) await Deno.writeTextFile(FLAG, "");
  if (!flag && had) await Deno.remove(FLAG);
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
      return r.fulfill({
        status: 200,
        contentType: "text/html",
        body: path.startsWith("/w/") ? settings(deletes > 0) : dash(btn),
      });
    });
    const out = await revokeRow(page, (await loadEngineSource())!, {
      url: "https://demo.test/typebots",
      domains: ["demo.test"],
      name: "ks-sim-tb1",
      display: null,
      rowButton: "Delete",
      confirmButton: "Delete",
      rowText: "ks-sim-tb1",
      openVia: "Settings & Members",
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
  name:
    "openVia sim: an icon <title> beside the words: without the marker the list is never opened and nothing is deleted",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(false);
    assertEquals(deletes, 0, JSON.stringify(out));
    assert(!(out as { revoked?: boolean }).revoked, JSON.stringify(out));
  },
});

pwTest({
  name: "openVia sim: with NAV_OPENVIA the one button is pressed, our row (not the other) deleted once",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(true);
    assertEquals(deletes, 1, JSON.stringify(out));
    assert((out as { revoked?: boolean }).revoked === true, JSON.stringify(out));
  },
});

pwTest({
  name: "openVia sim: with NAV_OPENVIA a link that never draws is 'not opened' (needs-human), never already-gone",
  ignore: !HAVE,
  async fn() {
    const { out, deletes } = await run(true, false);
    assertEquals(deletes, 0, JSON.stringify(out));
    const j = JSON.stringify(out);
    assert(!(out as { alreadyGone?: boolean }).alreadyGone, j);
    assert(/not opened/.test(j), j);
  },
});
