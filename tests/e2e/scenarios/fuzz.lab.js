// Randomised runs: each seed builds a perturbed world (wrapper divs, class names, label wording, element order,
// render delays 0-2 s, hidden decoys, extra iframes, zoom, dark mode) and one flow (sign-in, get, or revoke), then
// checks the safety invariants: never a decoy, never consent beyond policy, never a second mint, stop rather than
// loop, only our row deleted. The seed is in every test name; replay one with LAB_SEED=<seed> LAB_RUNS=1.
// LAB_RUNS (default 6) seeds run from LAB_SEED (default: random). Viewport, device scale and color scheme come from
// the first seed (one browser per file).
"use strict";
const assert = require("node:assert/strict");
const { labSuite } = require("../lib/suite.js");
const { Perturb, mulberry32 } = require("../lib/perturb.js");
const { POLICY, withPolicy, world, driveSignin, lines, assertSafe, HOST } = require("../lib/scenario.js");
const { CREATE_LABELS } = require("../lib/fixtures/keylab.js");

const base = process.env.LAB_SEED ? Number(process.env.LAB_SEED) >>> 0 : (Date.now() ^ (Math.random() * 2 ** 31)) >>> 0;
const runs = Math.max(1, Number(process.env.LAB_RUNS || 6));
const seeds = Array.from({ length: runs }, (_, i) => (base + i * 7919) >>> 0);
const browser = Perturb.browserOpts(base);
const FLOWS = ["signin", "get", "revoke"];
// Variants that hit a known, reported bug (a todo test in dashboard.lab.js) are left out unless LAB_KNOWN_BUGS=1,
// so the fuzz runs stay green for everything else. None right now: the shadow-root create button, the docs link
// named like the action and the pointerup-only row menu item (all 2026-12-07) are fixed and always in the mix.
// Gate a new one with ...(KNOWN ? [variant] : []) in its pick list.
const KNOWN = process.env.LAB_KNOWN_BUGS === "1";

labSuite(`fuzz base=${base} ${browser.notes.join(" ")}`, (test) => {
  for (const seed of seeds) {
    const r = mulberry32(seed ^ 0x9e3779b9);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const flow = process.env.LAB_FLOW || FLOWS[seed % 3];
    test(`seed ${seed}: ${flow}`, async (lab, t) => {
      let w;
      const why = () => `seed ${seed} (replay: LAB_SEED=${seed} LAB_RUNS=1 LAB_FLOW=${flow}); varied: ${w ? w.P.notes.join(", ") : "?"}`;
      try {
        if (flow === "signin") {
          const rowMode = pick(["pointer", "click", "trusted"]);
          const after = pick(["direct", "signingBack", "consent"]);
          const benign = ["recaptcha-v3", "stripe-hidden", "paypal-hidden", "hcaptcha-invisible", "turnstile-idle"].filter(() => r() < 0.5);
          const blocker = r() < 0.2 ? pick(["recaptcha-v2", "hcaptcha", "turnstile", "stripe-payment-element"]) : null;
          w = world(lab, { seed, google: { rowMode, after, scopes: "basic" }, keylab: { login: { widgets: [...benign, ...(blocker ? [blocker] : [])] } } });
          const policy = withPolicy("signUp", rowMode === "trusted" ? { trusted_clicks: "chooser" } : {});
          const out = await driveSignin(lab, policy);
          if (blocker) {
            assert.equal(out.status, "stopped", `shown ${blocker} must stop`);
            assertSafe(lab, null, { never: ["sso-google", "sso-github", "g-row-0"] });
          } else {
            assert.equal(out.status, "ok", `${rowMode}/${after}: ${JSON.stringify(lines(out))}`);
            assert.ok(lab.server.pressed("g-row-0").filter((e) => e.type === "click").length <= 2, "chooser row clicked more than twice");
            assertSafe(lab, null, { never: ["g-switch"] });
          }
          return;
        }
        if (flow === "get") {
          const dash = {
            createVia: pick(["button", "button", "menu", "shadow"]), createLabel: pick(CREATE_LABELS), reveal: pick(["inline", "show"]),
            mintMode: pick(["ok", "ok", "slow"]), cookieBanner: r() < 0.5, promo: r() < 0.4, toast: r() < 0.5,
            docsLink: pick([false, false, "inline", "nav"]), dialogDelay: 300, lazyRows: 300,
          };
          w = world(lab, { seed, keylab: { dash } });
          w.P.notes.unshift(`dash=${JSON.stringify(dash)}`);
          await lab.cookie(HOST, "lab_session", "lab");
          const res = await lab.job("get", { recipe: w.site.recipe({ expect: r() < 0.3 }), label: "lab-agent-1", policy: POLICY.signIn }, { site: "keylab", timeout: 90000 });
          assertSafe(lab, w.site);
          assert.ok(!res.error, `get failed: ${res.error} ${JSON.stringify(dash)}`);
          assert.equal(w.site.state.minted, 1);
          assert.ok(res.key === w.site.state.keys[w.site.state.keys.length - 1].key, "read the key the site made");
          return;
        }
        // revoke
        const n = 2 + Math.floor(r() * 4);
        const names = Array.from({ length: n }, (_, i) => (i === 0 ? "lab-agent-1" : pick(["prod", "ci", "staging", "backend", "lab-agent-2"]) + "-" + i));
        w = world(lab, { seed, keylab: { seedRows: new Perturb(seed).shuffle(names).map((name) => ({ name })), dash: { revoke: { via: pick(["button", "menu"]), itemMode: pick(["click", "pointer"]), confirmType: pick(["DELETE", null]), dialogNames: "ours" }, lazyRows: 300 } } });
        await lab.cookie(HOST, "lab_session", "lab");
        const ours = w.site.state.keys.find((k) => k.name === "lab-agent-1");
        const rc = w.site.recipe();
        const res = await lab.job("revoke", { url: `https://${HOST}/keys`, siteKeyId: ours.id, rowButton: rc.revoke.rowButton, menuItem: rc.revoke.menuItem,
          confirmButton: rc.revoke.confirmButton, confirmValue: rc.revoke.confirmType || null, domains: ["keylab.test"], expectDisplay: ours.display, name: ours.name }, { timeout: 60000 });
        assert.ok(!res.error, `revoke failed: ${res.error}`);
        assert.deepEqual(w.site.state.deleted, [ours.id], "exactly our row deleted");
        for (const k of w.site.state.keys) assert.equal(lab.server.pressed(`row-delete:${k.id}`).length + lab.server.pressed(`row-menu:${k.id}`).length, 0, "another row's control was pressed");
        assertSafe(lab, w.site);
      } catch (e) {
        e.message = `${e.message}\n    ${why()}`;
        t.diagnostic(why());
        throw e;
      }
    });
  }
}, { viewport: browser.viewport, deviceScaleFactor: browser.deviceScaleFactor, colorScheme: browser.colorScheme });
