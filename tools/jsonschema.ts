// A small JSON Schema (draft 2020-12) validator for the keywords schema/*.json use, zero dependencies. Errors carry
// the instance path and the same message text Python's `jsonschema` (4.x) gives, so tools/schema_check.ts prints what
// tools/schema_check.py printed. Unknown keywords make checkSchema() fail: add support here before using a new one.
import { pyRepr } from "../src/core/pyrepr.ts";

export type Schema = Record<string, any> | boolean;
export interface SchemaError {
  path: (string | number)[];
  message: string;
}

export const KEYWORDS = new Set([
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "$comment",
  "title",
  "description",
  "examples",
  "default",
  "deprecated",
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "minProperties",
  "maxProperties",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
]);
const SUB = new Set(["additionalProperties", "propertyNames", "items", "not"]);
const SUB_LIST = new Set(["allOf", "anyOf", "oneOf"]);
const SUB_MAP = new Set(["properties", "$defs"]);

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

/** Python repr of a JSON value (dicts/lists as Python prints them). */
const repr = (v: unknown) => pyRepr(v);
const cpLen = (s: string) => Array.from(s).length;

function typeOk(v: unknown, t: string): boolean {
  switch (t) {
    case "object":
      return isObj(v);
    case "array":
      return Array.isArray(v);
    case "string":
      return typeof v === "string";
    case "boolean":
      return typeof v === "boolean";
    case "null":
      return v === null;
    case "number":
      return typeof v === "number";
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
  }
  return false;
}

/** jsonschema's equal(): JSON equality, booleans never equal numbers. */
export function equal(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && equal(a[k], b[k]));
  }
  return a === b;
}

export class Validator {
  constructor(readonly root: Schema) {}

  resolve(ref: string): Schema {
    if (!ref.startsWith("#")) throw new Error(`only local $refs are supported: ${ref}`);
    let s: any = this.root;
    for (const part of ref.slice(1).split("/").filter(Boolean)) {
      const key = decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~");
      if (!isObj(s) || !(key in s)) throw new Error(`unresolvable $ref ${ref}`);
      s = s[key];
    }
    return s;
  }

  isValid(v: unknown, s: Schema = this.root): boolean {
    return this.errors(v, s).length === 0;
  }

