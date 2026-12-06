// Several machines (kgstores/multi.py, docs/multi-machine.md): keys this machine knows only from vault facts,
// `adopt --from <store>`, `check` of vault-only keys and `facts export/import`.
//
// Values are read only to verify an item's id (sha256(value)[:12]) and, for adopt/check, kept in memory. Nothing here
// prints, logs or writes a value; facts are validated with facts.parse before use and never authorise a revoke (rows
// made here carry no siteRecord).
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { dirname, resolve as resolvePath } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import * as facts from "../core/facts.ts";
import { valid } from "../core/idents.ts";
import { type Entry, Flow, keyHint } from "./flow.ts";
import { InvalidIdent, NotSupported, now, type Pointer, type Secret, StoreError } from "./stores/base.ts";
import { tryFingerprint } from "./fingerprint.ts";

export const EXPORT_SCHEMA = "keystand.facts-export/1";
/** What keystand-py wrote before the `ledger export` -> `facts export` rename; still read. */
export const OLD_EXPORT_SCHEMAS = ["keystand.ledger-export/1"];
export const ADOPT_SCHEMA = "keystand.adopt/1";

const kindOf = (x: unknown) => (x instanceof StoreError ? x.kind : "invalid");
const msgOf = (x: unknown) => String((x as Error)?.message ?? x).slice(0, 200);
const isStoreErr = (x: unknown) => x instanceof StoreError || x instanceof InvalidIdent;

// ---------------------------------------------------------------- which vaults
/** Stores the global config uses (default, reuse_from, per-site, configured) that carry facts and can list every
 * Keystand item. Doppler can't list (named after the env var); local and write-only stores carry no facts. */
export function vaultSources(fl: Flow): string[] {
  const d: Record<string, any> = fl.cfg.data ?? {};
  const names: string[] = [...(d.default ?? []), ...(d.reuse_from ?? []), ...Object.keys(d.stores ?? {})];
  for (const s of Object.values(d.sites ?? {})) names.push(...((s as any)?.stores ?? []));
  const out: string[] = [];
  for (const n of names) {
    const cls = fl.registry[n];
    if (cls && !out.includes(n) && cls.carriesFacts() && cls.canFindAll()) out.push(n);
  }
  return out;
}

async function localIds(fl: Flow): Promise<Set<string>> {
  return new Set((await fl.ledger.load()).filter((x) => x?.status !== "elsewhere").map((x) => x?.id));
}

export interface VaultKey {
  store: string;
  title: string;
  ptr: Pointer;
  facts: Record<string, any>;
}
export interface VaultError {
  store: string;
  error: string;
  message: string;
}

/** [found, errors] for every Keystand item with valid facts in these stores that this machine's ledger doesn't hold
 * (includeKnown: those too). Marker items and items whose facts name another id are skipped. No value is read. */
export async function vaultKeys(
  fl: Flow,
  sources: string[] | null = null,
  includeKnown = false,
): Promise<[VaultKey[], VaultError[]]> {
  const known = includeKnown ? new Set<string>() : await localIds(fl);
  const found: VaultKey[] = [], errors: VaultError[] = [];
  for (const name of sources ?? vaultSources(fl)) {
    let s, ptrs: Pointer[];
    try {
      s = fl.openStore(name);
      ptrs = await s.findAll();
    } catch (x) {
      if (x instanceof NotSupported) continue;
      if (!isStoreErr(x)) throw x;
      errors.push({ store: name, error: kindOf(x), message: msgOf(x) });
      continue;
    }
    for (const p of ptrs) {
      const kid = p.key_id;
      if (kid === facts.MARKER_ID || !valid("key_id", kid ?? "") || known.has(kid)) continue;
      let f: Record<string, any> | null;
      try {
        f = facts.parse(await s.readFacts(p));
      } catch (x) {
        if (!isStoreErr(x)) throw x;
        errors.push({ store: name, error: kindOf(x), message: msgOf(x) });
        continue;
      }
      if (!f || f.keystand_id !== kid || f.keystand_site !== p.site) continue;
      found.push({ store: name, title: fl.registry[name].title, ptr: Flow.clean(p), facts: f });
    }
  }
  return [found, errors];
}

