import { assert, assertEquals } from "./_assert.ts";
import { idSelector, phasesFromRecording, type RecRow } from "../../src/core/recipe/muse_phases.ts";

const L = "ks-muse-ab12cd34";
const rows: RecRow[] = [
  { kind: "run", label: L, domain: "example.dev" },
  { kind: "step", do: "click", role: "link", text: "Continue with Google", page: "auth.example.dev/login" },
  { kind: "step", do: "click", role: "button", text: "jane", page: "accounts.google.com/chooser" },
  { kind: "step", do: "click", role: "checkbox", text: "I accept the Terms", page: "dash.example.dev/accept" },
  { kind: "step", do: "click", role: "button", text: "Continue", page: "dash.example.dev/accept" },
  { kind: "step", do: "click", role: "link", text: "Access Tokens", page: "dash.example.dev/team" },
  { kind: "step", do: "click", role: "button", text: "Create Token", page: "dash.example.dev/tokens" },
  { kind: "step", do: "fill", role: "textbox", text: "Token name", value: L, page: "dash.example.dev/tokens" },
  { kind: "step", do: "click", role: "button", text: "Save", page: "dash.example.dev/tokens" },
  { kind: "step", do: "click", role: "button", text: "Done", page: "dash.example.dev/tokens" },
  { kind: "step", do: "click", role: "button", text: "Delete", row: L, page: "dash.example.dev/tokens" },
  { kind: "step", do: "click", role: "button", text: "Delete", page: "dash.example.dev/tokens" },
  { kind: "step", do: "click", role: "menuitem", text: "Profile Settings", page: "dash.example.dev/profile" },
  { kind: "step", do: "click", role: "button", text: "Delete Account", page: "dash.example.dev/profile" },
  { kind: "done", page: "auth.example.dev/login" },
];

Deno.test("a guided recording becomes phases", () => {
  const p = phasesFromRecording(rows);
  assertEquals(p.onboarding.map((s) => s.text), ["I accept the Terms", "Continue"]);
  assertEquals(p.create.map((s) => s.action), ["click", "click", "fill", "click", "readKey", "click"]);
  assertEquals(p.create.find((s) => s.mints)?.text, "Save");
  assertEquals(p.create.find((s) => s.action === "fill")?.value, "{label}");
  assertEquals(p.revoke?.rowButton, "Delete");
  assertEquals(p.revoke?.confirmButton, "Delete");
  assertEquals(p.deleteAccount.status, "mapped");
  assertEquals(p.notes, []);
});

Deno.test("a click on a control with no words keeps its selector, or is left out", () => {
  const step = (extra: Record<string, unknown>) => ({
    kind: "step",
    do: "click",
    page: "dash.example.com/accept",
    ...extra,
  });
  const d = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    step({ selector: "#tos", selectorOk: "ok", el: { tag: "input", id: "tos", type: "checkbox" } }),
    step({ el: { tag: "div" } }),
    step({ text: "Continue" }),
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { id: "name" }, page: "dash.example.com/keys" },
  ]);
  const got = JSON.stringify(d.onboarding.map((s) => [s.selector, s.text ?? null]));
  if (got !== JSON.stringify([["#tos", null], [null, "Continue"]])) throw new Error(got);
  if (!d.notes.some((n) => n.includes("no text and no selector"))) throw new Error(d.notes.join("; "));
});

Deno.test("an icon-only delete in the row is found by its attribute, and a generated id is not used", () => {
  const page = "dash.example.com/keys";
  const d = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "click", text: "Create API Key", page },
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { id: "_r_8_-form-item", name: "keyName" }, page },
    { kind: "step", do: "click", text: "Submit", page },
    { kind: "step", do: "click", text: "Done", page },
    {
      kind: "step",
      do: "click",
      objective: "delete_key",
      el: { testid: "delete-button", inRow: "ks-muse-ab12" },
      page,
    },
    { kind: "step", do: "click", text: "Revoke Key", el: { inDialog: true }, page },
  ]);
  const fill = d.create.find((s) => s.action === "fill")?.selector;
  if (fill !== '[name="keyName"]') throw new Error(String(fill));
  const r = d.revoke;
  if (r?.rowButtonSelector !== '[data-testid="delete-button"]' || r.rowButton || r.confirmButton !== "Revoke Key") {
    throw new Error(JSON.stringify(r));
  }
});

const keys = "dash.example.com/keys";
const click = (text: string, extra: Partial<RecRow> = {}): RecRow => ({
  kind: "step",
  do: "click",
  text,
  page: keys,
  ...extra,
});
const name: RecRow = { kind: "step", do: "fill", value: L, el: { name: "name" }, page: keys };

Deno.test("choices made between the opener, the name and the create click are steps", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("Create API Key"),
    click("Personal access token", { role: "radio" }),
    name,
    click("No expiration", { role: "combobox" }),
    click("30 days (Jan 15, 2027)", { role: "option" }),
    click("Create", { creates_key: true }),
  ]);
  assertEquals(p.create.map((s) => [s.action, s.text ?? s.value ?? null]), [
    ["click", "Create API Key"],
    ["click", "Personal access token"],
    ["fill", "{label}"],
    ["click", "No expiration"],
    ["click", "30 days"],
    ["click", "Create"],
    ["readKey", null],
  ]);
});

