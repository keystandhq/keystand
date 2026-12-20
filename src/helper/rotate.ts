// `keystand rotate` (kgstores/rotate.py): replace a key everywhere it lives, then retire the old one after a grace
// period. State lives on the OLD ledger row (`rotation`), so a crash at any point is resumable; nothing in it is a
// secret or a path. Includes the G9 preflight (every write target + the recovery store ready before the mint) and
// the G11 usage-aware finish (no usage signal + places left -> held; no signal and nothing left -> 7 days).
//
// mint, check, revoke and lastUsed are injected (the helper wires the extension, the recipe check and Cloudflare's
// API), so every branch is tested with fakes.
// deno-lint-ignore-file no-explicit-any
import { hasKeyParts } from "../core/recipe/parts.ts";
import * as fs from "../core/fs.ts";
import { join, resolve as resolvePath } from "../core/path.ts";
import { valid } from "../core/idents.ts";
import * as facts from "../core/facts.ts";
import { type Flow, human, Project, projectRoot } from "./flow.ts";
import { InvalidIdent, NotSupported, now, StoreError } from "./stores/base.ts";
import { STORES } from "./stores/registry.ts";
import { tryFingerprint } from "./fingerprint.ts";
import { readWith } from "./readwith.ts";
import * as sv from "./storeview.ts";
import { moves, rewire } from "./oprefs.ts";

export const SCHEMA = "keystand.rotate/1";
export const DAY = 86400_000;
export const DEFAULT_GRACE = 3 * DAY;
export const NO_SIGNAL_WAIT = 7 * DAY;
export const EXIT: Record<string, number> = { ok: 0, needs_human: 2, partial: 3, error: 1 };
export const NEVER = 0; // lastUsed: "the site says never used" (1970-01-01)

/** '3d', '12h', '30m', '0' -> milliseconds. Throws on bad input. */
export function parseDuration(s: unknown): number {
  const t = String(s).trim().toLowerCase();
  if (["0", "0d", "0h", "none"].includes(t)) return 0;
  const unit = t.slice(-1);
  const body = "dhm".includes(unit) && unit ? t.slice(0, -1) : t;
  if (!/^[+-]?\d+$/.test(body.trim())) throw new Error(`bad duration '${t}': use 3d, 12h or 30m`);
  const n = parseInt(body, 10);
  if (n < 0 || n > 3650 * 24 * 60) throw new Error(`bad duration '${t}'`);
  return unit === "h" ? n * 3600_000 : unit === "m" ? n * 60_000 : n * DAY;
}

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00");

/** ISO text -> ms (stores.ts), null when unparseable. */
export function ts(s: unknown): number | null {
  if (typeof s !== "string" || !s) return null;
  const v = Date.parse(s.endsWith("Z") || /[+-]\d\d:\d\d$/.test(s) ? s : s + "Z");
  return Number.isFinite(v) ? v : null;
}

type Ready = (store: string, opts: Record<string, any>) => Promise<[boolean, string, string | null]>;

export interface RotatorInit {
  /** `o.create`: the key is made through the recipe's create flow (a one-key site: the old key is already revoked) */
  mint: (old: any, label: string | null, o?: { create?: boolean }) => Promise<any>;
  check: (e: any) => Promise<boolean | null>;
  revoke: (e: any) => Promise<any>;
  /** a one-key site's first step: revoke the old key ON THE SITE only; every store copy stays */
  revokeSite?: (e: any) => Promise<any>;
  /** a regenerate-only site (recipe.regenerate): null when this machine can press Regenerate (Playwright is paired), else
   * the reason it can't. Asked before anything is written or pressed. */
  regenerateReady?: (e: any) => Promise<string | null>;
  lastUsed?: (e: any) => Promise<number | null>;
  recipes?: Record<string, any>;
  clock?: () => number;
  ready?: Ready;
}

const order: Record<string, number> = { ok: 0, needs_human: 1, partial: 2, error: 3 };
const worse = (a: string, b: string) => (order[b] > order[a] ? b : a);

export class Rotator {
  mint: RotatorInit["mint"];
  check: RotatorInit["check"];
  revoke: RotatorInit["revoke"];
  revokeSite: RotatorInit["revokeSite"];
  regenerateReady: RotatorInit["regenerateReady"];
  lastUsed: NonNullable<RotatorInit["lastUsed"]>;
  ready: Ready;
  recipes: Record<string, any>;
  clock: () => number;

  constructor(readonly fl: Flow, o: RotatorInit) {
    this.mint = o.mint;
    this.check = o.check;
    this.revoke = o.revoke;
    this.revokeSite = o.revokeSite;
    this.regenerateReady = o.regenerateReady;
    this.lastUsed = o.lastUsed ?? (() => Promise.resolve(null));
    this.ready = o.ready ?? ((s, op) => this.storeReady(s, op));
    this.recipes = o.recipes ?? {};
    this.clock = o.clock ?? (() => Date.now());
  }

  private get(eid: string) {
    return this.fl.ledger.get(eid);
  }
  private update(eid: string, fn: (x: any) => void) {
    return this.fl.ledger.update(eid, fn);
  }

  async storeReady(store: string, opts: Record<string, any>): Promise<[boolean, string, string | null]> {
    try {
      const st = await this.fl.openStore(store, opts).status();
      return [!!st.ready, st.detail, st.fix];
    } catch (x) {
      return [false, `couldn't check it (${(x as Error)?.constructor?.name ?? "Error"})`, null];
    }
  }

