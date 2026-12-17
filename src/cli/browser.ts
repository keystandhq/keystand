// `keystand pair playwright`: pair Keystand with the Playwright Extension in a Chrome profile, as the alternative to the Keystand
// extension's 6-digit code (docs/browser-backend.md). The extension's token is looked for in the vault first (the environment, the
// Keychain, Doppler) and used if found; otherwise it is asked for at a prompt that shows nothing (or read from a pipe), checked for
// shape, and kept in a file (~/.keystand/playwright.json, one user-level file for every folder; --to chooses the
// Keychain, Doppler or another file). It is never printed, never on a command line, never shown to an agent.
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
import { clipIO, openInChrome, tokenFromCopy } from "../helper/pwclip.ts";
import {
  type ChromeFound,
  chromeLabels,
  findChromeProfiles,
  findPlaywrightChromes,
  PW_STORE_URL,
  sameChromeDir,
  standardChromeDirs,
} from "./chromes.ts";
import {
  parsePlace,
  placeWords,
  type PwPlace,
  readPlace,
  removeUserToken,
  userPlace,
  writePlace,
} from "../helper/pwplace.ts";

export const BROWSER_FILE = "browser.json";
export type Backend = "keystand" | "playwright" | "both";

export interface PwPairing {
  profile: string;
  at: string;
  where: "keychain" | "environment" | "doppler" | "file" | "user";
  /** the Google account that Chrome profile is signed in to, as Chrome named it at pairing (`get --profile <email>`) */
  account?: string;
  /** where `--to` put the token, when that is not the OS vault; read first for this profile */
  place?: PwPlace;
  /** Chrome's own user-data folder, when it is not the standard one (a Chrome started with --user-data-dir) */
  chromeDir?: string;
  /** what `keystand get` runs when the browser is Playwright: this checkout's tools/pw_job.ts under deno (recorded at
   * pairing by a human; the compiled CLI carries no playwright-core, so it needs a checkout and deno) */
  runner?: { dir: string; deno: string };
}
export interface BrowserConfig {
  backend: Backend;
  /** the default pairing: what a run uses when no profile is named */
  playwright?: PwPairing;
  /** further Chrome profiles paired beside it */
  others?: PwPairing[];
}

/** Every Playwright pairing, the default first. */
export function pwPairings(b: BrowserConfig): PwPairing[] {
  return b.playwright ? [b.playwright, ...(b.others ?? [])] : [];
}
/** The pairing a name means: its Chrome profile folder ("Profile 2") or the account signed in to it. */
export function pairingFor(b: BrowserConfig, name: string): PwPairing | null {
  const n = name.toLowerCase();
  return pwPairings(b).find((p) => p.profile.toLowerCase() === n || p.account?.toLowerCase() === n) ?? null;
}

export interface PwIO {
  /** the Chrome profile folder signed in as this email, when exactly one is */
  folderOf?: (email: string, chromeDir: string | null) => Promise<string | null>;
  /** whose Chrome profile a folder is, for the messages */
  account?: (profile: string, chromeDir: string | null) => Promise<string | null>;
  /** the Chrome profiles that have the Playwright Extension (in `chromeDir` only, when given) */
  discover?: (chromeDir: string | null) => Promise<ChromeFound[]>;
  /** every Chrome profile there, with whether it has the Playwright Extension */
  profiles?: (chromeDir: string | null) => Promise<(ChromeFound & { ext: boolean })[]>;
  /** open the extension's Chrome Web Store page in that profile (macOS, Windows) */
  openStore?: (profile: string, chromeDir: string | null) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  /** which OS vault the token can be written to here */
  kind?: "keychain" | "secret-tool" | "wincred" | "none";
  env: (name: string) => string | undefined;
  keychain: {
    get(acct: string): Promise<string | null>;
    has(acct: string): Promise<boolean>;
    set(acct: string, token: string): Promise<boolean>;
    del(acct: string): Promise<boolean>;
  };
  doppler: () => Promise<string | null>;
  place: { read(p: PwPlace): Promise<string | null>; write(p: PwPlace, token: string): Promise<string | null> };
  /** forget a profile's token in the user-level file */
  forget?: (p: PwPlace) => Promise<void>;
  /** a new pairing's token goes to the OS vault; where there is none, or it can't be written, to the user-level file in Keystand's folder */
  userFile?: boolean;
  /** wait for the human to press Copy in that Chrome's extension (macOS, Windows); absent = ask them to paste */
  copyClick?: (
    profile: string,
    chromeDir: string | null,
    say: (s: string) => void,
    paste?: () => Promise<string | null>,
  ) => Promise<string | null>;
  /** does that Chrome answer with this token (null: with the one saved for it)? null = could not be tried */
  ping?: (
    runner: { dir: string; deno: string } | null,
    profile: string,
    chromeDir: string | null,
    token: string | null,
  ) => Promise<boolean | null>;
  term: {
    stdinTty(): boolean;
    hidden(prompt: string): Promise<string | null>;
    stdin(): Promise<string>;
    ask?(q: string): string | null;
    /** Give the terminal back if a hidden prompt is still waiting (the clipboard answered first). */
    release?(): void;
  };
  now: () => Date;
}

