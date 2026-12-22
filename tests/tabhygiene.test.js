// Tab hygiene (docs/tabs.md §6): Keystand must not strand tabs in the human's browser. extension/background.js in a
// sandbox with a fake `chrome` that keeps a real tab list: `session end` closes the work tab and its popups; failed-run
// tabs and idle work tabs are reaped; tabs the human is looking at, pinned tabs and unrelated tabs are never touched.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const MIN = 60e3;

function load(tabsInit) {
  const store = { consent: { version: "automation-4" } };
  const tabs = new Map(
    tabsInit.map((
      t,
    ) => [t.id, { windowId: 1, active: false, pinned: false, status: "complete", url: "https://example.com/", ...t }]),
  );
  const removed = [];
  const discarded = [];
  let focusedWindow = { id: 1, focused: true };
  const pick = (
    k,
  ) => (k === null || k === undefined
    ? { ...store }
    : Array.isArray(k)
    ? Object.fromEntries(k.map((x) => [x, store[x]]))
    : { [k]: store[k] });
  const chrome = {
    storage: {
      local: {
        get: async (k) => pick(k),
        set: async (o) => Object.assign(store, o),
        remove: async (k) => {
          for (const x of Array.isArray(k) ? k : [k]) delete store[x];
        },
      },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, getBadgeText: async () => "" },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    runtime: {
      onStartup: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: () => {} },
      getManifest: () => ({ version: "0.2.0" }),
    },
    identity: { getProfileUserInfo: async () => ({ email: "" }) },
    debugger: {
      onEvent: { addListener: () => {} },
      onDetach: { addListener: () => {} },
      attach: async () => {},
      detach: async () => {},
      sendCommand: async () => ({}),
    },
    tabs: {
      get: async (id) => {
        if (!tabs.has(id)) throw new Error("No tab with id");
        return tabs.get(id);
      },
      query: async () => [...tabs.values()],
      remove: async (id) => {
        if (!tabs.has(id)) throw new Error("No tab");
        tabs.delete(id);
        removed.push(id);
      },
      create: async (o) => {
        const t = { id: 900 + tabs.size, windowId: 1, active: true, url: o.url, status: "complete" };
        tabs.set(t.id, t);
        return t;
      },
      update: async (id, o) => Object.assign(tabs.get(id), o),
      discard: async (id) => {
        if (!tabs.has(id)) throw new Error("No tab");
        tabs.get(id).discarded = true;
        discarded.push(id);
        return tabs.get(id);
      },
    },
    windows: {
      update: async () => ({}),
      get: async () => ({ id: 1, focused: true, state: "normal" }),
      getAll: async () => [],
      getLastFocused: async () => focusedWindow,
    },
    scripting: { executeScript: async () => [{ result: null }] },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({
    chrome,
    console,
    URL,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    Uint8Array,
    Uint32Array,
    atob,
    btoa,
    crypto: globalThis.crypto,
    navigator: { userAgent: "test" },
    fetch: async () => {
      throw new Error("helper down");
    },
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => {
    for (const f of files) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f });
    }
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, {
    filename: "background.js",
  });
  const fn = (name) => vm.runInContext(name, ctx);
  return {
    ctx,
    store,
    tabs,
    removed,
    discarded,
    fn,
    setFocused: (w) => {
      focusedWindow = w;
    },
  };
}
const session = (id) => ({ id, site: "example", domains: ["example.com"], loginPatterns: ["/login"] });
const ids = (b) => [...b.tabs.keys()].sort((x, y) => x - y);

test("endsession closes the session's work tab and the popups it opened, nothing else", async () => {
  const b = load([
    { id: 10 }, // work tab of session "a"
    { id: 11, openerTabId: 10 }, // its sign-in popup
    { id: 12 }, // the human's own tab on the same site
    { id: 13 }, // work tab of session "b"
  ]);
  Object.assign(b.store, { "nextTab:a": 10, "nextTab:b": 13, "workAt:a": Date.now(), "workAt:b": Date.now() });
  const r = await b.fn("handleNextJob")({ cmd: "endsession", args: { session: session("a") } });
  assert.strictEqual(r.data.closed, 2);
  assert.deepStrictEqual(ids(b), [12, 13]);
  assert.ok(!("nextTab:a" in b.store) && !("workAt:a" in b.store), "its bookkeeping goes too");
  assert.strictEqual(b.store["nextTab:b"], 13, "another session is untouched");
});

