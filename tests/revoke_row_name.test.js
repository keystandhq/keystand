// A revoke by the key's name: a row whose name only starts (or ends) like ours is another key's, however the rest of its
// name is written or drawn. The one row on the list is that other key, so a press of its button would delete it.
// The text rule runs against tests/minidom.js; what a row DRAWS needs layout, so every variant also runs in a real
// Chromium when playwright-core is here (KEYSTAND_PLAYWRIGHT_CORE, Deno's npm cache, or tests/e2e's install).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const engine = require("../extension/engine.js");
const mini = require("./minidom.js");

const N = "ks-test-pin";
const B = "•".repeat(7);
const click = { rowText: N, name: N, text: "Delete" };

async function pressed(cells, want = click) {
  mini.install(["body", ["table", ["tbody", ["tr", ["td", ...cells], ["td", ["button", "Delete"]]]]]]);
  let n = 0;
  document.querySelector("button").addEventListener("click", () => n++);
  const r = await engine.listKeyRows({ click: want });
  return [n > 0, r];
}

for (const [what, cells, ours] of [
  ["our name alone", [N], true],
  ["our name, then a space and a note", [N + " (wXyZ)"], true],
  ["our name, then a full stop", [N + "."], true],
  ["digits", [N + "2"], false],
  ["-2", [N + "-2"], false],
  ["_old", [N + "_old"], false],
  [".bak", [N + ".bak"], false],
  ["/prod", [N + "/prod"], false],
  ["a letter outside ASCII after", [N + "é"], false],
  ["a combining mark after", [N + "́"], false],
  ["a non-breaking hyphen", [N + "‑2"], false],
  ["a truncating ellipsis", [N + "…"], false],
  ["old- before", ["old-" + N], false],
  ["a letter outside ASCII before", ["é" + N], false],
  ["old. before", ["old." + N], false],
  ["<b>-2</b>", [N, ["b", "-2"]], false],
  ["a badge glued to the name", [N, ["span", "Read Only"]], false],
  ["a zero-width space, then 2", [N + "​2"], false],
  ["a zero-width joiner at the end", [N + "‍"], false],
  ["a word joiner before", ["x⁠" + N], false],
  ["a longer name, and ours in its note", [N + "-2 copied from " + N], false],
]) {
  test(`revoke by name, ${what}: ${ours ? "pressed" : "never pressed"}`, async () => {
    const [did, r] = await pressed(cells);
    assert.strictEqual(did, ours, JSON.stringify(r));
  });
}

test("half a kept mask is our row only with our name whole", async () => {
  const full = "ab12" + B + "...cd34";
  for (const [name, ours] of [[N, true], [N + ".bak", false], [N + "​", false]]) {
    mini.install(["body", ["table", ["tbody", ["tr", ["td", name], ["td", full], ["td", ["button", "Delete"]]]]]]);
    let n = 0;
    document.querySelector("button").addEventListener("click", () => n++);
    const r = await engine.listKeyRows({ click: { display: "ab12" + B, name: N, text: "Delete" } });
    assert.strictEqual(n > 0, ours, name + " " + JSON.stringify(r));
  }
});

test("an expected row text that holds our name needs the name whole", async () => {
  for (const [name, ours] of [[N, true], [N + ".bak", false]]) {
    mini.install(["body", ["table", ["tbody", ["tr", { "data-key-id": "keyfake0001" }, ["td", name], ["td", ["button", "Delete"]]]]]]);
    let n = 0;
    document.querySelector("button").addEventListener("click", () => n++);
    const r = await engine.listKeyRows({ click: { siteKeyId: "keyfake0001", expectRowText: N, name: N, text: "Delete" } });
    assert.strictEqual(n > 0, ours, name + " " + JSON.stringify(r));
  }
});

test("a text id pins our row only with our name whole", async () => {
  for (const [name, ours] of [[N, true], [N + ".bak", false], [N + "​", false]]) {
    mini.install(["body", ["table", ["tbody", ["tr", ["td", name], ["td", "id9x8y7z"], ["td", ["button", "Delete"]]]]]]);
    let n = 0;
    document.querySelector("button").addEventListener("click", () => n++);
    const r = await engine.listKeyRows({ click: { textId: "id9x8y7z", name: N, text: "Delete" } });
    assert.strictEqual(n > 0, ours, name + " " + JSON.stringify(r));
  }
});

test("a confirm dialog that shows a key and names a longer name than ours is refused", async () => {
  for (const [name, ok] of [[N, true], [N + ".bak", false], [N + "​2", false]]) {
    mini.install(["body", ["table", ["tbody", ["tr", ["td", N], ["td", ["button", "Delete"]]]]], ["div", { id: "portal" }]]);
    document.querySelector("button").addEventListener("click", () => {
      document.querySelector("#portal").append(mini.build(["div", { role: "dialog" }, ["p", `Delete ${name} (${B}zzzz)?`], ["button", "Yes, delete"]]));
    });
    assert.ok((await engine.listKeyRows({ click })).clicked);
    const r = await engine.revokeStep({ kind: "confirm", text: "Yes, delete", name: N });
    assert.strictEqual(!!r.ok, ok, name + " " + JSON.stringify(r));
  }
});