export function realPwIO(): PwIO {
  let waiting = false; // a hidden prompt is reading the terminal
  const v = realVault();
  return {
    account: chromeAccount,
    folderOf: chromeFolder,
    discover: (dir) => findPlaywrightChromes(dir),
    profiles: (dir) => findChromeProfiles(dir),
    sleep: (ms) => new Promise<void>((f) => setTimeout(f, ms)),
    env: (n) => cenv(n) ?? Deno.env.get(n),
    keychain: { get: v.get, has: v.has, set: v.set, del: v.del },
    doppler: v.doppler,
    place: { read: readPlace, write: writePlace },
    userFile: true,
    forget: async (p) => {
      if (p.kind === "user") await removeUserToken(p);
    },
    kind: v.kind,
    ...(Deno.build.os === "darwin" || Deno.build.os === "windows"
      ? {
        copyClick: (
          p: string,
          dir: string | null,
          say: (s: string) => void,
          paste?: () => Promise<string | null>,
        ) => tokenFromCopy(p, say, clipIO(dir), undefined, paste),
        openStore: (p: string, dir: string | null) => openInChrome(PW_STORE_URL, p, dir),
      }
      : {}),
    ping: async (runner, profile, chromeDir, token) => {
      try {
        const bin = runner ? null : await resolveBin("keystand-playwright");
        if (!runner && !bin) return null;
        const p = new Deno.Command(runner ? runner.deno : bin!, {
          args: runner ? ["run", "-A", "--no-prompt", "tools/pw_ping.ts"] : ["ping"],
          ...(runner ? { cwd: runner.dir } : {}),
          stdin: "piped",
          stdout: "null",
          stderr: "null",
        }).spawn();
        const w = p.stdin.getWriter();
        // the token, when one is being tried, goes on stdin only
        await w.write(new TextEncoder().encode(JSON.stringify({
          profile,
          ...(chromeDir ? { chromeDir } : {}),
          ...(token ? { token } : {}),
        })));
        await w.close();
        return (await p.status).success;
      } catch {
        return null;
      }
    },
    term: {
      stdinTty: () => Deno.stdin.isTerminal(),
      hidden: async (p) => {
        waiting = true;
        try {
          const sec = await readHidden(p);
          return sec ? new TextDecoder().decode(sec.reveal()) : null;
        } finally {
          waiting = false;
        }
      },
      release: () => {
        if (!waiting || !Deno.stdin.isTerminal()) return;
        Deno.stdin.setRaw(false); // the pending read ends when the command exits
        Deno.stderr.writeSync(new TextEncoder().encode("\n"));
      },
      stdin: async () => new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer()),
      ask: (q) => prompt(q),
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
    if (!d?.playwright?.profile) return { backend: b };
    const others = (Array.isArray(d.others) ? d.others : []).filter((p: PwPairing) =>
      typeof p?.profile === "string" && PROFILE_RE.test(p.profile) && p.profile !== d.playwright.profile
    );
    return { backend: b, playwright: d.playwright, ...(others.length ? { others } : {}) };
  } catch {
    return { backend: "keystand" };
  }
}
async function writeBrowser(home: string, b: BrowserConfig) {
  await fs.mkdirp(home);
  await fs.writeAtomic0600(join(home, BROWSER_FILE), JSON.stringify(b, null, 2) + "\n");
}

