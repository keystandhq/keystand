// The REAL extension/background.js legacy handler (handleJob, the Python helper's 8799 path) under Node with a fake
// `chrome` whose executeScript runs the in-page functions against a tests/minidom.js page, as fake_extension.js
// does. Covers the revoke path end to end (the Cohere wrong-row delete, typed confirmations, one revoke at a time,
// its own tab) and per-session drive tabs. No browser, no network, no keys.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");

const store = { consent: { version: "disclosure-1" }, gmailConsent: { version: "gmail-1", on: true } }; // the person agreed on welcome.html, Gmail reading on
const tabs = new Map();
let nextId = 10;
const created = [];
const mk = (url) => { const t = { id: nextId++, windowId: 1, url, title: "", status: "complete" }; tabs.set(t.id, t); return t; };
globalThis.chrome = {
  storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { delete store[k]; } } },
  action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
  alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0-test" }), id: "fakeextid" },
  identity: { getProfileUserInfo: async () => ({ email: "" }) },
  permissions: { contains: async () => false },
  tabs: {
    get: async (id) => { if (!tabs.has(id)) throw new Error("no tab"); return { ...tabs.get(id) }; },
    create: async (o) => { const t = mk(o.url || "about:blank"); created.push(t.id); return { ...t }; },
    update: async (id, o) => { const t = tabs.get(id); if (o.url) t.url = o.url; return { ...t }; },
    remove: async (id) => { tabs.delete(id); },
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

test("drive sessions get their own work tabs; no session = the shared tab as before; bad ids refused", async () => {
  mini.install(["body", ["p", "hello"]], { url: URL_ });
  const look = async (session) => { await handleJob({ cmd: "look", args: session ? { session } : {} }); };
  await look(null); await look("agent-a"); await look("agent-b"); await look("agent-a");
  assert.ok(store.workTabId && store["workTab:agent-a"] && store["workTab:agent-b"]);
  assert.strictEqual(new Set([store.workTabId, store["workTab:agent-a"], store["workTab:agent-b"]]).size, 3);
  const a = store["workTab:agent-a"];
  await look("agent-a");
  assert.strictEqual(store["workTab:agent-a"], a, "reused");
  assert.match(await kind(handleJob({ cmd: "look", args: { session: "../x" } })), /bad session id/);
});

test("drive click on 'Delete' with two matches is refused (use rowclick)", async () => {
  const hits = page(["div", { role: "dialog" }, ["button", "Delete"]]);
  assert.strictEqual(await kind(handleJob({ cmd: "click", args: { text: "Delete" } })), "ambiguous");
  assert.deepStrictEqual(hits, []);
});
