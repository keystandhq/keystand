// Live: needs Chrome and a playwright-core module (KEYSTAND_PW_CORE=<path to playwright-core/index.mjs>); skipped otherwise.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { answerWelcome, FIRST_TIME_REASONS, firstTimePage } from "../../tools/pw_get.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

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

pwTest({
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

      const denied = await runPlan(s.page, plan, { mode: "mint", approveMint: () => Promise.resolve(false) });
      assertEquals(denied.status, "error");
      assert(/not approved/.test(denied.error!));

      const made = await runPlan(s.page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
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

// ---- the steps that need more than a click: reveal, emailed code + {code}, permission boxes, key from a response ----
const mini = (site: string, steps: unknown[], extra: Record<string, unknown> = {}) =>
  planRecipe({
    format: "keystand.recipe/2",
    site,
    domains: [`${site}.test`],
    startUrl: `https://${site}.test/keys`,
    loginPatterns: ["/login"],
    steps,
    ...extra,
    // deno-lint-ignore no-explicit-any
  } as any);
const sel = (css: string) => [[css]];

async function withPage(
  host: string,
  routes: Record<string, string | ((r: any) => Promise<void> | void)>,
  fn: (page: any) => Promise<void>,
) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const ctx = (s.page as any).context();
    for (const [pat, h] of Object.entries(routes)) {
      await ctx.route(
        `https://${host}${pat}`,
        (r: any) => typeof h === "string" ? r.fulfill({ status: 200, contentType: "text/html", body: h }) : h(r),
      );
    }
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "playwright run: emailed code fills {code}; reveal button pressed before the key is read; code reader missing is an error",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Create Token</button><div id=v style="display:none">
      <input aria-label="Enter verification code"><div id=o></div></div>
      <script>mk.onclick=()=>{v.style.display='block'};
      document.querySelector('input').oninput=(e)=>{ if(e.target.value==='123456') o.innerHTML='<button id=rv>Reveal Secret Key</button><span id=k></span>'; };
      document.addEventListener('click',(e)=>{ if(e.target.id==='rv') document.getElementById('k').textContent='sk_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'; });</script>`;
    const plan = mini("clerk", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.gmailCode", parameters: { from: "clerk.com", since: 15, want: "code" } },
      { type: "customStep", name: "keystand.fill", parameters: { selectors: sel("input"), value: "{code}" } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { prefix: "sk_", reveal: { text: "Reveal Secret Key" } },
      },
    ]);
    await withPage("clerk.test", { "/**": html }, async (page) => {
      const noReader = await runPlan(page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(noReader.status, "error");
      assert(/no reader/.test(noReader.error!), String(noReader.error));
      const asked: unknown[] = [];
      const r = await runPlan(page, plan, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        emailCode: (q) => {
          asked.push(q);
          return Promise.resolve("123456");
        },
      });
      assertEquals(r.status, "minted", String(r.error));
      // `after` is the time of the earlier code request (mail must be newer): a timestamp, so only its presence is checked
      assertEquals(asked.map((q) => ({ ...(q as object), after: typeof (q as { after?: unknown }).after })), [
        { from: "clerk.com", since: 15, want: "code", after: "number" },
      ]);
      assertEquals(r.keyLength, 35);
      assert(!JSON.stringify(r).includes("Zz9Yy8Xx"));
    });
  },
});

pwTest({
  name:
    "playwright run: permission boxes are ticked as asked and the rest unticked; a permission outside the list is refused",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title>
      <label><input type=checkbox aria-label="domains.domain:read" checked> domains.domain:read</label>
      <label><input type=checkbox aria-label="domains.dns:update"> domains.dns:update</label>
      <label><input type=checkbox aria-label="domains.transfer:execute" checked> domains.transfer:execute</label>
      <button>Create Token</button>`;
    const plan = mini("godaddy", [
      { type: "customStep", name: "keystand.checkPerms", parameters: {} },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "gd_" } },
    ], {
      permsAllowed: ["domains.domain:read", "domains.dns:update", "domains.transfer:execute"],
      perms: ["domains.domain:read"],
    });
    await withPage("godaddy.test", { "/**": html }, async (page) => {
      const bad = await runPlan(page, plan, { mode: "canary", perms: ["domains.contact:update"] });
      assertEquals(bad.status, "error");
      assert(/not an allowed permission/.test(bad.error!), String(bad.error));
      const ok = await runPlan(page, plan, { mode: "canary", perms: ["domains.dns:update", "domains.domain:read"] });
      assertEquals(ok.status, "canary-ok");
      const state = await page.evaluate(() => [...document.querySelectorAll("input")].map((i: any) => i.checked));
      assertEquals(state, [true, true, false]); // transfer:execute was unticked
    });
  },
});

pwTest({
  name: "playwright run: a key that only appears in a network response is taken from the named field",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Create</button><script>
      mk.onclick=()=>fetch('/api/v4/user/tokens',{method:'POST'}).then(r=>r.text());</script>`;
    const plan = mini("cf", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create"]] } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { from: "response", urlPrefix: "https://cf.test/api/v4/user/tokens" },
      },
    ]);
    await withPage("cf.test", {
      "/keys": html,
      "/api/v4/user/tokens": (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            result: { id: "0123456789abcdef0123456789abcdef", value: "Tok_9Zx8Yw7Vu6Ts5Rq4Pn3Om2Lk1Jh0Gf" },
          }),
        }),
    }, async (page) => {
      const r = await runPlan(page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(r.status, "minted");
      assertEquals(r.takeKey()?.startsWith("Tok_9Zx8"), true); // the id field next to it was not taken
    });
  },
});

// ---- revoke ----
pwTest({
  name: "playwright run: a row-scoped reveal that only copies takes what our row's own button copied, no other row's",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>Keys</title><body><button id=mk>Create</button>
<table><tbody id=tb><tr><td>production</td><td>up_••••</td><td><button onclick="window.wrong=true;navigator.clipboard.writeText('up_'+'OtherKeyOtherKey9911')">Copy full key</button></td></tr></tbody></table>
<script>window.wrong=false; mk.onclick=()=>{const tr=document.createElement('tr');tr.innerHTML='<td>ks-test-ours</td><td>up_••••</td><td><button>Copy full key</button></td>';
tr.querySelector('button').onclick=()=>navigator.clipboard.write([new ClipboardItem({'text/plain':new Promise(r=>setTimeout(()=>r(new Blob(['up_'+'Zq9XvB3nT7mLpR2sKd8W'],{type:'text/plain'})),300))})]); tb.prepend(tr)};</script>`;
    const plan = mini("copyrow", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: sel("#mk") } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { prefix: "up_", reveal: { scope: "row", text: "copy full key" } },
      },
    ]);
    await withPage("copyrow.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, {
        label: "ks-test-ours",
        mode: "mint",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(r.status, "minted", JSON.stringify(r.error));
      assertEquals(r.takeKey(), "up_" + "Zq9XvB3nT7mLpR2sKd8W");
      assertEquals(await page.evaluate(() => (globalThis as any).wrong), false);
    });
  },
});

import { runRevoke } from "../../src/playwright/revoke.ts";

const REVOKE_HTML = (names: string[]) =>
  `<!doctype html><title>keys</title><table><thead><tr><th>Name</th><th>Key</th><th></th></tr></thead><tbody id=tb></tbody></table>
<div id=menu role=menu style="display:none"><button role=menuitem id=del>Delete</button></div>
<div id=dlg role=dialog style="display:none"><p>Type the key name</p><input type=text id=nm><button id=cf>Delete</button></div>
<script>
 const names=JSON.parse(sessionStorage.names||${
    JSON.stringify(JSON.stringify(names))
  }); let cur=null; // a delete outlives a reload
 const tb=document.getElementById('tb');
 const draw=()=>{tb.innerHTML=''; names.forEach((n)=>{const tr=document.createElement('tr'); tr.innerHTML='<td>'+n+'</td><td>sk_••••••••'+(n.length*7%90+10)+'x</td><td><button aria-label="Open menu">⋯</button></td>'; tr.querySelector('button').onclick=()=>{cur=n; menu.style.display='block'}; tb.appendChild(tr)})};
 draw();
 del.onclick=()=>{menu.style.display='none'; dlg.style.display='block'};
 cf.onclick=()=>{ if(nm.value===cur){ names.splice(names.indexOf(cur),1); sessionStorage.names=JSON.stringify(names); dlg.style.display='none'; draw(); } };
</script>`;

pwTest({
  name:
    "playwright revoke: pinned by the key's name, approved, menu then typed confirm, proven gone; a name inside another row's name refuses",
  ignore: !HAVE,
  async fn() {
    const target = {
      site: "demo",
      domains: ["demo.test"],
      keysPage: "https://demo.test/keys",
      revoke: {
        rowText: "{label}",
        rowButton: "Open menu",
        menuItem: "Delete",
        confirmType: "{label}",
        confirmButton: "Delete",
      },
    };
    const key = "sk_abcdefghijklmnopqrstuvwxyz0123";
    await withPage("demo.test", { "/**": REVOKE_HTML(["ks-test-a", "ks-test-a2", "other-key"]) }, async (page) => {
      // "ks-test-a" is inside "ks-test-a2": two rows carry it, so nothing may be clicked
      const amb = await runRevoke(page, target, { label: "ks-test-a", key, approve: () => Promise.resolve(true) });
      assertEquals(amb.status, "needs-human");
      assertEquals(await page.evaluate(() => document.querySelectorAll("tbody tr").length), 3);
      // a unique name, but not approved: nothing is clicked
      const no = await runRevoke(page, target, { label: "ks-test-a2", key, approve: () => Promise.resolve(false) });
      assertEquals(no.status, "refused");
      assertEquals(await page.evaluate(() => document.querySelectorAll("tbody tr").length), 3);
      // approved: menu, typed name, confirm; the row is gone
      const ok = await runRevoke(page, target, { label: "ks-test-a2", key, approve: () => Promise.resolve(true) });
      assertEquals(ok.status, "revoked", String(ok.reason));
      assertEquals(
        await page.evaluate(() => [...document.querySelectorAll("tbody tr td:first-child")].map((e) => e.textContent)),
        ["ks-test-a", "other-key"],
      );
    });
    const off = await runRevoke({} as never, { ...target, keysPage: "https://example.com/keys" }, { label: "x", key });
    assertEquals(off.status, "refused");
  },
});

pwTest({
  name: "playwright revoke: a key list that loads seconds after the page's menu is waited for",
  ignore: !HAVE,
  async fn() {
    const html =
      `<!doctype html><title>keys</title><nav><ul><li>Home</li><li>Settings</li></ul></nav><table><tbody id=tb></tbody></table>
<script>
 setTimeout(()=>{tb.innerHTML='<tr><td>ks-test-slow</td><td><button>Delete</button></td></tr>';
   tb.querySelector('button').onclick=()=>{tb.innerHTML=''}}, 6000);
</script>`;
    const target = {
      site: "demo",
      domains: ["slow.test"],
      keysPage: "https://slow.test/keys",
      revoke: { rowText: "{label}", rowButton: "Delete" },
    };
    await withPage("slow.test", { "/**": html }, async (page) => {
      const r = await runRevoke(page, target, {
        label: "ks-test-slow",
        key: "sk_abcdefghijklmnopqrstuvwxyz0123",
        approve: () => Promise.resolve(true),
      });
      assertEquals(r.status, "revoked", String(r.reason));
    });
  },
});

pwTest({
  name: "playwright revoke: a responsive list whose table is hidden is read from the cards the window shows",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><nav><ul><li>Home</li><li>Settings</li></ul></nav>
<table style="display:none"><tbody><tr><td>ks-test-card</td><td><button>Delete</button></td></tr></tbody></table>
<div id=list>
 <div id=ours><div>ks-test-card</div><div>created today</div><div><button id=del aria-label="Delete ks-test-card">Delete</button> <button>Rename</button></div></div>
 <div><div>Initial Key</div><div>created today</div><div><button aria-label="Delete Initial Key" onclick="document.title='wrong'">Delete</button> <button>Rename</button></div></div>
</div>
<script>
 if(localStorage.gone){ours.remove()}
 else del.onclick=()=>{localStorage.gone=1; ours.remove()};
</script>`;
    const target = {
      site: "demo",
      domains: ["cards.test"],
      keysPage: "https://cards.test/keys",
      revoke: { rowText: "{label}", rowButton: "Delete" },
    };
    await withPage("cards.test", { "/**": html }, async (page) => {
      const r = await runRevoke(page, target, {
        label: "ks-test-card",
        key: "sk_abcdefghijklmnopqrstuvwxyz0123",
        approve: () => Promise.resolve(true),
      });
      assertEquals(r.status, "revoked", String(r.reason));
    });
  },
});

pwTest({
  name: "playwright run: a step with only a text pattern uses the caller's --scope value; no value is an error",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=o></div>
      <div role=button onclick="o.textContent='picked acme'">Acme Org Pro 3 projects</div>
      <div role=button onclick="o.textContent='picked other'">Other Org Free 1 project</div>
      <button>New key</button>`;
    const plan = mini("sb", [
      { type: "click", selectors: [], keystand: { textRe: "{scope:org}(?:\\s.*)?" } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/New key"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sb_" } },
    ]);
    assertEquals(plan.unsupported, []);
    await withPage("sb.test", { "/**": html }, async (page) => {
      const none = await runPlan(page, plan, { mode: "canary" });
      assertEquals(none.status, "error");
      assert(/--scope org/.test(none.error!), String(none.error));
      const ok = await runPlan(page, plan, { mode: "canary", scopes: { org: "Acme Org" } });
      assertEquals(ok.status, "canary-ok");
      assertEquals(await page.evaluate(() => document.getElementById("o")!.textContent), "picked acme");
    });
  },
});

