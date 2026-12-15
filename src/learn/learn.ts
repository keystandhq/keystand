// Learning by recording and self-healing (docs/keystand-v2-plan.md §4, Phase 3). Pure: the helper
// (src/helper/server.ts) owns the sessions, the extension does the clicking; this module turns what happened into
// v2 recipe steps, builds the recipe at `learn finish`, and rewrites a step after a heal.
//
//   - each SUCCESSFUL ref action becomes one v2 step carrying that element's selector alternatives as the snapshot
//     computed them (aria role+name first, then text, then CSS); alternatives lint would refuse are dropped;
//   - fills are templated: the session label -> {label}, today -> {date}, today+N -> {date+N}; any other literal
//     must pass the fill rules (no @, URL, domain, key-like text or long digit run) and is recorded as `change`;
//   - the agent never writes the recipe: buildRecipe makes it from the recorded steps and the site brief's priors
//     (keys page, key prefix for readKey, check endpoint, env var);
//   - a heal puts the agent's new selectors first and keeps the old alternatives after them; learnedBy becomes
//     agent and verified.level drops to canary until a full run.
// deno-lint-ignore-file no-explicit-any
import { EMAIL_RE, ENVVAR_RE, KEY_RE, UUID_RE } from "../core/patterns.ts";
import { fillProblem } from "../core/fillrules.ts";
import { inPreferredOrder, parseAlt } from "../core/recipe/selectors.ts";
import { FORMAT_V2 } from "../core/recipe/types.ts";
import { isStep } from "../core/recipe/names.ts";
import { RISKY_RE } from "../core/recipe/lint_v2.ts";
import { mintLikeClick } from "../core/mintgate.ts";
import { SENDER_DOMAIN_RE } from "../core/signin.ts";
import { type Obj } from "./hooks.ts";

export interface RefInfo {
  role?: string;
  name?: string;
  selectors?: unknown;
}

export interface Priors {
  keysPage: string | null;
  prefix: string | null;
  check: Obj | null; // recipe-format check {url, header, value, method?}
  envVar: string | null;
  docs: string | null;
}

export interface LearnState {
  schema: "keystand.learn/1";
  site: string;
  domains: string[];
  startUrl: string | null;
  priors: Priors;
  steps: Obj[];
  minted: boolean; // the mint click happened
  keySeen: boolean; // readKey found a key after it
  // the recorded mint made nothing the extension could see: no key read, no key-like text, no new row (learn undo may
  // then drop it)
  mintEmpty?: boolean;
  // the page the mint ran on, as a keys page a recipe can keep (keysPageFrom); used when the brief names none
  mintPage?: string;
  // the emailed sign-in code's sender domain `keystand signin` found by itself: the recipe's signIn.emailCode.from
  emailFrom?: string;
  startedAt: string;
}

const plen = (s: string) => [...s].length;

// A CSS path made only of tag names and :nth-of-type positions (`div:nth-of-type(3) > button`), optionally under an
// app root id (#root, #__next): it names a position, not the control, so after a redesign it can match a different
// element. Kept only when it is all an element has (an icon-only control with no name, text or stable attribute).
const POS_PART = /^[a-z][a-z0-9-]*(?::nth-of-type\(\d{1,3}\))?$/i;
const APP_ROOT_ID = /^#(?:root|app|__next|__nuxt|main|content|page|layout|wrapper|container)$/i;

/** Is this selector alternative a positional CSS path only (no id, attribute, aria name or text anchors it)? */
export function positionalOnly(alt: string[]): boolean {
  const ps = parseAlt(alt);
  if (ps.kind !== "css" && ps.kind !== "pierce") return false;
  const parts = ps.value.split(/\s*>\s*|\s+/).filter(Boolean);
  return parts.length > 0 && parts.every((p) => POS_PART.test(p) || APP_ROOT_ID.test(p));
}

