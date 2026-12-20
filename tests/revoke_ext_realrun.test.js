// Real extension run 2026-12-21 (docs/extension-parity.md): what the spot check found, reproduced. The REAL
// extension/background.js handleJob under Node (harness as tests/revoke_ext_parity.test.js). Page shapes reconstructed
// from the recipes and the run records (no DOM was captured). No browser, no network, no keys.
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


const N = "ks-fjg8-demo";
const URL_ = "https://app.example.com/profile/auth-tokens";
const kind = async (p) => { try { await p; return "ok"; } catch (e) { return e.kind || e.message; } };

// GlitchTip's token list: plain div rows (label, scopes, the token shown whole, one Delete whose aria-label names the
// token), no table, no mask. The extension's list reader saw no row and the revoke stopped "Key list didn't load".
function divList(hits) {
  mini.install(["body", ["main",
    ["div", { class: "gt-list-row", id: "row-ours" }, ["div", ["span", N], ["span", "project:read"]],
      ["button", { "aria-label": `Delete ${N}`, id: "del-ours" }, "Delete"]],
    ["div", { class: "gt-list-row", id: "row-other" }, ["div", ["span", "other-token"], ["span", "project:read"]],
      ["button", { "aria-label": "Delete other-token", id: "del-other" }, "Delete"]]],
    ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  document.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const d = mini.build(["div", { role: "dialog" }, ["p", `Delete ${N}?`], ["button", "Delete"]]);
    d.querySelector("button").addEventListener("click", () => {
      hits.push("confirm");
      document.querySelector("#row-ours").remove();
      d.remove();
    });
    document.querySelector("#portal").append(d);
  });
}

test("GlitchTip-shaped div list: rows are the boxes around the row button (Playwright's readRows); ours deleted once, proven gone", async () => {
  const hits = [];
  divList(hits);
  const r = await handleJob({ id: "j", cmd: "revoke", args: { url: URL_, simple: true, name: N, rowButton: "Delete",
    rowButtonSelector: 'button[aria-label^="Delete "]', confirmButton: "Delete", domains: ["example.com"] } });
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["del-ours", "confirm"]);
});

test("a div list with the row button only (no selector) is read the same way; the other key's button never pressed", async () => {
  const hits = [];
  divList(hits);
  const r = await handleJob({ id: "j", cmd: "revoke", args: { url: URL_, simple: true, name: N, rowButton: "Delete",
    confirmButton: "Delete", domains: ["example.com"] } });
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["del-ours", "confirm"]);
});

test("one box around two row buttons is the list, never a row: nothing pressed", async () => {
  const hits = [];
  mini.install(["body", ["main", ["div", { id: "both" }, ["span", N], ["button", { id: "a" }, "Delete"], ["button", { id: "b" }, "Delete"]]]], { url: URL_ });
  for (const id of ["a", "b"]) document.querySelector("#" + id).addEventListener("click", () => hits.push(id));
  const out = await kind(handleJob({ id: "j", cmd: "revoke", args: { url: URL_, simple: true, name: N, rowButton: "Delete",
    confirmButton: "Delete", domains: ["example.com"] } }));
  assert.notStrictEqual(out, "ok");
  assert.deepStrictEqual(hits, []);
});

// Honeycomb: the keys list is three clicks from keysPage (the site's front door). The extension's get now reports the
// Playwright runner's rehearsal (the same in-page finder, KR6.findKeyRowInPage): our new row on the page the run ended
// on, and that page's address, which the helper keeps as the list a revoke opens.
test("get rehearsal: our new key's row on the page the run ended on gives {found, url}; another page, or off the domains, does not", async () => {
  const rehearseRow = vm.runInThisContext("rehearseRow");
  // minidom has no layout: the finder's style read, as a plain shown element (tests/engine.test.js does the same)
  const gcs = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ visibility: "visible", display: "block", position: "static" });
  const P = mini.Element.prototype, gbr = Object.getOwnPropertyDescriptor(P, "getBoundingClientRect");
  // one line per row: a row's own words share its line, another row's do not
  P.getBoundingClientRect = function () {
    let n = this; while (n && !(n.getAttribute && n.getAttribute("class") === "key-card")) n = n.parentElement;
    const i = n && n.parentElement ? n.parentElement.children.indexOf(n) : 0;
    return { top: i * 40, bottom: i * 40 + 30, left: 0, right: 100, width: 100, height: 30 };
  };
  try {
  const LIST = "https://ui.example.com/team/environments/test/api_keys";
  mini.install(["body", ["main",
    ["div", { class: "key-card" }, ["p", N], ["p", "Ingest"], ["button", { "aria-label": "Delete" }, "Delete"]],
    ["div", { class: "key-card" }, ["p", "other-key"], ["p", "Ingest"], ["button", { "aria-label": "Delete" }, "Delete"]]]], { url: LIST });
  const t = await chrome.tabs.create({ url: LIST });
  assert.deepStrictEqual(await rehearseRow(t.id, N, ["example.com"]), { found: true, url: LIST });
  assert.deepStrictEqual(await rehearseRow(t.id, "ks-zz99-nothere", ["example.com"]), { found: false, url: LIST });
  assert.strictEqual(await rehearseRow(t.id, N, ["elsewhere.test"]), null);
  assert.strictEqual(await rehearseRow(t.id, null, ["example.com"]), null);
  } finally {
    globalThis.getComputedStyle = gcs;
    if (gbr) Object.defineProperty(P, "getBoundingClientRect", gbr); else delete P.getBoundingClientRect;
  }
});

