// DELETE_OVER_REVOKE and BOX_CELLS (on in the product since 1.1.7). Browser tests (KEYSTAND_PW_CORE; skipped otherwise):
// the S5 loop 8 stops, Kong Konnect and Fish Audio.
// Kong: our row's one control opens a popover drawn as role=dialog that is a menu (Edit / Revoke / Delete, no field, box or
// cancel). Switched off (navFlagsOff) it reads as two confirms and stops, nothing deleted. On, its one plain Delete is
// pressed once, then the real confirm. A menu that also holds "Revoke all" is never pressed into.
// Fish: keys drawn as plain boxes, our name and our mask two cells of one box with the Delete control beside them. Without
// `cells` addBoxRows stops its climb at the cells (no box with a control); with it the box is our row, and a revoke on
// such a list presses its Delete once.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";
import { addBoxRows } from "../../src/core/row_controls_page.ts";
import { type NavFlag, navFlagsOff } from "../../src/playwright/nav_flags.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const NAME = "ks-sim-kong1";

const kong = (deleted: boolean, extra: string) =>
  `<!doctype html><title>Personal access tokens</title><h1>Personal access tokens</h1>
<table><thead><tr><th>Name</th><th>Created</th><th></th></tr></thead><tbody>
${deleted ? "" : `<tr><td>${NAME}</td><td>today</td><td><button aria-label="Actions" id=o1>...</button></td></tr>`}
<tr><td>my laptop</td><td>last week</td><td><button aria-label="Actions" id=o2>...</button></td></tr></tbody></table>
<div id=pop role=dialog style="display:none"><button id=ed>Edit</button><button id=rv>Revoke</button><button id=dl>Delete</button>${extra}</div>
<div id=dlg role=dialog style="display:none"><h2>Delete token ${NAME}?</h2><p>This cannot be undone.</p>
<button id=cancel>Cancel</button><button id=cf>Delete</button></div>
<script>
 o1?.addEventListener('click',()=>{pop.style.display='block'});
 o2.addEventListener('click',()=>{window.__wrong=(window.__wrong||0)+1});
 rv.onclick=async()=>{ await fetch('/api/revoke',{method:'POST'}); pop.style.display='none'; };
 ed.onclick=()=>{pop.style.display='none'};
 dl.onclick=()=>{pop.style.display='none';dlg.style.display='block'};
 cancel.onclick=()=>{dlg.style.display='none'};
 cf.onclick=async()=>{ await fetch('/api/delete',{method:'POST'}); dlg.style.display='none'; o1?.closest('tr')?.remove(); };
</script>`;

const FNAME = "ks-sim-fish1";
const fish = (deleted: boolean) =>
  `<!doctype html><title>API keys</title><h1>API keys</h1><div class=list>
${
    deleted
      ? ""
      : `<div class=card><div class=info><div class=cell>${FNAME}</div><div class=cell>sk-fish-ab12••••••••</div></div>
<div class=acts><button id=d1>Delete</button></div></div>`
  }
<div class=card><div class=info><div class=cell>other key</div><div class=cell>sk-fish-zz99••••••••</div></div>
<div class=acts><button id=d2>Delete</button></div></div></div>
<div id=dlg role=dialog style="display:none"><h2>Delete API key?</h2><button id=cancel>Cancel</button><button id=cf>Delete</button></div>
<script>
 d1?.addEventListener('click',()=>{dlg.style.display='block'});
 d2.addEventListener('click',()=>{window.__wrong=(window.__wrong||0)+1});
 cancel.onclick=()=>{dlg.style.display='none'};
 cf.onclick=async()=>{ await fetch('/api/delete',{method:'POST'}); dlg.style.display='none'; d1?.closest('.card')?.remove(); };
</script>`;

async function run(o: { off?: NavFlag; html: (deleted: boolean) => string; name: string; display?: string }) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  const n = { deletes: 0, revokes: 0 };
  if (o.off) navFlagsOff.add(o.off);
  try {
    // deno-lint-ignore no-explicit-any
    const pg = s.page as any;
    // deno-lint-ignore no-explicit-any
    await pg.context().route("https://demo.test/**", (r: any) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/api/delete" || path === "/api/revoke") {
        if (path === "/api/delete") n.deletes++;
        else n.revokes++;
        return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      return r.fulfill({ status: 200, contentType: "text/html", body: o.html(n.deletes > 0) });
    });
    const out = await revokeRow(pg, (await loadEngineSource())!, {
      url: "https://demo.test/settings/tokens",
      domains: ["demo.test"],
      name: o.name,
      ...(o.display ? { display: o.display } : {}),
      method: "auto",
      simple: true,
      // deno-lint-ignore no-explicit-any
    } as any);
    return { out, ...n };
  } finally {
    if (o.off) navFlagsOff.delete(o.off);
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "navmenu sim: Kong's Edit / Revoke / Delete popover, switched off: stops, nothing pressed into",
  ignore: !HAVE,
  async fn() {
    const r = await run({ off: "DELETE_OVER_REVOKE", html: (d) => kong(d, ""), name: NAME });
    assertEquals([r.deletes, r.revokes], [0, 0], JSON.stringify(r.out));
    assert(!(r.out as { revoked?: boolean }).revoked, JSON.stringify(r.out));
  },
});

