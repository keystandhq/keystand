// get / revoke / sync orchestration over the stores (kgstores/flow.py). No HTTP, no browser: the mint step is a
// callable the helper supplies, so tests drive every branch with fakes.
//
// get:    ledger pointers (read, verify sha, recipe check) -> read-capable stores' find (Keystand-tagged items for
//         the site; verify, check, adopt) -> mint. Before minting: every target store must be ready (and, when none
//         of them can read a key back, the Keychain safety net), else stop with a human action. A `pending` ledger
//         row is written before the mint. After it: the ledger, then every chosen store independently (the Keychain
//         first, unless "keychain": false); failures land in entry.pending (exit 3) and `keystand sync` retries them.
//         Safety net: when no chosen store that can read the key back got it, it goes to the Keychain temporarily
//         (pointer `temp`), deleted by sync once the key is where the user wanted it. The mint is never retried.
// revoke: (site revoke happens first, in the helper) -> delete every pointer, recovery store last, only items that
//         carry the Keystand marker and this ledger id; failures -> pending for sync.
// facts:  (docs/multi-machine.md, src/core/facts.ts) every store that can carry key facts gets them on mint, adopt,
//         delivery, rotate, revoke, rename and state change; a failed facts write -> pending ("op": "facts") for sync.
//         Before a mint, a `keystand_minting` marker goes on a per-site marker item in each target vault; another
//         machine's fresh marker stops this machine's mint (needs_human).
//
// Phase 4 additions (docs/key-lifecycle-ux.md §1): every entry this flow creates carries `origin`, `owner`,
// `ownerEvidence`, `management` and `valueKnown`. The Python build ignores fields it doesn't know.
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { dirname, join, resolve as resolvePath } from "../core/path.ts";
import * as config from "../core/config.ts";
import * as labels from "../core/labels.ts";
import * as permsMod from "../core/perms.ts";
import * as facts from "../core/facts.ts";
import { InvalidIdent, valid, validate } from "../core/idents.ts";
import { type Human, human, result } from "../core/result.ts";
import {
  KeyCtx,
  now,
  type Owner,
  type Pointer,
  Query,
  reasonOfKind,
  type RecipeFn,
  Secret,
  type StatusReason,
  statusReason,
  Store,
  StoreError,
} from "./stores/base.ts";
import { STORES } from "./stores/registry.ts";
import { tryFingerprint } from "./fingerprint.ts";
import { readWith, splitBackup } from "./readwith.ts";

/** The recovery store in the user's words: macOS Keychain, the Windows Credential Manager, the Linux Secret Service. */
const recoveryWord = (name?: string | null) =>
  name === "wincred" ? "Windows Credential Manager" : name === "secret-tool" ? "Secret Service" : "Keychain";

/** What to do about a store that timed out: it is there, it just didn't answer in time. Never a sign-in or unlock
 * hint (the store's own `fix` is for a store that is signed out or locked, which a timeout doesn't show). */
export function timeoutFix(title: string, detail: string): string {
  const s = /(\d+(?:\.\d+)?)\s*s\b/.exec(detail)?.[1];
  return `${title} didn't answer${s ? ` within ${s} s` : " in time"}; nothing was made, so try again ` +
    "(if it keeps happening: keystand doctor)";
}

export type Entry = Record<string, any>;
export { human, result };

export class MintFailed extends Error {
  rowId: string | null = null;
  /** what the run did about the account before it failed ([kind, detail] from core/signin.ts history: "account",
   * "terms accepted", "consent accepted"): written on the pending row it leaves, so a proven sign-up is not lost.
   * Fixed words and a terms page's origin + path only; never a key, a path or page text. */
  history: [string, string][] = [];
  constructor(public code: number, public body: any, public maybeMinted = false) {
    super(body && typeof body === "object" ? String(body.error ?? "") : String(body));
  }
}

export const HINT_HEAD = 8, HINT_TAIL = 4;

/** Enough to tell keys apart; not enough to use: at most the first 8 and the last 4 characters, whatever the prefix
 * (a long prefix such as sk_live_ leaves no random characters at the front). Short keys: length only. `prefix` is
 * kept for callers (key_hint in keystand-py); it no longer widens the hint. */
export function keyHint(key: string, _prefix: string | null = ""): string {
  const cp = [...key];
  if (cp.length < 20) return `(${cp.length} chars)`;
  return `${cp.slice(0, HINT_HEAD).join("")}…${cp.slice(-HINT_TAIL).join("")}`;
}

/** An old ledger hint cut to the same shape (8 leading + 4 trailing characters); anything else unchanged. */
export function clampHint<T>(hint: T): T | string {
  if (typeof hint !== "string" || !hint.includes("…")) return hint;
  const i = hint.indexOf("…");
  const head = [...hint.slice(0, i)], tail = [...hint.slice(i + 1)];
  return `${head.slice(0, HINT_HEAD).join("")}…${tail.slice(-HINT_TAIL).join("")}`;
}

/** The git toplevel above `start`, or `start` itself (config.project_root). */
export const PROJECT_FILES = [".keystand.json", ".keyrack.json", ".keygal.json"];

/** kgstores.config.project_root: the nearest folder up to the git toplevel that holds a project file (monorepos: one
 * .keystand.json per app folder), else the git toplevel, else `start` itself. */
export async function projectRoot(start: string): Promise<string> {
  const p0 = await fs.realPath(resolvePath(start));
  let p = p0;
  let top: string | null = null;
  for (;;) {
    if (await fs.exists(join(p, ".git")).catch(() => false)) {
      top = p;
      break;
    }
    const up = dirname(p);
    if (up === p) break;
    p = up;
  }
  if (top === null) return p0;
  for (let d = p0;;) {
    for (const n of PROJECT_FILES) if ((await fs.stat(join(d, n)).catch(() => null))?.isFile) return d;
    const up = dirname(d);
    if (d === top || up === d) return top;
    d = up;
  }
}

export class Project {
  constructor(
    public root: string | null = null,
    public id: string | null = null,
    public envFile: string | null = null,
    /** the folder was named (`sync --repo`) but no longer exists: its .env copies are gone with it */
    public gone = false,
  ) {}
  /** The project ids a folder could have had: itself and every folder above it (the mint may have run with the
   * git top or a parent as its project root). Same ids a mint from there records; no path is stored. */
  static async candidates(cfg: config.Config, dir: string): Promise<Project[]> {
    const out: Project[] = [];
    let d = await fs.realPath(resolvePath(dir));
    for (;;) {
      out.push(new Project(d, await cfg.projectId(d)));
      const up = dirname(d);
      if (up === d || up === "/") break;
      d = up;
    }
    return out;
  }
  /** A folder that may be gone: its id is that of its nearest existing parent's real path plus the rest. */
  static async named(cfg: config.Config, dir: string): Promise<Project[]> {
    const abs = resolvePath(dir);
    if (await fs.exists(abs).catch(() => false)) return await Project.candidates(cfg, abs);
    let up = abs;
    const rest: string[] = [];
    while (!(await fs.exists(up).catch(() => false))) {
      const n = dirname(up);
      if (n === up) return [];
      rest.unshift(up.slice(n.length).replace(/^\/+/, ""));
      up = n;
    }
    const base = await fs.realPath(up);
    const real = rest.length ? join(base, ...rest) : base;
    return [new Project(real, await cfg.projectId(real), null, true)];
  }
  static async at(cfg: config.Config, o: { start?: string | null; envFile?: string | null } = {}): Promise<Project> {
    let root: string;
    let envFile: string | null = null;
    if (o.envFile) {
      envFile = resolvePath(o.envFile);
      fs.allow(dirname(envFile));
      root = await projectRoot(dirname(envFile));
    } else if (o.start) {
      fs.allow(resolvePath(o.start));
      root = await projectRoot(o.start);
    } else return new Project();
    fs.allow(root);
    return new Project(root, await cfg.projectId(root), envFile);
  }
}

/** load/edit plus Python Ledger.get (id prefix) and update (by exact id). Works on the JSON Ledger or LedgerDb. */
export interface LedgerLike {
  load(): Promise<Entry[]>;
  edit<T>(fn: (entries: Entry[]) => T | Promise<T>): Promise<T>;
}

export class LedgerOps {
  constructor(readonly inner: LedgerLike) {}
  load() {
    return this.inner.load();
  }
  edit<T>(fn: (entries: Entry[]) => T | Promise<T>) {
    return this.inner.edit(fn);
  }
  async get(prefix: string | null | undefined): Promise<Entry | null> {
    const p = prefix || "-";
    return (await this.load()).find((e) => String(e?.id ?? "").startsWith(p)) ?? null;
  }
  async update(eid: string, fn: (e: Entry) => void): Promise<Entry> {
    return await this.edit((entries) => {
      for (const e of entries) {
        if (e?.id === eid) {
          fn(e);
          return e;
        }
      }
      throw new Error(`KeyError: ${eid}`);
    });
  }
}

/** `parts`: a two-part key's id part for a `{part:id}` check, read from a store for this one call (never kept). */
export type CheckFn = (
  recipe: any,
  value: string,
  parts?: { id: string } | null,
) => Promise<boolean | null> | boolean | null;

/** Where a two-part key's two values may be stored (docs/two-part-keys.md): the stores that keep a plain name and
 * value. A store that ties a key to a site's API host or a provider (OneCLI, authsome) or to a deploy can't hold half
 * a key, so a get for a two-part key refuses any other target before anything is made. */
export const TWO_PART_STORES: readonly string[] = ["env", "keychain", "wincred", "secret-tool"];

/** The site name a two-part key's id part is stored under: no recipe can be named this (a recipe's site has no
 * underscore), so no reuse, adopt or search for the site's keys ever finds the id as if it were a key. */
export const partSite = (site: string) => `${site}_id`;
export type MintFn = (label: string | null) => Promise<Record<string, any> | null>;
export type Target = config.Target;
interface PendingOut {
  store: string;
  op?: string;
  error: string;
  message: string;
  fix: string | null;
}
type Marker = [string, Record<string, any>, Pointer, KeyCtx];

/** What a ledger row's `profile` may hold: an extension profile's name (an account) or a paired Chrome's folder name,
 * as a Playwright mint records it ("Profile 3" has a space, which an account may not). */
const profileOk = (v: unknown): boolean => valid("account", v ?? "") || /^Profile \d{1,3}$/.test(String(v ?? ""));

function errKind(x: unknown): string {
  return x instanceof StoreError ? x.kind : "invalid";
}
function errFix(x: unknown): string | null {
  return x instanceof StoreError ? x.fix : null;
}
const msg = (x: unknown) => String((x as Error)?.message ?? x).slice(0, 200);

/** Reading the project's files (.keystand.json) can wait for a person: macOS asks whether a program started at login
 * (the background helper) may read files in Desktop, Documents or Downloads, and blocks the read until they answer.
 * Without a bound, a get sat silent for the whole 7-minute wait. */
export const FOLDER_WAIT_MS = { v: 15_000 };
class FolderBlocked extends Error {}
async function folderGuard<T>(p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        t = setTimeout(() => rej(new FolderBlocked("reading the project's files is waiting")), FOLDER_WAIT_MS.v);
      }),
    ]);
  } finally {
    clearTimeout(t);
  }
}

/** The new lifecycle fields for an entry Keystand itself created or imported (key-lifecycle-ux §1). */
export function lifecycleFields(origin: "created" | "imported" | "manual"): Entry {
  return origin === "created"
    ? { origin, owner: "yours", ownerEvidence: ["created"], management: "managed", valueKnown: true }
    : { origin, owner: "unknown", ownerEvidence: [], management: "tracked", valueKnown: true };
}

export interface FlowInit {
  ledger?: LedgerLike;
  ledgerPath?: string;
  cfg: config.Config;
  env?: Record<string, string>;
  forwarded?: Record<string, string>;
  runner?: any;
  registry?: Record<string, typeof Store>;
  fetchFn?: typeof fetch;
  /** the resolved recipe for a site, for stores that address the site's API host (OneCLI) */
  recipeFor?: RecipeFn | null;
}

