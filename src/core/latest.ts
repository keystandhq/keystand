// "Has this recipe changed?" Every `get`, `tour` and `search` of the official library asks our server first, even when
// the recipe is cached, and that request is how we count which recipes are used (docs/telemetry.md "Recipe requests").
// It is not telemetry: it runs with anonymous_telemetry off, and the notice, the privacy policy and `keystand telemetry
// status` say so. What goes: the command's name, an official site's name, and for a search the term as search_term.ts
// keeps it. Nothing for the person's own recipes or a site outside the library.
//
// The answer is only a number, the newest feed version. A higher one than we have means a pull through the ordinary
// signed feed path (feedpull.ts: signature, anti-rollback, block list); recipe content never comes from this server.
// Any failure or timeout: carry on with the cached recipe, silently. It runs before the get is handed over, so the
// recipe a run uses is settled before the run starts.
import { env } from "./compat.ts";
import { officialBundles, type Places, resolveRecipe } from "./resolve.ts";
import { termFor } from "./search_term.ts";
import { pullFeed } from "../helper/feedpull.ts";

export const LATEST_URL = "https://telemetry.keystand.dev/v1/latest";
export const ASK_TIMEOUT_MS = 1_000;
export const PULL_TIMEOUT_MS = 5_000;

export interface Deps {
  fetch: typeof fetch;
  /** other pinned feed keys (tests) */
  trusted?: Record<string, string>;
  askMs?: number;
  /** how a KEYSTAND_* variable is read (tests) */
  env?: (name: string) => string | undefined | null;
  /** runs when a request is about to go (the one-time notice, set by telemetry.ts) */
  before?: () => Promise<void>;
}
export const deps: Deps = { fetch: (i, o) => fetch(i, o) };

export type Ask =
  | { command: "get" | "tour" | "dry-run"; site: string }
  /** `top`: the first site the search returned, or null when it found nothing */
  | { command: "search"; top: string | null; words: string };

const official = async (site: string, p: Places): Promise<boolean> => {
  const [, m] = await resolveRecipe(site, { ...p, warn: () => {} });
  return m?.source === "feed" || m?.source === "bundled";
};

/** The request body for `q`, or null when nothing may be sent. */
export async function body(q: Ask, p: Places, d: Deps = deps): Promise<Record<string, string> | null> {
  // a checkout running its own recipes, or a feed of the person's own: not our library
  const e = d.env ?? env;
  if (e("DEV") === "1" || e("FEED_URL")) return null;
  if (q.command !== "search") return await official(q.site, p) ? { command: q.command, site: q.site } : null;
  const term = termFor(q.words);
  if (term === null) return null;
  if (q.top === null) return { command: "search", site: "no-result", term };
  return await official(q.top, p) ? { command: "search", site: q.top, term } : null;
}

/** Ask, and pull the signed feed when the server knows a newer one. Never throws, never prints. */
export async function freshen(q: Ask, p: Places, d: Deps = deps): Promise<void> {
  try {
    const b = await body(q, p, d);
    if (b === null) return;
    await d.before?.().catch(() => {});
    const ms = d.askMs ?? ASK_TIMEOUT_MS;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ask = (async () => {
      const r = await d.fetch(LATEST_URL, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify(b),
        redirect: "error",
        signal: AbortSignal.timeout(ms),
      });
      if (!r.ok) {
        await r.body?.cancel();
        return null;
      }
      return (await r.json() as { version?: unknown }).version ?? null;
    })().catch(() => null);
    // the race, so that a transport that ignores its signal can't hold the command either
    const version = await Promise.race([ask, new Promise<null>((r) => t = setTimeout(() => r(null), ms))]);
    clearTimeout(t);
    if (typeof version !== "number" || !Number.isSafeInteger(version)) return;
    const have = Math.max(0, ...(await officialBundles(p, d.trusted)).map(([, x]) => Number(x.version) || 0));
    if (version <= have) return;
    const stop = AbortSignal.timeout(PULL_TIMEOUT_MS);
    await pullFeed(p.feedDir, {
      trusted: d.trusted,
      fetchFn: (i, o) => d.fetch(i, { ...o, signal: o?.signal ? AbortSignal.any([o.signal, stop]) : stop }),
    });
  } catch { /* the cached recipe is used */ }
}
