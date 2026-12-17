// Keystand's settings (`keystand settings`; docs/settings.md): sign-in / sign-up and every human-approval gate. Port
// of kgstores/policy.py. The approval settings (ENUMS) take a mode, strictest first; moving later loosens. They are
// enforced in src/helper/approvals.ts (mint, revoke, delete clicks, recipe review) and extension/signin.js (consent).
// The global ~/.keystand/config.json holds them under "policy" (every Chrome profile) and, per Chrome profile, under
// "profilePolicy": {"<profile email>": {<any subset>}}, which replaces the global values for jobs routed to that
// profile (looser or tighter). A project's .keystand.json may only tighten the result. No KEYSTAND_* env var is read
// here. Loosening (any change that makes the effective policy of any profile, or of an unrouted job, looser) needs a
// human at a real terminal (src/cli/settings.ts); tightening works anywhere. Every get job carries
// `forConfig(...)` for the profile it is routed to; the extension denies everything when a job carries none.
// MACHINE settings (anonymous_telemetry) are per machine, not per job: global config and project (tightening) only,
// never in profilePolicy, and never in a job's policy (forJob/forConfig/strictest leave them out).

export const PROVIDERS = ["google", "github", "microsoft"] as const;
export const BOOLS = ["sign_in", "sign_up", "accept_terms", "email_codes", "magic_links"] as const;
/** Per-machine on/off settings (docs/telemetry.md): off is the tight value, like the BOOLS. */
export const MACHINE_BOOLS = ["anonymous_telemetry"] as const;
export type MachineName = typeof MACHINE_BOOLS[number];
export const isMachine = (k: string): k is MachineName => (MACHINE_BOOLS as readonly string[]).includes(k);
/** Approval modes, strictest first (the index is how loose); the first is the default and what a broken file gives. */
export const ENUMS = {
  mint_approval: ["popup", "terminal", "trusted"],
  revoke_approval: ["popup", "trusted_own", "trusted"],
  delete_click_approval: ["popup", "trusted"],
  site_approval: ["popup", "trusted"],
  recipe_review: ["popup", "trusted"],
  consent: ["basic_only", "any"],
  trusted_clicks: ["delete_only", "chooser"],
  sso_popups: ["off", "on"],
} as const;
export type EnumName = keyof typeof ENUMS;
export const ENUM_NAMES = Object.keys(ENUMS) as EnumName[];
export const NAMES = [
  ...BOOLS,
  "sso_providers",
  "mint_approval",
  "revoke_approval",
  "delete_click_approval",
  "site_approval",
  "recipe_review",
  "consent",
  "trusted_clicks",
  "sso_popups",
  ...MACHINE_BOOLS,
] as const;
export type Name = typeof NAMES[number];
export interface Policy {
  sign_in: boolean;
  sign_up: boolean;
  accept_terms: boolean;
  email_codes: boolean;
  magic_links: boolean;
  sso_providers: string[];
  mint_approval: string;
  revoke_approval: string;
  delete_click_approval: string;
  site_approval: string;
  recipe_review: string;
  consent: string;
  trusted_clicks: string;
  sso_popups: string;
}
/** What `keystand settings` shows and changes: the job policy plus the machine settings. */
export interface Settings extends Policy {
  anonymous_telemetry: boolean;
}
export type Value = boolean | string | string[];
export const APPROVAL_DEFAULTS = Object.fromEntries(ENUM_NAMES.map((k) => [k, ENUMS[k][0]])) as Record<
  EnumName,
  string
>;
export const DEFAULTS: Policy = {
  sign_in: true,
  sign_up: false,
  accept_terms: false,
  email_codes: true,
  magic_links: false,
  sso_providers: [...PROVIDERS],
  ...APPROVAL_DEFAULTS,
};
/** The machine settings' defaults: anonymous_telemetry is on (opt-out; docs/telemetry.md). */
export const MACHINE_DEFAULTS: Record<MachineName, boolean> = { anonymous_telemetry: true };
export const SETTINGS_DEFAULTS: Settings = { ...DEFAULTS, ...MACHINE_DEFAULTS };
export const deny = (): Policy => ({
  sign_in: false,
  sign_up: false,
  accept_terms: false,
  email_codes: false,
  magic_links: false,
  sso_providers: [],
  ...APPROVAL_DEFAULTS,
});
/**
 * `settings set --all trusted-defaults`: one yes at a terminal turns these on. Debug stage (founder rule): it collects
 * EVERY loosenable setting in BOOLS and ENUMS at its loosest useful value, so a new permission goes in here too; the
 * tests fail until it is in the preset or in PRESET_EXCLUDED. Not consent=any, not recipe_review.
 */
