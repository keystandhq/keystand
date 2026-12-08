// The key pattern catalog (docs/research/key-masks.md §7; docs/keystand-v2-plan.md §8.2, Phase 4): one file per
// provider in patterns/<site>.json, compiled into an in-memory prefix index (an Aho-Corasick automaton over every
// literal prefix) that prefilters, then the full regex confirms. identify() names one value (§7.3); scanText()
// finds key-shaped substrings of a file's text in one pass for the `where` scanner; lintCatalog() enforces §7.1.
//
// Never returns or logs a value: results carry type ids, positions, lengths and the type's public prefix only.
// The one exception is expandFakeSpec(), which turns a selfTest spec into an obviously fake value for lint/tests.
// Only reads files through ./fs.ts.
import * as fs from "./fs.ts";
import { ALPHABETS, fullmatch, type MaskKeyType } from "./masks.ts";
import { KEY_RE, SITE_RE } from "./patterns.ts";

export interface ValueSpec {
  prefix?: string;
  head?: string;
  tail?: string;
  mid?: string;
  midAt?: number;
  len: number;
  fill?: string;
}

export interface KeyType extends MaskKeyType {
  id: string;
  site: string;
  displayName: string;
  secret: boolean;
  regex: string;
  prefixes: string[];
  length?: { min: number; max: number };
  envVars: string[];
  needsContext?: string;
  brief?: string | null;
  recipe?: string | null;
  confidence?: string;
  prefixCollisions?: string[];
  selfTest?: { matches: ValueSpec[] };
  [k: string]: unknown;
}

export interface PatternFile {
  format: 1;
  site: string;
  about?: string;
  attribution?: Record<string, string>;
  keyTypes: KeyType[];
}

// ---- fake values (selfTest specs; same expansion as tests/fixtures/masks/reference.ts) ----

export const FAKE_FILL: Record<string, string> = {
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
export const FAKE_MARK = /fake|feedface/i;

/** A selfTest spec → an obviously fake value (prefix + head + fill… + tail). Fixtures and lint only. */
export function expandFakeSpec(spec: ValueSpec, kt: { prefixes?: string[]; alphabet: string }): string {
  const p = spec.prefix ?? (kt.prefixes?.length ? kt.prefixes[0] : "");
  const head = spec.head ?? "", tail = spec.tail ?? "", mid = spec.mid ?? "";
  const fill = spec.fill || FAKE_FILL[kt.alphabet];
  const n = spec.len - p.length - head.length - tail.length - mid.length;
  if (n < 0 || !fill) throw new Error(`bad value spec (len ${spec.len})`);
  let body = fill.repeat(40).slice(0, n);
  if (mid) {
    const at = spec.midAt ?? Math.floor(n / 2);
    body = body.slice(0, at) + mid + body.slice(at);
  }
  return p + head + body + tail;
}

// ---- Aho-Corasick over literal prefixes ----

class Automaton {
  private next: Map<string, number>[] = [new Map()];
  private fail: number[] = [0];
  private out: number[][] = [[]];
  constructor(readonly words: string[]) {
    words.forEach((w, wi) => {
      let s = 0;
      for (let k = 0; k < w.length; k++) {
        const ch = w[k];
        let t = this.next[s].get(ch);
        if (t === undefined) {
          t = this.next.length;
          this.next.push(new Map());
          this.fail.push(0);
          this.out.push([]);
          this.next[s].set(ch, t);
        }
        s = t;
      }
      this.out[s].push(wi);
    });
    const queue: number[] = [];
    for (const t of this.next[0].values()) queue.push(t);
    for (let qi = 0; qi < queue.length; qi++) {
      const s = queue[qi];
      for (const [ch, t] of this.next[s]) {
        queue.push(t);
        let f = this.fail[s];
        while (f && !this.next[f].has(ch)) f = this.fail[f];
        const g = this.next[f].get(ch);
        this.fail[t] = g !== undefined && g !== t ? g : 0;
        this.out[t] = this.out[t].concat(this.out[this.fail[t]]);
      }
    }
  }

  /** Every (start offset in UTF-16 units, word index) where a word occurs. */
  *search(text: string): Generator<[number, number]> {
    let s = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      while (s && !this.next[s].has(ch)) s = this.fail[s];
      s = this.next[s].get(ch) ?? 0;
      for (const wi of this.out[s]) yield [i + 1 - this.words[wi].length, wi];
    }
  }

  /** Words that are prefixes of `text` (a walk from the root, no failure links). */
  prefixesOf(text: string): number[] {
    const hits: number[] = [];
    let s = 0;
    for (let k = 0; k < text.length; k++) {
      const t = this.next[s].get(text[k]);
      if (t === undefined) break;
      s = t;
      for (const wi of this.out[s]) {
        if (this.words[wi].length <= text.length && text.startsWith(this.words[wi])) hits.push(wi);
      }
    }
    return hits;
  }
}

