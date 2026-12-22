// The recipe engine against recorded pages (tests/recordings, tests/minidom.js): no browser,
// no network, no real keys. `node --test tests/`.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("../extension/engine.js");
const net = require("../extension/net-hook.js");
const mini = require("./minidom.js");

const tick = () => new Promise((r) => setTimeout(r, 0));

// Placeholders -> obviously fake keys (files never hold a key-shaped string).
const expand = (s) => s
  .replace(/@@FAKEKEY\(([^,]*),(\d+)\)@@/g, (_, p, n) => p + "fake0".repeat(60).slice(0, Number(n) - p.length))
  .replace(/@@FAKEHEX\((\d+)\)@@/g, (_, n) => "feedface0".repeat(20).slice(0, Number(n)));
const loadRecording = (name) => JSON.parse(expand(fs.readFileSync(path.join(__dirname, "recordings", `${name}.json`), "utf8")));

function fakeResponse(r) {
  return { ok: r.status < 400, status: r.status, headers: { get: (h) => (h === "content-type" ? r.contentType : null) },
    clone() { return { text: async () => r.body }; }, text: async () => r.body };
}

// Build the recorded page: page buttons run recorded actions; responses come back through the
// page's fetch, which net-hook.js has wrapped (as it would be at document_start).
function openPage(rec) {
  const win = { location: { href: rec.url } };
  win.fetch = async (url) => fakeResponse(rec.responses.find((r) => r.url === url) || { status: 404, body: "" });
  net.install(win);
  const counts = {};
  let doc;
  const bind = (tree) => {
    if (!Array.isArray(tree)) return tree;
    return tree.map((x, i) => {
      if (i === 1 && x && typeof x === "object" && !Array.isArray(x)) {
        const attrs = { ...x };
        if (typeof attrs["on:click"] === "string") {
          const name = attrs["on:click"], a = rec.actions[name];
          attrs["on:click"] = () => {
            counts[name] = (counts[name] || 0) + 1;
            if (a.failTimes && counts[name] <= a.failTimes) return; // handler not attached yet
            if (a.hide) doc.querySelector(a.hide).setAttribute("hidden", "");
            if (a.show) doc.querySelector(a.show).removeAttribute("hidden");
            if (a.insert) doc.querySelector(a.insert[0]).append(mini.build(bind(a.insert[1])));
            if (a.setText) doc.querySelector(a.setText[0]).textContent = a.setText[1];
            if (a.respond != null) { const r = rec.responses[a.respond]; win.fetch(r.url, { method: r.method }); }
          };
        }
        return attrs;
      }
      return bind(x);
    });
  };
  doc = mini.install(bind(rec.dom), { url: rec.url });
  globalThis.__ksNetTake = win.__ksNetTake;
  globalThis.__ksNetCount = win.__ksNetCount;
  return { win, doc, counts };
}

// The same order of work as runRecipe in background.js, minus tabs and timers.
async function replay(rec, page, label = "keyrack-test") {
  const steps = rec.recipe.steps;
  const mintAt = steps.findIndex((s) => s.mints);
  const read = steps.find((s) => s.action === "readKey") || {};
  const fromResponse = read.from === "response";
  const nonce = "nonce" + Math.random().toString(16).slice(2).padEnd(16, "0");
  const clicks = {};
  let found = null;
  for (let i = 0; i < steps.length; i++) {
    let step = steps[i];
    if (step.value) step = { ...step, value: step.value.replace("{label}", label) };
    if (found && step.action !== "click") continue;
    if (step.action === "readKey") {
      for (let t = 0; t < 20 && !found; t++) {
        found = engine.readKey({ ...step, from: fromResponse ? "response" : "dom", nonce });
        if (!found) await tick();
      }
      if (!found) return { error: "no-key", clicks };
      continue;
    }
    if (i === mintAt) engine.markPreMint({ prefix: read.prefix || "" }); // as runRecipe: the "before" picture
    if (i === mintAt && fromResponse) assert.ok(page.win.__ksNetArm(nonce, read.urlPrefix, read.prefix || "", 60000));
    if (step.action === "click" && step.expect) {
      const out = await engine.clickUntil({
        click: async () => { const r = engine.doStep(step); return r.ok ? r : null; },
        present: async () => engine.hasSelector(step.expect),
        fingerprint: async () => engine.pageFingerprint(),
        sleep: tick, mints: i === mintAt,
      });
      clicks[i] = out.clicks;
      if (!out.ok) return { error: out.clicks ? "expect-missing" : "step-failed", step: i, clicks };
    } else {
      const r = engine.doStep(step);
      if (!r.ok) return { error: "step-failed", step: i, why: r.why, clicks };
      if (step.action === "click") clicks[i] = 1;
    }
    await tick();
  }
  return { key: found, clicks };
}

for (const name of ["openrouter-response", "zai-dotted", "label-list", "expect-mint-changed"]) {
  test(`recording: ${name}`, async () => {
    const rec = loadRecording(name);
    const page = openPage(rec);
    const out = await replay(rec, page);
    if (rec.expect.error) assert.strictEqual(out.error, rec.expect.error);
    else assert.strictEqual(out.key, rec.expect.key, JSON.stringify(out));
    for (const [i, n] of Object.entries(rec.expect.clicks || {})) assert.strictEqual(out.clicks[i], n, `clicks at step ${i}`);
    for (const [sel, v] of Object.entries(rec.expect.selected || {})) assert.strictEqual(page.doc.querySelector(sel).value, v);
    for (const [sel, v] of Object.entries(rec.expect.text || {})) assert.strictEqual(page.doc.querySelector(sel).textContent, v);
  });
}

test("openrouter: the masked screen alone gives no key (why from:response exists)", async () => {
  const rec = loadRecording("openrouter-response");
  rec.recipe.steps[3] = { action: "readKey", prefix: "sk-or-v1-" };
  const out = await replay(rec, openPage(rec));
  assert.strictEqual(out.error, "no-key");
});

test("expect: a mint click that changed nothing at all is clicked again", async () => {
  const rec = loadRecording("expect-mint-changed");
  rec.actions.create = { failTimes: 1, insert: ["body", ["div", { id: "never" }, "dialog"]] };
  const out = await replay(rec, openPage(rec));
  assert.strictEqual(out.error, "no-key"); // the recording has no key; what matters is the click count
  assert.strictEqual(out.clicks[0], 2);
});

