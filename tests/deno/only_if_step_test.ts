// Engine 14, step.onlyIf: a click or fill that runs only while the page says one of its phrases (Google AI Studio: the
// first Cloud project is made only when the dialog says there is none). Only before the mint; never the mint itself.
import { assert, assertEquals } from "./_assert.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { minEngineFor } from "../../src/core/recipe/features.ts";
import { planRecipe } from "../../src/playwright/plan.ts";

const base = (steps: unknown[]) => ({
  site: "example",
  domains: ["example.com"],
  envVar: "EXAMPLE_API_KEY",
  startUrl: "https://example.com/keys",
  keysPage: "https://example.com/keys",
  steps,
});
const SETUP = [
  { action: "click", text: "Create a new project", onlyIf: "No Cloud Projects Available" },
  {
    action: "fill",
    selector: "input[name='org']",
    value: "Independent",
    optional: true,
    onlyIf: ["No projects", "None yet"],
  },
];
const MINT = [{ action: "click", text: "Create key", mints: true }, { action: "readKey", prefix: "AQ." }];
const errs = (r: unknown) => lintAny(r, "example")[0].filter((e: string) => e.includes("onlyIf"));

Deno.test("onlyIf before the mint lints, needs engine 14, round-trips v1/v2 and reaches the plan", () => {
  const r = base([...SETUP, ...MINT]);
  assertEquals(errs(r), []);
  assertEquals(minEngineFor(r), 14);
  const v2 = v1ToV2(r);
  assertEquals(errs(v2), []);
  assertEquals(minEngineFor(v2), 14);
  assertEquals(v2ToV1(v2), r);
  // deno-lint-ignore no-explicit-any
  const steps = planRecipe(v2 as any).steps as any[];
  assertEquals(steps[0].onlyIf, ["No Cloud Projects Available"]);
  assertEquals(steps[1].onlyIf, ["No projects", "None yet"]);
  assertEquals(steps[1].optional, true);
  assertEquals(steps[2].onlyIf, undefined);
});

Deno.test("onlyIf is refused on the mint, after the mint, and for anything but plain phrases", () => {
  assert(errs(base([{ action: "click", text: "Create key", mints: true, onlyIf: "No projects" }, MINT[1]])).length);
  assert(errs(base([...MINT, { action: "click", text: "Done", onlyIf: "No projects" }])).length);
  for (
    const bad of ["", "ab", "x".repeat(81), "<b>none</b>", "{label}", 7, [], [
      "a phrase",
      "b phrase",
      "c phrase",
      "d phrase",
      "e phrase",
    ]]
  ) {
    assert(errs(base([{ action: "click", text: "Create a new project", onlyIf: bad }, ...MINT])).length, String(bad));
  }
  // v2: not on the mint customStep either
  const v2 = v1ToV2(base([...SETUP, ...MINT])) as { steps: Record<string, unknown>[] };
  // deno-lint-ignore no-explicit-any
  (v2.steps[2] as any).parameters.onlyIf = "No projects";
  assert(lintAny(v2, "example")[0].length > 0);
});

Deno.test("a recipe without onlyIf keeps its old engine", () => {
  assert(minEngineFor(base(MINT)) < 14);
});
