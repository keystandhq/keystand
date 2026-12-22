// The snapshot (src/playwright/snapshot.ts): words only, the line form, the diff, and the two sources. No browser here
// (the browser side is tests/deno/pw_reach_test.ts).
import { assert, assertEquals } from "./_assert.ts";
import { loadScreens } from "./_screens.ts";
import {
  type AriaNode,
  CAPS,
  diffLines,
  diffSnaps,
  type DomRaw,
  fromAria,
  fromDom,
  parseLines,
  type SnapPage,
  takeSnapshot,
  toLines,
  words,
} from "../../src/playwright/snapshot.ts";

const KEY = "sk_live_" + "abcdefghijklmnopqrstuvwxyz123456";

// what page.ariaSnapshotJSON({ mode: "ai" }) gave for a stand-in page on playwright-core 1.66 (trimmed)
const TREE: AriaNode[] = [{
  role: "generic",
  ref: "e1",
  children: [
    { role: "heading", name: "API keys", level: 1, ref: "e2" },
    {
      role: "generic",
      ref: "e3",
      children: [{ role: "button", name: "Accept all", ref: "e4" }, { role: "button", name: "Reject all", ref: "e5" }],
    },
    {
      role: "generic",
      ref: "e6",
      children: ["Email", { role: "textbox", name: "Email", ref: "e7", text: "someone@example.org" }],
    },
    {
      role: "generic",
      ref: "e8",
      children: ["Password", { role: "textbox", name: "Password", ref: "e9", text: "hunter2-typed-secret" }],
    },
    { role: "checkbox", name: "I agree to the Terms", required: true, ref: "e10" },
    { role: "button", name: "Continue", disabled: true, ref: "e13" },
    { role: "link", ref: "e16", url: "/auth/google", children: [{ role: "img", name: "Google", ref: "e17" }] },
    { role: "link", ref: "e40", url: "https://github.com/login/oauth/authorize?client_id=abc" },
    {
      role: "dialog",
      name: "Create API Key",
      ref: "e18",
      children: [
        { role: "textbox", name: "e.g. my-api-key", ref: "e19", text: "typed-name" },
        { role: "button", name: "Create key", ref: "e20" },
        { role: "menu", ref: "e21", children: [{ role: "menuitem", name: "Delete", ref: "e22" }] },
      ],
    },
    {
      role: "table",
      ref: "e23",
      children: [{
        role: "row",
        ref: "e25",
        children: [
          { role: "cell", name: "ks-abc", ref: "e26" },
          { role: "cell", name: KEY, ref: "e27" },
          { role: "cell", ref: "e28", children: [{ role: "button", name: "Revoke", ref: "e29" }] },
        ],
      }],
    },
    { role: "iframe", ref: "e30", children: [{ role: "button", name: "Inner frame button", ref: "f1e2" }] },
    { role: "paragraph", ref: "e31", text: `Some paragraph of page text with ${KEY} in it` },
  ],
}];
const SIGNS: DomRaw = {
  host: "demo.test",
  path: "/keys",
  captcha: false,
  cover: false,
  fields: [{ name: "Email", type: "email", autocomplete: "email" }, {
    name: "Password",
    type: "password",
    autocomplete: "",
  }],
  banner: ["Accept all", "Reject all"],
  headings: [],
  texts: [],
  rows: [],
  nodes: [],
  truncated: false,
};

Deno.test("snapshot: words() masks key-like text and emails, drops long digit runs, cuts to size", () => {
  assertEquals(words(`  Copy   ${KEY} `), "Copy <masked>");
  assertEquals(words("Signed in as jane.doe@example.org"), "Signed in as <email>");
  assertEquals(words("Order 12345678901"), "Order <digits>");
  assertEquals(words("abc123def456ghi7"), "<masked>"); // 16 mixed characters: shorter than the 24-character rule, still not words
  assertEquals(words("x".repeat(300)).length, CAPS.name);
  assertEquals(words("Step 1 of 2"), "Step 1 of 2");
});

