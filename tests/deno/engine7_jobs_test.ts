// Engine 7 on the keystand helper (8798): the jobs it queues for the extension carry exactly what the Python helper's
// did. Against the Python build's answers, frozen when it was removed (tests/fixtures/golden/engine7_jobs.json):
// revoke_job_args (row identity, the engine's pre-click checks name/expectDisplay/expectRowText, the typed
// confirmValue), site_record and site_id (structural and shared ids are never a site key ID), key_regex_for + the
// finish-by-hand context of the get job, recipe_min_engine, key_hint with a prefixless recipe. The answers for repo
// recipes are kept as hashes keyed by a hash of their inputs: a recipe (or catalog entry) edited since the freeze is
// not compared (its shape is still covered by the spelled-out cases). Then the real routes (revokeOnSite, getRoute)
// with the dispatch captured: the queued args equal revokeJobArgs / the get-job context. Placeholder keys only;
// nothing talks to a browser, 8798 or ~/.keyrack.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { asPython } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { canonical, sha256Hex } from "../../src/core/pyjson.ts";
import { fakeTest } from "./_fakes.ts";
import { apiIdentityRevoke, jobMinEngine, revokeJobArgs, siteRecord } from "../../src/helper/sitekeys.ts";
import { keyHint } from "../../src/helper/flow.ts";
import { siteId } from "../../src/core/rows.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { ENGINE, userRecipeProblem } from "../../src/core/resolve.ts";
import { EXT_GET_PARITY_ENGINE, extGetNeed } from "../../src/core/recipe/features.ts";
import { flowFor, getRoute, keyRegexFor, recipePrefixRaw, revokeOnSite } from "../../src/helper/phase4.ts";
import { startHelper } from "../../src/helper/server.ts";

allowTestRoots();
type Obj = Record<string, any>;

const SITES: string[] = [];
for await (const e of Deno.readDir(`${ROOT}/recipes`)) {
  if (e.isFile && e.name.endsWith(".json")) SITES.push(e.name.slice(0, -5));
}
SITES.sort();
const RECIPES: Record<string, Obj> = {};
for (const s of SITES) RECIPES[s] = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/${s}.json`));
const ENGINE7 = SITES.filter((s) => jobMinEngine(RECIPES[s]) >= 7);
const WITH_REVOKE = SITES.filter((s) => RECIPES[s].revoke && RECIPES[s].keysPage);

const FROZEN = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/golden/engine7_jobs.json`));
/** One spelling (as assertEquals compares), then canonical JSON. */
function fold(x: unknown): unknown {
  if (typeof x === "string") return asPython(x);
  if (Array.isArray(x)) return x.map(fold);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [asPython(k), fold(v)]));
  return x === undefined ? null : x;
}
const digest = async (x: unknown) => (await sha256Hex(canonical(fold(x)))).slice(0, 16);

/** Each group's answer against the frozen Python answer for the same input; the number of groups compared. */
async function frozenGroups(table: string, groups: { what: string; input: unknown; ts: unknown }[]): Promise<number> {
  let n = 0;
  for (const g of groups) {
    const want = FROZEN[table][await digest(g.input)];
    if (want === undefined) continue; // an input edited since the freeze
    assertEquals(await digest(g.ts), want, `${table}: ${g.what} differs from the Python build's answer`);
    n++;
  }
  return n;
}

/** Ledger entries that exercise every branch of revoke_identity / revoke_job_args. */
function entries(site: string): Obj[] {
  const base = { id: "a1b2c3d4e5f6", site, status: "active", account: null };
  return [
    {
      ...base,
      label: "keyrack-t-1",
      siteRecord: { siteKeyId: "key_fake01xyz", display: "ab...yz", confidence: "certain", rowBy: "siteKeyId" },
    },
    // a component name pinned before the safety fix: never a site key ID; falls through to the display
    {
      ...base,
      label: "keyrack-t-2",
      siteRecord: { siteKeyId: "ApiKeyName", display: "abcd...wxyz", confidence: "certain", rowBy: "display" },
    },
    {
      ...base,
      label: "keyrack-t-3",
      siteRecord: { siteKeyId: "KeyPreview.tsx", display: null, confidence: "strong", rowBy: null },
    },
    { ...base, label: "keyrack-t-4", siteRecord: { display: "abcd...wxyz", confidence: "strong", rowBy: "display" } },
    {
      ...base,
      label: "keyrack-t-5",
      siteRecord: { display: null, confidence: "certain", rowBy: "rowText", rowMatch: "keyrack-t-5(xyz)" },
    },
    // renamed in the ledger: the site still shows the old name (siteLabel); {siteLabel} types that one
    {
      ...base,
      label: "renamed-locally",
      siteLabel: "keyrack-t-6",
      siteRecord: { siteKeyId: "key_fake06xyz", display: "cd...wx", confidence: "certain", rowBy: "siteKeyId" },
    },
    // no name at all: a typed {label}/{siteLabel} confirm is refused, a literal word still works
    {
      ...base,
      label: null,
      siteRecord: { siteKeyId: "key_fake07xyz", display: null, confidence: "certain", rowBy: "siteKeyId" },
    },
    { ...base, label: "keyrack-t-8", siteRecord: { siteKeyId: "key_fake08xyz", confidence: "weak" } },
    {
      ...base,
      label: "keyrack-t-9",
      siteRecord: { display: "abcd...wxyz", confidence: "certain", rowBy: "display" },
      origin: "created",
    },
  ];
}

