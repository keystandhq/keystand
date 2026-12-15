// The one place that knows which OS Keystand runs on (docs/windows.md). Everything here is a pure function of its
// arguments (the OS and the environment are parameters, defaulting to the real ones) so the Windows rules are
// tested on macOS with simulated inputs (tests/deno/windows_test.ts). No side effects: the file system calls
// (chmod, icacls) live in src/core/fs.ts and the process calls (taskkill) in src/helper/stores/runner.ts, the only
// modules the core_test rules allow to do them.
//
// Nothing in this file changes what macOS and Linux do: every Windows branch is behind `win`.

export type EnvGet = (name: string) => string | undefined;

export const OS: string = Deno.build.os;
export const isWindows: boolean = Deno.build.os === "windows";

const denoEnv: EnvGet = (k) => {
  try {
    return Deno.env.get(k);
  } catch {
    return undefined; // a binary without that env permission
  }
};

/** The user's home folder: $HOME; on Windows %USERPROFILE% first (HOME may be an MSYS path under Git Bash), then
 * %HOMEDRIVE%%HOMEPATH%. null when none is set. */
export function homeDir(get: EnvGet = denoEnv, win: boolean = isWindows): string | null {
  if (win) {
    const up = get("USERPROFILE");
    if (up) return up;
    const d = get("HOMEDRIVE"), p = get("HOMEPATH");
    if (d && p) return d + p;
  }
  return get("HOME") || null;
}

/** Keystand's data folder name, under the home folder on every OS (src/core/compat.ts DIR). */
export const DATA_DIR_NAME = ".keystand";

export function dataDir(get: EnvGet = denoEnv, win: boolean = isWindows): string | null {
  const h = homeDir(get, win);
  if (!h) return null;
  const sep = win ? "\\" : "/";
  return h.replace(/[\\/]+$/, "") + sep + DATA_DIR_NAME;
}

/** The separator between PATH entries. */
export const pathDelimiter = (win: boolean = isWindows) => win ? ";" : ":";

/** Path-like text: a POSIX path into a user or temp area, `~/`, a Windows drive path (C:\ or C:/), a UNC path
 * (\\server\share) or a home-relative backslash path. The ledger refuses such text (it must not be a map to
 * secrets); the same rule is in src/core/ledger.ts PATHLIKE and the SQLite CHECKs. `s` is plain text (not JSON). */
