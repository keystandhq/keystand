// The keystand.gmailCode step: the search URL, the code/link extraction, the step mapping (both recipe
// formats), and the lint rules around it (including the per-site emailVerify block).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, readJson, ROOT } from "./_helpers.ts";
import {
  extractGmailCode,
  gmailSearchUrl,
  pickGmailLink,
  pickGmailRow,
  stepOp,
  substituteCode,
} from "../../src/extension/replay.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintV2, type Registry } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";

allowTestRoots();
const REG: Registry = await readJson(`${ROOT}/sites/registry.json`);

Deno.test("gmailSearchUrl: search terms, the account index, and the window", () => {
  // The window is an epoch `after:` (Gmail's newer_than: has no minutes unit), so the URL is
  // time-dependent: assert its shape and that the epoch lands in the asked-for window.
  const now = Math.floor(Date.now() / 1000);
  const epochOf = (u: string) => Number(/after:(\d+)/.exec(u.split("#search/")[1])![1]);
  const q = (u: string) => u.split("#search/")[1];
  assertEquals(gmailSearchUrl({}).split("#search/")[0], "https://mail.google.com/mail/u/0/");
  assert(q(gmailSearchUrl({})).startsWith("in:inbox+-in:spam+-in:trash+after:"));
  assertEquals(
    q(gmailSearchUrl({ from: "clerk", sinceMinutes: 15 })).replace(/after:\d+/, "after:E"),
    "in:inbox+-in:spam+-in:trash+after:E+clerk",
  );
  assertEquals(
    q(gmailSearchUrl({ from: "no reply", sinceMinutes: 90, u: 2 })).replace(/after:\d+/, "after:E"),
    "in:inbox+-in:spam+-in:trash+after:E+no+reply",
  );
  assertEquals(
    gmailSearchUrl({ from: "no reply", sinceMinutes: 90, u: 2 }).split("#search/")[0],
    "https://mail.google.com/mail/u/2/",
  );
  // 15 minutes back, give or take the seconds between the two calls
  const e = epochOf(gmailSearchUrl({ sinceMinutes: 15 }));
  assert(e > now - 15 * 60 - 5 && e <= now - 15 * 60 + 5, `epoch ${e} not ~15 min back of ${now}`);
  assert(epochOf(gmailSearchUrl({ sinceMinutes: 9999 })) <= now - 120 * 60); // clamped to 120 min
  assert(epochOf(gmailSearchUrl({ sinceMinutes: 0 })) >= now - 60); // clamped up to 1 min
  assert(gmailSearchUrl({ u: 99 }).includes("/mail/u/9/"));
});

Deno.test("extractGmailCode: codes near code-ish words, spaced and dashed forms; nothing else", () => {
  assertEquals(extractGmailCode("Your Clerk verification code is 482913."), "482913");
  assertEquals(extractGmailCode("code: 48-29 13"), "482913");
  assertEquals(extractGmailCode("482913 is your Clerk verification code"), "482913");
  assertEquals(extractGmailCode("Your one-time OTP 0042 validates in 10 minutes"), "0042");
  assertEquals(extractGmailCode("passcode 55555555 (expires soon)"), "55555555");
  assertEquals(extractGmailCode("Your API key sk_live_482913 was created"), null); // no code-ish word
  assertEquals(extractGmailCode("Invoice #10234 for $1,234 due soon"), null);
  assertEquals(extractGmailCode(""), null);
});

Deno.test("extractGmailCode: the candidate nearest a code-ish word; upper-case alphanumeric codes; a code then a time", () => {
  assertEquals(
    extractGmailCode("Order 482913 shipped. Your verification code is 771204. Call 5551234 for help"),
    "771204",
  );
  assertEquals(extractGmailCode("Here's your one-time sign-in code 615204 Use the code to sign in."), "615204");
  assertEquals(extractGmailCode("Your code: X7K9QP2 (expires soon)"), "X7K9QP2");
  assertEquals(extractGmailCode("Your code expires in 20 minutes"), null); // a word, not a code
  assertEquals(extractGmailCode("Your verification code is 482913 11:58 AM"), "482913");
  assertEquals(extractGmailCode("code 482 913"), "482913");
});

