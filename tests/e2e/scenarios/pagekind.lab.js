// The one page classifier: pageKindOf(url, recipe, screen) in extension/engine.js. The address gives a first answer
// (urlSays, what background.js urlKind is), and what is on screen (describeLayers) confirms or overrules it. Each case is
// an address AND a screen, in a real Chromium; every miss on a live site becomes a row here.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { describe, it, before, after } = require("node:test");

const root = path.resolve(__dirname, "../../..");
const engine = fs.readFileSync(path.join(root, "extension/engine.js"), "utf8");
const ctx = vm.createContext({ URL, console });
vm.runInContext(engine, ctx);
const urlSays = vm.runInContext("urlSays", ctx), pageKindOf = vm.runInContext("pageKindOf", ctx);

const nav = "<nav><a href='#'>Home</a><a href='#'>Settings</a></nav>";
const keys = nav + "<main><h1>API Keys</h1><button>Create API Key</button><table><tr><td>ci</td></tr></table></main>";
const dlg = (inner) => `<div role="dialog" aria-modal="true" style="position:fixed;inset:20%;background:#fff">${inner}</div>`;
const A = "https://app.example.com";
const CASES = [
  // the address is the best evidence
  ["Google, still blank", "provider", "https://accounts.google.com/v3/signin", ""],
  ["Google, whatever it says", "provider", "https://accounts.google.com/v3/signin", "<h1>Welcome to Example</h1>"],
  ["GitHub authorize page", "provider", "https://github.com/login/oauth/authorize", "<h1>Authorize Example</h1>"],
  ["an OAuth callback, blank", "login", A + "/auth/sso-callback", ""],
  ["an OAuth callback that says it is signing in", "login", A + "/sso-callback", "<p>Signing you in</p>"],
  ["a /login page that has not drawn", "login", A + "/login", ""],
  ["a first-time path, not drawn yet", "onboarding", A + "/onboarding", ""],
  ["a terms path, not drawn yet", "terms", A + "/accept-terms", ""],
  // the screen is the best evidence
  ["keys page", "keys", A + "/dashboard/keys", keys],
  ["keys page + privacy dialog", "terms", A + "/dashboard/keys", keys + dlg("<h2>Privacy Policy</h2><p>Please review and accept our Privacy Policy.</p><button>Accept and continue</button>")],
  ["keys page + region dialog", "onboarding", A + "/dashboard/keys", keys + dlg("<h2>Set Default Region</h2><button>Cancel</button><button>Save</button>")],
  ["keys page + welcome panel", "onboarding", A + "/dashboard/keys", keys + "<section><h2>Welcome to Example</h2><p>Create your first inbox.</p><input><button>Create inbox</button></section>"],
  ["keys page + cookie banner", "keys", A + "/dashboard/keys", keys + dlg("<p>We use cookies. Accept our cookie policy.</p><button>Accept all</button>")],
  ["a sign-in drawn on the keys address", "login", A + "/dashboard/keys", "<h1>Sign in</h1><input type='email'><input type='password'><button>Sign in</button>"],
  ["provider buttons on the root address", "login", A + "/", "<h1>Welcome back</h1><button>Continue with Google</button>"],
  ["an app page with a Continue with GitHub integration button", "app", A + "/integrations", nav + "<main><h1>Integrations</h1><button>Continue with GitHub</button></main>"],
  ["verify your email, plain address", "verify-email", A + "/home", "<h1>Check your email</h1><p>We sent a link to verify your email address.</p>"],
  ["2FA, plain address", "two-factor", A + "/home", "<h1>Two-factor authentication</h1><input autocomplete='one-time-code'><button>Verify</button>"],
  ["a card wall on the keys address", "paywall", A + "/keys", "<h1>Add a payment method</h1><input autocomplete='cc-number'>"],
  ["waitlist", "blocked", A + "/home", "<h1>You're on the waitlist</h1>"],
  ["bot check on a login address", "bot-check", A + "/login", "<h1>Verify you are human</h1>"],
  // they disagree
  ["sign-up path, but it wants a last name", "missing-field", "https://accounts.example.com/sign-up/continue", "<h1>Fill in missing fields</h1><label>Last name<input></label><button>Continue</button>"],
  ["login path with 'Welcome to X' and an email box", "login", A + "/login", "<h1>Welcome to Example</h1><input type='email'><button>Continue</button>"],
  ["/settings/oauth is a normal page", "app", A + "/settings/oauth", nav + "<main><h1>OAuth applications</h1><button>New application</button></main>"],
  ["/settings/oauth showing API keys", "keys", A + "/settings/oauth", keys],
  ["docs about logging in", "app", A + "/docs/login", nav + "<main><h1>How to log in from the CLI</h1><p>Run the login command.</p></main>"],
  ["survey results is not onboarding", "app", A + "/project/survey", nav + "<main><h1>Survey responses</h1><table><tr><td>42</td></tr></table></main>"],
  ["a role picker on its first-time path", "onboarding", A + "/onboarding", "<p>Step 1 of 3</p><h1>What kind of work do you do?</h1><button>Engineering</button>"],
  ["a first-time path with wording we don't know", "onboarding", A + "/welcome", "<h1>Pick your vibe</h1><button>Calm</button>"],
  ["some ordinary page", "app", A + "/usage", nav + "<main><h1>Usage</h1><p>42 requests</p></main>"],
];

let pw = null;
try { pw = require("playwright"); if (!fs.existsSync(pw.chromium.executablePath())) pw = null; } catch (_) { pw = null; }

describe("one classifier: the address and the screen together", () => {
  let browser, page;
  before(async () => { if (pw) { browser = await pw.chromium.launch(); page = await browser.newPage(); } });
  after(async () => { if (browser) await browser.close(); });
  for (const [name, want, url, html] of CASES) {
    it(`${name} -> ${want}`, async (t) => {
      if (!pw) return t.skip("no Playwright Chromium");
      await page.setContent(`<!doctype html><body>${html}</body>`);
      const screen = await page.evaluate(`(() => { ${engine}\n; return describeLayers(); })()`);
      assert.equal(pageKindOf(url, null, screen), want);
    });
  }
  it("with no screen to read, it says what the address says, on all the labelled addresses from real runs", () => {
    const rows = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/page-kinds.json"), "utf8")).pages;
    assert.ok(rows.length >= 80);
    for (const [url] of rows) {
      const u = urlSays(url, null);
      assert.equal(pageKindOf(url, null, null), u === "setup" ? "onboarding" : u, url);
    }
  });
});