/** The engine-7 revoke variants of a recipe that may not have them: every confirmType shape. */
function confirmVariants(r: Obj): Obj[] {
  const out: Obj[] = [];
  for (const ct of ["{label}", "{siteLabel}", "DELETE", "bad word!", 7]) {
    const v = structuredClone(r);
    v.revoke = { rowButton: "Delete", confirmButton: "Delete", ...(v.revoke ?? {}), confirmType: ct };
    out.push(v);
  }
  return out;
}

Deno.test("engine 8: resolve.ts serves engine-20 recipes (ENGINE 20, as in extension/background.js)", async () => {
  assertEquals(ENGINE, 20);
  const js = await Deno.readTextFile(`${ROOT}/extension/background.js`);
  assert(/^const ENGINE = 20\b/m.test(js), "background.js ENGINE");
  assert(ENGINE7.length >= 8, `engine-7 recipes in the repo: ${ENGINE7}`);
});

Deno.test("engine 7: minEngine of every repo recipe == Python recipe_min_engine (frozen); v2 copies need max(6, that)", async () => {
  const n = await frozenGroups(
    "minEngine",
    SITES.map((s) => ({ what: s, input: RECIPES[s], ts: jobMinEngine(RECIPES[s]) })),
  );
  assert(n > 0, "no repo recipe left unchanged since the freeze");
  for (const s of SITES) {
    const want = Math.max(6, jobMinEngine(RECIPES[s]));
    assertEquals(jobMinEngine(v1ToV2(structuredClone(RECIPES[s]))), want, s);
    // the generated recipes/v2 copies agree with their v1 source
    const v2 = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/${s}.json`));
    assertEquals(jobMinEngine(v2), want, `recipes/v2/${s}.json`);
  }
});

Deno.test("engine 7: revoke job args == Python revoke_job_args (frozen) for every repo recipe x every row identity", async () => {
  const groups: { what: string; input: unknown; ts: unknown }[] = [];
  const group = (what: string, cases: Obj[]) =>
    groups.push({
      what,
      input: cases,
      // the similarity rule's facts (2026-12-18) are new; the frozen Python args never had them
      ts: cases.map((c) => {
        const r = revokeJobArgs(c.entry, c.recipe, c.key);
        if (r[0]) delete r[0].similar;
        return r;
      }),
    });
  // an api-identity recipe (polar) has no job any more (2026-12-18: nothing to press); the frozen Python answer was a job
  for (const s of WITH_REVOKE.filter((x) => !apiIdentityRevoke(RECIPES[x]))) {
    [RECIPES[s], ...confirmVariants(RECIPES[s])].forEach((r, v) =>
      group(`${s} variant ${v}`, entries(s).map((e) => ({ entry: e, recipe: r, key: null })))
    );
  }
  // with a key: the recorded display / row text must still fit it
  const KEY = "re_" + "fake0".repeat(6) + "wxyz";
  const rs = structuredClone(RECIPES.resend);
  rs.revoke.rowText = "{label}({last3})";
  group("resend rowText with a key", entries("resend").map((e) => ({ entry: e, recipe: rs, key: KEY })));
  group("resend display with a key", [{
    entry: { ...entries("resend")[3], siteRecord: { display: "re_f...wxyz", confidence: "strong", rowBy: "display" } },
    recipe: RECIPES.resend,
    key: KEY,
  }]);
  const n = await frozenGroups("revokeArgs", groups);
  assert(n > 0, "no repo recipe left unchanged since the freeze");
  // the safety-relevant shapes, spelled out
  const asm = revokeJobArgs(entries("assemblyai")[3], RECIPES.assemblyai);
  assertEquals(asm[0]!.confirmValue, "keyrack-t-4", "assemblyai types the key's name ({siteLabel})");
  assert(!("confirmType" in asm[0]!) && !("rowText" in asm[0]!), "templates stay in the helper");
  assertEquals(asm[0]!.display, "abcd...wxyz");
  assertEquals(asm[1], 9);
  const renamed = revokeJobArgs(entries("resend")[5], RECIPES.resend);
  assertEquals(renamed[0]!.confirmValue, "keyrack-t-6", "{siteLabel}: the name the site shows, not the local rename");
  assertEquals(renamed[0]!.name, "keyrack-t-6");
  const rs2 = structuredClone(RECIPES.resend);
  rs2.revoke = { ...rs2.revoke, confirmButton: rs2.revoke.confirmButton ?? "Delete", confirmType: "{label}" };
  assertEquals(revokeJobArgs(entries("resend")[5], rs2)[0]!.confirmValue, "keyrack-t-6", "{label} = the site's name");
  assertEquals(renamed[0]!.expectDisplay, "cd...wx", "a site key ID still checks the display before the click");
  const structural = revokeJobArgs(entries("webshare")[1], RECIPES.webshare);
  assertEquals(structural[0]!.siteKeyId, undefined, "ApiKeyName is never a site key ID");
  assertEquals(structural[0]!.display, "abcd...wxyz");
  const noName = revokeJobArgs(entries("assemblyai")[6], RECIPES.assemblyai);
  assertEquals(noName[0], null);
  assert(/typed \(\{siteLabel\}\)/.test(noName[2]!), noName[2]!);
  assertEquals(revokeJobArgs(entries("webshare")[2], RECIPES.webshare)[0], null, "a structural id alone: no row");
});

Deno.test("engine 7: v2 recipes give the same revoke job (engine >= 6)", async () => {
  for (const s of WITH_REVOKE) {
    const v2 = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/${s}.json`));
    for (const e of entries(s)) {
      const [a1, n1, p1] = revokeJobArgs(e, RECIPES[s]);
      const [a2, n2, p2] = revokeJobArgs(e, v2);
      assertEquals([a2, p2], [a1, p1], `${s} v2`);
      if (n1 !== null) assertEquals(n2, Math.max(6, n1));
    }
  }
});