/** One `list` row for a key read from a vault (keystand.list/1 `fromVaults`). */
export function listRow(v: VaultKey): Entry {
  const f = v.facts;
  return {
    id: f.keystand_id,
    site: f.keystand_site,
    label: f.keystand_label ?? null,
    account: f.keystand_account ?? null,
    state: f.keystand_state ?? null,
    createdAt: f.keystand_created ?? null,
    validUntil: f.keystand_expires ?? null,
    madeOn: f.keystand_made_on ?? null,
    source: f.keystand_source ?? null,
    delivered: f.keystand_delivered ?? null,
    updated: f.keystand_updated ?? null,
    readFrom: v.store,
    readFromTitle: v.title,
  };
}

export const originText = facts.originText;

// ---------------------------------------------------------------- adopt --from <store>
/** The item's value if sha256(value)[:12] equals its id, else null (never returned to a caller that prints). */
async function verifiedValue(fl: Flow, name: string, p: Pointer, scoped = false): Promise<Secret | null> {
  const v = await fl.openStore(name, null, scoped ? p.scope ?? null : null).read(p);
  return (await v.sha256()).slice(0, 12) === p.key_id ? v : null;
}

/** Rebuild ledger rows from a vault's facts: no row identity (no siteRecord), via=vault:<store>, the shared source
 * kept, the vault's history plus an `adopted` event. Rotating keys are left to the machine rotating them. Returns a
 * keystand.adopt/1 object (ids, sites and reasons only). */
export async function adoptFrom(
  fl: Flow,
  name: string,
  prefixFor: ((site: string) => string | null | Promise<string | null>) | null = null,
): Promise<Entry> {
  if (!(name in fl.registry) || !fl.registry[name].carriesFacts()) {
    return {
      schema: ADOPT_SCHEMA,
      status: "error",
      store: name,
      adopted: [],
      skipped: [],
      errors: [],
      error: `${name} doesn't carry key facts (vaults that do: op, bw, pass, vault, infisical, aws-sm, gcp-sm)`,
    };
  }
  const [found, errors] = await vaultKeys(fl, [name]);
  const adopted: Entry[] = [], skipped: Entry[] = [];
  for (const v of found) {
    const f = v.facts, p = v.ptr;
    const kid: string = f.keystand_id;
    if (f.keystand_state === "rotating") {
      skipped.push({
        key_id: kid,
        site: f.keystand_site,
        why: "being rotated on " + (f.keystand_made_on || "another machine") + "; adopt again when it's done",
      });
      continue;
    }
    let secret: Secret | null;
    try {
      secret = await verifiedValue(fl, name, { ...p, key_id: kid });
    } catch (x) {
      if (!isStoreErr(x)) throw x;
      skipped.push({ key_id: kid, site: f.keystand_site, why: `couldn't read it (${kindOf(x)})` });
      continue;
    }
    if (secret === null) {
      skipped.push({ key_id: kid, site: f.keystand_site, why: "the item's id doesn't match its value" });
      continue;
    }
    const e = facts.rowFromFacts(f, { via: `vault:${name}`, machine: fl.machine, at: now() });
    const prefix = (prefixFor ? await prefixFor(e.site) : "") || "";
    e.sha256 = await secret.sha256();
    e.hint = keyHint(secret.revealStr(), prefix);
    e.source = `adopted:${name}`;
    e.pointers = [p];
    const dl = String(f.keystand_delivered ?? "").split(", ").find((d) =>
      d.startsWith(`${name}:`) && valid("var", d.slice(name.length + 1))
    );
    if (dl) e.var = dl.slice(name.length + 1);
    const fpv = await tryFingerprint(fl.home, secret);
    if (fpv) e.fingerprint = fpv;
    facts.event(
      e,
      fl.machine,
      "adopted",
      facts.detail("from", name, f.keystand_made_on ? `(made on ${f.keystand_made_on})` : null),
    );
    const added = await fl.ledger.edit((entries) => {
      const i = entries.findIndex((x) => x?.id === kid);
      if (i >= 0 && entries[i].status !== "elsewhere") return false;
      if (i >= 0) { // a row from a facts export: keep its history, now with a copy on this machine
        const have: Entry[] = entries[i].history ?? [];
        e.history = [...have, ...e.history.filter((h: Entry) => !have.some((x) => sameJson(x, h)))];
        entries.splice(i, 1);
      }
      entries.push(e);
      return true;
    });
    if (!added) continue;
    await fl.refreshFacts(kid); // the adopted event goes back to the vault (history)
    adopted.push({
      key_id: kid,
      site: e.site,
      label: e.label ?? null,
      account: e.account ?? null,
      status: e.status,
      madeOn: e.madeOn ?? null,
    });
  }
  return {
    schema: ADOPT_SCHEMA,
    status: errors.length ? "partial" : "ok",
    store: name,
    adopted,
    skipped,
    errors,
    notes: adopted.length
      ? [
        "rows adopted from a vault have no row identity: the first rotate or revoke of each asks for " +
        "`keystand match <id> --pick`",
      ]
      : [],
  };
}