// ---- a key the page only hands over through its Copy button (Hyperbolic): never in the DOM ----
pwTest({
  name: "playwright run: a key that is only written to the clipboard is taken from the copy",
  ignore: !HAVE,
  async fn() {
    const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/hyperbolic.json`));
    const plan = planRecipe(recipe);
    const html = `<!doctype html><title>Keys</title><body><button>Create API Key</button>
<table><tbody id=rows><tr data-key-id="k-old-1"><td>older key</td><td>sk_live_abcd...older</td><td><button aria-label="Revoke"></button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><input placeholder="e.g. CI deploys"><button id=mk>Create Key</button></div>
<div id=done style="display:none"><p>Copy it now, it is shown once.</p><button id=cp aria-label="Copy to clipboard">&#x2398;</button><button>Key Saved</button></div>
<script>
const KEY='sk_live_'+'Zq9XvB3nT7mLpR2sKd8Wc4Yh';
document.querySelector('button').onclick=()=>{dlg.style.display='block'};
mk.onclick=()=>{rows.insertAdjacentHTML('beforeend','<tr data-key-id="k-new-2"><td>the new key</td><td>sk_live_abcd...wxyz</td><td><button aria-label="Revoke"></button></td></tr>');dlg.style.display='none';setTimeout(()=>{done.style.display='block'},1200)};
cp.onclick=()=>{navigator.clipboard.writeText(KEY)};
</script>`;
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const ctx = (s.page as any).context();
      await ctx.route(
        "https://app.hyperbolic.ai/**",
        // deno-lint-ignore no-explicit-any
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: html }),
      );
      const made = await runPlan(s.page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(made.status, "minted", made.error);
      assertEquals(made.keyLength, 32);
      assert(!JSON.stringify(made).includes("Zq9XvB3n"), "the key must not appear in the result");
      assert(made.takeKey()?.startsWith("sk_live_"));
      // the new row is pinned the way the extension does it: the list as it was at the click, then the row that was not there
      assertEquals(made.pin?.sawBefore, true);
      assertEquals(made.pin?.newRows.length, 1);
      assertEquals(made.pin?.newRows[0].display, "sk_live_abcd...wxyz");
      assert(made.pin?.newRows[0].text?.includes("the new key"));
      assert(!JSON.stringify(made.pin).includes("Zq9XvB3n"), "no key in the pin");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

// ---- the helper's revoke (revokeRow: the extension's page rules through Playwright) ----
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { emptyListShown, loadEngineSource, namedRows } from "../../src/playwright/rows.ts";

// the masked-key column is `display:none` below a width (Groq's `hidden lg:table-cell`): the row shows only its name
const GROQ_LIKE = (rows: string[][]) =>
  `<!doctype html><title>keys</title><style>.lg{display:none}</style><table><thead><tr><th>Name</th><th class=lg>Key</th><th></th></tr></thead><tbody id=tb></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Revoke API Key</p><button id=cf>Revoke Key</button></div>
<script>
 const rows=JSON.parse(localStorage.rows||${
    JSON.stringify(JSON.stringify(rows))
  }); let cur=null; const tb=document.getElementById('tb');
 const draw=()=>{tb.innerHTML=''; rows.forEach((r)=>{const tr=document.createElement('tr'); tr.innerHTML='<td>'+r[0]+'</td><td class=lg>'+r[1]+'</td><td><button data-testid="delete-button">Revoke API Key</button></td>'; tr.querySelector('button').onclick=()=>{cur=r; dlg.style.display='block'}; tb.appendChild(tr)})};
 draw(); cf.onclick=()=>{rows.splice(rows.indexOf(cur),1); localStorage.rows=JSON.stringify(rows); dlg.style.display='none'; draw()};
</script>`;

pwTest({
  name:
    "playwright revoke (helper job): a hidden masked-key column still pins the row; a different display no longer vetoes our named row; the row is proved gone",
  ignore: !HAVE,
  async fn() {
    const engine = await loadEngineSource();
    const base = {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      rowButtonSelector: '[data-testid="delete-button"]',
      confirmButton: "Revoke Key",
      name: "ks-test-a",
    };
    await withPage(
      "demo.test",
      { "/**": GROQ_LIKE([["ks-test-a", "gsk_...wxyz"], ["other-key", "gsk_...abcd"]]) },
      async (page) => {
        // 2026-12-18 (docs/revoke-simple.md): a display that is not the row's no longer vetoes; our name is in the row, so
        // that row is the match (the old rule refused: this is a listed loosening, never another row)
        // the right display: revoked, and only our row went
        const ok = await revokeRow(page, engine!, { ...base, display: "gsk_...zzzz", expectDisplay: "gsk_...nope" });
        assertEquals("revoked" in ok && ok.revoked, true, JSON.stringify(ok));
        assertEquals(
          await page.evaluate(() =>
            [...document.querySelectorAll("tbody tr td:first-child")].map((e) => e.textContent)
          ),
          ["other-key"],
        );
      },
    );
    // off the recipe's domains: refused before anything loads
    const off = await revokeRow({} as never, engine!, { ...base, url: "https://example.com/keys", display: "x" });
    assertEquals("error" in off && off.errorInfo.kind, "off-domain");
  },
});

pwTest({
  name:
    "playwright run: a create button that only appears after a slow bot check is waited for, not given up on at 8 s",
  ignore: !HAVE,
  async fn() {
    const plan = planRecipe({
      format: "keystand.recipe/2",
      site: "slowdemo",
      domains: ["slow.test"],
      startUrl: "https://slow.test/keys",
      keysPage: "https://slow.test/keys",
      steps: [
        { type: "click", selectors: [["text/Create"]] },
        { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Submit"]] } },
      ],
      // deno-lint-ignore no-explicit-any
    } as any);
    const html =
      `<!doctype html><title>k</title><button id=c onclick="setTimeout(()=>{const b=document.createElement('button');b.textContent='Submit';document.body.appendChild(b)},10000)">Create</button>`;
    await withPage("slow.test", { "/**": html }, async (page) => {
      await page.goto("https://slow.test/keys");
      const r = await runPlan(page, plan, { mode: "canary" });
      assertEquals(r.status, "canary-ok", String(r.error));
    });
  },
});

pwTest({
  name: "playwright revoke: a native confirm is accepted only when its text is the recipe's, else cancelled",
  ignore: !HAVE,
  async fn() {
    const html = (msg: string) =>
      `<!doctype html><title>Keys</title><table><tbody>
      <tr id=ours><td>ks-test-native</td><td><button onclick="if(confirm('${msg}')){sessionStorage.gone=1;this.closest('tr').remove()}">Delete</button></td></tr>
      <tr><td>Main</td><td><button>Delete</button></td></tr></tbody></table><script>if(sessionStorage.gone)ours.remove()</script>`;
    const target = {
      site: "nat",
      domains: ["nat.test"],
      keysPage: "https://nat.test/keys",
      revoke: { rowText: "{label}", rowButton: "Delete", nativeConfirm: "Delete this API key?" },
    };
    const opts = { label: "ks-test-native", key: "unused", approve: () => Promise.resolve(true) };
    await withPage("nat.test", { "/**": html("Delete this API key? Apps using it will stop.") }, async (page) => {
      const r = await runRevoke(page, target, opts);
      assertEquals(r.status, "revoked", r.reason);
    });
    await withPage("nat.test", { "/**": html("Delete your whole account?") }, async (page) => {
      const r = await runRevoke(page, target, opts);
      assertEquals(r.status, "error");
      assert(/was cancelled/.test(r.reason!), String(r.reason));
      assertEquals(await page.locator("tbody tr").count(), 2);
    });
  },
});

pwTest({
  name:
    "playwright run: onboarding steps an existing account skips don't hide a late sign-out; nothing is called signed out or untouched after the create click",
  ignore: !HAVE,
  async fn() {
    const opt = (t: string) => ({ type: "click", selectors: [[`aria/${t}`]], keystand: { optional: true } });
    const late = `<!doctype html><title>t</title><h1>Loading</h1>
      <script>setTimeout(() => location = '/login', 12000)</script>`;
    const bare = mini("demo", [
      opt("Accept terms"),
      opt("Skip survey"),
      opt("Continue"),
      { type: "click", selectors: [["aria/API Keys"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "dk_" } },
    ]);
    await withPage("demo.test", { "/keys": late, "/login": "<!doctype html><h1>Hello</h1>" }, async (page) => {
      const r = await runPlan(page, bare, { mode: "canary", stepTimeoutMs: 1500 });
      assertEquals(r.status, "needs-login", r.error);
    });
    // the create click is step 0, the key never shows and the page offers to sign in: a key may exist, so never a replay
    const made =
      `<!doctype html><title>t</title><button onclick="document.body.textContent = 'Sign in'">Create Token</button>`;
    const one = mini("demo", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "dk_" } },
    ]);
    await withPage("demo.test", { "/**": made }, async (page) => {
      const r = await runPlan(page, one, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        stepTimeoutMs: 1500,
      });
      assertEquals(r.status, "error", r.error);
      assertEquals(r.untouched ?? false, false);
    });
  },
});

// ---- a key list that is not a table (Convex): rows are plain divs, the row is the box around its own delete button ----
const DIV_LIST = (rows: Array<{ name: string; button: boolean }>, after = "persist") =>
  `<!doctype html><title>tokens</title><button>Create Token</button><div id=list class=list></div>
<div id=dlg role=dialog style="display:none"><p>Delete access token</p><button id=cf>Delete</button></div>
<script>
 window.pressed=[]; let cur=null;
 const load=()=>JSON.parse(sessionStorage.rows||${JSON.stringify(JSON.stringify(rows))});
 const save=(r)=>sessionStorage.rows=JSON.stringify(r);
 const draw=(rs)=>{list.innerHTML='<div>Team access tokens</div>'; rs.forEach((r)=>{const d=document.createElement('div');
   d.innerHTML='<div><div>'+r.name+'</div><div>Never used</div></div>'+(r.button?'<button>Delete</button>':'');
   const b=d.querySelector('button'); if(b) b.onclick=()=>{cur=r.name; window.pressed.push(r.name); dlg.style.display='block'}; list.appendChild(d)});
   if(!rs.length) list.innerHTML='You have not created any team access tokens yet.'};
 draw(load());
 cf.onclick=()=>{dlg.style.display='none'; const left=load().filter((r)=>r.name!==cur);
   if(${JSON.stringify(after)}==='persist') save(left);
   draw(left);};
</script>`;
const divTarget = {
  site: "divs",
  domains: ["divs.test"],
  keysPage: "https://divs.test/tokens",
  loginPatterns: ["/login"],
  revoke: { rowText: "{label}", rowButton: "Delete", confirmButton: "Delete" },
};
const divOpts = { label: "ks-test-ours", key: "unused", approve: () => Promise.resolve(true), timeoutMs: 6000 };

pwTest({
  name: "playwright revoke: a key list of plain divs, two cells a row: only our row's button is pressed",
  ignore: !HAVE,
  async fn() {
    const rows = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    await withPage("divs.test", { "/**": DIV_LIST(rows) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
      assertEquals(await page.evaluate(() => JSON.parse(sessionStorage.rows)), [rows[0]]);
    });
  },
});

pwTest({
  name: "playwright revoke: a key list of plain divs whose only row is ours ends on the empty state",
  ignore: !HAVE,
  async fn() {
    await withPage("divs.test", { "/**": DIV_LIST([{ name: "ks-test-ours", button: true }]) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
    });
  },
});

pwTest({
  name: "playwright revoke: a consent banner in a shadow root over the list is declined, never accepted",
  ignore: !HAVE,
  async fn() {
    const rows = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    const banner = `<div id=transcend-shadow-root></div><script>
      const host = document.getElementById('transcend-shadow-root');
      host.style.cssText = 'position:fixed;inset:0;z-index:99';
      host.attachShadow({ mode: 'open' }).innerHTML = '<div style="position:fixed;inset:0;background:rgba(0,0,0,.3)">'
        + '<button id=a>Agree</button><button id=r>Reject All, Except Strictly Necessary</button></div>';
      host.shadowRoot.getElementById('a').onclick = () => { sessionStorage.agreed = '1'; host.remove(); };
      host.shadowRoot.getElementById('r').onclick = () => { sessionStorage.declined = '1'; host.remove(); };
      if (sessionStorage.declined || sessionStorage.agreed) host.remove();
    </script>`;
    await withPage("divs.test", { "/**": DIV_LIST(rows) + banner }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
      assertEquals(await page.evaluate(() => sessionStorage.agreed ?? null), null);
      assertEquals(await page.evaluate(() => sessionStorage.declined), "1");
      assertEquals(await page.evaluate(() => JSON.parse(sessionStorage.rows)), [rows[0]]);
    });
  },
});

pwTest({
  name: "playwright revoke: our row has no delete button and another row has one: nothing is pressed",
  ignore: !HAVE,
  async fn() {
    const rows = [{ name: "ks-test-ours", button: false }, { name: "production", button: true }];
    await withPage("divs.test", { "/**": DIV_LIST(rows) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), []);
    });
  },
});

pwTest({
  name: "playwright revoke: a row that only disappears in the page and is back after a reload is not revoked",
  ignore: !HAVE,
  async fn() {
    const rows = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    await withPage("divs.test", { "/**": DIV_LIST(rows, "page-only") }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "error", JSON.stringify(r));
      assert(/after a reload|still/.test(r.reason!), String(r.reason));
    });
  },
});

pwTest({
  name:
    "playwright revoke: a list the site serves from a cache for a while after the delete is loaded again, and pressed once",
  ignore: !HAVE,
  async fn() {
    const rows = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    let deleted = 0, loads = 0;
    const html = (rs: typeof rows) =>
      DIV_LIST(rs, "page-only").replace("sessionStorage.rows||", "").replace(
        "cf.onclick=()=>{",
        "cf.onclick=()=>{fetch('/bye');",
      );
    const routes = {
      "/**": (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          // the first load after the delete is the cached list, with our row still in it
          body: html(deleted && ++loads > 1 ? [rows[0]] : rows),
        }),
      // registered last, so it wins over /**
      "/bye": (r: any) => {
        deleted++;
        return r.fulfill({ status: 200, body: "" });
      },
    };
    await withPage("divs.test", routes, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
      assertEquals(deleted, 1);
      assert(loads >= 2, `loads ${loads}`);
    });
  },
});

pwTest({
  name: "playwright revoke: signed out by the time the row should be gone is not revoked",
  ignore: !HAVE,
  async fn() {
    let out = false;
    const html = DIV_LIST([{ name: "ks-test-ours", button: true }], "page-only").replace(
      "cf.onclick=()=>{",
      "cf.onclick=()=>{fetch('/bye');",
    );
    const routes = {
      "/**": (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: out ? "<!doctype html><script>history.replaceState(0,'','/login')</script><p>Sign in" : html,
        }),
      // registered last: Playwright tries the newest route first
      "/bye": (r: any) => {
        out = true;
        return r.fulfill({ status: 200, body: "" });
      },
    };
    await withPage("divs.test", routes, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "error", JSON.stringify(r));
    });
  },
});

pwTest({
  name: "playwright revoke: a row element that shows another key by the time of the click is not pressed",
  ignore: !HAVE,
  async fn() {
    const rows = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    await withPage("divs.test", { "/**": DIV_LIST(rows) }, async (page) => {
      const approve = async () => {
        // the list re-renders into the same elements, in another order, while we wait for the yes
        await page.evaluate(() => {
          for (const e of document.querySelectorAll("#list *")) {
            if (e.children.length === 0 && e.textContent === "ks-test-ours") e.textContent = "staging";
          }
        });
        return true;
      };
      const r = await runRevoke(page, divTarget, { ...divOpts, approve });
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), []);
    });
  },
});

// Convex's own shape: the button shares a cell with "Never used Created ...", and the name is one box further out, on the
// same line. Stacked rows that look alike must not be joined.
const CELL_LIST = (rows: Array<{ name: string; button: boolean }>) =>
  DIV_LIST(rows).replace(
    `'<div><div>'+r.name+'</div><div>Never used</div></div>'+(r.button?'<button>Delete</button>':'')`,
    `'<div style="display:flex;align-items:center;justify-content:space-between;height:44px"><div>'+r.name+'</div><div style="display:flex;gap:8px"><span>Never used</span>'+(r.button?'<div><button>Delete</button></div>':'')+'</div></div>'`,
  );

pwTest({
  name:
    "playwright revoke: div rows whose button shares a cell with other text, the name a box further out on the same line",
  ignore: !HAVE,
  async fn() {
    await withPage("divs.test", { "/**": CELL_LIST([{ name: "ks-test-ours", button: true }]) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
    });
    const two = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    await withPage("divs.test", { "/**": CELL_LIST(two) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
      assertEquals(await page.evaluate(() => JSON.parse(sessionStorage.rows)), [two[0]]);
    });
    const bare = [{ name: "ks-test-ours", button: false }, { name: "production", button: true }];
    await withPage("divs.test", { "/**": CELL_LIST(bare) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), []);
    });
  },
});

// Appwrite's shape: the whole row is a div with role=button (it opens the key), so its text holds the row button's word too
const CLICKABLE_LIST = (rows: Array<{ name: string; button: boolean }>) =>
  DIV_LIST(rows).replace(
    `'<div><div>'+r.name+'</div><div>Never used</div></div>'+(r.button?'<button>Delete</button>':'')`,
    `'<div role=button style="display:flex;align-items:center;justify-content:space-between;height:44px"><div>'+r.name+'</div><span>Never used</span>'+(r.button?'<div><button>Delete</button></div>':'')+'</div>'`,
  );

pwTest({
  name: "playwright revoke: rows that are themselves role=button: only the button inside our row is pressed",
  ignore: !HAVE,
  async fn() {
    await withPage("divs.test", { "/**": CLICKABLE_LIST([{ name: "ks-test-ours", button: true }]) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
    });
    const two = [{ name: "production", button: true }, { name: "ks-test-ours", button: true }];
    await withPage("divs.test", { "/**": CLICKABLE_LIST(two) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
      assertEquals(await page.evaluate(() => JSON.parse(sessionStorage.rows)), [two[0]]);
    });
    const bare = [{ name: "ks-test-ours", button: false }, { name: "production", button: true }];
    await withPage("divs.test", { "/**": CLICKABLE_LIST(bare) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), []);
    });
  },
});

pwTest({
  name:
    "playwright run: a new key shown masked behind the dialog's one Show button is revealed and read; two such buttons are not guessed between",
  ignore: !HAVE,
  async fn() {
    const html = (buttons: number) =>
      `<!doctype html><title>t</title><button id=mk>Create Token</button><div id=o></div>
      <script>mk.onclick=()=>{ o.innerHTML = '<div role=dialog><input id=k value="re_••••••••">' +
        '<button aria-label="Show value" class=sh>o</button>'.repeat(${buttons}) + '</div>';
        for (const b of document.querySelectorAll('.sh')) b.onclick = () => { k.value = 're_' + 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1' }; };</script>`;
    const plan = mini("demo", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "re_" } },
    ]);
    const o = { mode: "mint" as const, approveMint: () => Promise.resolve(true), engineSource: null };
    await withPage("demo.test", { "/**": html(1) }, async (page) => {
      const r = await runPlan(page, plan, o);
      assertEquals(r.status, "minted", r.error);
      assert(!JSON.stringify(r).includes("Zz9Yy8Xx"));
    });
    await withPage("demo.test", { "/**": html(2) }, async (page) => {
      const r = await runPlan(page, plan, o);
      assertEquals(r.status, "error");
      assert(/no new key appeared/.test(r.error!), String(r.error));
    });
  },
});

pwTest({
  name: "playwright revoke: a confirm dialog that names another key, or shows another key's mask, is not confirmed",
  ignore: !HAVE,
  async fn() {
    const html = (says: string) =>
      `<!doctype html><title>keys</title><table><tbody>
<tr><td>production</td><td><button>Delete</button></td></tr>
<tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>${says}</p><button id=cf>Delete</button></div>
<script>window.confirmed=false; if(localStorage.gone) ours.remove();
 del.onclick=()=>{dlg.style.display='block'};
 cf.onclick=()=>{window.confirmed=true; localStorage.gone=1; ours.remove(); dlg.remove()};</script>`;
    for (const says of ["Delete production? This cannot be undone.", "Delete sk-abc...9xQ2?"]) {
      await withPage("divs.test", { "/**": html(says) }, async (page) => {
        const r = await runRevoke(page, divTarget, divOpts);
        assertEquals(r.status, "refused", JSON.stringify(r));
        assertEquals(await page.evaluate(() => (globalThis as any).confirmed), false);
      });
    }
    await withPage(
      "divs.test",
      { "/**": html("Delete ks-test-ours? Apps using it will stop working.") },
      async (page) => {
        const r = await runRevoke(page, divTarget, divOpts);
        assertEquals(r.status, "revoked", r.reason);
      },
    );
  },
});

