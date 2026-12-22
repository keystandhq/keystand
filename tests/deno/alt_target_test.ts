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

// ---- a leading step on the way to the keys page, when the page already is the keys page (Doppler, 2026-12-19) ----
import { leadClick } from "../../src/playwright/run.ts";
import type { PwPlan } from "../../src/playwright/plan.ts";

const lead = (lines: string[], want: string[], o: { lead?: boolean; exact?: boolean } = { lead: true }, where = at) => {
  const a = altFor(parseLines(lines, where), want, { mint: ["Create"], ...o });
  return a ? a.act === "press" ? `press ${a.node.name} (${a.rule})` : `skip (${a.rule})` : "none";
};
const TOKENS = [
  'heading "Tokens"',
  'row "ci <masked> Created Nov 2"',
  '[1] link "Docs"',
  '[2] button "Create a personal token"',
];

Deno.test("alt target: a leading click that is not there is passed over on the keys page, and only there", () => {
  assertEquals(classifyScreen(parseLines(TOKENS, at)).kind, "keys-page");
  assertEquals(lead(TOKENS, ["Personal Personal"]), "skip (nav-passed)");
  assertEquals(lead(TOKENS, ["Access"]), "skip (nav-passed)");
  // not a leading step (the opener, a step after a fill): as before, nothing
  assertEquals(lead(TOKENS, ["Personal Personal"], {}), "none");
  // not the keys page: a home page, a survey, a page the reader is not sure of
  const home = { host: "app.example.test", path: "/home" };
  assertEquals(lead(['heading "Home"', '[1] button "Docs"'], ["Access"], { lead: true }, home), "none");
  assertEquals(
    lead(['heading "What will you use Example for?"', '[1] button "Work"', '[2] button "Personal"'], ["Access"], {
      lead: true,
    }, home),
    "none",
  );
  // a dialog over the keys page: not passed over
  assertEquals(lead([...TOKENS, '[3] button "Maybe later" (dialog "What\'s new")'], ["Access"]), "none");
});

Deno.test("alt target: a step that chooses something for the key, or deletes, is never passed over", () => {
  for (const w of ["Read-only", "Full access", "30 days", "Never", "Admin", "All scopes", "read_api", "Production"]) {
    assertEquals(lead(TOKENS, [w]), "none", w);
  }
  assertEquals(lead(TOKENS, ["Delete"]), "none");
  assertEquals(lead(TOKENS, ["Revoke all"]), "none");
});

Deno.test("alt target: after a step was passed over, nothing is pressed under other words", () => {
  // before: another wording of the opener is pressed in its place
  assertEquals(
    lead([...TOKENS.slice(0, 3), '[2] button "Generate service token"'], ["Create a personal token"], {}),
    "press Generate service token (create-synonym)",
  );
  // after a nav-passed step: only the recipe's own words (written another way) count
  assertEquals(
    lead([...TOKENS.slice(0, 3), '[2] button "Generate service token"'], ["Create a personal token"], { exact: true }),
    "none",
  );
  assertEquals(
    lead([...TOKENS.slice(0, 3), '[2] button "+ Create a Personal Token"'], ["Create a personal token"], {
      exact: true,
    }),
    "press + Create a Personal Token (same-words)",
  );
});

Deno.test("alt target: which steps are leading clicks", () => {
  const click = (text: string, x: Record<string, unknown> = {}) => ({
    op: "click",
    locs: [{ kind: "text", text }],
    ...x,
  });
  const plan = (steps: unknown[]) => ({ steps } as unknown as PwPlan);
  // Doppler: Tokens, Personal, Create a personal token, Create (the create click)
  const doppler = plan([click("Tokens"), click("Personal Personal"), click("Create a personal token"), {
    op: "mint",
    locs: [],
  }, { op: "readKey" }]);
  assertEquals([0, 1, 2, 3].map((i) => leadClick(doppler, i)), [true, true, false, false]);
  // an opener then a fill: the opener is never one
  const openai = plan([click("Create new secret key"), { op: "fill", locs: [], value: "x" }, click("30 days"), {
    op: "mint",
    locs: [],
  }]);
  assertEquals([0, 1, 2].map((i) => leadClick(openai, i)), [false, false, false]);
  // optional steps skip themselves and do not count as the last click
  const cal = plan([click("Set me up", { optional: true }), click("Settings"), click("API keys"), click("Add"), {
    op: "fill",
    locs: [],
    value: "x",
  }]);
  assertEquals([0, 1, 2, 3].map((i) => leadClick(cal, i)), [false, true, true, false]);
  // a one-key site (the click is followed by a read): nothing is passed over
  assertEquals(leadClick(plan([click("API keys"), click("Show"), { op: "readKey" }]), 0), false);
});
