// Which row on a site's keys page is our key (keystand-py: mask_fits, visible_random, site_id, match_rows and the
// "gone" rule of the helper's match). Ported ahead of Phase 4 so the TS side never drifts from the rules the
// live OpenAI run produced (2026-12-05): UI-state attributes are never a row id, "gone" needs two proofs, and a
// short mask tail plus our own unique label is strong. Differential test: tests/deno/rows_test.ts. Pure.

const MASK = "(?:[•*·●]+|\\.{3,}|…)";
const MASK_SPLIT = new RegExp(`(${MASK})`);
const MASK_FULL = new RegExp(`^${MASK}$`);
const MASK_G = new RegExp(MASK, "g");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// deno-lint-ignore no-control-regex
const pyStrip = (s: string) => s.replace(/^[\s\u001c-\u001f\u0085]+|[\s\u001c-\u001f\u0085]+$/gu, "");

export type Row = { display?: string | null; text?: string | null; ids?: string[] };
export type How = [string, string]; // [matchedBy, confidence]

/** Does our full key agree with every character the site chose to show? */
export function maskFits(display: string, key: string): boolean {
  const parts = pyStrip(display).split(MASK_SPLIT).filter((p) => p);
  const pat = parts.map((p) => (MASK_FULL.test(p) ? ".+" : esc(p))).join("");
  return new RegExp(`^(?:${pat})$`, "u").test(pyStrip(key));
}

export function visibleRandom(display: string, prefix: string): number {
  return Math.max(0, [...display.replace(MASK_G, "")].length - [...prefix].length);
}

/** Row attributes that describe UI state, styling or analytics, never a key's identity (data-state=closed, ...).
 * Structural attributes (component names, source files, test hooks: Cohere's data-component=ApiKeyName, Sentry's
 * TableRow) are the same on every row, so they never identify a key (Python SITE_ID_NOISE, engine 7 safety fixes). */
const W = "[\\p{L}\\p{N}_-]";
export const SITE_ID_NOISE = new RegExp(
  "^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|" +
    `checked|highlighted|active|open|statsig${W}*|testid|test-id|test|cy|qa|e2e${W}*|component|` +
    `source${W}*|element|sentry${W}*|part|scope|tracking${W}*|analytics${W}*|` +
    `radix${W}*|slot|index|${W}*tooltip${W}*)|aria-${W}+|class|style|role|type|tabindex)=`,
  "iu",
);
const SITE_ID_VALUE = /^[\p{L}\p{N}_:.\-]{6,}$/u;
/** "TableRow", "ApiKeyName", "KeyPreview.tsx": a component or source-file name, never a key's id. */
const STRUCTURAL_ID = /^[A-Z][A-Za-z]+$|\.[tj]sx?$/;

export function structuralId(v: unknown): boolean {
  return !!v && STRUCTURAL_ID.test(String(v));
}

/** The site's own stable id for a row, if one is exposed: never a UI-state attribute or a key-like value. */
export function siteId(row: Row): string | null {
  for (const i of row.ids ?? []) {
    if (i.includes("[KEY-LIKE") || SITE_ID_NOISE.test(i)) continue;
    let v = i.includes("=") ? i.slice(i.indexOf("=") + 1) : i;
    if (i.startsWith("reactKey=") && v.includes(":")) v = v.slice(v.lastIndexOf(":") + 1);
    // digits alone aren't an id (indexes, counts), except a 6+ digit React row key: a database id (Webshare)
    // a list index in a React key ("0_value", "3_row") is a row position, never the site's id for the key
    if (/^\d{1,3}[_:.-]/.test(v)) continue;
    if (SITE_ID_VALUE.test(v) && (!/^\p{Nd}+$/u.test(v) || i.startsWith("reactKey=")) && !structuralId(v)) {
      return v;
    }
  }
  return null;
}

export const squash = (t: unknown) => String(t ?? "").replace(/\s+/g, "");

/** match_rows: for keys we didn't watch being created, which row is ours? */
export function matchRows(
  rows: Row[],
  key: string,
  prefix: string,
  label: string | null = null,
  rowText: string | null = null,
): [Row | null, How] {
  if (rowText) {
    const hit = rows.filter((r) => squash(r.text).includes(squash(rowText)));
    if (hit.length === 1) return [hit[0], ["label+key-suffix", "strong"]];
    if (hit.length > 1) return [null, [`row-text-${hit.length}-rows`, "ambiguous"]];
  }
  const fits = rows.filter((r) => r.display && maskFits(r.display, key));
  if (fits.length === 1) {
    const vis = visibleRandom(fits[0].display!, prefix);
    if (vis >= 6) return [fits[0], ["mask-fits-one-row", "strong"]];
    // a short tail (OpenAI "sk-...WxYz") plus our own label, unique per site and account, in exactly that row
    if (
      vis >= 4 && label && rows.filter((r) => (r.text ?? "").includes(label)).length === 1 &&
      (fits[0].text ?? "").includes(label)
    ) return [fits[0], ["mask+label", "strong"]];
    return [fits[0], ["mask-fits-one-row", "weak"]];
  }
  if (fits.length > 1 && label) {
    const lab = fits.filter((r) => (r.text ?? "").includes(label));
    if (lab.length === 1) return [lab[0], ["mask+label", "weak"]];
  }
  return [null, fits.length ? [`mask-fits-${fits.length}-rows`, "ambiguous"] : ["mask-fits-none", "none"]];
}

/** "Gone" needs two proofs: the stored site id is missing AND no row still shows our masked key (or our name). False
 * also when the page listed no rows at all (a half-drawn table proves nothing), and when no row carries a site id at
 * all: a list that shows no ids cannot show ours missing (Kong Konnect, 2026-12-27: a live key read as gone). A missing
 * id alone never means gone. */
export function provenGone(
  rows: Row[],
  knownId: string,
  display: string | null,
  key: string,
  label: string | null = null,
): boolean {
  if (rows.some((x) => siteId(x) === knownId)) return false;
  if (!rows.length) return false;
  if (!rows.some((x) => siteId(x) !== null)) return false;
  if (display && rows.some((x) => x.display === display)) return false;
  if (label && rows.some((x) => String(x.text ?? "").includes(label))) return false;
  return !rows.some((x) => x.display && maskFits(x.display, key));
}

const NAME_CHAR = /[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]/u;

/** Is `name` in `text` as a whole name, and nowhere as part of a longer one? For deciding that a row IS our key's (a pin,
 * a press), never that our key is gone. Letters and digits of any script, marks, any dash, `_` and invisible format
 * characters (zero-width space, joiners) continue a name, as do `.:/@+~` when a letter or digit follows and a
 * truncating ellipsis. One occurrence inside a longer name refuses the text, whatever the others look like. */
export function nameWhole(text: unknown, name: string): boolean {
  const t = String(text ?? "");
  if (!name) return false;
  let seen = false;
  for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + 1)) {
    const before = [...t.slice(Math.max(0, i - 4), i)];
    const after = t.slice(i + name.length, i + name.length + 4);
    const b = before.at(-1) ?? "";
    if (b && NAME_CHAR.test(b)) return false;
    if (/[.:/@+~]/.test(b) && /[\p{L}\p{N}]/u.test(before.at(-2) ?? "")) return false;
    const a = [...after][0] ?? "";
    if (a && NAME_CHAR.test(a)) return false;
    if (/^(?:[.:/@+~]+[\p{L}\p{N}]|…|\.\.)/u.test(after)) return false;
    seen = true;
  }
  return seen;
}
