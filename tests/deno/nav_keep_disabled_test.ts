// listControls' keepDisabled (KEEP_DISABLED, on since 1.1.5, asked for only by revoke method auto's confirm step when the enabled
// controls hold no confirm and the dialog has one field). A type-to-confirm dialog's Delete drawn disabled with `pointer-events: none`
// (shadcn) is listed (marked disabled) only when asked; every other caller's list is unchanged.
import { assertEquals } from "./_assert.ts";
import { listControls } from "../../src/core/row_controls_page.ts";

// tests/minidom.js is a CommonJS file; load it by evaluating its text (core_test.ts allows no node: imports here)
// deno-lint-ignore no-explicit-any
const mod: { exports: any } = { exports: {} };
new Function("module", "exports", await Deno.readTextFile(new URL("../minidom.js", import.meta.url)))(mod, mod.exports);
const mini = mod.exports;

function page() {
  mini.install(["body", [
    "div",
    { "data-ks-lay-root": "", role: "alertdialog" },
    ["button", { type: "button" }, "keystand-navs3-test"],
    ["input", { type: "text" }],
    ["button", {}, "Cancel"],
    ["button", { disabled: "", style: "pointer-events: none" }, "Delete"],
  ]]);
  const g = globalThis as unknown as Record<string, unknown>;
  g.getComputedStyle = (e: { getAttribute(n: string): string | null }) => ({
    visibility: "visible",
    cursor: "auto",
    position: "static",
    pointerEvents: /pointer-events:\s*none/.test(e.getAttribute?.("style") ?? "") ? "none" : "auto",
  });
  // minidom's disabled: the attribute
  for (
    const b of (g.document as {
      querySelectorAll(s: string): Array<Record<string, unknown> & { hasAttribute(n: string): boolean }>;
    }).querySelectorAll("button")
  ) {
    Object.defineProperty(b, "disabled", { value: b.hasAttribute("disabled"), configurable: true });
  }
}
const names = (cs: Array<{ name?: string; text?: string; disabled?: boolean }>) =>
  cs.map((c) => `${String(c.name ?? c.text ?? "").trim().toLowerCase()}${c.disabled ? "(disabled)" : ""}`);

Deno.test("listControls: without keepDisabled a pointer-events:none disabled Delete is not listed (every caller but the confirm step)", () => {
  page();
  const out = names(listControls({ scope: "[data-ks-lay-root]", attr: "data-ks-lay", items: true }) as never);
  assertEquals(out.some((n) => n.startsWith("delete")), false);
});

Deno.test("listControls keepDisabled: the disabled Delete is listed and marked disabled; enabled controls unchanged", () => {
  page();
  const out = names(
    listControls({ scope: "[data-ks-lay-root]", attr: "data-ks-lay", items: true, keepDisabled: true }) as never,
  );
  assertEquals(out.includes("delete(disabled)"), true, out.join(","));
  assertEquals(out.includes("cancel"), true, out.join(","));
});
