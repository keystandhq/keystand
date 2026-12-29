// ENGINE 6: recipe format v2 replayed natively (extension/replay.js: v2Locate + the v1 doStep), against the
// recordings in tests/recordings and a generated mock dashboard for every first-party recipe. Each page is
// replayed by the v1 engine (v1 recipe) and the v2 engine (its recipes/v2 conversion); both must get
// the same key with the same clicks, and never touch a decoy. `node --test tests/`.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./replay_harness.js");
const { KR6, engine, mini } = H;

// v1 -> v2, the same mapping as src/core/recipe/convert.ts (the committed recipes/v2 files are its output;
// tests/deno/convert_test.ts checks that), so recordings can be replayed as v2 here without Deno.
function toV2(r) {
  const alts = (t) => (Array.isArray(t) ? t : t ? [t] : []);
  const css = (s) => (typeof s === "string" && s ? [[s]] : []);
  const sels = (
    st,
  ) => [...alts(st.text).map((t) => [`aria/${t}`]), ...alts(st.text).map((t) => [`text/${t}`]), ...css(st.selector)];
  const pickx = (st, ks) => Object.fromEntries(ks.filter((k) => k in st).map((k) => [k, st[k]]));
  const steps = r.steps.map((st) => {
    if (st.action === "click") {
      const x = pickx(st, ["textRe", "pick", "expect", "note"]);
      if (st.mints) return { type: "customStep", name: "keyrack.mint", parameters: { selectors: sels(st), ...x } };
      return { type: "click", selectors: sels(st), ...(Object.keys(x).length ? { keyrack: x } : {}) };
    }
    if (st.action === "fill") {
      const note = pickx(st, ["note"]);
      if (/\{(?:[A-Za-z_]+|date\+\d{1,4})\}/.test(st.value)) {
        return {
          type: "customStep",
          name: "keyrack.fill",
          parameters: { selectors: css(st.selector), value: st.value, ...note },
        };
      }
      return { type: "change", selectors: css(st.selector), value: st.value, ...(st.note ? { keyrack: note } : {}) };
    }
    if (st.action === "select") {
      return {
        type: "customStep",
        name: "keyrack.select",
        parameters: { selectors: css(st.selector), ...pickx(st, ["option", "pick", "note"]) },
      };
    }
    if (st.action === "goto") {
      return { type: "navigate", url: st.url, ...(st.note ? { keyrack: pickx(st, ["note"]) } : {}) };
    }
    if (st.action === "readKey") {
      return {
        type: "customStep",
        name: "keyrack.readKey",
        parameters: {
          ...pickx(st, ["prefix"]),
          ...(st.selector ? { selectors: css(st.selector) } : {}),
          ...pickx(st, ["from", "urlPrefix", "reveal", "note"]),
        },
      };
    }
    if (st.action === "checkPerms") {
      return { type: "customStep", name: "keystand.checkPerms", parameters: pickx(st, ["scope", "note"]) };
    }
    if (st.action === "gmailCode") {
      return {
        type: "customStep",
        name: "keyrack.gmailCode",
        parameters: pickx(st, ["from", "since", "u", "want", "timeout", "hosts", "note"]),
      };
    }
    throw new Error("unknown action " + st.action);
  });
  return { format: KR6.FORMAT_V2, ...r, steps };
}

for (const name of H.RECORDINGS) {
  test(`recording under v2 replay: ${name}`, async () => {
    const rec = H.loadRecording(name);
    const v1 = await H.replayV1(rec.recipe, H.openRecording(rec));
    const page = H.openRecording(rec);
    const v2 = await H.replayV2(toV2(rec.recipe), page);
    if (rec.expect.error) assert.strictEqual(v2.error, rec.expect.error);
    else assert.strictEqual(v2.key, rec.expect.key, JSON.stringify(v2));
    for (const [i, n] of Object.entries(rec.expect.clicks || {})) {
      assert.strictEqual(v2.clicks[i], n, `clicks at step ${i}`);
    }
    for (const [sel, v] of Object.entries(rec.expect.selected || {})) {
      assert.strictEqual(page.doc.querySelector(sel).value, v);
    }
    for (const [sel, v] of Object.entries(rec.expect.text || {})) {
      assert.strictEqual(page.doc.querySelector(sel).textContent, v);
    }
    assert.deepStrictEqual([v2.key, v2.error, v2.clicks], [v1.key, v1.error, v1.clicks], "v1 and v2 engines agree");
  });
}

