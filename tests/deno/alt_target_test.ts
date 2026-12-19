// A click target that is not on the page (src/playwright/alt_target.ts): the same control under other words, or a step
// that is already done. Pure decisions on words-only snapshots; the browser side is tests/deno/pw_reach_test.ts.
import { assertEquals } from "./_assert.ts";
import { parseLines } from "../../src/playwright/snapshot.ts";
import { ALT_DESTRUCTIVE, altFor, altNorm, intentOf } from "../../src/playwright/alt_target.ts";
import { classifyScreen } from "../../src/playwright/screen.ts";

const at = { host: "app.example.test", path: "/settings/api-keys" };
const word = (lines: string[], want: string[], mint: string[] = ["Create key"], where = at) => {
  const snap = parseLines(lines, where);
  const a = altFor(snap, want, { mint });
  return a ? a.act === "press" ? `press ${a.node.name} (${a.rule})` : `skip (${a.rule})` : "none";
};
const LIST = ['heading "API keys"', 'row "prod <masked> Created Nov 2"', '[1] link "Docs"', '[2] button "Delete"'];

Deno.test("alt target: what a step is for is read from the recipe's own words", () => {
  assertEquals(intentOf(["Create new token"]), "opener");
  assertEquals(intentOf(["+ New key"]), "opener");
  assertEquals(intentOf(["Add API key to default", "Add API key"]), "opener");
  assertEquals(intentOf(["API keys", "API Keys"]), "nav");
  assertEquals(intentOf(["Full access"]), "plain");
  assertEquals(intentOf(["Continue"]), "plain");
  assertEquals(altNorm("+ New API Keys →"), "new api key");
});

Deno.test("alt target: another wording of 'create a key' on the keys page is the one control, pressed in its place", () => {
  assertEquals(
    word([...LIST, '[3] button "Generate new token"'], ["Create API key"]),
    "press Generate new token (create-synonym)",
  );
  assertEquals(
    word([...LIST, '[3] button "+ New key"'], ["Create new secret key"]),
    "press + New key (create-synonym)",
  );
  // a bare verb, only because the page's heading says these are the keys
  assertEquals(word([...LIST, '[3] button "Create"'], ["Create API key"]), "press Create (create-bare)");
  // two that fit: the one with the recipe's own noun; two of those is nobody's
  assertEquals(
    word([...LIST, '[3] button "New API key"', '[4] button "Create access token"'], ["Generate token"]),
    "press Create access token (create-synonym)",
  );
  assertEquals(word([...LIST, '[3] button "New API key"', '[4] button "Create API key"'], ["Add key"]), "none");
});

Deno.test("alt target: the same words written another way are the same control", () => {
  const home = { host: "app.example.test", path: "/home" };
  assertEquals(
    word(['heading "Home"', '[1] link "API Key"', '[2] button "Docs"'], ["API keys"], [], home),
    "press API Key (same-words)",
  );
  assertEquals(
    word(['heading "Team"', '[1] button "Full Access!"', '[2] button "Read only"'], ["full access"], [], home),
    "press Full Access! (same-words)",
  );
  assertEquals(
    word(['heading "Team"', '[1] button "Full access"', '[2] link "Full access"'], ["Full Access"], [], home),
    "none",
  );
});

Deno.test("alt target: never a delete-like control, money, people, a disabled control or one in a banner", () => {
  for (
    const name of [
      "Delete API key",
      "Revoke token",
      "Regenerate key",
      "Rotate secret",
      "Roll key",
      "Reset API key",
      "Remove key",
      "Deactivate token",
      "Expire key",
    ]
  ) {
    assertEquals(ALT_DESTRUCTIVE.test(name), true, name);
    assertEquals(word([...LIST, `[3] button "${name}"`], ["Create API key"]), "none", name);
    assertEquals(word([...LIST, `[3] button "${name}"`], [name.toUpperCase() + "S"]), "none", name);
  }
  for (const name of ["Upgrade to create keys", "Invite members to add keys", "Buy tokens", "New workspace token"]) {
    assertEquals(word([...LIST, `[3] button "${name}"`], ["Create API key"]), "none", name);
  }
  assertEquals(word([...LIST, '[3] button "Create new key" disabled'], ["Create API key"]), "none");
  assertEquals(word([...LIST, '[3] button "Create new key" (banner)'], ["Create API key"]), "none");
});