  /** Every store the rotation will write (and the recovery store) must be ready now, before anything is minted. */
  async preflight(writes: any[]): Promise<any[]> {
    const probes = new Map<string, [boolean, string, string | null]>();
    const out: any[] = [];
    const rec = this.fl.cfg.recovery();
    const todo: [string, Record<string, any>, string | null][] = writes.map((
      t,
    ) => [t.store, { ...(t.opts ?? {}) }, t.name ?? null]);
    if (rec && rec in STORES) todo.push([rec, {}, null]);
    for (const [store, opts, name] of todo) {
      const k = store + "\u0000" + JSON.stringify(Object.entries(opts).sort());
      if (!probes.has(k)) {
        try {
          probes.set(k, await this.ready(store, opts));
        } catch (x) {
          probes.set(k, [false, `couldn't check it (${(x as Error)?.constructor?.name ?? "Error"})`, null]);
        }
      }
      const [ok, detail, fix] = probes.get(k)!;
      if (!ok && !out.some((o) => o.store === store && (o.name ?? null) === name)) {
        out.push({ store, name, detail, fix });
      }
    }
    return out;
  }

  private async setRot(eid: string, fields: Record<string, any>) {
    return await this.update(eid, (x) => {
      x.rotation = { ...(x.rotation ?? {}), ...fields };
    });
  }

  result(status: string, o: Record<string, any> = {}): Record<string, any> {
    const { old, new: nw, plan, done, failed, after, notes, human: h, error, action, ...extra } = o;
    return {
      schema: SCHEMA,
      status,
      exit: EXIT[status],
      action: action ?? "rotated",
      ...extra,
      key_id: old?.id ?? null,
      label: old?.label ?? null,
      site: old?.site ?? null,
      new_key_id: nw?.id ?? null,
      new_hint: nw?.hint ?? null,
      plan: plan ?? null,
      written: [...(done ?? [])],
      failed: [...(failed ?? [])],
      after: [...(after ?? [])],
      notes: [...(notes ?? [])],
      human: h ?? null,
      error: error ?? null,
    };
  }

  refuse(e: any): string | null {
    if (!e) return "no such key";
    if (["keystand-token-creator", "keyrack-token-creator", "keygal-token-creator"].includes(e.label)) {
      return "that is Keystand's Cloudflare token creator; rotate it in the Cloudflare dashboard, then " +
        "`keystand get cloudflare --label keystand-token-creator`";
    }
    if (e.derivedFrom) return `this key is derived from ${e.derivedFrom}; rotate that one`;
    if (e.status !== "active") return `key is ${e.status}, not active`;
    if (!valid("key_id", e.id ?? "")) return "not a finished ledger key";
    // a two-part key (docs/two-part-keys.md): rotate's own mint and delivery carry one value, and a new secret beside
    // the old id is no key. Refused before anything is made; a new get and then a revoke do the same job.
    if (e.idPart || hasKeyParts(this.recipes[e.site])) {
      return `a two-part key (an id and a secret) is not rotated in one step yet: \`keystand get ${e.site} --new\`, ` +
        `then \`keystand revoke ${e.id}\``;
    }
    return null;
  }

  // ---------- plan ----------
  private writable(store: string): [boolean, string | null] {
    const cls = STORES[store];
    if (!cls || cls.caps.detect_only) return [false, "this store can't be written"];
    return [true, null];
  }

  async plan(old: any, repo: string | null = null, scanHits: any[] = []) {
    const proj = repo ? await Project.at(this.fl.cfg, { start: repo }) : null;
    const cx = new sv.Ctx(this.fl, await this.fl.ledger.load(), proj);
    const rec = this.fl.cfg.recovery();
    const targets: any[] = [], unconfirmed: any[] = [], unwritable: any[] = [], manual: any[] = [];
    const seen = new Set<string>();
    const keyOf = (t: any) =>
      JSON.stringify([t.store, t.name, Object.entries(t.opts ?? {}).sort(), t.project ?? null, t.file ?? null]);
    for (const p of old.pointers ?? []) {
      if (p.store === rec && String(p.loc ?? "").endsWith(old.id)) continue; // the old key's own recovery item
      const place = await sv.verifyPointer(cx, old, p);
      const name = place.name;
      const t: any = {
        store: p.store,
        opts: { ...(p.scope ?? {}) },
        name,
        certainty: place.certainty ?? null,
        where: place.where ?? null,
        state: "todo",
      };
      if (p.store === "env") {
        const sc = p.scope ?? {};
        Object.assign(t, { project: sc.project ?? null, file: sc.file ?? null, opts: {} });
      }
      const k = keyOf(t);
      if (seen.has(k)) continue;
      seen.add(k);
      if (place.note === "gone") {
        t.certainty = "gone";
        unwritable.push({ ...t, why: "no longer there" });
        continue;
      }
      const [ok, why] = this.writable(t.store);
      if (!ok) unwritable.push({ ...t, why });
      else if (sv.confirmed(t.certainty) || place.error) targets.push(t);
      else unconfirmed.push(t);
    }
    if (repo) {
      const rr = await sv.whereRepo(cx, repo, this.recipes);
      const names = new Set([old.var, ...sv.recipeNames(this.recipes, old.site)]);
      const det: Record<string, any> = {};
      for (const d of await sv.detect(repo)) det[d.store] = d;
      for (const [name, items] of Object.entries(rr.names as Record<string, any[]>)) {
        for (const it of items) {
          if (it.store === "file") continue;
          const mine = it.key_id === old.id;
          const unknown = it.key_id == null && names.has(name);
          if (!(mine || unknown)) continue;
          const opts = { ...((det[it.store] ?? {}).opts ?? {}) };
          const t: any = {
            store: it.store,
            opts,
            name,
            certainty: it.certainty ?? null,
            where: it.target ?? null,
            state: "todo",
          };
          if (it.store === "env") {
            const pid = await this.fl.cfg.projectId(repo);
            Object.assign(t, { project: pid, file: it.file || ".env", opts: {} });
          }
          const k = keyOf(t);
          if (seen.has(k)) continue;
          seen.add(k);
          const [ok, why] = this.writable(t.store);
          if (!ok) unwritable.push({ ...t, why });
          else if (mine && sv.confirmed(t.certainty)) targets.push(t);
          else unconfirmed.push(t);
        }
      }
    }
    const repoReal = repo ? await fs.realPath(resolvePath(repo)) : null; // Path(repo).resolve(), not the git root
    for (const h of scanHits) {
      if (h.kind === "repo" && repo) {
        const path = String(h.path ?? "");
        const rel = path.slice(path.lastIndexOf("/") + 1);
        const parent = path.slice(0, path.lastIndexOf("/"));
        if (
          parent === repoReal && (rel.startsWith(".env") || rel.endsWith(".env")) && h.var && valid("var", h.var)
        ) {
          const pid = await this.fl.cfg.projectId(repo);
          const k = JSON.stringify(["env", h.var, [], pid, rel]);
          if (!seen.has(k)) {
            seen.add(k);
            targets.push({
              store: "env",
              opts: {},
              name: h.var,
              certainty: "fingerprint",
              project: pid,
              file: rel,
              where: `.env: ${h.var} (${rel})`,
              state: "todo",
            });
          }
          continue;
        }
      }
      manual.push({ path: h.path ?? null, line: h.line ?? null, var: h.var ?? null, kind: h.kind ?? null });
    }
    return { targets, unconfirmed, unwritable, manual };
  }

