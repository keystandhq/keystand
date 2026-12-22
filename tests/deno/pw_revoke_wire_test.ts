// `keystand revoke` on the Playwright backend, end to end without a site: the helper's /revoke route (ledger, revokeGate,
// revokeJobArgs, the answer's checks, cleanup), the runner's own revoke job (tools/pw_job.ts revokeCommand, which is what
// the keystand-playwright binary runs) and a real Chromium on fake pages. Only the Chrome connection and the process
// boundary are replaced. Skipped without playwright-core (KEYSTAND_PW_CORE). Placeholder keys only.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import { startHelper } from "../../src/helper/server.ts";
import { revokeRoute } from "../../src/helper/phase4.ts";
import { Flow } from "../../src/helper/flow.ts";
import { ledgerFor } from "../../src/core/db.ts";
import { Secret } from "../../src/helper/stores/base.ts";
import { expiredProof } from "../../src/core/expire.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeCommand } from "../../tools/pw_job.ts";
import { recipeMinEngine } from "../../src/core/recipe/features.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
allowTestRoots();
const NAME = "ks-test-ours";

interface Case {
  site: string;
  host: string;
  html: string;
  revoke: Obj;
  siteRecord: Obj;
  /** the check endpoint's answers, in order (the last one repeats) */
  statuses?: number[];
  /** a ledger row with no pinned row (found by similarity): its fields replace the pinned record */
  entry?: Obj;
  /** more of the request body (a person's yes to the row shown) */
  body?: Obj;
}

