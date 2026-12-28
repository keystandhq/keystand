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

// ---------- the name of a new key ----------
// A revoke may find the key's row on the site by its name, so no two keys on a site may share one. Every name Keystand
// chooses is made here: ks-<4 random characters>-<project> (ks-k7f2-myapp). The random part comes FIRST so a site that
// truncates or trims the name keeps it. Names made before 2026-12-18 were keystand-<project>-<4 random> (keystand-myapp-k7f2)
// and older ones keystand-<site>-<project>-<date>: they stay in ledgers and on sites and keep matching (readable, isOwnLabel).
// No site (it is that site's page), no date (the site shows it). Everything is decided before the create click.

/** `check` refuses 24+ characters that mix letters and digits, so a name with a random suffix stays under that. */
const NAME_MAX = 23;
const SUFFIX = "-xxxx".length;
const PREFIX = "ks-";
const SUFFIX_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";
/** At least one letter and one digit, so a later rotation can tell our suffix from a word (prod-east, keys-2026). */
const isSuffix = (s: string) => /^[a-z0-9]{4}$/.test(s) && /[a-z]/.test(s) && /\d/.test(s);

function suffix(): string {
  for (;;) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    let s = "";
    for (const x of b) {
      if (s.length < 4 && x < 8 * SUFFIX_CHARS.length) s += SUFFIX_CHARS[x % SUFFIX_CHARS.length];
    }
    if (isSuffix(s)) return s;
  }
}

function slug(text: string, max: number): string {
  return text.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, max)
    .replace(/-+$/, "");
}

/** The name a new key gets when none was asked for. `project` is the project folder (a path, its last part counts) or
 * a plain word ("tour"); nothing usable in it leaves that part out. */
export function defaultLabel(project: string): string {
  const folder = project.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const rest = slug(folder, NAME_MAX - PREFIX.length - SUFFIX);
  return `${PREFIX}${suffix()}${rest ? "-" + rest : ""}`;
}

/** A key with one of these states is no longer listed on the site; with any other it may be. */
const OFF_SITE = ["revoked", "gone"];

/** Does this recipe find a key's row by the name alone? That match is a substring of the row's text. */
export const nameAlone = (recipe: any): boolean => recipe?.revoke?.rowText === "{label}";

/** The ledger row whose key may be on the site under `name` already (its label, or the name the site shows), or null.
 * With `alone` (see nameAlone) a name inside the other one is a clash too: `prod` would match the row of `prod-2`. */
export function nameClash<T>(entries: T[], site: string, name: string, alone: boolean): T | null {
  const lc = name.toLowerCase();
  for (const e of entries) {
    const x = e as any;
    if (!x || typeof x !== "object" || x.site !== site || OFF_SITE.includes(x.status)) continue;
    if ([x.label, x.siteLabel].some((n) => typeof n === "string" && n.toLowerCase() === lc)) return e;
    const shown = siteLabel(x);
    if (alone && typeof shown === "string" && shown && (shown.includes(name) || name.includes(shown))) return e;
  }
  return null;
}

/** The first name from `make` that no key on the site may carry. Random names all but never need a second try. */
export function freeLabel(entries: unknown[], site: string, alone: boolean, make: () => string): string {
  let name = make();
  for (let i = 0; i < 50 && nameClash(entries, site, name, alone); i++) name = make();
  return name;
}

const shaped = (name: string, recipe: any) => recipe?.labelFormat === "snake" ? snake(name) : name;

/** A free name to offer when `--label name` is taken: name-2 ... name-9, else a default one. */
export function suggestLabel(entries: unknown[], site: string, name: string, recipe: any): string {
  const alone = nameAlone(recipe);
  for (let i = 2; i <= 9; i++) {
    const c = shaped(`${name}-${i}`, recipe);
    if (shapeOk(c) && !looksSecret(c) && !nameClash(entries, site, c, alone)) return c;
  }
  return freeLabel(entries, site, alone, () => shaped(defaultLabel(""), recipe));
}

/** The part of a key's name a rotation keeps, and whether Keystand chose the name. */
function readable(name: string, site: string): [string, boolean] | null {
  // the current format: ks-<random>-<project> (or snake: ks_<random>_<project>)
  const fresh = name.match(/^ks[-_]([a-z0-9]{4})(?:[-_](.+))?$/);
  if (fresh && isSuffix(fresh[1])) return [fresh[2] ?? "", true];
  const tail = name.match(/^(.*?)[-_]([a-z0-9]{4})$/);
  if (tail && isSuffix(tail[2])) {
    const own = tail[1].match(/^keystand(?:[-_](.+))?$/);
    return own ? [own[1] ?? "", true] : [tail[1], false];
  }
  const dated = name.match(/^(?:keystand|keyrack|keygal)[-_](.+)[-_]\d{4}[-_]?\d{2}[-_]?\d{2}$/);
  if (dated) {
    const pre = slug(site, 40) + "-", body = dated[1].replaceAll("_", "-");
    return [body.startsWith(pre) ? body.slice(pre.length) : body, true];
  }
  if (/^(?:keystand|ks)-.+-r[0-9a-z]+$/.test(name)) return null; // an older rotation's name: nothing readable
  return [name, false];
}

