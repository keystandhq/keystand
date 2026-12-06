// Stores: where a key LIVES (kgstores/stores.py). Generic parts: detection (which stores a repo uses), certainty
// matching, and the store side of `keystand where` (one key, or a whole repo).
//
// Certainty (best first): fingerprint (value readable, hash equal), digest (the store's own digest equals ours;
// verified schemes only), delivery (Keystand's ledger pointer for this place, not changed since our write), name+date
// (name present, updated within 10 minutes of the key's creation; no pointer), none. Rotation writes only to
// CONFIRMED places (fingerprint, digest, delivery).
//
// Nothing here prints or stores a value: values are read into `Secret`s, hashed in memory and dropped.
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { InvalidIdent, valid } from "../core/idents.ts";
import { join, resolve } from "../core/path.ts";
import {
  type HeldRow,
  type KeyCtx,
  NotSupported,
  type Pointer,
  type Secret,
  type Store,
  StoreError,
} from "./stores/base.ts";
import { STORES } from "./stores/registry.ts";
import * as project from "./projectscan.ts";

export type Entry = Record<string, any>;

export const CERTAINTY = ["fingerprint", "digest", "delivery", "name+date", "none"];
export const CONFIRMED = ["fingerprint", "digest", "delivery"];
export const SLACK = 2 * 60 * 1000;
export const NEAR = 10 * 60 * 1000;
export const MAX_READ = 256 * 1024;
// options a store needs before it can list (else: "detected, not set up")
export const REQUIRED: Record<string, string[]> = {
  fly: ["app"],
  wrangler: ["worker"],
  vercel: ["project"],
  "gh-secret": ["repo"],
  supabase: ["project_ref"],
  firebase: ["project"],
  railway: ["service"],
  render: ["service_id"],
  doppler: ["project", "config"],
  infisical: ["project_id", "environment"],
};

/** What `where` needs from src/helper/flow.ts Flow (structural, so tests can pass a small fake). */
export interface FlowLike {
  home: string;
  cfg: any;
  registry?: Record<string, typeof Store>;
  ledger: {
    load(): Promise<Entry[]>;
    get(id: string): Promise<Entry | null>;
    update(id: string, fn: (e: Entry) => void): Promise<Entry>;
  };
  openStore(name: string, opts?: Record<string, any> | null, scope?: Record<string, any> | null): Store;
  ctx(e: Entry, proj?: any, varName?: string | null): KeyCtx;
  readAny(e: Entry, prefer?: string[]): Promise<[Secret | null, Array<[Pointer, StoreError]>]>;
  describe(p: Pointer): string;
}

/** datetime.fromisoformat(str(s).replace("Z", "+00:00")) as epoch ms; naive times are UTC (as Python's ts()). */
export function ts(s: unknown): number | null {
  if (s === null || s === undefined) return null;
  const m = String(s).replace("Z", "+00:00").match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d{1,6}))?)?)?)?([+-]\d{2}:?\d{2}(?::?\d{2})?)?$/,
  );
  if (!m) return null;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"].map(Number);
  const frac = m[7] ? Number(m[7].padEnd(6, "0")) / 1000 : 0;
  let t = Date.UTC(y, mo - 1, d, h, mi, se) + frac;
  const chk = new Date(Date.UTC(y, mo - 1, d));
  if (chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) return null;
  if (m[8]) {
    const z = m[8].replaceAll(":", "");
    const sign = z[0] === "-" ? -1 : 1;
    t -= sign * ((Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5))) * 60 + Number(z.slice(5, 7) || 0)) * 1000;
  }
  return t;
}

export function rank(c: unknown): number {
  const i = CERTAINTY.indexOf(c as string);
  return i >= 0 ? i : CERTAINTY.length;
}

export function confirmed(c: unknown): boolean {
  return CONFIRMED.includes(c as string);
}

// ---------------- detection ----------------
async function readSmall(f: string): Promise<string | null> {
  return await project.readSmall(f, MAX_READ);
}

