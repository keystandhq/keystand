// Drift test (docs/extension-parity.md): which consent-banner buttons each browser path presses to DECLINE. The Playwright
// runner uses src/playwright/cover.ts DECLINE_RE; the Keystand extension uses the REJECT words inside
// src/extension/replay.ts declineConsent (an in-page function, so it keeps its own copy; read here from its source).
// Both only ever decline: the test fails if either would press an accept-like label, and on any difference that is not
// in KNOWN (and on a KNOWN one that no longer differs). Pure: no browser.
import { assert, assertEquals } from "./_assert.ts";
import { DECLINE_RE } from "../../src/playwright/cover.ts";
import { declineConsent } from "../../src/extension/replay.ts";

const src = declineConsent.toString();
const m = src.match(/const REJECT\s*=\s*\/(.+?)\/([a-z]*);/s);
assert(m, "declineConsent still names its REJECT words");
const EXT_REJECT = new RegExp(m![1], m![2]);
const pw = (l: string) => DECLINE_RE.test(l);
const ext = (l: string) => EXT_REJECT.test(l);

const DECLINES = [
  "Reject all",
  "Reject All Cookies",
  "Reject",
  "Decline",
  "Decline all",
  "Deny",
  "Deny all",
  "Refuse all",
  "Necessary cookies only",
  "Only necessary",
  "Only essential cookies",
  "Essential only",
  "Continue without accepting",
  "Disagree",
  "Reject non-essential",
  "Reject all except necessary",
  "No thanks",
  "I do not agree",
  "Do not sell my personal information",
  "Use necessary cookies only",
  "Required only",
];
const ACCEPTS = [
  "Accept",
  "Accept all",
  "Allow all",
  "I agree",
  "Agree",
  "OK",
  "Got it",
  "Accept cookies",
  "Allow cookies",
  "Yes",
];

/** Labels one path declines and the other leaves alone (neither presses an accept): what each still misses. */
const KNOWN: Record<string, string> = {
  "Reject all except necessary": "Playwright declines it; the extension's words stop at 'reject all'",
  "No thanks": "Playwright declines it (only where it may: cover.ts noThanks); the extension leaves it",
  "Do not sell my personal information": "the extension presses this opt-out; Playwright leaves it",
  "I do not agree": "the extension declines it; Playwright knows only 'disagree'",
  "Use necessary cookies only": "the extension reads 'use ... necessary'; Playwright does not",
  "Required only": "the extension reads 'required only'; Playwright does not",
};

Deno.test("banner drift: neither path ever presses an accept-like label", () => {
  for (const l of ACCEPTS) assertEquals([pw(l), ext(l)], [false, false], l);
});

Deno.test("banner drift: the two decline word lists agree on every label not listed as a known difference", () => {
  const differ = DECLINES.filter((l) => pw(l) !== ext(l));
  assertEquals(differ.sort(), Object.keys(KNOWN).sort());
});
