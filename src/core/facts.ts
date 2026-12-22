// Key facts (kgstores/facts.py): what travels with a key in a vault item so other machines can list, check and adopt
// it (docs/multi-machine.md). Pure functions only (no I/O): a straight translation of the Python module.
//
// - build(entry) turns a ledger row into the `keystand_*` fields, built from an ALLOWLIST: each field is computed
//   from one named ledger field and validated; nothing is copied from the row wholesale.
// - parse(raw) validates facts read back from a store (types, lengths, allowlisted states/sources/events, dates)
//   and drops everything else.
// - Never in facts: a key value, its hint or masked display, sha256/fingerprint, siteRecord/row identity (only the
//   site's own key id, as a hint for `match --pick`, never consent to revoke), file paths or page text.
//
// Facts are data: they fill `list`, start an `adopt`, and pre-select a row for a human. They never authorise a revoke.
// deno-lint-ignore-file no-explicit-any
import { valid } from "./idents.ts";
import * as perms from "./perms.ts";
import { KEY_RE } from "./patterns.ts";

export type Entry = Record<string, any>;
export type Facts = Record<string, any>;

export const PREFIX = "keystand_";
export const FIELDS = [
  "keystand_id",
  "keystand_site",
  "keystand_account",
  "keystand_label",
  "keystand_site_key_id",
  "keystand_created",
  "keystand_expires",
  "keystand_state",
  "keystand_perms",
  "keystand_source",
  "keystand_made_on",
  "keystand_delivered",
  "keystand_minting",
  "keystand_history",
  "keystand_updated",
] as const;
export const STATES = ["live", "expiring", "invalid", "rotating", "revoked"];
export const SOURCES = ["site", "discovered", "imported", "pasted"];
export const EVENTS = [
  "minted",
  "discovered",
  "imported",
  "pasted",
  "adopted",
  "delivered",
  "state changed",
  "expiring",
  "row confirmed",
  "rotated",
  "revoked",
  "revoke proof",
  "label renamed",
  // agent sign-in (src/core/signin.ts)
  "signin",
  "account",
  "terms accepted",
  "consent accepted",
  // approvals a setting gave instead of a person (docs/settings.md)
  "mint approved by setting",
  "revoke approved by setting",
  // the yes that stood in for the popup with no extension to ask in (docs/invariants.md "Human in the loop"): typed at
  // the CLI's terminal, or --yes with no terminal (the user, or the agent the user is driving; never called a person)
  "mint approved at the terminal",
  "mint approved by --yes",
  "revoke approved at the terminal",
  "revoke approved by --yes",
  // the similarity rule (docs/invariants.md "Revoke", 2026-12-18): a score and signal names, never a key
  "revoke row chosen",
  "revoke row not chosen",
  "match scored by similarity",
];
export const HISTORY_KEEP = 10; // the vault keeps the last 10 events; the ledger keeps all
export const MINTING_FRESH = 600; // seconds: a minting marker older than this is stale and ignored
export const EXPIRING_DAYS = 14; // same window as `list`'s "expiring soon"
export const MARKER_ID = "000000000000"; // the per-site minting-marker item; never a real key id
export const MARKER_VALUE = "keystand-minting-marker"; // what the marker item holds instead of a key

