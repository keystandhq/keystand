// Site-row helpers of the Python helper (keystand-py: recipe_prefix, validate_key, recipe_valid_until, site_record,
// revoke_identity, revoke_job_args) plus the Phase 4 lifecycle model (docs/key-lifecycle-ux.md §1, §3): grades from
// the ledger's siteRecord, origin/management derivation for old entries, the revoke decision table (§3.4), the
// who-am-I check, and the rotate start gate (§3.1). Pure except whoami (one fetch, to the recipe's own domains).
// deno-lint-ignore-file no-explicit-any
import { KEY_RE, pyFull } from "../core/patterns.ts";
import { dottedKeyFits, shortKeyFits } from "../core/injection.ts";
import { SITE_KEY_ID_RE } from "../core/facts.ts";
import { maskFits, nameWhole, siteId, squash, structuralId } from "../core/rows.ts";
import { type Known, type RowFacts } from "../core/similarity.ts";
import type { Known as FinderKnown } from "../core/rowfind.ts";
import { CONFIRM_TYPE_RE, isObj, renderRowText, unsupportedProblem } from "../core/recipe/lint_v1.ts";
import { minEngineFor, stripFreeText } from "../core/feed.ts";
import { siteLabel } from "../core/labels.ts";
import { needsRowConfirm } from "../core/facts.ts";
import { isStep } from "../core/recipe/names.ts";
import { stepV1ToV2 } from "../core/recipe/convert.ts";
import { FORMAT_V2 } from "../core/recipe/types.ts";
import { urlOn } from "../core/pyurl.ts";
import { recipeDomains } from "./check.ts";

export const ROW_IDENTITY_ENGINE = 4;
type Obj = Record<string, any>;

export function recipePrefix(recipe: any): string {
  for (const s of recipe?.steps ?? []) {
    if (!s || typeof s !== "object") continue;
    if (s.action === "readKey") return String(s.prefix ?? "");
    if (isStep(s, "readKey")) return String(s.parameters?.prefix ?? "");
  }
  return "";
}

/** [key, null] when a pasted/minted string looks like this site's key, else [null, reason] (never the value).
 * `keyRegex`: the site's own key regex (phase4 keyRegexFor); a strict one (injection.ts shortKeyRegexMin) lets a key
 * under the generic 24+ shape through when it matches that regex in full (MapTiler's 20 characters). */
/** A string that is a key's name rather than the key: the label Keystand gave it, or any keystand-made default label
 * (keystand-<site>-... or ks-<random>-...). No site's key starts with "keystand-" or "ks-<4 letters and digits>-". */
export function isOwnLabel(k: string, label: string | null = null): boolean {
  return /^keystand-/i.test(k) || /^ks[-_](?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{4}(?:[-_]|$)/i.test(k) ||
    (!!label && (k === label || (label.length >= 8 && (k.includes(label) || label.includes(k)))));
}

/** An `id:secret` key (fal): two key-shaped halves joined by one colon, and only when the site's own key format
 * describes such a pair and matches all of it (the same rule as injection.ts keyProblem). */
function isKeyPair(k: string, keyRegex: string | null): boolean {
  const halves = k.split(":");
  if (!keyRegex?.replaceAll("(?:", "(").includes(":")) return false;
  // the same pair under the site's own short word (Astra: `Word:id:secret`): the word is dropped, the id may be shorter
  const worded = halves.length === 3 && /^[A-Za-z][A-Za-z0-9]{1,15}$/.test(halves[0]);
  if (worded) {
    if (!/^[A-Za-z0-9_.-]{8,}$/.test(halves[1]) || !/^[A-Za-z0-9_.-]{16,}$/.test(halves[2])) return false;
  } else if (halves.length !== 2 || !halves.every((h) => /^[A-Za-z0-9_.-]{16,}$/.test(h))) return false;
  try {
    return new RegExp(`^(?:${keyRegex})$`).test(k);
  } catch {
    return false;
  }
}

export function validateKey(
  key: unknown,
  prefix = "",
  keyRegex: string | null = null,
  label: string | null = null,
): [string | null, string | null] {
  const k = typeof key === "string" ? key.trim() : "";
  if (!k) return [null, "empty"];
  if (k.length > 1024 || /\s/.test(k)) return [null, "not a single key (spaces or too long)"];
  if (prefix && !k.startsWith(prefix) && !dottedKeyFits(k, keyRegex)) return [null, `should start with ${prefix}`];
  if (!pyFull(KEY_RE, k) && !shortKeyFits(k, keyRegex) && !isKeyPair(k, keyRegex)) {
    return [null, "doesn't look like an API key"];
  }
  // the site's own key format, when known, in full (it was only used for short keys: WeatherAPI's 30-hex format let
  // a 24-character label through, 2026-12-15)
  if (keyRegex) {
    let re: RegExp | null = null;
    try {
      re = new RegExp(`^(?:${keyRegex})$`);
    } catch {
      re = null;
    }
    if (re && !re.test(k)) return [null, "doesn't match this site's key format"];
  }
  if (isOwnLabel(k, label)) return [null, "is the key's name, not the key"];
  return [k, null];
}

/** ISO date a key made by this recipe stops working: expiry.days, else the furthest {date+N}; null if unknown. */
export function recipeValidUntil(recipe: any, today: Date = new Date()): string | null {
  let days = recipe?.expiry?.days;
  if (!(Number.isInteger(days) && typeof days !== "boolean" && days >= 1)) {
    const ns: number[] = [];
    for (const st of recipe?.steps ?? []) {
      if (!st || typeof st !== "object") continue;
      const v = String(st.value ?? st.parameters?.value ?? "");
      for (const m of v.matchAll(/\{date\+(\d{1,4})\}/g)) ns.push(parseInt(m[1], 10));
    }
    days = ns.length ? Math.max(...ns) : null;
  }
  if (!days) return null;
  const t = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) + days * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

export function siteRecord(
  row: Obj,
  matchedBy: string,
  confidence: string,
  o: { rows?: Obj[] | null; key?: string | null; rowMatch?: string | null } = {},
): Obj {
  const rows = o.rows ?? null, key = o.key ?? null, rm = o.rowMatch ?? null;
  let sid = siteId(row as any);
  // the same "id" on several rows describes the markup, not this key
  if (sid && rows !== null && rows.filter((r) => siteId(r as any) === sid).length !== 1) sid = null;
  // the recipe's rowText found the new row and there are no other rows here to prove an attribute unique against:
  // pin by the rowText (Postman: every row carries data-aether-id=aether-text)
  if (rows === null && rm && squash(row.text).includes(squash(rm))) sid = null;
  const rec: Obj = {
    display: row.display ?? null,
    siteKeyId: sid,
    rowText: row.text ?? null,
    matchedBy,
    confidence,
    rowBy: null,
    checkedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
  };
  const disp = row.display;
  if (sid) rec.rowBy = "siteKeyId";
  else if (
    disp && rows !== null && rows.filter((r) => r.display === disp).length === 1 &&
    (key === null || rows.filter((r) => r.display && maskFits(r.display, key)).length === 1)
  ) rec.rowBy = "display";
  else if (
    rm && squash(row.text).includes(squash(rm)) &&
    (rows === null || rows.filter((r) => squash(r.text).includes(squash(rm))).length === 1)
  ) {
    rec.rowBy = "rowText";
    rec.rowMatch = rm;
  }
  return rec;
}

/** The keys-list page a row was seen on (siteRecord.listUrl), fit to keep and to open: https on the recipe's own
 * domains, no credentials, query or fragment (origin + path only), no email in it, and no 8 characters of the key.
 * Dashboards that put org/project ids in the path (BFL /<org>/<project>/api/keys, Runway /organization/<id>/...)
 * have no single keysPage a recipe can name; a revoke opens this instead. null when it doesn't qualify. */
export function listUrlOf(raw: unknown, recipe: any, key: string | null = null): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 500) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const out = u.origin + u.pathname;
  if (out.length > 300 || /@|%40/i.test(u.pathname) || /\s/.test(out)) return null;
  if (!urlOn(out, recipeDomains(recipe))) return null;
  // a keysPage that names its list by a query or fragment (context7: /dashboard?tab=settings): origin + path alone is
  // another view of the dashboard, with no keys on it. Nothing is kept, so the recipe's keysPage is what gets opened.
  try {
    const k = new URL(String(recipe?.keysPage));
    const bare = (p: string) => p.replace(/\/+$/, "");
    if ((k.search || k.hash) && k.origin === u.origin && bare(k.pathname) === bare(u.pathname)) return null;
  } catch { /* no keysPage */ }
  if (key) {
    for (let i = 0; i + 8 <= key.length; i++) if (out.includes(key.slice(i, i + 8))) return null;
  }
  return out;
}

