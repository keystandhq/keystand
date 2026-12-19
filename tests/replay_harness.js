// Shared by tests/replay.test.js: recorded pages (tests/recordings) and generated mock dashboards (one per
// first-party recipe), replayed by the v1 engine (doStep) and the ENGINE 6 v2 engine (v2Locate + doStep), in the
// same order of work as runRecipe / runRecipeV2 in background.js, minus tabs and timers. No browser, no network,
// no real keys (keys are built at runtime from obviously fake parts).
const fs = require("node:fs");
const path = require("node:path");
const engine = require("../extension/engine.js");
const net = require("../extension/net-hook.js");
const KR6 = require("../extension/replay.js");
const { snapshotPage } = require("../extension/snapshot.js");
const mini = require("./minidom.js");

globalThis.snapshotPage = snapshotPage; // v2Locate's one global, as in the extension's isolated world
const tick = () => new Promise((r) => setTimeout(r, 0));

const expand = (s) =>
  s
    .replace(/@@FAKEKEY\(([^,]*),(\d+)\)@@/g, (_, p, n) => p + "fake0".repeat(60).slice(0, Number(n) - p.length))
    .replace(/@@FAKEHEX\((\d+)\)@@/g, (_, n) => "feedface0".repeat(20).slice(0, Number(n)));
const loadRecording = (name) =>
  JSON.parse(expand(fs.readFileSync(path.join(__dirname, "recordings", `${name}.json`), "utf8")));
const RECORDINGS = fs.readdirSync(path.join(__dirname, "recordings")).filter((f) => f.endsWith(".json")).map((f) =>
  f.slice(0, -5)
).sort();

function fakeResponse(r) {
  return {
    ok: r.status < 400,
    status: r.status,
    headers: { get: (h) => (h === "content-type" ? r.contentType : null) },
    clone() {
      return { text: async () => r.body };
    },
    text: async () => r.body,
  };
}

