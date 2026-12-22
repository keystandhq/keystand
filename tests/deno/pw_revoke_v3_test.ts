// Recipe format 3's delete.path, run through the existing multi-hop revoke (revoke.rowOpen + revoke.after) on fake pages:
// a 1-press path, a 3-press path, an icon-only control found by its name, and the old trap (our row has no control, another
// row has one: nothing is pressed). Needs KEYSTAND_PW_CORE (skipped otherwise); placeholder names only.
// deno-lint-ignore-file no-explicit-any
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { v3RevokeSpec } from "../../src/core/recipe/v3.ts";
import { allowTestRoots } from "./_helpers.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]);
type Obj = Record<string, any>;
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

const TRASH = `<svg width=16 height=16 viewBox="0 0 16 16"><title>Trash</title><path d="M2 2h12v12H2z"/></svg>`;
const OTHER = `<svg width=16 height=16 viewBox="0 0 16 16"><title>Edit</title><path d="M2 2h12v12H2z"/></svg>`;
type Variant = "ok" | "ours-has-none" | "two-in-ours";

/** The keys list: production / ours / staging. `ctl(key)` draws a row's control(s). */
const LIST = (gone: boolean, ctl: (k: string) => string) =>
  `<!doctype html><title>keys</title><h1>API Keys</h1><table><tbody>
<tr><td>production</td><td>mk_...abcd</td><td>${ctl("prod")}</td></tr>
${gone ? "" : `<tr><td>ks-test-a</td><td>mk_...wxyz</td><td>${ctl("ours")}</td></tr>`}
<tr><td>staging</td><td>mk_...efgh</td><td>${ctl("stage")}</td></tr>
</tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Confirm</button>
<button onclick="dlg.style.display='none'">Cancel</button></div>
<script>
 window.who = null;
 for (const b of document.querySelectorAll('[data-k]')) b.onclick = () => {
   const k = b.dataset.k; if (b.dataset.act === 'now') { fetch('/api/delete?k=' + k, {method: 'POST'}).then(() => location.reload()); }
   else { window.who = k; dlg.style.display = 'block'; }
 };
 for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => { location = '/keys/' + b.dataset.go; };
 cf.onclick = () => fetch('/api/delete?k=' + window.who, {method: 'POST'}).then(() => location.reload());
</script>`;
const KEY_PAGE = (k: string) =>
  `<!doctype html><title>key</title><h1>${
    k === "ours" ? "ks-test-a" : k
  }</h1><p>mk_...wxyz</p><a href="#" id=del>Delete</a>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Confirm</button><button onclick="dlg.style.display='none'">Cancel</button></div>
<script>del.onclick=(e)=>{e.preventDefault(); dlg.style.display='block'};
cf.onclick=async()=>{await fetch('/api/delete?k=${k}',{method:'POST'}); location='/keys'};</script>`;

type Page = { list: (gone: boolean) => string; keyPages?: boolean };
const btn = (k: string, label: string, act = "dialog") =>
  `<button data-k="${k}" data-act="${act}" aria-label="">${label}</button>`.replace(' aria-label=""', "");
const PAGES: Record<string, Page> = {
  // 1 press: the row's own Delete key button deletes at once
  one: { list: (g) => LIST(g, (k) => btn(k, "Delete key", "now")) },
  // 1 press, but our row has no control and the others have one
  "one-none": { list: (g) => LIST(g, (k) => k === "ours" ? "" : btn(k, "Delete key", "now")) },
  // 3 presses: View (ours), the key's page Delete, its dialog's Confirm
  three: { list: (g) => LIST(g, (k) => `<button data-go="${k}">View</button>`), keyPages: true },
  "three-none": {
    list: (g) => LIST(g, (k) => k === "ours" ? "" : `<button data-go="${k}">View</button>`),
    keyPages: true,
  },
  // icon-only: an svg with a title, no text and no aria-label; the press opens a dialog with Confirm
  icon: { list: (g) => LIST(g, (k) => btn(k, TRASH)) },
  "icon-none": { list: (g) => LIST(g, (k) => k === "ours" ? btn(k, OTHER) : btn(k, TRASH)) },
  "icon-two": { list: (g) => LIST(g, (k) => k === "ours" ? btn(k, TRASH) + btn(k, TRASH) : btn(k, TRASH)) },
  // the only trash control is in another row's cell... and ours has an unrelated one
  "icon-testid": {
    list: (g) =>
      LIST(
        g,
        (k) =>
          `<button data-k="${k}" data-testid="row-trash-btn"><svg width=16 height=16><path d="M2 2h12v12H2z"/></svg></button>`,
      ),
  },
};

