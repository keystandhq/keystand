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

const store = { consent: { version: "automation-4" } }; // the person agreed to automation on welcome.html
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

test("engine 21: an emailConfirm that is not well formed (or beside an expiry) is refused before any tab opens", async () => {
  for (const ec of [{ x: 1 }, { from: "evil.test", kind: "link" }, { from: "example.com", kind: "code" }, { from: "a@example.com", kind: "link" }]) {
    const hits = viaPage();
    const before = created.length;
    let err = null;
    try { await handleJob(job({ emailConfirm: ec })); } catch (e) { err = e; }
    assert.ok(err && err.kind === "revoke-refused", JSON.stringify(ec));
    assert.match(err.message, /emailConfirm is not well formed/);
    assert.strictEqual(created.length, before, "no tab");
    assert.deepStrictEqual(hits, []);
  }
});

// ---- engine 18: the confirm layers (the same cases as tests/deno/pw_run_test.ts's Playwright pages) ----
// minidom has no layout: a fixed box is one whose style says so; every drawn element has a size
globalThis.getComputedStyle = (el) => ({ position: /position:\s*fixed/.test((el.getAttribute && el.getAttribute("style")) || "") ? "fixed" : "static", visibility: "visible" });
{
  const proto = Object.getPrototypeOf(mini.build(["div"]));
  if (!proto.getBoundingClientRect) proto.getBoundingClientRect = function () { return this.getClientRects().length ? { width: 10, height: 10 } : { width: 0, height: 0 }; };
}

// rows of divs: ours and another; our Delete draws a "Delete key" confirm `where`: in our row, in the other row, outside
// any row, or two in our row. Pressing a confirm in our row deletes our row.
function inlinePage(where) {
  const hits = [];
  mini.install(["body", ["div", { id: "list" },
    ["div", { id: "row-ours", role: "row" }, ["span", N], ["button", { id: "del-ours" }, "Delete"]],
    ["div", { id: "row-other", role: "row" }, ["span", "other-key"], ["button", { id: "del-other" }, "Delete"]]],
  ["div", { id: "out" }]], { url: URL_ });
  const mk = (host) => {
    const b = mini.build(["button", { class: "c" }, "Delete key"]);
    b.addEventListener("click", () => { hits.push("confirm"); if (host.id === "row-ours") host.remove(); });
    host.append(b);
  };
  document.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  document.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const ours = document.querySelector("#row-ours"), other = document.querySelector("#row-other"), out = document.querySelector("#out");
    if (where === "ours") mk(ours);
    if (where === "two") { mk(ours); mk(ours); }
    if (where === "other-row") mk(other);
    if (where === "outside") mk(out);
  });
  return hits;
}
const inlineJob = (more = {}) => job({ url: URL_, rowButton: "Delete", confirmButton: "Delete key", inlineConfirm: true, ...more });

for (const [where, want, why] of [
  ["ours", "revoked", "the confirm in our own row is pressed"],
  ["other-row", "step-failed", "a confirm that appears in another row is not pressed"],
  ["outside", "step-failed", "a confirm that appears outside any row is not pressed"],
  ["two", "revoke-refused", "two confirms in our row are refused"],
]) {
  test(`inlineConfirm: ${why}`, async () => {
    const hits = inlinePage(where);
    let out;
    try { out = await handleJob(inlineJob()); } catch (e) { out = e.kind; }
    assert.strictEqual(typeof out === "string" ? out : out.data.revoked ? "revoked" : "not", want, JSON.stringify(out));
    assert.deepStrictEqual(hits.filter((h) => h === "confirm"), where === "ours" ? ["confirm"] : []);
    assert.deepStrictEqual(hits.filter((h) => h.startsWith("del")), ["del-ours"], "our row's control, once");
  });
}

test("inlineConfirm without a confirmButton or our key's name: refused before a tab opens", async () => {
  for (const more of [{ confirmButton: null }, { name: null, display: "•••••••abcd" }]) {
    const hits = inlinePage("ours");
    const before = created.length;
    assert.strictEqual(await kind(handleJob(inlineJob(more))), "revoke-refused", JSON.stringify(more));
    assert.strictEqual(created.length, before);
    assert.deepStrictEqual(hits, []);
  }
});

