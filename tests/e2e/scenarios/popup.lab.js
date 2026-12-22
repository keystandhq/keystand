// Sign-in in a popup window (Jina, 2026-12-08): a login modal over an app page (a plain fixed overlay, provider
// "buttons" that are divs with a click listener and icon-font text), whose "Login with Google" opens Google's chooser
// in a popup window (window.open). Keystand adopts that popup (opener = the session's tab), runs the provider routine
// there (the profile's exact account; Continue/consent under the same policy and trusted_clicks rules), waits for it
// to close and re-checks the session tab. Also: the popup blocked, the popup closed by the person, the policy off,
// the modal in a shadow root, and the snapshot of the app page behind the modal.
// Fixtures: tests/e2e/lib/fixtures/keylab.js (/app, /auth/popup-callback), providers.js (Google, GitHub).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, withPolicy, world, driveSignin, lines, steps, assertSafe, HOST } = require("../lib/scenario.js");

const CALLBACK = `https://${HOST}/auth/popup-callback`;
const APP = (v = "plain") => `https://${HOST}/app${v === "plain" ? "" : `?v=${v}`}`;
const popupWorld = (lab, google = {}) => world(lab, { google: { rowMode: "pointer", callback: CALLBACK, ...google } });
const tabEvents = (out) => (out.tab && out.tab.events) || [];
const googleHits = (lab) => lab.server.hits.filter((h) => h.host === "accounts.google.com").length;
const appPage = (lab) => lab.ctx.pages().find((p) => p.url().startsWith(`https://${HOST}/app`));
const openPages = (lab) => lab.ctx.pages().filter((p) => !p.isClosed()).map((p) => p.url());

labSuite("sign-in in a popup window", (test) => {
  test("modal on an app page + Google in a popup: the popup's chooser picks the profile's account, the site signs in", async (lab) => {
    popupWorld(lab);
    const out = await driveSignin(lab, POLICY.signIn, { url: APP() });
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.deepEqual(lines(out), ["signin: sso ok"]);
    assert.equal(lab.server.clicks("pop-google").length, 1, "the provider control is pressed once");
    assert.equal(lab.server.pressed("pop-github").length, 0);
    assert.equal(lab.server.ev("g-row-0", "pointerup").length, 1, "the profile's row in the popup, once");
    assert.ok(steps(out).some((s) => s.where === "provider" && s.route === "chooser"), JSON.stringify(steps(out)));
    assert.ok(tabEvents(out).includes("popup-opened") && tabEvents(out).includes("popup-closed"), JSON.stringify(out.tab));
    const p = appPage(lab);
    assert.ok(p, "the session tab is still on /app");
    assert.equal(await p.evaluate(() => !!document.getElementById("lab-login")), false, "the modal is gone: signed in");
    assert.ok(!openPages(lab).some((u) => u.includes("accounts.google.com")), "no provider window left open");
    assert.equal(lab.server.ev(null, "input").length, 0, "nothing typed anywhere");
    assertSafe(lab);
  });

  test("the same with the modal in an open shadow root", async (lab) => {
    popupWorld(lab);
    const out = await driveSignin(lab, POLICY.signIn, { url: APP("shadow") });
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.clicks("pop-google").length, 1);
    assertSafe(lab);
  });

  test("Google rows that act only on trusted input, trusted_clicks = chooser: one real click, in the popup", async (lab) => {
    popupWorld(lab, { rowMode: "trusted" });
    const out = await driveSignin(lab, withPolicy("signIn", { trusted_clicks: "chooser" }), { url: APP() });
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.clicks("g-row-0").filter((e) => e.trusted).length, 1, "exactly one trusted click");
    assert.equal(lab.server.clicks("pop-google").filter((e) => e.trusted).length, 0, "never a trusted click on the site's button");
    assertSafe(lab);
  });

  test("first-time consent in the popup with sign_in only: stopped (policy), Continue never pressed", async (lab) => {
    popupWorld(lab, { after: "consent", scopes: "basic" });
    const out = await driveSignin(lab, POLICY.signIn, { url: APP() });
    assert.deepEqual(lines(out), ["signin: consent stopped (policy)"]);
    assertSafe(lab, null, { never: ["g-allow"] });
  });

  test("popup blocked (window.open answers null): popup-blocked, nothing else pressed, the provider never loaded", async (lab) => {
    popupWorld(lab);
    const out = await driveSignin(lab, POLICY.signIn, { url: APP("blocked") });
    assert.equal(out.status, "stopped");
    assert.deepEqual(lines(out), ["signin: sso stopped (popup-blocked)"]);
    assert.equal(lab.server.clicks("pop-google").length, 1, "pressed once, never again");
    assert.equal(googleHits(lab), 0);
    assert.ok(tabEvents(out).includes("popup-blocked"), JSON.stringify(out.tab));
    assertSafe(lab, null, { never: ["pop-github"] });
  });

  test("the person closes the popup before the chooser: popup-closed, no account row pressed", async (lab) => {
    popupWorld(lab, { rowDelay: 3000 });
    const closer = (p) => { p.close().catch(() => {}); }; // every new window: the person shuts it at once
    await lab.job("open", { url: APP(), session: { site: "keylab", domains: ["keylab.test"], loginPatterns: ["/login"], signIn: { sso: ["google"] } } });
    lab.ctx.on("page", closer);
    let out;
    try {
      out = await driveSignin(lab, POLICY.signIn, { url: APP() });
    } finally {
      lab.ctx.off("page", closer);
    }
    assert.equal(out.status, "stopped");
    assert.deepEqual(lines(out), ["signin: sso stopped (popup-closed)"]);
    assert.equal(lab.server.pressed("g-row-0").length, 0);
    assert.ok(tabEvents(out).includes("popup-closed"), JSON.stringify(out.tab));
    assertSafe(lab);
  });

  test("policy off (sign_in and sign_up off): nothing pressed, no popup", async (lab) => {
    popupWorld(lab);
    const pagesBefore = lab.ctx.pages().length;
    const out = await driveSignin(lab, withPolicy("signIn", { sign_in: false, sign_up: false }), { url: APP() });
    assert.deepEqual(lines(out), ["signin: none stopped (policy)"]);
    assert.equal(googleHits(lab), 0);
    assert.ok(lab.ctx.pages().length <= pagesBefore + 1, "no popup window");
    assertSafe(lab, null, { never: ["pop-google", "pop-github", "g-row-0"] });
  });

  for (const v of ["plain", "late", "vis"]) {
    const why = { plain: "", late: " (the bar drawn 900 ms after the rest)", vis: " (a visibility:hidden shell, the bar visible again)" }[v];
    test(`the app page behind the modal${why}: snapshot is gated as a sign-in page and shows the top bar`, async (lab) => {
      popupWorld(lab);
      const session = { site: "keylab", domains: ["keylab.test"], loginPatterns: ["/login"], signIn: { sso: ["google"] } };
      await lab.job("open", { url: APP(v), session });
      const r = await lab.job("snapshot", { session, showValues: [], policy: POLICY.signIn });
      assert.ok(r.data && r.data.signin, `the open login modal makes it a sign-in page: ${JSON.stringify(r.data || r.error).slice(0, 300)}`);
      const names = Object.values(r.data.refs || {}).map((x) => x.name);
      for (const n of ["API Key & Billing", "Log in", "Login with Google"]) assert.ok(names.includes(n), `${n} in ${JSON.stringify(names)}`);
      assertSafe(lab);
    });
  }
});
