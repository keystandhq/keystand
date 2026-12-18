// Recipe lint, format v2 (docs/keystand-v2-plan.md §3): v1's metadata rules (shared code, same messages),
// rules for Recorder steps and keystand.* custom steps (old keyrack.* names still accepted), plus the new trust
// rules: the domain registry, risky pages and key-risk warnings. The new rules also run on v1 recipes with `strict`.
// Pure: bundled into the extension too.
import {
  apiStepsRules,
  capturePromptRule,
  type Ctx,
  existingRule,
  fillValueRules,
  isInt,
  isObj,
  isStr,
  labelAlts,
  labelProblem,
  lintHead,
  type LintResult,
  lintTail,
  lintV1,
  mintOrderRules,
  needUrl,
  noExpiry,
  type Obj,
  onlyIfProblem,
  onlyIfRule,
  optionalRule,
  permsScopeProblem,
  pickRule,
  plen,
  readKeyRules,
  regexProblem,
  REQUIRED_V1,
  TOP_KEYS,
  truthy,
  wordRules,
} from "./lint_v1.ts";
import { inPreferredOrder, parseAlt } from "./selectors.ts";
import { DATE_PLUS_RE_G, findAll, HOST_RE, PLACEHOLDER_RE } from "../patterns.ts";
import { codePointCompare } from "../pyjson.ts";
import { hostUnder } from "../pyurl.ts";
import { FORMAT_V2, isV2 } from "./types.ts";
import { EXTRAS, extrasKey, extrasOf, isFormatV2, isStep, OLD_EXTRAS, stepName } from "./names.ts";

export const TOP_KEYS_V2 = new Set([...TOP_KEYS, "format", "title"]);
const COMMON = ["type", "target", "frame", "timeout", "assertedEvents", EXTRAS, OLD_EXTRAS];
const SEL = ["selectors"];
const OFFSETS = ["offsetX", "offsetY", "button", "deviceType", "duration"];
export const STEP_KEYS_V2: Record<string, Set<string>> = {
  navigate: new Set([...COMMON, "url"]),
  click: new Set([...COMMON, ...SEL, ...OFFSETS]),
  doubleClick: new Set([...COMMON, ...SEL, ...OFFSETS]),
  hover: new Set([...COMMON, ...SEL]),
  change: new Set([...COMMON, ...SEL, "value"]),
  keyDown: new Set([...COMMON, "key"]),
  keyUp: new Set([...COMMON, "key"]),
  scroll: new Set([...COMMON, ...SEL, "x", "y"]),
  waitForElement: new Set([...COMMON, ...SEL, "operator", "count", "visible"]),
  setViewport: new Set([...COMMON, "width", "height", "deviceScaleFactor", "isMobile", "hasTouch", "isLandscape"]),
  customStep: new Set(["type", "name", "parameters", "target", "timeout"]),
};
const STEP_TYPES = Object.keys(STEP_KEYS_V2).sort(codePointCompare);
export const EXTRA_KEYS = new Set(["note", "pick", "textRe", "expect", "optional", "onlyIf"]);
export const CUSTOM_PARAMS: Record<string, Set<string>> = {
  "keystand.mint": new Set(["selectors", "textRe", "pick", "expect", "capturePrompt", "note"]),
  "keystand.readKey": new Set(["prefix", "selectors", "from", "urlPrefix", "reveal", "existing", "note"]),
  "keystand.fill": new Set(["selectors", "value", "optional", "onlyIf", "note"]),
  "keystand.select": new Set(["selectors", "option", "pick", "note"]),
  "keystand.gmailCode": new Set(["from", "since", "u", "want", "timeout", "hosts", "note"]),
  "keystand.checkPerms": new Set(["scope", "note"]),
};
const CLICKS = new Set(["click", "doubleClick"]);

// ---------- the new trust rules ----------
export interface Registry {
  format?: number;
  sites: Record<string, { domains: string[]; reviewed?: string; evidence?: string[]; docs?: string[] }>;
}
export type Tier = "local" | "community" | "verified";

export interface V2Opts {
  registry?: Registry | null;
  tier?: Tier;
}

// Pages a mint flow must never touch (they belong to account admin, money or ownership). Revoke is exempt.
export const RISKY_RE =
  /(?<![\p{L}\p{N}_])(?:members?|invite[sd]?|invitations?|billing|payments?|invoices?|subscriptions?|upgrade|webhooks?|ownership|transfer|sso|saml|audit[- ]?logs?|danger[- ]?zone|delete[- ]account)(?![\p{L}\p{N}_])/iu;
