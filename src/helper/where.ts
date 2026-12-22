// `keystand where` (kgstores/where.py): everywhere a key is (ledger deliveries checked live, store listings, a local
// scan), or, with --repo, every key name a repo needs/has mapped to stores and ledger keys.
//
// Output (keystand.where/2) carries store names, item names, paths, line numbers, variable names, key ids and
// certainties. Never a value, never matched text. Paths are output only: nothing found here is written to the ledger
// (only fingerprints are backfilled, which are keyed hashes).
// deno-lint-ignore-file no-explicit-any
import { valid } from "../core/idents.ts";
import { ID_REF_RE, resolveId } from "../core/labels.ts";
import { pyRepr } from "../core/pyrepr.ts";
import * as fp from "./fingerprint.ts";
import { Project } from "./flow.ts";
import * as sc from "./scan.ts";
import * as sv from "./storeview.ts";
import { StoreError } from "./stores/base.ts";
import { InvalidIdent } from "../core/idents.ts";

export const SCHEMA = "keystand.where/2";
export const LIVE = ["active", "retiring"];

type Entry = sv.Entry;
type Hit3 = [Entry | null, string | null, Entry[]];

/** [entry, null, hits] for an id / unique id prefix / label; else [null, problem, candidates]. */
export function resolve(entries: Entry[], ref: unknown): Hit3 {
  if (typeof ref === "string" && ID_REF_RE.test(ref)) {
    const r = resolveId(entries, ref);
    if (r[0] || r[2].length > 1) return r;
  }
  let hits = entries.filter((x) => x && typeof x === "object" && !Array.isArray(x) && x.label === ref);
  const live = hits.filter((x) => LIVE.includes(x.status));
  hits = live.length ? live : hits;
  if (hits.length === 1) return [hits[0], null, hits];
  if (hits.length > 1) {
    return [null, `${hits.length} keys are labelled ${ref}; give the key id (keystand list --label ${ref})`, hits];
  }
  // a site name (`keystand check deepgram`): its one live key; several -> the candidates, never a pick
  const bySite = entries.filter((x) =>
    x && typeof x === "object" && !Array.isArray(x) && x.site === ref && LIVE.includes(x.status)
  );
  if (bySite.length === 1) return [bySite[0], null, bySite];
  if (bySite.length > 1) {
    return [null, `${bySite.length} live ${ref} keys; give the key id or label (keystand list)`, bySite];
  }
  return [null, `no key ${pyRepr(ref)} in the ledger (an id, a unique id prefix, or a label: keystand list)`, []];
}

/** Add a fingerprint to rows that lack one, reading the value from the recovery store / pointers in memory.
 * Returns counts only. */
export async function backfill(
  fl: sv.FlowLike,
  entries: Entry[] | null = null,
): Promise<{ done: number; skipped: number; failed: number; error?: string }> {
  let done = 0, skipped = 0, failed = 0;
  const store = fp.storeFor(fl.home);
  try {
    await store.get();
  } catch (x) {
    return { done: 0, skipped: 0, failed: 0, error: (x as Error).message };
  }
  for (const e of entries ?? await fl.ledger.load()) {
    if (
      !e || typeof e !== "object" || Array.isArray(e) || e.fingerprint || !valid("key_id", e.id ?? "") || !e.sha256
    ) continue;
    if (!["active", "retiring", "invalid", "orphan"].includes(e.status)) {
      skipped += 1;
      continue;
    }
    let s = null;
    try {
      s = (await fl.readAny(e))[0];
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
    }
    if (s === null) {
      failed += 1;
      continue;
    }
    const fpv = await store.fingerprint(s);
    await fl.ledger.update(e.id, (x) => {
      x.fingerprint = fpv;
    });
    done += 1;
  }
  return { done, skipped, failed };
}

async function salt(fl: sv.FlowLike): Promise<Uint8Array | null> {
  try {
    return await fp.storeFor(fl.home).get(false);
  } catch {
    return null;
  }
}

export interface ScanOpts {
  repo?: string | null;
  home?: string | null;
  git?: boolean;
  extra?: string[];
  exclude?: string[];
  gitRun?: sc.GitRun;
}

export async function localScan(fl: sv.FlowLike, entries: Entry[], o: ScanOpts = {}): Promise<sc.Report> {
  const s = await salt(fl);
  const scanner = new sc.Scanner(entries.map((e) => new sc.Target(e, s)), {
    home: o.home ?? null,
    extraPaths: o.extra ?? [],
    exclude: o.exclude ?? [],
  });
  if (o.repo) {
    await scanner.scanRepo(o.repo);
    if (o.git ?? true) await scanner.scanGitHistory(o.repo, o.gitRun);
  }
  await scanner.scanHome();
  return scanner.report();
}

function cleanPlace(p: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(p)) if (k !== "pointer") out[k] = v;
  return out;
}

export interface WhereOpts extends ScanOpts {
  recipes?: Record<string, any> | null;
  scan?: boolean;
  cwd?: string | null;
}

function cwd(): string {
  return Deno.cwd();
}