// ---- security review 2026-12-21 (H1, H2, M5): one press per step, the trusted click only on a verified point ----
const LIST2 = "https://app.example.com/settings/keys";
// our row's "Actions" button opens a menu; its "Delete" item opens a confirm dialog. `menuInert`: the item ignores
// every synthetic gesture (an isTrusted kit). `confirmStays`: the confirm deletes but its dialog stays up (in flight).
function menuList(hits, { menuInert = false, confirmStays = false, confirmLabel = "Delete" } = {}) {
  mini.install(["body", ["main",
    ["div", { class: "row", id: "row-ours" }, ["span", N], ["button", { id: "act-ours", "aria-label": "Actions" }, "Actions"]],
    ["div", { class: "row", id: "row-other" }, ["span", "other-key"], ["button", { id: "act-other", "aria-label": "Actions" }, "Actions"]]],
    ["div", { id: "portal" }]], { url: LIST2 });
  document.querySelector("#act-other").addEventListener("click", () => hits.push("act-other"));
  const openConfirm = () => {
    const d = mini.build(["div", { role: "dialog" }, ["p", `Delete ${N}?`], ["button", { id: "confirm" }, confirmLabel]]);
    d.querySelector("button").addEventListener("click", () => {
      hits.push("confirm");
      document.querySelector("#row-ours")?.remove();
      if (!confirmStays) d.remove();
    });
    document.querySelector("#portal").append(d);
  };
  document.querySelector("#act-ours").addEventListener("click", () => {
    hits.push("act-ours");
    const m = mini.build(["div", { role: "menu", id: "menu" }, ["div", { role: "menuitem", id: "item" }, "Delete"]]);
    m.querySelector("#item").addEventListener("click", () => { hits.push("item"); if (!menuInert) { m.remove(); openConfirm(); } });
    document.querySelector("#portal").append(m);
  });
  return openConfirm;
}
const menuJob = (extra = {}) => handleJob({ id: "j", cmd: "revoke", args: { url: LIST2, simple: true, name: N, rowButton: "Actions",
  menuItem: "Delete", confirmButton: "Delete", domains: ["example.com"], ...extra } });
const inputs = () => chrome.debugger.calls.filter((c) => c[0] === "sendCommand" && c[2] === "Input.dispatchMouseEvent" && c[3].type === "mousePressed");

// minidom has no layout: a box for every element, and elementFromPoint answering `hitAt()`
function withLayout(hitAt, fn) {
  const P = mini.Element.prototype, gbr = Object.getOwnPropertyDescriptor(P, "getBoundingClientRect");
  P.getBoundingClientRect = function () { return { top: 10, left: 10, width: 40, height: 20, bottom: 30, right: 50 }; };
  document.elementFromPoint = () => hitAt();
  return Promise.resolve(fn()).finally(() => {
    if (gbr) Object.defineProperty(P, "getBoundingClientRect", gbr); else delete P.getBoundingClientRect;
  });
}

test("H1: an inline confirm that shows no effect while its request is in flight is pressed ONCE, never again by script or by a trusted click", async () => {
  // our row's Delete reveals an inline "Confirm" in the row; Confirm deletes on the server but the page changes nothing
  // yet (in flight). The old step pressed it, pressed it again, then sent a trusted click and was called again.
  const hits = [];
  mini.install(["body", ["main",
    ["div", { class: "row", id: "row-ours" }, ["span", N], ["button", { id: "del-ours" }, "Delete"]],
    ["div", { class: "row", id: "row-other" }, ["span", "other-key"], ["button", { id: "del-other" }, "Delete"]]]], { url: LIST2 });
  document.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  document.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const b = mini.build(["button", { id: "confirm" }, "Confirm"]);
    b.addEventListener("click", () => hits.push("confirm"));
    document.querySelector("#row-ours").append(b);
  });
  chrome.debugger.calls.length = 0;
  await withLayout(() => document.querySelector("#confirm"), () => kind(handleJob({ id: "j", cmd: "revoke", args: { url: LIST2, simple: true, name: N,
    rowButton: "Delete", confirmButton: "Confirm", domains: ["example.com"] } })));
  assert.deepStrictEqual(hits.filter((h) => h === "confirm"), ["confirm"], `pressed: ${hits}`);
  assert.strictEqual(inputs().length, 0, "no trusted click on the confirm");
  assert.ok(!hits.includes("del-other"));
});

test("H2: the trusted click is refused when another element is under the menu item's point; nothing clicked by CDP", async () => {
  const hits = [];
  menuList(hits, { menuInert: true });
  chrome.debugger.calls.length = 0;
  const out = await withLayout(() => document.querySelector("#act-other"), () => kind(menuJob()));
  assert.strictEqual(out, "revoke-refused");
  assert.strictEqual(inputs().length, 0, "no trusted click on a covered point");
  assert.ok(!hits.includes("confirm"));
});

test("H1+H2: an inert menu item gets ONE trusted click on its verified point and is never pressed again after it", async () => {
  const hits = [];
  menuList(hits, { menuInert: true });
  chrome.debugger.calls.length = 0;
  await withLayout(() => document.querySelector("#item"), () => kind(menuJob()));
  assert.strictEqual(inputs().length, 1, "exactly one trusted press");
  // the scripted bare click before it (the pointer sequence fires no click), and no press of the item after the trusted one
  assert.deepStrictEqual(hits.filter((h) => h === "item"), ["item"], `pressed: ${hits}`);
});

test("M5: a confirm whose label revokes every key ('Delete all keys') is never pressed", async () => {
  const hits = [];
  menuList(hits, { confirmLabel: "Delete all keys" });
  const out = await menuJob().catch((e) => ({ thrown: e.kind || e.message }));
  assert.ok(out.thrown === "revoke-refused" || /revoke-refused/.test(JSON.stringify(out)), JSON.stringify(out));
  assert.ok(!hits.includes("confirm"), `pressed: ${hits}`);
});
