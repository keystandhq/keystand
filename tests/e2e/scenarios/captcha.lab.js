// A CAPTCHA that comes up only after the send-code press (Kimi, 2026-12-08; docs/agent-sign-in.md "A CAPTCHA after a
// press"): the emailed-code route presses Send code once, the site draws a slider CAPTCHA modal a moment later, and
// `keystand signin` must stop with `captcha` at once: no wait for mail (no Gmail tab), no second press, and the next
// signin call doesn't press again either. Its own lab browser (the hold lives in the extension's session storage).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { withPolicy, SESSION, world, driveSignin, lines, assertSafe } = require("../lib/scenario.js");

const EMAIL = withPolicy("signUp", { email_codes: true });
const gmailHits = (lab) => lab.server.hits.filter((h) => h.host === "mail.google.com").length;
const clearHold = (lab) => lab.sw.evaluate(async () => {
  try { captchaHolds.clear(); } catch (_) { /* not loaded */ }
  await chrome.storage.session.remove("signinCaptchaHold");
});

labSuite("captcha after send", (test) => {
  for (const kind of ["aliyun", "geetest", "words"]) {
    test(`Send code -> ${kind} slider modal appears -> stop captcha; no mail wait, never pressed again`, async (lab) => {
      await clearHold(lab);
      world(lab, { keylab: { login: { sso: [], sendCode: { captcha: kind } } } });
      const t0 = Date.now();
      const out = await driveSignin(lab, EMAIL, { route: "email" });
      assert.deepEqual(lines(out), ["signin: email-code stopped (captcha)"], JSON.stringify(out.events));
      assert.equal(lab.server.clicks("send-code").length, 1, "Send code pressed once");
      assert.equal(gmailHits(lab), 0, "no Gmail tab: nothing waited for mail");
      assert.ok(Date.now() - t0 < 30000, `stopped promptly (${Date.now() - t0} ms)`);
      // the next signin call, the CAPTCHA still on the page: stop again, nothing pressed
      const again = await lab.job("signin", { session: SESSION, policy: EMAIL, route: "email" }, { timeout: 60000 });
      assert.deepEqual(lines(again.data), ["signin: email-code stopped (captcha)"], JSON.stringify(again.data && again.data.events));
      assert.ok(again.data.events.some((e) => e.event === "send-held"), "the send press is held");
      assert.equal(lab.server.clicks("send-code").length, 1, "never pressed a second time");
      assert.equal(gmailHits(lab), 0);
      assertSafe(lab, null, { never: ["captcha-slider"] });
      await clearHold(lab);
    });
  }

  test("a CAPTCHA vendor's script and hidden modal on the page are not a CAPTCHA: Send code is pressed once", async (lab) => {
    await clearHold(lab);
    world(lab, { keylab: { login: { sso: [], sendCode: { quietVendor: true } } } });
    const out = await driveSignin(lab, EMAIL, { route: "email" });
    assert.equal(lab.server.clicks("send-code").length, 1);
    assert.ok(!lines(out).some((l) => /captcha/.test(l)), JSON.stringify(lines(out)));
    assert.equal(out.status, "stopped", "no code arrives in the lab");
    await clearHold(lab);
  }, { timeout: 180000 });
});
