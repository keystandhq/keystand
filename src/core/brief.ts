// Site briefs (docs/keystand-v2-plan.md §7.1): sourced facts about a provider's keys, `briefs/<site>.json`,
// format keystand.brief/1, or the old keyrack.brief/1 (schema/brief.v1.schema.json is the reference; this lint
// is authoritative). A brief holds
// facts, never steps: no steps, selectors or fill values anywhere, so it can never drive the browser. Shares the
// PII patterns with recipe lint. Pure.
import { DIGITS_RE, EMAIL_RE, KEY_RE, pyMatch, SITE_RE, UUID_RE } from "./patterns.ts";
import { isObj, isStr, type LintResult, type Obj } from "./recipe/lint_v1.ts";
import type { Registry } from "./recipe/lint_v2.ts";
import { classifyText } from "./injection.ts";

export const FORMAT_BRIEF = "keystand.brief/1";
/** The format briefs had before the 2026-12-06 rename (still accepted). */
export const OLD_FORMATS_BRIEF: readonly string[] = ["keyrack.brief/1"];
export const FACT_FIELDS = [
  "domains",
  "dashboard",
  "keyTypes",
  "keyFormat",
  "shownOnce",
  "perms",
  "expiry",
  "spendLimit",
  "envVars",
  "check",
  "revoke",
  "managementApi",
  "checkCost",
  "tos",
] as const;
const TOP = new Set(["format", "site", "name", "updated", "disagreements", "notes", ...FACT_FIELDS]);
const REQUIRED = ["format", "site", "name", "updated", "domains", "dashboard", "envVars"];
const FACT_KEYS = new Set(["value", "source", "fetchedAt", "confidence", "run", "note"]);
const CONFIDENCE = ["docs", "observed", "verified"];
/** Keys that would make a brief a recipe (or a way to type into a page). Refused anywhere in the tree. */
export const STEP_KEYS = new Set([
  "steps",
  "step",
  "selectors",
  "selector",
  "action",
  "actions",
  "fill",
  "fills",
  "click",
  "clicks",
  "customStep",
  "xpath",
  "css",
  "type",
  "startUrl",
]);
const SELECTOR_STR = /^(aria|text|xpath|pierce)\//;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;

export interface BriefOpts {
  registry?: Registry | null;
}

/** Hosts a brief may link to. With a registry entry for the site: its reviewed domains plus its `docs` hosts (the
 * brief's own host lists must fit inside them). Without one (a local brief): the brief's own lists. */
export function briefHosts(b: Obj, reg: Registry | null | undefined): string[] {
  const r = isStr(b.site) ? reg?.sites?.[b.site] : undefined;
  if (r) return [...(r.domains ?? []), ...(Array.isArray(r.docs) ? r.docs : [])].filter(isStr);
  const v = isObj(b.domains) && isObj(b.domains.value) ? b.domains.value : {};
  return [...(Array.isArray(v.official) ? v.official : []), ...(Array.isArray(v.docs) ? v.docs : [])].filter(isStr);
}

const hostOk = (h: string, hosts: string[]) => hosts.some((d) => h === d || h.endsWith("." + d));

