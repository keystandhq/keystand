// The bugs that blocked recipe learning on 2026-12-08, in a real browser (fixtures: tests/e2e/lib/fixtures/learnlab.js):
//   1. the snapshot missed controls: an open shadow root (Jina), <a> without href (Zilliz), a same-origin auth iframe
//      (Weaviate), an aria-hidden app root with no modal open and an SPA that draws late (Ideogram)
//   2. a combined log-in / sign-up page whose provider buttons work only after its terms box is ticked (Moonshot)
//   3. `learn mint` on a button that opens a create form whose name field is prefilled (Spider)
//   +  a key shown masked in the create dialog until its eye button is pressed (Hyperbolic)
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, world, lines, assertSafe } = require("../lib/scenario.js");
const { learnlab, HOST, OTHER, DOMAINS } = require("../lib/fixtures/learnlab.js");

const SESSION = { site: "learnlab", domains: DOMAINS, loginPatterns: ["/login", "oauth_signup"] };

function install(lab) {
  lab.server.reset();
  const L = learnlab();
  lab.server.host(HOST, L.handler);
  lab.server.host(OTHER, L.other);
  return L;
}

async function open(lab, path, session = SESSION) {
  const r = await lab.job("open", { url: `https://${HOST}${path}`, session });
  assert.ok(!r.error, `open failed: ${r.error}`);
  return r.data;
}