// Deepgram's confirm: a fixed box with no dialog role, outside the table, that does not name the key
const SENTENCE = "Delete this API key? This will remove access for all apps and integrations that use this key.";
const DG = "https://console.deepgram.com/keys";
function overlayPage(kind) {
  const hits = [];
  mini.install(["body", ["table", ["tbody",
    ["tr", { id: "row-other" }, ["td", "production"], ["td", ["button", { id: "del-other" }, "Delete API key"]]],
    ["tr", { id: "row-ours" }, ["td", N], ["td", ["button", { id: "del-ours" }, "Delete API key"]]]]],
  ["div", { id: "out" }]], { url: DG });
  const open = () => {
    const box = mini.build(["div", { style: "position:fixed;top:20%" }, ["p", kind === "sentence" ? "Delete this project? This will remove everything in it." : SENTENCE],
      ["button", { class: "c" }, "Delete key"], ...(kind === "two" ? [["button", { class: "c" }, "Delete key"]] : [])]);
    box.querySelectorAll(".c").forEach((b) => b.addEventListener("click", () => {
      hits.push("confirm");
      box.remove();
      document.querySelector("#row-ours").remove();
      if (kind === "vanish") document.querySelector("#row-other").remove();
    }));
    document.querySelector("#out").append(box);
  };
  if (kind === "already") open();
  document.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  document.querySelector("#del-ours").addEventListener("click", () => { hits.push("del-ours"); if (kind !== "already") open(); });
  return hits;
}
for (const [kind0, optIn, site, pressed, ok, why] of [
  ["ours", true, "deepgram", true, true, "the one overlay that appeared after our press is confirmed"],
  ["already", true, "deepgram", false, false, "an overlay already open before our press is not pressed"],
  ["sentence", true, "deepgram", false, false, "an overlay with a different sentence is not pressed"],
  ["two", true, "deepgram", false, false, "two Delete key buttons are not pressed"],
  ["ours", true, "divs", false, false, "another site's recipe cannot opt in"],
  ["vanish", true, "deepgram", true, false, "another row vanishing with ours is not a success"],
]) {
  test(`overlayConfirm: ${why}`, async () => {
    const hits = overlayPage(kind0);
    let out;
    try {
      out = await handleJob({ id: "j", cmd: "revoke", site, args: { url: DG, simple: true, name: N, rowButton: "Delete API key", confirmButton: "Delete key", domains: ["deepgram.com"], ...(optIn ? { overlayConfirm: SENTENCE } : {}) } });
    } catch (e) { out = e.kind; }
    assert.strictEqual(!!(out && out.data && out.data.revoked), ok, JSON.stringify(out));
    assert.deepStrictEqual(hits.filter((h) => h === "confirm"), pressed ? ["confirm"] : [], JSON.stringify(out));
    assert.ok(!hits.includes("del-other"));
  });
}

// an expiry: the dialog our press opened names our key, its one dropdown, the option, the typed word, the confirm. The
// helper proves it with the key (tests/deno: d.expireSet); the extension only says it set it.
function expiryPage(wrongDialog = false) {
  const hits = [];
  const expired = [];
  mini.install(["body", ["table", ["tbody",
    ["tr", ["td", N], ["td", ["button", { "data-k": wrongDialog ? "production" : N, "aria-label": "Edit expiration" }, "e"]]],
    ["tr", ["td", "production"], ["td", ["button", { "data-k": "production", "aria-label": "Edit expiration" }, "e"]]]]],
  ["div", { id: "host" }]], { url: URL_ });
  document.querySelectorAll("button[data-k]").forEach((b) => b.addEventListener("click", () => {
    const k = b.getAttribute("data-k");
    hits.push("row:" + k);
    const d = mini.build(["div", { role: "alertdialog" }, ["h1", "Expire key"], ["p", "Set the expiration for ", ["b", k], "."],
      ["button", { role: "combobox", id: "cb" }, "in 1 hour"], ["input", { type: "text", id: "cf" }], ["button", { id: "go" }, "Set expiration"]]);
    const opts = mini.build(["div", { id: "opts" }]);
    d.querySelector("#cb").addEventListener("click", () => {
      hits.push("open");
      const o = mini.build(["div", { role: "listbox" }, ["div", { role: "option", id: "now" }, "Immediately"]]);
      o.querySelector("#now").addEventListener("click", () => { hits.push("pick"); d.querySelector("#cb").textContent = "Immediately"; o.remove(); });
      opts.append(o);
    });
    d.querySelector("#go").addEventListener("click", () => {
      hits.push("go");
      if (d.querySelector("#cb").textContent === "Immediately" && d.querySelector("#cf").value === "CONFIRM") { expired.push(k); d.remove(); }
    });
    document.querySelector("#host").append(d, opts);
  }));
  return { hits, expired };
}
const expireJob = (more = {}) => job({ url: URL_, rowButton: "Edit expiration", expire: { option: "Immediately" }, confirmButton: "Set expiration", confirmValue: "CONFIRM", ...more });

