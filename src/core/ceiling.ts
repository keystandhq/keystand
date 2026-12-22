import { MULTI_TENANT } from "./pyurl.ts";
import { coversSensitive, loginOnlyHost, sensitiveHost } from "./sensitive.ts";
// The domain ceiling (docs/recipes.md "The domain ceiling"): the site registry baked into this binary
// (src/generated/sites.ts, from sites/registry.json) caps the domains of EVERY recipe at run time, whatever its
// source (user, dev, official feed or bundled snapshot). A recipe's effective domains are its declared domains that
// fall under the registry's domains for its site. A site the registry doesn't list keeps what its recipe declares, but
// gets no automatic key check (a check sends a stored key; only the registry says where a site's API really is).
// Also the one env allowlist for check templates ($VAR / ${VAR} in check.url and check.value).
import { REGISTRY_DOMAINS } from "../generated/sites.ts";
import { hostUnder, isMultiTenant, urlOn } from "./pyurl.ts";

type Obj = Record<string, any>;

/** The only env vars a check template may name: harmless, non-secret values a person sets for one site (Atlassian's
 * site name and login email). Never a store's auth variable (src/permissions.ts STORE_AUTH_ENV; a test checks). */
export const CHECK_ENV_ALLOW: ReadonlySet<string> = new Set(["ATLASSIAN_EMAIL", "ATLASSIAN_SITE"]);

/** An env var whose value is a tenant's subdomain under a multi-tenant root: `https://$ATLASSIAN_SITE.atlassian.net/`
 * is allowed in check.url although atlassian.net otherwise matches only itself. The tenant comes from the person's
 * env, never from the recipe. */
export const TENANT_ENV: Readonly<Record<string, string>> = { ATLASSIAN_SITE: "atlassian.net" };

// ${any_name} is always an env ref; a bare $REF only when UPPER_CASE (as src/helper/check.ts expands them)
export const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Z_][A-Z0-9_]*)/g;

