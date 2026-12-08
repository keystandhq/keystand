// Masked key displays and matching local values to site rows (docs/research/key-masks.md §2, §3, §4.2, §5).
// A port of tests/fixtures/masks/reference.ts: parseDisplay = parse, fits = fits, gradeMatrix = grade; the
// verdicts must stay identical (tests/deno/masks_test.ts runs the Python as an oracle). `grade` builds the §3.3
// bipartite fit graph from candidates and rows and emits §4.2 match records.
//
// Values are held in memory only for the comparison: nothing here returns, stores or logs a value or any
// part of one. Displays (what a site already shows) and parsed masks are not values. Pure: no I/O.

/** The key type fields the matcher reads (a catalog entry, §7.1). */
export interface MaskKeyType {
  id: string;
  regex?: string;
  prefixes?: string[];
  alphabet: string;
  structural?: string;
  fixedTail?: string;
  tailAlphabet?: { chars: number; alphabet: string } | null;
  idRegex?: string | null;
  idFromValue?: string | null;
  display?: DisplayHints | null;
}

export interface DisplayHints {
  shape?: string;
  caseFolded?: boolean;
  maskCountExact?: boolean;
  xIsMask?: boolean;
  of?: "value" | "id";
  [k: string]: unknown;
}

export type Shape =
  | "PREFIX_ONLY"
  | "PREFIX_HEAD"
  | "HEAD"
  | "TAIL"
  | "PREFIX_TAIL"
  | "HEAD_TAIL"
  | "MULTI"
  | "LABEL_PLUS_TAIL"
  | "ID_VISIBLE"
  | "HASH_ID"
  | "NAME_ONLY"
  | "NONE"
  | "FULL_VALUE";

/** A parsed display. Keys present exactly as reference.ts's dicts (absent there = absent here). */
export interface ParsedMask {
  kind: "mask" | "full-value" | "not-a-mask";
  shape: Shape | null;
  why?: string;
  siteKeyId?: string;
  label?: string;
  prefix?: string;
  head?: string;
  tail?: string;
  segments?: string[];
  maskChar?: string | null;
  maskLen?: number | null;
  maskLenMeaningful?: boolean;
  caseFolded?: boolean;
  bits?: number | null;
}

export const ALPHABETS: Record<string, string> = {
  hex: "0123456789abcdef",
  HEX: "0123456789ABCDEF",
  hexmixed: "0123456789abcdefABCDEF",
  base62: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  base64url: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_",
  base64: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz+/",
  alpha: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  lower36: "0123456789abcdefghijklmnopqrstuvwxyz",
  upper32: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
  digits: "0123456789",
};

// Python's \s for str patterns (str.isspace), spelled out: JS's \s differs (\x1c-\x1f, \x85 vs U+FEFF).
const PY_S_INNER = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_S = `[${PY_S_INNER}]`;
const PY_S_RE = new RegExp(PY_S);
const PY_S_RE_G = new RegExp(PY_S, "g");
const MASK_CH = "*•·●∙◦⋅";
const ELL = "…";
const ZW_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const MASK_RUN_SRC = `${PY_S}*(?:[${escapeClass(MASK_CH)}]|${ELL}|\\.{3,})+${PY_S}*`;
const LABEL_TAIL_RE = new RegExp(`^(?:([^\\n]+?)${PY_S}*\\(([^()${PY_S_INNER}]{2,8})\\))$`);
const STRIP_RE = new RegExp(`^${PY_S}+|${PY_S}+$`, "g");

function escapeClass(s: string): string {
  return s.replace(/[\\\]\[^-]/g, "\\$&");
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&"); // valid in "u" mode too (no \- there)
}

const reCache = new Map<string, RegExp>();
export function cachedRe(src: string, flags = ""): RegExp {
  const k = flags + "\u0000" + src;
  let r = reCache.get(k);
  if (!r) {
    r = new RegExp(src, flags);
    reCache.set(k, r);
  }
  return r;
}

/** Python re.fullmatch(src, s). */
export function fullmatch(src: string, s: string, flags = ""): boolean {
  return cachedRe(`^(?:${src})$`, flags).test(s);
}

/** Python re.match(src, s).group(1), or null when it doesn't match at the start. */
export function matchGroup1(src: string, s: string): string | null {
  const m = s.match(cachedRe(`^(?:${src})`));
  return m && m[1] !== undefined ? m[1] : null;
}

