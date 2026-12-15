// keystand Phase 4: the human-only decisions about which row on the site is a key (docs/key-lifecycle-ux.md
// §1.4, §4.5, §6.8, decision 1 of §8).
//   match <id> --pick   a HUMAN picks the row on the keys page that is this key: PROBABLE/AMBIGUOUS -> STRONG with
//                       evidence `human-pick` (+ time). Never EXACT. An agent's pick never counts (exit 2 + candidates).
//   resolve <id>        a HUMAN looks at the evidence behind a CONFLICT and picks the owner of the row, marks a place as
//                       holding another key, or forgets the entry. An agent/no TTY: exit 2 with the evidence, nothing done.
//   forget <id>         drops the ledger row; the site is never touched, nothing is deleted from any store.
//                       A human at a TTY confirms (y/N); an agent needs --yes. `--revoked-by-hand` keeps the row as
//                       `revoked` instead, only with a proof: `check` says the key no longer works, a human at a TTY
//                       types "yes", or a fresh load of the keys page shows its pinned row gone or marked revoked.
// No command here reads a key value. Rows come from the `keyrows` job (the same read-only job as `discover`).
// deno-lint-ignore-file no-explicit-any
import { dumps } from "../core/pyjson.ts";
import * as labels from "../core/labels.ts";
import { human, result } from "../core/result.ts";
import { maskFits, siteId } from "../core/rows.ts";
import * as facts from "../core/facts.ts";
import { InvalidIdent, StoreError } from "../helper/stores/base.ts";
import { closeFlow, flowFor } from "../helper/phase4.ts";
import { gradeOf, keyFlags, managementOf, revokeIdentity } from "../helper/sitekeys.ts";
import { siteLabel } from "../core/labels.ts";
import { now } from "../helper/stores/base.ts";
import { call, type Ctx, HelperDown, UsageError } from "./next.ts";
import { driverOf } from "./phase4.ts";
import { siteLabelOf } from "./lifecycle.ts";
import { agentText } from "../core/injection.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;
const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);
const show = (c: Ctx, o: Obj) => c.out(dumps(o, { indent: 2 }));

/** The seams a test replaces: who is at the keyboard, the questions asked, and the keys page's rows. */
export const ui = {
  isHuman: (f: Flags): boolean => driverOf(f) === "human",
  ask: (q: string): string | null => prompt(q),
  fetchRows: null as null | ((c: Ctx, e: Obj, f: Flags) => Promise<Obj>),
};

// ---------------------------------------------------------------- pure rules (exported for tests)
type Row = { display: string | null; siteKeyId: string | null; siteLabel: string | null; text?: string | null };

const sameSlot = (a: Obj, b: Obj) => a.site === b.site && (a.account ?? null) === (b.account ?? null);

/** Does this entry's record point at this row? (site key id, else the exact masked display.) */
export function claims(x: Obj, row: Row): boolean {
  const sr = x.siteRecord ?? {};
  if (row.siteKeyId && sr.siteKeyId) return sr.siteKeyId === row.siteKeyId;
  return !!row.display && sr.display === row.display;
}

/** Live entries (other than `e`) on the same site and account that already hold this row. */
export function otherClaimants(entries: Obj[], e: Obj, row: Row): Obj[] {
  return entries.filter((x) =>
    x.id !== e.id && sameSlot(x, e) && !["revoked", "gone"].includes(x.status) && claims(x, row)
  );
}

/** The rows a human may pick for `e`: not held by another live entry; narrowed to the ids the last match listed. */
export function pickCandidates(entries: Obj[], e: Obj, rows: Row[]): Row[] {
  let out = rows.filter((r) => (r.siteKeyId || r.display) && !otherClaimants(entries, e, r).length);
  const ids: string[] = Array.isArray(e.row?.candidates) ? e.row.candidates : [];
  if (ids.length) {
    const narrowed = out.filter((r) => r.siteKeyId && ids.includes(r.siteKeyId));
    if (narrowed.length) out = narrowed;
  }
  const disp = e.siteRecord?.display;
  if (disp && out.some((r) => r.display === disp)) out = out.filter((r) => r.display === disp);
  return out;
}

/** The 1-based index of the candidate whose site key id equals the vault's keystand_site_key_id, else null. */
export function preselect(cands: Row[], hint: string | null | undefined): number | null {
  if (!hint) return null;
  const hits = cands.map((r, i) => [r, i] as const).filter(([r]) => r.siteKeyId === hint);
  return hits.length === 1 ? hits[0][1] + 1 : null;
}

