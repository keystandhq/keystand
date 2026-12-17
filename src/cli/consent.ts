// `keystand consent [withdraw] [--json]`: the one consent to automation, given in a terminal.
// The Keystand extension asks for the same agreement on its setup page. The Playwright way of driving Chrome has no
// page, so the terminal is where it is given. Only a person at a real terminal can give it: with no terminal or with
// --json the command reports where things stand and records nothing. A record is one row in ~/.keystand/consents.json
// (profile "terminal", version TERMINAL_VERSION, the terms version): no page content, no browser details.
import {
  recordTerminalConsent,
  TERMINAL_AGE_VERSIONS,
  TERMINAL_VERSION,
  terminalConsent,
  withdrawTerminalConsent,
} from "../helper/consent.ts";
import type { Ctx } from "./next.ts";
import type { Term } from "./settings.ts";

type Flags = Record<string, string | true>;

/** legal/terms.md "Version:" (tests/deno/consent_cli_test.ts keeps the two in step). */
export const TERMS_VERSION = "2026-12-16";

/** What the person agrees to. Same substance as the extension's setup page, plus the Playwright token. */
export const DISCLOSURE: readonly string[] = [
  "What it does: Keystand signs in, signs up and reads sign-up email codes on the sites you ask it for, only as far as",
  "  your settings allow (keystand settings). It never reads or stores a password.",
  "What it reads: only the pages a key you asked for needs. Keys go into your project's .env file by default, which any",
  "  agent on this computer can read; keystand init sets up a vault instead.",
  "What leaves your computer: your keys never come to us. Only anonymous usage counts from the command-line tool.",
  "  Turn them off: keystand settings set anonymous_telemetry off.",
  "Your control: signing up stays off until you turn it on. See and change every switch (sign-in, sign-up, email",
  "  codes, what agents may do without asking) with keystand settings, in a terminal.",
  "The Playwright Extension: its token lets Keystand open and use tabs in your signed-in Chrome. Keystand keeps to a",
  "  recipe's own sites, but the token itself is not limited that way. Keep it secret, and rotate it in the extension",
  "  if it leaks.",
  "Your age: You are 18 or older. When a site asks during sign-up, Keystand confirms that for you.",
];

export const CONSENT_FIRST = "Keystand has your consent to automate Chrome only once you give it: keystand consent";

export async function cmdConsent(
  c: Ctx,
  rest: string[],
  flags: Flags,
  term: Term,
  now = () => Date.now(),
): Promise<number> {
  const asJson = !!flags["--json"];
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== "withdraw")) {
    c.err("usage: keystand consent [withdraw] [--json]");
    return 2;
  }
  const tty = !asJson && term.stdinTty() && term.stdoutTty();
  const have = await terminalConsent(c.home);
  if (rest[0] === "withdraw") {
    if (!tty) {
      c.err("keystand: `consent withdraw` is for you at a terminal.");
      return 2;
    }
    const gone = await withdrawTerminalConsent(c.home);
    c.out(
      gone
        ? "Consent withdrawn. Playwright runs stop until you give it again: keystand consent"
        : "No consent was recorded.",
    );
    return 0;
  }
  if (asJson || !tty) {
    const out = {
      schema: "keystand.consent/1",
      consented: !!have,
      version: have?.version ?? TERMINAL_VERSION,
      age_confirmed: !!have && TERMINAL_AGE_VERSIONS.includes(have.version),
      agreedAt: have?.agreedAt ?? null,
      human: have ? null : "consent is given by the human at a terminal: ask them to run keystand consent",
    };
    if (asJson) c.out(JSON.stringify(out, null, 2));
    else {
      c.out(have ? `Consent given ${have.agreedAt.slice(0, 10)} (${have.version}).` : CONSENT_FIRST);
    }
    return have ? 0 : 2;
  }
  if (have && !TERMINAL_AGE_VERSIONS.includes(have.version)) {
    // an older text (terminal-1): still valid for everything it allowed, but it has no age statement
    c.out(
      `You agreed on ${
        have.agreedAt.slice(0, 10)
      } (${have.version}). The text changed: it now says you are 18 or older, ` +
        `so Keystand may confirm that on a site's sign-up for you. Until you agree again, it stops there for you.`,
    );
    await askConsent(c, term, now); // declining keeps the older consent as it was
    return 0;
  }
  if (have) {
    c.out(`You agreed on ${have.agreedAt.slice(0, 10)} (${TERMINAL_VERSION}). Take it back: keystand consent withdraw`);
    return 0;
  }
  return (await askConsent(c, term, now)) ? 0 : 2;
}

/** Show the disclosure and record a typed yes. The caller has checked there is a terminal. */
export async function askConsent(c: Ctx, term: Term, now = () => Date.now(), indent = ""): Promise<boolean> {
  c.out(`${indent}Allow Keystand to automate your browser?`);
  for (const l of DISCLOSURE) c.out(`${indent}  ${l}`);
  const a = (term.ask(`${indent}Type yes to allow it, Enter to leave it off: `) ?? "").trim().toLowerCase();
  if (a !== "yes") {
    c.out(`${indent}Not recorded. Later: keystand consent`);
    return false;
  }
  const row = await recordTerminalConsent(c.home, TERMS_VERSION, now());
  c.out(`${indent}Recorded (${row.version}). Take it back any time: keystand consent withdraw`);
  return true;
}
