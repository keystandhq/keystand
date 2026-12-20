// Engine 15: revoke.method "auto" and keyParts are in ENGINE_FEATURES (not NEXT_ENGINE_FEATURES), need engine 15, and
// are served only to an engine >= 15. When engine 16 work lands, this file's numbers stay (they are the engine 15 rows).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import {
  ENGINE_FEATURES,
  minEngineFor,
  NEXT_ENGINE_FEATURES,
  publishGate,
  recipeMinEngine,
  REVOKE_AUTO_ENGINE,
  TWO_PART_ENGINE,
  UNGATED,
} from "../../src/core/recipe/features.ts";

const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const withRevoke = (rv: any) => ({ ...structuredClone(FULL), revoke: rv });
const withParts = () => ({
  ...structuredClone(FULL),
  keyParts: [{ name: "id", envVar: "X_KEY_ID", near: "Key ID" }, { name: "secret", envVar: "X_KEY" }],
});

Deno.test("engine 15: ENGINE is at least 15 here and the same number in the extension", async () => {
  assert(ENGINE >= 15);
  assert(
    new RegExp(`^const ENGINE = ${ENGINE};`, "m").test(await Deno.readTextFile(`${ROOT}/extension/background.js`)),
  );
});

Deno.test("engine 15: the rows moved into ENGINE_FEATURES; nothing is waiting in NEXT_ENGINE_FEATURES", () => {
  const rows15 = ENGINE_FEATURES.filter((r) => r.engine === 15).flatMap((r) => r.paths);
  for (
    const p of ["revoke.method", "revoke.words", "revoke.verify", "revoke.recorded", "revoke.emailConfirm", "keyParts"]
  ) {
    assert(rows15.includes(p), `${p} is gated at 15`);
    assert(!UNGATED.includes(p), `${p} is not on UNGATED`);
  }
  assertEquals(NEXT_ENGINE_FEATURES.filter((r) => r.engine <= ENGINE), []);
});

Deno.test("engine 15: method auto and keyParts need engine 15 and are refused under a cap of 14", () => {
  for (const r of [withRevoke({ method: "auto" }), withParts()]) {
    assertEquals(recipeMinEngine(r), 15);
    assert(publishGate(r, 15) === 15);
    let threw = "";
    try {
      publishGate(r, 14);
    } catch (e) {
      threw = (e as Error).message;
    }
    assert(/needs engine 15/.test(threw), threw);
  }
  assertEquals([REVOKE_AUTO_ENGINE, TWO_PART_ENGINE], [15, 15]);
  assert(minEngineFor(withRevoke({ rowButton: "Delete", confirmButton: "Delete key" })) < 15);
});