  // ---------- the rotation ----------
  async rotate(old: any, o: {
    grace?: number | null;
    includeUnconfirmed?: boolean;
    dryRun?: boolean;
    repo?: string | null;
    scanHits?: any[];
    redeploy?: boolean;
    /** the folder whose project's .env.tpl may point at the old 1Password item (default: repo) */
    here?: string | null;
  } = {}) {
    const why = this.refuse(old);
    if (why) return this.result("error", { old, error: why });
    if (facts.needsRowConfirm(old)) { // adopted from a vault: facts never authorise the old key's revoke
      return this.result("needs_human", {
        old,
        action: "refused",
        reason: "confirm_row",
        human: human(confirmRowText(old), `keystand rotate ${old.id}`),
      });
    }
    const graceSet = o.grace != null;
    const grace = o.grace ?? DEFAULT_GRACE;
    const inc = !!o.includeUnconfirmed;
    const plan = await this.plan(old, o.repo ?? null, o.scanHits ?? []);
    const writes = [...plan.targets, ...(inc ? plan.unconfirmed : [])];
    const publicPlan = this.publicPlan(plan, inc);
    const notReady = await this.preflight(writes);
    if (notReady.length) {
      const first = notReady[0];
      const names = notReady.map((x) => `${x.store}` + (x.detail ? ` (${x.detail})` : "")).join(", ");
      const hum = human(
        `${first.fix || "unlock or sign in to " + first.store}` +
          (notReady.length > 1 ? ` (and ${notReady.length - 1} more: see notReady)` : ""),
        `keystand rotate ${old.id}`,
      );
      const notes = [
        ...this.planNotes(plan, inc),
        `not ready: ${names}. Nothing was changed` + (o.dryRun ? "" : "; no key was made"),
      ];
      return this.result("needs_human", {
        old,
        plan: publicPlan,
        action: o.dryRun ? "dry-run" : "refused",
        reason: "locked_store",
        notReady,
        human: hum,
        notes,
      });
    }
    const oneKey = this.recipes[old.site]?.oneKey === true;
    if (o.dryRun) {
      const rw = await this.opRewire(old, null, o.here ?? o.repo ?? null, false, oneKey ? "onekey" : "finish");
      return this.result("ok", {
        old,
        plan: publicPlan,
        action: "dry-run",
        ...(rw.rewired.length ? { rewired: rw.rewired } : {}),
        after: rw.after,
        notes: [
          ...(oneKey
            ? [
              this.recipes[old.site]?.regenerate
                ? `${old.site} allows one key per account and has no delete: Regenerate is pressed once (that replaces the old key), then the new key is read`
                : `${old.site} allows one key per account: the old key is revoked on the site first, then the new one is made`,
            ]
            : []),
          ...this.planNotes(plan, inc),
        ],
      });
    }
    if (oneKey) return await this.rotateInPlace(old, o, plan, writes, publicPlan);
    const rid = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const started = iso(this.clock());
    const storedTargets = writes.map(({ where: _w, ...t }) => t);
    const unconf = inc ? [] : plan.unconfirmed.map((t) => ({ store: t.store, name: t.name, certainty: t.certainty }));
    const manual = plan.manual.map((m) => ({ kind: m.kind, ...(m.var && valid("var", m.var) ? { var: m.var } : {}) }));
    const unwritable = plan.unwritable.filter((t) => t.certainty !== "gone").map((t) => ({
      store: t.store,
      name: t.name,
      why: t.why ?? null,
    }));
    await this.update(old.id, (x) => {
      x.status = "retiring";
      x.rotation = {
        id: rid,
        state: "minting",
        startedAt: started,
        targets: storedTargets,
        unconfirmed: unconf,
        manual,
        unwritable,
        graceSeconds: Math.trunc(grace / 1000),
        graceSet,
      };
    });
    let res: any;
    try {
      res = await this.mint(old, old.label ?? null);
    } catch (x) {
      await this.restore(old.id, `mint failed: ${(x as Error)?.constructor?.name ?? "Error"}`);
      return this.result("error", {
        old,
        plan: publicPlan,
        error: `minting the new key failed (${(x as Error)?.message ?? x}); nothing changed`,
      });
    }
    const nid = res?.key_id;
    if (!nid || !["ok", "partial"].includes(res?.status) || nid === old.id) {
      await this.restore(old.id, "mint failed");
      const st = res?.status === "needs_human" ? "needs_human" : "error";
      return this.result(st, {
        old,
        plan: publicPlan,
        human: res?.human ?? null,
        error: res?.error || "no new key was made; nothing changed",
      });
    }
    const nw = await this.adoptNew(old, nid);
    let ok: boolean | null = null;
    try {
      ok = await this.check(nw);
    } catch {
      ok = null;
    }
    if (ok === false) return await this.abortNew(old, nw, publicPlan, "the new key failed the site's check");
    await this.setRot(old.id, { state: "writing", newId: nid });
    await this.fl.refreshFacts(old.id, { event: "rotated", detail: facts.detail("->", nid) }); // old key: rotating
    return await this.write(old.id, publicPlan, {
      redeploy: !!o.redeploy,
      cwd: o.repo ?? null,
      here: o.here ?? null,
      notes: ok ? [] : ["the site has no check endpoint: the new key wasn't tested"],
    });
  }