function jsonPath(text: string | null, path: string): string | null {
  let d: any;
  try {
    d = JSON.parse(text || "");
  } catch {
    try { // jsonc: drop // comments, then retry
      d = JSON.parse((text || "").replace(/^\s*\/\/.*$/gm, ""));
    } catch {
      return null;
    }
  }
  for (const part of path.split(".")) {
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    d = d[part];
  }
  return typeof d === "string" ? d : null;
}

const asList = (x: unknown): string[] => Array.isArray(x) ? x : [x as string];
const toRe = (pat: string | RegExp, flags: string) => new RegExp(typeof pat === "string" ? pat : pat.source, flags);

async function optValue(root: string, spec: [string | string[], string, string | RegExp]): Promise<string | null> {
  const [files, kind, pat] = spec;
  for (const fn of asList(files)) {
    const text = await readSmall(join(root, fn));
    if (text === null) continue;
    let v: string | null;
    if (kind === "re") {
      const m = text.match(toRe(pat, "m"));
      v = m ? m[1] ?? null : null;
    } else if (kind === "json") {
      v = jsonPath(text, String(pat));
    } else { // "text": the whole (stripped) file, if it matches pat
      v = text.trim();
      v = toRe(`^(?:${typeof pat === "string" ? pat : pat.source})$`, "").test(v) ? v : null;
    }
    if (v !== null && valid("name", v)) return v;
  }
  return null;
}

const isFile = async (p: string) => (await fs.stat(p))?.isFile ?? false;
const isDir = async (p: string) => (await fs.stat(p))?.isDir ?? false;

export interface Detected {
  store: string;
  why: string | null;
  opts: Record<string, any>;
  names?: string[];
  files?: string[];
  hint_only?: boolean;
  refs?: number;
}

/** [{store, why, opts}] from every store's detectRules. */
export async function detectTable(root: string, stores: Record<string, typeof Store> = STORES): Promise<Detected[]> {
  fs.allow(resolve(root));
  const out: Detected[] = [];
  for (const [name, cls] of Object.entries(stores)) {
    for (const rule of cls.detectRules ?? []) {
      let hit: string | null = null;
      for (const f of asList(rule.file)) {
        if (f && await isFile(join(root, f))) {
          hit = f;
          break;
        }
      }
      if (!hit && rule.dir && await isDir(join(root, rule.dir))) hit = rule.dir;
      if (!hit) continue;
      const opts: Record<string, string> = {};
      for (const [k, spec] of Object.entries(rule.opts ?? {})) {
        const v = await optValue(root, spec as any);
        if (v) opts[k] = v;
      }
      out.push({ store: name, why: rule.why || hit, opts });
      break;
    }
  }
  return out;
}

