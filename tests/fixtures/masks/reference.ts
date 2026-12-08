// Reference implementation for docs/research/key-masks.md (research code, not shipped): parse a masked display, fit
// a value, compute visible bits, grade. The oracle for tests/deno/masks_test.ts and catalog_test.ts, written
// separately from src/core/masks.ts: a line-by-line transcription of the research reference (reference.py until the
// Python build was removed; at that point it gave the same answer as the Python original on every request the two
// test files make). Only Python's regex/rounding semantics are borrowed from src/core/masks.ts (fullmatch, pyRound1).
// Every value it makes is obviously fake.
import { cachedRe, fullmatch, pyRound1 } from "../../../src/core/masks.ts";

// deno-lint-ignore no-explicit-any
type KT = any;
// deno-lint-ignore no-explicit-any
type Dict = Record<string, any>;

const MASK_CH = "*•·●∙◦⋅"; // single-char mask glyphs
const ELL = "…";
// Python's \s for str patterns (str.isspace)
const S_IN = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const S = `[${S_IN}]`;
const ZW = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const MASK_RUN = new RegExp(`${S}*(?:[${MASK_CH}]|${ELL}|\\.{3,})+${S}*`, "g");
const STRIP = new RegExp(`^${S}+|${S}+$`, "g");

export const ALPHA: Record<string, string> = {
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
const FILL: Record<string, string> = {
  hex: "feedface0",
  HEX: "FEEDFACE0",
  hexmixed: "feedface0",
  alpha: "fakefake",
  upper32: "FAKE2FAKE7",
  digits: "0123456789",
  lower36: "fake0",
  base62: "fake0",
  base64url: "fake0",
  base64: "fake0",
};

/** Value spec {prefix?, head, tail, len, fill?, mid?} -> an obviously fake value (never stored literally). */
export function expand(spec: Dict, kt: KT): string {
  const p: string = "prefix" in spec ? spec.prefix : (kt.prefixes?.length ? kt.prefixes[0] : "");
  const head: string = spec.head ?? "", tail: string = spec.tail ?? "", mid: string = spec.mid ?? "";
  const fill: string = spec.fill || FILL[kt.alphabet];
  const n = spec.len - p.length - head.length - tail.length - mid.length;
  if (n < 0) throw new Error(`bad spec ${JSON.stringify(spec)}`);
  let body = fill.repeat(40).slice(0, n);
  if (mid) { // a fixed inner marker at spec.midAt chars after the prefix+head
    const at: number = spec.midAt ?? Math.floor(n / 2);
    body = body.slice(0, at) + mid + body.slice(at);
  }
  return p + head + body + tail;
}

function bitsPerChar(kt: KT, folded: boolean): number {
  const a = ALPHA[kt.alphabet];
  return Math.log2(folded ? new Set([...a].map((c) => c.toLowerCase())).size : a.length);
}

const endsWithAny = (s: string, suffix: string) => s.endsWith(suffix);

/** -> {kind, shape, prefix, head, tail, segments, maskChar, maskLen, bits, ...}. */
export function parse(display: string, kt: KT): Dict {
  const s = display.normalize("NFC").replace(ZW, "").replace(STRIP, "");
  const disp = kt.display ?? {};
  const folded = !!disp.caseFolded;
  if (kt.idRegex && fullmatch(kt.idRegex, s)) return { kind: "mask", shape: "ID_VISIBLE", siteKeyId: s, bits: null };
  if (kt.regex && fullmatch(kt.regex, s)) return { kind: "full-value", shape: "FULL_VALUE" }; // the page leaked the key
  const work = disp.xIsMask ? s.replace(/[xX]{3,}/g, (m) => "*".repeat(m.length)) : s;
  const runs = [...work.matchAll(MASK_RUN)];
  if (!runs.length) {
    const lt = s.match(new RegExp(`^(?:([^\\n]+?)${S}*\\(([^()${S_IN}]{2,8})\\))$`));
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
        bits: pyRound1(t.length * bitsPerChar(kt, folded)),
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
  if (segs.some((x) => new RegExp(S).test(x))) {
    return { kind: "not-a-mask", shape: null, why: "whitespace inside visible text (truncated label?)" };
  }
  const glyphs = runs[0][0].replace(new RegExp(S, "g"), "");
  const maskChar = glyphs.startsWith("...") ? "..." : glyphs[0];
  const maskLen = maskChar !== "..." && maskChar !== ELL ? glyphs.length : null;
  const left = segs[0], right = segs[segs.length - 1];
  const cmp = folded ? (a: string) => a.toLowerCase() : (a: string) => a;
  const prefixes: string[] = kt.prefixes ?? [];
  let prefix = "";
  const byLen = [...prefixes].sort((a, b) => b.length - a.length);
  const hit = byLen.find((p) => cmp(left).startsWith(cmp(p)));
  if (hit !== undefined) prefix = left.slice(0, hit.length);
  // a display that cuts inside the prefix ("sk-…" for sk-proj-): all of it is prefix, 0 bits
  else if (prefixes.some((p) => cmp(p).startsWith(cmp(left))) && left) prefix = left;
  if (prefixes.length && left && !prefix) {
    return { kind: "not-a-mask", shape: null, why: "visible start is not this key type's prefix" };
  }
  const head = left.slice(prefix.length);
  const allowed = new Set([...ALPHA[kt.alphabet], ...(kt.structural ?? "")]);
  if (folded) { for (const c of [...allowed]) allowed.add(c.toLowerCase()).add(c.toUpperCase()); }
  const vis = head + segs.slice(1).join("");
  if ([...vis].some((c) => !allowed.has(c))) {
    return { kind: "not-a-mask", shape: null, why: "visible characters outside the key alphabet" };
  }
  const fixed: string = kt.fixedTail ?? ""; // constant trailing chars carry no bits (e.g. Anthropic 'AA')
  let overlap = 0;
  for (let k = Math.min(fixed.length, right.length); k > 0; k--) {
    if (endsWithAny(right, fixed.slice(-k))) {
      overlap = k;
      break;
    }
  }
  const alpha = ALPHA[kt.alphabet];
  const rnd = (x: string) =>
    [...x].filter((c) =>
      alpha.includes(c) || (folded && (alpha.includes(c.toLowerCase()) || alpha.includes(c.toUpperCase())))
    )
      .length;
  const mids = segs.slice(1, -1).join("");
  const bpc = bitsPerChar(kt, folded);
  const ta = kt.tailAlphabet; // e.g. Cloudflare: the last 8 chars are a hex checksum
  const tailRnd = right.slice(0, right.length - overlap);
  let tailBits: number;
  if (ta) {
    const k = Math.min(ta.chars, tailRnd.length);
    tailBits = rnd(tailRnd.slice(0, tailRnd.length - k)) * bpc + k * Math.log2(ALPHA[ta.alphabet].length);
  } else tailBits = rnd(tailRnd) * bpc;
  const nbits = (rnd(head) + rnd(mids)) * bpc + tailBits;
  let shape: string;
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
    maskLenMeaningful: !!disp.maskCountExact,
    caseFolded: folded,
    bits: pyRound1(nbits),
  };
}

/** Python re.match(src, s).group(1); throws (as Python's None.group would) when it doesn't match. */
function group1(src: string, s: string): string | null {
  const m = s.match(cachedRe(`^(?:${src})`));
  if (!m) throw new Error("no match");
  return m[1] ?? null;
}

const reEscape = (s: string) => s.replace(/[^A-Za-z0-9_]/g, (c) => "\\" + c);

export function fits(value: string, pr: Dict, kt: KT): boolean {
  if (kt.regex && !fullmatch(kt.regex, value)) return false;
  if (pr.kind !== "mask") return false;
  if (pr.shape === "ID_VISIBLE") {
    return kt.idFromValue != null && group1(kt.idFromValue, value) === pr.siteKeyId;
  }
  const f = pr.caseFolded ? (a: string) => a.toLowerCase() : (a: string) => a;
  if ((kt.display ?? {}).of === "id") value = group1(kt.idFromValue, value) as string; // the page masks the id part
  const v = f(value), segs = (pr.segments as string[]).map(f);
  if (pr.shape === "LABEL_PLUS_TAIL") return v.endsWith(segs[segs.length - 1]);
  const gap = pr.maskLenMeaningful && pr.maskLen ? `[\\s\\S]{${pr.maskLen}}` : "[\\s\\S]+";
  return fullmatch(segs.map(reEscape).join(gap), v);
}

/** fit[i][j]: candidate i fits row j. Returns the grade for candidate 0 vs its row. */
export function grade(
  nCand: number,
  mRows: number,
  fit: unknown[][],
  bits: number,
  hardConflict = false,
  softConflict = false,
  exact = false,
): string {
  if (exact) return "EXACT";
  const F = (i: number, j: number) => i < fit.length && j < fit[i].length && !!fit[i][j]; // absent = no fit
  const rows = [...Array(mRows).keys()].filter((j) => F(0, j));
  if (!rows.length) return "NONE";
  if (rows.length > 1) return "AMBIGUOUS";
  const j = rows[0];
  if ([...Array(nCand).keys()].filter((i) => F(i, j)).length > 1) return "AMBIGUOUS";
  if (hardConflict) return "CONFLICT";
  const fp = nCand * mRows * 2 ** -bits;
  if (bits >= 20 && fp <= 1e-4) return softConflict ? "PROBABLE" : "STRONG";
  return "PROBABLE";
}

// ---- the oracle the tests call: vectors, selfTests, grades, parses, fits, identify ----

const FIX = new URL(".", import.meta.url).pathname;
let seed: Map<string, KT> | null = null;
function cat(): Map<string, KT> {
  if (!seed) {
    const types: KT[] = JSON.parse(Deno.readTextFileSync(`${FIX}patterns.seed.json`)).keyTypes;
    seed = new Map(types.map((k) => [k.id, k]));
  }
  return seed;
}

function ktWith(id: string, override?: Dict | null): KT {
  const kt = { ...cat().get(id) };
  if (override) kt.display = { ...(kt.display ?? {}), ...override };
  return kt;
}

/** §7.3 as written: certainty and candidate ids for a value (and an optional env var name). */
function identify(value: string, envVar?: string): Dict | null {
  const all = [...cat().values()];
  const P = all.filter((k) => k.prefixes?.length && fullmatch(k.regex, value));
  if (P.length === 1) return { certainty: "certain", ids: [P[0].id] };
  if (P.length > 1) return { certainty: "ambiguous", ids: P.map((k) => k.id).sort() };
  let Q = all.filter((k) => !k.prefixes?.length && fullmatch(k.regex, value));
  if (envVar) Q = Q.filter((k) => (k.envVars ?? []).includes(envVar));
  if (Q.length === 1 && envVar) return { certainty: "by-env-var", ids: [Q[0].id] };
  return Q.length ? { certainty: "unknown", ids: Q.map((k) => k.id).sort() } : null;
}

/** Request keys (all optional): vectors, selfTests, grades, parses, fits, identify (see masks_test.ts). */
export function oracle(req: Dict): Dict {
  const out: Dict = {};
  if (req.vectors) {
    const vec = JSON.parse(Deno.readTextFileSync(`${FIX}vectors.json`));
    out.vectors = vec.vectors.map((t: Dict) => {
      const kt = ktWith(t.keyType, t.displayOverride);
      const disp = "display" in t ? t.display : expand(t.displaySpec, kt);
      const pr = parse(disp, kt);
      const fv = (t.fits ?? []).map((s: Dict) => expand(s, kt));
      const mv = (t.misfits ?? []).map((s: Dict) => expand(s, cat().get(s.keyType ?? t.keyType)));
      return {
        id: t.id,
        display: disp,
        parse: pr,
        fitValues: fv,
        misfitValues: mv,
        fits: fv.map((v: string) => fits(v, pr, kt)),
        misfits: mv.map((v: string) => fits(v, pr, kt)),
      };
    });
  }
  if (req.selfTests) {
    out.selfTests = Object.fromEntries(
      [...cat()].map(([id, k]) => [id, (k.selfTest?.matches ?? []).map((s: Dict) => expand(s, k))]),
    );
  }
  if ("grades" in req) {
    out.grades = req.grades.map((g: Dict) =>
      grade(g.n, g.m, g.fit, g.bits, g.hardConflict ?? false, g.softConflict ?? false, g.exact ?? false)
    );
  }
  if ("parses" in req) out.parses = req.parses.map((p: Dict) => parse(p.display, ktWith(p.keyType, p.override)));
  if ("fits" in req) {
    out.fits = req.fits.map((f: Dict) => {
      const kt = ktWith(f.keyType, f.override);
      try {
        return !!fits(f.value, parse(f.display, kt), kt);
      } catch {
        return null;
      }
    });
  }
  if ("identify" in req) out.identify = req.identify.map((i: Dict) => identify(i.value, i.envVar));
  return out;
}