/** The separator of a key made of a public id and a secret (fal's "<key id>:<secret>"), from the site brief's
 * keyFormat.value.pair ({"sep": ":"}); null when the brief doesn't say the key is such a pair. */
export function pairSepOf(brief: Obj | null | undefined): string | null {
  const p = brief?.keyFormat?.value?.pair;
  const sep = isObj(p) && typeof p.sep === "string" ? p.sep : null;
  return sep && /^[:|.]$/.test(sep) ? sep : null;
}

/** [public id, secret] of an id:secret key (the first `sep` splits them), or null: not a pair, or a part too short to
 * be one (an id under 6 characters, a secret under 12). The id half is what the site shows as the key's id. */
export function keyParts(key: string, sep: string | null | undefined): [string, string] | null {
  if (!sep || typeof key !== "string") return null;
  const i = key.indexOf(sep);
  if (i < 6 || key.length - i - sep.length < 12) return null;
  return [key.slice(0, i), key.slice(i + sep.length)];
}

/** The site's own key id shown only as text in our row (row.textIds from listKeyRows: tokens no other row shows),
 * fit to pin the row together with our key's name: never our name itself, a component name, the key's masked
 * display, or anything holding 5 characters of the key. Needs the name in that row. null when none qualifies
 * (a row that shows only our name stays unpinnable: a name alone never pins a revoke).
 * An id:secret key (the brief's keyFormat.pair, `pairSep`): the public id half is the site's key id, so a token
 * from it may pin the row; the 5-character rule then applies to the secret half only. */
export function textIdFor(
  row: Obj | null | undefined,
  key: string,
  label: string | null,
  pairSep: string | null = null,
): string | null {
  if (!row || !label || !nameWhole(row.text, label)) return null;
  const lab = label.toLowerCase();
  const parts = keyParts(key, pairSep);
  const secret = parts ? parts[1] : key;
  for (const t of Array.isArray(row.textIds) ? row.textIds : []) {
    if (typeof t !== "string" || t.length < 6 || t.length > 40 || !/^[A-Za-z0-9_\-.…]+$/.test(t)) continue;
    const lt = t.toLowerCase();
    if (lab.includes(lt) || lt.includes(lab) || structuralId(t) || maskFits(t, key)) continue;
    const runs = t.split(/…|\.{2,}/).filter(Boolean);
    let ofKey = false;
    for (const r of runs) for (let i = 0; i + 5 <= r.length && !ofKey; i++) ofKey = secret.includes(r.slice(i, i + 5));
    if (!ofKey) return t;
  }
  return null;
}

/** For a key we didn't watch being made (match): the one row whose text shows a piece of our id:secret key's public
 * id half (a token of 6+ characters, every run of it inside the id half, none of it in the secret half), when exactly
 * one row does. [row, token] or null. */