async function keystandRevoke(c: Case) {
  const home = await Deno.makeTempDir({ prefix: "keystand-pwwire-" });
  fs.allow(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ keychain: false }));
  await Deno.writeTextFile(
    `${kr}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: {
        profile: "Default",
        at: "2026-12-17T00:00:00Z",
        where: "environment",
        runner: { dir: ROOT, deno: Deno.execPath() },
      },
    }),
  );
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/${c.site}.json`));
  recipe.keysPage = `https://${c.host}/keys`;
  recipe.revoke = c.revoke;
  await Deno.writeTextFile(`${kr}/recipes/${c.site}.json`, JSON.stringify(recipe));
  const lg = ledgerFor(kr);
  await lg.edit((es: Obj[]) => {
    es.push({
      v: 2,
      id: "a1b2c3d4e5f6",
      site: c.site,
      label: NAME,
      account: null,
      status: "active",
      origin: "created",
      owner: "yours",
      source: "extension",
      sha256: "0".repeat(64),
      pointers: [],
      ...(c.entry ? { createdAt: new Date().toISOString(), ...c.entry } : {
        siteRecord: { confidence: "certain", ...c.siteRecord },
      }),
    });
  });

  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  // deno-lint-ignore no-explicit-any
  const page = s.page as any;
  await page.context().route(
    `https://${c.host}/**`,
    // deno-lint-ignore no-explicit-any
    (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: c.html }),
  );
  let jobs = 0;
  let checks = 0;
  const statuses = c.statuses ?? [];
  const readKey = Flow.prototype.readKey;
  if (c.statuses) Flow.prototype.readKey = () => Promise.resolve(new Secret("sk_" + "placeholder".repeat(2) + "wxyz"));
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`)),
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
    sleep: () => Promise.resolve(),
    fetchFn: () => {
      const status = statuses[Math.min(checks++, statuses.length - 1)] ?? 500;
      return Promise.resolve(new Response('{"ok":1}', { status, headers: { "Content-Type": "application/json" } }));
    },
    pwSpawn: async (_cmd, _args, o) => {
      jobs++;
      const r = await revokeCommand(
        JSON.parse(o.stdin),
        () => Promise.resolve({ page, close: () => Promise.resolve() }) as never,
      );
      return { out: JSON.stringify(r.out), err: "", code: r.code, timedOut: false };
    },
  });
  try {
    // what `keystand revoke <id> --yes` posts, after the person typed yes at the terminal
    const [code, body] = await revokeRoute(h, {
      id: "a1b2c3d4e5f6",
      yes: true,
      terminal_yes: true,
      ...c.body,
    });
    const stored = (await lg.load()).find((e: Obj) => e.id === "a1b2c3d4e5f6");
    const pressed: string | null = jobs ? await page.evaluate(() => localStorage.getItem("pressed")) : null;
    return { code, body: body as Obj, stored: stored as Obj, pressed, jobs, checks };
  } finally {
    Flow.prototype.readKey = readKey;
    await h.stop();
    (lg as Obj).close?.();
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

// ---- a plain dialog revoke, the row pinned by the site's masked display
const PLAIN = `<!doctype html><title>keys</title><table><tbody>
<tr id=theirs><td>production</td><td>dg_...abcd</td><td><button>Delete</button></td></tr>
<tr id=ours><td>${NAME}</td><td>dg_...wxyz</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Delete key</button></div>
<script>del.onclick=()=>{dlg.style.display='block'}; cf.onclick=()=>{dlg.style.display='none'; localStorage.pressed='ours'; ours.remove()};
theirs.querySelector('button').onclick=()=>{localStorage.pressed='theirs'}; if(localStorage.pressed==='ours') ours.remove();</script>`;
const plain: Case = {
  site: "deepgram",
  host: "console.deepgram.com",
  html: PLAIN,
  revoke: { rowButton: "Delete", confirmButton: "Delete key" },
  siteRecord: { display: "dg_...wxyz", rowBy: "display" },
};

pwTest({
  name: "keystand revoke (playwright): a plain dialog revoke, pinned by the ledger's masked display",
  ignore: !HAVE,
  async fn() {
    const r = await keystandRevoke(plain);
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.pressed, r.jobs, r.stored.status], ["ours", 1, "revoked"]);
  },
});

pwTest({
  name: "keystand revoke (playwright): the ledger's display on no row: our name is in one row, so that row is deleted",
  ignore: !HAVE,
  async fn() {
    // old rule refused (the mask is no row's); loosened 2026-12-18: the name tool finds the row (docs/revoke-simple.md)
    const r = await keystandRevoke({ ...plain, siteRecord: { display: "dg_...zzzz", rowBy: "display" } });
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.pressed, r.stored.status], ["ours", "revoked"]);
  },
});

pwTest({
  name:
    "keystand revoke (playwright): a site key id whose row shows another masked key than the ledger's: the id and the name agree, so it is deleted",
  ignore: !HAVE,
  async fn() {
    const html = PLAIN.replace("<tr id=ours>", '<tr id=ours data-key-id="key_fake01xyz">');
    const no = await keystandRevoke({
      ...plain,
      html,
      siteRecord: { siteKeyId: "key_fake01xyz", display: "dg_...nope", rowBy: "siteKeyId" },
    });
    // old rule: the mask is another key's, capped, asked a person. Now the id and our name point at the row: deleted
    assertEquals(no.body.status, "ok", JSON.stringify(no.body));
    assertEquals([no.pressed, no.stored.status], ["ours", "revoked"]);
    const yes = await keystandRevoke({
      ...plain,
      html,
      siteRecord: { siteKeyId: "key_fake01xyz", display: "dg_...wxyz", rowBy: "siteKeyId" },
    });
    assertEquals(yes.body.status, "ok", JSON.stringify(yes.body));
    assertEquals([yes.pressed, yes.stored.status], ["ours", "revoked"]);
  },
});

pwTest({
  name: "keystand revoke (playwright): a Delete that was on the page before the row's menu opened is not the menu item",
  ignore: !HAVE,
  async fn() {
    const html = `<!doctype html><title>keys</title><button id=page>Remove key</button><table><tbody>