/** How the row can be found again: its own site id, else a masked display no other row shows. null = can't pin it. */
export function rowIdentity(row: Row, rows: Row[]): "siteKeyId" | "display" | null {
  if (row.siteKeyId) return "siteKeyId";
  if (row.display && rows.filter((r) => r.display === row.display).length === 1) return "display";
  return null;
}

/** The only upgrade the model allows (§1.4): a human's pick makes the row STRONG, evidence `human-pick`. */
export function applyPick(x: Obj, row: Row, by: "siteKeyId" | "display", at: string): void {
  const keep = (Array.isArray(x.row?.evidence) ? x.row.evidence : []).filter((v: unknown) => v !== "human-pick");
  x.row = {
    ...(x.row ?? {}),
    grade: "STRONG",
    evidence: [...keep, "human-pick"],
    humanPickAt: at,
    candidates: undefined,
  };
  delete x.row.candidates;
  x.siteRecord = {
    display: row.display,
    siteKeyId: row.siteKeyId,
    rowText: row.text ?? null,
    matchedBy: "human-pick",
    confidence: "strong", // never "certain": EXACT only comes from seeing the row appear
    rowBy: by,
    checkedAt: at,
  };
  if (!x.siteLabel && row.siteLabel) x.siteLabel = row.siteLabel;
  x.management = managementOf(x);
}

export interface Evidence {
  kind: "reappeared" | "two-entries-claim-row" | "invalid-but-listed";
  text: string;
  source: string;
  at: string | null;
  entries: string[];
}

/** What disagrees about this entry (§6.8), from the ledger alone. Empty = nothing to resolve. */
export function conflictEvidence(entries: Obj[], e: Obj): Evidence[] {
  const out: Evidence[] = [];
  const ev: unknown[] = Array.isArray(e.row?.evidence) ? e.row.evidence : [];
  if (ev.includes("reappeared")) {
    out.push({
      kind: "reappeared",
      text: `the row showed as gone${e.goneAt ? ` (${String(e.goneAt).slice(0, 10)})` : ""} and is listed again`,
      source: "discover",
      at: e.row?.lastSeenAt ?? null,
      entries: [e.id],
    });
  }
  const sr = e.siteRecord ?? {};
  const row: Row = { display: sr.display ?? null, siteKeyId: sr.siteKeyId ?? null, siteLabel: null };
  const others = row.display || row.siteKeyId ? otherClaimants(entries, e, row) : [];
  if (others.length) {
    out.push({
      kind: "two-entries-claim-row",
      text: `${[e, ...others].map((x) => x.label || x.id).join(" and ")} both point at the same row on ${e.site}`,
      source: "ledger",
      at: sr.checkedAt ?? null,
      entries: [e.id, ...others.map((x) => x.id)],
    });
  }
  if (e.validity === "invalid" && e.status === "active" && e.row?.lastSeenAt && !(e.row?.notSeen > 0)) {
    out.push({
      kind: "invalid-but-listed",
      text: "the site's check says this key no longer works, but its row is still listed as active",
      source: "check + discover",
      at: e.checkedAt ?? null,
      entries: [e.id],
    });
  }
  return out;
}

/** Take the row away from an entry that lost a resolve (it stays tracked; nothing on the site changes). */
export function releaseRow(x: Obj, at: string): void {
  x.row = { ...(x.row ?? {}), grade: "NONE", evidence: ["released-by-resolve"], releasedAt: at };
  delete x.row.candidates;
  x.siteRecord = {
    ...(x.siteRecord ?? {}),
    siteKeyId: null,
    display: null, // no longer points at that row (otherwise it would still claim it by its masked text)
    rowText: null,
    rowBy: null,
    confidence: "weak",
    matchedBy: "released",
  };
  x.management = managementOf(x);
}

/** A revoked row some sites keep on the list with its state shown ("Deleted": Runway). */
const REVOKED_WORD = /\b(revoked|deleted|disabled)\b/i;

/** Did the human revoke `e` on the site? Judged from a fresh load of the keys page by the same row identity a revoke
 * uses (revokeIdentity: certain/strong, the site key id, a unique display, the row text or a text id with our name).
 * `absent`: the page listed rows and none of them shows anything of ours (its id, its display, its row text or text
 * id, its name); `status`: exactly that one row is still listed, everything else the ledger knows agrees with it,
 * and it says revoked/deleted/disabled. Anything else proves nothing. */