Deno.test("the create click is the one Muse marked, not the first that sounds like one", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New token"),
    name,
    click("Add permission"),
    click("Issue", { creates_key: true }),
  ]);
  assertEquals(p.create.find((s) => s.mints)?.text, "Issue");
  assertEquals(p.create.filter((s) => s.text === "Add permission").length, 1);
});

Deno.test("a Show button after the create click becomes the readKey's reveal", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New key"),
    name,
    click("Create", { creates_key: true }),
    click("Show key"),
    click("Done"),
  ]);
  assertEquals(p.create.find((s) => s.action === "readKey")?.reveal, { text: "Show key" });
});

Deno.test("a confirm dialog that wants the key's name typed", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New key"),
    name,
    click("Create", { creates_key: true }),
    click("Done"),
    click("Delete key", { el: { inRow: L } }),
    { kind: "step", do: "fill", value: L, page: keys, el: { inDialog: true } },
    click("Delete", { el: { inDialog: true } }),
  ]);
  assertEquals(p.revoke?.rowButton, "Delete key");
  assertEquals(p.revoke?.confirmType, "{label}");
  assertEquals(p.revoke?.confirmButton, "Delete");
});

Deno.test("a confirm dialog that wants a word typed", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New key"),
    name,
    click("Create", { creates_key: true }),
    click("Revoke", { el: { inRow: L } }),
    { kind: "step", do: "fill", value: "delete", page: keys, el: { inDialog: true } },
    click("Revoke key", { el: { inDialog: true } }),
  ]);
  assertEquals(p.revoke?.confirmType, "delete");
  assertEquals(p.revoke?.confirmButton, "Revoke key");
});

Deno.test("delete behind the row's menu: the trigger, the menu item, then the confirm", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New key"),
    name,
    click("Create", { creates_key: true }),
    click("Done"),
    click("", { objective: "delete_key", el: { aria: "Open menu", inRow: L } }),
    click("Delete key", { role: "menuitem", objective: "delete_key" }),
    click("Delete", { objective: "delete_key", el: { inDialog: true } }),
  ]);
  assertEquals(p.revoke?.rowButtonSelector, '[aria-label="Open menu"]');
  assertEquals(p.revoke?.menuItem, "Delete key");
  assertEquals(p.revoke?.confirmButton, "Delete");
});

Deno.test("a delete button named after the key is not tied to this run's key", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("Generate key"),
    name,
    click("Create key", { creates_key: true }),
    click(`Delete ${L}`, { el: { inRow: L, aria: `Delete ${L}` } }),
    click(`Delete "${L}"`, { el: { inDialog: true } }),
  ]);
  assertEquals(p.revoke?.rowButton, "Delete");
  assertEquals(p.revoke?.confirmButton, "Delete");
});

Deno.test("a long attribute becomes a short prefix match, which the recipe lint accepts", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New key"),
    { ...name, el: { placeholder: "e.g. Cursor, Production, Side project" } },
    click("Create", { creates_key: true }),
    click("", { objective: "delete_key", el: { testid: "api-key-row-delete-button", inRow: L } }),
  ]);
  assertEquals(p.create.find((s) => s.action === "fill")?.selector, '[placeholder^="e.g. Cursor,"]');
  assertEquals(p.revoke?.rowButtonSelector, '[data-testid^="api-key-row-delete"]');
});

Deno.test("a create that the site refused at first is recorded twice: only the attempt that worked is the recipe", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("New key"),
    name,
    click("Create key", { creates_key: true }),
    click("Send code", { el: { inDialog: true } }),
    click("Sign out and sign in again", { el: { inDialog: true } }),
    click("Continue with Google", { page: "dash.example.com/login" }),
    click("Not now", { page: "dash.example.com/home" }),
    click("API Key", { page: "dash.example.com/home" }),
    click("New key"),
    name,
    click("Create key", { creates_key: true }),
    click("Revoke", { el: { inRow: L } }),
  ]);
  assertEquals(p.onboarding, []);
  assertEquals(p.create.map((s) => [s.action, s.text ?? s.value ?? null]), [
    ["click", "New key"],
    ["fill", "{label}"],
    ["click", "Create key"],
    ["readKey", null],
  ]);
  assertEquals(p.notes.filter((n) => n.includes("tried 2 times")).length, 1);
});

Deno.test("what was pressed on the way in is optional: a returning account never sees it", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("Essential only", { page: "dash.example.com/login" }),
    click("Finish and start chatting", { page: "dash.example.com/oauth/finish" }),
    click("Start building", { page: "dash.example.com/home", first_time: true }),
    click("Personal", { page: "dash.example.com/home", phase: "onboarding" }),
    click("Reject all"),
    click("API Keys", { page: "dash.example.com/home", phase: "navigate" }),
    click("New key"),
    name,
    click("Create", { creates_key: true }),
  ]);
  assertEquals(p.onboarding.map((s) => s.text), [
    "Essential only",
    "Finish and start chatting",
    "Start building",
    "Personal",
    "Reject all",
  ]);
  assertEquals(p.create.map((s) => s.text ?? s.action), ["API Keys", "New key", "fill", "Create", "readKey"]);
});

