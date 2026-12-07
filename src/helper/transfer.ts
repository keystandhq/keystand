// `keystand copy`: the port of kgstores/transfer.py. Copy (or, with --migrate, move) keys between stores through the
// store adapters (docs/onboarding-init.md section 4).
// - values are read into Secrets through an adapter (a .env file through the env store's heldSecret, a vault through
//   its pointer), checked against the ledger's sha256 where Keystand knows the key, handed to the target adapter and
//   dropped; never printed, logged, put in argv or a child's env;
// - a plan (names, stores, tracked or not) is all a dry run shows; nothing happens without confirmation;
// - untracked keys (a .env line Keystand didn't make) need a human at a TTY, or --include-untracked with --yes; they
//   are recorded as `imported` (recovery store first, like `import`) with an env pointer for the line they came from;
// - --migrate removes the source only after the target is verified (read back and hashed, or the store's verified
//   digest), and only through the source adapter's delete (marker + id, a .env line whose value still hashes to the
//   ledger's sha256, a Doppler secret that still matches);
// - the recovery store is never a migrate source; a key is never copied onto the store it comes from.
// deno-lint-ignore-file no-explicit-any
import { join } from "../core/path.ts";
import * as config from "../core/config.ts";
import * as facts from "../core/facts.ts";
import { InvalidIdent, valid } from "../core/idents.ts";
import { human } from "../core/result.ts";
import { type Entry, type Flow, Project } from "./flow.ts";
import { type Pointer, pointer, type Secret, StoreError } from "./stores/base.ts";
import { resolve as resolveRef } from "./where.ts";

type Obj = Record<string, any>;
export const SCHEMA = "keystand.copy/1";
const KEYISH = /(?:KEY|TOKEN|SECRET|PASSWORD)/;
const LIVE = ["active", "retiring", "invalid", "orphan"];

async function envRows(fl: Flow, proj: Project): Promise<Obj[]> {
  if (!proj.root) throw new StoreError("env: no project here (run inside the project folder)", { kind: "unreachable" });
  return await fl.openStore("env", { _root: proj.root }).listHeld();
}

function envSecret(fl: Flow, proj: Project, row: Obj): Promise<Secret> {
  return fl.openStore("env", { _root: proj.root }).heldSecret(row as any);
}

const bySha = (entries: Entry[], sha: string) =>
  entries.find((e) => e && typeof e === "object" && e.sha256 === sha && LIVE.includes(e.status)) ?? null;

function scopeMatch(p: Pointer, opts: Obj): boolean {
  const sc = p.scope ?? {};
  return Object.entries(opts ?? {}).every(([k, v]) => k.startsWith("_") || !(k in sc) || sc[k] === v);
}

/** The env pointer for VAR in `file` of this project (what the env store would have written). */
export async function envPointer(fl: Flow, e: Entry, proj: Project, varName: string, file: string): Promise<Pointer> {
  const p = new Project(proj.root, proj.id, join(proj.root!, file));
  const ctx = fl.ctx(e, p, varName);
  const scope = await (fl.openStore("env") as any).scope(ctx, join(proj.root!, file));
  const out = pointer("env", `env:${proj.id}:${varName}`, scope);
  out.name = varName;
  return out;
}

const fail = (error: string) => ({ items: [] as Obj[], skipped: [] as Obj[], error });

/** What a copy would do: {items, skipped, error}. Items carry names, key ids, stores and whether Keystand made the
 * key; never a value (the in-memory `sha` is dropped before output). */
