// The share scrubber (scrub_recipe() in keystand-py and extension/scrub.js; same fixtures in
// tests/fixtures/scrub). Keeps the structure (steps, selectors, button text) and drops or masks anything
// personal. v2 recipes (written in the keystand spelling, whatever they came in) get the same treatment for their selectors and custom-step parameters.
// Pure: bundled into the extension too.
import { maskRe, PLACEHOLDER_RE_G } from "./patterns.ts";
import { isObj, isStr, type Obj, safeLiteral, STEP_KEYS } from "./recipe/lint_v1.ts";
import { CUSTOM_PARAMS, STEP_KEYS_V2 } from "./recipe/lint_v2.ts";
import { FORMAT_V2 } from "./recipe/types.ts";
import { isFormatV2, modernStep } from "./recipe/names.ts";

const SCRUB_EMAIL_RE = /[A-Za-z0-9_.+-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g;
const SCRUB_UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
const SCRUB_DIGITS_RE = /[0-9]{8,}/g;
export const SHARE_KEYS = [
  "site",
  "domains",
  "envVar",
  "startUrl",
  "keysPage",
  "loginPatterns",
  "steps",
  "check",
  "revoke",
  "account",
  "learnedBy",
  "learnedAt",
  "verified",
  "loginCookie",
  "reauthPatterns",
  "expiry",
  "perms",
  "permsAllowed", // engine 8: a shared checkPerms step needs its label list
];
const SUB_KEYS: Record<string, string[]> = {
  check: ["url", "header", "value", "method", "body", "bodyType"], // bodyType: form vs json - data, no secret
  revoke: [
    "rowButton",
    "rowButtonSelector",
    "rowText",
    "menuItem",
    "confirmButton",
    "confirmType",
    "nativeConfirm",
    "openVia",
    "rowOpen",
    "after",
  ],
  account: ["page", "url", "field"],
  expiry: ["days"],
};

const pick = (o: Obj, keys: Iterable<string>) => {
  const ks = new Set(keys);
  return Object.fromEntries(Object.entries(o).filter(([k]) => ks.has(k)));
};
const fillOk = (v: unknown) => isStr(v) && safeLiteral(v.replace(PLACEHOLDER_RE_G, ""));

export const scrubStr = (s: string) =>
  s.replace(SCRUB_EMAIL_RE, "[email]").replace(SCRUB_UUID_RE, "[id]").replace(maskRe(), "[key]")
    .replace(SCRUB_DIGITS_RE, "[digits]");

export function scrubDeep(x: unknown): unknown {
  if (isStr(x)) return scrubStr(x);
  if (Array.isArray(x)) return x.map(scrubDeep);
  if (isObj(x)) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, scrubDeep(v)]));
  return x;
}

function stepsV1(v: unknown): Obj[] {
  const out: Obj[] = [];
  for (const s of Array.isArray(v) ? v : []) {
    if (!isObj(s) || !isStr(s.action) || !Object.hasOwn(STEP_KEYS, s.action)) continue;
    const t = pick(s, [...STEP_KEYS[s.action]].filter((k) => k !== "note"));
    if (t.action === "fill" && !fillOk(t.value)) t.value = "{label}";
    out.push(t);
  }
  return out;
}

function stepsV2(v: unknown): Obj[] {
  const out: Obj[] = [];
  for (const s of Array.isArray(v) ? v : []) {
    if (!isObj(s) || !isStr(s.type) || !Object.hasOwn(STEP_KEYS_V2, s.type)) continue;
    let t = pick(modernStep(s), STEP_KEYS_V2[s.type]);
    delete t.keyrack; // the old extras field: modernStep renamed it unless a `keystand` one was there too
    if (isObj(t.keystand)) {
      const { note: _n, ...rest } = t.keystand;
      if (Object.keys(rest).length) t.keystand = rest;
      else delete t.keystand;
    }
    if (t.type === "customStep") {
      if (!isStr(t.name) || !Object.hasOwn(CUSTOM_PARAMS, t.name) || !isObj(t.parameters)) continue;
      t.parameters = pick(t.parameters, [...CUSTOM_PARAMS[t.name]].filter((k) => k !== "note"));
      if (t.name === "keystand.fill" && !fillOk(t.parameters.value)) t.parameters.value = "{label}";
    } else if (t.type === "change" && !fillOk(t.value)) {
      // a personal literal: share it as a templated fill instead
      t = { type: "customStep", name: "keystand.fill", parameters: { selectors: t.selectors, value: "{label}" } };
    }
    out.push(t);
  }
  return out;
}

/** A copy of a recipe (v1 or v2) that is safe to share. */
export function scrubRecipe(r: unknown): Obj {
  const src: Obj = isObj(r) ? r : {};
  const v2 = isFormatV2(src.format);
  const out: Obj = {};
  if (v2) {
    out.format = FORMAT_V2;
    if (isStr(src.title)) out.title = src.title;
  }
  for (const k of SHARE_KEYS) {
    if (!(k in src)) continue;
    let v = src[k];
    if (k === "steps") v = v2 ? stepsV2(v) : stepsV1(v);
    else if (SUB_KEYS[k] && isObj(v)) {
      v = pick(v, SUB_KEYS[k]);
      if (k === "account" && !Object.keys(v).length) continue;
    } else if (k === "verified" && isObj(v)) {
      v = Object.fromEntries(
        Object.entries(pick(v, ["level", "at"])).map(([kk, vv]) => [kk, kk === "at" ? String(vv).slice(0, 10) : vv]),
      );
    } else if (k === "learnedAt") v = String(v).slice(0, 10);
    out[k] = v;
  }
  if (!("learnedBy" in out)) out.learnedBy = "human";
  return scrubDeep(out) as Obj;
}