Deno.test("muse phases: what is pressed to sign up is the sign-in routine's, never a recipe step", () => {
  const click = (text: string, page: string, phase?: string) => ({ kind: "step", do: "click", text, page, phase });
  const d = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    click("Google", "app.test/sign-up", "signin"),
    click("Create your account", "app.test/sign-up", "signin"),
    click("GitHub", "app.test/start"),
    click("Settings", "app.test/dashboard", "navigate"),
    click("Create API Key...", "app.test/dashboard", "create"),
    { kind: "step", do: "fill", value: "ks-muse-ab12", page: "app.test/dashboard", el: { id: "keyName" } },
    click("Create API Key", "app.test/dashboard", "create"),
    { kind: "done" },
  ]);
  const texts = [...d.onboarding, ...d.create].map((s) => s.text).filter(Boolean);
  assertEquals(texts, ["Settings", "Create API Key...", "Create API Key"]);
});

Deno.test("a delete button named after the key, in a list with no row element, is the row button and not the confirm", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("Generate key"),
    name,
    click("Create key", { creates_key: true }),
    click("Done", { el: { inDialog: true } }),
    click(`Delete ${L}`, { el: { aria: `Delete ${L}` }, objective: "delete_key" }),
    click("Delete", { el: { inDialog: true }, objective: "delete_key" }),
  ]);
  assertEquals(p.revoke?.rowButton, "Delete");
  assertEquals(p.revoke?.confirmButton, "Delete");
});

Deno.test("a row menu button named after the key is the row control, and the delete is its menu item", () => {
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("Create API key"),
    name,
    click("Create", { creates_key: true }),
    click("Done", { el: { inDialog: true } }),
    click(`Actions for ${L}`, {
      objective: "delete_key",
      el: { testid: "api-key-row-menu", aria: `Actions for ${L}`, inRow: L },
    }),
    click("Delete key", { role: "menuitem", objective: "delete_key", el: { testid: "api-key-row-delete" } }),
    click("Delete key", { role: "button", objective: "delete_key", el: { inDialog: true } }),
  ]);
  assertEquals(p.revoke?.rowButtonSelector, '[data-testid="api-key-row-menu"]');
  assertEquals(p.revoke?.rowButton, undefined);
  assertEquals(p.revoke?.menuItem, "Delete key");
  assertEquals(p.revoke?.confirmButton, "Delete key");
});

Deno.test("an account's id in the page's address stays out of the recipe", () => {
  const page = "dash.example.com/o/0b9f6a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b/settings/keys";
  const p = phasesFromRecording([
    { kind: "run", label: L },
    click("API keys", { page }),
    click("New key", { page }),
    { ...name, page },
    click("Create", { creates_key: true, page }),
  ]);
  assertEquals(JSON.stringify(p).includes("0b9f6a2e"), false);
  assertEquals(p.create[0].note?.includes("settings/keys"), false);
});

Deno.test("a step's note names the site, never the path: paths carry the account's workspace and project", () => {
  const page = "dash.example.com/janes_workspace/janes_first_project/api-keys";
  const p = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "click", text: "API Keys", page },
    { kind: "step", do: "click", text: "I accept the Terms", role: "checkbox", page },
    { kind: "step", do: "click", text: "Create API Key", page },
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { id: "keyName" }, page },
    { kind: "step", do: "click", text: "Create", page },
    { kind: "done" },
  ]);
  const notes = [...p.onboarding, ...p.create].map((s) => s.note).join("\n");
  if (notes.includes("janes")) throw new Error(notes);
});

Deno.test("muse phases: a named row menu (More actions) before the Delete item is the row's control", () => {
  const page = "app.test/api-keys";
  const d = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "fill", value: "ks-muse-ab12", page, el: { id: "name" } },
    { kind: "step", do: "click", text: "Add", page, creates_key: true },
    {
      kind: "step",
      do: "click",
      text: "More actions",
      role: "button",
      page,
      el: { aria: "More actions", inRow: "row" },
    },
    { kind: "step", do: "click", text: "Delete API key", role: "menuitem", page, el: {} },
    { kind: "step", do: "fill", text: "Enter API Key name", value: "ks-muse-ab12", page, el: { inDialog: true } },
    { kind: "step", do: "click", text: "Delete API Key", role: "button", page, el: { inDialog: true } },
    { kind: "done" },
  ]);
  const { note: _, ...r } = d.revoke!;
  assertEquals(
    r,
    {
      rowText: "{label}",
      rowButton: "More actions",
      menuItem: "Delete API key",
      confirmType: "{label}",
      confirmButton: "Delete API Key",
    } as typeof r,
  );
});

Deno.test("muse phases: a delete behind the browser's confirm() carries its words, without the run's key name", () => {
  const page = "app.test/my";
  const of = (said: string) =>
    phasesFromRecording([
      { kind: "run", label: "ks-muse-ab12" },
      { kind: "step", do: "fill", value: "ks-muse-ab12", page, el: { id: "name" } },
      { kind: "step", do: "click", text: "Add", page, creates_key: true },
      { kind: "step", do: "click", text: "Delete", page, el: { inRow: "ks-muse-ab12" }, nativeConfirm: said },
      { kind: "done" },
    ]).revoke?.nativeConfirm;
  assertEquals(
    of("Delete this API key? Apps using it will stop working."),
    "Delete this API key? Apps using it will stop working.",
  );
  assertEquals(of('Are you sure you want to delete "ks-muse-ab12"?'), "Are you sure you want to delete");
  assertEquals(of("OK?"), undefined);
});