<tr id=theirs><td>production</td><td>dg_...abcd</td><td><button>More</button></td></tr>
<tr id=ours><td>${NAME}</td><td>dg_...wxyz</td><td><button>More</button></td></tr></tbody></table>
<script>document.getElementById('page').onclick=()=>{localStorage.pressed='page'};</script>`;
    const r = await keystandRevoke({ ...plain, html, revoke: { rowButton: "More", menuItem: "Remove key" } });
    assert(r.body.status !== "ok", JSON.stringify(r.body));
    assertEquals([r.pressed, r.stored.status], [null, "active"]);
  },
});

// ---- the dialog's masked key, written another way than the row's (Hyperbolic)
const withDialog = (said: string, one = false) => {
  let h = PLAIN.replace("<p>Delete this key?</p>", `<p>Delete this key? ${said}</p>`);
  if (one) {
    h = h.replace("theirs.querySelector('button').onclick", "(0||{}).x").replace(/<tr id=theirs>.*?<\/tr>\n/s, "");
  }
  return h;
};
const maskCases: [string, string, boolean, boolean][] = [
  ["one row, the dialog's mask is written another way: deleted", "dg_••••••wxyz", true, true],
  ["two rows, the dialog shows the other row's mask: refused", "dg_...abcd", false, false],
  ["two rows, the dialog shows our mask another way: deleted", "dg_••••••wxyz", false, true],
  ["two rows, the dialog shows no mask: deleted", "", false, true],
];
for (const [what, said, one, deleted] of maskCases) {
  pwTest({
    name: `keystand revoke (playwright): ${what}`,
    ignore: !HAVE,
    async fn() {
      const r = await keystandRevoke({ ...plain, html: withDialog(said, one) });
      if (deleted && one) {
        // the confirm was pressed; the proof reload of a now-empty list is the empty-list rule's, not this test's
        assertEquals(r.pressed, "ours", JSON.stringify(r.body));
        assert(r.body.errorInfo?.kind !== "revoke-refused", JSON.stringify(r.body));
      } else if (deleted) {
        assertEquals(r.body.status, "ok", JSON.stringify(r.body));
        assertEquals([r.pressed, r.stored.status], ["ours", "revoked"]);
      } else {
        assert(r.body.status !== "ok", JSON.stringify(r.body));
        assertEquals([r.pressed, r.stored.status], [null, "active"]);
      }
    },
  });
}

// ---- Deepgram's confirm: a fixed box with no dialog role, the row found by its text
const SENTENCE = "Delete this API key? This will remove access for all apps and integrations that use this key.";
const OVERLAY = (sentence: string) =>
  `<!doctype html><title>keys</title><table><tbody>
<tr id=theirs><td>production</td><td><button>Delete API key</button></td></tr>
<tr id=ours><td>${NAME}</td><td><button id=del>Delete API key</button></td></tr></tbody></table>
<div id=out></div>
<script>del.onclick=()=>{out.innerHTML='<div style="position:fixed;top:20%;left:20%;background:#fff"><p>${sentence}</p><button id=cf>Delete key</button></div>';
cf.onclick=()=>{localStorage.pressed='ours'; out.innerHTML=''; ours.remove()}}; if(localStorage.pressed==='ours') ours.remove();</script>`;
const overlay: Case = {
  site: "deepgram",
  host: "console.deepgram.com",
  html: OVERLAY(SENTENCE),
  revoke: { rowText: "{label}", rowButton: "Delete API key", confirmButton: "Delete key", overlayConfirm: SENTENCE },
  siteRecord: { rowBy: "rowText", rowMatch: NAME },
};

pwTest({
  name: "keystand revoke (playwright): Deepgram's overlay confirm",
  ignore: !HAVE,
  async fn() {
    const r = await keystandRevoke(overlay);
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.pressed, r.stored.status], ["ours", "revoked"]);
  },
});

pwTest({
  name: "keystand revoke (playwright): an overlay that says something else is not confirmed",
  ignore: !HAVE,
  async fn() {
    const r = await keystandRevoke({ ...overlay, html: OVERLAY("Delete this project?") });
    assertEquals(r.body.errorInfo?.kind, "revoke-refused", JSON.stringify(r.body));
    assertEquals([r.pressed, r.stored.status], [null, "active"]);
  },
});

// ---- a site that keeps the row and marks it
const KEEPS = (after: string) =>
  `<!doctype html><title>keys</title><table><tbody>
