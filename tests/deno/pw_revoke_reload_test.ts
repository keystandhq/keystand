// Browser tests (KEYSTAND_PW_CORE and KEYSTAND_PW_ALL=1; skipped otherwise): the only key, on a list that is fetched by the
// page and whose empty state has no wording Keystand knows (Groq, 1.0.15: deleted on the site, reported not proven).
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

const HTML = `<!doctype html><title>keys</title><h1>API Keys</h1><button>Create API Key</button><div id=list></div>
<div id=dlg role=dialog style="display:none"><p>Revoke API Key</p><button id=cf>Revoke Key</button></div>
<script>
 const draw=async()=>{
  if (localStorage.gone && localStorage.nofetch) { list.textContent='Something to look at'; return; }
  const r=await fetch('/api/keys');
  let d=null; try { d=await r.json(); } catch {}
  if (!r.ok || !d || !d.data) { list.textContent='Something went wrong'; return; }
  if (!d.data.length || localStorage.gone) { list.innerHTML='<div>Nothing here <span>make one to start building</span></div>'; return; }
  list.innerHTML='<table><tbody><tr><td>ks-test-a</td><td>gsk_...wxyz</td><td><button data-testid="delete-button">Revoke API Key</button></td></tr></tbody></table>';
  list.querySelector('button').onclick=()=>{dlg.style.display='block'};
 };
 cf.onclick=async()=>{await fetch('/api/delete',{method:'POST'}); localStorage.gone=1; dlg.style.display='none'; draw()};
 draw();
</script>`;

const ROW = { data: [{ id: "key_1", name: "ks-test-a" }] };
const cases: Array<[title: string, status: number, body: unknown, revoked: boolean, nofetch?: boolean]> = [
  ["the list's own data comes back empty", 200, { data: [] }, true],
  ["the list's request fails", 500, { data: [] }, false],
  ["the list answers 200 with an error body", 200, { error: "try later" }, false],
  ["the page draws nothing but the server still lists the key", 200, ROW, false],
  ["the reloaded page never asks for the list", 200, { data: [] }, false, true],
];

