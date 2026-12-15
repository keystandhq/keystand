// `keystand pair playwright`: pair Keystand with the Playwright Extension in a Chrome profile, as the alternative to the Keystand
// extension's 6-digit code (docs/browser-backend.md). The extension's token is looked for in the vault first (the environment, the
// Keychain, Doppler) and used if found; otherwise it is asked for at a prompt that shows nothing (or read from a pipe), checked for
// shape, and kept in the Keychain. It is never printed, never written to a file or a command line, never shown to an agent.
// The non-secret record of the pairing (which profile, when, where the token was found) is ~/.keystand/browser.json.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { env as cenv } from "../core/compat.ts";
import { describePwToken, parsePwToken, PW_TOKEN_ENV } from "../core/pwtoken.ts";
import type { Ctx } from "./next.ts";
import { readHidden } from "./port.ts";
import { realVault } from "../helper/pwvault.ts";
import { resolveBin } from "../helper/stores/runner.ts";
import { TERMINAL_CONSENT_REQUIRED, terminalConsent } from "../helper/consent.ts";
import { CONSENT_FIRST } from "./consent.ts";

export const BROWSER_FILE = "browser.json";
export type Backend = "keystand" | "playwright" | "both";

export interface PwPairing {
  profile: string;
  at: string;
  where: "keychain" | "environment" | "doppler";
  /** Chrome's own user-data folder, when it is not the standard one (a Chrome started with --user-data-dir) */
  chromeDir?: string;
  /** what `keystand get` runs when the browser is Playwright: this checkout's tools/pw_job.ts under deno (recorded at
   * pairing by a human; the compiled CLI carries no playwright-core, so it needs a checkout and deno) */
  runner?: { dir: string; deno: string };
}
export interface BrowserConfig {
  backend: Backend;
  playwright?: PwPairing;
}

export interface PwIO {
  /** which OS vault the token can be written to here (none on Windows: the environment or Doppler holds it) */
  kind?: "keychain" | "secret-tool" | "none";
  env: (name: string) => string | undefined;
  keychain: {
    get(acct: string): Promise<string | null>;
    has(acct: string): Promise<boolean>;
    set(acct: string, token: string): Promise<boolean>;
    del(acct: string): Promise<boolean>;
  };
  doppler: () => Promise<string | null>;
  term: { stdinTty(): boolean; hidden(prompt: string): Promise<string | null>; stdin(): Promise<string> };
  now: () => Date;
}

export function realPwIO(): PwIO {
  const v = realVault();
  return {
    env: (n) => cenv(n) ?? Deno.env.get(n),
    keychain: { get: v.get, has: v.has, set: v.set, del: v.del },
    doppler: v.doppler,
    kind: v.kind,
    term: {
      stdinTty: () => Deno.stdin.isTerminal(),
      hidden: async (p) => {
        const sec = await readHidden(p);
        return sec ? new TextDecoder().decode(sec.reveal()) : null;
      },
      stdin: async () => new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer()),
    },
    now: () => new Date(),
  };
}

/** Which browser a get uses: a project's `.keystand.json` "browser" can choose between the two (never pair anything), else
 * the last pairing decided (`backend`; "both" is the Keystand extension, with Playwright paired but not chosen). Playwright
 * is only ever picked when a Playwright pairing exists. */
export function pickBackend(cfg: BrowserConfig, project?: unknown): "keystand" | "playwright" {
  const want = project === "keystand" || project === "playwright"
    ? project
    : cfg.backend === "playwright"
    ? "playwright"
    : "keystand";
  return want === "playwright" && cfg.playwright ? "playwright" : "keystand";
}

/** Record which browser the last pairing chose (the Keystand extension's pairing calls this too). */
export async function setBackend(home: string, backend: Backend): Promise<void> {
  const cur = await readBrowser(home);
  await writeBrowser(home, { ...cur, backend });
}

export async function readBrowser(home: string): Promise<BrowserConfig> {
  try {
    const d = JSON.parse(await fs.readText(join(home, BROWSER_FILE)));
    const b = ["keystand", "playwright", "both"].includes(d?.backend) ? d.backend : "keystand";
    return { backend: b, ...(d?.playwright?.profile ? { playwright: d.playwright } : {}) };
  } catch {
    return { backend: "keystand" };
  }
}
async function writeBrowser(home: string, b: BrowserConfig) {
  await fs.mkdirp(home);
  await fs.writeAtomic0600(join(home, BROWSER_FILE), JSON.stringify(b, null, 2) + "\n");
}

