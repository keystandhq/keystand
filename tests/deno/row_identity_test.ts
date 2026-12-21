// Row identity for a revoke (docs/revoke-simple.md, decided 2026-12-18): the site's own key id (from the create answer or a
// row's own attributes) is certain; our random-first name's unique part picks a row when the site cut the rest; the keys
// list's own JSON answers say whether our key is on the site. Placeholder names only; browser cases on fake pages.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";
import { decide, type Known, randPart, type RowEvidence, stillOurs } from "../../src/core/rowfind.ts";
import { siteIdFromCapture } from "../../src/playwright/capture.ts";
import { summarize, verdictOf } from "../../src/playwright/listtrace.ts";
import { withCreateId } from "../../src/helper/sitekeys.ts";

const NAME = "ks-k7f2-demo";
const ID = "key_8841ab";
const ev = (...rows: string[][]): RowEvidence[] => rows.map((pieces, index) => ({ index, pieces }));

// ---------------------------------------------------------------------------------------------------- plain data
Deno.test("id: a row whose link or attribute carries the site id is certain, among nine lookalikes", () => {
  const rows = Array.from({ length: 9 }, (_, i) => [`ks-m3q${i}-other`, `/keys/key_77${i}0cd/edit`]);
  rows.splice(4, 0, ["something else", `/keys/${ID}/edit`]);
  const d = decide(ev(...rows), { name: NAME, siteKeyId: ID });
  assert(d.action === "pick" && d.pick.index === 4 && d.pick.by === "id" && d.clear, JSON.stringify(d));
});

Deno.test("id: two rows holding the id are refused (a tie), never picked by score", () => {
  const d = decide(ev([NAME, `/keys/${ID}`], ["x", `/keys/${ID}`]), { name: NAME, siteKeyId: ID });
  assert(d.action === "tie" && d.candidates.length === 2, JSON.stringify(d));
});

Deno.test("id: a longer id around ours is another key's", () => {
  const d = decide(ev(["a", `/keys/${ID}-2`], ["b", "nothing"]), { siteKeyId: ID });
  assert(d.action === "none" || (d.action === "pick" && d.pick.by !== "id"), JSON.stringify(d));
});

Deno.test("random part: a truncated name is ours when the unique part is in exactly one row", () => {
  assertEquals(randPart(NAME), "ks-k7f2");
  assertEquals(randPart("keystand-demo-k7f2"), null); // an older name has no random-first part
  const d = decide(ev(["ks-k7f2…"], ["ks-m3q9…"], ["production"]), { name: NAME });
  assert(d.action === "pick" && d.pick.index === 0 && d.pick.by === "name-rand" && d.clear, JSON.stringify(d));
  // two rows with it: refused
  const t = decide(ev(["ks-k7f2…"], ["ks-k7f2-x…"]), { name: NAME });
  assert(t.action === "tie", JSON.stringify(t));
  // glued to more letters is not the part
  assertEquals(decide(ev(["xks-k7f2z"], ["b-key"]), { name: NAME }).action, "none");
  assert(stillOurs(ev(["ks-k7f2…"]), { name: NAME }));
});

Deno.test("old ledger rows (no site id, old labels) behave as before", () => {
  const old: Known = { name: "keystand-demo-k7f2" };
  const d = decide(ev(["keystand-demo-k7f2 Read Only"], ["production"]), old);
  assert(d.action === "pick" && d.pick.index === 0 && d.pick.by === "name-whole", JSON.stringify(d));
  // the only row left shows none of our name: not ours (decided 2026-12-21), assumed already gone
  assertEquals(decide(ev(["production"]), old).action, "none");
  // no random part means no name-rand tool, whatever else the row says
  assertEquals(decide(ev(["ks-k7f2"], ["z"]), old).action, "none");
});

Deno.test("create answer: the id comes from the record that holds our label, not another key's", () => {
  const body = JSON.stringify({
    keys: [{ id: "key_other1", name: "ks-zzz1-x" }],
    created: { id: ID, name: NAME, secret: "x" },
  });
  assertEquals(siteIdFromCapture([body], NAME), ID);
  assertEquals(siteIdFromCapture([body], "ks-nope-x"), null);
  const two = [JSON.stringify({ id: ID, name: NAME }), JSON.stringify({ id: "key_other1", name: NAME })];
  assertEquals(siteIdFromCapture(two, NAME), null);
  assertEquals(siteIdFromCapture([JSON.stringify({ id: "short", name: NAME })], NAME), null);
  assertEquals(siteIdFromCapture([JSON.stringify({ id: ID, name: NAME })], NAME, ID), null); // the id is never the key
});

