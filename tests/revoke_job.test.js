// The REAL extension/background.js revoke job (handleJob, which keystand's revoke jobs from 8798 run) under Node with
// a fake `chrome` whose executeScript runs the in-page functions against a tests/minidom.js page, as
// fake_extension.js does. Covers the revoke path end to end (the Cohere wrong-row delete, typed confirmations, one
// revoke at a time, its own tab). No browser, no network, no keys.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");

const store = { consent: { version: "automation-2" } }; // the person agreed to automation on welcome.html
const tabs = new Map();
let nextId = 10;
const created = [];
const mk = (url) => { const t = { id: nextId++, windowId: 1, url, title: "", status: "complete" }; tabs.set(t.id, t); return t; };
globalThis.chrome = {
  storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { delete store[k]; } } },
  action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
  alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
  runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0-test" }), id: "fakeextid" },
  identity: { getProfileUserInfo: async () => ({ email: "" }) },
  permissions: { contains: async () => false },
  tabs: {
    get: async (id) => { if (!tabs.has(id)) throw new Error("no tab"); return { ...tabs.get(id) }; },
    create: async (o) => { const t = mk(o.url || "about:blank"); created.push(t.id); return { ...t }; },
    update: async (id, o) => { const t = tabs.get(id); if (o.url) t.url = o.url; return { ...t }; },
    remove: async (id) => { tabs.delete(id); },
    reload: async () => {},
    query: async () => [...tabs.values()],
  },
  windows: { update: async () => ({}) },
  scripting: {
    executeScript: async (o) => {
      if (o.files) return [{ result: undefined }];
      try { return [{ result: await o.func(...(o.args || [])) }]; } catch (e) { return [{ error: { message: String(e && e.message || e) } }]; }
    },
  },
};
globalThis.fetch = () => Promise.reject(new Error("blocked in tests"));
globalThis.self = globalThis;
globalThis.importScripts = (...files) => { for (const f of files) vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), { filename: f }); };
mini.install(["body"]);
vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), { filename: "background.js" });
const handleJob = vm.runInThisContext("handleJob");

const B = "•".repeat(7);
const URL_ = "https://dashboard.example.com/api-keys";
// Two rows (ours first); our Delete opens `dialog`; the dialog's confirm deletes OUR row only.
function page(dialog) {
  mini.install(["body",
    ["table", ["tbody",
      ["tr", { id: "row-ours" }, ["td", "keyrack-test"], ["td", B + "a12B"], ["td", ["button", { id: "del-ours" }, "Delete"]]],
      ["tr", { id: "row-default" }, ["td", "default"], ["td", B + "cd3E"], ["td", ["button", { id: "del-default" }, "Delete"]]]]],
    ["div", { id: "portal" }]], { url: URL_ });
  const hits = [];
  document.querySelector("#del-default").addEventListener("click", () => hits.push("del-default"));
  document.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const d = mini.build(dialog);
    const input = d.querySelector("input");
    d.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      if (b.hasAttribute("disabled")) return;
      hits.push("confirm:" + b.textContent + (input ? `(${input.value})` : ""));
      document.querySelector("#row-ours").remove();
      d.remove();
    }));
    if (input) input.addEventListener("input", () => d.querySelector("button").removeAttribute("disabled"));
    document.querySelector("#portal").append(d);
  });
  return hits;
}
const job = (args) => ({ id: "j", cmd: "revoke", args: { url: URL_, rowButton: "Delete", confirmButton: "Delete", domains: ["example.com"], ...args } });
const kind = async (p) => { try { await p; return "ok"; } catch (e) { return e.kind || e.message; } };

test("Cohere regression: a confirm dialog naming the other key stops the revoke; nothing is confirmed", async () => {
  const hits = page(["div", { role: "dialog" }, ["p", "Delete ", ["strong", "default"], "?"], ["button", "Delete"]]);
  assert.strictEqual(await kind(handleJob(job({ display: B + "a12B", name: "keyrack-test" }))), "revoke-refused");
  assert.deepStrictEqual(hits, ["del-ours"]);
});