Deno.test("snapshot (aria): names, containment and states are kept; a typed value, a password and a key are not", () => {
  const snap = fromAria(TREE, { host: "demo.test", path: "/keys" }, SIGNS);
  const text = JSON.stringify(snap) + toLines(snap).join("\n");
  for (const leak of ["someone@example.org", "hunter2", "typed-name", KEY, "client_id"]) {
    assert(!text.includes(leak), leak);
  }
  assertEquals(toLines(snap), [
    "sign cover",
    'heading "API keys"',
    'text "Some paragraph of page text with <masked> in it"',
    'row "ks-abc <masked> Revoke"',
    '[1] button "Accept all" (banner)',
    '[2] button "Reject all" (banner)',
    '[3] textbox "Email" type=email filled',
    '[4] textbox "Password" type=password filled',
    '[5] checkbox "I agree to the Terms" unticked required',
    '[6] button "Continue" disabled',
    '[7] link "Google"',
    '[8] link "github login oauth authorize"',
    '[9] textbox "e.g. my-api-key" filled (dialog "Create API Key")',
    '[10] button "Create key" (dialog "Create API Key")',
    '[11] menuitem "Delete" (menu)',
    '[12] button "Revoke"',
    '[13] button "Inner frame button" (iframe)',
  ]);
  // each node keeps the ref a press would use; the ref is never printed
  assertEquals(snap.nodes.find((n) => n.name === "Reject all")?.ref, "e5");
  assertEquals(snap.nodes.find((n) => n.name === "Inner frame button")?.ref, "f1e2");
});

Deno.test("snapshot: the line form round-trips, for every fixture", () => {
  for (const f of [...loadScreens("tuned"), ...loadScreens("holdout")]) {
    const again = parseLines(toLines(f.snap), f.snap);
    assertEquals(toLines(again), toLines(f.snap), f.name);
    assertEquals(again.nodes, f.snap.nodes, f.name);
  }
  const snap = fromAria(TREE, { host: "demo.test", path: "/keys" }, SIGNS);
  const back = parseLines(toLines(snap), snap);
  assertEquals(back.nodes.map((n) => ({ ...n })), snap.nodes.map(({ ref: _r, ...n }) => n));
});

Deno.test("snapshot: capped in size (controls, characters), and it says when it cut", () => {
  const many: AriaNode[] = Array.from(
    { length: 400 },
    (_, i) => ({ role: "button", name: `Button number ${i % 7} ${"word ".repeat(30)}` }),
  );
  const snap = fromAria(many, { host: "a.test", path: "/" });
  assertEquals(snap.nodes.length, CAPS.nodes);
  assert(snap.truncated);
  assert(snap.nodes.every((n) => n.name.length <= CAPS.name));
  const lines = toLines(snap);
  assert(lines.join("\n").length <= CAPS.chars + 4, String(lines.join("\n").length));
  assertEquals(lines.at(-1), "...");
});

Deno.test("snapshot diff: what a press opened and closed, a new row, a toggled box; the same page twice is no change", () => {
  const keys = parseLines(['heading "API keys"', '[1] button "Create API key"', 'row "prod <masked>"']);
  const open = parseLines([
    'heading "API keys"',
    'heading "Create API Key" (dialog)',
    '[1] button "Create API key"',
    '[2] textbox "Name" empty (dialog "Create API Key")',
    '[3] button "Create key" disabled (dialog "Create API Key")',
    'row "prod <masked>"',
  ]);
  assertEquals(diffSnaps(keys, keys).changed, false);
  const d = diffSnaps(keys, open);
  assertEquals([d.changed, d.moved, d.opened, d.closed], [true, false, [{ in: "dialog", name: "Create API Key" }], []]);
  assertEquals(d.added.map((n) => n.name), ["Name", "Create key"]);
  assertEquals(diffLines(d), [
    'opened dialog "Create API Key"',
    'new heading "Create API Key"',
    '+ [2] textbox "Name" empty (dialog "Create API Key")',
    '+ [3] button "Create key" disabled (dialog "Create API Key")',
  ]);
  const back = diffSnaps(open, keys);
  assertEquals([back.closed, back.removed.length], [[{ in: "dialog", name: "Create API Key" }], 2]);
  // a list gained a row
  const more = parseLines([
    'heading "API keys"',
    '[1] button "Create API key"',
    'row "prod <masked>"',
    'row "ks-a1b2 <masked>"',
  ]);
  assertEquals(diffLines(diffSnaps(keys, more)), ['new row "ks-a1b2 <masked>"']);
  assertEquals(diffSnaps(more, keys).goneRows, ["ks-a1b2 <masked>"]);
  // the same control, another state
  const a = parseLines(['[1] checkbox "I agree to the Terms" unticked', '[2] button "Continue" disabled']);
  const b = parseLines(['[1] checkbox "I agree to the Terms" ticked', '[2] button "Continue"']);
  const t = diffSnaps(a, b);
  assertEquals([t.changed, t.added, t.removed, t.toggled.map((n) => n.name)], [true, [], [], [
    "I agree to the Terms",
    "Continue",
  ]]);
  // two buttons with one name: one more is one added, not none
  const two = parseLines(['[1] button "Revoke"', '[2] button "Revoke"']);
  assertEquals(diffSnaps(parseLines(['[1] button "Revoke"']), two).added.length, 1);
  // another address is a change even when the controls are the same
  assertEquals(diffSnaps(keys, { ...keys, path: "/other" }).moved, true);
});