// Composio's recording: Settings and back again, a product switcher, a project card named after the account, a Copy button (never pressed).
Deno.test("the way to a keys page inside the account's only project, without the looking around", () => {
  const step = (text: string, page: string, after: string, role = "link", extra: Record<string, unknown> = {}) => ({
    kind: "step",
    do: "click",
    role,
    text,
    page: `app.example.dev/${page}`,
    after: `app.example.dev/${after}`,
    ...extra,
  });
  const ws = "janedoe2_workspace", keys = `${ws}/janedoe2_first_project/api-keys`;
  const out = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    step("Settings", `${ws}/~/connect`, `${ws}/~/connect/settings`),
    step("Sessions", `${ws}/~/connect/settings`, `${ws}/~/connect/settings/sessions`),
    step("Back", `${ws}/~/connect/settings/sessions`, `${ws}/~/connect`),
    step("FOR YOU Switch", `${ws}/~/connect`, `${ws}/~/connect`, "button"),
    step("PLATFORM", `${ws}/~/connect`, `${ws}/~/`, "button"),
    step(
      "janedoe2_first_project Project ID pr_abc123 Created At Dec 16, 2026",
      `${ws}/~/`,
      `${ws}/janedoe2_first_project/getting-started`,
    ),
    step("API Keys", `${ws}/janedoe2_first_project/getting-started`, keys),
    step("Create API Key", keys, keys, "button"),
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { name: "name" }, page: `app.example.dev/${keys}` },
    step("Create", keys, keys, "button", { creates_key: true }),
    step("Copy API key", keys, keys, "button", { el: { inDialog: true } }),
    step("Close", keys, keys, "button", { el: { inDialog: true } }),
    { kind: "done" },
  ]);
  const a = `a[href$="/getting-started"]`;
  assertEquals(out.onboarding.map((s) => s.text ?? s.selector), [
    "FOR YOU Switch",
    "PLATFORM",
    `${a}:not(:has(~ ${a})):not(${a} ~ a)`,
  ]);
  assertEquals(out.create.filter((s) => s.action === "click").map((s) => s.text), [
    "API Keys",
    "Create API Key",
    "Create",
    "Close",
  ]);
  assertEquals(out.create.find((s) => s.action === "readKey")?.reveal, undefined);
  assert(!JSON.stringify([out.onboarding, out.create]).includes("janedoe2"));
});

Deno.test("an icon with no attributes in our key's row, then Revoke: the icon in the row's last cell and a confirm", () => {
  const icon = { kind: "step", do: "click", role: "button", objective: "delete_key", page: "app.example.dev/keys" };
  const confirm = { kind: "step", do: "click", role: "button", text: "Revoke", page: "app.example.dev/keys" };
  const run = (inRow: string, after: RecRow[]) =>
    phasesFromRecording([
      { kind: "run", label: L },
      { kind: "step", do: "fill", value: L, el: { name: "name" }, page: "app.example.dev/keys" },
      { kind: "step", do: "click", text: "Create", creates_key: true, page: "app.example.dev/keys" },
      { ...icon, el: { tag: "button", inRow } },
      ...after,
      { kind: "done" },
    ]).revoke;
  const r = run(L, [confirm]);
  assertEquals(r?.rowButtonSelector, "td:last-child button:has(svg)");
  assertEquals(r?.confirmButton, "Revoke");
  assertEquals(r?.rowButton, undefined);
  // not in our row, or no confirm after it: no such selector
  assertEquals(run("another row", [confirm])?.rowButtonSelector, undefined);
  assertEquals(run(L, [])?.rowButtonSelector, undefined);
});

Deno.test("muse phases: an account deletion with a goto or a wordless click is kept as words only, so the recipe compiles", () => {
  const page = "app.test/keys";
  const rows = (extra: Record<string, unknown>) => [
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "fill", value: "ks-muse-ab12", page, el: { id: "name" } },
    { kind: "step", do: "click", text: "Add", page, creates_key: true },
    { kind: "step", do: "click", text: "Delete", page, el: { inRow: "ks-muse-ab12" } },
    { kind: "step", do: "click", text: "Delete", page, el: { inDialog: true } },
    { kind: "step", do: "click", text: "Account settings", page },
    { kind: "step", page: "app.test/account", ...extra },
    { kind: "done" },
  ];
  for (const extra of [{ do: "goto" }, { do: "click", text: "" }]) {
    const d = phasesFromRecording(rows(extra)).deleteAccount;
    assertEquals([d.status, d.run], ["mapped", undefined]);
  }
  assertEquals(phasesFromRecording(rows({ do: "click", text: "Delete account" })).deleteAccount.run?.length, 2);
});

