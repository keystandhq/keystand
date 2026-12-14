// Old names this build still reads. The product was KeyGal, then Keyrack (2026-12-06: renamed Keystand; the Python
// build is `keystand-py`, with `keyrack` and `keygal` symlinks). Written names are always the Keystand ones; read side:
//   env:       KEYSTAND_<NAME>, else KEYRACK_<NAME>, else KEYGAL_<NAME>
//   data dir:  ~/.keystand; an old real ~/.keyrack is renamed to it once (one rename, nothing copied) and
//              ~/.keyrack is left as a symlink to .keystand; an old ~/.keygal is read where it is (the Python
//              build moves that one)
//   project:   .keystand.json, else .keyrack.json, else .keygal.json
//   schemas:   keystand.x/N is written; keyrack.x/N and keygal.x/N are accepted wherever one is read
import * as fs from "./fs.ts";
import { join } from "./path.ts";
import { homeDir } from "./platform.ts";

export const NAME = "keystand";
export const OLD_NAMES = ["keyrack", "keygal"] as const;
export const DIR = ".keystand";
export const KEYRACK_DIR = ".keyrack";
export const OLD_DIR = ".keygal";
/** Every data dir name, newest first (the fs guard allows all of them). */
export const DIRS = [DIR, KEYRACK_DIR, OLD_DIR] as const;
export const PROJECT_FILE = ".keystand.json";
export const OLD_PROJECT_FILES = [".keyrack.json", ".keygal.json"] as const;

export type EnvGet = (name: string) => string | undefined;

export const denoEnv: EnvGet = (name) => {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined; // not granted: treat as unset
  }
};

/** Env var prefixes, newest first: KEYSTAND_ now, KEYRACK_ and KEYGAL_ from before the renames. */
export const ENV_PREFIXES = ["KEYSTAND_", "KEYRACK_", "KEYGAL_"] as const;

/** KEYSTAND_<name>, else KEYRACK_<name>, else the old KEYGAL_<name>, else `dflt`. The one way this build reads them. */
export function env(name: string, dflt?: string, get: EnvGet = denoEnv): string | undefined {
  for (const prefix of ENV_PREFIXES) {
    const v = get(prefix + name);
    if (v !== undefined) return v;
  }
  return dflt;
}

export function userHome(get: EnvGet = denoEnv): string {
  const h = homeDir(get); // $HOME; on Windows %USERPROFILE% first (src/core/platform.ts)
  if (!h) throw new Error(`keystand: ${Deno.build.os === "windows" ? "USERPROFILE" : "HOME"} is not set`);
  return h;
}

let warned = false;

/** Test hook: let the "both folders exist" warning print again. */
export function resetWarnedForTests(): void {
  warned = false;
}

let renameFolder: (from: string, to: string) => Promise<void> = fs.rename;
/** Test hook: replace the folder rename (null restores it), e.g. to act out another process moving first. */
export function setRenameForTests(f: ((from: string, to: string) => Promise<void>) | null): void {
  renameFolder = f ?? fs.rename;
}

/** The data dir under `base` (normally $HOME). ~/.keystand when it is a folder. Else a real ~/.keyrack folder is
 * moved to ~/.keystand (one rename) and ~/.keyrack becomes a symlink to `.keystand`, so the Python build and older
 * binaries keep finding everything; when this process may not do that (a binary with scoped write permission),
 * ~/.keyrack is used where it is. Else a ~/.keyrack symlink or an old ~/.keygal folder is read; else ~/.keystand (to
 * be created). Both ~/.keystand and a real ~/.keyrack: ~/.keystand wins, with one warning on stderr. */
export async function dataHome(base: string, warn: (s: string) => void = console.error): Promise<string> {
  const now = join(base, DIR), mid = join(base, KEYRACK_DIR), old = join(base, OLD_DIR);
  const midReal = (await fs.isDir(mid)) && !(await fs.isSymlink(mid));
  if (await fs.isDir(now)) {
    if (midReal && !warned) {
      warned = true;
      warn(`keystand: both ${now} and ${mid} exist; using ${now} (move what you need from ${mid}, then remove it)`);
    }
    return now;
  }
  if (midReal) {
    if (!(await fs.exists(now)) && fs.mayMoveFolders()) {
      try {
        await renameFolder(mid, now);
      } catch {
        // another process (a second helper, the Python build) may have moved it first: use where it went, so nothing
        // ever recreates a real ~/.keyrack; else someone holds it in a way we can't move: read it where it is
        if (await fs.isDir(now)) return now;
        return mid;
      }
      try {
        await fs.symlink(DIR, mid);
      } catch (x) {
        warn(`keystand: moved ${mid} to ${now} but couldn't leave a symlink at ${mid} (${(x as Error).message})`);
      }
      return now;
    }
    return mid;
  }
  if (await fs.isDir(mid)) return mid; // a ~/.keyrack symlink to somewhere else, with no ~/.keystand yet
  if (await fs.isDir(old)) return old;
  return now;
}

/** The project's file: .keystand.json, else an old .keyrack.json, else .keygal.json, else .keystand.json (to
 * create). */
export async function projectFile(root: string): Promise<string> {
  const now = join(root, PROJECT_FILE);
  if (await fs.exists(now)) return now;
  for (const o of OLD_PROJECT_FILES) if (await fs.exists(join(root, o))) return join(root, o);
  return now;
}

/** `value` names `schema` (keystand.x/N, or the same suffix given as keyrack.x/N), under any of the product's names
 * (keystand., keyrack., keygal.). */
export function schemaIs(value: unknown, schema: string): boolean {
  if (typeof value !== "string") return false;
  const suffix = (s: string) => {
    for (const n of [NAME, ...OLD_NAMES]) if (s.startsWith(n + ".")) return s.slice(n.length);
    return null;
  };
  const want = suffix(schema);
  return value === schema || (want !== null && suffix(value) === want);
}

/** keystand.<rest>: the schema name this build writes. */
export function schema(rest: string): string {
  return `${NAME}.${rest}`;
}