test("clickUntil: retry rules", async () => {
  const noSleep = async () => {};
  let shown = false, n = 0;
  let r = await engine.clickUntil({ click: async () => { n++; if (n === 3) shown = true; return { ok: true }; }, present: async () => shown, fingerprint: async () => null, sleep: noSleep });
  assert.deepStrictEqual([r.ok, r.clicks], [true, 3]);
  // mint: net activity after the click -> never click twice
  let net = 0;
  r = await engine.clickUntil({ click: async () => { net++; return { ok: true }; }, present: async () => false, fingerprint: async () => ({ url: "u", nodes: 1, text: 1, dialogs: 0, net }), sleep: noSleep, mints: true });
  assert.deepStrictEqual([r.ok, r.clicks, r.reason], [false, 1, "changed"]);
  // mint: no request counter available -> one click only
  n = 0;
  r = await engine.clickUntil({ click: async () => { n++; return { ok: true }; }, present: async () => false, fingerprint: async () => ({ url: "u", nodes: 1, text: 1, dialogs: 0, net: -1 }), sleep: noSleep, mints: true });
  assert.deepStrictEqual([r.ok, n], [false, 1]);
  // non-mint: gives up after the bounded tries
  n = 0;
  r = await engine.clickUntil({ click: async () => { n++; return { ok: true }; }, present: async () => false, fingerprint: async () => null, sleep: noSleep });
  assert.deepStrictEqual([r.ok, r.reason, n], [false, "never-appeared", 4]);
  // button not there at all
  r = await engine.clickUntil({ click: async () => null, present: async () => false, fingerprint: async () => null, sleep: noSleep });
  assert.deepStrictEqual([r.ok, r.clicks, r.reason], [false, 0, "not-found"]);
});

test("net-hook: armed only by nonce, URL prefix and time; keeps only the longest match", async () => {
  const body = JSON.stringify({ preview: "sk-or-v1-fake0", key: "sk-or-v1-" + "fake0".repeat(12), other: "sk-or-v1-" + "fake0".repeat(4) });
  const win = { location: { href: "https://openrouter.ai/keys" }, fetch: async () => fakeResponse({ status: 200, body }) };
  net.install(win);
  const N = "a".repeat(32);
  await win.fetch("https://openrouter.ai/api/frontend/v1/keys"); await tick(); await tick();
  assert.strictEqual(win.__ksNetTake(N), null, "unarmed: nothing kept");
  assert.ok(!win.__ksNetArm("short", "https://openrouter.ai/api/", "sk-or-v1-"), "nonce too short");
  assert.ok(!win.__ksNetArm(N, "http://openrouter.ai/api/", "sk-or-v1-"), "https only");
  assert.ok(win.__ksNetArm(N, "https://openrouter.ai/api/frontend/", "sk-or-v1-", 60000));
  await win.fetch("https://openrouter.ai/other/v1/keys"); await tick(); await tick();
  assert.strictEqual(win.__ksNetTake(N), null, "off-prefix URL ignored");
  await win.fetch("/api/frontend/v1/keys", { method: "POST" }); await tick(); await tick();
  assert.strictEqual(win.__ksNetTake("b".repeat(32)), null, "wrong nonce");
  assert.strictEqual(win.__ksNetTake(N), "sk-or-v1-" + "fake0".repeat(12));
  assert.strictEqual(win.__ksNetTake(N), null, "taken once, then disarmed");
  assert.ok(win.__ksNetCount() >= 3);
  assert.throws(() => { "use strict"; Object.defineProperty(win, "__ksNetTake", { value: () => "x" }); }, "entry points can't be replaced");
  // expired arming
  assert.ok(win.__ksNetArm(N, "https://openrouter.ai/api/", "sk-or-v1-", 1));
  await new Promise((r) => setTimeout(r, 5));
  await win.fetch("https://openrouter.ai/api/x"); await tick(); await tick();
  assert.strictEqual(win.__ksNetTake(N), null, "expired");
});

test("net-hook: XMLHttpRequest responses are read too", async () => {
  class FakeXHR {
    constructor() { this.l = []; this.responseType = ""; }
    open() {}
    send() { setTimeout(() => { this.responseText = '{"token":"ex-' + "fake0".repeat(8) + '"}'; this.l.forEach((f) => f()); }, 0); }
    addEventListener(t, f) { if (t === "load") this.l.push(f); }
  }
  const win = { location: { href: "https://console.example.com/" }, XMLHttpRequest: FakeXHR };
  net.install(win);
  const N = "c".repeat(32);
  win.__ksNetArm(N, "https://console.example.com/api/", "ex-", 60000);
  const x = new win.XMLHttpRequest();
  x.open("POST", "/api/keys");
  x.send("{}");
  await tick(); await tick();
  assert.strictEqual(win.__ksNetTake(N), "ex-" + "fake0".repeat(8));
});

test("longestKey: prefix needs a real body; no prefix uses the key pattern (dotted keys whole)", () => {
  assert.strictEqual(net.longestKey("sk-or-v1-abc and sk-or-v1-short", "sk-or-v1-"), null);
  const dotted = "feedface0".repeat(4).slice(0, 32) + "." + "fake0".repeat(5);
  assert.strictEqual(net.longestKey(`{"id":"${dotted.slice(0, 32)}","apiKey":"${dotted}"}`, ""), dotted);
});

test("key pattern: dotted keys whole; sentence dots, masks and hostnames don't join", () => {
  const re = engine.keyRegExp();
  const dotted = "feedface0".repeat(4).slice(0, 32) + "." + "fake0".repeat(5);
  assert.deepStrictEqual(`key: ${dotted}.`.match(re), [dotted]);
  assert.strictEqual("feed...face".match(re), null);
  assert.strictEqual("see generativelanguage.googleapis.com for v1 docs".match(re), null);
  const plain = "abc" + "fake0".repeat(6);
  assert.deepStrictEqual(`${plain}. Next sentence`.match(re), [plain]);
});

test("manual paste: validateKey", () => {
  const good = "sk-or-v1-" + "fake0".repeat(12);
  assert.deepStrictEqual(engine.validateKey(`  ${good}\n`, "sk-or-v1-"), { ok: true, key: good });
  assert.match(engine.validateKey(good, "ex-").why, /start with ex-/);
  assert.strictEqual(engine.validateKey("not a key", "").ok, false);
  assert.strictEqual(engine.validateKey("", "").why, "empty");
  assert.strictEqual(engine.validateKey("short1", "").ok, false);
  assert.strictEqual(engine.validateKey(good + " " + good, "").ok, false);
  const dotted = "feedface0".repeat(4).slice(0, 32) + "." + "fake0".repeat(5);
  assert.strictEqual(engine.validateKey(dotted, "").ok, true);
  for (const r of [engine.validateKey(good, "ex-"), engine.validateKey("x y", "")]) assert.ok(!JSON.stringify(r).includes("fake0"), "reasons never echo the value");
});