// ---- compiled catalog ----

/** Characters that continue a key-shaped token: a match must not start or end inside a run of them. */
export const TOKEN_CHARS = "A-Za-z0-9_\\-+/";
const TOKEN_RE = new RegExp(`[${TOKEN_CHARS}]`);

export type Certainty = "certain" | "ambiguous" | "by-env-var" | "unknown";

export interface IdentifiedType {
  id: string;
  site: string;
  displayName: string;
  secret: boolean;
  envVars: string[];
  brief: string | null;
  recipe: string | null;
  confidence: string | null;
  needsContext: boolean;
  /** The type's public literal prefix the value starts with ("" for prefixless types). */
  prefix: string;
}

export interface Identification {
  certainty: Certainty;
  length: number;
  candidates: IdentifiedType[];
}

export interface IdentifyHint {
  envVar?: string;
  fileName?: string;
  storeItemName?: string;
}

export interface ScanHit {
  start: number;
  end: number;
  length: number;
  typeId: string;
  site: string;
  secret: boolean;
  prefixed: boolean;
}

export interface ScanOptions {
  /** Also report prefixless types (needsContext; noisy: any 32/40-char token). Default false. */
  includePrefixless?: boolean;
  /** false = try every regex at every token boundary (the brute force the prefilter must equal). */
  prefilter?: boolean;
}

interface Compiled {
  kt: KeyType;
  index: number;
  sticky: RegExp;
}

export class Catalog {
  readonly types: KeyType[];
  readonly byId: Map<string, KeyType>;
  private compiled: Compiled[];
  private ac: Automaton;
  private byPrefix: number[][]; // automaton word index → compiled indices
  private prefixless: number[];

  constructor(entries: KeyType[]) {
    this.types = entries;
    this.byId = new Map(entries.map((k) => [k.id, k]));
    if (this.byId.size !== entries.length) throw new Error("catalog: duplicate key type ids");
    this.compiled = entries.map((kt, index) => ({
      kt,
      index,
      // fullmatch of the token at a position: anchored there (sticky), not followed by more token chars
      sticky: new RegExp(`(?:${kt.regex})(?![${TOKEN_CHARS}])`, "y"),
    }));
    const words: string[] = [];
    const wordIdx = new Map<string, number>();
    this.byPrefix = [];
    this.prefixless = [];
    for (const c of this.compiled) {
      if (!c.kt.prefixes.length) this.prefixless.push(c.index);
      for (const p of c.kt.prefixes) {
        let wi = wordIdx.get(p);
        if (wi === undefined) {
          wi = words.length;
          words.push(p);
          wordIdx.set(p, wi);
          this.byPrefix.push([]);
        }
        this.byPrefix[wi].push(c.index);
      }
    }
    this.ac = new Automaton(words);
  }

  get(id: string): KeyType | undefined {
    return this.byId.get(id);
  }

  private describe(kt: KeyType, value: string): IdentifiedType {
    return {
      id: kt.id,
      site: kt.site,
      displayName: kt.displayName,
      secret: kt.secret,
      envVars: [...kt.envVars],
      brief: kt.brief ?? null,
      recipe: kt.recipe ?? null,
      confidence: kt.confidence ?? null,
      needsContext: Boolean(kt.needsContext),
      prefix: [...kt.prefixes].sort((a, b) => b.length - a.length).find((p) => value.startsWith(p)) ?? "",
    };
  }