export const PRESETS: Record<string, Partial<Policy>> = {
  "trusted-defaults": {
    sign_in: true,
    sign_up: true,
    accept_terms: true,
    email_codes: true,
    magic_links: true,
    mint_approval: "trusted",
    revoke_approval: "trusted_own", // keys Keystand made; "any key" stays a separate, deliberate yes
    delete_click_approval: "trusted",
    site_approval: "trusted",
    trusted_clicks: "chooser",
    sso_popups: "on",
  },
};
/** `--all trusted`: the same set under a shorter name (what people type). */
PRESETS.trusted = PRESETS["trusted-defaults"];
/** Settings the preset leaves out on purpose (a test checks every setting is in one or the other). */
export const PRESET_EXCLUDED: readonly string[] = [
  "consent", // broader consent than basic identity stays a deliberate, separate choice
  "recipe_review", // trusting recipes is not something one yes should bundle
  "sso_providers", // a list, not a loosenable flag: the default is already every provider
  "anonymous_telemetry", // not a permission (a per-machine privacy setting), so it never rides along
];
export const isEnum = (k: string): k is EnumName => k in ENUMS;
/** How loose an approval mode is (0 = strictest). */
export const rank = (name: EnumName, v: string): number => (ENUMS[name] as readonly string[]).indexOf(v);
export const HELP: Record<Name, string> = {
  sign_in: "sign in for you on a site's login page (SSO with this Chrome profile's account, a password Chrome filled)",
  sign_up: "create an account on a site when there isn't one (SSO or this profile's email + an emailed code)",
  accept_terms: "tick a site's terms/privacy checkbox and accept a basic-identity consent screen during a sign-up " +
    "(with sign_up), or a site's updated terms on an existing account (with sign_in); recorded in the " +
    "key's history",
  email_codes: "read a sign-in code from this profile's own Gmail and type it into the site",
  magic_links: "open the one sign-in link a site emailed to this profile's own Gmail (only from the recipe's sender, " +
    "only to the recipe's own domains), in the run's tab",
  sso_providers: "which 'Sign in with ...' providers Keystand may use",
  mint_approval:
    "create a key (get when it makes a new one, drive click --mint, learn mint, webmcp mint): popup = a click on Approve in the " +
    "Keystand popup; terminal = you type yes where the command runs; trusted = no question (recorded " +
    "in the key's history)",
  revoke_approval: "revoke or rotate a key on its site: popup = a click in the Keystand popup; trusted_own = " +
    "keys Keystand made go ahead without one; trusted = also keys Keystand didn't make (and " +
    "discovered rows pinned by the site's own id, unused 30+ days). Row identity checks always apply",
  delete_click_approval: "a drive rowclick on a delete/revoke-like button: popup or trusted",
  site_approval: "an agent clicking around a site itself (learning a site, or no working recipe; not get with a " +
    "recipe): popup = asks you the first time per site; trusted = no question (never after a page that hid " +
    "instructions to an AI agent)",
  recipe_review: "save a learned or healed recipe the injection check flags for review: popup or trusted (a " +
    "session that saw hidden instructions to an AI agent always asks in the popup)",
  consent: "which OAuth consent screens a sign-up may accept (with sign_up and accept_terms): basic_only = basic " +
    "identity (name, email, picture); any = broader access too (recorded in the key's history)",
  anonymous_telemetry: "send anonymous usage events (command, site, outcome; no keys, accounts, IP or ID) once " +
    "a day; see exactly what with keystand telemetry show (docs/telemetry.md)",
  trusted_clicks: "real (trusted) mouse clicks through Chrome's debugger: delete_only = only a revoke's delete " +
    "click, after page clicks had no effect; chooser = also this profile's own account row on Google/GitHub/" +
    "Microsoft's account chooser, after a page click had no effect (nothing else on those pages)",
  sso_popups:
    "a site that opens its 'Sign in with ...' in a pop-up window: off = Chrome blocks the window Keystand's " +
    "press opens (you press the button); on = Keystand allows pop-ups for that site's own address only for the one " +
    "press, then puts your Chrome setting back",
};
export const VALUE_HELP: Record<string, string> = {
  "mint_approval=terminal": "a person types yes in the terminal that runs the create command (never over MCP)",
  "mint_approval=trusted": "an agent may create keys without asking; each one is recorded in the key's history",
  "revoke_approval=trusted_own": "an agent may revoke or rotate keys Keystand made without a popup click",
  "revoke_approval=trusted": "an agent may revoke or rotate any key Keystand tracks without a popup click, " +
    "including keys Keystand didn't make",
  "delete_click_approval=trusted": "an agent may click a delete/revoke-like button in a key row without a " +
    "popup click",
  "site_approval=trusted":
    "an agent may open, read and click on a site in your logged-in Chrome without asking first " +
    "(mail and bank sites stay off limits)",
  "recipe_review=trusted": "a recipe the injection check flags is saved without a popup click (not after a " +
    "page that hid instructions to an AI agent)",
  "consent=any": "a sign-up may accept OAuth consent screens that ask for more than basic identity",
  "trusted_clicks=chooser": "sign-in may make one real click on this Chrome profile's own account in a provider's " +
    "account chooser (exact email match) when the page ignored a scripted click",
  "sso_popups=on": "for one sign-in press, Chrome allows pop-ups from the site's own address (never a provider, mail " +
    "or bank site); your own pop-up setting comes back right after",
};
/** What the yes-confirmation shows for a loosened setting, in plain words: [group, label, detail]. Keyed
 * `name=value` (booleans as `name=on`). One short line each; the detail says the limit that still applies. */