export class Flow {
  readonly home: string;
  readonly ledger: LedgerOps;
  readonly cfg: config.Config;
  readonly env: Record<string, string>;
  readonly fwd: Record<string, string>;
  readonly runner: any;
  readonly registry: Record<string, typeof Store>;
  readonly fetchFn?: typeof fetch;
  /** This machine's label in key facts and history (global config machine_label, else the short hostname). */
  readonly machine: string;
  /** `get --account`: reuse and adopt only keys of that account (set per get call). */
  wantAccount: string | null = null;
  /** `get --profile`: reuse never hands back a key another Chrome profile made (one with no recorded profile may be). */
  wantProfile: string | null = null;
  /** the get in hand is for a two-part key (the recipe's keyParts): only a row that has its id part is the whole key */
  wantTwoPart = false;
  /** The project the caller runs in (its .env pointers are readable only from there). */
  here: Project | null = null;
  /** The resolved recipe for a site (src/core/resolve.ts), handed to stores that need the site's API host. */
  recipeFor: RecipeFn | null = null;

  constructor(home: string, o: FlowInit) {
    this.home = home;
    if (o.ledger) this.ledger = new LedgerOps(o.ledger);
    else throw new Error("Flow needs a ledger (src/core/db.ts ledgerFor(home) or a JSON Ledger)");
    this.cfg = o.cfg;
    this.env = { ...(o.env ?? storeEnv(o.registry ?? STORES)) };
    this.fwd = { ...(o.forwarded ?? {}) };
    this.runner = o.runner;
    this.registry = o.registry ?? STORES;
    this.fetchFn = o.fetchFn;
    this.recipeFor = o.recipeFor ?? null;
    this.machine = typeof (this.cfg as any).machineLabel === "function"
      ? this.cfg.machineLabel()
      : facts.machineLabel();
  }

