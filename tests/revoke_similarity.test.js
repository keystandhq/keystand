// The similarity rule on real pages (docs/invariants.md "Revoke", decided 2026-12-18). Layout matters (a badge drawn apart
// from a name), so the row cases run in real Chromium when playwright-core is here (KEYSTAND_PLAYWRIGHT_CORE, Deno's npm
// cache, or tests/e2e's install). The dialog case runs against tests/minidom.js. Each case counts which row's Delete was pressed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const engine = require("../extension/engine.js");
const mini = require("./minidom.js");

const N = "ks-sim-ours";
const similar = { labelGenerated: true, rehearsalFound: true, mintedAt: Date.now() };
const click = (more = {}) => ({ rowText: N, name: N, text: "Delete", similar: { ...similar, ...more } });
const made = "<td>Created just now</td>";
const ib = (css, t) => `<span style="display:inline-block;${css}">${t}</span>`;
const row = (name, { button = true, extra = made } = {}) =>
  `<tr><td>${name}</td>${extra}<td>${button ? `<button onclick="window.pressed.push(this.closest('tr').children[0].innerText)">Delete</button>` : ""}</td></tr>`;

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
      try { return await chromium.launch(o); } catch (_) { /* the next one */ }
    }
  }
  return null;
}

test("the rule on real pages", { timeout: 180000 }, async (t) => {
  const browser = await chromium();
  if (!browser) return t.skip("no playwright-core or Chromium here");
  try {
    const page = await browser.newPage();
    const src = fs.readFileSync(path.join(__dirname, "../extension/engine.js"), "utf8");
    // returns [the names of the rows whose Delete was pressed, the engine's answer]
    const run = async (rows, want = click()) => {
      await page.setContent(`<!doctype html><meta charset=utf-8><h1>API keys</h1><table><tbody>${rows.join("")}</tbody></table>`);
      await page.evaluate(() => { window.pressed = []; });
      await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
      const r = await page.evaluate((c) => window.__list({ click: c }), want);
      return [await page.evaluate(() => window.pressed), r];
    };
    const only = (pressed) => assert.deepStrictEqual(pressed.map((x) => x.replace(/\s.*/s, "")), [N]);

    await t.test("an exact name, alone: deleted without a question", async () => {
      const [p, r] = await run([row(N), row("other-key")]);
      only(p);
      assert.strictEqual(r.by, "rowText");
      assert.ok(r.similar.top.score >= 0.85, JSON.stringify(r.similar));
    });

    await t.test("a badge glued to the name, drawn apart: scores high and is deleted", async () => {
      const [p, r] = await run([row(N + ib("margin-left:8px", "Expires Soon"))]);
      assert.strictEqual(p.length, 1, JSON.stringify(r));
      assert.ok(r.similar.top.signals.includes("name-glued"));
    });

    await t.test("two rows both exactly our name: a tie, nothing pressed", async () => {
      const [p, r] = await run([row(N), row(N)]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.similar.action, "tie");
    });

    for (const [what, look] of [
      ["a .bak tail", N + ".bak"],
      ["a zero-width space", N + "​"],
      ["a -2 element", N + "<b>-2</b>"],
      ["partial, ab inside ab12", N + "12"],
    ]) {
      await t.test(`${what} beside our row: ours is deleted, the lookalike is never pressed`, async () => {
        const [p, r] = await run([row(look), row(N), row(look)]);
        only(p);
        assert.ok(r.similar.top.score - r.similar.second.score >= 0.25, JSON.stringify(r.similar));
      });
      await t.test(`${what} alone (our row gone): not sure, asks, never deletes`, async () => {
        const [p, r] = await run([row(look, { extra: made + "<td>never</td>" })]);
        assert.deepStrictEqual(p, []);
        assert.strictEqual(r.clicked, false);
        assert.strictEqual(r.ask, true, JSON.stringify(r));
        assert.ok(r.similar.top.score < 0.85);
        assert.match(r.similar.top.fp, /^[0-9a-f]{8}$/);
      });
    }

    await t.test("a person's yes covers the one row shown, and no other", async () => {
      const rows = [row(N + ".bak", { extra: made + "<td>never</td>" })];
      const [p0, ask] = await run(rows);
      assert.deepStrictEqual(p0, []);
      const [p1, r1] = await run(rows, click({ confirmFp: ask.similar.top.fp }));
      assert.strictEqual(p1.length, 1, JSON.stringify(r1));
      // the list is not the one that was shown: another row, or the same row's words changed
      const [p2, r2] = await run([row("someone-elses-key", { extra: made + "<td>never</td>" })], click({ confirmFp: ask.similar.top.fp }));
      assert.deepStrictEqual(p2, []);
      assert.match(r2.reason, /not on the list|resembles/);
    });

    await t.test("no rows: refused", async () => {
      const [p, r] = await run([]);
      assert.deepStrictEqual(p, []);
      assert.strictEqual(r.clicked, false);
    });

    await t.test("our row has no button and another row does: nothing is pressed at any score", async () => {
      const [p, r] = await run([row(N, { button: false }), row("other-key")]);
      assert.deepStrictEqual(p, [], JSON.stringify(r));
      assert.strictEqual(r.clicked, false);
    });

    await t.test("bulk controls are never the row's button", async () => {
      await page.setContent(`<!doctype html><meta charset=utf-8><button onclick="window.pressed.push('all')">Delete</button><table><tbody>` +
        `<tr><td>${N}</td>${made}<td></td></tr></tbody></table>`);
      await page.evaluate(() => { window.pressed = []; });
      await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
      await page.evaluate((c) => window.__list({ click: c }), click());
      assert.deepStrictEqual(await page.evaluate(() => window.pressed), []);
    });

    await t.test("the list changes between the score and the press: nothing is pressed", async () => {
      await page.setContent(`<!doctype html><meta charset=utf-8><table id=t><tbody>${row(N)}${row("other")}</tbody></table>`);
      await page.evaluate(() => {
        window.pressed = [];
        // while the engine waits to settle the row's controls, the list redraws with another key first
        const orig = window.setTimeout;
        window.setTimeout = (f, ms, ...a) => {
          if (ms === 400) document.querySelector("#t tbody").insertAdjacentHTML("afterbegin", "<tr><td>newcomer</td><td>Created just now</td><td></td></tr>");
          return orig(f, ms, ...a);
        };
      });
      await page.addScriptTag({ content: `{ ${src}\nwindow.__list = listKeyRows; }` });
      const r = await page.evaluate((c) => window.__list({ click: c }), click());
      assert.deepStrictEqual(await page.evaluate(() => window.pressed), [], JSON.stringify(r));
      assert.match(String(r.reason), /changed/);
    });
  } finally { await browser.close(); }
});

test("a confirm dialog that names another row's key is refused (the dialog check stays strict)", async () => {
  for (const [name, ok] of [[N, true], [N + ".bak", false]]) {
    mini.install(["body", ["table", ["tbody", ["tr", ["td", N], ["td", "Created just now"], ["td", ["button", "Delete"]]]]], ["div", { id: "portal" }]]);
    document.querySelector("button").addEventListener("click", () => {
      document.querySelector("#portal").append(mini.build(["div", { role: "dialog" }, ["p", `Delete ${name} (${"•".repeat(7)}zzzz)?`], ["button", "Yes, delete"]]));
    });
    assert.ok((await engine.listKeyRows({ click: click() })).clicked);
    const r = await engine.revokeStep({ kind: "confirm", text: "Yes, delete", name: N });
    assert.strictEqual(!!r.ok, ok, name + " " + JSON.stringify(r));
  }
});
