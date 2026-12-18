// The list-response tracer (docs/revoke-simple.md, decided 2026-12-18). While a keys list loads, the runner reads the JSON
// answers the page gets from the recipe's own domains, one at a time, in memory, and keeps only a SUMMARY of each: does it
// hold our label or our site key id, how many entries does it list, is it paged. The body is dropped at once: never kept,
// logged, put in an error or a result. The summary replaces guessing "empty or not loaded" from words on the page:
//   ours    a successful answer holds our label or id: the key IS on the site, so the row is waited for, not given up on
//   absent  a successful answer to a keys-list call lists other keys (or none, as an empty list) and not ours: it is gone
//   unseen  no usable answer was seen: the list did not load (a person decides, as before)
import { urlOn } from "../core/pyurl.ts";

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

export interface PwResp {
  url(): string;
  status(): number;
  ok?(): boolean;
  text(): Promise<string>;
}
interface Listener {
  on(ev: "response", fn: (r: PwResp) => void): unknown;
  off?(ev: "response", fn: (r: PwResp) => void): unknown;
}

export class ListTracer {
  private seen: ListSummary[] = [];
  private pending: Promise<unknown>[] = [];
  private fn: ((r: PwResp) => void) | null = null;
  constructor(
    private page: unknown,
    private domains: string[],
    private known: { label?: string | null; siteKeyId?: string | null },
  ) {}

  start(): void {
    const p = this.page as Partial<Listener>;
    if (this.fn || typeof p.on !== "function") return;
    this.fn = (r) => {
      try {
        if (this.seen.length >= TRACE_MAX_SEEN || !urlOn(r.url(), this.domains)) return;
        const st = r.status();
        if (st < 200 || st >= 300) return;
        this.pending.push(
          r.text().then((t) => {
            const s = summarize(r.url(), t, this.known);
            if (s && this.seen.length < TRACE_MAX_SEEN) this.seen.push(s);
          }, () => {}),
        );
      } catch { /* a response that cannot be read says nothing */ }
    };
    p.on("response", this.fn);
  }

  /** forget what was seen (a new look at the list) */
  reset(): void {
    this.seen = [];
  }

  stop(): void {
    const p = this.page as Partial<Listener>;
    if (this.fn && typeof p.off === "function") p.off("response", this.fn);
    this.fn = null;
  }

  /** the verdict now (answers still being read are not in it) */
  verdict(): ListVerdict {
    return verdictOf(this.seen);
  }

  /** the verdict once every answer already received has been read */
  async settled(): Promise<ListVerdict> {
    await Promise.allSettled(this.pending.splice(0));
    return this.verdict();
  }
}