Deno.test("engine 7: site_record / site_id agree with Python, frozen (structural and shared ids are never a key's id)", () => {
  const KEY = "sk-" + "fake0".repeat(8) + "wxyz";
  const rowsShared = [
    { display: "sk-...wxyz", text: "ours", ids: ["data-component=ApiKeyName", "data-row=keyfake01"] },
    { display: "sk-...abcd", text: "other", ids: ["data-component=ApiKeyName", "data-row=keyfake01"] },
  ];
  const rowsOwn = [
    { display: "sk-...wxyz", text: "ours", ids: ["data-row=keyfake01"] },
    { display: "sk-...abcd", text: "other", ids: ["data-row=keyfake02"] },
  ];
  const webshare = [{ display: null, text: "keyrack-ws 2026-12-06", ids: ["reactKey=1234567"] }];
  const cases: Obj[] = [
    { row: rowsShared[0], by: "diff-at-creation", conf: "certain", rows: rowsShared, key: KEY },
    { row: rowsShared[0], by: "diff-at-creation", conf: "certain", rows: null, key: KEY },
    { row: rowsOwn[0], by: "diff-at-creation", conf: "certain", rows: rowsOwn, key: KEY },
    { row: webshare[0], by: "diff-at-creation", conf: "certain", rows: null, key: KEY },
    {
      row: { display: null, text: "a(xyz)", ids: ["data-test=TableRow"] },
      by: "x",
      conf: "strong",
      rows: null,
      rowMatch: "a(xyz)",
    },
    {
      row: { display: "sk-...wxyz", text: "t", ids: ["data-source-file=KeyRow.tsx"] },
      by: "x",
      conf: "strong",
      rows: rowsOwn,
      key: KEY,
    },
  ];
  const py: Obj[] = FROZEN.siteRecord;
  const ts = cases.map((c) => {
    const r = siteRecord(c.row, c.by, c.conf, { rows: c.rows, key: c.key ?? null, rowMatch: c.rowMatch ?? null });
    delete r.checkedAt;
    return r;
  });
  assertEquals(ts, py);
  assertEquals(ts[0].siteKeyId, null, "the same id on every row describes the markup");
  assertEquals(ts[0].rowBy, "display");
  assertEquals(ts[3].siteKeyId, "1234567", "Webshare: a React row key of digits is the database id");
  const idCases = [
    ["data-component=ApiKeyName"],
    ["data-source-file=KeyRow.tsx"],
    ["id=TableRow"],
    ["data-test-id=row-123456"],
    ["data-cy=keyrowfake"],
    ["data-qa=keyrowfake"],
    ["data-e2e-row=keyrowfake"],
    ["data-element=keyrowfake"],
    ["data-sentry-component=Row"],
    ["data-part=keyrowfake"],
    ["data-scope=keyrowfake"],
    ["data-mytooltip-id=fake123"],
    ["data-id=key_fake01"],
    ["id=row.tsx"],
    ["id=Row7abcdef"],
    ["reactKey=[x]:9876543"],
    ["data-row=123456"],
  ].map((ids) => ({ fn: "site_id", args: [{ ids }] }));
  const pyIds: unknown[] = FROZEN.siteId;
  assertEquals(idCases.map((c) => siteId(c.args[0] as any)), pyIds);
});