Deno.test("a generated id inside a library's prefix is not a selector: the placeholder is", () => {
  const page = "dashboard.example.com/keys";
  const rows = [
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "click", text: "Create Key", page },
    {
      kind: "step",
      do: "fill",
      value: "ks-muse-ab12",
      el: { tag: "input", id: "base-ui-_r_2l_", placeholder: "Project name" },
      page,
    },
    { kind: "step", do: "click", text: "Create a Key", creates_key: true, page },
  ];
  const fill = phasesFromRecording(rows as Parameters<typeof phasesFromRecording>[0]).create.find((s) =>
    s.action === "fill"
  );
  if (
    fill?.selector !== '[placeholder="Project name"]' && !String(fill?.selector).includes('placeholder="Project name"')
  ) {
    throw new Error(`selector: ${fill?.selector}`);
  }
});

Deno.test("what a sign-up asks you to agree to is kept, with its links", () => {
  const seen: RecRow = {
    kind: "seen",
    what: "agreement",
    text: "By continuing, you agree to our Terms and Privacy Policy.",
    links: ["https://example.dev/terms?ref=1", "https://example.dev/privacy"],
  };
  assertEquals(phasesFromRecording([...rows, seen]).signUp.terms?.agreements, [
    {
      text: "By continuing, you agree to our Terms and Privacy Policy.",
      links: ["https://example.dev/terms", "https://example.dev/privacy"],
    },
    { text: "I accept the Terms", links: [] },
  ]);
  const none = rows.filter((r) => !/Terms/.test(r.text ?? ""));
  assertEquals(phasesFromRecording(none).signUp.terms, undefined);
});

Deno.test("a create button that opens a confirm dialog: the press inside the dialog mints; a wordy confirm is kept", () => {
  // GitHub's fine-grained token form: "Generate token" opens a summary dialog with its own "Generate token"; the delete
  // confirm says "I understand, delete this token". Both presses were marked creates_key by Muse.
  const pg = "github.com/settings/personal-access-tokens";
  const p = phasesFromRecording([
    { kind: "run", label: L, domain: "github.com" },
    { kind: "step", do: "click", role: "link", text: "Generate new token", page: pg },
    { kind: "step", do: "fill", role: "textbox", text: "Token name", value: L, page: pg },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Generate token",
      creates_key: true,
      el: { inDialog: false },
      page: pg,
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Generate token",
      creates_key: true,
      el: { inDialog: true },
      page: pg,
    },
    { kind: "step", do: "click", role: "button", text: "Delete", row: L, page: pg },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "I understand, delete this token",
      el: { inDialog: true },
      page: pg,
    },
    { kind: "done", page: pg },
  ] as RecRow[]);
  const clicks = p.create.filter((s) => s.action === "click");
  assertEquals(clicks.map((s) => [s.text, !!s.mints]), [
    ["Generate new token", false],
    ["Generate token", false],
    ["Generate token", true],
  ]);
  assertEquals(p.create.filter((s) => s.mints).length, 1);
  assertEquals(p.revoke?.confirmButton, "I understand, delete this token");
});

Deno.test("two marked create presses, the second NOT in a dialog: only the first mints", () => {
  const pg = "dash.example.dev/tokens";
  const p = phasesFromRecording([
    { kind: "run", label: L, domain: "example.dev" },
    { kind: "step", do: "fill", role: "textbox", text: "Token name", value: L, page: pg },
    { kind: "step", do: "click", role: "button", text: "Create", creates_key: true, el: { inDialog: false }, page: pg },
    { kind: "step", do: "click", role: "button", text: "Create", creates_key: true, el: { inDialog: false }, page: pg },
    { kind: "done", page: pg },
  ] as RecRow[]);
  assertEquals(p.create.filter((s) => s.action === "click").map((s) => !!s.mints), [true]);
});

Deno.test("muse phases: a checkbox the created-key dialog wants ticked before Got it is a step, after the key is read", () => {
  const page = "console.example.dev/keys";
  const d = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "click", text: "Create a new API key", page },
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { id: "key-name" }, page },
    { kind: "step", do: "click", text: "Create key", creates_key: true, page },
    {
      kind: "step",
      do: "click",
      role: "textbox",
      selector: "#key-creation-confirmation",
      selectorOk: "ok",
      el: { tag: "input", type: "checkbox", id: "key-creation-confirmation" },
      page,
    },
    { kind: "step", do: "click", role: "button", text: "Got it", page },
  ] as RecRow[]);
  assertEquals(d.create.slice(-4).map((s) => [s.action, s.selector ?? null, s.text ?? null]), [
    ["click", null, "Create key"],
    ["readKey", null, null],
    ["click", "#key-creation-confirmation", null],
    ["click", null, "Got it"],
  ]);
});

