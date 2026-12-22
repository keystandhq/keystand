// A step note that describes a new account's first-time screen must also be an optional step (recipes must work from
// sign-up): AgentMail's "Welcome to AgentMail onboarding dialog" note had no step, so a fresh account failed at step 0.
import { assert, assertEquals } from "./_assert.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";

const base = (steps: unknown[]) => ({
  site: "example",
  domains: ["example.com"],
  envVar: "EXAMPLE_API_KEY",
  startUrl: "https://example.com/keys",
  keysPage: "https://example.com/keys",
  steps,
});
const NOTE = "A Welcome onboarding dialog can sit over the page on a new account: close it";
const MINT = [{ action: "click", text: "Create API key", mints: true }, { action: "readKey", prefix: "xk-" }];
const warns = (r: unknown) => lintAny(r, "example")[1].filter((w: string) => w.includes("first-time setup"));

Deno.test("a first-time note with no optional step warns; an optional step (or no such note) does not", () => {
  const noted = [{ action: "click", text: "Create API Key", note: NOTE }, ...MINT];
  assertEquals(warns(base(noted)).length, 1);
  assert(warns(base(noted))[0].startsWith("steps[0].note"));
  const handled = [{ action: "click", text: "Close onboarding", optional: true }, ...noted];
  assertEquals(warns(base(handled)), []);
  assertEquals(warns(base([{ action: "click", text: "Create API Key", note: "Opens the dialog" }, ...MINT])), []);
});
