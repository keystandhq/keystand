// Engine 8 permission checkboxes, carried over from tests/test_engine8_perms.py when the Python build was removed:
// the lint rules for permsAllowed + checkPerms, the engine gate, what a new key is recorded with, and a perm outside
// the list is refused before any mint. (The get job's perms: manual_test.ts; the in-page part: checkperms.test.js.)
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { both, flowOf, type World } from "./_flowkit.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import { Flow } from "../../src/helper/flow.ts";

const ALLOWED = ["domains.domain:read", "domains.domain:create", "domains.dns:update"];
const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const godaddy = () => JSON.parse(Deno.readTextFileSync(`${ROOT}/recipes/godaddy.json`));

function withPerms(
  o: { allowed?: unknown[] | null; dflt?: string[] | null; at?: number; step?: Record<string, unknown> } = {},
) {
  const r = structuredClone(FULL);
  r.steps.splice(o.at ?? 1, 0, { action: "checkPerms", ...(o.step ?? {}) });
  if (o.allowed !== null) r.permsAllowed = [...(o.allowed ?? ALLOWED)];
  if (o.dflt !== null) r.perms = [...(o.dflt ?? ["domains.domain:read"])];
  return r;
}
const errs = (r: unknown, site = "example") => lintV1(r, site)[0];

Deno.test("engine 8 lint: godaddy and the fixture pass", () => {
  assertEquals(errs(godaddy(), "godaddy"), []);
  assertEquals(errs(withPerms()), []);
  assertEquals(errs(withPerms({ step: { scope: "#scopes .perm-list", note: "the scope list" } })), []);
  const g = godaddy();
  assertEquals(g.steps.filter((s: any) => s.action === "checkPerms").length, 1);
  assert(!g.steps.some((s: any) => g.permsAllowed.includes(s.text)), "no hardcoded scope clicks left");
});

Deno.test("engine 8 lint: every refusal", () => {
  const two = withPerms();
  two.steps.splice(1, 0, { action: "checkPerms" });
  const noStep = structuredClone(FULL);
  noStep.permsAllowed = ALLOWED;
  const cases: [unknown, string][] = [
    [withPerms({ allowed: null }), "checkPerms needs permsAllowed"],
    [withPerms({ dflt: null }), "needs default perms"],
    [withPerms({ dflt: ["domains.transfer:execute"] }), "every default perm must be in permsAllowed"],
    [withPerms({ allowed: ["domains.*:read"], dflt: null }), "permsAllowed: exact checkbox labels, no *"],
    [withPerms({ allowed: ["Bad Label"], dflt: null }), "permsAllowed: invalid permission"],
    [withPerms({ allowed: ["a", "a"], dflt: null }), "permsAllowed: must be a non-empty list without repeats"],
    [withPerms({ allowed: [], dflt: null }), "permsAllowed: must be a non-empty list without repeats"],
    [withPerms({ allowed: [["a"]], dflt: null }), "permsAllowed: must be a non-empty list without repeats"],
    [withPerms({ at: 4 }), "checkPerms must come before the mints step"],
    [withPerms({ step: { scope: "x".repeat(201) } }), "scope: a CSS selector of 1-200 characters"],
    [withPerms({ step: { scope: '[data-account="someone@example.com"]' } }), "scope: no emails"],
    [withPerms({ step: { label: "x" } }), "unknown field 'label' for checkPerms"],
    [two, "at most one checkPerms step (found 2)"],
    [noStep, "permsAllowed: only with a checkPerms step"],
  ];
  for (const [r, want] of cases) {
    const e = errs(r);
    assert(e.some((x: string) => x.includes(want)), `${want}: ${JSON.stringify(e)}`);
  }
});