Deno.test("snapshot (dom): the walk's answer becomes the same shape, scrubbed", () => {
  const raw: DomRaw = {
    ...SIGNS,
    headings: [{ text: "Welcome jane@example.org", in: "page" }],
    texts: [`Your key ${KEY}`],
    rows: [`prod ${KEY} Revoke`],
    nodes: [
      {
        role: "textbox",
        name: "Password",
        type: "password",
        autocomplete: "current-password",
        in: "page",
        empty: false,
        ref: "1",
      },
      {
        role: "textbox",
        name: "Code",
        type: "text",
        autocomplete: "one-time-code",
        in: "dialog",
        inName: "Verify",
        empty: true,
        ref: "2",
      },
      { role: "checkbox", name: "Remember me", type: "checkbox", autocomplete: "", in: "page", ticked: true, ref: "3" },
      { role: "button", name: `Copy ${KEY}`, type: "", autocomplete: "", in: "page", disabled: true, ref: "4" },
    ],
  };
  const snap = fromDom(raw);
  assertEquals(toLines(snap), [
    "sign cover",
    'heading "Welcome <email>"',
    'text "Your key <masked>"',
    'row "prod <masked> Revoke"',
    '[1] textbox "Password" type=password filled',
    '[2] textbox "Code" type=otp empty (dialog "Verify")',
    '[3] checkbox "Remember me" ticked',
    '[4] button "Copy <masked>" disabled',
  ]);
});

Deno.test("snapshot: aria first; a core or bridge that does not answer falls back to the walk; a hang gives up in its budget; never throws", async () => {
  const raw: DomRaw = { ...SIGNS, nodes: [{ role: "button", name: "Skip", type: "", autocomplete: "", in: "page" }] };
  const asked: string[] = [];
  const page = (aria: SnapPage["ariaSnapshotJSON"] | undefined, evaluate: SnapPage["evaluate"]): SnapPage => ({
    url: () => "https://demo.test/keys?token=abc",
    evaluate,
    ...(aria ? { ariaSnapshotJSON: aria } : {}),
  });
  const walk = <T>(
    expr: string,
  ) => (asked.push(/"signs", (true|false), \(\) => \(function captchaOnPage\b[\s\S]*\)$/.test(expr) ? "signs" : "all"),
    Promise.resolve(raw as T));
  const a = await takeSnapshot(page(() => Promise.resolve(TREE), walk));
  assertEquals([a?.source, a?.host, a?.path, asked], ["aria", "demo.test", "/keys", ["signs"]]);
  asked.length = 0;
  const b = await takeSnapshot(page(() => Promise.reject(new Error("Protocol error: not supported")), walk));
  assertEquals([b?.source, b?.nodes.map((n) => n.name), asked], ["dom", ["Skip"], ["signs", "all"]]);
  asked.length = 0;
  const c = await takeSnapshot(page(undefined, walk)); // an older core: no aria snapshot at all
  assertEquals([c?.source, asked], ["dom", ["all"]]);
  const d = await takeSnapshot(page(() => Promise.resolve(TREE), walk), { prefer: "dom" });
  assertEquals(d?.source, "dom");
  const t0 = Date.now();
  assertEquals(
    await takeSnapshot(page(() => new Promise(() => {}), () => new Promise(() => {})), { budgetMs: 120 }),
    null,
  );
  assert(Date.now() - t0 < 1000);
  assertEquals(await takeSnapshot(page(undefined, () => Promise.reject(new Error("closed")))), null);
});

Deno.test("snapshot (aria): a provider <a> with no href, which the aria tree has no role for, is a button by the DOM's look (io.net)", () => {
  const tree: AriaNode[] = [{ role: "heading", name: "Welcome", level: 2 }, "Login with Email"];
  const snap = fromAria(tree, { host: "ai.demo.test", path: "/login" }, {
    captcha: false,
    cover: false,
    fields: [],
    banner: [],
    anchors: ["Google", "GitHub"],
  });
  assertEquals(snap.nodes.map((n) => [n.role, n.name, n.ref]), [["button", "Google", undefined], [
    "button",
    "GitHub",
    undefined,
  ]]);
  // a control the tree already names is not listed twice
  const both = fromAria([{ role: "button", name: "Google", ref: "e1" }], { host: "a.test", path: "/login" }, {
    captcha: false,
    cover: false,
    fields: [],
    banner: [],
    anchors: ["Google"],
  });
  assertEquals(both.nodes.length, 1);
  assertEquals(both.nodes[0].ref, "e1");
});