const WF_SECRET = /\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;
const WF_ENV = /^\s*environment:\s*(?:\n\s+name:\s*)?['"]?([a-z][a-z0-9_-]{0,39})['"]?\s*$/gm;
const sortU = (xs: Iterable<string>) => [...new Set(xs)].sort();

/** Repo-level Actions secrets, environment secrets (jobs with `environment:`) and Dependabot secrets. */
export async function detectGithub(root: string, repo: string | null = null): Promise<Detected[]> {
  fs.allow(resolve(root));
  const out: Detected[] = [];
  const wf = join(root, ".github", "workflows");
  const names = new Set<string>(), envs = new Set<string>();
  if (await isDir(wf)) {
    const files = [...await fs.list(wf, ".yml"), ...await fs.list(wf, ".yaml")].map((n) => join(wf, n)).sort();
    for (const f of files) {
      const t = (await readSmall(f)) ?? "";
      for (const m of t.matchAll(WF_SECRET)) names.add(m[1]);
      for (const m of t.matchAll(WF_ENV)) envs.add(m[1]);
    }
  }
  const base: Record<string, any> = repo ? { repo } : {};
  if (names.size) {
    out.push({
      store: "gh-secret",
      why: "${{ secrets.* }} in .github/workflows",
      opts: { ...base },
      names: sortU(names),
    });
    for (const e of sortU(envs)) {
      out.push({
        store: "gh-secret",
        why: `jobs with environment: ${e}`,
        opts: { ...base, env: e },
        names: sortU(names),
      });
    }
  }
  for (const n of ["dependabot.yml", "dependabot.yaml"]) {
    const t = await readSmall(join(root, ".github", n));
    if (t && new RegExp(WF_SECRET.source).test(t)) {
      out.push({
        store: "gh-secret",
        why: `.github/${n} registries`,
        opts: { ...base, app: "dependabot" },
        names: sortU([...t.matchAll(WF_SECRET)].map((m) => m[1])),
      });
      break;
    }
  }
  return out;
}

export const COMPOSE = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];
const SSM_RE = /\$\{ssm(?:\([a-z0-9-]*\))?:([^}\s]+)\}|\{\{resolve:ssm(?:-secure)?:([^}:\s]+)/g;
const SM_RE = /\{\{resolve:secretsmanager:([^}:\s]+)|secretsmanager:([A-Za-z0-9/_+=.@-]+)/g;

/** docker-compose env_file entries; AWS SSM / Secrets Manager references (hints only). */
export async function detectMisc(root: string): Promise<Detected[]> {
  fs.allow(resolve(root));
  const out: Detected[] = [];
  for (const n of COMPOSE) {
    const t = await readSmall(join(root, n));
    if (t === null) continue;
    const files = [
      ...[...t.matchAll(/env_file:[ \t]*\[?[ \t]*['"]?([A-Za-z0-9_.][A-Za-z0-9_./-]*)/g)].map((m) => m[1]),
      ...[...t.matchAll(/^\s*-\s*['"]?(\.?[A-Za-z0-9_./-]*\.env[A-Za-z0-9_.-]*)['"]?\s*$/gm)].map((m) => m[1]),
    ];
    if (files.length || t.includes("env_file")) {
      out.push({
        store: "env",
        why: `${n} env_file`,
        opts: {},
        files: sortU(files.filter((f) => !f.includes(".."))).slice(0, 10),
      });
    }
    break;
  }
  const refs: Array<[string, string]> = [];
  for (const n of ["serverless.yml", "serverless.yaml", "template.yaml", "template.yml", "samconfig.toml"]) {
    const t = await readSmall(join(root, n));
    if (t) {
      for (const m of t.matchAll(SSM_RE)) refs.push(["ssm", m[1] || m[2] || ""]);
      for (const m of t.matchAll(SM_RE)) refs.push(["secretsmanager", m[1] || m[2] || ""]);
      if (refs.length) {
        out.push({
          store: "aws-sm",
          why: `${n}: ${sortU(refs.map(([k]) => k)).join(", ")} references`,
          opts: {},
          hint_only: true,
          refs: refs.length,
        });
        break;
      }
    }
  }
  return out;
}

/** Every store the repo uses: project markers (vaults/deploy targets of `keystand init`), the store tables, GitHub
 * (repo/env/dependabot) and misc hints. One row per (store, options). */
export async function detect(
  root: string,
  sc: project.ProjectScan | null = null,
  repo: string | null | undefined = undefined,
): Promise<Detected[]> {
  sc ??= await project.scan(root);
  const rows: Detected[] = [];
  for (const [name, m] of Object.entries(sc.markers ?? {})) {
    if (name === "gh-secret") continue;
    rows.push({ store: name, why: m.why ?? null, opts: { ...(m.opts ?? {}) } });
  }
  const seen = new Set(rows.map((r) => r.store));
  rows.push(...(await detectTable(root)).filter((r) => !seen.has(r.store)));
  rows.push(...await detectGithub(root, repo !== undefined && repo !== null ? repo : await project.githubRepo(root)));
  rows.push(...await detectMisc(root));
  if ((sc.env_files ?? []).length && !rows.some((r) => r.store === "env")) {
    rows.push({ store: "env", why: ".env files", opts: {} });
  }
  return rows;
}

// ---------------- matching ----------------
const isStoreErr = (x: unknown) => x instanceof StoreError || x instanceof InvalidIdent;

/** How sure we are that `row` (from store.listHeld) is this ledger key. Values only in memory. */
export async function certainty(
  store: Store,
  row: HeldRow,
  entry: Entry,
  ptr: Pointer | null = null,
  secretOf: ((e: Entry) => Promise<Secret | null>) | null = null,
): Promise<string> {
  const lb = store.cls.listBy;
  if (lb === "value") {
    let v: Secret | null = null;
    try {
      v = await store.heldSecret(row);
    } catch {
      v = null; // StoreError, NotSupported, InvalidIdent, OSError, KeyError in Python
    }
    if (v !== null) return (await v.sha256()) === entry.sha256 ? "fingerprint" : "none";
  }
  if (row.digest && store.cls.digestVerified && secretOf !== null) {
    const s = await secretOf(entry);
    if (s !== null) {
      let ours: string | null = null;
      try {
        ours = await store.digest(s);
      } catch (x) {
        if (!(x instanceof NotSupported)) throw x;
      }
      if (ours) return fp_same(String(ours).toLowerCase(), String(row.digest).toLowerCase()) ? "digest" : "none";
    }
  }
  const upd = ts(row.updated);
  if (ptr !== null) {
    const ours = ts(ptr.at);
    if (upd !== null && ours !== null && upd > ours + SLACK) return "none"; // changed after Keystand's write
    return "delivery";
  }
  if (upd !== null) {
    const times = [ts(entry.createdAt), ...(entry.pointers ?? []).map((p: Pointer) => ts(p?.at))];
    if (times.some((t) => t !== null && Math.abs(upd - t) <= NEAR)) return "name+date";
  }
  return "none";
}

function fp_same(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

export function ptrName(p: Pointer | Entry): string {
  if (p.name) return p.name;
  const loc = String(p.loc ?? "");
  return loc.slice(loc.lastIndexOf(":") + 1);
}

/** Does this pointer name the same place as a detected target (same store, same scope options)? */
export function ptrMatchesTarget(p: Pointer | Entry, storeName: string, opts: Record<string, any>): boolean {
  if (p.store !== storeName) return false;
  const sc = p.scope || {};
  return Object.entries(opts).every(([k, v]) => k.startsWith("_") || !(k in sc) || sc[k] === v);
}

/** What `where` needs from the caller: a Flow (stores with the global config's options and auth), the ledger
 * entries, and a cache of recovered key values (read once, in memory). */
export class Ctx {
  flow: FlowLike;
  proj: any;
  entries: Entry[];
  private secrets = new Map<string, Secret | null>();

  constructor(flow: FlowLike, entries: Entry[], proj: any = null) {
    this.flow = flow;
    this.proj = proj; // flow.Project of the folder we run in: .env pointers are readable only inside it
    this.entries = entries.filter((e) =>
      e && typeof e === "object" && !Array.isArray(e) && valid("key_id", e.id ?? "")
    );
  }

  get registry(): Record<string, typeof Store> {
    return this.flow.registry ?? STORES;
  }

  async secretOf(e: Entry): Promise<Secret | null> {
    if (!this.secrets.has(e.id)) {
      try {
        this.secrets.set(e.id, (await this.flow.readAny(e))[0]);
      } catch (x) {
        if (!isStoreErr(x)) throw x;
        this.secrets.set(e.id, null);
      }
    }
    return this.secrets.get(e.id)!;
  }

  store(name: string, opts: Record<string, any> | null = null, scope: Record<string, any> | null = null): Store {
    return this.flow.openStore(name, opts, scope);
  }
}

function after(h: Store, ptr: Pointer | null = null): Record<string, any> {
  try {
    return h.afterUpdate(ptr);
  } catch (x) {
    if (!isStoreErr(x)) throw x;
    return { kind: h.cls.after, command: null, note: h.cls.afterNote || null, can_redeploy: false };
  }
}

const errStr = (x: unknown) => (x as Error).message;

/** One ledger delivery, checked live where possible. Returns a place (no values). */
export async function verifyPointer(
  cx: Ctx,
  e: Entry,
  p: Pointer,
  liveRows: HeldRow[] | null = null,
): Promise<Record<string, any>> {
  const name = p.store;
  const place: Record<string, any> = {
    store: name,
    name: ptrName(p),
    where: cx.flow.describe(p),
    source: "ledger",
    key_id: e.id,
    at: p.at ?? null,
    certainty: "delivery",
    checked: false,
    pointer: p,
  };
  if (!(name in cx.registry)) {
    Object.assign(place, { certainty: "none", error: "unknown store" });
    return place;
  }
  let h: Store;
  try {
    h = cx.store(name, null, p.scope ?? null);
  } catch (x) {
    if (!isStoreErr(x)) throw x;
    place.error = errStr(x);
    return place;
  }
  place.after = after(h, p);
  if (h.caps.read) {
    let ctx: KeyCtx | null;
    try {
      ctx = cx.flow.ctx(e, cx.proj);
    } catch {
      ctx = null; // KeyError / InvalidIdent in Python
    }
    try {
      const v = await h.read(p, ctx);
      place.checked = true;
      place.certainty = (await v.sha256()) === e.sha256 ? "fingerprint" : "none";
      if (place.certainty === "none") place.note = "holds a different value now";
    } catch (x) {
      if (x instanceof NotSupported) { /* can't read after all */ }
      else if (isStoreErr(x)) {
        if ((x as any).kind === "not_found") Object.assign(place, { checked: true, certainty: "none", note: "gone" });
        else place.error = errStr(x);
      } else throw x;
    }
    return place;
  }
  let rows: HeldRow[];
  try {
    rows = liveRows ?? await h.listHeld();
  } catch (x) {
    if (x instanceof NotSupported) {
      place.note = "this store can't list; trusting Keystand's delivery record";
      return place;
    }
    if (!isStoreErr(x)) throw x;
    place.error = errStr(x);
    return place;
  }
  const row = rows.find((r) => r.name === place.name);
  place.checked = true;
  if (!row) Object.assign(place, { certainty: "none", note: "gone" });
  else {
    place.certainty = await certainty(h, row, e, p, (x) => cx.secretOf(x));
    place.updated = row.updated ?? null;
    if (place.certainty === "none") place.note = "changed after Keystand wrote it";
  }
  return place;
}

/** Ledger deliveries for one key, each checked live where the store allows (the local scan is the caller's). */
export async function whereKey(cx: Ctx, e: Entry): Promise<{ places: Record<string, any>[]; pending: Entry[] }> {
  const places = [];
  for (const p of e.pointers ?? []) places.push(await verifyPointer(cx, e, p));
  const pending = (e.pending ?? []).map((x: Entry) => ({
    op: x.op ?? null,
    store: x.store ?? null,
    error: x.error ?? null,
  }));
  return { places, pending };
}

export function recipeNames(recipes: Record<string, any> | null | undefined, site: unknown): Set<string> {
  const r = (recipes ?? {})[site as string] || {};
  return new Set([r.envVar, ...(r.envAliases || [])].filter((v) => typeof v === "string"));
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function dropNull(o: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined) out[k] = v;
  return out;
}

/** Every key name the repo needs or has -> each store -> ledger key with certainty, or unknown copy. */
export async function whereRepo(
  cx: Ctx,
  root: string,
  recipes: Record<string, any> | null = null,
  sc: project.ProjectScan | null = null,
  repo: string | null | undefined = undefined,
  globalOpts: ((name: string) => Record<string, any>) | null = null,
): Promise<{ names: Record<string, any[]>; stores: Record<string, any>[]; needed: string[] }> {
  fs.allow(resolve(root));
  root = await fs.realPath(root);
  fs.allow(root);
  sc ??= await project.scan(root);
  // names that look like keys (not PORT, HOSTNAME, ...), plus every workflow secret
  const needed = new Set<string>();
  for (const v of Object.keys(sc.vars ?? {})) {
    if (project.KEYISH.test(v) || Object.keys(recipes ?? {}).some((s) => recipeNames(recipes, s).has(v))) {
      needed.add(v);
    }
  }
  for (const v of Object.keys(sc.workflow_vars ?? {})) needed.add(v);
  const targets = await detect(root, sc, repo);
  const names: Record<string, any[]> = {};
  const storesOut: Record<string, any>[] = [];
  const bySha = new Map<string, Entry>();
  for (const e of cx.entries) if (e.sha256) bySha.set(e.sha256, e);
  const add = (name: string, item: Record<string, any>) => (names[name] ??= []).push(item);

  for (const t of targets) {
    const hname = t.store;
    const cls = cx.registry[hname];
    const info: Record<string, any> = { store: hname, why: t.why ?? null, options: { ...t.opts } };
    if (t.hint_only || !cls) {
      info.state = "hint";
      storesOut.push(info);
      continue;
    }
    const opts: Record<string, any> = {
      ...(globalOpts ? globalOpts(hname) : {}),
      ...t.opts,
      _root: root,
      _names: sortU([...needed, ...(t.names ?? [])]),
    };
    const missing = (REQUIRED[hname] ?? []).filter((o) => !opts[o]);
    if (missing.length) {
      Object.assign(info, {
        state: "not set up",
        next: `set ${
          missing.join(", ")
        } (.keystand.json store_options.${hname} or ~/.keystand/config.json stores.${hname})`,
      });
      storesOut.push(info);
      continue;
    }
    let h: Store;
    let rows: HeldRow[] | null;
    try {
      h = cx.store(hname, opts);
      rows = await h.listHeld();
    } catch (x) {
      if (x instanceof NotSupported) {
        info.state = "can't list";
        rows = null;
        h = cx.store(hname, opts);
      } else if (isStoreErr(x)) {
        Object.assign(info, { state: "unavailable", error: errStr(x), next: (x as any).fix ?? null });
        storesOut.push(info);
        continue;
      } else throw x;
    }
    info.after = after(h);
    const target = h.targetLabel();
    if (rows === null) { // can't list: only Keystand's own delivery records
      for (const e of cx.entries) {
        for (const p of e.pointers ?? []) {
          if (ptrMatchesTarget(p, hname, t.opts)) {
            add(ptrName(p), {
              store: hname,
              target,
              key_id: e.id,
              label: e.label ?? null,
              site: e.site ?? null,
              status: e.status ?? null,
              certainty: "delivery",
              note: "this store can't list; Keystand's delivery record",
            });
          }
        }
      }
      storesOut.push(info);
      continue;
    }
    Object.assign(info, { state: "listed", count: rows.length });
    storesOut.push(info);
    for (const row of rows) {
      const name = row.name;
      if (typeof name !== "string" || !NAME_RE.test(name)) continue;
      let best: [Entry, string] | null = null;
      if (h.cls.listBy === "value") {
        let v: Secret | null = null;
        try {
          v = await h.heldSecret(row);
        } catch {
          v = null;
        }
        const e = v !== null ? bySha.get(await v.sha256()) : undefined;
        if (e) best = [e, "fingerprint"];
      }
      if (best === null) {
        const cands: Array<[number, string, Entry, string]> = [];
        for (const e of cx.entries) {
          const p = (e.pointers ?? []).find((p: Pointer) =>
            ptrMatchesTarget(p, hname, t.opts) && ptrName(p) === name
          ) ??
            null;
          if (p || e.var === name || recipeNames(recipes, e.site).has(name)) {
            if (h.cls.listBy === "value") continue; // value readable and no ledger key has it
            const c = await certainty(h, row, e, p, (x) => cx.secretOf(x));
            if (c !== "none") cands.push([rank(c), e.createdAt || "", e, c]);
          }
        }
        if (cands.length) {
          cands.sort((a, b) => (a[1] > b[1] ? -1 : a[1] < b[1] ? 1 : 0)); // newest first,
          cands.sort((a, b) => a[0] - b[0]); // then best certainty (stable)
          best = [cands[0][2], cands[0][3]];
        }
      }
      const item: Record<string, any> = { store: hname, target, file: row.file, updated: row.updated };
      if (best) {
        const [e, c] = best;
        Object.assign(item, { key_id: e.id, label: e.label, site: e.site, status: e.status, certainty: c });
      } else {
        Object.assign(item, {
          key_id: null,
          certainty: "none",
          note: "unknown copy (not a ledger key, or can't tell)",
        });
      }
      add(name, dropNull(item));
    }
  }
  for (const n of sortU(needed)) names[n] ??= [];
  const sorted: Record<string, any[]> = {};
  for (const k of Object.keys(names).sort()) sorted[k] = names[k];
  return { names: sorted, stores: storesOut, needed: sortU(needed) };
}
