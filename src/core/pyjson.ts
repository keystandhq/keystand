// JSON text exactly as Python's json.dumps writes it, so files the Python build and this build both write
// (ledger.json, config.json, sites.json) stay byte-identical, and recipe hashes (canonical JSON) match.
// Floats: integer-valued floats are indistinguishable from ints after JSON.parse, so 1.0 is written as 1.
// Keystand's files hold no floats; recipes with non-integer numbers are refused by lint.

export interface DumpOpts {
  indent?: number | null;
  sortKeys?: boolean;
  ensureAscii?: boolean; // Python's default is true
  separators?: [string, string];
}

const SHORT: Record<string, string> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\b": "\\b",
  "\f": "\\f",
};

function hex4(n: number): string {
  return "\\u" + n.toString(16).padStart(4, "0");
}

export function pyString(s: string, ensureAscii = true): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const c = s.charCodeAt(i);
    if (SHORT[ch]) out += SHORT[ch];
    else if (c < 0x20) out += hex4(c);
    else if (ensureAscii && (c > 0x7e)) out += hex4(c); // UTF-16 units: surrogate pairs come out as two escapes, like Python
    else out += ch;
  }
  return out + '"';
}

/** Python's sort order for dict keys: by code point (JS's default sort is by UTF-16 unit). */
export function codePointCompare(a: string, b: string): number {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

function num(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? "Infinity" : n < 0 ? "-Infinity" : "NaN";
  return String(n);
}

export function dumps(x: unknown, opts: DumpOpts = {}): string {
  const indent = opts.indent ?? null;
  const ascii = opts.ensureAscii ?? true;
  const [itemSep, keySep] = opts.separators ?? (indent === null ? [", ", ": "] : [",", ": "]);
  const rec = (v: unknown, level: number): string => {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return num(v);
    if (typeof v === "string") return pyString(v, ascii);
    const nl = indent === null ? "" : "\n" + " ".repeat(indent * (level + 1));
    const end = indent === null ? "" : "\n" + " ".repeat(indent * level);
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      return "[" + nl + v.map((e) => rec(e, level + 1)).join(itemSep + nl) + end + "]";
    }
    if (typeof v === "object") {
      let keys = Object.keys(v as object);
      if (!keys.length) return "{}";
      if (opts.sortKeys) keys = keys.sort(codePointCompare);
      const o = v as Record<string, unknown>;
      return "{" + nl + keys.map((k) => pyString(k, ascii) + keySep + rec(o[k], level + 1)).join(itemSep + nl) + end +
        "}";
    }
    throw new TypeError(`not JSON serialisable: ${typeof v}`);
  };
  return rec(x, 0);
}

/** canonical JSON = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False) */
export function canonical(x: unknown): string {
  return dumps(x, { sortKeys: true, separators: [",", ":"], ensureAscii: false });
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "sha256:<hex>" of the canonical JSON (keystand-py recipe_hash). */
export async function recipeHash(r: unknown): Promise<string> {
  return "sha256:" + await sha256Hex(canonical(r));
}

/** Indented JSON with one-string arrays (selector alternatives) kept on one line: how recipe files are written. */
export function prettyRecipe(x: unknown): string {
  return JSON.stringify(x, null, 2).replace(/\[\n\s+("(?:[^"\\]|\\.)*")\n\s+\]/g, "[$1]") + "\n";
}