async function run(page: string, d: Obj) {
  const spec = v3RevokeSpec(d);
  assert(spec, "the path maps to a revoke spec");
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  const seen: string[] = [];
  const deleted: string[] = [];
  try {
    const p = s.page as any;
    const def = PAGES[page];
    await p.context().route("https://demo.test/**", (r: any) => {
      const u = new URL(r.request().url());
      seen.push(`${r.request().method()} ${u.pathname}${u.search}`);
      const html = (body: string) => r.fulfill({ status: 200, contentType: "text/html", body });
      if (u.pathname === "/api/delete") {
        deleted.push(u.searchParams.get("k") ?? "");
        return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      if (u.pathname === "/keys") return html(def.list(deleted.includes("ours")));
      if (def.keyPages && u.pathname.startsWith("/keys/")) return html(KEY_PAGE(u.pathname.slice(6)));
      return html("<!doctype html><title>x</title>");
    });
    const out = await revokeRow(p, (await loadEngineSource())!, {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      name: "ks-test-a",
      display: "mk_...wxyz",
      expectDisplay: "mk_...wxyz",
      ...spec,
    } as any);
    return { out: out as Obj, seen, deleted };
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
const nothingPressed = (r: { out: Obj; seen: string[]; deleted: string[] }) => {
  assert(!r.out.revoked, JSON.stringify(r.out));
  assertEquals(r.deleted, [], "no key was deleted");
  assert(!r.seen.some((x) => x.startsWith("POST")), `no request was made: ${r.seen.join(", ")}`);
};

pwTest({
  name: "playwright v3 delete.path: one press in our row (Delete key): revoked, exactly one delete, ours only",
  ignore: !HAVE,
  async fn() {
    const r = await run("one", { path: ["Delete key"] });
    assertEquals(r.out.revoked, true, JSON.stringify(r.out));
    assertEquals(r.deleted, ["ours"]);
  },
});

pwTest({
  name: "playwright v3 delete.path: our row has no control and another row has one: refused, nothing pressed",
  ignore: !HAVE,
  async fn() {
    for (
      const [page, path] of [
        ["one-none", ["Delete key"]],
        ["three-none", ["View", "Delete", "Confirm"]],
        ["icon-none", ["icon:trash", "Confirm"]],
      ] as [string, string[]][]
    ) {
      const r = await run(page, { path });
      nothingPressed(r);
      assert(/in the row, not one/.test(JSON.stringify(r.out)), `${page}: ${JSON.stringify(r.out)}`);
    }
  },
});

pwTest({
  name:
    "playwright v3 delete.path: three presses (View, Delete on the key's page, Confirm in its dialog): revoked once",
  ignore: !HAVE,
  async fn() {
    const r = await run("three", { path: ["View", "Delete", "Confirm"] });
    assertEquals(r.out.revoked, true, JSON.stringify(r.out));
    assertEquals(r.deleted, ["ours"]);
    assertEquals(r.seen.filter((x) => x.startsWith("POST")).length, 1, "the delete is made exactly once");
    assertEquals(
      r.seen.filter((x) => x.startsWith("GET /keys/")),
      ["GET /keys/ours"],
      "only our key's page was opened",
    );
  },
});

pwTest({
  name:
    "playwright v3 delete.path: an icon-only control (svg title Trash, no text) found by icon:trash in our row, then Confirm",
  ignore: !HAVE,
  async fn() {
    const r = await run("icon", { path: ["icon:trash", "Confirm"] });
    assertEquals(r.out.revoked, true, JSON.stringify(r.out));
    assertEquals(r.deleted, ["ours"], "the other rows' identical trash controls were not pressed");
  },
});

pwTest({
  name: "playwright v3 delete.path: an icon-only control named by its test id (icon:trash btn) is found too",
  ignore: !HAVE,
  async fn() {
    const r = await run("icon-testid", { path: ["icon:trash btn", "Confirm"] });
    assertEquals(r.out.revoked, true, JSON.stringify(r.out));
    assertEquals(r.deleted, ["ours"]);
  },
});

pwTest({
  name: "playwright v3 delete.path: two controls named trash in our row: refused, nothing pressed",
  ignore: !HAVE,
  async fn() {
    const r = await run("icon-two", { path: ["icon:trash", "Confirm"] });
    nothingPressed(r);
    assert(/2 controls named trash/.test(JSON.stringify(r.out)), JSON.stringify(r.out));
  },
});
