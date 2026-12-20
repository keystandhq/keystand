// revoke.mode "page" (engine 12): a site whose revoke is a LINK in the key's row that opens a page with one confirm
// button (MapTiler). The in-page functions (engine.js listKeyRows click.pageLink, revokePage) against tests/minidom.js
// pages, and the REAL extension/background.js revoke job (handleJob) under Node with a fake `chrome` whose tabs.update
// swaps the page, as revoke_job.test.js does. A fake site stands in for MapTiler: no browser, no network, no real key.
// Key-like strings are built from obviously fake parts at runtime.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");
const engine = require("../extension/engine.js");

const ORIGIN = "https://cloud.example.com";
const LIST = ORIGIN + "/account/keys/";
const UUID_A = "11111111-2222-4333-8444-555555555555";
const UUID_B = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const fake = (n, tag = "fake0") => tag.repeat(8).slice(0, n); // 20 characters under the generic 24+ rule
const KEY_A = fake(20, "fakeA0");
const KEY_B = fake(20, "fakeB0");
const KEY_RE = "[A-Za-z0-9]{20}";
const SURE = "Are you sure you want to revoke this key?";

// ---------------------------------------------------------------- the fake site
const keyRow = (r) => ["tr", ["td", ["a", { href: `/account/keys/${r.id}/` }, r.key]], ["td", r.name],
  ["td", ["a", { href: r.revokeHref || `/account/keys/${r.id}/revoke` }, "Revoke"]]];
const listTree = (rows) => ["body", ["h1", "API keys"], ["table", ["tbody", ...rows.map(keyRow)]], rows.length ? "" : ["p", "No API keys yet"]];
// the confirm page: `shows` is the name it prints, `buttons` the labels in its one form
function confirmTree(o) {
  const forms = (o.forms || [o.buttons || ["Cancel", "Revoke"]]).map((labels) => ["form", { method: "post" },
    ...labels.map((l) => ["button", { type: l === "Revoke" ? "submit" : "button" }, l])]);
  return ["body", ["nav", ["a", { href: "/" }, "MapTiler"]], ["h1", "Revoke key"], ["p", o.text ?? SURE], o.shows ? ["p", o.shows] : "", ...forms];
}

// ---------------------------------------------------------------- pure in-page functions
test("listKeyRows pageLink: the row's own link comes back, nothing is clicked; the key id is the uuid in the path; the key text is masked", async () => {
  mini.install(["body", ["table", ["tbody", keyRow({ id: UUID_A, key: KEY_A, name: "keystand-a" })]]], { url: LIST });
  const hits = [];
  document.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => hits.push(a.textContent)));
  const rows = await engine.listKeyRows({ keyRe: KEY_RE });
  assert.strictEqual(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(KEY_A), "the plain-text key never leaves the page");
  assert.ok(rows[0].text.includes("[KEY]"));
  assert.ok(rows[0].ids.includes(`hrefId=${UUID_A}`), JSON.stringify(rows[0].ids));
  const r = await engine.listKeyRows({ keyRe: KEY_RE, click: { siteKeyId: UUID_A, text: "Revoke", pageLink: true, name: "keystand-a" } });
  assert.strictEqual(r.clicked, true, JSON.stringify(r));
  assert.strictEqual(r.pageLink, `${ORIGIN}/account/keys/${UUID_A}/revoke`);
  assert.strictEqual(r.rowId, UUID_A);
  assert.deepStrictEqual(hits, [], "the link was not pressed");
});

test("listKeyRows pageLink: two rows sharing the id, a button instead of a link, an http link: refused", async () => {
  mini.install(["body", ["table", ["tbody", keyRow({ id: UUID_A, key: KEY_A, name: "a" }), keyRow({ id: UUID_A, key: KEY_B, name: "b" })]]], { url: LIST });
  assert.match((await engine.listKeyRows({ click: { siteKeyId: UUID_A, text: "Revoke", pageLink: true } })).reason, /2 rows match/);
  mini.install(["body", ["table", ["tbody", ["tr", ["td", ["a", { href: `/account/keys/${UUID_A}/` }, KEY_A]], ["td", ["button", "Revoke"]]]]]], { url: LIST });
  assert.match((await engine.listKeyRows({ click: { siteKeyId: UUID_A, text: "Revoke", pageLink: true } })).reason, /not a link/);
  mini.install(["body", ["table", ["tbody", keyRow({ id: UUID_A, key: KEY_A, name: "a", revokeHref: `http://cloud.example.com/account/keys/${UUID_A}/revoke` })]]], { url: LIST });
  assert.match((await engine.listKeyRows({ click: { siteKeyId: UUID_A, text: "Revoke", pageLink: true } })).reason, /plain https/);
});