/** What the get job carries for a recipe: key regex (from the catalog only), finish-by-hand url/prefix, minEngine. */
async function getJobContext(h: any, site: string, recipe: Obj): Promise<Obj> {
  const hasCatalog = await Deno.stat(`${ROOT}/patterns/${site}.json`).then(() => true, () => false);
  return {
    keyRegex: hasCatalog ? await keyRegexFor(h, site, recipe) : null, // no catalog: TS may use the brief
    prefix: recipePrefixRaw(recipe),
    url: recipe.keysPage || recipe.startUrl || null,
    minEngine: jobMinEngine(recipe),
  };
}
const catalogOf = (site: string) => Deno.readTextFile(`${ROOT}/patterns/${site}.json`).catch(() => null);

Deno.test("engine 7: the get job's key regex and finish-by-hand context == Python, frozen (key_regex_for, recipe_prefix)", async () => {
  const fakeH: any = { o: { repo: ROOT, home: "/nonexistent-keyrack-home" } };
  const cases = SITES.map((s) => ({ site: s, recipe: RECIPES[s] }));
  // a recipe whose prefix disagrees with the catalog: no regex (the readKey prefix wins)
  cases.push({
    site: "openai",
    recipe: { ...structuredClone(RECIPES.openai), steps: [{ action: "readKey", prefix: "zz-" }] },
  });
  const groups = [];
  for (const { site, recipe } of cases) {
    groups.push({
      what: site,
      input: { site, recipe, catalog: await catalogOf(site) },
      ts: await getJobContext(fakeH, site, recipe),
    });
  }
  assert((await frozenGroups("getJob", groups)) > 0, "no repo recipe left unchanged since the freeze");
  assertEquals(recipePrefixRaw(RECIPES.deepgram), null, "deepgram is prefixless (readKey.prefix: null)");
  assertEquals(
    [keyHint("a".repeat(30) + "wxyz", null), keyHint("re_" + "b".repeat(30), "re_")],
    FROZEN.keyHint,
  );
});

// ---------------------------------------------------------------- the real routes, dispatch captured
async function capturingHelper(home: string, reply: (cmd: string, args: Obj) => Obj) {
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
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
  });
  const sent: { cmd: string; args: Obj; o: Obj }[] = [];
  const PROFILE = "tester@example.com";
  (h as any).route = () => Promise.resolve({ target: PROFILE, error: null });
  h.engines.set(PROFILE, ENGINE);
  h.workers.set(PROFILE, Date.now());
  (h as any).dispatch = (cmd: string, args: Obj, o: Obj = {}) => {
    sent.push({ cmd, args: structuredClone(args), o });
    // a new key's approval (mint_approval popup): Approve, unless the test answers it itself
    if (cmd === "approve" && !reply(cmd, args)?.data) return Promise.resolve({ data: { approved: true } });
    return Promise.resolve(reply(cmd, args));
  };
  return { h, kr, sent, PROFILE };
}

fakeTest("engine 7: revokeOnSite queues revokeJobArgs' job (+ recipeMeta) for every engine-7 recipe", async (f) => {
  const { h, kr, sent } = await capturingHelper(
    f.home,
    (_c, a) => ({ data: { revoked: false, display: a.display ?? a.expectDisplay ?? null, rowText: a.rowText } }),
  );
  try {
    const fl = await flowFor(kr);
    try {
      const cases: Obj[] = [];
      for (const s of ENGINE7.filter((x) => WITH_REVOKE.includes(x))) {
        for (const e of entries(s)) cases.push({ entry: e, recipe: RECIPES[s], key: null });
      }
      // revokeJobArgs is checked against the Python build's answers above
      // (the helper hands the extension the simple job: the finder gets the facts, docs/revoke-simple.md)
      const want = cases.map((c) => revokeJobArgs(c.entry, c.recipe, c.key, true));
      for (let i = 0; i < cases.length; i++) {
        sent.length = 0;
        const [, body] = await revokeOnSite(h, fl, cases[i].entry, null);
        const [args, need, prob] = want[i];
        if (prob) {
          assertEquals(sent.length, 0, `nothing queued when revokeJobArgs refuses: ${prob}`);
          assertEquals(body.error, prob);
          continue;
        }
        // engine-14+ revokes run in Playwright only, except goneStatus and openVia (an engine-17 extension runs them) and
        // inlineConfirm, overlayConfirm and expire (engine 18), rowOpen + after and panel (engine 19)
        // (docs/extension-parity.md): the extension is never handed the others
        const rv = cases[i].recipe.revoke ?? {};
        const pwOnly = [
          "emailConfirm",
        ]
          .some((k) => rv[k] !== undefined && rv[k] !== null && rv[k] !== false);
        if ((need ?? 0) >= 14 && pwOnly) {
          assertEquals(sent.length, 0, `${cases[i].recipe.site} #${i}`);
          continue;
        }
        assertEquals(sent.length, 1);
        const { recipeMeta, keyRegex: _kr, ...rest } = sent[0].args;
        assertEquals(sent[0].cmd, "revoke");
        assertEquals(rest, args, `${cases[i].recipe.site} #${i}`);
        assertEquals(recipeMeta?.source, "dev");
        assertEquals(sent[0].o.minEngine, need);
        // the after-click check: the clicked row must show the recorded display
        assertEquals(body.reason ?? null, "not_confirmed");
      }
    } finally {
      (fl.ledger.inner as any).close?.();
    }
    // an extension too old for the recipe: refused before anything is queued (engine_error)
    h.engines.set("tester@example.com", 8); // engine 8 silently drops readKey.reveal: refused
    sent.length = 0;
    const fl2 = await flowFor(kr);
    try {
      const [code, body] = await revokeOnSite(h, fl2, entries("assemblyai")[0], null);
      assertEquals(code, 409);
      assert(/needs Keystand engine 9/.test(body.error), body.error);
      assertEquals(sent.length, 0);
    } finally {
      (fl2.ledger.inner as any).close?.();
    }
  } finally {
    await h.stop();
  }
});