/** The selector alternatives worth keeping in a recipe: well formed, aria/text first, nothing per-account. */
export function tidySelectors(sels: unknown, o: { keepPositional?: boolean } = {}): string[][] {
  if (!Array.isArray(sels)) return [];
  const out: string[][] = [];
  for (const a of sels) {
    const parts = (Array.isArray(a) ? a : [a]).filter((x) => typeof x === "string") as string[];
    if (!parts.length || parts.length > 4 || parts.some((p) => !p || plen(p) > 200)) continue;
    const ps = parseAlt(parts);
    if ((ps.kind === "aria" || ps.kind === "text") && !ps.value.trim()) continue;
    const v = ps.value;
    if (KEY_RE.test(v) || EMAIL_RE.test(v) || UUID_RE.test(v) || /\p{Nd}{8,}/u.test(v)) continue;
    if (ps.kind !== "aria" && ps.kind !== "text" && /\[[^\]]*[*^$|~]?=\s*['"]?[^\]'"]{20,}/u.test(v)) continue;
    if (out.some((x) => x.join("\u0000") === parts.join("\u0000"))) continue;
    out.push(parts);
  }
  const rank = (a: string[]) => ({ aria: 0, text: 1 } as Record<string, number>)[parseAlt(a).kind] ?? 2;
  out.sort((x, y) => rank(x) - rank(y));
  // a positional path is a guess once the control has a name or text: a renamed button then fails the step (and a
  // heal asks), instead of the path clicking whatever now sits in that position
  const named = out.some((a) => rank(a) < 2);
  const kept = named && !o.keepPositional ? out.filter((a) => !positionalOnly(a)) : out;
  return inPreferredOrder(kept) ? kept.slice(0, 8) : [];
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The recipe value for what the agent typed: {label}/{date}/{date+N} when it is one, else the checked literal. */
export function fillTemplate(raw: string, label: string, now = Date.now()): { value: string; templated: boolean } {
  if (/\{(label|date(\+\d{1,4})?)\}/.test(raw)) return { value: raw, templated: true };
  if (raw === label) return { value: "{label}", templated: true };
  const today = Date.parse(iso(now) + "T00:00:00Z");
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (m) {
    const d = Math.round((Date.parse(m[1] + "T00:00:00Z") - today) / 86400000);
    if (d === 0) return { value: "{date}", templated: true };
    if (d >= 1 && d <= 3650) return { value: `{date+${d}}`, templated: true };
  }
  return { value: raw, templated: false };
}

export type Recorded = { step: Obj } | { error: string };

/** One v2 step for a successful ref action (click / fill / select / navigate). */
export function stepFor(
  kind: "click" | "fill" | "select" | "navigate",
  ref: RefInfo | null,
  o: { value?: string; url?: string; label: string; now?: number },
): Recorded {
  if (kind === "navigate") return { step: { type: "navigate", url: String(o.url) } };
  const selectors = tidySelectors(ref?.selectors);
  if (!selectors.length) return { error: "that element has no selector a recipe can keep (snapshot again)" };
  if (kind === "click") return { step: { type: "click", selectors } };
  const raw = String(o.value ?? "");
  const why = fillProblem(raw);
  if (why) return { error: `not recorded: ${why}` };
  if (kind === "select") {
    return { step: { type: "customStep", name: "keystand.select", parameters: { selectors, option: raw } } };
  }
  const t = fillTemplate(raw, o.label, o.now);
  if (t.templated) {
    return { step: { type: "customStep", name: "keystand.fill", parameters: { selectors, value: t.value } } };
  }
  return { step: { type: "change", selectors, value: t.value } };
}

export function mintStep(ref: RefInfo): Recorded {
  const selectors = tidySelectors(ref?.selectors);
  if (!selectors.length) return { error: "the mint button has no selector a recipe can keep (snapshot again)" };
  return { step: { type: "customStep", name: "keystand.mint", parameters: { selectors } } };
}

export function readKeyStep(prefix: string | null): Obj {
  return { type: "customStep", name: "keystand.readKey", parameters: prefix ? { prefix } : {} };
}

/** Brief facts -> priors (only what lint will accept on the session's domains). */
export function priorsFromBrief(b: Obj | null, domains: string[]): Priors {
  const v = (f: string) => (b && b[f] && typeof b[f] === "object" ? b[f].value : undefined);
  const on = (u: unknown) => {
    try {
      const x = new URL(String(u));
      return x.protocol === "https:" && domains.some((d) => x.hostname === d || x.hostname.endsWith("." + d));
    } catch {
      return false;
    }
  };
  const kp = v("dashboard")?.keysPage;
  const kf = v("keyFormat");
  const prefix = typeof kf?.prefix === "string" && kf.prefix
    ? kf.prefix
    : Array.isArray(kf?.prefixes) && typeof kf.prefixes[0] === "string"
    ? kf.prefixes[0]
    : null;
  const ck = v("check");
  let check: Obj | null = null;
  if (ck && on(ck.url) && typeof ck.header === "string" && typeof ck.value === "string" && ck.value.includes("{key}")) {
    check = { url: ck.url, header: ck.header, value: ck.value };
    if (ck.method && ck.method !== "GET") check.method = ck.method;
    if (typeof ck.body === "string" && ck.method === "POST") check.body = ck.body;
  }
  const ev = v("envVars")?.primary;
  const docs = typeof b?.dashboard?.source === "string" ? b.dashboard.source : null;
  return {
    keysPage: on(kp) ? kp : null,
    prefix: prefix && !KEY_RE.test(prefix) && plen(prefix) <= 32 ? prefix : null,
    check,
    envVar: typeof ev === "string" && ENVVAR_RE.test(ev) ? ev : null,
    docs: docs && /^https:\/\//.test(docs) ? docs : null,
  };
}

/**
 * The keys page a learned recipe can keep, from the URL of the page the mint ran on (the keys list behind the create
 * dialog, on most sites): https on the session's domains, origin + path, a trailing /new|/create dropped, a short
 * `#fragment` or one `?word=word` (tab=api-keys) kept, nothing per-account-looking (key, email, UUID, long digits) and
 * no risky page. Null when it can't be kept; the brief's keysPage, when there is one, wins over this.
 */
export function keysPageFrom(url: unknown, domains: string[]): string | null {
  let u: URL;
  try {
    u = new URL(String(url ?? ""));
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!domains.some((d) => host === d || host.endsWith("." + d))) return null;
  const path = u.pathname.replace(/\/(?:new|create|add)\/?$/i, "") || "/";
  const hash = /^#[A-Za-z0-9_-]{1,40}$/.test(u.hash) ? u.hash : "";
  const search = /^\?[A-Za-z_-]{1,30}=[A-Za-z_-]{1,40}$/.test(u.search) ? u.search : "";
  const out = `https://${host}${path}${search}${hash}`;
  if (plen(out) > 200 || KEY_RE.test(out) || EMAIL_RE.test(out) || UUID_RE.test(out) || /\p{Nd}{8,}/u.test(out)) {
    return null;
  }
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch { /* keep the raw path */ }
  return RISKY_RE.test(decoded) ? null : out;
}

export function newState(site: string, domains: string[], priors: Priors, startUrl: string | null, now = Date.now()) {
  const s: LearnState = {
    schema: "keystand.learn/1",
    site,
    domains,
    startUrl,
    priors,
    steps: [],
    minted: false,
    keySeen: false,
    startedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, "+00:00"),
  };
  return s;
}

const defaultEnvVar = (site: string) => `${site.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;

/** Drop navigate steps that change nothing (repeats, or the start page before any action). */
export function tidySteps(steps: Obj[], startUrl: string | null): Obj[] {
  const out: Obj[] = [];
  for (const s of steps) {
    const prev = out[out.length - 1];
    if (s.type === "navigate") {
      if (prev?.type === "navigate") out.pop(); // only the last of consecutive navigations matters
      if (!out.length && s.url === startUrl) continue;
    }
    out.push(s);
  }
  while (out.length && out[out.length - 1].type === "navigate") out.pop();
  return out;
}

/** The finished v2 recipe (lint runs on it next). */
export function buildRecipe(st: LearnState, o: { envVar?: string | null; now?: number } = {}): Obj {
  const now = o.now ?? Date.now();
  const firstNav = st.steps.find((s) => s.type === "navigate");
  const keysPage = st.priors.keysPage ?? st.mintPage ?? null;
  const startUrl = st.startUrl ?? firstNav?.url ?? keysPage;
  const steps = tidySteps(st.steps, startUrl);
  const at = new Date(now).toISOString().slice(0, 10);
  const r: Obj = {
    format: FORMAT_V2,
    site: st.site,
    domains: st.domains,
    envVar: o.envVar || st.priors.envVar || defaultEnvVar(st.site),
    startUrl,
    ...(keysPage ? { keysPage } : {}),
    steps,
    ...(st.priors.check ? { check: st.priors.check } : {}),
    ...(st.emailFrom && SENDER_DOMAIN_RE.test(st.emailFrom) ? { signIn: { emailCode: { from: st.emailFrom } } } : {}),
    learnedBy: "agent",
    learnedAt: at,
    verified: {
      level: st.minted && st.keySeen ? "minted" : "canary",
      at,
      notes: st.minted
        ? `learned by an agent with keystand learn; ${
          st.keySeen ? "a key appeared after the mint click" : "no key was read after the mint click"
        }`
        : "learned by an agent with keystand learn (no mint yet)",
    },
  };
  return r;
}

/** The step's targeting selectors (click, change, keystand.* with selectors), or null. */
export function selectorsOf(step: Obj): unknown[] | null {
  if (!step || typeof step !== "object") return null;
  if (step.type === "customStep") return Array.isArray(step.parameters?.selectors) ? step.parameters.selectors : null;
  return Array.isArray(step.selectors) ? step.selectors : null;
}

/**
 * Why a heal must not point step `index` at this element, or null. A plain click before the mint becomes a create-key
 * click only through `learn mint` (a human approves it). A heal must not turn "Settings" into "Create API key": every
 * canary and heal replay clicks each step before the mint, so that replay would make a key, and a real get would make
 * one the mint-once baseline never sees. Allowed when the step already targeted a create-labelled control (an opener
 * learn mint recorded as a plain click because it only opened the form).
 */
export function healMintProblem(
  recipe: Obj,
  index: number,
  ref: { role?: string | null; name?: string | null; opener?: boolean } | null,
): string | null {
  const step = recipe?.steps?.[index];
  if (!step || !ref || isStep(step, "mint") || (step.type !== "click" && step.type !== "doubleClick")) return null;
  const why = mintLikeClick({ role: ref.role ?? null, name: ref.name ?? null, opener: !!ref.opener });
  if (!why) return null;
  const was: string[] = [];
  for (const a of selectorsOf(step) ?? []) {
    if (typeof a !== "string" && !Array.isArray(a)) continue;
    const ps = parseAlt(a as string | string[]);
    if (ps.kind === "aria" || ps.kind === "text") was.push(ps.value);
  }
  const x = step.keystand ?? step.keyrack;
  if (x && typeof x.textRe === "string") was.push(x.textRe);
  if (was.some((n) => mintLikeClick({ name: n }))) return null;
  return `step ${index} is a plain click before the mint and ${why}; a heal never turns a step into a create click ` +
    "(that would make a key on every replay). If the site's flow changed, learn it again (keystand learn start)";
}

/**
 * A healed copy of the recipe: step `index` gets the agent's new alternatives first and keeps its old ones after
 * them (deduplicated, at most 8); learnedBy agent; verified.level canary (until a full run). Throws on a step that
 * has no selectors (navigate, readKey without selectors).
 */
export function healRecipe(recipe: Obj, index: number, newSelectors: unknown, now = Date.now()): Obj {
  const r = JSON.parse(JSON.stringify(recipe));
  const step = r.steps?.[index];
  const old = selectorsOf(step);
  if (!step || old === null) throw new Error(`step ${index} has nothing to heal`);
  const fresh = tidySelectors(newSelectors);
  if (!fresh.length) throw new Error("the chosen element has no selector a recipe can keep");
  // the chosen element has only a positional path (icon-only): keep it, or the old (failing) names would push it out
  const freshNamed = fresh.some((a) => !["css", "pierce", "xpath"].includes(parseAlt(a).kind));
  const merged = tidySelectors([...fresh, ...old], { keepPositional: !freshNamed });
  // keep the agent's choice first within each kind (tidySelectors sorts aria < text < css, stable)
  if (step.type === "customStep") step.parameters.selectors = merged;
  else step.selectors = merged;
  const at = new Date(now).toISOString().slice(0, 10);
  r.learnedBy = "agent";
  r.verified = { ...(r.verified ?? {}), level: "canary", at, notes: `step ${index} healed by an agent on ${at}` };
  return r;
}
