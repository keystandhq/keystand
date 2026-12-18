// Recipe format 3 (docs/recipes.md "Recipe format 3"): optional, alongside v2. Nine fields, all words: nothing in it is a
// CSS selector or a generated id. The v2 recipe it was made from is kept verbatim in `legacy`, and stays the fallback.
//   domains, envVar, keysPage, signIn{route}, create{press,name,key}, delete{path,typeConfirm,nativeConfirm},
//   check, when[{see,press}], nav[]
// Pure: no I/O. Nothing here runs a page; src/playwright/revoke.ts runs `delete.path` (v3RevokeSpec).
import { CHECK_KEYS, CONFIRM_TYPE_RE, isObj, isStr, type LintResult, lintV1, type Obj, plen } from "./lint_v1.ts";
import { DESTRUCTIVE_RE, revokesMany } from "../patterns.ts";
import { codePointCompare } from "../pyjson.ts";

export const FORMAT_V3 = "keystand.recipe/3";
export const isFormatV3 = (f: unknown): boolean => f === FORMAT_V3;
export const isV3 = (r: unknown): boolean => isObj(r) && isFormatV3(r.format);

/** The nine fields, plus the envelope (`format`, `site`, `legacy`). */
export const V3_FIELDS = [
  "domains",
  "envVar",
  "keysPage",
  "signIn",
  "create",
  "delete",
  "check",
  "when",
  "nav",
] as const;
export const TOP_KEYS_V3 = new Set<string>(["format", "site", "legacy", ...V3_FIELDS]);
export const PATH_MAX = 5; // the row control, then at most 4 more (revoke.rowOpen + revoke.after)
export const SIGN_IN_ROUTES = ["github", "google", "microsoft", "email code"];

export interface RecipeV3 {
  format: typeof FORMAT_V3;
  site: string;
  domains: string[];
  envVar: string;
  keysPage?: string;
  signIn?: { route: string[]; from?: string };
  create?: { press: string[]; name?: string[]; key?: string[] };
  delete?: { path: string[]; typeConfirm?: string; nativeConfirm?: string };
  check?: Obj;
  when?: { see: string; press: string }[];
  nav?: string[];
  /** the v2 recipe this came from, verbatim */
  legacy?: Obj;
}

// ---------- words ----------
const HTML_TAGS =
  "a|button|div|span|input|li|ul|ol|td|th|tr|table|svg|path|form|label|select|option|nav|section|img|i|p";
const GENERATED: [RegExp, string][] = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, "a generated id (uuid)"],
  [/:r[0-9a-z]+:/i, "a generated id (React :r1:)"],
  [/\b(?:radix|headlessui|react-aria|rc_select|mui|ember|chakra|mantine)[-_:]/i, "a generated id (component library)"],
  [/\d{6,}/, "a long number"],
  [/\b[a-z]+[-_][0-9a-f]{8,}\b/i, "a generated id (hash suffix)"],
  [/\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])[A-Za-z0-9]{12,}\b/, "a generated id (long mixed token)"],
];
const ICON_RE = /^icon:[a-z][a-z0-9]*(?: [a-z0-9]+){0,2}$/;