export function pairIdRow(rows: Obj[], key: string, pairSep: string | null): [Obj, string] | null {
  const parts = keyParts(key, pairSep);
  if (!parts) return null;
  const [id, secret] = parts;
  const fits = (t: unknown) => {
    if (typeof t !== "string" || t.length < 6 || t.length > 40) return false;
    const runs = t.split(/…|\.{2,}/).filter(Boolean);
    if (!runs.length || runs.join("").length < 6 || !runs.every((r) => id.includes(r))) return false;
    for (const r of runs) for (let i = 0; i + 5 <= r.length; i++) if (secret.includes(r.slice(i, i + 5))) return false;
    return true;
  };
  const hits: [Obj, string][] = [];
  for (const r of rows) {
    const t = (Array.isArray(r.textIds) ? r.textIds : []).find(fits);
    if (t) hits.push([r, t]);
  }
  return hits.length === 1 ? hits[0] : null;
}

/** The site's own key id from the create response's record that holds OUR generated label counts as a `certain` row identity
 * (decided 2026-12-18 by the maintainer). Kept as `siteKeyId` with matchedBy "create-response": added to a record the diff
 * at creation made (certain) when that has no id of its own, or made the record when nothing pinned the key. A record that
 * already has an id, or that is only strong (an existing key), is left as it is. A structural id (the markup's, not a key's)
 * is never taken. */
export function withCreateId(sr: Obj | null | undefined, id: unknown): Obj | null | undefined {
  if (typeof id !== "string" || !SITE_KEY_ID_RE.test(id) || id.length < 6 || structuralId(id)) return sr;
  const at = new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
  if (!sr) {
    return {
      display: null,
      siteKeyId: id,
      rowText: null,
      matchedBy: "create-response",
      confidence: "certain",
      rowBy: "siteKeyId",
      checkedAt: at,
    };
  }
  if (sr.siteKeyId || sr.confidence !== "certain") return sr;
  return { ...sr, siteKeyId: id, rowBy: "siteKeyId", idFrom: "create-response" };
}

/** [identity for the revoke job, problem]. Never a row position or a name alone. */
/** May `e`'s row be found by its name alone? Only when nothing else pins it and BOTH hold: Keystand generated the name
 * itself, at random, at the mint (`labelGenerated`; never a --label), and the rehearsal right after that mint found exactly
 * one row with that name and a delete control (`rehearsal.found`). Only a key Keystand made and holds: never a discovered,
 * imported or adopted one, and never once the name on the site may have changed. The revoke still needs exactly one row. */
export function nameAlonePin(e: Obj): boolean {
  return e?.labelGenerated === true && e?.rehearsal?.found === true && !e.siteRecord && !e.row &&
    originOf(e) === "created" && valueKnownOf(e) && !needsRowConfirm(e) &&
    typeof e.label === "string" && e.label.length >= 8 && siteLabel(e) === e.label;
}

/** May the row of `e` be chosen by similarity alone (docs/invariants.md "Revoke", decided 2026-12-18)? A key Keystand made
 * and holds, owned by the user, whose row is not pinned by an id or a display. Never a discovered, imported or adopted
 * key: those keep the site's own id and a person's consent. The score still decides whether anything is deleted. */
export function similarityPin(e: Obj): boolean {
  return originOf(e) === "created" && valueKnownOf(e) && !needsRowConfirm(e) && typeof siteLabel(e) === "string" &&
    !!siteLabel(e) && ["yours", "team"].includes(ownerOf(e)) && !["EXACT", "STRONG", "CONFLICT"].includes(gradeOf(e));
}

/** What the ledger knows about the key, as the similarity rule's `Known` (names, a mask, an id, dates; never a key). */
export function similarKnown(e: Obj): Known {
  const sr = e.siteRecord ?? {};
  const t = Date.parse(String(e.createdAt ?? ""));
  return {
    siteKeyId: sr.siteKeyId && !structuralId(sr.siteKeyId) ? sr.siteKeyId : null,
    display: sr.display ?? null,
    name: siteLabel(e) || null,
    labelGenerated: e.labelGenerated === true,
    rehearsalFound: e.rehearsal?.found === true,
    mintedAt: Number.isFinite(t) ? t : null,
    position: null,
  };
}

/** What the ledger knows about the key, for the simple finder (src/core/rowfind.ts): a name, a mask, the site's id. */
export function finderKnown(e: Obj): FinderKnown {
  const sr = e.siteRecord ?? {};
  return {
    siteKeyId: sr.siteKeyId && !structuralId(sr.siteKeyId) ? sr.siteKeyId : null,
    display: sr.display ?? null,
    name: siteLabel(e) || null,
    position: null,
  };
}

/** The rows a keys page read (`keystand match`: id, mask and text, no layout) as the rule's facts. The page side reads the
 * layout too (a badge drawn apart), so here a name that is whole in the text counts as whole as drawn. */
export function similarRows(rows: Obj[], e: Obj): RowFacts[] {
  const name = siteLabel(e) || "";
  const rowText = e.siteRecord?.rowBy === "rowText" && e.siteRecord?.rowMatch ? String(e.siteRecord.rowMatch) : "";
  return rows.map((r, index) => {
    const text = String(r.text ?? "");
    const whole = !!name && nameWhole(text, name);
    return {
      index,
      siteId: siteId(r as any),
      display: r.display ?? null,
      nameExact: !!name && squash(text) === squash(name),
      nameWhole: whole,
      nameDrawn: name && text.includes(name) ? whole : null,
      rowTextFits: !!rowText && squash(text).includes(squash(rowText)),
      lastUsed: /\bnever\b/i.test(text) ? 0 : null,
    };
  });
}

