// The simple revoke (docs/revoke-simple.md, decided 2026-12-18): the finder's tools on plain data, and the real-site
// cases that 1.0.31 refused, on fake pages in a real Chromium (KEYSTAND_PW_CORE; KEYSTAND_PW_ALL=1). Placeholder names only.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";
import { decide, type Known, norm, type RowEvidence, stillOurs, words } from "../../src/core/rowfind.ts";

const NAME = "keystand-k-demo-w5dt";
const known: Known = { name: NAME };
const ev = (...rows: string[][]): RowEvidence[] => rows.map((pieces, index) => ({ index, pieces }));

Deno.test("finder: a single 'Actions for <name>' row is ours, clearly (deepinfra)", () => {
  const d = decide(ev([`Actions for ${NAME}`, `Actions for ${NAME}`]), known);
  assert(d.action === "pick" && d.clear && d.pick.tools.includes("name-whole"), JSON.stringify(d));
});

Deno.test("finder: our name in its own piece beside a badge or suffix text is ours (steel, cartesia, upstash)", () => {
  const d = decide(ev([NAME + "Read Only", NAME, "Read Only"], ["production", "production"]), known);
  assert(d.action === "pick" && d.pick.index === 0 && d.clear, JSON.stringify(d));
  // glued in one piece only: still our name, found anywhere, though not whole
  const g = decide(ev([NAME + "Read Only"], ["production"]), known);
  assert(g.action === "pick" && g.pick.index === 0 && g.pick.tools.includes("name"), JSON.stringify(g));
});

Deno.test("finder: a name cut off with an ellipsis is ours", () => {
  const d = decide(ev([NAME.slice(0, 14) + "…"], ["production"]), known);
  assert(d.action === "pick" && d.pick.tools.includes("name-cut") && d.clear, JSON.stringify(d));
});

Deno.test("finder: case, zero-width characters and spaces do not matter", () => {
  assertEquals(norm("KEY​STAND  x"), "keystand x");
  const d = decide(ev([NAME.toUpperCase().replace("-", "​-")], ["production"]), known);
  assert(d.action === "pick" && d.pick.index === 0, JSON.stringify(d));
});

Deno.test("finder: two similar rows, ours is the whole name: ours, and the lookalike is not ours after a delete", () => {
  const rows = ev([NAME + "-2", NAME + "-2"], [NAME, NAME]);
  const d = decide(rows, known);
  assert(d.action === "pick" && d.pick.index === 1 && d.clear, JSON.stringify(d));
  assertEquals(stillOurs(ev([NAME + "-2"], ["production"]), known), false);
  assertEquals(stillOurs(rows, known), true);
});

Deno.test("finder: a longer name alone is a partial match: below the bar, so it asks", () => {
  const d = decide(ev([NAME + "-2"], ["production"]), known);
  assert(d.action === "pick" && !d.clear && d.pick.tools.join() === "name", JSON.stringify(d));
});

Deno.test("finder: two identical rows tie, with the candidates", () => {
  const d = decide(ev([NAME], [NAME], ["production"]), known);
  assert(d.action === "tie" && d.candidates.map((c) => c.index).join() === "0,1", JSON.stringify(d));
});

Deno.test("finder: the site's own id decides first; a mask agrees; a lone unrelated row is not ours", () => {
  const k: Known = { name: NAME, siteKeyId: "key_abc123", display: "sk-...wxyz" };
  const d = decide(ev(["production", "id key_abc123"], [NAME, "sk-...wxyz"]), k);
  assert(d.action === "pick" && d.pick.index === 0 && d.pick.by === "id", JSON.stringify(d));
  // the only row left, with no id, name or mask of ours: the user's own key, ours already gone (decided 2026-12-21)
  assertEquals(decide(ev(["production"]), known).action, "none");
  // a ledger row with no name, id or mask at all: the only row is still a low-probability match (asks)
  const lone = decide(ev(["production"]), {});
  assert(lone.action === "pick" && !lone.clear && lone.pick.by === "only-row", JSON.stringify(lone));
  assertEquals(decide(ev(["a-key"], ["b-key"]), known).action, "none");
});

Deno.test("finder: the words kept for a report never carry a key-like token", () => {
  assertEquals(words(`name ${"x1".repeat(20)} ok`), "name [KEY] ok");
});

// ------------------------------------------------------------------------------------------------ browser, fake pages
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