export const MACHINE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
export const SITE_KEY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/;
export const DETAIL_RE = /^[A-Za-z0-9 ._:@,()/+=>#-]{0,160}$/;
export const DELIVERED_RE = /^[a-z][a-z0-9-]{0,31}(:[A-Za-z0-9][A-Za-z0-9_./@-]{0,127})?$/;
const HISTORY_LINE_RE = /^(\d{4}-\d{2}-\d{2}) {2}([A-Za-z0-9][A-Za-z0-9._-]{0,62}) {2}(.+)$/;
export const MAX_DELIVERED = 16;
export const MAX_VALUE = 512; // Vault custom_metadata's limit; every store's own limit is applied by its writer
const SPLIT_RE = /[\s\-_,:/.@()=+>#|;]+/u;
export const VIA_RE = /^(site|env|keychain|import|paste|vault:[a-z][a-z0-9-]{0,31})$/;
const STORE_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

const cpLen = (s: string) => [...s].length;
const byteLen = (s: string) => new TextEncoder().encode(s).length;

// ---------------------------------------------------------------- small checks
/** A token of 20+ characters mixing letters and digits looks like (part of) a key. Separators split tokens, so
 * automatic labels (keystand-proj-2026-12-06) and uuids pass, and a real key (or a long slice of one) doesn't. */
export function keylike(v: unknown): boolean {
  if (typeof v !== "string") return false;
  if (KEY_RE.test(v.replaceAll("-", " ").replaceAll("_", " "))) return true;
  for (const t of v.split(SPLIT_RE)) {
    if (cpLen(t) >= 20 && /\p{Nd}/u.test(t) && /[A-Za-z]/.test(t)) return true;
  }
  return false;
}

export function pathlike(v: unknown): boolean {
  return typeof v === "string" && /(^|[\s"'=])(\/Users\/|\/home\/|\/private\/|\/tmp\/|\/var\/|[A-Za-z]:\\|~\/)/.test(v);
}

export function safeText(v: unknown, rule: RegExp | null = null, maxLen = MAX_VALUE): boolean {
  return typeof v === "string" && cpLen(v) > 0 && cpLen(v) <= maxLen && !v.includes("\n") && !v.includes("\r") &&
    !keylike(v) && !pathlike(v) && (rule === null || rule.test(v));
}

function ymdOk(y: number, m: number, d: number): boolean {
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(2000, m - 1, d));
  dt.setUTCFullYear(y);
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function dateOk(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = v.match(DATE_RE);
  return !!m && ymdOk(+m[1], +m[2], +m[3]);
}

/** A Date from an ISO time we wrote (Z or an offset; none = UTC), else null. */
export function parseTime(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const m = v.match(TIME_RE);
  if (!m) return null;
  const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
  const s = m[6] ? +m[6] : 0;
  if (!ymdOk(y, mo, d) || h > 23 || mi > 59 || s > 59) return null;
  let off = 0;
  if (m[7] && m[7] !== "Z") {
    const oh = +m[7].slice(1, 3), om = +m[7].slice(4, 6);
    if (oh > 23 || om > 59) return null;
    off = (oh * 60 + om) * (m[7][0] === "-" ? -1 : 1);
  }
  const dt = new Date(Date.UTC(2000, mo - 1, d, h, mi, s));
  dt.setUTCFullYear(y);
  return new Date(dt.getTime() - off * 60000);
}

/** "2026-12-06T10:02:00Z" */
export function iso(t: Date): string {
  return t.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export const utcnow = () => new Date();

/** YYYY-MM-DD from a date or ISO time string we recorded, else null. */
function dateOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = [...v].slice(0, 10).join("");
  return dateOk(d) ? d : null;
}

function dayNumber(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(2000, m - 1, d));
  dt.setUTCFullYear(y);
  return Math.floor(dt.getTime() / 86400000);
}

/** A UTC date as YYYY-MM-DD. */
export function ymd(t: Date): string {
  return t.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- machine label
/** A machine label from free text (a hostname): letters, digits, . _ -; null if nothing usable is left. */
export function cleanMachine(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const s = [...name.split(".")[0].replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "")].slice(0, 63)
    .join("");
  return s && MACHINE_RE.test(s) && !keylike(s) ? s : null;
}

function hostName(): string | null {
  try {
    return Deno.hostname();
  } catch {
    return null; // not allowed to read it (the baked profiles allow --allow-sys=hostname): "machine"
  }
}

/** The global config's `machine_label` (validated), else this machine's short hostname, else "machine". */
export function machineLabel(cfgData: Record<string, any> | null = null, hostname?: string | null): string {
  const v = (cfgData ?? {}).machine_label;
  if (typeof v === "string" && MACHINE_RE.test(v) && !keylike(v)) return v;
  const h = hostname !== undefined ? hostname : hostName();
  return cleanMachine(h) || "machine";
}

// ---------------------------------------------------------------- ledger -> facts
/** The shared state of a ledger row: live | expiring | invalid | rotating | revoked, or null (pending, orphan…). */
export function stateOf(e: Entry | null | undefined, today: string | null = null): string | null {
  const st = (e ?? {}).status;
  if (["revoked", "revoked-on-site", "gone"].includes(st)) return "revoked";
  if (st === "retiring") return "rotating";
  if (st === "invalid" || (st === "active" && e!.validity === "invalid")) return "invalid";
  if (st === "elsewhere") { // imported from another machine's export: what that machine said
    const s = e!.sharedState;
    return STATES.includes(s) ? s : null;
  }
  if (st !== "active") return null;
  const until = dateOf(e!.validUntil);
  if (until) {
    const t = today ?? ymd(utcnow());
    if (dayNumber(until) - dayNumber(t) <= EXPIRING_DAYS) return "expiring";
  }
  return "live";
}

const SOURCE_MAP: Record<string, string> = {
  extension: "site",
  derived: "site",
  cloudflare: "site",
  import: "imported",
  manual: "pasted",
  paste: "pasted",
};

/** How the key first entered Keystand (shared): site | discovered | imported | pasted, or null. */
export function sourceOf(e: Entry | null | undefined): string | null {
  const x = e ?? {};
  if (SOURCES.includes(x.sharedSource)) return x.sharedSource;
  if (x.origin === "discovered" || x.valueKnown === false) return "discovered";
  return typeof x.source === "string" && Object.hasOwn(SOURCE_MAP, x.source) ? SOURCE_MAP[x.source] : null;
}

const VIA_MAP: Record<string, string> = { extension: "site", derived: "site", import: "import", manual: "paste" };

/** How THIS machine got its copy (local only, never written to a vault). */
export function viaOf(e: Entry | null | undefined): string | null {
  const x = e ?? {};
  if (typeof x.via === "string" && VIA_RE.test(x.via)) return x.via;
  const s: string = typeof x.source === "string" ? x.source : "";
  if (s.startsWith("adopted:")) {
    const n = s.slice("adopted:".length);
    return ["keychain", "secret-tool", "wincred"].includes(n)
      ? "keychain"
      : STORE_NAME_RE.test(n)
      ? `vault:${n}`
      : null;
  }
  return Object.hasOwn(VIA_MAP, s) ? VIA_MAP[s] : null;
}

/** 'store:name' for every place the key went (store kinds and names only, never paths or locations). */
export function deliveredOf(pointers: unknown, extra: Array<[string, string | null]> = []): string[] {
  const out: string[] = [];
  const pairs: Array<[unknown, unknown]> = [
    ...((Array.isArray(pointers) ? pointers : []).filter((p) => p && typeof p === "object" && !Array.isArray(p))
      .map((p: any): [unknown, unknown] => [p.store, p.name])),
    ...extra,
  ];
  for (const [store, name] of pairs) {
    const item = name ? `${store}:${name}` : `${store}`;
    if (typeof store === "string" && safeText(item, DELIVERED_RE) && !out.includes(item)) out.push(item);
  }
  return out.slice(0, MAX_DELIVERED);
}

/** One event as the vault shows it: '2026-12-06  laptop  minted from groq …', or null if it isn't valid. */
export function historyLine(ev: unknown): string | null {
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) return null;
  const x = ev as Entry;
  const d = dateOf(x.at), m = x.machine, kind = x.event, det = x.detail;
  if (!d || !(typeof m === "string" && MACHINE_RE.test(m)) || !EVENTS.includes(kind)) return null;
  const line = `${d}  ${m}  ${kind}` + (det && safeText(det, DETAIL_RE) ? ` ${det}` : "");
  return safeText(line, null, 220) ? line : null;
}

export function historyLines(e: Entry | null | undefined, keep = HISTORY_KEEP): string[] {
  const hist = Array.isArray((e ?? {}).history) ? e!.history : [];
  const lines = hist.map(historyLine).filter((x: string | null): x is string => !!x);
  return keep ? lines.slice(-keep) : lines;
}

export function build(
  e: Entry | null | undefined,
  o: { now?: Date; extraDelivered?: Array<[string, string | null]>; minting?: string | null; today?: string } = {},
): Facts {
  const x = e ?? {};
  const f: Facts = {};
  const put = (field: string, value: unknown, ok: (v: any) => boolean) => {
    if (value !== null && value !== undefined && ok(value)) f[field] = value;
  };
  put("keystand_id", x.id, (v) => valid("key_id", v));
  put("keystand_site", x.site, (v) => valid("site", v));
  put("keystand_account", x.account, (v) => valid("account", v) && !keylike(v));
  put("keystand_label", x.label, (v) => valid("label", v) && !keylike(v));
  const sr = x.siteRecord && typeof x.siteRecord === "object" && !Array.isArray(x.siteRecord) ? x.siteRecord : {};
  put("keystand_site_key_id", sr.siteKeyId || x.siteKeyIdHint, (v) => safeText(v, SITE_KEY_ID_RE));
  put("keystand_created", dateOf(x.createdAt), dateOk);
  put("keystand_expires", dateOf(x.validUntil), dateOk);
  put("keystand_state", stateOf(x, o.today ?? null), (v) => STATES.includes(v));
  if (perms.known(x)) {
    try {
      put(
        "keystand_perms",
        perms.encode(...perms.of(x)),
        (v) => perms.decode(v) !== null && cpLen(v) <= MAX_VALUE,
      );
    } catch (err) {
      if (!(err instanceof perms.PermsError)) throw err;
    }
  }
  put("keystand_source", sourceOf(x), (v) => SOURCES.includes(v));
  put("keystand_made_on", x.madeOn, (v) => safeText(v, MACHINE_RE));
  const dl = deliveredOf(x.pointers, o.extraDelivered ?? []);
  if (dl.length) f.keystand_delivered = dl.join(", ");
  put("keystand_minting", o.minting ?? null, mintingOk);
  const h = historyLines(x);
  if (h.length) f.keystand_history = h;
  f.keystand_updated = iso(o.now ?? utcnow());
  return f;
}

/** Two facts dicts say the same thing (the write time aside). */
export function same(a: Facts | null | undefined, b: Facts | null | undefined): boolean {
  const strip = (d: Facts | null | undefined) => {
    const out: Facts = {};
    for (const [k, v] of Object.entries(d ?? {})) if (k !== "keystand_updated") out[k] = v;
    return out;
  };
  return deepEqual(strip(a), strip(b));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as any)[k], (b as any)[k]));
  }
  return false;
}

