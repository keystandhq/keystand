// The engine-gating table (src/core/recipe/features.ts): one derivation for the feed stamp, the
// job gate and the dryrun listing. These tests pin the properties that keep "UI drift is fixed by
// recipe data" safe: an old extension refuses a recipe instead of silently dropping a field it
// never learned (the readKey.reveal lesson: an engine-8 extension captured a masked display as a
// real key). Placeholder keys only.
import { assert, assertEquals } from "./_assert.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import {
  ENGINE_FEATURES,
  minEngineFor,
  publishGate,
  recipeMinEngine,
  UNGATED,
} from "../../src/core/recipe/features.ts";
import {
  ACCOUNT_KEYS,
  CHECK_KEYS,
  EMAIL_VERIFY_KEYS,
  EXPIRY_KEYS,
  REVEAL_KEYS,
  REVOKE_KEYS,
  SIGNIN_EMAIL_KEYS,
  SIGNIN_KEYS,
  STEP_KEYS,
  TOP_KEYS,
  VERIFIED_KEYS,
} from "../../src/core/recipe/lint_v1.ts";
import { CUSTOM_PARAMS, EXTRA_KEYS, STEP_KEYS_V2, TOP_KEYS_V2 } from "../../src/core/recipe/lint_v2.ts";

const ROOT = new URL("../../", import.meta.url).pathname;

Deno.test("features: every row is within [2, ENGINE] and paths look sane", () => {
  for (const row of ENGINE_FEATURES) {
    assert(row.engine >= 2, `${row.name}: engine ${row.engine} below the v1 floor 2`);
    assert(row.engine <= ENGINE, `${row.name}: engine ${row.engine} above ENGINE ${ENGINE} (missing bump?)`);
    for (const p of row.paths) assert(/^[a-zA-Z]+(\[\])?(\.[a-zA-Z]+(\[\])?)*$/.test(p), `bad path ${p}`);
  }
});

Deno.test("features: readKey.reveal gates engine 9 (v1 field and v2 parameters)", () => {
  const v1 = { site: "x", domains: ["x.com"], steps: [{ action: "readKey", prefix: "sk_" }] };
  assertEquals(recipeMinEngine(v1), 2); // domains only
  (v1.steps[0] as Record<string, unknown>).reveal = { scope: "dialog" };
  assertEquals(recipeMinEngine(v1), 9);

  const v2 = {
    format: "keystand.recipe/2",
    site: "x",
    version: 1,
    steps: [{ type: "keystand.readKey", parameters: { prefix: "sk_", reveal: { scope: "row" } } }],
  };
  assertEquals(minEngineFor(v2), 9);

  const v2plain = {
    format: "keystand.recipe/2",
    site: "x",
    version: 1,
    steps: [{ type: "keystand.readKey", parameters: { prefix: "sk_" } }],
  };
  assertEquals(minEngineFor(v2plain), 6); // v2 format floor, no content gate
});

Deno.test("features: minEngineFor on a v1 recipe equals recipeMinEngine", () => {
  const v1 = { site: "x", domains: ["x.com"], revoke: { rowText: "{label}" } };
  assertEquals(minEngineFor(v1), recipeMinEngine(v1));
  assertEquals(minEngineFor(null), 1);
});

Deno.test("features: the table covers every lint-known field (gated or whitelisted)", () => {
  const universe = new Set<string>();
  for (const k of TOP_KEYS) universe.add(k);
  for (const k of TOP_KEYS_V2) universe.add(k);
  for (const fields of Object.values(STEP_KEYS)) for (const f of fields) universe.add(`steps[].${f}`);
  for (const fields of Object.values(STEP_KEYS_V2)) for (const f of fields) universe.add(`steps[].${f}`);
  for (const fields of Object.values(CUSTOM_PARAMS)) for (const f of fields) universe.add(`steps[].${f}`);
  for (const f of EXTRA_KEYS) universe.add(`steps[].${f}`);
  for (const f of REVEAL_KEYS) universe.add(`steps[].readKey.reveal.${f}`);
  for (const k of CHECK_KEYS) universe.add(`check.${k}`);
  for (const k of REVOKE_KEYS) universe.add(`revoke.${k}`);
  for (const k of SIGNIN_KEYS) universe.add(`signIn.${k}`);
  for (const k of SIGNIN_EMAIL_KEYS) universe.add(`signIn.${k}`);
  for (const k of EXPIRY_KEYS) universe.add(`expiry.${k}`);
  for (const k of ACCOUNT_KEYS) universe.add(`account.${k}`);
  for (const k of VERIFIED_KEYS) universe.add(`verified.${k}`);
  for (const k of EMAIL_VERIFY_KEYS) universe.add(`emailVerify.${k}`);

  const gated = new Set(ENGINE_FEATURES.flatMap((r) => r.paths));
  const missing = [...universe].filter((p) => !gated.has(p) && !UNGATED.includes(p));
  assertEquals(missing, [], `lint-known fields with neither a gate nor a whitelist row`);
});

Deno.test("features: ENGINE matches extension/background.js (the bump rule's other half)", async () => {
  const js = await Deno.readTextFile(`${ROOT}extension/background.js`);
  const m = js.match(/const ENGINE = (\d+);/);
  assert(m, "extension/background.js ENGINE constant not found");
  assertEquals(Number(m[1]), ENGINE, "src/core/resolve.ts and extension/background.js disagree on ENGINE");
});

Deno.test("features: publishGate refuses a recipe the cap cannot run, stamps the rest", () => {
  const reveal = {
    site: "x",
    domains: ["x.com"],
    steps: [{ action: "readKey", prefix: "sk_", reveal: { scope: "dialog" } }],
  };
  try {
    publishGate(reveal, 8);
    throw new Error("publishGate should have refused an engine-9 recipe at cap 8");
  } catch (e) {
    assert(String((e as Error).message).includes("needs engine 9"), String(e));
  }
  assertEquals(publishGate(reveal, 9), 9);
  assertEquals(publishGate({ site: "x", domains: ["x.com"] }, 9), 2);
});

Deno.test("features: every repo recipe is publishable at ENGINE (no silent over-gate)", async () => {
  const jsons: string[] = [];
  const collect = (dir: string) => {
    for (const e of Deno.readDirSync(dir)) {
      if (e.isFile && e.name.endsWith(".json")) jsons.push(`${dir}/${e.name}`);
    }
  };
  collect(`${ROOT}recipes/v2`);
  for (const p of jsons) {
    const r = JSON.parse(await Deno.readTextFile(p));
    const need = minEngineFor(r);
    assert(need <= ENGINE, `${p} needs engine ${need} > ENGINE ${ENGINE}`);
  }
});
