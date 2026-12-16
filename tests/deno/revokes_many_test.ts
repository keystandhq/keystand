import { assertEquals } from "./_assert.ts";
import { revokesMany } from "../../src/core/patterns.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";

Deno.test("a control that revokes, deletes or resets more than one key is recognised", () => {
  for (
    const t of [
      "Revoke all",
      "Revoke Access Tokens",
      "Delete all",
      "Reset keys",
      "Delete all API keys",
      "Revoke all tokens",
      "  revoke\n access   tokens ",
      "Delete 3 keys",
      "Remove selected keys",
      "Invalidate all sessions",
      "Rotate API keys",
      "Delete every token",
    ]
  ) assertEquals(revokesMany(t), true, t);
});

Deno.test("one key's own controls are not bulk", () => {
  for (
    const t of [
      "Delete",
      "Revoke",
      "Delete key",
      "Delete API key",
      "Revoke key",
      "Revoke API key…",
      "Delete ks-muse-2356",
      "Delete secret key",
      "Yes, irreversibly delete this API key",
      "Revoke access",
      "Delete token",
      "DELETE KEY",
      "Delete [KEY]",
      "Remove",
      "Manage API Keys Create and revoke keys",
      "API keys",
      "Key actions",
      "",
    ]
  ) assertEquals(revokesMany(t), false, t);
});

Deno.test("lint: a recipe whose revoke presses a bulk control is refused", () => {
  const recipe = (confirmButton: string) => ({
    site: "demo",
    kind: "browser",
    domains: ["demo.test"],
    envVar: "DEMO_API_KEY",
    startUrl: "https://demo.test/keys",
    keysPage: "https://demo.test/keys",
    steps: [{ action: "click", text: "Create", mints: true }, { action: "readKey", prefix: "dk_" }],
    revoke: { rowText: "{label}", rowButton: "Delete", confirmButton },
  });
  const said = (c: string) => JSON.stringify(lintV1(recipe(c))).includes("more than one key");
  assertEquals(said("Revoke Access Tokens"), true);
  assertEquals(said("Revoke key"), false);
});
