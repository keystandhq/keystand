// keystand-telemetry: the Cloudflare Worker behind https://telemetry.keystand.dev (docs/telemetry.md). Zero deps.
// Its logic, as pure functions the tests call; src/index.ts is the entry point (the default export only).
//
// POST /v1/events takes one batch of anonymous usage events from the keystand CLI, drops every field it doesn't know
// (never stored) and run-detail values outside their lists, cuts an older client's hour to the day and version to the
// release, records a site outside the official list as "other" (cleanBatch), validates every field against the same
// allowlists the CLI uses (src/core/telemetry_schema.ts; any bad core field rejects the whole batch), inserts the
// rows into D1 and answers 204. POST /v1/events/now is the same without the batches row (an install's later sends of
// the day). GET /v1/status is the public, aggregate-only status (status.ts). POST /v1/search keeps a search on
// keystand.dev and POST /v1/latest counts a recipe request (search.ts). Anything else is 404.
//
// Anonymous in fact, not only on paper:
// - It reads no header except Content-Length / Content-Type: never the IP (or any header that carries it),
//   the request's Cloudflare properties (country, ASN, colo), the User-Agent or any other. The per-IP rate limit is a
//   Cloudflare rule at the edge; nothing here sees it. It never logs (no console output, no Analytics Engine,
//   observability and Logpush off in wrangler.toml); don't attach `wrangler tail` to it (a tail shows request
//   headers, the IP among them).
// - A row's only time is the day it arrived, plus, for a get, revoke or rotate, the hour it
//   arrived, which the cron erases after two days (the status page needs "the last 24 hours"). Its id is random
//   (randomId), so neither the rows' order nor their ids tell anything more or which batch they came in.
// - Nothing joins rows: no batch, run, install or machine id is stored.
// A daily cron deletes rows older than RETENTION_DAYS.
import {
  batchProblem,
  cleanBatch,
  type Event,
  MAX_BODY,
  MAX_EVENTS,
  NOW_SUFFIX,
  STATUS_ACTIONS,
} from "../../../src/core/telemetry_schema.ts";
import { latest, search } from "./search.ts";
import { status } from "./status.ts";

export const RETENTION_DAYS = 180;
/** An arrival hour is erased once it is older than this. */
export const HOUR_KEPT_MS = 48 * 3_600_000;

/** The slice of the D1 binding this Worker uses. */
export interface D1Stmt {
  bind(...v: unknown[]): D1Stmt;
  all<T>(): Promise<{ results: T[] }>;
}
export interface D1 {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<unknown>;
}
export interface Env {
  DB: D1;
}

const EVENT_COLS = [
  "id",
  "received_day",
  "ts",
  "action",
  "step",
  "outcome",
  "kind",
  "site",
  "store",
  "duration",
  "version",
  "os",
  "browser",
  "install_age",
  "first_key",
  // run details (migrations/0002_run_details.sql; 0003_anonymous.sql dropped `run` and made ids random); pages is stored comma-joined (no page kind has a comma)
  "pages",
  "route",
  "stop",
  "t_run",
  "t_signin",
  "t_mail",
  "t_human",
  "steps",
  "retries",
  // migrations/0004_get_health.sql
  "failed_step",
  "account",
  "test",
  // migrations/0005_status.sql
  "recipe",
  "first",
  "received_hour",
] as const;
export const INSERT_EVENT = `INSERT INTO events (${EVENT_COLS.join(", ")}) VALUES (${
  EVENT_COLS.map(() => "?").join(", ")
})`;
// `test` (migrations/0006_batches_test.sql) is the batch's last event's own `test` flag, like its version and os: the
// wire format is unchanged, and a batch from a client before 1.0.17 (no flag) stores NULL
export const INSERT_BATCH =
  "INSERT INTO batches (id, received_day, version, os, install_age, events, test) VALUES (?, ?, ?, ?, ?, ?, ?)";

/** A random row id (a positive 53-bit integer): row ids carry no arrival order. */
export function randomId(): number {
  const [hi, lo] = crypto.getRandomValues(new Uint32Array(2));
  return (hi & 0x1fffff) * 0x100000000 + lo + 1;
}

const empty = (status: number) => new Response(null, { status });

/** The body as a batch, or the HTTP status to refuse it with. Pure: the unit tests call it directly. */
export function parseBatch(text: string): { events: Event[] } | { status: number; why: string } {
  if (new TextEncoder().encode(text).length > MAX_BODY) return { status: 413, why: "too large" };
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return { status: 400, why: "not JSON" };
  }
  const c = cleanBatch(d); // unknown fields and out-of-list run details dropped first
  const p = batchProblem(c);
  if (p) return { status: 400, why: p };
  return { events: (c as { events: Event[] }).events };
}