Deno.test("engine 8: the gate (permsAllowed recipes need 8; no other repo recipe does, except engine-9 fields)", async () => {
  assert(ENGINE >= 8, `ENGINE ${ENGINE} serves engine-8 recipes`);
  assertEquals(recipeMinEngine(godaddy()), 8);
  assertEquals(recipeMinEngine(withPerms()), 8);
  for await (const f of Deno.readDir(`${ROOT}/recipes`)) {
    if (!f.isFile || !f.name.endsWith(".json")) continue;
    const t = await Deno.readTextFile(`${ROOT}/recipes/${f.name}`);
    const r = JSON.parse(t);
    // engine-9 fields (readKey.reveal, and since D40 revoke.nativeConfirm / check.bodyType / check.headers) gate at 9
    const nine = ['"reveal"', '"nativeConfirm"', '"bodyType"', '"headers"', '"capturePrompt"', '"existing"'].some((k) =>
      t.includes(k)
    ); // and engine 10: click.capturePrompt, readKey.existing
    if (!("permsAllowed" in r)) assert(recipeMinEngine(r) !== 8 || nine, f.name); // later engines' fields gate higher
  }
});

Deno.test("engine 8: what a new key is recorded with", () => {
  const r = { site: "example", perms: ["domains.domain:read", "domains.dns:update"], permsAllowed: ALLOWED };
  assertEquals(Flow.newKeyPerms(r), {
    perms: ["domains.dns:update", "domains.domain:read"],
    scope: {},
    source: "recipe",
  });
  assertEquals(Flow.newKeyPerms(r, ["domains.dns:update"]), {
    perms: ["domains.dns:update"],
    scope: {},
    source: "recipe",
  });
  // without permsAllowed the recipe's declared perms still win
  assertEquals(Flow.newKeyPerms({ site: "example", perms: ["domains.domain:read"] }, ["domains.dns:update"])!.perms, [
    "domains.domain:read",
  ]);
});

const KEY_A = "ex_" + crypto.randomUUID().replaceAll("-", "") + "Aa".repeat(12);
const KEY_B = "ex_" + crypto.randomUUID().replaceAll("-", "") + "Bb".repeat(12);
const RECIPE = { site: "example", perms: ["domains.domain:read", "domains.dns:update"], permsAllowed: ALLOWED };

function getter(w: World & { minted: string[] }) {
  return async (key: string, o: Record<string, any>) =>
    await (await flowOf(w)).get("example", {
      varName: "EXAMPLE_API_KEY",
      envFile: `${w.proj}/.env`,
      recipe: RECIPE,
      check: null,
      mint: () => {
        w.minted.push(key);
        return Promise.resolve({ key });
      },
      label: "keystand-proj",
      prefix: "ex_",
      ...o,
    });
}

both(
  "engine 8 flow: a mint records the requested perms (source recipe); covered -> reuse; not -> exactly those",
  async (w0) => {
    const w = Object.assign(w0, { minted: [] as string[] });
    const get = getter(w);
    const r = await get(KEY_A, { perms: ["domains.dns:update"] });
    assertEquals([r.action, r.perms], ["minted", ["domains.dns:update"]]);
    const e = (await w.ledger.load())[0];
    assertEquals([e.perms, e.permsSource], [["domains.dns:update"], "recipe"]);
    assertEquals((await get(KEY_B, { perms: ["domains.dns:update"] })).action, "reused");
    assertEquals((await get(KEY_B, { perms: ["domains.domain:read", "domains.dns:update"] })).action, "minted");
    assertEquals((await w.ledger.load()).at(-1)!.perms, ["domains.dns:update", "domains.domain:read"]);
    assertEquals(w.minted, [KEY_A, KEY_B]);
  },
  { git: true },
);

both("engine 8 flow: a perm outside permsAllowed is refused before any mint (no pending row)", async (w0) => {
  const w = Object.assign(w0, { minted: [] as string[] });
  const r = await getter(w)(KEY_A, { perms: ["domains.transfer:execute"] });
  assertEquals(r.status, "needs_human");
  assert(r.human.action.includes("can choose only these permissions"), r.human.action);
  assert(r.human.action.includes("not domains.transfer:execute"), r.human.action);
  assertEquals(w.minted, []);
  assertEquals(await w.ledger.load(), []);
}, { git: true });
