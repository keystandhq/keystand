// keystand-telemetry: the Cloudflare Worker behind https://telemetry.keystand.dev (docs/telemetry.md). Zero deps.
// Its logic, as pure functions the tests call; src/index.ts is the entry point (the default export only).
//
// POST /v1/events takes one batch of anonymous usage events from the keystand CLI, drops every field it doesn't know
// (never stored) and run-detail values outside their lists, cuts an older client's hour to the day and version to the
// release, records a site outside the official list as "other" (cleanBatch), validates every field against the same
// allowlists the CLI uses (src/core/telemetry_schema.ts; any bad core field rejects the whole batch), inserts the
// rows into D1 and answers 204. Anything else is 404.
//
// Anonymous in fact, not only on paper:
// - It reads no header except Content-Length / Content-Type: never the IP (or any header that carries it),
//   the request's Cloudflare properties (country, ASN, colo), the User-Agent or any other. The per-IP rate limit is a
//   Cloudflare rule at the edge; nothing here sees it. It never logs (no console output, no Analytics Engine,
//   observability and Logpush off in wrangler.toml); don't attach `wrangler tail` to it (a tail shows request
//   headers, the IP among them).
// - A row's only time is the day it arrived. Its id is random (randomId), so neither the rows' order nor their ids
//   tell when within the day they arrived or which batch they came in, or line up with any log by sequence.
// - Nothing joins rows across days: no batch, run, install or machine id is stored.
// A daily cron deletes rows older than RETENTION_DAYS.
import { batchProblem, cleanBatch, type Event, MAX_BODY, MAX_EVENTS } from "../../../src/core/telemetry_schema.ts";

export const RETENTION_DAYS = 180;

/** The slice of the D1 binding this Worker uses. */
export interface D1Stmt {
  bind(...v: unknown[]): D1Stmt;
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
] as const;
export const INSERT_EVENT = `INSERT INTO events (${EVENT_COLS.join(", ")}) VALUES (${
  EVENT_COLS.map(() => "?").join(", ")
})`;
export const INSERT_BATCH =
  "INSERT INTO batches (id, received_day, version, os, install_age, events) VALUES (?, ?, ?, ?, ?, ?)";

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
 * version, os and install age; no id of any kind but a random row id). */
export function statements(db: D1, events: Event[], day: string, id: () => number = randomId): D1Stmt[] {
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
    )
  );
  const last = events[events.length - 1];
  return [...rows, db.prepare(INSERT_BATCH).bind(id(), day, last.version, last.os, last.install_age, events.length)];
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

export async function handle(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname !== "/v1/events" || req.method !== "POST") return empty(404);
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return empty(415);
  const text = await readCapped(req);
  if (text === null) return empty(413);
  const b = parseBatch(text);
  if ("status" in b) return empty(b.status);
  if (b.events.length > MAX_EVENTS) return empty(400);
  const day = new Date(now).toISOString().slice(0, 10);
  await env.DB.batch(statements(env.DB, b.events, day));
  return empty(204);
}

/** The daily cleanup: rows older than RETENTION_DAYS (by the day they arrived). */
export function cleanupStatements(db: D1, now = Date.now()): D1Stmt[] {
  const cutoff = new Date(now - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  return [
    db.prepare("DELETE FROM events WHERE received_day < ?").bind(cutoff),
    db.prepare("DELETE FROM batches WHERE received_day < ?").bind(cutoff),
  ];
}

/** The Worker's handlers; src/index.ts exports them as its only export (the Workers runtime refuses a main module
 * whose other exports aren't handlers, so everything else lives here). */
export const worker = {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await handle(req, env);
    } catch {
      return empty(500); // never echoes anything back
    }
  },
  async scheduled(_ev: unknown, env: Env): Promise<void> {
    await env.DB.batch(cleanupStatements(env.DB));
  },
};