/** rows: [key, cell html, has a delete button]; `dialog`: what the confirm says; `after`: what the list shows once a key
 * was deleted ("list" = the rows left, "broken" = no list ever again) */
const fake = (rows: Array<[string, string, boolean?]>, o: { dialog?: string; empty?: string; broken?: boolean } = {}) =>
  `<!doctype html><title>keys</title><h1>API Keys</h1><div id=box><table><tbody>${
    rows.map(([k, cell, btn]) =>
      `<tr data-k="${k}"><td>${cell}</td><td>${
        btn === false ? "" : '<button class=del aria-label="Delete">Delete</button>'
      }</td></tr>`
    ).join("")
  }</tbody></table></div><p id=none style="display:none">${o.empty ?? "No API keys yet"}</p>
<div id=dlg role=dialog style="display:none"><p>${
    o.dialog ?? "Delete this key?"
  }</p><button id=cf>Delete key</button></div>
<script>
const gone=JSON.parse(localStorage.gone||'[]');
if (${o.broken ? "true" : "false"} && gone.length) { document.body.innerHTML='<p>Something went wrong</p>'; }
document.querySelectorAll('tr[data-k]').forEach(r=>{ if (gone.includes(r.dataset.k)) r.remove(); });
const sync=()=>{ if (!document.querySelector('tr[data-k]') && document.getElementById('none')) { document.getElementById('box').remove(); document.getElementById('none').style.display='block'; } };
sync();
let cur=null;
document.querySelectorAll('tr[data-k] button.del').forEach(b=>b.onclick=()=>{ cur=b.closest('tr').dataset.k; dlg.style.display='block'; });
cf&&(cf.onclick=()=>{ localStorage.pressed=(localStorage.pressed||'')+cur+','; gone.push(cur); localStorage.gone=JSON.stringify(gone); dlg.style.display='none'; document.querySelector('tr[data-k="'+cur+'"]').remove(); sync(); if (${
    o.broken ? "true" : "false"
  }) document.body.innerHTML='<p>Something went wrong</p>'; });
</script>`;

