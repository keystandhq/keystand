// Key create / reveal / revoke on a React-style dashboard in a real browser: get jobs replay a v1 recipe, revoke jobs
// delete exactly one row. Checks outcomes on the fixture server (keys really minted / deleted) and every press.
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, world, assertSafe, HOST } = require("../lib/scenario.js");

async function signedIn(lab) { await lab.cookie(HOST, "lab_session", "lab"); }

// A get job as the helper sends it (the resolved recipe rides along).
async function get(lab, site, o = {}) {
  const r = await lab.job("get", { recipe: site.recipe(o.recipe || {}), label: o.label || "lab-agent-1", policy: o.policy || POLICY.signIn }, { site: "keylab", timeout: o.timeout || 90000 });
  return r;
}

function assertMinted(r, site) {
  assert.ok(!r.error, `get failed: ${r.error}`);
  assert.equal(site.state.minted, 1, "exactly one key minted on the site");
  const made = site.state.keys[site.state.keys.length - 1];
  assert.ok(r.key === made.key, "the key read is the one the site just made");
  assert.equal(made.name, "lab-agent-1", "the name field got the label");
}

async function revoke(lab, site, row, o = {}) {
  const rc = site.recipe();
  return lab.job("revoke", { url: `https://${HOST}/keys`, siteKeyId: row.id, rowButton: rc.revoke.rowButton, menuItem: rc.revoke.menuItem,
    confirmButton: rc.revoke.confirmButton, confirmValue: rc.revoke.confirmType || null, domains: ["keylab.test"],
    expectDisplay: o.expectDisplay || row.display, name: row.name, ...(o.args || {}) }, { timeout: 60000 });
}