/** Python round(x, 1): correctly rounded, ties to even (ties only happen at odd multiples of 1/4). */
export function pyRound1(x: number): number {
  if (Number.isInteger(x * 4) && !Number.isInteger(x * 2)) {
    const lo = Math.floor(x * 10);
    return (lo % 2 === 0 ? lo : lo + 1) / 10;
  }
  return Number(x.toFixed(1));
}

const lowerPy = (s: string) => s.toLowerCase();
const cps = (s: string) => Array.from(s);

export function bitsPerChar(kt: MaskKeyType, folded: boolean): number {
  const a = ALPHABETS[kt.alphabet];
  if (!a) throw new Error(`unknown alphabet ${kt.alphabet}`);
  return Math.log2(folded ? new Set(cps(a).map(lowerPy)).size : cps(a).length);
}

/** §5: a display string and its key type → parsed mask, `full-value` (a hazard) or `not-a-mask`. */
export function parseDisplay(display: string, kt: MaskKeyType): ParsedMask {
  const s = display.normalize("NFC").replace(ZW_RE, "").replace(STRIP_RE, "");
  const disp = kt.display ?? {};
  const folded = Boolean(disp.caseFolded);
  if (kt.idRegex && fullmatch(kt.idRegex, s)) return { kind: "mask", shape: "ID_VISIBLE", siteKeyId: s, bits: null };
  if (kt.regex && fullmatch(kt.regex, s)) return { kind: "full-value", shape: "FULL_VALUE" };
  const work = disp.xIsMask ? s.replace(/[xX]{3,}/g, (m) => "*".repeat(m.length)) : s;
  const runs = [...work.matchAll(cachedRe(MASK_RUN_SRC, "g"))];
  if (!runs.length) {
    const lt = s.match(LABEL_TAIL_RE);
    if (lt && disp.shape === "LABEL_PLUS_TAIL") {
      const t = lt[2];
      return {
        kind: "mask",
        shape: "LABEL_PLUS_TAIL",
        label: lt[1],
        prefix: "",
        head: "",
        tail: t,
        segments: ["", t],
        maskChar: null,
        maskLen: null,
        bits: pyRound1(cps(t).length * bitsPerChar(kt, folded)),
      };
    }
    return { kind: "not-a-mask", shape: "NAME_ONLY" };
  }
  const segs: string[] = [];
  let last = 0;
  for (const m of runs) {
    segs.push(work.slice(last, m.index));
    last = m.index! + m[0].length;
  }
  segs.push(work.slice(last));
  if (segs.some((x) => PY_S_RE.test(x))) {
    return { kind: "not-a-mask", shape: null, why: "whitespace inside visible text (truncated label?)" };
  }
  const glyphs = runs[0][0].replace(PY_S_RE_G, "");
  const maskChar = glyphs.startsWith("...") ? "..." : cps(glyphs)[0];
  const maskLen = maskChar !== "..." && maskChar !== ELL ? cps(glyphs).length : null;
  const left = segs[0], right = segs[segs.length - 1];
  const cmp = folded ? lowerPy : (a: string) => a;
  const prefixes = kt.prefixes ?? [];
  let prefix = "";
  let found = false;
  for (const p of [...prefixes].sort((a, b) => cps(b).length - cps(a).length)) { // Python sorted(): stable
    if (cmp(left).startsWith(cmp(p))) {
      prefix = left.slice(0, p.length);
      found = true;
      break;
    }
  }
  // a display that cuts inside the prefix ("sk-…" for sk-proj-): all of it is prefix, 0 bits
  if (!found && left && prefixes.some((p) => cmp(p).startsWith(cmp(left)))) prefix = left;
  if (prefixes.length && left && !prefix) {
    return { kind: "not-a-mask", shape: null, why: "visible start is not this key type's prefix" };
  }
  const head = left.slice(prefix.length);
  const alpha = ALPHABETS[kt.alphabet];
  const allowed = new Set([...cps(alpha), ...cps(kt.structural ?? "")]);
  if (folded) { for (const c of [...allowed]) allowed.add(c.toLowerCase()).add(c.toUpperCase()); }
  const vis = head + segs.slice(1).join("");
  if (cps(vis).some((c) => !allowed.has(c))) {
    return { kind: "not-a-mask", shape: null, why: "visible characters outside the key alphabet" };
  }
  const fixed = kt.fixedTail ?? "";
  let overlap = 0;
  for (let k = Math.min(fixed.length, right.length); k > 0; k--) {
    if (right.endsWith(fixed.slice(-k))) {
      overlap = k;
      break;
    }
  }
  const inAlpha = (c: string) =>
    alpha.includes(c) || (folded && (alpha.includes(c.toLowerCase()) || alpha.includes(c.toUpperCase())));
  const rnd = (x: string) => cps(x).filter(inAlpha).length;
  const mids = segs.slice(1, -1).join("");
  const bpc = bitsPerChar(kt, folded);
  const ta = kt.tailAlphabet;
  const tailRnd = right.slice(0, right.length - overlap);
  let tailBits: number;
  if (ta) {
    const k = Math.min(ta.chars, tailRnd.length);
    tailBits = rnd(tailRnd.slice(0, tailRnd.length - k)) * bpc + k * Math.log2(cps(ALPHABETS[ta.alphabet]).length);
  } else {
    tailBits = rnd(tailRnd) * bpc;
  }
  const nbits = (rnd(head) + rnd(mids)) * bpc + tailBits;
  let shape: Shape;
  if (segs.length > 2) shape = "MULTI";
  else if (!head && !right) shape = "PREFIX_ONLY";
  else if (head && right) shape = "HEAD_TAIL";
  else if (head) shape = prefix ? "PREFIX_HEAD" : "HEAD";
  else shape = prefix ? "PREFIX_TAIL" : "TAIL";
  return {
    kind: "mask",
    shape,
    prefix,
    head,
    tail: right,
    segments: segs,
    maskChar,
    maskLen,
    maskLenMeaningful: Boolean(disp.maskCountExact),
    caseFolded: folded,
    bits: pyRound1(nbits),
  };
}

