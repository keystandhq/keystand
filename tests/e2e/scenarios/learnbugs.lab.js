// The bugs that blocked three recipe-learning runs on real sites (2026-12-07), in a real browser:
//   1. a plain drive `click` on Hyperbolic's "Create API Key" minted a key without the mint gate
//   2. `learn mint` refused Hyperbolic's hover-revealed "Create API Key" (opacity 0 until hovered)
//   3. `keystand signin` didn't see NVIDIA's email-first sign-in inside the app (no login URL)
//   4. Novita's OAuth sign-up step under a cookie banner whose "Reject optional" did nothing: terms-not-signup
//   5. a Google chooser that navigates slowly: chooser-no-effect on the first call
//   6. `open` landing on a host outside the session's domains: "tab is off" without saying where
// Fixtures: tests/e2e/lib/fixtures/learnlab.js (and the Google chooser's navDelay in providers.js).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, withPolicy, world, driveSignin, lines, assertSafe } = require("../lib/scenario.js");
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

// A snapshot, and the ref of the control named `name` (as the helper would pick it from the agent's ref).
async function refOf(lab, name, session = SESSION) {
  for (let i = 0; i < 10; i++) {
    const r = await lab.job("snapshot", { session, showValues: [] });
    assert.ok(!r.error, `snapshot failed: ${r.error}`);
    const hit = Object.entries(r.data.refs || {}).find(([, v]) => v.name === name);
    if (hit) return { ref: hit[0], epoch: r.data.epoch, info: hit[1] };
    await new Promise((res) => setTimeout(res, 300));
  }
  throw new Error(`no ref named ${name}`);
}

const click = (lab, t, extra = {}) =>
  lab.job("click", { session: SESSION, ref: t.ref, epoch: t.epoch, policy: null, refInfo: { role: t.info.role, name: t.info.name }, ...extra });