/** The token, in order: where `pair playwright --to` put it (for that profile), the environment, the Keychain, Doppler.
 * Used by the Playwright runner. */
export async function findPwToken(
  profile: string,
  io: PwIO,
  home: string | null = null,
  forPairing = false,
  /** pairing only: the user-data folder of the Chrome being paired (null = the standard one) */
  chromeDir: string | null = null,
): Promise<{ token: string; where: PwPairing["where"] } | null> {
  const all = home ? pwPairings(await readBrowser(home)) : [];
  // at pairing, only a record of the same Chrome is this pairing: two Chromes can both have a "Default"
  const paired = all.find((p) => p.profile === profile && (!forPairing || sameChromeDir(p.chromeDir, chromeDir)));
  const dir = forPairing ? chromeDir : paired?.chromeDir ?? null;
  // the user-level file answers for every folder, even with no pairing record
  if (home && io.userFile) {
    const u = parsePwToken((await io.place.read(userPlace(home, profile, dir))) ?? "");
    if (u && !paired?.place) return { token: u, where: "user" };
  }
  if (paired?.place) {
    const t = parsePwToken((await io.place.read(paired.place)) ?? "");
    if (t) return { token: t, where: paired.place.kind };
  }
  // paired into the OS vault: that token is this Chrome's, whatever the environment happens to hold
  if (paired?.where === "keychain") {
    const t = parsePwToken((await io.keychain.get(profile)) ?? "");
    if (t) return { token: t, where: "keychain" };
  }
  // The environment and Doppler hold one token with no profile on it. Once there are pairings it belongs to the one
  // that was paired with it; handing it to another profile would be the wrong Chrome's token.
  const shared = !all.length || (paired !== undefined && (all.length === 1 || paired.where === "environment" ||
    paired.where === "doppler"));
  if (!shared) {
    const own = parsePwToken((await io.keychain.get(profile)) ?? "");
    if (own) return { token: own, where: "keychain" };
    // A run in a profile nobody paired may still be handed its token in the environment (a test machine does this):
    // the wrong Chrome's token just doesn't connect. Pairing never takes it from there, or it would be recorded as this one's.
    const given = !paired && !forPairing ? parsePwToken(io.env(PW_TOKEN_ENV) ?? "") : null;
    return given ? { token: given, where: "environment" } : null;
  }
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
    return (await fs.stat(path))?.isFile ?? false;
  } catch {
    return false;
  }
}

/** No Chrome has the extension: the profile to install it in (the only one, else the human's numbered pick).
 * undefined = no profile could be seen; null = not one of the numbers. */
async function pickToInstall(c: Ctx, io: PwIO, chromeDir: string | null): Promise<ChromeFound | null | undefined> {
  const all = await io.profiles!(chromeDir);
  if (all.length < 2) return all[0];
  if (!io.term.ask) return undefined;
  c.out("The Playwright Extension isn't in any Chrome yet. Which one should Keystand use?");
  chromeLabels(all).forEach((l, i) => c.out(`  ${i + 1}. ${l}`));
  return all[Number((io.term.ask(`Type 1-${all.length}:`) ?? "").trim()) - 1] ?? null;
}

/** Wait for the Playwright Extension's folder to appear in that profile (about 3 minutes; Ctrl+C ends the process). */
async function installInto(c: Ctx, io: PwIO, profile: string, chromeDir: string | null): Promise<boolean> {
  c.out(
    (await io.openStore!(profile, chromeDir))
      ? 'Click "Add to Chrome" on the page that just opened.'
      : `Open this in that Chrome and click "Add to Chrome": ${PW_STORE_URL}`,
  );
  for (let s = 0; s < 180; s += 2) {
    await io.sleep?.(2000);
    const now = await io.profiles!(chromeDir);
    if (now.some((f) => f.ext && f.profile === profile && (chromeDir !== null || f.stock))) {
      c.out("Installed.");
      return true;
    }
  }
  c.err(`keystand: not installed yet. Install it (${PW_STORE_URL}) and run this again.`);
  return false;
}