test("expire: our row's dialog, the option, the typed word, the confirm, each once; the helper is told the expiry is set", async () => {
  const { hits, expired } = expiryPage();
  const r = await handleJob(expireJob());
  assert.strictEqual(r.data.expireSet, true, JSON.stringify(r));
  assert.strictEqual(r.data.revoked, false, "never revoked by the extension's word: the key's 401 decides");
  assert.deepStrictEqual(expired, [N]);
  assert.deepStrictEqual(hits, ["row:" + N, "open", "pick", "go"]);
});

test("expire: a dialog that names another key stops before anything in it is pressed", async () => {
  const { hits, expired } = expiryPage(true);
  assert.strictEqual(await kind(handleJob(expireJob())), "revoke-refused");
  assert.deepStrictEqual(expired, []);
  assert.deepStrictEqual(hits, ["row:production"]);
});

test("expire: no option or no confirmButton, or with a menu: refused before a tab opens", async () => {
  for (const more of [{ expire: {} }, { confirmButton: null }, { menuItem: "Expire" }]) {
    const { hits } = expiryPage();
    assert.strictEqual(await kind(handleJob(expireJob(more))), "revoke-refused", JSON.stringify(more));
    assert.deepStrictEqual(hits, []);
  }
});

// ---- engine 19: a revoke through several pages (rowOpen + after) and in a panel (revoke.panel), the same cases as
// tests/deno/pw_run_test.ts / revoke_panel_test.ts: the shared src/core/revoke_hops.ts checks, run by the real handleJob ----
const OTHER = "keystand-k-other-q8zp";
const swap = (host, el) => { host.textContent = ""; host.append(el); }; // minidom has no replaceChildren
// the Chainstack shape: our row's "Edit key" opens the key's own page (drawn in place); "Delete", then "Yes, I'm sure" in a
// dialog. `page` says what the key's page shows: "ours", "other" (another key's name), "both" (ours and another's).
function multiPage(page = "ours", proof = true) {
  const hits = [];
  const list = () => ["table", { id: "list" }, ["tbody",
    ["tr", { id: "row-ours" }, ["td", N], ["td", ["button", { id: "edit-ours", "aria-label": "Edit key" }, "e"]]],
    ["tr", { id: "row-other" }, ["td", OTHER], ["td", ["button", { id: "edit-other", "aria-label": "Edit key" }, "e"]]]]];
  mini.install(["body", ["main", { id: "main" }, list()], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#edit-other").addEventListener("click", () => hits.push("edit-other"));
  document.querySelector("#edit-ours").addEventListener("click", () => {
    hits.push("edit-ours");
    const shown = page === "ours" ? N : page === "other" ? OTHER : `${N} ${OTHER}`;
    const kp = mini.build(["section", { id: "keypage" }, ["h1", "API key"], ["p", shown], ["button", { id: "del" }, "Delete"], ["button", { id: "del-all" }, "Delete all keys"]]);
    kp.querySelector("#del-all").addEventListener("click", () => hits.push("bulk"));
    kp.querySelector("#del").addEventListener("click", () => {
      hits.push("del");
      const d = mini.build(["div", { role: "dialog" }, ["p", `Delete ${N}? This cannot be undone.`], ["button", { id: "yes" }, "Yes, I'm sure"], ["button", "Cancel"]]);
      d.querySelector("#yes").addEventListener("click", () => {
        hits.push("yes");
        d.remove();
        if (proof) document.querySelector("#row-ours").remove();
      });
      document.querySelector("#portal").append(d);
    });
    swap(document.querySelector("#main"), kp);
  });
  // the proof loads the list again: the tab goes back to the list's address (minidom keeps the DOM, so the list is redrawn)
  const upd = chrome.tabs.update;
  chrome.tabs.update = async (id, o) => {
    if (o.url === URL_ && document.querySelector("#keypage")) {
      swap(document.querySelector("#main"), mini.build(list()));
      if (proof && hits.includes("yes")) document.querySelector("#row-ours").remove();
    }
    return upd(id, o);
  };
  return { hits, restore: () => { chrome.tabs.update = upd; } };
}
const multiJob = (more = {}) => ({ id: "j", cmd: "revoke", args: { url: URL_, simple: true, name: N, domains: ["example.com"],
  rowOpen: { selector: 'button[aria-label="Edit key"]' }, after: [{ click: "Delete" }, { click: { textRe: "^Yes, I.m sure" } }], ...more } });

test("rowOpen + after: our row's control, then each click on the key's page once, in order; proven gone on the list", async () => {
  const { hits, restore } = multiPage("ours");
  try {
    const r = await handleJob(multiJob());
    assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
    assert.deepStrictEqual(hits, ["edit-ours", "del", "yes"]);
  } finally { restore(); }
});

test("rowOpen + after: a key page that shows another key's name is refused after the one row press; nothing more", async () => {
  for (const page of ["other", "both"]) {
    const { hits, restore } = multiPage(page);
    try {
      const out = await kind(handleJob(multiJob()));
      assert.strictEqual(out, "revoke-refused", page);
      assert.deepStrictEqual(hits, ["edit-ours"], page);
    } finally { restore(); }
  }
});

test("rowOpen + after: a click whose control is not there stops (step-failed), never guessed or retried", async () => {
  const { hits, restore } = multiPage("ours");
  try {
    assert.strictEqual(await kind(handleJob(multiJob({ after: [{ click: "Remove" }, { click: "Yes" }] }))), "step-failed");
    assert.deepStrictEqual(hits, ["edit-ours"]);
  } finally { restore(); }
});

test("rowOpen + after: a click with bulk wording is refused before it is pressed", async () => {
  const { hits, restore } = multiPage("ours");
  try {
    assert.strictEqual(await kind(handleJob(multiJob({ after: [{ click: "Delete all keys" }] }))), "revoke-refused");
    assert.ok(!hits.includes("bulk"), JSON.stringify(hits));
  } finally { restore(); }
});

test("rowOpen + after: the press made, the list still shows our row: not revoked (unverified), nothing pressed again", async () => {
  const { hits, restore } = multiPage("ours", false);
  try {
    const r = await handleJob(multiJob());
    assert.strictEqual(r.data.revoked, false, JSON.stringify(r));
    assert.deepStrictEqual(hits, ["edit-ours", "del", "yes"]);
  } finally { restore(); }
});

test("rowOpen + after: malformed or mixed with a single-page form, or an icon name: refused before a tab opens", async () => {
  for (const more of [
    { after: [] }, { after: [{ click: "a" }, { click: "b" }, { click: "c" }, { click: "d" }, { click: "e" }] },
    { rowOpen: { textRe: "(" } }, { confirmButton: "Delete" }, { inlineConfirm: true }, { goneStatus: "Revoked" },
    { panel: "yes" }, { rowOpen: null, panel: true }, { rowOpen: { name: "pencil" } }, { name: null, display: "•••••••abcd" },
  ]) {
    const { hits, restore } = multiPage("ours");
    const before = created.length;
    try {
      assert.strictEqual(await kind(handleJob(multiJob(more))), "revoke-refused", JSON.stringify(more));
      assert.strictEqual(created.length, before, JSON.stringify(more));
      assert.deepStrictEqual(hits, []);
    } finally { restore(); }
  }
});

// the Instatus shape: "Details for <name>" draws Edit / Revoke inside our row; "Revoke", then "Click again to revoke"
function panelPage(where = "row") {
  const hits = [];
  mini.install(["body", ["div", { id: "list" },
    ["div", { id: "row-ours", role: "row" }, ["span", N], ["button", { id: "det-ours", class: "details", "aria-label": `Details for ${N}` }, "..."]],
    ["div", { id: "row-other", role: "row" }, ["span", OTHER], ["button", { id: "det-other", class: "details", "aria-label": `Details for ${OTHER}` }, "..."]]],
  ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#det-other").addEventListener("click", () => hits.push("det-other"));
  document.querySelector("#det-ours").addEventListener("click", () => {
    hits.push("det-ours");
    const host = where === "row" ? document.querySelector("#row-ours") : document.querySelector("#row-other");
    const p = mini.build(["div", { class: "panel" }, ["button", "Edit"], ["button", { id: "rv" }, "Revoke"]]);
    p.querySelector("#rv").addEventListener("click", () => {
      hits.push("revoke");
      const again = mini.build(["button", { id: "again" }, "Click again to revoke"]);
      again.addEventListener("click", () => { hits.push("again"); document.querySelector("#row-ours").remove(); });
      p.append(again);
    });
    host.append(p);
  });
  return hits;
}
// (Instatus's selector is button[aria-label^="Details for"]; minidom reads a class the same way)
const panelJob = (more = {}) => multiJob({ rowOpen: { selector: "button.details" }, after: [{ click: "Revoke" }, { click: "Click again to revoke" }], panel: true, ...more });

test("panel: drawn inside our row, each click looked for only in it, each pressed once", async () => {
  const hits = panelPage("row");
  const r = await handleJob(panelJob());
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["det-ours", "revoke", "again"]);
});

test("panel: a panel drawn in ANOTHER key's row is not ours: refused after the one row press", async () => {
  const hits = panelPage("other");
  assert.strictEqual(await kind(handleJob(panelJob())), "revoke-refused");
  assert.deepStrictEqual(hits, ["det-ours"]);
});

test("panel: without revoke.panel the whole page (with the other key's row) is judged: refused", async () => {
  const hits = panelPage("row");
  assert.strictEqual(await kind(handleJob(panelJob({ panel: null }))), "revoke-refused");
  assert.deepStrictEqual(hits, ["det-ours"]);
});

// ---- engine 19: revoke.method "auto" (the same cases as tests/deno/revoke_auto_test.ts's Playwright pages): the shared
// picks (src/core/revoke_auto_pick.ts) and in-page readers (src/core/row_controls_page.ts), run by the real handleJob ----
// `ctl`: what our row holds; `layer`: what pressing it opens ("dialog", "menu", "typed", "other-key", "not-delete")
function autoPage(ctl, layer, proof = true) {
  const hits = [];
  mini.install(["body", ["table", { id: "list" }, ["tbody",
    ["tr", { id: "row-ours" }, ["td", N], ["td", "sk-...zzzz"], ["td", { id: "act-ours" }]],
    ["tr", { id: "row-other" }, ["td", OTHER], ["td", "sk-...aaaa"], ["td", ["button", { id: "del-other" }, "Delete"]]]]],
  ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  const gone = () => { if (proof) { const r = document.querySelector("#row-ours"); if (r) r.remove(); } };
  const dialog = (kids, onYes) => {
    const d = mini.build(["div", { role: "dialog" }, ...kids]);
    d.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      const w = b.textContent;
      hits.push("dlg:" + w);
      if (/cancel/i.test(w)) { d.remove(); return; }
      if (onYes(d)) { d.remove(); gone(); }
    }));
    document.querySelector("#portal").append(d);
  };
  const open = () => {
    if (layer === "dialog") dialog([["p", `Delete ${N}? This cannot be undone.`], ["button", "Cancel"], ["button", "Delete"]], () => true);
    if (layer === "other-key") dialog([["p", `Delete ${OTHER}? This cannot be undone.`], ["button", "Cancel"], ["button", "Delete"]], () => true);
    if (layer === "typed") dialog([["p", "Type DELETE to confirm deleting this key."], ["input", { type: "text", id: "tw" }], ["button", "Cancel"], ["button", "Delete"]], (d) => d.querySelector("#tw").value === "DELETE");
    if (layer === "not-delete") dialog([["p", "Edit the key's name"], ["input", { type: "text" }], ["button", "Cancel"], ["button", "Save"]], () => false);
    if (layer === "menu") {
      const m = mini.build(["div", { role: "menu" }, ["div", { role: "menuitem", id: "mi-edit" }, "Edit"], ["div", { role: "menuitem", id: "mi-del" }, "Delete"], ["div", { role: "menuitem", id: "mi-all" }, "Delete all"]]);
      m.querySelector("#mi-edit").addEventListener("click", () => hits.push("menu:Edit"));
      m.querySelector("#mi-all").addEventListener("click", () => hits.push("menu:Delete all"));
      m.querySelector("#mi-del").addEventListener("click", () => {
        hits.push("menu:Delete");
        m.remove();
        dialog([["p", `Delete ${N}?`], ["button", "Cancel"], ["button", "Delete"]], () => true);
      });
      document.querySelector("#portal").append(m);
    }
  };
  const cell = document.querySelector("#act-ours");
  for (const c of ctl) {
    const b = mini.build(c);
    b.addEventListener("click", () => { hits.push("row:" + (b.getAttribute("aria-label") || b.textContent)); if (b.getAttribute("data-opens")) open(); });
    cell.append(b);
  }
  return hits;
}
const autoJob = (more = {}) => ({ id: "j", cmd: "revoke", args: { url: URL_, simple: true, name: N, domains: ["example.com"], method: "auto", ...more } });
const autoOut = async (p) => { try { const r = await p; return r.data.revoked ? "revoked" : "not-revoked"; } catch (e) { return `${e.kind}:${e.why || ""}`; } };

for (const [why, ctl, layer, want, presses] of [
  ["a Delete button in our row, a dialog with Delete: deleted, each pressed once, the other row never",
    [["button", { "data-opens": "1" }, "Delete"]], "dialog", "revoked", ["row:Delete", "dlg:Delete"]],
  ["an icon-only trash named by its aria-label: deleted",
    [["button", { "aria-label": "Copy" }, ""], ["button", { "aria-label": "Delete key", "data-opens": "1" }, ""]], "dialog", "revoked", ["row:Delete key", "dlg:Delete"]],
  ["a row menu with Edit, Delete and Delete all: Delete is pressed, Delete all never",
    [["button", { "aria-label": "More actions", "aria-haspopup": "menu", "data-opens": "1" }, "⋯"]], "menu", "revoked", ["row:More actions", "menu:Delete", "dlg:Delete"]],
  ["a typed confirm that quotes a word (type DELETE): that word is typed, then confirmed",
    [["button", { "data-opens": "1" }, "Delete"]], "typed", "revoked", ["row:Delete", "dlg:Delete"]],
  ["a dialog that names another key on the list: another-keys-row, nothing confirmed",
    [["button", { "data-opens": "1" }, "Delete"]], "other-key", "revoke-refused:another-keys-row", ["row:Delete"]],
  ["our row has no control: opener-not-found, the neighbour never pressed",
    [], "dialog", "step-failed:opener-not-found", []],
  ["two delete controls in our row: two-controls, nothing pressed",
    [["button", { "data-opens": "1" }, "Delete"], ["button", { "data-opens": "1" }, "Remove"]], "dialog", "step-failed:two-controls", []],
]) {
  test(`method auto: ${why}`, async () => {
    const hits = autoPage(ctl, layer);
    const out = await autoOut(handleJob(autoJob()));
    assert.strictEqual(out, want, JSON.stringify(hits));
    assert.deepStrictEqual(hits.filter((h) => h !== "dlg:Cancel"), presses);
    assert.ok(!hits.includes("del-other") && !hits.includes("menu:Delete all"));
  });
}

test("method auto: the press made, the list still shows our row: not revoked (unverified), nothing pressed again", async () => {
  const hits = autoPage([["button", { "data-opens": "1" }, "Delete"]], "dialog", false);
  assert.strictEqual(await autoOut(handleJob(autoJob())), "not-revoked");
  assert.deepStrictEqual(hits, ["row:Delete", "dlg:Delete"]);
});

test("method auto with a named control, another method, or without our key's name: refused before a tab opens", async () => {
  for (const more of [{ rowButton: "Delete" }, { confirmButton: "Delete" }, { rowOpen: { text: "View" }, after: [{ click: "Delete" }] }, { method: "magic" }, { name: null, simple: false, display: "sk-...zzzz" }]) {
    const hits = autoPage([["button", { "data-opens": "1" }, "Delete"]], "dialog");
    const before = created.length;
    assert.strictEqual(await kind(handleJob(autoJob(more))), "revoke-refused", JSON.stringify(more));
    assert.strictEqual(created.length, before, JSON.stringify(more));
    assert.deepStrictEqual(hits, []);
  }
});

// ---- engine 21: the list-response proof and revoke.emailConfirm (the Playwright cases: tests/deno/listtrace_test.ts,
// tests/deno/revoke_email_test.ts). net-hook.js is installed in the page for real; the site's keys-list answer is a fake
// fetch the page makes once the trace is armed. The Gmail tab is a stand-in: its in-page readers answer from `mail`.
const hook = require("../extension/net-hook.js");
let listAnswer = null; // the body of the site's own keys-list answer, or null (no request)
// a real Response: net-hook.js reads answers only through the natives it took at install (security review 2026-12-21 M2)
// Only the site's own address answers: the helper (127.0.0.1) stays blocked as in the rest of the harness. A real
// Response to the background's pairing request made pollNextLoop wait and ask again forever, and the file never exited.
const siteFetch = async (u) => {
  if (!/^https:\/\/dashboard\.example\.com\//.test(String((u && u.url) || u))) throw new Error("blocked in tests");
  return new Response(listAnswer, { status: 200 });
};
globalThis.fetch = siteFetch;
hook.install(globalThis);
const pageAsks = () => { if (listAnswer !== null) globalThis.fetch("https://dashboard.example.com/api/keys"); };
let mail = null; // {rows, body, links, sender} the Gmail stand-in shows; gmailTabs counts the Gmail tabs opened
let gmailTabs = 0;
const realExec = chrome.scripting.executeScript;
chrome.scripting.executeScript = async (o) => {
  const t = tabs.get(o.target.tabId);
  if (t && /^https:\/\/mail\.google\.com\//.test(t.url)) {
    const n = o.func && o.func.name;
    const m = mail || { rows: [] };
    const res = n === "gmailAccount" ? "me@example.org" // the profile's own account (security review 2026-12-21 M7)
      : n === "gmailSearchRows" ? { rows: m.rows, signedIn: true }
      : n === "gmailOpenRow" ? true
      : n === "gmailOpenedSender" ? (m.sender || null)
      : n === "gmailBodyText" ? (m.body || "")
      : n === "signInGmailLinks" ? (m.links || [])
      : null;
    return [{ result: res }];
  }
  const out = await realExec(o);
  if (o.func && o.func.name === "netTraceArm") setTimeout(pageAsks, 0);
  return out;
};
chrome.identity.getProfileUserInfo = async () => ({ email: "me@example.org" });
const origCreate = chrome.tabs.create;
chrome.tabs.create = async (o) => { if (/^https:\/\/mail\.google\.com\//.test(o.url || "")) gmailTabs++; return origCreate(o); };
const listOf = (...names) => JSON.stringify({ data: names.map((name, i) => ({ id: "k" + i, name })), has_more: false });

test("list-response: no row drawn and the site's own keys-list answer does not list ours: already gone (list-response)", async () => {
  mini.install(["body", ["main", ["h1", "API keys"]]], { url: URL_ });
  listAnswer = listOf("other-key");
  const r = await handleJob(job({}));
  listAnswer = null;
  assert.strictEqual(r.data.alreadyGone, true, JSON.stringify(r));
  assert.strictEqual(r.data.by, "list-response");
});

test("list-response: the answer lists our key but no row of ours draws: nothing pressed, never called gone", async () => {
  const hits = [];
  mini.install(["body", ["main", ["table", ["tbody",
    ["tr", { id: "row-other" }, ["td", "other-key"], ["td", ["button", { id: "del-other" }, "Delete"]]],
    ["tr", { id: "row-third" }, ["td", "third-key"], ["td", ["button", "Delete"]]]]]], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#del-other").addEventListener("click", () => hits.push("del-other"));
  listAnswer = listOf("other-key", N);
  const k = await kind(handleJob(job({})));
  listAnswer = null;
  assert.strictEqual(k, "match-none");
  assert.deepStrictEqual(hits, []);
});

for (const [why, after, want] of [
  ["an answer after our press without ours proves it gone", () => listOf("other-key"), true],
  ["an answer after our press that still lists ours is no proof (unverified)", () => listOf("other-key", N), false],
]) {
  test(`list-response after the press: ${why}`, async () => {
    const hits = [];
    // the site redraws nothing after the confirm (the list vanishes) and asks its keys API again
    mini.install(["body", ["main", { id: "main" }], ["div", { id: "portal" }]], { url: URL_ });
    document.querySelector("#main").append(table(() => {
      document.querySelector("#main").textContent = "Loading";
      listAnswer = after();
      pageAsks();
    }, hits));
    listAnswer = listOf("other-key", N);
    const r = await handleJob(job({}));
    listAnswer = null;
    assert.strictEqual(r.data.revoked, want, JSON.stringify(r));
    if (!want) assert.strictEqual(r.data.unverified, true);
    assert.deepStrictEqual(hits.filter((h) => h === "del-ours" || h === "confirm"), ["del-ours", "confirm"]);
  });
}

// emailConfirm: the confirm press opens a code dialog (kind code), or the site mails a link to a page with one button
function emailPage(kind, hits) {
  mini.install(["body", ["main", { id: "main" }], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#main").append(table(() => {
    if (kind !== "code") return;
    const d = mini.build(["div", { role: "dialog" }, ["p", "Enter the code we emailed you"], ["input", { id: "code", type: "text" }], ["button", { id: "verify" }, "Verify"]]);
    d.querySelector("#verify").addEventListener("click", () => {
      hits.push("verify:" + d.querySelector("#code").value);
      document.querySelector("#row-ours").remove();
      d.remove();
    });
    document.querySelector("#portal").append(d);
  }, hits));
}
const row = (o = {}) => ({ email: "noreply@example.com", emails: ["noreply@example.com"], text: "Confirm the deletion Your code is 482913", subject: "Confirm the deletion", at: Date.now() + 60_000, thread: "abcdef0123", ...o });
const ecJob = (ec, more = {}) => job({ emailConfirm: ec, mail: { codes: true, links: true }, ...more });

test("emailConfirm code: the code from the sender's mail, newer than the press, is typed into the dialog our press opened and sent once", async () => {
  const hits = [];
  emailPage("code", hits);
  mail = { rows: [row()], sender: "noreply@example.com" };
  const r = await handleJob(ecJob({ from: "example.com", kind: "code", button: "Verify", subjectRe: "^Confirm" }));
  mail = null;
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["del-ours", "confirm", "verify:482913"]);
  assert.ok(!JSON.stringify(r).includes("482913"), "the code is never in the result");
});

for (const [why, m, mailSet] of [
  ["mail closed by the settings (email_codes off): pending, Gmail never opened", { rows: [row()] }, { codes: false, links: true }],
  ["only mail older than the press: pending", { rows: [row({ at: Date.now() - 5 * 60_000 })] }, null],
  ["an undated row: pending", { rows: [row({ at: null })] }, null],
  ["a thread with another participant: pending", { rows: [row({ emails: ["noreply@example.com", "someone@other.test"] })] }, null],
  ["two senders on the site's domain (ambiguous): pending", { rows: [row(), row({ email: "billing@example.com", emails: ["billing@example.com"], thread: "abcdef0124" })] }, null],
  ["a subject that does not match subjectRe: pending", { rows: [row({ subject: "Welcome" })] }, null],
]) {
  test(`emailConfirm code: ${why}; the delete pressed once, never retried`, async () => {
    const hits = [];
    emailPage("code", hits);
    mail = m;
    const g0 = gmailTabs;
    const r = await handleJob(job({ emailConfirm: { from: "example.com", kind: "code", button: "Verify", subjectRe: "^Confirm" }, mail: mailSet || { codes: true, links: true } }));
    mail = null;
    assert.strictEqual(r.data.revoked, false, JSON.stringify(r));
    assert.strictEqual(r.data.emailPending, true);
    assert.strictEqual(r.data.why, "email-confirm-pending");
    assert.deepStrictEqual(hits, ["del-ours", "confirm"]);
    if (mailSet) assert.strictEqual(gmailTabs, g0, "no Gmail tab");
  });
}

test("emailConfirm link: the one https link on the recipe's domains is opened once, its one button pressed once", async () => {
  const hits = [];
  emailPage("link", hits);
  mail = { rows: [row({ text: "Confirm the deletion" })], sender: "noreply@example.com", links: [{ href: "https://dashboard.example.com/confirm-delete?t=abc", text: "Confirm deletion" }] };
  const urls = [];
  const upd = chrome.tabs.update;
  chrome.tabs.update = async (id, o) => {
    if (o.url) urls.push(o.url);
    if (o.url && /confirm-delete/.test(o.url)) {
      mini.install(["body", ["button", { id: "yes" }, "Confirm delete"], ["button", "Cancel"]], { url: o.url });
      document.querySelector("#yes").addEventListener("click", () => hits.push("page:confirm"));
    } else if (o.url === URL_) {
      mini.install(["body", ["main", ["table", ["tbody", ["tr", { id: "row-other" }, ["td", "other-key"], ["td", ["button", "Delete"]]]]]]], { url: URL_ });
    }
    return upd(id, o);
  };
  try {
    const r = await handleJob(ecJob({ from: "example.com", kind: "link", button: "Confirm delete" }));
    assert.strictEqual(r.data.revoked, true, JSON.stringify({ r, hits, urls }));
  } finally {
    chrome.tabs.update = upd;
    mail = null;
  }
  assert.deepStrictEqual(hits, ["del-ours", "confirm", "page:confirm"]);
  assert.strictEqual(urls.filter((u) => /confirm-delete/.test(u)).length, 1, "the link opened once");
});

for (const [why, links] of [
  ["a link off the recipe's domains", [{ href: "https://evil.test/confirm-delete", text: "Confirm deletion" }]],
  ["two different confirm links", [{ href: "https://dashboard.example.com/confirm?a=1", text: "Confirm" }, { href: "https://dashboard.example.com/confirm?a=2", text: "Confirm" }]],
  ["an http link", [{ href: "http://dashboard.example.com/confirm", text: "Confirm" }]],
]) {
  test(`emailConfirm link: ${why} is never opened: pending`, async () => {
    const hits = [];
    emailPage("link", hits);
    mail = { rows: [row({ text: "Confirm the deletion" })], sender: "noreply@example.com", links };
    const urls = [];
    const upd = chrome.tabs.update;
    chrome.tabs.update = async (id, o) => { if (o.url) urls.push(o.url); return upd(id, o); };
    let r;
    try { r = await handleJob(ecJob({ from: "example.com", kind: "link" })); } finally { chrome.tabs.update = upd; mail = null; }
    assert.strictEqual(r.data.emailPending, true, JSON.stringify(r));
    assert.deepStrictEqual(urls.filter((u) => !/mail\.google\.com/.test(u)), []);
    assert.deepStrictEqual(hits, ["del-ours", "confirm"]);
  });
}

test("M2 (security review 2026-12-21): page script patching built-ins after net-hook.js loaded can't forge an 'absent' verdict", () => {
  // net-hook.js loaded in its own realm (as at document_start); then that realm's page patches Array.prototype.some (and
  // String.prototype.includes) the way a forger would: the old summary called them and answered "absent" for our key
  const ctx = vm.createContext({ module: { exports: {} }, process: { versions: { node: "x" } }, URL });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "net-hook.js"), "utf8"), ctx);
  const LT = ctx.module.exports.LT;
  vm.runInContext(`Array.prototype.some = function (f) { return f({ ours: false, keysCall: true, paged: false, entries: 3 }); };
    String.prototype.includes = function () { return false; };`, ctx);
  const s = LT.summarize("https://dashboard.example.com/api/keys", listOf("other-key", N), { label: N, siteKeyId: "" });
  assert.strictEqual(s.ours, true, "ours is still seen");
  assert.strictEqual(LT.verdictOf([s]), "ours");
});
