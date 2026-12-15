// Key names (kgstores/labels.py): the rules for new labels, and picking keys by label glob.
import { looksSecret } from "./perms.ts";
import { valid } from "./idents.ts";
import { pyRepr } from "./pyrepr.ts";

export const LIVE = ["active"];
export const ID_REF_RE = /^[0-9a-f]{4,12}$/;

export class LabelError extends Error {}

export function check(label: unknown): string {
  if (typeof label !== "string" || !valid("label", label)) {
    throw new LabelError(
      `invalid label ${
        pyRepr(label)
      }: letters, digits, . _ - (max 128 chars), starting with a letter or digit, like prod or ci-runner`,
    );
  }
  if (looksSecret(label)) {
    throw new LabelError("invalid label: it looks like a key or an email; use a short name like prod or ci-runner");
  }
  return label;
}

/** The name a new key gets when none was asked for: keystand-<site>-<folder>-<date>, so two keys made the same day in
 * one folder (Deepgram and OpenRouter on the Windows run were both keystand-proj-2026-12-15) differ by site. The folder
 * is the .env's, lowercased to letters, digits and dashes, at most 24 characters ("project" when nothing is left). */
export function defaultLabel(site: string, envDir: string, day: Date = new Date()): string {
  const folder = (envDir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || "project";
  const s = site.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "site";
  return `keystand-${s}-${folder}-${day.toISOString().slice(0, 10)}`.slice(0, 120);
}

export const shapeOk = (label: unknown) => typeof label === "string" && valid("label", label);
export const isLive = (e: any) => !!e && typeof e === "object" && LIVE.includes(e.status);
export const siteLabel = (e: any) => e.siteLabel || e.label;

/** Python fnmatch.translate (3.11), case-sensitive (fnmatchcase). */
export function fnmatchRe(pat: string): RegExp {
  let res = "", i = 0;
  const n = pat.length;
  while (i < n) {
    const c = pat[i++];
    if (c === "*") {
      if (!res.endsWith(".*")) res += ".*";
    } else if (c === "?") res += ".";
    else if (c === "[") {
      let j = i;
      if (j < n && pat[j] === "!") j++;
      if (j < n && pat[j] === "]") j++;
      while (j < n && pat[j] !== "]") j++;
      if (j >= n) res += "\\[";
      else {
        let stuff = pat.slice(i, j).replace(/\\/g, "\\\\");
        i = j + 1;
        if (stuff[0] === "!") stuff = "^" + stuff.slice(1);
        else if (stuff[0] === "^") stuff = "\\" + stuff;
        res += "[" + stuff + "]";
      }
    } else res += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^(?:${res})$`, "su");
}

/** Entries whose label matches a shell glob (case-sensitive; '*' also matches unlabelled keys). */
export function glob<T extends { label?: string | null }>(entries: T[], pattern: string): T[] {
  const re = fnmatchRe(pattern);
  return entries.filter((e) => re.test(e.label || ""));
}

// ---------- picking one key (G13: kgstores/labels.py resolve_id + kgstores/where.py resolve) ----------
const reprStr = (s: unknown) => pyRepr(s);
const PENDING_ID_RE = /^pending-[0-9a-f]{8}$/;
type Hit<T> = [T | null, string | null, T[]];

/** [entry, null, hits] for an exact id or a unique prefix (4-12 hex chars); else [null, problem, hits]. */
export function resolveId<T extends { id?: unknown }>(entries: T[], ref: unknown): Hit<T> {
  if (typeof ref !== "string" || !ID_REF_RE.test(ref)) {
    return [null, `${reprStr(ref)} isn't a key id (4-12 hex characters; see \`keystand list\`)`, []];
  }
  const hits = entries.filter((x) => x && typeof x === "object" && String(x.id ?? "").startsWith(ref));
  const exact = hits.filter((x) => x.id === ref);
  if (exact.length) return [exact[0], null, exact];
  if (!hits.length) return [null, `no key ${ref} in the ledger (keystand list)`, []];
  if (hits.length > 1) return [null, `${hits.length} keys start with ${ref}; give more of the id`, hits];
  return [hits[0], null, hits];
}

/** [entry, null, hits] for an id / unique id prefix / label; else [null, problem, candidates]. Never "the first". */
export function resolve<T extends { id?: unknown; label?: unknown; status?: unknown }>(
  entries: T[],
  ref: unknown,
): Hit<T> {
  // a pending row (an interrupted mint) has an id like pending-1a2b3c4d: only the whole id names it
  if (typeof ref === "string" && PENDING_ID_RE.test(ref)) {
    const row = entries.filter((x) => x && typeof x === "object" && x.id === ref);
    if (row.length === 1) return [row[0], null, row];
  }
  if (typeof ref === "string" && ID_REF_RE.test(ref)) {
    const r = resolveId(entries, ref);
    if (r[0] || r[2].length > 1) return r;
  }
  let hits = entries.filter((x) => x && typeof x === "object" && x.label === ref);
  const live = hits.filter((x) => LIVE.includes(x.status as string));
  hits = live.length ? live : hits;
  if (hits.length === 1) return [hits[0], null, hits];
  if (hits.length > 1) {
    return [null, `${hits.length} keys are labelled ${ref}; give the key id (keystand list --label ${ref})`, hits];
  }
  // a site name (`keystand check deepgram`): its one live key; several -> the candidates, never a pick
  const bySite = entries.filter((x) =>
    x && typeof x === "object" && (x as { site?: unknown }).site === ref && LIVE.includes(x.status as string)
  );
  if (bySite.length === 1) return [bySite[0], null, bySite];
  if (bySite.length > 1) {
    return [null, `${bySite.length} live ${ref} keys; give the key id or label (keystand list)`, bySite];
  }
  return [null, `no key ${reprStr(ref)} in the ledger (an id, a unique id prefix, or a label: keystand list)`, []];
}

/** What an agent needs to choose a key (never a value). */
export function candidate(e: any) {
  const k = !!e && typeof e === "object" && ("perms" in e || "scope" in e);
  return {
    key_id: e?.id ?? null,
    label: e?.label ?? null,
    site: e?.site ?? null,
    account: e?.account ?? null,
    ...(e?.profile ? { profile: e.profile } : {}),
    status: e?.status ?? null,
    hint: e?.hint ?? null,
    createdAt: e?.createdAt ?? null,
    perms: k ? e.perms ?? null : null,
    scope: k ? e.scope ?? null : null,
  };
}

/** A label for a form that takes only lowercase letters, digits and underscore (recipe labelFormat "snake"):
 * "keystand-supabase-20261215" -> "keystand_supabase_20261215". Starts with a letter or underscore, at most 64. */
export function snake(label: string): string {
  let t = label.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+(?=_)/, "").slice(0, 64);
  if (!/^[a-z_]/.test(t)) t = "k_" + t;
  return t.slice(0, 64);
}