  /**
   * §7.3: prefixed types first (the automaton names the types whose prefix the value starts with, the full regex
   * confirms); prefixless types only as candidates, narrowed by an env var hint. Ambiguous candidates are ranked
   * longest matching prefix first, then catalog order. Null when nothing matches.
   */
  identify(value: string, hint: IdentifyHint = {}): Identification | null {
    const pset = new Set<number>();
    for (const wi of this.ac.prefixesOf(value)) for (const ci of this.byPrefix[wi]) pset.add(ci);
    const P = [...pset].sort((a, b) => a - b).map((ci) => this.compiled[ci].kt).filter((kt) =>
      fullmatch(kt.regex, value)
    );
    const length = value.length;
    if (P.length) {
      const cands = P.map((kt) => this.describe(kt, value));
      cands.sort((a, b) => b.prefix.length - a.prefix.length);
      return { certainty: P.length === 1 ? "certain" : "ambiguous", length, candidates: cands };
    }
    let Q = this.prefixless.map((ci) => this.compiled[ci].kt).filter((kt) => fullmatch(kt.regex, value));
    if (hint.envVar) Q = Q.filter((kt) => kt.envVars.includes(hint.envVar!));
    if (Q.length === 1 && hint.envVar) {
      return { certainty: "by-env-var", length, candidates: [this.describe(Q[0], value)] };
    }
    return Q.length ? { certainty: "unknown", length, candidates: Q.map((kt) => this.describe(kt, value)) } : null;
  }

  private tryAt(text: string, start: number, ci: number, out: ScanHit[]): void {
    const c = this.compiled[ci];
    c.sticky.lastIndex = start;
    const m = c.sticky.test(text);
    if (!m) return;
    const end = c.sticky.lastIndex;
    if (end <= start) return;
    out.push({
      start,
      end,
      length: end - start,
      typeId: c.kt.id,
      site: c.kt.site,
      secret: c.kt.secret,
      prefixed: c.kt.prefixes.length > 0,
    });
  }

  /**
   * Key-shaped substrings of `text`: spans that fullmatch a type's regex, start at a token boundary (the char
   * before is not one of TOKEN_CHARS) and end at one. One pass of the automaton finds prefixed candidates; the
   * regex confirms. Then: prefixless hits on a span a prefixed type also matches are dropped (§7.3: the prefixed
   * match decides), and hits strictly inside a longer hit are dropped. Sorted by start, longest first, type id.
   */
  scanText(text: string, opts: ScanOptions = {}): ScanHit[] {
    const raw: ScanHit[] = [];
    const boundary = (s: number) => s === 0 || !TOKEN_RE.test(text[s - 1]);
    const tried = new Set<string>();
    if (opts.prefilter === false) {
      for (let s = 0; s < text.length; s++) {
        if (!boundary(s)) continue;
        for (const c of this.compiled) {
          if (c.kt.prefixes.length || opts.includePrefixless) this.tryAt(text, s, c.index, raw);
        }
      }
    } else {
      for (const [s, wi] of this.ac.search(text)) {
        if (!boundary(s)) continue;
        for (const ci of this.byPrefix[wi]) {
          const k = `${s}:${ci}`;
          if (tried.has(k)) continue;
          tried.add(k);
          this.tryAt(text, s, ci, raw);
        }
      }
      if (opts.includePrefixless && this.prefixless.length) {
        // lint guarantees a prefixless regex starts with a class of TOKEN_CHARS: only token starts can match
        for (let s = 0; s < text.length; s++) {
          if (!boundary(s) || !TOKEN_RE.test(text[s])) continue;
          for (const ci of this.prefixless) this.tryAt(text, s, ci, raw);
        }
      }
    }
    return postprocess(raw);
  }
}

