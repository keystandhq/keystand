import { assert, assertEquals } from "./_assert.ts";
import { compilePhases, lintPhases, splitPhases } from "../../src/core/recipe/phases.ts";
import { canonical } from "../../src/core/pyjson.ts";

const dir = new URL("../../recipes/", import.meta.url);
const read = async (p: string) => JSON.parse(await Deno.readTextFile(new URL(p, dir)));
// deno-lint-ignore no-explicit-any
const daytona = async (): Promise<any> => splitPhases(await read("daytona.json"));

Deno.test("phases: splitting a recipe and compiling it back gives the same recipe, for the whole library", async () => {
  for await (const f of Deno.readDir(dir)) {
    if (!f.name.endsWith(".json")) continue;
    const r = await read(f.name);
    if (!Array.isArray(r.steps)) continue;
    const back = compilePhases(splitPhases(r));
    for (const k of ["signIn", "revoke"]) if (r[k] === null) back[k] = null;
    assertEquals(canonical(back), canonical(r), f.name);
  }
});

Deno.test("phases: every recipe written in phases is valid and its flat recipe is up to date", async () => {
  for await (const f of Deno.readDir(new URL("phases/", dir))) {
    const p = await read(`phases/${f.name}`);
    assertEquals(lintPhases(p, f.name.slice(0, -5)), [], f.name);
    assertEquals(canonical(compilePhases(p)), canonical(await read(f.name)), f.name);
  }
});

Deno.test("phases: sign-up notes and delete-account steps never reach the compiled recipe", async () => {
  const p = await daytona();
  p.phases.signUp.screens = ["SIGNUP-ONLY"];
  p.phases.deleteAccount = { status: "mapped", url: "https://app.daytona.io/x", steps: ["DELETE-ONLY"] };
  const out = JSON.stringify(compilePhases(p));
  assert(!out.includes("SIGNUP-ONLY") && !out.includes("DELETE-ONLY") && !out.includes("deleteAccount"));
});

Deno.test("phases: what the lint refuses", async () => {
  const bad = async (change: (ph: Record<string, unknown>) => void, say: string) => {
    const p = await daytona();
    change(p.phases);
    assert(lintPhases(p, "daytona").some((e) => e.includes(say)), say);
  };
  await bad((ph) => delete ph.deleteAccount, "deleteAccount: missing");
  await bad((ph) => ph.onboarding = [{ action: "click", text: "Skip" }], "say which screen");
  await bad(
    (ph) => ph.deleteAccount = { status: "mapped", url: "https://evil.example/x", steps: ["a"] },
    "on the recipe's domains",
  );
  await bad((ph) => ph.deleteAccount = { status: "not-offered" }, "say where you looked");
  await bad((ph) => ph.create = (ph.create as { mints?: boolean }[]).map(({ mints: _, ...s }) => s), "mint");
  await bad((ph) => ph.signUp = { screens: [`signed up as someone@${"realmail"}.com`] }, "no real email");
});