/** The token from the vault, in order: the environment, the Keychain, Doppler. Used by the Playwright runner. */
export async function findPwToken(
  profile: string,
  io: PwIO,
): Promise<{ token: string; where: PwPairing["where"] } | null> {
  const fromEnv = parsePwToken(io.env(PW_TOKEN_ENV) ?? "");
  if (fromEnv) return { token: fromEnv, where: "environment" };
  const kc = parsePwToken((await io.keychain.get(profile)) ?? "");
  if (kc) return { token: kc, where: "keychain" };
  const dp = parsePwToken((await io.doppler()) ?? "");
  return dp ? { token: dp, where: "doppler" } : null;
}

const PROFILE_RE = /^(Default|Profile \d{1,3})$/;
const ABS_DIR_RE = /^([A-Za-z]:[\\/]|\/)[^\0<>|?*"]{1,300}$/;
const CHROME_DIR_RE = ABS_DIR_RE;
type Flags = Record<string, string | true>;

/** Only whether a file is there (the checkout is outside Keystand's folders, so the folder guard would refuse it). */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

/** keystand pair playwright [--profile Default] [--stdin] [--use] [--json] */
export async function cmdPairPlaywright(c: Ctx, flags: Flags, io: PwIO = realPwIO()): Promise<number> {
  const asJson = !!flags["--json"];
  const profile = typeof flags["--profile"] === "string" ? flags["--profile"] : "Default";
  const chromeDir = typeof flags["--chrome-dir"] === "string" ? flags["--chrome-dir"] : null;
  if (chromeDir !== null && !CHROME_DIR_RE.test(chromeDir)) {
    c.err("keystand: --chrome-dir is Chrome's user-data folder, a full path (C:\\...\\ or /...)");
    return 2;
  }
  let runner: PwPairing["runner"] | null = null;
  if (typeof flags["--runner"] === "string") {
    const dir = flags["--runner"].replace(/[\\/]+$/, "");
    const deno = await resolveBin("deno");
    if (!ABS_DIR_RE.test(dir) || !(await isFile(join(dir, "tools", "pw_job.ts")))) {
      c.err("keystand: --runner is the full path of a Keystand checkout (it has tools/pw_job.ts)");
      return 2;
    }
    if (!deno) {
      c.err("keystand: deno is not on PATH (the Playwright runner needs it): install Deno 2, then pair again");
      return 2;
    }
    runner = { dir, deno };
  }
  if (!PROFILE_RE.test(profile)) {
    c.err('keystand: --profile is the Chrome profile folder: "Default" or "Profile 1", "Profile 2"...');
    return 2;
  }
  const say = (o: Record<string, unknown>, text: string) => (asJson ? c.out(JSON.stringify(o, null, 2)) : c.out(text));
  // The Playwright way has no setup page to click on: the consent to automation is given in a terminal first
  if (TERMINAL_CONSENT_REQUIRED && !(await terminalConsent(c.home))) {
    say({ paired: false, consent: false, human: CONSENT_FIRST }, `keystand: ${CONSENT_FIRST}, then pair again`);
    return 2;
  }
  const useStdin = !!flags["--stdin"];
  // People only, like `keystand add`: an agent has no terminal and no token to give
  if (!io.term.stdinTty() && !useStdin) {
    say(
      { paired: false, human: "pair playwright is for the human at a terminal: ask them to run it" },
      "keystand: `pair playwright` is for you at a terminal (it asks for the extension's token with nothing shown). Run it yourself, not through an agent.",
    );
    return 2;
  }
  let found = await findPwToken(profile, io);
  if (!found && io.kind === "none") {
    // Windows: Keystand has no vault of its own to write the token to; the environment or Doppler holds it
    say(
      { paired: false, error: `set ${PW_TOKEN_ENV} first` },
      `keystand: no vault on this system for the token. Put it where Keystand reads it, then run this again: the environment variable ${PW_TOKEN_ENV} (the extension's Copy button copies the whole NAME=token line), or Doppler (a secret named ${PW_TOKEN_ENV}). Keystand never writes the token to a file.`,
    );
    return 2;
  }
  let token: string | null = found?.token ?? null;
  let where: PwPairing["where"] | null = found?.where ?? null;
  if (found) {
    if (!asJson) {
      c.out(
        `Found the Playwright Extension token in ${
          where === "keychain"
            ? "your Keychain"
            : where === "environment"
            ? `the environment (${PW_TOKEN_ENV})`
            : "Doppler"
        }. Using it.`,
      );
    }
  } else {
    let raw: string | null;
    if (useStdin) raw = await io.term.stdin();
    else {
      if (!asJson) {
        c.out(
          "In Chrome open the Playwright Extension, press its Copy button for the token, and paste it here (nothing shows):",
        );
      }
      raw = await io.term.hidden("token: ");
    }
    token = parsePwToken(raw ?? "");
    if (!token) {
      say(
        { paired: false, error: "that is not a Playwright Extension token (43 letters, digits, - or _)" },
        "keystand: that is not shaped like the Playwright Extension's token (43 letters, digits, - or _; the extension's Copy button copies the whole PLAYWRIGHT_MCP_EXTENSION_TOKEN=... line, which is fine). Nothing was stored.",
      );
      raw = null;
      return 1;
    }
    if (!(await io.keychain.set(profile, token))) {
      say(
        { paired: false, error: "could not write the Keychain" },
        "keystand: could not write to the Keychain (is it unlocked?). Nothing was stored.",
      );
      return 1;
    }
    where = "keychain";
  }
  found = null;
  const home = c.home;
  const prev = await readBrowser(home);
  // The last pairing decides the browser: pairing Playwright makes Playwright the browser (--keep leaves it as it was)
  const backend: Backend = flags["--keep"] ? (prev.backend === "playwright" ? "playwright" : "both") : "playwright";
  const pairing: PwPairing = {
    profile,
    at: io.now().toISOString(),
    where: where!,
    ...(chromeDir ? { chromeDir } : {}),
    ...(runner ? { runner } : {}),
  };
  await writeBrowser(home, { backend, playwright: pairing });
  const dsc = describePwToken(token!);
  token = null;
  say(
    { paired: true, profile, where, backend, token: dsc },
    `paired: the Playwright Extension in Chrome profile ${profile} (token ${dsc}, in ${where}; never shown)\n` +
      `browser: ${backend}${
        backend === "both"
          ? " (the Keystand extension stays the default)"
          : ": keystand get uses Playwright from now on"
      }\n` +
      (runner
        ? `runner: ${runner.dir} (deno ${runner.deno})\n`
        : `no --runner <keystand checkout>: keystand get can't run Playwright yet\n`) +
      `a project can choose with "browser": "keystand" or "playwright" in its .keystand.json\n` +
      `switch back: pair a Keystand extension (keystand pair <code>)   remove it: keystand pair revoke playwright\n` +
      `remove it: keystand pair revoke playwright`,
  );
  return 0;
}

/** The lines `pair list` adds for a Playwright pairing (empty when there is none). */
export async function pairListPlaywright(
  c: Ctx,
  io: PwIO = realPwIO(),
): Promise<{ lines: string[]; json: PwPairing | null }> {
  const b = await readBrowser(c.home);
  if (!b.playwright) return { lines: [], json: null };
  const have = await io.keychain.has(b.playwright.profile);
  return {
    lines: [
      `paired   playwright  ${b.playwright.profile}  token ${
        have ? "in the Keychain" : `in ${b.playwright.where}`
      }  since ${b.playwright.at}  browser: ${b.backend}`,
    ],
    json: b.playwright,
  };
}

/** pair revoke playwright | pair revoke --all (the Playwright part): forget the Keychain token and the record. */
export async function revokePlaywright(c: Ctx, io: PwIO = realPwIO()): Promise<number> {
  const b = await readBrowser(c.home);
  if (!b.playwright) return 0;
  await io.keychain.del(b.playwright.profile);
  await writeBrowser(c.home, {
    backend: b.backend === "playwright" ? "keystand" : b.backend === "both" ? "keystand" : b.backend,
  });
  return 1;
}
