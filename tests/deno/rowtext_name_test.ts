import { renderRowText, rowTextProblem } from "../../src/core/recipe/lint_v1.ts";
import { assertEquals } from "./_assert.ts";

Deno.test("rowText: {label} alone is allowed (a site that shows only the key's name)", () => {
  assertEquals(rowTextProblem("{label}"), null);
  assertEquals(renderRowText("{label}", "keystand-npm-ab12", "irrelevant"), "keystand-npm-ab12");
});

Deno.test("rowText: still needs {label} once, at most one {lastN}, nothing else", () => {
  assertEquals(rowTextProblem("{label}({last4})"), null);
  assertEquals(rowTextProblem("{last4}") !== null, true);
  assertEquals(rowTextProblem("{label}{label}") !== null, true);
  assertEquals(rowTextProblem("{label} {last3}{last4}") !== null, true);
  assertEquals(rowTextProblem("{label} {other}") !== null, true);
  assertEquals(renderRowText("{label}({last3})", "k1", "abcdefg"), "k1(efg)");
});