Deno.test("ledger: the create-response id is a certain pin; an existing id or a strong record is left alone", () => {
  const r = withCreateId(null, ID)!;
  assertEquals([r.siteKeyId, r.confidence, r.rowBy, r.matchedBy], [ID, "certain", "siteKeyId", "create-response"]);
  const added = withCreateId({ confidence: "certain", display: "sk-...abcd", siteKeyId: null, rowBy: "display" }, ID)!;
  assertEquals([added.siteKeyId, added.rowBy, added.display], [ID, "siteKeyId", "sk-...abcd"]);
  const has = { confidence: "certain", siteKeyId: "key_mine99", rowBy: "siteKeyId" };
  assertEquals(withCreateId(has, ID), has);
  const strong = { confidence: "strong", siteKeyId: null };
  assertEquals(withCreateId(strong, ID), strong);
  assertEquals(withCreateId(null, "x"), null);
});

Deno.test("list tracer: ours / absent / unseen from the answers' summaries; bodies are not kept", () => {
  const k = { label: NAME, siteKeyId: ID };
  const ours = summarize("https://demo.test/api/keys", JSON.stringify([{ id: ID, name: NAME }]), k)!;
  assertEquals(verdictOf([ours]), "ours");
  const others = summarize(
    "https://demo.test/api/keys?x=1",
    JSON.stringify({ data: [{ id: "a1b2c3d", name: "prod" }] }),
    k,
  )!;
  assertEquals(verdictOf([others]), "absent");
  // security review 2026-12-21 M2: an empty list is no proof (the list may not have loaded its rows), a keys word only
  // in the query or fragment is no keys call, and records that aren't keys (orgs, members) prove nothing
  assertEquals(verdictOf([summarize("https://demo.test/api/keys", "[]", k)!]), "unseen");
  assertEquals(
    verdictOf([
      summarize("https://demo.test/api/session?token=abc", JSON.stringify({ orgs: [{ id: "o1", name: "x" }] }), k)!,
    ]),
    "unseen",
  );
  assertEquals(
    verdictOf([summarize("https://demo.test/api/keys", JSON.stringify({ data: [{ plan: "free", seats: 3 }] }), k)!]),
    "unseen",
  );
  assertEquals(
    verdictOf([summarize("https://demo.test/api/auth/token/refresh", JSON.stringify({ x: [] }), k)!]),
    "unseen",
  );
  // paged: a list without us on page one proves nothing
  const paged = summarize(
    "https://demo.test/api/keys",
    JSON.stringify({ data: [{ id: "a1b2c3d" }], next_cursor: "abc" }),
    k,
  )!;
  assertEquals(verdictOf([paged]), "unseen");
  // a list that is not a keys call (projects) proves nothing; ours anywhere wins
  const proj = summarize("https://demo.test/api/projects", JSON.stringify([{ id: "p1" }]), k)!;
  assertEquals(verdictOf([proj]), "unseen");
  assertEquals(verdictOf([others, ours]), "ours");
  assertEquals(verdictOf([]), "unseen");
  assertEquals(summarize("https://demo.test/x", "<html>", k), null);
});

// ------------------------------------------------------------------------------------------------ browser, fake pages
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

interface Row {
  k: string;
  html: string;
}
/** A keys page that draws its rows from /api/keys (after `delay` ms) and answers a delete in a dialog. `api` is what
 * /api/keys answers (null: it does not exist). `draw`: the rows the page shows. */
function page(draw: Row[], o: { delay?: number; empty?: string } = {}): string {
  return `<!doctype html><title>keys</title><h1>API Keys</h1><div id=box></div><p id=none style="display:none">${
    o.empty ?? ""
  }</p>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Delete key</button></div>
<script>
const gone=JSON.parse(localStorage.gone||'[]'); let cur=null;
const rows=${JSON.stringify(draw)}.filter(r=>!gone.includes(r.k));
fetch('/api/keys').then(r=>r.text()).catch(()=>'').then(()=>setTimeout(()=>{
  box.innerHTML='<table><tbody>'+rows.map(r=>'<tr data-k="'+r.k+'"><td>'+r.html+'</td><td><button class=del aria-label="Delete">Delete</button></td></tr>').join('')+'</tbody></table>';
  document.querySelectorAll('button.del').forEach(b=>b.onclick=()=>{cur=b.closest('tr').dataset.k;dlg.style.display='block';});
},${o.delay ?? 0}));
cf.onclick=()=>{localStorage.pressed=(localStorage.pressed||'')+cur+',';gone.push(cur);localStorage.gone=JSON.stringify(gone);dlg.style.display='none';document.querySelector('tr[data-k="'+cur+'"]').remove();};
</script>`;
}