/** §5 Fit: does local value `value` (of type kt) fit parsed display `pr`? The value never leaves this call. */
export function fits(value: string, pr: ParsedMask, kt: MaskKeyType): boolean {
  if (kt.regex && !fullmatch(kt.regex, value)) return false;
  if (pr.kind !== "mask") return false;
  if (pr.shape === "ID_VISIBLE") {
    if (!kt.idFromValue) return false;
    const id = matchGroup1(kt.idFromValue, value);
    return id !== null && id === pr.siteKeyId;
  }
  const f = pr.caseFolded ? lowerPy : (a: string) => a;
  let v = value;
  if (kt.display?.of === "id") {
    const id = kt.idFromValue ? matchGroup1(kt.idFromValue, value) : null;
    if (id === null) return false;
    v = id;
  }
  v = f(v);
  const segs = (pr.segments ?? []).map(f);
  if (pr.shape === "LABEL_PLUS_TAIL") return v.endsWith(segs[segs.length - 1]);
  const gap = pr.maskLenMeaningful && pr.maskLen ? `.{${pr.maskLen}}` : ".+";
  return cachedRe(`^(?:${segs.map(escapeRegExp).join(gap)})$`, "su").test(v);
}

/** The id part of a value for a type with a value-derived id (AWS, Twilio SK, z.ai, Mailgun, SendGrid). */
export function derivedId(value: string, kt: MaskKeyType): string | null {
  if (!kt.idFromValue || (kt.regex && !fullmatch(kt.regex, value))) return null;
  return matchGroup1(kt.idFromValue, value);
}

/** Bits of a value-derived id: its random characters (the type's literal prefix carries none). */
export function idBits(id: string, kt: MaskKeyType): number {
  const p = (kt.prefixes ?? []).find((x) => id.startsWith(x)) ?? "";
  const alpha = ALPHABETS[kt.alphabet];
  return pyRound1(cps(id.slice(p.length)).filter((c) => alpha.includes(c)).length * bitsPerChar(kt, false));
}

export type Grade = "EXACT" | "STRONG" | "PROBABLE" | "AMBIGUOUS" | "NONE" | "CONFLICT";

/**
 * §3.4 for candidate 0 against its row, over fit matrix fit[i][j] (candidate i fits row j; absent = no fit).
 * Exactly reference.ts's grade(): first rule that applies wins.
 */
export function gradeMatrix(
  n: number,
  m: number,
  fit: ArrayLike<ArrayLike<number | boolean>>,
  bits: number,
  opts: { hardConflict?: boolean; softConflict?: boolean; exact?: boolean } = {},
): Grade {
  if (opts.exact) return "EXACT";
  const F = (i: number, j: number) => i < fit.length && j < fit[i].length && Boolean(fit[i][j]);
  const rows: number[] = [];
  for (let j = 0; j < m; j++) if (F(0, j)) rows.push(j);
  if (!rows.length) return "NONE";
  if (rows.length > 1) return "AMBIGUOUS";
  const j = rows[0];
  let c = 0;
  for (let i = 0; i < n; i++) if (F(i, j)) c++;
  if (c > 1) return "AMBIGUOUS";
  if (opts.hardConflict) return "CONFLICT";
  const fp = n * m * 2 ** -bits;
  if (bits >= 20 && fp <= 1e-4) return opts.softConflict ? "PROBABLE" : "STRONG";
  return "PROBABLE";
}