async function snapshot(lab, o = {}) {
  const r = await lab.job("snapshot", { session: o.session || SESSION, showValues: [], ...(o.policy ? { policy: o.policy } : {}) });
  assert.ok(!r.error, `snapshot failed: ${r.error}`);
  return r.data;
}
const refNamed = (snap, name) => {
  const hit = Object.entries(snap.refs || {}).find(([, v]) => v.name === name);
  return hit ? { ref: hit[0], epoch: snap.epoch, info: hit[1] } : null;
};
const click = (lab, t, extra = {}) =>
  lab.job("click", { session: SESSION, ref: t.ref, epoch: t.epoch, policy: null, refInfo: { role: t.info.role, name: t.info.name }, ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

labSuite("learning-run bugs (2026-12-08)", (test) => {
  // ---- 1. controls the snapshot missed ----
  test("snapshot: controls in an open shadow root get refs, and a click on one lands", async (lab) => {
    install(lab);
    await open(lab, "/snap?v=shadow");
    const s = await snapshot(lab);
    assert.ok(refNamed(s, "API keys"), s.text);
    const t = refNamed(s, "Log in");
    assert.ok(t, s.text);
    const r = await click(lab, t);
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("sh-login").length, 1);
    assertSafe(lab);
  });

  test("snapshot: <a> without href (click handler, pointer cursor) and a tabindex list item get refs", async (lab) => {
    install(lab);
    await open(lab, "/snap?v=nohref");
    const s = await snapshot(lab, { policy: POLICY.signIn });
    assert.ok(refNamed(s, "Continue with Google"), s.text);
    assert.ok(refNamed(s, "Continue with GitHub"), s.text);
    const side = refNamed(s, "Billing");
    assert.ok(side, s.text);
    const r = await click(lab, side);
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("zl-side").length, 1);
    assert.equal(lab.server.pressed("zl-google").length, 0);
  });

  test("snapshot: a sign-in form in a same-origin iframe gets refs; clicks land inside the frame", async (lab) => {
    install(lab);
    await open(lab, "/snap?v=frame");
    let s = null, t = null;
    for (let i = 0; i < 10 && !t; i++) {
      s = await snapshot(lab);
      t = refNamed(s, "Continue");
      if (!t) await sleep(300);
    }
    assert.ok(t, s && s.text);
    assert.ok(refNamed(s, "Email"), s.text);
    assert.ok(t.info.selectors.some((x) => x.length === 2 && x[0] === "#auth"), JSON.stringify(t.info.selectors)); // a frame chain
    const r = await click(lab, t);
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("wv-continue").length, 1);
  });

  test("snapshot: an aria-hidden app root with no modal open is shown; under a real modal only the modal is", async (lab) => {
    install(lab);
    await open(lab, "/snap?v=ariahidden");
    const s = await snapshot(lab);
    const t = refNamed(s, "Generate");
    assert.ok(t, s.text);
    const r = await click(lab, t, { learn: { role: t.info.role, name: t.info.name }, refInfo: undefined });
    assert.ok(!r.error, r.error); // learning's visibility check agrees a person can see it
    assert.equal(lab.server.clicks("ig-generate").length, 1);
    await open(lab, "/snap?v=modal");
    const m = await snapshot(lab);
    assert.ok(refNamed(m, "Got it"), m.text);
    assert.equal(refNamed(m, "Generate"), null, m.text);
  });

  // ---- 2. a combined log-in / sign-up page with a terms box beside the provider buttons (Moonshot) ----
  const MS = { ...SESSION, signIn: { sso: ["google"] } };
  for (const v of ["toast", "disabled"]) {
    test(`signin on a combined log-in / sign-up page (${v}): terms ticked once, recorded, then Google pressed once`, async (lab) => {
      install(lab);
      await open(lab, `/ms/login?v=${v}`, MS);
      const r = await lab.job("signin", { session: MS, policy: POLICY.signUp, route: "auto" }, { timeout: 90000 });
      assert.ok(!r.error, r.error);
      assert.equal(r.data.status, "ok", JSON.stringify(r.data.events));
      assert.ok(r.data.events.some((e) => e.event === "terms accepted"), JSON.stringify(r.data.events));
      assert.equal(lab.server.clicks("ms-terms").length, 1);
      assert.equal(lab.server.clicks("ms-google").length, 1);
      assertSafe(lab);
    });
  }

  test("signin on the combined page with sign_up off: stop (policy); the terms box and Google untouched", async (lab) => {
    install(lab);
    await open(lab, "/ms/login?v=toast", MS);
    const r = await lab.job("signin", { session: MS, policy: POLICY.signIn, route: "auto" }, { timeout: 90000 });
    assert.ok(!r.error, r.error);
    assert.deepEqual(lines(r.data), ["signin: terms stopped (policy)"]);
    assert.equal(lab.server.pressed("ms-terms").length, 0);
    assert.equal(lab.server.pressed("ms-google").length, 0);
  });

  test("drive click on the combined page's terms box: allowed with sign_up + accept_terms, refused without", async (lab) => {
    install(lab);
    await open(lab, "/ms/login?v=toast", MS);
    let s = await snapshot(lab, { session: MS, policy: POLICY.signIn });
    let t = Object.entries(s.refs || {}).find(([, x]) => x.role === "checkbox");
    assert.ok(t, s.text);
    let r = await lab.job("click", { session: MS, ref: t[0], epoch: s.epoch, policy: POLICY.signIn, refInfo: { role: "checkbox", name: t[1].name } });
    assert.equal(r.errorInfo && r.errorInfo.kind, "signin-refused", JSON.stringify(r));
    assert.equal(lab.server.pressed("ms-terms").length, 0);
    s = await snapshot(lab, { session: MS, policy: POLICY.signUp });
    t = Object.entries(s.refs || {}).find(([, x]) => x.role === "checkbox");
    r = await lab.job("click", { session: MS, ref: t[0], epoch: s.epoch, policy: POLICY.signUp, refInfo: { role: "checkbox", name: t[1].name } });
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("ms-terms").length, 1);
  });

  // ---- 2b. Kimi: a terms box that gates the emailed-code submit (Send code disabled until it is ticked) ----
  const KM = { ...SESSION, signIn: { sso: [], emailCode: { from: "noreply@labkimi.test" } } };
  const KM_POL = { ...POLICY.signUp, email_codes: true };
  const withProfile = async (lab, fn) => {
    await lab.profile("agent.user@example.com");
    try { return await fn(); } finally { await lab.profile(""); }
  };

  test("signin on Kimi's combined page: terms ticked once and recorded, then the email in and Send code pressed once", async (lab) => {
    install(lab);
    await open(lab, "/kimi/login", KM);
    const r = await withProfile(lab, () => lab.job("signin", { session: KM, policy: KM_POL, route: "auto" }, { timeout: 120000 }));
    assert.ok(!r.error, r.error);
    assert.ok(r.data.events.some((e) => e.event === "terms accepted"), JSON.stringify(r.data.events));
    assert.equal(lab.server.clicks("km-terms").length, 1);
    assert.equal(lab.server.clicks("km-send").length, 1);
    assert.ok(lab.server.ev("km-email", "input").length >= 1, "the profile's email went in");
    assert.equal(lab.server.pressed("km-google").length, 0);
    assert.equal(lab.server.pressed("km-login").length, 0);
    // the lab has no mailbox: the run then waits for the emailed code and stops there
    assert.ok(!lines(r.data).some((l) => /no-submit/.test(l)), JSON.stringify(lines(r.data)));
    assertSafe(lab);
  });

  for (const [name, pol] of [["sign_up off", { ...KM_POL, sign_up: false }], ["accept_terms off", { ...KM_POL, accept_terms: false }]]) {
    test(`signin on Kimi's combined page with ${name}: stop (policy); the terms box, email and Send code untouched`, async (lab) => {
      install(lab);
      await open(lab, "/kimi/login", KM);
      const r = await withProfile(lab, () => lab.job("signin", { session: KM, policy: pol, route: "auto" }, { timeout: 90000 }));
      assert.ok(!r.error, r.error);
      assert.deepEqual(lines(r.data), ["signin: terms stopped (policy)"]);
      assert.equal(lab.server.pressed("km-terms").length, 0);
      assert.equal(lab.server.pressed("km-send").length, 0);
      assert.equal(lab.server.ev("km-email", "input").length, 0);
    });
  }

  test("drive click on Kimi's terms box: allowed with sign_up + accept_terms, refused without; then Send code wakes up", async (lab) => {
    install(lab);
    await open(lab, "/kimi/login", KM);
    const box = (s) => Object.entries(s.refs || {}).find(([, x]) => x.role === "checkbox");
    for (const pol of [POLICY.signIn, { ...POLICY.signUp, accept_terms: false }]) {
      const s = await snapshot(lab, { session: KM, policy: pol });
      const t = box(s);
      assert.ok(t, s.text);
      const r = await lab.job("click", { session: KM, ref: t[0], epoch: s.epoch, policy: pol, refInfo: { role: "checkbox", name: t[1].name } });
      assert.equal(r.errorInfo && r.errorInfo.kind, "signin-refused", JSON.stringify(r));
    }
    assert.equal(lab.server.pressed("km-terms").length, 0);
    const s = await snapshot(lab, { session: KM, policy: POLICY.signUp });
    const t = box(s);
    const r = await lab.job("click", { session: KM, ref: t[0], epoch: s.epoch, policy: POLICY.signUp, refInfo: { role: "checkbox", name: t[1].name } });
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks("km-terms").length, 1);
    const after = await snapshot(lab, { session: KM, policy: POLICY.signUp });
    const send = refNamed(after, "Send code");
    assert.ok(send && !send.info.disabled, after.text);
  });

  // ---- 3. learn mint on a form opener with a prefilled name (Spider) ----
  test("learn mint on a button that opens an inline create form with its name prefilled reports opened; nothing minted", async (lab) => {
    const L = install(lab);
    await open(lab, "/hb/keys?v=inline");
    const s = await snapshot(lab);
    const t = refNamed(s, "Create API key");
    assert.ok(t, s.text);
    const r = await lab.job("learn-mint", { session: SESSION, ref: t.ref, epoch: t.epoch, prefix: "lab_", target: { role: t.info.role, name: t.info.name } }, { timeout: 60000 });
    assert.ok(!r.error, r.error);
    assert.equal(r.data.keyFound, false);
    assert.equal(r.data.opened, true, JSON.stringify(r.data));
    assert.equal(r.data.nothingMade, true);
    assert.equal(L.state.mintRequests, 0);
    // the form's own Create is the mint: a key, read, and not "opened"
    const s2 = await snapshot(lab);
    const m = refNamed(s2, "Create");
    assert.ok(m, s2.text);
    const r2 = await lab.job("learn-mint", { session: SESSION, ref: m.ref, epoch: m.epoch, prefix: "lab_", target: { role: m.info.role, name: m.info.name } }, { timeout: 60000 });
    assert.ok(!r2.error, r2.error);
    assert.equal(r2.data.keyFound, true, JSON.stringify(r2.data));
    assert.equal(r2.data.opened, undefined);
    assert.equal(L.state.mintRequests, 1);
    assertSafe(lab);
  });

  // ---- Hyperbolic: the key masked in the create dialog until its eye button is pressed ----
  test("click --mint, then the eye button, then readkey: the key that replaced the mask is read (no prefix)", async (lab) => {
    const L = install(lab);
    await open(lab, "/hb/keys?v=masked");
    let s = await snapshot(lab);
    const o = refNamed(s, "Create API key");
    let r = await click(lab, o);
    assert.ok(!r.error, r.error);
    s = await snapshot(lab);
    const m = refNamed(s, "Create");
    r = await click(lab, m, { mint: { prefix: "" } });
    assert.ok(!r.error, r.error);
    assert.equal(L.state.mintRequests, 1);
    s = await snapshot(lab);
    const eye = refNamed(s, "Show key");
    assert.ok(eye, s.text);
    assert.ok(!s.text.includes(L.state.keys[0]), "the snapshot never shows the key");
    r = await click(lab, eye);
    assert.ok(!r.error, r.error);
    const k = await lab.job("readkey", { session: SESSION, prefix: "" });
    assert.ok(!k.error, k.error);
    assert.equal(k.key, L.state.keys[0]);
    assertSafe(lab);
  });

  test("snapshot: an SPA that draws its dashboard late is waited for (no empty answer)", async (lab) => {
    install(lab);
    await open(lab, "/snap?v=late");
    const s = await snapshot(lab);
    assert.ok(refNamed(s, "New project"), s.text);
  });
});