export async function plan(fl: Flow, o: {
  src: string;
  dst: string;
  proj: Project;
  ref?: string | null;
  all?: boolean;
  varSites?: Record<string, string>;
  site?: string | null;
  to?: string | null;
  projectCfg?: Obj;
}): Promise<{ items: Obj[]; skipped: Obj[]; error: string | null }> {
  const { src, dst, proj } = o;
  const varSites = o.varSites ?? {};
  const items: Obj[] = [], skipped: Obj[] = [];
  if (src === dst && !o.to) return fail("--from and --to are the same store");
  for (const n of [src, dst]) if (!(n in fl.registry)) return fail(`unknown store ${n}`);
  if (!fl.registry[src].caps.read) return fail(`${src} can't be read back, so nothing can be copied from it`);
  const entries = await fl.ledger.load();
  if (src === "env") {
    let rows: Obj[];
    try {
      rows = await envRows(fl, proj);
    } catch (x) {
      if (x instanceof StoreError) return fail(x.message);
      throw x;
    }
    let want: string | null = null, wantSha: string | null = null;
    if (o.ref && !o.all) {
      if (valid("var", o.ref)) want = o.ref;
      else {
        const [e0, prob] = resolveRef(entries, o.ref);
        if (!e0) return fail(prob!);
        wantSha = e0.sha256 ?? null;
      }
    } else if (!o.all) return fail("name a key (id, label or VAR) or pass --all");
    for (const row of rows) {
      if (want && row.name !== want) continue;
      let s: Secret;
      try {
        s = await envSecret(fl, proj, row);
      } catch (x) {
        if (x instanceof StoreError || x instanceof InvalidIdent) continue;
        throw x;
      }
      if (!s.length) {
        skipped.push({ var: row.name, file: row.file, why: "empty value" });
        continue;
      }
      const sha = await s.sha256();
      if (wantSha && sha !== wantSha) continue;
      const e = bySha(entries, sha);
      const v = row.name;
      const it: Obj = {
        var: v,
        file: row.file,
        key_id: e ? e.id : sha.slice(0, 12),
        sha,
        site: e ? e.site : (o.site || varSites[v] || null),
        tracked: !!e,
      };
      if (!e) {
        if (o.all && !KEYISH.test(v) && !(v in varSites)) {
          skipped.push({ var: v, file: row.file, why: "doesn't look like a key; copy it by name to include it" });
          continue;
        }
        if (!it.site) {
          skipped.push({ var: v, file: row.file, why: "untracked and no recipe names it; pass --site to copy it" });
          continue;
        }
      }
      items.push(it);
    }
  } else {
    let sel: ((e: Entry, p: Pointer) => boolean) | null = null;
    if (o.ref && !o.all) {
      const ref = o.ref;
      if (valid("var", ref)) sel = (e, p) => (p.name || e.var) === ref;
      else {
        const [e0, prob] = resolveRef(entries, ref);
        if (!e0) return fail(prob!);
        sel = (e) => e.id === e0.id;
      }
    } else if (!o.all) return fail("name a key (id, label or VAR) or pass --all");
    const sopts: Obj = { ...fl.cfg.storeOpts(src), ...((o.projectCfg?.store_options ?? {})[src] ?? {}) };
    for (const e of entries) {
      if (!e || typeof e !== "object" || !LIVE.includes(e.status) || !valid("key_id", e.id ?? "")) continue;
      for (const p of e.pointers ?? []) {
        if (p?.store !== src || (src !== "env" && !scopeMatch(p, sopts))) continue;
        if (sel && !sel(e, p)) continue;
        items.push({ var: p.name || e.var, key_id: e.id, sha: e.sha256, site: e.site, tracked: true, loc: p.loc });
        break;
      }
    }
    if (!items.length && o.all) {
      skipped.push({ var: null, why: `Keystand tracks no key in ${src} (items it didn't make are never read)` });
    }
  }
  for (const it of items) {
    if (it.tracked) {
      const e = entries.find((x) => x.id === it.key_id)!;
      const held = (e.pointers ?? []).filter((p: Pointer) =>
        p.store === dst && (dst !== "env" || (p.scope ?? {}).project === proj.id)
      );
      it.action = held.length && !fl.registry[dst].caps.scoped_to_project ? "already" : "copy";
    } else it.action = "import";
  }
  return { items, skipped, error: null };
}

/** Items as shown (no sha). */
export const publicItems = (items: Obj[]) =>
  items.map((it) => Object.fromEntries(Object.entries(it).filter(([k]) => k !== "sha")));

