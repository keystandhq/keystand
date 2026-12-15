// Playwright-only selector syntax is refused by lint: the engine runs CSS (document.querySelector), so ":has-text"
// matched nothing (WeatherAPI's revoke row button, found live 2026-12-15).
import { notCssProblem, rowSelectorProblem } from "../../src/core/recipe/lint_v1.ts";

Deno.test("lint: Playwright-only selectors are not CSS", () => {
  for (const s of ["button:has-text('Delete')", "text=Create", "div >> button", "button:visible", ":text('Go')"]) {
    if (!notCssProblem(s)) throw new Error(`should refuse ${s}`);
  }
  for (const s of ["button[onclick^='akDelete']", "[role='dialog'] button", "input:has(+ label)", "code.ak-key"]) {
    if (notCssProblem(s)) throw new Error(`should accept ${s}`);
  }
  if (!rowSelectorProblem("button:has-text('Delete')")) throw new Error("row selector too");
});
