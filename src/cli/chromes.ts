// Which Chromes on this computer have the Playwright Extension, for `keystand pair playwright`: the standard user-data folders
// (Chrome, Beta, Canary, Chromium) plus the --user-data-dir of every running Chrome. Of a browser's data this reads only Local
// State's profile folders, names and signed-in emails, and whether the extension's folder is there.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { powershellPath } from "../core/platform.ts";

export const PW_EXTENSION_ID = "mmlmfjhmonkocbjadbfplnigmagldckm";
export const PW_STORE_URL = `https://chromewebstore.google.com/detail/playwright-extension/${PW_EXTENSION_ID}`;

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

async function processes(os: string): Promise<string> {
  const [cmd, args] = os === "windows"
    ? [powershellPath() ?? "powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='chromium.exe'" | ForEach-Object { $_.CommandLine }`,
    ]]
    : ["ps", ["-axww", "-o", "args="]];
  try {
    const o = await new Deno.Command(cmd, { args, stdin: "null", stdout: "piped", stderr: "null" }).output();
    return o.success ? new TextDecoder().decode(o.stdout) : "";
  } catch {
    return ""; // the standard folders are still looked in
  }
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
  const std = standardChromeDirs(sys.os, sys.env);
  const dirs = only ? [only] : [...std, ...userDataDirsIn(await sys.processes())];
  const key = same(sys.os), seen = new Set<string>();
  const out: ChromeFound[] = [];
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
      if (!(await fs.isDir(ext).catch(() => false))) continue;
      const v = cache[profile]?.user_name || cache[profile]?.name;
      out.push({
        dir,
        stock: !!std[0] && key(std[0]) === key(dir),
        profile,
        account: typeof v === "string" && v ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ") : null,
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