export function revokedOnSite(
  e: Obj,
  rows: Row[],
  complete = true,
): { proof: "site-absent" | "site-status"; word?: string } | { problem: string } {
  const [ident, prob] = revokeIdentity(e, null);
  if (!ident) return { problem: prob ?? "the row isn't pinned" };
  if (!complete) return { problem: "the keys page didn't settle (its rows kept changing)" };
  const sr = e.siteRecord ?? {};
  const name: string | null = siteLabel(e) || null;
  const txt = (r: Row) => String(r.text ?? "");
  const primary = (r: Row): boolean =>
    "siteKeyId" in ident
      ? r.siteKeyId === ident.siteKeyId
      : "display" in ident
      ? r.display === ident.display
      : "rowText" in ident
      ? txt(r).includes(ident.rowText)
      : txt(r).includes(ident.textId) && !!name && txt(r).includes(name);
  const ours = (r: Row): boolean =>
    primary(r) || (!!sr.siteKeyId && r.siteKeyId === sr.siteKeyId) || (!!sr.display && r.display === sr.display) ||
    (!!sr.rowMatch && txt(r).includes(sr.rowMatch)) || (!!sr.textId && txt(r).includes(sr.textId)) ||
    (!!name && (r.siteLabel === name || txt(r).includes(name)));
  const hits = rows.filter(primary);
  if (!hits.length) {
    // an empty list proves nothing (a page that didn't draw, a signed-out view): other rows must be there
    if (!rows.length) return { problem: "the keys page listed no rows at all, so their absence proves nothing" };
    if (rows.some(ours)) return { problem: "a row on the keys page still shows something of this key" };
    return { proof: "site-absent" };
  }
  if (hits.length > 1) return { problem: "more than one row on the keys page matches this key" };
  const r = hits[0];
  if (sr.display && r.display && r.display !== sr.display) return { problem: "the row's masked key isn't this key's" };
  if (sr.siteKeyId && r.siteKeyId && r.siteKeyId !== sr.siteKeyId) {
    return { problem: "the row's site id isn't this key's" };
  }
  if (rows.filter(ours).length > 1) return { problem: "another row on the keys page shows something of this key" };
  const m = (name ? txt(r).split(name).join(" ") : txt(r)).match(REVOKED_WORD);
  if (!m) return { problem: "the key's row is still on the keys page and doesn't say it is revoked" };
  return { proof: "site-status", word: m[1].toLowerCase() };
}

// ---------------------------------------------------------------- output
function emitter(c: Ctx, schema: string, asJson: boolean) {
  return (status: any, o: Obj) => {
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
      schema,
      reason: o.reason ?? null,
      ...(o.extra ?? {}),
    };
    if (asJson) show(c, r);
    else {
      if (o.error) c.err(`keystand: ${o.error}`);
      for (const n of o.notes ?? []) c.out(`keystand: ${n}`);
      if (o.human) c.err(`keystand: needs a human: ${o.human.action}`);
    }
    return r.exit as number;
  };
}

const yes = (a: string | null) => /^y(es)?$/i.test((a ?? "").trim());
const shownRow = (r: Row) =>
  `${r.display ?? "(no masked key)"}  ${r.siteLabel ? `"${r.siteLabel}"  ` : ""}${
    r.siteKeyId ? `id ${r.siteKeyId}` : ""
  }`
    .trimEnd();

/** The keys page's rows through the helper's read-only keyrows job. */
async function fetchRows(c: Ctx, e: Obj, f: Flags): Promise<Obj> {
  if (ui.fetchRows) return await ui.fetchRows(c, e, f);
  let st: number, r: any;
  try {
    [st, r] = await call(
      c.home,
      "POST",
      "/p4/keyrows",
      { site: e.site, account: e.account ?? null, profile: str(f, "--profile") },
      200_000,
    );
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    return { error: "Keystand isn't running (keystand start)", reason: "helper_down" };
  }
  if (st !== 200) return { error: String(r?.error ?? st), reason: st === 409 ? "no_profile" : "site_failed" };
  const d = r.data ?? {};
  if (d.status !== "ok") return { error: `the keys page didn't load (${d.status}); sign in to ${e.site} in Chrome` };
  if (e.account && d.account && d.account !== e.account) {
    return { error: `Chrome is signed in to ${e.site} as ${d.account}, not ${e.account}`, reason: "wrong_account" };
  }
  const rows: Row[] = (d.rows ?? []).map((x: Obj) => ({
    display: typeof x.display === "string" ? x.display : null,
    siteKeyId: siteId(x),
    siteLabel: agentText(siteLabelOf(x), 80) || null, // row text from the page: one clean line
    text: typeof x.text === "string" ? x.text : null,
  }));
  return { rows, complete: d.complete !== false };
}