<tr><td>production</td><td>dg_...abcd</td><td>Active</td><td><button>Delete</button></td></tr>
<tr id=ours><td>${NAME}</td><td>dg_...wxyz</td><td id=os>Active</td><td><button id=del>Delete</button></td></tr></tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Delete key</button></div>
<script>const end=()=>{${after}}; del.onclick=()=>{dlg.style.display='block'};
cf.onclick=()=>{dlg.style.display='none'; localStorage.pressed='ours'; end()}; if(localStorage.pressed) end();</script>`;
const keeps = (after: string): Case => ({
  ...plain,
  html: KEEPS(after),
  revoke: { rowButton: "Delete", confirmButton: "Delete key", goneStatus: "Revoked" },
});

for (
  const [what, after, ok] of [
    ["our row says Revoked", "os.textContent='Revoked'; del.remove()", true],
    ["our row still says Active", "", false],
    ["our row is missing, never seen ended", "ours.remove()", false],
  ] as const
) {
  pwTest({
    name: `keystand revoke (playwright): goneStatus, ${what}: ${ok ? "revoked" : "not revoked"}`,
    ignore: !HAVE,
    async fn() {
      const r = await keystandRevoke(keeps(after));
      assertEquals(r.body.status === "ok", ok, JSON.stringify(r.body));
      assertEquals([r.pressed, r.stored.status], ["ours", ok ? "revoked" : "active"]);
    },
  });
}

// ---- a site with no delete, only an expiry: the helper proves it with the key
const EXPIRE = `<!doctype html><title>keys</title><table><tbody>
<tr><td>${NAME}</td><td>sk_...wxyz</td><td><button id=ed aria-label="Edit expiration">e</button></td></tr>
<tr><td>production</td><td>sk_...abcd</td><td><button aria-label="Edit expiration">e</button></td></tr></tbody></table>
<div id=host></div>
<script>ed.onclick = () => {
  host.innerHTML = '<div role=alertdialog><p>Set the expiration for <b>${NAME}</b>.</p><button role=combobox type=button id=cb>in 1 hour</button><button type=button id=go>Set expiration</button></div><div id=opts></div>';
  cb.onclick = () => {
    opts.innerHTML = '<div role=listbox><div role=option id=now>Immediately</div></div>';
    now.onclick = () => { cb.textContent = 'Immediately'; opts.innerHTML = ''; };
  };
  go.onclick = () => { if (cb.textContent === 'Immediately') { localStorage.pressed = 'ours'; host.innerHTML = ''; } };
};</script>`;
const expire = (statuses: number[]): Case => ({
  site: "workos",
  host: "dashboard.workos.com",
  html: EXPIRE,
  revoke: { rowButton: "Edit expiration", confirmButton: "Set expiration", expire: { option: "Immediately" } },
  siteRecord: { display: "sk_...wxyz", rowBy: "display" },
  statuses,
});

for (
  const [what, statuses, pressed, ok] of [
    ["the key answers 401 twice", [200, 401, 401], "ours", true],
    ["the key answers 403", [200, 403], "ours", false],
    ["the key keeps working", [200], "ours", false],
    ["the key did not work before", [403], null, false],
  ] as const
) {
  pwTest({
    name: `keystand revoke (playwright): expiry, ${what}: ${ok ? "revoked" : "not revoked"}`,
    ignore: !HAVE,
    async fn() {
      const r = await keystandRevoke(expire([...statuses]));
      assertEquals(r.body.status === "ok", ok, JSON.stringify(r.body));
      assertEquals([r.pressed, r.stored.status], [pressed, ok ? "revoked" : "active"]);
    },
  });
}

Deno.test("an expiry's proof is two 401s in a row: not a 403, not one 401", async () => {
  const run = (answers: Array<number | null>) => {
    let i = 0;
    return expiredProof(() => Promise.resolve(answers[Math.min(i++, answers.length - 1)]), () => Promise.resolve());
  };
  assert(await run([200, 401, 401]));
  assert(!await run([403]));
  assert(!await run([401, 200]));
  assert(!await run([401, 403, 401, 403, 401, 403, 401, 403, 401, 403, 401, 403, 401, 403]));
  assert(!await run([null]));
});

Deno.test("engine 14: the new revoke proofs are gated and linted; what the extension does not run is refused before a tab opens", async () => {
  const base = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/workos.json`));
  const of = (revoke: Obj) => ({ ...base, revoke });
  const ex = { rowButton: "Edit expiration", confirmButton: "Set expiration", expire: { option: "Immediately" } };
  for (
    const rv of [
      ex,
      { rowButton: "Delete", goneStatus: "Revoked" },
      { rowButton: "Delete", confirmButton: "Delete key", inlineConfirm: true },
      { rowButton: "Delete API key", confirmButton: "Delete key", overlayConfirm: SENTENCE },
    ]
  ) assertEquals(recipeMinEngine(of(rv)), 14, JSON.stringify(rv));
  const errs = (r: Obj) => JSON.stringify(lintV1(r, "workos")).includes("revoke.expire");
  assert(!errs(of(ex)));
  assert(!JSON.stringify(lintV1(of(ex), "workos")).includes("unknown field 'expire'"));
  assert(errs(of({ ...ex, expire: { option: "" } })));
  assert(errs(of({ ...ex, menuItem: "Delete" })));
  assert(errs({ ...of(ex), check: null }));
  const js = await Deno.readTextFile(`${ROOT}/extension/background.js`);
  // expire, goneStatus, inlineConfirm and overlayConfirm run in the extension since its engine 17/18, rowOpen + after and
  // panel and method auto since 19, emailConfirm since 21 (docs/extension-parity.md, tests/revoke_ext_parity.test.js); a
  // malformed emailConfirm (or one beside an expiry) is refused before a tab, as the Playwright runner refuses it
  const gate = js.indexOf("the recipe's revoke.emailConfirm is not well formed; nothing was pressed");
  assert(
    gate > 0 && gate < js.indexOf("t = await chrome.tabs.create({ url: a.url"),
    "refused before the revoke takes a tab",
  );
});