const RECIPES = path.join(__dirname, "..", "recipes");
// Recipes learned live whose flows the generated mock can't model yet (tracked; the test still runs and reports).
const MOCK_GAPS = {
  aiand:
    "optional setup steps (Skip Remaining Setup, the storage Continue, organization) and the Inference API Terms box and I agree before the create dialog; the mock draws no such screens or dialog (the real run on 1.0.64 covers it)",
  dovetail:
    "optional workspace setup (name, role, team and referral selects, solutions, role question) and the /auth/workspaces chooser link before Create key; the mock draws no such screens, so the v2 replay's optional steps press decoys (the real run on 1.0.65 covers it)",
  camb:
    "the Name field is found inside the create dialog ([role=dialog] input[name=api-key-name]) that the opener draws; the mock builds no dialog, so the fill sees only a decoy (the real run on 1.0.62 covers it)",
  currents:
    "a new account's optional Create Organization steps (menus whose items the mock draws as decoys), then the organization menu found only by its place in the sidebar (no text); the mock builds neither (the live run on 1.0.61 covers it)",
  dovetail:
    'a new workspace\'s optional setup form (drawn Select… menus and their options, Save and continue) and an optional link found by where it leads (a[href$="/user/account"]); the mock draws no such pages (the real run on 1.0.65 covers it)',
  kernel:
    "an optional identity-federation panel (Continue with an API key) and the name field inside the create dialog ([role=dialog] input#key-name) that the opener draws; the mock builds no dialog (the real run on 1.0.65 covers it)",
  laminar:
    "the recipe starts with optional first-run steps (project name, Continue, Skip for now) that the mock builds no page for (the live runs cover it)",
  "trigger-dev":
    "the first steps are a Free-plan form and first-visit screens found by form id and link address; the mock builds no such pages (the live runs cover it)",
  composio:
    "the project is opened by a card found only by where its link leads, after optional first-visit steps; the mock builds no such page (the live runs cover it)",
  clerk:
    "the success dialog shows no key: it is read through our row's own 'Copy API key <name>' button, and the mock builds no such row",
  honeycomb:
    "the mint's selector is :is(<dialog selectors>) button[type=submit] with no text; the mock builds one element per selector and can't evaluate :is()",
  scrapegraphai:
    "a Muse-recorded chain of twelve clicks over an onboarding the mock does not draw; the real run on 1.0.44 covers it",
  letta:
    "the key is read through the created dialog's 'Copy API key' reveal (readKey.reveal, no selector); the mock builds no such dialog (the real run on 1.0.42 covers it)",
  axiom:
    "a new account's optional setup steps (engine 13) and the create form on its own page (form input[name=name]); the mock builds no form, and its first optional fill is skipped while the next one isn't; optional_step_test.ts and the live run cover it",
  clearml:
    "an optional tip-of-the-day dialog closed before Create; the mock draws no such dialog (the real run on 1.0.57 covers it)",
  schematichq:
    "the create form (#name) opens beside the key list after Create; the mock draws no such form (the real run on 1.0.57 covers it)",
  singlestore:
    "an optional last-name step on a fresh account's onboarding; the mock draws no such screen (the real run on 1.0.56 covers it)",
  shadeform:
    "a new account's two-step welcome wizard (names, organization, drawn-menu answers, Finish) as optional onboarding steps; the mock draws no such screens (the real run on 1.0.60 covers it)",
  jupiter:
    "an optional create-team dialog on a new account's keys page (the dialog's own submit button); the mock builds no such dialog (the real run on 1.0.52 covers it)",
  plane:
    "optional first-visit steps (an invite-your-teammates popup, a create-workspace form) and decoy links the mock builds no pages for (the real run on 1.0.48 covers it)",
  qase:
    "optional onboarding steps (empty-name fills, a first-project form, Skip the setup) and a goto back to the keys page that the mock builds no page for (the real run on 1.0.49 covers it)",
  twelvelabs:
    "a long onboarding chain with a role dropdown and a key dialog the mock does not draw (the real run on 1.0.48 covers it)",
  daytona:
    "the key appears only after the post-mint 'Show API key' click; the mock hands it out at the mint step alone",
  netlify: "first step's selector is a selector list inside a dialog; the mock builds one element per selector",
  railway:
    "first step's selector is a selector list (placeholder or form input); the mock builds one element per selector",
  runway:
    "the name field is found by a structural selector inside a dialog (section > form > div > input); the mock builds one element per selector",
  vercel: "an emailed security code arrives mid-mint (gmailCode); the mock has no inbox",
  comet:
    "step 0 is a goto and the key arrives only through the Copy click's window.prompt (click.capturePrompt, read by the background's native-prompt guard); the mock has no guard and no prompt (the native lab's copy case covers it)",
  gnews:
    "no readKey prefix, so the scan is strict (only the mint's fresh dialog, a new row or an element that was masked before the reveal); the mock's dialog already exists before the mint and shows no masked element",
  twelvedata:
    "readKey.existing reads the one input its selector names, which already held the key before the Reveal click; the mock builds no such input with a value (engine.test.js covers existing)",
  maptiler:
    "readKey.existing reads the one key link its selector names (the keys table's first cell), present before the harmless nav click; the mock builds no such table (engine10_test.ts checks the recipe, engine.test.js covers existing)",
  supabase:
    "the expiry and preset options are textRe steps holding {scope:NAME|Default} placeholders, which the helper fills (src/core/scope.ts, tests/deno/scope_default_test.ts) before a job is sent; the mock replays the unrendered recipe and builds no element for them",
  tokenharbor:
    "step 1 clicks '+ New key', which the generic mock dashboard does not build (the replay fails at that step with not found); not yet checked against a native lab case",
  tomorrowio:
    "readKey.existing reads the one masked input in the key row, present on the home page before the mint click; the mock builds no such input (engine.test.js covers existing)",
  appwrite:
    "the mint's CSS selector list holds Playwright's :has-text (invalid CSS, so no match) and its text equals step 0's button; the mock has no dialog to prefer, so the text fallback finds step 0's button",
  orcarouter:
    "step 1's text starts with '+ ' and its later steps repeat 'Create key' inside a dialog; the mock has no dialog to prefer, so the text match misses or lands on the wrong button",
  render:
    "steps 3 and 4 use Playwright's :has-text and button[role=switch] inside a dialog (the mock builds one element per selector and can't evaluate :has-text)",
  sentry:
    "step 2's selector list holds Playwright's :has-text and a sibling combinator (invalid for the mock's CSS), so nothing matches",
  upstage:
    "the mint's and step 2's selectors hold Playwright's :has-text inside a dialog, and the key is revealed by a row-scoped 'copy full key' control the mock lacks",
  cap:
    "the mint's textRe is a grammar ((create|generate)( a| new| api| ...)*( key| token)?), which the mock's textFor turns into words no button carries, so the replay falls back to step 0's opener; the published recipe was run on cap.so (re-validated 2026-12-27 on 1.1.4: minted once, check valid, revoked proof check)",
  typebot:
    "the create opener is a bare 'Create' (anchored textRe ^\\W*create\\W*$) inside the settings dialog the 'Settings & Members' button opens; the mock draws no such dialog, so step 1 finds nothing; the recipe was run on app.typebot.com (rehearsed 2026-12-27 on 1.1.6: minted once, check valid, revoked proof request)",
  openstatus:
    "the same textRe grammar as cap's mint ((create|generate)( a| new| api| ...)*( key| token)?): the mock's textFor turns it into words no button carries; the recipe was run on openstatus.dev (rehearsed 2026-12-27 on 1.1.5: minted once, check valid, revoked proof check)",
  "kong-konnect":
    "the mint is a bare 'Generate' (anchored textRe ^\\W*generate\\W*$) inside the new-token dialog; the mock's textFor sends the dialog-less match nowhere; the recipe was run on cloud.konghq.com (2026-12-28: 1.1.8 sign-up, mint, check valid; delete proven on 1.1.9, proof check)",
  mixlayer:
    "the opener is an anchored textRe (^\\s*Create key\\s*$) that the page draws twice when the list is empty (header and empty state), and the mint is the dialog's own submit button; the mock's textFor builds neither, so step 0 finds nothing; the recipe was run on console.mixlayer.com (2026-12-29: 1.1.10 rehearsal sign-up, mint, check valid, revoke proof request; neelkasm2 1.1.10 sign-up, mint, check valid, 1.1.11 revoke proof check)",
  "fish-audio":
    "the mint is a bare 'Create' (anchored textRe ^\\W*create\\W*$) inside a dialog of 12+ buttons; the mock's textFor sends the dialog-less match nowhere, so step 2 finds nothing; the recipe was run on fish.audio (rehearsed 2026-12-28 on 1.1.7: minted once, check valid, revoked proof check)",
  weaviate:
    "the mint is step 1 ('+ New key'), but the key only appears after the later 'Create key' click, which the mock's dialog-less text match sends to step 1's button",
};
// kind "api" recipes (polar) mint with helper-side apiSteps: no browser steps, nothing to replay.
const isApi = (site) => JSON.parse(fs.readFileSync(path.join(RECIPES, `${site}.json`), "utf8")).kind === "api";
const SITES = fs.readdirSync(RECIPES).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();