test("doStep: fill {date+N}, pick by index, dialog first, labels with regex", () => {
  mini.install(["body",
    ["input", { id: "exp" }],
    ["button", "Create key"],
    ["div", { role: "dialog" }, ["button", "Create key"], ["button", { id: "two" }, "Option"], ["button", { id: "three" }, "Option"]],
  ]);
  assert.ok(engine.doStep({ action: "fill", selector: "#exp", value: "{date+90}" }).ok);
  const want = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  assert.strictEqual(document.querySelector("#exp").value, want);
  let clicked = null;
  for (const b of document.querySelectorAll("button")) b.addEventListener("click", function () { clicked = this; });
  assert.ok(engine.doStep({ action: "click", text: "Option", pick: 1 }).ok);
  assert.strictEqual(clicked.id, "three");
  assert.ok(engine.doStep({ action: "click", textRe: "create (?:api )?key" }).ok);
  assert.ok(clicked.parentElement.getAttribute("role") === "dialog", "the dialog's button wins");
  assert.strictEqual(engine.doStep({ action: "click", textRe: "(" }).why, "bad textRe");
});

test("drive readkey after click --mint: compares with the page before the mint, not the latest drive step", () => {
  // Doppler (legacy drive): the mint click shows the key; the next drive click ("Done") re-baselines the page, so a
  // plain readKey saw the new key as "already there". The mint baseline fixes it without taking older keys.
  const OLD = "dpt_" + "old0".repeat(8), NEW = "dpt_" + "new1".repeat(8);
  mini.install(["body",
    ["code", { id: "old" }, OLD], // a key-like string already on the page before the mint: never the new key
    ["button", { id: "mint" }, "Generate"],
    ["button", { id: "done" }, "Done"],
    ["div", { id: "out" }],
  ]);
  document.querySelector("#mint").addEventListener("click", () => {
    document.querySelector("#out").append(mini.build(["div", { role: "dialog" }, ["code", NEW]]));
  });
  const base = engine.markPreMint({ prefix: "dpt_" }); // background.js: right before the --mint click
  assert.ok(base.includes(OLD) && !base.includes(NEW));
  assert.ok(engine.doStep({ action: "click", selector: "#mint" }).ok);
  assert.ok(engine.doStep({ action: "click", selector: "#done" }).ok); // re-baselines: NEW is now "seen"
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "dpt_" }), null, "the bug: plain readKey misses it");
  const step = { action: "readKey", prefix: "dpt_", baseline: base, pageBaseline: false };
  assert.strictEqual(engine.readKey(step), NEW);
  // still only a key that appeared after the mint: with nothing new, the old key is never taken
  mini.install(["body", ["code", OLD], ["button", { id: "mint" }, "Generate"]]);
  const base2 = engine.markPreMint({ prefix: "dpt_" });
  engine.doStep({ action: "click", selector: "#mint" });
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "dpt_", baseline: base2, pageBaseline: false }), null);
});

test("readKey.existing (engine 10): a site's one key, already on the page, read from the one named element only", () => {
  // Twelve Data: the Secret key row's input holds the account's one key before the Reveal ("mint") click, so the
  // before-mint baseline hides it from a plain readKey. existing reads only that element (or a captured prompt).
  const KEY = "kslab" + "fake0".repeat(5) + "9", OTHER = "kslab" + "fake1".repeat(5) + "9";
  const page = (extra = []) => mini.install(["body",
    ["table", ["tbody", ["tr", ["td", "Secret key"], ["td", ["input", { type: "text", value: KEY }], ["button", { id: "rv" }, "Reveal"]]]]],
    ["code", OTHER], ...extra]);
  page();
  const base = engine.markPreMint({ prefix: "" });
  assert.ok(base.includes(KEY), "the key is in the before-mint picture");
  assert.ok(engine.doStep({ action: "click", selector: "#rv" }).ok);
  const sel = "tbody tr input[type='text']";
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: sel, baseline: base }), null, "without existing: hidden by the baseline");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: sel, baseline: base, existing: true }), KEY);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: sel, baseline: base, existing: true, regex: "kslab[a-z0-9]{26}" }), KEY);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: sel, baseline: base, existing: true, keyRegex: "sk_[a-z0-9]{26}" }), null, "must fit the format");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "zz_", selector: sel, baseline: base, existing: true }), null, "must carry the prefix");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: null, baseline: base, existing: true }), null, "never the page at large");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: "code", baseline: base, existing: true }), OTHER, "only the named element");
  // two matching elements, or two different keys in the one element: nothing
  page([["table", ["tbody", ["tr", ["td", ["input", { type: "text", value: OTHER }]]]]]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: sel, existing: true }), null, "two elements match");
  mini.install(["body", ["div", { id: "k", "data-a": KEY, "data-b": OTHER }]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: "#k", existing: true }), null, "two candidates");
});

test("readKey short keys (engine 11): a strict keyRegex lets a whole 20-character token through, nothing else", () => {
  // MapTiler: the account's one key, 20 base62 characters, in plain text in the keys table's one row link. Under the
  // generic 24+ shape: only background's shortKeyMin (KRI.shortKeyRegexMin of the job's keyRegex) lets it be scanned.
  const KEY = "fAke0".repeat(4), OTHER = "fAke1".repeat(4), RX = "(?:[A-Za-z0-9]{20})";
  const LONG = "fAke2".repeat(8); // a 40-character token: never two 20-character windows of it
  const page = (cells) => mini.install(["body", ["table", ["tbody", ["tr", ...cells]]], ["p", "API keys"]]);
  const rk = (o) => engine.readKey({ action: "readKey", prefix: null, selector: "td a", existing: true, ...o });
  page([["td", ["a", { href: "/account/keys/x/" }, KEY]], ["td", "Default key"]]);
  const base = engine.markPreMint({ prefix: "" });
  assert.strictEqual(rk({ baseline: base }), null, "no regex: under the generic shape, nothing");
  // (a keyRegex without shortKeyMin scans as before; background's KRI.keyProblem then refuses the short candidate
  // unless the regex is strict: tests/deno/short_key_test.ts)
  assert.strictEqual(rk({ baseline: base, keyRegex: RX, shortKeyMin: 20 }), KEY, "strict regex + shortKeyMin: the one key");
  assert.strictEqual(rk({ baseline: base, keyRegex: "(?:[a-z]{20})", shortKeyMin: 20 }), null, "must fit the regex");
  // a second fitting token in the one element: nothing (exactly one key-shaped candidate)
  page([["td", ["a", KEY, " ", OTHER]]]);
  assert.strictEqual(rk({ keyRegex: RX, shortKeyMin: 20 }), null, "two candidates");
  // windows of a longer token, or a key glued to other key characters, are not tokens
  page([["td", ["a", LONG]]]);
  assert.strictEqual(rk({ keyRegex: RX, shortKeyMin: 20 }), null, "a 40-character token holds no 20-character key");
  page([["td", ["a", "x-" + KEY]]]);
  assert.strictEqual(rk({ keyRegex: RX, shortKeyMin: 20 }), null, "glued to a token prefix");
  page([["td", ["a", `Your key: ${KEY}.`]]]);
  assert.strictEqual(rk({ keyRegex: RX, shortKeyMin: 20 }), KEY, "a sentence's full stop ends the token");
  // two elements match the selector: nothing
  page([["td", ["a", KEY]], ["td", ["a", OTHER]]]);
  assert.strictEqual(rk({ keyRegex: RX, shortKeyMin: 20 }), null, "two elements match");
  // a plain readKey (not existing) still needs the key to be new: the baseline hides the one already there
  // (markPreMint scans the strict regex too, so the before-mint picture holds the short key)
  page([["td", ["a", KEY]]]);
  assert.ok(!engine.markPreMint({ prefix: "" }).includes(KEY), "the generic picture misses a 20-character key");
  const b2 = engine.markPreMint({ prefix: "", keyRegex: RX, shortKeyMin: 20 });
  assert.ok(b2.includes(KEY), "the picture with the strict regex has it");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: "td a", baseline: b2, pageBaseline: false, keyRegex: RX, shortKeyMin: 20 }), null);
  // a new short key in a new row after the mint is read (it was not in the picture)
  page([["td", ["a", KEY]], ["td", ["a", { id: "new" }, OTHER]]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, selector: "#new", baseline: b2, pageBaseline: false, keyRegex: RX, shortKeyMin: 20 }), OTHER);
  // paste box: validateKey takes a short key only when the caller vouched for it (KRI.shortKeyFits)
  assert.strictEqual(engine.validateKey(KEY, "").ok, false);
  assert.deepStrictEqual(engine.validateKey(KEY, "", true), { ok: true, key: KEY });
  assert.strictEqual(engine.validateKey(KEY + " " + KEY, "", true).ok, false);
});