/** The new key's name in a rotation of `old`: the readable part of the old key's name on the site and a new suffix, so
 * it never grows. The old key is still on the site when the new one is made: where the recipe finds a row by the name
 * alone, a name that contains the old one (prod -> prod-k7f2) is skipped for a default one. */
export function rotatedLabel(entries: unknown[], old: any, cwd: string, recipe: any): string {
  const alone = nameAlone(recipe), site = String(old.site), name = siteLabel(old);
  const kept = typeof name === "string" && name ? readable(name, site) : null;
  if (kept) {
    const [part, own] = kept;
    const make = own ? () => defaultLabel(part) : () => `${part.slice(0, NAME_MAX - SUFFIX)}-${suffix()}`;
    for (let i = 0; i < 20; i++) {
      const c = make();
      if (c !== name && shapeOk(c) && !looksSecret(c) && !nameClash(entries, site, shaped(c, recipe), alone)) return c;
    }
  }
  return freeLabel(entries, site, alone, () => defaultLabel(cwd));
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

/** A pending row named by its whole id (`pending-1a2b3c4d`): an interrupted mint, or one in progress. Null otherwise. */
export function pendingRow<T extends { id?: unknown; status?: unknown }>(entries: T[], ref: unknown): T | null {
  if (typeof ref !== "string" || !PENDING_ID_RE.test(ref)) return null;
  const row = entries.filter((x) => x && typeof x === "object" && x.id === ref);
  return row.length === 1 && row[0].status === "pending" ? row[0] : null;
}

/** What `revoke` and `match` answer for a pending row, before anything runs: Keystand never stored a key for it, so
 * nothing can be checked, found by the key, revoked or proven gone from here. Never a guess at a site row: the person
 * looks on the keys page for the name decided before the create click, and `forget` drops the row. When a live row of
 * the same site carries that name (the run was finished later), that row is the one to revoke. */
export function pendingAnswer(
  entries: any[],
  p: { id?: unknown; site?: unknown; label?: unknown; createdAt?: unknown },
  verb: "revoke" | "match",
): { error: string; human: { say: string; run: string }; reason: "pending_row"; candidates: any[] } {
  const id = String(p.id), site = String(p.site ?? "?");
  const name = typeof p.label === "string" && p.label ? p.label : null;
  const when = typeof p.createdAt === "string" ? ` (started ${p.createdAt.slice(0, 16).replace("T", " ")})` : "";
  const twin = name
    ? entries.filter((x) =>
      x && typeof x === "object" && x.id !== id && x.site === site && LIVE.includes(x.status) &&
      (x.label === name || x.siteLabel === name)
    )
    : [];
  if (twin.length === 1) {
    return {
      error: `${id} is the pending row of a ${site} get${when}; the key it made is in the ledger as ${twin[0].id}. ` +
        `Nothing was changed.`,
      human: {
        say: `${verb === "revoke" ? "Revoke" : "Match"} the stored key instead`,
        run: `keystand ${verb} ${twin[0].id}${verb === "revoke" ? " --yes" : ""}`,
      },
      reason: "pending_row",
      candidates: [candidate(twin[0])],
    };
  }
  const look = name ? `a key named ${name}` : "a key made at that time";
  return {
    error: `${id} is an interrupted ${site} get${when}: Keystand never stored a key for it, so it can't ${verb} it ` +
      `(there is nothing to check, find or prove gone). Nothing was changed. The site may still hold ${look}: look on ` +
      `${site}'s keys page; if it is there, delete it on the site yourself, then drop this row with ` +
      `keystand forget ${id} --yes. If it is not there, just forget the row.`,
    human: {
      say: `Look on ${site}'s keys page for ${look}; delete it there if present, then forget the row`,
      run: `keystand forget ${id} --yes`,
    },
    reason: "pending_row",
    candidates: [],
  };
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

/** Keystand's Cloudflare token creator (decided 2026-12-20 by the maintainer: "make smaller key names for cloudflare
 * and add the index at the end. Don't waste letters."): new creators are `ks-cf-N`, N the next free index on the site
 * (1, 2, 3 ...), nothing personal in the name (which login a creator belongs to is the ledger's profile/account).
 * Recognised as creators forever (detection only, never re-checked by check()): the 1.0.68 names `keystand-creator`
 * and `keystand-creator-<profile>`, and keystand-/keyrack-/keygal-token-creator. A retired one is `retired-creator`. */
export const CREATOR_LABEL_RE =
  /^(ks-cf-[1-9][0-9]{0,3}|(keystand|keyrack|keygal)-token-creator|keystand-creator(-[a-z0-9]+(?:-[a-z0-9]+)*)?)$/;
export const isCreatorLabel = (label: unknown): boolean => typeof label === "string" && CREATOR_LABEL_RE.test(label);

/** The label of the n-th Cloudflare token creator (`ks-cf-N`). */
export const creatorLabel = (n: number): string => `ks-cf-${n}`;