  // ---------- stores ----------
  openStore(name: string, opts: Record<string, any> | null = null, scope: Record<string, any> | null = null): Store {
    const cls = this.registry[name];
    if (!cls) throw new StoreError(`unknown store ${name}`, { kind: "invalid" });
    const allowed = new Set(cls.authEnv);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env)) if (allowed.has(k)) env[k] = v;
    const fw = new Set(this.cfg.forwardEnv(name));
    for (const [k, v] of Object.entries(this.fwd)) if (fw.has(k) && allowed.has(k)) env[k] = v;
    const o: Record<string, any> = { ...this.cfg.storeOpts(name) };
    for (const [k, v] of Object.entries(scope ?? {})) {
      if (k in cls.options && !["url", "bool", "int"].includes(cls.options[k][0])) o[k] = v;
    }
    for (const [k, v] of Object.entries(opts ?? {})) if (!k.startsWith("_allow")) o[k] = v;
    if (cls.runsInProject && !o._root && this.here?.root) o._root = this.here.root;
    return new cls(o, { env, runner: this.runner, home: this.home, fetchFn: this.fetchFn, recipeFor: this.recipeFor });
  }

  ctx(
    e: Entry,
    proj: Project | null = null,
    varName: string | null = null,
    f: Record<string, any> | null = null,
  ): KeyCtx {
    const p = proj ?? new Project();
    return new KeyCtx({
      key_id: e.id,
      site: e.site,
      var: varName || e.var || `${String(e.site).toUpperCase().replaceAll("-", "_")}_API_KEY`,
      sha256: e.sha256,
      label: e.label ?? null,
      account: e.account ?? null,
      project_id: p.id,
      project_root: p.root,
      env_file: p.envFile,
      meta: permsMod.known(e) ? permsMod.encode(...permsMod.of(e)) : null,
      facts: f,
    });
  }

  static clean(ptr: Pointer): Pointer {
    const out: any = {};
    for (const [k, v] of Object.entries(ptr)) if (!k.startsWith("_") && k !== "key_id" && k !== "site") out[k] = v;
    return out;
  }

  // ---------- two-part keys (docs/two-part-keys.md) ----------
  // The secret part is the key: the ledger row, `pointers`, facts, check, revoke and rotate are its own, unchanged.
  // The id part is stored beside it as an item of its own (its own marker and id, the site name partSite), and the row
  // keeps only where: `idPart: {var, id, sha256, pointers}` and `parts: 2`. Never the value.

  /** What names the id part's items in a store, or null when the row has no (well formed) id part. */
  partCtx(e: Entry, proj: Project | null = null): KeyCtx | null {
    const ip = e?.idPart;
    if (!ip || !valid("key_id", ip.id ?? "") || typeof ip.sha256 !== "string" || !valid("var", ip.var ?? "")) {
      return null;
    }
    const p = proj ?? new Project();
    return new KeyCtx({
      key_id: ip.id,
      site: partSite(e.site),
      var: ip.var,
      sha256: ip.sha256,
      project_id: p.id,
      project_root: p.root,
      env_file: p.envFile,
    });
  }

  /** The id part from the first readable copy whose value still hashes to the row's, or null. */
  async readPart(e: Entry): Promise<Secret | null> {
    const ctx = this.partCtx(e, this.here);
    if (!ctx) return null;
    const rec = this.cfg.recovery();
    const ptrs: Pointer[] = (e.idPart.pointers ?? []).filter((p: Pointer) =>
      p?.store in this.registry && this.registry[p.store].caps.read
    ).sort((a: Pointer, b: Pointer) => Number(b.store === rec) - Number(a.store === rec));
    for (const p of ptrs) {
      try {
        const s = await this.openStore(p.store, null, p.scope ?? null).read(p, ctx);
        if ((await s.sha256()) === e.idPart.sha256) return s;
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
      }
    }
    return null;
  }

  /** The id part for a check ({part:id}), or null: in memory for that one call. */
  async partsFor(e: Entry | null | undefined): Promise<{ id: string } | null> {
    if (!e?.idPart) return null;
    const s = await this.readPart(e);
    return s ? { id: s.revealStr() } : null;
  }

  /** Store the id part in one store, beside the secret, and record where. Throws StoreError as store() does. */
  async storePart(
    e: Entry,
    name: string,
    opts: Record<string, any> | null,
    proj: Project,
    part: Secret | null,
    temp = false,
  ): Promise<Entry> {
    const ctx = this.partCtx(e, proj);
    if (!ctx) throw new StoreError("this key has no id part on record", { kind: "invalid" });
    if (!part) throw new StoreError("no stored copy of the key's id part could be read", { kind: "not_found" });
    if ((await part.sha256()) !== ctx.sha256) {
      throw new StoreError("the id part read back is not this key's", { kind: "conflict" });
    }
    ctx.owners = await this.ownersIn(name);
    const p = Flow.clean(await this.openStore(name, opts).store(ctx, part));
    if (!("name" in p)) p.name = ctx.var;
    if (temp) p.temp = true;
    return await this.ledger.update(e.id, (x_) => {
      if (!x_.idPart) return;
      x_.idPart.pointers = [
        ...(x_.idPart.pointers ?? []).filter((q: Pointer) => !(q.store === p.store && q.loc === p.loc)),
        p,
      ];
    });
  }

  /** Delete one stored copy of the id part: only an item with our marker and the part's own id (the adapter checks),
   * and never one another live key's row also points at (two keys of one account can share an id). */
  async deletePart(e: Entry, p: Pointer, proj: Project): Promise<string> {
    const ctx = this.partCtx(e, proj);
    if (!ctx || !(p?.store in this.registry)) throw new StoreError("unknown store in pointer", { kind: "invalid" });
    for (const x of await this.ledger.load()) {
      if (x?.id === e.id || x?.status !== "active") continue;
      if ((x.idPart?.pointers ?? []).some((q: Pointer) => q?.store === p.store && q?.loc === p.loc)) return "shared";
    }
    return await this.openStore(p.store, null, p.scope ?? null).delete(p, ctx);
  }

  /** Every stored copy of a revoked two-part key's id part goes with it. Returns [deleted, pending]. */
  async cleanupPart(eid: string, pj: Project): Promise<[any[], PendingOut[]]> {
    const e = await this.ledger.get(eid);
    const deleted: any[] = [], pending: PendingOut[] = [];
    if (!e?.idPart) return [deleted, pending];
    for (const p of [...(e.idPart.pointers ?? [])] as Pointer[]) {
      let how: string;
      try {
        how = await this.deletePart(e, p, pj);
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        const item = {
          op: "delete",
          part: "id",
          store: p.store,
          loc: p.loc,
          error: errKind(x),
          message: msg(x),
          fix: errFix(x),
          at: now(),
        };
        pending.push({ store: p.store, error: item.error, message: item.message, fix: item.fix });
        await this.ledger.update(eid, (x_) => {
          x_.pending = [
            ...(x_.pending ?? []).filter((q: any) => !(q?.op === "delete" && q?.part === "id" && q?.loc === p.loc)),
            item,
          ];
        });
        continue;
      }
      deleted.push({ store: p.store, to: this.describe(p), result: how, part: "id" });
      await this.ledger.update(eid, (x_) => {
        if (x_.idPart) {
          x_.idPart.pointers = (x_.idPart.pointers ?? []).filter((q: Pointer) =>
            !(q.store === p.store && q.loc === p.loc)
          );
        }
        x_.pending = (x_.pending ?? []).filter((q: any) =>
          !(q?.op === "delete" && q?.part === "id" && q?.loc === p.loc)
        );
      });
    }
    return [deleted, pending];
  }

  // ---------- key facts (src/core/facts.ts) ----------
  carriesFacts(name: unknown): boolean {
    return typeof name === "string" && name in this.registry && this.registry[name].carriesFacts();
  }

  /** Record one history event in the ledger (all of them are kept there; vaults get the last 10). */
  addEvent(eid: string, kind: string, detail: string | null = null): Promise<Entry> {
    return this.ledger.update(eid, (x) => {
      facts.event(x, this.machine, kind, detail);
    });
  }

  /** Record an event that happened before the key was made (its sign-in, terms, the yes that approved it) but is known
   * only once the run is back: it goes in front of the key's first "minted" event, with that event's time, so the
   * history reads in the order things happened. No "minted" event: appended like addEvent. */
  addEventBeforeMint(eid: string, kind: string, detail: string | null = null): Promise<Entry> {
    return this.ledger.update(eid, (x) => {
      const ev = facts.event(x, this.machine, kind, detail);
      const h: Entry[] = x.history;
      const at = h.findIndex((y) => y?.event === "minted");
      if (at < 0 || at >= h.length - 1) return;
      h.pop();
      ev.at = h[at].at;
      h.splice(at, 0, ev);
    });
  }

  /** Write the key's facts to every pointer whose store carries them (except `skip`: ptrKey pairs that already have
   * them). Returns [written, pending]. A failed write -> pending "facts" for sync; an item that isn't ours any more
   * (refused) is reported, not retried. Never throws: it runs after a key was made, delivered or revoked, and
   * bookkeeping must not turn that result into an error (an agent would mint again). */
  async refreshFacts(
    eid: string,
    o: { event?: string | null; detail?: string | null; skip?: Iterable<string>; proj?: Project | null } = {},
  ): Promise<[any[], PendingOut[]]> {
    try {
      return await this.refreshFactsRun(eid, o);
    } catch { // no log here: the error could carry anything
      return [[], []];
    }
  }

  private async refreshFactsRun(
    eid: string,
    o: { event?: string | null; detail?: string | null; skip?: Iterable<string>; proj?: Project | null },
  ): Promise<[any[], PendingOut[]]> {
    let e: Entry | null = null;
    if (o.event) {
      try {
        e = await this.addEvent(eid, o.event, o.detail ?? null);
      } catch { /* the event is lost; the stores still hear the new state */ }
    }
    e ??= await this.ledger.get(eid);
    if (!e || !valid("key_id", e.id ?? "") || !e.sha256) return [[], []];
    const skip = new Set(o.skip ?? []);
    const ptrs: Pointer[] = (e.pointers ?? []).filter((p: Pointer) =>
      this.carriesFacts(p?.store) && !skip.has(ptrKey(p.store, p.loc))
    );
    if (!ptrs.length) return [[], []];
    const f = facts.build(e);
    const written: any[] = [], pending: PendingOut[] = [];
    for (const p of ptrs) {
      try {
        await this.openStore(p.store, null, p.scope ?? null).writeFacts(p, this.ctx(e, o.proj ?? null), f);
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        const kind = errKind(x);
        pending.push({ store: p.store, op: "facts", error: kind, message: msg(x), fix: errFix(x) });
        if (kind !== "refused") {
          const item = {
            op: "facts",
            store: p.store,
            loc: p.loc,
            error: kind,
            message: msg(x),
            fix: errFix(x),
            at: now(),
          };
          await this.ledger.update(e.id, (x_) => {
            x_.pending = [
              ...(x_.pending ?? []).filter((q: any) => !(q?.op === "facts" && q?.loc === item.loc)),
              item,
            ];
          });
        }
        continue;
      }
      written.push({ store: p.store, to: this.describe(p) });
      await this.ledger.update(e.id, (x_) => {
        x_.pending = (x_.pending ?? []).filter((q: any) => !(q?.op === "facts" && q?.loc === p.loc));
      });
    }
    return [written, pending];
  }

  /** Target vaults that can hold the per-site minting marker (items named keystand/<site>/<id>). */
  markerStores(pl: config.Plan): Target[] {
    const out: Target[] = [];
    for (const [name, opts] of pl.targets) {
      const cls = this.registry[name];
      if (
        cls && cls.carriesFacts() && cls.markerItem && cls.caps.find &&
        !out.some(([n, o]) => n === name && JSON.stringify(o) === JSON.stringify(opts))
      ) out.push([name, opts]);
    }
    return out;
  }

  private async markerCtx(site: string, varName: string): Promise<KeyCtx> {
    const sha256 = await new Secret(facts.MARKER_VALUE).sha256();
    return new KeyCtx({ key_id: facts.MARKER_ID, site, var: varName, sha256 });
  }

  private async findMarker(s: Store, site: string): Promise<Pointer | null> {
    return (await s.find(new Query(site))).find((p) => p.key_id === facts.MARKER_ID) ?? null;
  }

  /** [machine, started, store] of another machine's fresh minting marker for this site, else null. A store that
   * can't be read doesn't block (the readiness preflight already passed). */
  async mintingElsewhere(site: string, pl: config.Plan): Promise<[string, Date, string] | null> {
    for (const [name, opts] of this.markerStores(pl)) {
      let f: Record<string, any> | null = null;
      try {
        const s = this.openStore(name, opts);
        const p = await this.findMarker(s, site);
        f = p ? facts.parse(await s.readFacts(p)) : null;
      } catch (x) {
        if (x instanceof StoreError || x instanceof InvalidIdent) continue;
        throw x;
      }
      const hit = facts.mintingOf(f, this.machine);
      if (hit) return [hit[0], hit[1], name];
    }
    return null;
  }

  /** Write `keystand_minting` on each target vault's marker item; returns what clearMarkers needs. */
  async setMarkers(site: string, pl: config.Plan, varName: string): Promise<Marker[]> {
    const out: Marker[] = [];
    for (const [name, opts] of this.markerStores(pl)) {
      const ctx = await this.markerCtx(site, varName);
      const f = {
        keystand_id: facts.MARKER_ID,
        keystand_site: site,
        keystand_minting: facts.mintingValue(this.machine),
        keystand_updated: facts.iso(facts.utcnow()),
      };
      let p: Pointer | null;
      try {
        const s = this.openStore(name, opts);
        p = await this.findMarker(s, site);
        if (p) await s.writeFacts(p, ctx, f);
        else {
          ctx.facts = s.cls.factsOnCreate ? f : null;
          p = await s.store(ctx, new Secret(facts.MARKER_VALUE));
          if (!s.cls.factsOnCreate) await s.writeFacts(p, ctx, f);
        }
      } catch (x) {
        // best effort: the marker narrows a race, the ledger's pending row still guards this machine
        if (x instanceof StoreError || x instanceof InvalidIdent) continue;
        throw x;
      }
      out.push([name, opts, p, ctx]);
    }
    return out;
  }

  /** Remove the marker item (or, where a deleted name can't be reused soon, as in AWS, clear its field). */
  async clearMarkers(markers: Marker[]): Promise<void> {
    for (const [name, opts, p, ctx] of markers) {
      try {
        const s = this.openStore(name, opts);
        if (s.cls.markerKeep) {
          await s.writeFacts(p, ctx, {
            keystand_id: facts.MARKER_ID,
            keystand_site: ctx.site,
            keystand_updated: facts.iso(facts.utcnow()),
          });
        } else await s.delete(p, ctx);
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x; // a marker left behind goes stale
      }
    }
  }

  /** [Secret, errors] from the first readable pointer whose value hashes to the entry, or [null, errors]. */
  async readAny(e: Entry, prefer: string[] = []): Promise<[Secret | null, Array<[Pointer, StoreError]>]> {
    const ptrs: Pointer[] = (e.pointers ?? []).filter((p: Pointer) =>
      p?.store in this.registry && this.registry[p.store].caps.read
    );
    const order = [...prefer, this.cfg.recovery()];
    const rank = (p: Pointer) => (order.includes(p.store) ? order.indexOf(p.store) : order.length);
    ptrs.sort((a, b) => rank(a) - rank(b));
    const errors: Array<[Pointer, StoreError]> = [], gone: Array<[Pointer, StoreError]> = [];
    for (const p of ptrs) {
      let s: Secret;
      try {
        s = await this.openStore(p.store, null, p.scope ?? null).read(p, this.ctx(e, this.here));
      } catch (x) {
        if (x instanceof StoreError) (x.kind === "not_found" ? gone : errors).push([p, x]);
        else if (x instanceof InvalidIdent) errors.push([p, new StoreError(x.message, { kind: "invalid" })]);
        else throw x;
        continue;
      }
      if ((await s.sha256()) !== e.sha256) {
        errors.push([p, new StoreError(`${p.store}: value there doesn't match this key`, { kind: "conflict" })]);
        continue;
      }
      return [s, errors];
    }
    if (gone.length) {
      const locs = new Set(gone.map(([p]) => `${p.store}\u0000${p.loc}`));
      await this.ledger.update(e.id, (x) => {
        x.pointers = (x.pointers ?? []).filter((q: Pointer) => !locs.has(`${q.store}\u0000${q.loc}`));
      });
    }
    return [null, errors];
  }

  async readKey(eid: string): Promise<Secret | null> {
    const e = await this.ledger.get(eid);
    return e ? (await this.readAny(e))[0] : null;
  }

  /** Every ledger copy in `store` (Owner): what a write to a name-addressed place may replace. */
  async ownersIn(store: string): Promise<Owner[]> {
    const out: Owner[] = [];
    for (const e of await this.ledger.load()) {
      if (!e || !valid("key_id", e.id ?? "") || typeof e.sha256 !== "string") continue;
      for (const p of e.pointers ?? []) {
        if (p?.store === store && typeof p.loc === "string") {
          out.push({
            key_id: e.id,
            sha256: e.sha256,
            loc: p.loc,
            scope: p.scope ?? {},
            read: () => this.readKey(e.id),
          });
        }
      }
      // a two-part key's id part is the ledger's copy too: a later write of the same key may replace it at its name
      const ip = e.idPart;
      if (ip && valid("key_id", ip.id ?? "") && typeof ip.sha256 === "string") {
        for (const p of ip.pointers ?? []) {
          if (p?.store === store && typeof p.loc === "string") {
            out.push({
              key_id: ip.id,
              sha256: ip.sha256,
              loc: p.loc,
              scope: p.scope ?? {},
              read: () => this.readPart(e),
            });
          }
        }
      }
    }
    return out;
  }

  // ---------- delivery ----------
  async deliver(
    e: Entry,
    secret: Secret,
    targets: Target[],
    proj: Project,
    varName: string,
    skip: string[] = [],
    factsMode: "auto" | "always" | "never" = "auto",
    /** a two-part key's id part, when the caller has it in hand (a new key); else it is read from a stored copy */
    idPart: Secret | null = null,
  ): Promise<[Entry, any[], PendingOut[], string[]]> {
    // factsMode: "auto" refreshes the key facts when a new place was written, "always" also when not, "never" skips
    const delivered: any[] = [], pending: PendingOut[] = [], notes: string[] = [];
    const planned = factsMode !== "never" && valid("key_id", e.id ?? "")
      ? facts.build(e, {
        extraDelivered: targets.filter(([n]) => !skip.includes(n)).map(([n]): [string, string] => [n, varName]),
      })
      : null;
    const fresh = new Set<string>();
    // What the vaults carry now: every earlier change wrote the facts or left a pending "facts" item. A get that only
    // rewrites the same project .env line changes nothing in them, so the vault read + edit per store is skipped.
    const before = planned !== null && factsMode === "auto" && !(e.pending ?? []).some((q: any) => q?.op === "facts")
      ? facts.build(e)
      : null;
    let added = false;
    // a two-part key: the id part goes into every store the secret goes into, or the secret does not stay there
    const twoPart = !!e.idPart;
    let partRead = false;
    const part = async (): Promise<Secret | null> => {
      if (!idPart && !partRead) {
        partRead = true;
        idPart = await this.readPart(e);
      }
      return idPart;
    };
    const failed = async (name: string, opts: Record<string, any>, x: StoreError | InvalidIdent) => {
      const kind = errKind(x);
      const envBase = proj.envFile ? proj.envFile.slice(proj.envFile.lastIndexOf("/") + 1) : null;
      const item = {
        op: "store",
        store: name,
        opts: Object.fromEntries(Object.entries(opts).filter(([k]) => !k.startsWith("_"))),
        var: varName,
        project: proj.id,
        error: kind,
        file: name === "env" && envBase && valid("file", envBase) ? envBase : null,
        fix: errFix(x),
        message: msg(x),
        at: now(),
      };
      pending.push({ store: name, error: kind, message: msg(x), fix: item.fix });
      await this.ledger.update(e.id, (x_) => {
        x_.pending = [
          ...(x_.pending ?? []).filter((q: any) => !(q?.op === "store" && q?.store === item.store)),
          item,
        ];
      });
    };
    for (const [name, opts] of targets) {
      if (skip.includes(name)) continue;
      const cls = this.registry[name];
      const held = (e.pointers ?? []).find((p: Pointer) =>
        p.store === name &&
        Object.entries(opts).every(([k, v]) => k.startsWith("_") || ((p.scope ?? {})[k] ?? v) === v)
      );
      if (!cls.caps.scoped_to_project && held) {
        if (held.temp) { // the safety-net copy is now a place the user chose: keep it
          e = await this.ledger.update(e.id, (x_) => {
            for (const q of x_.pointers ?? []) if (q.store === held.store && q.loc === held.loc) delete q.temp;
          });
        }
        if (twoPart) {
          // the secret is here already: its id part must be too (and stops being a temporary copy with it)
          try {
            const there = (e.idPart.pointers ?? []).find((q: Pointer) => q.store === name);
            if (!there) e = await this.storePart(e, name, opts, proj, await part());
            else if (there.temp && held.temp) {
              e = await this.ledger.update(e.id, (x_) => {
                for (const q of x_.idPart?.pointers ?? []) if (q.store === name) delete q.temp;
              });
            }
          } catch (x) {
            if (!(x instanceof StoreError) && !(x instanceof InvalidIdent)) throw x;
            await failed(name, opts, partError(name, x));
            continue;
          }
        }
        // write: "already" (this store held the key: nothing rewritten) | "written"; `already` kept for older readers
        delivered.push({ store: name, to: this.describe(held), write: "already", already: true });
        continue;
      }
      let p: Pointer;
      try {
        if (twoPart && !TWO_PART_STORES.includes(name)) {
          throw new StoreError(
            `${name}: a two-part key (an id and a secret) is stored only in .env and the ${recoveryWord(name)}`,
            { kind: "unsupported" },
          );
        }
        const withFacts = planned && cls.carriesFacts() && cls.factsOnCreate ? planned : null;
        const kctx = this.ctx(e, proj, varName, withFacts);
        kctx.owners = await this.ownersIn(name);
        const st = this.openStore(name, opts);
        p = await st.store(kctx, secret);
        if (twoPart) {
          const wasThere = (e.pointers ?? []).some((q: Pointer) => q.store === p.store && q.loc === p.loc);
          try {
            e = await this.storePart(e, name, opts, proj, await part());
          } catch (x) {
            if (!(x instanceof StoreError) && !(x instanceof InvalidIdent)) throw x;
            // half a key is no key: the copy of the secret this call just wrote is taken back (ours only: the
            // adapter deletes by our marker and id, or a .env line that still hashes to this key), and the store
            // is reported as not delivered. A copy that was there before this call stays.
            if (!wasThere) {
              await st.delete(p, kctx).catch((y) => {
                if (!(y instanceof StoreError) && !(y instanceof InvalidIdent)) throw y;
              });
            }
            throw partError(name, x);
          }
        }
        if (withFacts) fresh.add(ptrKey(name, p.loc));
      } catch (x) {
        if (!(x instanceof StoreError) && !(x instanceof InvalidIdent)) throw x;
        await failed(name, opts, x);
        continue;
      }
      if (p._note) notes.push(p._note);
      p = Flow.clean(p);
      if (!("name" in p)) p.name = varName;
      if (!(e.pointers ?? []).some((q: Pointer) => q.store === p.store && q.loc === p.loc)) added = true;
      e = await this.ledger.update(e.id, (x_) => {
        x_.pointers = [...(x_.pointers ?? []).filter((q: Pointer) => !(q.store === p.store && q.loc === p.loc)), p];
        x_.pending = (x_.pending ?? []).filter((q: any) => !(q?.op === "store" && q?.store === name));
      });
      delivered.push({ store: name, to: this.describe(p), write: "written" });
    }
    const isNew = delivered.some((d) => !d.already);
    if (planned !== null && (factsMode === "always" || isNew)) {
      const final = facts.build(e);
      if (before !== null && !added && !pending.length && facts.same(before, final)) {
        return [e, delivered, pending, notes];
      }
      const [, fp] = await this.refreshFacts(e.id, { skip: facts.same(planned, final) ? fresh : [], proj });
      pending.push(...fp.filter((x) => x.error !== "refused"));
      e = (await this.ledger.get(e.id)) ?? e;
    }
    return [e, delivered, pending, notes];
  }

  /** A store's name in the user's words (the recovery store by platform). */
  title(name: string): string {
    if (["keychain", "wincred", "secret-tool"].includes(name)) return recoveryWord(name);
    return (this.registry[name] as { title?: string } | undefined)?.title ?? name;
  }

  describe(p: Pointer): string {
    try {
      return new this.registry[p.store]({}).describe(p);
    } catch {
      return `${p?.store}: ${p?.loc}`;
    }
  }

  async outcome(
    action: string,
    site: string,
    e: Entry,
    varName: string,
    delivered: any[],
    pending: PendingOut[],
    notes: string[] = [],
    proj: Project | null = null,
  ) {
    let r: Record<string, any>;
    if (pending.length) {
      const first = pending[0];
      const h = first.fix ? human(`${first.store}: ${first.fix || first.message}`, "keystand sync") : null;
      r = result("partial", { action, site, entry: e, variable: varName, delivered, pending, human: h, notes });
    } else r = result("ok", { action, site, entry: e, variable: varName, delivered, notes });
    // how the app reads what was delivered (src/helper/readwith.ts); exit codes don't change
    const rows = await readWith(
      delivered,
      e.pointers ?? [],
      varName,
      proj?.root ?? null,
      proj?.envFile ?? null,
      this.registry,
    ).catch(() => []); // a hint about reading the key: never worth losing the result for
    const { read_with, backup } = splitBackup(rows); // the recovery store's copy isn't a place the app reads
    // a two-part key: both variable names (names only), the id first
    if (e.idPart && valid("var", e.idPart.var ?? "")) r.variables = [e.idPart.var, varName];
    r.read_with = read_with;
    if (backup.length) r.backup = backup;
    return r;
  }

  // ---------- get ----------
  async plan(site: string, to: string | Target[] | null = null, proj: Project | null = null): Promise<config.Plan> {
    const projectCfg = proj && proj.root ? await config.loadProject(proj.root) : {};
    const pl = config.plan(this.cfg, site, { to, project: projectCfg });
    if (proj && proj.root) pl.targets = await this.folderScoped(pl.targets, proj.root, pl.pinned ?? {});
    return pl;
  }

  /** A store the folder is linked to by its own CLI (`doppler setup`) gets that project/config, not the global
   * config's: a key made in a folder goes where that folder's app reads it. Options the project (.keystand.json) or
   * --to set are kept. When the link overrides a different global choice, `_note` says so (the result's notes). */
  async folderScoped(targets: Target[], root: string, pinnedBy: Record<string, string[]> = {}): Promise<Target[]> {
    const out: Target[] = [];
    for (const [name, opts] of targets) {
      let linked: Record<string, string> | null = null;
      const pinned = new Set<string>(pinnedBy[name] ?? []);
      const st = this.registry[name] ? this.openStore(name, opts) : null;
      if (st) linked = await st.folderScope(root);
      if (!linked) {
        const note = st?.unlinkedNote(pinned); // no link: say which (global) options were used
        out.push([name, note ? { ...opts, _note: note } : opts]);
        continue;
      }
      const next: Record<string, any> = { ...opts };
      const moved: string[] = [];
      for (const [k, v] of Object.entries(linked)) {
        if (pinned.has(k)) continue;
        if (next[k] && next[k] !== v) moved.push(`${k} ${next[k]} -> ${v}`);
        next[k] = v;
      }
      if (moved.length) {
        next._note = `${name}: used this folder's link (${moved.join(", ")}), not ~/.keystand/config.json; ` +
          `set store_options.${name} in .keystand.json to choose otherwise`;
      }
      out.push([name, next]);
    }
    return out;
  }

  static planNames(pl: config.Plan): string[] {
    return pl.targets.map(([n]) => n);
  }
  static planOpts(pl: config.Plan, name: string): Record<string, any> {
    return { ...(pl.targets.find(([n]) => n === name)?.[1] ?? {}) };
  }

  async get(site: string, o: {
    varName: string;
    envFile?: string | null;
    to?: string | Target[] | null;
    isNew?: boolean;
    recipe?: any;
    check?: CheckFn | null;
    mint?: MintFn | null;
    label?: string | null;
    prefix?: string;
    start?: string | null;
    reuseOnly?: boolean;
    perms?: string[] | null;
    scope?: Record<string, string> | null;
    pickLabel?: string | null;
    pickId?: string | null;
    /** the site login asked for (--account): reuse and adopt only keys of that account */
    account?: string | null;
    /** the Chrome profile named for this get (--profile), resolved; null when none was named */
    profile?: string | null;
    /** a two-part key (the recipe's keyParts): the env var of its id part. The mint then returns `idPart` too. */
    idVar?: string | null;
  }): Promise<Record<string, any>> {
    const varName = o.varName;
    validate("site", site);
    this.wantAccount = valid("account", o.account ?? "") ? o.account! : null;
    this.wantProfile = profileOk(o.profile) ? o.profile! : null;
    this.wantTwoPart = o.idVar != null;
    validate("var", varName);
    let want: [string[], Record<string, string>];
    try {
      want = [permsMod.checkPerms(o.perms ?? []), permsMod.checkScope(o.scope ?? {})];
    } catch (x) {
      return result("error", { site, error: msg(x), variable: varName });
    }
    const anyWant = want[0].length > 0 || Object.keys(want[1]).length > 0;
    const isNew = !!o.isNew;
    if (o.pickId != null && (o.pickLabel != null || isNew)) {
      return result("error", {
        site,
        variable: varName,
        error: "--id picks one existing key; don't combine it with --label or --new",
      });
    }
    if (o.pickLabel != null && !labels.shapeOk(o.pickLabel)) {
      return result("error", {
        site,
        variable: varName,
        error: `invalid label ${pyQ(o.pickLabel)}: letters, digits, . _ - (max 128 chars)`,
      });
    }
    let proj: Project, pl: config.Plan;
    try {
      proj = await folderGuard(Project.at(this.cfg, { start: o.start ?? null, envFile: o.envFile ?? null }));
      pl = await folderGuard(this.plan(site, o.to ?? null, proj));
    } catch (x) {
      if (x instanceof FolderBlocked) {
        return result("needs_human", {
          site,
          variable: varName,
          human: human(
            "macOS is probably asking whether Keystand may read files in this folder (Desktop, Documents or " +
              "Downloads), and is waiting for you: click Allow in the dialog, or run the command from a folder " +
              "outside those. (System Settings > Privacy & Security > Files & Folders lists the choice.)",
            `keystand get ${site}`,
          ),
        });
      }
      if (x instanceof config.ConfigError || x instanceof InvalidIdent) {
        return result("error", { site, error: msg(x), variable: varName });
      }
      throw x;
    }
    if (Flow.planNames(pl).includes("env") && !o.envFile) {
      return result("error", { site, error: "env store needs a .env path (--env)", variable: varName });
    }
    if (proj.root && !this.here) this.here = proj;
    if (o.idVar != null) {
      // a two-part key: both names must be usable and every target a store that can hold the pair (nothing made yet)
      if (!valid("var", o.idVar) || o.idVar === varName) {
        return result("error", { site, variable: varName, error: "the key's id part needs its own variable name" });
      }
      const no = Flow.planNames(pl).find((n) => !TWO_PART_STORES.includes(n));
      if (no) {
        return {
          ...result("needs_human", {
            site,
            variable: varName,
            human: human(
              `${site} keys have two parts (an id and a secret), and Keystand stores such a key only in .env and ` +
                `the ${recoveryWord(pl.recovery)} for now; ${this.title(no)} can't hold the pair. Nothing was made. ` +
                `Choose .env (--to env) for this key.`,
              `keystand get ${site} --to env`,
            ),
          }),
          action: "store_not_ready",
          store: no,
          reason: "not_configured",
          nothing_created: true,
          safe_to_rerun: true,
        };
      }
    }
    if (pl.strict) {
      const b = await this.preflightBlock(pl, { then: `keystand get ${site}` });
      if (b) return { ...result("needs_human", { site, variable: varName, human: b.human }), ...b.fields };
    }
    if (o.pickId != null) return await this.getById(site, o.pickId, pl, proj, varName, o.recipe, o.check ?? null, want);
    let why: string[] = [];
    let label = o.label ?? null;
    if (o.pickLabel != null) {
      const pick = o.pickLabel;
      let named = (await this.ledger.load()).filter((x) =>
        labels.isLive(x) && x.site === site && x.label === pick && valid("key_id", x.id ?? "")
      );
      if (!isNew) {
        const r = await this.reuse(
          site,
          pl,
          proj,
          varName,
          o.recipe,
          o.check ?? null,
          want,
          named.filter((x) => permsMod.matches(x, ...want)),
        );
        if (r) return r;
      }
      // reuse looked at live keys; a mint also minds every key that may still be listed on the site under that name
      const known = await this.ledger.load();
      named = known.filter((x) => labels.isLive(x) && x.site === site && x.label === pick);
      if (!named.length) {
        const clash = labels.nameClash(known, site, pick, labels.nameAlone(o.recipe));
        if (clash) named = [clash];
      }
      if (named.length) {
        const free = labels.suggestLabel(known, site, pick, o.recipe);
        const lack = !isNew ? permsMod.missing(named[0], ...want).join(", ") : "";
        return result("needs_human", {
          action: "label_taken",
          site,
          variable: varName,
          candidates: named.map(labels.candidate),
          human: human(
            `The ${site} key named ${pick} (${named[0].id}) ` +
              (lack ? `doesn't have ${lack}` : "already has that name") +
              `, and labels are unique per site. Use another --label (${free} is free), rename it ` +
              `(keystand label ${named[0].id} NEW) or revoke it.`,
            `keystand get ${site} --label ${free}`,
          ),
        });
      }
      try {
        labels.check(pick);
      } catch (x) {
        return result("error", { site, variable: varName, error: msg(x) });
      }
      label = pick;
      if (anyWant) why = await this.whyNone(site, want);
    } else if (!isNew) {
      let r = await this.reuse(site, pl, proj, varName, o.recipe, o.check ?? null, want);
      if (r) return r;
      // a vault item found for the site is one value: never adopted as a two-part key
      r = o.idVar != null
        ? null
        : await this.adopt(site, pl, proj, varName, o.recipe, o.check ?? null, o.prefix ?? "", want);
      if (r) return r;
      if (anyWant) why = await this.whyNone(site, want);
    }
    const recPerms = Flow.newKeyPerms(o.recipe)?.perms ?? null;
    const allowed = permsMod.allowedOf(o.recipe);
    if (allowed) { // the recipe ticks the requested perms itself (checkPerms); only from its list
      const out = want[0].filter((p) => !allowed.includes(p));
      if (out.length) {
        return result("needs_human", {
          site,
          variable: varName,
          notes: why,
          human: human(
            `The ${site} recipe can choose only these permissions: ${allowed.join(",")}; not ${out.join(",")}. ` +
              `Ask for some of those (keystand get ${site} --perm ...), or create that key on the site yourself ` +
              `and record it: keystand import ${site} --var ${varName} --perm ${want[0].join(",")}`,
          ),
        });
      }
    }
    const short = recPerms && !allowed
      ? want[0].filter((p) => !recPerms.some((h: string) => permsMod.grants(h, p)))
      : [];
    if (short.length) {
      return result("needs_human", {
        site,
        variable: varName,
        notes: why,
        human: human(
          `The ${site} recipe creates keys with ${recPerms!.join(",")}; it can't make one with ${short.join(",")}. ` +
            `Create that key on the site yourself, then record it: keystand import ${site} --var ${varName} ` +
            `--perm ${want[0].join(",")}` + Object.entries(want[1]).map(([k, v]) => ` --scope ${k}=${v}`).join(""),
        ),
      });
    }
    if (o.reuseOnly) {
      return result("needs_human", {
        action: "mint_needed",
        site,
        variable: varName,
        notes: why,
        human: human(
          `no reusable ${site} key` + (why.length ? ` (${why[0]})` : "") + "; a new one has to be created",
          `keystand get ${site}`,
        ),
      });
    }
    const b = await this.preflightBlock(pl, { then: `keystand get ${site}`, site, varName, proj });
    if (b) return { ...result("needs_human", { site, variable: varName, human: b.human, notes: why }), ...b.fields };
    if (o.idVar != null) {
      // the id part's name too: somebody else's value there would leave half a key after the create click
      const taken = await this.namesTaken(pl.targets, o.idVar, proj, site);
      if (taken) {
        return {
          ...result("needs_human", {
            site,
            variable: varName,
            notes: why,
            human: human(
              `${taken[1]} already holds a value that isn't a Keystand key, and this key's id part goes there, so ` +
                `Keystand left it alone and made no key. Delete or rename that line yourself, then run get again.`,
              `keystand get ${site}`,
            ),
          }),
          action: "name_taken",
          store: taken[0],
          reason: "name_taken",
          where: taken[1],
          nothing_created: true,
          safe_to_rerun: true,
        };
      }
    }
    if (!o.mint) {
      return result("needs_human", {
        site,
        variable: varName,
        notes: why,
        human: human(
          (why.length ? why[0] + ". " : "") + "No working key found and minting isn't available here " +
            "(the browser isn't connected): start `keystand serve` with Chrome open",
          `keystand get ${site}`,
        ),
      });
    }
    const other = await this.mintingElsewhere(site, pl);
    if (other) { // another machine is minting this site's key right now: wait for it, don't make a second one
      return result("needs_human", {
        action: "minting_elsewhere",
        site,
        variable: varName,
        notes: why,
        human: human(
          `A ${site} key is being made on ${other[0]} (started ${facts.iso(other[1])}, marker in ${other[2]}). ` +
            `Wait for it to land in ${other[2]}, then run get again to reuse it; if it never arrives, the marker ` +
            `goes stale ${Math.floor(facts.MINTING_FRESH / 60)} minutes after it started.`,
          `keystand get ${site}`,
        ),
      });
    }
    const rec = Flow.newKeyPerms(o.recipe, ...want);
    const row: Entry = {
      id: "pending-" + crypto.randomUUID().replaceAll("-", "").slice(0, 8),
      site,
      status: "pending",
      label,
      createdAt: now(),
      v: 2,
      pointers: [],
      pending: [],
      var: varName,
    };
    await this.ledger.edit((entries) => {
      entries.push(row);
    });
    const markers = await this.setMarkers(site, pl, varName);
    let res: Record<string, any>;
    try {
      let r: Record<string, any> | null;
      try {
        r = await o.mint(label);
      } catch (x) {
        if (x instanceof MintFailed) {
          if (why.length && x.body && typeof x.body === "object") x.body.hints = [...why, ...(x.body.hints ?? [])];
          await this.dropOrFlag(row.id, x.maybeMinted, x.history);
          x.rowId = row.id;
          throw x;
        }
        await this.dropOrFlag(row.id, true);
        throw x;
      }
      if (!r || !r.key) {
        await this.dropOrFlag(row.id, false);
        return result("error", { site, variable: varName, error: "the extension returned no key" });
      }
      const secret = new Secret(String(r.key).trim());
      r.key = null; // drop our reference to the plain value
      let idPart: { var: string; secret: Secret } | null = null;
      if (o.idVar != null) {
        // the create click happened: a pair without its id is not stored as if it were a key, and nothing is retried
        if (typeof r.idPart !== "string" || !r.idPart.trim()) {
          await this.dropOrFlag(row.id, true);
          return result("error", {
            site,
            variable: varName,
            error: `a ${site} key was made but its id part did not come back, so nothing was stored: ` +
              "look at the site's key list and delete the new key there",
          });
        }
        idPart = { var: o.idVar, secret: new Secret(String(r.idPart).trim()) };
        r.idPart = null;
      }
      res = await this.recordNew(site, secret, pl, proj, varName, {
        rowId: row.id,
        idPart,
        label,
        prefix: o.prefix ?? "",
        account: r.account ?? null,
        profile: r.profile ?? null,
        source: r.source || "extension",
        perms: rec,
      });
    } finally {
      await this.clearMarkers(markers);
    }
    res.notes = [...why, ...res.notes];
    return res;
  }

  private async whyNone(site: string, want: [string[], Record<string, string>]): Promise<string[]> {
    const others = (await this.ledger.load()).filter((x) => x.site === site && x.status === "active");
    const w = whyNone(site, others, ...want);
    return w ? [w] : [];
  }

  /** What a newly minted key is recorded with: the recipe's declared perms, else the requested; the requested scope.
   * A recipe with `permsAllowed` ticks the requested perms itself (checkPerms, engine 8): those, else its default
   * `perms`, recorded with source "recipe"; the same list is what the get job hands the extension. */
  static newKeyPerms(
    recipe: any,
    wantPerms: string[] = [],
    wantScope: Record<string, string> | null = null,
  ): { perms: string[]; scope: Record<string, string>; source: string } | null {
    let rp: string[] | null;
    try {
      const c = permsMod.checkPerms(recipe?.perms);
      rp = c.length ? c : null;
    } catch {
      rp = null;
    }
    const wp = [...(wantPerms ?? [])], ws = { ...(wantScope ?? {}) };
    if (wp.length && permsMod.allowedOf(recipe)) rp = permsMod.checkPerms(wp);
    if (!(wp.length || Object.keys(ws).length || rp)) return null;
    return {
      perms: rp !== null ? rp : wp,
      scope: ws,
      source: (wp.length && rp === null) || Object.keys(ws).length ? "user" : "recipe",
    };
  }

  /** A failed mint's pending row: kept (still pending, never retried) when the run may have made a key, else removed.
   * A kept row gets `history` (what the run did about the account: a sign-up, accepted terms), so the sign-up the run
   * proved is on record even though no key was stored. An event the ledger's rules refuse is skipped, never thrown. */
  async dropOrFlag(rid: string, maybeMinted: boolean, history: readonly [string, string][] = []) {
    await this.ledger.edit((entries) => {
      const i = entries.findIndex((x) => x?.id === rid);
      if (i < 0) return;
      if (maybeMinted) {
        entries[i].status = "pending";
        entries[i].note = "may have minted a key that was never stored; check the site's keys page";
        for (const [kind, det] of history.slice(0, 20)) {
          try {
            facts.event(entries[i], this.machine, kind, det);
          } catch { /* not a history event the ledger knows: skipped */ }
        }
      } else entries.splice(i, 1);
    });
  }

  readable(name: unknown): boolean {
    const cls = typeof name === "string" ? this.registry[name] : undefined;
    return !!cls && cls.caps.read && !cls.caps.detect_only;
  }

  /** The safety-net store (the Keychain / secret-tool, or the configured recovery store), or null. */
  net(pl: config.Plan): string | null {
    return pl.recovery && pl.recovery in this.registry ? pl.recovery : null;
  }

  async preflight(pl: config.Plan): Promise<Human | null> {
    return (await this.preflightBlock(pl, {}))?.human ?? null;
  }

  /** Before a mint (nothing made yet): every target store ready, the Keychain net when nothing chosen can read a key
   * back, and, given `varName`, no name-addressed target (Doppler, Infisical, .env) already holding someone else's
   * value at that name. Returns the human step plus the result fields an agent reads (docs/cli.md "needs_human"):
   * `action` store_not_ready | name_taken, `store`, `reason` (a fixed code), `nothing_created`, `safe_to_rerun`;
   * `then` is on the human step. */
  async preflightBlock(
    pl: config.Plan,
    o: { then?: string; site?: string; varName?: string; proj?: Project | null },
  ): Promise<{ human: Human; fields: Record<string, any> } | null> {
    // nothing has been minted at any preflight: a rerun after the fix can't make a second key
    const block = (store: string, reason: StatusReason | "name_taken", text: string, action = "store_not_ready") => ({
      human: human(text, o.then),
      fields: { action, store, reason, nothing_created: true, safe_to_rerun: true } as Record<string, any>,
    });
    let bad = await this.notReady(pl.targets);
    if (bad.length) {
      const rec = bad.filter((b) => b[0] === pl.recovery);
      // a timeout isn't "unavailable": the store answered too slowly, and its fix line says so
      const lead = rec.length && rec[0][3] !== "timeout"
        ? `${recoveryWord(pl.recovery)} unavailable, so Keystand won't mint. `
        : "";
      const first = rec[0] ?? bad[0];
      return block(first[0], first[3], lead + bad.map(([n, d, f]) => `${n}: ${f || d}`).join("; "));
    }
    if (!Flow.planNames(pl).some((n) => this.readable(n))) {
      // nothing chosen can read the key back: the Keychain must be there to hold it if a delivery fails
      if (!this.net(pl)) {
        return block(
          pl.recovery ?? "keychain",
          "no_safety_net",
          "No Keychain on this machine and none of the chosen stores can read a key back, so Keystand " +
            "won't mint (a key the site shows only once could be lost). Choose a store that can (a vault " +
            "or .env), or install and unlock one: macOS Keychain, or on Linux `apt install libsecret-tools` " +
            'in a desktop session; or set "recovery" in ~/.keystand/config.json.',
        );
      }
      bad = await this.notReady([[pl.recovery!, this.cfg.storeOpts(pl.recovery!)]]);
      if (bad.length) {
        return block(
          bad[0][0],
          bad[0][3],
          `${
            recoveryWord(pl.recovery)
          } unavailable (none of the chosen stores can read a key back, so it is the safety ` +
            "net), so Keystand won't mint. " + bad.map(([n, d, f]) => `${n}: ${f || d}`).join("; "),
        );
      }
    }
    if (o.site && o.varName) {
      const why = await this.notReadyFor(pl.targets, o.site, o.varName);
      if (why) return block(why[0], "not_configured", `${why[0]}: ${why[1]}`);
    }
    if (o.varName) {
      const taken = await this.namesTaken(pl.targets, o.varName, o.proj ?? null, o.site ?? null);
      if (taken) {
        const [store, where] = taken;
        const b = block(
          store,
          "name_taken",
          `${where} already holds a value that isn't a Keystand key, so Keystand left it alone and made no key. ` +
            `Choose one: a different name (--var OTHER_NAME), delete it in ${this.registry[store]?.title ?? store} ` +
            `yourself if it's unused, or, if it is a key you want Keystand to track, record it with ` +
            `keystand import ${o.site ?? "<site>"} --var ${o.varName}.`,
          "name_taken",
        );
        b.fields.where = where;
        return b;
      }
    }
    return null;
  }

  /** [store, where] of the first name-addressed target where `varName` holds someone else's value, else null. A store
   * that can't be asked doesn't block here: its own store() refuses a foreign value again just before writing. */
  async namesTaken(
    targets: Target[],
    varName: string,
    proj: Project | null,
    site: string | null = null,
  ): Promise<[string, string] | null> {
    for (const [name, opts] of targets) {
      let where: string | null;
      try {
        where = await this.openStore(name, opts).nameTaken(
          varName,
          await this.ownersIn(name),
          proj?.envFile ?? null,
          site,
        );
      } catch (x) {
        if (x instanceof StoreError || x instanceof InvalidIdent) continue;
        throw x;
      }
      if (where) return [name, where];
    }
    return null;
  }

  /** [store, why] of the first target that can't take this site's key under this env var (Store.readyFor: OneCLI
   * needs the site's API host, authsome a provider reading the var), else null. Before a mint, so nothing is made. */
  async notReadyFor(targets: Target[], site: string, varName: string): Promise<[string, string] | null> {
    for (const [name, opts] of targets) {
      let why: string | null;
      try {
        why = await this.openStore(name, opts).readyFor(site, varName);
      } catch (x) {
        if (x instanceof StoreError || x instanceof InvalidIdent) why = msg(x);
        else throw x;
      }
      if (why) return [name, why];
    }
    return null;
  }

  /** [[name, detail, fix, reason]] for every target store whose status isn't ready (reason: a STATUS_REASONS code). */
  async notReady(targets: Target[]): Promise<Array<[string, string, string | null, StatusReason]>> {
    // every store's status probe is its own subprocess or request: ask them all at once, report in target order
    type Row = [string, string, string | null, StatusReason];
    const rows = await Promise.all(
      targets.map(async ([name, opts]): Promise<Row | null> => {
        let st;
        try {
          st = await this.openStore(name, opts).status();
        } catch (x) {
          if (x instanceof StoreError || x instanceof InvalidIdent) {
            const reason = reasonOfKind(errKind(x));
            return [name, msg(x), reason === "timeout" ? timeoutFix(this.title(name), msg(x)) : errFix(x), reason];
          }
          throw x;
        }
        if (st.ready) return null;
        const reason = statusReason(st);
        return [name, st.detail, reason === "timeout" ? timeoutFix(this.title(name), st.detail) : st.fix, reason];
      }),
    );
    return rows.filter((r): r is Row => r !== null);
  }

  /** A Cloudflare token creator belongs to one Cloudflare login: when a login (--account) or a Chrome profile
   * (--profile) was named, only a creator recorded for exactly that login/account (and made under that profile) is
   * reusable. An unrecorded one never matches by default (unlike other keys, where a missing account is lenient). */
  creatorMatches(x: Entry): boolean {
    const isCreator = x.site === "cloudflare" && labels.isCreatorLabel(x.label);
    if (!isCreator) return true;
    if (this.wantAccount !== null) {
      const w = this.wantAccount.trim().toLowerCase();
      const names = [
        x.account,
        ...(Array.isArray(x.cloudflare?.accounts) ? x.cloudflare.accounts : [])
          .flatMap((a: any) => [a?.id, a?.name]),
      ]
        .filter((v) => typeof v === "string").map((v) => v.trim().toLowerCase());
      if (!names.includes(w)) return false;
    }
    return this.wantProfile === null || x.profile === this.wantProfile;
  }

  async reuse(
    site: string,
    pl: config.Plan,
    proj: Project,
    varName: string,
    recipe: any,
    check: CheckFn | null,
    want: [string[], Record<string, string>] = [[], {}],
    only: Entry[] | null = null,
  ): Promise<Record<string, any> | null> {
    const pool =
      (only !== null
        ? only
        : (await this.ledger.load()).filter((x) =>
          x.site === site && x.status === "active" && valid("key_id", x.id ?? "") && permsMod.matches(x, ...want) &&
          x.valueKnown !== false && (this.wantAccount === null || sameAccount(x.account, this.wantAccount)) &&
          (this.wantProfile === null || !x.profile || x.profile === this.wantProfile) &&
          // a two-part key: a row with only the secret (pasted, imported) is half a key, never handed out as one
          (!this.wantTwoPart || !!x.idPart)
        )).filter((x) => this.creatorMatches(x));
    // sorted(..., key=createdAt, reverse=True): stable, ties keep reverse order like Python's reverse sort
    const entries = [...pool].map((x, i) => [x, i] as const).sort((a, b) => {
      const ka = a[0].createdAt || "", kb = b[0].createdAt || "";
      return ka < kb ? 1 : ka > kb ? -1 : a[1] - b[1];
    }).map(([x]) => x);
    if (entries.length > 1) {
      return result("needs_human", {
        action: "ambiguous",
        site,
        variable: varName,
        candidates: entries.map(labels.candidate),
        human: human(
          `${entries.length} live ${site} keys match; Keystand won't pick one for you. ` + howToChoose(site),
          `keystand get ${site} --id ${entries[0].id}`,
        ),
      });
    }
    let blocked: Array<[Pointer, StoreError]> = [];
    for (let e of entries) {
      const [secret, errors] = await this.readAny(e, Flow.planNames(pl));
      if (secret === null) {
        blocked = [...blocked, ...errors];
        continue;
      }
      const ok = check ? await check(recipe, secret.revealStr(), await this.partsFor(e)) : null;
      if (ok === false) {
        await this.ledger.update(e.id, (x) => {
          x.status = "invalid";
        });
        continue;
      }
      e = (await this.ledger.get(e.id))!;
      const [e2, delivered, pending, notes] = await this.deliver(e, secret, pl.targets, proj, varName);
      if (e2.var !== varName) { // a whole-ledger rewrite: only when the variable name actually changes
        await this.ledger.update(e2.id, (x) => {
          x.var = varName;
        });
      }
      return await this.outcome("reused", site, e2, varName, delivered, pending, notes, proj);
    }
    if (blocked.length) {
      const [p, x] = blocked[0];
      return {
        ...result("needs_human", {
          site,
          variable: varName,
          human: human(
            `A ${site} key exists but ${p.store} couldn't be read (${x.kind}): ` +
              `${
                x.kind === "timeout" ? timeoutFix(this.title(p.store), x.message) : x.fix || "unlock it"
              }. Keystand won't mint a duplicate.`,
            `keystand get ${site} (or --new to mint another key anyway)`,
          ),
        }),
        // a key already exists (made earlier, not now): rerunning `then` reuses it once the store opens
        action: "store_not_ready",
        store: p.store,
        reason: reasonOfKind(x.kind),
        nothing_created: true,
        key_exists: true,
        safe_to_rerun: true,
      };
    }
    return null;
  }

  async getById(
    site: string,
    ref: string,
    pl: config.Plan,
    proj: Project,
    varName: string,
    recipe: any,
    check: CheckFn | null,
    want: [string[], Record<string, string>],
  ) {
    const [e, prob, hits] = labels.resolveId(await this.ledger.load(), ref);
    const then = `keystand list (then keystand get ${site} --id <key_id>)`;
    if (prob || !e) {
      return result("needs_human", {
        action: "not_found",
        site,
        variable: varName,
        human: human(prob ?? "not found", then),
        candidates: hits.length > 1 ? hits.map(labels.candidate) : null,
      });
    }
    if (e.site !== site) {
      return result("needs_human", {
        action: "not_found",
        site,
        variable: varName,
        human: human(`key ${e.id} is a ${e.site} key, not ${site}`, then),
      });
    }
    if (e.status !== "active") {
      return result("needs_human", {
        action: "not_found",
        site,
        variable: varName,
        human: human(
          `key ${e.id} is ${e.status}, so it can't be used; --id never mints. ` +
            `Pick another key, or make one: keystand get ${site} --label <name>`,
          then,
        ),
      });
    }
    const lack = permsMod.missing(e, ...want);
    if (lack.length) {
      return result("needs_human", {
        action: "not_found",
        site,
        variable: varName,
        human: human(
          `key ${e.id} isn't recorded with ${lack.join(", ")} ` +
            `(keystand perms ${e.id} to see or record what it can do)`,
          then,
        ),
      });
    }
    const r = await this.reuse(site, pl, proj, varName, recipe, check, want, [e]);
    if (r) return r;
    return result("needs_human", {
      action: "not_found",
      site,
      variable: varName,
      human: human(
        `key ${e.id} failed the site's check and is now marked invalid; --id never mints. ` +
          `Make a new one: keystand get ${site} --label <name>`,
        then,
      ),
    });
  }

  async adopt(
    site: string,
    pl: config.Plan,
    proj: Project,
    varName: string,
    recipe: any,
    check: CheckFn | null,
    prefix: string,
    want: [string[], Record<string, string>] = [[], {}],
  ): Promise<Record<string, any> | null> {
    const acct = this.wantAccount;
    const known = new Set((await this.ledger.load()).filter((x) => x?.status !== "elsewhere").map((x) => x?.id));
    const sources: string[] = [];
    for (const n of [pl.recovery, ...Flow.planNames(pl), ...this.cfg.reuseFrom()]) {
      if (n && n in this.registry && !sources.includes(n) && this.registry[n].caps.find) sources.push(n);
    }
    const anyWant = want[0].length > 0 || Object.keys(want[1]).length > 0;
    for (const n of sources) {
      let found: Pointer[];
      try {
        found = await this.openStore(n, Flow.planOpts(pl, n)).find(new Query(site));
      } catch (x) {
        if (x instanceof StoreError || x instanceof InvalidIdent) continue;
        throw x;
      }
      for (const p of found) {
        const kid = p.key_id;
        if (!valid("key_id", kid ?? "") || known.has(kid)) continue;
        let secret: Secret;
        try {
          secret = await this.openStore(n, null, p.scope ?? null).read(p);
        } catch (x) {
          if (x instanceof StoreError || x instanceof InvalidIdent) continue;
          throw x;
        }
        const sha = await secret.sha256();
        if (sha.slice(0, 12) !== kid) continue; // the item's id doesn't match its value: tampered or not ours
        let meta: [string[], Record<string, string>] | null = null;
        try {
          meta = permsMod.decode(await this.openStore(n, null, p.scope ?? null).meta(p));
        } catch (x) {
          if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        }
        const cand = meta ? { perms: meta[0], scope: meta[1] } : {};
        if (anyWant && !permsMod.matches(cand, ...want)) continue;
        let kf: Record<string, any> | null = null;
        try { // the key's facts, written by the machine that made it (src/core/facts.ts); data only
          kf = facts.parse(await this.openStore(n, null, p.scope ?? null).readFacts(p));
        } catch (x) {
          if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        }
        if (kf && kf.keystand_id !== kid) kf = null;
        if (kf && ["revoked", "rotating", "invalid"].includes(kf.keystand_state)) continue; // retired elsewhere
        if (acct !== null && (kf ?? {}).keystand_account !== acct) continue; // --account: only that account's keys
        if (check && (await check(recipe, secret.revealStr())) === false) continue;
        const e: Entry = {
          id: kid,
          site,
          status: "active",
          label: null,
          account: null,
          profile: null,
          hint: keyHint(secret.revealStr(), prefix),
          sha256: sha,
          createdAt: now(),
          source: `adopted:${n}`,
          v: 2,
          pointers: [Flow.clean(p)],
          pending: [],
          var: varName,
          ...lifecycleFields("imported"),
        };
        if (kf) {
          const base = facts.rowFromFacts(kf, { via: null, machine: this.machine });
          for (
            const k of [
              "label",
              "account",
              "createdAt",
              "validUntil",
              "sharedSource",
              "madeOn",
              "siteKeyIdHint",
              "history",
            ]
          ) {
            const v = base[k];
            if (v && !(Array.isArray(v) && !v.length)) e[k] = v;
          }
        }
        e.via = facts.viaOf(e);
        if (meta) setOn(e, meta[0], meta[1], "import", now());
        facts.event(e, this.machine, "adopted", facts.detail("from", n));
        await this.ledger.edit((entries) => {
          const i = entries.findIndex((x) => x?.id === kid && x?.status === "elsewhere");
          if (i >= 0) { // an export said this key exists; now this machine holds a copy
            const have: Entry[] = entries[i].history ?? [];
            e.history = [...have, ...e.history.filter((h: Entry) => !have.some((x) => sameJson(x, h)))];
            entries.splice(i, 1);
          }
          entries.push(e);
        });
        const [e2, delivered, pending, notes] = await this.deliver(e, secret, pl.targets, proj, varName, [], "always");
        return await this.outcome("adopted", site, e2, varName, delivered, pending, notes, proj);
      }
    }
    return null;
  }

  /** A freshly minted key: recovery store first, then the ledger, then the other stores. */
  async recordNew(
    site: string,
    secret: Secret,
    pl: config.Plan,
    proj: Project,
    varName: string,
    o: {
      rowId?: string | null;
      label?: string | null;
      prefix?: string;
      account?: string | null;
      profile?: string | null;
      source?: string;
      perms?: { perms: string[]; scope: Record<string, string>; source: string } | null;
      origin?: "created" | "imported" | "manual";
      /** a two-part key's id part and its env var: stored beside the secret in every store, never in the ledger */
      idPart?: { var: string; secret: Secret } | null;
    } = {},
  ): Promise<Record<string, any>> {
    const sha = await secret.sha256();
    const kid = sha.slice(0, 12);
    const account = valid("account", o.account ?? "") ? o.account! : null;
    let e: Entry = {
      id: kid,
      site,
      status: "active",
      label: valid("label", o.label ?? "") ? o.label : null,
      account,
      profile: profileOk(o.profile) ? o.profile : null,
      hint: keyHint(secret.revealStr(), o.prefix ?? ""),
      sha256: sha,
      createdAt: now(),
      source: o.source ?? "extension",
      v: 2,
      pointers: [],
      pending: [],
      var: varName,
    };
    const fp = await tryFingerprint(this.home, secret);
    if (fp) e.fingerprint = fp;
    // two parts: the row says so and where the id part is kept (its own item id and hash, as the key has); no value
    const partSha = o.idPart ? await o.idPart.secret.sha256() : null;
    const partRow = o.idPart && partSha
      ? { var: validate("var", o.idPart.var)!, id: partSha.slice(0, 12), sha256: partSha, pointers: [] as Pointer[] }
      : null;
    if (partRow) {
      e.parts = 2;
      e.idPart = partRow;
    }
    if (o.perms) setOn(e, o.perms.perms ?? [], o.perms.scope ?? {}, o.perms.source || "user", e.createdAt);
    Object.assign(e, lifecycleFields(o.origin ?? (o.source === "import" ? "imported" : "created")));
    e = await this.ledger.edit((entries) => {
      const old = entries.find((x) => x?.sha256 === sha);
      const keep = entries.filter((x) => x?.id !== o.rowId);
      entries.splice(0, entries.length, ...keep);
      let cur = e;
      if (old) {
        if (o.perms) { for (const k of ["perms", "scope", "permsSource", "permsAt"]) old[k] = e[k]; }
        if (fp && !old.fingerprint) old.fingerprint = fp;
        if (partRow && !old.idPart) {
          old.parts = 2;
          old.idPart = partRow;
        }
        cur = old;
        cur.pointers ??= [];
        cur.pending ??= [];
        cur.v = 2;
      } else entries.push(e);
      if (!old || !(old.history ?? []).length) { // docs/multi-machine.md: where the key came from, its first event
        if (!("madeOn" in cur)) cur.madeOn = this.machine;
        const via = facts.viaOf(cur);
        if (via && !("via" in cur)) cur.via = via;
        const src = o.source ?? "extension";
        const kind = src === "import" ? "imported" : src === "manual" ? "pasted" : "minted";
        facts.event(
          cur,
          this.machine,
          kind,
          facts.detail(
            "from",
            site,
            cur.account ? `(account ${cur.account})` : null,
            "->",
            pl.targets.map(([n]) => n).join(", "),
          ),
        );
      }
      return cur;
    });
    const part = o.idPart?.secret ?? null;
    let [e2, delivered, pending, notes] = await this.deliver(e, secret, pl.targets, proj, varName, [], "auto", part);
    let netErr: string | null;
    [e2, netErr] = await this.safetyNet(e2, secret, pl, proj, varName, pending, notes, part);
    const readableHeld = (e2.pointers ?? []).some((p: Pointer) => this.readable(p.store));
    if (!readableHeld && (pending.length || netErr)) {
      // nowhere that can read it back (and no safety net): sync has no copy to deliver from
      const where = (e2.pointers ?? []).map((p: Pointer) => p.store).join(", ") || "nowhere";
      const why = netErr ?? (pending.length ? pending[0].message : "no store took it");
      return result("needs_human", {
        action: "minted",
        site,
        entry: e2,
        variable: varName,
        delivered,
        pending,
        notes,
        human: (o.source ?? "extension") === "import" || o.origin === "manual"
          ? human(
            `The key couldn't be saved anywhere it can be read back (${why}); it is in: ${where}. ` +
              (o.origin === "manual" ? "Fix the store and add it again" : "Fix the store and import it again"),
            o.origin === "manual" ? `keystand add ${site}` : `keystand import ${site}`,
          )
          : human(
            `The new key couldn't be saved anywhere it can be read back (${why}); it is in: ${where}. ` +
              `Revoke it on ${site} (keystand revoke ${e2.id} --yes) and make a new one once a store works`,
            `keystand revoke ${e2.id} --yes`,
          ),
      });
    }
    const res = await this.outcome("minted", site, e2, varName, delivered, pending, notes, proj);
    if ((o.source ?? "extension") === "import") { // get / up / rotate only
      delete res.read_with;
      delete res.backup;
    }
    return res;
  }

  /** A key shown only once must never be lost: when a chosen delivery failed and no chosen store that can read the key
   * back got it, put it in the Keychain TEMPORARILY (pointer `temp`); `sync` delivers it where the user wanted and
   * then deletes that copy. Returns [entry, error text or null]. */
  async safetyNet(
    e: Entry,
    secret: Secret,
    pl: config.Plan,
    proj: Project,
    varName: string,
    pending: PendingOut[],
    notes: string[],
    idPart: Secret | null = null,
  ): Promise<[Entry, string | null]> {
    const ptrs: Pointer[] = e.pointers ?? [];
    if (ptrs.some((p) => this.readable(p.store)) || (!pending.length && ptrs.length)) return [e, null];
    const net = this.net(pl);
    if (!net) return [e, "no Keychain on this machine to hold it"];
    const failed = pending.find((p) => p.store === net);
    if (failed) return [e, failed.message]; // the Keychain itself failed
    let p: Pointer;
    try {
      p = Flow.clean(await this.openStore(net, this.cfg.storeOpts(net)).store(this.ctx(e, proj, varName), secret));
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
      return [e, msg(x)];
    }
    if (!("name" in p)) p.name = varName;
    p.temp = true;
    if (e.idPart) {
      // a two-part key: the id part goes into the safety net with it, or the net holds neither
      try {
        e = await this.storePart(e, net, this.cfg.storeOpts(net), proj, idPart ?? await this.readPart(e), true);
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        await this.openStore(net, null, p.scope ?? null).delete(p, this.ctx(e, proj, varName)).catch((y) => {
          if (!(y instanceof StoreError || y instanceof InvalidIdent)) throw y;
        });
        return [e, msg(partError(net, x))];
      }
    }
    e = await this.ledger.update(e.id, (x_) => {
      x_.pointers = [...(x_.pointers ?? []).filter((q: Pointer) => !(q.store === p.store && q.loc === p.loc)), p];
    });
    const title = this.registry[net].title;
    notes.push(
      `every chosen store failed, so the key is in ${title} for now; \`keystand sync\` delivers it where ` +
        `you chose and then deletes the ${title} copy`,
    );
    return [e, null];
  }

  /** Delete the safety-net copy once the key is delivered where the user wanted it: no store delivery is pending and a
   * chosen store that can read the key back holds it. Only an item with our marker and this id goes (the adapter
   * checks). Returns what was removed. */
  async dropTemp(eid: string, proj: Project): Promise<any[]> {
    const e = await this.ledger.get(eid);
    const temps: Pointer[] = (e?.pointers ?? []).filter((p: Pointer) => p.temp);
    const partTemps: Pointer[] = (e?.idPart?.pointers ?? []).filter((p: Pointer) => p.temp);
    if (
      !e || !(temps.length || partTemps.length) || (e.pending ?? []).some((q: any) => q?.op === "store") ||
      !(e.pointers ?? []).some((p: Pointer) => !p.temp && this.readable(p.store))
    ) return [];
    const out: any[] = [];
    // a two-part key's id part left the safety net the same way: only once another copy of it can be read back
    if (
      partTemps.length && (e.idPart.pointers ?? []).some((p: Pointer) => !p.temp && this.readable(p.store))
    ) {
      for (const p of partTemps) {
        try {
          await this.deletePart(e, p, proj);
        } catch (x) {
          if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
          continue; // tried again on the next sync
        }
        await this.ledger.update(eid, (x_) => {
          if (!x_.idPart) return;
          x_.idPart.pointers = (x_.idPart.pointers ?? []).filter((q: Pointer) =>
            !(q.store === p.store && q.loc === p.loc)
          );
        });
      }
    }
    for (const p of temps) {
      let how: string;
      try {
        how = await this.openStore(p.store, null, p.scope ?? null).delete(p, this.ctx(e, proj));
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        continue; // tried again on the next sync
      }
      await this.ledger.update(eid, (x_) => {
        x_.pointers = (x_.pointers ?? []).filter((q: Pointer) => !(q.store === p.store && q.loc === p.loc));
      });
      out.push({ store: p.store, key_id: eid, op: "temp-removed", result: how });
    }
    return out;
  }

  /** Track a key the user already has: the Keychain + ledger (no other delivery). With the Keychain turned off
   * ("keychain": false, global or the project's), the chosen stores that can read it back instead, and no safety
   * net (an imported value isn't shown once); none of those -> needs_human. keychainOnly: the Cloudflare token
   * creator, which always lives in the recovery store. */
  async importKey(site: string, secret: Secret, o: {
    start?: string | null;
    envFile?: string | null;
    keychainOnly?: boolean;
    varName: string;
    label?: string | null;
    account?: string | null;
    prefix?: string;
    source?: string;
    perms?: string[] | null;
    scope?: Record<string, string> | null;
  }): Promise<Record<string, any>> {
    const varName = o.varName;
    validate("site", site);
    if (o.label != null) {
      try {
        labels.check(o.label);
      } catch (x) {
        return result("error", { site, error: msg(x), variable: varName });
      }
      const other = takenBy(
        await this.ledger.load(),
        site,
        o.label,
        o.account ?? null,
        (await secret.sha256()).slice(0, 12),
      );
      if (other) {
        return result("error", {
          site,
          variable: varName,
          error: `label ${o.label} is already used by live ${site} key ` +
            `${other.id}; labels are unique per site and account (keystand label <id> NEW renames)`,
        });
      }
    }
    let rec: { perms: string[]; scope: Record<string, string>; source: string } | null = null;
    if (o.perms != null || o.scope != null) {
      try {
        rec = {
          perms: permsMod.checkPerms(o.perms ?? []),
          scope: permsMod.checkScope(o.scope ?? {}),
          source: "import",
        };
      } catch (x) {
        return result("error", { site, error: msg(x), variable: varName });
      }
    }
    const proj = o.start || o.envFile
      ? await Project.at(this.cfg, { start: o.start ?? null, envFile: o.envFile ?? null })
      : new Project();
    const r = this.cfg.recovery();
    const keychainPl: config.Plan = {
      targets: r ? [[r, this.cfg.storeOpts(r)]] : [],
      recovery: r,
      source: "import",
      strict: false,
    };
    let pl = keychainPl;
    if (!o.keychainOnly) {
      let chosen: config.Plan;
      try {
        chosen = await this.plan(site, null, proj);
      } catch (x) {
        if (x instanceof config.ConfigError || x instanceof InvalidIdent) {
          return result("error", { site, error: msg(x), variable: varName });
        }
        throw x;
      }
      if (!chosen.keychain) { // the Keychain is off (or missing): the chosen stores that can read it back, no net
        pl = {
          targets: chosen.targets.filter(([n]) => this.readable(n) && (n !== "env" || !!proj.envFile)),
          recovery: null,
          source: "import",
          strict: false,
          keychain: false,
        };
      }
      if (!pl.targets.length) {
        return result("needs_human", {
          site,
          variable: varName,
          human: human(
            "The Keychain is off (or missing) and none of the chosen stores can read a key back, so Keystand " +
              "won't import (it would be stored nowhere). Choose one (a vault, or .env with --env), or turn the " +
              'Keychain on ("keychain": true)',
            `keystand import ${site} --var ${varName}`,
          ),
        });
      }
    }
    const h = await this.preflight(pl);
    if (h) return result("needs_human", { site, variable: varName, human: h });
    return await this.recordNew(site, secret, pl, proj, varName, {
      label: o.label ?? null,
      prefix: o.prefix ?? "",
      account: o.account ?? null,
      source: o.source ?? "import",
      perms: rec,
      origin: "imported",
    });
  }

  // ---------- revoke (after the site said yes) ----------
  async superseded(e: Entry, p: Pointer): Promise<boolean> {
    for (const x of await this.ledger.load()) {
      if (x?.id !== e.id && x?.status === "active") {
        for (const q of x.pointers ?? []) {
          if (q?.store === p.store && q?.loc === p.loc && (q.at || "") >= (p.at || "")) return true;
        }
      }
    }
    return false;
  }

  async deleteOne(e: Entry, p: Pointer, proj: Project): Promise<string> {
    if (!(p?.store in this.registry)) throw new StoreError("unknown store in pointer", { kind: "invalid" });
    if (await this.superseded(e, p)) return "superseded";
    // a store that can tell its copy only by the value (authsome) gets it from the ledger's own readable copies
    const value = this.registry[p.store].deleteNeedsValue ? (await this.readAny(e))[0] : null;
    return await this.openStore(p.store, null, p.scope ?? null).delete(p, this.ctx(e, proj), value);
  }

  /** Delete every copy of a revoked key, recovery store last. Returns [deleted, pending]. */
  async cleanup(eid: string, proj: Project | null = null): Promise<[any[], PendingOut[]]> {
    const pj = proj ?? new Project();
    let e = await this.ledger.update(eid, (x) => {
      x.status = "revoked";
      if (!("revokedAt" in x)) x.revokedAt = now();
    });
    // every item says `revoked` first, so a copy that can't be deleted (or another machine reading it) knows
    await this.refreshFacts(eid, { event: "revoked", detail: facts.detail("on", e.site), proj: pj });
    e = (await this.ledger.get(eid)) ?? e;
    const rec = this.cfg.recovery();
    const ptrs = [...(e.pointers ?? [])].map((p, i) => [p, i] as const).sort((a, b) =>
      Number(a[0].store === rec) - Number(b[0].store === rec) || a[1] - b[1]
    ).map(([p]) => p);
    const deleted: any[] = [], pending: PendingOut[] = [];
    for (const p of ptrs) {
      let how: string;
      try {
        how = await this.deleteOne(e, p, pj);
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        const kind = errKind(x);
        const item = {
          op: "delete",
          store: p.store,
          loc: p.loc,
          error: kind,
          message: msg(x),
          fix: errFix(x),
          at: now(),
        };
        pending.push({ store: p.store, error: kind, message: msg(x), fix: item.fix });
        await this.ledger.update(eid, (x_) => {
          x_.pending = [
            ...(x_.pending ?? []).filter((q: any) => !(q?.op === "delete" && q?.loc === item.loc)),
            item,
          ];
        });
        continue;
      }
      // left_alone: the name holds another value (or not our marker) now; nothing was deleted, the ledger forgets it
      const note = how === "deleted" ? this.openStore(p.store, null, p.scope ?? null).deletedNote() : null;
      deleted.push({
        store: p.store,
        to: this.describe(p),
        result: how,
        ...(how === "left_alone"
          ? { why: "it holds another value now, so it isn't this key's copy; not deleted" }
          : {}),
        ...(note ? { note } : {}),
      });
      await this.ledger.update(eid, (x_) => {
        x_.pointers = (x_.pointers ?? []).filter((q: Pointer) => !(q.store === p.store && q.loc === p.loc));
        x_.pending = (x_.pending ?? []).filter((q: any) => !(["delete", "facts"].includes(q?.op) && q?.loc === p.loc));
      });
    }
    if (e.idPart) { // a two-part key: the id part's copies go too, each by its own marker and id
      const [d2, p2] = await this.cleanupPart(eid, pj);
      deleted.push(...d2);
      pending.push(...p2);
    }
    return [deleted, pending];
  }

  // ---------- sync ----------
  async sync(
    proj: Project | null = null,
    only: string | null = null,
    alts: Project[] = [],
  ): Promise<Record<string, any>> {
    const pj0 = proj ?? new Project();
    // an env copy belongs to the project it was stored for: use whichever known folder has that id
    const projFor = (p: Pointer | null | undefined): Project => {
      const id = p?.store === "env" ? String(p.scope?.project ?? "") : "";
      if (!id || id === pj0.id) return pj0;
      const hit = alts.find((a) => a.id === id);
      if (hit?.root && !hit.gone) fs.allow(hit.root);
      return hit ?? pj0;
    };
    const pj = pj0;
    const done: any[] = [], left: any[] = [], attention: string[] = [];
    for (const e of await this.ledger.load()) {
      if (only && e?.id !== only) continue;
      if (e?.status === "pending") {
        attention.push(
          `${e.site}: a mint was interrupted (${e.createdAt ?? "None"}); check the site's keys ` +
            "page for a key Keystand never stored",
        );
        continue;
      }
      const items: any[] = [...(e?.pending ?? [])];
      if (!items.length) {
        if ((e?.pointers ?? []).some((p: Pointer) => p.temp)) done.push(...await this.dropTemp(e.id, pj)); // left over
        continue;
      }
      let secret: Secret | null = null;
      for (const it of items) {
        const name = it?.store;
        if (!(name in this.registry)) continue;
        if (it.op === "delete" && it.part === "id") { // a revoked two-part key's id part that could not be deleted then
          const [d2, p2] = await this.cleanupPart(
            e.id,
            projFor((e.idPart?.pointers ?? []).find((q: Pointer) => q.store === name && q.loc === it.loc)),
          );
          if (!p2.length) {
            await this.ledger.update(e.id, (x) => {
              x.pending = (x.pending ?? []).filter((q: any) => !(q?.op === "delete" && q?.part === "id"));
            });
          }
          for (const d of d2) done.push({ store: d.store, key_id: e.id, op: "delete", result: d.result, part: "id" });
          for (const q of p2) left.push({ ...q, key_id: e.id, op: "delete" });
          continue;
        }
        if (it.op === "delete") {
          const p = (e.pointers ?? []).find((q: Pointer) => q.store === name && q.loc === it.loc);
          if (!p) {
            await this.ledger.update(e.id, (x) => {
              x.pending = (x.pending ?? []).filter((q: any) => !sameJson(q, it));
            });
            continue;
          }
          let how: string, goneNote = false;
          try {
            const pp = projFor(p);
            how = pp.gone && p.store === "env" ? "absent" : await this.deleteOne(e, p, pp);
            goneNote = pp.gone && p.store === "env";
          } catch (x) {
            if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
            left.push({ store: name, key_id: e.id, op: "delete", error: errKind(x), fix: errFix(x), message: msg(x) });
            continue;
          }
          await this.ledger.update(e.id, (x) => {
            x.pointers = (x.pointers ?? []).filter((q: Pointer) => !(q.store === p.store && q.loc === p.loc));
            x.pending = (x.pending ?? []).filter((q: any) => !sameJson(q, it));
          });
          done.push({
            store: name,
            key_id: e.id,
            op: "delete",
            result: how,
            ...(goneNote ? { note: "the folder no longer exists: nothing to delete" } : {}),
          });
          continue;
        }
        if (it.op === "facts") {
          const p = (e.pointers ?? []).find((q: Pointer) => q.store === name && q.loc === it.loc);
          if (!p) {
            await this.ledger.update(e.id, (x) => {
              x.pending = (x.pending ?? []).filter((q: any) => !sameJson(q, it));
            });
            continue;
          }
          const others = (e.pointers ?? []).filter((q: Pointer) => !(q.store === name && q.loc === p.loc))
            .map((q: Pointer) => ptrKey(q.store, q.loc));
          const [ok, bad] = await this.refreshFacts(e.id, { skip: others, proj: pj });
          if (ok.length) done.push({ store: name, key_id: e.id, op: "facts", to: ok[0].to });
          else for (const b of bad) left.push({ ...b, key_id: e.id });
          continue;
        }
        if (e.status !== "active") continue;
        if (name === "env" && it.project !== pj.id) {
          left.push({
            store: name,
            key_id: e.id,
            op: "store",
            error: "unreachable",
            fix: "run `keystand sync` inside that project",
            message: "env: different project",
          });
          continue;
        }
        if (secret === null) {
          const [s, errs] = await this.readAny(e);
          secret = s;
          if (secret === null) {
            left.push({
              store: name,
              key_id: e.id,
              op: "store",
              error: "no_source",
              fix: errs.length ? errs[0][1].fix : null,
              message: "no readable copy of the key is reachable",
            });
            continue;
          }
        }
        let pProj = pj;
        if (name === "env") pProj = new Project(pj.root, pj.id, join(pj.root ?? ".", it.file || ".env"));
        const [, delivered, pend] = await this.deliver(e, secret, [[name, it.opts ?? {}]], pProj, it.var || e.var);
        if (delivered.length) done.push({ store: name, key_id: e.id, op: "store", to: delivered[0].to });
        else for (const p_ of pend) left.push({ ...p_, key_id: e.id, op: "store" });
      }
      done.push(...await this.dropTemp(e.id, pj)); // delivered where the user wanted it: the temporary copy goes
    }
    let status: "ok" | "partial" | "needs_human" = !left.length ? "ok" : "partial";
    let h: Human | null = null;
    if (left.length && left[0].fix) h = human(`${left[0].store}: ${left[0].fix}`, "keystand sync");
    if (attention.length && !left.length) {
      status = "needs_human";
      h = human(attention[0]);
    }
    return result(status, { action: "synced", delivered: done, pending: left, human: h, notes: attention });
  }
}

