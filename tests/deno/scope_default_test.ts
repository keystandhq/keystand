import { renderScope } from "../../src/core/scope.ts";

const recipe = {
  steps: [
    { action: "click", text: "{scope:preset|Read-only}" },
    { action: "click", text: "{scope:org}" },
  ],
};

Deno.test("scope default: used when --scope names nothing", () => {
  const [r, missing] = renderScope(recipe, { org: "personal" });
  if (missing.length) throw new Error("missing: " + missing);
  if ((r as any).steps[0].textRe !== "Read[\\s_\\-]+only") throw new Error(JSON.stringify(r));
});

Deno.test("scope default: a given value wins", () => {
  const [r] = renderScope(recipe, { org: "personal", preset: "Full access" });
  if ((r as any).steps[0].textRe !== "Full[\\s_\\-]+access") throw new Error(JSON.stringify(r));
});

Deno.test("scope default: a name with no default is still missing", () => {
  const [, missing] = renderScope(recipe, {});
  if (missing.join() !== "org") throw new Error("missing: " + missing);
});

Deno.test("scope default inside a textRe keeps the surrounding pattern", () => {
  const [r] = renderScope({ steps: [{ action: "click", textRe: "{scope:preset|Read-only}(?:\\s.*)?" }] }, {
    preset: "full-access",
  });
  if ((r as any).steps[0].textRe !== "Full[\\s_\\-]+access(?:\\s.*)?".replace("Full", "full")) {
    throw new Error(JSON.stringify(r));
  }
});