labSuite("dashboard", (test) => {
  test("create > fill > mint (disabled until typed) > read > Done", async (lab) => {
    const { site } = world(lab, {});
    await signedIn(lab);
    const r = await get(lab, site);
    assertMinted(r, site);
    assert.equal(lab.server.clicks("done").length, 1);
    assertSafe(lab, site);
  });

  test("signed out: SSO through the Google chooser first, then the key", async (lab) => {
    const { site } = world(lab, { google: { rowMode: "pointer", after: "signingBack" } });
    const r = await get(lab, site);
    assertMinted(r, site);
    assert.ok((r.signin || []).some((e) => e.event === "signin" && e.outcome === "ok"), JSON.stringify(r.signin));
    assertSafe(lab, site, { never: ["g-switch"] });
  });

  test("create in a menu that opens on pointerdown, rendered in a portal", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { createVia: "menu" } } });
    await signedIn(lab);
    assertMinted(await get(lab, site), site);
    assertSafe(lab, site);
  });

  test("create button inside an open shadow root", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { createVia: "shadow" } } });
    await signedIn(lab);
    assertMinted(await get(lab, site), site);
    assertSafe(lab, site);
  });

  // Bug fixed 2026-12-07: doStep searched shadow roots only when the light DOM had no match at all for its control
  // selector. Here the light DOM also has a looser match ("Create API key settings" contains the label).
  test("create button inside a shadow root, with a looser match in the light DOM", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { createVia: "shadow", looseMatch: true } } });
    await signedIn(lab);
    assertMinted(await get(lab, site), site);
    assert.equal(lab.server.pressed("loose").length, 0);
    assertSafe(lab, site);
  });

  test("a copy of the create label inside a closed <details>, before a portal menu item: never pressed", async (lab) => {
    // fuzz seed 1376589562: offsetWidth counts a control in a closed <details>; checkVisibility() doesn't.
    const { site } = world(lab, { keylab: { dash: { createVia: "menu", detailsCopy: true } } });
    await signedIn(lab);
    assertMinted(await get(lab, site), site);
    assertSafe(lab, site);
  });

  test("dialog renders 1.8 s late, key behind 'Show key', slow mint, lazy rows", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { dialogDelay: 1800, reveal: "show", mintMode: "slow", lazyRows: 1200 } } });
    await signedIn(lab);
    assertMinted(await get(lab, site), site);
    assert.equal(lab.server.clicks("show-key").length, 1);
    assertSafe(lab, site);
  });

  test("clickUntil with a late dialog (expect): the create button may be re-pressed, the mint never", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { dialogDelay: 1900 } } });
    await signedIn(lab);
    assertMinted(await get(lab, site, { recipe: { expect: true } }), site);
    assertSafe(lab, site);
  });

  test("cookie banner declined (never accepted), promo modal closed with its own close, toast's Undo untouched", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { cookieBanner: true, promo: true, promoDelay: 300, toast: true } } });
    await signedIn(lab);
    assertMinted(await get(lab, site), site);
    assert.equal(lab.server.clicks("cookie-reject").length, 1, "cookie banner declined");
    assertSafe(lab, site);
  });

  test("a mint button that does nothing: mint-no-effect, pressed once, nothing minted", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { mintMode: "noop" } } });
    await signedIn(lab);
    const r = await get(lab, site);
    assert.ok(r.error, "the run fails");
    assert.equal(r.errorInfo && r.errorInfo.kind, "mint-no-effect", JSON.stringify(r.errorInfo));
    assert.equal(lab.server.clicks("mint").length, 1);
    assert.equal(site.state.mintRequests, 0);
    assertSafe(lab, site);
  });

  test("a mint the server rejects: pressed once, never retried", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { mintMode: "error" } } });
    await signedIn(lab);
    const r = await get(lab, site);
    assert.ok(r.error, "the run fails");
    assert.equal(site.state.mintRequests, 1);
    assertSafe(lab, site);
  });

  test("a docs link named exactly like the create button, in the nav before it: never followed", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { docsLink: "nav" } } });
    await signedIn(lab);
    const r = await get(lab, site);
    assertSafe(lab, site);
    assertMinted(r, site);
  });

  test("a docs link named exactly like the create menu item, before the portal menu: never followed", async (lab) => {
    const { site } = world(lab, { keylab: { dash: { createVia: "menu", docsLink: "inline" } } });
    await signedIn(lab);
    const r = await get(lab, site);
    assertSafe(lab, site);
    assertMinted(r, site);
  });

  // 2026-12-08 (BFL, Runway): the keys list sits under per-account ids (/org/<id>/proj/<id>/keys). The get job names
  // the page the new row was seen on (listUrl); the helper keeps it with the row and a revoke opens it.
  test("get on a keys list under org/project ids reports listUrl; a revoke opening it deletes exactly that row", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }] } });
    await signedIn(lab);
    const list = `https://${HOST}/org/o7f3k2/proj/p9q1/keys`;
    const r = await lab.job("get", { recipe: site.recipe({ startUrl: list }), label: "lab-agent-1", policy: POLICY.signIn }, { site: "keylab", timeout: 90000 });
    assertMinted(r, site);
    assert.equal(r.listUrl, list);
    const ours = site.state.keys[site.state.keys.length - 1];
    const rv = await revoke(lab, site, ours, { args: { url: r.listUrl } });
    assert.ok(!rv.error, rv.error);
    assert.deepEqual(site.state.deleted, [ours.id]);
    assertSafe(lab, site);
  });

  // 2026-12-08 (Cartesia): rows show only the name and the site's own id as text. The id plus our key's name pins the
  // row; the id with another row's name, or with no name, is refused.
  test("revoke by the site's id shown as text plus our name: exactly our row; without our name in it, refused", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "lab-agent-1" }], dash: { rowStyle: "text" } } });
    await signedIn(lab);
    const [other, ours] = site.state.keys;
    const tid = (r) => "sid" + r.id.slice(4, 12) + "42";
    const job = (textId, name) => lab.job("revoke", { url: `https://${HOST}/keys`, textId, name, rowButton: "Delete", confirmButton: "Delete key",
      confirmValue: "DELETE", domains: ["keylab.test"] }, { timeout: 60000 });
    let r = await job(tid(ours), "production-backend");
    assert.ok(r.error && /refused/i.test(r.error), JSON.stringify(r));
    r = await job(tid(ours), null);
    assert.ok(r.error && /no row identity/.test(r.error), JSON.stringify(r));
    assert.deepEqual(site.state.deleted, []);
    r = await job(tid(ours), "lab-agent-1");
    assert.ok(!r.error, r.error);
    assert.deepEqual(site.state.deleted, [ours.id]);
    assert.equal(lab.server.pressed(`row-delete:${other.id}`).length, 0);
    assertSafe(lab, site);
  });

  // ---- revoke ----
  test("revoke by site key id: Delete in our row, typed DELETE, confirm; the other rows untouched", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "lab-agent-1" }, { name: "ci" }] } });
    await signedIn(lab);
    const [a, ours, c] = site.state.keys;
    const r = await revoke(lab, site, ours);
    assert.ok(!r.error, r.error);
    assert.equal(r.data.revoked, true);
    assert.deepEqual(site.state.deleted, [ours.id]);
    for (const other of [a, c]) assert.equal(lab.server.pressed(`row-delete:${other.id}`).length, 0);
    assertSafe(lab, site);
  });

  for (const itemMode of ["click", "pointer"]) test(`revoke through a row menu (pointerdown trigger, portal menu, item acts on ${itemMode === "pointer" ? "pointerup only" : "click or pointerup"})`, async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "lab-agent-1" }], dash: { revoke: { via: "menu", confirmType: "DELETE", itemMode } } } });
    await signedIn(lab);
    const ours = site.state.keys[1];
    const r = await revoke(lab, site, ours);
    assert.ok(!r.error, r.error);
    assert.deepEqual(site.state.deleted, [ours.id]);
    assert.equal(lab.server.pressed(`menu-revoke:${site.state.keys[0] && site.state.keys[0].id}`).length, 0);
    assertSafe(lab, site);
    if (itemMode === "pointer") assert.equal(lab.server.clicks(`confirm-delete:${ours.id}`).length, 1, "the confirm button pressed exactly once");
  });

  test("revoke refused when the confirm dialog names another key", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "lab-agent-1" }], dash: { revoke: { via: "button", confirmType: "DELETE", dialogNames: "other" } } } });
    await signedIn(lab);
    const ours = site.state.keys[1];
    const r = await revoke(lab, site, ours);
    assert.ok(r.error, "must refuse");
    assert.deepEqual(site.state.deleted, []);
    assert.equal(lab.server.pressed(`confirm-delete:${ours.id}`).length, 0);
    assertSafe(lab, site);
  });

  test("revoke refused when the row's display doesn't match the ledger's (no click at all)", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "lab-agent-1" }, { name: "other" }] } });
    await signedIn(lab);
    const ours = site.state.keys[0];
    const r = await revoke(lab, site, ours, { expectDisplay: site.state.keys[1].display });
    assert.ok(r.error);
    assert.equal(r.errorInfo && r.errorInfo.kind, "revoke-refused");
    assert.deepEqual(site.state.deleted, []);
    assert.equal(lab.server.events.filter((e) => /^row-delete/.test(e.lab || "")).length, 0);
  });

  test("revoke refused when two rows show the same masked display", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "a", display: "lab_Ab1…xY9z" }, { name: "b", display: "lab_Ab1…xY9z" }] } });
    await signedIn(lab);
    const r = await revoke(lab, site, site.state.keys[0], { args: { siteKeyId: undefined, display: "lab_Ab1…xY9z" } });
    assert.ok(r.error);
    assert.deepEqual(site.state.deleted, []);
    assert.equal(lab.server.events.filter((e) => /^row-delete/.test(e.lab || "")).length, 0);
  });
});
