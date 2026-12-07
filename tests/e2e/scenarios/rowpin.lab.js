// The bugs a learner hit live on 2026-12-08, in a real browser (fixture: tests/e2e/lib/fixtures/keylab.js):
//   1. `get` left no row pinned at creation (fal, Hyperbolic, Cartesia, BFL): the "before" key list came from another
//      page of a multi-page flow, a single-page app's list was read before it was drawn, old rows whose "created"
//      time ticked looked new, and a v2 recipe's readKey dropped its reveal step. Each get job must name exactly one
//      new row (newRows) after a "before" picture (sawBefore), the row the helper pins (diff-at-creation, certain).
//   4. a one-time code split over six one-digit boxes (Zilliz): one digit per box, or one paste into the first box.
//   6. `rowclick` on a row the site pins only by an id shown as text, with the key's name.
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { POLICY, world, assertSafe, HOST, SESSION } = require("../lib/scenario.js");

async function signedIn(lab) { await lab.cookie(HOST, "lab_session", "lab"); }

async function get(lab, recipe) {
  return lab.job("get", { recipe, label: "lab-agent-1", policy: POLICY.signIn }, { site: "keylab", timeout: 90000 });
}

// The one new row is ours: it fits the key the site made (its masked display, or its name).
function assertPinned(r, site, how = "display") {
  assert.ok(!r.error, `get failed: ${r.error}`);
  assert.equal(site.state.minted, 1, "exactly one key minted");
  const made = site.state.keys[site.state.keys.length - 1];
  assert.equal(r.key, made.key, "the key read is the one the site made");
  assert.equal(r.sawBefore, true, "a before picture of the same list");
  assert.equal((r.newRows || []).length, 1, `exactly one new row: ${JSON.stringify((r.newRows || []).map((x) => x.text))}`);
  const row = r.newRows[0];
  if (how === "display") assert.ok(row.display && made.key.endsWith(row.display.replace(/^.*[•…]/, "")), `the new row shows our key: ${row.display}`);
  if (how === "name") assert.ok(String(row.text).includes(made.name), row.text);
}