pwTest({
  name: "playwright revoke: a row whose name is its own <th> is a row; the header row is not",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><table><tbody>
<tr id=head><th>Name</th><th>Created</th><th><button id=no>Delete</button></th></tr>
<tr><th>production</th><td>today</td><td><button id=other>Delete</button></td></tr>
<tr id=ours><th>ks-test-ours</th><td>today</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete ks-test-ours?</p><button id=cf>Delete key</button></div>
<script>window.wrong=false; no.onclick=other.onclick=()=>{window.wrong=true}; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{ours.remove();dlg.style.display='none'; localStorage.gone=1}; if(localStorage.gone) ours.remove();</script>`;
    await withPage("divs.test", { "/**": html }, async (page) => {
      const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: "Delete key" } };
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).wrong), false);
    });
  },
});

const ACL_ROWS = (oursButton: boolean) =>
  `<!doctype html><title>keys</title><table><tbody>
<tr><td>production</td><td><ul><li>search</li><li>browse</li></ul></td><td><button id=other>Delete</button></td></tr>
<tr id=ours><td>ks-test-ours</td><td><ul><li>search</li></ul></td><td>${
    oursButton ? "<button id=del>Delete</button>" : ""
  }</td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete ks-test-ours?</p><button id=cf>Delete key</button></div>
<script>window.wrong=false; other.onclick=()=>{window.wrong=true}; const d=document.getElementById('del'); if(d) d.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{ours.remove();dlg.style.display='none'; localStorage.gone=1}; if(localStorage.gone) ours.remove();</script>`;

pwTest({
  name: "playwright revoke: a key's permissions drawn as a list inside its table row are not rows of their own",
  ignore: !HAVE,
  async fn() {
    const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: "Delete key" } };
    await withPage("divs.test", { "/**": ACL_ROWS(true) }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).wrong), false);
    });
    // our row has no button and the other key's has: nothing is pressed
    await withPage("divs.test", { "/**": ACL_ROWS(false) }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).wrong), false);
    });
  },
});

pwTest({
  name: "playwright revoke: a typed confirm is typed into the shown dialog, not a create dialog the page keeps hidden",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title>
<div role=dialog style="display:none"><p>New key</p><input type=text id=hid><input id=hid2></div>
<table><tbody><tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table><p id=none hidden>No API keys yet</p>
<div id=dlg role=dialog style="display:none"><p>Enter DELETE to confirm</p><input type=text id=w><button id=cf>Confirm</button></div>
<script>window.wrong=false; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{ if(hid.value||hid2.value) window.wrong=true; if(w.value!=='DELETE') return; ours.remove();none.hidden=false;dlg.style.display='none'; localStorage.gone=1}; if(localStorage.gone){ours.remove();none.hidden=false}</script>`;
    await withPage("divs.test", { "/**": html }, async (page) => {
      const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmType: "DELETE", confirmButton: "Confirm" } };
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).wrong), false);
    });
  },
});

pwTest({
  name: "playwright revoke: a typed confirm finds its one field by the input's effective type (type=input is text)",
  ignore: !HAVE,
  async fn() {
    const page1 = (fields: string) =>
      `<!doctype html><title>keys</title>
<table><tbody><tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table><p id=none hidden>No API keys yet</p>
<div id=dlg role=dialog style="display:none"><p>Enter DELETE to confirm</p>${fields}<input type=checkbox><input type=PASSWORD><input type=search><button id=cf>Confirm</button></div>
<script>window.pressed=false; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{ window.pressed=true; if(w.value!=='DELETE') return; ours.remove();none.hidden=false;dlg.style.display='none'; localStorage.gone=1}; if(localStorage.gone){ours.remove();none.hidden=false}</script>`;
    const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmType: "DELETE", confirmButton: "Confirm" } };
    await withPage("divs.test", { "/**": page1('<input type="input" id=w>') }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
    });
    await withPage("divs.test", { "/**": page1('<input type="input" id=w><input type=text>') }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "error", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), false);
    });
  },
});

pwTest({
  name: "playwright revoke: a row menu that opens on hover is closed before the page is marked, so its Delete is found",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title>
<table style="margin-top:120px"><tbody><tr id=ours><td>ks-test-ours</td><td id=cell><button id=act aria-label="Actions" style="display:block">...</button>
<div id=menu role=menu style="display:none"><button role=menuitem id=mi>Delete</button></div></td></tr></tbody></table><p id=none hidden>No API keys yet</p>
<button id=decoy style="margin-top:200px" onclick="window.wrong=true">Delete</button>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Confirm</button></div>
<script>window.wrong=false; let t; const open=()=>{clearTimeout(t);menu.style.display='block'};
act.onclick=open; cell.onmouseenter=open; cell.onmouseleave=()=>{t=setTimeout(()=>{menu.style.display='none'},500)};
mi.onclick=()=>{menu.style.display='none';dlg.style.display='block'}; cf.onclick=()=>{ours.remove();none.hidden=false;dlg.style.display='none'; localStorage.gone=1}; if(localStorage.gone){ours.remove();none.hidden=false}</script>`;
    const target = {
      ...divTarget,
      revoke: { rowText: "{label}", rowButton: "Actions", menuItem: "Delete", confirmButton: "Confirm" },
    };
    await withPage("divs.test", { "/**": html }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).wrong), false);
    });
  },
});

const PLAIN_MODAL = (says: string) =>
  `<!doctype html><title>keys</title>
<table><tbody><tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table><p id=none hidden>No API keys yet</p>
<div id=dlg class="tk-modal" style="display:none;position:fixed;inset:20% 30%;background:#fff"><p>Delete API key. Key: ${says}</p><button id=cf>Delete key</button></div>
<script>window.pressed=false; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{window.pressed=true; ours.remove();none.hidden=false;dlg.style.display='none'; localStorage.gone=1}; if(localStorage.gone){ours.remove();none.hidden=false}</script>`;

pwTest({
  name: "playwright revoke: a confirm box with no dialog role is used only when it floats and names our key",
  ignore: !HAVE,
  async fn() {
    const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: "Delete key" } };
    await withPage("divs.test", { "/**": PLAIN_MODAL("production") }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), false);
    });
    await withPage("divs.test", { "/**": PLAIN_MODAL("ks-test-ours") }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
    });
  },
});

const LAST_KEY = (after: string) =>
  `<!doctype html><title>keys</title><div id=main>
<table><tbody><tr><td>Ingest keys send telemetry</td></tr><tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table></div>
<div id=dlg role=dialog style="display:none"><p>Delete ks-test-ours?</p><button id=cf>Delete key</button></div>
<script>const gone=()=>{main.innerHTML=${
    JSON.stringify(after)
  }}; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{dlg.style.display='none'; localStorage.gone=1; gone()}; if(localStorage.gone) gone();</script>`;

pwTest({
  name:
    "playwright revoke: the last key is proven gone by the list saying it is empty; a page that only lost its rows is not",
  ignore: !HAVE,
  async fn() {
    const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: "Delete key" } };
    await withPage("divs.test", { "/**": LAST_KEY("<p>No Ingest API Keys</p>") }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
    });
    await withPage("divs.test", { "/**": LAST_KEY("<p>Loading your workspace</p>") }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "error", JSON.stringify(r));
    });
  },
});

for (
  const c of [
    {
      what: "other keys existed and the reload shows an empty placeholder while it fetches",
      html: (LAST_KEY("<p>No API keys found</p>")).replace(
        "<tr id=ours>",
        "<tr><td>production</td><td><button>Delete</button></td></tr><tr id=ours>",
      ),
    },
    {
      what: "another section always says it has no keys",
      html: LAST_KEY("<p>Fetching your workspace</p>") + "<p>No Configuration Keys</p>",
    },
    {
      what: "only column headings besides our row, and the reload shows a spinner",
      html: LAST_KEY("<div role=progressbar>...</div>").replace("Ingest keys send telemetry", "Name"),
    },
    {
      what: "only column headings besides our row, and the reload shows the headings over a spinner",
      html: LAST_KEY(
        "<table><tbody><tr><td>Name</td></tr></tbody></table><div role=progressbar>...</div>",
      ).replace("Ingest keys send telemetry", "Name"),
    },
  ]
) {
  pwTest({
    name: `playwright revoke: not proven gone when ${c.what}`,
    ignore: !HAVE,
    async fn() {
      const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: "Delete key" } };
      await withPage("divs.test", { "/**": c.html }, async (page) => {
        const r = await runRevoke(page, target, divOpts);
        assertEquals(r.status, "error", JSON.stringify(r));
        assert(/not proven gone/.test(r.reason!), String(r.reason));
      });
    },
  });
}

const KEEPS_ROW = (ends: "ours" | "ours-menu" | "other" | "none") =>
  `<!doctype html><title>keys</title>
<table><tbody><tr><td>production</td><td id=ps>Active</td><td><button>Delete</button></td></tr><tr id=ours><td>ks-test-ours</td><td id=os>Active</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete ks-test-ours?</p><button id=cf>Delete key</button></div>
<script>const end=()=>{${
    {
      ours: "os.textContent='Revoked'; del.remove()",
      "ours-menu": "os.innerHTML='<span><span aria-hidden=true></span>Revoked</span>'", // Runway: the ended row keeps its menu button
      other: "ps.textContent='Revoked'",
      none: "",
    }[ends]
  }}; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{dlg.style.display='none'; localStorage.gone=1; end()}; if(localStorage.gone) end();</script>`;

pwTest({
  name:
    "playwright revoke: goneStatus counts only our own row saying Revoked; an active row still fails, whatever another row says",
  ignore: !HAVE,
  async fn() {
    const target = {
      ...divTarget,
      revoke: { ...divTarget.revoke, confirmButton: "Delete key", goneStatus: "Revoked" },
    };
    for (
      const [ends, want] of [["ours", "revoked"], ["ours-menu", "revoked"], ["none", "error"], [
        "other",
        "error",
      ]] as const
    ) {
      await withPage("divs.test", { "/**": KEEPS_ROW(ends) }, async (page) => {
        const r = await runRevoke(page, target, divOpts);
        assertEquals(r.status, want, `${ends}: ${JSON.stringify(r)}`);
      });
    }
  },
});

// a list whose delete confirm is drawn inline; `where` says where the page draws it after our Delete is pressed
const INLINE = (where: "ours" | "other-row" | "outside" | "two") =>
  `<!doctype html><title>keys</title>
<table><tbody><tr id=theirs><td>production</td><td id=tc><button>Delete</button></td></tr><tr id=ours><td>ks-test-ours</td><td id=oc><button id=del>Delete</button></td></tr></tbody></table>
<div id=out></div>
<script>window.pressed=0; const end=()=>{ours.remove()};
const mk=(into)=>{const b=document.createElement('button'); b.textContent='Delete key'; b.onclick=()=>{localStorage.pressed=1; localStorage.gone=1; end()}; into.appendChild(b)};
del.onclick=()=>{${
    { ours: "mk(oc)", "other-row": "mk(tc)", outside: "mk(out)", two: "mk(oc); mk(oc)" }[where]
  }}; if(localStorage.gone) end();</script>`;

for (
  const [where, want, why] of [
    ["ours", "revoked", "the confirm in our own row is pressed"],
    ["other-row", "error", "a confirm that appears in another row is not pressed"],
    ["outside", "error", "a confirm that appears outside any row is not pressed"],
    ["two", "refused", "two confirms in our row are refused"],
  ] as const
) {
  pwTest({
    name: `playwright revoke: inline confirm: ${why}`,
    ignore: !HAVE,
    async fn() {
      const target = {
        ...divTarget,
        revoke: { ...divTarget.revoke, confirmButton: "Delete key", inlineConfirm: true },
      };
      await withPage("divs.test", { "/**": INLINE(where) }, async (page) => {
        const r = await runRevoke(page, target, divOpts);
        assertEquals(r.status, want, JSON.stringify(r));
        const p = page as unknown as { evaluate(f: () => string | null): Promise<string | null> };
        const pressed = await p.evaluate(() => localStorage.getItem("pressed"));
        assertEquals(pressed, where === "ours" ? "1" : null);
      });
    },
  });
}

pwTest({
  name: "playwright revoke: inline confirm: without the recipe's opt-in the button in our row is not pressed",
  ignore: !HAVE,
  async fn() {
    const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: "Delete key" } };
    await withPage("divs.test", { "/**": INLINE("ours") }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status === "revoked", false, JSON.stringify(r));
      const p = page as unknown as { evaluate(f: () => string | null): Promise<string | null> };
      assertEquals(await p.evaluate(() => localStorage.getItem("pressed")), null);
    });
  },
});

// Deepgram's confirm: a fixed box with no dialog role, outside the table, that does not name the key
const SENTENCE = "Delete this API key? This will remove access for all apps and integrations that use this key.";
type OverlayCase = "ours" | "already" | "sentence" | "two" | "vanish";
const OVERLAY = (kind: OverlayCase) =>
  `<!doctype html><title>keys</title>
<table><tbody><tr id=theirs><td>production</td><td><button>Delete API key</button></td></tr><tr id=ours><td>ks-test-ours</td><td><button id=del>Delete API key</button></td></tr></tbody></table>
<div id=out></div>
<script>const end=()=>{ours.remove(); ${kind === "vanish" ? "theirs.remove();" : ""}};
const open=()=>{out.innerHTML='<div style="position:fixed;top:20%;left:20%;background:#fff"><p>${
    kind === "sentence" ? "Delete this project? This will remove everything in it." : SENTENCE
  }</p><button class=c>Delete key</button>${kind === "two" ? "<button class=c>Delete key</button>" : ""}</div>';
  out.querySelectorAll('.c').forEach(b=>b.onclick=()=>{localStorage.pressed=1; localStorage.gone=1; out.innerHTML=''; end()})};
${kind === "already" ? "open();" : ""} del.onclick=()=>{open()}; if(localStorage.gone) end();</script>`;

for (
  const [kind, optIn, site, pressed, ok, why] of [
    ["ours", true, "deepgram", true, true, "the one overlay that appeared after our press is confirmed"],
    ["already", true, "deepgram", false, false, "an overlay already open before our press is not pressed"],
    ["sentence", true, "deepgram", false, false, "an overlay with a different sentence is not pressed"],
    ["two", true, "deepgram", false, false, "two Delete key buttons are not pressed"],
    ["ours", false, "deepgram", false, false, "without the recipe's opt-in it is not pressed"],
    ["ours", true, "divs", false, false, "another site's recipe cannot opt in"],
    ["vanish", true, "deepgram", true, false, "another row vanishing with ours is not a success"],
  ] as const
) {
  pwTest({
    name: `playwright revoke: overlay confirm: ${why}`,
    ignore: !HAVE,
    async fn() {
      const target = {
        ...divTarget,
        site,
        domains: ["deepgram.com"],
        keysPage: "https://console.deepgram.com/keys",
        revoke: {
          rowText: "{label}",
          rowButton: "Delete API key",
          confirmButton: "Delete key",
          ...(optIn ? { overlayConfirm: SENTENCE } : {}),
        },
      };
      await withPage("console.deepgram.com", { "/**": OVERLAY(kind) }, async (page) => {
        const r = await runRevoke(page, target, divOpts);
        assertEquals(r.status === "revoked", ok, JSON.stringify(r));
        const p = page as unknown as { evaluate(f: () => string | null): Promise<string | null> };
        assertEquals(await p.evaluate(() => localStorage.getItem("pressed")), pressed ? "1" : null, JSON.stringify(r));
      });
    },
  });
}

const ORG_FORM = (extra: string) =>
  `<!doctype html><title>setup</title><p>Tell us a bit about yourself to finish creating your organization and user account.</p>
<form id=f><label>Name <input name=name required></label><label>Organization Name <input name=org required></label>
<select name=region><option value="">Choose a data storage location</option><option value=de>European Union (EU)</option><option value=us>United States of America (US)</option></select>
<label><input type=checkbox name=i_agree> I agree to the Terms of Service and the Privacy Policy</label>
<label><input type=radio name=subscribe value=1 required> Yes, I would like to receive updates via email</label>
<label><input type=radio name=subscribe value=0 required> No, I'd prefer not to receive these updates</label>
${extra}<button type=submit>Continue</button></form>
<script>f.onsubmit=(e)=>{e.preventDefault(); const d=new FormData(f); window.sent=[d.get('region'),d.get('i_agree'),d.get('subscribe'),!!d.get('name'),!!d.get('org')].join()}</script>`;

pwTest({
  name:
    "playwright sign-up form: an organization form is finished with terms and no email updates; one with a phone field is left alone",
  ignore: !HAVE,
  async fn() {
    const { finishSignupForm } = await import("../../tools/pw_get.ts");
    for (
      const [extra, sent] of [["", "us,on,0,true,true"], [
        "<label>Phone <input name=phone type=tel></label>",
        null,
      ]] as const
    ) {
      await withPage("divs.test", { "/**": ORG_FORM(extra) }, async (page) => {
        await page.goto("https://divs.test/setup");
        const did = await finishSignupForm(page, ["divs.test"], "jane.doe@example.com");
        assertEquals(did.length > 0, sent !== null);
        assertEquals(await page.evaluate(() => (window as unknown as { sent?: string }).sent ?? null), sent);
      });
    }
  },
});

const WITH_LOG = (deletes: boolean) =>
  `<!doctype html><title>keys</title>
<table id=keys><tbody><tr><td>production</td><td><button id=other>Delete</button></td></tr><tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=log>Activity</div>
<div id=dlg role=dialog style="display:none"><p>Delete ks-test-ours?</p><button id=cf>Delete key</button></div>
<script>del.onclick=()=>{dlg.style.display='block'}; const gone=()=>{ours.remove(); log.textContent='Activity: deleted key ks-test-ours'}; cf.onclick=()=>{dlg.style.display='none'; ${
    deletes ? "gone(); localStorage.gone=1" : ""
  }}; if(localStorage.gone) gone();</script>`;

pwTest({
  name:
    "playwright revoke: with listSelector a deleted key's name in an activity log is not the key; still in the key table is",
  ignore: !HAVE,
  async fn() {
    const target = {
      ...divTarget,
      revoke: { ...divTarget.revoke, confirmButton: "Delete key", listSelector: "#keys" },
    };
    await withPage("divs.test", { "/**": WITH_LOG(true) }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "revoked", JSON.stringify(r));
    });
    await withPage("divs.test", { "/**": WITH_LOG(false) }, async (page) => {
      const r = await runRevoke(page, target, divOpts);
      assertEquals(r.status, "error", JSON.stringify(r));
    });
  },
});

pwTest({
  name: "playwright revoke: a confirm button that revokes every token is not pressed, whatever the recipe calls it",
  ignore: !HAVE,
  async fn() {
    for (const says of ["Revoke Access Tokens", "Delete all"]) {
      const html = `<!doctype html><title>keys</title><table><tbody>
<tr><td>production</td><td><button>Delete</button></td></tr>
<tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Are you sure about ks-test-ours?</p><button id=cf>${says}</button></div>
<script>window.confirmed=false; del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{window.confirmed=true};</script>`;
      await withPage("divs.test", { "/**": html }, async (page) => {
        const target = { ...divTarget, revoke: { ...divTarget.revoke, confirmButton: says.split(" ")[0] } };
        const r = await runRevoke(page, target, divOpts);
        assertEquals(r.status, "refused", JSON.stringify(r));
        assertEquals(await page.evaluate(() => (globalThis as any).confirmed), false);
      });
    }
  },
});

pwTest({
  name: "playwright revoke: a sidebar entry whose word is in the confirm dialog is not another key's name",
  ignore: !HAVE,
  async fn() {
    // AgentMail: <li><a>Apps</a></li> in the sidebar, and the dialog says "Apps using this key stop working"
    const html = (list: string, says: string) =>
      `<!doctype html><title>keys</title><div><ul><li><a href="/apps">Apps</a></li></ul></div>${list}
<div id=dlg role=dialog style="display:none"><p>${says}</p><button id=cf>Delete</button></div>
<script>window.confirmed=false; if(localStorage.gone) ours.remove();
 del.onclick=()=>{dlg.style.display='block'};
 cf.onclick=()=>{window.confirmed=true; localStorage.gone=1; ours.remove(); dlg.remove()};</script>`;
    const table = `<table><tbody><tr><td>production</td><td><button>Delete</button></td></tr>
<tr id=ours><td>ks-test-ours</td><td><button id=del>Delete</button></td></tr></tbody></table>`;
    const says = "Delete ks-test-ours? Apps using this key stop working immediately.";
    await withPage("divs.test", { "/**": html(table, says) }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "revoked", r.reason);
    });
    // the other key's row still counts, sidebar or not
    await withPage("divs.test", { "/**": html(table, "Delete production?") }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "refused", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).confirmed), false);
    });
    // and a key row that is itself only a link, in the same list as ours, still counts
    const links = `<ul><li><a href="/k/1">production</a></li>
<li id=ours>ks-test-ours <button id=del>Delete</button></li></ul>`;
    await withPage("divs.test", { "/**": html(links, "Delete production?") }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assertEquals(r.status, "refused", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).confirmed), false);
    });
  },
});

pwTest({
  name: "playwright revoke: a button labelled for a key whose name starts like ours is not ours",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><div id=list>
 <div><div>ks-test-ours</div><div>created today</div></div>
 <div><div>someone else</div><div><button aria-label="Delete ks-test-ours-2" onclick="window.pressed=true">Delete</button></div></div>
</div><script>window.pressed=false</script>`;
    await withPage("divs.test", { "/**": html }, async (page) => {
      const r = await runRevoke(page, divTarget, divOpts);
      assert(r.status !== "revoked", JSON.stringify(r));
      assertEquals(await page.evaluate(() => (globalThis as any).pressed), false);
    });
  },
});

