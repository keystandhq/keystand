// recorder.js (popup learn mode) on a fake page: what a recorded step may carry. A typed email, URL or account number
// is never stored (it becomes {label}); a label holding one is dropped; generated ids and quote-breaking test ids
// are not used as selectors.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "extension", "recorder.js"), "utf8");

function el(tag, attrs = {}, parent = null) {
  const e = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    value: attrs.value || "",
    name: attrs.name || "",
    placeholder: attrs.placeholder || "",
    innerText: attrs.text || "",
    title: "",
    parentElement: parent,
    children: [],
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    matches: (sel) => sel.startsWith("input") && tag === "input",
    closest: () => null,
  };
  if (parent) parent.children.push(e);
  return e;
}

function load() {
  const sent = [];
  const listeners = {};
  const ctx = {
    globalThis: {},
    CSS: { escape: (s) => s },
    MutationObserver: class {
      observe() {}
    },
    window: { addEventListener: () => {} },
    document: {
      addEventListener: (t, f) => (listeners[t] = f),
      querySelectorAll: () => [],
      documentElement: {},
    },
    chrome: {
      storage: {
        local: { get: () => Promise.resolve({ recording: true }) },
        onChanged: { addListener: () => {} },
      },
      runtime: { sendMessage: (m) => sent.push(m) },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return new Promise((r) => setImmediate(() => r({ sent, listeners })));
}

test("a typed email, URL or long number is recorded as {label}, a plain word as itself", async () => {
  const { sent, listeners } = await load();
  const body = el("body");
  for (const value of ["someone" + "@" + "example.com", "https://example.com/x", "123456789", "ci runner"]) {
    listeners.change({ target: el("input", { value, name: "n" }, body) });
  }
  assert.deepStrictEqual(sent.map((m) => m.step.value), ["{label}", "{label}", "{label}", "ci runner"]);
});

test("a click label carrying an email is not kept; generated ids and odd test ids are not selectors", async () => {
  const { sent, listeners } = await load();
  const body = el("body");
  const chooser = el("button", { id: "radix-«r1»", text: "Continue as someone" + "@" + "example.com" }, body);
  listeners.click({ target: chooser });
  const quoted = el("button", { "data-testid": 'a"b', text: "Create key" }, body);
  listeners.click({ target: quoted });
  const ok = el("button", { id: "create-key", text: "Create key" }, body);
  listeners.click({ target: ok });
  assert.strictEqual(sent[0].step.text, "");
  assert.ok(!sent[0].step.selector.includes("radix"), sent[0].step.selector);
  assert.ok(sent[1].step.selector.includes('[data-testid="a\\"b"]'), sent[1].step.selector);
  assert.strictEqual(sent[2].step.selector, "#create-key");
});