/** The statements for one valid batch: one row per event, and one batches row (the day's active-install count by
 * version, os, install age and the maintainer `test` flag; no id of any kind but a random row id). */
export function statements(
  db: D1,
  events: Event[],
  now: number,
  countBatch = true,
  id: () => number = randomId,
): D1Stmt[] {
  const iso = new Date(now).toISOString();
  const day = iso.slice(0, 10);
  const hour = iso.slice(0, 13);
  const ins = db.prepare(INSERT_EVENT);
  const rows = events.map((e) =>
    ins.bind(
      id(),
      day,
      e.ts,
      e.action,
      e.step,
      e.outcome,
      e.kind,
      e.site,
      e.store,
      e.duration,
      e.version,
      e.os,
      e.browser,
      e.install_age,
      e.first_key ? 1 : 0,
      e.pages.length ? e.pages.join(",") : null,
      e.route,
      e.stop,
      e.t_run,
      e.t_signin,
      e.t_mail,
      e.t_human,
      e.steps,
      e.retries,
      e.failed_step,
      e.account,
      e.test === null ? null : e.test ? 1 : 0,
      e.recipe,
      e.first === null ? null : e.first ? 1 : 0,
      STATUS_ACTIONS.includes(e.action) && e.first !== null ? hour : null,
    )
  );
  if (!countBatch) return rows;
  const last = events[events.length - 1];
  const test = last.test === null || last.test === undefined ? null : last.test ? 1 : 0;
  return [
    ...rows,
    db.prepare(INSERT_BATCH).bind(id(), day, last.version, last.os, last.install_age, events.length, test),
  ];
}

async function readCapped(req: Request): Promise<string | null> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return new TextDecoder().decode(all);
}

/** `later`: keeps the Worker alive for work after the answer, so the CLI, which waits for the 204 before it exits, isn't
 * kept waiting for D1 (and a CLI that stops waiting doesn't cancel the insert). Without it the insert is awaited. */
export async function handle(
  req: Request,
  env: Env,
  now = Date.now(),
  ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/v1/status" && req.method === "GET") return await status(env.DB, now);
  if (url.pathname === "/v1/search" && req.method === "POST") return await search(req, env.DB, now);
  if (url.pathname === "/v1/latest" && req.method === "POST") return await latest(req, env.DB, now);
  const again = url.pathname === "/v1/events" + NOW_SUFFIX;
  if ((url.pathname !== "/v1/events" && !again) || req.method !== "POST") return empty(404);
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return empty(415);
  const text = await readCapped(req);
  if (text === null) return empty(413);
  const b = parseBatch(text);
  if ("status" in b) return empty(b.status);
  if (b.events.length > MAX_EVENTS) return empty(400);
  const stored = env.DB.batch(statements(env.DB, b.events, now, !again));
  if (ctx) ctx.waitUntil(stored.catch(() => {}));
  else await stored;
  return empty(204);
}

/** The daily cleanup: rows older than RETENTION_DAYS (by the day they arrived). */
export function cleanupStatements(db: D1, now = Date.now()): D1Stmt[] {
  const cutoff = new Date(now - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  return [
    db.prepare("DELETE FROM events WHERE received_day < ?").bind(cutoff),
    db.prepare("DELETE FROM batches WHERE received_day < ?").bind(cutoff),
    db.prepare("UPDATE events SET received_hour = NULL WHERE received_hour < ?").bind(
      new Date(now - HOUR_KEPT_MS).toISOString().slice(0, 13),
    ),
    db.prepare("DELETE FROM search_terms WHERE day < ?").bind(cutoff),
    db.prepare("DELETE FROM recipe_requests WHERE day < ?").bind(cutoff),
    db.prepare("DELETE FROM install_counts WHERE day < ?").bind(cutoff),
    db.prepare("DELETE FROM status_overrides WHERE until <= ?").bind(new Date(now).toISOString().slice(0, 16)),
  ];
}

/** The Worker's handlers; src/index.ts exports them as its only export (the Workers runtime refuses a main module
 * whose other exports aren't handlers, so everything else lives here). */
export const worker = {
  async fetch(req: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    try {
      return await handle(req, env, Date.now(), ctx);
    } catch {
      return empty(500); // never echoes anything back
    }
  },
  async scheduled(_ev: unknown, env: Env): Promise<void> {
    await env.DB.batch(cleanupStatements(env.DB));
  },
};