/** The row identity for a revoke job: the pinned one (strict rules below), or for a made key with none, its name as the
 * one hint the similarity rule starts from (it picks among ALL rows; this names nothing by itself). */
export function revokeIdentity(e: Obj, recipe: any, key: string | null = null): [Obj | null, string | null] {
  const r = revokeIdentityPinned(e, recipe, key);
  if (r[1] && similarityPin(e) && !needsRowConfirm(e)) return [{ rowText: siteLabel(e) }, null];
  return r;
}

function revokeIdentityPinned(e: Obj, recipe: any, key: string | null = null): [Obj | null, string | null] {
  if (needsRowConfirm(e)) { // a vault's facts (even its site key id) are never a row identity
    return [null, `this key came from a vault; confirm its row first: keystand match ${e.id} --pick (in a terminal)`];
  }
  if (nameAlonePin(e)) return [{ rowText: e.label }, null];
  const sr = e.siteRecord ?? {};
  // a discovered row revoked by its own id (§3.4); never a structural "id" (that pins no row at all)
  const discoveredPin = e.origin === "discovered" && sr.siteKeyId && !structuralId(sr.siteKeyId);
  if (!["certain", "strong"].includes(sr.confidence) && !discoveredPin) {
    return [null, "not sure which row on the site is this key; run `keystand match` first"];
  }
  if (sr.siteKeyId && !structuralId(sr.siteKeyId)) return [{ siteKeyId: sr.siteKeyId }, null];
  if (sr.rowBy === "display" && sr.display) {
    if (key && !maskFits(sr.display, key)) {
      return [null, "the recorded row display doesn't fit this key; run `keystand match` again"];
    }
    return [{ display: sr.display }, null];
  }
  if (sr.rowBy === "rowText" && sr.rowMatch) {
    const tpl = recipe?.revoke?.rowText;
    if (key && siteLabel(e) && tpl && renderRowText(tpl, siteLabel(e), key) !== sr.rowMatch) {
      return [null, "the recorded row text doesn't match this key and label; run `keystand match` again"];
    }
    return [{ rowText: sr.rowMatch }, null];
  }
  // the site's id shown as text: the engine also needs our key's name in that one row (revokeJobArgs sends it)
  if (sr.rowBy === "textId" && typeof sr.textId === "string" && sr.textId && siteLabel(e)) {
    return [{ textId: sr.textId }, null];
  }
  return [
    null,
    "no way to find this key's row on the site (no site key ID, unique display or row text); run `keystand match` first",
  ];
}

/** [args, minEngine, problem] for a revoke job. */
export function revokeJobArgs(
  e: Obj,
  recipe: any,
  key: string | null = null,
  simple = false,
): [Obj | null, number | null, string | null] {
  // the list the row was seen on, when the ledger kept one (per-account ids in the path), else the recipe's keysPage.
  // A key pinned by the create response alone (no diff, so no siteRecord.listUrl) still has the list the rehearsal found
  // its row on right after the mint: Dovetail's list is on a per-workspace subdomain that keysPage reaches only through a
  // chooser naming the workspace. Opening it is navigation only; the finder still picks the row.
  // The simple finder (docs/revoke-simple.md) picks the row itself wherever the list is, so the list the rehearsal saw our
  // row on is opened for it too when nothing pinned the key: Honeycomb's list is three clicks from its keysPage (the
  // site's front door), and the extension's revoke opened keysPage and found no list (spot check 2026-12-21).
  const seenList = e.rehearsal?.found === true ? e.rehearsal.listUrl : null;
  const listUrl = listUrlOf(
    e.siteRecord?.listUrl ?? (simple || nameAlonePin(e) || e.siteRecord ? seenList : null),
    recipe,
    key,
  );
  if (revokeUnsupportedOf(recipe)) return [null, null, "this site's keys cannot be revoked here"]; // never a job
  if (!recipe?.revoke || !(listUrl || recipe.keysPage)) {
    return [null, null, "recipe doesn't know how to revoke on this site yet"];
  }
  // the simple finder (Playwright, docs/revoke-simple.md) is given the facts and finds the row itself: no identity is
  // pinned beforehand. It needs only something to look for.
  const sr0 = e.siteRecord ?? {};
  const [ident, prob] = simple
    ? (siteLabel(e) || sr0.siteKeyId || sr0.display
      ? [{} as Obj, null] as [Obj, null]
      : [null, "nothing to find this key's row by (no name, site id or mask in the ledger)"] as [null, string])
    : revokeIdentity(e, recipe, key);
  if (prob) return [null, null, prob];
  let need = jobMinEngine(recipe);
  if (!simple && !("siteKeyId" in ident!)) need = Math.max(need, ROW_IDENTITY_ENGINE);
  const how: Obj = {}; // the templates (rowText, confirmType) stay here: the helper fills them
  for (const [k, v] of Object.entries(stripFreeText(recipe.revoke) as Obj)) {
    // `recorded` is documentation (what a recording pressed): no engine is handed it
    if (k !== "rowText" && k !== "confirmType" && k !== "recorded") how[k] = v;
  }
  const sr = e.siteRecord ?? {};
  const name = siteLabel(e);
  // Everything else we know about the row is checked by the engine BEFORE it clicks (a shared or stale site key ID
  // once pinned another key's row), and the key's name lets it refuse a confirm dialog that names another key.
  const extra: Obj = {
    name: name || null,
    // the extension's similarity rule's facts about the key: names, a mask, dates; never a key (Playwright's simple finder
    // reads siteKeyId/display/name below instead)
    ...(simple ? {} : {
      similar: {
        expectDisplay: sr.display ?? null,
        expectRowText: sr.rowBy === "rowText" && sr.rowMatch ? sr.rowMatch : null,
        labelGenerated: e.labelGenerated === true,
        rehearsalFound: e.rehearsal?.found === true,
        mintedAt: Number.isFinite(Date.parse(String(e.createdAt ?? ""))) ? Date.parse(String(e.createdAt)) : null,
        position: null,
      },
    }),
  };
  if (simple) {
    if (sr.siteKeyId && !structuralId(sr.siteKeyId)) extra.siteKeyId = sr.siteKeyId;
    if (sr.display) extra.display = sr.display;
    extra.simple = true;
  }
  if (!simple && !("display" in ident!) && sr.display) extra.expectDisplay = sr.display;
  if (!simple && !("rowText" in ident!) && sr.rowBy === "rowText" && sr.rowMatch) extra.expectRowText = sr.rowMatch;
  const ct = recipe.revoke.confirmType;
  if (ct !== undefined && ct !== null) {
    if (typeof ct !== "string" || !CONFIRM_TYPE_RE.test(ct)) {
      return [null, null, "recipe's revoke.confirmType isn't valid"];
    }
    // {label} is the name the SITE shows (the ledger label can differ after `keystand label`), as {siteLabel}
    const val = ct === "{label}" || ct === "{siteLabel}" ? name : ct;
    if (!val) return [null, null, `revoke needs the key's name typed (${ct}) and the ledger doesn't have it`];
    extra.confirmValue = val;
  }
  const fallback = simple && listUrl && recipe.keysPage && listUrl !== recipe.keysPage
    ? { fallbackUrl: recipe.keysPage }
    : {};
  return [
    { url: listUrl ?? recipe.keysPage, ...how, ...ident, ...extra, ...fallback, domains: recipeDomains(recipe) },
    need,
    null,
  ];
}