// ---------------------------------------------------------------- check of vault-only keys
export type CheckFn = (recipe: any, value: string, site: string) => Promise<boolean | null> | boolean | null;

/** Check keys known only from vault facts. Writes back only a key that works again (invalid -> live): `invalid`
 * needs two unauthorised answers 10+ minutes apart, and this machine keeps no record between runs for a key it
 * doesn't track (adopt it for that). Returns keystand.check/1 rows (never a value). */
export async function checkVault(
  fl: Flow,
  check: CheckFn,
  recipeFor: (site: string) => any | Promise<any>,
  site: string | null = null,
  clock: (() => Date) | null = null,
): Promise<[Entry[], VaultError[]]> {
  const rows: Entry[] = [];
  const [found, errors] = await vaultKeys(fl);
  for (const v of found) {
    const f = v.facts, p = v.ptr;
    if ((site && f.keystand_site !== site) || f.keystand_state === "revoked") continue;
    const row: Entry = {
      key_id: f.keystand_id,
      site: f.keystand_site,
      readFrom: v.store,
      checkedAt: facts.iso(clock ? clock() : facts.utcnow()),
      validUntil: f.keystand_expires ?? null,
    };
    let secret: Secret | null = null;
    try {
      secret = await verifiedValue(fl, v.store, { ...p, key_id: f.keystand_id }, true);
    } catch (x) {
      if (!isStoreErr(x)) throw x;
      row.why = `couldn't read it (${kindOf(x)})`;
    }
    const recipe = await recipeFor(f.keystand_site);
    let ok: boolean | null;
    if (secret === null) {
      ok = null;
      if (!("why" in row)) row.why = "the item's id doesn't match its value";
    } else if (!recipe?.check) {
      ok = null;
      row.why = "the recipe has no check endpoint";
    } else {
      ok = await check(recipe, secret.revealStr(), f.keystand_site);
      if (ok === false) {
        ok = null;
        row.why = "the site said unauthorised; not written to the vault (invalid needs a second answer 10+ " +
          "minutes later: adopt the key to track it)";
      } else if (ok === null) row.why = "the check endpoint didn't give a clear answer";
    }
    row.validity = ok === true ? "valid" : "unknown";
    if (ok === true && f.keystand_state === "invalid") {
      const e = facts.rowFromFacts(f, { via: `vault:${v.store}`, machine: fl.machine });
      e.sha256 = await secret!.sha256();
      e.pointers = [p];
      e.status = "active";
      facts.event(e, fl.machine, "state changed", "invalid -> live");
      try {
        await fl.openStore(v.store, null, p.scope ?? null).writeFacts(p, fl.ctx(e), facts.build(e));
        row.written = true;
      } catch (x) {
        if (!isStoreErr(x)) throw x;
        row.why = `couldn't write the state back (${kindOf(x)})`;
      }
    }
    rows.push(row);
  }
  return [rows, errors];
}

