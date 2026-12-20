// The list-response summary (docs/revoke-simple.md, decided 2026-12-18), shared by the Playwright runner
// (src/playwright/listtrace.ts, which reads the page's answers) and the Keystand extension (copied into
// extension/net-hook.js by deno task build, which reads them in the page while a revoke is armed). Pure, no imports: the
// body is read here and dropped at once; only the summary (ours, how many entries, a keys call, paged) is kept.
//   ours    a successful answer holds our label or id: the key IS on the site, so the row is waited for, not given up on
//   absent  a successful answer to a keys-list call lists other keys (or none, as an empty list) and not ours: it is gone
//   unseen  no usable answer was seen: the list did not load (a person decides, as before)
export const TRACE_MAX_BODY = 1024 * 1024;
export const TRACE_MAX_SEEN = 40;

export type ListVerdict = "ours" | "absent" | "unseen";

export interface ListSummary {
  /** the answer holds our label or our site key id */
  ours: boolean;
  /** entries in the list the answer is (the biggest array of records in it); 0 for an empty list */
  entries: number;
  /** the address names keys (a path or query with key, token, secret, credential): it is a keys-list call */
  keysCall: boolean;
  /** the answer says there is more (a next page, a cursor, hasMore): then a list without us proves nothing */
  paged: boolean;
}

const KEYS_CALL = /key|token|secret|credential|apikey/i;
const PAGED_FIELD =
  /^(next|nextcursor|next_cursor|nextpage|next_page|nexttoken|next_token|cursor|after|endcursor|end_cursor)$/i;
const MORE_FIELD = /^(hasmore|has_more|hasnextpage|has_next_page|more|truncated)$/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The biggest array of records in a JSON value (the list), its size, and whether the value says it is paged. */
function shape(v: unknown): { entries: number; paged: boolean; found: boolean } {
  let best = -1, paged = false;
  const walk = (x: unknown, depth: number) => {
    if (depth > 4) return;
    if (Array.isArray(x)) {
      if (x.every((e) => isObj(e)) && x.length > best) best = x.length;
      for (const e of x.slice(0, 50)) walk(e, depth + 1);
    } else if (isObj(x)) {
      for (const [k, val] of Object.entries(x)) {
        if (PAGED_FIELD.test(k) && val != null && val !== "" && val !== false) paged = true;
        if (MORE_FIELD.test(k) && val === true) paged = true;
        if (isObj(val) || Array.isArray(val)) walk(val, depth + 1);
      }
    }
  };
  walk(v, 0);
  return { entries: Math.max(best, 0), paged, found: best >= 0 };
}

/** Summarise one answer's body against our label and site key id, or null when it is no list of records and does not
 * hold ours (nothing to say). Pure: the body is read here and not kept. */
export function summarize(
  url: string,
  text: string,
  known: { label?: string | null; siteKeyId?: string | null },
): ListSummary | null {
  if (text.length > TRACE_MAX_BODY) return null;
  const label = (known.label ?? "").trim(), id = (known.siteKeyId ?? "").trim();
  const ours = (!!label && text.includes(label)) ||
    (id.length >= 6 && new RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}($|[^A-Za-z0-9_-])`).test(text));
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  const s = shape(j);
  if (!ours && !s.found) return null;
  let path = url;
  try {
    path = new URL(url).pathname + new URL(url).search;
  } catch { /* keep the whole address */ }
  return { ours, entries: s.entries, keysCall: KEYS_CALL.test(path), paged: s.paged };
}

/** The tracer's verdict from what it saw. `ours` beats everything: a key the site says is there is never "gone". */
export function verdictOf(seen: ListSummary[]): ListVerdict {
  if (seen.some((s) => s.ours)) return "ours";
  // gone needs a keys-list answer that lists keys (or is an empty list) and is not paged
  if (seen.some((s) => s.keysCall && !s.paged)) return "absent";
  return "unseen";
}