Deno.test("alt target: in the form that makes a key nothing create-like is pressed; an opener there is already done", () => {
  const form = [
    'heading "API keys"',
    '[1] textbox "Key name" empty (dialog "Create API key")',
    '[2] button "Cancel" (dialog "Create API key")',
    '[3] button "Create key" (dialog "Create API key")',
  ];
  assertEquals(classifyScreen(parseLines(form, at)).kind, "create-key-dialog");
  assertEquals(word(form, ["+ New key"]), "skip (form-open)");
  // a choice of the form that is not offered is not replaced by the create button, whatever the words
  assertEquals(word(form, ["Full access"]), "none");
  assertEquals(word(form, ["Create Key!"], ["Submit"]), "skip (form-open)");
  assertEquals(word(form, ["Generate"], ["Create key"]), "none");
  // a form drawn in the page (a name box beside the button): the button may be the create itself, so it is not pressed
  assertEquals(
    word([...LIST, '[3] textbox "Token name" empty', '[4] button "Generate token"'], ["New API key"]),
    "none",
  );
});

Deno.test("alt target: a home page's quick-start button is not the keys page's; a person's screen gets nothing", () => {
  const home = { host: "app.example.test", path: "/home" };
  // no keys heading, no keys address: the page is "keys" only by that one button, which is not enough
  assertEquals(
    word(['heading "Welcome back"', '[1] button "Create API key"', '[2] link "API keys"'], ["Add API key"], [], home),
    "none",
  );
  assertEquals(
    word(['heading "Add a payment method"', '[1] textbox "Card number" type=card', '[2] button "New API key"'], [
      "Create API key",
    ]),
    "none",
  );
  assertEquals(
    word(['heading "Sign in"', '[1] button "Continue with Google"', '[2] link "API keys"'], ["API Keys"], [], home),
    "none",
  );
  assertEquals(
    word([
      'heading "Save your key"',
      'text "You won\'t be able to see it again."',
      '[1] button "Copy"',
      '[2] button "New key"',
    ], [
      "Create API key",
    ]),
    "none",
  );
});

Deno.test("alt target: the link to the keys page under another name; on the keys page the step is already done", () => {
  const home = { host: "app.example.test", path: "/home" };
  assertEquals(
    word(
      ['heading "Home"', '[1] link "Playground"', '[2] link "Access tokens"', '[3] link "Billing"'],
      ["API keys"],
      [],
      home,
    ),
    "press Access tokens (keys-nav)",
  );
  assertEquals(
    word(['heading "Home"', '[1] link "API tokens"', '[2] link "Secrets"'], ["API keys"], [], home),
    "none",
  );
  assertEquals(word([...LIST, '[3] button "Create API key"'], ["Keys", "API Keys"]), "skip (already-there)");
  // css-only steps have no words to go by
  assertEquals(word([...LIST, '[3] button "Create API key"'], []), "none");
});

Deno.test("an optional step's words inside a longer link are not its control; about the same words are", async () => {
  const { aboutLabel } = await import("../../src/playwright/run.ts");
  assertEquals(aboutLabel(["other"], "Use Linkup with LangChain and other frameworks"), false);
  assertEquals(aboutLabel(["other"], "Another way"), false);
  assertEquals(aboutLabel(["other"], "Other"), true);
  assertEquals(aboutLabel(["other"], "Other (specify)"), true);
  assertEquals(aboutLabel(["skip"], "Skip for now"), true);
  assertEquals(aboutLabel(["continue"], "Continue →"), true);
  assertEquals(aboutLabel(["continue"], "Continue with Google"), false);
  assertEquals(aboutLabel(["api keys", "api key"], "Set up API keys for both services"), false);
  assertEquals(aboutLabel(["dismiss"], ""), true);
});
