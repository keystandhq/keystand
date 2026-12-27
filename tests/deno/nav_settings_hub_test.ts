// SETTINGS_HUB (on in the product since 1.1.5): lint's settings-hub exception. ONLY the exact label "Settings & Members" (or
// "Settings and Members") as a step's words passes; every other risky word still refuses, and a selector is never excepted.
// Switched off (the test seam navFlagsOff), the old rule holds: "Settings & Members" is a risky area.
import { assert, assertEquals } from "./_assert.ts";
import { wordRules } from "../../src/core/recipe/lint_v1.ts";
import { navFlagsOff } from "../../src/playwright/nav_flags.ts";

const run = (t: string, where = "steps[0].text") => {
  const c = { E: [] as string[], W: [] as string[] };
  wordRules(c as never, [[where, t]], (w) => w.endsWith("selector"));
  return c.E;
};

Deno.test("settings hub: switched off, refused (the rule before 1.1.5)", () => {
  navFlagsOff.add("SETTINGS_HUB");
  try {
    assertEquals(run("Settings & Members").length, 1);
  } finally {
    navFlagsOff.delete("SETTINGS_HUB");
  }
});

Deno.test("settings hub: on by default, only the exact hub label passes", () => {
  assertEquals(run("Settings & Members"), []);
  assertEquals(run("settings and members"), []);
  for (
    const t of [
      "Members",
      "Invite members",
      "Settings & Members & Billing",
      "Settings & Members invite",
      "Billing",
      "Sign out",
      "Delete account",
    ]
  ) assert(run(t).length >= 1, t);
  assert(
    run("button:text-is('Settings & Members')", "steps[0].selector").length >= 1,
    "a selector is never excepted",
  );
});

Deno.test("settings hub: lint v2 keeps the same one exception (a converted Typebot step), and nothing else", async () => {
  const { lintV2 } = await import("../../src/core/recipe/lint_v2.ts");
  const { v1ToV2 } = await import("../../src/core/recipe/convert.ts");
  const reg = JSON.parse(await Deno.readTextFile(new URL("../../sites/registry.json", import.meta.url)));
  const recipe = (text: string) => ({
    site: "typebot",
    domains: ["typebot.com", "typebot.io"],
    envVar: "TYPEBOT_API_KEY",
    startUrl: "https://app.typebot.com/typebots",
    keysPage: "https://app.typebot.com/typebots",
    steps: [
      { action: "click", selector: null, text },
      { action: "click", selector: "[role=dialog] button[type=submit]", mints: true },
      { action: "readKey", selector: "[role=dialog] input.pr-14" },
    ],
    check: { url: "https://app.typebot.com/api/v1/workspaces", header: "Authorization", value: "Bearer {key}" },
    revoke: { rowButton: "Delete", confirmButton: "Delete", rowText: "{label}" },
  });
  const risky = (text: string) =>
    lintV2(v1ToV2(recipe(text)), "typebot", { registry: reg, tier: "verified" })[0].filter((e: string) =>
      e.includes("risky")
    );
  assertEquals(risky("Settings & Members"), []);
  assert(risky("Invite members").length >= 1);
  navFlagsOff.add("SETTINGS_HUB");
  try {
    assert(risky("Settings & Members").length >= 1);
  } finally {
    navFlagsOff.delete("SETTINGS_HUB");
  }
});