/** "value" | "digest" | null: is the copy in `dst` this key? */
async function verify(fl: Flow, dst: string, ptr: Pointer, e: Entry, proj: Project, secret: Secret) {
  const cls = fl.registry[dst];
  const s = fl.openStore(dst, null, ptr.scope ?? null);
  if (cls.caps.read) {
    try {
      const got = await s.read(ptr, fl.ctx(e, proj));
      return (await got.sha256()) === e.sha256 ? "value" : null;
    } catch (x) {
      if (x instanceof StoreError || x instanceof InvalidIdent) return null;
      throw x;
    }
  }
  if (cls.listBy === "digest" && cls.digestVerified) {
    try {
      const want = await s.digest(secret);
      const rows = await s.listHeld();
      const name = ptr.name || e.var;
      return rows.some((r: any) => r.name === name && r.digest === want) ? "digest" : null;
    } catch (x) {
      if (x instanceof StoreError || x instanceof InvalidIdent) return null;
      throw x;
    }
  }
  return null;
}

const msg = (x: unknown) => String((x as Error)?.message ?? x).slice(0, 200);

/** Do the copy (and migrate). Returns per-item results; values never leave the adapters. */
export async function run(fl: Flow, items: Obj[], o: {
  src: string;
  dst: string;
  proj: Project;
  to?: string | null;
  migrate?: boolean;
  untrackedOk?: boolean;
  prefixFor?: (site: string) => Promise<string> | string;
}): Promise<Obj[]> {
  const { src, dst, proj } = o;
  const out: Obj[] = [];
  const targetsFor: Record<string, config.Target[]> = {};
  const rec = fl.cfg.recovery();
  for (const it of items) {
    const r: Obj = Object.fromEntries(Object.entries(it).filter(([k]) => k !== "sha"));
    out.push(r);
    if (it.action === "import" && !o.untrackedOk) {
      Object.assign(r, {
        result: "needs-confirm",
        why: "not made by Keystand: confirm at a terminal, or pass --include-untracked with --yes",
      });
      continue;
    }
    let secret: Secret | null = null;
    try {
      const site = it.site;
      if (!(site in targetsFor)) {
        const tp = await fl.plan(site, o.to || dst, proj);
        const t = tp.targets.filter(([n]) => n === dst);
        targetsFor[site] = t.length ? t : [[dst, fl.cfg.storeOpts(dst)]];
      }
      const targets = targetsFor[site];
      const iproj = it.file && proj.root ? new Project(proj.root, proj.id, join(proj.root, it.file)) : proj;
      if (src === "env") {
        secret = await envSecret(fl, proj, { name: it.var, file: it.file });
        if ((await secret.sha256()) !== it.sha) {
          Object.assign(r, { result: "changed", why: "the .env value changed since the plan; run again" });
          continue;
        }
      } else {
        const e0 = await fl.ledger.get(it.key_id);
        const [s, errs] = await fl.readAny(e0!, [src]);
        if (!s) {
          Object.assign(r, { result: "unreadable", why: errs.length ? msg(errs[0][1]) : `${src}: not readable` });
          continue;
        }
        secret = s;
      }
      let e: Entry;
      if (it.action === "import") {
        const keychain = (await fl.plan(site, null, proj)).keychain;
        const pl2: config.Plan = {
          targets: [
            ...(rec && rec !== dst && keychain ? [[rec, fl.cfg.storeOpts(rec)] as config.Target] : []),
            ...targets,
          ],
          recovery: rec,
          source: "import",
          strict: false,
        };
        const h = await fl.preflight(pl2);
        if (h) {
          Object.assign(r, { result: "not-ready", why: h.action });
          continue;
        }
        const res = await fl.recordNew(site, secret, pl2, iproj, it.var, {
          source: "import",
          origin: "imported",
          prefix: (o.prefixFor ? await o.prefixFor(site) : "") || "",
        });
        const got = await fl.ledger.get(it.key_id);
        if (!got) {
          Object.assign(r, { result: "error", why: res.error || "not recorded" });
          continue;
        }
        e = got;
        if (it.file) { // the line it came from is a copy Keystand now knows about
          const ep = await envPointer(fl, e, proj, it.var, it.file);
          e = await fl.ledger.update(e.id, (x) => {
            x.pointers = [
              ...(x.pointers ?? []).filter((q: Pointer) => !(q.store === "env" && q.loc === ep.loc)),
              ep,
            ];
          });
        }
        const pend = (res.pending ?? []).filter((p: Obj) => p.store === dst);
        if (pend.length) {
          Object.assign(r, { result: "pending", why: pend[0].message ?? null, fix: pend[0].fix ?? null });
          continue;
        }
        Object.assign(r, { result: "imported", tracked: true });
      } else if (it.action === "already") {
        e = (await fl.ledger.get(it.key_id))!;
        r.result = "already";
      } else {
        e = await fl.addEvent(it.key_id, "delivered", facts.detail("copied", "from", src, "->", dst));
        const [e2, , pending] = await fl.deliver(e, secret, targets, iproj, it.var, [], "always");
        e = e2;
        if (pending.length) {
          Object.assign(r, { result: "pending", why: pending[0].message ?? null, fix: pending[0].fix ?? null });
          continue;
        }
        r.result = "copied";
      }
      if (!o.migrate) continue;
      // verify the target, then remove the source
      const ptr = [...(e.pointers ?? [])].reverse().find((p: Pointer) => p.store === dst) ?? null;
      const how = ptr ? await verify(fl, dst, ptr, e, iproj, secret) : null;
      r.verified = how;
      if (!how) {
        r.removed = false;
        r.why = `${dst} can't be read back or checked here, so the ${src} copy was left`;
        continue;
      }
      let sp: Pointer | null;
      if (src === "env") {
        sp = (e.pointers ?? []).find((p: Pointer) =>
          p.store === "env" && p.loc === `env:${proj.id}:${it.var}` &&
          ((p.scope ?? {}).file === it.file || !(p.scope ?? {}).file)
        ) ?? await envPointer(fl, e, proj, it.var, it.file);
      } else sp = (e.pointers ?? []).find((p: Pointer) => p.store === src && p.loc === it.loc) ?? null;
      if (!sp) {
        Object.assign(r, { removed: false, why: `no ${src} copy left to remove` });
        continue;
      }
      let gone: string;
      try {
        gone = await fl.deleteOne(e, sp, iproj);
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        Object.assign(r, { removed: false, why: msg(x) });
        continue;
      }
      r.removed = gone === "deleted";
      if (gone !== "deleted") r.why = `the ${src} copy isn't provably Keystand's (${gone}), so it was left`;
      const spx = sp;
      await fl.ledger.update(e.id, (x) => {
        x.pointers = (x.pointers ?? []).filter((q: Pointer) => !(q.store === spx.store && q.loc === spx.loc));
      });
      await fl.refreshFacts(e.id, { proj: iproj });
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent || x instanceof config.ConfigError)) throw x;
      Object.assign(r, { result: "error", why: msg(x) });
    } finally {
      secret = null; // drop the value
    }
  }
  return out;
}

