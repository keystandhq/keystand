// Engine 7 / 9 recipe fields, carried over from tests/test_engine7.py when the Python build was removed: revoke
// confirmType and readKey.reveal lint, the engine gate (an older extension silently drops them, so the job is
// refused), the library uses them, the get job's key regex comes from the pattern catalog. Pure functions.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import { keyRegexFor } from "../../src/helper/phase4.ts";

allowTestRoots();
const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const recipe = (rv: Record<string, unknown> = {}) => {
  const r = structuredClone(FULL);
  r.revoke = { rowButton: "Delete", confirmButton: "Delete", ...rv };
  return r;
};
const errs = (r: unknown) => lintV1(r, "example")[0];
const withReveal = (rv: unknown) => {
  const r = recipe();
  r.steps.find((s: any) => s.action === "readKey").reveal = rv;
  return r;
};

Deno.test("confirmType: lint (a fixed word or the key's own name, needs a confirmButton) and engine 7", () => {
  for (const ok of ["{label}", "{siteLabel}", "DELETE", "Delete", "delete it", "revoke API key"]) {
    assertEquals(errs(recipe({ confirmType: ok })), [], ok);
  }
  for (
    const bad of [
      "delete 2 keys",
      "a  b",
      "one two three four five six seven",
      "DELETE!",
      "x".repeat(21),
      "{name}",
      "",
      3,
      "someone@example.com",
    ]
  ) {
    assert(errs(recipe({ confirmType: bad })).some((x: string) => x.includes("confirmType")), String(bad));
  }
  assert(
    errs(recipe({ confirmType: "DELETE", confirmButton: null })).some((x: string) =>
      x.includes("needs a confirmButton")
    ),
  );
  assertEquals(recipeMinEngine(recipe({ confirmType: "DELETE" })), 7);
  assert(recipeMinEngine(recipe()) < 7);
});

Deno.test("readKey.reveal: lint, only on readKey, and engine 9 (v1 field or v2 parameter)", () => {
  for (
    const ok of [{ text: "Show API key" }, { text: ["Show", "Reveal"] }, { selector: "button[aria-label=Reveal]" }]
  ) {
    assertEquals(errs(withReveal(ok)), [], JSON.stringify(ok));
    assertEquals(recipeMinEngine(withReveal(ok)), 9);
  }
  for (
    const bad of [{}, { text: "Show", selector: "b" }, { href: "x" }, "Show", { text: "Delete key" }, {
      text: "Billing",
    }, { selector: "a, b" }]
  ) assert(errs(withReveal(bad)).some((x: string) => x.includes("reveal")), JSON.stringify(bad));
  const r = recipe();
  r.steps[0].reveal = { text: "Show" };
  assert(errs(r).some((x: string) => x.includes("unknown field 'reveal'")));
  const v2: any = {
    steps: [{ type: "customStep", name: "keystand.readKey", parameters: { reveal: { text: "Show" } } }],
  };
  assertEquals(recipeMinEngine(v2), 9);
  v2.steps[0].parameters = {};
  assert(recipeMinEngine(v2) < 9);
});

Deno.test("the library uses the engine 7 fields where the sites need them", async () => {
  const lib: Record<string, any> = {};
  for await (const f of Deno.readDir(`${ROOT}/recipes`)) {
    if (f.isFile && f.name.endsWith(".json")) {
      lib[f.name.slice(0, -5)] = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/${f.name}`));
    }
  }
  assertEquals(lib.algolia.revoke.confirmType, "DELETE");
  assertEquals(lib.fireworks.revoke.confirmType, "{siteLabel}");
  assert("reveal" in lib.firecrawl.steps.find((s: any) => s.action === "readKey"));
  assertEquals(lib.langfuse.steps.find((s: any) => s.action === "readKey").prefix, "sk-lf-");
});

Deno.test("the get job's key regex comes from the pattern catalog, only when it agrees with the recipe's prefix", async () => {
  const groq = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`));
  const h: any = { o: { repo: ROOT } };
  assertEquals(await keyRegexFor(h, "groq", groq), "(?:gsk_[A-Za-z0-9]{52})");
  assert(!(await keyRegexFor(h, "no-such-site", { steps: [{ action: "readKey", prefix: "zz_" }] })));
  assertEquals(await keyRegexFor(h, "groq", { steps: [{ action: "readKey", prefix: "zz_" }] }), null);
});
