// The patterns every part of Keystand shares (lint, scrubbers, the extension's masks), written so they
// match what Python's `re` matches in keystand-py. Python str patterns are Unicode-aware (\w, \d,
// \b); JS's are ASCII unless spelled out, so W/D/B below spell out Python's classes. Pure: bundled into
// the extension too.

const W = "[\\p{L}\\p{N}_]"; // Python \w (str patterns): alphanumerics (L*, N*) and underscore
const B_START = `(?<!${W})`; // Python \b before a word character
const B_END = `(?!${W})`; // Python \b after a word character

/** Key-like strings: 24+ of [A-Za-z0-9_-] with a letter and a digit; an inner "." when 8+ key chars follow. */
export const KEY_SOURCE =
  "(?=[A-Za-z0-9_\\-.]*\\d)(?=[A-Za-z0-9_\\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8})){23,}";
/** Dotted key formats whose random part KEY_SOURCE can split or miss at a "." (Doppler, Soniox). Masking only: the
 * whole token goes, dots included. Accepting one as a key stays with the site's patterns/<site>.json regex. Inline
 * copies of this alternative lead the self-contained mask literals (engine.js, snapshot.ts, scrub.js, ...). */
export const DOTTED_KEY_SOURCE = "(?:dp\\.(?:pt|st)\\.|snx_proj_)[A-Za-z0-9_.\\-]{22,}[A-Za-z0-9_\\-]";
export const maskRe = () => new RegExp(`${DOTTED_KEY_SOURCE}|${KEY_SOURCE}`, "g");
export const keyRe = (flags = "g") => new RegExp(KEY_SOURCE, flags);
export const KEY_RE = new RegExp(KEY_SOURCE);

// Cloudflare account ids (32 lowercase hex) are public identifiers, not secrets: every dashboard URL carries one
// (dash.cloudflare.com/<account id>/...) and the dashboard prints it under "Account ID". The masks below leave
// exactly those two forms alone; everything else key-like is masked as before. Self-contained copies of this rule
// live in src/extension/snapshot.ts and extension/engine.js (describePage).
export const CF_DASH_PREFIX = "dash.cloudflare.com/";
/** The text right before a hex id that labels it "Account ID": the same text, the next line of page text, or in a
 * snapshot the next text line (only attributes like [level=3] and unnamed `- role:` lines in between). */
export const CF_LABEL_BEFORE =
  /account id[^\w\n]{0,4}(?:[ \t]*\[[\w=]+\])*(?:\n[ \t]*-[ \t]*[a-z]+:?[ \t]*)*\n?[ \t]*["']?$/i;
const HEX32_RE = /^[0-9a-f]{32}$/;

/** Is the key-like match `k` at `off` in `s` a Cloudflare account id shown as one (right after
 * dash.cloudflare.com/, or labelled "Account ID" when the text is from dash.cloudflare.com)? */
export function publicCfAccountId(s: string, off: number, k: string, cfDash: boolean): boolean {
  if (!HEX32_RE.test(k)) return false;
  if (s.slice(Math.max(0, off - CF_DASH_PREFIX.length), off) === CF_DASH_PREFIX) return true;
  return cfDash && CF_LABEL_BEFORE.test(s.slice(Math.max(0, off - 120), off));
}

/** Mask every key-like string (`[KEY-LIKE prefix… N chars]`) except a Cloudflare account id shown as one. `cfDash`:
 * the text is from dash.cloudflare.com (default: the string itself names that host). */
export function maskKeyLike(s: string, cfDash: boolean = s.includes("dash.cloudflare.com")): string {
  return s.replace(
    maskRe(),
    (k: string, off: number) =>
      publicCfAccountId(s, off, k, cfDash)
        ? k
        : `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`,
  );
}

/** The masker for one site's own key shapes (its patterns/<site>.json regexes, `keyRegexFor`): any token that fully
 * matches one is masked however short it is (MapTiler's 20 base62 characters are under the generic 24). A token is
 * bounded by characters that are not key characters, so a longer run is never cut into a "key". `src` is the
 * full-match regex source; a missing or broken one gives null (nothing extra masked). Same rule, self-contained, in
 * src/extension/snapshot.ts (opts.maskRegex) and extension/engine.js (describePage). */
export function siteKeyMasker(src: string | null | undefined): ((s: string) => string) | null {
  if (typeof src !== "string" || !src || src.length > 1200) return null;
  let re: RegExp;
  try {
    re = new RegExp(`(?<![A-Za-z0-9_\\-])(?:${src})(?![A-Za-z0-9_\\-])`, "g");
  } catch {
    return null;
  }
  return (s: string) =>
    String(s).replace(
      re,
      (k: string) => (k ? `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]` : k),
    );
}

/** Deep copy with every string passed through `mask` (a site masker). `epoch` (a snapshot's ref epoch, never a key)
 * is kept so refs still work. */
export function maskDeep<T>(x: T, mask: ((s: string) => string) | null): T {
  if (!mask) return x;
  if (typeof x === "string") return mask(x) as T;
  if (Array.isArray(x)) return x.map((v) => maskDeep(v, mask)) as T;
  if (x && typeof x === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) o[k] = k === "epoch" ? v : maskDeep(v, mask);
    return o as T;
  }
  return x;
}