/** Why `w` is not a plain word (a control's name, or text on the page): CSS selectors and generated ids are refused. */
export function wordProblem(w: unknown, o: { placeholder?: boolean; icon?: boolean } = {}): string | null {
  if (!isStr(w) || !w.trim()) return "a word or short phrase (not empty)";
  if (plen(w) > 80) return "at most 80 characters";
  if (w !== w.trim() || /[\r\n\t]/.test(w)) return "one line, no leading or trailing space";
  if (w.startsWith("icon:")) {
    if (!o.icon) return "icon: names are only for delete.path";
    return ICON_RE.test(w) ? null : "icon: then one to three lowercase words, e.g. icon:trash";
  }
  const s = o.placeholder ? w.replace(/\{(?:label|siteLabel)\}/g, "x") : w;
  if (/[[\]{}<>=~^$*|`\\;]/.test(s)) return "looks like a CSS selector or code; v3 holds words only";
  if (/:[\w-]+\(|::|\s>\s|>>/.test(s)) return "looks like a CSS selector; v3 holds words only";
  if (/^[#.][A-Za-z_-]/.test(s) || new RegExp(`^(?:${HTML_TAGS})[#.][\\w-]+$`, "i").test(s)) {
    return "looks like a CSS selector (an id or class); v3 holds words only";
  }
  for (const [re, what] of GENERATED) if (re.test(s)) return `looks like ${what}; v3 holds words only`;
  if (/https?:|:\/\//i.test(s)) return "a word, not a URL";
  return null;
}

function words(
  E: string[],
  where: string,
  v: unknown,
  o: { max?: number; icon?: boolean; min?: number } = {},
): string[] {
  const min = o.min ?? 1, max = o.max ?? 8;
  if (!Array.isArray(v) || v.length < min || v.length > max) {
    E.push(`${where}: a list of ${min === max ? min : `${min} to ${max}`} words`);
    return [];
  }
  v.forEach((w, i) => {
    const p = wordProblem(w, { icon: o.icon });
    if (p) E.push(`${where}[${i}]: ${p}`);
  });
  return v.filter(isStr);
}

const REVERSIBLE_NO = new RegExp(
  "(?<![\\p{L}\\p{N}_])(?:create|generate|make|add|new|mint|buy|purchase|pay|upgrade|subscribe|accept|agree|allow|authori[sz]e|" +
    "confirm|submit|send|invite|publish|rotate|reset|regenerate)(?![\\p{L}\\p{N}_])",
  "iu",
);

function sortedDiff(o: Obj, allowed: Set<string>): string[] {
  return Object.keys(o).filter((k) => !allowed.has(k)).sort(codePointCompare);
}

export function lintV3(r: unknown, site: string | null = null): LintResult {
  const E: string[] = [], W: string[] = [];
  if (!isObj(r)) return [["recipe must be an object"], W];
  for (const k of sortedDiff(r, TOP_KEYS_V3)) {
    E.push(`unknown field '${k}' (a v3 recipe has only: ${[...TOP_KEYS_V3].join(", ")})`);
  }
  if (!isFormatV3(r.format)) E.push(`format: must be "${FORMAT_V3}"`);
  if (!isStr(r.site) || (site !== null && r.site !== site)) E.push(`site: must be the file name '${site ?? "<site>"}'`);
  for (const k of ["domains", "envVar"]) if (!(k in r)) E.push(`missing '${k}'`);

  // domains, envVar, keysPage, check: the v1/v2 rules, run on a shell that has only those
  const shell: Obj = {
    site: r.site,
    domains: r.domains,
    envVar: r.envVar,
    startUrl: r.keysPage ?? (Array.isArray(r.domains) && isStr(r.domains[0]) ? `https://${r.domains[0]}/` : undefined),
    ...(r.keysPage !== undefined ? { keysPage: r.keysPage } : {}),
    ...(r.check !== undefined ? { check: r.check } : {}),
    steps: [],
    learnedBy: "agent",
    verified: { level: "docs-only" },
  };
  for (const e of lintV1(shell, null)[0]) {
    if (/^(?:domains|envVar|keysPage|check)\b/.test(e)) E.push(e);
  }
  if (isObj(r.check)) { for (const k of sortedDiff(r.check, CHECK_KEYS)) E.push(`check: unknown field '${k}'`); }

  if (r.signIn !== undefined) {
    const s = r.signIn;
    if (!isObj(s)) E.push("signIn: an object {route: [words]}");
    else {
      for (const k of sortedDiff(s, new Set(["route", "from"]))) E.push(`signIn: unknown field '${k}'`);
      const route = words(E, "signIn.route", s.route, { max: 4 });
      for (const w of route) {
        if (!SIGN_IN_ROUTES.includes(w)) E.push(`signIn.route: '${w}' is not one of ${SIGN_IN_ROUTES.join(", ")}`);
      }
      if (s.from !== undefined && !(isStr(s.from) && /^[\w.@-]{3,80}$/.test(s.from))) {
        E.push("signIn.from: the sender of the emailed code (an address or domain)");
      }
      if (s.from !== undefined && !route.includes("email code")) {
        E.push("signIn.from: only with the route 'email code'");
      }
    }
  }

  if (r.create !== undefined) {
    const c = r.create;
    if (!isObj(c)) E.push("create: an object {press, name, key}");
    else {
      for (const k of sortedDiff(c, new Set(["press", "name", "key"]))) E.push(`create: unknown field '${k}'`);
      const press = words(E, "create.press", c.press, { max: 4 });
      for (const w of press) {
        if (revokesMany(w) || DESTRUCTIVE_RE.test(w)) E.push(`create.press: destructive wording ('${w}')`);
      }
      if (c.name !== undefined) words(E, "create.name", c.name, { max: 6 });
      if (c.key !== undefined) words(E, "create.key", c.key, { max: 6 });
    }
  }

  if (r.delete !== undefined) {
    const d = r.delete;
    if (!isObj(d)) E.push("delete: an object {path, typeConfirm, nativeConfirm}");
    else {
      for (const k of sortedDiff(d, new Set(["path", "typeConfirm", "nativeConfirm"]))) {
        E.push(`delete: unknown field '${k}'`);
      }
      const path = words(E, "delete.path", d.path, { max: PATH_MAX, icon: true });
      path.forEach((w, i) => {
        if (!w.startsWith("icon:") && revokesMany(w)) {
          E.push(`delete.path[${i}]: '${w}' revokes or deletes more than one key; a revoke is one key's own row`);
        }
      });
      if (path.length === 1 && path[0].startsWith("icon:")) {
        E.push(
          "delete.path: an icon-only control needs a step after it (the confirm); one icon alone is not supported",
        );
      }
      if (
        d.typeConfirm !== undefined && !(path.length === 2 || path.length === 3) ||
        path.some((w) => w.startsWith("icon:")) && d.typeConfirm !== undefined
      ) {
        E.push(
          "delete.typeConfirm: only with a path of 2 or 3 words and no icon (row control, menu item, confirm button)",
        );
      }
      if (d.typeConfirm !== undefined) {
        if (!(isStr(d.typeConfirm) && CONFIRM_TYPE_RE.test(d.typeConfirm))) {
          E.push("delete.typeConfirm: {label}, {siteLabel}, one short word or up to six words (max 40)");
        }
      }
      if (
        d.nativeConfirm !== undefined &&
        !(isStr(d.nativeConfirm) && d.nativeConfirm.trim() && plen(d.nativeConfirm) <= 200)
      ) {
        E.push("delete.nativeConfirm: the exact text of the browser's confirm, at most 200 characters");
      }
    }
  }

  if (r.when !== undefined) {
    if (!Array.isArray(r.when) || r.when.length < 1 || r.when.length > 12) E.push("when: 1 to 12 entries {see, press}");
    else {
      r.when.forEach((w: unknown, i: number) => {
        const p = `when[${i}]`;
        if (!isObj(w)) return void E.push(`${p}: an object {see, press}`);
        for (const k of sortedDiff(w, new Set(["see", "press"]))) E.push(`${p}: unknown field '${k}'`);
        for (const k of ["see", "press"]) {
          const wp = wordProblem(w[k]);
          if (wp) E.push(`${p}.${k}: ${wp}`);
        }
        if (isStr(w.press) && (DESTRUCTIVE_RE.test(w.press) || revokesMany(w.press) || REVERSIBLE_NO.test(w.press))) {
          E.push(
            `${p}.press: '${w.press}' is not a reversible press (create, delete, accept and the like are never in \`when\`)`,
          );
        }
      });
    }
  }

  if (r.nav !== undefined) {
    const nav = words(E, "nav", r.nav, { max: 6 });
    for (const w of nav) if (DESTRUCTIVE_RE.test(w)) E.push(`nav: destructive wording ('${w}')`);
  }

  if (r.legacy !== undefined) {
    const l = r.legacy;
    if (!isObj(l)) E.push("legacy: the v2 recipe, verbatim");
    else {
      if (l.format !== "keystand.recipe/2" && l.format !== "keyrack.recipe/2") {
        E.push("legacy.format: must be the v2 recipe's own format");
      }
      if (l.site !== r.site) E.push("legacy.site: not the same site");
    }
  } else W.push("legacy: a v3 recipe made from a v2 one keeps it here, verbatim (the fallback)");
  return [E, W];
}

// ---------- delete.path -> the multi-hop revoke ----------
/** A word as a revoke hop: `icon:trash` is a control named by nameOf (an icon-only button), anything else a label. */
export function hopForWord(w: string): { text: string } | { name: string } {
  return w.startsWith("icon:") ? { name: w.slice(5) } : { text: w };
}

export interface V3Revoke {
  rowButton?: string;
  rowText?: string;
  rowOpen?: { text: string } | { name: string };
  after?: { click: { text: string } | { name: string } }[];
  menuItem?: string;
  confirmButton?: string;
  confirmType?: string;
  nativeConfirm?: string;
}

/** The existing revoke spec for a v3 `delete`. More than one entry: `path[0]` is `rowOpen` and the rest `after`
 * (revokeMultiPage in src/playwright/revoke.ts), so every guard of the multi-hop revoke applies. One entry: the control in
 * our row (`rowButton`). With `typeConfirm` (the confirm asks for the key's name typed, which the multi-hop revoke does not
 * do) a path of 2 or 3 words is the single-page form: row control, menu item, confirm button. null when the path is not
 * usable (the linter refuses those). */
export function v3RevokeSpec(d: unknown): V3Revoke | null {
  if (!isObj(d) || !Array.isArray(d.path) || d.path.length < 1 || d.path.length > PATH_MAX || !d.path.every(isStr)) {
    return null;
  }
  const path: string[] = d.path;
  const out: V3Revoke = { rowText: "{label}" };
  if (isStr(d.nativeConfirm)) out.nativeConfirm = d.nativeConfirm;
  if (isStr(d.typeConfirm)) {
    if ((path.length !== 2 && path.length !== 3) || path.some((w) => w.startsWith("icon:"))) return null;
    return {
      ...out,
      confirmType: d.typeConfirm,
      rowButton: path[0],
      ...(path.length === 3 ? { menuItem: path[1] } : {}),
      confirmButton: path[path.length - 1],
    };
  }
  if (path.length === 1) {
    if (path[0].startsWith("icon:")) return null;
    return { ...out, rowButton: path[0] };
  }
  out.rowOpen = hopForWord(path[0]);
  out.after = path.slice(1).map((w) => ({ click: hopForWord(w) }));
  return out;
}
