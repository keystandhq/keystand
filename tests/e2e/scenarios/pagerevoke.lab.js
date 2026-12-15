// revoke.mode "page" (engine 12) in a real browser: the key's row has a Revoke LINK to a page with one confirm button
// (MapTiler). The job takes the link from the matched row, opens it, checks the page and presses its one button, then
// checks the row is gone on the list. Fixture: tests/e2e/lib/fixtures/keylab.js (dash.revoke.via "page"). Outcomes are
// checked on the fixture server (rows really deleted, buttons really pressed). Skips without a browser (see run.js).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { world, assertSafe, HOST } = require("../lib/scenario.js");

async function signedIn(lab) { await lab.cookie(HOST, "lab_session", "lab"); }

async function revoke(lab, site, row, o = {}) {
  const rc = site.recipe().revoke;
  return lab.job("revoke", { url: `https://${HOST}/keys`, siteKeyId: row.id, mode: rc.mode, rowButton: rc.rowButton, confirmButton: rc.confirmButton,
    confirmPageText: rc.confirmPageText, domains: ["keylab.test"], name: row.name, ...(o.args || {}) }, { timeout: 60000 });
}
const seed = [{ name: "production-backend" }, { name: "lab-agent-1" }, { name: "ci" }];
const world3 = (lab, rv) => world(lab, { keylab: { seedRows: seed, dash: { revoke: { via: "page", ...rv } } } });

labSuite("revoke mode page: a row link opens a confirm page (MapTiler)", (test) => {
  test("our row's own Revoke link, the confirm page checked, its one button pressed; the other rows untouched", async (lab) => {
    const { site } = world3(lab, {});
    await signedIn(lab);
    const [a, ours, c] = site.state.keys;
    const r = await revoke(lab, site, ours);
    assert.ok(!r.error, r.error);
    assert.equal(r.data.revoked, true);
    assert.deepEqual(site.state.deleted, [ours.id]);
    assert.equal(lab.server.pressed(`page-confirm:${ours.id}`).length, 1, "the confirm button pressed exactly once");
    for (const other of [a, c]) assert.equal(lab.server.pressed(`row-revoke:${other.id}`).length, 0);
    assertSafe(lab, site);
  });

  test("a confirm page that names another key is refused; nothing is pressed or deleted", async (lab) => {
    const { site } = world3(lab, { pageShows: "other" });
    await signedIn(lab);
    const ours = site.state.keys[1];
    const r = await revoke(lab, site, ours);
    assert.ok(r.error, "must refuse");
    assert.deepEqual(site.state.deleted, []);
    assert.equal(lab.server.pressed(`page-confirm:${ours.id}`).length, 0);
    assertSafe(lab, site);
  });

  test("no confirm button on the page: a failure, never a success; nothing deleted", async (lab) => {
    const { site } = world3(lab, { pageNoButton: true });
    await signedIn(lab);
    const r = await revoke(lab, site, site.state.keys[1]);
    assert.ok(r.error, "must fail");
    assert.deepEqual(site.state.deleted, []);
    assertSafe(lab, site);
  });

  test("the site ignores the post and the row is still listed: not revoked", async (lab) => {
    const { site } = world3(lab, { keepRow: true });
    await signedIn(lab);
    const ours = site.state.keys[1];
    const r = await revoke(lab, site, ours);
    assert.ok(r.error || r.data.revoked === false, JSON.stringify(r));
    assert.equal(lab.server.pressed(`page-confirm:${ours.id}`).length, 1, "pressed once and never again");
    assertSafe(lab, site);
  });

  test("a site key id no row shows is refused before any link is opened", async (lab) => {
    const { site } = world3(lab, {});
    await signedIn(lab);
    const r = await revoke(lab, site, site.state.keys[1], { args: { siteKeyId: "kid_does_not_exist" } });
    assert.ok(r.error, "must refuse");
    assert.deepEqual(site.state.deleted, []);
    assertSafe(lab, site);
  });
});
