// What people search for and which recipes are requested (docs/telemetry.md). Two endpoints, both counters:
// - POST /v1/search: a search on keystand.dev. Body {term, target}: the settled query and the path of the official page
//   it led to, or `no-result`.
// - POST /v1/latest: a `keystand get`, `tour` or `search` asking whether the recipe feed has changed. Body {command,
//   site} (and {term} for a search); the answer is {version}, the newest feed version. Counted per day, command, site.
// A term is put through the same check the client ran (src/core/search_term.ts) before it is stored. Nothing else of a
// request is read or kept: no IP, no user agent, no id.
import { OFFICIAL_SITES, siteOk } from "../../../src/core/telemetry_schema.ts";
import { termFor } from "../../../src/core/search_term.ts";
import type { D1 } from "./receiver.ts";

const PAGES = new Set(["/get/", "/setup/", "/pricing/", "/free-ai-api-keys/", "/terms/", "/privacy/", "/status/"]);
/** Docs pages counted by name (site/docs.ts); anything deeper counts as the longest of these it is under. */
const DOCS = [
  "/docs/agents/",
  "/docs/guides/",
  "/docs/commands/",
  "/docs/concepts/recipes/",
  "/docs/concepts/stores/",
  "/docs/concepts/ledger/",
  "/docs/concepts/profiles/",
  "/docs/concepts/settings/",
  "/docs/concepts/safety-labels/",
  "/docs/concepts/multi-machine/",
  "/docs/telemetry/",
  "/docs/teardown/",
  "/docs/security/",
  "/docs/",
];
const MAX_BYTES = 2048;
const FEED_URL = "https://recipes.keystand.dev/v1/recipes.json";
const FEED_CACHE_MS = 300_000;

/** What is counted for a target, or null when it is neither `no-result` nor one of our pages. */
export function searchTarget(t: unknown): string | null {
  if (typeof t !== "string") return null;
  if (t === "no-result" || PAGES.has(t)) return t;
  const m = t.match(/^\/get\/([a-z0-9_-]+)\/$/);
  if (m) return OFFICIAL_SITES.has(m[1]) ? t : null;
  if (t.startsWith("/docs/")) return DOCS.find((d) => t.startsWith(d)) ?? null;
  return null;
}

export const TERM_SQL = "INSERT INTO search_terms (day, source, term, target, n) VALUES (?, ?, ?, ?, 1) " +
  "ON CONFLICT (day, source, term, target) DO UPDATE SET n = n + 1";
export const REQUEST_SQL = "INSERT INTO recipe_requests (day, command, site, n) VALUES (?, ?, ?, 1) " +
  "ON CONFLICT (day, command, site) DO UPDATE SET n = n + 1";

const empty = (status: number) => new Response(null, { status });
const day = (now: number) => new Date(now).toISOString().slice(0, 10);

/** The JSON object in a small text/plain body (a simple request: no preflight), or the status to refuse it with. */
async function read(req: Request): Promise<Record<string, unknown> | number> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("text/plain")) return 415;
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BYTES) return 413;
  const text = await req.text();
  if (text.length > MAX_BYTES) return 413;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : 400;
  } catch {
    return 400;
  }
}

export async function search(req: Request, db: D1, now: number): Promise<Response> {
  const b = await read(req);
  if (typeof b === "number") return empty(b);
  const target = searchTarget(b.target), term = termFor(b.term);
  if (target === null || term === null) return empty(400);
  await db.batch([db.prepare(TERM_SQL).bind(day(now), "web", term, target)]);
  return empty(204);
}

let feed: { at: number; version: number; sites: Set<string> } | null = null;

/** The newest feed's version and site names, read from the feed itself and kept five minutes. */
async function newest(now: number, get: typeof fetch) {
  if (feed && now - feed.at < FEED_CACHE_MS) return feed;
  try {
    const r = await get(FEED_URL, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error();
    const j = await r.json() as { version?: unknown; recipes?: Record<string, unknown> };
    if (typeof j.version !== "number" || !Number.isSafeInteger(j.version)) throw new Error();
    feed = { at: now, version: j.version, sites: new Set(Object.keys(j.recipes ?? {})) };
  } catch {
    if (feed) feed.at = now - FEED_CACHE_MS + 30_000; // keep the last answer, look again in half a minute
  }
  return feed;
}

/** For tests: forget the remembered feed. */
export function forgetFeed() {
  feed = null;
}

export async function latest(
  req: Request,
  db: D1,
  now: number,
  get: typeof fetch = (i, o) => fetch(i, o),
): Promise<Response> {
  const b = await read(req);
  if (typeof b === "number") return empty(b);
  const f = await newest(now, get);
  const cmd = b.command, site = b.site;
  const known = typeof site === "string" && siteOk(site) && (OFFICIAL_SITES.has(site) || !!f?.sites.has(site));
  const stmts = [];
  if (cmd === "search") {
    const term = termFor(b.term);
    if (term === null || !(known || site === "no-result")) return empty(400);
    stmts.push(db.prepare(TERM_SQL).bind(day(now), "cli", term, site));
  } else if ((cmd !== "get" && cmd !== "tour" && cmd !== "dry-run") || !known) return empty(400);
  stmts.push(db.prepare(REQUEST_SQL).bind(day(now), cmd, site));
  // a count that can't be written doesn't cost the client its answer
  await db.batch(stmts).catch(() => {});
  return new Response(JSON.stringify({ version: f?.version ?? null }), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