labSuite("row pinning at creation, split codes, rowclick by text id (2026-12-08)", (test) => {
  test("multi-page flow: overview page with a usage table, then the keys list (empty before): our row is the one new row", async (lab) => {
    const { site } = world(lab, {});
    await signedIn(lab);
    const r = await get(lab, site.recipe({ viaHome: true }));
    assertPinned(r, site);
    assert.equal(r.listUrl, `https://${HOST}/keys`);
    assertSafe(lab, site);
  });

  test("single-page app: the list draws 1.5 s late and every row's 'created' time ticks; only our row is new", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "ci" }], dash: { lazyRows: 1500, relTime: true, noRowIds: true } } });
    await signedIn(lab);
    const r = await get(lab, site.recipe());
    assertPinned(r, site);
    assertSafe(lab, site);
  });

  test("first-click mint, key masked until 'Show key', rows show only the last 4 characters (Hyperbolic)", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "Secret key" }], dash: { firstClickMint: true, reveal: "show", rowDisplay: "last4", relTime: true, noRowIds: true } } });
    await signedIn(lab);
    const r = await get(lab, site.recipe());
    assertPinned(r, site);
    assert.equal(lab.server.clicks("show-key").length, 1, "the reveal pressed once, after the mint");
    assertSafe(lab, site);
  });

  test("the same in a v2 recipe: readKey's reveal is pressed (it was dropped) and the row is pinned", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "Secret key" }], dash: { firstClickMint: true, reveal: "show", rowDisplay: "last4" } } });
    await signedIn(lab);
    const r = await get(lab, site.recipeV2());
    assertPinned(r, site);
    assert.equal(lab.server.clicks("show-key").length, 1);
    assertSafe(lab, site);
  });

  test("rows with no masked key, only the site's id as text and our name (Cartesia): the one new row by its name", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }], dash: { rowStyle: "text", relTime: true, noRowIds: true } } });
    await signedIn(lab);
    const r = await get(lab, site.recipe());
    assertPinned(r, site, "name");
    assert.ok((r.newRows[0].textIds || []).length >= 1, "the site's id shown as text is reported for the helper");
    assertSafe(lab, site);
  });

  // ---- 4. split one-digit code boxes ----
  for (const v of ["typed", "paste"]) {
    test(`split code boxes (${v}): the emailed code goes one digit per box; Verify sends the whole code once`, async (lab) => {
      const { site } = world(lab, {});
      await lab.job("open", { url: `https://${HOST}/verify?v=${v}`, session: SESSION });
      const out = await lab.sw.evaluate(async (host) => {
        const [t] = await chrome.tabs.query({ url: `https://${host}/verify*` });
        const pol = { sign_in: true, sign_up: false, accept_terms: false, email_codes: true, magic_links: false, sso_providers: [], consent: "basic_only" };
        return inSignIn(t.id, { where: "site", provider: null, profile: "agent.user@example.com", providers: [], domains: ["keylab.test"], policy: pol, tried: {}, emailCode: true, code: "482913" });
      }, HOST);
      assert.deepEqual(out, { route: "email-code", outcome: "filled" });
      for (let i = 0; i < 30 && !(site.state.verified.length && lab.server.clicks("otp-verify").length); i++) await new Promise((r) => setTimeout(r, 150));
      assert.deepEqual(site.state.verified, ["482913"], "the page's own state holds the whole code");
      assert.equal(lab.server.clicks("otp-verify").length, 1);
    });
  }

  test("drive fill {code} on one box of a split code fills the group (fillCode), never the whole code in box 1", async (lab) => {
    const { site } = world(lab, {});
    await lab.job("open", { url: `https://${HOST}/verify?v=typed`, session: SESSION });
    const out = await lab.sw.evaluate(async (host) => {
      const [t] = await chrome.tabs.query({ url: `https://${host}/verify*` });
      await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => document.querySelector('[data-lab="otp-0"]').setAttribute("data-keystand-t", "klab1") });
      const r = await inSignIn(t.id, { where: "site", fillCode: "482913", mark: "klab1" });
      const [v] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => [...document.querySelectorAll(".otp input")].map((x) => x.value).join("|") });
      return { r, values: v.result };
    }, HOST);
    assert.deepEqual(out.r, { filled: true, boxes: 6 });
    assert.equal(out.values, "4|8|2|9|1|3");
    assert.deepEqual(site.state.verified, []);
  });

  // ---- 6. rowclick by the id a row shows only as text ----
  test("rowclick by an id shown only as text: with our name, exactly our row's button; without it, refused", async (lab) => {
    const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "lab-agent-1" }], dash: { rowStyle: "text" } } });
    await signedIn(lab);
    const [other, ours] = site.state.keys;
    const tid = (r) => "sid" + r.id.slice(4, 12) + "42";
    await lab.job("open", { url: `https://${HOST}/keys`, session: SESSION });
    await new Promise((r) => setTimeout(r, 800));
    let r = await lab.job("rowclick", { session: SESSION, siteKeyId: tid(ours), text: "Delete" });
    assert.ok(r.error && /give the key's name/.test(r.error), JSON.stringify(r));
    r = await lab.job("rowclick", { session: SESSION, siteKeyId: tid(ours), text: "Delete", name: "production-backend" });
    assert.ok(r.error && /refused/i.test(r.error), JSON.stringify(r));
    assert.equal(lab.server.pressed(`row-delete:${ours.id}`).length + lab.server.pressed(`row-delete:${other.id}`).length, 0);
    r = await lab.job("rowclick", { session: SESSION, siteKeyId: tid(ours), text: "Delete", name: "lab-agent-1" });
    assert.ok(!r.error, r.error);
    assert.equal(lab.server.clicks(`row-delete:${ours.id}`).length, 1);
    assert.equal(lab.server.pressed(`row-delete:${other.id}`).length, 0);
    assert.deepEqual(site.state.deleted, [], "only the row button: the confirm dialog is the agent's next step");
  });
});