function postprocess(raw: ScanHit[]): ScanHit[] {
  const prefSpans = new Set(raw.filter((h) => h.prefixed).map((h) => `${h.start}:${h.end}`));
  let hits = raw.filter((h) => h.prefixed || !prefSpans.has(`${h.start}:${h.end}`));
  hits = hits.filter((h) => !hits.some((o) => o.start <= h.start && h.end <= o.end && o.length > h.length));
  const seen = new Set<string>();
  hits = hits.filter((h) => {
    const k = `${h.start}:${h.end}:${h.typeId}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  return hits.sort((a, b) => a.start - b.start || b.length - a.length || (a.typeId < b.typeId ? -1 : 1));
}

export function compileCatalog(entries: KeyType[]): Catalog {
  return new Catalog(entries);
}

/** All key types of patterns/*.json under `dir`, in file-name order (dir must be allowed in fs.ts). */
export async function loadPatternFiles(dir: string): Promise<{ name: string; data: unknown }[]> {
  const out: { name: string; data: unknown }[] = [];
  for (const name of await fs.list(dir, ".json")) {
    out.push({ name, data: JSON.parse(await fs.readText(`${dir}/${name}`)) });
  }
  return out;
}

export async function loadCatalog(dir: string): Promise<Catalog> {
  const files = await loadPatternFiles(dir);
  return compileCatalog(files.flatMap((f) => (f.data as PatternFile).keyTypes));
}

// ---- lint (§7.1) ----

const ID_RE = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*){1,3}$/;
const SHAPES = new Set([
  "PREFIX_ONLY",
  "PREFIX_HEAD",
  "HEAD",
  "TAIL",
  "PREFIX_TAIL",
  "HEAD_TAIL",
  "MULTI",
  "LABEL_PLUS_TAIL",
  "ID_VISIBLE",
  "HASH_ID",
  "NAME_ONLY",
  "NONE",
  "FULL_VALUE",
  "UNKNOWN",
]);
// fields that hold patterns or provenance URLs, not text that could carry a key
const NOT_SCANNED = new Set(["regex", "idRegex", "idFromValue", "sources", "selfTest"]);

/**
 * Regex rules for catalog patterns: JS and Python must read them the same way (they are fullmatched by both),
 * and no catastrophic backtracking. Returns a problem or null.
 */
export function catalogRegexProblem(src: unknown, groups = 0): string | null {
  if (typeof src !== "string" || !src || src.length > 400) return "must be a regex of 1-400 characters";
  if (/\(\?(?!:)/.test(src)) return "only (?:...) groups (no lookaround, named groups or inline flags)";
  if (/\\[1-9]|\\k</.test(src)) return "no backreferences";
  if (/\\[dDwWsSbBAZ]/.test(src)) return "spell classes out (\\d \\w \\s \\b differ between Python and JS)";
  if (/\{,/.test(src)) return "{,n} means different things in Python and JS";
  let i = 0, depth = 0, capturing = 0;
  const stack: boolean[] = [];
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      if (src[j] === "^") j++;
      if (src[j] === "]") j++;
      while (j < src.length && src[j] !== "]") j += src[j] === "\\" ? 2 : 1;
      i = j + 1;
      continue;
    }
    if (c === "^" || c === "$") return "no ^/$ anchors (patterns are fullmatched)";
    if (c === ".") return "no bare '.' (Python and JS disagree on line terminators); escape it or use a class";
    if (c === "(") {
      depth++;
      if (src[i + 1] !== "?") capturing++;
      stack.push(false);
    } else if (("*+?".includes(c) || c === "{") && stack.length && !(c === "?" && src[i - 1] === "(")) {
      stack[stack.length - 1] = true;
    } else if (c === ")" && stack.length) {
      depth--;
      const inner = stack.pop()!;
      if (inner && i + 1 < src.length && "*+{".includes(src[i + 1])) {
        return "a repeated group must not contain a quantifier (catastrophic backtracking)";
      }
      if (inner && stack.length) stack[stack.length - 1] = true;
    }
    i++;
  }
  if (depth !== 0) return "doesn't compile";
  try {
    new RegExp(src);
  } catch {
    return "doesn't compile";
  }
  if (capturing !== groups) return groups ? `needs exactly ${groups} capture group` : "no capture groups (use (?:...))";
  return null;
}

/**
 * The literal strings every match of `src` starts with, or null when a match can start with a class. Handles
 * top-level alternation and a leading non-optional (?:a|b) group of literals: `(?:AKIA|ASIA)[A-Z2-7]{16}` →
 * [AKIA, ASIA]; `tvly-(?:dev-|prod-)?…` → [tvly-].
 */
export function literalStarts(src: string): string[] | null {
  const alts = splitTop(src);
  const out: string[] = [];
  for (const a of alts) {
    const r = leadLiterals(a);
    if (r === null) return null;
    out.push(...r);
  }
  return out;
}

function splitTop(src: string): string[] {
  const parts: string[] = [];
  let depth = 0, cur = "", i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      cur += src.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      if (src[j] === "^") j++;
      if (src[j] === "]") j++;
      while (j < src.length && src[j] !== "]") j += src[j] === "\\" ? 2 : 1;
      cur += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "|" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
    i++;
  }
  parts.push(cur);
  return parts;
}

const isQuant = (c: string | undefined) => c !== undefined && "*+?{".includes(c);

function leadLiterals(src: string): string[] | null {
  let acc = [""];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "(" && src.startsWith("(?:", i)) {
      let depth = 0, j = i;
      for (; j < src.length; j++) {
        if (src[j] === "\\") {
          j++;
          continue;
        }
        if (src[j] === "(") depth++;
        if (src[j] === ")" && --depth === 0) break;
      }
      if (isQuant(src[j + 1])) break; // optional/repeated group: the literal start ends here
      const inner = literalWhole(src.slice(i + 3, j));
      if (inner === null) {
        const lead = literalStarts(src.slice(i + 3, j));
        if (lead === null || lead.some((x) => !x)) break;
        acc = acc.flatMap((a) => lead.map((l) => a + l));
        return acc;
      }
      acc = acc.flatMap((a) => inner.map((l) => a + l));
      i = j + 1;
      continue;
    }
    let lit: string | null = null, w = 1;
    if (c === "\\" && /[^A-Za-z0-9]/.test(src[i + 1] ?? "")) {
      lit = src[i + 1];
      w = 2;
    } else if (/[A-Za-z0-9_\-:=@!%&~,;'"<> #`]/.test(c)) lit = c;
    if (lit === null) break;
    if (isQuant(src[i + w])) break;
    acc = acc.map((a) => a + lit);
    i += w;
  }
  return acc.some((a) => !a) ? null : acc;
}

