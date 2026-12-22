// revoke.mode "page" and one-key sites (engine 12) on the helper side: recipe lint/schema/feature rows, the ledger row a
// one-key site's existing key is recorded with (pinned by the row link's uuid, graded strong, no key text anywhere), the
// revoke job the helper queues (mode, confirm page text, the site's key shape for masking), the site-only revoke that
// `keystand rotate` uses (gated by the rotation row, never by a client claim) and the create flow's steps. The browser
// side is tests/page_revoke.test.js. Placeholder keys only; nothing talks to a browser, 8798 or ~/.keystand.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { fakeTest } from "./_fakes.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintV2 } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { minEngineFor, recipeMinEngine } from "../../src/core/recipe/features.ts";
import {
  createRecipe,
  keyFlags,
  readsExisting,
  revokeJobArgs,
  revokeTrusted,
  scrubKey,
} from "../../src/helper/sitekeys.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { flowFor, getRoute, revokeWith } from "../../src/helper/phase4.ts";
import { startHelper } from "../../src/helper/server.ts";

allowTestRoots();
type Obj = Record<string, any>;
const MAPTILER: Obj = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/maptiler.json`));
const UUID = "11111111-2222-4333-8444-555555555555";
const KEY = "fakeA0fakeA0fakeA0fa"; // 20 characters: under the generic 24+ shape, the site's own (strict) shape
const LIST = "https://cloud.maptiler.com/account/keys/";

const base = (): Obj => ({
  site: "example",
  domains: ["example.com"],
  envVar: "EXAMPLE_API_KEY",
  startUrl: "https://example.com/keys",
  keysPage: "https://example.com/keys",
  steps: [
    { action: "click", text: "API keys", mints: true },
    { action: "readKey", prefix: null, selector: "table tr td:first-child a", existing: true },
  ],
  learnedBy: "maintainer",
  verified: { level: "canary" },
  revoke: { mode: "page", rowButton: "Revoke", confirmButton: "Revoke", confirmPageText: "Are you sure\\??" },
  oneKey: true,
  create: { url: "https://example.com/keys/new", nameSelector: "input[name=name]", submit: "Create" },
});
const errs = (r: Obj) => lintV1(r, "example")[0];
const has = (e: string[], s: string) => e.some((x) => x.includes(s));

// ---------------------------------------------------------------- lint, schema, engine rows
Deno.test("page revoke: the lint accepts mode page + oneKey + create, in v1 and the converted v2", () => {
  assertEquals(errs(base()), []);
  const v2 = lintV2(v1ToV2(base()), "example")[0].filter((x: string) => !/registry|tier/.test(x));
  assertEquals(v2, []);
});

Deno.test("page revoke: the lint refuses what a page-mode revoke may not carry", () => {
  const t = (f: (r: Obj) => void, want: string) => {
    const r = base();
    f(r);
    assert(has(errs(r), want), `${want}: ${JSON.stringify(errs(r))}`);
  };
  t((r) => (r.revoke.mode = "popup"), 'revoke.mode: only "page"');
  t((r) => delete r.revoke.confirmButton, "needs a confirmButton");
  t((r) => (r.revoke.menuItem = "More"), "mode page: no menuItem");
  t((r) => (r.revoke.nativeConfirm = "sure"), "mode page: no nativeConfirm");
  t((r) => (r.revoke.confirmType = "{label}"), "mode page: no confirmType");
  t((r) => (r.revoke.confirmPageText = "(a+)+b"), "confirmPageText");
  t((r) => (r.revoke.confirmPageText = "x".repeat(101)), "confirmPageText");
  t((r) => delete r.revoke.mode, "confirmPageText: only with mode page");
  t((r) => (r.revoke.rowButtonSelector = "a.revoke"), "mode page: no rowButtonSelector");
  t((r) => delete r.create, "oneKey: needs a create block");
  t((r) => delete r.oneKey, "create: only with oneKey");
  t((r) => (r.oneKey = false), "oneKey: must be true");
  t((r) => delete r.revoke, "oneKey: needs a revoke block");
  t((r) => (r.create.url = "https://evil.example.net/new"), "create.url");
  t((r) => delete r.create.submit, "create.submit");
  t((r) => (r.create.submit = "Delete account"), "destructive wording");
  t((r) => (r.create.nameSelector = "input, textarea"), "create.nameSelector");
  t((r) => (r.create.extra = 1), "create: unknown field 'extra'");
});

Deno.test("page revoke: every new field is an engine-12 gate; maptiler needs 12; the extension and resolve.ts agree and serve it", async () => {
  assert(ENGINE >= 12, `ENGINE ${ENGINE}`);
  const bg = await Deno.readTextFile(`${ROOT}/extension/background.js`);
  assertEquals(
    Number(/^const ENGINE = (\d+);/m.exec(bg)?.[1]),
    ENGINE,
    "extension/background.js ENGINE = src/core/resolve.ts ENGINE",
  );
  assertEquals(recipeMinEngine(base()), 12);
  const bare = (): Obj => { // no engine-12 field at all (still has readKey.existing: engine 10)
    const r = base();
    delete r.oneKey;
    delete r.create;
    delete r.revoke.mode;
    delete r.revoke.confirmPageText;
    return r;
  };
  assertEquals(recipeMinEngine(bare()), 10);
  const mode = bare();
  mode.revoke.mode = "page";
  assertEquals(recipeMinEngine(mode), 12, "revoke.mode alone");
  const text = bare();
  text.revoke.confirmPageText = "Are you sure\\??";
  assertEquals(recipeMinEngine(text), 12, "revoke.confirmPageText alone");
  const one = bare();
  one.oneKey = true;
  assertEquals(recipeMinEngine(one), 12, "oneKey alone");
  const cr = bare();
  cr.create = base().create;
  assertEquals(recipeMinEngine(cr), 12, "create alone");
  assertEquals(minEngineFor(v1ToV2(base())), 12);
  assertEquals(recipeMinEngine(MAPTILER), 12);
  assertEquals(MAPTILER.revoke.mode, "page");
  assertEquals(MAPTILER.oneKey, true);
});

// ---------------------------------------------------------------- the create flow and small helpers
Deno.test("page revoke: createRecipe turns create into steps (v1 and v2); refuses a recipe without one", () => {
  const [r, why] = createRecipe(base());
  assertEquals(why, null);
  assertEquals(r!.steps.map((s: Obj) => s.action), ["goto", "fill", "click", "readKey"]);
  assertEquals(r!.steps[1].value, "{label}");
  assertEquals(r!.steps[2].mints, true);
  assertEquals(r!.steps[3].existing, undefined, "a created key, not an existing one");
  assert(!readsExisting(r));
  assert(readsExisting(base()));
  const [r2] = createRecipe(v1ToV2(base()));
  assert(r2!.steps.every((s: Obj) => typeof s.type === "string"), "v2 steps for a v2 recipe");
  assertEquals(createRecipe({ ...base(), oneKey: undefined })[0], null);
  assertEquals(createRecipe({ site: "x" })[0], null);
  assert(readsExisting(v1ToV2(base())), "readKey.existing in a v2 recipe");
});

Deno.test("page revoke: scrubKey takes the key's text out of every string, deeply", () => {
  const x = { text: `a ${KEY} b`, ids: [`href=/k/${KEY}`, "x"], n: 3, nested: { deep: [KEY] } };
  const out = scrubKey(x, KEY);
  assert(!JSON.stringify(out).includes(KEY));
  assertEquals(out.text, "a [KEY] b");
  assertEquals(scrubKey(x, null), x);
  assertEquals(scrubKey("short", "abc"), "short"); // a key under 8 characters is never matched
});

// ---------------------------------------------------------------- the real routes, dispatch captured
async function capturingHelper(home: string, reply: (cmd: string, args: Obj) => Obj) {
  const kr = `${home}/.keystand`;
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
    if (cmd === "approve") return Promise.resolve({ data: { approved: true } });
    return Promise.resolve(reply(cmd, args));
  };
  return { h, kr, sent };
}
async function project(home: string, name: string) {
  const proj = `${home}/${name}`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
  return proj;
}
// what the extension reports for a get that read the account's one key: ONE row, its text as the page showed it
// (this fake sends the plain key text, as an engine that didn't mask would; the helper takes it out too)
const getAnswer = (row: Obj): Obj => ({
  key: KEY,
  account: "me@example.com",
  newRows: [row],
  sawBefore: true,
  rowDisplays: [],
  listUrl: LIST,
  signin: [],
});
const oneRow = (): Obj => ({
  display: null,
  text: `${KEY} Dec 14, 2026 Revoke`,
  ids: [`href=/account/keys/${UUID}/`, `hrefId=${UUID}`],
  textIds: [],
});

fakeTest(
  "page revoke: a one-key site's existing key is recorded by the row link's uuid (strong), with no key text",
  async (f) => {
    const { h, kr, sent } = await capturingHelper(f.home, (cmd) => cmd === "get" ? getAnswer(oneRow()) : { data: {} });
    try {
      const proj = await project(f.home, "mt");
      const [code, body] = await getRoute(h, { site: "maptiler", env: `${proj}/.env`, cwd: proj, label: "keystand-x" });
      assertEquals(code, 200, JSON.stringify(body));
      const job = sent.find((x) => x.cmd === "get")!;
      assertEquals(job.o.minEngine, 12);
      assertEquals(
        typeof job.args.keyRegex,
        "string",
        "the site's key shape rides in the job (masks rows in the page)",
      );
      const fl = await flowFor(kr);
      try {
        const e = (await fl.ledger.load()).find((x: Obj) => x.site === "maptiler")!;
        const sr = e.siteRecord;
        assertEquals([sr.siteKeyId, sr.rowBy, sr.confidence, sr.matchedBy], [
          UUID,
          "siteKeyId",
          "strong",
          "existing-key",
        ]);
        assertEquals(sr.listUrl, LIST);
        assertEquals(e.row.grade, "STRONG");
        assert(!JSON.stringify(e).includes(KEY), "no key text in the ledger row");
        assert(String(sr.rowText).includes("[KEY]"));
        assertEquals(body.result.siteRecord, true);
        // trusted_own may apply (Keystand holds the value, the row is pinned by the site's own key id); a popup otherwise
        assert(revokeTrusted(e, "trusted_own"));
        assertEquals(keyFlags(e).grade, "STRONG");
        // the revoke job: mode page, the confirm button, the uuid as the row identity, never the key
        const [args, need, prob] = revokeJobArgs(e, MAPTILER, KEY);
        assertEquals(prob, null);
        assertEquals(need, 12);
        assertEquals(args!.siteKeyId, UUID);
        assertEquals([args!.mode, args!.rowButton, args!.confirmButton], ["page", "Revoke", "Revoke"]);
        assertEquals(args!.url, LIST);
        assert(!JSON.stringify(args).includes(KEY));
      } finally {
        (fl.ledger.inner as any).close?.();
      }
    } finally {
      await h.stop();
    }
  },
);

fakeTest("page revoke: two rows on the page pin nothing (no existing-key record)", async (f) => {
  const { h, kr } = await capturingHelper(f.home, (cmd) => {
    if (cmd !== "get") return { data: {} };
    const a = getAnswer(oneRow());
    a.newRows = [oneRow(), { ...oneRow(), ids: [`hrefId=${UUID.replace("1", "2")}`] }];
    return a;
  });
  try {
    const proj = await project(f.home, "mt2");
    const [code] = await getRoute(h, { site: "maptiler", env: `${proj}/.env`, cwd: proj, label: "keystand-x" });
    assertEquals(code, 200);
    const fl = await flowFor(kr);
    try {
      const e = (await fl.ledger.load()).find((x: Obj) => x.site === "maptiler")!;
      assert(!e.siteRecord?.siteKeyId, JSON.stringify(e.siteRecord));
    } finally {
      (fl.ledger.inner as any).close?.();
    }
  } finally {
    await h.stop();
  }
});

fakeTest("page revoke: get --create makes the key through the recipe's create flow, only with --new", async (f) => {
  const { h, sent } = await capturingHelper(f.home, (cmd) => cmd === "get" ? getAnswer(oneRow()) : { data: {} });
  try {
    const proj = await project(f.home, "mt3");
    let [code, body] = await getRoute(h, { site: "maptiler", env: `${proj}/.env`, cwd: proj, create: true });
    assertEquals([code, String(body.error).includes("only for a new key")], [400, true]);
    [code, body] = await getRoute(h, {
      site: "maptiler",
      env: `${proj}/.env`,
      cwd: proj,
      create: true,
      new: true,
      label: "keystand-x",
    });
    assertEquals(code, 200, JSON.stringify(body));
    const job = sent.find((x) => x.cmd === "get")!;
    assertEquals(job.args.recipe.steps.map((s: Obj) => s.action), ["goto", "fill", "click", "readKey"]);
    assertEquals(job.args.recipe.steps[2].mints, true);
    assertEquals(job.args.recipe.steps[3].existing, undefined);
  } finally {
    await h.stop();
  }
});

fakeTest(
  "page revoke: the site-only revoke needs the rotation's own ledger row; the client's claim alone is a normal revoke",
  async (f) => {
    const { h, kr, sent } = await capturingHelper(
      f.home,
      (cmd) =>
        cmd === "get"
          ? getAnswer(oneRow())
          : cmd === "revoke"
          ? { data: { revoked: true, display: null } }
          : { data: {} },
    );
    try {
      const proj = await project(f.home, "mt4");
      await getRoute(h, { site: "maptiler", env: `${proj}/.env`, cwd: proj, label: "keystand-x" });
      const fl = await flowFor(kr);
      let id = "";
      try {
        id = (await fl.ledger.load()).find((x: Obj) => x.site === "maptiler")!.id;
        const npointers = (await fl.ledger.get(id))!.pointers.length;
        assert(npointers > 0);
        // 1. not a rotation's row: the claim changes nothing; the normal gate asks (a popup approval) and cleans nothing early
        sent.length = 0;
        const real = (h as any).dispatch;
        (h as any).dispatch = (cmd: string, args: Obj, o: Obj = {}) => {
          sent.push({ cmd, args: structuredClone(args), o });
          return Promise.resolve({ data: { approved: false, why: "denied in a test popup" } });
        };
        const [, first] = await revokeWith(h, { id, replace: true, siteOnly: true, driver: "agent" }, false);
        (h as any).dispatch = real;
        assertEquals(first.status, "needs_human", JSON.stringify(first));
        assertEquals(sent.map((x) => x.cmd), ["approve"], "an ordinary agent revoke asks first, and nothing else ran");
        assertEquals((await fl.ledger.get(id))!.pointers.length, npointers);
        // 2. the rotation's row: the old key is "retiring" in state "replacing" (rotate wrote it first)
        await fl.ledger.update(id, (x: Obj) => {
          x.status = "retiring";
          x.rotation = { state: "replacing", oneKey: true };
        });
        sent.length = 0;
        const [st, out] = await revokeWith(
          h,
          { id, replace: true, siteOnly: true, driver: "agent", approve: false },
          false,
        );
        assertEquals(st, 200, JSON.stringify(out));
        assertEquals([out.status, out.action], ["ok", "revoked-on-site"], JSON.stringify(out));
        assert(!sent.some((x) => x.cmd === "approve"), "the rotation's consent stands in; no second popup");
        const rj = sent.find((x) => x.cmd === "revoke")!;
        assertEquals([rj.args.mode, rj.args.siteKeyId], ["page", UUID]);
        assertEquals(typeof rj.args.keyRegex, "string");
        assertEquals(rj.o.minEngine, 12);
        const after = (await fl.ledger.get(id))!;
        assertEquals(after.pointers.length, npointers, "every store copy stays until the new key is delivered");
        assertEquals(after.status, "retiring");
        // 3. a revoke the extension could not confirm: nothing is claimed
        (h as any).dispatch = (cmd: string, args: Obj, o: Obj = {}) => {
          sent.push({ cmd, args: structuredClone(args), o });
          return Promise.resolve(
            cmd === "revoke" ? { data: { revoked: false, display: null } } : { data: { approved: true } },
          );
        };
        const [, bad] = await revokeWith(
          h,
          { id, replace: true, siteOnly: true, driver: "agent", approve: false },
          false,
        );
        assertEquals(bad.reason, "not_confirmed");
        assertEquals((await fl.ledger.get(id))!.pointers.length, npointers);
      } finally {
        (fl.ledger.inner as any).close?.();
      }
    } finally {
      await h.stop();
    }
  },
);
