// Sign-in / sign-up settings (`keystand settings`; docs/agent-sign-in.md#settings). Port of kgstores/policy.py.
// The global ~/.keystand/config.json holds them under "policy"; a project's .keystand.json may only tighten them.
// No KEYSTAND_* env var is read here. Loosening (off -> on, adding a provider) needs a human at a real terminal
// (src/cli/settings.ts); tightening works anywhere. Every get job carries `forJob(...)`; the extension denies
// everything when a job carries none.

export const PROVIDERS = ["google", "github", "microsoft"] as const;
export const BOOLS = ["sign_in", "sign_up", "accept_terms", "email_codes", "magic_links"] as const;
export const NAMES = [...BOOLS, "sso_providers"] as const;
export type Name = typeof NAMES[number];
export interface Policy {
  sign_in: boolean;
  sign_up: boolean;
  accept_terms: boolean;
  email_codes: boolean;
  magic_links: boolean;
  sso_providers: string[];
}
export const DEFAULTS: Policy = {
  sign_in: true,
  sign_up: false,
  accept_terms: false,
  email_codes: true,
  magic_links: false,
  sso_providers: [...PROVIDERS],
};
export const deny = (): Policy => ({
  sign_in: false,
  sign_up: false,
  accept_terms: false,
  email_codes: false,
  magic_links: false,
  sso_providers: [],
});
export const HELP: Record<Name, string> = {
  sign_in: "sign in for you on a site's login page (SSO with this Chrome profile's account, a password Chrome filled)",
  sign_up: "create an account on a site when there isn't one (SSO or this profile's email + an emailed code)",
  accept_terms: "tick a site's terms/privacy checkbox and accept a basic-identity consent screen during a sign-up " +
    "(only with sign_up; recorded in the key's history)",
  email_codes: "read a sign-in code from this profile's own Gmail and type it into the site",
  magic_links: "open the one sign-in link a site emailed to this profile's own Gmail (only from the recipe's sender, " +
    "only to the recipe's own domains), in the run's tab",
  sso_providers: "which 'Sign in with ...' providers Keystand may use",
};
export const SCHEMA = "keystand.settings/1";

export class PolicyError extends Error {}

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

/** A validated copy of a policy object (only known names, the right types). */
export function check(d: unknown, where = "policy"): Partial<Policy> {
  if (d === undefined || d === null) return {};
  if (!isObj(d)) throw new PolicyError(`${where}: must be an object`);
  const bad = Object.keys(d).filter((k) => !(NAMES as readonly string[]).includes(k)).sort();
  if (bad.length) throw new PolicyError(`${where}: unknown setting(s) ${bad.join(", ")} (known: ${NAMES.join(", ")})`);
  const out: Partial<Policy> = {};
  for (const k of BOOLS) {
    if (k in d) {
      if (typeof d[k] !== "boolean") throw new PolicyError(`${where}.${k}: true or false`);
      out[k] = d[k];
    }
  }
  if ("sso_providers" in d) {
    const v = d.sso_providers;
    if (
      !(Array.isArray(v) && v.every((x) => typeof x === "string" && (PROVIDERS as readonly string[]).includes(x)) &&
        new Set(v).size === v.length)
    ) throw new PolicyError(`${where}.sso_providers: a list from ${PROVIDERS.join(", ")} (no repeats)`);
    out.sso_providers = [...v];
  }
  return out;
}

/** [values, sources]: defaults, then the global config, then the project file (tightening only). */
export function effective(globalPolicy?: unknown, projectPolicy?: unknown): [Policy, Record<Name, string>] {
  const vals: Policy = { ...DEFAULTS, sso_providers: [...DEFAULTS.sso_providers] };
  const src = Object.fromEntries(NAMES.map((k) => [k, "default"])) as Record<Name, string>;
  for (const [k, v] of Object.entries(check(globalPolicy, "config.json policy"))) {
    (vals as unknown as Obj)[k] = v;
    src[k as Name] = "global config";
  }
  for (const [k, v] of Object.entries(check(projectPolicy, ".keystand.json policy"))) {
    if (k === "sso_providers") {
      const narrowed = vals.sso_providers.filter((p) => (v as string[]).includes(p));
      if (narrowed.join() !== vals.sso_providers.join()) {
        vals.sso_providers = narrowed;
        src.sso_providers = "project (.keystand.json)";
      } else if ((v as string[]).some((p) => !vals.sso_providers.includes(p))) {
        src.sso_providers += " (project tried to add providers: ignored)";
      }
    } else {
      const b = k as typeof BOOLS[number];
      if (v === false && vals[b] === true) {
        vals[b] = false;
        src[b] = "project (.keystand.json)";
      } else if (v === true && vals[b] === false) src[b] += " (project tried to turn it on: ignored)";
    }
  }
  return [vals, src];
}

/** The policy a job carries. A broken file fails closed: everything off. */
export function forJob(globalPolicy: unknown, projectPolicy: unknown): Policy {
  try {
    return effective(globalPolicy, projectPolicy)[0];
  } catch (e) {
    if (e instanceof PolicyError) return deny();
    throw e;
  }
}

export function parseValue(name: string, text: string): boolean | string[] {
  if (!(NAMES as readonly string[]).includes(name)) {
    throw new PolicyError(`unknown setting '${name}' (known: ${NAMES.join(", ")})`);
  }
  const t = String(text).trim().toLowerCase();
  if (name === "sso_providers") {
    const items = ["", "none", "off"].includes(t) ? [] : t.split(",").map((x) => x.trim()).filter(Boolean);
    if (items.some((x) => !(PROVIDERS as readonly string[]).includes(x)) || new Set(items).size !== items.length) {
      throw new PolicyError(`sso_providers: a comma-separated list from ${PROVIDERS.join(", ")} (or none)`);
    }
    return items;
  }
  if (["on", "true", "yes"].includes(t)) return true;
  if (["off", "false", "no"].includes(t)) return false;
  throw new PolicyError(`${name}: on or off`);
}

export function loosens(name: Name, old: boolean | string[], next: boolean | string[]): boolean {
  if (name === "sso_providers") return (next as string[]).some((p) => !(old as string[]).includes(p));
  return next === true && old !== true;
}

export function describe(name: Name, value: boolean | string[]): string {
  if (name === "sso_providers") {
    return `sso_providers = ${(value as string[]).join(", ") || "none"}: Keystand may click 'Sign in with ...' for ` +
      "these providers and pick this Chrome profile's account in their chooser.";
  }
  return `${name} = on: Keystand may ${HELP[name]}.`;
}