Deno.test("muse phases: every click Playwright made in the create phase is a step, whatever it is called; Copy is not", () => {
  const page = "console.example.dev/keys";
  const click = (extra: Record<string, unknown>) => ({ kind: "step", do: "click", phase: "create", page, ...extra });
  const d = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    click({ text: "Create a new API key" }),
    { kind: "step", do: "fill", phase: "create", value: "ks-muse-ab12", el: { id: "key-name" }, page },
    click({ text: "Create key", creates_key: true }),
    click({ text: "Copy" }),
    click({ text: "I have stored this somewhere safe" }),
    click({ selector: '[data-testid="ack"]', selectorOk: "ok", el: { tag: "div" } }),
    click({ el: { tag: "div" } }),
    click({ text: "Take me back" }),
  ] as RecRow[]);
  const after = d.create.slice(d.create.findIndex((s) => s.action === "readKey") + 1);
  assertEquals(after.map((s) => s.text ?? s.selector), [
    "I have stored this somewhere safe",
    '[data-testid="ack"]',
    "Take me back",
  ]);
  assert(d.notes.some((n) => n.includes("could not be written")));
});

Deno.test("idSelector: plain ids stay #id; ids with dots, colons, brackets, spaces or a leading digit become [id=...]", () => {
  assertEquals(idSelector("api-key_name"), "#api-key_name");
  assertEquals(idSelector("lib.components.PersonalAPIKeys.editingKey.label"), '[id^="lib.components.Pers"]');
  assertEquals(idSelector("a.b"), '[id="a.b"]');
  assertEquals(idSelector(":r1:"), '[id=":r1:"]');
  assertEquals(idSelector("1abc"), '[id="1abc"]');
  assertEquals(idSelector("a[0]"), '[id="a[0]"]');
  assertEquals(idSelector("my key"), '[id="my key"]');
  assertEquals(idSelector('a"b'), '[id="a\\"b"]');
});

Deno.test("a dotted id on the key-name field compiles to an attribute selector, not id plus classes", () => {
  const d = phasesFromRecording([
    { kind: "run", label: L, domain: "example.dev" },
    { kind: "step", do: "click", role: "button", text: "Create personal API key", page: "example.dev/settings" },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: "Label",
      value: L,
      page: "example.dev/settings",
      el: { tag: "input", id: "lib.components.PersonalAPIKeys.editingKey.label" },
    },
    { kind: "step", do: "click", role: "button", text: "Create key", page: "example.dev/settings" },
  ] as RecRow[]);
  const fill = d.create.find((s: { action: string }) => s.action === "fill");
  assertEquals(fill?.selector, '[id^="lib.components.Pers"]');
});

Deno.test("an icon-only press is found by data-*, title, plain class or the row's icon button, else refused with its step number", () => {
  const page = "dash.example.com/keys";
  const rec = (el: NonNullable<RecRow["el"]>): RecRow[] => [
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "click", text: "Create API Key", page },
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { name: "keyName" }, page },
    { kind: "step", do: "click", text: "Submit", page },
    { kind: "step", do: "click", text: "Done", page },
    { kind: "step", do: "click", objective: "delete_key", el: { tag: "button", inRow: "ks-muse-ab12", ...el }, page },
    { kind: "step", do: "click", text: "Delete", el: { inDialog: true }, page },
  ];
  const sel = (el: NonNullable<RecRow["el"]>) => phasesFromRecording(rec(el)).revoke?.rowButtonSelector;
  assertEquals(sel({ data: { "data-action": "remove-key" } }), '[data-action="remove-key"]');
  assertEquals(sel({ title: "Remove this key" }), '[title="Remove this key"]');
  assertEquals(sel({ id: "base-ui-_r_2l_", cls: "css-1x2y3z delete-btn" }), "button.delete-btn");
  // nothing stable and no attribute at all: the icon in the last cell, pressed only when exactly one is there
  assertEquals(sel({ cls: "css-1x2y3z sc-bdVaJa", hasIcon: true }), "td:last-child button:has(svg)");
  // a recording with no descriptor at all is refused, naming the step
  const none = phasesFromRecording([
    ...rec({}).slice(0, 4),
    { kind: "step", do: "click", el: { tag: "li", inRow: "ks-muse-ab12" }, page },
    { kind: "step", do: "click", role: "menuitem", text: "Delete", page },
  ]);
  assertEquals(none.revoke, null);
  assert(none.notes.some((n) => n.startsWith("step 4,")), none.notes.join("; "));
  // an unnamed menu trigger before a named Delete item is the row's control
  const menu = phasesFromRecording([
    ...rec({}).slice(0, 4),
    { kind: "step", do: "click", el: { tag: "button", inRow: "ks-muse-ab12", hasIcon: true }, page },
    { kind: "step", do: "click", role: "menuitem", text: "Delete", page },
    { kind: "step", do: "click", text: "Delete", el: { inDialog: true }, page },
  ]);
  assertEquals(menu.revoke?.rowButtonSelector, "button:has(svg)");
  assertEquals(menu.revoke?.menuItem, "Delete");
  // unnamed controls elsewhere: a stable attribute is used, otherwise left out naming the step
  const nav = phasesFromRecording([
    { kind: "run", label: "ks-muse-ab12" },
    { kind: "step", do: "click", el: { tag: "button", title: "Open menu" }, page: "dash.example.com/home" },
    { kind: "step", do: "click", el: { tag: "div" }, page: "dash.example.com/home" },
    { kind: "step", do: "fill", value: "ks-muse-ab12", el: { id: "name" }, page },
  ]);
  assertEquals(nav.onboarding.length + nav.create.filter((x) => x.action === "click").length, 1);
  assert(nav.notes.some((n) => n.startsWith("step 2,")), nav.notes.join("; "));
});

