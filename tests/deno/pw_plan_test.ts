import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { locExpr, planRecipe, toScript } from "../../src/playwright/plan.ts";
import type { RecipeV2 } from "../../src/core/recipe/types.ts";

async function v2s(): Promise<[string, RecipeV2][]> {
  const out: [string, RecipeV2][] = [];
  for await (const e of Deno.readDir(`${ROOT}/recipes/v2`)) {
    if (e.name.endsWith(".json")) {
      out.push([e.name, JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/${e.name}`))]);
    }
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

Deno.test("playwright plan: every shipped v2 recipe maps, with exactly one mint and one readKey", async () => {
  const bad: string[] = [];
  let n = 0;
  for (const [f, r] of await v2s()) {
    if ((r as any).apiSteps || (r as any).create) continue; // API-made keys (polar): no page to drive
    const p = planRecipe(r);
    n++;
    const mints = p.steps.filter((s) => s.op === "mint").length,
      reads = p.steps.filter((s) => s.op === "readKey").length;
    if (mints !== 1 || reads !== 1) bad.push(`${f}: ${mints} mint, ${reads} readKey`);
    assert(p.domains.length > 0 && p.startUrl, f);
  }
  assert(n >= 90, `only ${n} recipes`);
  assertEquals(bad, []);
});

Deno.test("playwright plan: what a recipe uses that the runner cannot do yet is listed, not hidden", async () => {
  const gaps = new Map<string, string[]>();
  for (const [f, r] of await v2s()) {
    for (const u of planRecipe(r).unsupported) gaps.set(u.what, [...(gaps.get(u.what) ?? []), f]);
  }
  // known gaps (2026-12-15): emailed codes, permission checkboxes; anything new must be looked at, not ignored
  const known = ["keystand.gmailCode", "keystand.checkPerms"];
  for (const k of gaps.keys()) {
    assert(known.some((x) => k.startsWith(x)) || /no selector Playwright can use/.test(k), `unexpected gap: ${k}`);
  }
});

Deno.test("playwright plan: selectors become Playwright locators, and the script text is valid JavaScript", async () => {
  const groq = (await v2s()).find(([f]) => f === "groq.json")![1];
  const p = planRecipe(groq);
  assertEquals(p.steps.map((s) => s.op), ["click", "fill", "click", "click", "mint", "readKey"]);
  const first = p.steps[0] as Extract<typeof p.steps[number], { op: "click" }>;
  assertEquals(first.locs[0], { kind: "name", name: "Create API Key" });
  assertEquals(first.locs[1], { kind: "text", text: "Create API Key" });
  assert(locExpr({ kind: "role", role: "button", name: "Go" }) === `page.getByRole("button", { name: "Go" })`);
  const src = toScript(p).replace(/^import .*$/m, "");
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  new AsyncFunction("chromium", "process", src.replace(/^const browser[\s\S]*$/m, "")); // syntax check of the head
  assert(src.includes("getByText") && src.includes("canary: create button located, not clicked"));
});

Deno.test("playwright plan: a frame or shadow chain through CSS hosts is mapped; a host named any other way is reported, not guessed", () => {
  const mk = (selectors: string[][]) =>
    ({
      format: "keystand.recipe/2",
      site: "x",
      domains: ["x.com"],
      startUrl: "https://x.com/",
      steps: [{ type: "click", selectors }],
    }) as unknown as RecipeV2;
  const ok = planRecipe(mk([["iframe#f", "button"]]));
  assertEquals(ok.unsupported.length, 0);
  assertEquals((ok.steps[0] as { locs: unknown[] }).locs, [
    { kind: "chain", hosts: ["iframe#f"], leaf: { kind: "css", css: "button" } },
  ]);
  assertEquals(planRecipe(mk([["aria/Some frame", "button"]])).unsupported.length, 1);
});

Deno.test("playwright plan: a click marked optional (engine 13, first-time setup) keeps its flag, so the runner can skip it", async () => {
  const [, base] = (await v2s()).find(([f]) => f === "groq.json")!;
  const r = JSON.parse(JSON.stringify(base)) as RecipeV2;
  // deno-lint-ignore no-explicit-any
  (r as any).steps.unshift({ type: "click", selectors: [["text/Skip"]], keystand: { optional: true } });
  const p = planRecipe(r);
  const first = p.steps.find((s) => s.op === "click");
  assert(first && first.op === "click" && first.optional === true);
  assert(!p.steps.slice(1).some((s) => s.op === "click" && s.optional), "only the marked step is optional");
});