/** Env var names a template refers to (deduped, in order). */
export function envRefs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ENV_REF)) {
    const n = m[1] || m[2];
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** The names in `text` that aren't on CHECK_ENV_ALLOW. */
export function disallowedEnvRefs(text: string): string[] {
  return envRefs(text).filter((n) => !CHECK_ENV_ALLOW.has(n));
}

// Test fixtures' made-up sites (mockdash.dev), added in-process by test code only: nothing in src/ calls
// ceilingForTests, and no file, env var or request can reach it.
const TEST_SITES = new Map<string, string[]>();
/** Tests only: treat a made-up fixture site as if the baked registry listed it. Never called outside tests/. */
export function ceilingForTests(site: string, domains: string[]): void {
  if (Object.hasOwn(REGISTRY_DOMAINS, site)) throw new Error(`${site} is in the baked registry`);
  TEST_SITES.set(site, [...domains]);
}

export function registryDomains(site: unknown): string[] | null {
  if (typeof site !== "string") return null;
  if (Object.hasOwn(REGISTRY_DOMAINS, site)) return REGISTRY_DOMAINS[site];
  return TEST_SITES.get(site) ?? null;
}

const strs = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((d): d is string => typeof d === "string").map((d) => d.toLowerCase()) : [];

/** The declared domains under the registry's for `site` (a multi-tenant root covers only itself). Nothing left: the
 * registry's own list (still inside the ceiling; an empty list would let the extension fall back to the start page's
 * domain). A site the registry doesn't list: the declared domains as they are. */
export function effectiveDomains(site: string, declared: unknown): string[] {
  const ceiling = registryDomains(site);
  const ds = strs(declared);
  if (!ceiling) return ds;
  const kept = ds.filter((d) => ceiling.some((o) => hostUnder(d, o)));
  return kept.length ? kept : [...ceiling];
}

/** The recipe as it runs: `site` set to the name it was resolved under, `domains` capped by the ceiling. The same
 * object when nothing changes. */
export function clampRecipe(site: string, r: Obj): Obj {
  if (!r || typeof r !== "object" || Array.isArray(r)) return r;
  const doms = effectiveDomains(site, r.domains);
  const same = r.site === site && Array.isArray(r.domains) && r.domains.length === doms.length &&
    r.domains.every((d: unknown, i: number) => d === doms[i]);
  return same ? r : { ...r, site, domains: doms };
}

/** Where a check may send a key: the effective domains of a registry site; none for a site the registry doesn't list;
 * a recipe without a `site` (built in code, never resolved) its own domains. */
export function checkDomains(recipe: Obj | null | undefined): string[] {
  if (!recipe) return [];
  if (typeof recipe.site === "string") {
    return registryDomains(recipe.site) ? effectiveDomains(recipe.site, recipe.domains) : [];
  }
  return strs(recipe.domains);
}

const TENANT_TPL = /^https:\/\/(?:\$\{([A-Z_][A-Z0-9_]*)\}|\$([A-Z_][A-Z0-9_]*))\.([a-z0-9.-]+)(?=[/?#]|$)/;
// `https://{var:ref}.supabase.co/...`: the one label is a per-key value read from the page at the mint (short letters,
// digits, dash), under a root the recipe itself lists in `domains`
const VAR_TENANT_TPL = /^https:\/\/\{var:[A-Za-z][A-Za-z0-9]*\}\.([a-z0-9.-]+)(?=[/?#]|$)/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** check.url's template names a tenant host: `https://$TENANT_VAR.<root>/...`, the var on TENANT_ENV for that root and
 * the root itself one of `domains`. Returns the root, else null. */
export function tenantRoot(rawUrl: unknown, domains: string[]): string | null {
  if (typeof rawUrl !== "string") return null;
  const vm = rawUrl.match(VAR_TENANT_TPL);
  if (vm) {
    const host = "x." + vm[1];
    const stand = "https://" + host + rawUrl.slice(vm[0].length).replace(/\{key\}/g, "x0");
    return domains.includes(vm[1]) && urlOn(stand, [host]) ? vm[1] : null;
  }
  const m = rawUrl.match(TENANT_TPL);
  if (!m) return null;
  const name = m[1] || m[2], root = m[3];
  if (TENANT_ENV[name] !== root || !domains.includes(root)) return null;
  // the rest of the template, behind a stand-in tenant label, must be an https URL on exactly that host
  const host = "x." + root;
  return urlOn(m[0].slice(0, 8) + host + rawUrl.slice(m[0].length), [host]) ? root : null;
}

/** Lint: check.url is on the domains, or a tenant template on one of them. */
export function checkUrlTemplateOk(rawUrl: unknown, domains: string[]): boolean {
  if (urlOn(rawUrl, domains) || tenantRoot(rawUrl, domains) !== null) return true;
  // a per-key value (`{var:appId}`) in the host: the captured value is letters, digits, dash and underscore, so it fills
  // part of one label; with a stand-in there the host must still be on the recipe's own domains
  return typeof rawUrl === "string" && /\{(?:var:[A-Za-z][A-Za-z0-9]*|key)\}/.test(rawUrl) &&
    urlOn(rawUrl.replace(/\{var:[A-Za-z][A-Za-z0-9]*\}/g, "x0").replace(/\{key\}/g, "x0"), domains);
}

/** Run time: may a check send a key to `url` (already expanded from `rawUrl`)? On the ceiling-capped domains, or the
 * person's own tenant host (one DNS label from their env) under a root the template names. */
export function checkUrlAllowed(recipe: Obj | null | undefined, rawUrl: unknown, url: unknown): boolean {
  const doms = checkDomains(recipe);
  if (!doms.length || typeof url !== "string") return false;
  if (urlOn(url, doms)) return true;
  const root = tenantRoot(rawUrl, doms);
  if (!root || !isMultiTenant(root)) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const label = host.endsWith("." + root) ? host.slice(0, -root.length - 1) : "";
  return LABEL.test(label) && urlOn(url, [host]);
}

/** Why a feed recipe for a site the registry doesn't list may not be used: it names a site we do know, a sign-in
 * provider, or mail/banking. A brand-new site still ships by feed; a stolen signing key can't use that to reach these. */
export function unlistedFeedProblem(site: string, declared: unknown): string | null {
  if (registryDomains(site)) return null;
  if (!strs(declared).length) return "it names no domains";
  for (const d of strs(declared)) {
    if (!d.includes(".") || coversSensitive(d)) return `${d} is too wide: it covers mail, banking or sign-in hosts`;
    const l = d.toLowerCase();
    if (
      /^(co|com|net|org|gov|ac|edu|ne|or|go|gob|gouv|me|ltd|plc|id)\.[a-z]{2}$/.test(l) ||
      MULTI_TENANT.some((r) => l === r || r.endsWith(`.${l}`)) || l === "github.io"
    ) return `${d} is too wide: many unrelated sites live under it`;
    const url = `https://${d}/`;
    if (sensitiveHost(url) || loginOnlyHost(url)) return `${d} is a mail, banking or sign-in host`;
    for (const [other, ds] of Object.entries(REGISTRY_DOMAINS)) {
      if (ds.some((o) => hostUnder(d, o) || o.endsWith(`.${d}`))) return `${d} belongs to ${other}`;
    }
  }
  return null;
}