async function run(html: string, api: unknown | null, extra: Record<string, unknown> = {}) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const p = s.page as any;
    await p.context().route("https://demo.test/**", (r: any) => {
      const u = new URL(r.request().url());
      if (u.pathname === "/api/keys") {
        return api === null
          ? r.fulfill({ status: 404, contentType: "text/plain", body: "no" })
          : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(api) });
      }
      // after a delete the list is drawn without the row (localStorage), whatever the page is asked
      return r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    });
    const out = await revokeRow(p, (await loadEngineSource())!, {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      name: NAME,
      rowButton: "Delete",
      confirmButton: "Delete key",
      ...extra,
    });
    const pressed: string | null = await p.evaluate(() => localStorage.getItem("pressed")).catch(() => null);
    return { out, pressed };
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "row identity: the row whose link carries the site id is deleted among nine lookalikes",
  ignore: !HAVE,
  async fn() {
    const rows: Row[] = Array.from(
      { length: 9 },
      (_, i) => ({ k: `o${i}`, html: `ks-m3q${i}-demo <a href="/keys/key_77${i}0cd">open</a>` }),
    );
    rows.splice(5, 0, { k: "ours", html: `renamed on the site <a href="/keys/${ID}">open</a>` });
    const { out, pressed } = await run(page(rows), [], { siteKeyId: ID });
    assert("revoked" in out && out.revoked && out.found?.by === "id" && out.found.clear, JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "row identity: two rows carrying the site id are refused, nothing pressed",
  ignore: !HAVE,
  async fn() {
    const rows: Row[] = [{ k: "a", html: `x <a href="/keys/${ID}">o</a>` }, {
      k: "b",
      html: `y <a href="/keys/${ID}">o</a>`,
    }];
    const { out, pressed } = await run(page(rows), [], { siteKeyId: ID });
    assert("error" in out && out.errorInfo.kind === "match-tie", JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "row identity: a name cut to its random part is deleted when only one row has it",
  ignore: !HAVE,
  async fn() {
    const rows: Row[] = [{ k: "a", html: "ks-m3q9…" }, { k: "ours", html: "ks-k7f2…" }, { k: "c", html: "production" }];
    const { out, pressed } = await run(page(rows), []);
    assert("revoked" in out && out.revoked && out.found?.by === "name-rand", JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "list answer: it holds our id but the rows draw late (13 s): the row is waited for, then deleted",
  ignore: !HAVE,
  async fn() {
    const rows: Row[] = [{ k: "a", html: "production" }, {
      k: "ours",
      html: `ks-k7f2-demo <a href="/keys/${ID}">o</a>`,
    }];
    const { out, pressed } = await run(page(rows, { delay: 13000 }), [{ id: ID, name: NAME }], { siteKeyId: ID });
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "list answer: it lists other keys and not ours: already gone (list-response), nothing pressed",
  ignore: !HAVE,
  async fn() {
    const rows: Row[] = [{ k: "a", html: "production" }, { k: "b", html: "staging" }];
    const { out, pressed } = await run(page(rows), [{ id: "key_o1o1o1", name: "production" }], { siteKeyId: ID });
    assert("alreadyGone" in out && out.alreadyGone && out.by === "list-response", JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "list answer: an empty list answer and an empty page: already gone (list-response)",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(page([]), []);
    assert("alreadyGone" in out && out.alreadyGone && out.by === "list-response", JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "list answer: none was read and the page drew nothing: the list did not load (needs a person), nothing pressed",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(page([]), null);
    assert("error" in out, JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "old ledger row: no site id and an old-format name is deleted by the whole name as before",
  ignore: !HAVE,
  async fn() {
    const rows: Row[] = [{ k: "a", html: "production" }, { k: "ours", html: "keystand-demo-k7f2 Read Only" }];
    const { out, pressed } = await run(page(rows), null, { name: "keystand-demo-k7f2" });
    assert("revoked" in out && out.revoked && out.found?.by === "name-whole", JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});
