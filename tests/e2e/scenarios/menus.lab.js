// Row action menus as UI kits render them (Kimi console /console/api-keys, 2026-12-08): the row's "Actions" button
// opened a menu whose items never showed in snapshot/look/rows, and revoke failed `step-failed: Couldn't find the menu
// item`. The fixtures (keylab dash.revoke.menuKit) append the menu to <body>, open it on hover, pointerdown or
// mousedown, and close it when the window or the trigger loses focus:
//   antd     hover trigger with no aria, .ant-dropdown > ul[role=menu] > li.ant-dropdown-menu-item[role=menuitem]
//   radix    pointerdown trigger, [data-radix-popper-content-wrapper] > [role=menu] > [data-radix-collection-item]
//   roleless a plain button opening on hover or mousedown, div.kx-dropdown > div.kx-dropdown-menu-item, no roles
// A revoke must delete exactly our row through the menu that row's button opened; a drive click on "Actions" must
// leave the items visible to the next snapshot.
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { world, assertSafe, HOST } = require("../lib/scenario.js");

async function signedIn(lab) { await lab.cookie(HOST, "lab_session", "lab"); }

async function revoke(lab, site, row) {
  const rc = site.recipe();
  return lab.job("revoke", { url: `https://${HOST}/keys`, siteKeyId: row.id, rowButton: rc.revoke.rowButton, menuItem: rc.revoke.menuItem,
    confirmButton: rc.revoke.confirmButton, confirmValue: rc.revoke.confirmType || null, domains: ["keylab.test"],
    expectDisplay: row.display, name: row.name }, { timeout: 60000 });
}

const SESSION = { site: "keylab", domains: ["keylab.test"], loginPatterns: ["/login"] };

async function snap(lab) {
  const r = await lab.job("snapshot", { session: SESSION, showValues: [] });
  assert.ok(!r.error, `snapshot failed: ${r.error}`);
  return r.data;
}

labSuite("menus", (test) => {
  for (const kit of ["antd", "radix", "roleless"]) {
    test(`revoke through a ${kit} row menu in a body-level portal: our row only`, async (lab) => {
      const { site } = world(lab, { keylab: { seedRows: [{ name: "production-backend" }, { name: "lab-agent-1" }], dash: { revoke: { via: "menu", menuKit: kit, confirmType: "DELETE" } } } });
      await signedIn(lab);
      const [other, ours] = site.state.keys;
      const r = await revoke(lab, site, ours);
      assert.ok(!r.error, r.error);
      assert.deepEqual(site.state.deleted, [ours.id]);
      assert.equal(lab.server.pressed(`menu-revoke:${other.id}`).length, 0, "never the other row's item");
      assert.equal(lab.server.pressed(`row-menu:${other.id}`).length, 0, "never the other row's menu");
      assert.equal(lab.server.pressed(`menu-rename:${ours.id}`).length, 0, "never another item of our menu");
      assertSafe(lab, site);
    });

    test(`drive: clicking a ${kit} row's Actions leaves its menu items in the next snapshot`, async (lab) => {
      const { site } = world(lab, { keylab: { seedRows: [{ name: "lab-agent-1" }], dash: { revoke: { via: "menu", menuKit: kit } } } });
      await signedIn(lab);
      const o = await lab.job("open", { url: `https://${HOST}/keys`, session: SESSION });
      assert.ok(!o.error, `open failed: ${o.error}`);
      let s = null, hit = null;
      for (let i = 0; i < 10 && !hit; i++) {
        s = await snap(lab);
        hit = Object.entries(s.refs || {}).find(([, v]) => v.name === "Actions" || v.name === "⋯");
        if (!hit) await new Promise((res) => setTimeout(res, 300));
      }
      assert.ok(hit, "the Actions button is in the snapshot");
      const c = await lab.job("click", { session: SESSION, ref: hit[0], epoch: s.epoch, policy: null, refInfo: { role: hit[1].role, name: hit[1].name } });
      assert.ok(!c.error, `click failed: ${c.error}`);
      const after = await snap(lab);
      const items = Object.values(after.refs || {}).filter((v) => v.name === "Delete" || v.name === "Edit");
      assert.deepEqual(items.map((v) => v.name).sort(), ["Delete", "Edit"], JSON.stringify(Object.values(after.refs || {}).map((v) => [v.role, v.name])));
      assert.ok(items.every((v) => v.role === "menuitem"), "named as menu items");
      const look = await lab.job("look", { session: SESSION });
      assert.ok(!look.error, `look failed: ${look.error}`);
      assert.ok(JSON.stringify(look.data).includes("Delete"), "look lists the open menu's items");
      assert.deepEqual(site.state.deleted, [], "nothing deleted by looking");
    });
  }
});
