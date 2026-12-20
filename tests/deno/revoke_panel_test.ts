// revoke.panel (engine 16, Playwright only): the in-page finder (src/playwright/panel_page.ts) on tests/minidom.js pages,
// placeholder names only. The Instatus shape (a panel drawn inside our row, or straight after it), the GoldRush shape (a
// panel beside the list, drawn again for our key), and the stops: two panels, none, a dialog, a toast, another key's row.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { findPanel, markPanelBefore } from "../../src/playwright/panel_page.ts";

// tests/minidom.js is a CommonJS file; load it by evaluating its text (core_test.ts allows no node: imports here)
const mod: { exports: any } = { exports: {} };
new Function("module", "exports", await Deno.readTextFile(new URL("../minidom.js", import.meta.url)))(mod, mod.exports);
const { build, install } = mod.exports;

const OURS = "ks-test-a";
const ours = [OURS, "mk_...wxyz"];
const row = (n: number, name: string, extra: any[] = []) => [
  "li",
  { "data-ks-row": String(n) },
  ["span", {}, name],
  ["button", { "aria-label": `Details for ${name}` }, "Details"],
  ...extra,
];
const doc = () => document as any;
const q = (s: string) => doc().querySelector(s);
const panelBox = (name: string, ctls: string[]) => [
  "div",
  { class: "panel" },
  ["h2", {}, name],
  ...ctls.map((c) => ["button", {}, c]),
];

Deno.test("panel: drawn inside our row (Instatus): the row is the panel; the neighbour row's words are not in it", () => {
  install(["body", ["ul", {}, row(0, "Personal key"), row(1, OURS)]]);
  assert(markPanelBefore(1));
  q('[data-ks-row="1"]').append(
    build(["div", {}, ...["Edit", "Rotate", "Copy key ID", "Revoke"].map((c) => ["button", {}, c])]),
  );
  const p = findPanel({ n: 1, ours });
  assertEquals([p.count, p.how], [1, "row"]);
  assert(q('[data-ks-row="1"]').hasAttribute("data-ks-panel"));
  assert(p.text.includes("Revoke") && p.text.includes(OURS) && !p.text.includes("Personal"));
});

Deno.test("panel: a control merely drawn again in our row is not a panel (no more controls than before)", () => {
  install(["body", ["ul", {}, row(0, "Personal key"), row(1, OURS)]]);
  assert(markPanelBefore(1));
  const mine = q('[data-ks-row="1"]');
  mine.children[1].remove();
  mine.append(build(["button", { "aria-label": `Details for ${OURS}` }, "Hide"]));
  const p = findPanel({ n: 1, ours });
  assertEquals(p.count, 0);
  assertEquals(doc().querySelectorAll("[data-ks-panel]").length, 0);
});

Deno.test("panel: drawn straight after our row, naming nothing: ours by place", () => {
  install(["body", ["ul", {}, row(0, "Personal key"), row(1, OURS), row(2, "production")]]);
  assert(markPanelBefore(1));
  const list = q("ul");
  const third = q('[data-ks-row="2"]');
  third.remove();
  list.append(build(["li", {}, ["button", {}, "Edit"], ["button", {}, "Revoke"]]));
  list.append(third);
  const p = findPanel({ n: 1, ours });
  assertEquals([p.count, p.how], [1, "next"]);
  assert(p.text.includes("Revoke"));
});

Deno.test("panel: a new box after ANOTHER key's row is not ours", () => {
  install(["body", ["ul", {}, row(0, "Personal key"), row(1, OURS)]]);
  assert(markPanelBefore(1));
  const list = q("ul");
  const mine = q('[data-ks-row="1"]');
  mine.remove();
  list.append(build(["li", {}, ["button", {}, "Edit"], ["button", {}, "Revoke"]]));
  list.append(mine);
  assertEquals(findPanel({ n: 1, ours }).count, 0);
});

Deno.test("panel: beside the list, drawn again for our key (GoldRush): the panel's column, outside every row", () => {
  install([
    "body",
    ["nav", {}, ["a", { href: "/" }, OURS]],
    [
      "div",
      { class: "grid" },
      ["ul", {}, row(0, "production"), row(1, OURS)],
      ["div", { class: "side" }, panelBox("production", ["Quick start", "Details"])],
    ],
  ]);
  assert(markPanelBefore(1));
  // the press selects our key: the panel's insides are drawn again for it
  const side = q(".side");
  side.children[0].remove();
  side.append(build(panelBox(OURS, ["Quick start", "Details", "Delete key"])));
  const p = findPanel({ n: 1, ours });
  assertEquals([p.count, p.how], [1, "named"]);
  assert(q(".side").hasAttribute("data-ks-panel"), "grown to the largest box that holds no key row");
  assert(p.text.includes("Delete key") && !p.text.includes("production"));
});

Deno.test("panel: two boxes that could be our key's panel: a stop, nothing tagged", () => {
  install([
    "body",
    [
      "div",
      { class: "grid" },
      ["ul", {}, row(0, "production"), row(1, OURS)],
      ["section", {}, panelBox(OURS, ["Delete key"])],
    ],
    ["section", {}, panelBox(OURS, ["Delete key"])],
  ]);
  assert(markPanelBefore(1));
  const p = findPanel({ n: 1, ours });
  assertEquals(p.count, 2);
  assertEquals(doc().querySelectorAll("[data-ks-panel]").length, 0);
});

Deno.test("panel: a dialog, a toast or the nav that names our key is never the panel", () => {
  install([
    "body",
    ["nav", {}, ["a", { href: "/k" }, OURS]],
    ["ul", {}, row(0, "production"), row(1, OURS)],
  ]);
  assert(markPanelBefore(1));
  doc().body.append(build(["div", { role: "dialog" }, ["p", {}, `Delete ${OURS}?`], ["button", {}, "Confirm"]]));
  doc().body.append(build(["div", { class: "Toast-root" }, ["p", {}, `${OURS} created`], ["button", {}, "Undo"]]));
  doc().body.append(build(["div", { role: "status" }, ["p", {}, OURS], ["button", {}, "Close"]]));
  assertEquals(findPanel({ n: 1, ours }).count, 0);
  // with the real panel there as well, the panel alone is found
  doc().body.append(build(["aside", {}, panelBox(OURS, ["Delete key"])]));
  const p = findPanel({ n: 1, ours });
  assertEquals([p.count, p.how], [1, "named"]);
  assert(!p.text.includes("Confirm") && !p.text.includes("Undo"));
});

Deno.test("panel: a box that holds a key row, or sits in another key's row, is never the panel", () => {
  install(["body", ["ul", {}, row(0, "production"), row(1, OURS)]]);
  assert(markPanelBefore(1));
  // drawn inside ANOTHER key's row, naming ours
  q('[data-ks-row="0"]').append(build(["div", {}, ["p", {}, OURS], ["button", {}, "Delete key"]]));
  assertEquals(findPanel({ n: 1, ours }).count, 0);
  // our row gone from the page: no row rule, and nothing outside the rows names us
  q('[data-ks-row="1"]').remove();
  assertEquals(findPanel({ n: 1, ours }).count, 0);
});

Deno.test("panel: markPanelBefore says false when our row is not on the page", () => {
  install(["body", ["ul", {}, row(0, "production")]]);
  assertEquals(markPanelBefore(1), false);
});