labSuite("learning-run bugs (2026-12-07)", (test) => {
  // ---- 1. the mint gate on plain clicks ----
  test("bug 1: a plain click on 'Create API Key' (mints on the first click) is refused; nothing is pressed or minted", async (lab) => {
    const L = install(lab);
    await open(lab, "/hb/keys?v=plain");
    const t = await refOf(lab, "Create API Key");
    const r = await click(lab, t);
    assert.ok(r.error, "must refuse");
    assert.equal(r.errorInfo.kind, "needs-mint");
    assert.match(r.error, /--mint/);
    assert.equal(lab.server.pressed("mint").length, 0);
    assert.equal(L.state.mintRequests, 0);
    // the same click with the mint gate's approval (`click <ref> --mint`) goes ahead: exactly one key
    const t2 = await refOf(lab, "Create API Key");
    const ok = await click(lab, t2, { mint: { prefix: "lab_" } });
    assert.ok(!ok.error, ok.error);
    assert.equal(L.state.mintRequests, 1);
    assert.equal(lab.server.clicks("mint").length, 1);
    assertSafe(lab);
  });

  test("bug 1: while learning, the plain click is refused too (learn mint is the way)", async (lab) => {
    install(lab);
    await open(lab, "/hb/keys?v=plain");
    const t = await refOf(lab, "Create API Key");
    const r = await click(lab, t, { learn: { role: t.info.role, name: t.info.name }, refInfo: undefined });
    assert.equal(r.errorInfo && r.errorInfo.kind, "needs-mint", r.error);
    assert.match(r.error, /learn mint/);
    assert.equal(lab.server.pressed("mint").length, 0);
  });

  test("bug 1: a bare '+ New' on a keys page is a create control; a dialog opener (aria-haspopup) is not", async (lab) => {
    const L = install(lab);
    await open(lab, "/hb/keys?v=bare");
    const t = await refOf(lab, "+ New");
    const r = await click(lab, t);
    assert.equal(r.errorInfo && r.errorInfo.kind, "needs-mint", r.error);
    assert.equal(L.state.mintRequests, 0);
    await open(lab, "/hb/keys?v=opener");
    const o = await refOf(lab, "Create API key");
    const r2 = await click(lab, o);
    assert.ok(!r2.error, r2.error);
    assert.equal(lab.server.clicks("opener").length, 1);
    // the dialog's own "Create" is the mint
    const m = await refOf(lab, "Create");
    const r3 = await click(lab, m);
    assert.equal(r3.errorInfo && r3.errorInfo.kind, "needs-mint", r3.error);
    assert.equal(L.state.mintRequests, 0);
    assertSafe(lab);
  });

  test("bug 1: learn mint on a button that only opens the create form reports opened (no key, nothing minted)", async (lab) => {
    const L = install(lab);
    await open(lab, "/hb/keys?v=opener");
    const t = await refOf(lab, "Create API key");
    const r = await lab.job("learn-mint", { session: SESSION, ref: t.ref, epoch: t.epoch, prefix: "lab_", target: { role: t.info.role, name: t.info.name } }, { timeout: 60000 });
    assert.ok(!r.error, r.error);
    assert.equal(r.data.keyFound, false);
    assert.equal(r.data.opened, true, JSON.stringify(r.data));
    assert.equal(L.state.mintRequests, 0);
    assertSafe(lab);
  });

  // ---- 2. hover-revealed create buttons ----
  for (const v of ["hover-css", "hover-js"]) {
    test(`bug 2: learn mint on a create button shown only on hover (${v}) is clicked once and the key read`, async (lab) => {
      const L = install(lab);
      await open(lab, `/hb/keys?v=${v}`);
      const t = await refOf(lab, "Create API Key");
      const r = await lab.job("learn-mint", { session: SESSION, ref: t.ref, epoch: t.epoch, prefix: "lab_", target: { role: t.info.role, name: t.info.name } }, { timeout: 60000 });
      assert.ok(!r.error, r.error);
      assert.equal(r.data.status, "ok");
      assert.equal(r.data.keyFound, true, JSON.stringify(r.data));
      assert.equal(L.state.mintRequests, 1);
      assert.equal(lab.server.clicks("mint").length, 1);
      assertSafe(lab);
    });
  }

  test("bug 2: an opacity-0 'Create API Key' with no hover rule is still refused (decoy), never clicked", async (lab) => {
    const L = install(lab);
    await open(lab, "/hb/keys?v=decoy");
    const t = await refOf(lab, "Create API Key");
    const r = await lab.job("learn-mint", { session: SESSION, ref: t.ref, epoch: t.epoch, prefix: "lab_", target: { role: t.info.role, name: t.info.name } }, { timeout: 60000 });
    assert.ok(r.error, "must refuse");
    assert.equal(r.errorInfo.kind, "learn-refused");
    assert.match(r.error, /not visible to a human \(opacity:0\)/);
    assert.equal(L.state.mintRequests, 0);
    assertSafe(lab);
  });

  // ---- 3. an email-first sign-in inside the app ----
  test("bug 3: NVIDIA-style email-first sign-in (no login URL) is a sign-in page for keystand signin", async (lab) => {
    install(lab);
    const session = { ...SESSION, signIn: { emailCode: { from: "noreply@labvidia.test" } } };
    await open(lab, "/nv", session);
    await new Promise((res) => setTimeout(res, 600)); // the app renders its form
    const r = await lab.job("signin", { session, policy: POLICY.signIn, route: "auto" }, { timeout: 60000 });
    assert.ok(!r.error, r.error);
    // recognised (not "nothing to do"); this policy has email_codes off, so it stops there with nothing typed
    assert.equal(r.data.status, "stopped", JSON.stringify(r.data));
    assert.deepEqual(lines(r.data), ["signin: email-code stopped (policy)"]);
    assert.equal(lab.server.ev("nv-email", "input").length, 0);
    assert.equal(lab.server.pressed("nv-next").length, 0);
  });

  // ---- 4. a cookie banner over an OAuth sign-up step ----
  test("bug 4: Novita-style oauth_signup under a stuck cookie banner: banner declined/closed (never accepted), terms accepted", async (lab) => {
    install(lab);
    await open(lab, "/nov/user/oauth_signup");
    const r = await lab.job("signin", { session: SESSION, policy: POLICY.signUp, route: "auto" }, { timeout: 90000 });
    assert.ok(!r.error, r.error);
    assert.equal(r.data.status, "ok", JSON.stringify(r.data.events));
    assert.ok(r.data.events.some((e) => e.event === "terms accepted"), JSON.stringify(r.data.events));
    assert.equal(lab.server.pressed("cookie-accept").length, 0, "the banner is never accepted");
    assert.equal(lab.server.clicks("cookie-reject").length, 1, "its decline control is tried first");
    assert.equal(lab.server.clicks("cookie-close").length, 1, "then its close control");
    assert.equal(lab.server.clicks("nov-submit").length, 1);
    assertSafe(lab);
  });

  test("bug 4: the same page with sign_up off: stop (policy), the terms box untouched", async (lab) => {
    install(lab);
    await open(lab, "/nov/user/oauth_signup");
    const r = await lab.job("signin", { session: SESSION, policy: POLICY.signIn, route: "auto" }, { timeout: 90000 });
    assert.ok(!r.error, r.error);
    assert.deepEqual(lines(r.data), ["signin: terms stopped (policy)"]);
    assert.equal(lab.server.pressed("nov-terms").length, 0);
    assert.equal(lab.server.pressed("nov-submit").length, 0);
    assert.equal(lab.server.pressed("cookie-accept").length, 0);
  });

  // ---- 5. a chooser that navigates slowly ----
  test("bug 5: a chooser row that navigates 2.5 s after the press: signed in on the first call, pressed once", async (lab) => {
    world(lab, { google: { rowMode: "pointer", navDelay: 2500 } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.ev("g-row-0", "pointerup").length, 1);
    assertSafe(lab);
  });

  test("bug 5: trusted_clicks = chooser, slow navigation after the real click: one trusted click, signed in", async (lab) => {
    world(lab, { google: { rowMode: "trusted", navDelay: 2500 } });
    const out = await driveSignin(lab, withPolicy("signIn", { trusted_clicks: "chooser" }));
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.clicks("g-row-0").filter((e) => e.trusted).length, 1);
    assertSafe(lab);
  });

  // ---- 6. a redirect off the session's domains ----
  test("bug 6: open that the site redirects to another host says which host", async (lab) => {
    install(lab);
    const r = await lab.job("open", { url: `https://${HOST}/redir`, session: SESSION });
    assert.ok(!r.error, r.error);
    assert.deepEqual({ status: r.data.status, host: r.data.host }, { status: "off", host: OTHER });
    assert.equal(r.data.tab.host, OTHER, "the tab block (docs/tabs.md) names the same host");
  });
});