pwTest({
  name: "playwright run: a site that wants a fresh sign-in before it makes a key says so",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Create Token</button><div id=o></div>
      <script>mk.onclick=()=>{ o.innerHTML = '<div role=dialog>Verify your email to continue. Sign out and sign in again.</div>' };</script>`;
    const plan = mini("demo", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "th_" } },
    ]);
    await withPage("demo.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        engineSource: null,
      });
      assertEquals(r.status, "error");
      assert(/sign in again before it makes a key/.test(r.error!), String(r.error));
    });
  },
});

// Composio: "Create API key" on the landing page makes a key at once. The keys page draws itself 1.5 s after its link is pressed.
pwTest({
  name: "playwright run: after a link, the next step waits for the new page and never presses its twin on the old one",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>App</title><body><nav><a id=go href="/keys/list">API Keys</a></nav>
<main id=m><button id=quick>Create API key</button></main>
<script>const $=(i)=>document.getElementById(i);
$('quick').onclick=()=>{fetch('/minted-by-the-wrong-button')};
$('go').onclick=(e)=>{e.preventDefault();setTimeout(()=>{history.pushState({},'','/keys/list');
  $('m').innerHTML='<button id=open>Create API Key</button>';
  $('open').onclick=()=>{$('m').innerHTML='<input name=keyName><button>Submit</button>'}},1500)};</script>`;
    const plan = mini("slow", [
      { type: "click", selectors: [["text/API Keys"]] },
      { type: "click", selectors: [["text/Create API Key"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Submit"]] } },
    ]);
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    let wrong = 0;
    try {
      // deno-lint-ignore no-explicit-any
      await (s.page as any).context().route("https://slow.test/**", (r: any) => {
        if (r.request().url().includes("wrong-button")) wrong++;
        return r.fulfill({ status: 200, contentType: "text/html", body: html });
      });
      const r = await runPlan(s.page, plan, { mode: "canary", engineSource: null });
      assertEquals(wrong, 0);
      assertEquals(r.status, "canary-ok");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name: "playwright run: the new row's masked display, drawn before the dialog shows the key, is not read as the key",
  ignore: !HAVE,
  async fn() {
    const html =
      `<!doctype html><title>Keys</title><body><button id=go>Create</button><div id=row></div><div id=out></div>
<script>document.getElementById('go').onclick=()=>{
  document.getElementById('row').textContent='zz_A1b2......................k1l2';
  const cap=document.createElement('input');cap.type='hidden';cap.value='c7D6e5F4g3H2i1J0k9L8'.repeat(30);document.body.appendChild(cap);
  const sc=document.createElement('script');sc.type='application/json';sc.textContent='{"t":"'+'b9C8d7E6f5G4h3I2j1K0'.repeat(20)+'"}';document.body.appendChild(sc);
  setTimeout(()=>{document.getElementById('out').textContent='zz_'+'A1b2C3d4E5f6G7h8I9j0K1l2'},2500)};</script>`;
    const plan = mini("masked", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Create"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: {} },
    ]);
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      await (s.page as any).context().route(
        "https://masked.test/**",
        // deno-lint-ignore no-explicit-any
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: html }),
      );
      const r = await runPlan(s.page, plan, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        engineSource: null,
      });
      assertEquals(r.status, "minted");
      assertEquals(r.takeKey(), "zz_A1b2C3d4E5f6G7h8I9j0K1l2");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name:
    "playwright run: a signed-in page that only mentions a login command is not signed out; one with a Log in button is",
  ignore: !HAVE,
  async fn() {
    const recipe = mini("demo", [
      { type: "click", selectors: [["aria/Create a key"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "dk_" } },
    ]);
    const home = `<!doctype html><title>t</title><h1>Sandboxes</h1><a href="#">API keys</a>
      <p>Authentication uses your account.</p><pre><code>demo auth login</code></pre><p>Run demo login, then sign in from the CLI docs.</p>`;
    const cases: Array<[string, string]> = [
      [home, "error"],
      [`<!doctype html><title>t</title><h1>Demo</h1><button>Log in</button>`, "needs-login"],
      [`<!doctype html><title>t</title><h1>Demo</h1><p>Please sign in to see your keys.</p>`, "needs-login"],
    ];
    for (const [html, want] of cases) {
      await withPage("demo.test", { "/keys": html }, async (page) => {
        const r = await runPlan(page, recipe, { mode: "canary", stepTimeoutMs: 800 });
        assertEquals(r.status, want, html);
      });
    }
  },
});

pwTest({
  name: "playwright welcome: a Dismiss that sits under the welcome overlay doesn't stop the questions being answered",
  ignore: !HAVE,
  async fn() {
    const html =
      `<!doctype html><title>t</title><div style="height:40px">Maintenance on Sunday <button>Dismiss</button></div>
      <div id=w style="position:fixed;inset:0;background:#fff"><h1>How will you be using Demo?</h1>
        <label><input type=radio name=u value=i> Individual Build side projects</label>
        <label><input type=radio name=u value=o> Organization Collaborate with your team</label>
        <button onclick="if (document.querySelector('[value=i]').checked) w.remove()">Next</button></div>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/keys");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"]);
      assertEquals(moves.slice(0, 2), [
        'option "Individual Build side projects"',
        'advance "Next"',
      ], JSON.stringify(moves));
      assertEquals(await page.locator("#w").count(), 0);
    });
  },
});

pwTest({
  name: "playwright welcome: a Skip that does nothing is pressed once, then the neutral answer",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=w><button>Skip</button><h1>What kind of work do you do?</h1>
        <button>Sales</button><button onclick="w.remove()">Something else</button></div>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/keys");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"]);
      assertEquals(moves.slice(0, 2), ['skip "Skip"', 'option "Something else"'], JSON.stringify(moves));
      assertEquals(await page.locator("#w").count(), 0);
    });
  },
});

pwTest({
  name: "playwright welcome: a new workspace is named and created; a card field is left alone",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div role=dialog id=w><h2>Create organization</h2>
        <label>Organization name <input id=o></label><label>Card number <input id=c></label>
        <button onclick="if (o.value && !c.value) w.remove()">Create</button></div>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/onboarding");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"], "jane.doe@example.com");
      assertEquals(moves.slice(0, 2), ["filled the setup fields", 'button "Create"'], JSON.stringify(moves));
      assertEquals(await page.locator("#w").count(), 0);
    });
  },
});

pwTest({
  name: "playwright welcome: the terms box is ticked only with accept_terms, and never a box about age or mail",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=w><label>First name <input id=f></label>
        <div><span><input type=checkbox id=t></span><span>I agree to the Terms of Service and Privacy Policy</span></div>
        <label><input type=checkbox id=a> I agree to the Terms and I am 18 years old</label>
        <label><input type=checkbox id=m> I agree to the terms of receiving marketing emails</label>
        <button onclick="if (f.value && t.checked) w.style.display = 'none'">Continue</button></div>`;
    for (const terms of [false, true]) {
      await withPage("demo.test", { "/**": html }, async (page) => {
        await page.goto("https://demo.test/onboarding");
        // deno-lint-ignore no-explicit-any
        const moves = await answerWelcome(page as any, ["demo.test"], "jane.doe@example.com", terms);
        assertEquals(moves.includes("terms/clicked"), terms, JSON.stringify(moves));
        assertEquals(
          await page.evaluate(() =>
            ["t", "a", "m"].map((id) => (document.getElementById(id) as HTMLInputElement).checked)
          ),
          [terms, false, false],
        );
      });
    }
  },
});

pwTest({
  name: "playwright welcome: nothing is filled or pressed on a waitlist page, Submit least of all",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><h1>We need more information to approve your account</h1>
        <label>Full name <input id=f></label><button onclick="window.sent = 1">Submit</button><button onclick="window.sent = 2">Apply</button>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/waiting_room");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"], "jane.doe@example.com", true);
      assertEquals(moves, ["stopped: a waitlist or access application"]);
      assertEquals(
        await page.evaluate(() => [
          (window as unknown as { sent?: number }).sent ?? 0,
          (document.getElementById("f") as HTMLInputElement).value,
        ]),
        [0, ""],
      );
    });
  },
});

pwTest({
  name:
    "playwright welcome: a new account's questions served at /login with Continue greyed until they are answered (Mem0, no-submit) are a first-time page the welcome answers finish",
  ignore: !HAVE,
  async fn() {
    assert(FIRST_TIME_REASONS.test("no-submit") && FIRST_TIME_REASONS.test("no-route"));
    assert(!FIRST_TIME_REASONS.test("captcha") && !FIRST_TIME_REASONS.test("password-empty"));
    const html = `<!doctype html><h1>Welcome, tell us a bit about yourself</h1>
<label>Company name <input id=co placeholder="Enter your company name" oninput="ok()"></label>
<p>Where do you need memory?</p>
<div role=radiogroup>
<button role=radio aria-checked=false onclick="pick(this)">Within my Team</button>
<button role=radio aria-checked=false onclick="pick(this)">Building a product (B2C)</button>
<button role=radio aria-checked=false onclick="pick(this)">Personal usecase</button></div>
<button id=go disabled onclick="document.body.innerHTML='<h1>API Keys</h1>';window.sent=1">Continue</button>
<script>
function pick(b){document.querySelectorAll('[role=radio]').forEach(x=>x.setAttribute('aria-checked','false'));b.setAttribute('aria-checked','true');ok()}
function ok(){document.getElementById('go').disabled=!document.querySelector('[role=radio][aria-checked=true]')}
</script>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/login");
      // deno-lint-ignore no-explicit-any
      assertEquals(await firstTimePage(page as any), true);
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"], "jane.doe@example.com", true);
      assert(moves.some((m) => /^option "/.test(m)), JSON.stringify(moves));
      assertEquals(moves.at(-1), 'advance "Continue"', JSON.stringify(moves));
      assertEquals(await page.evaluate(() => (window as unknown as { sent?: number }).sent ?? 0), 1);
    });
  },
});

pwTest({
  name: "playwright welcome: a site's own form after Google is a first-time page; a sign-in page is not",
  ignore: !HAVE,
  async fn() {
    const cases: [string, boolean][] = [
      [`<h1>Update Account Information</h1><input value=a><button>Submit</button>`, true],
      [`<h1>Welcome</h1><button>Other</button><button>Continue</button>`, true],
      [`<h1>Log in</h1><button>Continue with Google</button>`, false],
      [`<h1>Account</h1><input type=password><button>Continue</button>`, false],
      [`<h1>Keys</h1><a href="#">Sign in</a>`, false],
    ];
    for (const [html, want] of cases) {
      await withPage("demo.test", { "/**": `<!doctype html>${html}` }, async (page) => {
        await page.goto("https://demo.test/x");
        // deno-lint-ignore no-explicit-any
        assertEquals(await firstTimePage(page as any), want, html);
      });
    }
  },
});

pwTest({
  name:
    "playwright welcome: two questions on one screen, drawn radios beside hidden inputs, are both answered before Continue",
  ignore: !HAVE,
  async fn() {
    const group = (name: string, opts: string[]) =>
      `<div role=radiogroup>${
        opts.map((o) =>
          `<span><button type=button role=radio aria-checked=false onclick="pick(this)">${o}</button><input type=radio aria-hidden=true name=${name} style="opacity:0"></span>`
        ).join("")
      }</div>`;
    const html = `<!doctype html><title>t</title><div id=w><h1>A few quick questions</h1>
      ${group("hear", ["Event", "Article or blog", "Other"])}${
      group("you", ["Engineer", "Product or business", "Other"])
    }
      <button id=go disabled onclick="w.remove()">Continue</button></div>
      <script>function pick(b) {
        b.closest('[role=radiogroup]').querySelectorAll('[role=radio]').forEach((x) => x.setAttribute('aria-checked', x === b));
        go.disabled = document.querySelectorAll('[aria-checked=true]').length < 2;
      }</script>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/onboarding");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"]);
      assertEquals(
        moves.slice(0, 3),
        ['option "Other"', 'option "Other"', 'advance "Continue"'],
        JSON.stringify(moves),
      );
      assertEquals(await page.locator("#w").count(), 0);
    });
  },
});

pwTest({
  name: "playwright welcome: radios of a later step that are not drawn don't hide the answers that are",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=w><h1>What kind of work do you do?</h1>
      <button>Legal</button><button onclick="w.remove()">Something else</button></div>
      <div style="display:none"><label><input type=radio name=use>Build with the API</label><label><input type=radio name=use>Use the MCP</label></div>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/onboarding");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"]);
      assertEquals(moves[0], 'option "Something else"', JSON.stringify(moves));
    });
  },
});

pwTest({
  name:
    "playwright welcome: a Skip that asks whether we are sure is answered stay, once, and the questions are answered",
  ignore: !HAVE,
  async fn() {
    const html =
      `<!doctype html><title>t</title><div id=w><button onclick="d.style.display='block'; window.skips++">Skip</button>
      <h1>What kind of work do you do?</h1><button>Legal</button><button aria-label="Choose other work" onclick="w.remove()">Something else <kbd>X</kbd></button></div>
      <div id=d role=dialog style="display:none"><p>Are you sure?</p><button onclick="window.gave=true">Yes, I don't want the credits</button>
      <button onclick="d.style.display='none'">No, I'll stay!</button></div><script>window.skips=0; window.gave=false;</script>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/onboarding");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"]);
      assertEquals(
        moves.slice(0, 3),
        ['skip "Skip"', `skip "No, I'll stay!"`, 'option "Something else X"'],
        JSON.stringify(moves),
      );
      assertEquals(await page.evaluate(() => [(globalThis as any).skips, (globalThis as any).gave]), [1, false]);
    });
  },
});

pwTest({
  name:
    "playwright welcome: a drawn terms checkbox with its native input beside it is one box, ticked with accept_terms only",
  ignore: !HAVE,
  async fn() {
    for (const terms of [true, false]) {
      const html = `<!doctype html><title>t</title><div>
        <div><button type=button role=checkbox id=cb aria-checked=false style="width:16px;height:16px"
          onclick="this.setAttribute('aria-checked', 'true'); window.ticked++"></button><input type=checkbox aria-hidden=true style="opacity:0">
        <label for=cb>I agree to the Terms of Service and Privacy Policy</label></div></div><script>window.ticked=0;</script>`;
      await withPage("demo.test", { "/**": html }, async (page) => {
        await page.goto("https://demo.test/onboarding");
        // deno-lint-ignore no-explicit-any
        await answerWelcome(page as any, ["demo.test"], "ada.lovelace@example.com", terms);
        assertEquals(await page.evaluate(() => (globalThis as any).ticked), terms ? 1 : 0);
      });
    }
  },
});

pwTest({
  name: "playwright welcome: a dialog with nothing to press in it doesn't hide the page's own Skip",
  ignore: !HAVE,
  async fn() {
    const html =
      `<!doctype html><title>t</title><div role=dialog><span>&nbsp;</span><div style="opacity:0;pointer-events:none"><button>Save my preferences</button></div></div>
      <div id=w><h1>Two quick questions</h1><button onclick="w.remove()">Skip</button></div>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/onboarding");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"]);
      assertEquals(moves[0], 'skip "Skip"', JSON.stringify(moves));
    });
  },
});

