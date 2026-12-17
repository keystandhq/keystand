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
import { readText } from "../core/fs.ts";
import { join } from "../core/path.ts";
import type { Term } from "./settings.ts";
import { done, failed } from "./outcome.ts";
import { paint, type Ui } from "./ui.ts";
import { resolveBin } from "../helper/stores/runner.ts";

/** What to run once the yes is there. */
async function nextStep(c: Ctx): Promise<string> {
  try {
    const d = JSON.parse(await readText(join(c.home, "browser.json")));
    if (d?.playwright?.profile) return "keystand init   (in your project folder)";
  } catch { /* nothing paired yet */ }
  return Deno.build.os === "darwin" || Deno.build.os === "windows" ? "keystand pair playwright" : "keystand setup";
}

type Flags = Record<string, string | true>;

/** legal/terms.md "Version:" (tests/deno/consent_cli_test.ts keeps the two in step). */
export const TERMS_VERSION = "2026-12-17";

/** What the person agrees to. Short on purpose: it must be read before the yes. */
export const DISCLOSURE: readonly string[] = [
  "It will      sign in, make API keys, delete them,",
  "             read sign-in codes from your email",
  "You confirm  you are 18 or older. If a site asks, Keystand confirms that for you",
];
const VAULTS: [store: string, bin: string, name: string][] = [
  ["op", "op", "1Password"],
  ["bitwarden", "bw", "Bitwarden"],
  ["doppler", "doppler", "Doppler"],
  ["infisical", "infisical", "Infisical"],
];

/** Where keys will go, in a few words: the vault the config already uses, else .env and any vault seen on this
 * machine. Looks only at config.json and whether a program exists; no vault is opened or contacted. */
export async function keysLine(home: string, which = resolveBin): Promise<string> {
  let chosen: unknown[] = [];
  try {
    const d = JSON.parse(await readText(join(home, "config.json")));
    if (Array.isArray(d?.default)) chosen = d.default;
  } catch { /* no config yet */ }
  const using = VAULTS.find(([store]) => chosen.includes(store));
  if (using) return `Keys go to   ${using[2]}`;
  for (const [, bin, name] of VAULTS) {
    if (await which(bin).catch(() => null)) return `Keys go to   .env  (${name} detected, if you'd rather)`;
  }
  return "Keys go to   .env, or your password manager";
}

export const TERMS_LINE = "Terms: https://keystand.dev/terms/";
export const QUESTION = "Let Keystand use your Chrome?";

/** The one way setup and consent ask yes or no: Enter or y is yes, n is no. No answer at all (Ctrl-D) is no. */
export function enterForYes(term: Term, pad = "     ", ui: Ui | null = null): boolean {
  const q = ui
    ? [
      paint(ui, "Press", "dim"),
      paint(ui, "Enter", "cyan"),
      paint(ui, "for yes, or", "dim"),
      paint(ui, "n", "cyan"),
      paint(ui, "for no:", "dim"),
    ].join(" ")
    : "Press Enter for yes, or n for no:";
  for (let i = 0; i < 3; i++) {
    const raw = term.ask(pad + q);
    if (raw === null) return false;
    const a = raw.trim().toLowerCase();
    if (a === "" || a === "y" || a === "yes") return true;
    if (a === "n" || a === "no") return false;
  }
  return false;
}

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
    c.err("usage: keystand consent [--json]");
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
    done(
      c,
      gone
        ? "Done: you took back your yes. Keystand won't use your Chrome this way until you say yes again"
        : "Nothing to take back: you never said yes here",
      "keystand consent   (only if you want to allow it again)",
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
    else if (have) done(c, `You already said yes, on ${have.agreedAt.slice(0, 10)}`, await nextStep(c));
    else {failed(
        c,
        "Keystand can't use your Chrome yet: only you can say yes",
        "keystand consent   (in your own terminal)",
      );}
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
    // declining keeps the older consent as it was
    const yes = await askConsent(c, term, now);
    done(
      c,
      yes ? "Done: you said yes to the new text" : "Nothing changed: your earlier yes still counts",
      await nextStep(c),
    );
    return 0;
  }
  if (have) {
    done(c, `You already said yes, on ${have.agreedAt.slice(0, 10)}. Nothing to do here`, await nextStep(c));
    return 0;
  }
  if (await askConsent(c, term, now)) {
    done(c, "Done: Keystand is allowed to use your Chrome", await nextStep(c));
    return 0;
  }
  failed(
    c,
    "Not allowed: you said no, so nothing changed",
    "keystand consent   (only if you want to allow it)",
  );
  return 2;
}

/** Show the disclosure and record a yes (Enter, y or yes). The caller has checked there is a terminal.
 * `step` is setup's "1/3  " in front of the question. The terms link is always shown: a yes accepts them. */
export async function askConsent(c: Ctx, term: Term, now = () => Date.now(), step = ""): Promise<boolean> {
  const pad = "     ";
  c.out(step + (c.ui ? paint(c.ui, QUESTION, "bold") : QUESTION));
  c.out("");
  const lines = [...DISCLOSURE];
  lines.splice(2, 0, await keysLine(c.home));
  for (const l of lines) c.out(pad + l);
  c.out(pad + (c.ui ? paint(c.ui, TERMS_LINE, "dim") : TERMS_LINE));
  c.out("");
  if (!enterForYes(term, pad, c.ui ?? null)) return false;
  await recordTerminalConsent(c.home, TERMS_VERSION, now());
  return true;
}