  /** A one-key site (recipe.oneKey: the site allows one active key per account): the new key can't be made while the old
   * one exists, so the order is: (1) the pending ledger row (the old key is "retiring", rotation.state "replacing"),
   * (2) revoke the old key ON THE SITE only (every store copy stays: the old key stays in the recovery store until the
   * new one is delivered), (3) make the new key through the recipe's create flow, (4) check it and deliver it to the
   * same places (write), (5) only then clear the old key's copies. A revoke that fails stops here: no key is made. A
   * create that fails after the revoke is reported and never retried (the row stays in the ledger as it is; `--resume`
   * only picks up a key that was made); a new key that fails its check is kept and reported, nothing more is done. */
  async rotateInPlace(
    old: any,
    o: { repo?: string | null; redeploy?: boolean; here?: string | null },
    plan: any,
    writes: any[],
    publicPlan: any,
  ) {
    // a regenerate-only site (engine 14): no delete exists, so there is no site revoke. Pressing Regenerate is the one mint
    // click and the site replaces the old key by its own rule.
    const regen = !!this.recipes[old.site]?.regenerate;
    if (regen) {
      const no = this.regenerateReady ? await this.regenerateReady(old) : null;
      if (no) {
        return this.result("needs_human", {
          old,
          plan: publicPlan,
          human: human(no, `keystand rotate ${old.id}`),
          error: no,
        });
      }
    } else if (!this.revokeSite) {
      return this.result("error", {
        old,
        plan: publicPlan,
        error: "this build can't revoke a one-key site's key on the site",
      });
    }
    const rid = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const storedTargets = writes.map(({ where: _w, ...t }) => t);
    const unconf = plan.unconfirmed.map((t: any) => ({ store: t.store, name: t.name, certainty: t.certainty }));
    const manual = plan.manual.map((m: any) => ({
      kind: m.kind,
      ...(m.var && valid("var", m.var) ? { var: m.var } : {}),
    }));
    const unwritable = plan.unwritable.filter((t: any) => t.certainty !== "gone").map((t: any) => ({
      store: t.store,
      name: t.name,
      why: t.why ?? null,
    }));
    // 1. the pending row, before anything happens on the site
    await this.update(old.id, (x) => {
      x.status = "retiring";
      x.rotation = {
        id: rid,
        state: "replacing",
        oneKey: true,
        ...(regen ? { mode: "regenerate" } : {}),
        startedAt: iso(this.clock()),
        targets: storedTargets,
        unconfirmed: unconf,
        manual,
        unwritable,
        graceSeconds: 0,
        graceSet: true,
      };
    });
    // 2. the old key, on the site only. A failure here changes nothing: the old key is active again, no key is made.
    let rv: any = regen ? { status: "ok" } : null;
    if (!regen) {
      try {
        rv = await this.revokeSite!(old);
      } catch (x) {
        rv = { status: "error", error: (x as Error)?.message ?? String(x) };
      }
    }
    if (!["ok", "partial"].includes(rv?.status)) {
      await this.restore(old.id, "the old key couldn't be revoked on the site");
      return this.result(rv?.status === "needs_human" ? "needs_human" : "error", {
        old,
        plan: publicPlan,
        human: rv?.human ?? null,
        error: rv?.error || "the old key couldn't be revoked on the site; no new key was made, nothing changed",
      });
    }
    await this.setRot(old.id, regen ? { state: "creating" } : { state: "creating", siteRevokedAt: iso(this.clock()) });
    // 3. the new key, through the create flow (never retried here)
    let res: any;
    try {
      res = await this.mint(old, old.label ?? null, { create: true });
    } catch (x) {
      res = { status: "error", error: (x as Error)?.message ?? String(x) };
    }
    const nid = res?.key_id;
    if (regen && !nid && res?.unstarted === true) {
      // refused before the run began (no approval, wrong browser, a profile choice): Regenerate was never pressed
      await this.restore(old.id, "Regenerate was not pressed");
      return this.result(res?.status === "needs_human" ? "needs_human" : "error", {
        old: await this.get(old.id),
        plan: publicPlan,
        human: res?.human ?? null,
        error: res?.error || "Regenerate was not pressed; nothing changed",
      });
    }
    if (!nid || !["ok", "partial"].includes(res?.status) || nid === old.id) {
      await this.setRot(old.id, { state: "create-failed", failedAt: iso(this.clock()) });
      return this.result(res?.status === "needs_human" ? "needs_human" : "error", {
        old: await this.get(old.id),
        plan: publicPlan,
        human: res?.human ?? human(
          regen
            ? `Regenerate was pressed once on ${old.site}, so the old key no longer works, but the new one couldn't be ` +
              `read. Nothing was retried. Copy the new key from the site by hand, then add it: keystand add ${old.site}`
            : `The old ${old.site} key is revoked on the site, but making the new one failed. Nothing was retried. ` +
              `Create a key on ${old.site} by hand, then add it: keystand add ${old.site}`,
          `keystand add ${old.site}`,
        ),
        error: res?.error ||
          (regen
            ? "Regenerate was pressed, but no new key was read"
            : "the old key was revoked on the site, but no new key was made"),
        notes: [
          "the old key's copies are still in your stores (it no longer works); the new key was NOT retried",
          `the ledger row ${old.id} stays "retiring" until a new key is delivered`,
        ],
      });
    }
    // 4. check it, then deliver it to the same places
    const nw = await this.adoptNew(old, nid);
    let ok: boolean | null = null;
    try {
      ok = await this.check(nw);
    } catch {
      ok = null;
    }
    if (ok === false) {
      await this.setRot(old.id, { state: "create-failed", failedAt: iso(this.clock()), newId: nid });
      return this.result("error", {
        old: await this.get(old.id),
        new: nw,
        plan: publicPlan,
        error: "the new key failed the site's check; the old key is revoked, nothing more was done",
        notes: [`the new key ${nw.id} is kept in the recovery store; the old key's copies are still where they were`],
      });
    }
    // regenerate: the proof that the old key is gone is the old VALUE failing the site's own check, before its copies are
    // cleared; with no check or no readable copy, the site's own rule (Regenerate replaces the key) is all there is
    const proofNotes: string[] = [];
    if (regen) {
      let oldWorks: boolean | null = null;
      try {
        oldWorks = await this.check(old);
      } catch {
        oldWorks = null;
      }
      if (oldWorks === true) {
        await this.setRot(old.id, { state: "create-failed", failedAt: iso(this.clock()), newId: nid });
        return this.result("error", {
          old: await this.get(old.id),
          new: nw,
          plan: publicPlan,
          error: "the old key still works after Regenerate; its copies were not cleared and nothing more was done",
          notes: [`the new key ${nw.id} is kept in the recovery store; the old key's copies are still where they were`],
        });
      }
      proofNotes.push(
        oldWorks === false
          ? "the old key now fails the site's check: Regenerate replaced it"
          : "the old key's end wasn't proved by a check (no check endpoint or no readable copy); the site's own rule is that Regenerate replaces the key",
      );
    }
    await this.setRot(old.id, { state: "writing", newId: nid });
    await this.fl.refreshFacts(old.id, { event: "rotated", detail: facts.detail("->", nid) });
    return await this.write(old.id, publicPlan, {
      redeploy: !!o.redeploy,
      cwd: o.repo ?? null,
      here: o.here ?? null,
      notes: [...proofNotes, ...(ok ? [] : ["the site has no check endpoint: the new key wasn't tested"])],
    });
  }