// ---- the similarity rule (docs/invariants.md "Revoke", 2026-12-18): a made key with no pinned row
const SIM_PAGE = (rows: string) =>
  `<!doctype html><title>keys</title><table><tbody><tr id=theirs><td>production</td><td>Created 2020-01-01</td><td><button class=del>Delete</button></td></tr>${rows}</tbody></table>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Delete key</button></div>
<script>let cur=null; for (const b of document.querySelectorAll('button.del')) b.onclick=()=>{cur=b.closest('tr'); dlg.style.display='block'};
cf.onclick=()=>{dlg.style.display='none'; localStorage.pressed=cur.id; cur.remove()};
if(localStorage.pressed){const g=document.getElementById(localStorage.pressed); if(g) g.remove()};</script>`;
const simRow = (id: string, name: string, extra = "Created just now") =>
  `<tr id=${id}><td>${name}</td><td>${extra}</td><td><button class=del>Delete</button></td></tr>`;
const unpinned = { label: NAME, labelGenerated: true, rehearsal: { found: true } };
const simCase = (rows: string, body?: Obj): Case => ({
  ...plain,
  html: SIM_PAGE(rows),
  entry: unpinned,
  body,
});

pwTest({
  name:
    "keystand revoke (playwright, simple): our exact name beside a lookalike is deleted with no question, the lookalike never",
  ignore: !HAVE,
  async fn() {
    const r = await keystandRevoke(simCase(simRow("look", NAME + ".bak") + simRow("ours", NAME)));
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.pressed, r.stored.status], ["ours", "revoked"]);
    assertEquals([r.body.confirmed, typeof r.body.score], ["none", "number"]);
    assert(/matched by .*name-whole/.test(String(r.body.matchedBy)), String(r.body.matchedBy));
    assert(r.stored.history?.some((x: Obj) => /matched by/.test(String(x.detail ?? ""))), "history marker");
  },
});

pwTest({
  name:
    "keystand revoke (playwright, simple): a lookalike alone is a low-probability match: it asks once; --yes does not answer it; --sure or a person's yes does",
  ignore: !HAVE,
  async fn() {
    const rows = simRow("look", NAME + ".bak", "Created just now never");
    const ask = await keystandRevoke(simCase(rows));
    assertEquals(ask.body.status, "needs_human", JSON.stringify(ask.body));
    assertEquals(ask.body.reason, "confirm_match");
    assertEquals([ask.pressed, ask.stored.status], [null, "active"]);
    assert(/--sure/.test(JSON.stringify(ask.body.human ?? {})), "names the command that answers it");
    const flag = await keystandRevoke(simCase(rows, { sure: true }));
    assertEquals(flag.body.status, "ok", JSON.stringify(flag.body));
    assertEquals([flag.pressed, flag.stored.status, flag.body.confirmed], ["look", "revoked", "flag"]);
    const person = await keystandRevoke(simCase(rows, { sure: true, sure_by: "person" }));
    assertEquals([person.pressed, person.body.confirmed], ["look", "person"]);
  },
});

pwTest({
  name:
    "keystand revoke (playwright, simple): two rows with our name are a tie, none is pressed, the candidates are listed",
  ignore: !HAVE,
  async fn() {
    const r = await keystandRevoke(simCase(simRow("a", NAME) + simRow("b", NAME)));
    assertEquals(r.body.reason, "match_tie", JSON.stringify(r.body));
    assertEquals([r.pressed, r.stored.status, r.body.candidates?.length], [null, "active", 2]);
    assert(/keystand match a1b2c3d4e5f6 --pick/.test(JSON.stringify(r.body.human ?? {})));
  },
});

pwTest({
  name:
    "keystand revoke (playwright, simple): a loaded list with no row like our key means already gone: recorded revoked, nothing pressed",
  ignore: !HAVE,
  async fn() {
    const r = await keystandRevoke(simCase(simRow("x", "staging", "Created 2020-01-01")));
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.body.alreadyGone, r.pressed, r.stored.status], [true, null, "revoked"]);
    assert(
      r.stored.history?.some((x: Obj) => /assumed already deleted/.test(String(x.detail ?? ""))),
      "history note",
    );
  },
});