pwTest({
  name:
    "playwright run: a new key its dialog never draws is read from the dialog's one Copy button, off the system clipboard",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><button id=make>Create key</button>
<div id=d role=dialog style="display:none"><code>••••••••••••••••</code><button id=c aria-label=Copy>c</button></div>
<script>make.onclick=()=>{d.style.display='block'}; c.onclick=()=>{navigator.clipboard.writeText('dk_' + 'a1B2'.repeat(8))};</script>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      const plan = mini("demo", [
        { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
        { type: "customStep", name: "keystand.readKey", parameters: { prefix: "dk_" } },
      ]);
      const o = { mode: "mint" as const, approveMint: () => Promise.resolve(true), engineSource: null };
      const r = await runPlan(page, plan, o);
      assertEquals(r.status, "minted", r.error);
      assert(!JSON.stringify(r).includes("a1B2a1B2"));
    });
  },
});

pwTest({
  name:
    "playwright run: a new key its dialog never draws is read from the dialog's one Copy button when that is an icon known only by its test id",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><button id=make>Create key</button>
<div id=d role=dialog style="display:none"><code>••••••••••••••••</code><button id=c data-test=copy_to_clipboard style="width:16px;height:16px"></button></div>
<script>make.onclick=()=>{d.style.display='block'}; c.onclick=()=>{navigator.clipboard.writeText('dk_' + 'a1B2'.repeat(8))};</script>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      const plan = mini("demo", [
        { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
        { type: "customStep", name: "keystand.readKey", parameters: { prefix: "dk_" } },
      ]);
      const o = { mode: "mint" as const, approveMint: () => Promise.resolve(true), engineSource: null };
      const r = await runPlan(page, plan, o);
      assertEquals(r.status, "minted", r.error);
      assert(!JSON.stringify(r).includes("a1B2a1B2"));
    });
  },
});

pwTest({
  name: "playwright welcome: a role dropdown on its placeholder gets Other before the organization is created",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=w><h1>Create a new organization</h1>
      <label>Organization name<input id=org name=organization_name></label>
      <button type=button id=role aria-label="What is your role?" onclick="m.hidden=false">Select your role</button>
      <div id=m role=listbox hidden><div role=option onclick="pick('Founder')">Founder</div><div role=option onclick="pick('Other')">Other</div></div>
      <button type=button onclick="if (window.role && org.value) w.remove()">Create organization</button></div>
      <script>function pick(x){ window.role=x; role.textContent=x; m.hidden=true; }</script>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      await page.goto("https://demo.test/organization/confirm-creation");
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(page as any, ["demo.test"], "ada.lovelace@example.com", true);
      assertEquals(moves.slice(0, 3), [
        'option "Other" (role)',
        "filled the setup fields",
        'button "Create organization"',
      ], JSON.stringify(moves));
      assertEquals(await page.locator("#w").count(), 0);
    });
  },
});

pwTest({
  name: "playwright run: a button named exactly is pressed before a sidebar link whose name only contains the label",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><nav><button onclick="window.nav = 1">API keys</button></nav>
      <button onclick="f.style.display = 'block'">API key</button>
      <div id=f style="display:none"><input name=n><button onclick="f.innerHTML = 'dk_A1b2C3d4E5f6G7h8I9j0K1l2'">Create key</button></div>`;
    const recipe = mini("demo", [
      { type: "click", selectors: [["aria/API key"], ["text/API key"]] },
      { type: "customStep", name: "keystand.fill", parameters: { selectors: [["input[name=n]"]], value: "{label}" } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
    ]);
    await withPage("demo.test", { "/keys": html }, async (page) => {
      const r = await runPlan(page, recipe, { mode: "canary", stepTimeoutMs: 2500 });
      assertEquals(r.status, "canary-ok", r.error);
      assertEquals(await page.evaluate(() => (window as unknown as { nav?: number }).nav ?? 0), 0);
    });
  },
});

pwTest({
  name: "playwright run: a reveal with several wordings presses the one the dialog has, after the create click",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=o></div>
      <button onclick="o.innerHTML = '<div role=dialog><p>Copy key now, it is shown once.</p><button aria-label=&quot;Copy key&quot; style=&quot;width:20px;height:20px&quot;></button></div>';
        o.querySelector('button').onclick = () => navigator.clipboard.writeText('dk_A1b2C3d4E5f6G7h8I9j0K1l2')">Create Token</button>`;
    const recipe = mini("demo", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { prefix: "dk_", reveal: { text: ["Reveal secret", "Copy key"] } },
      },
    ]);
    await withPage("demo.test", { "/keys": html }, async (page) => {
      const r = await runPlan(page, recipe, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        stepTimeoutMs: 1500,
      });
      assertEquals(r.status, "minted", r.error);
    });
  },
});

pwTest({
  name:
    "playwright revoke: a confirm that wants the key's name typed as {siteLabel} gets the name, not the placeholder",
  ignore: !HAVE,
  async fn() {
    const target = {
      site: "demo",
      domains: ["demo.test"],
      keysPage: "https://demo.test/keys",
      revoke: {
        rowText: "{label}",
        rowButton: "Open menu",
        menuItem: "Delete",
        confirmType: "{siteLabel}",
        confirmButton: "Delete",
      },
    };
    await withPage("demo.test", { "/**": REVOKE_HTML(["ks-test-b", "other-key"]) }, async (page) => {
      const r = await runRevoke(page, target, {
        label: "ks-test-b",
        key: "sk_abcdefghijklmnopqrstuvwxyz0123",
        approve: () => Promise.resolve(true),
      });
      assertEquals(r.status, "revoked", String(r.reason));
      assertEquals(
        await page.evaluate(() => [...document.querySelectorAll("tbody tr td:first-child")].map((e) => e.textContent)),
        ["other-key"],
      );
    });
  },
});

pwTest({
  name:
    "playwright run: reveal scope row reads only the row with our key's name; a key the account already had is never revealed or read",
  ignore: !HAVE,
  async fn() {
    // Webshare: the list draws the new row seconds after the create click, and until then the first eye is another key's
    const html = (appears: boolean) =>
      `<!doctype html><title>t</title><button id=mk>Create Token</button><table><tbody id=tb></tbody></table><script>
      window.eyes = [];
      const add = (name, value, first) => { const tr = document.createElement('tr');
        tr.innerHTML = '<td>' + name + '</td><td><span>••••••</span></td><td><button aria-label="toggle password visibility">o</button></td>';
        tr.querySelector('button').onclick = () => { window.eyes.push(name); tr.querySelector('span').textContent = value; };
        first ? tb.prepend(tr) : tb.append(tr); };
      add('production', 'OldKey9Zx8Yw7Vu6Ts5Rq4Pn3Om2', false);
      mk.onclick = () => { ${
        appears ? "setTimeout(() => add('ks-test-row', 'NewKey1Ab2Cd3Ef4Gh5Ij6Kl7Mn8', true), 3500);" : ""
      } };
    </script>`;
    const recipe = mini("demo", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { prefix: "", reveal: { text: "toggle password visibility", scope: "row" } },
      },
    ]);
    for (const appears of [true, false]) {
      await withPage("demo.test", { "/keys": html(appears) }, async (page) => {
        const r = await runPlan(page, recipe, {
          label: "ks-test-row",
          mode: "mint",
          approveMint: () => Promise.resolve(true),
          stepTimeoutMs: 1500,
          engineSource: null,
        });
        const eyes = await page.evaluate(() => (window as unknown as { eyes: string[] }).eyes);
        if (appears) {
          assertEquals(r.status, "minted", r.error);
          assertEquals(r.takeKey(), "NewKey1Ab2Cd3Ef4Gh5Ij6Kl7Mn8");
          assertEquals(eyes, ["ks-test-row"]);
        } else {
          assertEquals(r.status, "error");
          assertEquals(r.takeKey(), null);
          assertEquals(eyes, []);
        }
      });
    }
  },
});

pwTest({
  name: "playwright welcome: a Continue whose accessible name is something else is still pressed, by its own words",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><h1>Let's get to know you</h1>
      <label>First name <input id=f name=firstName></label><label>Last name <input id=l name=lastName></label>
      <button type=button aria-label="step one of three" onclick="if (f.value && l.value) { document.body.textContent = 'done'; document.title = 'through' }">Continue</button>`;
    await withPage("demo.test", { "/keys": html }, async (page) => {
      // deno-lint-ignore no-explicit-any
      const p = page as any;
      await p.goto("https://demo.test/keys");
      const { answerWelcome } = await import("../../tools/pw_get.ts");
      const done = await answerWelcome(p, ["demo.test"], "jane.doe@example.org");
      assertEquals(await p.title(), "through", JSON.stringify(done));
    });
  },
});

pwTest({
  name: "playwright welcome: an empty dialog element on the page doesn't hide the question's own Continue",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div role=dialog aria-modal=true style="width:2px;height:2px"></div>
      <h1>What is your role?</h1><div><div role=radio aria-checked=false aria-label="Researcher" onclick="this.setAttribute('aria-checked','true')">Researcher</div></div><div><div role=radio aria-checked=false aria-label="Other" onclick="this.setAttribute('aria-checked','true')">Other</div></div>
      <button onclick="if (document.querySelector('[aria-checked=true]')) { document.body.textContent = 'done'; document.title = 'through' }">Continue</button>`;
    await withPage("demo.test", { "/keys": html }, async (page) => {
      // deno-lint-ignore no-explicit-any
      const p = page as any;
      await p.goto("https://demo.test/keys");
      const { answerWelcome } = await import("../../tools/pw_get.ts");
      const done = await answerWelcome(p, ["demo.test"]);
      assertEquals(await p.title(), "through", JSON.stringify(done));
    });
  },
});

pwTest({
  name: 'playwright run: an optional Skip is not the page\'s "Skip to content" link',
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title>
      <a href="#main" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Skip to content</a>
      <main id=main><button id=mk>Create Key</button><p id=o></p></main>
      <script>mk.onclick=()=>{o.textContent='sk_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'};</script>`;
    const plan = mini("skiplink", [
      { type: "click", selectors: [["aria/Skip"], ["text/Skip"]], keystand: { optional: true } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Key"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sk_" } },
    ]);
    await withPage("skiplink.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(r.status, "minted", String(r.error));
    });
  },
});

pwTest({
  name: "playwright run: a cookie banner that says Reject Non-Essential is declined, never accepted",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title>
      <button id=mk>Create Token</button><p id=o></p><p id=acc></p>
      <div id=b class="osano-cm-window__dialog" role="dialog" aria-label="Cookie Consent Banner"
        style="position:fixed;inset:0;background:#fff;z-index:9">We use cookies.
        <button onclick="acc.textContent='accepted';b.remove()">Accept All</button>
        <button onclick="b.remove()">Reject Non-Essential</button></div>
      <script>mk.onclick=()=>{o.textContent='sk_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'};</script>`;
    const plan = mini("nonessential", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sk_" } },
    ]);
    await withPage("nonessential.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(r.status, "minted", String(r.error));
      assertEquals(await page.evaluate(() => document.getElementById("acc")!.textContent), "");
    });
  },
});

pwTest({
  name:
    "playwright revoke: an icon-only row button is named by its title; a title that names something else is not pressed",
  ignore: !HAVE,
  async fn() {
    const rows = (title: string) =>
      `<!doctype html><table>${
        ["ks-test-a", "other-key"].map((n) =>
          `<tr><td>${n}</td><td><button title="${title}" style="width:20px;height:20px" onclick="this.closest('tr').remove();localStorage.setItem('gone:${n}','1')"></button></td></tr>`
        ).join("")
      }</table><script>for (const tr of document.querySelectorAll('tr')) if (localStorage.getItem('gone:' + tr.cells[0].textContent)) tr.remove()</script>`;
    const target = {
      site: "demo",
      domains: ["demo.test"],
      keysPage: "https://demo.test/keys",
      revoke: {
        rowText: "{label}",
        rowButton: "Delete token",
        rowButtonSelector: "button[title]",
      },
    };
    const opts = { key: "x".repeat(40), label: "ks-test-a", approve: () => Promise.resolve(true) };
    await withPage("demo.test", { "/keys": rows("Edit token") }, async (page) => {
      // deno-lint-ignore no-explicit-any
      const r = await runRevoke(page, target as any, opts as any);
      assertEquals(r.status, "needs-human", JSON.stringify(r));
      assertEquals(await page.evaluate(() => document.querySelectorAll("tr").length), 2);
    });
    await withPage("demo.test", { "/keys": rows("Delete token") }, async (page) => {
      // deno-lint-ignore no-explicit-any
      await runRevoke(page, target as any, opts as any);
      assertEquals(
        await page.evaluate(() => [...document.querySelectorAll("td:first-child")].map((e) => e.textContent)),
        ["other-key"],
      );
    });
  },
});

pwTest({
  name: "playwright welcome: a screen with two questions is answered in both before Continue is pressed (Axiom)",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><form onsubmit="return false"><h1>Two quick questions</h1>
      <label><input type=radio name=role value=a> Software Engineer</label>
      <label><input type=radio name=role value=b> Other</label>
      <p>How many people?</p>
      <label><input type=radio name=size value=a> Just me</label>
      <label><input type=radio name=size value=b> 1000+</label>
      <button onclick="const f = document.forms[0]; document.title = f.role.value + f.size.value; if (f.role.value && f.size.value) document.body.innerHTML = 'done'">Continue to Demo</button></form>`;
    await withPage("demo.test", { "/welcome": html }, async (page) => {
      await page.goto("https://demo.test/welcome");
      await answerWelcome(page, ["demo.test"]);
      assertEquals(await page.title(), "ba");
    });
  },
});

pwTest({
  name:
    "playwright welcome: a default the site chose stands and Continue is pressed; a preselected plan is left to a person",
  ignore: !HAVE,
  async fn() {
    const html = (a: string, b: string) =>
      `<!doctype html><form onsubmit="return false"><h1>To get started</h1>
      <label><input type=radio name=x value=a checked> ${a}</label>
      <label><input type=radio name=x value=b> ${b}</label>
      <button onclick="document.title = 'went'; document.body.innerHTML = 'done'">Continue</button></form>`;
    for (
      const [a, b, title] of [
        ["Generate speech and music", "Deploy conversational agents", "went"],
        ["Pro, $20 per month", "Scale", ""],
      ]
    ) {
      await withPage("demo.test", { "/welcome": html(a, b) }, async (page) => {
        await page.goto("https://demo.test/welcome");
        await answerWelcome(page, ["demo.test"]);
        assertEquals(await page.title(), title);
      });
    }
  },
});

pwTest({
  name: "playwright run: a radio that is a clipped 1 px span is pressed by the label drawn around it",
  ignore: !HAVE,
  async fn() {
    const radio = (v: string) =>
      `<label style="position:relative;display:inline-block;padding:8px" data-v="${v}">` +
      `<span role="radio" aria-checked="false" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)"></span>` +
      `<span style="position:relative">${v}</span></label>`;
    const html = `<!doctype html><title>t</title>${radio("90 days")}${
      radio("7 days")
    }<button id=mk>Create Token</button>
      <script>document.querySelectorAll('label').forEach((l)=>l.onclick=()=>{document.body.dataset.picked=l.dataset.v});</script>`;
    await withPage("radio.test", { "/**": html }, async (page) => {
      const plan = mini("radio", [
        { type: "click", selectors: [["aria/7 days"], ["text/7 days"]] },
        { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
      ]);
      const r = await runPlan(page, plan, { mode: "canary", stepTimeoutMs: 6000 });
      assertEquals(r.status, "canary-ok");
      assertEquals(await page.evaluate(() => document.body.dataset.picked), "7 days");
    });
  },
});

pwTest({
  name: "playwright revoke: a row button the recipe names as a one-item list works; several names press nothing",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><table><tbody id=tb>
      <tr><td>ks-test-list</td><td><button aria-label="More actions for ks-test-list">x</button></td></tr>
      <tr><td>other-key</td><td><button aria-label="More actions for other-key">x</button></td></tr></tbody></table>
<script>
 if (sessionStorage.gone) tb.rows[0].remove();
 tb.querySelectorAll('button').forEach((b)=>b.onclick=()=>{ sessionStorage.gone=1; b.closest('tr').remove(); });
</script>`;
    const target = {
      site: "demo",
      domains: ["list.test"],
      keysPage: "https://list.test/keys",
      revoke: { rowText: "{label}", rowButton: ["More actions"] as string | string[] },
    };
    const o = {
      label: "ks-test-list",
      key: "sk_abcdefghijklmnopqrstuvwxyz0123",
      approve: () => Promise.resolve(true),
    };
    await withPage("list.test", { "/**": html }, async (page) => {
      const two = await runRevoke(page, { ...target, revoke: { ...target.revoke, rowButton: ["More", "Menu"] } }, o);
      assertEquals(two.status, "needs-human");
      const r = await runRevoke(page, target, o);
      assertEquals(r.status, "revoked", String(r.reason));
    });
  },
});

pwTest({
  name:
    "playwright run: a key its row only copies (masked cell) is read from that row's own press, never another row's",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Create</button><table><tbody id=tb>
      <tr><td>default</td><td><button class=cell data-k="Old">aaaaa...bbbbb</button></td></tr></tbody></table>
      <script>const v=(p)=>p+'0f1e2d3c4b5a69788796a5b4c3d2e1f0';
      document.addEventListener('click',(e)=>{ if(e.target.matches('.cell')) navigator.clipboard.writeText(v(e.target.dataset.k)); });
      mk.onclick=()=>{ tb.insertAdjacentHTML('beforeend','<tr><td>ks-test-copy</td><td><button class=cell data-k="New">ccccc...ddddd</button></td></tr>'); };</script>`;
    await withPage("copyrow.test", { "/**": html }, async (page) => {
      const plan = mini("copyrow", [
        { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create"]] } },
        {
          type: "customStep",
          name: "keystand.readKey",
          parameters: { reveal: { scope: "row", selector: "button.cell" } },
        },
      ]);
      const r = await runPlan(page, plan, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        label: "ks-test-copy",
      });
      assertEquals(r.status, "minted", r.error);
      assertEquals(r.takeKey(), "New0f1e2d3c4b5a69788796a5b4c3d2e1f0");
      assert(!JSON.stringify(r).includes("0f1e2d3c4b5a69788796a5b4c3d2e1f0"));
    });
  },
});