fakeTest(
  "engines 17-19: goneStatus / openVia go to extension engine 17, confirm layers to 18, rowOpen + after and panel to 19",
  async (f) => {
    const { h, kr, sent } = await capturingHelper(
      f.home,
      (_c, a) => ({ data: { revoked: false, display: a.display ?? a.expectDisplay ?? null, rowText: a.rowText } }),
    );
    try {
      // a plain repo recipe (no Playwright-only revoke field), given each field as the user's own recipe
      const plain = WITH_REVOKE.find((s) => {
        const r = RECIPES[s];
        if (apiIdentityRevoke(r) || r.revoke.unsupported || r.revoke.method || jobMinEngine(r) >= 14) return false;
        if (r.revoke.openVia || r.revoke.goneStatus) return false;
        const [args, , prob] = revokeJobArgs(entries(s)[0], r, null, true);
        return !prob && args !== null;
      })!;
      assert(plain, "no plain repo recipe with a revoke");
      const base = RECIPES[plain].revoke;
      const run = async (revoke: Obj) => {
        const recipe = { ...structuredClone(RECIPES[plain]), revoke };
        await Deno.writeTextFile(`${kr}/recipes/${plain}.json`, JSON.stringify(recipe));
        assertEquals(await userRecipeProblem(plain, h.o.places), null, JSON.stringify(revoke));
        sent.length = 0;
        const fl = await flowFor(kr);
        try {
          return { recipe, res: await revokeOnSite(h, fl, entries(plain)[0], null) };
        } finally {
          (fl.ledger.inner as any).close?.();
        }
      };
      // the Instatus shape (a panel goes only with rowOpen + after): the extension runs it from engine 19
      const panel = {
        rowText: "{label}",
        rowOpen: { selector: 'button[aria-label^="Details for"]' },
        after: [{ click: "Revoke" }, { click: "Click again to revoke" }],
        panel: true,
      };
      // the Chainstack shape: a key's own page, no panel
      const multi = {
        rowText: "{label}",
        rowOpen: { selector: 'button[aria-label="Edit key"]' },
        after: [{ click: "Delete" }, { click: { textRe: "^Yes, I.m sure" } }],
      };
      // an emailed confirmation stays Playwright only (docs/extension-parity.md: the store listing's mail sentence)
      {
        const { res: [code, body] } = await run({
          ...base,
          emailConfirm: { from: RECIPES[plain].domains[0], kind: "link" },
        });
        assertEquals(sent.length, 0, "emailConfirm: nothing queued");
        assertEquals(code, 409, JSON.stringify(body));
        assert(/runs only through Playwright/.test(body.error), body.error);
      }
      // the extension runs these since engine 17 (docs/extension-parity.md): queued to it, with the fields in the job
      const ported: [string, Obj, number, number][] = [
        ["openVia list", { ...base, openVia: ["Settings", "API keys"] }, 16, 17],
        ["openVia string", { ...base, openVia: "API keys" }, jobMinEngine(RECIPES[plain]), 17],
        ["goneStatus", { ...base, goneStatus: "Revoked" }, 14, 17],
        // engine 18: a confirm drawn in our row
        [
          "inlineConfirm",
          { rowText: "{label}", rowButton: "Delete", confirmButton: "Confirm", inlineConfirm: true },
          14,
          18,
        ],
        // engine 19: a revoke through several pages, and one in a panel
        ["rowOpen + after", multi, 14, 19],
        ["panel", panel, 16, 19],
      ];
      for (const [what, revoke, stamp, extNeed] of ported) {
        h.engines.set("tester@example.com", ENGINE);
        const { recipe, res: [code, body] } = await run(revoke);
        assertEquals(jobMinEngine(recipe), stamp, `${what}: feed stamp unchanged`);
        assertEquals(
          sent.length,
          1,
          `${what}: queued to the engine-${ENGINE} extension (${code} ${JSON.stringify(body)})`,
        );
        const args = sent[0].args;
        if (revoke.openVia) assertEquals(args.openVia, revoke.openVia, what);
        if (revoke.goneStatus) assertEquals(args.goneStatus, revoke.goneStatus, what);
        if (revoke.inlineConfirm) assertEquals(args.inlineConfirm, true, what);
        if (revoke.rowOpen) {
          assertEquals([args.rowOpen, args.after, args.panel], [revoke.rowOpen, revoke.after, revoke.panel], what);
        }
        // an older extension (1.1.0 and older are engine 16) refuses these by name or never presses openVia: told to update
        h.engines.set("tester@example.com", extNeed - 1);
        const { res: [code2, body2] } = await run(revoke);
        assertEquals(sent.length, 0, `${what}: nothing queued to an engine-${extNeed - 1} extension`);
        assertEquals(code2, 409, what);
        assert(new RegExp(`needs Keystand engine ${extNeed}`).test(body2.error), body2.error);
      }
      h.engines.set("tester@example.com", ENGINE);
      // the published panel and multi-page recipes (instatus, chainstack), when the locked clone has them: queued to an
      // engine-19 extension with their fields
      await Deno.remove(`${kr}/recipes/${plain}.json`);
      for (const s of ["instatus", "chainstack"].filter((x) => RECIPES[x])) {
        sent.length = 0;
        const fl = await flowFor(kr);
        try {
          const [, body] = await revokeOnSite(h, fl, entries(s)[0], null);
          assertEquals(sent.length, 1, `${s}: queued (${JSON.stringify(body)})`);
          assertEquals(sent[0].args.rowOpen, RECIPES[s].revoke.rowOpen, s);
        } finally {
          (fl.ledger.inner as any).close?.();
        }
      }
    } finally {
      await h.stop();
    }
  },
);

