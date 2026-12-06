// The agent's page view (src/extension/snapshot.ts) on hand-built DOM-like trees: no jsdom, no browser.
// tests/snapshot.test.js runs the bundled extension/snapshot.js on tests/minidom.js pages too.
import { assert, assertEquals } from "./_assert.ts";
import { snapshotPage } from "../../src/extension/snapshot.ts";

type N = Record<string, any>;
function h(tag: string, attrs: Record<string, string | boolean> = {}, ...kids: (N | string)[]): N {
  const el: N = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    _a: new Map(Object.entries(attrs).filter(([k]) => k !== "value").map(([k, v]) => [k, String(v)])),
    childNodes: [] as N[],
    parentElement: null,
    getAttribute(n: string) {
      return this._a.has(n) ? this._a.get(n) : null;
    },
    hasAttribute(n: string) {
      return this._a.has(n);
    },
  };
  if ("value" in attrs) el.value = attrs.value;
  for (const k of kids) {
    const c: N = typeof k === "string" ? { nodeType: 3, data: k } : k;
    c.parentElement = el;
    el.childNodes.push(c);
  }
  return el;
}

const KEY = "sk-proj-" + "Ab1c".repeat(10); // runtime-built, never in the source as a key
const snap = (root: N, o: Record<string, unknown> = {}) => snapshotPage({ root, epoch: "t", store: false, ...o });

Deno.test("roles, names, levels and refs in Playwright style", () => {
  const page = h(
    "body",
    {},
    h("nav", {}, h("a", { href: "/home" }, "Home"), h("a", {}, "not a link")),
    h("main", {}, h("h1", {}, "API keys"), h("div", {}, h("span", {}, "Manage your keys"))),
    h("button", { id: "new" }, h("span", {}, "Create new"), " secret key"),
    h("label", { for: "name" }, "Name"),
    h("input", { id: "name", type: "text" }),
    h("input", { type: "checkbox", "aria-label": "Restrict", checked: true }),
    h("div", { role: "button", "aria-label": "Row actions" }, h("svg", {})),
    h("select", { name: "expiry" }, h("option", {}, "30 days"), h("option", {}, "90 days")),
  );
  const s = snap(page);
  assertEquals(s.text.split("\n"), [
    "- navigation:",
    '  - link "Home" [ref=e1]',
    '  - text: "not a link"',
    "- main:",
    '  - heading "API keys" [level=1]',
    '  - text: "Manage your keys"',
    '- button "Create new secret key" [ref=e2]',
    '- text: "Name"',
    '- textbox "Name" [ref=e3]',
    '- checkbox "Restrict" [checked] [ref=e4]',
    '- button "Row actions" [ref=e5]',
    "- combobox [ref=e6]:",
    '  - option "30 days" [ref=e7]',
    '  - option "90 days" [ref=e8]',
  ]);
  assertEquals(s.refs.e2, {
    role: "button",
    name: "Create new secret key",
    selectors: [['aria/Create new secret key[role="button"]'], ["text/Create new secret key"], ["#new"]],
  });
  assertEquals(s.refs.e3.selectors, [['aria/Name[role="textbox"]'], ["#name"]]);
  assertEquals(s.refs.e6.selectors, [['select[name="expiry"]']]);
  assertEquals(s.epoch, "t");
});

Deno.test("key-like strings are masked everywhere: text, names, rows; selectors never carry them", () => {
  const page = h(
    "body",
    {},
    h("dialog", { open: true, "aria-label": "Save your key" }, h("code", {}, KEY), h("button", { title: KEY }, "Copy")),
    h("table", {}, h("tr", { "data-id": KEY }, h("td", {}, "ci-runner"), h("td", {}, KEY.slice(0, 10) + "••••"))),
    h("button", { id: KEY }, "Done"),
  );
  const s = snap(page);
  assert(!s.text.includes(KEY) && !JSON.stringify(s.refs).includes(KEY), s.text);
  assert(s.text.includes("[KEY-LIKE sk-… 48 chars]"), s.text);
  assert(s.text.includes('- row "ci-runner sk-proj-Ab••••" [ref='), s.text);
  const done = Object.values(s.refs).find((r) => r.name === "Done")!;
  assert(!done.selectors.some((x) => x[0].startsWith("#")), "an id that looks like a key is not used as a selector");
});

Deno.test("input values are hidden unless Keyrack typed them (showValues); passwords never show", () => {
  const page = h(
    "body",
    {},
    h("input", { "aria-label": "Key name", value: "keyrack-app-2026-12-05" }),
    h("input", { "aria-label": "Email", value: "someone@example.com" }),
    h("input", { type: "password", "aria-label": "Password", value: "keyrack-app-2026-12-05" }),
    h("textarea", { "aria-label": "Notes" }, "private notes"),
  );
  const s = snap(page, { showValues: ["keyrack-app-2026-12-05"] });
  assertEquals(s.text.split("\n"), [
    '- textbox "Key name" [ref=e1]: "keyrack-app-2026-12-05"',
    '- textbox "Email" [ref=e2]: "[hidden]"',
    '- textbox "Password" [ref=e3]: "[hidden]"',
    '- textbox "Notes" [ref=e4]: "[hidden]"',
  ]);
  assert(!snap(page).text.includes("keyrack-app"));
});

Deno.test("hidden things are skipped; generic wrappers flatten; text merges; long text clips", () => {
  const page = h(
    "body",
    {},
    h("div", { hidden: true }, h("button", {}, "Ghost")),
    h("div", { "aria-hidden": "true" }, "nope"),
    h("div", { style: "display: none" }, "nope"),
    h("script", {}, "var x"),
    h("input", { type: "hidden", value: "secret" }),
    h("div", {}, h("span", {}, "a"), h("span", {}, "b")),
    h("p", {}, "x".repeat(400)),
    h("img", { alt: "" }),
    h("img", { alt: "Logo" }),
    h("div", { role: "presentation" }, h("button", { "aria-labelledby": "l1 l2" })),
    h("span", { id: "l1" }, "Delete"),
    h("span", { id: "l2" }, "row"),
  );
  const s = snap(page);
  const lines = s.text.split("\n");
  assertEquals(lines[0], '- text: "a b"');
  assert(lines[1].startsWith("- paragraph:") && lines[2].endsWith('…"') && lines[2].length < 320, lines[2]);
  assertEquals(lines[3], '- img "Logo"');
  assertEquals(lines[4], '- button "Delete row" [ref=e1]');
  assert(
    !s.text.includes("Ghost") && !s.text.includes("nope") && !s.text.includes("secret") && !s.text.includes("var x"),
  );
});

Deno.test("maxNodes truncates; empty root is fine; names are quoted safely", () => {
  const many = h("body", {}, ...Array.from({ length: 50 }, (_, i) => h("button", {}, `B${i}`)));
  const s = snap(many, { maxNodes: 10 });
  assert(s.truncated);
  assertEquals(Object.keys(s.refs).length, 9);
  assertEquals(snap(h("body", {})).text, "");
  assertEquals(
    snap(h("body", {}, h("button", {}, 'say "hi" \\ now'))).text,
    '- button "say \\"hi\\" \\\\ now" [ref=e1]',
  );
});