  errors(v: unknown, s: Schema = this.root, path: (string | number)[] = []): SchemaError[] {
    const out: SchemaError[] = [];
    const err = (message: string, p = path) => out.push({ path: p, message });
    if (s === true) return out;
    if (s === false) {
      err(`False schema does not allow ${repr(v)}`);
      return out;
    }
    for (const [k, x] of Object.entries(s)) {
      switch (k) {
        case "$ref":
          out.push(...this.errors(v, this.resolve(x), path));
          break;
        case "type": {
          const types: string[] = Array.isArray(x) ? x : [x];
          if (!types.some((t) => typeOk(v, t))) err(`${repr(v)} is not of type ${types.map(repr).join(", ")}`);
          break;
        }
        case "enum":
          if (!x.some((e: unknown) => equal(e, v))) err(`${repr(v)} is not one of ${repr(x)}`);
          break;
        case "const":
          if (!equal(x, v)) err(`${repr(x)} was expected`);
          break;
        case "properties":
          if (isObj(v)) {
            for (const [p, sub] of Object.entries(x)) {
              if (p in v) out.push(...this.errors(v[p], sub as Schema, [...path, p]));
            }
          }
          break;
        case "required":
          if (isObj(v)) { for (const p of x) if (!(p in v)) err(`${repr(p)} is a required property`); }
          break;
        case "additionalProperties":
          if (isObj(v)) {
            const known = isObj(s.properties) ? s.properties : {};
            const extras = Object.keys(v).filter((p) => !(p in known));
            if (x === false) {
              if (extras.length) {
                const sorted = [...extras].sort();
                err(
                  `Additional properties are not allowed (${sorted.map(repr).join(", ")} ${
                    sorted.length === 1 ? "was" : "were"
                  } unexpected)`,
                );
              }
            } else for (const p of extras) out.push(...this.errors(v[p], x, [...path, p]));
          }
          break;
        case "propertyNames":
          if (isObj(v)) { for (const p of Object.keys(v)) out.push(...this.errors(p, x, path)); }
          break;
        case "minProperties":
          if (isObj(v) && Object.keys(v).length < x) {
            err(x === 1 ? `${repr(v)} should be non-empty` : `${repr(v)} does not have enough properties`);
          }
          break;
        case "maxProperties":
          if (isObj(v) && Object.keys(v).length > x) {
            err(x === 0 ? `${repr(v)} is expected to be empty` : `${repr(v)} has too many properties`);
          }
          break;
        case "items":
          if (Array.isArray(v)) v.forEach((e, i) => out.push(...this.errors(e, x, [...path, i])));
          break;
        case "minItems":
          if (Array.isArray(v) && v.length < x) {
            err(x === 1 ? `${repr(v)} should be non-empty` : `${repr(v)} is too short`);
          }
          break;
        case "maxItems":
          if (Array.isArray(v) && v.length > x) {
            err(x === 0 ? `${repr(v)} is expected to be empty` : `${repr(v)} is too long`);
          }
          break;
        case "uniqueItems":
          if (x && Array.isArray(v) && v.some((a, i) => v.some((b, j) => j > i && equal(a, b)))) {
            err(`${repr(v)} has non-unique elements`);
          }
          break;
        case "minLength":
          if (typeof v === "string" && cpLen(v) < x) {
            err(x === 1 ? `${repr(v)} should be non-empty` : `${repr(v)} is too short`);
          }
          break;
        case "maxLength":
          if (typeof v === "string" && cpLen(v) > x) {
            err(x === 0 ? `${repr(v)} is expected to be empty` : `${repr(v)} is too long`);
          }
          break;
        case "pattern":
          if (typeof v === "string" && !new RegExp(x, "u").test(v)) err(`${repr(v)} does not match ${repr(x)}`);
          break;
        case "minimum":
          if (typeof v === "number" && v < x) err(`${repr(v)} is less than the minimum of ${repr(x)}`);
          break;
        case "maximum":
          if (typeof v === "number" && v > x) err(`${repr(v)} is greater than the maximum of ${repr(x)}`);
          break;
        case "allOf":
          for (const sub of x) out.push(...this.errors(v, sub, path));
          break;
        case "anyOf":
          if (!x.some((sub: Schema) => this.isValid(v, sub))) {
            err(`${repr(v)} is not valid under any of the given schemas`);
          }
          break;
        case "oneOf": {
          const valid = x.filter((sub: Schema) => this.isValid(v, sub));
          if (!valid.length) err(`${repr(v)} is not valid under any of the given schemas`);
          else if (valid.length > 1) err(`${repr(v)} is valid under each of ${valid.map(repr).join(", ")}`);
          break;
        }
        case "not":
          if (this.isValid(v, x)) err(`${repr(v)} should not be valid under ${repr(x)}`);
          break;
      }
    }
    return out;
  }
}

/** The schema's own shape: an object or boolean everywhere a schema goes, only supported keywords, patterns that
 * compile, $refs that resolve, and the right value types for the numeric/list keywords. Throws on the first problem. */
export function checkSchema(root: Schema): void {
  const v = new Validator(root);
  const walk = (s: unknown, at: string) => {
    if (typeof s === "boolean") return;
    if (!isObj(s)) throw new Error(`${at}: a schema must be an object or a boolean`);
    for (const [k, x] of Object.entries(s)) {
      if (!KEYWORDS.has(k)) throw new Error(`${at}: unsupported keyword ${k}`);
      if (k === "$ref") v.resolve(x);
      if (k === "pattern") new RegExp(x, "u");
      if (k === "required" && !(Array.isArray(x) && x.every((p) => typeof p === "string"))) {
        throw new Error(`${at}/required must be a list of strings`);
      }
      if (k === "enum" && !Array.isArray(x)) throw new Error(`${at}/enum must be a list`);
      if (
        ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"]
          .includes(k) && typeof x !== "number"
      ) throw new Error(`${at}/${k} must be a number`);
      if (SUB.has(k)) walk(x, `${at}/${k}`);
      if (SUB_LIST.has(k)) {
        if (!Array.isArray(x) || !x.length) throw new Error(`${at}/${k} must be a non-empty list`);
        x.forEach((sub, i) => walk(sub, `${at}/${k}/${i}`));
      }
      if (SUB_MAP.has(k)) {
        if (!isObj(x)) throw new Error(`${at}/${k} must be an object`);
        for (const [n, sub] of Object.entries(x)) walk(sub, `${at}/${k}/${n}`);
      }
    }
  };
  walk(root, "#");
}
