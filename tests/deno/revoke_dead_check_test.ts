// `keystand revoke` on a key the site's own check already called dead (docs/invariants.md, Revoke: "dead check"):
// helper /revoke route + ledger on a temp HOME, the runner replaced by a stub that answers what a real run answers when
// the keys list never loads (match-none) or shows no row. No browser, no real site, placeholder values only.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import { startHelper } from "../../src/helper/server.ts";
import { revokeRoute } from "../../src/helper/phase4.ts";
import { ledgerFor } from "../../src/core/db.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
allowTestRoots();
const HAVE = (() => {
  try {
    Deno.statSync(`${ROOT}/recipes/deepgram.json`);
    return true;
  } catch {
    return false;
  }
})();
const MINT = "2026-12-18T10:00:00Z";
const NOT_LOADED = {
  ok: false,
  error: "the keys list did not load",
  errorInfo: { kind: "match-none", step: null, action: null },
};
const GONE = { ok: true, data: { revoked: false, alreadyGone: true } };

async function run(entry: Obj, runner: Obj) {
  const home = await Deno.makeTempDir({ prefix: "keystand-dead-" });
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
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/deepgram.json`));
  recipe.keysPage = "https://console.deepgram.com/keys";
  recipe.revoke = { rowButton: "Delete", confirmButton: "Delete key" };
  await Deno.writeTextFile(`${kr}/recipes/deepgram.json`, JSON.stringify(recipe));
  const lg = ledgerFor(kr);
  await lg.edit((es: Obj[]) => {
    es.push({
      v: 2,
      id: "a1b2c3d4e5f6",
      site: "deepgram",
      label: "ks-test-ours",
      account: null,
      status: "active",
      origin: "created",
      owner: "yours",
      source: "extension",
      sha256: "0".repeat(64),
      pointers: [],
      createdAt: MINT,
      siteRecord: { confidence: "certain", display: "dg_...wxyz", rowBy: "display" },
      ...entry,
    });
  });
  let jobs = 0;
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
    pwSpawn: () => {
      jobs++;
      return Promise.resolve({ out: JSON.stringify(runner), err: "", code: 0, timedOut: false });
    },
  });
  try {
    const [, body] = await revokeRoute(h, { id: "a1b2c3d4e5f6", yes: true, terminal_yes: true });
    const stored = (await lg.load()).find((e: Obj) => e.id === "a1b2c3d4e5f6");
    return { body: body as Obj, stored: stored as Obj, jobs };
  } finally {
    await h.stop();
    (lg as Obj).close?.();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

const dead = { validity: "invalid", status: "invalid", checkedAt: "2026-12-18T10:30:00+00:00" };

Deno.test({
  name: "revoke: check says dead, list never loads: closed-dead, revoked, nothing claimed deleted",
  ignore: !HAVE,
  async fn() {
    const r = await run(dead, NOT_LOADED);
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals(r.body.action, "closed-dead");
    assertEquals(r.body.matchedBy, "dead-check");
    assert(String(r.body.notes?.[0]).includes("the row was not seen (list did not load)"));
    assertEquals([r.stored.status, r.jobs], ["revoked", 1]);
  },
});

Deno.test({
  name: "revoke: dead check made less than 10 minutes after the mint is not enough",
  ignore: !HAVE,
  async fn() {
    const r = await run({ ...dead, checkedAt: "2026-12-18T10:05:00+00:00" }, NOT_LOADED);
    assertEquals(r.body.status, "needs_human", JSON.stringify(r.body));
    assertEquals(r.stored.status, "invalid");
  },
});

Deno.test({
  name: "revoke: check unknown or valid, list never loads: still needs_human, row stays",
  ignore: !HAVE,
  async fn() {
    for (const validity of ["unknown", "valid"]) {
      const r = await run({ validity, checkedAt: "2026-12-18T10:30:00+00:00" }, NOT_LOADED);
      assertEquals(r.body.status, "needs_human", JSON.stringify(r.body));
      assertEquals(r.body.reason, "match_none");
      assertEquals([r.body.action !== "closed-dead", r.stored.status], [true, "active"]);
    }
  },
});

Deno.test({
  name: "revoke: check says dead and the list loads with no row: the normal already-gone path, not dead-check",
  ignore: !HAVE,
  async fn() {
    const r = await run(dead, GONE);
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.body.action, r.body.alreadyGone, r.stored.status], ["revoked", true, "revoked"]);
    assert(r.body.matchedBy !== "dead-check");
  },
});

Deno.test({
  name: "revoke: check says dead but the row is found: the normal delete path, runner ran first",
  ignore: !HAVE,
  async fn() {
    const r = await run(dead, { ok: true, data: { revoked: true, display: "dg_...wxyz" } });
    assertEquals(r.body.status, "ok", JSON.stringify(r.body));
    assertEquals([r.body.action, r.jobs, r.stored.status], ["revoked", 1, "revoked"]);
    assert(r.body.matchedBy !== "dead-check");
  },
});

Deno.test({
  name:
    "revoke: 'already gone' only by the list's own JSON answer (list-response) with no check to agree keeps the stored copies (security review 2026-12-21 M2)",
  ignore: !HAVE,
  async fn() {
    const r = await run({}, { ok: true, data: { revoked: false, alreadyGone: true, by: "list-response" } });
    assertEquals(r.body.status, "partial", JSON.stringify(r.body));
    assertEquals([r.body.reason, r.body.proof, r.stored.status], ["could_not_verify", "unverified", "active"]);
  },
});