// retired 2026-12-18 (docs/revoke-simple.md): "a clicked row showing another display is refused after the click" encoded the
// removed display gate; the simple finder chooses the row by name and checks only that the row is gone afterwards.

fakeTest(
  "engine 7: getRoute queues the get job (key regex, manual url/prefix, minEngine) for engine-7 recipes",
  async (f) => {
    const { h, sent } = await capturingHelper(
      f.home,
      () => ({ error: "stopped before the mint", errorInfo: { kind: "step-failed", step: 0, action: "click" } }),
    );
    try {
      const proj = `${f.home}/proj`;
      await Deno.mkdir(proj);
      await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
      await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
      // (a recipe whose first step is the mint, Hyperbolic, can't fail "before the mint" at step 0: skipped here)
      // kind: api recipes (polar, now engine 9 via D40) mint helper-side with their own test below
      const sites = [...new Set([...ENGINE7, "deepgram"])].filter((s) =>
        !RECIPES[s].apiMint && !RECIPES[s].steps?.[0]?.mints && RECIPES[s].kind !== "api" &&
        // a recipe that picks the user's own org/project ({scope:NAME}) needs --scope; scope.ts has its own tests
        !JSON.stringify(RECIPES[s].steps).includes("{scope:")
      );
      // engine 20 (docs/extension-parity.md): a two-part key (keyParts) and check.vars are queued to an extension too, with
      // the job's minEngine raised to EXT_GET_PARITY_ENGINE (the helper's extGetNeed)
      // the get-job context is checked against the Python build's answers above
      const want: Obj[] = [];
      for (const s of sites) want.push(await getJobContext(h, s, RECIPES[s]));
      for (let i = 0; i < sites.length; i++) {
        const s = sites[i];
        sent.length = 0;
        const [code, body] = await getRoute(h, { site: s, env: `${proj}/.env`, cwd: proj, label: "keyrack-t-get" });
        assertEquals(code, 502, `${s}: ${JSON.stringify(body)}`);
        const gets = sent.filter((x) => x.cmd === "get");
        assertEquals(gets.length, 1, s);
        const a = gets[0].args;
        assertEquals(a.site, s);
        assertEquals(a.label, "keyrack-t-get");
        assertEquals(a.recipe, RECIPES[s], "the resolved recipe, as is");
        assertEquals(a.recipeMeta.source, "dev");
        const { token, ...man } = a.manual;
        assert(/^[0-9a-f]{16,}$/.test(token), "a finish-by-hand token");
        assertEquals(man, { url: want[i].url, prefix: want[i].prefix }, s);
        if (want[i].keyRegex !== null) assertEquals(a.keyRegex, want[i].keyRegex, s);
        const wantEngine = Math.max(want[i].minEngine, extGetNeed(RECIPES[s]));
        assertEquals(Math.max(6, gets[0].o.minEngine), Math.max(6, wantEngine), s);
        assertEquals(gets[0].o.minEngine, wantEngine, s);
        // policy: docs/agent-sign-in.md#settings; perms (engine 8): the checkboxes a permsAllowed recipe ticks
        const extra = RECIPES[s].permsAllowed ? ["perms"] : [];
        assertEquals(
          Object.keys(a).sort(),
          ["keyRegex", "label", "manual", "policy", "recipe", "recipeMeta", "site", ...extra].sort(),
          "nothing else rides along",
        );
        if (extra.length) assertEquals(a.perms, [...RECIPES[s].perms].sort(), `${s}: the default perms`);
        assertEquals(Object.keys(a.policy).sort(), [
          "accept_terms",
          "age_confirmed",
          "consent",
          "delete_click_approval",
          "email_codes",
          "magic_links",
          "mint_approval",
          "recipe_review",
          "revoke_approval",
          "sign_in",
          "sign_up",
          "site_approval",
          "sso_popups",
          "sso_providers",
          "trusted_clicks",
        ]);
      }
    } finally {
      await h.stop();
    }
  },
);

