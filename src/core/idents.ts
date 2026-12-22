// Identifier allowlists (kgstores/base.py _RULES / validate). Every identifier is checked at the boundary.
import { pyMatch } from "./patterns.ts";

export const RULES: Record<string, RegExp> = {
  site: /^[a-z0-9][a-z0-9_-]{0,63}$/,
  key_id: /^[0-9a-f]{12}$/,
  var: /^[A-Z][A-Z0-9_]{0,63}$/,
  label: /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  account: /^[A-Za-z0-9][A-Za-z0-9._%+@-]{0,253}$/,
  name: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/,
  vault: /^[A-Za-z0-9][A-Za-z0-9 _.@-]{0,99}$/,
  item: /^[A-Za-z0-9][A-Za-z0-9_./-]{0,250}$/,
  repo: /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/,
  project_id: /^p-[0-9a-f]{8}$/,
  opaque: /^[A-Za-z0-9][A-Za-z0-9_:./@=+-]{0,511}$/,
  region: /^[a-z0-9][a-z0-9-]{0,30}$/,
  file: /^\.env[A-Za-z0-9_.-]{0,60}$/,
  envname: /^[a-z][a-z0-9_-]{0,39}$/,
};

export const ENV_DENY_EXACT = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "ENV",
  "BASH_ENV",
  "IFS",
  "NODE_OPTIONS",
  "PS4",
  "PROMPT_COMMAND",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "LANG",
  "PWD",
  "OLDPWD",
  "EDITOR",
  "VISUAL",
  "PAGER",
  // Windows: where a program looks for itself and its files (names are case-insensitive there)
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PATHEXT",
  "COMSPEC",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "USERNAME",
]);
export const ENV_DENY_PREFIX = [
  "LD_",
  "DYLD_",
  "PYTHON",
  "GIT_",
  "SSH_",
  "KEYSTAND_",
  "KEYRACK_",
  "KEYGAL_",
  "NODE_",
  "PERL",
  "RUBY",
];

export class InvalidIdent extends Error {}

// Python str.strip() whitespace (ASCII + Unicode spaces); JS trim() covers the same set in practice.
const stripped = (s: string) => s.trim();

export function validate(kind: string, value: unknown, optional = false): string | null {
  if (value == null && optional) return null;
  const rule = RULES[kind];
  if (
    typeof value !== "string" || !pyMatch(rule, value) || value !== stripped(value) || value.startsWith("-") ||
    value.split("/").includes("..")
  ) {
    throw new InvalidIdent(`invalid ${kind}`);
  }
  if (kind === "var" && (ENV_DENY_EXACT.has(value) || ENV_DENY_PREFIX.some((p) => value.startsWith(p)))) {
    throw new InvalidIdent(`invalid ${kind}: ${value} is reserved`);
  }
  return value;
}

export function valid(kind: string, value: unknown): boolean {
  try {
    validate(kind, value);
    return true;
  } catch {
    return false;
  }
}
