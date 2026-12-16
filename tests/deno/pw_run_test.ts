// Live: needs Chrome and a playwright-core module (KEYSTAND_PW_CORE=<path to playwright-core/index.mjs>); skipped otherwise.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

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

Deno.test({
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
      { type: "customStep", name: "keystand.gmailCode", parameters: { from: "clerk", since: 15, want: "code" } },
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
      assertEquals(r.status, "minted");
      assertEquals(asked, [{ from: "clerk", since: 15, want: "code" }]);
      assertEquals(r.keyLength, 35);
      assert(!JSON.stringify(r).includes("Zz9Yy8Xx"));
    });
  },
});

Deno.test({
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

Deno.test({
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
import { runRevoke } from "../../src/playwright/revoke.ts";

const REVOKE_HTML = (names: string[]) =>
  `<!doctype html><title>keys</title><table><thead><tr><th>Name</th><th>Key</th><th></th></tr></thead><tbody id=tb></tbody></table>
<div id=menu role=menu style="display:none"><button role=menuitem id=del>Delete</button></div>
<div id=dlg role=dialog style="display:none"><p>Type the key name</p><input type=text id=nm><button id=cf>Delete</button></div>
<script>
 const names=${JSON.stringify(names)}; let cur=null;
 const tb=document.getElementById('tb');
 const draw=()=>{tb.innerHTML=''; names.forEach((n)=>{const tr=document.createElement('tr'); tr.innerHTML='<td>'+n+'</td><td>sk_••••••••'+(n.length*7%90+10)+'x</td><td><button aria-label="Open menu">⋯</button></td>'; tr.querySelector('button').onclick=()=>{cur=n; menu.style.display='block'}; tb.appendChild(tr)})};
 draw();
 del.onclick=()=>{menu.style.display='none'; dlg.style.display='block'};
 cf.onclick=()=>{ if(nm.value===cur){ names.splice(names.indexOf(cur),1); dlg.style.display='none'; draw(); } };
</script>`;

Deno.test({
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

Deno.test({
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
Deno.test({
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
import { loadEngineSource } from "../../src/playwright/rows.ts";

// the masked-key column is `display:none` below a width (Groq's `hidden lg:table-cell`): the row shows only its name
const GROQ_LIKE = (rows: string[][]) =>
  `<!doctype html><title>keys</title><style>.lg{display:none}</style><table><thead><tr><th>Name</th><th class=lg>Key</th><th></th></tr></thead><tbody id=tb></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Revoke API Key</p><button id=cf>Revoke Key</button></div>
<script>
 const rows=${JSON.stringify(rows)}; let cur=null; const tb=document.getElementById('tb');
 const draw=()=>{tb.innerHTML=''; rows.forEach((r)=>{const tr=document.createElement('tr'); tr.innerHTML='<td>'+r[0]+'</td><td class=lg>'+r[1]+'</td><td><button data-testid="delete-button">Revoke API Key</button></td>'; tr.querySelector('button').onclick=()=>{cur=r; dlg.style.display='block'}; tb.appendChild(tr)})};
 draw(); cf.onclick=()=>{rows.splice(rows.indexOf(cur),1); dlg.style.display='none'; draw()};
</script>`;

Deno.test({
  name:
    "playwright revoke (helper job): a hidden masked-key column still pins the row; a different display refuses; the row is proved gone",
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
        // an expected display that is not the row's: nothing clicked
        const no = await revokeRow(page, engine!, { ...base, display: "gsk_...wxyz", expectDisplay: "gsk_...nope" });
        assertEquals("error" in no && no.errorInfo.kind, "revoke-refused");
        assertEquals(await page.evaluate(() => document.querySelectorAll("tbody tr").length), 2);
        // a display no row shows: nothing clicked
        const none = await revokeRow(page, engine!, { ...base, display: "gsk_...zzzz" });
        assertEquals("error" in none && none.errorInfo.kind, "revoke-refused");
        // the right display: revoked, and only our row went
        const ok = await revokeRow(page, engine!, { ...base, display: "gsk_...wxyz", expectDisplay: "gsk_...wxyz" });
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

Deno.test({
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

Deno.test({
  name: "playwright revoke: a native confirm is accepted only when its text is the recipe's, else cancelled",
  ignore: !HAVE,
  async fn() {
    const html = (msg: string) =>
      `<!doctype html><title>Keys</title><table><tbody>
      <tr><td>ks-test-native</td><td><button onclick="if(confirm('${msg}'))this.closest('tr').remove()">Delete</button></td></tr>
      <tr><td>Main</td><td><button>Delete</button></td></tr></tbody></table>`;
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

Deno.test({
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

Deno.test({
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