/** The engine a job running this recipe needs (Python recipe_min_engine; v2 recipes need the v2 engine, 6, and the
 * engine-7+ fields are read from their steps' parameters). One derivation for everyone: src/core/recipe/features.ts. */
export function jobMinEngine(recipe: any): number {
  return minEngineFor(recipe);
}

// ---------------------------------------------------------------- the key model (key-lifecycle-ux §1)
export type Grade = "EXACT" | "STRONG" | "PROBABLE" | "AMBIGUOUS" | "NONE" | "CONFLICT";
const CONF_GRADE: Record<string, Grade> = {
  certain: "EXACT",
  strong: "STRONG",
  weak: "PROBABLE",
  ambiguous: "AMBIGUOUS",
};

/** The entry's row grade: row.grade when set (Phase 4 entries), else mapped from siteRecord.confidence. */
export function gradeOf(e: Obj): Grade {
  const g = e?.row?.grade;
  if (["EXACT", "STRONG", "PROBABLE", "AMBIGUOUS", "NONE", "CONFLICT"].includes(g)) return g;
  return CONF_GRADE[e?.siteRecord?.confidence] ?? "NONE";
}

/** origin for entries written before Phase 4 (§1.1): Keystand-made (and Keyrack-made) sources are `created`. */
export function originOf(e: Obj): string {
  if (e?.origin) return e.origin;
  const s = String(e?.source ?? "");
  if (s === "import" || s.startsWith("adopted:") || s.startsWith("linked:")) return "imported";
  if (s === "discover") return "discovered";
  return "created"; // extension, manual, apiMinted, rotate
}

export function ownerOf(e: Obj): string {
  if (e?.owner) return e.owner;
  return originOf(e) === "created" ? "yours" : "unknown";
}

export function valueKnownOf(e: Obj): boolean {
  if (typeof e?.valueKnown === "boolean") return e.valueKnown;
  return !!e?.sha256;
}

/** management (§1.2), derived: managed = created + value + EXACT; linked = value + >= STRONG + owner yours/team. */
export function managementOf(e: Obj): "managed" | "linked" | "tracked" {
  const g = gradeOf(e), vk = valueKnownOf(e), owner = ownerOf(e);
  if (g === "CONFLICT" || !vk || !["yours", "team"].includes(owner)) return "tracked";
  if (originOf(e) === "created" && g === "EXACT") return "managed";
  if (g === "EXACT" || g === "STRONG") return "linked";
  return "tracked";
}

/** The recipe's `revoke.unsupported` sentence (the site cannot delete this key; docs/recipes.md), or null. Only a sentence
 * that passes lint is ever shown. */
export function revokeUnsupportedOf(recipe: any): string | null {
  const v = recipe?.revoke?.unsupported;
  if (typeof v === "string" && unsupportedProblem(v) === null) return v;
  return apiIdentityRevoke(recipe) ? API_IDENTITY_SENTENCE : null;
}

export const API_IDENTITY_SENTENCE = "no site-side delete: this key is an API identity that expires";

/** An api-kind recipe (no browser, its keysPage is a JSON endpoint, e.g. polar) whose revoke names no row control, expiry or
 * mode has nothing to press: a browser revoke would only open the JSON endpoint and fail. Answered before any browser step. */
export function apiIdentityRevoke(recipe: any): boolean {
  if (recipe?.kind !== "api") return false;
  const rv = recipe.revoke ?? {};
  const controls = [
    "rowButton",
    "rowButtonSelector",
    "menuItem",
    "rowText",
    "rowOpen",
    "listSelector",
    "openVia",
    "mode",
    "expire",
  ];
  return !controls.some((k) => rv[k] != null && rv[k] !== false);
}

/** The flags `list --json` and the lifecycle envelopes carry (never a value). */
export function keyFlags(e: Obj): Obj {
  return {
    key_id: e.id ?? null,
    site: e.site ?? null,
    account: e.account ?? null,
    label: e.label ?? null,
    hint: e.hint ?? null,
    origin: originOf(e),
    owner: ownerOf(e),
    ownerName: e.ownerName ?? null,
    management: managementOf(e),
    valueKnown: valueKnownOf(e),
    status: e.status ?? null,
    grade: gradeOf(e),
    evidence: e.row?.evidence ?? (e.siteRecord?.matchedBy ? [e.siteRecord.matchedBy] : []),
    validity: e.validity ?? "unknown",
    checkedAt: e.checkedAt ?? null,
    lastUsed: e.row?.lastUsed ?? null,
  };
}

