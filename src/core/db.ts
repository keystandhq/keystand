// The ledger in local SQLite (<home>/keystand.db, 0600) through Deno's built-in node:sqlite (plan §8.2, Phase 4),
// next to the JSON ledger the Python `keystand-py` keeps reading and writing. Same API as Ledger (src/core/ledger.ts)
// so call sites can swap it in, plus match records, scan history and discover runs.
//
// Coexistence with ~/.keystand/ledger.json (the Python build's file; it must never break):
// - Every load()/edit()/save() takes the SAME flock as Python (ledger.json.lock).
// - Re-import: under that lock, if the sha256 of ledger.json's bytes differs from meta.json_hash (the hash of the
//   ledger.json SQLite last imported or exported), ledger.json is imported again. The JSON wins for the entries it
//   holds: every exportable row and every row whose id is in the JSON is replaced by the JSON's entries (in the
//   JSON's order). SQLite-only rows (see exportable()) whose id is not in the JSON survive, after the JSON's rows.
//   A missing ledger.json is not a change (nothing is deleted; the next write exports again).
// - Export: every write validates every entry (serialize()'s rules, with the path check over the whole entry),
//   writes ledger.json = serialize(exportable rows), byte-identical to Ledger.save on that list (atomic, 0600),
//   then writes SQLite and the export hash in one transaction. A failed JSON write leaves SQLite untouched.
// - First use (no meta yet): ledger.json is imported and kept in place; a one-time copy ledger.json.v2.bak (0600) is
//   written if it doesn't exist.
// - A v1 ledger (any entry without v: 2) is read (load works) but every write is refused, as Ledger.save does.
//
// Journal mode: DELETE (SQLite's default rollback journal). One writer (the helper), a small file, and no
// long-lived -wal/-shm files next to the database; the transient -journal inherits the database's 0600 mode.
//
// No column holds a key value or a file path: the entry JSON and every text column carry CHECK constraints that
// mirror ledger.ts's PATHLIKE, and the same validation runs before every write. Fingerprints are h1:/hmac: only.
import { DatabaseSync } from "node:sqlite";
import * as fs from "./fs.ts";
import { join } from "./path.ts";
import { dumps } from "./pyjson.ts";
import * as perms from "./perms.ts";
import { type Entry, Ledger, LedgerError, parse, PATHLIKE, serialize } from "./ledger.ts";
import { env } from "./compat.ts";
import {
  LEDGER_VERSION_PARTS,
  ledgerEntryVersion,
  NEWER_LEDGER_MESSAGE,
  partsRowErrors,
  type Obj,
  V1_LEDGER_MESSAGE,
} from "./parts.ts";

export const SCHEMA_VERSION = 1;
export const DB_FILE = "keystand.db";
/** The database's name before the Keystand rename: renamed to DB_FILE (with its -journal/-wal/-shm) on first open. */
export const OLD_DB_FILE = "keyrack.db";
export const JSON_FILE = "ledger.json";
export const BAK_FILE = "ledger.json.v2.bak";

/** True when the entry goes to ledger.json (the Python build understands it). False only for rows that exist for
 * discover/where: origin "discovered"/"found" with valueKnown false (a site row or a sighting, no value), or
 * management "tracked" with no pointers. Those live in SQLite only and survive a re-import of the JSON. */
export function exportable(e: Entry): boolean {
  if ((e.origin === "discovered" || e.origin === "found") && e.valueKnown === false) return false;
  if (e.management === "tracked" && !(Array.isArray(e.pointers) && e.pointers.length > 0)) return false;
  return true;
}

// ---------- path-like text: the CHECK constraints mirror PATHLIKE exactly ----------
// PATHLIKE = (start | whitespace | " | ' | =) then /Users/ /home/ /private/ /tmp/ /var/ X:\\ ~/ , tested on the
// Python-style dumps() text (ensure_ascii: the only raw whitespace left is a space; a backslash is doubled).
const PATH_HEADS = ["/Users/", "/home/", "/private/", "/tmp/", "/var/", "[A-Za-z]:\\\\", "~/"];

function sqlStr(s: string): string {
  return "'" + s.replaceAll("'", "''") + "'";
}

