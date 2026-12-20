// keystand Phase 4: existing keys (docs/key-lifecycle-ux.md §2.2-2.5, §2.9; docs/research/key-masks.md).
//   discover <site>              read the keys page (or Cloudflare's token API): every row becomes a tracked entry
//                                with no value (origin discovered); rows that vanished from a complete page -> gone
//   identify <src>               which site/key type a local value is, which ledger key or site row it fits (local)
//   link <id> --from <src>       a local copy that fits exactly that row at STRONG or better becomes `linked`
//   track [--site S]             findings over tracked keys: expiring, unused, no local copy, stale checks
//   replace <id> --from <src>    an owner-supplied new value written to every confirmed place of the old one
// <src> = path:VAR (an env file), path:LINE (a line of a file), store:LOC (a store item, e.g. keychain:site:id) or
// "-" (stdin, not echoed). Values are read in memory only; nothing printed or stored holds one. No paths are stored.
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { dirname, join, resolve } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import * as labels from "../core/labels.ts";
import { valid } from "../core/idents.ts";
import { resolveRecipe } from "../core/resolve.ts";
import { human, result } from "../core/result.ts";
import { type Catalog, compileCatalog, loadPatternFiles } from "../core/catalog.ts";
import * as masks from "../core/masks.ts";
import { normalize as normalizeSites } from "../core/siteprofiles.ts";
import { LedgerDb } from "../core/db.ts";
import { closeFlow, flowFor, shortKeyRegexFor } from "../helper/phase4.ts";
import { clampHint, type Flow, keyHint, Project, projectRoot } from "../helper/flow.ts";
import { now, Secret, StoreError } from "../helper/stores/base.ts";
import { tryFingerprint } from "../helper/fingerprint.ts";
import { checkKeyUnlessBlocked } from "../helper/blockguard.ts";
import { keyFlags, ownerFromWhoami, recipePrefix, validateKey, whoami } from "../helper/sitekeys.ts";
import { Rotator } from "../helper/rotate.ts";
import { checkManualKey } from "../learn/hooks.ts";
import { call, type Ctx, HelperDown, loadBrief, UsageError } from "./next.ts";
import { driverOf, envValue } from "./phase4.ts";
import { agentText } from "../core/injection.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;
const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);
const show = (c: Ctx, o: Obj) => c.out(dumps(o, { indent: 2 }));
const enc = new TextEncoder();

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- the catalog
let catalogCache: Catalog | null = null;
/** The shipped catalog (the checkout's patterns/) merged with the user's ~/.keystand/patterns/ (same id: the user's). */
export async function catalog(c: Ctx): Promise<Catalog | null> {
  if (catalogCache) return catalogCache;
  const byId = new Map<string, any>();
  for (const dir of [...(c.repo ? [join(c.repo, "patterns")] : []), join(c.home, "patterns")]) {
    fs.allow(dir);
    if (!(await fs.isDir(dir))) continue;
    try {
      for (const f of await loadPatternFiles(dir)) {
        for (const kt of (f.data as any)?.keyTypes ?? []) byId.set(kt.id, kt);
      }
    } catch { /* a broken catalog file: skip it */ }
  }
  if (!byId.size) return null;
  catalogCache = compileCatalog([...byId.values()]);
  return catalogCache;
}

// ---------------------------------------------------------------- reading a value from a source
export interface Source {
  kind: "env" | "line" | "store" | "stdin";
  /** what the output may show: a file name and variable, or a store and item (never the value) */
  shown: string;
  varName: string | null;
  /** a ledger pointer for this place, when it can be one (an env var in a project, a store item) */
  pointer: Obj | null;
  projectRoot: string | null;
}

async function readStdinSecret(): Promise<string> {
  const chunks: Uint8Array[] = [];
  const buf = new Uint8Array(4096);
  for (;;) {
    const n = await Deno.stdin.read(buf);
    if (!n) break;
    chunks.push(buf.slice(0, n));
    if (chunks.reduce((a, b) => a + b.length, 0) > 8192) break;
  }
  const all = new Uint8Array(chunks.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const ch of chunks) {
    all.set(ch, o);
    o += ch.length;
  }
  return new TextDecoder().decode(all).trim();
}