Deno.test("pickGmailRow: the newest row from the sender inside the window, else -1", () => {
  const now = Date.UTC(2026, 11, 7, 12, 0);
  const rows = [
    { email: "news@other.example", text: "Other", at: now - 60000 },
    { email: "donotreply@sender.example", text: "Sender code", at: now - 120000 },
    { email: "donotreply@sender.example", text: "Sender code", at: now - 3600000 },
  ];
  const F = "sender.example";
  assertEquals(pickGmailRow(rows, { from: F, sinceMinutes: 20, now }), 1);
  assertEquals(pickGmailRow(rows, { from: "nobody.example", sinceMinutes: 20, now }), -1);
  assertEquals(pickGmailRow([rows[2]], { from: F, sinceMinutes: 20, now }), -1); // too old
  // strict (the same rules as the Playwright reader): an undated row is never trusted
  assertEquals(pickGmailRow([{ ...rows[1], at: null }], { from: F, sinceMinutes: 20, now }), -1);
  // not older than the request (its minute counts: Gmail dates are whole minutes)
  assertEquals(pickGmailRow([rows[1]], { from: F, sinceMinutes: 20, now, after: now - 60000 }), -1);
  assertEquals(pickGmailRow([rows[1]], { from: F, sinceMinutes: 20, now, after: now - 120000 + 30000 }), 0);
  // every participant of the row is the sender: a thread with anyone else in it is not read
  const both = { ...rows[1], emails: ["donotreply@sender.example", "news@other.example"] };
  assertEquals(pickGmailRow([both], { from: F, sinceMinutes: 20, now }), -1);
  assertEquals(pickGmailRow([{ ...rows[1], emails: ["donotreply@sender.example"] }], { from: F, now }), 0);
  // two different matching sender addresses are ambiguous: none
  const other = { email: "codes@auth.sender.example", text: "Sender code", at: now - 60000 };
  assertEquals(pickGmailRow([rows[1], other], { from: F, sinceMinutes: 20, now }), -1);
  // two rows from the one sender: the newest
  assertEquals(pickGmailRow([rows[1], { ...rows[1], at: now - 30000 }], { from: F, sinceMinutes: 20, now }), 1);
  // a date in the future (beyond clock skew) is not trusted
  assertEquals(pickGmailRow([{ ...rows[1], at: now + 3600000 }], { from: F, sinceMinutes: 20, now }), -1);
  // the sender is matched exactly on its domain: a substring, a lookalike or the body text never counts
  const AT = String.fromCharCode(64);
  const row = (email: string, text = "") => [{ email: email.replace("#", AT), text, at: now - 60000 }];
  for (const bad of ["a#evil-sender.example", "a#sender.example.evil.io", "a#xsender.example", "sender.example"]) {
    assertEquals(pickGmailRow(row(bad), { from: F, now }), -1, bad);
  }
  assertEquals(pickGmailRow(row("a#evil.io", "your sender.example code"), { from: F, now }), -1); // text mentions it
  assertEquals(pickGmailRow(row("a#auth.sender.example"), { from: F, now }), 0); // a real subdomain
  assertEquals(pickGmailRow(row("A#Sender.Example"), { from: "@sender.example", now }), 0);
  // a bare site word is the sender domain's registrable label
  assertEquals(pickGmailRow(row("a#mail.sender.example"), { from: "sender", now }), 0);
  for (const bad of ["a#evil-sender.example", "a#sender.evil.io", "a#evil.io"]) {
    assertEquals(pickGmailRow(row(bad), { from: "sender", now }), -1, bad);
  }
  assertEquals(pickGmailRow(row("a#sender.example"), { from: "a" + AT + "sender.example", now }), 0);
  assertEquals(pickGmailRow(row("b#sender.example"), { from: "a" + AT + "sender.example", now }), -1);
  assertEquals(pickGmailRow([], { now }), -1);
});

Deno.test("pickGmailLink: hosts allowlist first, then link-looking words; https only; junk skipped", () => {
  const hrefs = [
    "https://mail.clerk.dev/c/eJx.../click",
    "https://dashboard.clerk.com/verify?token=x",
    "https://clerk.com/unsubscribe?u=1",
    "http://insecure.example.com/verify?token=x",
    "https://clerk.com/blog/weekly",
  ];
  assertEquals(pickGmailLink(hrefs, ["clerk.com"]), "https://dashboard.clerk.com/verify?token=x");
  assertEquals(pickGmailLink(hrefs, ["clerk.dev"]), "https://mail.clerk.dev/c/eJx.../click");
  assertEquals(pickGmailLink(hrefs, ["neon.tech"]), null); // nothing on the allowed hosts
  assertEquals(pickGmailLink(hrefs, null), "https://dashboard.clerk.com/verify?token=x"); // link-looking
  assertEquals(pickGmailLink([], ["clerk.com"]), null);
  assertEquals(pickGmailLink(["https://clerk.com/preferences"], null), null); // nothing link-looking left
});

Deno.test("substituteCode replaces every {code}", () => {
  assertEquals(substituteCode("{code}", "123456"), "123456");
  assertEquals(substituteCode("code-{code}-x", "12"), "code-12-x");
  assertEquals(substituteCode("{code}{code}", "1"), "11");
});