// ---------------------------------------------------------------- facts read back
export function mintingOk(v: unknown): boolean {
  if (!safeText(v, null, 100)) return false;
  const s = v as string;
  const i = s.indexOf(" ");
  const m = i < 0 ? s : s.slice(0, i), t = i < 0 ? "" : s.slice(i + 1);
  return MACHINE_RE.test(m) && parseTime(t) !== null;
}

const EVENTS_LONGEST = EVENTS.map((k, i) => [k, i] as const).sort((a, b) => b[0].length - a[0].length || a[1] - b[1])
  .map(([k]) => k);

function kindOf(rest: string): string | null {
  return EVENTS_LONGEST.find((k) => rest === k || rest.startsWith(k + " ")) ?? null;
}

/** Validated vault history lines (the last HISTORY_KEEP), or null. */
export function historyIn(v: unknown): string[] | null {
  let lines: unknown = v;
  if (typeof lines === "string") lines = lines.split("\n");
  if (!Array.isArray(lines)) return null;
  const out: string[] = [];
  for (const line of lines.slice(-HISTORY_KEEP)) {
    if (typeof line !== "string") continue;
    const m = line.match(HISTORY_LINE_RE);
    if (!m || !dateOk(m[1]) || !safeText(line, null, 220)) continue;
    const rest = m[3];
    const kind = kindOf(rest);
    if (kind && (rest === kind || DETAIL_RE.test(rest.slice(kind.length + 1)))) out.push(line);
  }
  return out.length ? out : null;
}

