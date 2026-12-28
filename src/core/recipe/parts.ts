// Two-part keys (docs/two-part-keys.md): a site whose credential is an id and a secret that only work together (Mux:
// token id + token secret; Twilio: account SID + auth token). The recipe says so with `keyParts`:
//
//   "envVar": "MUX_TOKEN_SECRET",
//   "keyParts": [
//     { "name": "id", "envVar": "MUX_TOKEN_ID", "near": "Access Token ID" },
//     { "name": "secret", "envVar": "MUX_TOKEN_SECRET" }
//   ]
//
// The secret part IS the recipe's key: the readKey step reads it, `envVar` names it, the ledger row is keyed by it, and
// every rule for a key applies to it unchanged. The id part rides beside it: read from the same created-key dialog (by
// a CSS `selector`, or by the label words `near` it), carried as a Secret, stored under its own env var in every store
// the secret goes to, and never written to the ledger, a log or an error. A recipe without `keyParts` is a one-value
// recipe and nothing here runs for it.
//
// Pure: no browser, no network, no imports. The lint rule is keyPartsProblems in lint_v1.ts.

export const PART_NAMES = ["id", "secret"] as const;

/** How the id part is found in the created-key dialog: exactly one of `selector` and `near`. */
export interface IdPartRead {
  /** a CSS selector for the one element that shows the id (its value, else its text) */
  selector?: string;
  /** the label words next to the id (a field's label, or the words before it in the page text) */
  near?: string;
  /** a regex the whole value must fit */
  match?: string;
  /** true for an id the account has had all along (Twilio's account SID): it is on the page before the create click
   * too. Without it, a value that was already on the page before the click is never taken as the new key's id. */
  shownBefore?: true;
}

export interface KeyParts {
  id: { envVar: string } & IdPartRead;
  secret: { envVar: string };
}

/** What an id part may be: 8 to 128 letters, digits, dot, dash and underscore. Never a space, a colon (HTTP Basic's
 * separator), a quote, `$` or a brace, so it can't change a header or a template it is put into. */
export const PART_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{7,127}$/;

/** `{part:id}` in a check's value: the id part, filled by the helper from the stored copy (never from the ledger). */
export const PART_REF = /\{part:([a-z]+)\}/g;

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Does the recipe declare a two-part key at all (well formed or not)? */
export function hasKeyParts(recipe: unknown): boolean {
  const r = recipe as Record<string, unknown> | null | undefined;
  return !!r && typeof r === "object" && r.keyParts !== undefined && r.keyParts !== null;
}

/** The recipe's two parts, or null when it declares none OR declares them wrongly. A caller that is about to make a
 * key asks keyPartsShapeProblem first: a recipe that says `keyParts` and gets it wrong is refused, never run as a
 * one-value recipe. */
export function keyPartsOf(recipe: unknown): KeyParts | null {
  if (!hasKeyParts(recipe) || keyPartsShapeProblem(recipe)) return null;
  const [id, secret] = (recipe as { keyParts: Array<Record<string, unknown>> }).keyParts;
  return {
    id: {
      envVar: id.envVar as string,
      ...(str(id.selector) ? { selector: id.selector } : {}),
      ...(str(id.near) ? { near: id.near } : {}),
      ...(str(id.match) ? { match: id.match } : {}),
      ...(id.shownBefore === true ? { shownBefore: true as const } : {}),
    },
    secret: { envVar: secret.envVar as string },
  };
}

/** The one thing wrong with the shape of `keyParts`, or null. Only what a run depends on; lint says the rest. */
export function keyPartsShapeProblem(recipe: unknown): string | null {
  const r = recipe as Record<string, unknown>;
  const kp = r?.keyParts;
  if (!Array.isArray(kp) || kp.length !== 2 || !kp.every((p) => p && typeof p === "object" && !Array.isArray(p))) {
    return "keyParts: exactly two parts, the id and then the secret";
  }
  const [id, secret] = kp as Array<Record<string, unknown>>;
  if (id.name !== "id" || secret.name !== "secret") {
    return 'keyParts: the parts are named "id" and "secret", in that order';
  }
  if (!str(id.envVar) || !str(secret.envVar)) return "keyParts: each part names its envVar";
  if (id.envVar === secret.envVar) return "keyParts: the two parts need different envVar names";
  if (secret.envVar !== r.envVar) return "keyParts: the secret part's envVar is the recipe's envVar";
  if (str(id.selector) === str(id.near)) {
    return "keyParts: the id part is found by `selector` or by `near` (one of them)";
  }
  if (id.match !== undefined && !str(id.match)) return "keyParts: match is a regex";
  return null;
}

/** A two-part key's secret is often base64 (Mux: letters, digits, `+` and `/`), which the one-value key shape
 * (src/core/patterns.ts KEY_SOURCE) does not cover. For a recipe that declares keyParts, and only for one, a secret of
 * this shape is a key too: one unbroken token of 24 to 1024 base64 characters with a letter, a digit and a `+`, `/` or
 * `=` in it (without one of those it is a plain key and the usual rule decides). */
export const BASE64_SECRET_RE = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[+/=])[A-Za-z0-9][A-Za-z0-9+/_.-]{22,1022}={0,2}$/;
export const base64SecretOk = (v: unknown): v is string => typeof v === "string" && BASE64_SECRET_RE.test(v);

/** B64_WHOLE (since 1.1.8; Teable: `teable_<id>_<base64 sign>`): a ONE-value key that ends in base64. Only with the
 * recipe's own prefix: a value that starts with it, 24 to 1024 key or base64 characters, a letter and a digit, no URL.
 * The runner reads such a value whole (src/playwright/run.ts) and the helper accepts it (src/helper/phase4.ts). */
export function b64WholeOk(v: unknown, prefix: string | null | undefined): v is string {
  return typeof v === "string" && !!prefix && v.startsWith(prefix) && /^[A-Za-z0-9_.+/=-]{24,1024}$/.test(v) &&
    /[A-Za-z]/.test(v) && /\d/.test(v) && !v.includes("//");
}

/** Is this text a value an id part may have (and does it fit the recipe's `match`)? */
export function partValueOk(v: unknown, match?: string): v is string {
  if (typeof v !== "string" || !PART_VALUE_RE.test(v)) return false;
  if (!match) return true;
  try {
    return new RegExp(`^(?:${match})$`).test(v);
  } catch {
    return false;
  }
}

/** Does a check template use the id part? Such a check runs only in the helper, with both parts read from the stores. */
export function checkUsesPart(check: unknown): boolean {
  const c = check as Record<string, unknown> | null | undefined;
  if (!c || typeof c !== "object") return false;
  return [c.url, c.value, c.body, JSON.stringify(c.headers ?? "")].some((t) =>
    typeof t === "string" && t.includes("{part:")
  );
}
