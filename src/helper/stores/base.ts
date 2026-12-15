// Store building blocks (kgstores/base.py): the Secret wrapper, errors, capabilities, KeyCtx/Query, pointers,
// item names and the Store base class every adapter extends.
//
// Rules every adapter follows (tests/deno/stores_test.ts enforces them, as tests/test_store_core.py does):
// - the secret only ever travels as `Secret`; `.reveal()` is called right where it is handed to a child's stdin, a
//   0600 temp file or an HTTP body, never into argv or env;
// - every identifier is validated (src/core/idents.ts) before it reaches a command;
// - methods never print; they throw StoreError with a message that is already safe to show;
// - a pointer is a small object with no secret and no file path.
//
// The one difference from Python: every method that may run a CLI or call a REST API is async.
import { isAbsolute } from "../../core/path.ts";
import { InvalidIdent, valid, validate } from "../../core/idents.ts";
import * as permsMod from "../../core/perms.ts";
import type { Result, RunFn } from "./runner.ts";

export { InvalidIdent, valid, validate };

// Names written INTO the stores: new items carry the Keystand spelling only (2026-12-06 rename). Items written
// before it carry the KeyGal spelling (kept through the Keyrack era) or, in principle, Keyrack's; every reader
// (find/list/read/meta/delete) accepts all three, newest first. An item is ours if it carries ANY marker plus the
// matching id.
export const STORED_NAME = "keystand";
export const MARKER = "keystand";
export const FIELD_ID = "keystand_id";
export const FIELD_SITE = "keystand_site";
export const FIELD_PERMS = "keystand_perms";
export const DEFAULT_FOLDER = "Keystand";
/** Pre-rename spellings, read only (never written): Keyrack, then KeyGal. */
export const OLD_STORED_NAMES = ["keyrack", "keygal"] as const;
export const OLD_DEFAULT_FOLDERS = ["Keyrack", "KeyGal"] as const;
/** Every spelling a reader accepts, newest first. */
export const STORED_NAMES: readonly string[] = [STORED_NAME, ...OLD_STORED_NAMES];
export const MARKERS: readonly string[] = STORED_NAMES;
export const DEFAULT_FOLDERS: readonly string[] = [DEFAULT_FOLDER, ...OLD_DEFAULT_FOLDERS];
export type FieldKind = "id" | "site" | "perms";
/** keystand_<kind>, keyrack_<kind>, keygal_<kind>: the names a reader tries, in order. */
export function fieldNames(kind: FieldKind): string[] {
  return STORED_NAMES.map((n) => `${n}_${kind}`);
}
/** `v` is one of our markers (any spelling). */
export function isMarker(v: unknown): boolean {
  return typeof v === "string" && MARKERS.includes(v);
}
/** The first present value of keystand_<kind>, keyrack_<kind>, keygal_<kind> through `get`, else null. */
export function fieldOf(get: (name: string) => unknown, kind: FieldKind): any {
  for (const n of fieldNames(kind)) {
    const v = get(n);
    if (v !== undefined && v !== null) return v;
  }
  return null;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

async function sha256Hex(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b as unknown as ArrayBuffer));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Python bytes.strip() (ASCII whitespace) then strip quotes. */
function stripForHash(b: Uint8Array): Uint8Array {
  const ws = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);
  let s = 0, e = b.length;
  while (s < e && ws.has(b[s])) s++;
  while (e > s && ws.has(b[e - 1])) e--;
  while (s < e && (b[s] === 0x27 || b[s] === 0x22)) s++;
  while (e > s && (b[e - 1] === 0x27 || b[e - 1] === 0x22)) e--;
  return b.subarray(s, e);
}

const SECRET = Symbol("secret");