const ADMIN_RE = /(?<![\p{L}\p{N}_])(?:admin(?:istrator)?|full access|all permissions|owner|root)(?![\p{L}\p{N}_])/iu;

function urlPath(u: string): string {
  const m = u.match(/^[a-z]+:\/\/[^/?#]*([^#]*)/i);
  return decodeURIComponent((m ? m[1] : u).replace(/%(?![0-9a-f]{2})/gi, "%25"));
}

export function registryRules(c: Ctx, reg: Registry | null | undefined, tier: Tier): void {
  const site = c.r.site;
  if (!reg || !isStr(site)) return;
  const entry = reg.sites?.[site];
  if (!entry) {
    const msg = `site: ${site} is not in sites/registry.json`;
    if (tier === "local") c.W.push(msg + " (fine for your own recipes; shared ones need a reviewed entry)");
    else c.E.push(msg + " (shared recipes need a reviewed registry entry)");
    return;
  }
  for (const d of c.doms) {
    if (!entry.domains.some((o) => hostUnder(d, o))) { // a multi-tenant root covers only itself (pyurl.ts)
      c.E.push(
        `domains: '${d}' is not an official domain of ${site} (sites/registry.json lists ${entry.domains.join(", ")})`,
      );
    }
  }
}

/** [path, url] for every page the recipe visits outside revoke. */
function visitedUrls(r: Obj): [string, string][] {
  const out: [string, string][] = [];
  for (const k of ["startUrl", "keysPage"]) if (isStr(r[k])) out.push([k, r[k]]);
  if (isObj(r.account) && isStr(r.account.page)) out.push(["account.page", r.account.page]);
  (Array.isArray(r.steps) ? r.steps : []).forEach((s: unknown, i: number) => {
    if (isObj(s) && isStr(s.url) && (s.type === "navigate" || s.action === "goto")) {
      out.push([`steps[${i}].url`, s.url]);
    }
  });
  return out;
}

/** [path, text] for every word a step clicks or chooses (v1 and v2). */
export function stepWords(r: Obj): [string, string][] {
  const out: [string, string][] = [];
  (Array.isArray(r.steps) ? r.steps : []).forEach((s: unknown, i: number) => {
    if (!isObj(s)) return;
    const p = `steps[${i}]`;
    if ("action" in s) {
      for (const t of labelAlts(s.text)) out.push([`${p}.text`, t]);
      for (const t of labelAlts(s.option)) out.push([`${p}.option`, t]);
      if (isStr(s.textRe)) out.push([`${p}.textRe`, s.textRe]);
      return;
    }
    const holder = s.type === "customStep" && isObj(s.parameters) ? s.parameters : s;
    const base = holder === s ? p : `${p}.parameters`;
    const sels = Array.isArray(holder.selectors) ? holder.selectors : [];
    sels.forEach((a: unknown, j: number) => {
      if (!isStr(a) && !Array.isArray(a)) return;
      const ps = parseAlt(a as string | string[]);
      if (ps.kind === "aria" || ps.kind === "text") out.push([`${base}.selectors[${j}]`, ps.value]);
    });
    for (const t of labelAlts(holder.option)) out.push([`${base}.option`, t]);
    const ex = extrasOf(s);
    const x = isObj(ex) ? ex : holder;
    if (isStr(x.textRe)) out.push([`${base}.textRe`, x.textRe]);
  });
  return out;
}

export function riskRules(c: Ctx): void {
  const r = c.r;
  for (const [p, u] of visitedUrls(r)) {
    const m = urlPath(u).match(RISKY_RE);
    if (m) c.E.push(`${p}: visits a risky page ('${m[0]}': members, billing, webhooks, ownership...) outside revoke`);
  }
  for (const [p, t] of stepWords(r)) {
    const m = t.match(RISKY_RE);
    if (m) c.E.push(`${p}: risky wording ('${t}') outside revoke`);
  }
  const fills = JSON.stringify(r.steps ?? []);
  if (!isObj(r.expiry) && !findAll(DATE_PLUS_RE_G, fills).length) {
    c.W.push(
      "expiry: keys made by this recipe don't expire as far as Keystand knows; prefer an expiry (expiry.days or a {date+N} fill)",
    );
  }
  const perms = Array.isArray(r.perms) ? r.perms : [];
  if (perms.some((p: unknown) => isStr(p) && (p === "*" || /(^|:)admin$/.test(p)))) {
    c.W.push("perms: admin-level key; prefer the least privilege the site offers");
  }
  for (const [p, t] of stepWords(r)) {
    if (ADMIN_RE.test(t)) {
      c.W.push(`${p}: chooses '${t}', which looks admin-level; prefer the least privilege the site offers`);
    }
  }
}

// One account's own org / project / workspace slug baked into a URL (/orgs/acme-x1y2/, /project/janes-project/,
// /jane_workspace/~/settings, /jane/-/settings): it works for the person who learned the recipe and nobody else, and
// it is personal data in a shared library. Seen in learned recipes four times by 2026-12-12 (trigger-dev, e2b,
// composio, logfire). A warning for your own recipes (it is right for you); an error for community/verified ones.
const SCOPE_SEG = /^(?:orgs?|organi[sz]ations?|projects?|teams?|workspaces?|tenants?|namespaces?|spaces?)$/i;
const GENERIC_SEG =
  /^(?:-|~|_|me|current|default|personal|new|all|list|select|settings|general|overview|api|api[-_]?keys?|keys?|tokens?|access[-_]?tokens?|credentials?|secrets?|security|developers?|integrations?|members|usage|dashboard|home|manage|create)$/i;
const NAMED_SCOPE_SEG =
  /^(?!(?:my|default|personal|your|new)[-_])[\p{L}\p{N}][\p{L}\p{N}._-]*[-_](?:workspace|projects?|team|org)$/iu;

/** [path, segment] for each path segment of a page the recipe opens that looks like one account's own org / project
 * slug. API URLs (check, account) are left out: `/v2/team/credit-usage` is an endpoint, not a slug. */
export function personalSlugs(r: Obj): [string, string][] {
  const out: [string, string][] = [];
  for (const [p, u] of visitedUrls(r)) {
    const segs = urlPath(u).split(/[?#]/)[0].split("/").filter(Boolean);
    segs.forEach((s, i) => {
      if (/^\{scope:/.test(s) || s.startsWith("$")) return;
      const prev = segs[i - 1], next = segs[i + 1];
      const afterScope = prev !== undefined && SCOPE_SEG.test(prev) && !GENERIC_SEG.test(s) && !SCOPE_SEG.test(s);
      const beforeDelim = (next === "-" || next === "~") && !GENERIC_SEG.test(s) && !SCOPE_SEG.test(s);
      if (afterScope || beforeDelim || NAMED_SCOPE_SEG.test(s)) {
        if (!out.some(([q, t]) => q === p && t === s)) out.push([p, s]);
      }
    });
  }
  return out;
}

export function personalSlugRules(c: Ctx, tier: Tier): void {
  for (const [p, s] of personalSlugs(c.r)) {
    const msg = `${p}: '${s}' looks like one account's own org/project/workspace name; other users have a different ` +
      "one. Start from a page every account has and pick the org/project with a click step ({scope:NAME} for the " +
      "user's own)";
    if (tier === "local") c.W.push(msg);
    else c.E.push(msg);
  }
}

// ---------- v2 steps ----------
// {scope:NAME} (G25): the user's own org/project, filled from --scope at run time (src/core/scope.ts). Allowed only
// in the aria/ and text/ alternatives of a click or keystand.mint (a click target, never typed or a CSS selector).
const SCOPE_ANY = /\{scope:/;
const SCOPE_OK = /\{scope:[a-z][a-z0-9_]{0,31}(?:\|[^{}|]{1,40})?\}/g;

function selectorRules(c: Ctx, p: string, alts: unknown, required: boolean, scopeOk = false): void {
  if (alts === undefined) {
    if (required) c.E.push(`${p}.selectors: required`);
    return;
  }
  if (!Array.isArray(alts) || alts.length > 8) {
    c.E.push(`${p}.selectors: a list of up to 8 alternatives`);
    return;
  }
  if (required && !alts.length) c.E.push(`${p}.selectors: at least one alternative`);
  alts.forEach((a, j) => {
    const parts = Array.isArray(a) ? a : [a];
    if (!parts.length || parts.length > 4 || !parts.every((x) => isStr(x) && plen(x) > 0 && plen(x) <= 200)) {
      c.E.push(
        `${p}.selectors[${j}]: a selector string, or a list of 1-4 (shadow DOM / frame chain), each 1-200 characters`,
      );
      return;
    }
    const ps = parseAlt(a);
    if (SCOPE_ANY.test(ps.value)) {
      if (!scopeOk || (ps.kind !== "aria" && ps.kind !== "text")) {
        c.E.push(`${p}.selectors[${j}]: {scope:NAME} only in the aria/ or text/ alternatives of a click`);
      } else if (SCOPE_ANY.test(ps.value.replace(SCOPE_OK, ""))) {
        c.E.push(`${p}.selectors[${j}]: {scope:NAME} names are lowercase letters, digits and _ (like {scope:project})`);
      }
    }
    if (ps.kind === "aria" || ps.kind === "text") {
      if (!ps.value.trim()) c.E.push(`${p}.selectors[${j}]: empty ${ps.kind} name`);
      wordRules(c, [[`${p}.selectors[${j}]`, ps.value]], () => false);
    } else {
      wordRules(c, [[`${p}.selectors[${j}]`, ps.value]], () => true);
      if (/\[[^\]]*[*^$|~]?=\s*['"]?[^\]'"]{20,}/u.test(ps.value)) {
        c.E.push(`${p}.selectors[${j}]: attribute values must be short (no per-account values)`);
      }
    }
  });
  if (Array.isArray(alts) && alts.every((a) => isStr(a) || Array.isArray(a)) && !inPreferredOrder(alts)) {
    c.E.push(`${p}.selectors: put aria/ alternatives first, then text/, then CSS/xpath`);
  }
}

function extrasRules(c: Ctx, p: string, x: Obj, allowed: Set<string>): void {
  for (const k of Object.keys(x).filter((k) => !allowed.has(k)).sort(codePointCompare)) {
    c.E.push(`${p}: unknown field '${k}'`);
  }
  if ("textRe" in x) {
    const prob = regexProblem(x.textRe);
    if (prob) c.E.push(`${p}.textRe: ${prob}`);
  }
  pickRule(c, p, x);
  if ("expect" in x && !(isStr(x.expect) && plen(x.expect) > 0 && plen(x.expect) <= 200)) {
    c.E.push(`${p}.expect: a CSS selector (1-200 characters)`);
  }
  if ("note" in x && !isStr(x.note)) c.E.push(`${p}.note: must be a string`);
  if ("onlyIf" in x) {
    const prob = onlyIfProblem(x.onlyIf);
    if (prob) c.E.push(`${p}.onlyIf: ${prob}`);
  }
}

function lintStepsV2(c: Ctx): void {
  const { r, E } = c;
  let steps = r.steps;
  const isApi = r.kind === "api";
  if (!Array.isArray(steps) || (!steps.length && !isApi)) {
    // a kind: "api" recipe has no browser steps: its mint is the apiSteps POST the helper runs
    E.push("steps: must be a non-empty list");
    steps = [];
  }
  const mints: number[] = [], reads: number[] = [], optionals: number[] = [], onlyIfs: number[] = [];
  steps.forEach((st: unknown, i: number) => {
    const p = `steps[${i}]`;
    if (!isObj(st) || !isStr(st.type) || !Object.hasOwn(STEP_KEYS_V2, st.type)) {
      E.push(`${p}: type must be one of [${STEP_TYPES.map((t) => `'${t}'`).join(", ")}]`);
      return;
    }
    const t: string = st.type;
    for (const k of Object.keys(st).filter((k) => !STEP_KEYS_V2[t].has(k)).sort(codePointCompare)) {
      E.push(`${p}: unknown field '${k}' for ${t}`);
    }
    if ("timeout" in st && !(isInt(st.timeout) && st.timeout >= 0 && st.timeout <= 120000)) {
      E.push(`${p}.timeout: 0-120000 ms`);
    }
    const xn = extrasKey(st); // `keystand`, or the old `keyrack` when only that is there
    if (t !== "customStep") {
      if (EXTRAS in st && OLD_EXTRAS in st) E.push(`${p}: give ${EXTRAS} or the old ${OLD_EXTRAS}, not both`);
      const x = extrasOf(st);
      if (x !== undefined) {
        if (!isObj(x)) E.push(`${p}.${xn}: must be an object`);
        else extrasRules(c, `${p}.${xn}`, x, EXTRA_KEYS);
      }
    }
    const xk: Obj = isObj(extrasOf(st)) ? extrasOf(st) : {};
    // engine 13: a first-time setup step (click, change, keystand.fill), skipped when its control isn't there
    const opt = t === "customStep"
      ? (isObj(st.parameters) && stepName(st.name) === "keystand.fill" ? st.parameters : null)
      : xk;
    if (t !== "customStep" && "optional" in xk && !["click", "change"].includes(t)) {
      E.push(`${p}.${xn}.optional: only a click, change or keystand.fill step may be optional`);
    } else if (opt && "optional" in opt) {
      if (opt.optional !== true) E.push(`${p}: optional must be true (or absent)`);
      else optionals.push(i);
    }
    // engine 14: a click, change or keystand.fill that runs only while the page says one of the phrases
    if (opt && "onlyIf" in opt) {
      if (t !== "customStep" && !["click", "change"].includes(t)) {
        E.push(`${p}.${xn}.onlyIf: only a click, change or keystand.fill step may be conditional`);
      } else if (t === "customStep") {
        const prob = onlyIfProblem(opt.onlyIf);
        if (prob) E.push(`${p}.parameters.onlyIf: ${prob}`);
        else onlyIfs.push(i);
      } else if (!onlyIfProblem(opt.onlyIf)) onlyIfs.push(i);
    }
    switch (t) {
      case "navigate":
        needUrl(c, `${p}.url`, st.url);
        break;
      case "click":
      case "doubleClick":
        selectorRules(c, p, st.selectors, !truthy(xk.textRe), true);
        break;
      case "hover":
      case "waitForElement":
        selectorRules(c, p, st.selectors, true);
        break;
      case "scroll":
        selectorRules(c, p, st.selectors, false);
        break;
      case "change":
        selectorRules(c, p, st.selectors, true);
        if (isStr(st.value) && PLACEHOLDER_RE.test(st.value.replace(DATE_PLUS_RE_G, "{x}"))) {
          E.push(`${p}.value: templated values ({label}, {date}, {date+N}) go in a keystand.fill step`);
        } else fillValueRules(c, p, st.value);
        if (isStr(st.value) && noExpiry(st.value)) {
          c.W.push(`${p}.value: '${st.value}' looks like no expiry / no limit`);
        }
        break;
      case "keyDown":
      case "keyUp":
        if (!(isStr(st.key) && plen(st.key) > 0 && plen(st.key) <= 32)) {
          E.push(`${p}.key: a key name (1-32 characters)`);
        }
        break;
      case "customStep": {
        const name = stepName(st.name); // keyrack.* (before the rename) reads as keystand.*
        if (!isStr(name) || !Object.hasOwn(CUSTOM_PARAMS, name)) {
          E.push(`${p}.name: one of ${Object.keys(CUSTOM_PARAMS).map((n) => `'${n}'`).join(", ")}`);
          return;
        }
        const pp = `${p}.parameters`;
        const prm = st.parameters;
        if (!isObj(prm)) {
          E.push(`${pp}: must be an object`);
          return;
        }
        extrasRules(c, pp, prm, CUSTOM_PARAMS[name]);
        if (name === "keystand.mint") {
          mints.push(i);
          selectorRules(c, pp, prm.selectors, !truthy(prm.textRe), true);
          if ("capturePrompt" in prm) capturePromptRule(c, pp, prm.capturePrompt, true);
        } else if (name === "keystand.readKey") {
          reads.push(i);
          if ("prefix" in prm && prm.prefix !== null && !isStr(prm.prefix)) {
            E.push(`${pp}.prefix: must be a string or null`);
          }
          selectorRules(c, pp, prm.selectors, false);
          readKeyRules(c, pp, prm);
        } else if (name === "keystand.fill") {
          selectorRules(c, pp, prm.selectors, true);
          fillValueRules(c, pp, prm.value);
          if (isStr(prm.value) && noExpiry(prm.value)) {
            c.W.push(`${pp}.value: '${prm.value}' looks like no expiry / no limit`);
          }
        } else if (name === "keystand.select") {
          selectorRules(c, pp, prm.selectors, true);
          if (prm.option !== undefined && prm.option !== null) {
            const prob = labelProblem(prm.option);
            if (prob) E.push(`${pp}.option: ${prob}`);
            wordRules(c, labelAlts(prm.option).map((o): [string, string] => [`${pp}.option`, o]), () => false);
          } else if (!("pick" in prm)) E.push(`${pp}: keystand.select needs an option or a pick`);
        } else if (name === "keystand.checkPerms") {
          const prob = "scope" in prm ? permsScopeProblem(prm.scope) : null;
          if (prob) E.push(`${pp}.scope: ${prob}`);
        } else if (name === "keystand.gmailCode") {
          if ("from" in prm && prm.from !== null && (!isStr(prm.from) || plen(prm.from) > 120)) {
            E.push(`${pp}.from: a sender fragment (1-120 characters) or null`);
          }
          for (const [k, lo, hi] of [["since", 1, 120], ["u", 0, 9], ["timeout", 5000, 60000]] as const) {
            if (k in prm && !(isInt(prm[k]) && prm[k] >= lo && prm[k] <= hi)) {
              E.push(`${pp}.${k}: needs ${lo}-${hi}`);
            }
          }
          if ("want" in prm && prm.want !== "code" && prm.want !== "link") E.push(`${pp}.want: "code" or "link"`);
          if ("hosts" in prm) {
            const hs = prm.hosts;
            if (!Array.isArray(hs) || !hs.length || hs.length > 8 || !hs.every((h) => isStr(h) && HOST_RE.test(h))) {
              E.push(`${pp}.hosts: 1-8 hostnames the emailed link may be opened on`);
            } else if (prm.want !== "link") {
              c.W.push(`${pp}.hosts: only used with want: "link"`);
            }
          }
          c.W.push(
            `${pp}: reads the profile's own inbox for an emailed code/link — that Chrome profile must be signed in to Gmail`,
          );
        }
        break;
      }
    }
    if (isStr(xk.textRe) || (t === "customStep" && isObj(st.parameters) && isStr(st.parameters.textRe))) {
      const where = t === "customStep" ? `${p}.parameters.textRe` : `${p}.${xn}.textRe`;
      wordRules(c, [[where, t === "customStep" ? st.parameters.textRe : xk.textRe]], () => false);
    }
  });
  mintOrderRules(c, mints, reads, steps.length, (i) => {
    const s = steps[i];
    if (!isObj(s)) return null;
    return CLICKS.has(s.type) || isStep(s, "mint");
  }, isApi);
  optionalRule(c, optionals, mints);
  onlyIfRule(c, onlyIfs, mints);
  if (reads.length === 1 && mints.length === 1) {
    const rp = (steps[reads[0]] as Obj).parameters as Obj, mp = (steps[mints[0]] as Obj).parameters as Obj;
    const words = [
      ...(Array.isArray(mp.selectors) ? mp.selectors.flat().map((a: unknown) => String(a)) : []),
      ...(isStr(mp.textRe) ? [mp.textRe] : []),
    ];
    const hasSel = Array.isArray(rp.selectors) && rp.selectors.length > 0;
    existingRule(c, `steps[${reads[0]}].parameters`, rp, hasSel, mp.capturePrompt === true, words);
  }
}

/** (errors, warnings) for one v2 recipe. */
export function lintV2(r: unknown, site: string | null = null, opts: V2Opts = {}): LintResult {
  if (!isObj(r)) return [["recipe is not a JSON object"], []];
  const c = lintHead(r, site, TOP_KEYS_V2, ["format", ...REQUIRED_V1]);
  if (!isFormatV2(r.format)) c.E.push(`format: must be "${FORMAT_V2}"`);
  if ("title" in r && !(isStr(r.title) && plen(r.title) <= 200)) c.E.push("title: a string of up to 200 characters");
  lintStepsV2(c);
  apiStepsRules(c);
  lintTail(c);
  if (opts.registry !== undefined) registryRules(c, opts.registry, opts.tier ?? "local");
  riskRules(c);
  personalSlugRules(c, opts.tier ?? "local");
  return [c.E, c.W];
}

/** Lint either format. v1 keeps Python's exact rules unless `strict` adds the trust rules. */
export function lintAny(r: unknown, site: string | null = null, opts: V2Opts & { strict?: boolean } = {}): LintResult {
  if (isV2(r)) return lintV2(r, site, opts);
  const [E, W] = lintV1(r, site);
  if (!isObj(r)) return [E, W];
  const c: Ctx = { r, E, W, doms: Array.isArray(r.domains) ? r.domains.filter(isStr) : [] };
  if (opts.strict) {
    if (opts.registry !== undefined) registryRules(c, opts.registry, opts.tier ?? "local");
    riskRules(c);
  }
  personalSlugRules(c, opts.tier ?? "local"); // a warning at the local tier, so the library lint shows it too
  return [E, W];
}
