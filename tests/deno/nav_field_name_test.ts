// navmodel-engine (dev branch only, never merged): marker NAV_FIELD_NAME. InstantDB's login (S5 loop 6) puts its email box in an empty
// <label> with only a placeholder: the aria tree names it "" and the navigator read a nameless box (no email field, no form). With the
// marker, a nameless aria text field takes the DOM walk's words and type at the same place, only when the two field counts agree.
import { assertEquals } from "./_assert.ts";
import { fromAria } from "../../src/playwright/snapshot.ts";

const FLAG = new URL("../../../navmodel/s5/run/NAV_FIELD_NAME", import.meta.url).pathname;
async function withFlag<T>(on: boolean, fn: () => T): Promise<T> {
  const had = await Deno.stat(FLAG).then(() => true, () => false);
  if (on && !had) await Deno.writeTextFile(FLAG, "");
  if (!on && had) await Deno.remove(FLAG);
  try {
    return fn();
  } finally {
    if (on && !had) await Deno.remove(FLAG).catch(() => {});
    if (!on && had) await Deno.writeTextFile(FLAG, "");
  }
}
// deno-lint-ignore no-explicit-any
const tree: any = {
  role: "generic",
  children: [{ role: "textbox", name: "" }, { role: "button", name: "Send Code", disabled: true }, {
    role: "link",
    name: "Continue with Google",
  }],
};
const dom = (fields: Array<{ name: string; type: string; autocomplete: string }>) => ({
  captcha: false,
  cover: false,
  fields,
  banner: [],
  anchors: [],
});
const at = { host: "www.example.test", path: "/dash" };

Deno.test("field name: off by default, a placeholder-only box stays nameless", async () => {
  // deno-lint-ignore no-explicit-any
  const s = await withFlag(
    false,
    () => fromAria(tree, at, dom([{ name: "Enter your email address", type: "email", autocomplete: "" }]) as any),
  );
  const tb = s.nodes.find((n) => n.role === "textbox")!;
  assertEquals([tb.name, tb.type ?? null], ["", null]);
});

Deno.test("field name: with NAV_FIELD_NAME the box takes the DOM's words and email type", async () => {
  // deno-lint-ignore no-explicit-any
  const s = await withFlag(
    true,
    () => fromAria(tree, at, dom([{ name: "Enter your email address", type: "email", autocomplete: "" }]) as any),
  );
  const tb = s.nodes.find((n) => n.role === "textbox")!;
  assertEquals([tb.name, tb.type], ["Enter your email address", "email"]);
});

Deno.test("field name: counts that disagree change nothing", async () => {
  // deno-lint-ignore no-explicit-any
  const s = await withFlag(
    true,
    () =>
      fromAria(
        tree,
        at,
        dom([{ name: "Search", type: "search", autocomplete: "" }, {
          name: "Enter your email address",
          type: "email",
          autocomplete: "",
        }]) as any,
      ),
  );
  assertEquals(s.nodes.find((n) => n.role === "textbox")!.name, "");
});