// ---------------------------------------------------------------- check_key: User-Agent and bot walls (Python)
Deno.test("check: a plain User-Agent, Accept json; a Cloudflare challenge 403 is unknown, an API 403 is invalid", async () => {
  const { checkKey, CHECK_UA } = await import("../../src/helper/check.ts");
  const recipe = {
    domains: ["api.groq.com"],
    check: { url: "https://api.groq.com/openai/v1/models", header: "Authorization", value: "Bearer {key}" },
  };
  const seen: Headers[] = [];
  const answer = (status: number, body: string, headers: Record<string, string>) =>
    ((_u: string, init: RequestInit) => {
      seen.push(new Headers(init.headers));
      return Promise.resolve(new Response(body, { status, headers }));
    }) as unknown as typeof fetch;
  const K = "gsk_" + "fake0".repeat(10);
  assertEquals(await checkKey(recipe, K, answer(200, "{}", { "Content-Type": "application/json" })), true);
  assertEquals(seen[0].get("User-Agent"), CHECK_UA);
  assertEquals(CHECK_UA, "keyrack/0.2");
  assertEquals(seen[0].get("Accept"), "application/json");
  assertEquals(seen[0].get("Authorization"), `Bearer ${K}`);
  const wall = "<!DOCTYPE html><html><title>Just a moment...</title>cf-chl</html>";
  assertEquals(
    await checkKey(recipe, K, answer(403, wall, { "Content-Type": "text/html", Server: "cloudflare" })),
    null,
  );
  assertEquals(await checkKey(recipe, K, answer(403, "", { "cf-mitigated": "challenge" })), null);
  assertEquals(
    await checkKey(recipe, K, answer(403, '{"error":"invalid"}', { "Content-Type": "application/json" })),
    false,
  );
  assertEquals(
    await checkKey(
      recipe,
      K,
      answer(403, '{"error":"x"}', { "Content-Type": "application/json", Server: "cloudflare" }),
    ),
    false,
    "a JSON 403 from behind Cloudflare is the API answering",
  );
  assertEquals(await checkKey(recipe, K, answer(401, "", {})), false);
  assertEquals(await checkKey(recipe, K, answer(500, "", {})), null);
});

Deno.test("engine 7: a discovered row pinned by a structural 'id' gets no revoke identity (no confidence bypass)", () => {
  const e = {
    id: "a1b2c3d4e5f6",
    site: "resend",
    status: "active",
    origin: "discovered",
    label: "x",
    siteRecord: { siteKeyId: "ApiKeyName", display: "re_a...wxyz", confidence: "weak", rowBy: "display" },
  };
  const [args, , prob] = revokeJobArgs(e, RECIPES.resend);
  assertEquals(args, null);
  assert(/not sure which row/.test(prob!), prob!);
  const ok = revokeJobArgs({ ...e, siteRecord: { ...e.siteRecord, siteKeyId: "key_fake01xyz" } }, RECIPES.resend);
  assertEquals(ok[0]!.siteKeyId, "key_fake01xyz");
});

