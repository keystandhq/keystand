import { assertEquals } from "./_assert.ts";
import { phasesFromRecording, type RecRow } from "../../src/core/recipe/muse_phases.ts";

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