// ---- replay through the loop classifier (report only; src/core/recipe/muse_phases.ts)
import {
  type LoopClassifier,
  type RecRow as RR,
  replayThroughLoop,
  STUB_CLASSIFIER,
} from "../../src/core/recipe/muse_phases.ts";

const screen = (...names: string[]) => ({ controls: names.map((name) => ({ name, role: "button" })) });
const REC: RR[] = [
  { kind: "run", label: "ks-muse-ab12" },
  {
    kind: "step",
    do: "click",
    role: "button",
    text: "Reject all",
    page: "x.dev/",
    after: "x.dev/",
    screen: screen("Reject all", "Accept all"),
  },
  {
    kind: "step",
    do: "click",
    role: "button",
    text: "Skip",
    page: "x.dev/welcome",
    screen: screen("Skip", "Continue"),
  },
  {
    kind: "step",
    do: "click",
    role: "button",
    text: "Continue",
    page: "x.dev/welcome",
    screen: screen("Skip", "Continue"),
  },
  { kind: "step", do: "click", role: "button", text: "Next", page: "x.dev/captcha", screen: screen("Next") },
  { kind: "step", do: "click", role: "button", text: "Something", page: "x.dev/odd" },
  { kind: "step", do: "fill", text: "Name", value: "ks-muse-ab12", page: "x.dev/keys" },
  {
    kind: "step",
    do: "click",
    role: "button",
    text: "Create key",
    creates_key: true,
    page: "x.dev/keys",
    screen: screen("Create key"),
  },
  {
    kind: "step",
    do: "click",
    role: "button",
    text: "Delete key",
    page: "x.dev/keys",
    el: { inRow: "ks-muse-ab12" },
    screen: screen("Delete key"),
  },
];
// a stand-in for the step-2 classifier: cookie banner -> Reject all; welcome -> Skip; a captcha stops
const FAKE: LoopClassifier = {
  ready: true,
  classify: (s) => {
    const n = s.controls.map((c) => c.name);
    if (n.includes("Reject all")) return { kind: "cookie-banner", press: "Reject all" };
    if (n.includes("Skip")) return { kind: "welcome", press: "Skip" };
    if (n.length === 1 && n[0] === "Next") return { kind: "captcha", press: null, terminal: true };
    return { kind: "other", press: null };
  },
};

Deno.test("replay: with the stub classifier nothing is compared, and the report says it is not ready", () => {
  const r = replayThroughLoop(REC, STUB_CLASSIFIER);
  assertEquals([r.ready, r.compared, r.differences.length], [false, 0, 0]);
  assertEquals(r.skipped, { mint: 1, delete: 1, fill: 1, noScreen: 1 });
});

Deno.test("replay: reports the screens where the loop would move differently; never the create or delete press", () => {
  const r = replayThroughLoop(REC, FAKE);
  assertEquals(r.ready, true);
  assertEquals(r.compared, 4);
  // Reject all = same; Skip = same; Continue (loop would press Skip) = press; Next on a captcha = stop
  assertEquals(r.differences.map((d) => [d.step, d.recorded, d.how, d.engine.kind]), [
    [2, "Continue", "press", "welcome"],
    [3, "Next", "stop", "captcha"],
  ]);
  assertEquals(r.skipped, { mint: 1, delete: 1, fill: 1, noScreen: 1 });
  // report only: the recording is untouched
  assertEquals(REC[1].text, "Reject all");
});

// ---- what the 2026-12-18 near-passes showed (Soniox, Gladia, Weaviate): each recipe compiled, and failed on replay ----
import { stableId } from "../../src/core/recipe/muse_phases.ts";
import { CONFIRM_TYPE_RE } from "../../src/core/recipe/lint_v1.ts";

Deno.test("an id a UI library made up is never a selector: the field's placeholder is (Soniox's mantine id)", () => {
  for (
    const id of [
      "mantine-lgm3zq4mb",
      "mantine-7vg3epiy9",
      ":r16m:",
      "radix-:r2:",
      "chakra-input-3",
      "field-x7k2p9q",
      "ember1234",
      "el-id-4821-7",
    ]
  ) {
    assertEquals(stableId(id), undefined, id);
  }
  for (
    const id of [
      "new-api-key-name",
      "key-name",
      "confirm-revoke",
      "confirmationValue",
      "intent_discover",
      "api-key-2",
      "input1",
      "tokenName",
      "step3",
    ]
  ) {
    assertEquals(stableId(id), id, id);
  }
  const p = phasesFromRecording([
    { kind: "run", label: L, domain: "example.dev" },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Create API key",
      page: "console.example.dev/keys",
      phase: "create",
    },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: "Enter a descriptive API key name",
      value: L,
      page: "console.example.dev/keys",
      phase: "create",
      selector: 'input[placeholder="Enter a descriptive API key name"]',
      selectorOk: "ok",
      el: { tag: "input", id: "mantine-7vg3epiy9", placeholder: "Enter a descriptive API key name", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Create API key",
      page: "console.example.dev/keys",
      phase: "create",
      creates_key: true,
      el: { tag: "button", inDialog: true },
    },
    { kind: "done", page: "console.example.dev/keys" },
  ]);
  const fill = p.create.find((s) => s.action === "fill")!;
  assert(!/mantine/.test(fill.selector ?? ""), fill.selector ?? "");
  // the first 19 characters end a word ("Enter a descriptive", then a space): the whole of them is the prefix
  assertEquals(fill.selector, '[placeholder^="Enter a descriptive"]');
});

