// The list-response tracer (docs/revoke-simple.md, decided 2026-12-18). While a keys list loads, the runner reads the JSON
// answers the page gets from the recipe's own domains, one at a time, in memory, and keeps only a SUMMARY of each: does it
// hold our label or our site key id, how many entries does it list, is it paged. The body is dropped at once: never kept,
// logged, put in an error or a result. The summary replaces guessing "empty or not loaded" from words on the page:
//   ours    a successful answer holds our label or id: the key IS on the site, so the row is waited for, not given up on
//   absent  a successful answer to a keys-list call lists other keys (or none, as an empty list) and not ours: it is gone
//   unseen  no usable answer was seen: the list did not load (a person decides, as before)
import { urlOn } from "../core/pyurl.ts";
import { type ListSummary, type ListVerdict, summarize, TRACE_MAX_SEEN, verdictOf } from "../core/listtrace.ts";
export { summarize, TRACE_MAX_BODY, TRACE_MAX_SEEN, verdictOf } from "../core/listtrace.ts";
export type { ListSummary, ListVerdict } from "../core/listtrace.ts";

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