export async function whereKey(fl: sv.FlowLike, entry: Entry, o: WhereOpts = {}): Promise<Record<string, any>> {
  const repo = o.repo ?? null;
  const proj = await Project.at(fl.cfg, { start: repo || o.cwd || cwd() });
  const cx = new sv.Ctx(fl, await fl.ledger.load(), proj);
  const out: Record<string, any> = {
    schema: SCHEMA,
    mode: "key",
    key_id: entry.id,
    label: entry.label ?? null,
    site: entry.site ?? null,
    status: entry.status ?? null,
    hint: entry.hint ?? null,
    fingerprint: !!entry.fingerprint,
  };
  const r = await sv.whereKey(cx, entry);
  out.places = r.places.map(cleanPlace);
  out.pending = r.pending;
  if (repo) {
    const rr = await sv.whereRepo(cx, repo, o.recipes ?? null);
    const names = new Set([entry.var, ...sv.recipeNames(o.recipes, entry.site)]);
    const seen = new Set(out.places.map((p: any) => `${p.store}\u0000${p.name}`));
    for (const [name, items] of Object.entries(rr.names)) {
      for (const it of items) {
        if (seen.has(`${it.store}\u0000${name}`) && it.key_id === entry.id) continue;
        if (it.key_id === entry.id || ((it.key_id === undefined || it.key_id === null) && names.has(name))) {
          out.places.push({
            store: it.store,
            name,
            where: it.target ?? null,
            source: "listing",
            key_id: it.key_id ?? null,
            certainty: it.certainty ?? null,
            updated: it.updated ?? null,
            ...(it.note ? { note: it.note } : {}),
          });
        }
      }
    }
    out.repo = { root: repo, stores: rr.stores };
  }
  if (o.scan ?? true) out.scan = await localScan(fl, [entry], o);
  return out;
}

export async function whereRepo(fl: sv.FlowLike, root: string, o: WhereOpts = {}): Promise<Record<string, any>> {
  const entries = await fl.ledger.load();
  const cx = new sv.Ctx(fl, entries);
  const r = await sv.whereRepo(cx, root, o.recipes ?? null);
  const out: Record<string, any> = {
    schema: SCHEMA,
    mode: "repo",
    root,
    needed: r.needed,
    names: r.names,
    stores: r.stores,
  };
  if (o.scan ?? true) {
    const live = cx.entries.filter((e) => LIVE.includes(e.status));
    const rep = await localScan(fl, live, { ...o, repo: root });
    for (const h of rep.hits) {
      if (h.kind === "repo" && h.var) {
        (out.names[h.var] ??= []).push({
          store: "file",
          path: h.path,
          line: h.line,
          key_id: h.key_id,
          certainty: "fingerprint",
        });
      }
    }
    out.scan = rep;
  }
  return out;
}

export function summary(places: Record<string, any>[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const p of places) {
    const k = p.certainty || "none";
    c[k] = (c[k] ?? 0) + 1;
  }
  return c;
}

/** Python f-string of a value: None for null/undefined. */
const s = (v: unknown) => (v === null || v === undefined ? "None" : String(v));

export function textKey(r: Record<string, any>): string[] {
  const L = [`${s(r.key_id)}  ${r.label || "(no label)"}  ${s(r.site)}  ${s(r.status)}  ${r.hint || ""}`];
  if (!r.places.length && !r.pending.length) L.push("  (no deliveries recorded)");
  for (const p of r.places) {
    const mark = sv.confirmed(p.certainty) ? "✓" : p.certainty === "name+date" ? "?" : "✗";
    const checked = "checked" in p ? p.checked : true;
    L.push(
      `  ${mark} ${p.where || p.store}  [${s(p.certainty)}` + (checked ? "" : ", not checked live") + "]" +
        (p.note ? `  (${p.note})` : "") + (p.error ? `  (${p.error})` : ""),
    );
  }
  for (const x of r.pending) L.push(`  … pending ${s(x.op)} -> ${s(x.store)} (${s(x.error)})`);
  L.push(...textScan(r.scan));
  return L;
}

export function textScan(r: sc.Report | null | undefined): string[] {
  if (!r) return [];
  const L: string[] = [];
  for (const h of r.hits) L.push(`  found  ${h.path}:${h.line}` + (h.var ? `  ${h.var}` : "") + `  (${h.key_id})`);
  for (const u of r.unreadable) L.push(`  ${u.error}: ${u.path} (${s(u.why)})`);
  for (const f of r.findings) L.push(`  cleanup: ${f.finding} at ${f.path}:${f.line} (${f.key_id}): ${f.advice}`);
  L.push(
    `  (scanned ${r.files} files` +
      (r.unreadable.length ? "; some places couldn't be read, so this list may be incomplete)" : ")"),
  );
  return L;
}

export function textRepo(r: Record<string, any>): string[] {
  const L = [`repo ${r.root}`];
  for (const h of r.stores) {
    L.push(
      `  store ${h.store}: ${s(h.state)}` + ("count" in h ? ` ${h.count} name(s)` : "") + (h.why ? ` (${h.why})` : "") +
        (h.next ? ` -> ${h.next}` : "") + (h.error ? `  [${h.error}]` : ""),
    );
  }
  for (const [name, items] of Object.entries(r.names as Record<string, any[]>)) {
    if (!items.length) {
      L.push(`  ${name}: needed, not found in any store`);
      continue;
    }
    for (const it of items) {
      const where = (it.path && `${it.path}:${it.line}`) || `${it.store} ${it.target || ""}`.trim();
      const who = it.key_id ? `${it.key_id} (${it.label || it.site || ""})` : "unknown copy";
      L.push(`  ${name}: ${where} -> ${who} [${s(it.certainty)}]`);
    }
  }
  L.push(...textScan(r.scan));
  return L;
}