export type Driver = "human" | "agent" | "unattended";

export interface RevokeCtx {
  driver: Driver;
  /** ms of the site's last use; null = the site doesn't say; 0 = never used */
  lastUsed: number | null;
  /** places Keystand can't delete (unconfirmed, write-only stores it didn't write, files, other machines) */
  breaks: string[];
  yes: boolean;
  typed?: string | null; // the human's typed confirmation (TTY)
  approved?: boolean; // a click in the Keystand popup
  /** `approved` came from a setting (revoke_approval), not a person: never enough for a discovered key used in the last 30 days */
  bySetting?: boolean;
  now?: number;
}

export interface Gate {
  allow: boolean;
  status: "ok" | "needs_human" | "error";
  reason: string | null;
  /** what consent is missing: "yes" | "typed:<text>" | "approval" | null */
  need: string | null;
  already?: boolean;
  message: string;
}

const DAYMS = 86400000;

/** A key `discover` found and Keystand never held (origin discovered, no value). */
export function isFoundKey(e: Obj): boolean {
  return originOf(e) === "discovered" && !valueKnownOf(e);
}

/** ms of the site's last use of the key from the ledger row; null = the site doesn't say; 0 = never used. */
export function lastUsedMs(e: Obj): number | null {
  const lu = e.row?.lastUsed;
  if (lu === null || lu === undefined) return null;
  if (lu === "never" || lu?.at === null) return 0;
  const t = Date.parse(typeof lu === "string" ? lu : lu.at);
  return Number.isFinite(t) ? t : null;
}

/** unused 30+ days (or never): the only case a standing setting may cover for a found key. */
export function quietFor30Days(lastUsed: number | null, now: number): boolean {
  return lastUsed !== null && (lastUsed === 0 || now - lastUsed > 30 * DAYMS);
}

/** Plain words for the warning a person sees before approving a found key that is (or may be) in use. */
export function usageWarning(lastUsed: number | null, now: number): string {
  if (lastUsed === null) return "the site doesn't say when it was last used; apps using it will stop working";
  if (lastUsed === 0) return "the site says it was never used";
  const d = Math.max(0, Math.floor((now - lastUsed) / DAYMS));
  return `this key was used ${
    d === 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`
  }; apps using it will stop working`;
}

/** What the popup card (and the CLI prompt) show for one found key: its name, the mask as the site shows it, the
 * site's last-used date and the warning. Names only; never a value. */
export function foundKeyCard(e: Obj, now: number = Date.now()): { title: string; detail: string } {
  const name = siteLabel(e) || e.label || e.id;
  const lu = lastUsedMs(e);
  const shown = e.siteRecord?.display ? String(e.siteRecord.display) : "(the site shows no mask)";
  const when = lu === null ? "not shown by the site" : lu === 0 ? "never" : new Date(lu).toISOString().slice(0, 10);
  return {
    title: `Revoke ${name} on ${e.site}: a key Keystand didn't make`,
    detail: `Name: ${name}. As the site shows it: ${shown}. Last used: ${when}. ` +
      `${usageWarning(lu, now)[0].toUpperCase()}${
        usageWarning(lu, now).slice(1)
      }. Keystand never saw this key's value.`,
  };
}