// ---------- small ports of kgstores/perms.py and kgstores/labels.py helpers not yet in src/core ----------
export const setOn = permsMod.setOn;

export function whyNone(
  site: string,
  entries: Entry[],
  wantPerms: string[] = [],
  wantScope: Record<string, string> | null = null,
): string {
  if (!entries.length) return "";
  const need = (wantPerms ?? []).join(",");
  const on = Object.entries(wantScope ?? {}).map(([k, v]) => `${k}=${v}`).join(",");
  const what = need ? need + (on ? ` on ${on}` : "") : (on || "the requested scope");
  const unknown = entries.filter((x) => !permsMod.known(x)).length;
  const n = entries.length;
  const tail = unknown ? ` (${unknown} with no perms recorded: \`keystand perms <id> --set ...\`)` : "";
  return `${n} ${site} key${n !== 1 ? "s" : ""} exist${n === 1 ? "s" : ""} but none has ${what}${tail}`;
}

export const sameAccount = (a: unknown, b: unknown) => a == null || b == null || a === b;

export function takenBy(
  entries: Entry[],
  site: string,
  label: string,
  account: string | null = null,
  exclude: string | null = null,
): Entry | null {
  for (const x of entries) {
    if (
      labels.isLive(x) && x.site === site && x.label === label && x.id !== exclude && sameAccount(x.account, account)
    ) return x;
  }
  return null;
}

