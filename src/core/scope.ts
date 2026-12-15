// {scope:NAME} placeholders in recipe click targets (G25, the Python `render_scope`, docs/key-lifecycle-ux.md §7):
// a click that picks one of the user's own orgs/projects ("Acme Golf") names it as {scope:org}; the value
// comes from the user's --scope NAME=value and is only ever matched against the page, never typed.
//
// Rendering turns each placeholder into a flexible, regex-escaped pattern (the words of the value joined by any run
// of space, "-" or "_"; scope values are lowercase names like "acme-golf" while pages show "Acme Golf"),
// and a click text holding one into an anchored textRe (the engine anchors it and matches case-insensitively).
// A name with no value comes back in `missing` (the job is refused: "pass --scope NAME=<name>"). Pure; the input
// recipe is never modified.
import { isV2 } from "./recipe/types.ts";
import { extrasKey, extrasOf, isStep } from "./recipe/names.ts";

// {scope:NAME} or {scope:NAME|Default}: the default (a few words of the page's own text, e.g. "Read-only") is used when
// --scope has no value for NAME, so a choice the user may leave out (a preset, an expiry) never stops the run
export const SCOPE_PH_RE = /\{scope:([a-z][a-z0-9_]{0,31})(?:\|([^{}|]{1,40}))?\}/g;
const ANY_SCOPE = /\{scope:/;

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** The flexible pattern for one scope value (regex source), or null when it has no words. */
export function flexPattern(value: string): string | null {
  const words = value.split(/[\s_-]+/).filter(Boolean);
  return words.length ? words.map(reEscape).join("[\\s_\\-]+") : null;
}

type Scope = Record<string, unknown>;

/** Fill the placeholders of one string. asRegex: the string is already a regex (textRe); else literal text. */
function renderOne(s: string, scope: Scope, missing: string[], asRegex: boolean): { out: string; hit: boolean } {
  let hit = false;
  const parts: string[] = []; // literal text and patterns, alternating (literal first) when !asRegex
  let last = 0;
  for (const m of s.matchAll(SCOPE_PH_RE)) {
    const given = scope?.[m[1]];
    const val = typeof given === "string" && given ? given : m[2];
    const flex = typeof val === "string" && val ? flexPattern(val) : null;
    if (!flex) {
      missing.push(m[1]);
      continue;
    }
    hit = true;
    parts.push(s.slice(last, m.index), flex);
    last = m.index! + m[0].length;
  }
  parts.push(s.slice(last));
  if (!hit) return { out: s, hit };
  if (asRegex) return { out: parts.join(""), hit };
  return { out: parts.map((p, i) => (i % 2 === 0 ? reEscape(p) : p)).join(""), hit };
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** v1: click `text` (string or list) / `textRe` — the exact behaviour of Python `render_scope`. */
function renderV1(r: any, scope: Scope, missing: string[]) {
  for (const st of Array.isArray(r.steps) ? r.steps : []) {
    if (!st || st.action !== "click") continue;
    for (const k of ["text", "textRe"]) {
      const v = st[k];
      const vals: string[] = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
      if (!vals.length) continue;
      const outs = vals.map((
        s,
      ) => (typeof s === "string" ? renderOne(s, scope, missing, k === "textRe") : { out: s, hit: false }));
      if (k === "text" && outs.some((o) => o.hit)) {
        // a text holding a scope value becomes an anchored textRe (every alternative, escaped)
        const res = outs.map((o, i) => (o.hit ? o.out : reEscape(String(vals[i]))));
        st.textRe = Array.isArray(v) ? res : res[0];
        delete st.text;
      } else {
        const res = outs.map((o) => o.out);
        st[k] = Array.isArray(v) ? res : res[0];
      }
    }
  }
}

/** v2: aria/ and text/ alternatives of click, doubleClick and keystand.mint (or the old keyrack.mint), and their
 * textRe. */
function renderV2(r: any, scope: Scope, missing: string[]) {
  for (const st of Array.isArray(r.steps) ? r.steps : []) {
    if (!st || typeof st !== "object") continue;
    const mint = isStep(st, "mint");
    if (!mint && st.type !== "click" && st.type !== "doubleClick") continue;
    const holder: any = mint ? (st.parameters ??= {}) : st;
    const ex = extrasOf(st);
    const extras: any = mint ? holder : (ex && typeof ex === "object" ? ex : null);
    const res: string[] = [];
    if (Array.isArray(holder.selectors)) {
      holder.selectors = holder.selectors.filter((alt: unknown) => {
        const parts = (Array.isArray(alt) ? alt : [alt]).map(String);
        const lastPart = parts[parts.length - 1] ?? "";
        if (!ANY_SCOPE.test(lastPart)) return true;
        const m = lastPart.match(/^(aria|text)\/([\s\S]*?)(\[role="[a-z]+"\])?$/);
        if (!m) return true; // lint refuses {scope:} outside aria/ and text/; leave it for the run to fail
        const o = renderOne(m[2], scope, missing, false);
        if (!o.hit) return true;
        if (!res.includes(o.out)) res.push(o.out);
        return false; // the rendered pattern replaces this alternative
      });
    }
    let re: string | undefined = extras && typeof extras.textRe === "string" ? extras.textRe : undefined;
    if (re && ANY_SCOPE.test(re)) re = renderOne(re, scope, missing, true).out;
    if (res.length) re = [...(re ? [re] : []), ...res].map((x, _i, a) => (a.length > 1 ? `(?:${x})` : x)).join("|");
    if (re !== undefined) {
      if (mint) holder.textRe = re;
      else (st[extrasKey(st)] ??= {}).textRe = re;
    }
  }
}

/** [a copy of the recipe with {scope:NAME} filled from `scope`, sorted names that had no value]. */
export function renderScope<T>(recipe: T, scope: Scope | null | undefined): [T, string[]] {
  if (!recipe || typeof recipe !== "object" || !ANY_SCOPE.test(JSON.stringify((recipe as any).steps ?? []))) {
    return [recipe, []];
  }
  const r: any = clone(recipe);
  const missing: string[] = [];
  if (isV2(r)) renderV2(r, scope ?? {}, missing);
  else renderV1(r, scope ?? {}, missing);
  return [r, [...new Set(missing)].sort()];
}

/** The 400 message for missing scope names (the Python helper's wording). */
export const scopeMissingError = (site: string, missing: string[]) =>
  `${site} needs to know which one to pick: pass ${missing.map((m) => `--scope ${m}=<name>`).join(" ")}`;
