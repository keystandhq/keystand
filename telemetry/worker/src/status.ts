// GET /v1/status: whether Keystand works on each official site, from the last 24 hours of get, revoke and rotate
// events (docs/telemetry.md "The status page"). Read-only and public, so it gives aggregates only: a state and bucketed
// counts, and nothing at all for a site with too few runs to hide one person in.
import { OFFICIAL_SITES, PAGE_FAULT_KINDS } from "../../../src/core/telemetry_schema.ts";
import type { D1 } from "./receiver.ts";

export const WINDOW_HOURS = 24;
export const CACHE_SECONDS = 300;
/** A site with fewer counted runs than this is left out (unless it is broken or overridden). */
export const MIN_RUNS = 5;
/** Broken: at least this many first failures, and fewer than half of the counted runs working. One computer gives at
 * most one first failure per site per UTC day, so a 24-hour window needs at least two computers. */
export const MIN_FAILURES = 3;
export const MIN_SUCCESSES = 3;
export const BROKEN_BELOW = 0.5;

export type State = "working" | "broken" | "quiet";
export interface SiteStatus {
  state: State;
  runs: string | null;
  successes: string | null;
  failures: string | null;
  override?: true;
}
export interface StatusBody {
  schema: "keystand.status/1";
  updated: string;
  window_hours: number;
  /** false: no get, revoke or rotate arrived at all in the window, so the page must not call anything fine. */
  receiving: boolean;
  sites: Record<string, SiteStatus>;
}

export function stateOf(successes: number, failures: number): State {
  const runs = successes + failures;
  if (failures >= MIN_FAILURES && successes / runs < BROKEN_BELOW) return "broken";
  if (runs >= MIN_RUNS && successes >= MIN_SUCCESSES && successes / runs >= BROKEN_BELOW) return "working";
  return "quiet";
}

/** A count as a range. Under 3 is one bucket: one or two people's runs look like none. */
export function bucket(n: number): string {
  if (n < 3) return "0-2";
  if (n < 10) return "3-9";
  if (n < 25) return "10-24";
  if (n < 100) return "25-99";
  return "100+";
}

const kinds = PAGE_FAULT_KINDS.map((k) => `'${k}'`).join(", ");
/** A success is a run that did something on the site (a reused key proves nothing about the page). A failure is the
 * day's first one from a computer, with a page-mismatch code and no sign-in stop reason. */
export const COUNTS_SQL = `SELECT site,
  SUM(CASE WHEN outcome IN ('ok', 'partial') AND step IN ('mint', 'revoke', 'rotate') THEN 1 ELSE 0 END) AS successes,
  SUM(CASE WHEN outcome IN ('error', 'needs_human') AND first = 1 AND stop IS NULL AND kind IN (${kinds}) THEN 1 ELSE 0 END) AS failures
FROM events
WHERE received_hour >= ? AND test = 0 AND action IN ('get', 'revoke', 'rotate') AND first IS NOT NULL AND site IS NOT NULL AND site != 'other'
GROUP BY site`;
export const RECEIVING_SQL = "SELECT 1 AS one FROM events WHERE received_hour >= ? LIMIT 1";
export const OVERRIDES_SQL = "SELECT site, state FROM status_overrides WHERE until > ?";

export async function statusBody(db: D1, now: number): Promise<StatusBody> {
  const iso = new Date(now).toISOString();
  const since = new Date(now - (WINDOW_HOURS - 1) * 3_600_000).toISOString().slice(0, 13);
  const [counts, any, overrides] = await Promise.all([
    db.prepare(COUNTS_SQL).bind(since).all<{ site: string; successes: number; failures: number }>(),
    db.prepare(RECEIVING_SQL).bind(since).all<{ one: number }>(),
    db.prepare(OVERRIDES_SQL).bind(iso.slice(0, 16)).all<{ site: string; state: string }>(),
  ]);
  const sites: Record<string, SiteStatus> = {};
  for (const r of counts.results) {
    if (!OFFICIAL_SITES.has(r.site)) continue;
    const ok = Number(r.successes) || 0, bad = Number(r.failures) || 0;
    const state = stateOf(ok, bad);
    const enough = ok + bad >= MIN_RUNS;
    if (!enough && state !== "broken") continue;
    sites[r.site] = enough
      ? { state, runs: bucket(ok + bad), successes: bucket(ok), failures: bucket(bad) }
      : { state, runs: null, successes: null, failures: null };
  }
  for (const o of overrides.results) {
    if (!OFFICIAL_SITES.has(o.site) || (o.state !== "broken" && o.state !== "working")) continue;
    sites[o.site] = { state: o.state, runs: null, successes: null, failures: null, override: true };
  }
  return {
    schema: "keystand.status/1",
    updated: iso.slice(0, 16) + "Z",
    window_hours: WINDOW_HOURS,
    receiving: any.results.length > 0,
    sites,
  };
}

interface EdgeCache {
  match(k: string): Promise<Response | undefined>;
  put(k: string, r: Response): Promise<void>;
}
const CACHE_KEY = "https://telemetry.keystand.dev/v1/status";

export async function status(db: D1, now: number): Promise<Response> {
  const headers = { "content-type": "application/json", "access-control-allow-origin": "*" };
  // Cloudflare's cache for this data centre, so visitors don't each cost a query (absent outside Workers)
  const cache = (globalThis as { caches?: { default?: EdgeCache } }).caches?.default;
  try {
    const hit = await cache?.match(CACHE_KEY);
    if (hit) return hit;
    const res = new Response(JSON.stringify(await statusBody(db, now)), {
      headers: { ...headers, "cache-control": `public, max-age=${CACHE_SECONDS}` },
    });
    await cache?.put(CACHE_KEY, res.clone());
    return res;
  } catch {
    return new Response(null, { status: 503, headers: { ...headers, "cache-control": "no-store" } });
  }
}