export const CHECKS: Record<string, (v: string) => boolean> = {
  keystand_id: (v) => valid("key_id", v),
  keystand_site: (v) => valid("site", v),
  keystand_account: (v) => valid("account", v) && !keylike(v),
  keystand_label: (v) => valid("label", v) && !keylike(v),
  keystand_site_key_id: (v) => safeText(v, SITE_KEY_ID_RE),
  keystand_created: dateOk,
  keystand_expires: dateOk,
  keystand_state: (v) => STATES.includes(v),
  keystand_perms: (v) => cpLen(v) <= MAX_VALUE && perms.decode(v) !== null,
  keystand_source: (v) => SOURCES.includes(v),
  keystand_made_on: (v) => safeText(v, MACHINE_RE),
  keystand_delivered: (v) => cpLen(v) <= MAX_VALUE && v.split(", ").every((x) => safeText(x, DELIVERED_RE)),
  keystand_minting: mintingOk,
  keystand_updated: (v) => parseTime(v) !== null,
};

/** Validated facts from what a store gave back ({field: str}, history as a list or newline-joined text). Unknown
 * fields, wrong types, bad values and anything key-like are dropped. null without a valid id and site. */
export function parse(raw: unknown): Facts | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: Facts = {};
  for (const [k, check] of Object.entries(CHECKS)) {
    const v = r[k];
    if (typeof v === "string" && cpLen(v) > 0 && cpLen(v) <= MAX_VALUE && !keylike(v) && !pathlike(v)) {
      try {
        if (check(v)) out[k] = v;
      } catch { /* a bad value is dropped */ }
    }
  }
  const h = historyIn(r.keystand_history);
  if (h) out.keystand_history = h;
  if (!("keystand_id" in out) || !("keystand_site" in out)) return null;
  return out;
}