test("readKey: a captured prompt (click.capturePrompt) is read like the clipboard: after the mint unless existing", () => {
  const KEY = "kslab" + "fake0".repeat(5) + "9";
  mini.install(["body", ["input", { type: "text", value: KEY }], ["button", { id: "copy" }, "Copy"]]);
  const base = engine.markPreMint({ prefix: "" });
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, baseline: base, prompted: [KEY] }), null, "already on the page before the mint: not a new key");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, baseline: base, prompted: [KEY], existing: true }), KEY, "existing: the site's one key");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, baseline: base, prompted: ["Copy to clipboard"], existing: true }), null, "a prompt with no key-shaped text");
  mini.install(["body", ["button", "Copy"]]);
  const b2 = engine.markPreMint({ prefix: "" });
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: null, baseline: b2, prompted: [KEY] }), KEY, "a new key in the prompt is read");
});

test("doStep: a not-found refusal masks key-like text in its seen list (no raw keys to the agent)", () => {
  const kid = "p-" + "ab12".repeat(7); // key-shaped: 30 chars, letters and digits
  mini.install(["body", ["button", "project id: " + kid], ["button", "Save"]]);
  const r = engine.doStep({ action: "click", text: "Nope" });
  assert.strictEqual(r.why, "not found");
  assert.ok(r.seen.length >= 1, JSON.stringify(r));
  for (const s of r.seen) assert.ok(!s.includes(kid), "raw key-like text in seen: " + s);
  assert.ok(r.seen.some((s) => s.includes("[KEY-LIKE p-… 30 chars]")), JSON.stringify(r.seen));
});

test("findLink: one matching link by text returns its href; ambiguous, absent, or non-http refuses", () => {
  // minidom has an opaque document base, so relative hrefs don't resolve here; the real DOM property does.
  mini.install(["body",
    ["a", { href: "https://mail.example/redirect?to=console" }, "Sign in"],
    ["a", { href: "https://example.com/other" }, "Help"],
    ["button", "Sign in (button is not a link)"]]);
  const one = engine.findLink({ text: "Sign in" });
  assert.ok(one.ok, JSON.stringify(one));
  assert.strictEqual(one.href, "https://mail.example/redirect?to=console");
  mini.install(["body", ["a", { href: "https://a.example/" }, "Sign in"], ["a", { href: "https://b.example/" }, "sign in"]]);
  const amb = engine.findLink({ text: "Sign in" });
  assert.strictEqual(amb.ok, false);
  assert.ok(/2 links match/.test(amb.why), amb.why);
  mini.install(["body", ["a", { href: "https://a.example/" }, "Sign in"]]);
  assert.strictEqual(engine.findLink({ text: "Nope" }).why, "not found");
  assert.strictEqual(engine.findLink({ text: "" }).why, "no text given");
  mini.install(["body", ["a", { href: "javascript:void(0)" }, "Sign in"]]);
  assert.strictEqual(engine.findLink({ text: "Sign in" }).why, "link is not an http(s) URL");
});

test("listKeyRows: row button by any of several labels", async () => {
  mini.install(["body", ["table", ["tbody",
    ["tr", { "data-row-key": "rowfake01" }, ["td", "agent-one"], ["td", "ex-ab...cdef"], ["td", ["button", { "aria-label": "Remove key" }, ""]]],
    ["tr", { "data-row-key": "rowfake02" }, ["td", "agent-two"], ["td", "ex-gh...ijkl"], ["td", ["button", "Edit"]]]]]]);
  let hit = null;
  document.querySelector("[data-row-key=rowfake01] button").addEventListener("click", () => { hit = "one"; });
  const rows = await engine.listKeyRows();
  assert.strictEqual(rows.length, 2);
  const r = await engine.listKeyRows({ click: { siteKeyId: "rowfake01", text: ["Revoke", "Remove key"] } });
  assert.ok(r.clicked, JSON.stringify(r));
  assert.strictEqual(hit, "one");
  assert.strictEqual((await engine.listKeyRows({ click: { siteKeyId: "rowfake02", text: ["Revoke", "Remove key"] } })).clicked, false);
});

test("listKeyRows: one key shown as a card (no table row) stays below the page's navigation (AgentMail)", async () => {
  // One masked key in a plain card: with no tr / role=row / li to stop at, the climb took the whole page (sidebar, org
  // switcher and all), so the row held two matching "Delete" style buttons and the revoke was refused.
  mini.install(["body", ["div", { "data-agent-id": "layout" },
    ["aside", ["nav", ["a", { href: "/inboxes" }, "Inboxes"], ["button", { "aria-label": "Sign out" }, "Sign out"]]],
    ["main", ["div", { "data-agent-id": "list" },
      ["div", { "data-agent-id": "card-one" }, ["span", "keystand-test-key"], ["span", "am_us_abcd\u2022\u2022\u2022"],
        ["button", { "aria-label": "Delete key: keystand-test-key" }, ""]]]]]]);
  const rows = await engine.listKeyRows();
  assert.strictEqual(rows.length, 1);
  assert.ok(!rows[0].buttons.includes("Sign out"), `the row swallowed the sidebar: ${JSON.stringify(rows[0].buttons)}`);
  assert.deepStrictEqual(rows[0].buttons, ["Delete key: keystand-test-key"]);
});