pwTest({
  name:
    "playwright revoke: deleting the only key is proven on the empty list that dropped its column headings (Upstash)",
  ignore: !HAVE,
  async fn() {
    for (const sticks of [false, true]) {
      const html = `<!doctype html><title>keys</title><h1>API keys</h1><div id=list>
        <div role=row><span>Name</span> <span>Created</span> <span>Expires</span></div>
        <div role=row><span>ks-test-only</span> <span>today</span> <button>Delete</button></div></div>
        <script>
        const gone = () => { list.innerHTML = '<p>No API keys yet</p><p>You can create a key.</p>'; };
        if (sessionStorage.gone && ${!sticks}) gone();
        document.querySelector('button').onclick = () => { sessionStorage.gone = 1; gone(); };
        </script>`;
      await withPage("onlykey.test", { "/**": html }, async (page) => {
        const r = await runRevoke(page, {
          site: "demo",
          domains: ["onlykey.test"],
          keysPage: "https://onlykey.test/keys",
          revoke: { rowText: "{label}", rowButton: "Delete" },
        }, { label: "ks-test-only", key: "sk_abcdefghijklmnopqrstuvwxyz0123", approve: () => Promise.resolve(true) });
        assertEquals(r.status, sticks ? "error" : "revoked", String(r.reason));
      });
    }
  },
});

pwTest({
  name: "playwright revoke: an activity log naming the deleted key is not the key; a row still in the key table fails",
  ignore: !HAVE,
  async fn() {
    for (const [sticks, want] of [[false, "revoked"], [true, "error"]] as const) {
      const html =
        `<!doctype html><title>keys</title><table id=apikeys><thead><tr><th>Name</th><th>Actions</th></tr></thead>
        <tbody id=tb><tr><td>Default</td><td><button>Rename</button></td></tr>
        <tr><td>ks-test-log</td><td><button>Delete</button></td></tr></tbody></table>
        <div class=activity><p>Additional API key created (ks-test-log).</p><div id=log></div></div>
        <script>
        const said = () => { log.innerHTML = '<p>Additional API key deleted (ks-test-log).</p>'; };
        if (sessionStorage.gone) { said(); if (${!sticks}) tb.rows[1].remove(); }
        tb.rows[1].querySelector('button').onclick = () => { sessionStorage.gone = 1; tb.rows[1].remove(); said(); };
        </script>`;
      await withPage("activitylog.test", { "/**": html }, async (page) => {
        const r = await runRevoke(page, {
          site: "demo",
          domains: ["activitylog.test"],
          keysPage: "https://activitylog.test/keys",
          revoke: { rowText: "{label}", rowButton: "Delete" },
        }, { label: "ks-test-log", key: "sk_abcdefghijklmnopqrstuvwxyz0123", approve: () => Promise.resolve(true) });
        assertEquals(r.status, want, String(r.reason));
      });
    }
  },
});

// revoke.mode "page" (MapTiler): the row's link opens a page with one confirm button
const PAGE_KEY = "Aa1Bb2Cc3Dd4Ee5Ff6Gg";
const pageSite = (confirm: string, o: { keep?: boolean; href?: string; cell?: string } = {}) => {
  const state = { gone: false, presses: 0 };
  const html = (body: string) => ({ status: 200, contentType: "text/html", body: `<!doctype html>${body}` });
  const handler = (r: any) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/keys/1/revoke") return r.fulfill(html(confirm));
    if (path === "/did") {
      state.presses++;
      state.gone = !o.keep;
      return r.fulfill(html("<p>done</p>"));
    }
    const row = (n: string, id: string, href: string) =>
      `<tr><td>${n}</td><td>${
        id === "1" ? o.cell ?? "" : ""
      }</td><td><a href="/keys/${id}/edit">Edit</a> <a href="${href}">Revoke</a></td></tr>`;
    return r.fulfill(html(
      `<table><thead><tr><th>Name</th><th></th></tr></thead><tbody>${
        state.gone ? "" : row("ks-test-page", "1", o.href ?? "/keys/1/revoke")
      }${row("production-site", "2", "/keys/2/revoke")}</tbody></table>`,
    ));
  };
  return { state, handler };
};
const askPage = (name: string, buttons = `<input type=submit value="Revoke">`) =>
  `<h1>Revoke key</h1><p>Key ${name}</p><p>Are you sure you want to revoke this key?</p><form action="/did">${buttons}</form>`;
for (
  const c of [
    { what: "pressed once and proven gone", page: askPage("ks-test-page"), status: "revoked", presses: 1 },
    { what: "a page that shows the key itself", page: askPage(PAGE_KEY), status: "revoked", presses: 1 },
    {
      what: "a row that stays is not a revoke",
      page: askPage("ks-test-page"),
      keep: true,
      status: "error",
      presses: 1,
    },
    {
      what: "another row's name on the page",
      page: askPage("ks-test-page</p><p>production-site"),
      status: "refused",
      presses: 0,
    },
    { what: "a page that does not show our key", page: askPage("something"), status: "refused", presses: 0 },
    {
      what: "our row's owner email is not the key",
      page: askPage("owned by someone@example.org"),
      cell: "someone@example.org",
      href: "/keys/1/revoke?owner=someone@example.org",
      status: "refused",
      presses: 0,
    },
    {
      what: "our row's timestamp is not the key",
      page: askPage("made 2026-12-17T08:44:21Z"),
      cell: "2026-12-17T08:44:21Z",
      href: "/keys/1/revoke?at=2026-12-17T08:44:21Z",
      status: "refused",
      presses: 0,
    },
    {
      what: "a long word of our row that the link does not carry is not the key",
      page: askPage("kid_0123456789abcdef"),
      cell: "kid_0123456789abcdef",
      status: "refused",
      presses: 0,
    },
    {
      what: "our row's key id, which the link carries",
      page: askPage("kid_0123456789abcdef"),
      cell: "kid_0123456789abcdef",
      href: "/keys/1/revoke?id=kid_0123456789abcdef",
      status: "revoked",
      presses: 1,
    },
    {
      what: "a page that asks something else",
      page: `<p>ks-test-page</p><form action="/did"><button>Revoke</button></form>`,
      status: "refused",
      presses: 0,
    },
    {
      what: "two confirm buttons",
      page: askPage("ks-test-page", "<button>Revoke</button><button>Revoke</button>"),
      status: "refused",
      presses: 0,
    },
    {
      what: "a row link off the domains",
      page: askPage("ks-test-page"),
      href: "https://elsewhere.test/keys/1/revoke",
      status: "refused",
      presses: 0,
    },
  ]
) {
  pwTest({
    name: `playwright revoke, confirm page: ${c.what}`,
    ignore: !HAVE,
    async fn() {
      const site = pageSite(c.page, { keep: c.keep, href: c.href, cell: c.cell });
      const target = {
        site: "demo",
        domains: ["page.test"],
        keysPage: "https://page.test/keys",
        revoke: {
          mode: "page",
          rowText: "{label}",
          rowButton: "Revoke",
          confirmButton: "Revoke",
          confirmPageText: "Are you sure you want to revoke this key\\??",
        },
      };
      await withPage("page.test", { "/**": site.handler }, async (page) => {
        const r = await runRevoke(page, target, {
          label: "ks-test-page",
          key: PAGE_KEY,
          approve: () => Promise.resolve(true),
        });
        assertEquals(r.status, c.status, String(r.reason));
        assertEquals(site.state.presses, c.presses);
      });
    },
  });
}

pwTest({
  name: "playwright run: a Copy button that writes a ClipboardItem gives the key, and nothing reaches the clipboard",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Create key</button><div id=o></div>
      <script>mk.onclick=()=>{o.innerHTML='<button id=cp>Copy full key</button><span>shown once</span>';
        cp.onclick=()=>navigator.clipboard.write([new ClipboardItem({'text/plain': new Blob(['up_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'],{type:'text/plain'})})])};</script>`;
    const plan = mini("item", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { prefix: "up_", reveal: { text: "Copy full key" } },
      },
    ]);
    await withPage("item.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(r.status, "minted", String(r.error));
      assertEquals(r.keyLength, 35);
      assert(!JSON.stringify(r).includes("Zz9Yy8Xx"));
    });
  },
});

pwTest({
  name: "playwright run: a row-scoped reveal reads what our row's Copy button writes, not the other row's",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Create key</button>
      <table><tbody id=tb><tr><td>old</td><td><button onclick="navigator.clipboard.writeText('up_'+'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk')">Copy full key</button></td></tr></tbody></table>
      <script>mk.onclick=()=>{const tr=document.createElement('tr');tr.innerHTML='<td>ks-test</td><td><button id=cp>Copy full key</button></td>';tb.appendChild(tr);
        cp.onclick=()=>setTimeout(()=>navigator.clipboard.write([new ClipboardItem({'text/plain': new Blob(['up_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp123'],{type:'text/plain'})})]),600)};</script>`;
    const plan = mini("rowcopy", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
      {
        type: "customStep",
        name: "keystand.readKey",
        parameters: { prefix: "up_", reveal: { text: "copy full key", scope: "row" } },
      },
    ]);
    await withPage("rowcopy.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, {
        mode: "mint",
        label: "ks-test",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(r.status, "minted", String(r.error));
      assertEquals(r.keyLength, 38);
    });
  },
});

pwTest({
  name: "playwright run: a click waits for a button the site keeps disabled until something is ready",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=open disabled>New key</button><div id=o></div>
      <script>setTimeout(()=>{open_.disabled=false},9000);const open_=document.getElementById('open');
      open_.onclick=()=>{o.innerHTML='<button id=mk>Create key</button>';
        mk.onclick=()=>{o.innerHTML='<input value="'+'sk_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'+'">'}};</script>`;
    const plan = mini("slowdb", [
      { type: "click", selectors: [["aria/New key"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sk_" } },
    ]);
    await withPage("slowdb.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, { mode: "mint", approveMint: () => Promise.resolve(true) });
      assertEquals(r.status, "minted", String(r.error));
    });
  },
});

pwTest({
  name: "playwright run: an optional step is not skipped while the page is still a splash",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><div id=o>W</div>
      <script>setTimeout(()=>{o.innerHTML='<p>Getting started with this console, make the free database first</p><button id=db>Create database</button>';
        db.onclick=()=>{o.innerHTML='<p>Your database is ready, keys for it are made on this page</p><button id=mk>Create key</button>';
          mk.onclick=()=>{o.innerHTML='<input value="'+'sk_'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'+'">'}}},13000);</script>`;
    const plan = mini("splash", [
      { type: "click", selectors: [["aria/Create database"]], keystand: { optional: true } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sk_" } },
    ]);
    await withPage("splash.test", { "/**": html }, async (page) => {
      const r = await runPlan(page, plan, {
        mode: "mint",
        approveMint: () => Promise.resolve(true),
        stepTimeoutMs: 3000,
      });
      assertEquals(r.status, "minted", String(r.error));
    });
  },
});

pwTest({
  name: "playwright revoke: an expiry is set on our exact row only, and counts only when the key stops working",
  ignore: !HAVE,
  async fn() {
    // cases: the site expires our key; the key keeps working anyway; the dialog opens for the other row's key
    for (const kind of ["works", "still-valid", "forbidden", "wrong-dialog", "no-key"] as const) {
      const html = `<!doctype html><title>keys</title><table><tbody>
        <tr><td>ks-test-mine</td><td><button aria-label="Edit expiration" data-k="${
        kind === "wrong-dialog" ? "production" : "ks-test-mine"
      }">e</button></td></tr>
        <tr><td>production</td><td><button aria-label="Edit expiration" data-k="production">e</button></td></tr></tbody></table>
        <div id=host></div>
        <script>
        window.expired = [];
        document.querySelectorAll('button[data-k]').forEach((b) => b.onclick = () => {
          const k = b.dataset.k;
          host.innerHTML = '<div role=alertdialog><h1>Expire key</h1><p>Set the expiration for <b>' + k + '</b>.</p>' +
            '<button role=combobox type=button id=cb>in 1 hour</button><input type=text id=cf placeholder=CONFIRM>' +
            '<button type=button id=go>Set expiration</button></div><div id=opts></div>';
          cb.onclick = () => {
            opts.innerHTML = '<div role=listbox><div role=option id=now>Immediately</div></div>';
            now.onclick = () => { cb.textContent = 'Immediately'; opts.innerHTML = ''; };
          };
          go.onclick = () => {
            if (cb.textContent === 'Immediately' && cf.value === 'CONFIRM') { window.expired.push(k); host.innerHTML = ''; }
          };
        });
        </script>`;
      await withPage("expire.test", { "/**": html }, async (page) => {
        const expired = () =>
          (page as unknown as { evaluate(s: string): Promise<string[]> }).evaluate("window.expired || []");
        // the raw status of the check: only a 401 proves an expiry, never a 403
        const works = async () =>
          kind !== "still-valid" && (await expired()).includes("ks-test-mine")
            ? (kind === "forbidden" ? 403 : 401)
            : 200;
        const quick = kind === "still-valid" || kind === "forbidden"
          ? new Proxy(page, {
            get: (t, p) =>
              p === "waitForTimeout"
                ? (ms: number) => t.waitForTimeout(Math.min(ms, 300))
                : typeof t[p as keyof typeof t] === "function"
                ? (t[p as keyof typeof t] as (...a: unknown[]) => unknown).bind(t)
                : t[p as keyof typeof t],
          })
          : page;
        const r = await runRevoke(quick, {
          site: "demo",
          domains: ["expire.test"],
          keysPage: "https://expire.test/keys",
          revoke: {
            rowText: "{label}",
            rowButton: "Edit expiration",
            expire: { option: "Immediately" },
            confirmType: "CONFIRM",
            confirmButton: "Set expiration",
          },
        }, {
          label: "ks-test-mine",
          key: "sk_abcdefghijklmnopqrstuvwxyz0123",
          approve: () => Promise.resolve(true),
          ...(kind === "no-key" ? {} : { works }),
        });
        const got = await expired();
        assert(!got.includes("production"), `${kind}: another row was expired`);
        const want = {
          works: "revoked",
          "still-valid": "error",
          forbidden: "error",
          "wrong-dialog": "refused",
          "no-key": "needs-human",
        };
        assertEquals(r.status, want[kind], `${kind}: ${r.reason}`);
        assertEquals(got, ["works", "still-valid", "forbidden"].includes(kind) ? ["ks-test-mine"] : [], kind);
      });
    }
  },
});

// zero matching rows is not proof unless the list drew: what the list becomes when the confirm is (or is not) answered
for (
  const [title, rows, confirm, after, revoked] of [
    ["confirm lost, the list re-renders as a spinner", 2, null, "<p>Loading...</p>", false],
    ["confirm lost, the only row's list re-renders empty", 1, null, "", false],
    ["confirm pressed, the other rows never draw again", 2, "Delete", "", false],
    // decided 2026-12-18 (a46a18b1, CLAUDE.md "a list that loaded with no row like ours means already gone"): a list that
    // draws its own "no keys" line and has no row like ours is gone, whatever other rows it showed before. A blank list
    // (the case above) is still no proof.
    ["confirm pressed, only an empty message but there were other rows", 2, "Delete", "<p>No API keys yet</p>", true],
    ["confirm pressed, only an empty message, two other rows", 3, "Delete", "<p>No API keys yet</p>", true],
    ["confirm lost, the only row gives way to a new empty-list message", 1, null, "<p>No API keys yet</p>", true],
  ] as const
) {
  pwTest({
    name: `playwright revoke (helper job) proof: ${title}`,
    ignore: !HAVE,
    async fn() {
      const engine = await loadEngineSource();
      const row = (n: string, m: string) =>
        `<tr><td>${n}</td><td>sk-...${m}</td><td><button class=del>Delete</button></td></tr>`;
      const list = row("ks-test-a", "wxyz") + (rows > 1 ? row("other-key", "abcd") : "") +
        (rows > 2 ? row("third-key", "efgh") : "");
      // the site keeps the result across the reload the proof may do
      const html = `<!doctype html><title>keys</title><div id=list><table><tbody>${list}</tbody></table></div>
<div id=dlg role=dialog style="display:none"><button id=cf>${confirm ?? "Close"}</button></div>
<script>
 const done=()=>{list.innerHTML=${JSON.stringify(after)}; dlg.style.display='none'};
 if (sessionStorage.getItem('x')) done();
 const go=()=>{sessionStorage.setItem('x','1'); done()};
 document.querySelectorAll('.del').forEach((b)=>b.onclick=()=>{ if(${
        confirm === null
      }) go(); else dlg.style.display='block' });
 cf.onclick=go;
</script>`;
      await withPage("demo.test", { "/**": html }, async (page) => {
        const r = await revokeRow(page, engine!, {
          url: "https://demo.test/keys",
          domains: ["demo.test"],
          display: "sk-...wxyz",
          rowButton: "Delete",
          confirmButton: "Delete",
          // found by the mask alone: a low-probability match since 2026-12-20 (the mask only agrees, security review
          // finding 4), so the yes is given; these tests are about the proof after the press
          sure: true,
        });
        assertEquals("revoked" in r && r.revoked, revoked, JSON.stringify(r));
      });
    },
  });
}

// TERMS_MINTS: AI Studio's first-time page, where Continue under one required box is what makes the key
const AI_WORDS =
  "I acknowledge that I am at least 18 years old, and that I am a developer using the service for professional or business purposes to build products for users 18+";
const aiPage = (words: string) =>
  `<!doctype html><title>t</title><div id=o><p>Before you start building. Accept the terms to continue.</p>
  <label><input type=checkbox id=t> * ${words}.</label><br>
  <label><input type=checkbox id=m> I'd like to receive emails for model updates and offers.</label><br>
  <button id=c>Continue</button></div>
  <script>window.presses=0;c.onclick=()=>{window.presses++;window.state=[t.checked,m.checked];if(t.checked)o.innerHTML='<input value="'+'AQ.'+'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp'+'">'};</script>`;
