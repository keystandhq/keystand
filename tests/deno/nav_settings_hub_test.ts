// navmodel-engine (dev branch only): lint's opt-in settings-hub exception. Without the marker file NAV_SETTINGS_HUB a click on
// "Settings & Members" is a risky area (the product rule); with it, ONLY that exact label passes, and every other risky word still refuses.
import { assert, assertEquals } from "./_assert.ts";
import { wordRules } from "../../src/core/recipe/lint_v1.ts";

const MARK = new URL("../../../navmodel/s5/run/NAV_SETTINGS_HUB", import.meta.url).pathname;
const run = (t: string, where = "steps[0].text") => {
  const c = { E: [] as string[], W: [] as string[] };
  wordRules(c as never, [[where, t]], (w) => w.endsWith("selector"));
  return c.E;
};
const had = (() => {
  try {
    Deno.statSync(MARK);
    return true;
  } catch {
    return false;
  }
})();

Deno.test("settings hub: refused without the marker (product rule unchanged)", () => {
  if (had) Deno.removeSync(MARK);
  try {
    assertEquals(run("Settings & Members").length, 1);
  } finally {
    if (had) Deno.writeTextFileSync(MARK, "");
  }
});

Deno.test("settings hub: with the marker only the exact hub label passes", () => {
  Deno.mkdirSync(new URL(".", `file://${MARK}`).pathname, { recursive: true });
  if (!had) Deno.writeTextFileSync(MARK, "");
  try {
    assertEquals(run("Settings & Members"), []);
    assertEquals(run("settings and members"), []);
    for (
      const t of ["Members", "Invite members", "Settings & Members & Billing", "Billing", "Sign out", "Delete account"]
    ) assert(run(t).length >= 1, t);
    assert(
      run("button:text-is('Settings & Members')", "steps[0].selector").length >= 1,
      "a selector is never excepted",
    );
  } finally {
    if (!had) Deno.removeSync(MARK);
  }
});