/** SQL that is true when `col` holds path-like text (same rule as PATHLIKE on dumps() text). */
export function pathlikeSql(col: string): string {
  const parts: string[] = [];
  for (const h of PATH_HEADS) {
    parts.push(`${col} GLOB ${sqlStr(h + "*")}`); // at the start
    parts.push(`${col} GLOB ${sqlStr(`*[ \t\n\r\f\v"'=]` + h + "*")}`);
  }
  return "(" + parts.join(" OR ") + ")";
}

const noPath = (col: string) => `CHECK (${col} IS NULL OR NOT ${pathlikeSql(col)})`;

function refusePath(what: string, x: unknown): void {
  if (PATHLIKE.test(dumps(x))) throw new LedgerError(`refusing to write a file path into the ${what}`);
}

/** serialize()'s rules over the whole entry (not only pointers), plus what SQLite needs (an id). */
export function validateEntry(e: Entry): void {
  if (!e || typeof e !== "object" || Array.isArray(e)) throw new LedgerError("a ledger entry must be an object");
  if (typeof e.id !== "string" || !e.id) throw new LedgerError("a ledger entry needs an id");
  refusePath("ledger", e);
  perms.validateEntry(e);
  if (ledgerEntryVersion(e) > LEDGER_VERSION_PARTS) throw new LedgerError(NEWER_LEDGER_MESSAGE);
  const partsErrs = partsRowErrors(e);
  if (partsErrs.length) throw new LedgerError(partsErrs[0]);
}

/** Run SQL statements that return nothing (DatabaseSync's batch runner). */
function batch(db: DatabaseSync, sql: string): void {
  Reflect.apply(db.exec, db, [sql]);
}

// ---------- schema ----------
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT ${noPath("value")}
);
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY NOT NULL ${noPath("id")},
  pos INTEGER NOT NULL,
  site TEXT ${noPath("site")},
  account TEXT ${noPath("account")},
  status TEXT ${noPath("status")},
  origin TEXT ${noPath("origin")},
  management TEXT ${noPath("management")},
  exportable INTEGER NOT NULL CHECK (exportable IN (0, 1)),
  entry TEXT NOT NULL CHECK (json_valid(entry)) ${noPath("entry")}
);
CREATE INDEX IF NOT EXISTS entries_pos ON entries(pos);
CREATE INDEX IF NOT EXISTS entries_site ON entries(site, account);
CREATE INDEX IF NOT EXISTS entries_status ON entries(status);
CREATE INDEX IF NOT EXISTS entries_origin ON entries(origin, management);
CREATE TABLE IF NOT EXISTS matches (
  entry TEXT NOT NULL ${noPath("entry")},
  kind TEXT NOT NULL CHECK (kind IN ('env', 'store', 'history', 'git')),
  pointer TEXT NOT NULL CHECK (json_valid(pointer)) ${noPath("pointer")},
  key_type TEXT ${noPath("key_type")},
  fp TEXT CHECK (fp IS NULL OR fp GLOB 'h1:*' OR fp GLOB 'hmac:*'),
  grade TEXT NOT NULL CHECK (grade IN ('EXACT', 'STRONG', 'PROBABLE', 'AMBIGUOUS', 'NONE', 'CONFLICT')),
  evidence TEXT NOT NULL CHECK (json_valid(evidence)) ${noPath("evidence")},
  alternatives TEXT NOT NULL CHECK (json_valid(alternatives)) ${noPath("alternatives")},
  computed_at TEXT NOT NULL ${noPath("computed_at")},
  matcher INTEGER NOT NULL,
  PRIMARY KEY (entry, kind, pointer)
);
CREATE TABLE IF NOT EXISTS scans (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL ${noPath("at")},
  kind TEXT NOT NULL CHECK (kind GLOB '[a-z]*' AND NOT kind GLOB '*[^a-z0-9_-]*'),
  counts TEXT NOT NULL CHECK (json_valid(counts)) ${noPath("counts")},
  duration_ms INTEGER
);
CREATE TABLE IF NOT EXISTS discover_runs (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL ${noPath("at")},
  site TEXT NOT NULL ${noPath("site")},
  account TEXT ${noPath("account")},
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  counts TEXT NOT NULL CHECK (json_valid(counts)) ${noPath("counts")}
);
`;

// ---------- records ----------
export type Grade = "EXACT" | "STRONG" | "PROBABLE" | "AMBIGUOUS" | "NONE" | "CONFLICT";
const GRADES: Grade[] = ["EXACT", "STRONG", "PROBABLE", "AMBIGUOUS", "NONE", "CONFLICT"];

/** Where a candidate value was seen: a pointer, never a path (key-masks.md §4.2). */
export type CandidatePointer =
  | { project: string; var: string } // kind env
  | { store: string; name: string } // kind store
  | { history: string } // kind history (zsh, bash, ...)
  | { git: string }; // kind git (project id)

export interface MatchRecord {
  entry: string;
  candidate: {
    kind: "env" | "store" | "history" | "git";
    pointer: CandidatePointer;
    keyType?: string | null;
    fp?: string | null; // h1:/hmac: fingerprint only; never a raw hash of an unlinked value
  };
  grade: Grade;
  evidence: Record<string, unknown>[];
  alternatives: string[];
  computedAt: string;
  matcher: number;
}

const POINTER_KEYS: Record<string, string[]> = {
  env: ["project", "var"],
  store: ["store", "name"],
  history: ["history"],
  git: ["git"],
};
const TOKEN = /^[A-Za-z0-9._:@+-]+$/; // project ids, VAR names, store names, history kinds: no slashes

export function validateMatch(m: MatchRecord): void {
  if (!m || typeof m !== "object") throw new LedgerError("a match record must be an object");
  if (typeof m.entry !== "string" || !m.entry) throw new LedgerError("a match record needs an entry id");
  const c = m.candidate;
  if (!c || !Object.hasOwn(POINTER_KEYS, c.kind)) {
    throw new LedgerError("a match candidate needs a kind (env|store|history|git)");
  }
  const p = c.pointer as Record<string, unknown>;
  const want = POINTER_KEYS[c.kind];
  if (!p || typeof p !== "object" || Array.isArray(p)) throw new LedgerError("a match candidate needs a pointer");
  const keys = Object.keys(p);
  if (keys.length !== want.length || !want.every((k) => typeof p[k] === "string" && p[k])) {
    throw new LedgerError(`a ${c.kind} pointer is {${want.join(", ")}} (never a path)`);
  }
  for (const k of want) {
    if (k !== "name" && !TOKEN.test(p[k] as string)) throw new LedgerError(`refusing pointer.${k}: not an id or name`);
  }
  if (c.fp !== undefined && c.fp !== null && !/^(h1|hmac):[A-Za-z0-9+/=_-]+$/.test(c.fp)) {
    throw new LedgerError("a match fingerprint must be h1: or hmac: (never a raw hash)");
  }
  if (!GRADES.includes(m.grade)) throw new LedgerError(`invalid grade ${JSON.stringify(m.grade)}`);
  if (!Array.isArray(m.evidence) || !Array.isArray(m.alternatives)) {
    throw new LedgerError("evidence and alternatives must be lists");
  }
  if (typeof m.computedAt !== "string") throw new LedgerError("computedAt must be a timestamp string");
  if (!Number.isInteger(m.matcher)) throw new LedgerError("matcher must be an integer version");
  refusePath("match records", m);
}

export interface ScanRecord {
  at: string;
  kind: string; // where | scan | match | ...
  counts: Record<string, number>;
  durationMs?: number | null;
}

export interface DiscoverRun {
  at: string;
  site: string;
  account: string | null;
  complete: boolean;
  counts: Record<string, number>;
}

function checkCounts(c: unknown): void {
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new LedgerError("counts must be an object");
  for (const [k, v] of Object.entries(c)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(k) || !Number.isInteger(v)) {
      throw new LedgerError("counts are {name: integer}");
    }
  }
}

// ---------- the database ----------
export interface LedgerStatus {
  db: string;
  json: string;
  jsonExists: boolean;
  inSync: boolean; // ledger.json's bytes are the ones SQLite last imported or exported
  entries: number;
  exported: number;
  sqliteOnly: number;
  needsMigration: boolean;
  meta: Record<string, string | null>;
}

async function sha256(data: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const nowIso = () => new Date().toISOString();
const col = (v: unknown) => (typeof v === "string" ? v : null);
type Row = Record<string, any>;

/** Only keyrack.db exists: rename it to keystand.db. Companion files go first and the database last, so a crash in
 * between leaves keyrack.db to be moved next time and never a keystand.db without its journal. Runs under the
 * ledger lock (every open does). */
export async function renameOldDb(old: string, now: string): Promise<boolean> {
  if ((await fs.exists(now)) || !(await fs.exists(old))) return false;
  for (const sfx of ["-journal", "-wal", "-shm"]) {
    if ((await fs.exists(old + sfx)) && !(await fs.exists(now + sfx))) await fs.rename(old + sfx, now + sfx);
  }
  await fs.rename(old, now);
  return true;
}

export class LedgerDb {
  readonly dbFile: string;
  readonly path: string; // ledger.json (the interchange file), as Ledger.path
  private db: DatabaseSync | null = null;

  constructor(readonly home: string) {
    this.dbFile = join(home, DB_FILE);
    this.path = join(home, JSON_FILE);
  }

  // ----- opening -----
  private async open(): Promise<DatabaseSync> {
    if (this.db) return this.db;
    const p = await fs.dbPath(this.dbFile);
    await renameOldDb(join(this.home, OLD_DB_FILE), p);
    if (!(await fs.exists(p))) await fs.writeAtomic0600Bytes(p, new Uint8Array()); // 0600 from creation
    const db = new DatabaseSync(await fs.sqlitePath(p));
    try {
      batch(db, "PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 10000;");
      batch(db, SCHEMA);
      const v = this.metaGet(db, "schema_version");
      if (v === null) this.metaSet(db, "schema_version", String(SCHEMA_VERSION));
      else if (Number(v) > SCHEMA_VERSION) throw new LedgerError(`keystand.db is from a newer Keystand (schema ${v})`);
    } catch (e) {
      db.close();
      throw e;
    }
    await fs.chmod(p, 0o600);
    this.db = db;
    return db;
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  private metaGet(db: DatabaseSync, key: string): string | null {
    const r = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as Row | undefined;
    return r?.value ?? null;
  }

  private metaSet(db: DatabaseSync, key: string, value: string | null): void {
    db.prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  private tx<T>(db: DatabaseSync, fn: () => T): T {
    batch(db, "BEGIN IMMEDIATE");
    try {
      const out = fn();
      batch(db, "COMMIT");
      return out;
    } catch (e) {
      if (db.isTransaction) batch(db, "ROLLBACK");
      throw e;
    }
  }

  private async locked<T>(fn: (db: DatabaseSync) => Promise<T>): Promise<T> {
    return await fs.withLock(this.path + ".lock", async () => await fn(await this.open()));
  }

  // ----- rows -----
  private readAll(db: DatabaseSync): Entry[] {
    const rows = db.prepare("SELECT entry FROM entries ORDER BY pos").all() as Row[];
    return rows.map((r) => JSON.parse(r.entry));
  }

  private insert(db: DatabaseSync, e: Entry, pos: number): void {
    db.prepare(
      "INSERT INTO entries(id, pos, site, account, status, origin, management, exportable, entry) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      e.id,
      pos,
      col(e.site),
      col(e.account),
      col(e.status),
      col(e.origin),
      col(e.management),
      exportable(e) ? 1 : 0,
      dumps(e),
    );
  }

  private checkAll(entries: Entry[]): void {
    const seen = new Set<string>();
    for (const e of entries) {
      validateEntry(e);
      if (seen.has(e.id)) throw new LedgerError(`duplicate ledger id ${e.id}`);
      seen.add(e.id);
    }
  }

  // ----- JSON interchange -----
  private async jsonBytes(): Promise<Uint8Array | null> {
    if (!(await fs.exists(this.path))) return null;
    return await fs.readBytes(this.path);
  }

  /** Replace the exportable rows (and any row whose id the JSON holds) with ledger.json's entries. */
  private async importFrom(db: DatabaseSync, bytes: Uint8Array): Promise<{ imported: number; kept: number }> {
    const entries = parse(new TextDecoder().decode(bytes));
    this.checkAll(entries);
    const hash = await sha256(bytes);
    const mtime = await fs.mtime(this.path);
    return this.tx(db, () => {
      const ids = new Set(entries.map((e) => e.id));
      const kept = this.readAll(db).filter((e) => !exportable(e) && !ids.has(e.id));
      batch(db, "DELETE FROM entries");
      entries.forEach((e, i) => this.insert(db, e, i));
      kept.forEach((e, i) => this.insert(db, e, entries.length + i));
      this.metaSet(db, "json_hash", hash);
      this.metaSet(db, "json_import_hash", hash);
      this.metaSet(db, "json_import_mtime", mtime === null ? null : String(mtime));
      this.metaSet(db, "json_import_at", nowIso());
      return { imported: entries.length, kept: kept.length };
    });
  }

  /** First use and every later call: bring SQLite up to date with ledger.json. Caller holds the lock. */
  private async sync(db: DatabaseSync, force = false): Promise<{ imported: number; kept: number } | null> {
    const first = this.metaGet(db, "initialized_at") === null;
    const bytes = await this.jsonBytes();
    let out: { imported: number; kept: number } | null = null;
    if (bytes !== null) {
      if (first) {
        const bak = join(this.home, BAK_FILE);
        if (!(await fs.exists(bak))) await fs.writeAtomic0600Bytes(bak, bytes);
      }
      if (force || first || (await sha256(bytes)) !== this.metaGet(db, "json_hash")) {
        out = await this.importFrom(db, bytes);
      }
    }
    if (first) this.metaSet(db, "initialized_at", nowIso());
    return out;
  }

  /** Validate everything, export ledger.json, then write SQLite in one synchronous transaction. Caller holds the
   * lock. Nothing is awaited inside a SQLite transaction. If the transaction fails after the export (it shouldn't:
   * the same checks ran first), meta.json_hash is stale, so the next call re-imports the exported JSON. */
  private async writeAll(db: DatabaseSync, entries: Entry[]): Promise<void> {
    // The ledger floor: v1 migrates, v3 (multi-part) is ours, newer is refused — never rewritten.
    if (entries.some((e) => e && typeof e === "object" && ledgerEntryVersion(e) > LEDGER_VERSION_PARTS)) {
      throw new LedgerError(NEWER_LEDGER_MESSAGE);
    }
    if (entries.some((e) => e && typeof e === "object" && ledgerEntryVersion(e) < 2)) throw new LedgerError(V1_LEDGER_MESSAGE);
    this.checkAll(entries);
    const text = serialize(entries.filter(exportable));
    const hash = await sha256(new TextEncoder().encode(text));
    await fs.mkdirp(this.home, 0o700);
    await fs.writeAtomic0600(this.path, text);
    this.tx(db, () => {
      batch(db, "DELETE FROM entries");
      entries.forEach((e, i) => this.insert(db, e, i));
      this.metaSet(db, "json_hash", hash);
      this.metaSet(db, "json_export_hash", hash);
      this.metaSet(db, "json_export_at", nowIso());
    });
  }

  // ----- the Ledger API -----
  async load(): Promise<Entry[]> {
    return await this.locked(async (db) => {
      await this.sync(db);
      return this.readAll(db);
    });
  }

  async needsMigration(): Promise<boolean> {
    try {
      return (await this.load()).some((e) => e && typeof e === "object" && ledgerEntryVersion(e) < 2);
    } catch {
      return false;
    }
  }

  /** Replace every row (SQLite-only rows included) with `entries`, and export. */
  async save(entries: Entry[]): Promise<void> {
    await this.locked(async (db) => {
      await this.sync(db);
      await this.writeAll(db, entries);
    });
  }

  /** Lock (flock shared with Python), re-import ledger.json if it changed, let fn edit, write SQLite + export. */
  async edit<T>(fn: (entries: Entry[]) => T | Promise<T>): Promise<T> {
    return await this.locked(async (db) => {
      await this.sync(db);
      const entries = this.readAll(db);
      const out = await fn(entries);
      await this.writeAll(db, entries);
      return out;
    });
  }

  // ----- explicit interchange (keystand ledger import|export|status) -----
  /** Re-import ledger.json now, even if unchanged. Missing ledger.json: null. */
  async importJson(): Promise<{ imported: number; kept: number } | null> {
    return await this.locked(async (db) => await this.sync(db, true));
  }

  /** Write ledger.json from SQLite now (after picking up a changed ledger.json first). */
  async exportJson(): Promise<{ exported: number; sqliteOnly: number }> {
    return await this.locked(async (db) => {
      await this.sync(db);
      const entries = this.readAll(db);
      await this.writeAll(db, entries);
      const n = entries.filter(exportable).length;
      return { exported: n, sqliteOnly: entries.length - n };
    });
  }

  /** Counts, hashes and whether ledger.json is the file SQLite last imported/exported. Reads only. */
  async status(): Promise<LedgerStatus> {
    return await this.locked(async (db) => {
      const bytes = await this.jsonBytes();
      const metaRows = db.prepare("SELECT key, value FROM meta ORDER BY key").all() as Row[];
      const meta: Record<string, string | null> = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
      const entries = this.readAll(db);
      const exported = entries.filter(exportable).length;
      return {
        db: this.dbFile,
        json: this.path,
        jsonExists: bytes !== null,
        inSync: bytes !== null && (await sha256(bytes)) === (meta.json_hash ?? null),
        entries: entries.length,
        exported,
        sqliteOnly: entries.length - exported,
        needsMigration: entries.some((e) => e && typeof e === "object" && ledgerEntryVersion(e) < 2),
        meta,
      };
    });
  }

  // ----- match records (a cache; recomputed on every discover/where run) -----
  /** Insert or replace match records (keyed by entry + candidate kind + pointer). */
  async putMatches(records: MatchRecord[]): Promise<void> {
    for (const m of records) validateMatch(m);
    const db = await this.open();
    this.tx(db, () => {
      const st = db.prepare(
        "INSERT OR REPLACE INTO matches(entry, kind, pointer, key_type, fp, grade, evidence, alternatives, " +
          "computed_at, matcher) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const m of records) {
        st.run(
          m.entry,
          m.candidate.kind,
          dumps(m.candidate.pointer),
          m.candidate.keyType ?? null,
          m.candidate.fp ?? null,
          m.grade,
          dumps(m.evidence),
          dumps(m.alternatives),
          m.computedAt,
          m.matcher,
        );
      }
    });
  }

  /** Drop match records (all of them, or one entry's): a re-discover invalidates them. */
  async clearMatches(entry?: string): Promise<number> {
    const db = await this.open();
    const r = entry === undefined
      ? db.prepare("DELETE FROM matches").run()
      : db.prepare("DELETE FROM matches WHERE entry = ?").run(entry);
    return Number(r.changes);
  }

  async matches(entry?: string): Promise<MatchRecord[]> {
    const db = await this.open();
    const rows =
      (entry === undefined
        ? db.prepare("SELECT * FROM matches ORDER BY entry, kind, pointer").all()
        : db.prepare("SELECT * FROM matches WHERE entry = ? ORDER BY kind, pointer").all(entry)) as Row[];
    return rows.map((r) => {
      const candidate: MatchRecord["candidate"] = { kind: r.kind, pointer: JSON.parse(r.pointer) };
      if (r.key_type !== null) candidate.keyType = r.key_type;
      if (r.fp !== null) candidate.fp = r.fp;
      return {
        entry: r.entry,
        candidate,
        grade: r.grade,
        evidence: JSON.parse(r.evidence),
        alternatives: JSON.parse(r.alternatives),
        computedAt: r.computed_at,
        matcher: Number(r.matcher),
      };
    });
  }

  // ----- scan history -----
  async recordScan(s: ScanRecord): Promise<void> {
    if (typeof s.at !== "string" || !/^[a-z][a-z0-9_-]*$/.test(s.kind)) {
      throw new LedgerError("a scan record is {at, kind, counts}");
    }
    checkCounts(s.counts);
    refusePath("scan history", s);
    const db = await this.open();
    db.prepare("INSERT INTO scans(at, kind, counts, duration_ms) VALUES (?, ?, ?, ?)")
      .run(s.at, s.kind, dumps(s.counts), s.durationMs ?? null);
  }

  /** Newest first. */
  async scans(kind?: string, limit = 100): Promise<ScanRecord[]> {
    const db = await this.open();
    const rows =
      (kind === undefined
        ? db.prepare("SELECT * FROM scans ORDER BY n DESC LIMIT ?").all(limit)
        : db.prepare("SELECT * FROM scans WHERE kind = ? ORDER BY n DESC LIMIT ?").all(kind, limit)) as Row[];
    return rows.map((r) => ({
      at: r.at,
      kind: r.kind,
      counts: JSON.parse(r.counts),
      durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
    }));
  }

  // ----- discover runs -----
  async recordDiscover(r: DiscoverRun): Promise<void> {
    if (typeof r.at !== "string" || typeof r.site !== "string" || !r.site || typeof r.complete !== "boolean") {
      throw new LedgerError("a discover run is {at, site, account, complete, counts}");
    }
    if (r.account !== null && typeof r.account !== "string") throw new LedgerError("account is a string or null");
    checkCounts(r.counts);
    refusePath("discover runs", r);
    const db = await this.open();
    db.prepare("INSERT INTO discover_runs(at, site, account, complete, counts) VALUES (?, ?, ?, ?, ?)")
      .run(r.at, r.site, r.account, r.complete ? 1 : 0, dumps(r.counts));
  }

  /** Newest first. */
  async discoverRuns(site?: string, limit = 100): Promise<DiscoverRun[]> {
    const db = await this.open();
    const rows =
      (site === undefined
        ? db.prepare("SELECT * FROM discover_runs ORDER BY n DESC LIMIT ?").all(limit)
        : db.prepare("SELECT * FROM discover_runs WHERE site = ? ORDER BY n DESC LIMIT ?").all(site, limit)) as Row[];
    return rows.map((x) => ({
      at: x.at,
      site: x.site,
      account: x.account,
      complete: Number(x.complete) === 1,
      counts: JSON.parse(x.counts),
    }));
  }

  /** Tests only: one raw statement on the open database (no validation; the CHECKs still apply). */
  async rawForTests(sql: string, ...params: (string | number | null)[]): Promise<void> {
    const db = await this.open();
    db.prepare(sql).run(...params);
  }
}

// ---------- entry points ----------
/** The SQLite ledger for a data home (~/.keystand). Opens lazily; close() when done. */
export function openLedger(home: string): LedgerDb {
  return new LedgerDb(home);
}

/** LedgerDb by default; the plain JSON Ledger when KEYSTAND_LEDGER=json (or the old KEYRACK_LEDGER / KEYGAL_LEDGER). */
export function ledgerFor(home: string): LedgerDb | Ledger {
  return env("LEDGER") === "json" ? new Ledger(join(home, JSON_FILE)) : new SafeLedgerDb(home);
}

/** The Python build keeps working on any ledger.json it can read; if keystand's stricter import refuses one
 * (path-like text outside pointers, duplicate ids), this process falls back to the JSON file with the Python rules
 * and says so once, instead of failing every command. Nothing is written to keystand.db until the JSON is clean. */
export class SafeLedgerDb extends LedgerDb {
  private json: Ledger | null = null;
  private warned = false;
  private fallback(x: unknown): Ledger {
    if (!this.json) this.json = new Ledger(join(this.home, JSON_FILE));
    if (!this.warned) {
      this.warned = true;
      console.error(
        `keystand: keystand.db can't import ledger.json (${(x as Error).message}); using ledger.json directly ` +
          "for now (keystand ledger status)",
      );
    }
    return this.json;
  }
  override async load(): Promise<Entry[]> {
    if (this.json) return await this.json.load();
    try {
      return await super.load();
    } catch (x) {
      if (!(x instanceof LedgerError)) throw x;
      return await this.fallback(x).load();
    }
  }
  override async edit<T>(fn: (entries: Entry[]) => T | Promise<T>): Promise<T> {
    if (this.json) return await this.json.edit(fn);
    try {
      return await super.edit(fn);
    } catch (x) {
      if (!(x instanceof LedgerError) || !/import|duplicate|path/i.test((x as Error).message)) throw x;
      // only an import problem falls back; a refused write of keystand's own (a path in a new entry) stays an error
      try {
        await super.load();
      } catch (y) {
        if (y instanceof LedgerError) return await this.fallback(y).edit(fn);
      }
      throw x;
    }
  }
}

async function once<T>(home: string, fn: (lg: LedgerDb) => Promise<T>): Promise<T> {
  const lg = openLedger(home);
  try {
    return await fn(lg);
  } finally {
    lg.close();
  }
}

/** keystand ledger import: re-import ledger.json into keystand.db now (null when there is no ledger.json). */
export async function importJson(home: string): Promise<{ imported: number; kept: number } | null> {
  return await once(home, (lg) => lg.importJson());
}

/** keystand ledger export: write ledger.json from keystand.db now. */
export async function exportJson(home: string): Promise<{ exported: number; sqliteOnly: number }> {
  return await once(home, (lg) => lg.exportJson());
}

/** keystand ledger status. */
export async function ledgerStatus(home: string): Promise<LedgerStatus> {
  return await once(home, (lg) => lg.status());
}