/** [value, source] or throws a message (never containing the value). */
export async function readSource(_c: Ctx, fl: Flow, spec: string, cat: Catalog | null): Promise<[string, Source]> {
  if (spec === "-") {
    return [await readStdinSecret(), {
      kind: "stdin",
      shown: "stdin",
      varName: null,
      pointer: null,
      projectRoot: null,
    }];
  }
  const i = spec.lastIndexOf(":");
  if (i <= 0) throw new Error("--from takes path:VAR, path:LINE, store:ITEM or - (stdin)");
  const head = spec.slice(0, i), tail = spec.slice(i + 1);
  const storeName = spec.slice(0, spec.indexOf(":"));
  if (storeName in fl.registry && !head.includes("/") && !head.startsWith(".")) {
    const loc = spec.slice(spec.indexOf(":") + 1);
    const ptr = { store: storeName, loc, scope: {} };
    const s = await fl.openStore(storeName).read(ptr as any);
    return [s.revealStr(), {
      kind: "store",
      shown: `${storeName}: ${loc}`,
      varName: null,
      pointer: { ...ptr, at: now() },
      projectRoot: null,
    }];
  }
  const path = resolve(head);
  fs.allow(dirname(path));
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (/^\d+$/.test(tail)) {
    const lines = (await fs.readText(path)).split(/\r\n|\n|\r/);
    const line = lines[parseInt(tail, 10) - 1] ?? "";
    const hits = cat ? cat.scanText(line, { includePrefixless: true }) : [];
    if (hits.length !== 1) {
      throw new Error(`${base}:${tail}: ${hits.length ? "several" : "no"} key-shaped values on that line`);
    }
    return [line.slice(hits[0].start, hits[0].end), {
      kind: "line",
      shown: `${base}:${tail}`,
      varName: null,
      pointer: null,
      projectRoot: null,
    }];
  }
  if (!valid("var", tail)) throw new Error(`${tail} isn't a variable name`);
  const v = await envValue(path, tail);
  if (v === null) throw new Error(`${tail} not found in ${base}`);
  const root = await projectRoot(dirname(path));
  let pointer: Obj | null = null;
  if (base.startsWith(".env") && valid("file", base) && dirname(path) === root) {
    const pid = await fl.cfg.projectId(root);
    pointer = { store: "env", loc: `env:${pid}:${tail}`, scope: { project: pid, file: base }, at: now(), name: tail };
  }
  return [v, { kind: "env", shown: `${base}: ${tail}`, varName: tail, pointer, projectRoot: root }];
}

// ---------------------------------------------------------------- identify
async function identifyValue(_c: Ctx, fl: Flow, value: string, src: Source, cat: Catalog | null) {
  const id = cat?.identify(value, src.varName ? { envVar: src.varName } : {}) ?? null;
  const entries = await fl.ledger.load();
  const sha = await new Secret(value).sha256();
  const fp = await tryFingerprint(fl.home, value);
  const known = entries.find((e) => e.sha256 === sha || (fp && e.fingerprint === fp)) ?? null;
  const sites = [...new Set((id?.candidates ?? []).map((x) => x.site))];
  const matches: Obj[] = [];
  for (const site of sites) {
    const rows = entries.filter((e) => e.site === site && e.siteRecord?.display && e.status !== "revoked");
    if (!rows.length || !cat) continue;
    const kt = id!.candidates.find((x) => x.site === site)!;
    const recs = masks.grade(
      [{ value, keyType: kt.id, place: { source: src.kind }, fp }],
      rows.map((e) => ({
        entry: e.id,
        keyType: kt.id,
        display: e.siteRecord.display,
        siteLabel: e.siteLabel ?? e.label ?? null,
        created: e.createdOnSite ?? null,
        siteKeyId: e.siteRecord.siteKeyId ?? null,
        fingerprint: e.fingerprint ?? null,
        status: e.status,
      })),
      (t) => cat.get(t) as any,
    );
    for (const r of recs) matches.push({ site, ...r, candidate: { keyType: r.candidate.keyType } });
  }
  return { id, known, matches, sha, fp };
}

