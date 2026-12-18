// The create click's own answer, as a FALLBACK read. From just before the create click until the key is read, the runner
// holds (memory only) the JSON responses the page gets from the recipe's own domains that carry OUR generated label. If the
// normal read then ends in "no new key appeared" or "two new key-like strings; not guessing", the key is looked for here:
// in the record that holds our label, exactly one key-shaped string field (never a session, refresh or csrf token, never
// an id) is the key, and the site's own id from the same record is a pointer for the ledger's siteKeyIdHint (a hint that
// pre-selects a row; it is never a row identity and changes no revoke confidence). Zero or several candidates: nothing.
// Bodies are never written anywhere, never put in an error or a result; this module only returns the one key and one id.
import { SITE_KEY_ID_RE } from "../core/facts.ts";

export const CAPTURE_MAX_BODY = 512 * 1024;
export const CAPTURE_MAX_BODIES = 20;

const KEYSHAPE = /^[A-Za-z0-9][A-Za-z0-9_\-.~+/=]{19,511}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** field names that never hold the key: tokens of the page's own session, ids, hashes, previews */
const NOT_KEY_FIELD =
  /session|refresh|csrf|xsrf|cookie|nonce|signature|etag|fingerprint|hash|uuid|mask|preview|hint|last_?4|prefix|(^|_|[a-z])id$|^id$/i;
const ID_FIELDS = ["id", "keyId", "key_id", "apiKeyId", "api_key_id", "uuid"];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Keep a response body only when it is small and names our label: nothing else is held at all. */
export function keepBody(text: string, label: string): string | null {
  return label && text.length <= CAPTURE_MAX_BODY && text.includes(label) ? text : null;
}

export interface Captured {
  key: string;
  /** the site's own id for the key, from the same record; null when none fits */
  id: string | null;
}

/** The one key in the record that holds our label, or null (none, several, or two records that disagree). */
export function keyFromCapture(
  bodies: string[],
  label: string,
  o: { prefix?: string | null; before?: Set<string> } = {},
): Captured | null {
  if (!label) return null;
  const found: Captured[] = [];
  let ambiguous = false;
  const holds = (x: Obj) => Object.values(x).some((v) => typeof v === "string" && v.includes(label) && v.length < 300);
  const candidates = (x: Obj, out: Set<string>) => {
    for (const [k, v] of Object.entries(x)) {
      if (typeof v === "string") {
        if (
          !NOT_KEY_FIELD.test(k) && KEYSHAPE.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v) && !UUID.test(v) &&
          !v.includes(label) && (!o.prefix || v.startsWith(o.prefix)) && !o.before?.has(v)
        ) out.add(v);
      } else if (isObj(v) && !NOT_KEY_FIELD.test(k)) candidates(v, out); // objects only: never across a list of other keys
    }
  };
  const walk = (v: unknown, chain: Obj[]) => {
    if (Array.isArray(v)) {
      v.forEach((x) => walk(x, [])); // a list element is a record of its own: the climb never leaves it
    } else if (isObj(v)) {
      const here = [v, ...chain];
      if (holds(v)) {
        let got: Set<string> | null = null;
        for (const level of here) {
          const c = new Set<string>();
          candidates(level, c);
          if (c.size) {
            got = c;
            break;
          }
        }
        if (got && got.size === 1) {
          const key = [...got][0];
          let id: string | null = null;
          for (const f of ID_FIELDS) {
            const raw = v[f];
            const s = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "";
            if (s && SITE_KEY_ID_RE.test(s) && s !== key && !s.includes(key) && !s.includes(label)) {
              id = s;
              break;
            }
          }
          found.push({ key, id });
        } else if (got) ambiguous = true;
      }
      for (const x of Object.values(v)) if (isObj(x) || Array.isArray(x)) walk(x, here);
    }
  };
  for (const b of bodies) {
    try {
      walk(JSON.parse(b), []);
    } catch { /* not JSON: nothing */ }
  }
  if (ambiguous) return null;
  const keys = new Set(found.map((f) => f.key));
  if (keys.size !== 1) return null;
  return found.find((f) => f.id) ?? found[0];
}

/** The site's own key id from the record that holds OUR generated label, whether or not the page showed the key: the one
 * id (id, keyId, key_id, ...) in that record. Several different ids, or none, give null. It is a certain row identity
 * for a revoke (decided 2026-12-18): the create answer names the key it just made, next to our random label. Never the key
 * itself (`key`, when given, is never an id). Bodies are only read here. */
export function siteIdFromCapture(bodies: string[], label: string, key: string | null = null): string | null {
  if (!label) return null;
  const ids = new Set<string>();
  const holds = (x: Obj) => Object.values(x).some((v) => typeof v === "string" && v.includes(label) && v.length < 300);
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) {
      if (holds(v)) {
        for (const f of ID_FIELDS) {
          const raw = v[f];
          const s = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "";
          if (
            s && SITE_KEY_ID_RE.test(s) && s.length >= 6 && !s.includes(label) &&
            !(key && (s === key || key.includes(s)))
          ) {
            ids.add(s);
            break;
          }
        }
      }
      for (const x of Object.values(v)) if (isObj(x) || Array.isArray(x)) walk(x);
    }
  };
  for (const b of bodies) {
    try {
      walk(JSON.parse(b));
    } catch { /* not JSON: nothing */ }
  }
  return ids.size === 1 ? [...ids][0] : null;
}