/** A key value that can't leak by accident: toString/JSON/inspect are redacted. */
export class Secret {
  private readonly [SECRET]!: Uint8Array;
  constructor(value: string | Uint8Array | Secret) {
    let b: Uint8Array;
    if (value instanceof Secret) b = value[SECRET];
    else if (typeof value === "string") b = enc.encode(value);
    else if (value instanceof Uint8Array) b = new Uint8Array(value);
    else throw new TypeError("Secret needs bytes or str");
    Object.defineProperty(this, SECRET, { value: b, enumerable: false, writable: false });
    Object.freeze(this);
  }
  reveal(): Uint8Array {
    return this[SECRET];
  }
  revealStr(): string {
    return dec.decode(this[SECRET]);
  }
  /** sha256 of the stripped value (quotes and whitespace), as Python Secret.sha256. */
  sha256(): Promise<string> {
    return sha256Hex(stripForHash(this[SECRET]));
  }
  get length(): number {
    return this[SECRET].length;
  }
  get truthy(): boolean {
    return this[SECRET].length > 0;
  }
  equals(o: unknown): boolean {
    if (!(o instanceof Secret)) return false;
    const a = this[SECRET], b = o[SECRET];
    if (a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
  }
  toString() {
    return "Secret(<redacted>)";
  }
  toJSON(): never {
    throw new TypeError("Secret is not serialisable");
  }
  [Symbol.for("Deno.customInspect")]() {
    return "Secret(<redacted>)";
  }
}

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");

export const KINDS = [
  "unavailable",
  "not_ready",
  "locked",
  "denied",
  "not_found",
  "conflict",
  "timeout",
  "invalid",
  "unsupported",
  "refused",
  "unreachable",
  "error",
] as const;
export type Kind = typeof KINDS[number];

/** A store failed. `message` is already safe to print (redacted, no secret, no path). */
export class StoreError extends Error {
  kind: Kind;
  fix: string | null;
  constructor(msg: string, o: { kind?: string; fix?: string | null } = {}) {
    super(msg);
    this.kind = (KINDS as readonly string[]).includes(o.kind ?? "") ? o.kind as Kind : "error";
    this.fix = o.fix ?? null;
  }
}

export class NotSupported extends StoreError {
  constructor(msg = "not supported by this store") {
    super(msg, { kind: "unsupported" });
  }
}

export class StoreStatus {
  constructor(
    public installed: boolean,
    public ready: boolean,
    public detail = "",
    public fix: string | null = null,
    /** one of STATUS_REASONS when not ready; derived from installed/detail when left out (statusReason) */
    public reason: StatusReason | null = null,
  ) {}
  asDict() {
    return { installed: this.installed, ready: this.ready, detail: this.detail, fix: this.fix };
  }
}

/** Why a store isn't ready, as a fixed code (a needs_human result's `reason`; never free text from a store). */
export const STATUS_REASONS = [
  "not_installed",
  "signed_out",
  "locked",
  "not_configured",
  "denied",
  "timeout",
  "unreachable",
  "no_safety_net",
  "not_ready",
] as const;
export type StatusReason = typeof STATUS_REASONS[number];

/** The fixed code for a StoreError kind met while asking a store whether it is ready. */
export function reasonOfKind(kind: string): StatusReason {
  const m: Record<string, StatusReason> = {
    unavailable: "not_installed",
    not_ready: "signed_out",
    locked: "locked",
    denied: "denied",
    invalid: "not_configured",
    not_found: "not_configured",
    timeout: "timeout",
    unreachable: "unreachable",
  };
  return m[kind] ?? "not_ready";
}

/** The fixed code for a status that isn't ready: its own `reason`, else read from installed and the detail line. */
export function statusReason(st: StoreStatus): StatusReason {
  if (st.reason && (STATUS_REASONS as readonly string[]).includes(st.reason)) return st.reason;
  if (!st.installed) return "not_installed";
  const d = st.detail.toLowerCase();
  if (d.includes("locked")) return "locked";
  if (/didn't answer|timed out|timeout/.test(d)) return "timeout"; // before the sign-in words a fix line may carry
  if (/not (signed|logged) in|no token|signed out|session expired|no accounts|log ?in|sign ?in/.test(d)) {
    return "signed_out";
  }
  if (/denied|forbidden|permission|unauthori[sz]ed|403/.test(d)) return "denied";
  if (/no (project|config|vault|folder|such|region|app|site)|not set|set stores\.|isn't set|missing/.test(d)) {
    return "not_configured";
  }
  if (/unreachable|couldn't reach|connection|network/.test(d)) return "unreachable";
  return "not_ready";
}

export interface CapsInit {
  read?: boolean;
  find?: boolean;
  delete?: boolean;
  write_only?: boolean;
  scoped_to_project?: boolean;
  recovery?: boolean;
  detect_only?: boolean;
}

export class Caps {
  read: boolean;
  find: boolean;
  delete: boolean;
  write_only: boolean;
  scoped_to_project: boolean;
  recovery: boolean;
  detect_only: boolean;
  constructor(c: CapsInit = {}) {
    let { read = true, find = true, delete: del = true } = c;
    const { write_only = false, detect_only = false } = c;
    if (write_only || detect_only) read = find = false;
    if (detect_only) del = false;
    this.read = read;
    this.find = find;
    this.delete = del;
    this.write_only = write_only;
    this.scoped_to_project = c.scoped_to_project ?? false;
    this.recovery = c.recovery ?? false;
    this.detect_only = detect_only;
  }
  asDict() {
    return { ...this };
  }
}

export interface KeyCtxInit {
  key_id: string;
  site: string;
  var: string;
  sha256: string;
  label?: string | null;
  account?: string | null;
  project_id?: string | null;
  project_root?: string | null;
  env_file?: string | null;
  meta?: string | null;
  facts?: Record<string, any> | null;
  owners?: Owner[] | null;
}

/** A ledger key's copy at a name-addressed place (Doppler, Infisical, .env): the pointer's loc and scope, and the
 * key's id and sha256. A write may replace the value there only when it is one of these (Flow fills them from the
 * ledger); anything else at that name is someone else's and is left alone. */
export interface Owner {
  key_id: string;
  sha256: string;
  loc: string;
  scope: Record<string, any>;
  /** Keystand's own copy of this ledger key (from a readable store, as revoke reads it), for a store that can only
   * compare a value it is given (authsome); null when no copy is left. Never shown or returned to the caller. */
  read?: () => Promise<Secret | null>;
}

/** Everything a store may use to name an item. Never holds the secret. project_root/env_file are live only. */
export class KeyCtx {
  key_id: string;
  site: string;
  var: string;
  sha256: string;
  label: string | null;
  account: string | null;
  project_id: string | null;
  project_root: string | null;
  env_file: string | null;
  meta: string | null;
  /** key facts (src/core/facts.ts) for stores that write them in the same create (factsOnCreate); never secret */
  facts: Record<string, any> | null;
  /** the ledger's copies that may be replaced at a name-addressed place (see Owner) */
  owners: Owner[];
  constructor(o: KeyCtxInit) {
    this.key_id = validate("key_id", o.key_id)!;
    this.site = validate("site", o.site)!;
    this.var = validate("var", o.var)!;
    this.sha256 = o.sha256;
    this.label = valid("label", o.label ?? "") ? o.label! : null;
    this.account = valid("account", o.account ?? "") ? o.account! : null;
    this.project_id = validate("project_id", o.project_id ?? null, true);
    this.project_root = o.project_root ?? null;
    this.env_file = o.env_file ?? null;
    this.meta = o.meta != null && permsMod.decode(o.meta) !== null ? o.meta : null;
    this.facts = o.facts && typeof o.facts === "object" && !Array.isArray(o.facts) ? { ...o.facts } : null;
    this.owners = Array.isArray(o.owners) ? [...o.owners] : [];
  }
}

export class Query {
  site: string;
  account: string | null;
  constructor(site: string, account: string | null = null) {
    this.site = validate("site", site)!;
    this.account = valid("account", account ?? "") ? account : null;
  }
}

export type Pointer = Record<string, any> & { store: string; loc: string; scope: Record<string, any>; at: string };

export function pointer(
  store: string,
  loc: string,
  scope: Record<string, any> | null = null,
  extra: Record<string, any> = {},
): Pointer {
  const p: Pointer = { store, loc, scope: { ...(scope ?? {}) }, at: now() };
  for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined) p[k] = v;
  return p;
}

export function itemName(site: string, keyId: string, sep = "/"): string {
  return validate("item", `${STORED_NAME}${sep}${validate("site", site)}${sep}${validate("key_id", keyId)}`)!;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** [site, key_id] from `<name><sep><site><sep><id>` for any spelling of <name> (keystand, keyrack, keygal). */
export function parseItemName(name: string | null | undefined, sep = "/"): [string, string] | null {
  const m = (name ?? "").match(
    new RegExp(
      `^(?:${STORED_NAMES.join("|")})${reEsc(sep)}([a-z0-9][a-z0-9_-]{0,63})${reEsc(sep)}([0-9a-f]{12})$`,
    ),
  );
  return m ? [m[1], m[2]] : null;
}

export interface HeldRow {
  name: string;
  updated?: string | null;
  digest?: string | null;
  [k: string]: any;
}

/** The resolved recipe for a site (domain-ceiling capped, as src/core/resolve.ts resolveRecipe returns it), or null.
 * Flow hands it to stores that address a site's API host (OneCLI); never anything secret. */
export type RecipeFn = (site: string) => Promise<Record<string, any> | null>;

export interface StoreInit {
  env?: Record<string, string>;
  runner?: RunFn;
  home?: string | null;
  fetchFn?: typeof fetch;
  recipeFor?: RecipeFn | null;
}

export type OptionSpec = [string, string[]]; // [validator kind | "bool" | "int", where ⊆ global|project|inline]

/** Base adapter. Subclasses set the static fields and implement what their caps allow. */
export class Store {
  static storeName = "base";
  static title = "base";
  static caps = new Caps();
  static binary: string | null = null;
  static authEnv: string[] = [];
  static verifiedDocs = false;
  static experimental = false;
  static docs = "";
  static timeout = 20.0; // seconds
  static options: Record<string, OptionSpec> = {};
  static installHint: string | null = null;
  static loginHint: string | null = null;
  static consumes: string | null = null;
  static detectRules: Record<string, any>[] = [];
  static listBy: "value" | "digest" | "date" | "name" | null = null;
  static digestVerified = false;
  static after: "none" | "restart" | "redeploy" | "reload" = "none";
  static afterNote = "";
  /** A plain-language caution shown wherever stores are listed (`keystand stores`, `init`); "" for none. */
  static warning = "";

  opts: Record<string, any>;
  env: Record<string, string>;
  run: RunFn;
  home: string | null;
  fetchFn: typeof fetch;
  recipeFor: RecipeFn | null;
  /** Per-call timeout in seconds; starts as the class's, and an instance may lower it (Python `s.timeout = 1`). */
  timeout: number;

  constructor(opts: Record<string, any> | null = null, init: StoreInit = {}) {
    this.timeout = (this.constructor as typeof Store).timeout;
    this.opts = { ...(opts ?? {}) };
    this.env = { ...(init.env ?? {}) };
    this.run = init.runner ?? defaultRunner;
    this.home = init.home ?? null;
    this.fetchFn = init.fetchFn ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.recipeFor = init.recipeFor ?? null;
  }

  get cls(): typeof Store {
    return this.constructor as typeof Store;
  }
  get name(): string {
    return this.cls.storeName;
  }
  get title(): string {
    return this.cls.title;
  }
  get caps(): Caps {
    return this.cls.caps;
  }
  get binary(): string | null {
    return this.cls.binary;
  }

  opt(key: string, dflt: any = null): any {
    const v = key in this.opts ? this.opts[key] : dflt;
    if (v === null || v === undefined) return null;
    const kind = (this.cls.options[key] ?? ["name"])[0];
    if (kind === "bool") return !!v;
    if (kind === "int") {
      const n = typeof v === "number" ? v : parseInt(String(v), 10);
      if (!Number.isFinite(n)) throw new InvalidIdent(`invalid int`);
      return Math.trunc(n);
    }
    return validate(kind, v);
  }

  childEnv(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env)) {
      if (this.cls.authEnv.includes(k) && typeof v === "string") out[k] = v;
    }
    return out;
  }

  /** The CLI finds the project's link (.vercel, .netlify, railway link) in its working folder: run it in the project
   * root (opts._root, set by Flow.openStore from the project the caller runs in). */
  static runsInProject = false;

  /** Run this store's binary (or `exe`, an absolute path the adapter resolved itself, e.g. latchkey's node);
   * throws StoreError(kind) on failure. A secret is never allowed on the command line or in the env. */
  async cli(
    args: string[],
    o: {
      stdin?: Uint8Array | Secret | null;
      secrets?: Secret[];
      timeout?: number;
      cwd?: string | null;
      ok?: number[];
      exe?: string;
    } = {},
  ): Promise<Result> {
    if (o.exe !== undefined && !isAbsolute(o.exe)) {
      throw new StoreError(`${this.name}: the program must be an absolute path`, { kind: "error" });
    }
    const timeout = o.timeout || this.timeout; // Python: `timeout or self.timeout`
    const r = await this.run([o.exe ?? this.binary!, ...args], {
      stdin: o.stdin ?? null,
      env: this.childEnv(),
      secrets: o.secrets ?? [],
      timeout,
      cwd: o.cwd ?? (this.cls.runsInProject ? this.opts._root ?? null : null),
      binary: o.exe ? null : this.opts._bin ?? null,
    });
    if (r.timedOut) throw new StoreError(`${this.name}: timed out after ${fmtG(timeout)}s`, { kind: "timeout" });
    if (!(o.ok ?? [0]).includes(r.rc)) {
      const kind = this.errorKind(r);
      throw new StoreError(`${this.name}: ${kind.replaceAll("_", " ")} (${this.reason(r, o.secrets ?? [])})`, {
        kind,
        fix: this.fixFor(kind),
      });
    }
    return r;
  }

  /** The one redacted line shown for a failed call; adapters whose CLI prints a multi-line error override it. */
  reason(r: Result, secrets: Secret[] = []): string {
    return r.safeErr(secrets);
  }

  errorKind(r: Result): Kind {
    const e = (r.errText() + r.text()).toLowerCase();
    if (r.rc === 127 || e.includes("command not found")) return "unavailable";
    if (
      e.includes("not found") || e.includes("no such") || e.includes("doesn't exist") || e.includes("does not exist") ||
      e.includes("isn't in")
    ) return "not_found";
    if (e.includes("locked")) return "locked";
    if (
      ["not signed in", "not logged in", "unauthenticated", "log in", "login", "sign in", "signin"].some((w) =>
        e.includes(w)
      )
    ) return "not_ready";
    if (["denied", "forbidden", "permission", "unauthorized", "403"].some((w) => e.includes(w))) return "denied";
    return "error";
  }

  fixFor(kind: string): string | null {
    if (kind === "locked" || kind === "not_ready") return this.cls.loginHint;
    if (kind === "unavailable") return this.cls.installHint;
    return null;
  }

  /** The folder's own link to this store, as its CLI records it (`doppler setup`): the options it names, or null when
   * the folder has none or the store has no such thing. Flow.plan uses it over the global config's options. */
  folderScope(_root: string): Promise<Record<string, string> | null> {
    return Promise.resolve(null);
  }

  /** When folderScope found no link: a note for the result saying which options were used instead (null: nothing to
   * say). `pinned` are the options .keystand.json or --to chose. */
  unlinkedNote(_pinned: Set<string>): string | null {
    return null;
  }

  async which(): Promise<string | null> {
    return this.binary ? await resolverRef.fn(this.binary, this.opts._bin ?? null) : null;
  }

  notInstalled(): StoreStatus {
    return new StoreStatus(false, false, `${this.binary} not found`, this.cls.installHint);
  }

  // ---- interface ----
  status(): Promise<StoreStatus> {
    throw new Error("not implemented");
  }
  store(_ctx: KeyCtx, _secret: Secret): Promise<Pointer> {
    throw new Error("not implemented");
  }
  find(_q: Query): Promise<Pointer[]> {
    return Promise.reject(new NotSupported());
  }
  read(_ptr: Pointer, _ctx?: KeyCtx | null): Promise<Secret> {
    return Promise.reject(new NotSupported());
  }
  /** "deleted" | "absent" (nothing there) | "left_alone" (the name now holds another value, or an item without our
   * marker and id: not ours to delete; the ledger forgets the pointer and nothing is deleted). Latchkey returns a
   * sentence instead: it can't prove the item is Keystand's. Only deletes an item that carries the Keystand marker and
   * ctx.key_id (or, where a store has no marker, whose value still hashes to ctx.sha256). */
  delete(_ptr: Pointer, _ctx: KeyCtx | null, _value?: Secret | null): Promise<string> {
    return Promise.reject(new NotSupported());
  }
  /** delete() can tell an item is this key's only by comparing the value (authsome: no read-back, no marker): Flow
   * reads the key from the ledger's own readable copies (the recovery store is deleted last) and passes it as
   * `value`, or null when none is left. The value only goes into the store's own comparison, never out. */
  static deleteNeedsValue = false;
  /** After a delete: what the human should know (AWS: the recovery window). Shown in revoke's output. */
  deletedNote(): string | null {
    return null;
  }
  meta(_ptr: Pointer): Promise<string | null> {
    return Promise.resolve(null);
  }
  describe(ptr: Pointer): string {
    return `${this.title}: ${ptr.loc}`;
  }

  // ---- key facts (src/core/facts.ts, docs/multi-machine.md) ----
  /** store() writes ctx.facts in the same write as the value */
  static factsOnCreate = false;
  /** items are named keystand/<site>/<id>, so a per-site minting-marker item can exist */
  static markerItem = false;
  /** clear the marker's field instead of deleting the item (a deleted name isn't reusable soon) */
  static markerKeep = false;
  static carriesFacts(): boolean {
    return this.prototype.writeFacts !== Store.prototype.writeFacts;
  }
  static canFindAll(): boolean {
    return this.prototype.findAll !== Store.prototype.findAll;
  }
  /** Rewrite the key facts on this item. Only an item that carries the Keystand marker and ctx.key_id (and, where the
   * store can tell, still holds the value with ctx.sha256) is rewritten; otherwise StoreError(kind "refused"). */
  writeFacts(_ptr: Pointer, _ctx: KeyCtx, _facts: Record<string, any>): Promise<void> {
    return Promise.reject(new NotSupported("this store can't carry key facts"));
  }
  /** The raw facts on this item ({field: text}), or null. Validate with facts.parse before use. */
  readFacts(_ptr: Pointer): Promise<Record<string, any> | null> {
    return Promise.resolve(null);
  }
  /** Pointers (with key_id and site) to every Keystand item this store holds, for `list` and `adopt --from`. */
  findAll(): Promise<Pointer[]> {
    return Promise.reject(new NotSupported("can't list every Keystand item in this store"));
  }

  checkPointer(ptr: unknown): Pointer {
    const p = ptr as Pointer;
    if (!p || typeof p !== "object" || Array.isArray(p) || p.store !== this.name || !valid("opaque", p.loc ?? "")) {
      throw new StoreError(`${this.name}: malformed pointer`, { kind: "invalid" });
    }
    const sc = p.scope ?? {};
    if (!sc || typeof sc !== "object" || Array.isArray(sc)) {
      throw new StoreError(`${this.name}: malformed pointer`, { kind: "invalid" });
    }
    return p;
  }
  static async matches(secret: Secret | null, sha256: string): Promise<boolean> {
    return secret !== null && (await secret.sha256()) === sha256;
  }

  /** Name-addressed stores (the secret is named after the env var, as in Doppler, Infisical and .env): before a mint,
   * null when `varName` is free here or holds one of the ledger's own copies (`owners`, already narrowed to this
   * store), else where it is taken, for the human ("Doppler web/dev OPENAI_API_KEY"). Names first; a value is read
   * (into a Secret, never shown) only to compare it with an owner's sha256, the same test delete uses. Stores that
   * name items themselves never collide and keep this default. */
  nameTaken(
    _varName: string,
    _owners: Owner[],
    _envFile: string | null = null,
    _site: string | null = null,
  ): Promise<string | null> {
    return Promise.resolve(null);
  }

  /** Before a mint, for one site and env var: null when this store can take that key, else why not (shown to the
   * human; a needs_human with reason not_configured). OneCLI needs the site's API host, authsome a provider that reads
   * `varName`. status() is the store-wide check; this is the per-key one. */
  readyFor(_site: string, _varName: string): Promise<string | null> {
    return Promise.resolve(null);
  }

  /** The value now at a name may be replaced: it is the key being written, or one of the ledger's copies there. */
  static async replaceable(cur: Secret, ctx: KeyCtx, owners: Owner[] = ctx.owners): Promise<boolean> {
    const h = await cur.sha256();
    return h === ctx.sha256 || owners.some((o) => o.sha256 === h);
  }

  listHeld(): Promise<HeldRow[]> {
    return Promise.reject(new NotSupported("can't list what this store holds"));
  }
  heldSecret(_row: HeldRow): Promise<Secret> {
    return Promise.reject(new NotSupported());
  }
  digest(_secret: Secret): Promise<string> {
    return Promise.reject(new NotSupported());
  }
  targetLabel(): string {
    return Object.keys(this.opts).sort().filter((k) => !k.startsWith("_") && this.opts[k]).map((k) =>
      `${k}=${pyStr(this.opts[k])}`
    ).join(", ");
  }
  afterCommand(_ptr?: Pointer | null): string | null {
    return null;
  }
  /** Whether a subclass implements redeploy(). */
  get canRedeploy(): boolean {
    return (this.constructor as any).prototype.redeploy !== Store.prototype.redeploy;
  }
  afterUpdate(ptr: Pointer | null = null): Record<string, any> {
    return {
      kind: this.cls.after,
      command: this.afterCommand(ptr),
      note: this.cls.afterNote || null,
      can_redeploy: this.canRedeploy,
    };
  }
  redeploy(_ptr?: Pointer | null): Promise<unknown> {
    return Promise.reject(new NotSupported("Keystand doesn't redeploy this store; run the printed command"));
  }
}

/** Python str() of option values (True/False for booleans). */
function pyStr(v: unknown): string {
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

/** Python's `%g`-ish for timeouts (20.0 -> "20", 2.5 -> "2.5"). */
export function fmtG(n: number): string {
  return Number.isInteger(n) ? String(n) : String(+n.toPrecision(6));
}

// runner.ts registers itself here (base.ts and runner.ts don't import each other's values at load time)
let defaultRunner: RunFn = () => Promise.reject(new Error("runner not loaded: import stores/runner.ts"));
export const resolverRef: { fn: (name: string, pinned: string | null) => Promise<string | null> } = {
  fn: () => Promise.resolve(null),
};
export function setDefaultRunner(r: RunFn) {
  defaultRunner = r;
}