// The mark attribute is data-keystand-t (renamed from data-keyrack-t, 2026-12-06); accept either so this test
// also runs against a replay.js built before the rename.
const markEl = (v) =>
  document.querySelector(`[data-keystand-t="${v}"]`) || document.querySelector(`[data-keyrack-t="${v}"]`);
const markCount = () =>
  document.querySelectorAll("[data-keystand-t]").length + document.querySelectorAll("[data-keyrack-t]").length;

test("there is a mock dashboard for every first-party recipe (21+)", () => {
  assert.ok(SITES.length >= 21);
  for (const s of SITES) assert.ok(fs.existsSync(path.join(RECIPES, "v2", `${s}.json`)), `recipes/v2/${s}.json`);
});

for (const site of SITES.filter((x) => !isApi(x))) {
  test(`mock dashboard ${site}: v1 and v2 replays agree`, { todo: MOCK_GAPS[site] }, async () => {
    const v1r = JSON.parse(fs.readFileSync(path.join(RECIPES, `${site}.json`), "utf8"));
    // the v1 -> v2 conversion of the current v1 file (recipes/v2/ holds the same; tests/deno/convert_test.ts
    // checks it is up to date)
    const v2r = toV2(v1r);
    assert.ok(KR6.isV2Recipe(v2r));
    const key = H.fakeKeyFor(v1r);
    const p1 = H.mockDashboard(v1r, key);
    const r1 = await H.replayV1(v1r, p1);
    const p2 = H.mockDashboard(v1r, key);
    const r2 = await H.replayV2(v2r, p2);
    assert.strictEqual(r1.key, key, `v1: ${JSON.stringify(r1)} ${p1.trace}`);
    assert.strictEqual(r2.key, key, `v2: ${JSON.stringify(r2)} ${p2.trace}`);
    assert.deepStrictEqual(p2.trace, p1.trace, "same clicks and fills, in the same order");
    assert.ok(!p2.trace.some((t) => t.startsWith("decoy")), "never a decoy");
    const mint = KR6.mintIndexV2(v2r);
    assert.strictEqual(p2.trace.filter((t) => t === `click:${mint}`).length, 1, "the mint is clicked exactly once");
    assert.ok(
      p2.trace.some((t) => /=keyrack-test$/.test(t)) || !v1r.steps.some((s) => s.action === "fill"),
      "{label} typed",
    );
  });
}