  publicPlan(plan: any, inc: boolean) {
    const pub = (t: any) => {
      const o: any = {};
      for (const k of ["store", "name", "where", "certainty", "file"]) if (t[k] != null) o[k] = t[k];
      return o;
    };
    return {
      write: [...plan.targets, ...(inc ? plan.unconfirmed : [])].map(pub),
      unconfirmed: inc ? [] : plan.unconfirmed.map(pub),
      unwritable: plan.unwritable.map((t: any) => ({ ...pub(t), why: t.why ?? null })),
      manual: plan.manual,
    };
  }

  planNotes(plan: any, inc: boolean): string[] {
    const n: string[] = [];
    if (plan.unconfirmed.length && !inc) {
      n.push(
        `${plan.unconfirmed.length} place(s) may hold this key but can't be confirmed; they are left ` +
          "alone (pass --include-unconfirmed to overwrite them)",
      );
    }
    if (plan.manual.length) {
      n.push(
        `${plan.manual.length} other copy/copies found locally (shell history, other files, git ` +
          "history): update or remove them by hand",
      );
    }
    return n;
  }

  async restore(oid: string, why: string) {
    await this.update(oid, (x) => {
      x.status = "active";
      x.rotation = { ...(x.rotation ?? {}), state: "aborted", abortedAt: now(), why };
    });
  }

  async adoptNew(old: any, nid: string) {
    let nw = await this.update(nid, (x) => {
      x.rotatedFrom = old.id;
      if (old.label) {
        if (x.label && x.label !== old.label && !("siteLabel" in x)) x.siteLabel = x.label;
        x.label = old.label;
      }
      for (const k of ["perms", "scope", "permsSource", "permsAt"]) if (k in old && !(k in x)) x[k] = old[k];
      if (old.var && !x.var) x.var = old.var;
      if (old.profile && !x.profile) x.profile = old.profile;
    });
    if (!nw.fingerprint) {
      let s = null;
      try {
        s = (await this.fl.readAny(nw))[0];
      } catch (x) {
        if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
      }
      const fpv = s !== null ? await tryFingerprint(this.fl.home, s) : null;
      if (fpv) {
        nw = await this.update(nid, (x) => {
          x.fingerprint = fpv;
        });
      }
    }
    return nw;
  }

  async abortNew(old: any, nw: any, plan: any, why: string) {
    const notes: string[] = [];
    let revoked = false;
    try {
      const r = await this.revoke(nw);
      revoked = ["ok", "partial"].includes(r?.status);
    } catch {
      revoked = false;
    }
    if (!revoked) {
      await this.update(nw.id, (x) => {
        x.status = "orphan";
        if (x.label && !("siteLabel" in x)) x.siteLabel = x.label;
        x.label = `orphan-${x.id}`;
      });
      notes.push(
        `the new key ${nw.id} couldn't be revoked; it is marked orphan (never reused): revoke it ` +
          `on ${nw.site} by hand`,
      );
    }
    await this.restore(old.id, why);
    return this.result("error", {
      old,
      new: nw,
      plan,
      notes,
      error: `${why}; the old key is untouched and still active`,
    });
  }