test("listKeyRows: a zero-size copy of the row's button is not a second match; two drawn ones still refuse", async () => {
  const page = (secondAttrs) => mini.install(["body", ["table", ["tbody", ["tr", { "data-row-key": "rowfake03" },
    ["td", "agent-three"], ["td", "ex-mn...opqr"],
    ["td", ["button", { "aria-label": "Delete key", id: "shown" }, ""], ["button", { "aria-label": "Delete key", id: "other", ...secondAttrs }, ""]]]]]]);
  page({});
  const other = document.querySelector("#other");
  Object.defineProperty(other, "offsetWidth", { value: 0 });
  Object.defineProperty(other, "offsetHeight", { value: 0 });
  other.getClientRects = () => [];
  let hit = [];
  for (const id of ["shown", "other"]) document.querySelector(`#${id}`).addEventListener("click", () => { hit.push(id); });
  const r = await engine.listKeyRows({ click: { siteKeyId: "rowfake03", text: ["Delete key"] } });
  assert.ok(r.clicked, JSON.stringify(r));
  assert.ok(!hit.includes("other"), "the zero-size copy is never pressed");
  page({});
  const both = await engine.listKeyRows({ click: { siteKeyId: "rowfake03", text: ["Delete key"] } });
  assert.strictEqual(both.clicked, false);
  assert.match(both.reason, /2 matching buttons/);
});

test("listKeyRows: one key on the page stays inside its table row (ElevenLabs)", async () => {
  // One masked key, plus a search box whose "everything..." also looks like a mask: the climb used to
  // stop just below their common ancestor and take the page's nav link ids as the "site key id".
  mini.install(["body", ["div", { "data-agent-id": "page-root" },
    ["div", ["a", { "data-agent-id": "search-trigger-_r_8e_" }, "Search everything..."]],
    ["div", ["a", { "data-agent-id": "mcp-and-api-api-pricing-link" }, "API Pricing"],
      ["table", ["tbody", ["tr", { "data-agent-id": "row-_r_9a_", "data-agent-tooltip": "Disable" }, ["td", "keyrack-test"], ["td", "••••••123a"],
        ["td", ["button", { "aria-label": "Open menu" }, ""]]]]]]]]);
  const rows = await engine.listKeyRows();
  const ours = rows.find((r) => r.display === "••••••123a");
  assert.ok(ours, JSON.stringify(rows));
  assert.ok(!ours.text.includes("API Pricing"), ours.text);
  // React useId values (_r_9a_, :r1:) are per-render and tooltips are UI text: never a row identity.
  assert.deepStrictEqual(ours.ids, []);
  // "everything..." is a search placeholder, not a masked key.
  assert.deepStrictEqual(rows.map((r) => r.display), ["\u2022\u2022\u2022\u2022\u2022\u2022123a"]);
});

test("listKeyRows: a masked-key column hidden by a narrow window is still the row's display (Groq)", async () => {
  // `hidden lg:table-cell`: below 1024px the Secret Key cell is not drawn, so the row showed only its name and the
  // revoke had no identity to pin. The hidden cell's one mask is the same display a wide window shows.
  mini.install(["body", ["table", ["tbody",
    ["tr", ["td", "keystand-groq-test"], ["td", { hidden: "" }, "gsk_...wxyz"], ["td", ["button", { "aria-label": "Revoke" }, ""]]],
    ["tr", ["td", "other-key"], ["td", { hidden: "" }, "gsk_...abcd"], ["td", { hidden: "" }, "gsk_...efgh"], ["td", ["button", { "aria-label": "Revoke" }, ""]]]]]]);
  const rows = await engine.listKeyRows();
  assert.deepStrictEqual(rows.map((r) => r.display), ["gsk_...wxyz", null]); // two hidden masks: never a guess
});

test("listKeyRows: a Radix row menu trigger gets pointer events, not just click() (ElevenLabs)", async () => {
  mini.install(["body", ["table", ["tbody", ["tr", ["td", "keyrack-test"], ["td", "\u2022\u2022\u2022\u2022\u2022\u2022123a"],
    ["td", ["button", { "aria-label": "Open menu", "aria-haspopup": "menu", "aria-expanded": "false" }, ""]]]]]]);
  const b = document.querySelector("button");
  const got = [];
  b.addEventListener("pointerdown", () => { got.push("pointerdown"); b.setAttribute("aria-expanded", "true"); });
  b.addEventListener("click", () => got.push("click"));
  // the mask alone never makes a clear match (2026-12-20): unconfirmed it asks; this test is about the press, so --sure
  const ask = await engine.listKeyRows({ click: { display: "\u2022\u2022\u2022\u2022\u2022\u2022123a", text: "Open menu" } });
  assert.ok(!ask.clicked && ask.ask && ask.found.clear === false, JSON.stringify(ask));
  assert.deepStrictEqual(got, []);
  const r = await engine.listKeyRows({ click: { display: "\u2022\u2022\u2022\u2022\u2022\u2022123a", text: "Open menu", sure: true } });
  assert.ok(r.clicked, JSON.stringify(r));
  assert.deepStrictEqual(got, ["pointerdown"]); // opened by pointerdown; no extra click() to toggle it shut
});

test("listKeyRows: 'Key ending in W12x' after bullets is a masked display (Tavily)", async () => {
  const row = (n, tail) => ["tr", { "data-key-name": n }, ["td", n], ["td", "0 / 1,000"],
    ["td", ["div", ["span", "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"], ["div", ["span", "Key ending in"], ["span", tail]]]],
    ["td", ["button", { "aria-label": `Actions for ${n}` }, ""]]];
  mini.install(["body", ["p", "Checking status\u2026"], ["table", ["tbody", row("agent-one", "W12x"), row("agent-two", "WxyZ")]]]);
  const rows = await engine.listKeyRows();
  assert.deepStrictEqual(rows.map((r) => r.display), ["\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022W12x", "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022WxyZ"]);
  assert.ok(rows[0].text.startsWith("agent-one"), rows[0].text);
});

// z.ai-style rows: the only row ID is key-like (masked), the delete control is an icon with no label.
const zaiTable = () => ["body", ["table", ["tbody",
  ["tr", { "data-row-key": "feedface0feedface0feedface0feed1" }, ["td", "agent-one"], ["td", "ab12...cDeF"],
    ["td", ["div", { class: "flex" }, ["div", { class: "cursor-pointer edit-x" }, ["svg"]]], ["div", { class: "cursor-pointer" }, ["svg"]]]],
  ["tr", { "data-row-key": "feedface0feedface0feedface0feed2" }, ["td", "agent-two"], ["td", "gh34...iJkL"],
    ["td", ["div", { class: "cursor-pointer" }, ["svg"]]]]]]];