Deno.test("stepOp maps keystand.gmailCode (defaults and clamps) and still refuses unknown custom steps", () => {
  assertEquals(stepOp({ type: "customStep", name: "keystand.gmailCode", parameters: {} }), {
    kind: "gmailCode",
    from: "",
    since: 15,
    u: 0,
    want: "code",
    hosts: [],
    timeout: 25000,
    type: "keystand.gmailCode",
  });
  assertEquals(
    stepOp({
      type: "customStep",
      name: "keystand.gmailCode",
      parameters: { want: "link", hosts: ["clerk.com", "x<>"] },
    })
      .want,
    "link",
  );
  assertEquals(
    stepOp({ type: "customStep", name: "keystand.gmailCode", parameters: { hosts: ["clerk.com", "x<>"] } }).hosts,
    ["clerk.com"],
  );
  assertEquals(stepOp({ type: "customStep", name: "keystand.gmailCode", parameters: { since: 99999 } }).since, 120);
  assertEquals(stepOp({ type: "customStep", name: "keystand.other" }).kind, "refuse");
});

Deno.test("gmailCode round-trips v1 <-> v2 with the converter", () => {
  const v1step = { action: "gmailCode", from: "clerk", since: 15, want: "code", note: "n" };
  const v2 = stepOp(v1ToV2({ site: "x", steps: [v1step] }).steps[0]);
  assertEquals(v2.kind, "gmailCode");
  assertEquals(v2.from, "clerk");
  const back = v2ToV1({
    format: "keystand.recipe/2",
    site: "x",
    steps: [{
      type: "customStep",
      name: "keystand.gmailCode",
      parameters: { from: "clerk", since: 15, want: "code", note: "n" },
    }],
  });
  assertEquals(back!.steps[0], v1step);
});

const BASE = {
  site: "testsite",
  envVar: "TESTSITE_API_KEY",
  startUrl: "https://app.testsite.com/keys",
  domains: ["testsite.com"],
  loginPatterns: [],
  learnedBy: "agent",
  verified: { level: "docs-only", at: "2026-12-05" },
  steps: [],
};

Deno.test("lint (both formats): gmailCode params, {code} fills, and the emailVerify block", () => {
  const v1 = {
    ...BASE,
    emailVerify: { method: "code", from: "clerk", note: "Create key emails a 6-digit code" },
    steps: [
      { action: "click", text: "Create key", mints: true },
      { action: "gmailCode", from: "clerk" },
      { action: "fill", selector: "input[name=code]", value: "{code}" },
      { action: "readKey", prefix: "sk_" },
    ],
  };
  const [e1, w1] = lintV1(v1, "testsite");
  assertEquals(e1, []);
  assert(w1.some((m) => m.includes("signed in to Gmail")));
  const v2 = v1ToV2(v1);
  const [e2] = lintV2(v2, "testsite", { registry: REG, tier: "local" });
  assertEquals(e2, []);

  // method declared but the step missing; step present but nothing declared; bad params
  const [e3] = lintV1({ ...v1, steps: v1.steps.filter((s) => s.action !== "gmailCode") }, "testsite");
  assert(e3.some((m) => m.includes("no gmailCode step")));
  const noBlock = { ...v1, emailVerify: undefined };
  const [, w4] = lintV1(noBlock, "testsite");
  assert(w4.some((m) => m.includes("emailVerify")));
  const [e5] = lintV1(
    { ...v1, steps: [...v1.steps, { action: "gmailCode", want: "both", hosts: ["x<>"] }] },
    "testsite",
  );
  assert(e5.some((m) => m.includes('.want: "code" or "link"')));
  assert(e5.some((m) => m.includes(".hosts: 1-8 hostnames")));
  const [e6] = lintV2({ ...v2, emailVerify: { method: "none" } }, "testsite", { registry: REG, tier: "local" });
  assert(e6.some((m) => m.includes('"none" but a gmailCode step')));
  const [e7] = lintV1({ ...v1, emailVerify: { method: "wat" } }, "testsite");
  assert(e7.some((m) => m.includes('emailVerify.method: "code", "link" or "none"')));
});

Deno.test("the clerk recipe (with its verification steps) lints clean in both formats", async () => {
  const v1 = await readJson(`${ROOT}/recipes/clerk.json`);
  const [e1] = lintV1(v1, "clerk");
  assertEquals(e1, []);
  const [e2] = lintV2(v1ToV2(v1), "clerk", { registry: REG, tier: "verified" });
  assertEquals(e2, []);
});
