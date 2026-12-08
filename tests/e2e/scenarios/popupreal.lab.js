// Chrome's own popup blocker (2026-12-08): a browser started without Playwright's switches (labSuite opts
// {backgrounding: true}: no --disable-popup-blocking), as a person's Chrome. Keystand's press on the site's provider
// button is a page-level click without a user gesture, so the site's window.open is blocked by Chrome itself: the run
// stops with popup-blocked, and nothing else is pressed. Two ways past it, both tested here against the real blocker:
// - sso_popups = on (a human's setting): pop-ups allowed for the site's exact origin for the one press, then Chrome's
//   setting is put back (chrome.contentSettings.popups; docs/agent-sign-in.md "Popup sign-in");
// - the human presses the provider button (a real gesture, so Chrome opens the popup) and `keystand signin` adopts the
//   open popup and picks the account in it.
// Fixtures: tests/e2e/lib/fixtures/keylab.js (/app, /auth/popup-callback), providers.js.
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, withPolicy, SESSION, world, driveSignin, lines, assertSafe, HOST } = require("../lib/scenario.js");

const CALLBACK = `https://${HOST}/auth/popup-callback`;
const popupWorld = (lab) => world(lab, { google: { rowMode: "pointer", callback: CALLBACK } });
const providerTabs = (lab) => lab.sw.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.url || t.pendingUrl || "").filter((u) => u.includes("accounts.google.com")));
// Chrome's pop-up setting for the site, as the extension reads it (block = Chrome's default in a fresh profile).
const popupSetting = (lab) => lab.sw.evaluate(async (h) => (await chrome.contentSettings.popups.get({ primaryUrl: `https://${h}/` })).setting, HOST);
const appPage = (lab) => lab.ctx.pages().find((p) => p.url().startsWith(`https://${HOST}/app`));
const signedIn = async (lab) => { const p = appPage(lab); return !!p && !(await p.evaluate(() => !!document.getElementById("lab-login"))); };

labSuite("sign-in popup, Chrome's own popup blocker", (test) => {
  test("a scripted press on the site's provider button: Chrome blocks the popup, the run says popup-blocked", async (lab) => {
    popupWorld(lab);
    const out = await driveSignin(lab, POLICY.signIn, { url: `https://${HOST}/app` });
    assert.equal(out.status, "stopped");
    assert.deepEqual(lines(out), ["signin: sso stopped (popup-blocked)"]);
    assert.deepEqual(out.tab && out.tab.events, ["popup-blocked"]);
    assert.equal(lab.server.clicks("pop-google").length, 1, "pressed once, never again");
    assert.equal(lab.server.clicks("pop-google").filter((e) => e.trusted).length, 0, "never trusted input on the site's button");
    assert.deepEqual(await providerTabs(lab), [], "no provider window");
    assert.equal(await popupSetting(lab), "block", "the setting off: Chrome's pop-up setting untouched");
    assertSafe(lab, null, { never: ["pop-github", "g-row-0"] });
  });

  test("sso_popups on: the same scripted press opens the popup (allowed for that press only), the chooser signs in, Chrome's setting is back", async (lab) => {
    popupWorld(lab);
    assert.equal(await popupSetting(lab), "block");
    const out = await driveSignin(lab, withPolicy("signIn", { sso_popups: "on" }), { url: `https://${HOST}/app` });
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.deepEqual(lines(out), ["signin: sso ok"]);
    assert.ok(out.tab.events.includes("popup-opened") && !out.tab.events.includes("popup-blocked"), JSON.stringify(out.tab));
    assert.equal(lab.server.clicks("pop-google").length, 1, "pressed once");
    assert.equal(lab.server.clicks("pop-google").filter((e) => e.trusted).length, 0, "still never trusted input on the site's button");
    assert.equal(lab.server.ev("g-row-0", "pointerup").length, 1, "the profile's row, once, in the popup");
    assert.ok(await signedIn(lab), "the modal is gone: signed in");
    assert.equal(await popupSetting(lab), "block", "the pop-up rule is gone again");
    const left = await lab.sw.evaluate(async () => (await chrome.storage.local.get("popupRule")).popupRule || null);
    assert.equal(left, null, "no restore record left");
    assert.deepEqual(await providerTabs(lab), [], "no provider window left open");
    assertSafe(lab, null, { never: ["pop-github"] });
  });

  test("the human presses the provider button (Chrome opens the popup): keystand signin adopts it and picks the account", async (lab) => {
    popupWorld(lab);
    const session = { ...SESSION, signIn: { sso: ["google"] } };
    await lab.job("open", { url: `https://${HOST}/app`, session });
    const page = appPage(lab);
    assert.ok(page, "the session tab");
    const popup = lab.ctx.waitForEvent("page", { timeout: 15000 });
    await page.click("[data-lab=pop-google]"); // a real press: a user gesture, so Chrome lets window.open through
    const p = await popup;
    await p.waitForURL(/accounts\.google\.com/, { timeout: 15000 });
    assert.equal(lab.server.ev("g-row-0", "pointerup").length, 0, "nothing pressed in the popup yet");
    const r = await lab.job("signin", { session, policy: POLICY.signIn, route: "auto" }, { timeout: 90000 });
    assert.ok(!r.error, r.error);
    const out = r.data;
    assert.equal(out.status, "ok", JSON.stringify(out.events));
    assert.deepEqual(lines(out), ["signin: sso ok"]);
    assert.ok(out.tab.events.includes("popup-adopted") && out.tab.events.includes("popup-closed"), JSON.stringify(out.tab));
    assert.equal(lab.server.clicks("pop-google").length, 1, "only the human's press on the site's button");
    assert.equal(lab.server.ev("g-row-0", "pointerup").length, 1, "the profile's row, once, in the adopted popup");
    assert.ok(await signedIn(lab), "the modal is gone: signed in");
    assert.equal(await popupSetting(lab), "block", "no pop-up rule was needed");
    assertSafe(lab, null, { never: ["pop-github"] });
  });
}, { backgrounding: true });
