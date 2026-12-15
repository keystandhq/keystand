// The names recipe format v2 writes, and the old spellings every reader still accepts (2026-12-06 rename
// Keyrack -> Keystand). Written: format "keystand.recipe/2", custom steps keystand.mint|fill|select|readKey|gmailCode,
// a step's extras in a `keystand` field. Still read: "keyrack.recipe/2", keyrack.* step names and a `keyrack`
// extras field (recipes saved before the rename, older feeds). Pure and import-free: bundled into the extension.
// deno-lint-ignore-file no-explicit-any

export const FORMAT_V2 = "keystand.recipe/2";
export const OLD_FORMATS_V2: readonly string[] = ["keyrack.recipe/2"];
/** The step-name prefix and extras field written now, and the old ones still read. */
export const STEP_NS = "keystand";
export const OLD_STEP_NS = "keyrack";
export const EXTRAS = "keystand";
export const OLD_EXTRAS = "keyrack";

/** A v2 format marker, new or old spelling. */
export const isFormatV2 = (f: unknown): boolean => f === FORMAT_V2 || OLD_FORMATS_V2.includes(f as string);

/** A custom step's name in the current spelling: keyrack.mint -> keystand.mint; anything else as is. */
export function stepName(name: unknown): unknown {
  return typeof name === "string" && name.startsWith(OLD_STEP_NS + ".")
    ? STEP_NS + name.slice(OLD_STEP_NS.length)
    : name;
}

/** Is `s` the custom step keystand.<short> (or the old keyrack.<short>)? */
export function isStep(s: any, short: string): boolean {
  return !!s && typeof s === "object" && s.type === "customStep" && stepName(s.name) === `${STEP_NS}.${short}`;
}

/** The step's extras object (`keystand`, else the old `keyrack`), or undefined. */
export function extrasOf(s: any): any {
  if (!s || typeof s !== "object") return undefined;
  return EXTRAS in s ? s[EXTRAS] : s[OLD_EXTRAS];
}

/** The extras field name a step uses (`keystand` unless only the old `keyrack` is there). */
export function extrasKey(s: any): string {
  return s && typeof s === "object" && !(EXTRAS in s) && OLD_EXTRAS in s ? OLD_EXTRAS : EXTRAS;
}

/** A copy of a v2 step in the current spelling (step name and extras field); other fields untouched. */
export function modernStep(s: any): any {
  if (!s || typeof s !== "object" || Array.isArray(s)) return s;
  let t = s;
  if (t.type === "customStep" && stepName(t.name) !== t.name) t = { ...t, name: stepName(t.name) };
  if (OLD_EXTRAS in t && !(EXTRAS in t)) {
    const out: any = {};
    for (const [k, v] of Object.entries(t)) out[k === OLD_EXTRAS ? EXTRAS : k] = v;
    t = out;
  }
  return t;
}
