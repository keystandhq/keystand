// Which Chromes on this computer have the Playwright Extension, for `keystand pair playwright`: the standard user-data folders
// (Chrome, Beta, Canary, Chromium) plus the --user-data-dir of every running Chrome. Of a browser's data this reads only Local
// State's profile folders, names and signed-in emails, and whether the extension's folder is there.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { processes } from "../helper/chromeprocs.ts";

export const PW_EXTENSION_ID = "mmlmfjhmonkocbjadbfplnigmagldckm";
export const PW_STORE_URL = `https://chromewebstore.google.com/detail/playwright-extension/${PW_EXTENSION_ID}`;

// ---------------------------------------------------------------- the two ways to let Keystand drive Chrome
// Said the same way by `keystand setup`, `doctor`, `pair` (nothing paired yet) and the agent's `setup --yes`
// (docs/browser-backend.md "The choice"). The Keystand extension is the documented default: it can only act on the sites
// in recipes and asks for the fewest permissions. Playwright is macOS and Windows only.
/** The website's setup steps (both ways, step by step). */
export const KEYSTAND_SETUP_URL = "https://keystand.dev/setup/";
/** The Keystand extension in the Chrome Web Store (public; given by the maintainer 2026-12-21). An extension paired with
 * another id is a developer copy (loaded unpacked). */
export const KEYSTAND_EXTENSION_ID = "kjnfpkchlpgdimenlbmpjmocgojcmlid";
export const KEYSTAND_STORE_URL = `https://chromewebstore.google.com/detail/keystand/${KEYSTAND_EXTENSION_ID}`;

/** A developer's copy: KEYSTAND_DEV is set, or the paired extension's id isn't the Web Store's (loaded unpacked). */
export function devCopy(extensionId?: string | null): boolean {
  let dev = false;
  try {
    dev = !!Deno.env.get("KEYSTAND_DEV");
  } catch { /* no env permission: not a developer run */ }
  return dev || (!!extensionId && extensionId !== KEYSTAND_EXTENSION_ID);
}

/** How to update an extension that is older than the helper: Web Store users never hear "pull the repo". */
export function extUpdateHow(dev: boolean): string {
  return dev
    ? "pull the repo, then `keystand reload` (or its reload button in chrome://extensions)"
    : "update the Keystand extension (Chrome updates it itself; chrome://extensions > Update)";
}
/** The one way the extension's pairing code is described, everywhere (CLI, docs, the skill, the extension's pages). */
export const EXT_CODE = "the 6-digit code in the Keystand extension's popup";
export const PAIR_EXT_CMD = `keystand pair <${EXT_CODE}>`;
export const PAIR_PW_CMD = "keystand pair playwright";
export type ChromeWay = "keystand" | "playwright";

export interface ChromeWayInfo {
  id: ChromeWay;
  name: string;
  why: string;
  /** one line for setup's question */
  short: string;
  get: string;
  next: string;
}

/** The ways this OS has, the recommended one first. */
export function chromeWays(os: string): ChromeWayInfo[] {
  const ext: ChromeWayInfo = {
    id: "keystand",
    name: "Keystand extension",
    why: "recommended; it can only act on the sites in recipes and has the narrowest access to Chrome",
    short: "recommended; acts only on the sites in recipes (a few sites can only delete keys with 2)",
    get: `add it to Chrome from ${KEYSTAND_STORE_URL} (steps: ${KEYSTAND_SETUP_URL})`,
    next: PAIR_EXT_CMD,
  };
  if (os !== "darwin" && os !== "windows") return [ext];
  ext.why += "; some newer revoke modes run only on Playwright"; // docs/browser-backend.md (engine 14 and 16)
  return [ext, {
    id: "playwright",
    name: "Playwright Extension",
    why: "Microsoft's; the token it gives can control your whole Chrome profile",
    short: "Microsoft's; its token can control your whole Chrome profile",
    get: `add it to Chrome from ${PW_STORE_URL}`,
    next: `${PAIR_PW_CMD}   (then click Copy in Chrome, or paste the token)`,
  }];
}

/** The ways as plain lines, for a person reading a terminal or an agent relaying them. */
export function chromeWayLines(os: string, indent = ""): string[] {
  const ways = chromeWays(os);
  const out = [
    ways.length > 1
      ? `${indent}Keystand drives your Chrome one of two ways. Pick one:`
      : `${indent}Keystand drives your Chrome through the Keystand extension:`,
  ];
  ways.forEach((w, i) => {
    out.push(`${indent}  ${i + 1}. ${w.name} (${w.why})`);
    out.push(`${indent}     Get it: ${w.get}`);
    out.push(`${indent}     Then:   ${w.next}`);
  });
  return out;
}

/** One `Next:` line naming both pair commands (or the one this OS has). */
export function pairNext(os: string): string {
  return chromeWays(os).length > 1
    ? `${PAIR_EXT_CMD}   (Keystand extension, recommended), or ${PAIR_PW_CMD}   (Playwright Extension)`
    : `${PAIR_EXT_CMD}   (get the Keystand extension: ${KEYSTAND_STORE_URL})`;
}

export interface ChromeFound {
  /** Chrome's user-data folder */
  dir: string;
  /** Google Chrome's own standard folder: a pairing there records no chromeDir */
  stock: boolean;
  /** the profile folder: "Default", "Profile 2" */
  profile: string;
  /** the signed-in email, else the name Chrome shows for the profile */
  account: string | null;
}

