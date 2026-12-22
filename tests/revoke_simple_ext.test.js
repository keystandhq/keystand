// The simple row finder in the extension engine (docs/revoke-simple.md, decided 2026-12-18; src/core/rowfind.ts mirrored in
// extension/engine.js). Layout still matters to the page (a badge drawn apart), so the row cases run in real Chromium when
// playwright-core is here (KEYSTAND_PLAYWRIGHT_CORE, Deno's npm cache, or tests/e2e's install). They are the same cases as
// the Playwright fake pages in tests/deno/revoke_simple_test.ts. The dialog case runs against tests/minidom.js.
// Each case counts which row's Delete was pressed. Placeholder names only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const engine = require("../extension/engine.js");
const mini = require("./minidom.js");

const N = "keystand-k-demo-w5dt";
const click = (more = {}) => ({ name: N, simple: true, text: "Delete", ...more });
const row = (cell, { button = true, aria = "" } = {}) =>
  `<tr><td>${cell}</td><td>${
    button
      ? `<button ${
        aria ? `aria-label="${aria}"` : ""
      } onclick="window.pressed.push(this.closest('tr').children[0].innerText)">Delete</button>`
      : ""
  }</td></tr>`;

async function chromium() {
  const cache = process.platform === "darwin" ? "Library/Caches/deno" : ".cache/deno";
  const tries = [
    process.env.KEYSTAND_PW_CORE,
    process.env.KEYSTAND_PLAYWRIGHT_CORE,
    path.join(os.homedir(), cache, "npm/registry.npmjs.org/playwright-core/1.66.0/index.mjs"),
    path.join(__dirname, "e2e/node_modules/playwright-core/index.mjs"),
  ];
  for (const p of tries) {
    if (!p || !fs.existsSync(p)) continue;
    const { chromium } = await import(pathToFileURL(p).href);
    for (const o of [{}, { channel: "chrome" }]) {
      try {
        return await chromium.launch(o);
      } catch (_) { /* the next one */ }
    }
  }
  return null;
}