export async function cmdIdentify(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (!pos[0]) throw new UsageError("identify <path:VAR | path:LINE | store:ITEM | -> [--json]");
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  try {
    const cat = await catalog(c);
    let value: string, src: Source;
    try {
      [value, src] = await readSource(c, fl, pos[0], cat);
    } catch (x) {
      c.err(`keystand: ${(x as Error).message}`);
      return 1;
    }
    const r = await identifyValue(c, fl, value, src, cat);
    value = "";
    const doc = {
      schema: "keystand.identify/1",
      source: src.shown,
      length: r.id?.length ?? null,
      certainty: r.id?.certainty ?? "unknown",
      types: (r.id?.candidates ?? []).map((t) => ({
        id: t.id,
        site: t.site,
        name: t.displayName,
        secret: t.secret,
        envVars: t.envVars,
      })),
      ledger: r.known ? keyFlags(r.known) : null,
      rows: r.matches.map((m) => ({
        site: m.site,
        entry: m.entry,
        grade: m.grade,
        evidence: m.evidence,
        alternatives: m.alternatives,
      })),
      next: r.known ? [] : r.id?.candidates?.length
        ? [{
          who: "agent",
          command: `keystand discover ${r.id.candidates[0].site}`,
          why: "list the site's keys, then link",
        }]
        : [],
    };
    if (f["--json"]) show(c, doc);
    else {
      c.out(`${src.shown}: ${doc.types.length ? doc.types.map((t: Obj) => t.name).join(" or ") : "unknown key type"}`);
      if (r.known) c.out(`  already in Keystand: ${r.known.id} ${r.known.label || ""} (${r.known.site})`);
      for (const m of doc.rows) c.out(`  ${m.site}: ${m.grade.toLowerCase()}${m.entry ? ` (${m.entry})` : ""}`);
      c.out("No values were shown or stored.");
    }
    return 0;
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- discover
export function siteLabelOf(row: Obj): string | null {
  let t = String(row.text ?? "");
  if (row.display) t = t.replace(row.display, " ");
  t = t.replace(/\[KEY-LIKE[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  const first = t.split(/ (?=Created|Last|Never|Expires|Copy|Delete|Revoke|Edit)/)[0] ?? "";
  const s = first.slice(0, 80).trim();
  // page text that isn't label-shaped never reaches the ledger (it would be unvalidated page text)
  return s && valid("label", s.replace(/ /g, "-").slice(0, 120)) ? s : null;
}

async function knownLogins(home: string, site: string): Promise<string[]> {
  try {
    const d = normalizeSites(JSON.parse(await fs.readText(join(home, "sites.json"))));
    return [...new Set((d.sites[site] ?? []).map((r) => r.account).filter((a): a is string => !!a))];
  } catch {
    return [];
  }
}

/** Upsert discovered rows into the ledger (pure over the entries: exported for tests). Returns [rows, gone]. */
export async function upsertDiscovered(
  entries: Obj[],
  site: string,
  account: string | null,
  rows: Obj[],
  o: { complete: boolean; via: "page" | "api"; at: string; owner: string; ownerEvidence: string[] },
): Promise<[Obj[], string[]]> {
  const seen = new Set<string>();
  const outRows: Obj[] = [];
  for (const row of rows) {
    const sid = row.siteKeyId ?? null;
    const disp = row.display ?? null;
    const name = row.siteLabel ?? null;
    let e = entries.find((x) =>
      x.site === site && (x.account ?? null) === account &&
      ((sid && x.siteRecord?.siteKeyId === sid) || (!sid && disp && x.siteRecord?.display === disp &&
        (x.siteLabel ?? null) === name))
    );
    let linked: string | null = null;
    if (!e) {
      // a key Keystand made or linked that shows the same row: keep it, just note the sighting
      e = entries.find((x) =>
        x.site === site && x.origin !== "discovered" && x.status !== "revoked" &&
        ((sid && x.siteRecord?.siteKeyId === sid) || (disp && x.siteRecord?.display === disp))
      );
      if (e) linked = e.id;
    }
    if (!e) {
      const id = (await sha256Hex(`${site}\u0000${account ?? ""}\u0000${sid ?? `${disp}\u0000${name}`}`)).slice(0, 12);
      e = {
        id,
        site,
        status: "active",
        label: null,
        account,
        hint: clampHint(disp), // the site's display stays verbatim in siteRecord; the hint is at most 8 + 4
        createdAt: o.at,
        source: "discover",
        v: 2,
        pointers: [],
        pending: [],
        origin: "discovered",
        owner: o.owner,
        ownerEvidence: o.ownerEvidence,
        management: "tracked",
        valueKnown: false,
        discoveredAt: o.at,
      };
      entries.push(e);
    }
    seen.add(e.id);
    if (e.status === "gone" && e.origin === "discovered") {
      e.row = { ...(e.row ?? {}), grade: "CONFLICT", evidence: ["reappeared"] };
    }
    if (e.origin === "discovered") {
      e.siteLabel = name;
      e.siteRecord = {
        display: disp,
        siteKeyId: sid,
        rowText: null,
        matchedBy: "discover",
        confidence: sid ? "strong" : "weak",
        rowBy: sid ? "siteKeyId" : disp ? "display" : null,
        checkedAt: o.at,
      };
    }
    e.row = {
      ...(e.row ?? {}),
      ...(row.lastUsed !== undefined ? { lastUsed: { at: row.lastUsed, source: o.via, seenAt: o.at } } : {}),
      ...(row.createdOnSite ? { createdOnSite: row.createdOnSite } : {}),
      firstSeenAt: e.row?.firstSeenAt ?? o.at,
      lastSeenAt: o.at,
    };
    if (row.expiresOn && !e.validUntil) e.validUntil = String(row.expiresOn).slice(0, 10);
    if (Array.isArray(row.perms) && e.origin === "discovered") {
      e.perms = row.perms;
      e.scope = row.scope ?? {};
      e.permsSource = "site";
      e.permsAt = o.at;
    }
    outRows.push({
      key_id: e.id,
      siteKeyId: sid,
      siteLabel: name,
      display: disp,
      createdOnSite: row.createdOnSite ?? null,
      lastUsed: row.lastUsed !== undefined
        ? { at: row.lastUsed, granularity: o.via === "api" ? "minute" : "day" }
        : null,
      origin: e.origin,
      management: keyFlags(e).management,
      linked,
    });
  }
  const gone: string[] = [];
  if (o.complete) {
    for (const e of entries) {
      if (e.site !== site || (e.account ?? null) !== account || seen.has(e.id)) continue;
      if (e.origin !== "discovered" || !["active", "expired"].includes(e.status)) continue;
      e.status = "gone";
      e.goneAt = o.at;
      gone.push(e.id);
    }
  } else {
    for (const e of entries) {
      if (e.site === site && e.origin === "discovered" && !seen.has(e.id) && e.status === "active") {
        e.row = { ...(e.row ?? {}), notSeen: (e.row?.notSeen ?? 0) + 1 };
      }
    }
  }
  return [outRows, gone];
}

export async function cmdDiscover(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const site = pos[0];
  if (!site || !pyMatch(SITE_RE, site)) throw new UsageError("discover <site> [--account A] [--json]");
  const asJson = !!f["--json"];
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  try {
    const at = new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
    let rows: Obj[] = [], account: string | null = str(f, "--account"), complete = false, via: "page" | "api" = "page";
    if (site === "cloudflare") {
      let cf: any = null;
      try {
        cf = await import("../helper/apimint/cloudflare.ts");
      } catch { /* not built */ }
      if (!cf?.listTokens) {
        show(
          c,
          result("error", {
            site,
            error: "Cloudflare discover needs the API module (keystand get cloudflare --label keystand-token-creator)",
          }),
        );
        return 1;
      }
      try {
        const api = new cf.Cloudflare(fl, { account }); // one token creator per Cloudflare login: --account picks it
        rows = await cf.listTokens(await api.creator());
        complete = true;
        via = "api";
      } catch (x) {
        const res = {
          ...result("needs_human", {
            site,
            error: (x as Error).message,
            human: human("keystand get cloudflare --label keystand-token-creator"),
          }),
          schema: "keystand.discover/1",
        };
        if (asJson) show(c, res);
        else c.err(`keystand: ${(x as Error).message}`);
        return 2;
      }
    } else {
      let st: number, r: any;
      try {
        [st, r] = await call(c.home, "POST", "/p4/keyrows", { site, account, profile: str(f, "--profile") }, 200_000);
      } catch (x) {
        if (!(x instanceof HelperDown)) throw x;
        const res = {
          ...result("needs_human", {
            site,
            error: "Keystand isn't running",
            human: human("Start it: keystand start", `keystand discover ${site}`),
          }),
          schema: "keystand.discover/1",
          reason: "helper_down",
        };
        if (asJson) show(c, res);
        else c.err("keystand: Keystand isn't running (keystand start)");
        return 2;
      }
      if (st !== 200) {
        const res = {
          ...result(st === 409 ? "needs_human" : "error", { site, error: String(r?.error ?? st) }),
          schema: "keystand.discover/1",
        };
        if (asJson) show(c, res);
        else c.err(`keystand: ${r?.error ?? st}`);
        return st === 409 ? 2 : 1;
      }
      const d = r.data ?? {};
      if (d.status !== "ok") {
        const res = {
          ...result("needs_human", {
            site,
            error: `the keys page didn't load (${d.status})`,
            human: human(`Sign in to ${site} in Chrome, then run it again`, `keystand discover ${site}`),
          }),
          schema: "keystand.discover/1",
          reason: "signed_out",
        };
        if (asJson) show(c, res);
        else c.err(`keystand: sign in to ${site} in Chrome (nothing was written)`);
        return 2;
      }
      if (account && d.account && d.account !== account) {
        const res = {
          ...result("needs_human", { site, error: `signed in as ${d.account}, not ${account}` }),
          schema: "keystand.discover/1",
          reason: "wrong_account",
        };
        if (asJson) show(c, res);
        else c.err(`keystand: Chrome is signed in to ${site} as ${d.account}, not ${account}. Nothing was written.`);
        return 2;
      }
      account = d.account ?? account;
      complete = d.complete === true && !!account; // never mark rows gone without knowing whose page this was
      const { siteId } = await import("../core/rows.ts");
      rows = (d.rows ?? []).map((x: Obj) => ({
        display: typeof x.display === "string" ? x.display : null,
        siteKeyId: siteId(x),
        siteLabel: agentText(siteLabelOf(x), 80) || null, // row text from the page: one clean line, never an instruction
      }));
    }
    const logins = await knownLogins(c.home, site);
    // the keys page loaded signed in, in one of the user's own Chrome profiles: the user's (or team's) keys (§1.1a,
    // "a row on a keys page the user is signed in to"); unknown only when the page named an account the user's
    // known site logins don't include
    const owner = account && logins.length && !logins.includes(account) ? "unknown" : "yours";
    let outRows: Obj[] = [], gone: string[] = [];
    await fl.ledger.edit(async (entries) => {
      [outRows, gone] = await upsertDiscovered(entries, site, account, rows, {
        complete,
        via,
        at,
        owner,
        ownerEvidence: owner === "yours" ? ["row-match"] : [],
      });
    });
    const lg = fl.ledger.inner;
    if (lg instanceof LedgerDb) {
      await lg.recordDiscover({ site, account, complete, rows: rows.length, gone: gone.length, at } as any).catch(
        () => {},
      );
    }
    const doc = {
      schema: "keystand.discover/1",
      status: "ok",
      exit: 0,
      site,
      account,
      complete,
      via,
      rows: outRows,
      gone,
      next: outRows.some((r) => r.origin === "discovered")
        ? [{
          who: "agent",
          command: `keystand where --site ${site} --json`,
          why: "find local copies of the keys Keystand has never seen",
        }]
        : [],
    };
    if (asJson) show(c, doc);
    else {
      c.out(`${site}${account ? `, account ${account}` : ""}: ${outRows.length} key(s) on the site.`);
      for (const r of outRows) {
        c.out(`  ${r.linked ? "keystand's" : "found    "} ${r.siteLabel ?? "(no name)"}  ${r.display ?? ""}`);
      }
      if (gone.length) c.out(`  ${gone.length} no longer on the site (marked gone): ${gone.join(", ")}`);
      if (!complete) c.out("  (the page or account couldn't be confirmed, so nothing was marked gone)");
      c.out("Nothing on the site was changed.");
    }
    return 0;
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- link
export async function cmdLink(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const from = str(f, "--from");
  if (!pos[0] || !from) throw new UsageError("link <id> --from <path:VAR | store:ITEM | -> [--yes] [--json]");
  const asJson = !!f["--json"];
  const out = (status: any, o: Obj) => {
    const r = {
      ...result(status, {
        site: o.entry?.site ?? null,
        entry: o.entry,
        error: o.error ?? null,
        human: o.human ?? null,
        notes: o.notes ?? [],
        candidates: o.candidates ?? null,
        action: o.action ?? "refused",
      }),
      schema: "keystand.link/1",
      reason: o.reason ?? null,
      ...(o.extra ?? {}),
    };
    if (asJson) show(c, r);
    else {
      if (o.error) c.err(`keystand: ${o.error}`);
      for (const n of o.notes ?? []) c.out(`keystand: ${n}`);
      if (o.human) c.err(`keystand: needs a human: ${o.human.action}`);
    }
    return r.exit;
  };
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  try {
    const entries = await fl.ledger.load();
    const [e, prob, hits] = labels.resolve(entries, pos[0]);
    if (!e) {
      return out(hits.length > 1 ? "needs_human" : "error", {
        error: prob,
        reason: hits.length > 1 ? "ambiguous" : "not_found",
        candidates: hits.length > 1 ? hits.map(labels.candidate) : null,
      });
    }
    const cat = await catalog(c);
    let value: string, src: Source;
    try {
      [value, src] = await readSource(c, fl, from, cat);
    } catch (x) {
      return out("error", { entry: e, error: (x as Error).message, reason: "unreadable" });
    }
    const [recipe] = await resolveRecipe(e.site, { ...c.places, warn: () => {} });
    const shortRx = await shortKeyRegexFor({ o: { home: c.home, repo: c.repo } }, e.site, recipe);
    const [k, why] = validateKey(value, recipePrefix(recipe), shortRx);
    if (!k) return out("error", { entry: e, error: `that isn't a ${e.site} key (${why})`, reason: "not_a_key" });
    const why2 = checkManualKey(value, {
      brief: await loadBrief(c, e.site).catch(() => null),
      prefix: recipePrefix(recipe),
      ...(shortRx ? { regex: shortRx } : {}),
    });
    if (why2) return out("error", { entry: e, error: `that isn't a ${e.site} key (${why2})`, reason: "not_a_key" });
    const sha = await new Secret(value).sha256();
    const same = entries.find((x) => x.sha256 === sha);
    if (same) {
      return out("ok", {
        entry: same,
        action: "linked",
        notes: [`already known as ${same.label || same.id}`],
        extra: { already: true, key: keyFlags(same) },
      });
    }
    // grade the value against every row of the site and account (key-masks §3.4)
    const id = cat?.identify(value, src.varName ? { envVar: src.varName } : {}) ?? null;
    const kt = id?.candidates.find((t) => t.site === e.site) ?? null;
    const rows = entries.filter((x) =>
      x.site === e.site && (x.account ?? null) === (e.account ?? null) && x.siteRecord?.display &&
      !["revoked", "gone"].includes(x.status)
    );
    let grade: masks.Grade = "NONE", evidence: unknown[] = [], alternatives: string[] = [];
    if (kt && cat) {
      const recs = masks.grade(
        [{ value, keyType: kt.id, place: { source: src.kind }, fp: null }],
        rows.map((x) => ({
          entry: x.id,
          keyType: kt.id,
          display: x.siteRecord.display,
          siteLabel: x.siteLabel ?? x.label ?? null,
          siteKeyId: x.siteRecord.siteKeyId ?? null,
          status: x.status,
        })),
        (t) => cat.get(t) as any,
      );
      const mine = recs.find((r) => r.entry === e.id) ?? null;
      const any = recs.filter((r) => r.entry);
      if (mine) {
        grade = mine.grade;
        evidence = mine.evidence;
        alternatives = mine.alternatives;
      } else if (any.length) {
        grade = "NONE";
        alternatives = any.map((r) => r.entry!);
      }
    }
    if (!["STRONG", "EXACT"].includes(grade)) {
      const reason = grade === "AMBIGUOUS"
        ? "ambiguous"
        : grade === "PROBABLE"
        ? "probable"
        : grade === "CONFLICT"
        ? "conflict"
        : "no_fit";
      const msg = grade === "AMBIGUOUS"
        ? `several ${e.site} keys fit that value; Keystand can't tell which one it is`
        : grade === "PROBABLE"
        ? `that value probably is ${e.siteLabel || e.id}, but too few characters are visible to be sure`
        : grade === "CONFLICT"
        ? "conflicting evidence: Keystand won't link it"
        : `that value doesn't fit ${e.siteLabel || e.id}'s masked text on ${e.site}`;
      return out("needs_human", {
        entry: e,
        error: msg,
        reason,
        candidates: alternatives.map((a) => labels.candidate(entries.find((x) => x.id === a) ?? { id: a })),
        human: human(
          grade === "PROBABLE"
            ? `Compare on ${e.site}; a human can pin the row: keystand match ${e.id} --pick`
            : "Nothing was linked.",
          grade === "NONE" ? `keystand discover ${e.site}` : undefined,
        ),
        extra: { grade, evidence },
      });
    }
    // does it still work? invalid -> a dead copy, never linked
    let validity: boolean | null = null;
    try {
      const [st, r] = await call(c.home, "POST", "/p4/checkvalue", { site: e.site, key: value }, 60_000);
      validity = st === 200 ? r?.valid ?? null : null;
    } catch {
      validity = recipe?.check ? await checkKeyUnlessBlocked(c.places, e.site, recipe, value) : null;
    }
    if (validity === false) {
      return out("error", {
        entry: e,
        error: `this key no longer works on ${e.site}; nothing to link (delete the copy)`,
        reason: "invalid",
      });
    }
    // owner: who-am-I (recipe/brief field `whoami`), else the row on the user's own page
    const brief = await loadBrief(c, e.site).catch(() => null);
    const acct = await whoami(recipe, brief, value);
    const logins = await knownLogins(c.home, e.site);
    const w = ownerFromWhoami(acct, logins);
    let owner = acct ? w.owner : (e.owner ?? "unknown");
    const ownerEvidence = [...new Set([...(e.ownerEvidence ?? []), ...w.evidence])];
    // --owner: what the human says (evidence "user"), proven by a click in the Keystand popup (never by a flag alone)
    const said = str(f, "--owner");
    if (said && ["yours", "team", "external"].includes(said)) {
      let approved = false;
      try {
        const [st, r] = await call(c.home, "POST", "/p4/approve", {
          id: e.id,
          action: "owner",
          owner: said,
          cwd: Deno.cwd(), // the project's .keystand.json may tighten revoke_approval
        }, 200_000);
        approved = st === 200 && r?.approved === true;
      } catch { /* helper down: not approved */ }
      if (approved) {
        owner = said;
        ownerEvidence.push("user");
      }
    }
    if (!["yours", "team"].includes(owner)) {
      return out("needs_human", {
        entry: e,
        error: `${e.siteLabel || e.id} isn't known to be yours (owner ${owner}); link needs owner yours or team`,
        reason: "not_owner",
        human: human("Say whose key it is: keystand link … --owner yours (if it is yours)"),
      });
    }
    if (driverOf(f) === "human" && !f["--yes"]) {
      c.err(
        `keystand: link ${src.shown} to "${e.siteLabel || e.id}" (${
          e.siteRecord?.display ?? ""
        }) on ${e.site}? re-run with --yes`,
      );
      return 2;
    }
    const fp = await tryFingerprint(fl.home, value);
    const hint = keyHint(value, recipePrefix(recipe));
    // decision 7: no extra copy; the place it lives in is the pointer. Keychain only if that place can't be read back.
    const pointers: Obj[] = [];
    const notes: string[] = [];
    if (src.pointer) pointers.push(src.pointer);
    else {
      const rec = fl.cfg.recovery();
      if (rec) {
        const tmp = {
          ...e,
          sha256: sha,
          var: src.varName ?? e.var ?? `${e.site.toUpperCase().replaceAll("-", "_")}_API_KEY`,
        };
        try {
          const p = await fl.openStore(rec).store(fl.ctx(tmp), new Secret(value));
          pointers.push(Object.fromEntries(Object.entries(p).filter(([kk]) => !kk.startsWith("_"))));
          notes.push(
            `${src.shown} can't be read back by Keystand, so a copy went to ${rec} (the only place Keystand keeps one)`,
          );
        } catch (x) {
          if (!(x instanceof StoreError)) throw x;
          notes.push(`couldn't keep a copy in ${rec}: ${x.message}`);
        }
      }
    }
    value = "";
    const updated = await fl.ledger.update(e.id, (x) => {
      x.sha256 = sha;
      if (fp) x.fingerprint = fp;
      x.hint = hint;
      x.valueKnown = true;
      x.owner = owner;
      x.ownerEvidence = ownerEvidence;
      if (acct) x.ownerAccountId = acct;
      if (x.origin === "discovered" || !x.origin) x.origin = x.origin ?? "imported";
      x.management = "linked";
      x.row = { ...(x.row ?? {}), grade, evidence };
      x.siteRecord = { ...(x.siteRecord ?? {}), confidence: "strong", matchedBy: `link:${grade.toLowerCase()}` };
      x.pointers = [...(x.pointers ?? []), ...pointers];
      x.linkedAt = now();
      if (src.varName && !x.var) x.var = src.varName;
      if (validity === true) {
        x.validity = "valid";
        x.checkedAt = now();
      }
    });
    return out("ok", {
      entry: updated,
      action: "linked",
      notes: [...notes, ...(validity === null ? ["the site's check gave no clear answer; linked anyway"] : [])],
      extra: { key: keyFlags(updated), grade, from: src.shown },
    });
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- track (findings)
const DAY = 86400000;
export function trackFindings(entries: Obj[], nowMs = Date.now()): Obj[] {
  const out: Obj[] = [];
  const add = (severity: string, kind: string, e: Obj, text: string, fix: string | null) =>
    out.push({
      severity,
      kind,
      key_id: e.id,
      site: e.site,
      account: e.account ?? null,
      label: e.siteLabel || e.label || null,
      text,
      fix: fix ? { who: "human", command: fix } : null,
    });
  for (const e of entries) {
    if (["revoked", "gone"].includes(e.status)) continue;
    const f = keyFlags(e);
    const vu = e.validUntil ? Date.parse(String(e.validUntil).slice(0, 10) + "T00:00:00Z") : NaN;
    if (Number.isFinite(vu)) {
      if (vu < nowMs && (e.pointers ?? []).length) {
        add(
          "red",
          "expired-in-places",
          e,
          `${f.label ?? e.id} expired but is still in ${e.pointers.length} place(s)`,
          `keystand rotate ${e.id}`,
        );
      } else if (vu - nowMs <= 14 * DAY && e.status === "active") {
        add(
          "yellow",
          "expiring",
          e,
          `${f.label ?? e.id} expires ${String(e.validUntil).slice(0, 10)}`,
          `keystand rotate ${e.id}`,
        );
      }
    }
    const lu = e.row?.lastUsed;
    if (lu) {
      const at = typeof lu === "string" ? lu : lu.at;
      const t = at === null ? null : Date.parse(at);
      const created = Date.parse(e.row?.createdOnSite ?? e.createdAt ?? "");
      if (
        (t !== null && Number.isFinite(t) && nowMs - t > 90 * DAY) ||
        (t === null && Number.isFinite(created) && nowMs - created > 30 * DAY)
      ) {
        add(
          "yellow",
          "unused",
          e,
          `${f.label ?? e.id} ${
            t === null ? "was never used" : `unused for ${Math.floor((nowMs - t) / DAY)} days`
          } (the site says)`,
          `keystand revoke ${e.id}`,
        );
      }
    }
    if (e.origin === "discovered" && !f.valueKnown) {
      add(
        "info",
        "no-local-copy",
        e,
        `${f.label ?? e.id}: no local copy found on this machine (could be a server)`,
        `keystand where --site ${e.site}`,
      );
    }
    const ck = Date.parse(e.checkedAt ?? "");
    if (f.management === "managed" && e.status === "active" && (!Number.isFinite(ck) || nowMs - ck > 30 * DAY)) {
      add(
        "info",
        "stale-check",
        e,
        `${f.label ?? e.id} not checked for ${
          Number.isFinite(ck) ? Math.floor((nowMs - ck) / DAY) + " days" : "a long time"
        }`,
        `keystand check ${e.id}`,
      );
    }
  }
  const rank: Obj = { red: 0, yellow: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export async function cmdTrack(c: Ctx, _pos: string[], f: Flags): Promise<number> {
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  try {
    let entries = await fl.ledger.load();
    const site = str(f, "--site");
    if (site) entries = entries.filter((e) => e.site === site);
    const items = trackFindings(entries);
    const code = items.some((i) => i.severity === "red") ? 2 : items.some((i) => i.severity === "yellow") ? 3 : 0;
    if (f["--json"]) {
      show(c, {
        schema: "keystand.track/1",
        status: code === 0 ? "ok" : code === 2 ? "needs_human" : "partial",
        exit: code,
        items,
        keys: entries.map(keyFlags),
      });
    } else {
      if (!items.length) c.out(`OK: ${entries.length} key(s) look healthy.`);
      for (const i of items) {
        c.out(
          `${i.severity === "red" ? "✗" : i.severity === "yellow" ? "!" : "·"} ${i.site}: ${i.text}` +
            (i.fix ? `: ${i.fix.command}` : ""),
        );
      }
    }
    return code;
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- replace (rotation without minting)
export async function cmdReplace(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const from = str(f, "--from");
  if (!pos[0] || !from) throw new UsageError("replace <id> --from <path:VAR | store:ITEM | -> [--json]");
  const asJson = !!f["--json"];
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  const emitR = (status: any, o: Obj) => {
    const r = {
      ...result(status, {
        site: o.entry?.site ?? null,
        entry: o.entry,
        error: o.error ?? null,
        human: o.human ?? null,
        notes: o.notes ?? [],
        delivered: o.delivered ?? [],
        pending: o.pending ?? [],
        action: o.action ?? "refused",
      }),
      schema: "keystand.replace/1",
      reason: o.reason ?? null,
      ...(o.extra ?? {}),
    };
    if (asJson) show(c, r);
    else {
      for (const d of o.delivered ?? []) c.out(`keystand:   ✓ ${d.to || d.store}`);
      for (const n of o.notes ?? []) c.out(`keystand: ${n}`);
      if (o.error) c.err(`keystand: ${o.error}`);
    }
    return r.exit;
  };
  try {
    const entries = await fl.ledger.load();
    const [old, prob, hits] = labels.resolve(entries, pos[0]);
    if (!old) {
      return emitR(hits.length > 1 ? "needs_human" : "error", {
        error: prob,
        reason: hits.length > 1 ? "ambiguous" : "not_found",
      });
    }
    if (!["active", "invalid", "expired"].includes(old.status)) {
      return emitR("error", { entry: old, error: `key is ${old.status}`, reason: "status" });
    }
    let value: string, src: Source;
    try {
      [value, src] = await readSource(c, fl, from, await catalog(c));
    } catch (x) {
      return emitR("error", { entry: old, error: (x as Error).message, reason: "unreadable" });
    }
    const [recipe] = await resolveRecipe(old.site, { ...c.places, warn: () => {} });
    const shortRx = await shortKeyRegexFor({ o: { home: c.home, repo: c.repo } }, old.site, recipe);
    const [k, why] = validateKey(value, recipePrefix(recipe), shortRx);
    if (!k) return emitR("error", { entry: old, error: `that isn't a ${old.site} key (${why})`, reason: "not_a_key" });
    const why2 = checkManualKey(value, {
      brief: await loadBrief(c, old.site).catch(() => null),
      prefix: recipePrefix(recipe),
      ...(shortRx ? { regex: shortRx } : {}),
    });
    if (why2) {
      return emitR("error", { entry: old, error: `that isn't a ${old.site} key (${why2})`, reason: "not_a_key" });
    }
    const secret = new Secret(value);
    const sha = await secret.sha256();
    if (sha === old.sha256) {
      return emitR("error", { entry: old, error: "that is the same value as the old key", reason: "same_value" });
    }
    if (recipe?.check && (await checkKeyUnlessBlocked(c.places, old.site, recipe, value)) === false) {
      return emitR("error", {
        entry: old,
        error: `the new value doesn't work on ${old.site}; nothing was changed`,
        reason: "invalid",
      });
    }
    value = "";
    // every confirmed place of the old key (rotate's plan: certainty fingerprint/digest/delivery)
    const rt = new Rotator(fl, {
      mint: () => Promise.reject(new Error("no mint")),
      check: () => Promise.resolve(null),
      revoke: () => Promise.reject(new Error("no revoke")),
    });
    const repo = await projectRoot(Deno.cwd());
    const plan = await rt.plan(old, (await fs.exists(join(repo, ".git"))) ? repo : null, []);
    const nid = sha.slice(0, 12);
    const nw: Obj = {
      id: nid,
      site: old.site,
      status: "active",
      label: old.label ?? null,
      account: old.account ?? null,
      profile: old.profile ?? null,
      hint: keyHint(secret.revealStr(), recipePrefix(recipe)),
      sha256: sha,
      createdAt: now(),
      source: "replace",
      v: 2,
      pointers: [],
      pending: [],
      var: old.var ?? null,
      origin: "imported",
      owner: old.owner ?? (old.origin === "created" || !old.origin ? "yours" : "unknown"),
      ownerEvidence: old.ownerEvidence ?? [],
      management: "tracked",
      valueKnown: true,
      replaces: old.id,
    };
    for (const kk of ["perms", "scope", "permsSource", "permsAt", "ownerName", "purpose", "note"]) {
      if (kk in old) nw[kk] = old[kk];
    }
    const fp = await tryFingerprint(fl.home, secret);
    if (fp) nw.fingerprint = fp;
    await fl.ledger.edit((es) => {
      es.push(nw);
    });
    const delivered: Obj[] = [], pending: Obj[] = [];
    for (const t of plan.targets) {
      let proj = new Project();
      if (t.store === "env") {
        if (!repo || (await fl.cfg.projectId(repo)) !== t.project) {
          pending.push({
            store: t.store,
            error: "unreachable",
            message: "run `keystand replace` inside that project",
            fix: null,
          });
          continue;
        }
        proj = new Project(repo, t.project, join(repo, t.file || ".env"));
      }
      const [, d, p] = await fl.deliver(
        (await fl.ledger.get(nid))!,
        secret,
        [[t.store, { ...(t.opts ?? {}) }]],
        proj,
        t.name,
      );
      delivered.push(...d);
      pending.push(...p);
    }
    if (!delivered.length && src.pointer) {
      await fl.ledger.update(nid, (x) => {
        x.pointers = [src.pointer];
      });
    }
    await fl.ledger.update(old.id, (x) => {
      x.status = "gone";
      x.goneReason = "replaced";
      x.replacedBy = nid;
      x.goneAt = now();
    });
    const left = [...plan.unconfirmed, ...plan.unwritable, ...plan.manual];
    const notes = [
      `the new value is in ${delivered.length} place(s)` +
      (left.length ? `; ${left.length} other place(s) may still hold the old one (keystand where ${nid})` : ""),
      "the old key wasn't revoked by Keystand (its owner rotates it on their side)",
    ];
    return emitR(pending.length ? "partial" : left.length ? "needs_human" : "ok", {
      entry: await fl.ledger.get(nid),
      action: "replaced",
      delivered,
      pending,
      notes,
      human: left.length ? human(`Update the other ${left.length} place(s) by hand`, `keystand where ${nid}`) : null,
      extra: { old_key_id: old.id, key: keyFlags((await fl.ledger.get(nid))!) },
    });
  } finally {
    closeFlow(fl);
  }
}
