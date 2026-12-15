// The maintainers' dev test log (keystand-internal docs/devlog.md). Off unless ~/.keystand/devlog.jsonl exists: a maintainer turns it on
// once with `touch ~/.keystand/devlog.jsonl` (a file, not a config key, so older builds, which refuse unknown config
// keys, keep working; no env var turns it on). Then every command the telemetry module follows also appends one line,
// keystand.devlog/1, to that file (0600). Local only: Keystand never sends it anywhere; the maintainers' own tool
// uploads it to their private test log.
//
// It takes the notes telemetry takes (fixed codes: action, outcome, failure kind and step, store type, route, stop)
// and adds only what telemetry drops on purpose: the exact time, any site's name, the ledger id of the key, the dev
// version and the machine label. Never a key, a hint, an account, a label, a URL or page text.
import * as fs from "./fs.ts";
import { join } from "./path.ts";

export const FILE = "devlog.jsonl";
export const SCHEMA = "keystand.devlog/1";
const MAX_BYTES = 20 * 1024 * 1024; // a runaway file stops growing; the uploader keeps its own place

type Obj = Record<string, unknown>;

export interface Rec {
  schema: typeof SCHEMA;
  id: string; // random; the database's primary key, so an upload can be repeated
  at: string; // ISO time, UTC
  source: "cli" | "live_stores" | "canary" | "manual";
  subject: "site" | "store";
  target: string; // the site or store name
  action: string; // get, rotate, revoke, check, signin, learn, live, canary...
  outcome: "ok" | "partial" | "needs_human" | "error" | "skipped";
  kind: string | null; // the failure's fixed kind
  step: string | null; // where the command ended up (telemetry's step)
  key_id: string | null; // the ledger id: links a mint to the key's later checks, rotates and revokes
  minted: boolean; // a new key was made and delivered
  store: string | null;
  ms: number | null;
  version: string;
  machine: string | null; // the global config's machine_label
  route: string | null; // the sign-in route, when the run signed in
  stop: string | null; // why a browser run stopped
  detail: string | null; // fixed words only (e.g. the failed step names of a live store test)
}

const IDENT = /^[a-z0-9][a-z0-9._:+-]{0,63}$/i;
const KEY_ID = /^[a-z0-9][a-z0-9-]{3,39}$/i;
const DETAIL = /^[a-z0-9_ ,:=.+-]{1,200}$/i;
const OUTCOMES = ["ok", "partial", "needs_human", "error", "skipped"];
const SOURCES = ["cli", "live_stores", "canary", "manual"];

const ident = (v: unknown): string | null => typeof v === "string" && IDENT.test(v) ? v : null;

/** The record, with anything outside its allowlists dropped (a bad required field drops the record: null). */
export function clean(r: Obj): Rec | null {
  const target = ident(r.target), action = ident(r.action), version = ident(r.version);
  if (!target || !action || !version) return null;
  if (!OUTCOMES.includes(r.outcome as string) || !SOURCES.includes(r.source as string)) return null;
  if (r.subject !== "site" && r.subject !== "store") return null;
  const at = typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? new Date(r.at).toISOString() : null;
  if (!at) return null;
  return {
    schema: SCHEMA,
    id: typeof r.id === "string" && /^[a-f0-9-]{8,40}$/.test(r.id) ? r.id : crypto.randomUUID(),
    at,
    source: r.source as Rec["source"],
    subject: r.subject,
    target,
    action,
    outcome: r.outcome as Rec["outcome"],
    kind: ident(r.kind),
    step: ident(r.step),
    key_id: typeof r.key_id === "string" && KEY_ID.test(r.key_id) ? r.key_id : null,
    minted: r.minted === true,
    store: ident(r.store),
    ms: typeof r.ms === "number" && Number.isFinite(r.ms) && r.ms >= 0 ? Math.round(r.ms) : null,
    version,
    machine: ident(r.machine),
    route: ident(r.route),
    stop: ident(r.stop),
    detail: typeof r.detail === "string" && DETAIL.test(r.detail) ? r.detail : null,
  };
}

/** On when the log file exists (a regular file, not a link); the machine label from the global config. */
export async function settings(home: string): Promise<{ on: boolean; machine: string | null }> {
  const st = await fs.stat(join(home, FILE), false).catch(() => null);
  if (!st || !st.isFile || st.isSymlink) return { on: false, machine: null };
  try {
    const d = JSON.parse(await fs.readText(join(home, "config.json")));
    return { on: true, machine: typeof d === "object" && d !== null ? ident(d.machine_label) : null };
  } catch {
    return { on: true, machine: null };
  }
}

/** Append one record when the log is on. Never throws: the log never breaks a command. */
export async function append(home: string, r: Obj): Promise<boolean> {
  try {
    const s = await settings(home);
    if (!s.on) return false;
    const rec = clean({ machine: s.machine, ...r });
    if (!rec) return false;
    const path = join(home, FILE);
    const st = await fs.stat(path);
    if (st && st.size > MAX_BYTES) return false;
    await fs.withLock(path + ".lock", () => fs.appendExisting0600(path, JSON.stringify(rec) + "\n"));
    return true;
  } catch {
    return false;
  }
}