export function lintBrief(b: unknown, site: string | null = null, o: BriefOpts = {}): LintResult {
  const E: string[] = [], W: string[] = [];
  if (!isObj(b)) return [["a brief must be a JSON object"], []];
  if (b.format !== FORMAT_BRIEF && !OLD_FORMATS_BRIEF.includes(b.format as string)) {
    E.push(`format: must be "${FORMAT_BRIEF}"`);
  }
  for (const k of REQUIRED) if (!(k in b)) E.push(`${k}: required`);
  for (const k of Object.keys(b)) if (!TOP.has(k)) E.push(`${k}: unknown field`);
  if (!isStr(b.site) || !pyMatch(SITE_RE, b.site)) E.push("site: lowercase letters, digits, - and _");
  else if (site && b.site !== site) E.push(`site: '${b.site}' doesn't match the file name '${site}'`);
  if ("updated" in b && !(isStr(b.updated) && DATE.test(b.updated))) E.push("updated: YYYY-MM-DD");
  if ("name" in b && !(isStr(b.name) && b.name.length <= 80)) E.push("name: a string of at most 80 characters");
  if ("notes" in b && !(isStr(b.notes) && b.notes.length <= 1000)) E.push("notes: a string of at most 1000 characters");
  const hosts = briefHosts(b, o.registry);
  const dv = isObj(b.domains) && isObj(b.domains.value) ? b.domains.value : null;
  if (!dv || !Array.isArray(dv.official) || !dv.official.length) E.push("domains.value.official: at least one host");
  const regEntry = isStr(b.site) ? o.registry?.sites?.[b.site] : undefined;
  if (o.registry && isStr(b.site) && !regEntry) {
    W.push(`site: ${b.site} is not in sites/registry.json (its URLs are checked against the brief's own hosts)`);
  }
  if (regEntry && dv) {
    for (const k of ["official", "docs"]) {
      for (const h of Array.isArray(dv[k]) ? dv[k] : []) {
        if (!isStr(h) || !hostOk(h, hosts)) {
          E.push(
            `domains.value.${k}: '${h}' is not under ${b.site}'s registered domains or docs hosts (sites/registry.json)`,
          );
        }
      }
    }
  }
  // facts
  for (const f of FACT_FIELDS) {
    if (!(f in b)) continue;
    const x = b[f];
    if (!isObj(x)) {
      E.push(`${f}: must be a fact {value, source, fetchedAt, confidence}`);
      continue;
    }
    for (const k of Object.keys(x)) if (!FACT_KEYS.has(k)) E.push(`${f}.${k}: unknown fact field`);
    for (const k of ["value", "source", "fetchedAt", "confidence"]) if (!(k in x)) E.push(`${f}.${k}: required`);
    if ("fetchedAt" in x && !(isStr(x.fetchedAt) && DATE.test(x.fetchedAt))) E.push(`${f}.fetchedAt: YYYY-MM-DD`);
    if ("confidence" in x && !CONFIDENCE.includes(x.confidence)) {
      E.push(`${f}.confidence: one of ${CONFIDENCE.join(", ")}`);
    }
    if (x.confidence === "observed" || x.confidence === "verified") {
      const run = x.run;
      const named = isObj(run) &&
        ((isStr(run.recipeHash) && HASH.test(run.recipeHash)) || (isStr(run.date) && DATE.test(run.date)));
      if (!named) E.push(`${f}.run: an ${x.confidence} fact names its run ({recipeHash} or {date}), never an account`);
    } else if ("run" in x) W.push(`${f}.run: only observed/verified facts name a run`);
    if (isObj(x.run)) {
      for (const k of Object.keys(x.run)) {
        if (!["recipeHash", "date"].includes(k)) {
          E.push(`${f}.run.${k}: a run is named by recipeHash or date only (never an account)`);
        }
      }
    }
  }
  if ("disagreements" in b) {
    if (!Array.isArray(b.disagreements)) E.push("disagreements: a list");
    else {
      b.disagreements.forEach((d: unknown, i: number) => {
        if (!isObj(d)) return E.push(`disagreements[${i}]: an object {field, docs, observed, at}`);
        for (const k of ["field", "docs", "observed", "at"]) {
          if (!(k in d)) E.push(`disagreements[${i}].${k}: required`);
        }
        for (const k of Object.keys(d)) {
          if (!["field", "docs", "observed", "at", "note"].includes(k)) {
            E.push(`disagreements[${i}].${k}: unknown field`);
          }
        }
        if ("at" in d && !(isStr(d.at) && DATE.test(d.at))) E.push(`disagreements[${i}].at: YYYY-MM-DD`);
        if (isStr(d.field) && !(FACT_FIELDS as readonly string[]).includes(d.field)) {
          W.push(`disagreements[${i}].field: '${d.field}' is not a brief field`);
        }
      });
    }
  }
  // the whole tree: no steps/selectors/fills, no PII, every URL https on the brief's hosts
  const walk = (v: unknown, p: string) => {
    if (isObj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (STEP_KEYS.has(k)) {
          E.push(`${p ? p + "." : ""}${k}: a brief holds facts, never steps, selectors or fill values`);
        }
        walk(x, p ? `${p}.${k}` : k);
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (isStr(v)) strRules(v, p);
  };
  const strRules = (s: string, p: string) => {
    if (SELECTOR_STR.test(s)) E.push(`${p}: looks like a selector; briefs hold no selectors`);
    // briefs are written from crawled docs: text that addresses an AI is a warning for the reviewer
    // (docs/research/prompt-injection.md; our own notes may name Keystand, so "tooling" is skipped)
    if (!/(?:^|\.)(?:source|fetchedAt|confidence|format|site|updated)$/.test(p)) {
      const cl = classifyText(s, { skip: ["tooling"] });
      if (cl.level === "strong") {
        W.push(`${p}: text addressed to an AI agent (${cl.hits.map((h) => h.id).join(", ")}); review before use`);
      }
    }
    if (EMAIL_RE.test(s)) E.push(`${p}: contains an email address`);
    const urls = [...s.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi)].map((m) => m[0]);
    const rest = urls.reduce((t, u) => t.replace(u, " "), s);
    if (KEY_RE.test(rest)) E.push(`${p}: contains key-like text (describe the format with a prefix and a regex)`);
    if (UUID_RE.test(rest)) E.push(`${p}: contains a UUID`);
    if (DIGITS_RE.test(rest)) E.push(`${p}: contains a long digit run`);
    for (const u of urls) {
      let url: URL;
      try {
        url = new URL(u);
      } catch {
        E.push(`${p}: unparseable URL`);
        continue;
      }
      if (url.protocol !== "https:") E.push(`${p}: URLs must be https (${url.protocol}//${url.hostname})`);
      else if (url.username || url.password) E.push(`${p}: no user info in URLs`);
      else if (!hostOk(url.hostname.toLowerCase(), hosts)) {
        E.push(`${p}: ${url.hostname} is not one of the brief's domains or the site's registered docs hosts`);
      }
      const path = decodeURIComponent(url.pathname.replace(/%(?![0-9a-f]{2})/gi, "%25"));
      if (EMAIL_RE.test(path) || KEY_RE.test(path.replace(/[/_.-]/g, " ").replace(/\s+/g, " ")) || UUID_RE.test(path)) {
        E.push(`${p}: the URL path carries personal or key-like text`);
      }
    }
  };
  walk(b, "");
  return [E, W];
}