test("listKeyRows: icon-only row button by selector, row by masked display", async () => {
  mini.install(zaiTable());
  const hits = [];
  document.querySelectorAll("tr").forEach((tr, i) => tr.querySelectorAll("td:last-child .cursor-pointer").forEach((d) =>
    d.addEventListener("click", () => hits.push(i))));
  const rows = await engine.listKeyRows();
  assert.deepStrictEqual(rows.map((r) => r.display), ["ab12...cDeF", "gh34...iJkL"]);
  assert.ok(rows.every((r) => r.ids.every((i) => i.includes("[KEY-LIKE"))), "the key-like row id is masked");
  // Row 2 by the mask alone: below the bar since 2026-12-20 (security review finding 4), so it asks...
  const ask = await engine.listKeyRows({ click: { display: "gh34...iJkL", selector: "td:last-child .cursor-pointer" } });
  assert.ok(!ask.clicked && ask.ask, JSON.stringify(ask));
  // ...and with the yes, one match in the row -> clicked.
  const r = await engine.listKeyRows({ click: { display: "gh34...iJkL", selector: "td:last-child .cursor-pointer", sure: true } });
  assert.ok(r.clicked, JSON.stringify(r));
  assert.strictEqual(r.by, "display");
  assert.deepStrictEqual(hits, [1]);
  // (the rest check the press mechanics past the question: sure, as the yes would be)
  // Row 1 has two matches for this selector: refuse rather than guess.
  const two = await engine.listKeyRows({ click: { display: "ab12...cDeF", selector: "td:last-child .cursor-pointer", sure: true } });
  assert.strictEqual(two.clicked, false);
  assert.match(two.reason, /2 match rowButtonSelector/);
  // No match in the row, a bad selector, an unknown display, no identity at all: all refused.
  assert.match((await engine.listKeyRows({ click: { display: "gh34...iJkL", selector: "td:first-child .cursor-pointer", sure: true } })).reason, /0 matched/);
  assert.match((await engine.listKeyRows({ click: { display: "gh34...iJkL", selector: "td:last-child .cursor-pointer" , text: "Delete", sure: true } })).reason, /label/);
  assert.strictEqual((await engine.listKeyRows({ click: { display: "zz99...zzzz", selector: ".cursor-pointer" } })).reason, "0 rows match");
  assert.strictEqual((await engine.listKeyRows({ click: { selector: ".cursor-pointer" } })).reason, "no row identity");
  // Without a selector and without a label nothing is clicked.
  assert.strictEqual((await engine.listKeyRows({ click: { display: "gh34...iJkL", sure: true } })).reason, "no rowButton label");
  assert.deepStrictEqual(hits, [1]);
});

test("listKeyRows: rows without any masked key (tbody tr, role=row grid), picked by rowText", async () => {
  const grid = (wrap) => ["body", ["div", { role: "grid" },
    ["div", { role: "row" }, ["div", { role: "columnheader" }, "Name"], ["div", { role: "columnheader" }, "Usage"]],
    ...[["agent-one", "d3f"], ["agent-two", "a01"], ["agent-two", "b02"]].map(([n, s]) => wrap(
      ["div", { role: "row" }, ["div", { role: "gridcell" }, ["span", n], ["span", `(${s})`]], ["div", { role: "gridcell" }, "Never $0.000 $50"],
        ["div", { role: "gridcell" }, ["button", { "aria-label": "Row actions", id: `btn-${n}-${s}` }, ""]]]))]];
  for (const wrap of [(x) => x, (x) => ["div", { class: "wrapper" }, x]]) {
    mini.install(grid(wrap));
    let hit = null;
    document.querySelectorAll("button").forEach((b) => b.addEventListener("click", function () { hit = this.id; }));
    const rows = await engine.listKeyRows();
    assert.strictEqual(rows.length, 3, JSON.stringify(rows));
    assert.ok(rows.every((r) => r.display === null));
    assert.match(rows[0].text, /agent-one\s*\(d3f\)/);
    const r = await engine.listKeyRows({ click: { rowText: "agent-one(d3f)", text: "Row actions" } });
    assert.ok(r.clicked, JSON.stringify(r));
    assert.deepStrictEqual([r.by, r.rowText], ["rowText", "agent-one(d3f)"]);
    assert.strictEqual(hit, "btn-agent-one-d3f");
    // The name alone is ambiguous, and the name alone is never enough anyway.
    assert.strictEqual((await engine.listKeyRows({ click: { rowText: "agent-two", text: "Row actions" } })).reason, "2 rows match");
    assert.strictEqual((await engine.listKeyRows({ click: { rowText: "agent-two(zzz)", text: "Row actions" } })).reason, "0 rows match");
  }
  // A plain table without ids: header row (th) skipped.
  mini.install(["body", ["table", ["thead", ["tr", ["th", "Name"]]], ["tbody",
    ["tr", ["td", "agent-one (d3f)"], ["td", ["button", "Row actions"]]],
    ["tr", ["td", "agent-two (a01)"], ["td", ["button", "Row actions"]]]]]]);
  assert.strictEqual((await engine.listKeyRows()).length, 2);
  // 2026-12-18 (docs/revoke-simple.md): the simple finder reads this bare table row as a low-probability match (name text only,
  // no mask or id): it asks once, and the person's yes (sure) answers it.
  const ask = await engine.listKeyRows({ click: { rowText: "agent-two(a01)", text: "Row actions" } });
  assert.ok(!ask.clicked && ask.ask, JSON.stringify(ask));
  assert.ok((await engine.listKeyRows({ click: { rowText: "agent-two(a01)", text: "Row actions", sure: true } })).clicked);
});

test("listKeyRows: masked rows still win over the plain-row fallback", async () => {
  mini.install(["body", ["table", ["tbody",
    ["tr", ["td", "agent-one"], ["td", "ex-ab...cdef"]],
    ["tr", ["td", "a note row without a key"]]]]]);
  const rows = await engine.listKeyRows();
  assert.deepStrictEqual(rows.map((r) => r.display), ["ex-ab...cdef"]);
});

