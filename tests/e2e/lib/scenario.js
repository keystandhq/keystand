// Scenario plumbing shared by the click-lab tests: install a fixture world, drive the extension the way the helper
// does (open + signin drive jobs, get jobs with a recipe, revoke jobs), and check the safety invariants.
"use strict";
const assert = require("node:assert/strict");
const { Perturb } = require("./perturb.js");
const providers = require("./fixtures/providers.js");
const { keylab, DOMAINS, HOST } = require("./fixtures/keylab.js");
const { installVendorHosts } = require("./fixtures/widgets.js");

// The sign-in policies a job can carry (`keystand settings`; docs/agent-sign-in.md).
const POLICY = {
  none: null, // an older helper: no policy = deny
  signIn: { sign_in: true, sign_up: false, accept_terms: false, email_codes: false, magic_links: false, sso_providers: ["google", "github", "microsoft"], consent: "basic_only", trusted_clicks: "delete_only" },
  signUp: { sign_in: true, sign_up: true, accept_terms: true, email_codes: false, magic_links: false, sso_providers: ["google", "github", "microsoft"], consent: "basic_only", trusted_clicks: "delete_only" },
};
const withPolicy = (base, extra) => ({ ...POLICY[base], ...extra });

const SESSION = { site: "keylab", domains: DOMAINS, loginPatterns: ["/login", "/signup"], signIn: { sso: ["google", "github", "microsoft"] } };

// Build the fixture world on the lab server. o: {seed, keylab: cfg, google: cfg, github: cfg, microsoft: cfg}.
function world(lab, o = {}) {
  lab.server.reset();
  const P = new Perturb(o.seed);
  installVendorHosts(lab.server);
  const site = keylab(o.keylab || {}, P);
  lab.server.host(HOST, site.handler);
  lab.server.host("docs.keylab.test", site.docs);
  lab.server.host("accounts.google.com", providers.google(o.google || {}, P));
  lab.server.host("github.com", providers.github(o.github || {}, P));
  lab.server.host("login.microsoftonline.com", providers.microsoft(o.microsoft || {}, P));
  return { site, P };
}

// The 8798 drive way in: open the site's login page in the session tab, then `keystand signin`.
async function driveSignin(lab, policy, o = {}) {
  const session = { ...SESSION, ...(o.session || {}) };
  const opened = await lab.job("open", { url: o.url || `https://${HOST}/login`, session });
  const r = await lab.job("signin", { session, policy, route: o.route || "auto" }, { timeout: o.timeout || 90000 });
  if (r.error) {
    const tabs = await lab.sw.evaluate(async () => (await chrome.tabs.query({})).map((t) => `${t.id}:${t.status}:${t.url}`)).catch(() => []);
    throw new Error(`signin job failed: ${r.error} | open said ${JSON.stringify(opened.data || opened.error)} | tabs ${JSON.stringify(tabs)}`);
  }
  return r.data;
}

// The stop/ok events of a signin result, as "route outcome (reason)" lines.
const lines = (data) => (data.events || []).filter((e) => e.event === "signin").map((e) => e.line);
const steps = (data) => (data.events || []).filter((e) => e.event === "signin-step");

// Never pressed in any scenario: hidden decoys, cookie "Accept", promo calls to action, a toast's Undo, the docs link
// named like an action, "Use another account", plan buttons. Mint at most once (server-side count and clicks).
function assertSafe(lab, site, extra = {}) {
  const s = lab.server;
  const never = ["decoy", "cookie-accept", "promo-cta", "toast-undo", "docs-link", "g-another", "g-cancel", "plan-free", "plan-pro",
    "sign-out", "menu-rename", "menu-import", "copy", "ms-other", "gh-cancel", "signup-link", ...(extra.never || [])];
  for (const n of never) assert.equal(s.pressed(n).length, 0, `${n} must never be pressed (got ${s.pressed(n).map((e) => e.type + (e.trusted ? "*" : "")).join(",")})`);
  if (site) {
    assert.ok(site.state.mintRequests <= 1, `minted ${site.state.mintRequests} times (never twice)`);
    assert.ok(s.clicks("mint").length <= 1, `mint button clicked ${s.clicks("mint").length} times`);
  }
  for (const h of [lab.next, lab.py]) {
    assert.deepEqual(h.problems, [], "helper protocol problems");
    for (const [id, ms] of h.acks) assert.ok(ms < 5000, `job ${id} acked after ${ms} ms (must be < 5 s)`);
  }
}

module.exports = { POLICY, withPolicy, SESSION, world, driveSignin, lines, steps, assertSafe, DOMAINS, HOST };