fakeTest(
  "getRoute: a kind: api recipe asks for mint approval (an approve job, never a get job), then mints helper-side",
  async (f) => {
    const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N5pRsJ";
    const fetches: unknown[][] = [];
    // deno-lint-ignore require-await
    const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      fetches.push([String(url), init?.method]);
      const u = String(url);
      if (u.endsWith("/v1/agent/identity")) {
        return new Response(JSON.stringify({ identity_assertion: JWT }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // the recipe's check: the token exchange - answer like the live endpoint (never echo the assertion)
      return new Response(JSON.stringify({ access_token: "pol_live", token_type: "Bearer", expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const kr = `${f.home}/.keyrack`;
    await Deno.mkdir(`${kr}/recipes`, { recursive: true });
    // popup mode: the helper must ask (through an approve job) instead of minting silently
    await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ stores: {}, policy: { mint_approval: "popup" } }));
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
      fetchFn,
    });
    const sent: { cmd: string; args: Obj }[] = [];
    const PROFILE = "tester@example.com";
    (h as unknown as { route: unknown }).route = () => Promise.resolve({ target: PROFILE, error: null });
    h.engines.set("tester@example.com", ENGINE); // 9: polar and virlo need it since D40 (revoke.nativeConfirm), see DIFFERENCES.md
    h.workers.set(PROFILE, Date.now());
    (h as unknown as { dispatch: unknown }).dispatch = (cmd: string, args: Obj, _o: Obj = {}) => {
      sent.push({ cmd, args: structuredClone(args) });
      if (cmd === "approve") return Promise.resolve({ data: { approved: true, why: "approved in a test popup" } });
      return Promise.resolve({ data: { ok: true }, error: null });
    };
    try {
      const proj = `${f.home}/polar-proj`;
      await Deno.mkdir(proj);
      await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
      await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
      const [code, body] = await getRoute(h, { site: "polar", env: `${proj}/.env`, cwd: proj, label: "keystand-test" });
      assertEquals(code, 200, JSON.stringify(body));
      assertEquals(sent.some((x) => x.cmd === "approve"), true); // it asked, like a browser mint
      assertEquals(sent.some((x) => x.cmd === "get"), false); // never a browser get job
      assertEquals(fetches[0], ["https://api.polar.sh/v1/agent/identity", "POST"]);
      const envFile = await Deno.readTextFile(`${proj}/.env`);
      assert(envFile.includes("POLAR_TOKEN="), "the key reached the project .env");
      assertEquals(JSON.stringify(sent).includes(JWT), false); // the key never rides in a job
    } finally {
      await h.stop();
    }
  },
);

fakeTest(
  "engine 20: a two-part key (keyParts) and check.vars go to an engine-20 extension; an older one is told to update, unqueued",
  async (f) => {
    const { h, sent } = await capturingHelper(
      f.home,
      () => ({ error: "stopped before the mint", errorInfo: { kind: "step-failed", step: 0, action: "click" } }),
    );
    try {
      const proj = `${f.home}/proj`;
      await Deno.mkdir(proj);
      await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
      await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
      const sites = Object.keys(RECIPES).filter((s) => RECIPES[s].keyParts || RECIPES[s].check?.vars);
      assert(sites.length > 0, "the repo has a keyParts or check.vars recipe");
      for (const s of sites) {
        assertEquals(extGetNeed(RECIPES[s]), EXT_GET_PARITY_ENGINE, s);
        h.engines.set("tester@example.com", EXT_GET_PARITY_ENGINE - 2); // engine 18 (the 1.1.0 extension's predecessor)
        sent.length = 0;
        const [c1, b1] = await getRoute(h, { site: s, env: `${proj}/.env`, cwd: proj, label: "keystand-t-old" });
        assertEquals(c1, 409, `${s}: ${JSON.stringify(b1)}`);
        assert(String(b1.error).includes(`needs Keystand engine ${EXT_GET_PARITY_ENGINE}`), JSON.stringify(b1));
        assertEquals(sent.filter((x) => x.cmd === "get").length, 0, `${s}: nothing queued for an older extension`);
        h.engines.set("tester@example.com", EXT_GET_PARITY_ENGINE);
        sent.length = 0;
        const [c2] = await getRoute(h, { site: s, env: `${proj}/.env`, cwd: proj, label: "keystand-t-new" });
        assertEquals(c2, 502, s); // the fake extension stops before the mint
        const gets = sent.filter((x) => x.cmd === "get");
        assertEquals(gets.length, 1, s);
        assertEquals(gets[0].o.minEngine >= EXT_GET_PARITY_ENGINE, true, s);
        if (RECIPES[s].keyParts) assertEquals(gets[0].args.recipe.keyParts, RECIPES[s].keyParts, s);
      }
    } finally {
      h.engines.set("tester@example.com", ENGINE);
      await h.stop();
    }
  },
);

Deno.test("engine 20: extGetNeed names keyParts, a regenerate rotation and check.vars, and nothing else", () => {
  assertEquals(extGetNeed({ keyParts: [{}, {}] }), 20);
  assertEquals(extGetNeed({ regenerating: true, regenerate: { button: "Regenerate" } }), 20);
  assertEquals(
    extGetNeed({ regenerate: { button: "Regenerate" } }),
    0,
    "a plain get of a regenerate site reads the key only",
  );
  assertEquals(extGetNeed({ check: { vars: { appId: { from: "page", near: "Application ID" } } } }), 20);
  assertEquals(extGetNeed({ check: { url: "https://x" } }), 0);
  assertEquals(extGetNeed(null), 0);
});