// ---- grade(): candidates × rows → §4.2 match records ----

export type SightingSource = "git" | "history" | "store" | "mtime";

/** A local copy found by `where`. `value` stays in memory; `place` is a pointer (never a path, never the value). */
export interface Candidate {
  value: string;
  keyType: string;
  place: Record<string, unknown>;
  fp?: string | null;
  label?: string | null;
  firstSeen?: { at: string; source: SightingSource } | null;
}

/** A discovered site row (§4.1 fields the matcher reads), all in one (site, account, scope). */
export interface SiteRow {
  entry: string;
  keyType: string | null;
  display?: string | null;
  siteLabel?: string | null;
  created?: string | null;
  siteKeyId?: string | null;
  siteKeyIdKind?: "site-internal" | "value-derived" | null;
  fingerprint?: string | null;
  status?: string | null;
}

export interface Evidence {
  type: "fingerprint" | "site-id" | "mask-fit" | "uniqueness" | "time" | "label" | "status";
  [k: string]: unknown;
}

export interface MatchRecord {
  entry: string | null;
  candidate: { keyType: string; fp: string | null; places: Record<string, unknown>[] };
  grade: Grade;
  evidence: Evidence[];
  alternatives: string[];
  computedAt: string;
  matcher: 1;
}

export interface GradeOptions {
  /** The row list may be partial (rowsSeen < rowsTotal, or unknown): STRONG is capped at PROBABLE (§6). */
  partial?: boolean;
  /** ISO time for computedAt (tests pass a fixed one). */
  now?: string;
}

const HOUR = 3600_000;
const TIME_TOLERANCE = 48 * HOUR;
const HARD: SightingSource[] = ["git", "history", "store"];
const DEAD = new Set(["revoked", "expired", "disabled", "gone"]);

function normLabel(s: string): string {
  return s.trim().toLowerCase().replace(/[-_\s]+/g, "-");
}

interface Distinct {
  value: string;
  fp: string | null;
  places: Record<string, unknown>[];
  labels: Set<string>;
  hard: { at: number; source: SightingSource } | null;
  soft: { at: number; source: SightingSource } | null;
}

interface Pair {
  fit: boolean;
  exact: "fingerprint" | "site-id" | null;
  idDiffers: boolean;
  bits: number;
}

function pairOf(c: Distinct, r: SiteRow, pr: ParsedMask | null, kt: MaskKeyType | undefined): Pair {
  let exact: Pair["exact"] = null;
  if (c.fp && r.fingerprint && c.fp === r.fingerprint) exact = "fingerprint";
  const did = kt ? derivedId(c.value, kt) : null;
  const rowId = r.siteKeyIdKind === "value-derived" && r.siteKeyId ? r.siteKeyId : null;
  const visId = pr?.shape === "ID_VISIBLE" ? pr.siteKeyId ?? null : null;
  let idDiffers = false;
  if (did !== null && kt) {
    for (const id of [rowId, visId]) {
      if (id === null) continue;
      if (id !== did) idDiffers = true;
      else if (!exact && idBits(did, kt) >= 64) exact = "site-id";
    }
  }
  const maskFit = Boolean(kt && pr && pr.kind === "mask" && fits(c.value, pr, kt));
  const bits = pr?.bits ?? (exact === "site-id" && did !== null && kt ? idBits(did, kt) : 0);
  return { fit: Boolean(exact) || maskFit, exact, idDiffers, bits };
}

/**
 * Grade every local candidate against the rows of one (site, account, scope). Candidates are deduped by value
 * (copies of one key are one candidate with several places); the matcher works per key type, so N and M are the
 * distinct candidates and rows of that type. Returns one record per fitting (candidate, row) pair, or one NONE
 * record (entry null) for a candidate that fits nothing. Records never contain a value.
 */