/** [machine, started] of a FRESH minting marker another machine wrote, else null. Stale (10+ minutes) and our own
 * markers are ignored; a marker up to a minute in the future (clock skew) counts as fresh. */
export function mintingOf(
  f: Facts | null | undefined,
  me: string | null = null,
  now: Date | null = null,
): [string, Date] | null {
  const v = (f ?? {}).keystand_minting;
  if (typeof v !== "string" || !mintingOk(v)) return null;
  const i = v.indexOf(" ");
  const m = v.slice(0, i), started = parseTime(v.slice(i + 1))!;
  const age = ((now ?? utcnow()).getTime() - started.getTime()) / 1000;
  if (m === me || age >= MINTING_FRESH || age < -60) return null;
  return [m, started];
}

export function mintingValue(me: string, now: Date | null = null): string {
  return `${me} ${iso(now ?? utcnow())}`;
}

// ---------------------------------------------------------------- history (ledger side)
/** Append one event to e.history (the ledger keeps all). The detail is dropped unless it is plain text. */
export function event(
  e: Entry,
  machine: unknown,
  kind: string,
  detail: string | null = null,
  at: string | null = null,
) {
  if (!EVENTS.includes(kind)) throw new Error(`unknown event '${kind}'`);
  const ev: Entry = {
    at: at || iso(utcnow()),
    machine: typeof machine === "string" && MACHINE_RE.test(machine) ? machine : "machine",
    event: kind,
  };
  if (detail && safeText(detail, DETAIL_RE)) ev.detail = detail;
  if (!Array.isArray(e.history)) e.history = [];
  e.history.push(ev);
  return ev;
}

/** Ledger events from vault history lines (adopt/import keep what other machines did). */
export function eventsFromLines(lines: unknown): Entry[] {
  const out: Entry[] = [];
  for (const line of Array.isArray(lines) ? lines : []) {
    const m = typeof line === "string" ? line.match(HISTORY_LINE_RE) : null;
    if (!m) continue;
    const rest = m[3];
    const kind = kindOf(rest);
    if (!kind) continue;
    const ev: Entry = { at: m[1], machine: m[2], event: kind };
    const det = rest.slice(kind.length + 1);
    if (det && safeText(det, DETAIL_RE)) ev.detail = det;
    out.push(ev);
  }
  return out;
}

/** Join safe parts into an event detail; parts that aren't plain text are skipped. */
export function detail(...parts: unknown[]): string {
  const out = parts.filter((p): p is string => typeof p === "string" && !!p && safeText(p, DETAIL_RE)).join(" ");
  return [...out].slice(0, 160).join("");
}

// ---------------------------------------------------------------- the row gate (facts never authorise a revoke)
/** A row this machine got from a vault (or an export) has no verified row identity of its own: rotate/revoke need a
 * human's `match --pick` first. Facts (even keystand_site_key_id) never count. */
export function needsRowConfirm(e: Entry | null | undefined): boolean {
  const via = viaOf(e) || "";
  if (!(via.startsWith("vault:") || (e ?? {}).status === "elsewhere")) return false;
  const srRaw = (e ?? {}).siteRecord;
  const sr = srRaw && typeof srRaw === "object" && !Array.isArray(srRaw) ? srRaw : {};
  return !(String(sr.matchedBy || "").includes("human-pick") && ["certain", "strong"].includes(sr.confidence) &&
    !!sr.rowBy);
}

