// Which page are we on when a step fails? describeLayers (extension/engine.js) answers with one fixed word, `page`,
// from what is on screen (open dialogs, headings, form fields, buttons), not from the address. Each case is a page a run
// has met, or one the address-only classifier got wrong on 2026-12-16; run in a real Chromium, no extension needed.
// Every miss on a live site becomes a row here.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it, before, after } = require("node:test");

const engine = fs.readFileSync(path.resolve(__dirname, "../../../extension/engine.js"), "utf8");
const keys = "<nav><a href='#'>Settings</a></nav><main><h1>API Keys</h1><button>Create API Key</button><table><tr><td>ci</td></tr></table></main>";
const dlg = (inner) => `<div role="dialog" aria-modal="true" style="position:fixed;inset:20%;background:#fff">${inner}</div>`;
const CASES = [
  ["a keys page with nothing in the way", "keys", keys],
  ["Daytona: privacy policy dialog over the keys page", "terms", keys + dlg("<h2>Privacy Policy</h2><p>To continue using the product, please review and accept our Privacy Policy.</p><button>Accept and continue</button>")],
  ["Daytona: default region dialog over the keys page", "onboarding", keys + dlg("<h2>Set Default Region</h2><p>Your organization needs a default region.</p><button>Cancel</button><button>Save</button>")],
  ["AgentMail: welcome panel on the keys page, not a dialog", "onboarding", keys + "<section><h2>Welcome to AgentMail</h2><p>Create your first inbox. What do you want to name it?</p><input><button>Create inbox</button><button>Or just give me the API key</button></section>"],
  ["AgentMail: sign-up wants a last name", "missing-field", "<h1>Fill in missing fields</h1><p>Please fill in the remaining details to continue.</p><label>Last name<input name='lastName'></label><button>Continue</button>"],
  ["Exa: role picker", "onboarding", "<p>Step 1 of 3</p><h1>What kind of work do you do?</h1><button>Engineering</button><button>Something else</button><button>Skip</button>"],
  ["create an organization", "onboarding", "<h1>Create your organization</h1><input name='org'><button>Continue</button>"],
  ["pick a workspace", "onboarding", "<h1>Select a workspace</h1><button>Personal</button>"],
  ["verify your email", "verify-email", "<h1>Check your email</h1><p>We sent a link to verify your email address.</p><button>Resend</button>"],
  ["two-factor code", "two-factor", "<h1>Two-factor authentication</h1><p>Enter the code from your authenticator app</p><input autocomplete='one-time-code'><button>Verify</button>"],
  ["add a card", "paywall", "<h1>Add a payment method</h1><input autocomplete='cc-number'><button>Start</button>"],
  ["waitlist", "blocked", "<h1>You're on the waitlist</h1><p>We'll let you know when you have access.</p>"],
  ["bot check", "bot-check", "<h1>Verify you are human</h1><p>This may take a few seconds.</p>"],
  ["password sign-in", "login", "<h1>Sign in</h1><input type='email'><input type='password'><button>Sign in</button>"],
  ["provider buttons only", "login", "<h1>Welcome back</h1><button>Continue with Google</button><button>Continue with GitHub</button>"],
  ["settings for OAuth apps is not a sign-in", "unknown", "<nav><a href='#'>Sign out</a></nav><main><h1>OAuth applications</h1><button>New application</button></main>"],
  ["docs about logging in is not a sign-in", "unknown", "<main><h1>How to log in from the CLI</h1><p>Run the login command and follow the prompts.</p></main>"],
  ["survey results are not onboarding", "unknown", "<main><h1>Survey responses</h1><table><tr><td>42</td></tr></table></main>"],
  ["a keys page whose docs mention billing and terms", "keys", keys + "<footer><a href='#'>Terms</a> <a href='#'>Privacy Policy</a> <a href='#'>Add a payment method</a></footer>"],
  ["a cookie banner is not a terms gate", "keys", keys + dlg("<p>We use cookies. Accept our cookie policy and privacy policy to continue.</p><button>Accept all</button><button>Decline</button>")],
  ["a create-key dialog is still the keys page", "keys", keys + dlg("<h2>Create API key</h2><label>Name<input></label><button>Create</button>")],
  ["a hidden terms dialog does not count", "keys", keys + "<div role='dialog' style='display:none'><h2>Accept our terms of service to continue</h2></div>"],
];

let pw = null;
try { pw = require("playwright"); if (!fs.existsSync(pw.chromium.executablePath())) pw = null; } catch (_) { pw = null; }

describe("page state: what page is this, from what is on screen", () => {
  let browser, page;
  before(async () => { if (pw) { browser = await pw.chromium.launch(); page = await browser.newPage(); } });
  after(async () => { if (browser) await browser.close(); });
  for (const [name, want, html] of CASES) {
    it(`${name} -> ${want}`, async (t) => {
      if (!pw) return t.skip("no Playwright Chromium");
      await page.setContent(`<!doctype html><body>${html}</body>`);
      const r = await page.evaluate(`(() => { ${engine}\n; return describeLayers(); })()`);
      assert.equal(r.page, want);
    });
  }
});