/** A group body that is only literal alternatives (`AKIA|ASIA`) → the alternatives; else null. */
function literalWhole(src: string): string[] | null {
  const out: string[] = [];
  for (const a of splitTop(src)) {
    let s = "", i = 0;
    while (i < a.length) {
      if (a[i] === "\\" && /[^A-Za-z0-9]/.test(a[i + 1] ?? "")) {
        s += a[i + 1];
        i += 2;
      } else if (/[A-Za-z0-9_\-:=@!%&~,;'"<> #`]/.test(a[i])) s += a[i++];
      else return null;
    }
    out.push(s);
  }
  return out;
}

/** The chars a leading `[...]` class allows (simple ranges and escapes), or null when it isn't one. */
function leadClass(src: string): Set<string> | null {
  if (src[0] !== "[" || src[1] === "^") return null;
  const set = new Set<string>();
  let i = 1;
  const items: string[] = [];
  while (i < src.length && src[i] !== "]") {
    if (src[i] === "\\") {
      items.push(src[i + 1]);
      i += 2;
    } else items.push(src[i++]);
  }
  if (src[i] !== "]") return null;
  for (let k = 0; k < items.length; k++) {
    if (items[k + 1] === "-" && k + 2 < items.length) {
      for (let c = items[k].charCodeAt(0); c <= items[k + 2].charCodeAt(0); c++) set.add(String.fromCharCode(c));
      k += 2;
    } else set.add(items[k]);
  }
  return set;
}

function stringsIn(x: unknown, path: string, out: [string, string][]): void {
  if (typeof x === "string") out.push([path, x]);
  else if (Array.isArray(x)) x.forEach((v, i) => stringsIn(v, `${path}[${i}]`, out));
  else if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) if (!NOT_SCANNED.has(k)) stringsIn(v, path ? `${path}.${k}` : k, out);
  }
}

