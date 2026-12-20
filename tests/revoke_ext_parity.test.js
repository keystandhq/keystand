// Extension parity (docs/extension-parity.md): the revoke features the Keystand extension now runs as the Playwright runner
// does: revoke.openVia (one link, or a list pressed in order: engine 16) and revoke.goneStatus (engine 14: only our row
// seen ended proves it). The REAL extension/background.js handleJob under Node with a fake `chrome` whose executeScript runs
// the in-page functions against a tests/minidom.js page (as tests/revoke_job.test.js). And the fields still refused here.
// No browser, no network, no keys; placeholder names only.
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
// sleeps clamped to 25 ms (as tests/page_revoke.test.js): the waits are the same, only shorter
const SLEEP = "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));";
const bg = fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8");
assert.ok(bg.includes(SLEEP), "background.js still defines sleep this way");
vm.runInThisContext(bg.replace(SLEEP, "const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 25)));"), { filename: "background.js" });
const handleJob = vm.runInThisContext("handleJob");


const N = "keystand-k-demo-w5dt";
const URL_ = "https://dashboard.example.com/settings";
const job = (args) => ({ id: "j", cmd: "revoke", args: { url: URL_, simple: true, name: N, rowButton: "Delete", confirmButton: "Delete", domains: ["example.com"], ...args } });
const kind = async (p) => { try { await p; return "ok"; } catch (e) { return e.kind || e.message; } };

// a keys table: our row and another, each with a status cell and a Delete that opens a confirm dialog. `onConfirm` says
// what the site does to our row once the delete is confirmed.
function table(onConfirm, hits) {
  const t = mini.build(["table", ["tbody",
    ["tr", { id: "row-ours" }, ["td", N], ["td", ["span", { id: "st-ours" }, "Active"]], ["td", ["button", { id: "del-ours" }, "Delete"]]],
    ["tr", { id: "row-other" }, ["td", "other-key"], ["td", ["span", "Active"]], ["td", ["button", { id: "del-other" }, "Delete"]]]]]);
  t.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  t.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const d = mini.build(["div", { role: "dialog" }, ["p", `Delete ${N}?`], ["button", "Delete"]]);
    d.querySelector("button").addEventListener("click", () => {
      hits.push("confirm");
      onConfirm();
      d.remove();
    });
    document.querySelector("#portal").append(d);
  });
  return t;
}

// keysPage draws no list: the list is two links away (Settings, then API keys), as on Rollbar and Qdrant
function viaPage(onConfirm = () => document.querySelector("#row-ours").remove()) {
  const hits = [];
  mini.install(["body", ["nav", ["a", { id: "l1" }, "Settings"], ["a", { id: "l-del" }, "Delete all keys"]], ["main", { id: "main" }], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#l-del").addEventListener("click", () => hits.push("bulk"));
  document.querySelector("#l1").addEventListener("click", () => {
    hits.push("Settings");
    const a2 = mini.build(["a", { id: "l2" }, "API keys"]);
    a2.addEventListener("click", () => {
      hits.push("API keys");
      document.querySelector("#main").append(table(onConfirm, hits));
    });
    document.querySelector("#main").append(a2);
  });
  return hits;
}

test("openVia list: the links are pressed in order, once each, then our row is deleted and proven gone", async () => {
  const hits = viaPage();
  const r = await handleJob(job({ openVia: ["Settings", "API keys"] }));
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits.slice(0, 4), ["Settings", "API keys", "del-ours", "confirm"]);
  assert.ok(!hits.includes("del-other") && !hits.includes("bulk"), JSON.stringify(hits));
});

test("openVia as one string still opens the list (it used to be ignored by the extension)", async () => {
  const hits = [];
  mini.install(["body", ["a", { id: "l1" }, "API keys"], ["main", { id: "main" }], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#l1").addEventListener("click", () => {
    hits.push("API keys");
    document.querySelector("#main").append(table(() => document.querySelector("#row-ours").remove(), hits));
  });
  const r = await handleJob(job({ openVia: "API keys" }));
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits.slice(0, 3), ["API keys", "del-ours", "confirm"]);
});