async function run(html: string, extra: Record<string, unknown> = {}) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const page = s.page as any;
    // deno-lint-ignore no-explicit-any
    await page.context().route(
      "https://demo.test/**",
      (r: any) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    const out = await revokeRow(page, (await loadEngineSource())!, {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      name: NAME,
      rowButton: "Delete",
      confirmButton: "Delete key",
      ...extra,
    });
    const pressed: string | null = await page.evaluate(() => localStorage.getItem("pressed")).catch(() => null);
    return { out, pressed };
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

const cases: Array<[string, string, string]> = [
  [
    "deepinfra: one row 'Actions for <name>' is deleted, no question",
    fake([["ours", `Actions for ${NAME}`]]),
    "ours,",
  ],
  [
    "steel/upstash: our name with a badge and suffix text beside it is deleted",
    fake([["theirs", "production"], ["ours", `<span>${NAME}</span><span>Read Only</span> extra words`]]),
    "ours,",
  ],
  [
    "a name cut short with an ellipsis is deleted",
    fake([["theirs", "production"], ["ours", `${NAME.slice(0, 14)}…`]]),
    "ours,",
  ],
  [
    "two similar rows: ours (the whole name) is pressed, the longer name is not",
    fake([["lookalike", `${NAME}-2`], ["ours", NAME]]),
    "ours,",
  ],
];
for (const [name, html, want] of cases) {
  pwTest({
    name: `simple revoke: ${name}`,
    ignore: !HAVE,
    async fn() {
      const { out, pressed } = await run(html);
      assert("revoked" in out && out.revoked, JSON.stringify(out));
      assertEquals(pressed, want);
      assert(out.found?.clear === true && out.found.confirmed === "none", JSON.stringify(out));
      assert(out.found.tools.some((t) => t.startsWith("name")), "the tools used are reported");
    },
  });
}

pwTest({
  name: "simple revoke: two identical rows tie: nothing is pressed, the candidates are listed",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(fake([["a", NAME], ["b", NAME], ["c", "production"]]));
    assert("error" in out && out.errorInfo.kind === "match-tie", JSON.stringify(out));
    assertEquals(out.errorInfo.candidates?.length, 2);
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "simple revoke: an empty list, or a loaded list with no row like ours, is already gone (nothing pressed)",
  ignore: !HAVE,
  async fn() {
    const empty = await run(fake([]));
    assert("alreadyGone" in empty.out && empty.out.alreadyGone === true, JSON.stringify(empty.out));
    const others = await run(fake([["a", "production"], ["b", "staging-key"]]));
    assert("alreadyGone" in others.out && others.out.alreadyGone === true, JSON.stringify(others.out));
    assertEquals([empty.pressed, others.pressed], [null, null]);
  },
});

pwTest({
  name: "simple revoke: a list that never loads again after the confirm is 'could not verify', not a failed delete",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(fake([["theirs", "production"], ["ours", NAME]], { broken: true }));
    assert("unverified" in out && out.unverified === true, JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "simple revoke: a confirm dialog that names a different key stops (the one wrong-key check)",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(
      fake([["theirs", "production"], ["ours", NAME]], { dialog: "Delete production? This cannot be undone." }),
    );
    assert("error" in out && out.errorInfo.kind === "revoke-refused", JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "simple revoke: a low-probability match (the only row, no name) asks once; the one yes deletes it",
  ignore: !HAVE,
  async fn() {
    const html = fake([["x", "something else entirely"]]);
    const ask = await run(html);
    assert("error" in ask.out && ask.out.errorInfo.kind === "confirm-match", JSON.stringify(ask.out));
    assertEquals(ask.pressed, null);
    const yes = await run(html, { sure: true });
    assert("revoked" in yes.out && yes.out.revoked, JSON.stringify(yes.out));
    assertEquals([yes.pressed, yes.out.found?.confirmed], ["x,", "flag"]);
  },
});

pwTest({
  name: "simple revoke: our row has no delete button and another row has one: nothing is pressed",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(fake([["theirs", "production"], ["ours", NAME, false]]));
    assert(!("revoked" in out && out.revoked), JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name:
    "simple revoke: e2b: our generated label holds the site's key prefix (e2b-) and still matches, on unmasked row text",
  ignore: !HAVE,
  async fn() {
    const e2b = "keystand-ks-e2b-p7bf";
    const { out, pressed } = await run(fake([["ours", e2b]]), { name: e2b });
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "simple revoke: rows whose words were masked are never taken for 'already gone'",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(fake([["a", "[KEY-LIKE 20 chars]"], ["b", "production"]]));
    assert(!("alreadyGone" in out), JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "simple revoke: tavily: a heading drawn as a table row is never a candidate; the lone data row is ours",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(fake([["h", "Name Key Created", false], ["ours", NAME]]));
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals([pressed, out.found?.clear], ["ours,", true]);
  },
});

Deno.test("convex: no pin and no evidence in the ledger, the exact generated name alone is what the job carries", async () => {
  const { revokeJobArgs, revokeGate } = await import("../../src/helper/sitekeys.ts");
  const e = {
    id: "abc123def456",
    site: "convex",
    label: "keystand-k-convex-uk3m",
    status: "active",
    origin: "created",
    owner: "yours",
    valueKnown: true,
    labelGenerated: true,
    row: { grade: "NONE" },
  };
  const recipe = {
    domains: ["convex.dev"],
    keysPage: "https://dashboard.convex.dev/t",
    revoke: { rowButton: "Delete" },
  };
  const [args, , prob] = revokeJobArgs(e, recipe, null, true);
  assertEquals([prob, args?.name, args?.simple], [null, "keystand-k-convex-uk3m", true]);
  const g = revokeGate(
    e,
    { driver: "agent", lastUsed: null, breaks: [], yes: true, typed: null, approved: false } as never,
  );
  assert(g.allow, JSON.stringify(g));
  // and the finder takes the name alone
  const d = decide(
    [{ index: 0, pieces: ["keystand-k-convex-uk3m", "Created today"] }, { index: 1, pieces: ["other"] }],
    {
      name: "keystand-k-convex-uk3m",
    },
  );
  assert(d.action === "pick" && d.pick.index === 0 && d.clear, JSON.stringify(d));
});

pwTest({
  name: "simple revoke: the ledger's list address no longer loads the keys: the recipe's keysPage is tried once",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const page = s.page as any;
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/**", (r: any) => {
        const path = new URL(r.request().url()).pathname;
        const body = path === "/project/config"
          ? "<!doctype html><title>x</title><p>Config</p>"
          : fake([["ours", NAME]]);
        return r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
      });
      const out = await revokeRow(page, (await loadEngineSource())!, {
        url: "https://demo.test/project/config",
        fallbackUrl: "https://demo.test/keys",
        domains: ["demo.test"],
        name: NAME,
        rowButton: "Delete",
        confirmButton: "Delete key",
      });
      assert("revoked" in out && out.revoked, JSON.stringify(out));
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

// e2b: the keys list only draws after the sidebar link "API keys" is clicked from the console root; a plain load or reload
// of that address shows no list. `stay`: the row is still there after the delete.
const consoleHtml = (stay: boolean, delayMs = 0) =>
  `<!doctype html><title>console</title><nav><a href=# id=side>API keys</a></nav><div id=main></div>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Delete key</button></div>
<script>
const gone=JSON.parse(localStorage.gone||'[]');
side.onclick=(e)=>{ e.preventDefault(); main.innerHTML='<h1>API Keys</h1><table><tbody>'+
 (gone.length&&!${stay}?'':'<tr><td class=c></td><td><button class=del aria-label="Delete">Delete</button></td></tr>')+
 '<tr><td>production</td><td><button class=del2 aria-label="Delete">Delete</button></td></tr></tbody></table>';
 const c=main.querySelector('.c'); if(c){ setTimeout(()=>{c.textContent='${NAME}';}, ${delayMs}); }
 const b=main.querySelector('.del'); if(b) b.onclick=()=>{ dlg.style.display='block'; };
 const o=main.querySelector('.del2'); if(o) o.onclick=()=>{ localStorage.other='1'; };
};
cf.onclick=()=>{ localStorage.pressed=(localStorage.pressed||'')+'ours,'; gone.push('ours'); localStorage.gone=JSON.stringify(gone); dlg.style.display='none'; const tr=main.querySelector('.c')?.closest('tr'); if(tr&&!${stay}) tr.remove(); };
</script>`;

async function runConsole(html: string) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const page = s.page as any;
    // deno-lint-ignore no-explicit-any
    await page.context().route("https://demo.test/**", (r: any) => {
      return r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    });
    const out = await revokeRow(page, (await loadEngineSource())!, {
      url: "https://demo.test/console",
      domains: ["demo.test"],
      name: NAME,
      rowButton: "Delete",
      confirmButton: "Delete key",
      openVia: "API keys",
    });
    const pressed: string | null = await page.evaluate(() => localStorage.getItem("pressed")).catch(() => null);
    const other: string | null = await page.evaluate(() => localStorage.getItem("other")).catch(() => null);
    return { out, pressed, other };
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "simple revoke: e2b: the keys list is reached by the sidebar link; the proof reload goes there again: revoked",
  ignore: !HAVE,
  async fn() {
    const { out, pressed, other } = await runConsole(consoleHtml(false));
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals([pressed, other], ["ours,", null]);
  },
});

pwTest({
  name: "simple revoke: e2b: the row is still on the list after the delete: a failure, never 'revoked'",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await runConsole(consoleHtml(true));
    assert(!("revoked" in out && out.revoked) && !("unverified" in out && out.unverified), JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "simple revoke: edgee: the live list keeps the row after the confirm, a reload shows it gone: revoked",
  ignore: !HAVE,
  async fn() {
    // the site deletes the key but redraws its list only on a load (1.0.46: 'still on the page after the confirm')
    const html = fake([["theirs", "production"], ["ours", NAME]]).replace(
      "document.querySelector('tr[data-k=\"'+cur+'\"]').remove(); sync();",
      "",
    );
    assert(!html.includes(".remove(); sync(); if"), "the fixture's live removal was taken out");
    const { out, pressed } = await run(html);
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "simple revoke: the live list keeps the row and a reload still shows it: a failure, never 'revoked'",
  ignore: !HAVE,
  async fn() {
    const html = fake([["theirs", "production"], ["ours", NAME]]).replace(
      "document.querySelector('tr[data-k=\"'+cur+'\"]').remove(); sync();",
      "",
    ).replace("if (gone.includes(r.dataset.k)) r.remove();", "");
    const { out, pressed } = await run(html);
    assert(!("revoked" in out && out.revoked) && !("unverified" in out && out.unverified), JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

pwTest({
  name: "simple revoke: linear: the row's words arrive 700 ms after the row: scored on the name, no question",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await runConsole(consoleHtml(false, 700));
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals(pressed, "ours,");
    assert("found" in out && out.found?.clear === true && out.found.tools.includes("name-whole"), JSON.stringify(out));
  },
});

pwTest({
  name:
    "simple revoke: deepinfra: the list draws 3 s late: waited for, then the row is deleted (never 'no row looks like it')",
  ignore: !HAVE,
  async fn() {
    const html = fake([["theirs", "production"], ["ours", NAME]]).replace(
      "</script>",
      "box.style.display='none'; setTimeout(()=>{box.style.display='';},3000);</script>",
    );
    const { out, pressed } = await run(html);
    assert("revoked" in out && out.revoked, JSON.stringify(out));
    assertEquals(pressed, "ours,");
  },
});

for (
  const words of [
    "You have no API key yet",
    "No API keys",
    "You haven't created any API keys",
    "Create your first API key",
  ]
) {
  pwTest({
    name:
      `simple revoke: mistral: after the delete the page is only the empty-state words, no table ("${words}"): revoked`,
    ignore: !HAVE,
    async fn() {
      // the delete takes the whole table with it; a reload shows just the words
      const html = fake([["ours", NAME]]).replace(
        "<script>",
        `<script>if (JSON.parse(localStorage.gone||'[]').length) { document.body.innerHTML='<h1>API Keys</h1><div><p>${
          words.replace("'", "\\'")
        }</p><button>Create new key</button></div>'; }`,
      ).replace(
        "document.querySelectorAll('tr[data-k]').forEach(r=>{ if",
        "document.querySelectorAll('tr[data-k]').forEach(r=>{ if",
      );
      const { out, pressed } = await run(
        html.replace(
          "sync(); });",
          "sync(); document.body.innerHTML='<h1>API Keys</h1><p>" + words.replace("'", "\\'") + "</p>'; });",
        ),
      );
      assert("revoked" in out && out.revoked, JSON.stringify(out));
      assertEquals(pressed, "ours,");
    },
  });
}

// ------------------------------------------------------------------------------------------------ empty lists, real shapes
const E2B_EMPTY = `<!doctype html><title>keys</title><nav><a href="#">Dashboard</a></nav><main><h1>Team API keys</h1>
<table><thead><tr><th>Label</th><th>Key</th><th>ID</th><th>Last used</th><th>Added</th></tr></thead>
<tbody><tr><td colspan=5>No keys added yet</td></tr></tbody></table></main>`;
const E2B_EMPTY_NOWORDS = E2B_EMPTY.replace("No keys added yet", "");
const ELEVEN_EMPTY =
  `<!doctype html><title>keys</title><nav><a href="#">Home</a></nav><main><h1>API Keys</h1><p>An API key lets you connect to the service from your own code.</p><button>Create Key</button></main>`;

pwTest({
  name: "simple revoke: an empty keys table (headings, one 'No keys added yet' cell) is already gone, nothing pressed",
  ignore: !HAVE,
  async fn() {
    for (const html of [E2B_EMPTY, E2B_EMPTY_NOWORDS]) {
      const { out, pressed } = await run(html);
      assert("alreadyGone" in out && out.alreadyGone === true, JSON.stringify(out));
      assertEquals(pressed, null);
    }
  },
});

pwTest({
  name: "simple revoke: no table at all, an intro and a Create button (zero keys) is already gone, nothing pressed",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(ELEVEN_EMPTY);
    assert("alreadyGone" in out && out.alreadyGone === true, JSON.stringify(out));
    assertEquals(pressed, null);
  },
});

pwTest({
  name: "simple revoke: a signed-out page, or a page that never draws a list, is still 'did not load'",
  ignore: !HAVE,
  async fn() {
    const signedOut =
      `<!doctype html><title>x</title><main><h1>Sign in</h1><input type=password><button>Create account</button></main>`;
    const blank = `<!doctype html><title>x</title><main><h1>API Keys</h1></main>`;
    const loading =
      `<!doctype html><title>x</title><main><h1>API Keys</h1><div class="skeleton" style="height:20px">...</div><button>Create Key</button></main>`;
    for (const html of [signedOut, blank, loading]) {
      const { out, pressed } = await run(html);
      assert(!("alreadyGone" in out), JSON.stringify(out));
      assertEquals(pressed, null);
    }
  },
});

pwTest({
  name: "simple revoke: a list that says it failed beside a Create button is not an empty list",
  ignore: !HAVE,
  async fn() {
    const { out, pressed } = await run(
      `<!doctype html><title>x</title><main><h1>API Keys</h1><p>Failed to load keys.</p><button>Create Key</button></main>`,
    );
    assert(!("alreadyGone" in out), JSON.stringify(out));
    assertEquals(pressed, null);
  },
});