  private async ctxProject(t: any, cwd: string | null): Promise<[Project | null, string | null]> {
    if (t.store !== "env") return [new Project(), null];
    const root = cwd ? await projectRoot(cwd) : null;
    if (!root || (await this.fl.cfg.projectId(root)) !== t.project) {
      return [null, "run `keystand rotate --resume` inside that project (its .env is there)"];
    }
    return [new Project(root, t.project, join(root, t.file || ".env")), null];
  }

  /** .env.tpl lines in the project at `dir` that point at the old key's 1Password item(s): rewritten to the new item
   * (apply), or planned (dry run); what can't be rewritten comes back as `after` rows. Never a value (oprefs.ts). */
  async opRewire(old: any, nw: any | null, dir: string | null, apply: boolean, when: "finish" | "now" | "onekey") {
    const ms = moves(old, nw);
    if (!ms.length || !dir) return { rewired: [] as any[], after: [] as any[] };
    try {
      const root = await projectRoot(dir);
      return await rewire(root, ms, {
        apply,
        gone: {
          finish: "deleted by `keystand rotate --finish`",
          now: "being deleted now",
          onekey: "deleted once the new key is in place",
        }[when],
      });
    } catch (x) {
      if (x instanceof fs.FsDenied) return { rewired: [] as any[], after: [] as any[] };
      throw x;
    }
  }