// ---------------------------------------------------------------- facts -> ledger row (adopt / import)
export const STATUS_OF_STATE: Record<string, string> = {
  live: "active",
  expiring: "active",
  invalid: "invalid",
  revoked: "revoked",
};

/** A ledger row from validated facts, with NO row identity (no siteRecord) and no value fields; the caller adds
 * sha256/hint after reading and verifying the value. `rotating` keys are left to the machine rotating them. */
export function rowFromFacts(f: Facts, o: { via: string | null; machine?: string; at?: string | null }): Entry {
  const st = f.keystand_state;
  const at = o.at ?? null;
  const e: Entry = {
    id: f.keystand_id,
    site: f.keystand_site,
    status: typeof st === "string" && Object.hasOwn(STATUS_OF_STATE, st) ? STATUS_OF_STATE[st] : "active",
    label: f.keystand_label ?? null,
    account: f.keystand_account ?? null,
    profile: null,
    createdAt: f.keystand_created ? f.keystand_created + "T00:00:00+00:00" : (at || iso(utcnow())),
    v: 2,
    pointers: [],
    pending: [],
    via: o.via,
  };
  if (f.keystand_expires) e.validUntil = f.keystand_expires;
  if (f.keystand_source) e.sharedSource = f.keystand_source;
  if (f.keystand_made_on) e.madeOn = f.keystand_made_on;
  if (f.keystand_site_key_id) e.siteKeyIdHint = f.keystand_site_key_id; // pre-selects a row; never a row identity
  if (f.keystand_perms) {
    const d = perms.decode(f.keystand_perms);
    if (d) perms.setOn(e, d[0], d[1], "import", at || iso(utcnow()));
  }
  e.history = eventsFromLines(f.keystand_history);
  return e;
}

// ---------------------------------------------------------------- list text
const SOURCE_TEXT: Record<string, string> = {
  site: "from the site",
  discovered: "found on the site",
  imported: "imported",
  pasted: "pasted",
};
const VIA_TEXT: Record<string, string> = {
  site: "this copy from the site",
  env: "this copy found in .env",
  keychain: "this copy found in the keychain",
  import: "this copy imported",
  paste: "this copy pasted",
};

/** 'made on laptop from the site · this copy from 1Password' (empty when nothing is known). */
export function originText(
  madeOn: string | null | undefined,
  source: string | null | undefined,
  via: string | null = null,
  titles: Record<string, string> = {},
): string {
  const parts: string[] = [];
  if (madeOn || source) {
    parts.push(
      [madeOn ? `made on ${madeOn}` : "made", source ? SOURCE_TEXT[source] : null].filter((x) => x).join(" "),
    );
  }
  if (via) {
    if (via.startsWith("vault:")) {
      const n = via.slice("vault:".length);
      parts.push(`this copy from ${titles[n] ?? n}`);
    } else parts.push(VIA_TEXT[via] ?? `this copy via ${via}`);
  }
  return parts.filter((p) => p && p !== "made").join(" · ");
}

// ---------------------------------------------------------------- store representations
/** Written at create by every marked store already. */
export const OWN_FIELDS = ["keystand_id", "keystand_site", "keystand_perms"];

export function isFactField(name: unknown): boolean {
  return typeof name === "string" && (FIELDS as readonly string[]).includes(name);
}

/** {field: text} for stores with string fields: history newline-joined, oldest lines dropped to fit maxLen; a value
 * that doesn't fit is left out. */
export function flat(
  f: Facts | null | undefined,
  o: { maxLen?: number; history?: boolean; only?: string[] | null; skip?: string[] } = {},
): Record<string, string> {
  const maxLen = o.maxLen ?? MAX_VALUE, history = o.history ?? true, skip = o.skip ?? [];
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f ?? {})) {
    if (!isFactField(k) || skip.includes(k) || (o.only && o.only.length && !o.only.includes(k))) continue;
    if (k === "keystand_history") {
      if (!history || !Array.isArray(v)) continue;
      const lines = [...v];
      while (lines.length && byteLen(lines.join("\n")) > maxLen) lines.shift();
      if (lines.length) out[k] = lines.join("\n");
    } else if (typeof v === "string" && byteLen(v) <= maxLen) out[k] = v;
  }
  return out;
}