/**
 * §7.1 lint over the per-provider files ({name: "<site>.json", data}). Returns problems ("file: id: message"),
 * empty when clean. Problems never quote a matched key-shaped string, only where it is.
 */
export function lintCatalog(files: { name: string; data: unknown }[]): string[] {
  const probs: string[] = [];
  const all: { file: string; kt: KeyType }[] = [];
  const ids = new Map<string, string>();
  for (const { name, data } of files) {
    const f = data as PatternFile;
    const where = name;
    if (!f || typeof f !== "object" || f.format !== 1 || !Array.isArray(f.keyTypes)) {
      probs.push(`${where}: needs {format: 1, site, keyTypes: [...]}`);
      continue;
    }
    if (typeof f.site !== "string" || !SITE_RE.test(f.site)) probs.push(`${where}: site must be a site id`);
    else if (name !== `${f.site}.json`) probs.push(`${where}: file must be named ${f.site}.json`);
    if (!f.keyTypes.length) probs.push(`${where}: no keyTypes`);
    for (const kt of f.keyTypes) {
      const at = `${where}: ${typeof kt?.id === "string" ? kt.id : "?"}`;
      if (!kt || typeof kt !== "object") {
        probs.push(`${at}: key type must be an object`);
        continue;
      }
      if (typeof kt.id !== "string" || !ID_RE.test(kt.id)) probs.push(`${at}: id must be <site>.<type>[.<mode>]`);
      else if (ids.has(kt.id)) probs.push(`${at}: duplicate id (also in ${ids.get(kt.id)})`);
      else ids.set(kt.id, name);
      if (kt.site !== f.site) probs.push(`${at}: site must be ${f.site} (the file's provider)`);
      if (typeof kt.displayName !== "string" || !kt.displayName) probs.push(`${at}: displayName required`);
      if (typeof kt.secret !== "boolean") probs.push(`${at}: secret must be true or false`);
      if (typeof kt.alphabet !== "string" || !(kt.alphabet in ALPHABETS)) probs.push(`${at}: unknown alphabet`);
      if (!Array.isArray(kt.envVars) || kt.envVars.some((e) => typeof e !== "string")) {
        probs.push(`${at}: envVars must be a list of names`);
      }
      if (
        !kt.length || !Number.isInteger(kt.length.min) || !Number.isInteger(kt.length.max) ||
        kt.length.min > kt.length.max
      ) {
        probs.push(`${at}: length {min, max} required`);
      }
      if (!kt.display || typeof kt.display !== "object" || !SHAPES.has(String(kt.display.shape))) {
        probs.push(`${at}: display.shape must be one of ${[...SHAPES].join(", ")}`);
      }
      if (kt.tailAlphabet && (!Number.isInteger(kt.tailAlphabet.chars) || !(kt.tailAlphabet.alphabet in ALPHABETS))) {
        probs.push(`${at}: tailAlphabet must be {chars, alphabet}`);
      }
      const rp = catalogRegexProblem(kt.regex);
      if (rp) probs.push(`${at}: regex: ${rp}`);
      if (kt.idRegex != null) {
        const p = catalogRegexProblem(kt.idRegex);
        if (p) probs.push(`${at}: idRegex: ${p}`);
      }
      if (kt.idFromValue != null) {
        const p = catalogRegexProblem(kt.idFromValue, 1);
        if (p) probs.push(`${at}: idFromValue: ${p}`);
      }
      if (!Array.isArray(kt.prefixes) || kt.prefixes.some((p) => typeof p !== "string" || !p)) {
        probs.push(`${at}: prefixes must be a list of literal strings`);
      } else if (!rp) {
        // "longest first" where it matters: a prefix never comes after a shorter prefix of itself (tvly- last)
        kt.prefixes.forEach((p, k) => {
          if (kt.prefixes.slice(0, k).some((q) => p.startsWith(q))) probs.push(`${at}: prefixes must be longest first`);
        });
        if (new Set(kt.prefixes).size !== kt.prefixes.length) probs.push(`${at}: duplicate prefix`);
        if (kt.prefixes.length) {
          // every match must start with a declared prefix (the automaton only looks there)
          const starts = literalStarts(kt.regex);
          if (starts === null) probs.push(`${at}: prefixes don't match the regex (it starts with a class)`);
          else {
            for (const s of starts) {
              if (!kt.prefixes.some((p) => s.startsWith(p))) {
                probs.push(`${at}: regex can start with "${s}", which no prefix covers`);
              }
            }
            for (const p of kt.prefixes) {
              if (!starts.some((s) => s.startsWith(p) || p.startsWith(s))) {
                probs.push(`${at}: prefix "${p}" can't start a match of the regex`);
              }
            }
          }
        } else {
          // prefixless: scanned only at token starts, so the regex must begin with a class of token chars
          const cls = leadClass(kt.regex);
          if (!cls || [...cls].some((c) => !new RegExp(`[${TOKEN_CHARS}]`).test(c))) {
            probs.push(`${at}: a prefixless regex must start with a [...] class of key characters`);
          }
        }
      }
      const tests = kt.selfTest?.matches;
      if (!Array.isArray(tests) || !tests.length) probs.push(`${at}: selfTest.matches needs at least one value spec`);
      all.push({ file: name, kt });
    }
  }
  // self-tests expand to obviously fake values that full-match; prefixed types don't match each other's
  const okTypes = all.filter(({ kt }) => !catalogRegexProblem(kt.regex) && Array.isArray(kt.prefixes));
  for (const { file, kt } of okTypes) {
    for (const [n, spec] of (kt.selfTest?.matches ?? []).entries()) {
      const at = `${file}: ${kt.id}: selfTest[${n}]`;
      let v: string;
      try {
        v = expandFakeSpec(spec, kt);
      } catch {
        probs.push(`${at}: doesn't expand`);
        continue;
      }
      if (!FAKE_MARK.test(v)) probs.push(`${at}: expanded value must be obviously fake (contain fake/feedface)`);
      if (!fullmatch(kt.regex, v)) probs.push(`${at}: doesn't full-match the regex`);
      if (kt.length && (v.length < kt.length.min || v.length > kt.length.max)) {
        probs.push(`${at}: length ${v.length} outside length {min, max}`);
      }
      if (!kt.prefixes.length) continue;
      for (const { kt: o } of okTypes) {
        if (o.id === kt.id || !o.prefixes.length || !fullmatch(o.regex, v)) continue;
        const listed = [...(kt.prefixCollisions ?? []), ...(o.prefixCollisions ?? [])];
        if (!listed.some((s) => s.includes(o.id) || s.includes(kt.id))) {
          probs.push(`${at}: also matches ${o.id}; list it in prefixCollisions`);
        }
      }
    }
  }
  // no literal key-shaped strings outside selfTest specs (and not in the regex fields)
  let cat: Catalog | null = null;
  try {
    cat = compileCatalog(okTypes.filter(({ kt }) => kt.prefixes.length).map(({ kt }) => kt));
  } catch {
    cat = null;
  }
  for (const { name, data } of files) {
    const strs: [string, string][] = [];
    if (data && typeof data === "object") {
      const { keyTypes, ...top } = data as PatternFile;
      stringsIn(top, "", strs);
      (Array.isArray(keyTypes) ? keyTypes : []).forEach((kt) => stringsIn(kt, `${(kt as KeyType)?.id}`, strs));
    }
    for (const [path, s] of strs) {
      const hit = cat?.scanText(s)[0];
      if (hit) probs.push(`${name}: ${path}: holds a ${hit.typeId}-shaped string (use a selfTest spec instead)`);
      else if (KEY_RE.test(s) && !/^https?:\/\//.test(s)) {
        probs.push(`${name}: ${path}: holds a key-shaped string (use a selfTest spec instead)`);
      }
    }
  }
  return probs;
}

export async function lintCatalogDir(dir: string): Promise<string[]> {
  return lintCatalog(await loadPatternFiles(dir));
}
