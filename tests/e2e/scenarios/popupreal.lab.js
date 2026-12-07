// Chrome's own popup blocker (2026-12-08): a browser started without Playwright's switches (labSuite opts
// {backgrounding: true}: no --disable-popup-blocking), as a person's Chrome. Keystand's press on the site's provider
// button is a page-level click without a user gesture, so the site's window.open is blocked by Chrome itself: the run
// stops with popup-blocked (the human presses the button, or allows pop-ups for the site), and nothing else is pressed.
// Fixtures: tests/e2e/lib/fixtures/keylab.js (/app), providers.js.
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, world, driveSignin, lines, assertSafe, HOST } = require("../lib/scenario.js");

labSuite("sign-in popup, Chrome's own popup blocker", (test) => {
  test("a scripted press on the site's provider button: Chrome blocks the popup, the run says popup-blocked", async (lab) => {
    world(lab, { google: { rowMode: "pointer", callback: `https://${HOST}/auth/popup-callback` } });
    const out = await driveSignin(lab, POLICY.signIn, { url: `https://${HOST}/app` });
    assert.equal(out.status, "stopped");
    assert.deepEqual(lines(out), ["signin: sso stopped (popup-blocked)"]);
    assert.deepEqual(out.tab && out.tab.events, ["popup-blocked"]);
    assert.equal(lab.server.clicks("pop-google").length, 1, "pressed once, never again");
    assert.equal(lab.server.clicks("pop-google").filter((e) => e.trusted).length, 0, "never trusted input on the site's button");
    const tabs = await lab.sw.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.url || t.pendingUrl || ""));
    assert.ok(!tabs.some((u) => u.includes("accounts.google.com")), `no provider window: ${JSON.stringify(tabs)}`);
    assertSafe(lab, null, { never: ["pop-github", "g-row-0"] });
  });
}, { backgrounding: true });
