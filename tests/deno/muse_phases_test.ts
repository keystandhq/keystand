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
