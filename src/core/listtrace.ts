// The list-response summary (docs/revoke-simple.md, decided 2026-12-18), shared by the Playwright runner
// (src/playwright/listtrace.ts, which reads the page's answers) and the Keystand extension (copied into
// extension/net-hook.js by deno task build, which reads them in the page while a revoke is armed). Pure, no imports: the
// body is read here and dropped at once; only the summary (ours, how many entries, a keys call, paged) is kept.
//   ours    a successful answer holds our label or id: the key IS on the site, so the row is waited for, not given up on
//   absent  a successful answer to a keys-list call (by its path) lists other keys and not ours: it is gone (an empty
//           list, or records that aren't keys, say nothing)
//   unseen  no usable answer was seen: the list did not load (a person decides, as before)
export const TRACE_MAX_BODY = 1024 * 1024;
export const TRACE_MAX_SEEN = 40;

export type ListVerdict = "ours" | "absent" | "unseen";

export interface ListSummary {
  /** the answer holds our label or our site key id */
  ours: boolean;
  /** entries in the list the answer is (the biggest array of records in it); 0 for an empty list */
  entries: number;
  /** the address's path names keys (key, token, secret, credential) and the answer lists key-like records */
  keysCall: boolean;
  /** the answer says there is more (a next page, a cursor, hasMore): then a list without us proves nothing */
  paged: boolean;
}

const KEYS_CALL = /key|token|secret|credential|apikey/i;
const PAGED_FIELD =
  /^(next|nextcursor|next_cursor|nextpage|next_page|nexttoken|next_token|cursor|after|endcursor|end_cursor)$/i;
const MORE_FIELD = /^(hasmore|has_more|hasnextpage|has_next_page|more|truncated)$/i;
// a record of a keys list names itself like one (an id, a name or label, a key/token/prefix field, a creation date):
// an array of other records (orgs, members, sessions) is no keys list (security review 2026-12-21 M2)
const KEYISH_FIELD =
  /^(id|uuid|name|label|title|key|keys|token|prefix|key_?prefix|key_?id|token_?id|created(_?at)?|creat(ed|ion)_?date|last_?used(_?at)?|expires?(_?at)?|masked|hint|partial|scopes?)$/i;
// the path of an absolute address (no query, no fragment): a keys word in ?token= or #key is no keys-list call
const PATH_OF = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i;

// The natives this file calls, taken once when it loads (net-hook.js loads it at document_start, before any page
// script): a page that later patches String.prototype.includes, Array.prototype.some, RegExp.prototype.test, JSON.parse
// or Object.entries can't change what the summary says (security review 2026-12-21 M2). Only these captured functions
// and plain index loops are used below.
const N = {
  apply: Reflect.apply,
  includes: String.prototype.includes,
  replace: String.prototype.replace,
  trim: String.prototype.trim,
  test: RegExp.prototype.test,
  exec: RegExp.prototype.exec,
  parse: JSON.parse,
  isArray: Array.isArray,
  keys: Object.keys,
  RegExp: RegExp,
};
const call = <T>(f: unknown, self: unknown, ...args: unknown[]): T =>
  N.apply(f as (...a: unknown[]) => unknown, self, args) as T;
const rtest = (re: RegExp, s: string): boolean => call<boolean>(N.test, re, s);
const esc = (s: string) => call<string>(N.replace, s, /[.*+?^${}()|[\]\\]/g, "\\$&");
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !N.isArray(v);

/** The biggest array of records in a JSON value (the list), its size, whether its records look like keys, and whether
 * the value says it is paged. */
function shape(v: unknown): { entries: number; paged: boolean; found: boolean; keyish: boolean } {
  let best = -1, paged = false, keyish = false;
  const walk = (x: unknown, depth: number) => {
    if (depth > 4) return;
    if (N.isArray(x)) {
      const arr = x as unknown[];
      let all = true;
      for (let i = 0; i < arr.length; i++) {
        if (!isObj(arr[i])) {
          all = false;
          break;
        }
      }
      if (all && arr.length > best) {
        best = arr.length;
        keyish = arr.length > 0;
        for (let i = 0; i < arr.length && i < 50 && keyish; i++) {
          const ks = N.keys(arr[i] as Obj);
          let named = false;
          for (let k = 0; k < ks.length && !named; k++) if (rtest(KEYISH_FIELD, ks[k])) named = true;
          keyish = named;
        }
      }
      for (let i = 0; i < arr.length && i < 50; i++) walk(arr[i], depth + 1);
    } else if (isObj(x)) {
      const ks = N.keys(x);
      for (let i = 0; i < ks.length; i++) {
        const k = ks[i], val = (x as Obj)[k];
        if (rtest(PAGED_FIELD, k) && val != null && val !== "" && val !== false) paged = true;
        if (rtest(MORE_FIELD, k) && val === true) paged = true;
        if (isObj(val) || N.isArray(val)) walk(val, depth + 1);
      }
    }
  };
  walk(v, 0);
  return { entries: best > 0 ? best : 0, paged, found: best >= 0, keyish };
}

/** Summarise one answer's body against our label and site key id, or null when it is no list of records and does not
 * hold ours (nothing to say). Pure: the body is read here and not kept. A keys call is told by the address's PATH only
 * (never its query or fragment). An empty list, or a list whose records don't look like keys, never counts as a keys
 * list without ours (keysCall false then): only ours in it says anything. */
export function summarize(
  url: string,
  text: string,
  known: { label?: string | null; siteKeyId?: string | null },
): ListSummary | null {
  if (typeof text !== "string" || text.length > TRACE_MAX_BODY) return null;
  const label = call<string>(N.trim, String(known.label ?? "")),
    id = call<string>(N.trim, String(known.siteKeyId ?? ""));
  const ours = (!!label && call<boolean>(N.includes, text, label)) ||
    (id.length >= 6 && rtest(new N.RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}($|[^A-Za-z0-9_-])`), text));
  let j: unknown;
  try {
    j = N.parse(text);
  } catch {
    return null;
  }
  const s = shape(j);
  if (!ours && !s.found) return null;
  const m = call<RegExpExecArray | null>(N.exec, PATH_OF, String(url));
  const path = m ? m[1] : "";
  const list = s.entries > 0 && s.keyish;
  return { ours, entries: s.entries, keysCall: list && rtest(KEYS_CALL, path), paged: s.paged };
}

/** The tracer's verdict from what it saw. `ours` beats everything: a key the site says is there is never "gone". */
export function verdictOf(seen: ListSummary[]): ListVerdict {
  let absent = false;
  for (let i = 0; i < seen.length; i++) {
    if (seen[i].ours) return "ours";
    // gone needs a keys-list answer (by its path) that lists other keys, not ours, and is not paged
    if (seen[i].keysCall && !seen[i].paged && seen[i].entries > 0) absent = true;
  }
  return absent ? "absent" : "unseen";
}