test("a confirm page that only names a longer name than ours is not our key's", async () => {
  for (const name of [N + ".bak", N + "é", N + "​2"]) {
    mini.install(["body", ["form", ["p", `Delete ${name}?`], ["button", "Revoke"]]]);
    let n = 0;
    document.querySelector("button").addEventListener("click", () => n++);
    const r = await engine.revokePage({ text: "Revoke", name: N });
    assert.match(String(r.why), /doesn't show our key/, name);
    assert.strictEqual(n, 0);
  }
});

// ---- as drawn: real Chromium ----
async function chromium() {
  const cache = process.platform === "darwin" ? "Library/Caches/deno" : ".cache/deno";
  const tries = [
    process.env.KEYSTAND_PLAYWRIGHT_CORE,
    path.join(os.homedir(), cache, "npm/registry.npmjs.org/playwright-core/1.66.0/index.mjs"),
    path.join(__dirname, "e2e/node_modules/playwright-core/index.mjs"),
  ];
  for (const p of tries) {
    if (!p || !fs.existsSync(p)) continue;
    const { chromium } = await import(pathToFileURL(p).href);
    for (const o of [{}, { channel: "chrome" }]) {
      try { return await chromium.launch(o); } catch (_) { /* the next one */ }
    }
  }
  return null;
}

const ib = (css, t) => `<span style="display:inline-block;${css}">${t}</span>`;
const DRAWN = [
  ["our name alone", N, true],
  ["our name, then a badge drawn apart", N + " " + ib("margin-left:8px", "Expires Soon"), true],
  ["our name, then a full stop", N + ".", true],
  ["our name, then a space and a note", N + " (wXyZ)", true],
  ["our name, a note on the next line", `<div>${N}</div><div>-2 days ago</div>`, true],
  ["digits", N + "2", false],
  ["-2", N + "-2", false],
  ["_old", N + "_old", false],
  [".bak", N + ".bak", false],
  ["a letter outside ASCII after", N + "é", false],
  ["a non-breaking hyphen", N + "‑2", false],
  ["old- before", "old-" + N, false],
  ["letters before", "my" + N, false],
  ["a letter outside ASCII before", "é" + N, false],
  ["badge element, inline, no gap", N + "<span>Read Only</span>", false],
  ["badge element holding -2", N + "<b>-2</b>", false],
  ["badge element before the name", "<span>prod</span>" + N, false],
  ["inline-block, no gap, words", N + ib("", "Expires Soon"), false],
  ["inline-block, no gap, a digit", N + ib("", "2"), false],
  ["inline-block, a gap, then -2", N + ib("margin-left:8px", "-2"), false],
  ["flex children, no gap", `<div style="display:flex"><span>${N}</span><span>-2</span></div>`, false],
  ["flex children, no gap, .bak", `<div style="display:flex"><span>${N}</span><span>.bak</span></div>`, false],
  ["flex children, no gap, before", `<div style="display:flex"><span>old-</span><span>${N}</span></div>`, false],
  ["flex children, no gap, a digit before", `<div style="display:flex"><span>2</span><span>${N}</span></div>`, false],
  ["zero-width space, then 2", N + "​2", false],
  ["zero-width joiner at the end", N + "‍", false],
  ["zero-width space in its own element", N + "<span>​</span><span>2</span>", false],
  ["a word joiner before", "x⁠" + N, false],
  ["a longer name, and ours in its note", N + "-2 copied from " + N, false],
];

test("revoke by name, as Chromium draws the row", { timeout: 120000 }, async (t) => {
  const browser = await chromium();
  if (!browser) return t.skip("no playwright-core or Chromium here");
  try {
    const page = await browser.newPage();
    const src = fs.readFileSync(path.join(__dirname, "../extension/engine.js"), "utf8");
    for (const [what, cell, ours] of DRAWN) {
      await t.test(`${what}: ${ours ? "pressed" : "never pressed"}`, async () => {
        await page.setContent(`<!doctype html><meta charset=utf-8><h1>API keys</h1><table><tbody><tr>` +
          `<td>${cell}</td><td><button onclick="window.pressed = (window.pressed || 0) + 1">Delete</button></td></tr></tbody></table>`);
        await page.evaluate(() => { window.pressed = 0; });
        await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
        const r = await page.evaluate((c) => window.__list({ click: c }), click);
        assert.strictEqual(await page.evaluate(() => window.pressed > 0), ours, JSON.stringify(r));
      });
    }
  } finally { await browser.close(); }
});