for (
  const c of [
    {
      what: "both settings on: ticks that box only and Continue is the create press",
      words: AI_WORDS,
      on: true,
      ok: true,
    },
    { what: "accept_terms off: nothing ticked, nothing pressed", words: AI_WORDS, on: false, ok: false },
    {
      what: "different wording is not ticked",
      words: AI_WORDS + ", and I will pay for any usage",
      on: true,
      ok: false,
    },
    { what: "no mint approval: nothing ticked", words: AI_WORDS, on: true, approve: false, ok: false },
  ]
) {
  pwTest({
    name: `playwright run, AI Studio terms: ${c.what}`,
    ignore: !HAVE,
    async fn() {
      const plan = mini("google-ai-studio", [
        { type: "click", selectors: [["aria/Get started"]], keystand: { optional: true } },
        { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
        { type: "customStep", name: "keystand.readKey", parameters: { prefix: "AQ." } },
      ], {
        domains: ["aistudio.google.com"],
        startUrl: "https://aistudio.google.com/app/onboarding",
      });
      await withPage("aistudio.google.com", { "/**": aiPage(c.words) }, async (page) => {
        let asked = 0;
        const r = await runPlan(page, plan, {
          mode: "mint",
          acceptTerms: c.on,
          approveMint: () => (asked++, Promise.resolve(c.approve !== false)),
          stepTimeoutMs: 2000,
        });
        const state = await page.evaluate(() => ({
          // deno-lint-ignore no-explicit-any
          presses: (window as any).presses,
          // deno-lint-ignore no-explicit-any
          at: (window as any).state ?? null,
          ticked: document.querySelectorAll("input[type=checkbox]:checked").length,
        }));
        if (c.ok) {
          assertEquals(r.status, "minted", String(r.error));
          assertEquals(state.presses, 1);
          assertEquals(state.at, [true, false]);
          assertEquals(asked, 1);
          assertEquals(r.terms, "https://aistudio.google.com/app/onboarding");
          assert(!JSON.stringify(r).includes("Zz9Yy8Xx"));
        } else {
          assertEquals(r.status, "error");
          assertEquals(state.presses, 0);
          assertEquals(state.ticked, 0);
          assert(!r.untouched, "a stop at the terms box is not handed to the welcome answers");
          assertEquals(r.terms, undefined);
        }
      });
    },
  });
}

for (
  const c of [
    { what: "its Delete is the confirm", says: "Delete API key?", status: "revoked", presses: 1 },
    { what: "it names another row's key", says: "Delete production-site?", status: "refused", presses: 0 },
  ]
) {
  pwTest({
    name: `playwright revoke, a mat-dialog-container with no role: ${c.what}`,
    ignore: !HAVE,
    async fn() {
      const html = `<!doctype html><table><thead><tr><th>Name</th><th></th></tr></thead><tbody>
        <tr id=ours><td>ks-test-mat</td><td><button onclick="ask()">Delete key</button></td></tr>
        <tr><td>production-site</td><td><button>Delete key</button></td></tr></tbody></table>
        <button onclick="window.wrong=1">Delete</button>
        <script>window.presses=0;if(localStorage.gone)ours.remove();
        function ask(){const d=document.createElement('mat-dialog-container');
          d.innerHTML='<p>${c.says}</p><button>Cancel</button><button id=ok>Delete</button>';document.body.appendChild(d);
          d.querySelector('#ok').onclick=()=>{window.presses++;localStorage.gone=1;localStorage.presses=1;ours.remove();d.remove()}}</script>`;
      await withPage("mat.test", { "/**": html }, async (page) => {
        const r = await runRevoke(page, {
          site: "demo",
          domains: ["mat.test"],
          keysPage: "https://mat.test/keys",
          revoke: { rowText: "{label}", rowButton: "Delete key", confirmButton: "Delete" },
        }, { label: "ks-test-mat", key: "placeholder-not-used", approve: () => Promise.resolve(true) });
        assertEquals(r.status, c.status, String(r.reason));
        assertEquals(await page.evaluate(() => Number(localStorage.presses ?? 0)), c.presses);
      });
    },
  });
}

pwTest({
  name: "playwright revoke (helper job) blocker: our key gone and only name-2 left is refused before any press",
  ignore: !HAVE,
  async fn() {
    const engine = await loadEngineSource();
    const html = `<!doctype html><title>keys</title><table><tbody>
<tr><td>ks-test-ours-2</td><td>today</td><td><button onclick="window.pressed=true">Delete</button></td></tr>
<tr><td>default</td><td>today</td><td><button>Delete</button></td></tr></tbody></table>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      const r = await revokeRow(page, engine!, {
        url: "https://demo.test/keys",
        domains: ["demo.test"],
        rowText: "ks-test-ours",
        name: "ks-test-ours",
        rowButton: "Delete",
        confirmButton: "Delete",
      });
      assert(!("revoked" in r && r.revoked), JSON.stringify(r));
      assertEquals(await page.evaluate(() => !!(window as { pressed?: boolean }).pressed), false);
    });
  },
});

pwTest({
  name: "playwright revoke: our key gone and only name-2 left is refused before any press (matchRows path)",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><table><tbody>
<tr><td>ks-test-ours-2</td><td>today</td><td><button onclick="window.pressed=true">Delete</button></td></tr>
<tr><td>default</td><td>today</td><td><button>Delete</button></td></tr></tbody></table>`;
    await withPage("demo.test", { "/**": html }, async (page) => {
      const r = await runRevoke(page, {
        site: "demo",
        domains: ["demo.test"],
        keysPage: "https://demo.test/keys",
        revoke: { rowText: "{label}", rowButton: "Delete" },
      }, { label: "ks-test-ours", key: "sk_abcdefghijklmnopqrstuvwxyz0123", approve: () => Promise.resolve(true) });
      assertEquals(r.status, "needs-human", JSON.stringify(r));
      assertEquals(await page.evaluate(() => !!(window as { pressed?: boolean }).pressed), false);
    });
  },
});

for (
  const [title, after, revoked] of [
    ["the list failed to load", "<p>We could not load your API keys</p>", false],
    ["the list says it has no keys", "<p>No API keys yet</p>", true],
  ] as const
) {
  pwTest({
    name: `playwright revoke (helper job) blocker: the only row deleted and ${title}`,
    ignore: !HAVE,
    async fn() {
      const engine = await loadEngineSource();
      const html = `<!doctype html><title>keys</title><h1>API keys</h1><div id=list><table><tbody>
<tr><td>ks-test-a</td><td>sk-...wxyz</td><td><button id=del>Delete</button></td></tr></tbody></table></div>
<div id=dlg role=dialog style="display:none"><button id=cf>Delete</button></div>
<script>
 const done=()=>{list.innerHTML=${JSON.stringify(after)}; dlg.style.display='none'};
 if (sessionStorage.getItem('x')) done();
 del.onclick=()=>dlg.style.display='block';
 cf.onclick=()=>{sessionStorage.setItem('x','1'); done()};
</script>`;
      await withPage("demo.test", { "/**": html }, async (page) => {
        const r = await revokeRow(page, engine!, {
          url: "https://demo.test/keys",
          domains: ["demo.test"],
          display: "sk-...wxyz",
          rowButton: "Delete",
          confirmButton: "Delete",
          // found by the mask alone: a low-probability match since 2026-12-20 (the mask only agrees, security review
          // finding 4), so the yes is given; these tests are about the proof after the press
          sure: true,
        });
        assertEquals("revoked" in r && r.revoked, revoked, JSON.stringify(r));
      });
    },
  });
}

// ---- pinning the new key's row where the extension's table-or-mask reader sees nothing ----
import { type KeyRow, listRows, settledList } from "../../src/playwright/rows.ts";

// Netlify's shape: an empty account, and after the create a list of <li>s that show "name (last 4)", no mask, no table
const LI_LIST = `<!doctype html><title>tokens</title><h2>Personal access tokens</h2>
<button id=newt>New access token</button>
<div id=form style="display:none"><input name=description><button id=gen>Generate token</button></div>
<div id=out></div><p id=empty>You have no tokens</p><ul id=list></ul>
<div id=dlg role=dialog style="display:none"><p>Delete personal access token</p><button id=cf>Delete</button></div>
<script>
 const KEY='nfp_'+'Zq9XvB3nT7mLpR2sKd8WcwXyZ'; let cur=null;
 const load=()=>JSON.parse(localStorage.rows||'[]'), save=(r)=>localStorage.rows=JSON.stringify(r);
 const draw=()=>{const rows=load(); empty.style.display=rows.length?'none':'block'; list.innerHTML='';
  rows.forEach((r,i)=>{const li=document.createElement('li'); li.innerHTML='<span>'+r[0]+' ('+r[1]+')</span><button aria-label="Open menu">...</button>';
   li.querySelector('button').onclick=()=>{const b=document.createElement('button'); b.setAttribute('role','menuitem'); b.textContent='Delete personal token';
    b.onclick=()=>{cur=i; b.parentElement.remove(); dlg.style.display='block'};
    const m=document.createElement('div'); m.setAttribute('role','menu'); m.appendChild(b); document.body.appendChild(m)}; list.appendChild(li)})};
 newt.onclick=()=>{form.style.display='block'};
 gen.onclick=()=>{form.style.display='none'; out.innerHTML='<code>'+KEY+'</code>'; setTimeout(()=>{const r=load(); r.push([document.querySelector('input').value,KEY.slice(-4)]); save(r); draw()},1500)};
 cf.onclick=()=>{const r=load(); r.splice(cur,1); save(r); dlg.style.display='none'; draw()};
 draw();
</script>`;

pwTest({
  name:
    "playwright pin: a first key in a list of <li>s with no table and no mask is pinned, matched and revoked by its row",
  ignore: !HAVE,
  async fn() {
    const revoke = {
      rowText: "{label} ({last4})",
      rowButton: "Open menu",
      rowButtonSelector: "button[aria-label*='Open menu']",
      menuItem: "Delete personal token",
      confirmButton: "Delete",
    };
    const plan = mini("lists", [
      { type: "click", selectors: [["text/New access token"]] },
      { type: "customStep", name: "keystand.fill", parameters: { selectors: sel("input"), value: "{label}" } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Generate token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "nfp_" } },
    ], { keysPage: "https://lists.test/keys", revoke });
    assertEquals(plan.rowFind, { button: "Open menu", selector: revoke.rowButtonSelector });
    await withPage("lists.test", { "/**": LI_LIST }, async (page) => {
      const made = await runPlan(page, plan, {
        mode: "mint",
        label: "ks-test-pin",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(made.status, "minted", made.error);
      const key = made.takeKey()!;
      assertEquals(made.pin?.sawBefore, true);
      assertEquals(made.pin?.newRows.map((r) => r.text?.includes("ks-test-pin (wXyZ)")), [true]);
      assert(!JSON.stringify(made.pin).includes(key.slice(4, 20)), "no key in the pin");

      // `keystand match`: the table-or-mask reader alone sees no row at all; with the name it sees ours
      const engine = (await loadEngineSource())!;
      await page.goto("https://lists.test/keys");
      assertEquals(await listRows(page, engine), []);
      const rows = await settledList(page, () => listRows(page, engine), {
        label: "ks-test-pin",
        button: "Open menu",
        selector: revoke.rowButtonSelector,
      });
      assertEquals(rows?.length, 1);
      // a name that only starts like ours is not ours
      assertEquals(
        await namedRows(page, { label: "ks-test-pi", button: "Open menu", selector: revoke.rowButtonSelector }),
        [],
      );

      // and the revoke, by that row text, with its own rules unchanged: another row stays
      await page.evaluate(() =>
        localStorage.setItem("rows", JSON.stringify([...JSON.parse(localStorage.getItem("rows")!), ["other", "abcd"]]))
      );
      const out = await revokeRow(page, engine, {
        url: "https://lists.test/keys",
        domains: ["lists.test"],
        ...revoke,
        rowText: `ks-test-pin (${key.slice(-4)})`,
        name: "ks-test-pin",
      });
      assertEquals("revoked" in out && out.revoked, true, JSON.stringify(out));
      assertEquals(await page.evaluate(() => JSON.parse(localStorage.getItem("rows")!)), [["other", "abcd"]]);
    });
  },
});

pwTest({
  name: "playwright pin: a row that showed our key's name before the create click is never taken for the new one",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>t</title><button id=mk>Generate token</button><div id=out></div>
      <ul><li><span>ks-test-pin (old1)</span><button aria-label="Open menu">...</button></li></ul>
      <script>mk.onclick=()=>{out.innerHTML='<code>nfp_'+'Zq9XvB3nT7mLpR2sKd8WcwXyZ'+'</code>'}</script>`;
    const plan = mini("lists", [
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Generate token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "nfp_" } },
    ], { revoke: { rowText: "{label}", rowButton: "Open menu" } });
    await withPage("lists.test", { "/**": html }, async (page) => {
      const made = await runPlan(page, plan, {
        mode: "mint",
        label: "ks-test-pin",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(made.status, "minted", made.error);
      assertEquals(made.pin, null);
    });
  },
});

pwTest({
  name:
    "playwright pin: a keysPage that is not the list: the page the mint was on is loaded again for a list that did not redraw",
  ignore: !HAVE,
  async fn() {
    // Honeycomb's shape: the steps walk from the home page to the keys list, and the list draws the new row only on a load
    const home = `<!doctype html><title>home</title><a href="/env/keys">View API keys</a>`;
    const keys = `<!doctype html><title>keys</title><button id=mk>Create</button><div id=out></div>
      <table><tbody id=tb></tbody></table><p id=none>No API keys yet</p>
      <script>if(localStorage.k) none.remove(), tb.innerHTML='<tr><td>'+localStorage.k+'</td><td><button>Delete</button></td></tr>';
      mk.onclick=()=>{localStorage.k='ks-test-pin';out.innerHTML='<code>hcaik_'+'Zq9XvB3nT7mLpR2sKd8WcwXyZ'+'</code>'}</script>`;
    const plan = mini("walk", [
      { type: "click", selectors: [["text/View API keys"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Create"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "hcaik_" } },
    ], { startUrl: "https://walk.test/", keysPage: "https://walk.test/" });
    await withPage("walk.test", {
      "/**": (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html",
          body: new URL(r.request().url()).pathname === "/env/keys" ? keys : home,
        }),
    }, async (page) => {
      const made = await runPlan(page, plan, {
        mode: "mint",
        label: "ks-test-pin",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(made.status, "minted", made.error);
      assertEquals(made.pin?.newRows.map((r: KeyRow) => r.text), ["ks-test-pin Delete"]);
      assertEquals(made.pin?.listUrl, "https://walk.test/env/keys");
    });
  },
});

// An account's very first key: the list is empty before the create click, and only a list that said so is a "before".
const FIRST = {
  row: `tb.innerHTML=row(name,'wXyZ'); list.hidden=false; none.remove()`,
  second: `tb.innerHTML=row(name,'wXyZ')+row('someone-else','q9Rt'); list.hidden=false; none.remove()`,
  feed: `feed.innerHTML='<li>Created API key '+name+'</li>'`,
};
const firstKeyList = (empty: string, after: string, o: { form?: "page"; path?: string } = {}) => (r: any) => {
  const path = new URL(r.request().url()).pathname;
  const keys = o.path ?? "/keys";
  const create = `<input name=name><button id=mk>Create key</button><div id=out></div>`;
  const body = o.form && path === `${keys}/new`
    ? `<!doctype html><title>new</title>${create}<a id=done href="${keys}">Done</a>
<script>mk.onclick=()=>{localStorage.made=document.querySelector('input').value;out.innerHTML='<code>fk_'+'Zq9XvB3nT7mLpR2sKd8WcwXyZ'+'</code>'}</script>`
    : path === keys
    ? `<!doctype html><title>keys</title><h1>API keys</h1>
${o.form ? `<a href="${keys}/new">New key</a>` : create}
<table id=list><thead><tr><th>Name</th><th>Key</th><th></th></tr></thead><tbody id=tb></tbody></table>
<div id=none>${empty}</div><ul id=feed></ul>
<script>
 const row=(n,t)=>'<tr><td>'+n+'</td><td>fk_...'+t+'</td><td><button>Delete</button></td></tr>';
 const show=(name)=>{${after}};
 if (localStorage.made) show(localStorage.made);
 ${
      o.form
        ? ""
        : "mk.onclick=()=>{out.innerHTML='<code>fk_'+'Zq9XvB3nT7mLpR2sKd8WcwXyZ'+'</code>'; show(document.querySelector('input').value)};"
    }
</script>`
    : `<!doctype html><title>home</title><h1>Projects</h1><a href="${keys}">Open API keys</a>`;
  return r.fulfill({ status: 200, contentType: "text/html", body });
};
const fillMint: unknown[] = [
  { type: "customStep", name: "keystand.fill", parameters: { selectors: sel("input"), value: "{label}" } },
  { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Create key"]] } },
  { type: "customStep", name: "keystand.readKey", parameters: { prefix: "fk_" } },
];
const firstRevoke = { rowText: "{label}", rowButton: "Delete", confirmButton: "Delete" };
const TRIGGER_EMPTY = `<table><tbody><tr><td colspan=3><h2>Create an API key for your backend</h2>
<p>Create an API key so your backend can authenticate.</p><button>Create API key</button></td></tr></tbody></table>`;

const firstKeyCases: Array<{
  title: string;
  pinned: boolean;
  empty: string;
  after: string;
  keysPage: string;
  startUrl?: string;
  path?: string;
  form?: "page";
  steps?: unknown[];
}> = [
  {
    title: "the keys page is the front door and the run walks to an empty list (Trigger.dev)",
    pinned: true,
    empty: TRIGGER_EMPTY,
    after: FIRST.row,
    keysPage: "https://first.test/",
    path: "/o/acme/p/one/apikeys",
    steps: [{ type: "click", selectors: [["text/Open API keys"]] }, ...fillMint],
  },
  {
    title: "a create page of its own, from a list that says it is empty (Axiom, Mistral)",
    pinned: true,
    empty: "<p>No API keys yet</p>",
    after: FIRST.row,
    keysPage: "https://first.test/keys",
    startUrl: "https://first.test/keys",
    form: "page",
    steps: [
      { type: "click", selectors: [["text/New key"]] },
      ...fillMint,
      { type: "click", selectors: [["text/Done"]] },
    ],
  },
  {
    title: "a create page of its own, from an empty list on an address the recipe doesn't name (Sanity)",
    pinned: true,
    empty: "<h3>No API tokens yet</h3>",
    after: FIRST.row,
    keysPage: "https://first.test/manage",
    startUrl: "https://first.test/manage",
    path: "/o/acme/tokens",
    form: "page",
    steps: [
      { type: "click", selectors: [["text/Open API keys"]] },
      { type: "click", selectors: [["text/New key"]] },
      ...fillMint,
      { type: "click", selectors: [["text/Done"]] },
    ],
  },
  {
    title: "the list failed to load before the create click",
    pinned: false,
    empty: "<p>We could not load your API keys. Try again</p>",
    after: FIRST.row,
    keysPage: "https://first.test/keys",
  },
  {
    title: "the list was still loading at the create click",
    pinned: false,
    empty: '<p>No API keys yet</p><div role=progressbar style="width:40px;height:8px"></div>',
    after: FIRST.row,
    keysPage: "https://first.test/keys",
  },
  {
    title: "the list showed nothing at all, not even that it is empty",
    pinned: false,
    empty: "",
    after: FIRST.row,
    keysPage: "https://first.test/keys",
  },
  {
    title: "a create page of its own, and the list never said it was empty",
    pinned: false,
    empty: "",
    after: FIRST.row,
    keysPage: "https://first.test/keys",
    startUrl: "https://first.test/keys",
    form: "page",
    steps: [
      { type: "click", selectors: [["text/New key"]] },
      ...fillMint,
      { type: "click", selectors: [["text/Done"]] },
    ],
  },
  {
    title: "a second unknown key appeared beside ours",
    pinned: false,
    empty: "<p>No API keys yet</p>",
    after: FIRST.second,
    keysPage: "https://first.test/keys",
  },
  {
    title: "our name is only in an activity feed, the list still says it is empty",
    pinned: false,
    empty: "<p>No API keys yet</p>",
    after: FIRST.feed,
    keysPage: "https://first.test/keys",
  },
  {
    title: "our name is only in an activity feed, and the list says nothing",
    pinned: false,
    empty: "",
    after: FIRST.feed,
    keysPage: "https://first.test/keys",
  },
];

for (const c of firstKeyCases) {
  pwTest({
    name: `playwright pin, first key: ${c.title}: ${c.pinned ? "pinned" : "not pinned"}`,
    ignore: !HAVE,
    async fn() {
      const path = c.path ?? "/keys";
      const plan = mini("first", c.steps ?? fillMint, {
        startUrl: c.startUrl ?? (c.path ? "https://first.test/" : "https://first.test/keys"),
        keysPage: c.keysPage,
        revoke: firstRevoke,
      });
      await withPage("first.test", { "/**": firstKeyList(c.empty, c.after, { form: c.form, path }) }, async (page) => {
        const made = await runPlan(page, plan, {
          mode: "mint",
          label: "ks-test-first",
          approveMint: () => Promise.resolve(true),
        });
        assertEquals(made.status, "minted", made.error);
        made.takeKey();
        if (!c.pinned) return void assertEquals(made.pin, null);
        assertEquals(made.pin?.sawBefore, true);
        assertEquals(made.pin?.newRows.map((r) => r.display), ["fk_...wXyZ"]);
        assert(made.pin?.newRows[0].text?.includes("ks-test-first"));
        assertEquals(made.pin?.listUrl, `https://first.test${path}`);
      });
    },
  });
}