Deno.test("a wordless delete icon in our row, then a dialog button that says more than the verb: the icon is the row's control, the button the confirm (Soniox)", () => {
  const page = "console.example.dev/keys";
  const p = phasesFromRecording([
    { kind: "run", label: L, domain: "example.dev" },
    { kind: "step", do: "click", role: "button", text: "Create API key", page, phase: "create" },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: "Name",
      value: L,
      page,
      phase: "create",
      el: { tag: "input", name: "name", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Create API key",
      page,
      phase: "create",
      creates_key: true,
      el: { tag: "button", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Okay",
      page,
      phase: "create",
      el: { tag: "button", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "button", type: "button", inRow: L, inDialog: false },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Understood, revoke API key",
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "button", inDialog: true },
    },
    { kind: "done", page },
  ]);
  assertEquals(p.revoke?.rowButton, undefined);
  assertEquals(p.revoke?.rowButtonSelector, "td:last-child button:has(svg)");
  assertEquals(p.revoke?.confirmButton, "Understood, revoke API key");
});

Deno.test("a confirm that wants fixed words typed keeps them (Gladia: revoke API key), and the lint takes a few words, never a digit", () => {
  const page = "eu.app.example.dev/ws/api-keys";
  const p = phasesFromRecording([
    { kind: "run", label: L, domain: "example.dev" },
    { kind: "step", do: "click", role: "button", text: "Create API key", page, phase: "create" },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: "API key name",
      value: L,
      page,
      phase: "create",
      el: { tag: "input", id: "key-name", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Create API key",
      page,
      phase: "create",
      creates_key: true,
      el: { tag: "button", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Done",
      page,
      phase: "create",
      el: { tag: "button", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: `Revoke ${L}`,
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "button", aria: `Revoke ${L}`, inRow: L, inDialog: false },
    },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: 'To confirm, please type "revoke API key" below.',
      value: "revoke API key",
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "input", id: "confirm-revoke", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Revoke",
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "button", inDialog: true },
    },
    { kind: "done", page },
  ]);
  assertEquals(p.create.find((s) => s.action === "fill")?.selector, "#key-name");
  assertEquals([p.revoke?.rowButton, p.revoke?.confirmType, p.revoke?.confirmButton], [
    "Revoke",
    "revoke API key",
    "Revoke",
  ]);
  for (const ok of ["{label}", "{siteLabel}", "DELETE", "revoke API key", "permanently delete"]) {
    assert(CONFIRM_TYPE_RE.test(ok), ok);
  }
  for (
    const bad of [
      "",
      "delete 2 keys",
      "a  b",
      "delete!",
      "{key}",
      "one two three four five six seven",
      "x".repeat(21),
      "revoke-key",
      " revoke",
    ]
  ) {
    assert(!CONFIRM_TYPE_RE.test(bad), bad);
  }
});

Deno.test("a create form opened twice with one create press: the steps are the last time's (Weaviate)", () => {
  const page = "console.example.dev/database/*/dashboard";
  const open = (): RecRow[] => [
    { kind: "step", do: "click", role: "button", text: "+ New key", page, phase: "create" },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: "name",
      value: L,
      page,
      phase: "create",
      el: { tag: "input", name: "id", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Select role(s)",
      page,
      phase: "create",
      el: { tag: "button", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "option",
      text: "viewer",
      page,
      phase: "create",
      el: { tag: "div", inDialog: true },
    },
  ];
  const p = phasesFromRecording([
    { kind: "run", label: L, domain: "example.dev" },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Open",
      page: "console.example.dev/overview",
      phase: "navigate",
    },
    ...open(),
    ...open(),
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Create key",
      page,
      phase: "create",
      creates_key: true,
      el: { tag: "button", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Delete API key",
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "button", inRow: L },
    },
    {
      kind: "step",
      do: "fill",
      role: "textbox",
      text: "Enter the name",
      value: L,
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "input", id: "confirmationValue", inDialog: true },
    },
    {
      kind: "step",
      do: "click",
      role: "button",
      text: "Delete key",
      page,
      phase: "delete",
      objective: "delete_key",
      el: { tag: "button", inDialog: true },
    },
    { kind: "done", page },
  ]);
  assertEquals(p.create.filter((s) => s.text === "+ New key").length, 1);
  assertEquals(p.create.filter((s) => s.action === "fill").length, 1);
  assertEquals(p.create.map((s) => s.text ?? s.action), [
    "Open",
    "+ New key",
    "fill",
    "Select role(s)",
    "viewer",
    "Create key",
    "readKey",
  ]);
  assertEquals([p.revoke?.rowButton, p.revoke?.confirmType, p.revoke?.confirmButton], [
    "Delete API key",
    "{label}",
    "Delete key",
  ]);
  assert(p.notes.some((n) => n.includes("opened 2 times")), p.notes.join("|"));
});