/** The revoke decision table (key-lifecycle-ux §3.4) + the never-revoke-blind rule (§3.5 items 2, 3, 5). */
export function revokeGate(e: Obj, c: RevokeCtx): Gate {
  const now = c.now ?? Date.now();
  const name = siteLabel(e) || e.id;
  const ok = (message: string): Gate => ({ allow: true, status: "ok", reason: null, need: null, message });
  const human = (reason: string, need: string | null, message: string): Gate => ({
    allow: false,
    status: "needs_human",
    reason,
    need,
    message,
  });
  if (["revoked", "gone"].includes(e.status)) {
    return { ...ok(`${name} was already ${e.status === "gone" ? "gone from the site" : "revoked"}`), already: true };
  }
  if (c.driver === "unattended") return human("unattended", null, "the nightly job never revokes outside a rotation");
  // 2026-12-18 (docs/revoke-simple.md): no row-pin gate here. A key adopted from a vault, a conflict, a key with no pinned
  // row: all are revoked through the simple finder, which asks once only when its best row is a low-probability match.
  const g = gradeOf(e), mg = managementOf(e), origin = originOf(e), owner = ownerOf(e);
  const consent = (need: string, reason: string, message: string): Gate => {
    if (need === "yes") return c.yes || c.approved ? ok(message) : human("needs_confirmation", "yes", message);
    if (c.driver === "agent") {
      return c.approved ? ok(`approved in the Keystand popup: ${message}`) : human(reason, "approval", message);
    }
    const want = need.slice("typed:".length);
    return c.typed === want ? ok(message) : human(reason, need, message);
  };
  // a discovered row Keystand never held (decision 5): human only, pinned by its own id, unused 30+ days.
  // Checked before the expired/orphan shortcuts, so a plain --yes can never revoke a key the user made.
  if (!valueKnownOf(e) && origin === "discovered") {
    const quiet = c.lastUsed !== null && (c.lastUsed === 0 || now - c.lastUsed > 30 * DAYMS);
    const warn = quiet ? "" : `; ${usageWarning(c.lastUsed, now)}`;
    const msg = `Keystand has never seen ${name}'s value; anything using it will break${warn}`;
    if (!quiet) {
      // Decided by the maintainer 2026-12-17: a key used in the last 30 days (or one the site doesn't date) is a
      // warning, not a refusal, but only a PERSON's explicit yes covers it: a popup click on this one key, or a typed
      // yes at a real terminal. A standing setting (revoke_approval trusted) never does.
      const reason = c.lastUsed === null ? "unknown_usage" : "in_use";
      if (c.driver === "agent") {
        return c.approved && !c.bySetting ? ok(msg) : human(reason, "approval", msg);
      }
      return c.typed === name ? ok(msg) : human(reason, `typed:${name}`, msg);
    }
    if (c.driver === "agent") return c.approved ? ok(msg) : human("needs_approval", "approval", msg);
    return c.typed === name ? ok(msg) : human("needs_confirmation", `typed:${name}`, msg);
  }
  if (e.status === "expired") {
    return consent("yes", "needs_confirmation", `${name} has expired; revoking it is low risk`);
  }
  if (e.status === "orphan") return consent("yes", "needs_confirmation", `${name} is an orphan (never delivered)`);
  if (!["yours", "team"].includes(owner)) {
    return consent(
      "yes",
      "needs_confirmation",
      `revoke ${name} (owner ${owner}; its row is found by the simple finder)`,
    );
  }
  // no pinned row, but a random name of ours that the rehearsal at the mint found in exactly one row: asked for as any
  // revoke is. Its grade stays NONE, so `revoke_approval trusted_own` does not cover it.
  if (g === "NONE" && nameAlonePin(e)) {
    return consent("yes", "needs_confirmation", `revoke ${name} (found by its name)`);
  }
  // 2026-12-18: a made key with no pinned row is found by similarity; the score decides, in the page, whether anything
  // is deleted or a person at a terminal is asked
  if (["PROBABLE", "AMBIGUOUS", "NONE", "CONFLICT"].includes(g)) {
    return consent("yes", "needs_confirmation", `revoke ${name} (its row is found by the simple finder)`);
  }
  if (mg === "managed") {
    const recent = c.lastUsed !== null && c.lastUsed !== 0 && now - c.lastUsed < 7 * DAYMS;
    if (recent || c.breaks.length) {
      return consent(
        "typed:revoke",
        recent ? "in_use" : "would_break",
        recent
          ? `the site says ${name} was used in the last 7 days`
          : `revoking ${name} breaks: ${c.breaks.join(", ")}`,
      );
    }
    return consent("yes", "needs_confirmation", `revoke ${name}`);
  }
  // linked (STRONG/EXACT, value known, not created by Keystand)
  return consent(`typed:${name}`, "needs_approval", `Keystand didn't make ${name}; type its name to revoke it`);
}

/** revoke_approval (docs/settings.md): may this setting's mode stand in for a popup click on revoking `e`?
 * trusted_own: only keys Keystand made (managed: created by Keystand, value known, pinned EXACT); trusted: any key
 * the gate would let a popup click revoke (including a discovered row pinned by its own id and unused 30+ days, D30).
 * Only the consent changes: every row-identity check runs as before. */
export function revokeTrusted(e: Obj, mode: string, now: number = Date.now()): boolean {
  // a key Keystand never held and the site shows used in the last 30 days (or doesn't date): a person's explicit
  // yes only (decided 2026-12-17), never a standing setting
  if (isFoundKey(e) && !quietFor30Days(lastUsedMs(e), now)) return false;
  if (mode === "trusted") return true;
  // trusted_own: keys Keystand made (managed: created by Keystand, value known, pinned EXACT); trusted: any key.
  // A created key whose row is pinned STRONG (label + key suffix in exactly one row) is also the owner's own
  // test key: the revoke rules require the human only for anything that is not a Keystand-made test key, and
  // "linked" here means Keystand holds the value and can pinpoint the row. Weaker pins stay human-gated.
  return mode === "trusted_own" && originOf(e) === "created" &&
    ["managed", "linked"].includes(managementOf(e));
}

/** Rotate: may it start (§3.1)? null = yes, else the refusal. */
export function rotateGate(
  e: Obj,
  c: { driver: Driver; yes: boolean; approved?: boolean; replaceOnly?: boolean },
): Gate | null {
  const name = siteLabel(e) || e.id;
  const nh = (reason: string, need: string | null, message: string): Gate => ({
    allow: false,
    status: "needs_human",
    reason,
    need,
    message,
  });
  const g = gradeOf(e), mg = managementOf(e);
  if (g === "CONFLICT") return nh("conflict", null, `conflicting evidence about ${name}: keystand resolve ${e.id}`);
  if (!valueKnownOf(e)) return nh("not_linked", null, `link ${name} first (keystand link ${e.id} --from …)`);
  if (!["yours", "team"].includes(ownerOf(e))) {
    return nh("not_owner", null, `${name} isn't known to be yours; use keystand replace ${e.id} --from … instead`);
  }
  if (c.driver === "unattended") return nh("unattended", null, "the nightly job only finishes rotations");
  if (mg === "managed") {
    return c.yes || c.driver === "human" ? null : nh("needs_confirmation", "yes", `rotate ${name}?`);
  }
  if (mg === "linked") {
    if (c.driver === "agent") {
      return c.approved ? null : nh("needs_approval", "approval", `Keystand didn't make ${name}`);
    }
    return null; // the terminal asks for the typed name
  }
  if (c.replaceOnly) {
    return c.driver === "agent" && !c.approved ? nh("needs_approval", "approval", "replace-only") : null;
  }
  return nh(
    g === "AMBIGUOUS" ? "ambiguous" : "not_linked",
    null,
    `${name} isn't pinned to one row on the site (${g.toLowerCase()}); keystand match ${e.id} --pick, or --replace-only`,
  );
}