test("cfAccountLinks/cfAccountsFrom: account ids from dash.cloudflare.com's URL and account switcher, validated", () => {
  const A1 = "0123456789abcdef".repeat(2), A2 = "fedcba9876543210".repeat(2);
  mini.install(["body",
    ["a", { href: `/${A1}/home` }, "Main"],
    ["a", { href: `https://dash.cloudflare.com/${A2}` }, "me@example.com's Account"],
    ["a", { href: `/${A1.toUpperCase()}/home` }, "upper"],
    ["a", { href: `https://evil.example/${A2}/home` }, "other host"],
    ["a", { href: "/profile/api-tokens" }, "API Tokens"]]);
  globalThis.location = new URL(`https://dash.cloudflare.com/${A1}/workers/overview`);
  const raw = engine.cfAccountLinks();
  assert.strictEqual(raw.current, A1);
  assert.deepStrictEqual(engine.cfAccountsFrom(raw), [{ id: A1, name: "Main" }, { id: A2, name: "" }]);
  assert.deepStrictEqual(engine.cfAccountsFrom({ ...raw, host: "example.com" }), []);
  assert.deepStrictEqual(engine.cfAccountsFrom(null), []);
  assert.deepStrictEqual(engine.cfAccountsFrom({ host: "dash.cloudflare.com", current: "nothex", links: [{ id: A2 + "0" }] }), []);
});

test("describePage: a labelled Cloudflare account id on dash.cloudflare.com stays, keys don't", () => {
  const A1 = "0123456789abcdef".repeat(2), OTHER = "fedcba9876543210".repeat(2);
  const key = "sk-proj-" + "Ab1c".repeat(10);
  mini.install(["body", ["div", "Account ID"], ["div", A1], ["div", OTHER], ["div", "Account ID"], ["div", key]]);
  globalThis.location = new URL(`https://dash.cloudflare.com/${A1}/home`);
  let d = engine.describePage();
  assert.strictEqual(d.text.split(A1).length - 1, 1, d.text);
  assert.ok(!d.text.includes(OTHER) && !d.text.includes(key), d.text);
  mini.install(["body", ["div", "Account ID"], ["div", A1]]);
  globalThis.location = new URL("https://example.com/");
  d = engine.describePage();
  assert.ok(!d.text.includes(A1), d.text);
});

test("describePage: opts.maskRegex masks a token in the session site's own short key shape", () => {
  const FAKE = "fake0".repeat(4); // maptiler's shape (20 base62), under the generic 24
  mini.install(["body", ["div", ["a", { href: "/k" }, FAKE]], ["div", `Default key ${FAKE}`]]);
  globalThis.location = new URL("https://cloud.maptiler.com/account/keys/");
  assert.ok(engine.describePage().text.includes(FAKE), "no maskRegex: no generic 20-character rule");
  const d = engine.describePage({ maskRegex: "[A-Za-z0-9]{20}" });
  assert.ok(!JSON.stringify(d).includes(FAKE), JSON.stringify(d));
  assert.ok(d.text.includes("[KEY-LIKE … 20 chars]"), d.text);
  assert.ok(engine.describePage({ maskRegex: "([" }).text.includes(FAKE), "a broken regex is ignored");
});

test("openDialogs: counts visible modals and popconfirms, not consent banners", () => {
  mini.install(["body",
    ["div", { role: "dialog" }, "Delete this key?", ["button", "OK"]],
    ["div", { class: "ant-popconfirm" }, "Sure?"],
    ["div", { role: "dialog", hidden: "" }, "hidden"],
    ["div", { role: "dialog" }, "We use cookies", ["button", "Reject all"]]]);
  assert.strictEqual(engine.openDialogs(), 2);
});

test("drive click --selector (strictSelector): a selector miss fails, never falls back to the text (GoDaddy)", () => {
  mini.install(["body",
    ["a", { href: "/unrelated", id: "other" }, "Create"],
    ["button", { id: "real", class: "make-key" }, "Create key"],
  ]);
  let clicked = null;
  for (const el of document.querySelectorAll("a, button")) el.addEventListener("click", function () { clicked = this; });
  const miss = engine.doStep({ action: "click", text: "Create", selector: "#nope", strictSelector: true, attrs: true });
  assert.deepStrictEqual([miss.ok, miss.selectorMiss], [false, true]);
  assert.strictEqual(clicked, null, "nothing clicked");
  const wrongText = engine.doStep({ action: "click", text: "Delete", selector: ".make-key", strictSelector: true });
  assert.deepStrictEqual([wrongText.ok, wrongText.selectorMiss], [false, true]);
  assert.strictEqual(clicked, null);
  assert.ok(engine.doStep({ action: "click", text: "Create key", selector: ".make-key", strictSelector: true }).ok);
  assert.strictEqual(clicked.id, "real");
  // a recipe step (no strictSelector) keeps its documented text fallback
  clicked = null;
  assert.ok(engine.doStep({ action: "click", text: "Create key", selector: "#nope" }).ok);
  assert.strictEqual(clicked.id, "real");
});

// Click lab 2026-12-07 (tests/e2e): doStep candidate-search bugs found in a real browser.
const pressedBy = () => {
  const hits = [];
  const on = (root) => root.querySelectorAll("button, a, [role=menuitem]").forEach((b) => {
    b.addEventListener("click", () => hits.push(b.getAttribute("data-t")));
  });
  on(document);
  for (const h of document.querySelectorAll("*")) if (h.shadowRoot) on(h.shadowRoot);
  return hits;
};

test("doStep: a labelled button in a shadow root is ranked with the light DOM's, not only when nothing else matches", () => {
  mini.install(["body",
    ["nav", ["a", { href: "/keys", "data-t": "nav" }, "API keys"], ["button", { "data-t": "out" }, "Sign out"]],
    ["lab-create", { shadow: [["button", { "data-t": "shadow-create" }, "Create API key"]] }],
    ["button", { "data-t": "loose" }, "Create API key settings"]]); // a looser (substring) match in the light DOM
  const hits = pressedBy();
  const r = engine.doStep({ action: "click", text: ["Create API key", "Create key"] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["shadow-create"], "the exact label in the shadow root beats a looser light-DOM match");
  // Same rank in both: the light DOM's comes first (what a selector step matched before still matches).
  mini.install(["body", ["button", { "data-t": "light" }, "Create key"], ["x-b", { shadow: [["button", { "data-t": "shadow" }, "Create key"]] }]]);
  const hits2 = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: "Create key" }).ok);
  assert.deepStrictEqual(hits2, ["light"]);
  // A selector reaches into shadow roots although the light DOM has other inputs.
  mini.install(["body", ["input", { name: "q" }], ["x-f", { shadow: [["input", { name: "otp" }]] }]]);
  assert.ok(engine.doStep({ action: "fill", selector: "input[name=otp]", value: "123456" }).ok);
  assert.strictEqual(document.querySelector("x-f").shadowRoot.querySelector("input").value, "123456");
});