test("endsession on a session with no tab is a no-op, not an error", async () => {
  const b = load([{ id: 12 }]);
  const r = await b.fn("handleNextJob")({ cmd: "endsession", args: { session: session("gone") } });
  assert.strictEqual(r.data.closed, 0);
  assert.deepStrictEqual(ids(b), [12]);
});

test("reaper: an idle work tab (20 min) goes; a recently used one stays", async () => {
  const b = load([{ id: 20 }, { id: 21 }]);
  const now = Date.now();
  Object.assign(b.store, {
    "nextTab:old": 20,
    "workAt:old": now - 21 * MIN,
    "nextTab:new": 21,
    "workAt:new": now - 5 * MIN,
  });
  const r = await b.fn("reapTabs")();
  assert.strictEqual(r.closed, 1);
  assert.deepStrictEqual(ids(b), [21]);
  assert.ok(!("nextTab:old" in b.store));
});

test("reaper: a work tab with no recorded age gets its clock started, not closed", async () => {
  const b = load([{ id: 20 }]);
  b.store["nextTab:x"] = 20;
  await b.fn("reapTabs")();
  assert.deepStrictEqual(ids(b), [20]);
  assert.ok(typeof b.store["workAt:x"] === "number");
});

test("a failed run keeps its tab only when there is something for the human to do in it", () => {
  const closes = load([]).fn("closesFailedTab");
  assert.strictEqual(closes("step-failed", false, false), true, "a button that isn't there: nothing to do");
  assert.strictEqual(closes("step-failed", true, false), false, "at or past the create click the key may be on screen");
  assert.strictEqual(closes("step-failed", false, true), false, "after a sign-in the site may be asking something");
  for (const kind of ["needs-login", "native-prompt", "no-key", undefined]) assert.strictEqual(closes(kind, false, false), false, String(kind));
});

test("reaper: failed-run tabs are kept for the human, then closed after 10 minutes", async () => {
  const b = load([{ id: 30 }, { id: 31 }]);
  const now = Date.now();
  b.store.tabLedger = { 30: { at: now - 11 * MIN }, 31: { at: now - 2 * MIN } };
  const r = await b.fn("reapTabs")();
  assert.strictEqual(r.closed, 1);
  assert.deepStrictEqual(ids(b), [31]);
  assert.deepStrictEqual(Object.keys(b.store.tabLedger), ["31"]);
});

test("reaper: at most 2 failed-run tabs at once; the oldest go first", async () => {
  const b = load([40, 41, 42, 43, 44].map((id) => ({ id })));
  const now = Date.now();
  b.store.tabLedger = {
    40: { at: now - 9 * MIN },
    41: { at: now - 8 * MIN },
    42: { at: now - 7 * MIN },
    43: { at: now - 6 * MIN },
    44: { at: now - 5 * MIN },
  };
  await b.fn("reapTabs")();
  assert.deepStrictEqual(ids(b), [43, 44]);
});

test("reaper: a brand-new failed-run tab is never culled by the cap (the human hasn't seen it yet)", async () => {
  const b = load([40, 41, 42, 43].map((id) => ({ id })));
  const now = Date.now();
  b.store.tabLedger = {
    40: { at: now - 9 * MIN },
    41: { at: now - 8 * MIN },
    42: { at: now - 7 * MIN },
    43: { at: now - 30e3 },
  };
  await b.fn("reapTabs")();
  assert.deepStrictEqual(ids(b), [42, 43]); // 40 and 41 are the oldest over the cap; 43 (30 s old) stays
});

test("reaper: ledger entries for tabs that are already gone are forgotten", async () => {
  const b = load([{ id: 50 }]);
  b.store.tabLedger = { 50: { at: Date.now() - MIN }, 999: { at: Date.now() - MIN } };
  await b.fn("reapTabs")();
  assert.deepStrictEqual(Object.keys(b.store.tabLedger), ["50"]);
});

test("reaper: a tab the human is looking at is spared; a pinned tab never closes", async () => {
  const b = load([{ id: 60, active: true }, { id: 61, pinned: true }, { id: 62 }]);
  const old = Date.now() - 50 * MIN;
  b.store.tabLedger = { 60: { at: old }, 61: { at: old }, 62: { at: old } };
  await b.fn("reapTabs")();
  assert.deepStrictEqual(ids(b), [60, 61], "only the unwatched, unpinned one went");
  b.setFocused({ id: 2, focused: true }); // the human moved to another window: tab 60 is no longer watched
  await b.fn("reapTabs")();
  assert.deepStrictEqual(ids(b), [61]);
});