// Netlify's shape, seen live 2026-12-17: the keys list is one page, "New access token" goes to a create page of its own,
// and the list draws the name in an <h4> with an inline-block "Expires Soon" badge straight after it (no space).
const NETLIFY_LIST = (gap: number) =>
  `<!doctype html><title>apps</title><h3>Personal access tokens</h3><ul id=list></ul>
<a href="/apps/personal">New access token</a>
<div id=dlg role=dialog style="display:none"><p>Delete personal access token</p><button id=cf>Delete</button></div>
<script>
 let cur=null;
 const load=()=>JSON.parse(localStorage.rows||'[]'), save=(r)=>localStorage.rows=JSON.stringify(r);
 const draw=()=>{list.innerHTML='';
  load().forEach((name,i)=>{const li=document.createElement('li');
   li.innerHTML='<h4>'+name+'<span style="display:inline-block;margin-left:${gap}px">Expires Soon</span></h4><p>Created at 3:44 PM</p><button aria-label="Options. Open menu">Options</button>';
   li.querySelector('button').onclick=()=>{const b=document.createElement('button'); b.setAttribute('role','menuitem'); b.textContent='Delete personal token';
    b.onclick=()=>{cur=i; b.parentElement.remove(); dlg.style.display='block'};
    const m=document.createElement('div'); m.setAttribute('role','menu'); m.appendChild(b); document.body.appendChild(m)}; list.appendChild(li)})};
 cf.onclick=()=>{const r=load(); r.splice(cur,1); save(r); dlg.style.display='none'; draw()};
 draw();
</script>`;
const NETLIFY_CREATE =
  `<!doctype html><title>new</title><input name=token><button id=gen>Generate token</button><div id=out></div>
<script>gen.onclick=()=>{const r=JSON.parse(localStorage.rows||'[]'); r.push(document.querySelector('input').value); localStorage.rows=JSON.stringify(r);
 out.innerHTML='<code>nfp_'+'Zq9XvB3nT7mLpR2sKd8WcwXyZ'+'</code>'}</script>`;
const netlifyRoutes = (gap: number) => ({
  "/**": (r: any) =>
    r.fulfill({
      status: 200,
      contentType: "text/html",
      body: new URL(r.request().url()).pathname === "/apps/personal" ? NETLIFY_CREATE : NETLIFY_LIST(gap),
    }),
});
const NETLIFY_REVOKE = {
  rowText: "{label}",
  rowButton: "Open menu",
  rowButtonSelector: "button[aria-label*='Open menu']",
  menuItem: "Delete personal token",
  confirmButton: "Delete",
};

// Upstash's shape, seen live 2026-12-18: the name is a text node and a plain `inline` span (an icon, then "Read Only")
// follows it with no space, so innerText reads "ks-test-pin Read Only" as one word and the name is not there whole.
// A drawn gap makes two words (both readers); no gap stays one word.
for (const [why, gap, whole] of [["a gap drawn (icon)", 14, true], ["no gap", 0, false]] as const) {
  pwTest({
    name: `playwright pin: name and an inline badge after it, ${why}: the row text says ${
      whole ? "two words" : "one word"
    }`,
    ignore: !HAVE,
    async fn() {
      const page_ = `<!doctype html><title>k</title><table><tbody><tr><td>Name</td><td>Created</td></tr>
<tr><td><span>ks-test-pin<span style="display:inline">${
        gap ? `<svg width="${gap}" height="10"></svg>` : ""
      }Read Only</span></span></td><td><button>Delete</button></td></tr></tbody></table>`;
      await withPage("keys.test", { "/**": page_ }, async (page) => {
        await page.goto("https://keys.test/k");
        const engine = (await loadEngineSource())!;
        const rows = (await listRows(page, engine)) ?? [];
        const ours = rows.find((r) => String(r.text).includes("ks-test-pin"));
        assertEquals(/ks-test-pin Read Only/.test(String(ours?.text)), whole, String(ours?.text));
        const named = await namedRows(page, { label: "ks-test-pin", button: "delete", selector: null });
        assertEquals(named?.length, whole ? 1 : 0);
      });
    },
  });
}

// Agnes: AntD's "No data" placeholder under a "Secret Key" table says the list is empty, so a first key can be pinned
for (
  const [why, body, want] of [
    ["a No data placeholder", "<tr><td colspan=3>No data</td></tr>", true],
    ["a real row", "<tr><td>prod</td><td>sk-ab…cd</td><td>x</td></tr>", false],
  ] as const
) {
  pwTest({
    name: `playwright pin: the list shows ${why}: ${want ? "empty" : "not empty"}`,
    ignore: !HAVE,
    async fn() {
      const html =
        `<!doctype html><title>k</title><table class="ant-table"><thead><tr><th>Name</th><th>Secret Key</th><th>Created</th></tr></thead><tbody>${body}</tbody></table>
<table class="ant-table"><thead><tr><th>Name</th><th>Secret Key</th><th>Created</th></tr></thead><tbody><tr><td colspan=3>No data</td></tr></tbody></table>`;
      await withPage("keys.test", { "/**": html }, async (page) => {
        await page.goto("https://keys.test/k");
        assertEquals(await emptyListShown(page), want);
      });
    },
  });
}

pwTest({
  name:
    "playwright pin: a create page of its own and a badge drawn right after the name: pinned on the keys list and revoked",
  ignore: !HAVE,
  async fn() {
    const plan = mini("apps", [
      { type: "click", selectors: [["text/New access token"]] },
      { type: "customStep", name: "keystand.fill", parameters: { selectors: sel("input"), value: "{label}" } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Generate token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "nfp_" } },
    ], { startUrl: "https://apps.test/apps", keysPage: "https://apps.test/apps", revoke: NETLIFY_REVOKE });
    await withPage("apps.test", netlifyRoutes(6), async (page) => {
      await page.goto("https://apps.test/apps");
      await page.evaluate(() => localStorage.setItem("rows", JSON.stringify(["prod-token"])));
      const made = await runPlan(page, plan, {
        mode: "mint",
        label: "ks-test-pin",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(made.status, "minted", made.error);
      made.takeKey();
      assertEquals(made.pin?.sawBefore, true);
      assertEquals(made.pin?.listUrl, "https://apps.test/apps");
      assertEquals(made.pin?.newRows.map((r) => r.text), ["ks-test-pin Expires Soon Created at 3:44 PM Options"]);

      // `keystand match` finds the same one row
      const engine = (await loadEngineSource())!;
      await page.goto("https://apps.test/apps");
      // the table-or-mask reader sees no row on this list at all: the pin above came from our key's name
      assertEquals(await listRows(page, engine), []);
      const named = { label: "ks-test-pin", button: "Open menu", selector: NETLIFY_REVOKE.rowButtonSelector };
      assertEquals((await namedRows(page, named))?.length, 1);

      // a shorter name is still not ours, and neither is ours as the start of another key's
      assertEquals(await namedRows(page, { ...named, label: "ks-test-pi" }), []);
      const out = await revokeRow(page, engine, {
        url: "https://apps.test/apps",
        domains: ["apps.test"],
        ...NETLIFY_REVOKE,
        rowText: "ks-test-pin",
        name: "ks-test-pin",
      });
      assertEquals("revoked" in out && out.revoked, true, JSON.stringify(out));
      assertEquals(await page.evaluate(() => JSON.parse(localStorage.getItem("rows")!)), ["prod-token"]);
    });
  },
});

pwTest({
  name:
    "playwright pin: our name glued to an inline-block badge (no gap, Netlify) is our row: revoked, found by the whole name",
  ignore: !HAVE,
  async fn() {
    await withPage("apps.test", netlifyRoutes(0), async (page) => {
      await page.goto("https://apps.test/apps");
      await page.evaluate(() => localStorage.setItem("rows", JSON.stringify(["ks-test-pin"])));
      await page.goto("https://apps.test/apps");
      const named = { label: "ks-test-pin", button: "Open menu", selector: NETLIFY_REVOKE.rowButtonSelector };
      assertEquals(await namedRows(page, named), []);
      const out = await revokeRow(page, (await loadEngineSource())!, {
        url: "https://apps.test/apps",
        domains: ["apps.test"],
        ...NETLIFY_REVOKE,
        rowText: "ks-test-pin",
        name: "ks-test-pin",
      });
      // 2026-12-18 (docs/revoke-simple.md): the old rule refused this (the badge text could be a longer name). The simple
      // finder reads our name with a badge glued to it as our row (clear, no ask), presses it once, and the list is empty after.
      assert(!("error" in out), JSON.stringify(out));
      assertEquals("found" in out ? [out.found?.by, out.found?.clear] : null, ["name-whole", true]);
      assertEquals(await page.evaluate(() => JSON.parse(localStorage.getItem("rows")!)), []);
    });
  },
});

pwTest({
  name: "playwright pin: a create page of its own: a row that already showed our key's name on the list is not pinned",
  ignore: !HAVE,
  async fn() {
    const plan = mini("apps", [
      { type: "click", selectors: [["text/New access token"]] },
      { type: "customStep", name: "keystand.fill", parameters: { selectors: sel("input"), value: "{label}" } },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["text/Generate token"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "nfp_" } },
    ], { startUrl: "https://apps.test/apps", keysPage: "https://apps.test/apps", revoke: NETLIFY_REVOKE });
    await withPage("apps.test", netlifyRoutes(6), async (page) => {
      await page.goto("https://apps.test/apps");
      await page.evaluate(() => localStorage.setItem("rows", JSON.stringify(["ks-test-pin"])));
      const made = await runPlan(page, plan, {
        mode: "mint",
        label: "ks-test-pin",
        approveMint: () => Promise.resolve(true),
      });
      assertEquals(made.status, "minted", made.error);
      made.takeKey();
      assertEquals(made.pin, null);
    });
  },
});

// A revoke by the key's name. Plain text that only starts or ends like ours (a suffix, a prefix) is another key's name and
// is never pressed. Where OUR name is a piece of its own in the row (its own element, however a badge or flex sibling is
// drawn beside it, or an invisible character after it), the simple finder (decided 2026-12-18: "our name anywhere in the
// row", first tool pointing at one row wins) takes it as ours: `name-whole`, clear, deleted. Those cases were "never
// pressed" under the old strict whole-name veto, which the decision removed; they are `true` now. A row that is not ours is
// still never pressed: tests/deno/revoke_simple_test.ts and the "another row has one" smoke test.
const NAME_ROWS: Array<[what: string, cell: string, ours: boolean]> = [
  ["our name alone", "ks-test-pin", true],
  [
    "our name, then a badge drawn apart",
    'ks-test-pin<span style="display:inline-block;margin-left:8px">Expires Soon</span>',
    true,
  ],
  ["our name, then a space and a note", "ks-test-pin (wXyZ)", true],
  ["suffix: digits", "ks-test-pin2", false],
  ["suffix: -2", "ks-test-pin-2", false],
  ["suffix: _old", "ks-test-pin_old", false],
  ["suffix: .bak", "ks-test-pin.bak", false],
  ["suffix: a letter outside ASCII", "ks-test-pin\u00e9", false],
  ["suffix: a non-breaking hyphen", "ks-test-pin‑2", false],
  ["prefix: old-", "old-ks-test-pin", false],
  ["prefix: letters", "myks-test-pin", false],
  ["prefix: a letter outside ASCII", "\u00e9ks-test-pin", false],
  ["badge element, inline, no gap", "ks-test-pin<span>Read Only</span>", true],
  ["badge element holding -2", "ks-test-pin<b>-2</b>", true],
  ["badge element before the name", "<span>prod</span>ks-test-pin", true],
  ["inline-block, no gap, words", 'ks-test-pin<span style="display:inline-block">Expires Soon</span>', true],
  ["inline-block, no gap, a digit", 'ks-test-pin<span style="display:inline-block">2</span>', true],
  ["inline-block, a gap, then -2", 'ks-test-pin<span style="display:inline-block;margin-left:8px">-2</span>', true],
  ["flex children, no gap", '<div style="display:flex"><span>ks-test-pin</span><span>-2</span></div>', true],
  ["flex children, no gap, before", '<div style="display:flex"><span>old-</span><span>ks-test-pin</span></div>', true],
  ["zero-width space, then 2", "ks-test-pin​2", false],
  ["zero-width joiner at the end", "ks-test-pin‍", true],
  ["zero-width space in its own element", "ks-test-pin<span>​</span><span>2</span>", true],
  ["a word joiner before", "x⁠ks-test-pin", false],
  ["a longer name, and ours in its note", "ks-test-pin-2 copied from ks-test-pin", true],
];

for (const [what, cell, ours] of NAME_ROWS) {
  pwTest({
    name: `playwright revoke by name, ${what}: ${ours ? "revoked" : "never pressed"}`,
    ignore: !HAVE,
    async fn() {
      const html = `<!doctype html><meta charset=utf-8><title>keys</title><h1>API keys</h1><div id=list></div>
<div id=dlg role=dialog style="display:none"><button id=cf>Delete</button></div>
<script>
 const draw=()=>{list.innerHTML=localStorage.gone?'<p>No API keys yet</p>':'<table><tbody><tr><td>'+${
        JSON.stringify(cell)
      }+'</td><td><button id=del>Delete</button></td></tr></tbody></table>';
  if(!localStorage.gone) del.onclick=()=>{localStorage.pressed='1';dlg.style.display='block'}};
 cf.onclick=()=>{localStorage.gone='1';dlg.style.display='none';draw()};
 draw();
</script>`;
      await withPage("names.test", { "/**": html }, async (page) => {
        const out = await revokeRow(page, (await loadEngineSource())!, {
          url: "https://names.test/keys",
          domains: ["names.test"],
          rowText: "ks-test-pin",
          name: "ks-test-pin",
          rowButton: "Delete",
          confirmButton: "Delete",
        });
        const did = await page.evaluate(() => [localStorage.pressed ?? "", localStorage.gone ?? ""]);
        assertEquals(did, ours ? ["1", "1"] : ["", ""], JSON.stringify(out));
        assertEquals("revoked" in out && out.revoked, ours, JSON.stringify(out));
      });
    },
  });
}