test("v2Locate: alternatives in order, aria by computed name (not a same-named dialog), role filter, pick, css", () => {
  mini.install([
    "body",
    ["div", { role: "dialog", "aria-label": "Create key" }, ["button", { id: "in" }, "Create key"], ["button", {
      "aria-label": "Close dialog",
    }, "X"]],
    ["button", { id: "out" }, "Create key"],
    ["a", { href: "/docs", id: "lnk" }, "Docs"],
    ["input", { id: "nm", "aria-label": "Key name" }],
  ]);
  const mark = (a) => KR6.v2Locate({ mark: "m1", ...a });
  const at = () => markEl("m1");
  assert.ok(mark({ selectors: [["aria/Create key"]], labelled: true }).ok);
  assert.strictEqual(at().getAttribute("id"), "in", "dialog first, and the button, not the dialog itself");
  assert.ok(mark({ selectors: [["aria/Create key"]] }).ok);
  assert.strictEqual(at().getAttribute("id"), "in", "document order without the dialog rule");
  assert.ok(mark({ selectors: [["aria/create KEY"]], pick: "last" }).ok);
  assert.strictEqual(at().getAttribute("id"), "out", "case-insensitive; pick last");
  assert.ok(mark({ selectors: [['aria/Docs[role="button"]'], ['aria/Docs[role="link"]']] }).ok);
  assert.strictEqual(at().getAttribute("id"), "lnk");
  assert.strictEqual(mark({ selectors: [["aria/Close dialog"]] }).kind, "aria");
  assert.ok(mark({ selectors: [["aria/Nope"], ["#nm"]] }).ok);
  assert.strictEqual(at().getAttribute("id"), "nm");
  assert.ok(mark({ selectors: [["aria/Key name"]] }).ok, "textbox by its label");
  assert.deepStrictEqual(mark({ selectors: [["aria/Nope"], ["text/nothing"]] }).ok, false);
  assert.strictEqual(mark({ selectors: [["#out"]], textRe: "(" }).why, "bad textRe");
  assert.ok(mark({ selectors: [["text/reate k"]] }).ok, "text/ is a substring match");
  assert.strictEqual(markCount(), 1, "one mark at a time");
  KR6.clearMark("m1");
  assert.strictEqual(markCount(), 0);
});

