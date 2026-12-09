// Permissions and scope of a key (kgstores/perms.py): what was recorded, never verified with the site.
import { pyRepr } from "./pyrepr.ts";
import { codePointCompare } from "./pyjson.ts";
import { KEY_RE } from "./patterns.ts";

export const PERM_RE = /^[a-z0-9*][a-z0-9:._*-]{0,63}$/;
export const SCOPE_KEY_RE = /^[a-z][a-z0-9_.-]{0,31}$/;
export const SCOPE_VAL_RE = /^[a-z0-9*][a-z0-9:._*-]{0,63}$/;
export const MAX_PERMS = 1024; // a master token names every Cloudflare permission group (well over 32)
export const MAX_SCOPE = 12;
export const SOURCES = ["recipe", "user", "import", "site", "cloudflare-api"];

export class PermsError extends Error {}

export type Entry = Record<string, any>;
export type Scope = Record<string, string>;

export const looksSecret = (v: string) => KEY_RE.test(v) || v.includes("@");

/** `cf:` names come from Cloudflare's public permission-group list: short lowercase words joined by hyphens
 * (cf:l4-ddos-managed-ruleset-read). The key-shape test would flag the digit in "l4", so these skip it. */
const CF_NAME_RE = /^cf:[a-z0-9]{1,12}(?:-[a-z0-9]{1,12}){0,11}$/;

export function checkPerm(p: unknown): string {
  if (
    typeof p !== "string" || !PERM_RE.test(p) || p.includes("::") || p.endsWith(":") ||
    (looksSecret(p) && !(CF_NAME_RE.test(p) && !p.includes("@")))
  ) {
    throw new PermsError(`invalid permission ${pyRepr(p)}: lowercase a-z 0-9 : . _ * - (max 64 chars), like r2:read`);
  }
  return p;
}

export function checkPerms(perms: unknown): string[] {
  if (!Array.isArray(perms)) throw new PermsError("perms must be a list of strings");
  const out = [...new Set(perms.map(checkPerm))].sort(codePointCompare);
  if (out.length > MAX_PERMS) throw new PermsError(`at most ${MAX_PERMS} permissions per key`);
  return out;
}

export function checkScope(scope: unknown): Scope {
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) {
    throw new PermsError("scope must be an object of name -> value");
  }
  const s = scope as Record<string, unknown>;
  if (Object.keys(s).length > MAX_SCOPE) throw new PermsError(`at most ${MAX_SCOPE} scope entries per key`);
  for (const [k, v] of Object.entries(s)) {
    if (!SCOPE_KEY_RE.test(k)) {
      throw new PermsError(`invalid scope name ${pyRepr(k)}: lowercase a-z 0-9 _ . - (max 32 chars), like bucket`);
    }
    if (typeof v !== "string" || !SCOPE_VAL_RE.test(v) || looksSecret(v)) {
      throw new PermsError(
        `invalid scope value for ${k}: lowercase a-z 0-9 : . _ * - (max 64 chars); a name or short id, never a key, token or email`,
      );
    }
  }
  return Object.fromEntries(Object.keys(s).sort(codePointCompare).map((k) => [k, s[k] as string]));
}

export function parsePerms(values: string[] | undefined | null): string[] {
  const out: string[] = [];
  for (const v of values ?? []) out.push(...String(v).split(",").map((x) => x.trim()).filter(Boolean));
  return checkPerms(out);
}