export const PLAIN: Record<string, readonly [string, string, string]> = {
  "sign_in=on": [
    "Signing in and up",
    "Sign in for you",
    "with Google, GitHub or Microsoft, or a password Chrome saved",
  ],
  "sign_up=on": ["Signing in and up", "Create accounts", "when a site you asked for has none yet"],
  "accept_terms=on": ["Signing in and up", "Accept terms", "and basic name/email consent; noted in the key's history"],
  "consent=any": ["Signing in and up", "Accept broader access", "on sign-up consent screens, beyond name and email"],
  "email_codes=on": ["Signing in and up", "Read emailed codes", "from this profile's own Gmail, nothing else there"],
  "magic_links=on": [
    "Signing in and up",
    "Open emailed sign-in links",
    "only from the site's own sender, to its own site",
  ],
  "trusted_clicks=chooser": [
    "Signing in and up",
    "Pick your account",
    "in Google, GitHub or Microsoft's chooser; exact email only",
  ],
  "sso_popups=on": [
    "Signing in and up",
    "Allow a sign-in pop-up",
    "for that one press; your Chrome setting comes back",
  ],
  "mint_approval=trusted": ["Keys, without asking you", "Create new keys", "each one noted in the key's history"],
  "mint_approval=terminal": ["Keys", "Create keys after a yes here", "in the terminal, instead of the popup"],
  "revoke_approval=trusted_own": [
    "Keys, without asking you",
    "Revoke or rotate its own keys",
    "keys Keystand made; the exact row is still checked",
  ],
  "revoke_approval=trusted": [
    "Keys, without asking you",
    "Revoke or rotate any key",
    "even ones you made; the exact row is still checked",
  ],
  "delete_click_approval=trusted": [
    "Keys, without asking you",
    "Press delete in a key row",
    "only in the one row the agent pinned",
  ],
  "site_approval=trusted": [
    "Agent clicking by itself",
    "Use a site without asking",
    "to learn it or when a recipe breaks; never mail or bank sites",
  ],
  "recipe_review=trusted": [
    "Recipes",
    "Save flagged recipes",
    "without review; never after hidden instructions to an AI",
  ],
  "anonymous_telemetry=on": ["Privacy", "Send anonymous usage counts", "once a day; see what: keystand telemetry show"],
};

