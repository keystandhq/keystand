// Engine 13, step.optional: a new account's first-time setup step (Axiom's "New organization", 2026-12-15 Windows run)
// that runs when its control is there and is skipped when it isn't. Only before the mint; never the mint itself.
import { assert, assertEquals } from "./_assert.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { minEngineFor } from "../../src/core/recipe/features.ts";

const base = (steps: unknown[]) => ({
  site: "example",
  domains: ["example.com"],
  envVar: "EXAMPLE_API_KEY",
  startUrl: "https://example.com/keys",
  keysPage: "https://example.com/keys",
  steps,
});
const SETUP = [
  { action: "fill", selector: "input[name='orgName']", value: "Keystand", optional: true },
  { action: "click", text: "Create org", optional: true },
];
const MINT = [{ action: "click", text: "Create API key", mints: true }, { action: "readKey", prefix: "xk-" }];
const errs = (r: unknown) => lintAny(r, "example")[0].filter((e: string) => e.includes("optional"));

Deno.test("setup steps before the mint may be optional, and need engine 13 (v1 and v2)", () => {
  const r = base([...SETUP, ...MINT]);
  assertEquals(errs(r), []);
  assertEquals(minEngineFor(r), 13);
  const v2 = v1ToV2(r);
  assertEquals(errs(v2), []);
  assertEquals(minEngineFor(v2), 13);
  assertEquals(v2ToV1(v2), r); // round trip keeps the flag
});

Deno.test("optional is refused on the mint, after the mint, and as anything but true", () => {
  assert(errs(base([{ action: "click", text: "Create API key", mints: true, optional: true }, MINT[1]])).length);
  assert(errs(base([...MINT, { action: "click", text: "Done", optional: true }])).length);
  assert(errs(base([{ action: "click", text: "Create org", optional: false }, ...MINT])).length);
});

Deno.test("a recipe without optional steps still needs only its old engine", () => {
  assert(minEngineFor(base(MINT)) < 13);
});