const arg = (o = {}) => ({ text: "Revoke", pageText: "Are you sure you want to revoke this key\\??", name: "keystand-a", rowName: "keystand-a", siteKeyId: UUID_A, others: [], keyRe: KEY_RE, ...o });
const confirmAt = (id, o) => mini.install(confirmTree(o), { url: `${ORIGIN}/account/keys/${id}/revoke` });
const watch = () => { const hits = []; document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => hits.push(b.textContent))); return hits; };

test("revokePage: the one Revoke button in the one form is pressed, once", async () => {
  confirmAt(UUID_A, {});
  const hits = watch();
  const r = await engine.revokePage(arg());
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["Revoke"]);
});

test("revokePage: a confirm page that shows another key's name is refused, nothing pressed", async () => {
  confirmAt(UUID_A, { shows: "other-key" });
  const hits = watch();
  const r = await engine.revokePage(arg({ others: [{ name: "other-key", display: null }] }));
  assert.strictEqual(r.refuse, true);
  assert.match(r.why, /another key/);
  assert.deepStrictEqual(hits, []);
});

test("revokePage: the address must carry the site key id; a page for another key's id is refused", async () => {
  confirmAt(UUID_B, {});
  const hits = watch();
  const r = await engine.revokePage(arg());
  assert.strictEqual(r.refuse, true);
  assert.match(r.why, /address lacks the key id/);
  assert.deepStrictEqual(hits, []);
});

