// The REAL extension/background.js (ENGINE 6: handleNextJob, canaryV2, the approval card logic) run under Node
// against tests/mockdash.js pages (tests/minidom.js), as a paired extension of a keystand helper on a test
// port. Used by tests/deno/phase3_e2e_test.ts; no browser, no network beyond 127.0.0.1:<port>.
//
//   node tests/fake_extension.js <helper port> <variant file> [approve|deny|ignore]
//
// stdout lines: "PAIRCODE <6 digits>" (the test confirms it with the CLI token), "APPROVAL <kind>" when a card
// appears (answered like a click in the popup: approve / deny / ignore = let it time out), then "APPROVAL-TITLE
// <kind> <title>". The variant file holds "v1", "renamed" or "hostile" (tests/mockdash.js) and is re-read on every
// navigation (the test flips it to make the page "change").
// Requests to the live helper (8798) never leave this process: 8798 is rewritten to the test port.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mock = require("./mockdash.js");

const [port, variantFile, answer = "approve"] = process.argv.slice(2);
const store = { consent: { version: "automation-2" } }, session = {}; // the person agreed to automation on welcome.html
let listener = null;
const tab = { id: 7, windowId: 1, url: "about:blank", title: "", status: "complete" };
const variant = () => {
  try {
    return fs.readFileSync(variantFile, "utf8").trim() || "v1";
  } catch (_) {
    return "v1";
  }
};
const load = (url) => {
  tab.url = url;
  if (url.startsWith("https://app.mockdash.dev/")) {
    mock.install(variant(), url);
    tab.title = "API keys - Mockdash";
  } else {
    globalThis.document = {
      body: null,
      documentElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
      title: "",
    };
    tab.title = "";
  }
  globalThis.location = { href: url };
};

globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => ({ [k]: store[k] }),
      set: async (o) => {
        Object.assign(store, o);
        if (o.nextPair) console.log(`PAIRCODE ${o.nextPair.code}`);
      },
      remove: async (k) => {
        delete store[k];
      },
    },
    session: { get: async (k) => ({ [k]: session[k] }), set: async (o) => Object.assign(session, o) },
  },
  action: {
    setBadgeText: () => {},
    setBadgeBackgroundColor: () => {},
    getBadgeText: async () => "",
  },
  alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  debugger: {
    calls: [],
    onEvent: { addListener: () => {} },
    onDetach: { addListener: () => {} },
    attach(...a) {
      this.calls.push(["attach", ...a]);
      return Promise.resolve();
    },
    detach(...a) {
      this.calls.push(["detach", ...a]);
      return Promise.resolve();
    },
    sendCommand(...a) {
      this.calls.push(["sendCommand", ...a]);
      return Promise.resolve({});
    },
  }, // background.js registers CDP listeners at load
  runtime: {
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
    onMessage: {
      addListener: (fn) => {
        listener = fn;
      },
    },
    getManifest: () => ({ version: "0.2.0-test" }),
    id: "fakeextid",
  },
  identity: { getProfileUserInfo: async () => ({ email: "tester@example.com" }) },
  permissions: { contains: async () => false },
  tabs: {
    get: async () => ({ ...tab }),
    create: async (o) => {
      load(o.url || "about:blank");
      return { ...tab };
    },
    update: async (_id, o) => {
      if (o.url) load(o.url);
      return { ...tab };
    },
    query: async () => [{ ...tab }],
    reload: async () => {},
    remove: async () => {},
  },
  windows: { update: async () => ({}) },
  scripting: {
    executeScript: async (o) => {
      if (o.files) {
        for (const f of o.files) {
          vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), { filename: f });
        }
        return [{ result: undefined }];
      }
      try {
        return [{ result: await o.func(...(o.args || [])) }];
      } catch (e) {
        return [{ error: { message: String(e && e.message || e) } }];
      }
    },
  },
};

const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const u = String(url);
  if (u.startsWith("http://127.0.0.1:8798")) {
    // a real extension's requests carry its chrome-extension:// origin
    const headers = { ...((init && init.headers) || {}), Origin: "chrome-extension://fakeextid" };
    return realFetch(`http://127.0.0.1:${port}` + u.slice("http://127.0.0.1:8798".length), {
      ...(init || {}),
      headers,
    });
  }
  if (u.startsWith("https://api.mockdash.dev/")) { // the mock site's free check endpoint (Phase 4 e2e)
    const h = (init && init.headers) || {};
    // the minted key, or a key copied earlier (mk_ab12…); anything with "dead" in it is revoked
    const a = String(h.Authorization || "");
    const ok = (a === `Bearer ${mock.fakeKey()}` && !mock.shared.dead) ||
      (a.startsWith("Bearer mk_ab12") && !a.includes("dead") && !mock.shared.deadAb);
    return Promise.resolve(new Response(ok ? "{}" : '{"error":"unauthorized"}', { status: ok ? 200 : 401 }));
  }
  return Promise.reject(new Error("blocked in tests: " + u)); // never the web
};
globalThis.self = globalThis;
globalThis.importScripts = (...files) => {
  for (const f of files) {
    vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), { filename: f });
  }
};
load("about:blank");
vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), {
  filename: "background.js",
});

// the popup: answer every approval card the moment it appears (or never, for "ignore")
setInterval(() => {
  const pending = vm.runInThisContext("approvals");
  for (const [id, x] of pending) {
    if (x.seen) continue;
    x.seen = true;
    console.log(`APPROVAL ${x.card.kind}`);
    console.log(`APPROVAL-TITLE ${x.card.kind} ${x.card.title}`);
    if (answer === "ignore") continue;
    listener({ type: "approval-answer", id, approved: answer === "approve" }, { id: "fakeextid" }, () => {});
  }
}, 100);
// the "poll" alarm
setInterval(() => vm.runInThisContext("pollNextLoop")(), 1000);
