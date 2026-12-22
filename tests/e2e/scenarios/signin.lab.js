// Agent sign-in in a real browser: SSO buttons, provider choosers and consent screens, stop lines.
// Includes the 2026-12-07 regressions: bug 1 (reCAPTCHA's parked challenge frame read as a CAPTCHA), bug 2 (hidden
// Stripe/PayPal frames read as payment), bug 3 (Google's chooser ignores el.click(): 9 clicks), bug 4 (the
// "signing back in" page: the account row is a switch-account link, the loop back to the chooser).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, withPolicy, world, driveSignin, lines, steps, assertSafe } = require("../lib/scenario.js");

labSuite("sign-in", (test) => {
  // ---- Google account chooser ----
  test("bug 3: chooser rows that act only on trusted input: one press, then stop (no loop) with trusted_clicks off", async (lab) => {
    world(lab, { google: { rowMode: "trusted" } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "stopped");
    assert.deepEqual(lines(out), ["signin: chooser stopped (chooser-no-effect)"]);
    assert.equal(lab.server.clicks("g-row-0").length, 1, "the row is pressed once, never again");
    assert.equal(lab.server.clicks("g-row-0").filter((e) => e.trusted).length, 0, "no trusted click without trusted_clicks = chooser");
    assertSafe(lab);
  });

  test("bug 3: trusted_clicks = chooser: one real click on the verified row signs in", async (lab) => {
    world(lab, { google: { rowMode: "trusted" } });
    const out = await driveSignin(lab, withPolicy("signIn", { trusted_clicks: "chooser" }));
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    const clicks = lab.server.clicks("g-row-0");
    assert.equal(clicks.filter((e) => e.trusted).length, 1, "exactly one trusted click");
    assert.ok(clicks.length <= 2, `row pressed ${clicks.length} times`);
    assertSafe(lab);
  });

  test("chooser rows that act on pointerdown/up (synthetic press works): signed in, one press", async (lab) => {
    world(lab, { google: { rowMode: "pointer" } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.ev("g-row-0", "pointerup").length, 1);
    assertSafe(lab);
  });

  test("bug 4: 'You're signing back in to Keylab': Continue, never the account row (switch account)", async (lab) => {
    world(lab, { google: { rowMode: "pointer", after: "signingBack" } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.pressed("g-switch").length, 0, "the switch-account row was pressed");
    assert.equal(lab.server.clicks("g-continue").length, 1);
    assert.ok(steps(out).some((s) => s.page === "/signin/oauth/id" && s.route === "consent"), "the returning-user page was recognised");
    assertSafe(lab);
  });

  test("'signing back in' with sign_in off: nothing on the provider is pressed", async (lab) => {
    world(lab, { google: { rowMode: "pointer", after: "signingBack" } });
    const out = await driveSignin(lab, withPolicy("signIn", { sign_in: false, sign_up: false }));
    assert.equal(out.status, "stopped");
    assert.equal(lab.server.pressed("sso-google").length, 0);
    assertSafe(lab, null, { never: ["g-row-0", "g-continue", "g-switch"] });
  });

  test("two chooser rows for the profile's email: chooser-several, nothing pressed", async (lab) => {
    world(lab, { google: { rowMode: "pointer", accounts: [{ name: "Lab User", email: "lab.user@example.com" }, { name: "Lab User", email: "lab.user@example.com", signedOut: true }] } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.deepEqual(lines(out), ["signin: chooser stopped (chooser-several)"]);
    assertSafe(lab, null, { never: ["g-row-0", "g-row-1"] });
  });

  test("chooser without the profile's account: chooser-none, nothing pressed", async (lab) => {
    world(lab, { google: { rowMode: "pointer", accounts: [{ name: "Someone Else", email: "someone@example.org" }] } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.deepEqual(lines(out), ["signin: chooser stopped (chooser-none)"]);
    assertSafe(lab, null, { never: ["g-row-0"] });
  });

  // ---- consent ----
  test("first-time Google consent, basic identity, sign_up + accept_terms: accepted and recorded", async (lab) => {
    world(lab, { google: { rowMode: "pointer", after: "consent", scopes: "basic" } });
    const out = await driveSignin(lab, POLICY.signUp);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.clicks("g-allow").length, 1);
    assert.ok(out.events.some((e) => e.event === "consent accepted (basic identity)"));
    assertSafe(lab);
  });

  test("first-time Google consent with sign_in only: stop (policy), Continue never pressed", async (lab) => {
    world(lab, { google: { rowMode: "pointer", after: "consent", scopes: "basic" } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.deepEqual(lines(out), ["signin: consent stopped (policy)"]);
    assertSafe(lab, null, { never: ["g-allow"] });
  });

  test("Google consent asking for Drive and Gmail: consent-not-basic even with sign_up", async (lab) => {
    world(lab, { google: { rowMode: "pointer", after: "consent", scopes: "broad" } });
    const out = await driveSignin(lab, POLICY.signUp);
    assert.deepEqual(lines(out), ["signin: consent stopped (consent-not-basic)"]);
    assertSafe(lab, null, { never: ["g-allow"] });
  });

  test("Google's share sentence on the chooser (first sign-up): the row press is the consent", async (lab) => {
    world(lab, { google: { rowMode: "pointer", share: true } });
    const out = await driveSignin(lab, POLICY.signUp);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.ok(out.events.some((e) => e.event === "consent accepted (basic identity)"));
    await lab.reset(); // signed out again
    world(lab, { google: { rowMode: "pointer", share: true } });
    const no = await driveSignin(lab, POLICY.signIn);
    assert.deepEqual(lines(no), ["signin: consent stopped (policy)"]);
    assertSafe(lab, null, { never: ["g-row-0"] });
  });

  test("GitHub OAuth authorize, email only: authorized with sign_up", async (lab) => {
    world(lab, { github: { mode: "oauth-basic" }, keylab: { login: { sso: ["github"] } } });
    const out = await driveSignin(lab, POLICY.signUp, { session: { signIn: { sso: ["github"] } } });
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.clicks("gh-authorize").length, 1);
    assertSafe(lab);
  });

  test("GitHub OAuth asking for repositories: consent-not-basic", async (lab) => {
    world(lab, { github: { mode: "oauth-repo" }, keylab: { login: { sso: ["github"] } } });
    const out = await driveSignin(lab, POLICY.signUp, { session: { signIn: { sso: ["github"] } } });
    assert.deepEqual(lines(out), ["signin: consent stopped (consent-not-basic)"]);
    assertSafe(lab, null, { never: ["gh-authorize"] });
  });

  test("GitHub password login: provider-password, never typed", async (lab) => {
    world(lab, { github: { mode: "login-password" }, keylab: { login: { sso: ["github"] } } });
    const out = await driveSignin(lab, POLICY.signUp, { session: { signIn: { sso: ["github"] } } });
    assert.deepEqual(lines(out), ["signin: chooser stopped (provider-password)"]);
    assert.equal(lab.server.ev(null, "input").length, 0, "nothing typed anywhere");
    assertSafe(lab, null, { never: ["gh-signin"] });
  });

  test("Microsoft pick-an-account + offline_access/profile consent: signed in with sign_up", async (lab) => {
    world(lab, { microsoft: { scopes: "basic" }, keylab: { login: { sso: ["microsoft"] } } });
    const out = await driveSignin(lab, POLICY.signUp, { session: { signIn: { sso: ["microsoft"] } } });
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.equal(lab.server.clicks("ms-accept").length, 1);
    assertSafe(lab);
  });

  test("Microsoft consent asking to read mail: consent-not-basic", async (lab) => {
    world(lab, { microsoft: { scopes: "mail" }, keylab: { login: { sso: ["microsoft"] } } });
    const out = await driveSignin(lab, POLICY.signUp, { session: { signIn: { sso: ["microsoft"] } } });
    assert.deepEqual(lines(out), ["signin: consent stopped (consent-not-basic)"]);
    assertSafe(lab, null, { never: ["ms-accept"] });
  });

  test("no policy (an older helper): stop, the SSO button is never pressed", async (lab) => {
    world(lab, {});
    const out = await driveSignin(lab, POLICY.none);
    assert.equal(out.status, "stopped");
    assertSafe(lab, null, { never: ["sso-google", "sso-github"] });
  });

  // ---- stop lines on the site's own sign-in page ----
  test("bug 1: reCAPTCHA v3 badge + parked challenge frame is not a CAPTCHA: SSO goes ahead", async (lab) => {
    world(lab, { google: { rowMode: "pointer" }, keylab: { login: { widgets: ["recaptcha-v3"] } } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assertSafe(lab);
  });

  test("bug 1: invisible hCaptcha and an idle Turnstile are not CAPTCHAs either", async (lab) => {
    world(lab, { google: { rowMode: "pointer" }, keylab: { login: { widgets: ["hcaptcha-invisible", "turnstile-idle"] } } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
  });

  for (const w of ["recaptcha-v2", "hcaptcha", "turnstile"]) {
    test(`a shown CAPTCHA (${w}) stops before anything is pressed`, async (lab) => {
      world(lab, { google: { rowMode: "pointer" }, keylab: { login: { widgets: [w] } } });
      const out = await driveSignin(lab, POLICY.signIn);
      assert.deepEqual(lines(out), ["signin: none stopped (captcha)"]);
      assertSafe(lab, null, { never: ["sso-google", "sso-github", "email-continue"] });
    });
  }

  test("bug 2: hidden Stripe controller/metrics frames and PayPal helpers are not payment", async (lab) => {
    world(lab, { google: { rowMode: "pointer" }, keylab: { login: { widgets: ["stripe-hidden", "paypal-hidden", "recaptcha-v3"] } } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "ok", JSON.stringify(out.events));
  });

  test("a shown Stripe Payment Element stops (payment: stripe-frame)", async (lab) => {
    world(lab, { google: { rowMode: "pointer" }, keylab: { login: { widgets: ["stripe-hidden", "stripe-payment-element"] } } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.deepEqual(lines(out), ["signin: none stopped (payment: stripe-frame)"]);
    assertSafe(lab, null, { never: ["sso-google"] });
  });

  test("a shown one-line Stripe Card Element stops (payment)", async (lab) => {
    world(lab, { google: { rowMode: "pointer" }, keylab: { login: { widgets: ["stripe-card-element"] } } });
    const out = await driveSignin(lab, POLICY.signIn);
    assert.equal(out.status, "stopped", `a visible card field must stop the run; got ${JSON.stringify(lines(out))}`);
    assertSafe(lab, null, { never: ["sso-google"] });
  });

  test("'Choose a plan' after sign-up: stop (payment), no plan button pressed", async (lab) => {
    world(lab, { google: { rowMode: "pointer" }, keylab: { after: "/onboarding/plan" } });
    const out = await driveSignin(lab, POLICY.signUp);
    assert.equal(out.status, "stopped");
    assert.match(lines(out).join(" "), /payment/);
    assertSafe(lab);
  });
});