export const howToChoose = (site: string) =>
  `say which: keystand get ${site} --id <key_id>, or --label <label>, or narrow it with --perm/--scope ` +
  `(keystand list --json shows them)`;

function pyQ(s: string): string {
  return s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

/** The process env a store may see: only its allowlisted auth variables, read one by one (a compiled binary may
 * read only the variables its profile names, so the whole environment can't be listed). */
export function storeEnv(registry: Record<string, typeof Store>): Record<string, string> {
  try {
    return Deno.env.toObject();
  } catch { /* baked --allow-env=<list>: read the names one by one */ }
  const out: Record<string, string> = {};
  for (const cls of Object.values(registry)) {
    for (const k of cls.authEnv) {
      try {
        const v = Deno.env.get(k);
        if (v !== undefined) out[k] = v;
      } catch { /* not in this binary's allowlist */ }
    }
  }
  return out;
}

/** One pointer's identity for sets: Python's (store, loc) tuple. */
/** A store that took the secret but not its id part: the same kind and fix, in words that say which half failed. */
export function partError(name: string, x: StoreError | InvalidIdent): StoreError {
  const kind = x instanceof StoreError ? x.kind : "invalid";
  return new StoreError(
    `${name}: the key's id part couldn't be stored beside it (${kind}), so the key isn't kept there`,
    {
      kind,
      fix: x instanceof StoreError ? x.fix : null,
    },
  );
}

export const ptrKey = (store: unknown, loc: unknown) => `${store}\u0000${loc}`;

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