// ---------------------------------------------------------------- match --pick
export async function cmdMatchPick(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (!pos[0]) throw new UsageError("match <id> --pick");
  const out = emitter(c, "keystand.match/1", !!f["--json"]);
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
    const grade = gradeOf(e);
    // a row from a vault (or a facts import) has no row identity of its own: the human pick is what pins it
    const fromVault = facts.needsRowConfirm(e);
    const base = { entry: e, extra: { key: keyFlags(e), grade } };
    if (!labels.isLive(e)) {
      return out("error", {
        ...base,
        error: `${e.label || e.id} is ${e.status}; there is no row to pick`,
        reason: "not_live",
      });
    }
    if ((grade === "EXACT" || grade === "STRONG") && !fromVault) {
      return out("ok", {
        ...base,
        action: "already",
        notes: [`already ${grade}: nothing to pick`],
        extra: { ...base.extra, already: true },
      });
    }
    if (grade === "CONFLICT") {
      return out("needs_human", {
        ...base,
        reason: "conflict",
        error: "conflicting evidence: Keystand won't pin a row until it is resolved",
        human: human(`keystand resolve ${e.id}`),
      });
    }
    if (grade === "NONE" && !fromVault) {
      return out("needs_human", {
        ...base,
        reason: "no_candidate",
        error: `Keystand can't place ${e.label || e.id} on ${e.site} yet; there is nothing to pick`,
        human: human(`Run keystand match ${e.id} (or discover ${e.site}) first`),
      });
    }
    const known = (Array.isArray(e.row?.candidates) ? e.row.candidates : []).map((id: string) => ({ siteKeyId: id }));
    // decision 1 (§8): an agent's pick never raises a grade. --yes does not change that.
    if (!ui.isHuman(f)) {
      return out("needs_human", {
        ...base,
        reason: "human_only",
        error: `${grade}: only a human's pick can pin the row (an agent's never counts)`,
        candidates: known.length ? known : e.siteRecord?.display ? [{ display: e.siteRecord.display }] : [],
        human: human(`Run it yourself in a terminal: keystand match ${e.id} --pick`),
        extra: { ...base.extra, siteKeyIdHint: e.siteKeyIdHint ?? null },
      });
    }
    const got = await fetchRows(c, e, f);
    if (got.error) {
      return out(got.reason === "wrong_account" || got.reason === "no_profile" ? "needs_human" : "error", {
        ...base,
        error: got.error,
        reason: got.reason ?? "rows",
      });
    }
    const rows: Row[] = got.rows;
    const hint: string | null = e.siteKeyIdHint || e.siteRecord?.siteKeyId || null;
    let key: string | null = null;
    try {
      key = (await fl.readKey(e.id))?.revealStr() ?? null; // in memory only: does a row's mask fit this key?
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
    }
    if (
      hint && rows.length && !rows.some((r) => r.siteKeyId === hint) &&
      !(key && rows.some((r) => r.display && maskFits(r.display, key!)))
    ) { // gone from the site (its id is missing and no row shows this key): revoked, never retried
      await fl.ledger.update(e.id, (x) => {
        x.status = "revoked";
        if (!("revokedAt" in x)) x.revokedAt = now();
        x.revokedBy = "gone-on-site";
      });
      await fl.refreshFacts(e.id, { event: "revoked", detail: facts.detail("row gone from", e.site) });
      return out("ok", {
        entry: await fl.ledger.get(e.id),
        action: "gone",
        reason: "gone",
        notes: [
          `no row on ${e.site} has site key id ${hint} or shows this key: recorded as revoked (nothing is clicked ` +
          "or retried; `keystand revoke` deletes the copies)",
        ],
      });
    }
    const cands = pickCandidates(entries, e, rows);
    if (!cands.length) {
      return out("needs_human", {
        ...base,
        reason: "no_candidate",
        error: `no unclaimed row on ${e.site} to pick (${rows.length} rows, the rest belong to other keys)`,
      });
    }
    c.out(`keystand: which row on ${e.site} is ${e.label || e.id} (${e.hint ?? ""})? ${grade} now.`);
    const pre = preselect(cands, hint);
    cands.forEach((r, i) =>
      c.out(`  ${i + 1}. ${shownRow(r)}` + (i + 1 === pre ? "   <- site key id from the vault" : ""))
    );
    const ans = (ui.ask(`Number${pre ? ` [${pre}]` : ""} (0 = none of these): `) ?? "").trim();
    const n = !ans && pre ? pre : parseInt(ans, 10);
    if (!Number.isInteger(n) || n < 1 || n > cands.length) {
      return out("needs_human", { ...base, reason: "declined", error: "nothing was changed", notes: [] });
    }
    const row = cands[n - 1];
    const by = rowIdentity(row, rows);
    if (!by) {
      return out("needs_human", {
        ...base,
        reason: "not_pinnable",
        error:
          "that row has no id of its own and shares its masked text with another row; Keystand can't find it again",
      });
    }
    if (key && row.display && !maskFits(row.display, key)) {
      return out("needs_human", {
        ...base,
        reason: "mask_mismatch",
        error: "that row's masked key doesn't fit this key; nothing was changed",
      });
    }
    if (!yes(ui.ask(`Pin "${shownRow(row)}" as ${e.label || e.id}'s row on ${e.site}? [y/N] `))) {
      return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
    }
    const at = now();
    await fl.ledger.update(e.id, (x) => applyPick(x, row, by, at));
    await fl.refreshFacts(e.id, { event: "row confirmed", detail: facts.detail("on", e.site, "by a human pick") });
    const updated = (await fl.ledger.get(e.id))!;
    return out("ok", {
      entry: updated,
      action: "picked",
      notes: [`${updated.label || updated.id} is now STRONG on ${e.site} (human pick)`],
      extra: { key: keyFlags(updated), grade: "STRONG", evidence: updated.row.evidence },
    });
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- resolve
export async function cmdResolve(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (!pos[0]) throw new UsageError("resolve <id>");
  const out = emitter(c, "keystand.resolve/1", !!f["--json"]);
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
    const evidence = conflictEvidence(entries, e);
    const grade = gradeOf(e);
    const base = { entry: e, extra: { key: keyFlags(e), grade, evidence } };
    if (!evidence.length && grade !== "CONFLICT") {
      return out("ok", { ...base, action: "nothing", notes: ["nothing to resolve: no conflicting evidence"] });
    }
    for (const v of evidence) {
      if (!f["--json"]) c.out(`  - ${v.text} (${v.source}${v.at ? `, ${String(v.at).slice(0, 10)}` : ""})`);
    }
    if (!ui.isHuman(f)) {
      return out("needs_human", {
        ...base,
        reason: "human_only",
        error: "conflicting evidence: nothing destructive runs on this key until a human resolves it",
        human: human(`Run it yourself in a terminal: keystand resolve ${e.id}`),
      });
    }
    c.out("keystand: what is true?");
    c.out("  1. one of these entries owns the row");
    c.out("  2. a place (store item) holds another key, not this one");
    c.out("  3. forget this entry (the ledger row only; the site is untouched)");
    c.out("  0. leave it as it is");
    const choice = (ui.ask("Choice: ") ?? "").trim();
    const at = now();
    if (choice === "1") {
      const ids = [...new Set(evidence.flatMap((v) => v.entries))];
      const claimants = ids.map((id) => entries.find((x) => x.id === id)).filter(Boolean) as Obj[];
      claimants.forEach((x, i) =>
        c.out(`  ${i + 1}. ${x.label || x.id} (${x.hint ?? ""}) ${x.siteRecord?.display ?? ""}`)
      );
      const n = parseInt((ui.ask("Which entry owns the row? (0 = none): ") ?? "").trim(), 10);
      if (!Number.isInteger(n) || n < 1 || n > claimants.length) {
        return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
      }
      const owner = claimants[n - 1];
      const sr = owner.siteRecord ?? {};
      const row: Row = {
        display: sr.display ?? null,
        siteKeyId: sr.siteKeyId ?? null,
        siteLabel: owner.siteLabel ?? null,
        text: sr.rowText ?? null,
      };
      const by = sr.siteKeyId ? "siteKeyId" : sr.display ? "display" : null;
      if (!by) {
        return out("needs_human", {
          ...base,
          reason: "not_pinnable",
          error: "that entry has no row to own (no site key id or masked text)",
        });
      }
      if (!yes(ui.ask(`${owner.label || owner.id} owns this row on ${e.site}, the others don't? [y/N] `))) {
        return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
      }
      const touched: string[] = [];
      await fl.ledger.edit((all) => {
        for (const x of all) {
          if (x.id === owner.id) {
            applyPick(x, row, by, at);
            x.row.evidence = [...x.row.evidence.filter((v: string) => v !== "reappeared"), "resolved"];
            if (x.status === "gone" && x.origin === "discovered") {
              x.status = "active"; // it is listed again and the human says it is the same key
              delete x.goneAt;
            }
            touched.push(x.id);
          } else if (claimants.some((y) => y.id === x.id)) {
            releaseRow(x, at);
            touched.push(x.id);
          }
        }
      });
      const updated = (await fl.ledger.load()).find((x) => x.id === owner.id)!;
      return out("ok", {
        entry: updated,
        action: "resolved",
        notes: [
          `${updated.label || updated.id} owns the row (STRONG, human pick); ${touched.length - 1} other entr${
            touched.length === 2 ? "y" : "ies"
          } released it`,
        ],
        extra: { key: keyFlags(updated), grade: "STRONG", touched },
      });
    }
    if (choice === "2") {
      const ptrs: Obj[] = e.pointers ?? [];
      if (!ptrs.length) {
        return out("needs_human", { ...base, reason: "no_places", error: "this entry has no places recorded" });
      }
      ptrs.forEach((p, i) => c.out(`  ${i + 1}. ${p.store}: ${p.name ?? p.loc}`));
      const n = parseInt((ui.ask("Which place holds another key? (0 = none): ") ?? "").trim(), 10);
      if (!Number.isInteger(n) || n < 1 || n > ptrs.length) {
        return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
      }
      const gone = ptrs[n - 1];
      if (!yes(ui.ask(`Stop treating ${gone.store}: ${gone.name ?? gone.loc} as a copy of this key? [y/N] `))) {
        return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
      }
      const updated = await fl.ledger.update(e.id, (x) => {
        x.pointers = (x.pointers ?? []).filter((p: Obj) => !(p.store === gone.store && p.loc === gone.loc));
        x.row = { ...(x.row ?? {}), resolvedPlaceAt: at };
      });
      return out("ok", {
        entry: updated,
        action: "resolved",
        notes: [
          `${gone.store} no longer counts as a copy (the item itself was not touched)` +
          (gradeOf(updated) === "CONFLICT"
            ? `; the row is still CONFLICT: pick its owner (keystand resolve ${e.id}, choice 1)`
            : ""),
        ],
        extra: { key: keyFlags(updated), grade: gradeOf(updated) },
      });
    }
    if (choice === "3") return await doForget(c, fl, e, f, out, true);
    return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- forget
async function doForget(
  c: Ctx,
  fl: any,
  e: Obj,
  f: Flags,
  out: ReturnType<typeof emitter>,
  asked = false,
): Promise<number> {
  const byHand = !!f["--revoked-by-hand"];
  const where = [...new Set((e.pointers ?? []).map((p: Obj) => String(p.store)))].sort();
  const base = { entry: e, extra: { key: keyFlags(e), left_in_place: where, site_untouched: true } };
  const rs = e.rotation?.state;
  if (e.status === "retiring" || (rs && !["finished", "aborted"].includes(rs))) {
    return out("needs_human", {
      ...base,
      reason: "rotating",
      error: "a rotation is in progress for this key; finish it first",
      human: human(`keystand rotate --resume ${e.id}`),
    });
  }
  const human_ = ui.isHuman(f);
  // --revoked-by-hand needs a proof that the key is dead: `check` said it no longer works; or a human at a real
  // terminal types "yes"; or a fresh load of the keys page shows its pinned row gone (or marked revoked/deleted/
  // disabled), by the same row identity a revoke uses. An agent's --yes (or --json) is never a proof by itself.
  let proof: string | null = null;
  if (byHand) {
    if (e.validity === "invalid") proof = "check";
    else if (human_ && !asked) {
      c.out(
        `keystand: ${e.label || e.id} (${e.hint ?? ""}) on ${e.site}: \`check\` hasn't said it no longer works ` +
          "(the site has no check, or it answers unknown). Keystand will record it as revoked on your word; the " +
          "site is not touched and no copy is deleted" + (where.length ? `; copies stay in: ${where.join(", ")}` : "") +
          ".",
      );
      const a = (ui.ask(`Did you revoke it on ${e.site} yourself? Type "yes" to confirm: `) ?? "").trim();
      if (a.toLowerCase() !== "yes") {
        return out("needs_human", { ...base, reason: "declined", error: "nothing was changed (type yes to confirm)" });
      }
      proof = "human";
      asked = true;
    } else if (!f["--yes"] && !asked) {
      return out("needs_human", {
        ...base,
        reason: "needs_yes",
        error: `marking ${e.label || e.id} as revoked by hand changes the ledger; re-run with --yes (Keystand then ` +
          "checks the keys page itself)",
        human: human(`keystand forget ${e.id} --revoked-by-hand --yes`),
      });
    } else {
      const got = await fetchRows(c, e, f);
      const v = got.error ? { problem: String(got.error) } : revokedOnSite(e, got.rows, got.complete !== false);
      if ("problem" in v) {
        return out("needs_human", {
          ...base,
          reason: "still_valid",
          error: `--revoked-by-hand needs a proof the key no longer works: \`check\` hasn't said so and the keys ` +
            `page didn't show it revoked (${v.problem})`,
          human: human(
            `keystand check ${e.id}; or keystand match ${e.id} (pin its row) and try again; or run ` +
              `keystand forget ${e.id} --revoked-by-hand yourself in a terminal`,
          ),
        });
      }
      proof = v.proof === "site-status" ? `site-status ${v.word}` : v.proof;
    }
  }
  if (!f["--yes"] && !asked) {
    if (!human_) {
      return out("needs_human", {
        ...base,
        reason: "needs_yes",
        error: `${byHand ? "marking" : "forgetting"} ${e.label || e.id} changes the ledger; re-run with --yes`,
        human: human(`keystand forget ${e.id}${byHand ? " --revoked-by-hand" : ""} --yes`),
      });
    }
    c.out(
      `keystand: ${byHand ? "mark as revoked by hand" : "forget"} ${e.label || e.id} (${e.hint ?? ""}) on ${e.site}. ` +
        "The site is not touched and no copy is deleted" +
        (where.length ? `; copies stay in: ${where.join(", ")}` : "") + ".",
    );
    if (!yes(ui.ask("Continue? [y/N] "))) {
      return out("needs_human", { ...base, reason: "declined", error: "nothing was changed" });
    }
  }
  const at = now();
  if (byHand) {
    const updated = await fl.ledger.update(e.id, (x: Obj) => {
      x.status = "revoked";
      x.revokedAt = at;
      x.revokedBy = "hand";
    });
    // the key's history says which proof it was (check, human, site-absent, site-status <word>)
    await fl.refreshFacts(e.id, { event: "revoked", detail: facts.detail("by hand on", e.site, `(proof: ${proof})`) });
    return out("ok", {
      entry: (await fl.ledger.get(e.id)) ?? updated,
      action: "revoked-by-hand",
      notes: [`${updated.label || updated.id} is recorded as revoked (proof: ${proof}); the site was not touched`],
      extra: { ...base.extra, key: keyFlags(updated), proof },
    });
  }
  await fl.ledger.edit((all: Obj[]) => {
    const i = all.findIndex((x) => x.id === e.id);
    if (i >= 0) all.splice(i, 1);
  });
  return out("ok", {
    entry: e,
    action: "forgotten",
    notes: [
      `forgot ${e.label || e.id}; ${e.site} was not touched` +
      (where.length ? `; copies still in: ${where.join(", ")} (keystand where / adopt finds them again)` : ""),
    ],
    extra: base.extra,
  });
}

export async function cmdForget(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (!pos[0]) throw new UsageError("forget <id|label> [--yes] [--revoked-by-hand] [--json]");
  const out = emitter(c, "keystand.forget/1", !!f["--json"]);
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  try {
    const [e, prob, hits] = labels.resolve(await fl.ledger.load(), pos[0]);
    if (!e) {
      return out(hits.length > 1 ? "needs_human" : "error", {
        error: prob,
        reason: hits.length > 1 ? "ambiguous" : "not_found",
        candidates: hits.length > 1 ? hits.map(labels.candidate) : null,
      });
    }
    return await doForget(c, fl, e, f, out);
  } finally {
    closeFlow(fl);
  }
}