for (const [title, status, body, revoked, nofetch] of cases) {
  pwTest({
    name: `playwright revoke, the only key on a fetched list: ${title}: ${revoked ? "revoked" : "not proven"}`,
    ignore: !HAVE,
    async fn() {
      const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
      const s = await launchFresh(dir);
      let presses = 0;
      try {
        // deno-lint-ignore no-explicit-any
        const page = s.page as any;
        // deno-lint-ignore no-explicit-any
        await page.context().route("https://demo.test/**", (r: any) => {
          const path = new URL(r.request().url()).pathname;
          if (path === "/api/delete") {
            presses++;
            return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
          }
          if (path === "/api/keys") {
            return r.fulfill({
              status: presses ? status : 200,
              contentType: "application/json",
              body: JSON.stringify(presses ? body : ROW),
            });
          }
          return r.fulfill({ status: 200, contentType: "text/html", body: HTML });
        });
        if (nofetch) await page.addInitScript(() => localStorage.setItem("nofetch", "1"));
        const out = await revokeRow(page, (await loadEngineSource())!, {
          url: "https://demo.test/keys",
          domains: ["demo.test"],
          name: "ks-test-a",
          display: "gsk_...wxyz",
          expectDisplay: "gsk_...wxyz",
          rowButtonSelector: '[data-testid="delete-button"]',
          confirmButton: "Revoke Key",
        });
        assertEquals("revoked" in out && out.revoked, revoked, JSON.stringify(out));
        // not proven: never "revoked"; the delete is reported as could-not-verify (the list never came back as a list)
        if (!revoked) assert("unverified" in out && out.unverified === true, JSON.stringify(out));
        assertEquals(presses, 1, "the confirm is pressed exactly once");
      } finally {
        await s.close();
        await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    },
  });
}

// A menu's <li>s are drawn whether or not the keys list loaded: only other rows of the keys list itself prove it came back.
const withMenu = (shape: "table" | "li") =>
  `<!doctype html><title>keys</title>
<ul><li><a href="/home">Dashboard</a></li><li><a href="/usage">Usage</a></li><li><a href="/settings">Settings</a></li></ul>
<h1>API Keys</h1><div id=list></div>
<div id=dlg role=dialog style="display:none"><p>Revoke API Key</p><button id=cf>Revoke Key</button></div>
<script>
 const draw=async()=>{
  const r=await fetch('/api/keys');
  if (!r.ok) { list.textContent='Something went wrong'; return; }
  const keys=(await r.json()).data.filter(k=>!(localStorage.gone && k[0]==='ks-test-a'));
  const b='<button data-testid="delete-button">Revoke API Key</button>';
  list.innerHTML=${
    shape === "table"
      ? `'<table><tbody>'+keys.map(k=>'<tr><td>'+k[0]+'</td><td>'+k[1]+'</td><td>'+b+'</td></tr>').join('')+'</tbody></table>'`
      : `'<ul>'+keys.map(k=>'<li><span>'+k[0]+'</span> <span>'+k[1]+'</span> '+b+'</li>').join('')+'</ul>'`
  };
  list.querySelector('button').onclick=()=>{dlg.style.display='block'};
 };
 cf.onclick=async()=>{await fetch('/api/delete',{method:'POST'}); localStorage.gone=1; dlg.style.display='none'; list.innerHTML=''};
 draw();
</script>`;

const OURS = ["ks-test-a", "gsk_...wxyz"], OTHER = ["production", "gsk_...abcd"];
const menuCases: Array<[title: string, shape: "table" | "li", keys: string[][], fails: boolean]> = [
  ["a table, the only key, the list fails to load", "table", [OURS], true],
  ["a table with another key, the list fails to load", "table", [OURS, OTHER], true],
  ["a list of <li>s, the only key, the list fails to load", "li", [OURS], true],
  ["a list of <li>s with another key, the list fails to load", "li", [OURS, OTHER], true],
  ["a table with another key, the list comes back", "table", [OURS, OTHER], false],
  ["a list of <li>s with another key, the list comes back", "li", [OURS, OTHER], false],
];

for (const [title, shape, keys, fails] of menuCases) {
  pwTest({
    name: `playwright revoke, a page with a menu of links: ${title}: ${fails ? "not proven" : "revoked"}`,
    ignore: !HAVE,
    async fn() {
      const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
      const s = await launchFresh(dir);
      let presses = 0;
      try {
        // deno-lint-ignore no-explicit-any
        const page = s.page as any;
        // deno-lint-ignore no-explicit-any
        await page.context().route("https://demo.test/**", (r: any) => {
          const path = new URL(r.request().url()).pathname;
          if (path === "/api/delete") {
            presses++;
            return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
          }
          if (path === "/api/keys") {
            return r.fulfill({
              status: presses && fails ? 500 : 200,
              contentType: "application/json",
              body: JSON.stringify({ data: keys }),
            });
          }
          return r.fulfill({ status: 200, contentType: "text/html", body: withMenu(shape) });
        });
        const out = await revokeRow(page, (await loadEngineSource())!, {
          url: "https://demo.test/keys",
          domains: ["demo.test"],
          name: "ks-test-a",
          rowText: "ks-test-a",
          expectDisplay: "gsk_...wxyz",
          rowButtonSelector: '[data-testid="delete-button"]',
          confirmButton: "Revoke Key",
        });
        assertEquals("revoked" in out && out.revoked, !fails, JSON.stringify(out));
        if (fails) assert("unverified" in out && out.unverified === true, JSON.stringify(out));
        assertEquals(presses, 1, "the confirm is pressed exactly once");
      } finally {
        await s.close();
        await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    },
  });
}