test("reaper: unrelated tabs (not in the ledger, not a work tab) are never touched", async () => {
  const b = load([{ id: 70 }, { id: 71 }, { id: 72 }]);
  b.store.tabLedger = { 70: { at: Date.now() - 60 * MIN } };
  await b.fn("reapTabs")();
  assert.deepStrictEqual(ids(b), [71, 72]);
});

test("browser start wipes the tab bookkeeping (ids restart with the browser)", async () => {
  const b = load([{ id: 80 }]);
  Object.assign(b.store, {
    nextTabId: 80,
    "nextTab:s": 80,
    "workAt:s": 1,
    "workAt:": 1,
    tabLedger: { 80: { at: 1 } },
    consent: { version: "automation-4" },
  });
  await b.fn("forgetTabState")();
  assert.deepStrictEqual(Object.keys(b.store), ["consent"]);
});

test("reaper: a failed-run tab's memory is freed after 3 minutes (discarded, not closed); a fresh one is left alone", async () => {
  const b = load([{ id: 90 }, { id: 91 }]);
  const now = Date.now();
  b.store.tabLedger = { 90: { at: now - 4 * MIN }, 91: { at: now - 1 * MIN } };
  await b.fn("reapTabs")();
  assert.deepStrictEqual(b.discarded, [90], "only the one that sat 4 minutes");
  assert.deepStrictEqual(ids(b), [90, 91], "nothing was closed: the human can still finish by hand");
  await b.fn("reapTabs")();
  assert.deepStrictEqual(b.discarded, [90], "an already-discarded tab is not discarded again");
});

test("reaper: an active or pinned failed-run tab is never discarded", async () => {
  const b = load([{ id: 92, active: true }, { id: 93, pinned: true }]);
  const now = Date.now();
  b.store.tabLedger = { 92: { at: now - 5 * MIN }, 93: { at: now - 5 * MIN } };
  b.setFocused({ id: 2, focused: true }); // the human is in another window; 92 is active only within its own window
  await b.fn("reapTabs")();
  assert.deepStrictEqual(b.discarded, [], "an active tab can't be discarded and a pinned one is the human's choice");
  assert.deepStrictEqual(ids(b), [92, 93]);
});

test("budget: Keystand never owns more than 4 tabs; opening a 5th closes the oldest idle one", async () => {
  const b = load([{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }, { id: 14 }]);
  const now = Date.now();
  Object.assign(b.store, { "nextTab:a": 10, "workAt:a": now - 9 * MIN }); // the oldest owned tab (a drive work tab)
  b.store.tabLedger = { 11: { at: now - 6 * MIN }, 12: { at: now - 5 * MIN }, 13: { at: now - 4 * MIN } };
  await b.fn("trackJobTab")(14); // a new get/mint run's tab: 5 owned now
  assert.deepStrictEqual(ids(b), [11, 12, 13, 14], "the oldest (work tab a) made room");
  assert.ok(!("nextTab:a" in b.store), "and its session bookkeeping went with it");
  assert.ok(Object.keys(b.store.tabLedger).includes("14"), "the new tab is tracked");
});

test("budget: the tab the human is looking at is skipped, the next-oldest goes instead; the new tab is never the one closed", async () => {
  const b = load([{ id: 10, active: true }, { id: 11 }, { id: 12 }, { id: 13 }, { id: 14 }]);
  const now = Date.now();
  b.store.tabLedger = {
    10: { at: now - 9 * MIN },
    11: { at: now - 6 * MIN },
    12: { at: now - 5 * MIN },
    13: { at: now - 4 * MIN },
  };
  await b.fn("trackJobTab")(14);
  assert.deepStrictEqual(
    ids(b),
    [10, 12, 13, 14],
    "10 is being watched (active in the focused window), so 11 made room",
  );
});

test("budget: under the cap nothing is closed", async () => {
  const b = load([{ id: 10 }, { id: 11 }, { id: 12 }]);
  b.store.tabLedger = { 10: { at: Date.now() - MIN }, 11: { at: Date.now() - MIN } };
  await b.fn("trackJobTab")(12);
  assert.deepStrictEqual(ids(b), [10, 11, 12]);
});