test("Cohere regression: a stale/shared site key id with only the other key's row left is refused before any click", async () => {
  const hits = page(["div", { role: "dialog" }, ["button", "Delete"]]);
  document.querySelector("#row-ours").remove(); // deleted by hand earlier
  document.querySelector("#row-default").setAttribute("data-key", "keyfake0001");
  assert.strictEqual(await kind(handleJob(job({ siteKeyId: "keyfake0001", expectDisplay: B + "a12B", name: "keyrack-test" }))), "revoke-refused");
  assert.deepStrictEqual(hits, []);
});

test("typed confirmation, then the dialog's button; the row is verified gone; its own tab, not a drive tab", async () => {
  const hits = page(["div", { role: "dialog" }, ["p", "Type the key name"], ["input", { name: "deleteName" }], ["button", { disabled: "" }, "Delete"]]);
  const before = created.length;
  const r = await handleJob(job({ display: B + "a12B", name: "keyrack-test", confirmValue: "keyrack-test" }));
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["del-ours", "confirm:Delete(keyrack-test)"]);
  assert.strictEqual(created.length, before + 1, "a fresh tab for the revoke");
  assert.notStrictEqual(created.at(-1), store.workTabId);
});

test("a step that finds nothing fails with the recipe's label only: no page text in the error", async () => {
  page(["div", { role: "dialog" }, ["p", "Secret page words"], ["button", "Close"]]);
  let err = null;
  try { await handleJob(job({ display: B + "a12B", name: "keyrack-test", menuItem: "Revoke", confirmButton: null })); }
  catch (e) { err = e; }
  assert.ok(err, "the run failed");
  assert.strictEqual(err.kind, "step-failed");
  assert.strictEqual(err.message, 'Couldn\'t find the "Revoke" menu item');
});

test("one revoke at a time: a second revoke while one runs is refused, not queued", async () => {
  page(["div", { role: "dialog" }, ["button", "Delete"]]);
  const first = handleJob(job({ display: B + "a12B", name: "keyrack-test" }));
  const second = await kind(handleJob(job({ display: B + "a12B", name: "keyrack-test" })));
  assert.strictEqual(second, "revoke-busy");
  assert.strictEqual(await kind(first), "ok");
});

// ---- a revoke acts only on the recipe's domains (CLAUDE.md "A recipe acts only on its own domains") ----
test("a revoke job naming no domains is refused before any tab opens or anything is clicked", async () => {
  const hits = page(["div", { role: "dialog" }, ["button", "Delete"]]);
  const before = created.length;
  const { domains, ...noDomains } = job({ display: B + "a12B", name: "keyrack-test" }).args;
  assert.strictEqual(await kind(handleJob({ id: "j", cmd: "revoke", args: noDomains })), "off-domain");
  assert.deepStrictEqual(hits, []);
  assert.strictEqual(created.length, before, "no tab was opened");
});

test("the row button sends the tab off the recipe's domains: the confirm (or a trusted click) is never pressed there", async () => {
  const hits = page(["div", { role: "dialog" }, ["button", "Delete"]]);
  // the row's Delete takes the tab to another site, which draws a look-alike dialog with a Delete button
  document.querySelector("#del-ours").addEventListener("click", () => { tabs.get(created.at(-1)).url = "https://evil.example.net/confirm"; });
  assert.strictEqual(await kind(handleJob(job({ display: B + "a12B", name: "keyrack-test" }))), "off-domain");
  assert.deepStrictEqual(hits, ["del-ours"], "only the row button on the site; nothing on the other page");
});

test("after the confirm the site sends the tab to a sign-in page: an empty page there never reads as revoked", async () => {
  const hits = page(["div", { role: "dialog" }, ["button", "Delete"]]);
  // the confirm lands the tab on a sign-in page on another host, which shows no key rows at all (the old gone check
  // read that as "our row is gone")
  const ours = document.querySelector("#row-ours"), other = document.querySelector("#row-default");
  ours.remove = () => { // what the confirm does: the tab leaves for the sign-in page, which has no rows
    tabs.get(created.at(-1)).url = "https://auth.example.net/login";
    ours.parentNode.removeChild(ours);
    other.parentNode.removeChild(other);
  };
  const out = await handleJob(job({ display: B + "a12B", name: "keyrack-test" })).then((r) => r, (e) => ({ error: e.kind }));
  assert.ok(!(out.data && out.data.revoked), JSON.stringify(out)); // a stop or revoked:false, never true
  assert.deepStrictEqual(hits, ["del-ours", "confirm:Delete"]);
});