test("stepOp: every v2 step type maps to an engine operation; close and unknown types are refused", () => {
  assert.strictEqual(KR6.stepOp({ type: "navigate", url: "https://x.example.com/" }).kind, "goto");
  assert.deepStrictEqual(
    KR6.stepOp({ type: "customStep", name: "keyrack.mint", parameters: { selectors: [["aria/Go"]], pick: "last" } }),
    {
      kind: "act",
      action: "click",
      selectors: [["aria/Go"]],
      textRe: undefined,
      pick: "last",
      expect: undefined,
      mints: true,
      type: "keystand.mint",
      label: "Go",
    },
  );
  assert.strictEqual(
    KR6.stepOp({ type: "customStep", name: "keyrack.readKey", parameters: { selectors: [["aria/x"], ["code.k"]] } })
      .selector,
    "code.k",
  );
  assert.strictEqual(KR6.stepOp({ type: "change", selectors: [["#a"]], value: "v" }).action, "fill");
  assert.strictEqual(KR6.stepOp({ type: "setViewport" }).kind, "skip");
  assert.strictEqual(KR6.stepOp({ type: "close" }).kind, "refuse");
  assert.strictEqual(KR6.stepOp({ type: "customStep", name: "evil.run", parameters: {} }).kind, "refuse");
  assert.strictEqual(KR6.mintIndexV2({ steps: [{ type: "click" }, { type: "customStep", name: "keyrack.mint" }] }), 1);
});

test("refTarget: refs from the agent's snapshot, stale after a new snapshot epoch, no password fills", () => {
  const { snapshotPage } = require("../extension/snapshot.js");
  mini.install(["body", ["button", "Create"], ["input", { id: "pw", type: "password", "aria-label": "Password" }], [
    "input",
    { id: "nm", "aria-label": "Name" },
  ]]);
  const s = snapshotPage({});
  const refOf = (name) => Object.keys(s.refs).find((r) => s.refs[r].name === name);
  assert.ok(KR6.refTarget({ ref: refOf("Create"), epoch: s.epoch, mark: "r1" }).ok);
  assert.strictEqual(markEl("r1").textContent, "Create");
  assert.strictEqual(
    KR6.refTarget({ ref: refOf("Password"), mark: "r2", fill: true }).why,
    "password fields are never filled by an agent",
  );
  assert.strictEqual(KR6.refTarget({ ref: refOf("Create"), mark: "r2", fill: true }).why, "not a text field");
  assert.ok(KR6.refTarget({ ref: refOf("Name"), mark: "r2", fill: true }).ok);
  assert.strictEqual(KR6.refTarget({ ref: refOf("Create"), epoch: "old-epoch", mark: "r3" }).why, "stale-ref");
  assert.strictEqual(KR6.refTarget({ ref: "e99", mark: "r3" }).why, "unknown-ref");
  mini.install(["body", ["p", "new page"]]); // navigation: the isolated world's map is gone
  assert.strictEqual(KR6.refTarget({ ref: "e1", mark: "r3" }).why, "stale-ref");
});