// ---------------------------------------------------------------- facts export / import (no vault)
/** Facts and full history of every key (never values, hints, hashes, paths or siteRecord). */
export function exportFacts(entries: Entry[], machine: string, at: Date = facts.utcnow()): Entry {
  const keys: Entry[] = [];
  for (const e of entries) {
    if (!valid("key_id", e?.id ?? "") || !valid("site", e?.site ?? "")) continue;
    const f = facts.build(e, { now: at });
    delete f.keystand_minting;
    f.keystand_history = facts.historyLines(e, 0);
    keys.push(f);
  }
  return { schema: EXPORT_SCHEMA, exportedAt: facts.iso(at), machine, keys };
}

/** Write the export 0600 (never through a symlink). */
export async function writeExport(path: string, data: Entry): Promise<void> {
  const p = resolvePath(path);
  fs.allow(dirname(p));
  if (await fs.isSymlink(p)) throw new Error("refusing to write through a symlink");
  await fs.writeAtomic0600(p, dumps(data, { indent: 2 }) + "\n");
}

export async function readExport(path: string): Promise<unknown> {
  const p = resolvePath(path);
  fs.allow(dirname(p));
  return JSON.parse(await fs.readText(p));
}

/** Rows from another machine's export, status `elsewhere`: listed, never reused, checked, rotated or revoked here (no
 * value, no row identity). A key this ledger already holds keeps its row; its history gains the other machine's
 * events. Returns {imported, merged, skipped}. */
export async function importFacts(fl: Flow, data: unknown): Promise<Entry> {
  const d = data as Entry;
  if (
    !d || typeof d !== "object" || Array.isArray(d) ||
    !(d.schema === EXPORT_SCHEMA || OLD_EXPORT_SCHEMAS.includes(d.schema)) || !Array.isArray(d.keys)
  ) throw new Error(`not a ${EXPORT_SCHEMA} file`);
  const imported: Entry[] = [], merged: Entry[] = [], skipped: Entry[] = [];
  const machineOk = typeof d.machine === "string" && facts.MACHINE_RE.test(d.machine);
  await fl.ledger.edit((entries) => {
    const byId = new Map<string, Entry>(entries.map((x) => [x?.id, x]));
    for (const raw of d.keys.slice(0, 10000)) {
      const isObj = raw && typeof raw === "object" && !Array.isArray(raw);
      const rh = isObj ? raw.keystand_history : null;
      const f = facts.parse({
        ...(isObj ? raw : {}),
        keystand_history: isObj
          ? (Array.isArray(rh) || typeof rh === "string" ? rh.slice(-facts.HISTORY_KEEP) : rh || [])
          : null,
      });
      if (!f) {
        skipped.push({ why: "not valid facts" });
        continue;
      }
      const full: unknown[] = Array.isArray(rh) ? rh : [];
      const hist = facts.eventsFromLines(
        full.slice(-1000).filter((x) => typeof x === "string" && facts.historyIn([x])),
      );
      const kid: string = f.keystand_id;
      const old = byId.get(kid);
      if (old) {
        const have: Entry[] = old.history ?? [];
        const add = hist.filter((h) => !have.some((x) => sameJson(x, h)));
        if (add.length) {
          old.history = [...have, ...add].map((h, i) => [h, i] as const).sort((a, b) => {
            const ka = String(a[0].at), kb = String(b[0].at);
            return ka < kb ? -1 : ka > kb ? 1 : a[1] - b[1];
          }).map(([h]) => h);
        }
        merged.push({ key_id: kid, site: f.keystand_site, events: add.length });
        continue;
      }
      const e = facts.rowFromFacts(f, { via: "import", machine: fl.machine, at: now() });
      e.status = "elsewhere";
      if (f.keystand_state) e.sharedState = f.keystand_state;
      e.history = hist;
      facts.event(
        e,
        fl.machine,
        "imported",
        facts.detail("from a facts export", machineOk ? `(machine ${d.machine})` : null),
      );
      entries.push(e);
      byId.set(kid, e);
      imported.push({ key_id: kid, site: e.site, label: e.label ?? null, state: e.sharedState ?? null });
    }
  });
  return { imported, merged, skipped };
}

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
