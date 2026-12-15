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

export const BROWSER_FILE = "browser.json";
export type Backend = "keystand" | "playwright" | "both";

export interface PwPairing {
  profile: string;
  at: string;
  where: "keychain" | "environment" | "doppler";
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
type Flags = Record<string, string | true>;

/** keystand pair playwright [--profile Default] [--stdin] [--use] [--json] */
export async function cmdPairPlaywright(c: Ctx, flags: Flags, io: PwIO = realPwIO()): Promise<number> {
  const asJson = !!flags["--json"];
  const profile = typeof flags["--profile"] === "string" ? flags["--profile"] : "Default";
  if (!PROFILE_RE.test(profile)) {
    c.err('keystand: --profile is the Chrome profile folder: "Default" or "Profile 1", "Profile 2"...');
    return 2;
  }
  const say = (o: Record<string, unknown>, text: string) => (asJson ? c.out(JSON.stringify(o, null, 2)) : c.out(text));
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
  const backend: Backend = flags["--use"] ? "playwright" : prev.backend === "playwright" ? "playwright" : "both";
  const pairing: PwPairing = { profile, at: io.now().toISOString(), where: where! };
  await writeBrowser(home, { backend, playwright: pairing });
  const dsc = describePwToken(token!);
  token = null;
  say(
    { paired: true, profile, where, backend, token: dsc },
    `paired: the Playwright Extension in Chrome profile ${profile} (token ${dsc}, in ${where}; never shown)\n` +
      `browser: ${backend}${
        backend === "both" ? " (the Keystand extension stays the default; --use makes Playwright the default)" : ""
      }\n` +
      `try it: deno run -A tools/pw_canary.ts --extension <site>   (replay only, makes no key)\n` +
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