test("keyOverlay: every element showing key-like text is covered, then uncovered", () => {
  const k = "sk-" + "fake0".repeat(8);
  mini.install(["body", ["p", "Your key"], ["code", k], ["input", { value: k }], ["span", "keyrack-ci"]]);
  const r = KR6.keyOverlay({});
  assert.strictEqual(r.masked, 2);
  assert.ok(KR6.keyOverlay({ remove: true }).ok);
});

test("drive surface: open is https-only, on the session's domains, never a sensitive or sign-in host", () => {
  const s = { site: "openai", domains: ["openai.com"], loginPatterns: ["/login"] };
  assert.strictEqual(KR6.driveOpenProblem("https://platform.openai.com/api-keys", s), null);
  assert.match(KR6.driveOpenProblem("http://platform.openai.com/api-keys", s), /https only/);
  assert.match(KR6.driveOpenProblem("https://evil.example.com/", s), /not one of openai's domains/);
  assert.match(KR6.driveOpenProblem("https://mail.google.com/", s), /sensitive/);
  assert.match(KR6.driveOpenProblem("https://accounts.google.com/", s), /sign-in page/);
  assert.match(KR6.driveOpenProblem("https://1password.com/", { site: "x", domains: ["1password.com"] }), /sensitive/);
  assert.match(KR6.driveOpenProblem("https://u:p" + "@platform.openai.com/", s), /user info/);
  assert.match(KR6.driveOpenProblem("https://platform.openai.com/", null), /no drive session/);
  assert.strictEqual(KR6.tabState("https://platform.openai.com/x", s), "ok");
  assert.strictEqual(KR6.tabState("https://accounts.google.com/o/oauth2", s), "login", "a login redirect");
  assert.strictEqual(KR6.tabState("https://sso.example.net/login?next=x", s), "login");
  assert.strictEqual(
    KR6.tabState("https://auth.openai.com/u/login", s),
    "ok",
    "the site's own login is on its domains",
  );
  assert.strictEqual(KR6.tabState("https://evil.example.com/", s), "off");
  assert.strictEqual(KR6.tabState("https://mail.google.com/", s), "off");
  assert.strictEqual(KR6.tabState("https://evil.example.com/", s, true), "login", "the page looks like a login form");
});

test("drive surface: fill values follow the recipe-lint fill rules (extension side)", () => {
  for (const ok of ["{label}", "{date+90}", "{label}-{date}", "ci runner", "agent 1"]) {
    assert.strictEqual(KR6.fillProblem(ok), null, ok);
  }
  for (
    const bad of [
      "evil@example.com",
      "https://evil.example.com/hook",
      "www.evil.io",
      "evil.com",
      "sk-" + "fake0".repeat(6),
      "{password}",
      "{date+9999}",
      "x".repeat(65),
      "12345678901",
      42,
    ]
  ) assert.ok(KR6.fillProblem(bad), String(bad));
  assert.match(KR6.renderFill("{label}-{date+1}", "ci", Date.UTC(2026, 0, 1)), /^ci-2026-01-02$/);
});

test("probe.js's sensitive hosts are all refused by the v2 drive list too", () => {
  const probe = require("../extension/probe.js");
  for (
    const u of [
      "https://mail.example.com/",
      "https://www.gmail.com/",
      "https://www.paypal.com/",
      "https://calendar.google.com/",
      "https://banking.example.com/",
      "https://www.chase.com/",
      "https://www.wellsfargo.com/",
      "https://www.bankofamerica.com/",
    ]
  ) {
    assert.ok(probe.sensitiveHost(u), u);
    assert.ok(KR6.sensitiveHost(u), u);
  }
});
