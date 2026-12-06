// The bundled extension/snapshot.js (built from src/extension/snapshot.ts) on tests/minidom.js pages, and the
// property executeScript needs: the function is self-contained (it still works after toString() in a fresh
// context with nothing but a document). `node --test tests/`.
const test = require("node:test");
const assert = require("node:assert");
const vm = require("node:vm");
const { snapshotPage } = require("../extension/snapshot.js");
const mini = require("./minidom.js");

const KEY = "sk-proj-" + "Ab1c".repeat(10); // runtime-built: no key-shaped string in the file

const page = () => ["body",
  ["h1", "API keys"],
  ["button", { id: "create" }, "Create new secret key"],
  ["input", { id: "name", "aria-label": "Name", value: "keyrack-ci" }],
  ["div", { role: "dialog", "aria-label": "Save your key" }, ["code", KEY], ["button", "Done"]],
];

test("snapshot of a minidom page: refs, masking, element map stored under an epoch", () => {
  mini.install(page());
  const s = snapshotPage({ showValues: ["keyrack-ci"] });
  assert.ok(s.text.includes('- heading "API keys" [level=1]'));
  assert.ok(s.text.includes('- button "Create new secret key" [ref=e1]'));
  assert.ok(s.text.includes('- textbox "Name" [ref=e2]: "keyrack-ci"'));
  assert.ok(s.text.includes('- dialog "Save your key" [ref=e3]:'));
  assert.ok(!s.text.includes(KEY) && s.text.includes("[KEY-LIKE sk-… 48 chars]"));
  assert.deepStrictEqual(s.refs.e1.selectors, [['aria/Create new secret key[role="button"]'], ["text/Create new secret key"], ["#create"]]);
  assert.equal((globalThis.__keystandSnap || globalThis.__keyrackSnap).epoch, s.epoch);
  assert.equal((globalThis.__keystandSnap || globalThis.__keyrackSnap).els.get("e1").getAttribute("id"), "create");
  assert.equal(s.url, "https://app.example.com/keys");
});

test("self-contained: works after serialisation into a fresh context (as chrome.scripting does)", () => {
  const doc = mini.install(page());
  const ctx = vm.createContext({ document: doc, location: { href: "https://app.example.com/keys" } });
  ctx.globalThis = ctx;
  const s = vm.runInContext(`(${snapshotPage.toString()})({})`, ctx);
  assert.ok(s.text.includes('- button "Done" [ref=e4]'));
  assert.ok(s.text.includes('- textbox "Name" [ref=e2]: "[hidden]"'));
  assert.ok((ctx.__keystandSnap || ctx.__keyrackSnap) && (ctx.__keystandSnap || ctx.__keyrackSnap).els.size === 4);
});