export function grade(
  candidates: Candidate[],
  rows: SiteRow[],
  keyTypes: (id: string) => MaskKeyType | undefined,
  opts: GradeOptions = {},
): MatchRecord[] {
  const computedAt = opts.now ?? new Date().toISOString();
  const byType = new Map<string, Distinct[]>();
  const seen = new Map<string, Distinct>();
  for (const c of candidates) {
    if (JSON.stringify(c.place).includes(c.value) || (c.label && c.label.includes(c.value))) {
      throw new Error("candidate place/label contains the value itself");
    }
    const k = c.keyType + "\u0000" + c.value;
    let d = seen.get(k);
    if (!d) {
      d = { value: c.value, fp: c.fp ?? null, places: [], labels: new Set(), hard: null, soft: null };
      seen.set(k, d);
      if (!byType.has(c.keyType)) byType.set(c.keyType, []);
      byType.get(c.keyType)!.push(d);
    }
    d.places.push(c.place);
    if (c.label) d.labels.add(c.label);
    if (!d.fp && c.fp) d.fp = c.fp;
    if (c.firstSeen) {
      const at = Date.parse(c.firstSeen.at);
      if (!Number.isNaN(at)) {
        const slot = HARD.includes(c.firstSeen.source) ? "hard" : "soft";
        if (!d[slot] || at < d[slot]!.at) d[slot] = { at, source: c.firstSeen.source };
      }
    }
  }
  const out: MatchRecord[] = [];
  for (const [typeId, cands] of byType) {
    const kt = keyTypes(typeId);
    const trows = rows.filter((r) => r.keyType === typeId);
    const n = cands.length, m = trows.length;
    const parsed = trows.map((r) => (kt && r.display ? parseDisplay(r.display, kt) : null));
    const P = cands.map((c) => trows.map((r, j) => pairOf(c, r, parsed[j], kt)));
    const fitM = P.map((row) => row.map((p) => p.fit));
    cands.forEach((c, i) => {
      const base = { keyType: typeId, fp: c.fp, places: c.places };
      const fitRows = trows.map((_, j) => j).filter((j) => fitM[i][j]);
      if (!fitRows.length) {
        const ev: Evidence[] = [{ type: "uniqueness", n, m, fits: 0 }];
        out.push({
          entry: null,
          candidate: base,
          grade: "NONE",
          evidence: ev,
          alternatives: [],
          computedAt,
          matcher: 1,
        });
        return;
      }
      const perm = [fitM[i], ...fitM.filter((_, k) => k !== i)]; // this candidate first, as gradeMatrix wants
      for (const j of fitRows) {
        const r = trows[j], pr = parsed[j], p = P[i][j];
        const ev: Evidence[] = [];
        if (p.exact === "fingerprint") ev.push({ type: "fingerprint", result: "equal" });
        if (p.exact === "site-id") ev.push({ type: "site-id", result: "equal", bits: p.bits });
        if (p.idDiffers) ev.push({ type: "site-id", result: "differs" });
        if (pr && pr.kind === "mask" && pr.shape !== "ID_VISIBLE") {
          ev.push({ type: "mask-fit", bits: pr.bits ?? 0, shape: pr.shape });
        }
        const rivals = fitM.filter((row) => row[j]).length - 1;
        ev.push({ type: "uniqueness", n, m, fits: fitRows.length, rivals, eFalse: n * m * 2 ** -p.bits });
        // time (§3.1; §3.4 rules 4 and 6): only the earliest sighting counts; a hard one beats mtime
        const created = r.created ? Date.parse(r.created) : NaN;
        const sight = c.hard ?? c.soft;
        let hardTime = false, softTime = false;
        if (!sight || Number.isNaN(created)) ev.push({ type: "time", result: "absent" });
        else {
          const early = sight.at < created - TIME_TOLERANCE;
          hardTime = early && c.hard !== null;
          softTime = early && c.hard === null;
          ev.push({
            type: "time",
            result: hardTime ? "conflict" : softTime ? "soft-conflict" : "consistent",
            localFirstSeen: sight.source,
            deltaDays: Math.round((sight.at - created) / (24 * HOUR)),
          });
        }
        let softLabel = false;
        if (!c.labels.size || !r.siteLabel) ev.push({ type: "label", result: "absent" });
        else {
          const eq = [...c.labels].some((l) => normLabel(l) === normLabel(r.siteLabel!));
          softLabel = !eq;
          ev.push({ type: "label", result: eq ? "equal" : "differs" });
        }
        if (r.status && DEAD.has(r.status)) ev.push({ type: "status", status: r.status, note: "fits a dead key" });
        let g = gradeMatrix(n, m, perm, p.bits, {
          exact: p.exact !== null && !p.idDiffers,
          hardConflict: hardTime || p.idDiffers,
          softConflict: softTime || softLabel,
        });
        if (g === "STRONG" && opts.partial) g = "PROBABLE";
        const alternatives = fitRows.filter((k) => k !== j).map((k) => trows[k].entry);
        out.push({ entry: r.entry, candidate: base, grade: g, evidence: ev, alternatives, computedAt, matcher: 1 });
      }
    });
  }
  return out;
}