export const EMAIL_RE = new RegExp(`[\\p{L}\\p{N}_.+-]+@[\\p{L}\\p{N}_-]+(?:\\.[\\p{L}\\p{N}_-]+)+`, "u");
export const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export const UUID_RE_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
export const DIGITS_RE = /\p{Nd}{8,}/u; // Python \d is any Unicode decimal digit
export const PLACEHOLDER_RE = /\{[A-Za-z_]+\}/;
export const PLACEHOLDER_RE_G = /\{[A-Za-z_]+\}/g;
export const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const ENVVAR_RE = /^[A-Z][A-Z0-9_]{0,62}_(?:KEY|TOKEN|SECRET)$/;
export const SITE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const DESTRUCTIVE_RE = new RegExp(
  `${B_START}(?:delete|revok|remov|destroy|deactivat|disabl|eras|wipe|purg|terminat|invalidat|regenerat|rotat|reset|unsubscrib|downgrad|transfer)`,
  "iu",
);
/** Words that end or hide a key without saying delete (security review 2026-12-21 M3): a driven click on one is refused
 *  as destructive, and a rowclick with one asks the human (src/helper/drive.ts DESTRUCTIVE), in both runners. Kept out of
 *  DESTRUCTIVE_RE, which also vets recipes' create steps (an "Expiration" field there is no delete). */
export const DRIVE_DESTRUCTIVE_RE = /\b(?<!never\s)(?<!no\s)(?:trash|expire|archive|discard)/iu;
const BULK_VERB = "(?:revoke|delete|remove|reset|invalidate|expire|clear|regenerate|roll|rotate|disable|deactivate)";
const BULK_RE = new RegExp(
  `^${BULK_VERB}\\b(?:.{0,30}\\b(?:all|every|everything)\\b|` +
    `(?:\\s+(?:my|the|your|these|selected|access|api|personal|secret|service|auth|authentication|developer|project|account|live|test|active|\\d+))*` +
    `\\s+(?:keys|tokens|secrets|credentials|sessions)\\b)`,
  "iu",
);
/**
 * A control's own words say it revokes, deletes or resets more than one key ("Revoke all", "Revoke Access Tokens",
 * "Delete all", "Reset keys"). Such a control is never pressed: a revoke is one key's row, never the whole account.
 * Pass one label (text, aria-label, title), not a page.
 */
/** BULK_RE's source, for in-page functions that run alone in the page (engine.js revokeStep builds it with flags "iu"). */
export const BULK_RE_SOURCE: string = BULK_RE.source;
export function revokesMany(label: string | null | undefined): boolean {
  return BULK_RE.test((label ?? "").normalize("NFKC").replace(/\s+/g, " ").trim());
}
export const NO_EXPIRY_RE = new RegExp(
  `${B_START}(?:no expir${W}*|never(?: expires?)?|non-expiring|no limit|unlimited)${B_END}`,
  "iu",
);
export const DATE_PLUS_RE_G = /\{date\+(\d{1,4})\}/g;
export const COOKIE_NAME_RE = /^[A-Za-z0-9_.\-]{1,64}$/;
export const ROWTEXT_LAST_RE_G = /\{last([3-8])\}/g;

/**
 * Python `re.match(p, s)` for a pattern written `^...$`: Python's `$` also matches before one trailing
 * newline, so "abc\n" passes there. Mirrored here so lint verdicts are identical.
 */
export function pyMatch(re: RegExp, s: string): boolean {
  return re.test(s) || (s.endsWith("\n") && re.test(s.slice(0, -1)));
}

/** Python `re.fullmatch`: the whole string, no trailing-newline allowance. */
export function pyFull(re: RegExp, s: string): boolean {
  const src = re.source;
  const anchored = new RegExp(`^(?:${src.replace(/^\^/, "").replace(/\$$/, "")})$`, re.flags.replace("g", ""));
  return anchored.test(s);
}

export function findAll(re: RegExp, s: string): RegExpMatchArray[] {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return [...s.matchAll(g)];
}