export interface ChromeSystem {
  os: string;
  env: (name: string) => string | undefined;
  /** the command lines of running processes, one per line */
  processes: () => Promise<string>;
}

type Env = (name: string) => string | undefined;

/** The standard user-data folders, Google Chrome's own first. */
export function standardChromeDirs(os: string, env: Env): string[] {
  if (os === "darwin") {
    const h = env("HOME");
    if (!h) return [];
    const a = `${h}/Library/Application Support`;
    return [`${a}/Google/Chrome`, `${a}/Google/Chrome Beta`, `${a}/Google/Chrome Canary`, `${a}/Chromium`];
  }
  if (os === "windows") {
    const l = env("LOCALAPPDATA");
    if (!l) return [];
    return ["Google\\Chrome", "Google\\Chrome Beta", "Google\\Chrome SxS", "Chromium"].map((d) =>
      `${l}\\${d}\\User Data`
    );
  }
  const h = env("HOME");
  if (!h) return [];
  const c = env("XDG_CONFIG_HOME") || `${h}/.config`;
  return [
    ...["google-chrome", "google-chrome-beta", "google-chrome-canary", "google-chrome-unstable", "chromium"].map((d) =>
      `${c}/${d}`
    ),
    `${h}/snap/chromium/common/chromium`,
  ];
}

/** The --user-data-dir of each Chrome or Chromium command line. Windows quotes a path with spaces (the whole argument or
 * its value); ps does not, so there the value runs to the next ` --` flag. */
export function userDataDirsIn(commandLines: string): string[] {
  const out = new Set<string>();
  for (const line of commandLines.split(/\r?\n/)) {
    if (!/chrome|chromium/i.test(line)) continue;
    const m = /"--user-data-dir=([^"]+)"|--user-data-dir=(?:"([^"]+)"|(.+?)(?=\s+--|\s+[a-z-]+:\/\/|\s*$))/.exec(line);
    const d = (m?.[1] ?? m?.[2] ?? m?.[3])?.trim().replace(/(?<=.[^:])[\\/]+$/, "");
    if (d && /^([A-Za-z]:[\\/]|\/)/.test(d)) out.add(d);
  }
  return [...out];
}

export function realChromeSystem(): ChromeSystem {
  const os = Deno.build.os;
  return { os, env: (n) => Deno.env.get(n), processes: () => processes(os) };
}

const same = (os: string) => (d: string) => {
  const s = d.replace(/(?<=.)[\\/]+$/, "");
  return os === "windows" ? s.replace(/\//g, "\\").toLowerCase() : s;
};

/** Do two recorded user-data folders mean the same Chrome? null/undefined = Google Chrome's standard folder. */
export function sameChromeDir(
  a: string | null | undefined,
  b: string | null | undefined,
  os: string = Deno.build.os,
): boolean {
  const std = standardChromeDirs(os, (n) => Deno.env.get(n))[0] ?? "";
  return same(os)(a || std) === same(os)(b || std);
}

/** The Chrome profiles that have the Playwright Extension: in `only` when given, else in every folder found. */
export async function findPlaywrightChromes(
  only: string | null,
  sys: ChromeSystem = realChromeSystem(),
): Promise<ChromeFound[]> {
  return (await findChromeProfiles(only, sys)).filter((f) => f.ext).map(({ ext: _, ...f }) => f);
}

/** Every Chrome profile there (same folders), with whether it has the Playwright Extension. */
export async function findChromeProfiles(
  only: string | null,
  sys: ChromeSystem = realChromeSystem(),
): Promise<(ChromeFound & { ext: boolean })[]> {
  const std = standardChromeDirs(sys.os, sys.env);
  const dirs = only ? [only] : [...std, ...userDataDirsIn(await sys.processes())];
  const key = same(sys.os), seen = new Set<string>();
  const out: (ChromeFound & { ext: boolean })[] = [];
  for (const dir of dirs) {
    if (seen.has(key(dir))) continue;
    seen.add(key(dir));
    let cache: Record<string, { user_name?: unknown; name?: unknown }> = {};
    try {
      const f = join(dir, "Local State");
      fs.allow(f);
      cache = JSON.parse(await fs.readText(f))?.profile?.info_cache ?? {};
    } catch {
      continue;
    }
    for (const profile of Object.keys(cache).sort()) {
      if (!/^(Default|Profile \d{1,3})$/.test(profile)) continue;
      const ext = join(dir, profile, "Extensions", PW_EXTENSION_ID);
      fs.allow(ext);
      const v = cache[profile]?.user_name || cache[profile]?.name;
      out.push({
        dir,
        stock: !!std[0] && key(std[0]) === key(dir),
        profile,
        account: typeof v === "string" && v ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ") : null,
        ext: await fs.isDir(ext).catch(() => false),
      });
    }
  }
  return out;
}

/** How each found profile is shown in a choice: its email, with the profile and folder when the email alone repeats. */
export function chromeLabels(all: ChromeFound[]): string[] {
  return all.map((f) => {
    const who = f.account ?? f.profile;
    const twins = all.filter((o) => (o.account ?? o.profile).toLowerCase() === who.toLowerCase());
    return twins.length > 1 ? `${who}  (${f.profile} in ${f.dir})` : who;
  });
}