test("openVia with destructive or bulk wording, or not a string list, is refused before any tab opens", async () => {
  for (const openVia of [["Settings", "Delete all keys"], "Revoke", ["a", "b", "c", "d"], [""], 7]) {
    const hits = viaPage();
    const before = created.length;
    assert.strictEqual(await kind(handleJob(job({ openVia }))), "revoke-refused", JSON.stringify(openVia));
    assert.strictEqual(created.length, before, "no tab opened");
    assert.deepStrictEqual(hits, []);
  }
});

test("openVia: a link that leads off the recipe's domains stops the revoke; nothing in a row is pressed", async () => {
  const hits = viaPage();
  let tabId = null;
  document.querySelector("#l1").addEventListener("click", () => {
    tabId = created.at(-1);
    chrome.tabs.update(tabId, { url: "https://evil.test/keys" });
  });
  assert.strictEqual(await kind(handleJob(job({ openVia: ["Settings", "API keys"] }))), "off-domain");
  assert.ok(!hits.includes("del-ours") && !hits.includes("API keys"), JSON.stringify(hits));
});

test("goneStatus: the site keeps our row and marks it Revoked: that row, seen ended, is the proof", async () => {
  const hits = viaPage(() => { document.querySelector("#st-ours").textContent = "Revoked"; });
  // textContent setter on minidom: replace the span's children
  const r = await handleJob(job({ openVia: ["Settings", "API keys"], goneStatus: "Revoked" }));
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits.filter((h) => h.startsWith("del")), ["del-ours"]);
});

test("goneStatus: our row still says Active after the press: not revoked (unverified), never pressed again", async () => {
  const hits = viaPage(() => {});
  const r = await handleJob(job({ openVia: ["Settings", "API keys"], goneStatus: "Revoked" }));
  assert.strictEqual(r.data.revoked, false, JSON.stringify(r));
  assert.strictEqual(r.data.unverified, true);
  assert.deepStrictEqual(hits.filter((h) => h === "del-ours" || h === "confirm"), ["del-ours", "confirm"]);
});

test("goneStatus: our row missing from a look is no proof on a site that keeps revoked rows", async () => {
  const hits = viaPage();
  const r = await handleJob(job({ openVia: ["Settings", "API keys"], goneStatus: "Revoked" }));
  assert.strictEqual(r.data.revoked, false, JSON.stringify(r));
  assert.strictEqual(r.data.unverified, true);
  assert.strictEqual(hits.filter((h) => h === "confirm").length, 1);
});

test("goneStatus not one of Revoked/Deleted/Disabled, or without the simple finder: refused, nothing pressed", async () => {
  for (const extra of [{ goneStatus: "Gone soon" }, { goneStatus: "Revoked", simple: false, display: "•••••••abcd" }]) {
    const hits = viaPage();
    assert.strictEqual(await kind(handleJob(job({ openVia: ["Settings", "API keys"], ...extra }))), "revoke-refused");
    assert.deepStrictEqual(hits, []);
  }
});

test("the revoke fields this extension does not run are still refused by name before any tab opens", async () => {
  for (const f of ["expire", "inlineConfirm", "overlayConfirm", "rowOpen", "after", "panel", "method", "emailConfirm"]) {
    const hits = viaPage();
    const before = created.length;
    let err = null;
    try { await handleJob(job({ [f]: f === "method" ? "auto" : f === "panel" || f === "inlineConfirm" ? true : { x: 1 } })); } catch (e) { err = e; }
    assert.ok(err && err.kind === "revoke-refused", f);
    assert.match(err.message, new RegExp(`\\(${f}\\) runs only through Playwright`));
    assert.strictEqual(created.length, before, `${f}: no tab`);
    assert.deepStrictEqual(hits, []);
  }
});