// A recorded page (tests/recordings format, see tests/recordings/README.md).
function openRecording(rec) {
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
            if (a.failTimes && counts[name] <= a.failTimes) return;
            if (a.hide) doc.querySelector(a.hide).setAttribute("hidden", "");
            if (a.show) doc.querySelector(a.show).removeAttribute("hidden");
            if (a.insert) doc.querySelector(a.insert[0]).append(mini.build(bind(a.insert[1])));
            if (a.setText) doc.querySelector(a.setText[0]).textContent = a.setText[1];
            if (a.respond != null) {
              const r = rec.responses[a.respond];
              win.fetch(r.url, { method: r.method });
            }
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

// ---------- engine 8: the checkPerms step (as applyPerms in background.js: repeat the pass until nothing changes) ----------
async function applyPerms(recipe, scope, requested) {
  const want = KR6.permsToTick(recipe, requested);
  if (!want.ok) return { error: "perms-refused", why: want.why };
  let r = null;
  for (let n = 0; n < 6; n++) {
    r = engine.checkPerms({ scope: scope || null, want: want.perms, allowed: recipe.permsAllowed });
    if (r.ok && r.done) return { ok: true, perms: want.perms };
    if (!r.ok) break;
    await tick();
  }
  return { error: r && r.missing ? "perms-missing" : "perms-failed", why: r && r.why };
}

// ---------- the v1 engine (as runRecipe) ----------
async function replayV1(recipe, page, label = "keyrack-test", perms = null) {
  const steps = recipe.steps;
  const mintAt = steps.findIndex((s) => s.mints);
  const read = steps.find((s) => s.action === "readKey") || {};
  const fromResponse = read.from === "response";
  const nonce = "nonce" + "0123456789abcdef".repeat(2);
  const clicks = {};
  let found = null;
  for (let i = 0; i < steps.length; i++) {
    let step = steps[i];
    if (step.value) step = { ...step, value: step.value.replace("{label}", label).replace("{code}", "123456") };
    if (found && step.action !== "click") continue;
    if (step.action === "goto" || step.action === "gmailCode") continue; // gmailCode: the mock has no inbox; {code} is typed as 123456
    if (step.action === "checkPerms") {
      const r = await applyPerms(recipe, step.scope, perms);
      if (r.error) return { ...r, step: i, clicks };
      await tick();
      continue;
    }
    if (step.action === "readKey") {
      for (let t = 0; t < 20 && !found; t++) {
        found = engine.readKey({ ...step, from: fromResponse ? "response" : "dom", nonce });
        if (!found) await tick();
      }
      if (!found) return { error: "no-key", step: i, clicks };
      continue;
    }
    if (i === mintAt) engine.markPreMint({ prefix: read.prefix || "" }); // as runRecipe: the "before" picture
    if (i === mintAt && fromResponse) page.win.__ksNetArm(nonce, read.urlPrefix, read.prefix || "", 60000);
    if (step.action === "click" && step.expect && !found) {
      const out = await engine.clickUntil({
        click: async () => {
          const r = engine.doStep(step);
          return r.ok ? r : null;
        },
        present: async () => engine.hasSelector(step.expect),
        fingerprint: async () => engine.pageFingerprint(),
        sleep: tick,
        mints: i === mintAt,
      });
      clicks[i] = out.clicks;
      if (!out.ok) return { error: out.clicks ? "expect-missing" : "step-failed", step: i, clicks };
    } else {
      const r = engine.doStep(step);
      if (!r.ok) {
        if (found) break;
        if (step.optional === true && i < mintAt) continue; // engine 13: a setup step this account doesn't show
        return { error: "step-failed", step: i, why: r.why, clicks };
      }
      if (step.action === "click") clicks[i] = 1;
    }
    await tick();
  }
  return { key: found, clicks };
}

// ---------- the v2 engine (as runRecipeV2: v2Locate in the isolated world, then doStep in the page) ----------
async function replayV2(recipe, page, label = "keyrack-test", perms = null) {
  if (!KR6.isV2Recipe(recipe)) throw new Error("not a v2 recipe");
  const steps = recipe.steps;
  const mintAt = KR6.mintIndexV2(recipe);
  const read = KR6.readOpV2(recipe);
  const fromResponse = read.from === "response";
  const nonce = "nonce" + "0123456789abcdef".repeat(2);
  const clicks = {};
  const alts = {};
  let found = null, n = 0;
  for (let i = 0; i < steps.length; i++) {
    let op = KR6.stepOp(steps[i]);
    if (op.kind === "refuse") return { error: "bad-recipe", step: i, clicks };
    if (found && !(op.kind === "act" && op.action === "click")) continue;
    if (op.kind === "goto" || op.kind === "skip" || op.kind === "gmailCode") continue; // gmailCode: no inbox in the mock
    if (op.kind === "act" && typeof op.value === "string" && op.value.includes("{code}")) {
      op = { ...op, value: KR6.substituteCode(op.value, "123456") };
    }
    if (op.kind === "checkPerms") {
      const r = await applyPerms(recipe, op.scope, perms);
      if (r.error) return { ...r, step: i, clicks };
      await tick();
      continue;
    }
    if (op.kind === "readKey") {
      for (let t = 0; t < 20 && !found; t++) {
        found = engine.readKey({
          action: "readKey",
          prefix: op.prefix,
          selector: op.selector,
          from: fromResponse ? "response" : "dom",
          nonce,
        });
        if (!found) await tick();
      }
      if (!found) return { error: "no-key", step: i, clicks };
      continue;
    }
    if (op.kind === "wait") {
      let ok = false;
      for (let t = 0; t < 20 && !ok; t++) {
        ok = KR6.v2Locate({ selectors: op.selectors, mark: "w" + i }).ok;
        if (!ok) await tick();
      }
      if (!ok) return { error: "step-failed", step: i, clicks };
      continue;
    }
    if (op.kind !== "act") continue;
    if (i === mintAt) engine.markPreMint({ prefix: read.prefix || "" }); // as runRecipe: the "before" picture
    if (i === mintAt && fromResponse) page.win.__ksNetArm(nonce, read.urlPrefix, read.prefix || "", 60000);
    const act = async () => {
      const mark = `k${i}x${n++}`;
      const loc = KR6.v2Locate(KR6.locateArgs(op, mark));
      if (!loc.ok) return null;
      alts[i] = loc.alt;
      const r = engine.doStep(KR6.doStepFor(op, mark, label));
      KR6.clearMark(mark);
      return r.ok ? r : null;
    };
    if (op.action === "click" && op.expect && !found) {
      const out = await engine.clickUntil({
        click: act,
        present: async () => engine.hasSelector(op.expect),
        fingerprint: async () => engine.pageFingerprint(),
        sleep: tick,
        mints: i === mintAt,
      });
      clicks[i] = out.clicks;
      if (!out.ok) return { error: out.clicks ? "expect-missing" : "step-failed", step: i, clicks };
    } else {
      const r = await act();
      if (!r) {
        if (found) break;
        if (op.optional === true && i < mintAt) continue; // engine 13, as the v1 replay
        return { error: "step-failed", step: i, clicks };
      }
      if (op.action === "click") clicks[i] = 1;
    }
    await tick();
  }
  return { key: found, clicks, alts };
}

// ---------- mock dashboards: one generated page per first-party recipe ----------
// Each step's target starts hidden and appears only after the previous step acted (a wizard), so order
// matters; everything after the first click lives in an open dialog; every dialog label also has a decoy
// button with the same text on the page (the dialog-first rule must pick the dialog's); the mint click shows
// the new key (or answers the create request, for readKey.from "response") and the tidy-up buttons.
function elementFor(selector, fallbackTag = "div") {
  // tag#id.class[attr op "v" i] compounds; a leading "[role=dialog] " is satisfied by the dialog itself
  selector = String(selector).replace(/:not\((?:[^()]|\([^()]*\))*\)/g, ""); // :not(...) excludes; the built element just has to match the rest
  const comp = String(selector).trim().split(/\s+(?![^[]*\])/).pop();
  const tag = (comp.match(/^[a-z]+/i) || [fallbackTag])[0];
  const attrs = {};
  const id = comp.match(/#([\w-]+)/);
  if (id) attrs.id = id[1];
  for (const m of comp.matchAll(/\[([\w-]+)(?:([\^*$]?)=("[^"]*"|'[^']*'|[^\]\s]*)(?:\s+i)?)?\]/g)) {
    const v = m[3] === undefined ? "" : m[3].replace(/^["']|["']$/g, "");
    attrs[m[1]] = m[2] === "^" ? v + "-1" : m[2] === "*" ? "Your " + v + " here" : m[2] === "$" ? "x-" + v : v;
  }
  return [tag, attrs];
}

const textFor = (step) => {
  if (step.text) return Array.isArray(step.text) ? step.text[0] : step.text;
  if (step.textRe) {
    return step.textRe.replace(/\.\*|\.\+/g, " 1 permission").replace(/\(\?:[^)]*\)\?/g, "").replace(/[\\^$()?]/g, "")
      .trim();
  }
  return null;
};

function mockDashboard(v1, key) {
  const steps = v1.steps;
  const mintAt = steps.findIndex((s) => s.mints);
  const read = steps.find((s) => s.action === "readKey") || {};
  const fromResponse = read.from === "response";
  const trace = [];
  const win = { location: { href: v1.startUrl } };
  const createUrl = fromResponse ? read.urlPrefix.replace(/\/$/, "") + "/create" : null;
  win.fetch = async (url) =>
    fakeResponse(
      url === createUrl
        ? {
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ result: { id: "row1", value: key, preview: key.slice(0, 8) + "..." } }),
        }
        : { status: 404, body: "" },
    );
  net.install(win);
  const firstClick = steps.findIndex((s) => s.action === "click");
  const body = ["body", ["h1", "API keys"], ["div", { id: "page" }], ["div", {
    role: "dialog",
    id: "dlg",
    "aria-label": "Create",
  }]];
  const doc = mini.install(body, { url: v1.startUrl });
  const pageEl = doc.querySelector("#page"), dlg = doc.querySelector("#dlg");
  const els = [];
  const labels = new Set();
  steps.forEach((st, i) => {
    let tree = null;
    if (st.action === "click") {
      const t = textFor(st);
      tree = st.selector ? elementFor(st.selector) : ["button", {}];
      if (tree[0] === "div" && !st.selector) tree[0] = "button";
      if (t) tree.push(t);
      else if (tree[1].role === undefined && tree[0] !== "button") tree[1].role = "button";
    } else if (st.action === "fill") tree = elementFor(st.selector, "input");
    else if (st.action === "select") {
      // the recipe's own option labels (first alternative wins), after a decoy option the recipe must not pick
      const want = Array.isArray(st.option) ? st.option : st.option ? [st.option] : [];
      tree = [
        "select",
        elementFor(st.selector)[1],
        ["option", "Choose one"],
        ...want.map((o) => ["option", o]),
        ...(want.length ? [] : [["option", "b"]]),
      ];
    } else if (st.action === "checkPerms") {
      // one labelled checkbox per allowed perm; the first one that isn't a default starts ticked (it must be unticked)
      const allowed = v1.permsAllowed || [], dflt = v1.perms || [];
      const pre = allowed.find((p) => !dflt.includes(p));
      tree = [
        "div",
        { class: "perm-list" },
        ...allowed.map((
          p,
          k,
        ) => [
          "label",
          ["input", { type: "checkbox", id: `perm-${i}-${k}`, ...(p === pre ? { checked: "" } : {}) }],
          p,
        ]),
      ];
    }
    if (!tree) {
      els.push(null);
      return;
    }
    tree[1] = { ...tree[1], "data-step": String(i) };
    if (i > 0) tree[1].hidden = "";
    const el = mini.build(tree);
    // a label that comes back later (page "Generate Key" opens a dialog with its own "Generate Key") is on the page
    // also page-ify when this label CONTAINS a later step's label: the engine's dialog
    // preference picks the first in-dialog substring match, so "Create API Key" would steal
    // the later step's exact "Create" click (qdrant, doppler)
    const containsLater = st.action === "click" && textFor(st) &&
      steps.some((s2, j) => j > i && textFor(s2) && String(textFor(st)).includes(String(textFor(s2))));
    const again = (st.action === "click" && textFor(st) && steps.some((s2, j) =>
      j > i && textFor(s2) === textFor(st)
    )) || containsLater;
    const inDialog = i > firstClick && firstClick >= 0 && !again;
    (inDialog ? dlg : pageEl).append(el);
    if (inDialog && st.action === "click" && textFor(st)) labels.add(textFor(st));
    els.push(el);
  });
  // decoys: the same label on the page, outside the dialog (a recipe step must never land on one)
  for (const t of labels) {
    if (steps.some((s, j) => els[j] && els[j].parentElement === pageEl && textFor(s) === t)) continue;
    const d = mini.build(["button", { "data-decoy": "1" }, t]);
    d.addEventListener("click", () => trace.push("decoy:" + t));
    pageEl.append(d);
  }
  // click.expect: the element the click should open (an options list, a dialog part) appears only after that click;
  // it goes in the dialog (a "[role=dialog] x" selector is satisfied there), after every step element.
  const expects = steps.map((st, i) => {
    if (st.action !== "click" || !st.expect) return null;
    const tree = elementFor(st.expect);
    tree[1] = { ...tree[1], hidden: "", "data-expect": String(i) };
    const el = mini.build(tree);
    dlg.append(el);
    return el;
  });
  // A field a later step asks for again by the same selector (edgee: the organization's [name="name"], then the
  // key's) is a wizard page the site has moved past: it is gone once it acted, so the later step finds its own.
  const passed = (i) => {
    const sel = steps[i].selector;
    if (sel && steps.some((s2, j) => j > i && s2.action === steps[i].action && s2.selector === sel)) els[i].remove();
  };
  const next = (i) => {
    passed(i);
    for (let j = i + 1; j < steps.length; j++) {
      if (els[j]) {
        els[j].removeAttribute("hidden");
        if (steps[j].action !== "readKey") return;
      }
    }
  };
  // A step between the mint and readKey (Clerk: the emailed code is typed first) means the key only appears once
  // that last step has acted; an earlier appearance would be on the page when the step's doStep takes its baseline.
  let lastAfterMint = -1;
  const readAt = steps.findIndex((x) => x.action === "readKey");
  steps.forEach((st, j) => {
    if (j > mintAt && (readAt < 0 || j < readAt) && els[j]) lastAfterMint = j;
  });
  const pageMint = !dlg.children.length;
  if (pageMint) dlg.setAttribute("hidden", "");
  const showKey = () => {
    const spec = ["div", ["p", "Save this key, it is shown once"], ["code", { id: "newkey" }, key]];
    if (pageMint) pageEl.append(mini.build(["div", { role: "dialog" }, spec]));
    else dlg.append(mini.build(spec));
  };
  steps.forEach((st, i) => {
    const el = els[i];
    if (!el) return;
    if (st.action === "checkPerms") {
      for (const box of el.querySelectorAll("input[type=checkbox]")) {
        box.addEventListener("click", () => {
          trace.push(`perm:${i}:${box.closest("label").innerText.trim()}=${box.checked ? "on" : "off"}`);
          next(i);
        });
      }
      return;
    }
    if (st.action === "click") {
      el.addEventListener("click", () => {
        trace.push(`click:${i}`);
        if (expects[i]) expects[i].removeAttribute("hidden");
        if (i === mintAt) {
          if (fromResponse) win.fetch(createUrl, { method: "POST" });
          else if (lastAfterMint < 0) showKey();
          if (fromResponse) dlg.append(mini.build(["p", key.slice(0, 8) + "...masked"]));
        }
        next(i);
      });
    } else {
      el.addEventListener("change", () => {
        trace.push(`${st.action}:${i}=${el.value}`);
        if (i === lastAfterMint && !fromResponse) showKey();
        next(i);
      });
    }
  });
  if (steps[0] && steps[0].action === "readKey") next(-1);
  globalThis.__ksNetTake = win.__ksNetTake;
  globalThis.__ksNetCount = win.__ksNetCount;
  return { win, doc, trace };
}

const fakeKeyFor = (v1) => {
  const read = v1.steps.find((s) => s.action === "readKey") || {};
  const prefix = typeof read.prefix === "string" && read.prefix ? read.prefix : "mk-";
  return prefix + "fake0".repeat(10);
};

module.exports = {
  engine,
  KR6,
  mini,
  tick,
  expand,
  loadRecording,
  RECORDINGS,
  openRecording,
  replayV1,
  replayV2,
  mockDashboard,
  fakeKeyFor,
  applyPerms,
};
