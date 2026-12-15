// clipboard-hook.js runs in the page's own JS world, so anything it posts with window.postMessage reaches every
// page script and every other extension's content script on that page. It must never post the copied text: the
// engine reads window.__keystandClip directly, and learn mode (recorder.js) gets only a key's prefix, posted to the
// page's own origin, never "*".
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "extension", "clipboard-hook.js"), "utf8");
const FAKE = "hf_" + "Ab1".repeat(12); // placeholder, not a real key

function load({ learn = false, origin = "https://app.example.com" } = {}) {
  const posts = [];
  const listeners = {};
  const window = {
    confirm: () => true,
    alert: () => {},
    postMessage: (data, target) => posts.push({ data, target }),
  };
  if (learn) window.__ksLearnClip = true;
  const clipboard = { writeText: async () => {}, write: async () => {} };
  const ctx = {
    window,
    navigator: { clipboard },
    location: { origin },
    document: {
      addEventListener: (t, f) => (listeners[t] = f),
      getSelection: () => FAKE,
    },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { window, clipboard, posts, listeners };
}

const blob = (t) => ({ text: async () => t });
const item = (t) => ({ getType: () => Promise.resolve(blob(t)) });
const tick = () => new Promise((r) => setTimeout(r, 0));

async function copyEveryWay(h) {
  await h.clipboard.writeText(FAKE);
  await h.clipboard.write([item(FAKE)]);
  h.listeners.copy();
  await tick();
  await tick();
}

test("clipboard-hook: outside learn mode nothing is posted; the engine's list still gets the text", async () => {
  const h = load();
  await copyEveryWay(h);
  assert.deepStrictEqual(h.posts, []);
  assert.strictEqual(h.window.__keystandClip.length, 3);
  assert.ok(h.window.__keystandClip.every((t) => t === FAKE));
});

test("clipboard-hook: in learn mode only the prefix is posted, to the page's own origin, never the key", async () => {
  const h = load({ learn: true });
  await copyEveryWay(h);
  assert.strictEqual(h.posts.length, 3);
  for (const p of h.posts) {
    assert.strictEqual(JSON.stringify(p.data), JSON.stringify({ __keystand: "clip", prefix: "hf_" }));
    assert.strictEqual(p.target, "https://app.example.com");
    assert.ok(!JSON.stringify(p).includes(FAKE.slice(3)), "no part of the key's body");
  }
});

test("clipboard-hook: never posts to '*' (an opaque origin posts nothing) and never posts non-key text", async () => {
  const h = load({ learn: true, origin: "null" });
  await copyEveryWay(h);
  assert.deepStrictEqual(h.posts, []);
  const h2 = load({ learn: true });
  await h2.clipboard.writeText("hello world");
  assert.deepStrictEqual(h2.posts, []);
  assert.ok(!/postMessage\([^)]*"\*"/.test(SRC), "no postMessage to *");
});