/** `keystand settings` (text): every setting as [group, what it lets Keystand do], in plain words like PLAIN's.
 * A test checks every NAME has one. */
export const LABELS: Record<Name, readonly [string, string]> = {
  sign_in: ["Signing in and up", "Sign in for you"],
  sign_up: ["Signing in and up", "Create accounts"],
  accept_terms: ["Signing in and up", "Accept terms"],
  email_codes: ["Signing in and up", "Read emailed codes"],
  magic_links: ["Signing in and up", "Open emailed sign-in links"],
  sso_providers: ["Signing in and up", "Sign-in buttons it may use"],
  consent: ["Signing in and up", "Accept broader access"],
  trusted_clicks: ["Signing in and up", "Pick your account"],
  sso_popups: ["Signing in and up", "Allow a sign-in pop-up"],
  mint_approval: ["Keys", "Create new keys"],
  revoke_approval: ["Keys", "Revoke or rotate keys"],
  delete_click_approval: ["Keys", "Press delete in a key row"],
  site_approval: ["Recipes", "Let the agent click around a site itself"],
  recipe_review: ["Recipes", "Save flagged recipes"],
  anonymous_telemetry: ["Privacy", "Send anonymous usage counts"],
};

const VALUE_WORDS: Record<string, string> = {
  "mint_approval=popup": "asks you in the popup",
  "mint_approval=terminal": "asks you in the terminal",
  "mint_approval=trusted": "without asking",
  "revoke_approval=popup": "asks you in the popup",
  "revoke_approval=trusted_own": "without asking, its own keys",
  "revoke_approval=trusted": "without asking, any key",
  "delete_click_approval=popup": "asks you in the popup",
  "delete_click_approval=trusted": "without asking",
  "site_approval=popup": "asks you in the popup, once per site",
  "site_approval=trusted": "without asking",
  "recipe_review=popup": "asks you in the popup",
  "recipe_review=trusted": "without asking",
  "consent=basic_only": "no: name and email only",
  "consent=any": "yes",
  "trusted_clicks=delete_only": "no: you click",
  "trusted_clicks=chooser": "yes, your exact email only",
  "sso_popups=off": "no",
  "sso_popups=on": "yes, for that one press",
};

/** A setting's value in plain words (`keystand settings` text): yes/no, the providers, or what the mode means. */
export function plainValue(name: Name, value: Value): string {
  if (name === "sso_providers") return (value as string[]).join(", ") || "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  return VALUE_WORDS[`${name}=${value}`] ?? String(value);
}

/** [group, label, detail] for one loosened setting (PLAIN, else a generic line). */
export function plain(name: Name, value: Value): readonly [string, string, string] {
  if (name === "sso_providers") {
    return ["Signing in and up", "Use these sign-in buttons", (value as string[]).join(", ") || "none"];
  }
  const key = `${name}=${typeof value === "boolean" ? (value ? "on" : "off") : value}`;
  return PLAIN[key] ??
    ["Other", `${name} = ${typeof value === "boolean" ? (value ? "on" : "off") : value}`, HELP[name]];
}

export const SCHEMA = "keystand.settings/1";
export const PROFILE_MAX = 200;
export const EMAIL_RE = /^[^\s@]{1,100}@[^\s@]{1,99}$/;

export class PolicyError extends Error {}

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

/** A validated copy of a policy object (only known names, the right types). `machine` false: the per-machine
 * settings aren't allowed here (a Chrome profile's overrides). */
