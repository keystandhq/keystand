// The agent's page view (src/extension/snapshot.ts) on hand-built DOM-like trees: no jsdom, no browser.
// tests/snapshot.test.js runs the bundled extension/snapshot.js on tests/minidom.js pages too.
import { assert, assertEquals } from "./_assert.ts";
import { snapshotPage } from "../../src/extension/snapshot.ts";
import { noKeys } from "../../src/helper/phase3.ts";
import { maskDeep, siteKeyMasker } from "../../src/core/patterns.ts";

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

Deno.test("ids a UI library generates (React useId, Radix, Headless UI, hashed tails) are never a CSS selector", () => {
  const ids = ["radix-«r2»", "headlessui-menu-button-5", "mui-12", "react-aria-7", "rc-tabs-0-tab-1", "btn-a1b2c3"];
  const page = h(
    "body",
    {},
    ...ids.map((id, i) => h("button", { id }, `Go ${i}`)),
    h("button", { id: "new-key" }, "New"),
  );
  const s = snap(page);
  for (const r of Object.values(s.refs)) {
    if (r.name === "New") assertEquals(r.selectors.at(-1), ["#new-key"], "a hand-written id stays");
    else assert(!r.selectors.some((x) => x.join(" ").includes("#") || x.join(" ").includes("[id=")), r.name);
  }
  const tid = snap(h("body", {}, h("button", { "data-testid": "headlessui-dialog-9" }, "Create")));
  assert(!JSON.stringify(tid.refs).includes("data-testid"), JSON.stringify(tid.refs));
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

Deno.test('a Cloudflare account id labelled "Account ID" on dash.cloudflare.com stays; keys are still masked', () => {
  const ACCT = "0123456789abcdef".repeat(2); // a public identifier (32 lowercase hex), not a key
  const OTHER = "fedcba9876543210".repeat(2);
  const page = () =>
    h(
      "body",
      {},
      h("div", {}, h("span", {}, "Account ID"), h("span", {}, ACCT)), // same text item: "Account ID <id>"
      h("h3", {}, "Account ID"), // the label as its own line, the id on the next
      h("p", {}, ACCT),
      h("p", {}, "Zone thing " + OTHER), // unlabelled hex: masked
      h("div", {}, h("span", {}, "Account ID"), h("span", {}, KEY)), // a real key under the label: masked
      h("p", {}, "Account ID " + ACCT.toUpperCase()), // not lowercase hex: masked
    );
  const s = snap(page(), { host: "dash.cloudflare.com" });
  assertEquals(s.text.split(ACCT).length - 1, 2, s.text);
  assert(!s.text.includes(OTHER) && !s.text.includes(KEY) && !s.text.includes(ACCT.toUpperCase()), s.text);
  assert(s.text.includes("[KEY-LIKE sk-… 48 chars]"), s.text);
  // anywhere else the same page is masked as before
  const off = snap(page(), { host: "example.com" });
  assert(!off.text.includes(ACCT) && !off.text.includes(OTHER) && !off.text.includes(KEY), off.text);
  // a hex right after dash.cloudflare.com/ in text stays; after another host it doesn't
  const t2 = snap(h("body", {}, h("p", {}, `https://dash.cloudflare.com/${ACCT}/home and https://x.example/${ACCT}`)), {
    host: "example.com",
  });
  assertEquals(t2.text.split(ACCT).length - 1, 1, t2.text);
  // the helper's last guard (noKeys) agrees: the dashboard's snapshot keeps its labelled ids and the URL's id
  const url = `https://dash.cloudflare.com/${ACCT}/workers/overview`;
  const guarded = noKeys({ url, title: "Overview", text: s.text, look: { text: `Account ID\n${ACCT}\n${OTHER}` } });
  assertEquals(guarded.url, url);
  assertEquals(guarded.text, s.text);
  assertEquals(guarded.look.text, `Account ID\n${ACCT}\n[KEY-LIKE … 32 chars]`);
  // off the dashboard: only the URL form survives
  const elsewhere = noKeys({ url: "https://example.com/x", text: s.text, also: `see ${url}` });
  assert(!elsewhere.text.includes(ACCT) && elsewhere.also === `see ${url}`, JSON.stringify(elsewhere));
  assertEquals(noKeys(`token ${KEY}`), "token [KEY-LIKE sk-… 48 chars]");
  assertEquals(noKeys({ url, key: KEY }).key, "[KEY-LIKE sk-… 48 chars]");
  assertEquals(
    noKeys(`https://dash.cloudflare.com/${ACCT}x/ and https://dash.cloudflare.com/${KEY}`),
    "https://dash.cloudflare.com/[KEY-LIKE … 33 chars]/ and https://dash.cloudflare.com/[KEY-LIKE sk-… 48 chars]",
  );
});

Deno.test("maskRegex: a token in the session site's own key shape is masked however short (refs and text)", () => {
  const FAKE = "fake0".repeat(4); // maptiler's shape (20 base62), under the generic 24
  const page = h(
    "body",
    {},
    h("table", {}, h("tr", {}, h("td", {}, h("a", { href: "/k" }, FAKE)), h("td", {}, "Default key"))),
    h("p", {}, `inline ${FAKE}. and ${FAKE}x is longer`),
  );
  const plain = snap(page);
  assert(plain.text.includes(FAKE), "no maskRegex: no extra masking (no generic 20-character rule)");
  const s = snap(page, { maskRegex: "[A-Za-z0-9]{20}" });
  assert(!JSON.stringify(s.refs).includes(`"${FAKE}`) && !s.text.includes(` ${FAKE}.`), s.text);
  assert(s.text.includes('link "[KEY-LIKE … 20 chars]"'), s.text);
  assert(s.text.includes(`${FAKE}x`), "a longer token is not cut into a key");
  assertEquals(snap(page, { maskRegex: "([" }).text, plain.text); // a broken regex is ignored
});

Deno.test("siteKeyMasker / maskDeep: whole tokens of the site's shape only; epoch kept; none without a regex", () => {
  const FAKE = "fake0".repeat(4);
  const m = siteKeyMasker("[A-Za-z0-9]{20}")!;
  assertEquals(m(`key ${FAKE} here`), "key [KEY-LIKE … 20 chars] here");
  assertEquals(m(`${FAKE}0 and x-${FAKE}`), `${FAKE}0 and x-${FAKE}`); // part of a longer key-character run
  assertEquals(m(`/keys/${FAKE}/`), "/keys/[KEY-LIKE … 20 chars]/");
  assertEquals(siteKeyMasker(null), null);
  assertEquals(siteKeyMasker("(["), null);
  assertEquals(maskDeep({ epoch: FAKE, a: [FAKE], b: { c: FAKE } }, m), {
    epoch: FAKE,
    a: ["[KEY-LIKE … 20 chars]"],
    b: { c: "[KEY-LIKE … 20 chars]" },
  });
  assertEquals(maskDeep({ a: FAKE }, null), { a: FAKE });
});

// ---- controls the snapshot used to miss (learning runs 2026-12-08: Jina, Zilliz, Weaviate, Ideogram) ----

Deno.test("open shadow roots are walked (slots show what is assigned to them); refs carry a pierce/ selector", () => {
  const host = h("auth-widget", {}, h("span", { slot: "title" }, "Sign in to Lab"));
  const slot = h("slot", { name: "title" });
  slot.assignedNodes = () => host.childNodes;
  const btn = h("button", { id: "go" }, "Continue with Google");
  const sr: N = { nodeType: 11, host, childNodes: [h("h2", {}, slot), btn] };
  btn.getRootNode = () => sr;
  host.shadowRoot = sr;
  const s = snap(h("body", {}, host));
  assertEquals(s.text.split("\n"), [
    '- heading "Sign in to Lab" [level=2]',
    '- button "Continue with Google" [ref=e1]',
  ]);
  assertEquals(s.refs.e1.selectors[2], ["pierce/#go"]);
});

Deno.test("a same-origin frame's document is walked; a frame of another origin stays closed", () => {
  const inner = h("body", {}, h("label", { for: "em" }, "Email"), h("input", { id: "em", type: "email" }));
  const fr = h("iframe", { id: "auth" });
  fr.contentDocument = { body: inner, documentElement: h("html", {}, inner) };
  const other = h("iframe", { title: "elsewhere" });
  Object.defineProperty(other, "contentDocument", {
    get() {
      throw new Error("SecurityError");
    },
  });
  const s = snap(h("body", {}, fr, other));
  assertEquals(s.text.split("\n"), ['- text: "Email"', '- textbox "Email" [ref=e1]']);
});

Deno.test("aria-hidden left on an app root (no modal open) is walked when it holds controls; under a modal it isn't", () => {
  const app = () =>
    h(
      "div",
      { id: "root", "aria-hidden": "true" },
      h("nav", {}, h("a", { href: "/keys" }, "API keys"), h("span", { "aria-hidden": "true" }, "chevron_right")),
      h("button", {}, h("span", { "aria-hidden": "true" }, "add"), "New key"),
    );
  const s = snap(h("body", {}, app(), h("div", { "aria-hidden": "true" }, "decorative")));
  assertEquals(s.text.split("\n"), [
    "- navigation:",
    '  - link "API keys" [ref=e1]',
    '- button "New key" [ref=e2]',
  ]);
  const modal = snap(
    h("body", {}, app(), h("div", { role: "dialog", "aria-modal": "true" }, h("button", {}, "Close"))),
  );
  assertEquals(modal.text.split("\n"), ["- dialog [ref=e1]:", '  - button "Close" [ref=e2]']);
});

Deno.test("clickable things with no control role get a ref: <a> without href and a handler, tabindex items", () => {
  const s = snap(
    h(
      "body",
      {},
      h("a", { onclick: "go()" }, "Continue with GitHub"),
      h("div", { role: "listitem", tabindex: "0" }, h("span", {}, "Billing")),
      h("div", { tabindex: "0" }, h("button", {}, "Inner")), // holds a real control: that one gets the ref
      h("div", { tabindex: "-1" }, "Not focusable"),
      h("a", {}, "plain text in an anchor"),
      h("div", { onclick: "x()" }, "y".repeat(120)), // too long to be a control's name
    ),
  );
  const lines = s.text.split("\n");
  assertEquals(lines.slice(0, 3), [
    '- link "Continue with GitHub" [ref=e1]',
    '- button "Billing" [ref=e2]',
    '- button "Inner" [ref=e3]',
  ]);
  assertEquals(Object.keys(s.refs).length, 3, s.text);
});

Deno.test("visibility:hidden hides an element's own text, not a child that sets visibility:visible (Jina's toolbar)", () => {
  const page = h(
    "body",
    {},
    h(
      "div",
      { style: "visibility: hidden" },
      "hidden shell text",
      h(
        "header",
        { style: "visibility: visible" },
        h("button", {}, "Log in"),
        h("a", { href: "/billing" }, "API Key & Billing"),
      ),
      h("div", {}, h("button", {}, "Still hidden")),
    ),
    h("main", {}, h("h1", {}, "Reader")),
  );
  assertEquals(snap(page).text.split("\n"), [
    "- banner:",
    '  - button "Log in" [ref=e1]',
    '  - link "API Key & Billing" [ref=e2]',
    "- main:",
    '  - heading "Reader" [level=1]',
  ]);
});