test("the finder on real pages", { timeout: 180000 }, async (t) => {
  const browser = await chromium();
  if (!browser) return t.skip("no playwright-core or Chromium here");
  try {
    const page = await browser.newPage();
    const src = fs.readFileSync(path.join(__dirname, "../extension/engine.js"), "utf8");
    // returns [the names of the rows whose Delete was pressed, the engine's answer]
    const run = async (rows, want = click(), head = "") => {
      await page.setContent(
        `<!doctype html><meta charset=utf-8><h1>API keys</h1><table>${head}<tbody>${rows.join("")}</tbody></table>`,
      );
      await page.evaluate(() => {
        window.pressed = [];
      });
      await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
      const r = await page.evaluate((c) => window.__list({ click: c }), want);
      return [await page.evaluate(() => window.pressed), r];
    };
    const only = (pressed, name = N) =>
      assert.ok(
        pressed.length === 1 && pressed[0].startsWith(name) && !pressed[0].startsWith(name + "-") &&
          !pressed[0].startsWith(name + "."),
        JSON.stringify(pressed),
      );

    await t.test("deepinfra: a single 'Actions for <name>' row is ours, clearly: deleted with no question", async () => {
      const [p, r] = await run([row(N, { aria: `Actions for ${N}` })]);
      only(p);
      assert.strictEqual(r.clicked, true, JSON.stringify(r));
      assert.strictEqual(r.found.clear, true);
      assert.ok(r.found.tools.includes("name-whole"), JSON.stringify(r.found));
      assert.strictEqual(r.found.confirmed, "none");
    });

    await t.test("a name beside a badge or suffix text is ours", async () => {
      const [p, r] = await run([row(`${N}<span style="margin-left:8px">Read Only</span>`), row("production")]);
      only(p);
      assert.strictEqual(r.found.clear, true, JSON.stringify(r.found));
    });

    await t.test("a name glued to a suffix with no gap is still found (the name tool), below the bar: it asks", async () => {
      const [p, r] = await run([row(N + "Read Only"), row("production")]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.ask, true, JSON.stringify(r));
      assert.deepStrictEqual(r.found.tools, ["name"]);
    });

    await t.test("a name cut off with an ellipsis is ours", async () => {
      const [p, r] = await run([row(N.slice(0, 14) + "…"), row("production")]);
      assert.strictEqual(p.length, 1, JSON.stringify(r));
      assert.ok(r.found.tools.includes("name-cut") && r.found.clear, JSON.stringify(r.found));
    });

    await t.test("e2b: a generated label holding the site's key prefix still matches", async () => {
      const e2b = "keystand-ks-e2b-p7bf";
      const [p, r] = await run([row(e2b)], click({ name: e2b }));
      only(p, e2b);
      assert.strictEqual(r.found.clear, true, JSON.stringify(r));
    });

    await t.test("two similar rows: ours (the whole name) is deleted, the longer name is never pressed", async () => {
      const [p, r] = await run([row(N + "-2"), row(N), row(N + ".bak")]);
      only(p);
      assert.strictEqual(r.found.clear, true, JSON.stringify(r));
    });

    await t.test("two rows both exactly our name: a tie with the candidates, nothing pressed", async () => {
      const [p, r] = await run([row(N), row(N), row("production")]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.tie, true, JSON.stringify(r));
      assert.strictEqual(r.candidates.length, 2);
    });

    await t.test("a longer name alone (our row gone): low probability, asks once, never deletes unless sure", async () => {
      const [p, r] = await run([row(N + "-2"), row("production")]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.ask, true, JSON.stringify(r));
      const [p2, r2] = await run([row(N + "-2"), row("production")], click({ sure: true }));
      assert.strictEqual(p2.length, 1, JSON.stringify(r2));
      assert.strictEqual(r2.found.confirmed, "flag");
    });

    await t.test("an empty list: nothing is pressed, and the answer is 'no row looks like our key'", async () => {
      const [p, r] = await run([]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.none, true, JSON.stringify(r));
      assert.strictEqual(r.rows, 0);
    });

    await t.test("a header drawn as a row is never a key's row (not even 'the only row')", async () => {
      const [p, r] = await run([row("Name Created Last used Actions", { button: false })]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.none, true, JSON.stringify(r));
      // and a real key beside it is found without it
      const [p2, r2] = await run([row("Name Created Actions", { button: false }), row(N)]);
      only(p2);
      assert.strictEqual(r2.found.clear, true, JSON.stringify(r2));
    });

    await t.test("rows that do not look like ours on a drawn list: none, with the list marked drawn", async () => {
      const [p, r] = await run([row("one-key"), row("two-key")]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.none, true);
      assert.strictEqual(r.drawn, 2);
    });

    await t.test("the only row left is not ours (2026-12-21): none, never pressed, not even with sure", async () => {
      const [p, r] = await run([row("my laptop key")]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.none, true, JSON.stringify(r));
      assert.strictEqual(r.drawn, 1);
      const [p2, r2] = await run([row("my laptop key")], click({ sure: true, siteKeyId: "key_abc123xyz" }));
      assert.deepStrictEqual(p2, []);
      assert.strictEqual(r2.none, true, JSON.stringify(r2));
    });

    await t.test("the site's id is the first tool", async () => {
      await page.setContent(
        `<!doctype html><table><tbody><tr data-id="key_abc123xyz"><td>production</td><td><button onclick="window.pressed.push('id')">Delete</button></td></tr><tr><td>${N}</td><td><button onclick="window.pressed.push('name')">Delete</button></td></tr></tbody></table>`,
      );
      await page.evaluate(() => {
        window.pressed = [];
      });
      await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
      const r = await page.evaluate((c) => window.__list({ click: c }), click({ siteKeyId: "key_abc123xyz" }));
      assert.deepStrictEqual(await page.evaluate(() => window.pressed), ["id"], JSON.stringify(r));
      assert.strictEqual(r.found.by, "id");
    });

    await t.test("our row has no button and another row does: nothing is pressed", async () => {
      const [p, r] = await run([row(N, { button: false }), row("other-key")]);
      assert.deepStrictEqual(p, [], JSON.stringify(r));
      assert.strictEqual(r.clicked, false);
    });

    await t.test("bulk controls are never the row's button", async () => {
      await page.setContent(
        `<!doctype html><meta charset=utf-8><button onclick="window.pressed.push('all')">Delete</button><table><tbody><tr><td>${N}</td><td></td></tr></tbody></table>`,
      );
      await page.evaluate(() => {
        window.pressed = [];
      });
      await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
      await page.evaluate((c) => window.__list({ click: c }), click());
      assert.deepStrictEqual(await page.evaluate(() => window.pressed), []);
    });

    await t.test("finder mode (the proof after a delete): our row present, a longer name is not ours, drawn list", async () => {
      const look = async (rows) => {
        await page.setContent(`<!doctype html><table><tbody>${rows.join("")}</tbody></table>`);
        await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
        return await page.evaluate((c) => window.__list({ finder: c }), { name: N, button: "Delete" });
      };
      const a = await look([row(N), row("other")]);
      assert.strictEqual(a.present, true);
      const b = await look([row(N + "-2"), row("other")]);
      assert.strictEqual(b.present, false);
      assert.deepStrictEqual([b.rows, b.drawn], [2, 2]);
      const c = await look([]);
      assert.deepStrictEqual([c.present, c.rows, c.drawn], [false, 0, 0]);
    });
  } finally {
    await browser.close();
  }
});

test("a confirm dialog that names another row's key is refused (the dialog check stays)", async () => {
  for (const [name, ok] of [[N, true], [N + ".bak", false]]) {
    mini.install(["body", ["table", ["tbody", ["tr", ["td", N], ["td", "Created just now"], ["td", [
      "button",
      "Delete",
    ]]]]], ["div", { id: "portal" }]]);
    document.querySelector("button").addEventListener("click", () => {
      document.querySelector("#portal").append(
        mini.build(["div", { role: "dialog" }, ["p", `Delete ${name} (${"•".repeat(7)}zzzz)?`], [
          "button",
          "Yes, delete",
        ]]),
      );
    });
    const r = await engine.listKeyRows({ click: click() });
    assert.ok(r.clicked, JSON.stringify(r));
    const s = await engine.revokeStep({ kind: "confirm", text: "Yes, delete", name: N });
    assert.strictEqual(!!s.ok, ok, name + " " + JSON.stringify(s));
  }
});
