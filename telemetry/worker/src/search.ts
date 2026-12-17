// POST /v1/search: a count of where a search on keystand.dev led (docs/telemetry.md "The website"). The body is the path
// of the page the person opened, or `no-result`; the page's script never sends what was typed, and only a path from the
// lists below is kept, so typed text could not be stored even if it arrived. One number per day and target, no rows
// per search.
import { OFFICIAL_SITES } from "../../../src/core/telemetry_schema.ts";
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
const MAX_BYTES = 128;

/** What is counted for a body, or null when it is neither `no-result` nor one of our pages. */
export function searchTarget(body: string): string | null {
  if (body === "no-result" || PAGES.has(body)) return body;
  const m = body.match(/^\/get\/([a-z0-9_-]+)\/$/);
  if (m) return OFFICIAL_SITES.has(m[1]) ? body : null;
  if (body.startsWith("/docs/")) return DOCS.find((d) => body.startsWith(d)) ?? null;
  return null;
}

export const COUNT_SQL =
  "INSERT INTO search_counts (day, target, n) VALUES (?, ?, 1) ON CONFLICT (day, target) DO UPDATE SET n = n + 1";

export async function search(req: Request, db: D1, now: number): Promise<Response> {
  const empty = (status: number) => new Response(null, { status });
  // navigator.sendBeacon sends a string as text/plain: a simple request, no preflight
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("text/plain")) return empty(415);
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BYTES) return empty(413);
  const body = await req.text();
  if (body.length > MAX_BYTES) return empty(413);
  const target = searchTarget(body);
  if (target === null) return empty(400);
  await db.batch([db.prepare(COUNT_SQL).bind(new Date(now).toISOString().slice(0, 10), target)]);
  return empty(204);
}
