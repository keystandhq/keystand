// Extension parity, the get side (docs/extension-parity.md, engine 20): a two-part key (keyParts), a regenerate-only
// site's rotation and check.vars, run by the REAL extension/background.js handleJob under Node with a fake `chrome` whose
// executeScript runs the in-page functions against a tests/minidom.js page (as tests/revoke_ext_parity.test.js). The page
// reading is src/core/parts_page.ts and src/core/checkvars.ts, the same code the Playwright runner runs.
// No browser, no network, no real keys; placeholder values only.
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
globalThis.NodeFilter = globalThis.NodeFilter || { SHOW_TEXT: 4 }; // minidom has no NodeFilter (wholeChunksPage walks text nodes)
// sleeps clamped to 25 ms (as tests/page_revoke.test.js): the waits are the same, only shorter
const SLEEP = "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));";
const bg = fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8");
assert.ok(bg.includes(SLEEP), "background.js still defines sleep this way");
vm.runInThisContext(bg.replace(SLEEP, "const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 25)));"), { filename: "background.js" });
const handleJob = vm.runInThisContext("handleJob");



// Fake, made-up values only (no real key shapes from any site).
const ID_OLD = "tokidold0001aa";
const ID_NEW = "tokidnew0002bb";
const SECRET = "Zm9vYmFy" + "c2VjcmV0" + "+/x9Q" + "a1b2c3d4e5f6g7h8";
const URL_ = "https://dashboard.example.com/settings/access-tokens";
const kind = async (p) => { try { await p; return "ok"; } catch (e) { return e.kind || e.message; } };
const getJob = (recipe, extra = {}) => ({ id: "g", cmd: "get", args: { site: "example", label: "keystand-t-demo", recipe, policy: null, ...extra } });
const PARTS = [{ name: "id", envVar: "EXAMPLE_TOKEN_ID", near: "Access Token ID" }, { name: "secret", envVar: "EXAMPLE_TOKEN_SECRET" }];
const twoPartRecipe = (o = {}) => ({
  site: "example", domains: ["example.com"], startUrl: URL_, keysPage: URL_, envVar: "EXAMPLE_TOKEN_SECRET",
  keyParts: PARTS,
  steps: [{ action: "click", text: "Generate new token", mints: true }, { action: "readKey", prefix: "" }],
  ...o,
});

// a tokens page with an older token's id already listed; the create press opens a dialog with the new id and its base64 secret
function tokensPage({ showId = true, secret = SECRET } = {}) {
  const hits = [];
  mini.install(["body", ["main", { id: "main" },
    ["p", "Workspace ID: ws0042demo"],
    ["table", ["tbody", ["tr", ["td", "Access Token ID"], ["td", ID_OLD]]]],
    ["button", { id: "gen" }, "Generate new token"]],
    ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#gen").addEventListener("click", () => {
    hits.push("generate");
    const d = mini.build(["div", { role: "dialog" },
      ["h2", "Your new access token"],
      ...(showId ? [["label", { for: "tid" }, "Access Token ID"], ["input", { id: "tid", "aria-label": "Access Token ID", value: ID_NEW, readonly: "" }]] : []),
      ["label", { for: "tsec" }, "Secret Key"], ["input", { id: "tsec", "aria-label": "Secret Key", value: secret, readonly: "" }],
      ["button", "Done"]]);
    document.querySelector("#portal").append(d);
  });
  return hits;
}

test("keyParts: the id part is read by its words (never the older id already on the page) and the base64 secret whole", async () => {
  const hits = tokensPage();
  const r = await handleJob(getJob(twoPartRecipe()));
  assert.deepStrictEqual(hits, ["generate"], "one press");
  assert.strictEqual(r.idPart, ID_NEW);
  assert.strictEqual(r.key, SECRET, "the whole base64 secret, not a piece of it");
});

test("keyParts: no id part beside the secret is no key (key-rejected after the press, never pressed again)", async () => {
  const hits = tokensPage({ showId: false });
  assert.strictEqual(await kind(handleJob(getJob(twoPartRecipe()))), "key-rejected");
  assert.deepStrictEqual(hits, ["generate"]);
});

test("a one-value recipe returns no idPart, whatever the page shows", async () => {
  tokensPage();
  const r = await handleJob(getJob(twoPartRecipe({ keyParts: undefined, envVar: "EXAMPLE_KEY", steps: [{ action: "click", text: "Generate new token", mints: true }, { action: "readKey", prefix: "Zm9v" }] }))).catch((e) => ({ err: e.kind }));
  assert.ok(!("idPart" in r), JSON.stringify(Object.keys(r)));
});

test("check.vars: read from the page the mint left by the recipe's words, as the Playwright runner (src/core/checkvars.ts)", async () => {
  tokensPage();
  const recipe = twoPartRecipe({ check: { url: "https://api.example.com/v1/me", vars: { workspace: { from: "page", near: "Workspace ID" }, team: { from: "url", match: "/settings/([a-z-]+)" } } } });
  const r = await handleJob(getJob(recipe));
  assert.deepStrictEqual(r.checkVars, { workspace: "ws0042demo", team: "access-tokens" });
});

