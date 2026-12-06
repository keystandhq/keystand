// Keyrack used to be called KeyGal (kgstores/compat.py); this build is now Keystand. What the old names still reach,
// read side: KEYSTAND_<NAME> wins over KEYRACK_<NAME>, which wins over KEYGAL_<NAME>; the data dir is ~/.keyrack, else an old ~/.keygal; schema names
// keygal.* are accepted where keyrack.* is expected. Unlike the Python build, this build never moves
// ~/.keygal (the Python helper does that once); it only reads what is there.
import * as fs from "./fs.ts";
import { join } from "./path.ts";

export const NAME = "keyrack";
export const OLD_NAME = "keygal";
export const DIR = ".keyrack";
export const OLD_DIR = ".keygal";
export const PROJECT_FILE = ".keyrack.json";
export const OLD_PROJECT_FILE = ".keygal.json";

export type EnvGet = (name: string) => string | undefined;

export const denoEnv: EnvGet = (name) => {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined; // not granted: treat as unset
  }
};

/** Env var prefixes, newest first: this build is Keystand; KEYRACK_ is shared with the Python build; KEYGAL_ is old. */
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
  const h = get("HOME");
  if (!h) throw new Error("keystand: HOME is not set");
  return h;
}

/** ~/.keyrack if it is a folder, else an old ~/.keygal folder, else ~/.keyrack (to be created). */
export async function dataHome(base: string): Promise<string> {
  const now = join(base, DIR), old = join(base, OLD_DIR);
  if (await fs.isDir(now)) return now;
  if (await fs.isDir(old)) return old;
  return now;
}

/** The project's file: .keyrack.json, else an old .keygal.json, else .keyrack.json (to create). */
export async function projectFile(root: string): Promise<string> {
  const now = join(root, PROJECT_FILE), old = join(root, OLD_PROJECT_FILE);
  if (!(await fs.exists(now)) && await fs.exists(old)) return old;
  return now;
}

/** `value` names `schema` (keyrack.x/N), or the same schema under the old name (keygal.x/N). */
export function schemaIs(value: unknown, schema: string): boolean {
  return value === schema ||
    (typeof value === "string" && schema.startsWith(NAME + ".") && value === OLD_NAME + schema.slice(NAME.length));
}