export function parseScope(values: string[] | undefined | null): Scope {
  const out: Record<string, string> = {};
  for (const v of values ?? []) {
    for (let part of String(v).split(",")) {
      part = part.trim();
      if (!part) continue;
      const i = part.indexOf("=");
      if (i < 0) throw new PermsError(`scope needs name=value, got ${pyRepr(part)}`);
      out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return checkScope(out);
}

export function known(e: unknown): boolean {
  return !!e && typeof e === "object" && ("perms" in (e as object) || "scope" in (e as object));
}

export function of(e: Entry): [string[], Scope] {
  const p = e?.perms, s = e?.scope;
  return [Array.isArray(p) ? [...p] : [], s && typeof s === "object" && !Array.isArray(s) ? { ...s } : {}];
}

export function grants(have: string, want: string): boolean {
  if (have === want) return true;
  const hs = have.split(":"), ws = want.split(":");
  if (hs.length < 2 || hs.length !== ws.length || !hs.includes("*")) return false;
  return hs.every((h, i) => h === ws[i] || h === "*");
}

export function missing(e: Entry, wantPerms: string[] = [], wantScope: Scope | null = null): string[] {
  const [perms, scope] = of(e);
  const out = wantPerms.filter((w) => !perms.some((h) => grants(h, w)));
  for (const [k, v] of Object.entries(wantScope ?? {})) if (scope[k] !== v && scope[k] !== "*") out.push(`${k}=${v}`);
  return out;
}

/** The recipe's `permsAllowed` (engine 8: the only checkbox labels its checkPerms step may tick), checked; null when
 * it has none (or an invalid one: then nothing may be chosen). kgstores/perms.py allowed_of. */
export function allowedOf(recipe: unknown): string[] | null {
  const pa = recipe && typeof recipe === "object" && !Array.isArray(recipe)
    ? (recipe as Record<string, unknown>).permsAllowed
    : null;
  if (!(Array.isArray(pa) && pa.length && pa.every((x) => typeof x === "string" && !x.includes("*")))) return null;
  try {
    return checkPerms(pa);
  } catch {
    return null;
  }
}

export const matches = (e: Entry, wantPerms: string[] = [], wantScope: Scope | null = null) =>
  missing(e, wantPerms, wantScope).length === 0;

/** Write checked perms/scope onto a ledger entry (either may be null = leave as is). */
export function setOn(
  e: Entry,
  perms: string[] | null,
  scope: Record<string, string> | null,
  source = "user",
  at: string | null = null,
): Entry {
  if (perms !== null) e.perms = checkPerms(perms);
  if (scope !== null) e.scope = checkScope(scope);
  if (perms !== null || scope !== null) {
    if (!SOURCES.includes(source)) throw new PermsError(`permsSource must be one of ${SOURCES.join(", ")}`);
    e.permsSource = source;
    if (at) e.permsAt = at;
  }
  return e;
}

export function validateEntry(e: Entry): void {
  if ("perms" in e) checkPerms(e.perms);
  if ("scope" in e) checkScope(e.scope);
  if ("permsSource" in e && !SOURCES.includes(e.permsSource)) throw new PermsError("invalid permsSource");
}

export function describe(e: Entry, unknown = "perms ?"): string {
  if (!known(e)) return unknown;
  const [perms, scope] = of(e);
  let s = perms.join(",") || "(none)";
  const ks = Object.entries(scope);
  if (ks.length) s += " " + ks.map(([k, v]) => `${k}=${v}`).join(",");
  return s;
}

export function encode(perms: string[] | null, scope: Scope | null): string {
  const p = checkPerms(perms ?? []), s = checkScope(scope ?? {});
  return p.join(",") + ";" + Object.entries(s).map(([k, v]) => `${k}=${v}`).join(",");
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function b32encode(bytes: Uint8Array): string {
  let bits = 0, val = 0, out = "";
  for (const b of bytes) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

function b32decode(s: string): Uint8Array {
  let bits = 0, val = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, "")) {
    const i = B32.indexOf(c);
    if (i < 0) throw new PermsError("bad base32");
    val = (val << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function encodeB32(perms: string[] | null, scope: Scope | null): string {
  return "b32-" + b32encode(new TextEncoder().encode(encode(perms, scope))).toLowerCase();
}

export function decode(s: unknown): [string[], Scope] | null {
  if (typeof s !== "string" || s.length > 1024) return null;
  try {
    let t = s;
    if (t.startsWith("b32-")) t = new TextDecoder("utf-8", { fatal: true }).decode(b32decode(t.slice(4).toUpperCase()));
    const i = t.indexOf(";");
    if (i < 0) return null;
    const perms = checkPerms(t.slice(0, i).split(",").filter(Boolean));
    const scope: Record<string, string> = {};
    for (const part of t.slice(i + 1).split(",").filter(Boolean)) {
      const j = part.indexOf("=");
      if (j < 0) return null;
      scope[part.slice(0, j)] = part.slice(j + 1);
    }
    return [perms, checkScope(scope)];
  } catch {
    return null;
  }
}