export function pathLike(s: string): boolean {
  return /(^|[\s"'=])(\/Users\/|\/home\/|\/private\/|\/tmp\/|\/var\/|[A-Za-z]:[\\/]|\\\\[^\\\s]|~[\\/]|%[A-Za-z]+%[\\/])/
    .test(s);
}

/** True for an absolute path in the given OS's notation. */
export function isAbsolutePath(p: string, win: boolean = isWindows): boolean {
  if (p.startsWith("/")) return true;
  return win && (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p));
}

/** Executable extensions to try on Windows, from %PATHEXT% (lowercased, leading dot), in order. Only the ones a
 * process can start directly: .exe, .com, .cmd, .bat (never .js, .vbs, .ps1: not run without a shell/host). */
export function pathExts(get: EnvGet = denoEnv): string[] {
  const raw = get("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD";
  const ok = new Set([".exe", ".com", ".cmd", ".bat"]);
  const out = raw.split(";").map((e) => e.trim().toLowerCase()).filter((e) => ok.has(e));
  return out.length ? out : [".exe", ".cmd"];
}

/** The file names to look for when resolving `name` in one PATH folder: just the name on POSIX; on Windows the name
 * itself when it already has an executable extension, else the name plus each PATHEXT extension (.exe before .cmd). */
export function exeCandidates(name: string, win: boolean = isWindows, get: EnvGet = denoEnv): string[] {
  if (!win) return [name];
  const exts = pathExts(get);
  const lower = name.toLowerCase();
  if (exts.some((e) => lower.endsWith(e))) return [name];
  // order: .exe first (a real binary beats a shim), then the rest in PATHEXT order
  const ordered = [".exe", ...exts.filter((e) => e !== ".exe")];
  return ordered.map((e) => name + e);
}

/** `name` with .exe appended on Windows when it has no extension (for compiled binaries: keystand-helper.exe). */
export function exeName(name: string, win: boolean = isWindows): string {
  return win && !/\.[A-Za-z0-9]{1,4}$/.test(name) ? name + ".exe" : name;
}

/** Can this file be started directly? .cmd/.bat run through cmd.exe (which Deno does for them); see runner.ts. */
export function isBatchFile(p: string): boolean {
  return /\.(cmd|bat)$/i.test(p);
}

/** System32 file, from %SystemRoot% (never PATH: a planted powershell.exe earlier on PATH must not run). null when
 * %SystemRoot% is unset or not a drive path. */
export function system32(file: string, get: EnvGet = denoEnv): string | null {
  const root = get("SystemRoot") ?? get("SYSTEMROOT") ?? get("windir");
  if (!root || !/^[A-Za-z]:[\\/]/.test(root)) return null;
  return root.replace(/[\\/]+$/, "") + "\\System32\\" + file;
}

/** Windows PowerShell 5.1 (every Windows 10 1809+ and 11), by absolute path. */
export function powershellPath(get: EnvGet = denoEnv): string | null {
  const s = system32("WindowsPowerShell\\v1.0\\powershell.exe", get);
  return s;
}

/** The user name icacls grants: DOMAIN\user, from %USERDOMAIN%\%USERNAME%. null when it isn't a plain name. */
export function aclUser(get: EnvGet = denoEnv): string | null {
  return aclUsers(get)[0] ?? null;
}

/** The names to try, in order: DOMAIN\user, then the bare user name. A process started over SSH sees
 * USERDOMAIN=WORKGROUP for a local account, which names no account ("No mapping between account names and security
 * IDs"); the bare name resolves to the local account first. Only plain names. */
export function aclUsers(get: EnvGet = denoEnv): string[] {
  const u = get("USERNAME");
  if (!u) return [];
  const d = get("USERDOMAIN");
  const ok = (n: string) => /^[\w .@\\-]{1,120}$/.test(n) && !n.includes("..");
  return [...new Set([d ? `${d}\\${u}` : u, u])].filter(ok);
}

/** The icacls arguments that leave `path` readable and writable only by `user` (no inherited entries). A folder
 * grants (OI)(CI) so what is created inside inherits it. */
export function icaclsArgs(path: string, user: string, isDir: boolean): string[] {
  if (!/^[\w .@\\-]{1,120}$/.test(user)) throw new Error("keystand: unexpected user name for icacls");
  if (path.includes("\x00") || path.startsWith("-")) throw new Error("keystand: unexpected path for icacls");
  return [path, "/inheritance:r", "/grant:r", `${user}:${isDir ? "(OI)(CI)F" : "F"}`];
}

/** Windows path notation for a path given with `/` (what src/core/path.ts hands out): C:/a/b to C:\a\b. */
export function toNative(p: string, win: boolean = isWindows): string {
  return win ? p.replaceAll("/", "\\") : p;
}

// ---- what a person reads on this OS (help text, doctor lines, paths in messages; docs/windows.md "Words and paths")
// On Windows: `~/.keystand/tour` reads `%USERPROFILE%\.keystand\tour`, a home-folder path the same, `0600` reads
// "owner-only" (Keystand restricts the file to your account with icacls; there are no mode bits). Elsewhere the text
// is unchanged. Display only: never feed the result back into a file call.

/** "0600" on macOS and Linux, "owner-only" on Windows. */
export const ownerOnly = (win: boolean = isWindows): string => win ? "owner-only" : "0600";

/** A path as a person on this OS writes it. Windows: the home folder (or `~`) becomes %USERPROFILE%, slashes become
 * backslashes. Elsewhere unchanged. */
export function showPath(p: string, win: boolean = isWindows, get: EnvGet = denoEnv): string {
  if (!win) return p;
  let s = p.replaceAll("/", "\\");
  const home = homeDir(get, true)?.replaceAll("/", "\\").replace(/\\+$/, "");
  if (s === "~" || s.startsWith("~\\")) s = "%USERPROFILE%" + s.slice(1);
  else if (home && (s.toLowerCase() === home.toLowerCase() || s.toLowerCase().startsWith(home.toLowerCase() + "\\"))) {
    s = "%USERPROFILE%" + s.slice(home.length);
  }
  return s;
}

/** Prose with `~/...` paths and "0600" in it, as a person on this OS reads it (Windows: %USERPROFILE%\..., backslashes,
 * "owner-only"). Elsewhere unchanged. */
export function forPeople(text: string, win: boolean = isWindows): string {
  if (!win) return text;
  return text
    .replace(
      /~\/[A-Za-z0-9_.\-/*<>]*[A-Za-z0-9_*>]|~\/(?=[\s`)'",;:]|$)/g,
      (m) => "%USERPROFILE%\\" + m.slice(2).replaceAll("/", "\\"),
    )
    .replace(/\b0600\b/g, "owner-only");
}

/** The taskkill arguments that end a process and everything it started (`taskkill /T /F /PID`).
 * Used by the store runner's timeout (runner.ts runs it). */
export function taskkillArgs(pid: number): string[] {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("keystand: bad pid");
  return ["/T", "/F", "/PID", String(pid)];
}

/** Where a browser keeps its profiles on this OS, as [label, folder] (for `keystand profiles` hints and docs: the
 * extension still reports its own profile name when it pairs; nothing here reads these folders). */
export function chromeUserDataDirs(win: boolean, os: string, get: EnvGet): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (win) {
    const local = get("LOCALAPPDATA");
    if (local) {
      const b = local.replace(/[\\/]+$/, "");
      out.push(["Chrome", `${b}\\Google\\Chrome\\User Data`]);
      out.push(["Chrome Beta", `${b}\\Google\\Chrome Beta\\User Data`]);
      out.push(["Chrome for Testing", `${b}\\Google\\Chrome for Testing\\User Data`]);
      out.push(["Chromium", `${b}\\Chromium\\User Data`]);
      out.push(["Edge", `${b}\\Microsoft\\Edge\\User Data`]);
      out.push(["Brave", `${b}\\BraveSoftware\\Brave-Browser\\User Data`]);
    }
    return out;
  }
  const h = get("HOME");
  if (!h) return out;
  if (os === "darwin") {
    const b = `${h}/Library/Application Support`;
    out.push(["Chrome", `${b}/Google/Chrome`], ["Chrome for Testing", `${b}/Google/Chrome for Testing`]);
    out.push(["Chromium", `${b}/Chromium`], ["Edge", `${b}/Microsoft Edge`], [
      "Brave",
      `${b}/BraveSoftware/Brave-Browser`,
    ]);
  } else {
    const c = get("XDG_CONFIG_HOME") || `${h}/.config`;
    out.push(["Chrome", `${c}/google-chrome`], ["Chromium", `${c}/chromium`], ["Edge", `${c}/microsoft-edge`]);
    out.push(["Brave", `${c}/BraveSoftware/Brave-Browser`]);
  }
  return out;
}

/** The environment variables a child process may inherit (no secrets; each store adds only its own auth variables). */
export const BASE_ENV_POSIX = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR"];
/** Windows: what a console program needs to find its own files and config. */
export const BASE_ENV_WINDOWS = [
  "SystemRoot",
  "windir",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "PATHEXT",
  "COMSPEC",
  "TEMP",
  "TMP",
  "USERNAME",
  "USERDOMAIN",
];
export const baseEnvNames = (win: boolean = isWindows): string[] =>
  win ? [...BASE_ENV_POSIX, ...BASE_ENV_WINDOWS] : [...BASE_ENV_POSIX];
