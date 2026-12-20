// Drift test (docs/extension-parity.md): the emailed sign-in code, decided by the Playwright runner's reader
// (tools/pw_gmail.ts codeFromRows) and by the Keystand extension's (src/extension/replay.ts pickGmailRow +
// extractGmailCode, bundled into extension/replay.js), on the same Gmail list rows. The two are separate code today and
// do NOT agree on every row: KNOWN lists each fixture where they differ and why. The test fails on any NEW difference,
// and on a KNOWN one that has stopped differing (take it off the list), so the gap can only shrink.
// Made-up senders and codes only. Pure: no browser, no mail.
import { assertEquals } from "./_assert.ts";
import { codeFromRows, type MailRow } from "../../tools/pw_gmail.ts";
import { extractGmailCode, pickGmailRow } from "../../src/extension/replay.ts";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const AFTER = NOW - 2 * 60_000; // the run started 2 minutes ago
const DOMAINS = ["example.com"];
const FROM = "example.com";
const row = (o: Partial<MailRow>): MailRow => ({
  emails: ["noreply@example.com"],
  name: "Example",
  subject: "Your Example sign-in code",
  snippet: "Your verification code is 482913. It expires in 10 minutes.",
  at: NOW - 60_000,
  ...o,
});

/** The Playwright runner's answer. */
const pw = (rows: MailRow[]) => codeFromRows(rows, { from: FROM, since: 10, after: AFTER, domains: DOMAINS }, NOW);
/** The extension's answer: the row it picks, then the code in that row's words. */
const ext = (rows: MailRow[]) => {
  const i = pickGmailRow(rows.map((r) => ({ email: r.emails[0], text: `${r.subject} ${r.snippet}`, at: r.at })), {
    from: FROM,
    sinceMinutes: 10,
    now: NOW,
  });
  return i < 0 ? null : extractGmailCode(`${rows[i].subject} ${rows[i].snippet}`);
};

const FIXTURES: Record<string, MailRow[]> = {
  "one fresh code": [row({})],
  "no mail": [],
  "another sender only": [row({ emails: ["news@other.example.org"] })],
  "a look-alike domain": [row({ emails: ["noreply@example.com.evil.test"] })],
  "a subdomain of the sender": [row({ emails: ["auth@mail.example.com"] })],
  "an old message only": [row({ at: NOW - 30 * 60_000 })],
  "a row with no date": [row({ at: null })],
  "a message from before the run started": [row({ at: NOW - 5 * 60_000 })],
  "a code with a space": [row({ snippet: "Your verification code is 482 913." })],
  "an upper-case letters-and-digits code": [row({ subject: "Sign in to Example", snippet: "Your code: X7K9QP" })],
  "a code far from any code-ish word": [row({ subject: "Welcome to Example", snippet: "Order 4821 shipped." })],
  "two senders that both match": [
    row({ emails: ["a@example.com"] }),
    row({ emails: ["b@example.com"], at: NOW - 90_000 }),
  ],
  "a thread with a reply from someone else": [row({ emails: ["noreply@example.com", "someone@other.example.org"] })],
};

/** Where the two differ today, and why (each is a finding: docs/extension-parity.md "Emailed codes"). */
const KNOWN: Record<string, string> = {
  "a row with no date": "Playwright never trusts an undated row; the extension lets Gmail's after: search bound it",
  "a message from before the run started":
    "Playwright takes only mail sent since the run began (after); the extension takes anything within sinceMinutes",
  "a code with a space": "the extension joins '482 913'; Playwright's \\b(\\d{6,8}|\\d{4})\\b reads no code",
  "an upper-case letters-and-digits code": "the extension reads 'code: X7K9QP'; Playwright reads digits only",
  "a code far from any code-ish word":
    "Playwright takes the first 4-digit number; the extension needs a code-ish word near it",
  "two senders that both match": "Playwright calls two matching senders ambiguous; the extension takes the newest row",
  "a thread with a reply from someone else":
    "Playwright needs every participant to be the sender; the extension reads the first address only",
};

Deno.test("mail drift: the Playwright and extension code readers agree on every fixture not listed as a known difference", () => {
  const differ: string[] = [];
  for (const [name, rows] of Object.entries(FIXTURES)) {
    const a = pw(rows), b = ext(rows);
    if (a !== b) differ.push(name);
  }
  assertEquals(differ.sort(), Object.keys(KNOWN).sort());
});

Deno.test("mail drift: where both readers answer, neither reads mail from another sender or a look-alike domain", () => {
  for (const name of ["another sender only", "a look-alike domain", "no mail", "an old message only"]) {
    assertEquals([pw(FIXTURES[name]), ext(FIXTURES[name])], [null, null], name);
  }
  assertEquals([pw(FIXTURES["one fresh code"]), ext(FIXTURES["one fresh code"])], ["482913", "482913"]);
});
