// Recipe v1 <-> v2. One v2 step per v1 step, so step indexes (and lint paths) stay the same.
//   click {text, selector}      -> click {selectors: [aria/t...] + [text/t...] + [css]}, extras in `keystand`
//   click {mints: true}         -> customStep keystand.mint
//   fill with {placeholders}    -> customStep keystand.fill;  a literal fill -> change
//   select                      -> customStep keystand.select
//   goto                        -> navigate
//   gmailCode                   -> customStep keystand.gmailCode (emailed verification code or link)
//   checkPerms                  -> customStep keystand.checkPerms (permission checkboxes from get --perm, engine 8)
//   readKey                     -> customStep keystand.readKey
// Written in the keystand spelling; v2 -> v1 also reads the old keyrack.* names and `keyrack` extras.
// v2ToV1 inverts it whenever a v2 recipe only uses these shapes (null otherwise: it needs the v2 engine).
// Pure: bundled into the extension too.
import { FORMAT_V2 } from "./types.ts";
import { extrasOf, stepName } from "./names.ts";
import { aria, parseAlt, text } from "./selectors.ts";
import { isObj, isStr, labelAlts, type Obj, STEP_KEYS } from "./lint_v1.ts";
import { canonical } from "../pyjson.ts";

const TEMPLATE = /\{(?:[A-Za-z_]+|date\+\d{1,4})\}/;
const EXTRA_KEYS = ["textRe", "pick", "expect", "capturePrompt", "optional", "onlyIf", "note"] as const;

function extras(st: Obj, keys: readonly string[] = EXTRA_KEYS): Obj | undefined {
  const o: Obj = {};
  for (const k of keys) if (k in st) o[k] = st[k];
  // Fields v1 doesn't know (recorder leftovers like `url`) are carried along so v2 lint still refuses them.
  const known = STEP_KEYS[st.action] ?? new Set();
  for (const k of Object.keys(st)) if (!known.has(k) && k !== "action") o[k] = st[k];
  return Object.keys(o).length ? o : undefined;
}

function css(sel: unknown): string[][] {
  return isStr(sel) && sel ? [[sel]] : [];
}

/** Selector alternatives for a v1 click: every text alternative as aria/, then as text/, then the CSS selector. */
export function clickSelectors(st: Obj): string[][] {
  const alts = labelAlts(st.text);
  return [...alts.map((t) => [aria(t)]), ...alts.map((t) => [text(t)]), ...css(st.selector)];
}

export function stepV1ToV2(st: Obj): Obj {
  switch (st.action) {
    case "click": {
      if (st.mints === true) {
        return {
          type: "customStep",
          name: "keystand.mint",
          parameters: { selectors: clickSelectors(st), ...extras(st) },
        };
      }
      const x = extras(st);
      return { type: "click", selectors: clickSelectors(st), ...(x ? { keystand: x } : {}) };
    }
    case "fill": {
      const note = extras(st, ["optional", "onlyIf", "note"]);
      if (isStr(st.value) && TEMPLATE.test(st.value)) {
        return {
          type: "customStep",
          name: "keystand.fill",
          parameters: { selectors: css(st.selector), value: st.value, ...note },
        };
      }
      return { type: "change", selectors: css(st.selector), value: st.value, ...(note ? { keystand: note } : {}) };
    }
    case "select": {
      const p: Obj = { selectors: css(st.selector), ...extras(st, ["option", "pick", "note"]) };
      return { type: "customStep", name: "keystand.select", parameters: p };
    }
    case "goto": {
      const note = extras(st, ["note"]);
      return { type: "navigate", url: st.url, ...(note ? { keystand: note } : {}) };
    }
    case "gmailCode": {
      const p: Obj = {};
      Object.assign(p, extras(st, ["from", "since", "u", "want", "timeout", "hosts", "note"]));
      return { type: "customStep", name: "keystand.gmailCode", parameters: p };
    }
    case "checkPerms": {
      const p: Obj = {};
      Object.assign(p, extras(st, ["scope", "note"]));
      return { type: "customStep", name: "keystand.checkPerms", parameters: p };
    }
    case "readKey": {
      const p: Obj = {};
      if ("prefix" in st) p.prefix = st.prefix;
      if (isStr(st.selector) && st.selector) p.selectors = css(st.selector);
      Object.assign(p, extras(st, ["from", "urlPrefix", "reveal", "existing", "note"]));
      return { type: "customStep", name: "keystand.readKey", parameters: p };
    }
  }
  throw new Error(`can't convert a step with action ${JSON.stringify(st.action)}`);
}