/** keystand pair playwright [--profile Default] [--to keychain|doppler:…|file:…] [--stdin] [--use] [--json] */
export async function cmdPairPlaywright(c: Ctx, flags: Flags, io: PwIO = realPwIO()): Promise<number> {
  const asJson = !!flags["--json"];
  const named = typeof flags["--profile"] === "string" ? flags["--profile"] : null;
  let profile = named ?? "Default";
  let chromeDir = typeof flags["--chrome-dir"] === "string" ? flags["--chrome-dir"] : null;
  if (chromeDir !== null && !CHROME_DIR_RE.test(chromeDir)) {
    c.err("keystand: --chrome-dir is Chrome's user-data folder, a full path (C:\\...\\ or /...)");
    return 2;
  }
  const interactive = !!io.openStore && !!io.profiles && io.term.stdinTty() && !flags["--stdin"] && !asJson;
  // which Chrome: unless both the folder and the profile were given, look for the ones that have the extension
  const folderGiven = named !== null && !named.includes("@");
  if (io.discover && !(chromeDir !== null && folderGiven) && (named === null || folderGiven || named.includes("@"))) {
    const all = await io.discover(chromeDir);
    const hits = named === null
      ? all
      : all.filter((f) => folderGiven ? f.profile === named : f.account?.toLowerCase() === named.toLowerCase());
    let pick: ChromeFound | null | undefined = hits.length === 1 ? hits[0] : null;
    if (hits.length > 1) {
      const labels = chromeLabels(hits);
      if (io.term.stdinTty() && io.term.ask && !flags["--stdin"] && !flags["--json"]) {
        c.out("The Playwright Extension is in more than one Chrome. Which one should Keystand use?");
        labels.forEach((l, i) => c.out(`  ${i + 1}. ${l}`));
        const n = Number((io.term.ask(`Type 1-${hits.length}:`) ?? "").trim());
        pick = hits[n - 1] ?? null;
        if (!pick) {
          c.err("keystand: that is not one of the numbers. Nothing was paired.");
          return 2;
        }
      } else {
        c.err(
          "keystand: the Playwright Extension is in more than one Chrome. Run the one you mean:\n" +
            hits.map((f) =>
              `  keystand pair playwright --profile "${f.profile}" --chrome-dir "${f.dir}"   (${
                f.account ?? f.profile
              })`
            ).join("\n"),
        );
        return 2;
      }
    }
    if (pick) {
      profile = pick.profile;
      chromeDir = pick.stock && chromeDir === null ? null : pick.dir;
      if (!flags["--json"]) {
        c.out(`Chrome: ${pick.account ?? pick.profile} (${pick.profile} in ${pick.dir})`);
      }
    } else if (named === null && interactive && (pick = await pickToInstall(c, io, chromeDir)) !== undefined) {
      if (!pick) {
        c.err("keystand: that is not one of the numbers. Nothing was paired.");
        return 2;
      }
      profile = pick.profile;
      chromeDir = pick.stock && chromeDir === null ? null : pick.dir;
      c.out(`Chrome: ${pick.account ?? pick.profile} (${pick.profile} in ${pick.dir})`);
    } else if (named === null) {
      if (asJson) {
        c.out(JSON.stringify({ paired: false, installed: false, url: PW_STORE_URL }, null, 2));
        return 2;
      }
      c.err(
        `keystand: no Chrome ${
          chromeDir ? `profile in ${chromeDir}` : "on this computer"
        } has the Playwright Extension. ` +
          `Install it in the Chrome you use, then run this again:\n  ${PW_STORE_URL}\n` +
          "(a Chrome with its own folder: open it first, or add --chrome-dir <its user-data folder>)",
      );
      return 2;
    }
  }
  if (profile.includes("@")) {
    const folder = (await io.folderOf?.(profile, chromeDir)) ?? null;
    if (!folder) {
      c.err(
        'keystand: no single Chrome profile is signed in with that address: give the folder instead (--profile "Profile 2"; chrome://version shows it)',
      );
      return 2;
    }
    profile = folder;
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
    c.err('keystand: --profile is a Chrome profile: its folder ("Default", "Profile 2") or the email signed in to it');
    return 2;
  }
  const say = (o: Record<string, unknown>, text: string) => (asJson ? c.out(JSON.stringify(o, null, 2)) : c.out(text));
  // only a profile that was seen, without the extension, counts as not installed: one that can't be inspected doesn't
  const seen = (await io.profiles?.(chromeDir))?.find((f) => f.profile === profile && (chromeDir !== null || f.stock));
  const missing = seen !== undefined && !seen.ext;
  let to: "keychain" | PwPlace | null = null;
  if ("--to" in flags) {
    const t = parsePlace(typeof flags["--to"] === "string" ? flags["--to"] : "", Deno.cwd());
    if (typeof t === "object" && "error" in t) {
      c.err(`keystand: ${t.error}`);
      return 2;
    }
    to = t;
  }
  // The Playwright way has no setup page to click on: the consent to automation is given in a terminal first
  if (TERMINAL_CONSENT_REQUIRED && !(await terminalConsent(c.home))) {
    say({ paired: false, consent: false, human: CONSENT_FIRST }, `keystand: ${CONSENT_FIRST}, then pair again`);
    return 2;
  }
  const useStdin = !!flags["--stdin"];
  // People only, like `keystand add`: an agent has no terminal and no token to give
  if (!io.term.stdinTty() && !useStdin) {
    if (missing) {
      say(
        { paired: false, installed: false, url: PW_STORE_URL },
        `keystand: the Playwright Extension isn't installed in that Chrome profile: ${PW_STORE_URL}`,
      );
      return 2;
    }
    say(
      { paired: false, human: "pair playwright is for the human at a terminal: ask them to run it" },
      "keystand: `pair playwright` is for you at a terminal (it asks for the extension's token with nothing shown). Run it yourself, not through an agent.",
    );
    return 2;
  }
  const prev = await readBrowser(c.home);
  runner ??= prev.playwright?.runner ?? null; // re-pairing to move the token keeps the runner
  // a pairing is this one only if it is the same profile folder of the same Chrome
  const before = pwPairings(prev).find((p) => p.profile === profile && sameChromeDir(p.chromeDir, chromeDir));
  // with --to the human is choosing where the token lives, so it is asked for (or piped) rather than looked up
  // Google Chrome's standard folder is "no folder", however it was named
  const dir = chromeDir !== null && !sameChromeDir(chromeDir, null) ? chromeDir : null;
  let found = to ? null : await findPwToken(profile, io, c.home, true, dir);
  if (found) {
    // The environment and Doppler hold a token with no Chrome's name on it, and a saved one may be another Chrome's
    // "Default". It is bound to this profile only if it was paired or saved for this Chrome, or this Chrome answers to it.
    const otherChrome = pwPairings(prev).some((p) => p.profile === profile) && !before;
    const own = found.where === "user"
      ? !!before || dir !== null || !otherChrome
      : found.where !== "environment" && found.where !== "doppler" &&
        (before ? true : dir === null && !otherChrome);
    if (!own && (await io.ping?.(runner, profile, chromeDir, found.token)) !== true) {
      if (!asJson) {
        c.out(
          `The token in ${
            found.where === "environment" ? `the environment (${PW_TOKEN_ENV})` : found.where
          } isn't confirmed to be this Chrome's, so it isn't used. This Chrome's own token is needed.`,
        );
      }
      found = null;
    }
  }
  if (!found && io.kind === "none" && to === "keychain") {
    say(
      { paired: false, error: "no Keychain on this system" },
      `keystand: no Keychain on this system for the token. Leave out --to (a file), or use --to file:PATH or --to doppler:project=NAME,config=NAME.`,
    );
    return 2;
  }
  let fresh: PwPlace | null = null; // the default file this run chooses for a token it is about to save
  let token: string | null = found?.token ?? null;
  let where: PwPairing["where"] | null = found?.where ?? null;
  if (found) {
    if (!asJson) {
      c.out(
        `Found the Playwright Extension token in ${
          where === "keychain"
            ? "your Keychain"
            : where === "file" || where === "user"
            ? "its file"
            : where === "environment"
            ? `the environment (${PW_TOKEN_ENV})`
            : "Doppler"
        }. Using it.`,
      );
    }
  } else {
    if (missing) {
      if (interactive) {
        if (!(await installInto(c, io, profile, chromeDir))) return 2;
      } else if (asJson && !useStdin) {
        say({ paired: false, installed: false, url: PW_STORE_URL }, "");
        return 2;
      } else if (useStdin) {
        c.err(`keystand: the Playwright Extension isn't installed in that Chrome profile: ${PW_STORE_URL}`);
      }
    }
    let raw: string | null = null;
    if (useStdin) raw = await io.term.stdin();
    let offered = false;
    if (!useStdin && io.copyClick && !asJson) {
      // The clipboard and a hidden paste prompt at once: whichever the human uses first.
      offered = io.term.stdinTty();
      raw = await io.copyClick(
        profile,
        chromeDir,
        (s) => c.out(s),
        offered ? () => io.term.hidden("token: ") : undefined,
      );
      if (offered) io.term.release?.();
    }
    if (!raw && !useStdin && !offered) {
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
    // default: the OS vault. The file is for where there is none, for another Chrome folder (the vault knows a profile
    // by name only), and for a vault that won't take it (locked, or an SSH session).
    let inVault = false;
    if (to === null && io.userFile && dir === null && io.kind && io.kind !== "none") {
      inVault = await io.keychain.set(profile, token);
      if (inVault) {
        where = "keychain";
        await io.forget?.(userPlace(c.home, profile, dir)); // an older token in the file must not shadow this one
      }
    }
    if (to === null && io.userFile && !inVault) fresh = userPlace(c.home, profile, dir);
    const dest = to && to !== "keychain" ? to : fresh;
    if (dest) {
      const why = await io.place.write(dest, token);
      if (why) {
        say({ paired: false, error: why }, `keystand: ${why}`);
        return 1;
      }
      where = dest.kind;
    } else if (!inVault) {
      if (!(await io.keychain.set(profile, token))) {
        say(
          { paired: false, error: "could not write the Keychain" },
          "keystand: could not write to the Keychain (is it unlocked?). Nothing was stored.",
        );
        return 1;
      }
      where = "keychain";
    }
  }
  // a token an older Keystand left in the file moves to the OS vault when it is paired again
  if (found && where === "user" && to === null && dir === null && io.kind && io.kind !== "none") {
    if (await io.keychain.set(profile, found.token)) {
      where = "keychain";
      await io.forget?.(userPlace(c.home, profile, dir));
    }
  }
  found = null;
  const home = c.home;
  const place = to && to !== "keychain"
    ? to
    : fresh ?? (to !== null || where === "keychain"
      ? undefined
      : where === "user"
      ? userPlace(home, profile, dir)
      : before?.place);
  const account = (await io.account?.(profile, chromeDir)) ?? null;
  // The last pairing decides the browser: pairing Playwright makes Playwright the browser (--keep leaves it as it was)
  const backend: Backend = flags["--keep"] ? (prev.backend === "playwright" ? "playwright" : "both") : "playwright";
  const pairing: PwPairing = {
    profile,
    at: io.now().toISOString(),
    where: where!,
    ...(account?.includes("@") ? { account } : {}),
    ...(place ? { place } : {}),
    ...(chromeDir ? { chromeDir } : {}),
    ...(runner ? { runner } : {}),
  };
  // The first pairing is the default. Another profile is added beside it; --use makes it the default.
  const same = pwPairings(prev).find((p) => p.profile === profile);
  const rest = pwPairings(prev).filter((p) => p.profile !== profile);
  const isDefault = !prev.playwright || prev.playwright.profile === profile || !!flags["--use"];
  const list = isDefault
    ? [pairing, ...rest]
    : pwPairings(prev).map((p) => p.profile === profile ? pairing : p).concat(same ? [] : [pairing]);
  await writeBrowser(home, {
    backend,
    playwright: list[0],
    ...(list.length > 1 ? { others: list.slice(1) } : {}),
  });
  const dsc = describePwToken(token!);
  token = null;
  const who = account ? `${profile} (${account})` : profile;
  if (!asJson && io.ping) {
    const up = await io.ping(pairing.runner ?? null, profile, chromeDir, null);
    if (up === true) c.out("Connected to Chrome.");
    else if (up === false) c.out("Saved, but Chrome didn't answer with this token. Is Chrome open on that profile?");
  }
  say(
    { paired: true, profile, ...(account ? { account } : {}), where, backend, token: dsc },
    `paired: the Playwright Extension in Chrome profile ${who} (token ${dsc}, in ${
      pairing.place ? placeWords(pairing.place) : where
    }; never shown)\n` +
      `browser: ${backend}${
        backend === "both"
          ? " (the Keystand extension stays the default)"
          : ": keystand get uses Playwright from now on"
      }\nKeep that token secret: it can control your whole Chrome.\n` +
      (same && !before
        ? `this replaces the pairing for "${profile}" in ${same.chromeDir ?? "your standard Chrome"}\n`
        : "") +
      (runner ? `runner: ${runner.dir} (deno ${runner.deno})\n` : "") +
      (isDefault ? "" : `beside ${list[0].account ?? list[0].profile}, which stays the default: use this one with ` +
        `keystand get <site> --profile ${account?.includes("@") ? account : `"${profile}"`}\n`) +
      `a project can choose with "browser": "keystand" or "playwright" in its .keystand.json\n` +
      `switch back: pair a Keystand extension (keystand pair <code>)   remove it: keystand pair revoke playwright`,
  );
  return 0;
}

/** The one Chrome profile folder signed in as this email; null when none is, or more than one. */
export async function chromeFolder(email: string, chromeDir: string | null): Promise<string | null> {
  const dir = chromeDataDir(chromeDir);
  if (!dir) return null;
  try {
    const f = join(dir, "Local State");
    fs.allow(f);
    const all = JSON.parse(await fs.readText(f))?.profile?.info_cache ?? {};
    const hits = Object.keys(all).filter((k) =>
      PROFILE_RE.test(k) && typeof all[k]?.user_name === "string" &&
      all[k].user_name.toLowerCase() === email.toLowerCase()
    );
    return hits.length === 1 ? hits[0] : null;
  } catch {
    return null;
  }
}

function chromeDataDir(chromeDir: string | null): string | null {
  return chromeDir || (standardChromeDirs(Deno.build.os, (n) => Deno.env.get(n))[0] ?? null);
}

/** Whose Chrome profile a folder is ("Default", "Profile 3"): the signed-in email, else the name Chrome shows. */
export async function chromeAccount(profile: string, chromeDir: string | null): Promise<string | null> {
  const dir = chromeDataDir(chromeDir);
  if (!dir) return null;
  try {
    const f = join(dir, "Local State");
    fs.allow(f);
    const p = JSON.parse(await fs.readText(f))?.profile?.info_cache?.[profile];
    const v = p?.user_name || p?.name;
    return typeof v === "string" && v ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ") : null;
  } catch {
    return null;
  }
}

/** The lines `pair list` adds for the Playwright pairings (empty when there are none), the default first. */
export async function pairListPlaywright(
  c: Ctx,
  io: PwIO = realPwIO(),
): Promise<{ lines: string[]; json: PwPairing | null; others: PwPairing[] }> {
  const b = await readBrowser(c.home);
  const all = pwPairings(b);
  const lines: string[] = [];
  for (const p of all) {
    const have = await io.keychain.has(p.profile);
    const account = (await io.account?.(p.profile, p.chromeDir ?? null)) ?? p.account ?? null;
    lines.push(
      `paired   playwright  ${p.profile}${account ? ` (${account})` : ""}  token ${
        p.place ? `in ${placeWords(p.place)}` : have ? "in the Keychain" : `in ${p.where}`
      }  since ${p.at}  ${
        p === b.playwright ? `browser: ${b.backend}${all.length > 1 ? "  default" : ""}` : "with --profile"
      }`,
    );
  }
  return { lines, json: b.playwright ?? null, others: b.others ?? [] };
}

/** pair revoke playwright [--profile X] | pair revoke --all (the Playwright part): forget the Keychain token and the
 * record, of one profile or of all. Returns how many pairings went. */
export async function revokePlaywright(c: Ctx, io: PwIO = realPwIO(), which: string | null = null): Promise<number> {
  const b = await readBrowser(c.home);
  const all = pwPairings(b);
  if (!all.length) return 0;
  const one = which === null ? null : pairingFor(b, which);
  if (which !== null && !one) return 0;
  const gone = one ? [one] : all;
  for (const p of gone) {
    await io.keychain.del(p.profile);
    if (p.place?.kind === "user") await io.forget?.(p.place);
    else if (p.place) c.out(`the token is still in ${placeWords(p.place)}: delete it there if you want it gone`);
  }
  const left = all.filter((p) => !gone.includes(p));
  await writeBrowser(
    c.home,
    left.length
      ? { backend: b.backend, playwright: left[0], ...(left.length > 1 ? { others: left.slice(1) } : {}) }
      : { backend: "keystand" },
  );
  return gone.length;
}