  async write(
    oid: string,
    plan: any,
    o: { redeploy?: boolean; notes?: string[]; cwd?: string | null; here?: string | null } = {},
  ) {
    const notes = o.notes ?? [];
    let old = await this.get(oid);
    const rot = old?.rotation ?? {};
    let nw: any = await this.get(rot.newId || "");
    if (!nw) return this.result("error", { old, error: "the new key isn't in the ledger any more" });
    let secret = null;
    try {
      secret = (await this.fl.readAny(nw))[0];
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
    }
    if (secret === null) {
      return this.result("partial", {
        old,
        new: nw,
        plan,
        error: "the new key isn't readable from the recovery store; unlock it and run keystand rotate --resume",
        notes,
      });
    }
    const done: any[] = [], failed: any[] = [], after: any[] = [], reads: any[] = [];
    const targets: any[] = [...(rot.targets ?? [])];
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.state === "done") continue;
      const [proj, why] = await this.ctxProject(t, o.cwd ?? null);
      if (proj === null) {
        Object.assign(t, { state: "failed", error: why });
        failed.push({ store: t.store, name: t.name, error: why });
        continue;
      }
      nw = await this.get(nw.id);
      const [, delivered, pending] = await this.fl.deliver(
        nw,
        secret,
        [[t.store, { ...(t.opts ?? {}) }]],
        proj,
        t.name,
      );
      if (delivered.length) {
        Object.assign(t, { state: "done", at: now() });
        delete t.error;
        done.push({ store: t.store, name: t.name, to: delivered[0].to ?? null });
        // how the app reads it there (the result's read_with, as on get)
        const ptrs = (await this.get(nw.id))?.pointers ?? [];
        for (const r of await readWith(delivered, ptrs, t.name, proj.root, proj.envFile, STORES)) {
          if (!reads.some((y) => y.store === r.store && y.var === t.name)) reads.push({ ...r, var: t.name });
        }
        let a: any = null, h: any = null;
        try {
          h = this.fl.openStore(t.store, t.opts ?? null);
          a = h.afterUpdate({ scope: t.opts ?? {} });
        } catch (x) {
          if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
        }
        if (a && a.kind !== "none") {
          const entry: any = { store: t.store, name: t.name, ...a };
          if (o.redeploy && a.can_redeploy) {
            try {
              entry.redeployed = await h.redeploy({ scope: t.opts ?? {} });
            } catch (x) {
              if (!(x instanceof StoreError || x instanceof NotSupported)) throw x;
              entry.redeploy_error = (x as Error).message;
            }
          }
          if (!after.some((y) => JSON.stringify(y) === JSON.stringify(entry))) after.push(entry);
        }
      } else {
        const m = pending.length ? pending[0].message : "not delivered";
        Object.assign(t, { state: "failed", error: m });
        failed.push({ store: t.store, name: t.name, error: m, fix: pending.length ? pending[0].fix : null });
      }
      targets[i] = t;
      await this.setRot(oid, { targets });
    }
    // the app's .env.tpl follows the new 1Password item (once every 1Password copy is written)
    let rewired: any[] = [];
    if (!targets.some((t) => t.store === "op" && t.state !== "done")) {
      const rw = await this.opRewire(
        old,
        await this.get(nw.id),
        o.here ?? o.cwd ?? null,
        true,
        rot.oneKey ? "onekey" : "finish",
      );
      rewired = rw.rewired;
      for (const a of rw.after) if (!after.some((y) => JSON.stringify(y) === JSON.stringify(a))) after.push(a);
    }
    const rwOut = rewired.length ? { rewired } : {};
    if (failed.length) {
      return this.result("partial", {
        old: await this.get(oid),
        new: nw,
        plan,
        done,
        failed,
        after,
        ...rwOut,
        read_with: reads,
        notes: [
          ...notes,
          "some places still have the old key; `keystand rotate --resume` " +
          "(or `keystand sync`) retries them; the old key stays active until then",
        ],
        human: human(`${failed[0].store}: ${failed[0].fix || failed[0].error}`, `keystand rotate --resume ${oid}`),
      });
    }
    if (rot.oneKey === true) {
      // a one-key site: the old key is already revoked on the site and the new one is in every place the old one was;
      // only now are the old key's own copies cleared (its recovery-store item last; a store copy that now holds the
      // new key is left alone by cleanup's hash rule)
      const proj = o.cwd ? await Project.at(this.fl.cfg, { start: o.cwd }).catch(() => new Project()) : new Project();
      const [, pending] = await this.fl.cleanup(oid, proj);
      await this.setRot(oid, { state: "finished", finishedAt: now(), writtenAt: iso(this.clock()) });
      old = await this.get(oid);
      const hum = pending.length
        ? human(`${pending[0].store}: ${pending[0].fix || pending[0].message}`, "keystand sync")
        : null;
      return this.result(pending.length ? "partial" : "ok", {
        old,
        new: nw,
        plan,
        done,
        after,
        ...rwOut,
        read_with: reads,
        notes: [
          ...notes,
          rot.mode === "regenerate"
            ? `old key ${oid} was replaced on the site (Regenerate); ${nw.id} replaced it everywhere it was`
            : `old key ${oid} was revoked on the site; ${nw.id} replaced it everywhere it was`,
        ],
        human: hum,
      });
    }
    const grace = Number.isFinite(rot.graceSeconds) ? rot.graceSeconds * 1000 : DEFAULT_GRACE;
    const until = iso(this.clock() + grace);
    await this.setRot(oid, { state: "retiring", graceUntil: until, writtenAt: iso(this.clock()) });
    old = await this.get(oid);
    const n = [
      ...notes,
      `old key ${oid} stays valid until ${until} (grace); then \`keystand rotate --finish\` revokes it`,
    ];
    const unconf = rot.unconfirmed ?? [];
    const manual = plan?.manual ?? [];
    let hum = null;
    if (unconf.length || manual.length) {
      hum = human(
        `${unconf.length} unconfirmed place(s) and ${manual.length} local copy/copies still hold the ` +
          "old key (listed above); update them before the grace period ends",
        `keystand where ${oid}`,
      );
    }
    return this.result(hum ? "needs_human" : "ok", {
      old,
      new: nw,
      plan,
      done,
      after,
      ...rwOut,
      read_with: reads,
      notes: n,
      human: hum,
    });
  }

  // ---------- resume ----------
  async resume(old: any, o: { cwd?: string | null; redeploy?: boolean; here?: string | null } = {}) {
    const rot = old?.rotation ?? {};
    const st = rot.state;
    if (st === "minting") {
      const later = (await this.fl.ledger.load()).filter((x) =>
        x.site === old.site && x.status === "active" && x.id !== old.id &&
        (x.createdAt || "") >= (rot.startedAt || "~") &&
        (x.label === old.label || x.rotatedFrom === old.id ||
          (old.label && String(x.label).startsWith(`${old.label}-r`)))
      );
      if (later.length === 1) {
        const nw = await this.adoptNew(old, later[0].id);
        await this.setRot(old.id, { state: "writing", newId: nw.id });
        return await this.write(old.id, null, {
          redeploy: o.redeploy,
          cwd: o.cwd ?? null,
          here: o.here ?? null,
          notes: ["resumed after an interrupted mint (the new key was found in the ledger)"],
        });
      }
      await this.restore(old.id, "interrupted mint");
      return this.result("needs_human", {
        old,
        action: "aborted",
        human: human(
          `a rotation of ${old.id} was interrupted while minting; the old key is active again. Check ` +
            `${old.site}'s keys page for a key Keystand never stored, then run keystand rotate ${old.id} again`,
        ),
      });
    }
    if (st === "writing") {
      return await this.write(old.id, null, {
        redeploy: o.redeploy,
        cwd: o.cwd ?? null,
        here: o.here ?? null,
        notes: ["resumed"],
      });
    }
    if (rot.oneKey === true && ["replacing", "creating", "create-failed"].includes(st)) {
      // A one-key rotation stopped after (or while) the old key was revoked on the site. Never a second revoke, never an
      // automatic mint: a key that was made since (the ledger has exactly one) is picked up and delivered; else a human
      // makes the key, or says it was not revoked.
      const later = st === "replacing"
        ? []
        : (await this.fl.ledger.load()).filter((x) =>
          x.site === old.site && x.status === "active" && x.id !== old.id &&
          (x.createdAt || "") >= (rot.startedAt || "~")
        );
      if (later.length === 1) {
        const nw = await this.adoptNew(old, later[0].id);
        await this.setRot(old.id, { state: "writing", newId: nw.id });
        return await this.write(old.id, null, {
          redeploy: o.redeploy,
          cwd: o.cwd ?? null,
          here: o.here ?? null,
          notes: ["resumed after a one-key rotation stopped (the new key was found in the ledger)"],
        });
      }
      return this.result("needs_human", {
        old,
        action: "refused",
        human: human(
          st === "replacing"
            ? `a one-key rotation of ${old.id} stopped before it was known whether ${old.site} revoked the old key. ` +
              `Look at ${old.site}'s keys page: if the old key is gone, make a new one by hand and run keystand add ${old.site}; ` +
              `if it is still there, the old key still works`
            : `the old ${old.site} key is revoked on the site, but no new key was stored. Nothing is retried ` +
              `automatically: make a key on ${old.site} by hand, then run keystand add ${old.site}`,
          `keystand add ${old.site}`,
        ),
      });
    }
    return this.result("ok", {
      old,
      action: "nothing-to-resume",
      notes: [`rotation state is ${st || "none"}; nothing to resume`],
    });
  }

  // ---------- finish ----------
  /** `here`: the folder whose project's .env.tpl is checked for references to the old 1Password item first. */
  async finish(only: string | null = null, here: string | null = null) {
    const rows: any[] = [];
    let worst = "ok";
    for (const e of await this.fl.ledger.load()) {
      if (e.status !== "retiring" || (only && e.id !== only)) continue;
      const rot = e.rotation ?? {};
      const row: any = { key_id: e.id, site: e.site ?? null, label: e.label ?? null, new_key_id: rot.newId ?? null };
      if (rot.state !== "retiring") {
        Object.assign(row, {
          result: "waiting",
          why: `rotation is ${rot.state ?? "None"} (keystand rotate --resume ${e.id})`,
        });
        worst = worse(worst, "needs_human");
        rows.push(row);
        continue;
      }
      const until = ts(rot.graceUntil);
      if (until !== null && this.clock() < until) {
        Object.assign(row, { result: "waiting", why: `grace period until ${rot.graceUntil}` });
        rows.push(row);
        continue;
      }
      let lu: number | null;
      try {
        lu = await this.lastUsed(e);
      } catch {
        lu = null;
      }
      const started = ts(rot.writtenAt || rot.startedAt);
      const left = Rotator.left(rot);
      if (lu === null && left.length) {
        Object.assign(row, {
          result: "held",
          reason: "unknown_usage",
          left,
          why: `${e.site} doesn't show when a key was last used, and ` +
            `${Rotator.describeLeft(left)} may still hold the old key. Update or remove them ` +
            `(keystand where ${e.id}); then revoke it yourself if you're sure: ` +
            `keystand revoke ${e.id} --yes`,
        });
        worst = worse(worst, "needs_human");
        rows.push(row);
        continue;
      }
      if (lu === null && !rot.graceSet && started !== null && this.clock() < started + NO_SIGNAL_WAIT) {
        Object.assign(row, {
          result: "waiting",
          why: `${e.site} doesn't show when a key was last used: the old ` +
            `key is revoked ${NO_SIGNAL_WAIT / DAY} days after the rotation, from ` +
            `${iso(started + NO_SIGNAL_WAIT)}`,
        });
        rows.push(row);
        continue;
      }
      if (lu !== null && started !== null && lu > started) {
        Object.assign(row, {
          result: "still-used",
          lastUsed: iso(lu),
          why: `the site says the old key was used at ${iso(lu)}, after the rotation; something still ` +
            `has it. Find it: keystand where ${e.id}`,
        });
        worst = worse(worst, "needs_human");
        rows.push(row);
        continue;
      }
      // the old 1Password item is about to be deleted: a .env.tpl still pointing at it follows the new item, else says so
      const rw = await this.opRewire(e, rot.newId ? await this.get(rot.newId) : null, here, true, "now");
      if (rw.rewired.length) row.rewired = rw.rewired;
      if (rw.after.length) row.after = rw.after;
      let r: any;
      try {
        r = await this.revoke(e);
      } catch (x) {
        r = { status: "error", error: (x as Error)?.message ?? String(x) };
      }
      if (["ok", "partial"].includes(r?.status)) {
        await this.setRot(e.id, { state: "finished", finishedAt: now() });
        if (left.length) row.stale = left;
        Object.assign(row, {
          result: "revoked",
          lastUsed: lu && lu !== NEVER ? iso(lu) : null,
          usage: lu !== null
            ? (lu === NEVER ? "checked: never used" : "checked: not used since the rotation")
            : "unknown (grace period only)",
        });
        if (r.status === "partial") {
          worst = worse(worst, "partial");
          row.pending = r.pending ?? null;
        }
      } else {
        Object.assign(row, { result: "error", why: r?.error || "revoke failed", human: r?.human ?? null });
        worst = worse(worst, r?.status === "needs_human" ? "needs_human" : "error");
      }
      rows.push(row);
    }
    return { schema: SCHEMA, action: "finish", status: worst, exit: EXIT[worst], keys: rows };
  }

  static left(rot: any): any[] {
    const out: any[] = (rot.unconfirmed ?? []).map((u: any) => ({
      place: "unconfirmed",
      store: u.store ?? null,
      name: u.name ?? null,
    }));
    for (const m of rot.manual ?? []) {
      out.push({ place: "by-hand", kind: m.kind ?? null, ...(m.var ? { name: m.var } : {}) });
    }
    for (const u of rot.unwritable ?? []) {
      out.push({ place: "unwritable", store: u.store ?? null, name: u.name ?? null });
    }
    return out;
  }

  static describeLeft(left: any[]): string {
    const parts = left.slice(0, 4).map((x) =>
      x.place === "by-hand"
        ? `a local copy (${x.kind || "file"}` + (x.name ? ` ${x.name}` : "") + ")"
        : `${x.store} ${x.name || ""}`.trim() + ` (${x.place})`
    );
    return parts.join(", ") + (left.length > 4 ? ` and ${left.length - 4} more` : "");
  }
}

/** Active keys whose validUntil is within `withinMs` (or already past). */
/** What a human does before a key this machine got from a vault (or an export) can be rotated or revoked. */
export function confirmRowText(e: any): string {
  const hint = e.siteKeyIdHint;
  return `This ${e.site} key came from ${(facts.viaOf(e) || "elsewhere").replace("vault:", "")}, so this machine ` +
    `hasn't seen its row on the site. Confirm the row yourself, in a terminal: keystand match ${e.id} --pick` +
    (hint ? ` (the row with site key id ${hint} is pre-selected)` : "") + ". Then run this again.";
}

export function expiring(entries: any[], withinMs: number, today: Date = new Date()): any[] {
  const t0 = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const limit = t0 + Math.max(0, Math.floor(withinMs / DAY)) * DAY;
  return entries.filter((e) => {
    if (e.status !== "active" || !e.validUntil) return false;
    const m = String(e.validUntil).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return false;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]) <= limit;
  });
}