/** A v2 recipe from a v1 one: `format` first, the same metadata, converted steps. */
export function v1ToV2(r: Obj): Obj {
  const out: Obj = { format: FORMAT_V2 };
  for (const [k, v] of Object.entries(r)) out[k] = k === "steps" ? (v as Obj[]).map(stepV1ToV2) : v;
  return out;
}

// ---------- v2 -> v1 ----------
/** {text, selector} for v1 from a selector list, or null if the list uses anything v1 can't say. */
function textAndSelector(alts: unknown): { text?: string | string[]; selector?: string } | null {
  if (!Array.isArray(alts)) return null;
  const arias: string[] = [], texts: string[] = [], csss: string[] = [];
  for (const a of alts) {
    const p = parseAlt(a);
    if (p.chain || p.role) return null;
    if (p.kind === "aria") arias.push(p.value);
    else if (p.kind === "text") texts.push(p.value);
    else if (p.kind === "css") csss.push(p.value);
    else return null;
  }
  if (csss.length > 1 || (texts.length && canonical(texts) !== canonical(arias))) return null;
  const out: { text?: string | string[]; selector?: string } = {};
  if (arias.length) out.text = arias.length === 1 ? arias[0] : arias;
  if (csss.length) out.selector = csss[0];
  return out;
}

function onlyCss(alts: unknown): string | null | undefined {
  const ts = textAndSelector(alts);
  if (!ts || ts.text !== undefined) return undefined; // not representable
  return ts.selector ?? null;
}

export function stepV2ToV1(st: Obj): Obj | null {
  const ex = extrasOf(st);
  const k = isObj(ex) ? ex : {};
  if (st.type === "click") {
    const ts = textAndSelector(st.selectors);
    if (!ts) return null;
    return { action: "click", ...ts, ...k };
  }
  if (st.type === "navigate") return { action: "goto", url: st.url, ...k };
  if (st.type === "change") {
    const sel = onlyCss(st.selectors);
    return sel ? { action: "fill", selector: sel, value: st.value, ...k } : null;
  }
  if (st.type !== "customStep" || !isObj(st.parameters)) return null;
  const p = st.parameters;
  switch (stepName(st.name)) {
    case "keystand.mint": {
      const { selectors, ...rest } = p;
      const ts = textAndSelector(selectors);
      return ts ? { action: "click", ...ts, ...rest, mints: true } : null;
    }
    case "keystand.fill": {
      const sel = onlyCss(p.selectors);
      return sel
        ? {
          action: "fill",
          selector: sel,
          value: p.value,
          ...(p.optional !== undefined ? { optional: p.optional } : {}),
          ...(p.onlyIf !== undefined ? { onlyIf: p.onlyIf } : {}),
          ...(p.note !== undefined ? { note: p.note } : {}),
        }
        : null;
    }
    case "keystand.select": {
      const { selectors, ...rest } = p;
      const sel = onlyCss(selectors);
      return sel ? { action: "select", selector: sel, ...rest } : null;
    }
    case "keystand.gmailCode":
      return { action: "gmailCode", ...p };
    case "keystand.checkPerms":
      return { action: "checkPerms", ...p };
    case "keystand.readKey": {
      const { selectors, ...rest } = p;
      const out: Obj = { action: "readKey", ...rest };
      if (selectors !== undefined) {
        const sel = onlyCss(selectors);
        if (!sel) return null;
        out.selector = sel;
      }
      return out;
    }
  }
  return null;
}

/** A v1 recipe that runs the same as this v2 one on an engine <= 6, or null if it needs the v2 engine. */
export function v2ToV1(r: Obj): Obj | null {
  const out: Obj = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === "format" || k === "title") continue;
    if (k === "steps") {
      if (!Array.isArray(v)) return null;
      const steps = v.map((s) => isObj(s) ? stepV2ToV1(s) : null);
      if (steps.some((s) => s === null)) return null;
      out.steps = steps;
    } else out[k] = v;
  }
  return out;
}

/** v1 with engine no-ops removed: `selector: null` / `text: null` on steps (absent means the same). */
export function normalizeV1(r: Obj): Obj {
  const out = structuredClone(r);
  for (const st of Array.isArray(out.steps) ? out.steps : []) {
    if (!isObj(st)) continue;
    for (const k of ["selector", "text"]) if (st[k] === null) delete st[k];
  }
  return out;
}

/** True if converting to v2 and back gives the same recipe (up to normalizeV1 and key order). */
export function roundTrips(r: Obj): boolean {
  const back = v2ToV1(v1ToV2(r));
  return back !== null && canonical(back) === canonical(normalizeV1(r));
}