export function check(d: unknown, where = "policy", machine = true): Partial<Settings> {
  if (d === undefined || d === null) return {};
  if (!isObj(d)) throw new PolicyError(`${where}: must be an object`);
  const bad = Object.keys(d).filter((k) => !(NAMES as readonly string[]).includes(k)).sort();
  if (bad.length) throw new PolicyError(`${where}: unknown setting(s) ${bad.join(", ")} (known: ${NAMES.join(", ")})`);
  const perMachine = Object.keys(d).filter(isMachine);
  if (!machine && perMachine.length) {
    throw new PolicyError(`${where}: ${perMachine.join(", ")} is per machine, not per Chrome profile`);
  }
  const out: Partial<Settings> = {};
  for (const k of [...BOOLS, ...MACHINE_BOOLS]) {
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
  for (const k of ENUM_NAMES) {
    if (k in d) {
      if (!(ENUMS[k] as readonly string[]).includes(d[k])) {
        throw new PolicyError(`${where}.${k}: one of ${ENUMS[k].join(", ")}`);
      }
      out[k] = d[k];
    }
  }
  return out;
}

/** A validated copy of config.json "profilePolicy": {Chrome profile email: policy subset}. */
export function checkProfiles(d: unknown): Record<string, Partial<Settings>> {
  if (d === undefined || d === null) return {};
  if (!isObj(d)) throw new PolicyError("config.json profilePolicy: must be an object");
  const out: Record<string, Partial<Settings>> = {};
  for (const [prof, pol] of Object.entries(d)) {
    const ctl = [...prof].some((ch) => ch.charCodeAt(0) < 32);
    if (!(prof.length > 0 && prof.length <= PROFILE_MAX && prof.trim() === prof && !ctl)) {
      throw new PolicyError("config.json profilePolicy: each key is a Chrome profile email");
    }
    out[prof] = check(pol, `config.json profilePolicy.${prof}`, false);
  }
  return out;
}

/** Which of `profiles` names `profile`: the exact spelling, else the only one that differs just in case. */
export function profileKey(profiles: Iterable<string>, profile: string | null | undefined): string | null {
  if (!profile) return null;
  const all = [...profiles];
  if (all.includes(profile)) return profile;
  const hits = all.filter((p) => p.toLowerCase() === profile.toLowerCase());
  return hits.length === 1 ? hits[0] : null;
}

/** [values, sources]: defaults, then the global config, then the Chrome profile's overrides (may loosen or
 * tighten), then the project file (tightening only). */
export function effective(
  globalPolicy?: unknown,
  projectPolicy?: unknown,
  profilePolicy?: unknown,
): [Settings, Record<Name, string>] {
  const vals: Settings = { ...SETTINGS_DEFAULTS, sso_providers: [...DEFAULTS.sso_providers] };
  const src = Object.fromEntries(NAMES.map((k) => [k, "default"])) as Record<Name, string>;
  for (const [k, v] of Object.entries(check(globalPolicy, "config.json policy"))) {
    (vals as unknown as Obj)[k] = v;
    src[k as Name] = "global config";
  }
  for (const [k, v] of Object.entries(check(profilePolicy, "config.json profilePolicy", false))) {
    (vals as unknown as Obj)[k] = v;
    src[k as Name] = "profile config";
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
    } else if (isEnum(k)) {
      if (rank(k, v as string) < rank(k, vals[k])) {
        vals[k] = v as string;
        src[k] = "project (.keystand.json)";
      } else if (rank(k, v as string) > rank(k, vals[k])) src[k] += " (project tried to loosen it: ignored)";
    } else {
      const b = k as typeof BOOLS[number] | MachineName;
      if (v === false && vals[b] === true) {
        vals[b] = false;
        src[b] = "project (.keystand.json)";
      } else if (v === true && vals[b] === false) src[b] += " (project tried to turn it on: ignored)";
    }
  }
  return [vals, src];
}

/** A job's policy: the settings without the per-machine ones. */
export function jobOnly(s: Settings | Policy): Policy {
  const out = { ...s } as Obj;
  for (const k of MACHINE_BOOLS) delete out[k];
  return out as Policy;
}

/** The policy a job carries. A broken file fails closed: everything off. */
export function forJob(globalPolicy: unknown, projectPolicy: unknown, profilePolicy?: unknown): Policy {
  try {
    return jobOnly(effective(globalPolicy, projectPolicy, profilePolicy)[0]);
  } catch (e) {
    if (e instanceof PolicyError) return deny();
    throw e;
  }
}

/** The policy a get job routed to Chrome profile `profile` (null: routed to none) carries, from the parsed global
 * config. A broken config, policy or profilePolicy (any profile's) fails closed: everything off. */
