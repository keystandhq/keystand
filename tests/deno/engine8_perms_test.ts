// Engine 8: permsAllowed + the checkPerms step (permission checkboxes from `get --perm`). TS lint v1/v2, the
// v1 <-> v2 conversion, minEngine, the shared (scrubbed) copy and what a minted key is recorded with, each checked
// against the Python build's answers (goldens, or the other tests) where Python had the rule. Engine behaviour on fixture pages:
// tests/checkperms.test.js.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, FIX, readJson, ROOT } from "./_helpers.ts";
import { frozenAll, frozenEach } from "./_frozen.ts";
import { golden } from "./_golden.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintV2, type Registry } from "../../src/core/recipe/lint_v2.ts";
import { normalizeV1, roundTrips, v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";
import { jobMinEngine } from "../../src/helper/sitekeys.ts";
import { Flow } from "../../src/helper/flow.ts";
import { allowedOf } from "../../src/core/perms.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG: Registry = await readJson(`${ROOT}/sites/registry.json`);
const ALLOWED = ["domains.domain:read", "domains.domain:create", "domains.dns:update"];

async function variants(): Promise<[string | null, Obj][]> {
  const base: Obj = await readJson(`${FIX}/good/full.json`);
  const v = (o: Obj = {}, step: Obj | null = {}, at = 1): [string | null, Obj] => {
    const r = structuredClone(base);
    if (step) r.steps.splice(at, 0, { action: "checkPerms", ...step });
    return [null, { ...r, permsAllowed: ALLOWED, perms: ["domains.domain:read"], ...o }];
  };
  const two = v()[1];
  two.steps.splice(1, 0, { action: "checkPerms" });
  const out: [string | null, Obj][] = [
    v(),
    v({}, { scope: "#scopes .perm-list", note: "the list" }),
    v({ permsAllowed: undefined }),
    v({ perms: undefined }),
    v({ perms: ["domains.transfer:execute"] }),
    v({ permsAllowed: ["domains.*:read"], perms: undefined }),
    v({ permsAllowed: ["Bad Label"], perms: undefined }),
    v({ permsAllowed: ["a", "a"], perms: undefined }),
    v({ permsAllowed: [], perms: undefined }),
    v({ permsAllowed: "domains.dns:update", perms: undefined }),
    v({}, {}, 4),
    v({}, { scope: "x".repeat(201) }),
    v({}, { scope: '[data-account="someone@example.com"]' }),
    v({}, { label: "x" }),
    v({}, null),
    [null, two],
  ];
  return out.map(([s, r]) => [s, JSON.parse(JSON.stringify(r))]);
}

Deno.test("engine 8: lint_v1 == the Python build's lint_recipe (frozen) on every checkPerms variant", async () => {
  const c = await variants();
  const py_ = await frozenAll<[string[], string[]][]>("engine8_perms_test", "lintobj", c);
  c.forEach(([site, r], i) => assertEquals(lintV1(r, site), py_[i], `#${i} ${JSON.stringify(r.steps[1])}`));
  assertEquals(lintV1(c[0][1])[0], []);
  assertEquals(lintV1(c[1][1])[0], []);
  assert(lintV1(c[2][1])[0].some((e) => e.includes("checkPerms needs permsAllowed")));
  assert(lintV1(c[10][1])[0].some((e) => e.includes("checkPerms must come before the mints step")));
  assert(lintV1(c[14][1])[0].some((e) => e.includes("permsAllowed: only with a checkPerms step")));
  assert(lintV1(c[15][1])[0].some((e) => e.includes("at most one checkPerms step (found 2)")));
});

Deno.test("engine 8: minEngine 8 in TS and Python (v1, v2 jobs); nothing else in the library moves", async () => {
  const c = (await variants()).map(([, r]) => r);
  const gd = await readJson(`${ROOT}/recipes/godaddy.json`);
  const all = [...c, gd];
  const py_ = await frozenEach<number>("engine8_perms_test", "minengine", all);
  assert(py_.slice(0, c.length).every((x) => x !== undefined), "every fixed variant has a frozen answer");
  all.forEach((r, i) => py_[i] !== undefined && assertEquals(recipeMinEngine(r), py_[i], `#${i}`));
  assertEquals(recipeMinEngine(gd), 8);
  assertEquals(jobMinEngine(gd), 8);
  assertEquals(jobMinEngine(await readJson(`${ROOT}/recipes/v2/godaddy.json`)), 8);
  for await (const f of Deno.readDir(`${ROOT}/recipes`)) {
    if (!f.name.endsWith(".json") || f.name === "godaddy.json") continue;
    const rr = await readJson(`${ROOT}/recipes/${f.name}`);
    // engine-9 fields (readKey.reveal, and since D40 revoke.nativeConfirm / check.bodyType / check.headers); nothing else reaches 8
    const nine = ['"reveal"', '"nativeConfirm"', '"bodyType"', '"headers"'].some((k) => JSON.stringify(rr).includes(k));
    // engine-10 fields (click.capturePrompt, readKey.existing: comet, twelvedata)
    const ten = ['"capturePrompt"', '"existing"'].some((k) => JSON.stringify(rr).includes(k));
    // engine-13 field (step.optional: a new account's setup steps; axiom)
    const thirteen = JSON.stringify(rr).includes('"optional"');
    const me = recipeMinEngine(rr);
    assert(
      me < 8 || (me === 9 && nine) || (me === 10 && ten) ||
        (me === 12 && (f.name === "maptiler.json" || rr.revoke?.mode === "page")) ||
        (me === 13 && thirteen) ||
        (me === 14 && /"(expire|goneStatus|inlineConfirm|overlayConfirm|rowOpen|after)"/.test(JSON.stringify(rr))) ||
        (me === 15 && /"(method|emailConfirm|keyParts)"/.test(JSON.stringify(rr))) ||
        (me === 16 && (Array.isArray(rr.revoke?.openVia) || rr.revoke?.panel === true)),
      f.name,
    );
  }
});

Deno.test("engine 8: godaddy v1 -> v2 -> v1 keeps checkPerms; v2 lint accepts it and refuses a bad scope", async () => {
  const r = await readJson(`${ROOT}/recipes/godaddy.json`);
  assert(roundTrips(r));
  const v2 = v1ToV2(r);
  assertEquals(v2ToV1(v2), normalizeV1(r));
  assertEquals(lintV2(v2, "godaddy", { registry: REG, tier: "verified" })[0], []);
  assertEquals(v2, await readJson(`${ROOT}/recipes/v2/godaddy.json`), "recipes/v2/godaddy.json is up to date");
  const cp = v2.steps.find((s: Obj) => s.name === "keystand.checkPerms");
  assert(cp, "a keystand.checkPerms step");
  cp.parameters.scope = "a://b";
  assert(lintV2(v2, "godaddy", { registry: REG })[0].some((e) => e.includes(".scope: no emails")));
  cp.parameters = { scope: "#x", extra: 1 };
  assert(lintV2(v2, "godaddy", { registry: REG })[0].some((e) => e.includes("extra")));
});

Deno.test("engine 8: shared (scrubbed) recipes keep permsAllowed, perms and the step, same as Python", async () => {
  const rs = [await readJson(`${ROOT}/recipes/godaddy.json`)];
  const [py_] = await frozenEach<Obj>("engine8_perms_test", "scrub", rs);
  if (py_ !== undefined) assertEquals(scrubRecipe(rs[0]), py_); // godaddy.json unchanged since the freeze
  assertEquals(scrubRecipe(rs[0]).permsAllowed.length, 11);
  assert(scrubRecipe(rs[0]).steps.some((s: Obj) => s.action === "checkPerms"));
  assert(scrubRecipe(v1ToV2(rs[0])).steps.some((s: Obj) => s.name === "keystand.checkPerms"));
});

Deno.test("engine 8: what a new key is recorded with (= the get job's perms) == the Python build's new_key_perms (golden)", async () => {
  const rec = { perms: ["domains.domain:read", "domains.dns:update"], permsAllowed: ALLOWED };
  const cases: [Obj | null, string[], Obj | null][] = [
    [rec, [], null],
    [rec, ["domains.domain:create"], null],
    [rec, ["domains.dns:update"], { project: "p1" }],
    [{ perms: ["domains.domain:read"] }, ["domains.dns:update"], null], // no permsAllowed: today's rule
    [{ permsAllowed: ["domains.*"] }, ["domains.dns:update"], null], // invalid list: ignored
    [null, ["r2:read"], null],
  ];
  const want = await golden("engine8/new-key-perms");
  assertEquals(cases.map(([r, p, s]) => Flow.newKeyPerms(r, p, s as any)), want);
  assertEquals(want[1], { perms: ["domains.domain:create"], scope: {}, source: "recipe" });
  assertEquals(allowedOf(rec), [...ALLOWED].sort());
  assertEquals(allowedOf({ permsAllowed: ["a", "b*"] }), null);
});