/** The keystand.copy/1 result and its exit code. */
export function summarize(
  src: string,
  dst: string,
  migrate: boolean,
  dry: boolean,
  items: Obj[],
  skipped: Obj[],
  notes: string[] = [],
  cmd = "keystand",
): Obj {
  const done = items.filter((i) => ["copied", "imported", "already"].includes(i.result));
  const bad = items.filter((i) => ["error", "pending", "unreadable", "not-ready", "changed"].includes(i.result));
  const wait = items.filter((i) => i.result === "needs-confirm");
  let status: string;
  if (dry) status = items.length ? "needs_human" : "ok";
  else if (bad.length && !done.length) status = bad.every((i) => i.result === "error") ? "error" : "partial";
  else if (bad.length) status = "partial";
  else if (wait.length) status = "needs_human";
  else status = "ok";
  let h = null;
  if (dry && items.length) {
    h = human(
      `confirm the copy of ${items.length} key(s) from ${src} to ${dst}`,
      `${cmd} copy … --yes` + (items.some((i) => !i.tracked) ? " --include-untracked" : ""),
    );
  } else if (wait.length) {
    h = human(
      `${wait.length} key(s) weren't made by Keystand; confirm at a terminal or pass --include-untracked --yes`,
    );
  }
  const exit = ({ ok: 0, needs_human: 2, partial: 3, error: 1 } as Obj)[status];
  return {
    schema: SCHEMA,
    status,
    from: src,
    to: dst,
    migrate,
    dry_run: dry,
    items,
    skipped,
    notes: [...notes],
    human: h,
    exit,
  };
}