// ---- zero matching rows is not proof unless the list drew ----
// What the page does when the confirm is pressed (or, with no confirm button in the dialog, right after the row click).
function afterPress(effect, { lost = false, only = false } = {}) {
  const hits = page(["div", { role: "dialog" }, ["button", lost ? "Close" : "Delete"]]);
  const ours = document.querySelector("#row-ours"), other = document.querySelector("#row-default");
  const drop = { ours: ours.remove.bind(ours), other: other.remove.bind(other) };
  if (only) drop.other();
  const run = () => effect({ ours: drop.ours, clear: () => { drop.ours(); if (!only) drop.other(); } });
  if (lost) document.querySelector("#del-ours").addEventListener("click", run);
  else ours.remove = run;
  return hits;
}
const outcome = () => handleJob(job({ display: B + "a12B", name: "keyrack-test" })).then((r) => r, (e) => ({ error: e.kind || e.message }));
const say = (text) => document.querySelector("#portal").append(mini.build(["p", text]));

test("confirm lost and the list re-renders empty or as a spinner: not revoked", async () => {
  for (const [only, text] of [[false, null], [false, "Loading..."], [true, null], [true, "Loading..."], [false, "No API keys yet"]]) {
    afterPress(({ clear }) => { clear(); if (text) say(text); }, { lost: true, only });
    assert.deepStrictEqual(await outcome(), { error: "step-failed" }, `only=${only} ${text}`);
  }
});

test("other rows existed and none is drawn after the press: not revoked", async () => {
  afterPress(({ clear }) => clear());
  const out = await outcome();
  assert.strictEqual(out.data && out.data.revoked, false, JSON.stringify(out));
});

test("confirm lost, the only row gone and a new empty-list message: revoked", async () => {
  afterPress(({ clear }) => { clear(); say("No API keys yet"); }, { lost: true, only: true });
  const out = await outcome();
  assert.strictEqual(out.data && out.data.revoked, true, JSON.stringify(out));
});

test("confirm lost, our row gone and the other row still drawn: revoked", async () => {
  afterPress(({ ours }) => ours(), { lost: true });
  const out = await outcome();
  assert.strictEqual(out.data && out.data.revoked, true, JSON.stringify(out));
});

test("only row deleted and the list fails to load (no rows, no spinner): not revoked; with a new no-keys message: revoked", async () => {
  afterPress(({ clear }) => { clear(); say("We could not load your API keys"); }, { only: true });
  let out = await outcome();
  assert.strictEqual(out.data && out.data.revoked, false, JSON.stringify(out));
  afterPress(({ clear }) => { clear(); }, { only: true });
  out = await outcome();
  assert.strictEqual(out.data && out.data.revoked, false, JSON.stringify(out));
  afterPress(({ clear }) => { clear(); say("No API keys yet"); }, { only: true });
  out = await outcome();
  assert.strictEqual(out.data && out.data.revoked, true, JSON.stringify(out));
});

test("a rowText pin is refused before any click when our key is gone and only a longer name is left (name-2)", async () => {
  for (const [shown, want] of [["ks-test-ours-2", "revoke-refused"], ["ks-test-ours", "ok"]]) {
    mini.install(["body",
      ["table", ["tbody",
        ["tr", { id: "r1" }, ["td", shown], ["td", B + "wx4Z"], ["td", ["button", { id: "d1" }, "Delete"]]],
        ["tr", { id: "r2" }, ["td", "default"], ["td", B + "cd3E"], ["td", ["button", "Delete"]]]]],
      ["div", { id: "portal" }]], { url: URL_ });
    const hits = [];
    document.querySelector("#d1").addEventListener("click", () => {
      hits.push("del");
      const d = mini.build(["div", { role: "dialog" }, ["button", "Delete"]]);
      d.querySelector("button").addEventListener("click", () => { document.querySelector("#r1").remove(); d.remove(); });
      document.querySelector("#portal").append(d);
    });
    assert.strictEqual(await kind(handleJob(job({ rowText: "ks-test-ours", name: "ks-test-ours" }))), want, shown);
    assert.deepStrictEqual(hits, want === "ok" ? ["del"] : [], shown);
  }
});