test("regenerate rotation: the recipe's nativeConfirm is armed on the mint click only, and cleared after", async () => {
  const seen = [];
  const ndt = vm.runInThisContext("nativeDialogTabs");
  mini.install(["body", ["main", ["p", "API key: ", ["code", "td_" + "x".repeat(4) + "1234567890abcdefghij"]], ["button", { id: "rg" }, "Regenerate"]]], { url: URL_ });
  document.querySelector("#rg").addEventListener("click", () => {
    seen.push([...ndt.values()].map((x) => x.text));
    document.querySelector("code").textContent = "td_" + "y".repeat(4) + "0987654321zyxwvutsrq";
    document.body.append(mini.build(["div", { role: "status" }, "Key regenerated"]));
  });
  const recipe = {
    site: "example", domains: ["example.com"], startUrl: URL_, keysPage: URL_, oneKey: true, regenerating: true,
    regenerate: { button: "Regenerate", nativeConfirm: "Are you sure you want to regenerate" },
    steps: [{ action: "goto", url: URL_ }, { action: "click", text: "Regenerate", mints: true }, { action: "readKey", prefix: "td_" }],
  };
  const r = await handleJob(getJob(recipe));
  assert.ok(r.key && r.key.startsWith("td_yyyy"), "the regenerated key");
  assert.deepStrictEqual(seen, [["Are you sure you want to regenerate"]], "armed while the mint click ran");
  assert.strictEqual(ndt.size, 0, "cleared after");
  // a get of the same site that is not the rotation never arms it
  seen.length = 0;
  document.querySelector("code").textContent = "td_" + "x".repeat(4) + "1234567890abcdefghij";
  await handleJob(getJob({ ...recipe, regenerating: undefined })).catch(() => null);
  assert.deepStrictEqual(seen, [[]]);
});

// ---- 2026-12-21 real extension run: Shadeform's key was made but never read (no prefix, the key in the created-key
// dialog beside an attribute that also looks like a key); Playwright's rule (shown text, page-wide, exactly one) reads it
test("no-prefix read: a created-key dialog whose attribute also looks key-like still yields the one shown key", async () => {
  const KEY = "a1b2c3d4" + "e5f6a7b8" + "c9d0e1f2" + "a3b4c5d6";
  mini.install(["body", ["main", ["button", { id: "open" }, "Create API Key"]], ["div", { id: "portal" }]], { url: URL_ });
  let pressed = 0;
  document.querySelector("#open").addEventListener("click", () => {
    const d = mini.build(["div", { role: "dialog" }, ["input", { id: "nm", placeholder: "Enter API key name" }], ["button", { id: "mk" }, "Create"]]);
    d.querySelector("#mk").addEventListener("click", () => {
      pressed++;
      d.remove();
      document.querySelector("#portal").append(mini.build(["div", { role: "dialog", "data-request-id": "req0" + "9f8e7d6c5b4a3f2e1d0c9b8a" },
        ["p", "Copy your key now"], ["code", KEY], ["button", "I've Saved It"]]));
    });
    document.querySelector("#portal").append(d);
  });
  const recipe = { site: "example", domains: ["example.com"], startUrl: URL_, keysPage: URL_,
    steps: [{ action: "click", text: "Create API Key" }, { action: "fill", selector: "#nm", value: "{label}" },
      { action: "click", selector: "#mk", text: "Create", mints: true }, { action: "readKey", selector: null }] };
  const r = await handleJob(getJob(recipe));
  assert.strictEqual(pressed, 1, "one create press");
  assert.ok(r.key === KEY, "the shown key, not the attribute");
});

test("no-prefix read: two shown key-like values stay unread (never a guess)", async () => {
  mini.install(["body", ["main", ["button", { id: "mk" }, "Create"]], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#mk").addEventListener("click", () => {
    document.querySelector("#portal").append(mini.build(["div", { role: "dialog" },
      ["code", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"], ["code", "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3"]]));
  });
  const recipe = { site: "example", domains: ["example.com"], startUrl: URL_, keysPage: URL_,
    steps: [{ action: "click", selector: "#mk", text: "Create", mints: true }, { action: "readKey", selector: null }] };
  assert.notStrictEqual(await kind(handleJob(getJob(recipe))), "ok");
});

test("account: a support address shown on the page is never the account; the Chrome profile's identity is", async () => {
  const prev = chrome.identity.getProfileUserInfo;
  chrome.identity.getProfileUserInfo = async () => ({ email: "me@example.com" });
  try {
    tokensPage();
    document.querySelector("main").append(mini.build(["footer", "Questions? support@example.org"]));
    const r = await handleJob(getJob(twoPartRecipe()));
    assert.strictEqual(r.account, "me@example.com");
  } finally {
    chrome.identity.getProfileUserInfo = prev;
  }
});

// Spot check 2026-12-21 (build with the one-candidate rule): Shadeform's key was made and still never read. Playwright's
// next rule for several new values (src/playwright/pick_key.ts pickShown), mirrored in readKey: the page's own label
// decides (an id or a name never; exactly one token/key). Dialog shape reconstructed, not captured.
test("no-prefix read: a key beside its new id: the value the page calls the API key is read; the id never", async () => {
  const KEY = "b1c2d3e4" + "f5a6b7c8" + "d9e0f1a2" + "b3c4d5e6";
  const ID = "c0ffee00" + "11223344" + "55667788";
  mini.install(["body", ["main", ["button", { id: "mk" }, "Create"]], ["div", { id: "portal" }]], { url: URL_ });
  document.querySelector("#mk").addEventListener("click", () => {
    document.querySelector("#portal").append(mini.build(["div", { role: "dialog" },
      ["div", ["p", "Key ID"], ["code", ID]], ["div", ["p", "API Key"], ["code", KEY]], ["button", "I've Saved It"]]));
  });
  const recipe = { site: "example", domains: ["example.com"], startUrl: URL_, keysPage: URL_,
    steps: [{ action: "click", selector: "#mk", text: "Create", mints: true }, { action: "readKey", selector: null }] };
  const r = await handleJob(getJob(recipe));
  assert.ok(r.key === KEY, "the labelled key, not its id");
});
