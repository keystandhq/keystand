// navmodel-engine (dev branch only): listControls' opt-in keepDisabled. A type-to-confirm dialog's Delete drawn disabled with
// `pointer-events: none` (shadcn) is listed (marked disabled) only with the flag; without it the product's behaviour is unchanged.
import { assertEquals } from "jsr:@std/assert@1";
import { createRequire } from "node:module";
import { listControls } from "../../src/core/row_controls_page.ts";

const require = createRequire(import.meta.url);
const mini = require("../minidom.js");

function page() {
  mini.install(["body",
    ["div", { "data-ks-lay-root": "", role: "alertdialog" },
      ["button", { type: "button" }, "keystand-navs3-test"],
      ["input", { type: "text" }],
      ["button", {}, "Cancel"],
      ["button", { disabled: "", style: "pointer-events: none" }, "Delete"],
    ],
  ]);
  const g = globalThis as unknown as Record<string, unknown>;
  g.getComputedStyle = (e: { getAttribute(n: string): string | null }) => ({
    visibility: "visible", cursor: "auto", position: "static",
    pointerEvents: /pointer-events:\s*none/.test(e.getAttribute?.("style") ?? "") ? "none" : "auto",
  });
  // minidom's disabled: the attribute
  for (const b of (g.document as { querySelectorAll(s: string): Array<Record<string, unknown> & { hasAttribute(n: string): boolean }> }).querySelectorAll("button")) {
    Object.defineProperty(b, "disabled", { value: b.hasAttribute("disabled"), configurable: true });
  }
}
const names = (cs: Array<{ name?: string; text?: string; disabled?: boolean }>) => cs.map((c) => `${String(c.name ?? c.text ?? "").trim().toLowerCase()}${c.disabled ? "(disabled)" : ""}`);

Deno.test("listControls: without keepDisabled a pointer-events:none disabled Delete is not listed (product behaviour)", () => {
  page();
  const out = names(listControls({ scope: "[data-ks-lay-root]", attr: "data-ks-lay", items: true }) as never);
  assertEquals(out.some((n) => n.startsWith("delete")), false);
});

Deno.test("listControls keepDisabled: the disabled Delete is listed and marked disabled; enabled controls unchanged", () => {
  page();
  const out = names(listControls({ scope: "[data-ks-lay-root]", attr: "data-ks-lay", items: true, keepDisabled: true }) as never);
  assertEquals(out.includes("delete(disabled)"), true, out.join(","));
  assertEquals(out.includes("cancel"), true, out.join(","));
});
