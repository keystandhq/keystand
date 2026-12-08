// sites/access.json: what a human must do before Keystand can get a site's key end to end (sign-in and sign-up
// routes, blockers, the human's steps, who checked it and when). Read by `keystand plan` (src/cli/plan.ts). The
// reader is tolerant: a missing or broken file means "no access facts" (plan falls back to recipe and registry
// facts), an entry with an unknown endToEnd is dropped, and unknown route/blocker words are ignored. Free text
// (humanSteps, checked[].result) is shown to the human only, trimmed and capped.
//
// Where it comes from: the repo's sites/access.json in a checkout, else the copy baked into the binary at
// `deno task compile` (src/generated/sites.ts), else nothing.
import * as fs from "./fs.ts";
import { join } from "./path.ts";
import { pyMatch, SITE_RE } from "./patterns.ts";
import { ACCESS as BUNDLED_ACCESS, REGISTRY_DOMAINS as BUNDLED_DOMAINS } from "../generated/sites.ts";

export const ROUTES = [
  "google",
  "github",
  "microsoft",
  "email-code",
  "magic-link",
  "password",
  "sso-enterprise",
] as const;
export const BLOCKERS = [
  "password-only",
  "captcha",
  "phone",
  "payment",
  "paid-plan",
  "signups-closed",
  "account-link-password",
  "cluster-or-project",
  "popup",
  "invite-only",
  "region",
  "manual-review",
  "passkey",
] as const;
export const END_TO_END = ["yes", "after-setup", "no"] as const;
export const CHECKED_BY = ["public-page", "docs", "live-run", "second-check"] as const;
export type Route = typeof ROUTES[number];
export type Blocker = typeof BLOCKERS[number];
export type EndToEnd = typeof END_TO_END[number];

export interface Checked {
  by: string;
  date: string;
  result: string;
}
export interface SiteAccess {
  endToEnd: EndToEnd;
  signIn: Route[];
  signUp: Route[];
  blockers: Blocker[];
  humanSteps: string[];
  checked: Checked[];
}
export interface Access {
  version: number;
  sites: Record<string, SiteAccess>;
}

const MAX_STEPS = 10, MAX_TEXT = 240;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const text = (x: unknown): string | null => {
  if (typeof x !== "string") return null;
  // deno-lint-ignore no-control-regex
  const t = x.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim(); // control characters out
  return t ? (t.length > MAX_TEXT ? t.slice(0, MAX_TEXT - 1) + "…" : t) : null;
};
function words<T extends string>(x: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(x)) return [];
  const out: T[] = [];
  for (const w of x) if ((allowed as readonly string[]).includes(w) && !out.includes(w)) out.push(w);
  return out;
}

/** The parsed file, or null when it isn't a version-1 access file. Bad entries are dropped, not fatal. */
export function parseAccess(raw: unknown): Access | null {
  if (!isObj(raw) || raw.version !== 1 || !isObj(raw.sites)) return null;
  const sites: Record<string, SiteAccess> = {};
  for (const [site, e] of Object.entries(raw.sites)) {
    if (!pyMatch(SITE_RE, site) || !isObj(e)) continue;
    if (!(END_TO_END as readonly unknown[]).includes(e.endToEnd)) continue;
    const steps = (Array.isArray(e.humanSteps) ? e.humanSteps : []).map(text).filter((s): s is string => !!s);
    const checked: Checked[] = [];
    for (const c of Array.isArray(e.checked) ? e.checked : []) {
      if (!isObj(c) || typeof c.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) continue;
      checked.push({
        by: (CHECKED_BY as readonly unknown[]).includes(c.by) ? c.by as string : "other",
        date: c.date,
        result: text(c.result) ?? "",
      });
    }
    sites[site] = {
      endToEnd: e.endToEnd as EndToEnd,
      signIn: words(e.signIn, ROUTES),
      signUp: words(e.signUp, ROUTES),
      blockers: words(e.blockers, BLOCKERS),
      humanSteps: steps.slice(0, MAX_STEPS),
      checked,
    };
  }
  return { version: 1, sites };
}

/** The newest check of a site (its date and how), or null. */
export function lastChecked(a: SiteAccess): Checked | null {
  return [...a.checked].sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0))[0] ?? null;
}

export interface Loaded {
  access: Access | null;
  source: "repo" | "bundled" | "none";
}

/** sites/access.json from the checkout, else the binary's copy, else none. Never throws. */
export async function loadAccess(repo: string | null): Promise<Loaded> {
  if (repo) {
    const f = join(repo, "sites", "access.json");
    try {
      if (await fs.exists(f)) {
        const a = parseAccess(JSON.parse(await fs.readText(f)));
        if (a) return { access: a, source: "repo" };
      }
    } catch { /* broken file: fall through */ }
  }
  const b = parseAccess(BUNDLED_ACCESS);
  return b ? { access: b, source: "bundled" } : { access: null, source: "none" };
}

/** {site: official domains} from the checkout's sites/registry.json, else the binary's copy. Never throws. */
export async function loadDomains(repo: string | null): Promise<Record<string, string[]>> {
  if (repo) {
    try {
      const r = JSON.parse(await fs.readText(join(repo, "sites", "registry.json")));
      if (isObj(r) && isObj(r.sites)) return registryDomains(r);
    } catch { /* fall through */ }
  }
  return { ...BUNDLED_DOMAINS };
}

export function registryDomains(r: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!isObj(r) || !isObj(r.sites)) return out;
  for (const [s, e] of Object.entries(r.sites)) {
    if (isObj(e) && Array.isArray(e.domains)) out[s] = e.domains.filter((d): d is string => typeof d === "string");
  }
  return out;
}
