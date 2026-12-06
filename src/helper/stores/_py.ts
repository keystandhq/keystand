// Small Python idioms the store adapters lean on, so the ports read like kgstores/*.py:
// `x or default` (Python truthiness: empty list/dict/str are false), `d.get(k)` on parsed JSON,
// `s.rsplit(sep, 1)[-1]`, `bytes.rstrip(chars)` and `datetime.fromisoformat`.

import { StoreError } from "./base.ts";

export type Obj = Record<string, any>;

/** The Keystand data folder a store's 0600 temp files go under (<home>/run). Python passes it always; a store made
 * without one refuses rather than guessing a folder. */
export function needHome(home: string | null, store: string): string {
  if (!home) throw new StoreError(`${store}: no Keystand folder for the temporary file`, { kind: "error" });
  return home;
}

export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Python bool(v). */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v) || v instanceof Uint8Array) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

/** Python `v or d`. */
export function or<T>(v: unknown, d: T): any {
  return truthy(v) ? v : d;
}

/** dict.get on something parsed from JSON (non-objects have nothing). */
export function get(o: unknown, k: string): any {
  return isObj(o) ? o[k] : undefined;
}

/** `(ptr.get("scope") or {})` */
export function scopeOf(ptr: unknown): Obj {
  const s = get(ptr, "scope");
  return isObj(s) ? s : {};
}

/** `s.rsplit(sep, 1)[-1]` */
export function lastPart(s: string, sep: string): string {
  const i = s.lastIndexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
}

/** `bytes.rstrip(chars)` */
export function rstripBytes(b: Uint8Array, chars: string): Uint8Array {
  const set = new Set([...chars].map((c) => c.charCodeAt(0)));
  let e = b.length;
  while (e > 0 && set.has(b[e - 1])) e--;
  return b.subarray(0, e);
}

/** `bytes.strip()` is empty. */
export function blank(b: Uint8Array): boolean {
  return new TextDecoder().decode(b).trim() === "";
}

/** datetime.fromisoformat(str(s).replace("Z", "+00:00")) as epoch ms, or null. */
export function parseTs(s: unknown): number | null {
  if (s === null || s === undefined) return null;
  const t = String(s).replace("Z", "+00:00");
  if (!/^\d{4}-\d{2}-\d{2}/.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

/** Python json.dumps (", " and ": " separators, ASCII only), for bodies a CLI or API reads. */
export function pyDumps(v: unknown): string {
  return JSON.stringify(v, null, 0)
    .replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
    .replace(/("(?:[^"\\]|\\.)*")|([,:])/g, (_m, str, p) => str ?? (p + " "));
}

/** hashlib.sha256(bytes).hexdigest() */
export async function sha256Hex(b: Uint8Array | string): Promise<string> {
  const data = typeof b === "string" ? new TextEncoder().encode(b) : b;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data as unknown as ArrayBuffer));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const enc = new TextEncoder();

/** base64.b64encode(bytes) */
export function b64(b: Uint8Array | string): string {
  const u = typeof b === "string" ? enc.encode(b) : b;
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

/** b"".join(parts) */
export function concat(...parts: (Uint8Array | string)[]): Uint8Array {
  const bs = parts.map((p) => typeof p === "string" ? enc.encode(p) : p);
  const out = new Uint8Array(bs.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of bs) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

/** urllib.parse.quote_plus (safe: letters, digits, _.-~). */
export function quotePlus(s: string): string {
  let out = "";
  for (const c of enc.encode(s)) {
    const ch = String.fromCharCode(c);
    if (/[A-Za-z0-9_.\-~]/.test(ch)) out += ch;
    else if (c === 0x20) out += "+";
    else out += "%" + c.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

/** urllib.parse.quote (safe "/"). */
export function quote(s: string): string {
  return quotePlus(s).replaceAll("+", "%20").replaceAll("%2F", "/");
}

/** urllib.parse.urlencode(dict) */
export function urlencode(q: Record<string, unknown>): string {
  return Object.entries(q).map(([k, v]) => `${quotePlus(k)}=${quotePlus(String(v))}`).join("&");
}

/** str.isupper() */
export function isUpper(s: string): boolean {
  return s === s.toUpperCase() && s !== s.toLowerCase();
}