pwTest({
  name: "navmenu sim: on (the product) Kong's plain Delete is pressed once, then the confirm: our row deleted",
  ignore: !HAVE,
  async fn() {
    const r = await run({ html: (d) => kong(d, ""), name: NAME });
    assertEquals([r.deletes, r.revokes], [1, 0], JSON.stringify(r.out));
    assert((r.out as { revoked?: boolean }).revoked === true, JSON.stringify(r.out));
  },
});

pwTest({
  name: "navmenu sim: on (the product) a menu that also holds Revoke all is never pressed into",
  ignore: !HAVE,
  async fn() {
    const r = await run({ html: (d) => kong(d, "<button id=ra>Revoke all</button>"), name: NAME });
    assertEquals([r.deletes, r.revokes], [0, 0], JSON.stringify(r.out));
  },
});

pwTest({
  name: "box-cells sim: addBoxRows on two cells of one box: without cells no row, with cells the one box",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const pg = s.page as any;
      await pg.setContent(
        `<h1>API keys</h1><div class=list><div class=card><div class=info><div class=cell>${FNAME}</div>
<div class=cell>sk-fish-ab12••••••••</div></div><div class=acts><button>Delete</button></div></div>
<div class=card><div class=info><div class=cell>other key</div><div class=cell>sk-fish-zz99••••••••</div></div>
<div class=acts><button>Delete</button></div></div></div>`,
      );
      const strings = [FNAME, "sk-fish-ab12••••••••"];
      const off = await pg.evaluate(addBoxRows, { strings, start: 0, needCtl: true });
      assertEquals(off.length, 0, JSON.stringify(off));
      await pg.evaluate(() =>
        document.querySelectorAll("[data-ks-row]").forEach((e) => e.removeAttribute("data-ks-row"))
      );
      const on = await pg.evaluate(addBoxRows, { strings, start: 0, needCtl: true, cells: true });
      assert(on.length >= 1 && on[0].includes(FNAME), JSON.stringify(on));
      assertEquals(on.filter((t: string) => t.includes(FNAME)).length, 1, JSON.stringify(on));
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name:
    "box-cells sim (1.1.8, Tolgee): a link that carries our id only in its address is a cell of our row, not a second row",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const pg = s.page as any;
      const T = "ks-sim-tolgee1";
      await pg.setContent(
        `<h1>Personal access tokens</h1><div class=list><div class=card><div class=info><a href="/pats/48213">${T}</a>
<div class=cell>expires never</div></div><div class=acts><a href="/pats/48213/regenerate">Regenerate</a><button>Delete</button></div></div>
<div class=card><div class=info><a href="/pats/39911">my laptop</a></div><div class=acts><a href="/pats/39911/regenerate">Regenerate</a>
<button>Delete</button></div></div></div>`,
      );
      const strings = [T, "48213"];
      const on = await pg.evaluate(addBoxRows, { strings, start: 0, needCtl: true, cells: true });
      const ours = on.filter((t: string) => t.includes(T));
      assertEquals(ours.length, 1, JSON.stringify(on));
      assert(ours[0].includes("Regenerate") && ours[0].includes("Delete"), JSON.stringify(on));
      // the list's other row is listed as its own box (the finder compares them), never merged into ours
      assert(!ours[0].includes("my laptop"), JSON.stringify(on));
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name: "box-cells sim: on (the product) the box is our row and its Delete is pressed once",
  ignore: !HAVE,
  async fn() {
    const r = await run({ html: fish, name: FNAME, display: "sk-fish-ab12••••••••" });
    assertEquals(r.deletes, 1, JSON.stringify(r.out));
    assert((r.out as { revoked?: boolean }).revoked === true, JSON.stringify(r.out));
  },
});

// CHAT_NOTES (on since 1.1.9): Kong on a new account, Intercom's welcome note frame lies over the controls we press. On,
// the note frame is hidden (style only) before each press and our row is deleted once; off, the press times out on the
// frame and nothing is deleted.
const NOTE = `<iframe name="intercom-notification-stack-frame" title="Intercom notifications message"
 style="position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:2147483000;border:0;background:#fff"></iframe>`;

pwTest({
  name: "chat-notes sim: on (the product) Intercom's note over Kong's menu is hidden, our row deleted once",
  ignore: !HAVE,
  async fn() {
    const r = await run({ html: (d) => kong(d, "") + NOTE, name: NAME });
    assertEquals([r.deletes, r.revokes], [1, 0], JSON.stringify(r.out));
    assert((r.out as { revoked?: boolean }).revoked === true, JSON.stringify(r.out));
  },
});

pwTest({
  name: "chat-notes sim: switched off, the press lands on the note frame: nothing deleted",
  ignore: !HAVE,
  async fn() {
    const r = await run({ off: "CHAT_NOTES", html: (d) => kong(d, "") + NOTE, name: NAME });
    assertEquals([r.deletes, r.revokes], [0, 0], JSON.stringify(r.out));
    assert(!(r.out as { revoked?: boolean }).revoked, JSON.stringify(r.out));
  },
});
