// `keystand pair playwright`: pair Keystand with the Playwright Extension in a Chrome profile, as the alternative to the Keystand
// extension's 6-digit code (docs/browser-backend.md). The extension's token is looked for in the vault first (the environment, the
// Keychain, Doppler) and used if found; otherwise it is asked for at a prompt that shows nothing (or read from a pipe), checked for
// shape, and kept in a file (~/.keystand/playwright.json, one user-level file for every folder; --to chooses the
// Keychain, Doppler or another file). It is never printed, never on a command line, never shown to an agent.
// The non-secret record of the pairing (which profile, when, where the token was found) is ~/.keystand/browser.json.
import { paint } from "./ui.ts";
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
import { done, failed } from "./outcome.ts";
import { ensureRunner, realRunnerDeps } from "./pwrunner.ts";

const AGAIN = "keystand pair playwright";
import { clipIO, COPY_PATH, openInChrome, tokenFromCopy } from "../helper/pwclip.ts";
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
const PASTE_PROMPT = "Paste the token and press Enter (it won't show): ";
/** The same prompt while the clipboard is watched too: the last line on screen says pasting is the other way in. */
const OR_PASTE_PROMPT = "Or paste the token here and press Enter (it won't show): ";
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
  /** put the token in the OS vault by default instead of the file. Off: the maintainer keeps it in a file (17 Dec 2026). */
  vaultToken?: boolean;
  /** wait for the human to press Copy in that Chrome's extension (macOS, Windows); absent = ask them to paste */
  copyClick?: (
    profile: string,
    chromeDir: string | null,
    say: (s: string) => void,
    paste?: (both?: boolean) => Promise<string | null>,
  ) => Promise<string | null>;
  /** this build has its own Playwright runner beside it (a release): a re-pair doesn't keep a recorded checkout */
  shipsRunner?: () => Promise<boolean>;
  /** make sure keystand-playwright is installed and current, asking the person first; false = it isn't */
  ensureRunner?: (say: (s: string) => void) => Promise<boolean>;
  /** does that Chrome answer with this token (null: with the one saved for it)? null = could not be tried */
  ping?: (
    runner: { dir: string; deno: string } | null,
    profile: string,
    chromeDir: string | null,
    token: string | null,
    home?: string,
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
          paste?: (both?: boolean) => Promise<string | null>,
        ) => tokenFromCopy(p, say, clipIO(dir), undefined, paste),
        openStore: (p: string, dir: string | null) => openInChrome(PW_STORE_URL, p, dir),
      }
      : {}),
    ensureRunner: (say) => ensureRunner(realRunnerDeps(say, (q) => prompt(q))),
    shipsRunner: async () =>
      import.meta.url.includes("/deno-compile-") && !!(await resolveBin("keystand-playwright").catch(() => null)),
    ping: async (runner, profile, chromeDir, token, home) => {
      try {
        // The installed keystand-playwright is started by the helper. This program must not be allowed to run it: Deno
        // refuses to overwrite a program it may run, and `keystand update` has to overwrite it.
        if (!runner) {
          if (!home) return null;
          const { call } = await import("./next.ts");
          const [st, r] = await call(home, "POST", "/p4/pwping", { profile, chromeDir, token }, 60_000);
          return st === 200 && typeof r?.ok === "boolean" ? r.ok : null;
        }
        const p = new Deno.Command(runner.deno, {
          args: ["run", "-A", "--no-prompt", "tools/pw_ping.ts"],
          cwd: runner.dir,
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
/** Which browser this person uses, for what Keystand says to them: null = nothing chosen yet, or both are paired. */
export async function usesBrowser(home: string): Promise<"keystand" | "playwright" | null> {
  if (!(await fs.exists(join(home, BROWSER_FILE)).catch(() => false))) return null;
  const b = await readBrowser(home);
  if (pickBackend(b) === "playwright") return "playwright";
  return b.backend === "keystand" && !b.playwright ? "keystand" : null;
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
  /** the user-data folder of the Chrome being paired or run (at pairing null = the standard one; a run's null = whichever
   * Chrome that profile's record names) */
  chromeDir: string | null = null,
): Promise<{ token: string; where: PwPairing["where"] } | null> {
  const all = home ? pwPairings(await readBrowser(home)) : [];
  // at pairing, and for a run in a Chrome with its own folder, only a record of the same Chrome is this pairing: two
  // Chromes can both have a "Default", and that one's token is saved as "Default @ <folder>"
  const named = forPairing || (chromeDir !== null && !sameChromeDir(chromeDir, null));
  const paired = all.find((p) => p.profile === profile && (!named || sameChromeDir(p.chromeDir, chromeDir)));
  const dir = named ? chromeDir : paired?.chromeDir ?? null;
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
  c.out("You have more than one Chrome. Which one should Keystand use?");
  chromeLabels(all).forEach((l, i) => c.out(`  ${i + 1}. ${l}`));
  return all[Number((io.term.ask(`Type 1-${all.length}:`) ?? "").trim()) - 1] ?? null;
}

/** Wait for the Playwright Extension's folder to appear in that profile (about 3 minutes; Ctrl+C ends the process). */
async function installInto(c: Ctx, io: PwIO, profile: string, chromeDir: string | null): Promise<boolean> {
  c.out("First, Chrome needs a free extension called Playwright Extension.");
  c.out(
    (await io.openStore!(profile, chromeDir))
      ? 'In the Chrome window that just opened, click "Add to Chrome".'
      : `Open this in Chrome and click "Add to Chrome": ${PW_STORE_URL}`,
  );
  c.out("Keystand is waiting for that click and goes on by itself. It waits 3 minutes. (Ctrl+C to stop)");
  for (let s = 0; s < 180; s += 2) {
    if (s === 60 || s === 120) c.out(`Still waiting for "Add to Chrome": ${s === 60 ? "2 minutes" : "1 minute"} left.`);
    await io.sleep?.(2000);
    const now = await io.profiles!(chromeDir);
    if (now.some((f) => f.ext && f.profile === profile && (chromeDir !== null || f.stock))) {
      c.out("Installed.");
      return true;
    }
  }
  c.err(`Add the extension here, in that Chrome: ${PW_STORE_URL}`);
  failed(
    c,
    "Not paired: the extension wasn't added within 3 minutes. Nothing was saved",
    `${AGAIN}   (after you click "Add to Chrome" on that page)`,
  );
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
        c.out("You have more than one Chrome. Which one should Keystand use?");
        labels.forEach((l, i) => c.out(`  ${i + 1}. ${l}`));
        const n = Number((io.term.ask(`Type 1-${hits.length}:`) ?? "").trim());
        pick = hits[n - 1] ?? null;
        if (!pick) {
          failed(c, "Not paired: that wasn't one of the numbers. Nothing was saved", AGAIN);
          return 2;
        }
      } else {
        c.err(
          "You have more than one Chrome with the extension. The command for each:\n" +
            hits.map((f) =>
              `  keystand pair playwright --profile "${f.profile}" --chrome-dir "${f.dir}"   (${
                f.account ?? f.profile
              })`
            ).join("\n"),
        );
        failed(c, "Not paired: Keystand doesn't know which Chrome you mean", "run one of the commands above");
        return 2;
      }
    }
    if (pick) {
      profile = pick.profile;
      chromeDir = pick.stock && chromeDir === null ? null : pick.dir;
      if (!flags["--json"]) c.out(`Pairing with ${pick.account ?? "your Chrome"}`);
    } else if (named === null && interactive && (pick = await pickToInstall(c, io, chromeDir)) !== undefined) {
      if (!pick) {
        failed(c, "Not paired: that wasn't one of the numbers. Nothing was saved", AGAIN);
        return 2;
      }
      profile = pick.profile;
      chromeDir = pick.stock && chromeDir === null ? null : pick.dir;
      c.out(`Pairing with ${pick.account ?? "your Chrome"}`);
    } else if (named === null) {
      if (asJson) {
        c.out(JSON.stringify({ paired: false, installed: false, url: PW_STORE_URL }, null, 2));
        return 2;
      }
      c.err(`Chrome needs a free extension called Playwright Extension. Add it here:\n  ${PW_STORE_URL}`);
      c.err("(Already added it? Open that Chrome first.)");
      failed(c, "Not paired: no Chrome here has the extension yet", AGAIN);
      return 2;
    }
  }
  if (profile.includes("@")) {
    const folder = (await io.folderOf?.(profile, chromeDir)) ?? null;
    if (!folder) {
      failed(
        c,
        `Not paired: couldn't find one Chrome signed in as ${profile}`,
        `${AGAIN}   (it finds your Chrome for you)`,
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
    if (asJson) say({ paired: false, consent: false, human: CONSENT_FIRST }, "");
    else failed(c, "Not paired: first you need to allow Keystand to use your Chrome", "keystand consent");
    return 2;
  }
  const useStdin = !!flags["--stdin"];
  // At a terminal only (the user's, or their agent's with them): the token is the person's Copy click in Chrome
  if (!io.term.stdinTty() && !useStdin) {
    if (missing) {
      if (asJson) say({ paired: false, installed: false, url: PW_STORE_URL }, "");
      else {
        c.err(`Chrome needs a free extension called Playwright Extension. Add it here:\n  ${PW_STORE_URL}`);
        failed(c, "Not paired: that Chrome doesn't have the extension yet", `${AGAIN}   (in your own terminal)`);
      }
      return 2;
    }
    if (asJson) {
      say({
        paired: false,
        human: "pair playwright runs at a terminal and the user presses Copy in Chrome: run it with them in a " +
          "terminal, explaining that the token can control their whole Chrome",
      }, "");
    } else {
      failed(
        c,
        "Not paired: pairing runs at a terminal, and you press Copy in Chrome (your agent may run it with you there)",
        `${AGAIN}   (in your terminal)`,
      );
    }
    return 2;
  }
  // before any token is asked for: the program that will use it has to be here
  if (!runner && !asJson && !useStdin && io.ensureRunner && !(await io.ensureRunner((s) => c.out(s)))) {
    failed(c, "Not paired yet: Keystand can't use the Playwright Extension without that program", AGAIN);
    return 2;
  }
  const prev = await readBrowser(c.home); // a pairing is this one only if it is the same profile folder of the same Chrome
  const before = pwPairings(prev).find((p) => p.profile === profile && sameChromeDir(p.chromeDir, chromeDir));
  // Re-pairing the same Chrome profile keeps the checkout it recorded, only where there is no shipped runner (a release
  // would run that old code forever). No other pairing inherits one.
  if (!runner && !(await io.shipsRunner?.())) runner = before?.runner ?? null;
  // with --to the human is choosing where the token lives, so it is asked for (or piped) rather than looked up
  // Google Chrome's standard folder is "no folder", however it was named
  const dir = chromeDir !== null && !sameChromeDir(chromeDir, null) ? chromeDir : null;
  // a token piped in with --stdin is the answer too: a saved one must not be kept over it (it may be a wrong paste)
  let found = to || useStdin ? null : await findPwToken(profile, io, c.home, true, dir);
  let answered = false; // that Chrome answered to the token we will use
  if (found) {
    // The environment and Doppler hold a token with no Chrome's name on it, and a saved one may be another Chrome's
    // "Default". It is bound to this profile only if it was paired or saved for this Chrome, or this Chrome answers to it.
    const otherChrome = pwPairings(prev).some((p) => p.profile === profile) && !before;
    const own = found.where === "user"
      ? !!before || dir !== null || !otherChrome
      : found.where !== "environment" && found.where !== "doppler" &&
        (before ? true : dir === null && !otherChrome);
    // A person's run tries even this Chrome's own saved token first: it may have been replaced in the extension.
    if (!asJson && io.ping) c.out("Checking the token Keystand already has for this Chrome. This can take a minute...");
    const up = !own || !asJson ? (await io.ping?.(runner, profile, chromeDir, found.token, c.home)) ?? null : null;
    answered = up === true;
    if (own ? up === false : up !== true) {
      if (!asJson) c.out("Keystand has a token for this Chrome, but it doesn't work any more. Let's get the new one.");
      found = null;
    }
  }
  if (!found && io.kind === "none" && to === "keychain") {
    if (asJson) say({ paired: false, error: "no Keychain on this system" }, "");
    else failed(c, "Not paired: this computer has no Keychain to keep the token in. Nothing was saved", AGAIN);
    return 2;
  }
  let fresh: PwPlace | null = null; // the default file this run chooses for a token it is about to save
  let token: string | null = found?.token ?? null;
  let where: PwPairing["where"] | null = found?.where ?? null;
  if (found) {
    if (!asJson) c.out("Keystand already has the token for this Chrome, so there's nothing to copy.");
  } else {
    if (missing) {
      if (interactive) {
        if (!(await installInto(c, io, profile, chromeDir))) return 2;
      } else if (asJson && !useStdin) {
        say({ paired: false, installed: false, url: PW_STORE_URL }, "");
        return 2;
      } else if (useStdin) {
        c.err(`Note: that Chrome doesn't have the Playwright Extension yet. Add it here: ${PW_STORE_URL}`);
      }
    }
    let raw: string | null = null;
    if (useStdin) raw = await io.term.stdin();
    let offered = false;
    if (!useStdin && io.copyClick && !asJson) {
      // The clipboard and a hidden paste prompt at once: whichever the human uses first. Only a real terminal is read.
      offered = io.term.stdinTty();
      let pasted = false; // the prompt answered (a paste, Enter or Ctrl+C), not the clipboard
      raw = await io.copyClick(
        profile,
        chromeDir,
        (s) => s.split("\n").forEach((l, i) => c.out(c.ui ? paint(c.ui, l, i ? "dim" : "bold") : l)),
        offered
          ? (both) => io.term.hidden(both ? OR_PASTE_PROMPT : PASTE_PROMPT).finally(() => (pasted = true))
          : undefined,
      );
      if (offered) io.term.release?.();
      if (raw && !pasted) c.out("Got the token from your copy.");
    }
    if (!raw && !useStdin && !offered) {
      if (!asJson) c.out(`Keystand needs the Playwright Extension's token.\nIn Chrome: ${COPY_PATH}.`);
      raw = await io.term.hidden(PASTE_PROMPT);
    }
    token = parsePwToken(raw ?? "");
    if (!token) {
      if (asJson) {
        say({ paired: false, error: "that is not a Playwright Extension token (43 letters, digits, - or _)" }, "");
      } else {
        failed(
          c,
          raw?.trim()
            ? "Not paired: what you pasted isn't the token. Nothing was saved"
            : "Not paired: stopped before a token came in. Nothing was saved",
          useStdin
            ? `${AGAIN}   (in your own terminal: it takes the token from Chrome)`
            : `${AGAIN}   (then click Copy in Chrome, or paste the token)`,
        );
      }
      raw = null;
      return 1;
    }
    // default: the OS vault. The file is for where there is none, for another Chrome folder (the vault knows a profile
    // by name only), and for a vault that won't take it (locked, or an SSH session).
    let inVault = false;
    if (io.vaultToken && to === null && io.userFile && dir === null && io.kind && io.kind !== "none") {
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
        if (asJson) say({ paired: false, error: why }, "");
        else {
          c.err(why);
          failed(c, "Not paired: the token couldn't be saved", AGAIN);
        }
        return 1;
      }
      where = dest.kind;
    } else if (!inVault) {
      if (!(await io.keychain.set(profile, token))) {
        if (asJson) say({ paired: false, error: "could not write the Keychain" }, "");
        else {failed(
            c,
            "Not paired: your Mac's Keychain is locked, so nothing was saved",
            `${AGAIN}   (after unlocking it)`,
          );}
        return 1;
      }
      where = "keychain";
    }
  }
  const saved = found !== null; // the token was already here: nobody copied one just now
  // a token an older Keystand left in the file moves to the OS vault when it is paired again
  if (io.vaultToken && found && where === "user" && to === null && dir === null && io.kind && io.kind !== "none") {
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
  if (asJson) {
    say({ paired: true, profile, ...(account ? { account } : {}), where, backend, token: dsc }, "");
    return 0;
  }
  if (io.ping && !answered) c.out("Checking that Chrome answers...");
  // ✓ only when that Chrome answered to the token just now
  const up = answered ? true : io.ping ? await io.ping(pairing.runner ?? null, profile, chromeDir, null, c.home) : null;
  const name = account ?? "your Chrome";
  if (same && !before) c.out(`This replaces the other Chrome you had paired in that spot.`);
  if (up === false) {
    c.out("The token is saved, but Chrome didn't answer to it.");
    if (saved) {
      const which = list.length > 1 ? ` --profile ${account?.includes("@") ? account : `"${profile}"`}` : "";
      failed(
        c,
        `Not working: ${name} didn't answer. If Chrome is open, the saved token is out of date`,
        `keystand pair revoke playwright${which}   (then pair again)`,
      );
    } else {
      failed(c, `Not working yet: ${name} didn't answer`, `open that Chrome, then run  ${AGAIN}`);
    }
    return 0;
  }
  const def = list[0].account ?? "your first Chrome";
  let next = "keystand init   (in your project folder)";
  if (backend === "both") c.out("Keystand keeps using its own extension by default.");
  else if (!isDefault) {
    c.out(`Keystand will still use ${def} by default.`);
    next = `${AGAIN} --use --profile ${account?.includes("@") ? account : `"${profile}"`}   (to use this one instead)`;
  } else if (list.length > 1) c.out(`Keystand will use ${name} from now on.`);
  if (up === true) {
    const which = list.length > 1 ? ` --profile ${account?.includes("@") ? account : `"${profile}"`}` : "";
    c.out(`Keystand can now work in this Chrome. To stop that: keystand pair revoke playwright${which}`);
    done(c, `Paired with ${account ?? `your Chrome profile "${profile}"`}`, next);
  } else done(c, `Token saved for ${name}, but not tested yet. Your first key will test it`, next, "wait");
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