// ---------------------------------------------------------------- who am I (owner evidence)
/** The recipe's/brief's key-only who-am-I check: {url, header?, value?, accountPath}. Returns the account id or null.
 * Only to a host on the recipe's own domains; no redirects; the key goes only into the request header. */
export async function whoami(
  recipe: any,
  brief: any,
  key: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const w = recipe?.whoami ?? brief?.whoami?.value ?? brief?.whoami ?? null;
  if (!w || typeof w.url !== "string" || typeof w.accountPath !== "string") return null;
  const domains = recipeDomains(recipe ?? {}).length ? recipeDomains(recipe) : (brief?.domains?.value?.official ?? []);
  if (!urlOn(w.url, domains)) return null;
  try {
    const r = await fetchFn(w.url, {
      headers: { [w.header ?? "Authorization"]: String(w.value ?? "Bearer {key}").replace("{key}", key) },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (r.status < 200 || r.status >= 300) {
      await r.body?.cancel();
      return null;
    }
    let v: any = await r.json();
    for (const part of w.accountPath.split(".")) v = v == null ? null : v[part];
    return typeof v === "string" || typeof v === "number" ? String(v).slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** owner from a who-am-I answer and the site logins Keystand has seen (sites.json). Never `external` from absence. */
export function ownerFromWhoami(account: string | null, knownLogins: string[]): { owner: string; evidence: string[] } {
  if (!account) return { owner: "unknown", evidence: [] };
  if (knownLogins.includes(account)) return { owner: "yours", evidence: ["whoami"] };
  if (knownLogins.length) return { owner: "external", evidence: ["whoami"] };
  return { owner: "unknown", evidence: ["whoami"] };
}

// ---------------------------------------------------------------- one-key sites (engine 12)
/** True when the recipe's readKey takes the site's one EXISTING key (readKey.existing, engine 10; v1 or v2). */
export function readsExisting(recipe: any): boolean {
  for (const s of Array.isArray(recipe?.steps) ? recipe.steps : []) {
    if (!isObj(s)) continue;
    if (s.action === "readKey" && s.existing === true) return true;
    if (isStep(s, "readKey") && isObj(s.parameters) && s.parameters.existing === true) return true;
  }
  return false;
}

/** [recipe for a create run, problem]: the recipe of a one-key site (oneKey + create) with its `steps` replaced by the
 * create flow: go to the create page, type the new key's name ({label}), press the one create button (the mint click),
 * read the key that appeared. Same format as the recipe (a v2 recipe gets v2 steps). Only for a rotation (get --new). */
export function createRecipe(recipe: any): [Obj | null, string | null] {
  const rg = recipe?.regenerate;
  if (recipe?.oneKey === true && isObj(rg)) {
    // engine 14, a regenerate-only site: no name to type. With a `confirm`, the Regenerate button only opens the dialog
    // and the dialog's confirm is the one mints click; without, the button itself is. Never two mints clicks.
    const url = typeof rg.url === "string" && rg.url ? rg.url : recipe.keysPage ?? recipe.startUrl;
    if (!rg.button || typeof url !== "string") return [null, "this recipe's regenerate block is incomplete"];
    const steps: Obj[] = [{ action: "goto", url }];
    if (rg.confirm) {
      steps.push({ action: "click", text: rg.button });
      steps.push({ action: "click", text: rg.confirm, mints: true });
    } else steps.push({ action: "click", text: rg.button, mints: true });
    steps.push({
      action: "readKey",
      prefix: null,
      ...(typeof rg.keySelector === "string" && rg.keySelector ? { selector: rg.keySelector } : {}),
    });
    const v2 = recipe.format === FORMAT_V2;
    // `regenerating` tells the runner this is the rotation's run: only then is the recipe's nativeConfirm answered OK
    return [{ ...recipe, regenerating: true, steps: v2 ? steps.map(stepV1ToV2) : steps }, null];
  }
  const c = recipe?.create;
  if (recipe?.oneKey !== true || !isObj(c) || typeof c.url !== "string" || !c.submit) {
    return [null, "this recipe has no create flow (oneKey + create)"];
  }
  const steps: Obj[] = [{ action: "goto", url: c.url }];
  if (typeof c.nameSelector === "string" && c.nameSelector) {
    steps.push({ action: "fill", selector: c.nameSelector, value: "{label}" });
  }
  steps.push({ action: "click", text: c.submit, mints: true });
  steps.push({
    action: "readKey",
    prefix: null,
    ...(typeof c.keySelector === "string" && c.keySelector ? { selector: c.keySelector } : {}),
  });
  const v2 = recipe.format === FORMAT_V2;
  return [{ ...recipe, steps: v2 ? steps.map(stepV1ToV2) : steps }, null];
}

/** A deep copy of rows (or any JSON) with every occurrence of the key's text taken out of every string: the rows a run
 * reports are masked in the page by the site's key shape, and this is the second lock (the key itself is known here). */
export function scrubKey<T>(x: T, key: string | null): T {
  if (!key || key.length < 8) return x;
  if (typeof x === "string") return (x.includes(key) ? x.split(key).join("[KEY]") : x) as T;
  if (Array.isArray(x)) return x.map((v) => scrubKey(v, key)) as T;
  if (x && typeof x === "object") {
    const o: Obj = {};
    for (const [k, v] of Object.entries(x as Obj)) o[k] = scrubKey(v, key);
    return o as T;
  }
  return x;
}

/** Does a row's text hold the recipe's row text for our key? A substring, and our name in it whole when it names us. */
export function rowTextIs(text: unknown, rowMatch: string, label: unknown): boolean {
  if (!squash(text as string).includes(squash(rowMatch))) return false;
  return typeof label !== "string" || !label || !squash(rowMatch).includes(squash(label)) || nameWhole(text, label);
}