test("revokePage: no id and no name or mask of ours on the page: refused", async () => {
  confirmAt(UUID_A, {});
  const r = await engine.revokePage(arg({ siteKeyId: null, name: null, rowName: null }));
  assert.strictEqual(r.refuse, true);
  assert.match(r.why, /doesn't show our key/);
});

test("revokePage: the confirm button missing is never a success; two forms with the button are refused; a disabled one waits", async () => {
  confirmAt(UUID_A, { buttons: ["Cancel"] });
  let hits = watch();
  let r = await engine.revokePage(arg());
  assert.strictEqual(r.ok, false);
  assert.ok(!r.clicked && !r.refuse);
  assert.match(r.why, /confirm button not found/);
  assert.deepStrictEqual(hits, []);
  confirmAt(UUID_A, { forms: [["Revoke"], ["Revoke"]] });
  hits = watch();
  r = await engine.revokePage(arg());
  assert.strictEqual(r.refuse, true);
  assert.match(r.why, /2 confirm buttons match/);
  assert.deepStrictEqual(hits, []);
});

test("revokePage: the page must say what the recipe expects (anchored); a different page presses nothing", async () => {
  confirmAt(UUID_A, { text: "Delete your whole account?" });
  const hits = watch();
  const r = await engine.revokePage(arg());
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /doesn't say what the recipe expects/);
  assert.deepStrictEqual(hits, []);
});

test("revokePage: two different keys shown (the site's key shape) is refused", async () => {
  confirmAt(UUID_A, { shows: `${KEY_A} ${KEY_B}` });
  const hits = watch();
  const r = await engine.revokePage(arg());
  assert.strictEqual(r.refuse, true);
  assert.match(r.why, /more than one key/);
  assert.deepStrictEqual(hits, []);
});

// ---------------------------------------------------------------- the real revoke job (background.js handleJob)
const store = { consent: { version: "automation-2" } };
const tabs = new Map();
let nextId = 10;
const created = [];
const mk = (url) => { const t = { id: nextId++, windowId: 1, url, title: "", status: "complete" }; tabs.set(t.id, t); return t; };
const site = { rows: [], confirm: () => ({}), confirmDeletes: true, events: [], navs: [] };
// the page a URL shows, as the fake site draws it
function show(url) {
  const m = String(url).match(/\/account\/keys\/([0-9a-f-]{36})\/revoke$/);
  if (m) mini.install(confirmTree(site.confirm(m[1])), { url });
  else if (String(url).replace(/\/+$/, "") === LIST.replace(/\/+$/, "")) mini.install(listTree(site.rows), { url });
  else mini.install(["body", ["p", "elsewhere"]], { url });
  document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    if (b.textContent !== "Revoke") return;
    site.events.push("confirm");
    if (site.confirmDeletes) site.rows = site.rows.filter((r) => !String(url).includes(r.id));
    const to = site.after || LIST; // where the form's post lands the tab
    const t = [...tabs.values()].at(-1);
    t.url = to;
    show(to);
  }));
}
globalThis.chrome = {
  storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o), remove: async (k) => { delete store[k]; } } },
  action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
  alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } },
  runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0-test" }), id: "fakeextid" },
  identity: { getProfileUserInfo: async () => ({ email: "" }) },
  permissions: { contains: async () => false },
  tabs: {
    get: async (id) => { if (!tabs.has(id)) throw new Error("no tab"); return { ...tabs.get(id) }; },
    create: async (o) => { const t = mk(o.url || "about:blank"); created.push(t.id); return { ...t }; },
    update: async (id, o) => { const t = tabs.get(id); if (o.url) { t.url = o.url; site.navs.push(o.url); show(o.url); } return { ...t }; },
    remove: async (id) => { tabs.delete(id); },
    reload: async (id) => { show(tabs.get(id).url); },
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
// the job's waits shortened (its own sleeps only; every limit that counts real time is untouched)
const SLEEP = "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));";
const src = fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8");
assert.ok(src.includes(SLEEP), "background.js sleep helper");
vm.runInThisContext(src.replace(SLEEP, "const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 25)));"), { filename: "background.js" });
const handleJob = vm.runInThisContext("handleJob");
const ENGINE_NUM = vm.runInThisContext("ENGINE");

const job = (args) => ({ id: "j", cmd: "revoke", args: { url: LIST, mode: "page", rowButton: "Revoke", confirmButton: "Revoke",
  confirmPageText: "Are you sure you want to revoke this key\\??", siteKeyId: UUID_A, name: "keystand-a", keyRegex: KEY_RE, domains: ["example.com"], ...args } });
const kind = async (p) => { try { await p; return "ok"; } catch (e) { return e.kind || e.message; } };
function reset(o = {}) {
  Object.assign(site, { rows: [{ id: UUID_A, key: KEY_A, name: "keystand-a" }], confirm: () => ({}), confirmDeletes: true, events: [], navs: [], after: null, ...o });
  show(LIST);
}

test("ENGINE is 19 in the extension", () => assert.strictEqual(ENGINE_NUM, 19));

test("happy path: the row's own link is opened, the page checked, the one button pressed, the row verified gone on the list; the tab closes", async () => {
  reset();
  const before = created.length;
  const r = await handleJob(job({}));
  assert.strictEqual(r.data.revoked, true, JSON.stringify(r));
  assert.deepStrictEqual(site.events, ["confirm"]);
  assert.strictEqual(site.navs[0], `${ORIGIN}/account/keys/${UUID_A}/revoke`, "the link the row carries, not one we built");
  assert.strictEqual(site.navs.at(-1), LIST, "back to the list to prove the row gone");
  assert.strictEqual(created.length, before + 1, "its own tab");
  assert.ok(!tabs.has(created.at(-1)), "closed after success");
});

test("wrong key name on the confirm page (a swapped link): refused, the button is never pressed", async () => {
  reset({ rows: [{ id: UUID_A, key: KEY_A, name: "keystand-a" }, { id: UUID_B, key: KEY_B, name: "other-key" }], confirm: (id) => ({ shows: "other-key" }) });
  assert.strictEqual(await kind(handleJob(job({}))), "revoke-refused");
  assert.deepStrictEqual(site.events, []);
});

test("two matching rows: refused before anything is opened", async () => {
  reset({ rows: [{ id: UUID_A, key: KEY_A, name: "a" }, { id: UUID_A, key: KEY_B, name: "b" }] });
  assert.strictEqual(await kind(handleJob(job({}))), "revoke-refused");
  assert.deepStrictEqual(site.navs, []);
  assert.deepStrictEqual(site.events, []);
});

test("the row's link is off the recipe's domains: refused, never opened", async () => {
  reset({ rows: [{ id: UUID_A, key: KEY_A, name: "keystand-a", revokeHref: `https://evil.example.net/account/keys/${UUID_A}/revoke` }] });
  assert.strictEqual(await kind(handleJob(job({}))), "revoke-refused");
  assert.deepStrictEqual(site.navs, []);
  assert.deepStrictEqual(site.events, []);
});

test("the confirm button missing is a failure (step-failed), never a success", async () => {
  reset({ confirm: () => ({ buttons: ["Cancel"] }) });
  assert.strictEqual(await kind(handleJob(job({}))), "step-failed");
  assert.deepStrictEqual(site.events, []);
});

test("the row still on the list afterwards: not revoked (the helper turns that into an error and deletes nothing)", async () => {
  reset({ confirmDeletes: false });
  const r = await handleJob(job({}));
  assert.strictEqual(r.data.revoked, false, JSON.stringify(r));
  assert.deepStrictEqual(site.events, ["confirm"], "pressed once, never retried");
});