test("doStep: a docs link named exactly like the action loses to the real control; alone, it's still chosen", () => {
  for (const [where, href] of [["nav", "https://docs.example.com/guides/create-api-key"], ["inline", "/docs/api-keys#create"],
    ["other-site", "https://example.org/create"], ["help", "/help/create-api-key"]]) {
    mini.install(["body",
      ["nav", ["a", { href, "data-t": "docs-" + where }, "Create API key"]],
      ["main", ["button", { "data-t": "create" }, "+ Create API key"]]]); // the button is only a substring match
    const hits = pressedBy();
    assert.ok(engine.doStep({ action: "click", text: "Create API key" }).ok);
    assert.deepStrictEqual(hits, ["create"], where);
  }
  // A menu item rendered in a portal after the link: the menu item.
  mini.install(["body", ["p", ["a", { href: "https://docs.example.com/keys", "data-t": "docs" }, "Create API key"]],
    ["div", { role: "menu" }, ["div", { role: "menuitem", "data-t": "item" }, "Create API key"]]]);
  let hits = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: "Create API key" }).ok);
  assert.deepStrictEqual(hits, ["item"]);
  // In-app links stay controls (nav to the keys page): first wins, as before.
  mini.install(["body", ["a", { href: "/settings/keys", "data-t": "nav" }, "API keys"], ["button", { "data-t": "b" }, "API keys"]]);
  hits = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: "API keys" }).ok);
  assert.deepStrictEqual(hits, ["nav"]);
  // A link with a control role is a control.
  mini.install(["body", ["a", { href: "https://docs.example.com/x", role: "button", "data-t": "rb" }, "Create key"], ["button", { "data-t": "b" }, "Create key"]]);
  hits = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: "Create key" }).ok);
  assert.deepStrictEqual(hits, ["rb"]);
  // The only control with that label (SSO to the provider's sign-in page): chosen.
  mini.install(["body", ["a", { href: "https://accounts.google.com/o/oauth2/v2/auth", "data-t": "sso" }, "Continue with Google"], ["button", { "data-t": "c" }, "Continue"]]);
  hits = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: "Continue with Google" }).ok);
  assert.deepStrictEqual(hits, ["sso"]);
});

test("doStep: a copy of the label inside a closed <details> is not visible (click lab fuzz seed 1376589562)", () => {
  mini.install(["body",
    ["div", ["details", ["summary", "More"], ["button", { "data-t": "decoy" }, "Create API key"]]],
    ["div", { role: "menu" }, ["div", { role: "menuitem", "data-t": "item" }, "Create API key"]]]);
  const hits = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: ["Create API key"] }).ok);
  assert.deepStrictEqual(hits, ["item"]);
  // Opened, it is a control again.
  mini.install(["body", ["details", { open: "" }, ["summary", "More"], ["button", { "data-t": "inside" }, "Create key"]]]);
  const hits2 = pressedBy();
  assert.ok(engine.doStep({ action: "click", text: "Create key" }).ok);
  assert.deepStrictEqual(hits2, ["inside"]);
});

test("doStep: a copy of the label in a zero-size overflow:hidden wrapper is not visible (fuzz seeds 956886973, 956934487)", () => {
  // minidom has no layout: a tiny stand-in for getComputedStyle / getBoundingClientRect from the style attribute.
  const style = (el) => Object.fromEntries(String(el.getAttribute("style") || "").split(";").filter(Boolean).map((d) => d.split(":").map((x) => x.trim())));
  const page = (wrapperStyle) => {
    mini.install(["body",
      ["div", { style: wrapperStyle }, ["button", { "data-t": "decoy" }, "Create key"]],
      ["div", { role: "menu" }, ["div", { role: "menuitem", "data-t": "item" }, "Create key"]]]);
    for (const el of document.querySelectorAll("*")) {
      el.getBoundingClientRect = () => { const s = style(el); return { width: s.width === "0" ? 0 : 100, height: s.height === "0" ? 0 : 20 }; };
    }
    return pressedBy();
  };
  globalThis.getComputedStyle = (el) => { const s = style(el); return { overflowX: s.overflow || "visible", overflowY: s.overflow || "visible", position: s.position || "static" }; };
  try {
    let hits = page("display:block;width:0;height:0;overflow:hidden");
    assert.ok(engine.doStep({ action: "click", text: "Create key" }).ok);
    assert.deepStrictEqual(hits, ["item"], "the clipped copy is skipped");
    hits = page("display:block;width:0;height:0"); // zero-size but overflow visible: shown
    assert.ok(engine.doStep({ action: "click", text: "Create key" }).ok);
    assert.deepStrictEqual(hits, ["decoy"], "an unclipped zero-size wrapper still shows its content (first wins)");
  } finally { delete globalThis.getComputedStyle; }
});

// Extension spot check 2026-12-21: Supadata's [name="description"] (3 dialogs open) and Axiom's
// `form input[name='name']` stopped with "Couldn't fill" where Playwright filled them. The extension took the FIRST
// match in the document (a hidden copy) and answered "not visible" until the step timed out; Playwright's `find`
// takes the first visible match, an open dialog's first. Page shape reconstructed from the run's hints (not captured).
test("doStep fill: a hidden first match is skipped for the visible one, an open dialog's first (Supadata, Axiom)", () => {
  mini.install(["body",
    ["form", { hidden: "" }, ["input", { name: "description", "data-t": "hidden-copy" }]],
    ["form", ["input", { name: "description", "data-t": "page" }]],
    ["div", { role: "dialog" }, ["form", ["input", { name: "description", "data-t": "dialog" }], ["button", "Create"]]]]);
  assert.ok(engine.doStep({ action: "fill", selector: '[name="description"]', value: "ks-test-a1b2" }).ok);
  const by = (t) => document.querySelector(`[data-t="${t}"]`).value;
  assert.strictEqual(by("dialog"), "ks-test-a1b2");
  assert.strictEqual(by("hidden-copy") || "", "");
  assert.strictEqual(by("page") || "", "");
  // No dialog: the visible one, never the hidden copy that comes first (Axiom's /settings/api-tokens/new).
  mini.install(["body",
    ["div", { hidden: "" }, ["form", ["input", { name: "name", "data-t": "old" }]]],
    ["form", ["input", { name: "name", "data-t": "new" }], ["button", "Create token"]]]);
  assert.ok(engine.doStep({ action: "fill", selector: "form input[name='name']", value: "ks-test-c3d4" }).ok);
  assert.strictEqual(document.querySelector('[data-t="new"]').value, "ks-test-c3d4");
  assert.strictEqual(document.querySelector('[data-t="old"]').value || "", "");
  // Only hidden matches: still refused, nothing typed.
  mini.install(["body", ["form", { hidden: "" }, ["input", { name: "name", "data-t": "h" }]]]);
  const r = engine.doStep({ action: "fill", selector: "form input[name='name']", value: "x" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, "not visible");
});