export function forConfig(cfg: unknown, profile: string | null | undefined, projectPolicy: unknown): Policy {
  try {
    if (!isObj(cfg)) throw new PolicyError("config must be a JSON object");
    const pp = checkProfiles(cfg.profilePolicy);
    const key = profileKey(Object.keys(pp), profile);
    return jobOnly(effective(cfg.policy, projectPolicy, key ? pp[key] : undefined)[0]);
  } catch (e) {
    if (e instanceof PolicyError) return deny();
    throw e;
  }
}

/** The most restrictive effective policy across the global values and every profile's overrides (each tightened by
 * the project): what a job gets when the helper can't tell which profile runs it. Broken -> everything off. */
export function strictest(cfg: unknown, projectPolicy: unknown): Policy {
  let cands: Policy[];
  try {
    if (!isObj(cfg)) throw new PolicyError("config must be a JSON object");
    const pp = checkProfiles(cfg.profilePolicy);
    cands = [undefined, ...Object.values(pp)].map((v) => jobOnly(effective(cfg.policy, projectPolicy, v)[0]));
  } catch (e) {
    if (e instanceof PolicyError) return deny();
    throw e;
  }
  const out = cands[0];
  for (const c of cands.slice(1)) {
    for (const k of BOOLS) out[k] = out[k] && c[k];
    out.sso_providers = out.sso_providers.filter((p) => c.sso_providers.includes(p));
    for (const k of ENUM_NAMES) if (rank(k, c[k]) < rank(k, out[k])) out[k] = c[k];
  }
  return out;
}

/** The policy a job gets when Chrome profile `profile` pulls it (GET /next): that profile's effective policy; an
 * unknown puller (no profile header) gets the strictest one. */
export function forPuller(cfg: unknown, profile: string | null | undefined, projectPolicy: unknown): Policy {
  if (!profile || profile === "unknown") return strictest(cfg, projectPolicy);
  return forConfig(cfg, profile, projectPolicy);
}

export function parseValue(name: string, text: string): Value {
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
  if (isEnum(name)) {
    const m = t.replaceAll("-", "_");
    if (!(ENUMS[name] as readonly string[]).includes(m)) {
      throw new PolicyError(`${name}: one of ${ENUMS[name].join(", ")}`);
    }
    return m;
  }
  if (["on", "true", "yes"].includes(t)) return true;
  if (["off", "false", "no"].includes(t)) return false;
  throw new PolicyError(`${name}: on or off`);
}

export function loosens(name: Name, old: Value, next: Value): boolean {
  if (name === "sso_providers") return (next as string[]).some((p) => !(old as string[]).includes(p));
  if (isEnum(name)) return rank(name, next as string) > rank(name, old as string);
  return next === true && old !== true;
}

/** Who a config change (before -> after, parsed config objects) loosens `name` for: null (jobs routed to no
 * profile, and every profile without its own value) and/or profile emails. Empty = not loosening. */
export function loosenedFor(before: Obj, after: Obj, name: Name): (string | null)[] {
  const pb = checkProfiles(before.profilePolicy), pa = checkProfiles(after.profilePolicy);
  const out: (string | null)[] = [];
  const profs = [...new Set([...Object.keys(pb), ...Object.keys(pa)])].sort();
  for (const who of [null, ...profs]) {
    const old = effective(before.policy, undefined, who ? pb[who] : undefined)[0][name];
    const next = effective(after.policy, undefined, who ? pa[who] : undefined)[0][name];
    if (loosens(name, old, next)) out.push(who);
  }
  return out;
}

export function describe(name: Name, value: Value): string {
  if (name === "anonymous_telemetry") {
    return "anonymous_telemetry = on: Keystand may send anonymous usage events (command, site, outcome; no keys, " +
      "accounts, IP or ID) once a day. See exactly what: keystand telemetry show.";
  }
  if (isEnum(name)) return `${name} = ${value}: ` + (VALUE_HELP[`${name}=${value}`] ?? HELP[name]) + ".";
  if (name === "sso_providers") {
    return `sso_providers = ${(value as string[]).join(", ") || "none"}: Keystand may click 'Sign in with ...' for ` +
      "these providers and pick this Chrome profile's account in their chooser.";
  }
  return `${name} = on: Keystand may ${HELP[name]}.`;
}
