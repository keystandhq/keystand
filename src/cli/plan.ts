// `keystand plan <site|VAR>... [--file list.txt] [--profile EMAIL] [--json]` (keystand.plan/1): before a batch of
// gets, which sites Keystand can do end to end and what the human must do first for the rest. Read-only: it reads
// the recipes, the ledger (ledger.json), the settings, sites.json and sites/access.json, and asks a running helper
// for its connected profiles; it never contacts a site, never mints and never opens a tab.
//
// Each site lands in one group:
//   ready        reuse a tracked key, or make one (signing in or up the way the settings allow)
//   you_first    the human has steps first (access.json humanSteps, a sign-in the settings don't allow, a choice)
//   cant         access.json says Keystand can't do it (endToEnd "no")
//   not_learned  no recipe yet (or only one written from the docs, never run): an agent has to learn it first
// plus one deduplicated "Before you start" checklist (helper, pairing, settings, approvals, accounts).
// status ok (every site ready, nothing blocking), partly_ready (startNow names the ready sites an agent can get now;
// the rest wait for the human) or needs_human (none can start). Exit 0 for ok and partly_ready, 2 needs_human,
// 1 error: an agent reads exit 0 as "start the startNow sites" and still relays you_first and beforeYouStart.
// deno-lint-ignore-file no-explicit-any
import { pairNext } from "./chromes.ts";
import * as fs from "../core/fs.ts";
import { join, resolve } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { env } from "../core/compat.ts";
import { listRecipes, type Places, resolveRecipe } from "../core/resolve.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { Ledger } from "../core/ledger.ts";
import * as P from "../core/policy.ts";
import * as sites from "../core/siteprofiles.ts";
import { loadPatternFiles } from "../core/catalog.ts";
import * as A from "../core/access.ts";
import { minEngineOf } from "./dryrun.ts";
import { projectPolicy } from "./telemetry.ts";
import { call, type Ctx, UsageError } from "./next.ts";
import { loadTerms } from "./terms.ts";
import { scan } from "../helper/projectscan.ts";
import { browserIsPlaywright } from "../helper/phase4.ts";

type Obj = Record<string, any>;
export const SCHEMA = "keystand.plan/1";
export type Group = "ready" | "you_first" | "cant" | "not_learned";
export const GROUPS: [Group, string][] = [
  ["ready", "READY"],
  ["you_first", "YOU FIRST"],
  ["cant", "CAN'T"],
  ["not_learned", "NOT LEARNED YET"],
];

// ---------- inputs ----------
export const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{1,99}$/;
const SUFFIXES = ["_API_KEY", "_API_TOKEN", "_ACCESS_TOKEN", "_AUTH_TOKEN", "_SECRET_KEY", "_TOKEN", "_KEY", "_SECRET"];

/** One site or env var name per line; blank lines and # comments skipped. A `NAME=value` line keeps only NAME (the
 * rest is dropped unread), so pointing it at an env template works without the value ever being kept. */
export function parseList(text: string): string[] {
  const out: string[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/#.*$/, "").trim();
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const name = line.split(/[=\s]/)[0];
    if (name) out.push(name);
  }
  return out;
}

/** {VAR: site}: each recipe's envVar and envAliases, then the key pattern catalog's envVars. */
export async function envMap(places: Places, repo: string | null): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  for (const x of await listRecipes({ ...places, warn: () => {} })) {
    const [r] = await resolveRecipe(x.site, { ...places, warn: () => {} });
    if (!r || typeof r !== "object") continue;
    for (const v of [r.envVar, ...(Array.isArray(r.envAliases) ? r.envAliases : [])]) {
      if (typeof v === "string" && ENV_NAME_RE.test(v)) m[v] ??= x.site;
    }
  }
  if (repo) {
    try {
      for (const f of await loadPatternFiles(join(repo, "patterns"))) {
        const d = f.data as Obj;
        for (const kt of Array.isArray(d?.keyTypes) ? d.keyTypes : []) {
          for (const v of Array.isArray(kt?.envVars) ? kt.envVars : []) {
            if (typeof v === "string" && ENV_NAME_RE.test(v) && typeof kt.site === "string") m[v] ??= kt.site;
          }
        }
      }
    } catch { /* no catalog: recipes only */ }
  }
  return m;
}

/** An env var name -> a site: the exact name first, then the name without its _API_KEY/_TOKEN/... suffix. */
export function siteForVar(v: string, map: Record<string, string>, known: Set<string>): string | null {
  if (map[v]) return map[v];
  for (const suf of SUFFIXES) {
    if (!v.endsWith(suf) || v.length === suf.length) continue;
    const base = v.slice(0, -suf.length).toLowerCase();
    for (const c of [base.replaceAll("_", "-"), base.replaceAll("_", "")]) if (known.has(c)) return c;
  }
  // a one-word name nobody knows yet (FAL_KEY -> fal): still a site, just not learned
  for (const suf of SUFFIXES) {
    const base = v.endsWith(suf) ? v.slice(0, -suf.length) : "";
    if (base && !base.includes("_") && pyMatch(SITE_RE, base.toLowerCase())) return base.toLowerCase();
  }
  return null;
}

// ---------- the data plan reads ----------
export interface PlanData {
  places: Places;
  access: A.Loaded;
  domains: Record<string, string[]>;
  envMap: Record<string, string>;
  config: unknown; // ~/.keystand/config.json (parsed; {} when missing)
  projectPolicy: unknown;
  profile: string | null; // --profile
  helper: Obj[] | null; // the helper's /profiles answer; null = not running
  /** this run's browser is Playwright: nothing about the Keystand extension (its pairing, profile or engine) applies */
  playwright?: boolean;
  ledger: Obj[];
  sitesDoc: sites.SitesDoc;
  manual: sites.Manual;
  termsFeedDir?: string | null;
  termsDirs?: (string | null)[]; // where recorded sign-up terms are read from (keystand terms)
}

// ---------- the plan ----------
interface Item {
  id: string;
  text: string; // "{sites}" is replaced by the site(s) it applies to
  blocking: boolean; // the human must do it (exit 2); false: a tip, or something an agent can do (start serve)
  order: number;
  sites: string[];
}
export interface SiteRow {
  input: string;
  site: string | null;
  group: Group;
  how: string | null; // ready: how Keystand does it
  steps: string[]; // you_first: what the human does, in order
  reasons: string[]; // cant / not_learned: why
  notes: string[];
  mints: boolean; // makes a new key (one approval each with mint_approval popup)
  recipe: { found: boolean; level: string | null; source: string | null; minEngine: number | null };
  reuse: { key_id: string; label: string | null } | null;
  access: Obj | null;
  profile: string | null;
  route: string | null; // reuse, signed-in, google, email-code, ...
  noAccountSeen: boolean; // Keystand has never seen an account of yours on the site: this may be a sign-up
}

const ROUTE_TEXT: Record<string, string> = {
  google: "Google",
  github: "GitHub",
  microsoft: "Microsoft",
  "email-code": "an emailed code",
  "magic-link": "an emailed sign-in link",
  password: "the password Chrome saved",
  "sso-enterprise": "your company's SSO",
};
const PREF = ["google", "github", "microsoft", "email-code", "magic-link", "password"];
const BLOCKER_TEXT: Record<string, string> = {
  "password-only": "signs in only with a password (Chrome must have it saved, or you sign in yourself)",
  captcha: "shows a CAPTCHA (only you solve those)",
  phone: "asks for a phone number or SMS code",
  payment: "needs a payment method",
  "paid-plan": "needs a paid plan",
  "signups-closed": "isn't taking new sign-ups",
  "account-link-password": "linking the account asks for your password",
  "cluster-or-project": "needs a project or cluster created first",
  popup: "signs in through a popup window",
  "invite-only": "is invite-only",
  region: "isn't available in every region",
  "manual-review": "reviews new accounts by hand",
  passkey: "asks for a passkey or Touch ID at sign-in (only you finish those)",
};
const SSO = ["google", "github", "microsoft"];

function signInAllowed(p: P.Policy, r: string): boolean {
  if (!p.sign_in) return false;
  if (SSO.includes(r)) return p.sso_providers.includes(r);
  if (r === "email-code") return p.email_codes;
  if (r === "magic-link") return p.magic_links;
  return r === "password";
}
function signUpAllowed(p: P.Policy, r: string): boolean {
  if (!p.sign_up) return false;
  if (SSO.includes(r)) return p.sso_providers.includes(r);
  if (r === "email-code") return p.email_codes;
  if (r === "magic-link") return p.magic_links;
  return false; // never a password (Keystand never types one), never enterprise SSO
}
const ordered = (rs: string[]) =>
  [...rs].sort((a, b) => PREF.indexOf(a) - PREF.indexOf(b)).filter((r) => PREF.includes(r));

/** The one setting change that would let Keystand sign in by one of `routes`, as [id, command], or null. */
function signInAdvice(p: P.Policy, routes: string[]): [string, string] | null {
  if (!p.sign_in) return ["sign_in", "keystand settings set sign_in on"];
  for (const r of ordered(routes)) {
    if (SSO.includes(r) && !p.sso_providers.includes(r)) {
      return [`sso_${r}`, `keystand settings set sso_providers ${[...p.sso_providers, r].join(",")}`];
    }
    if (r === "email-code" && !p.email_codes) return ["email_codes", "keystand settings set email_codes on"];
    if (r === "magic-link" && !p.magic_links) return ["magic_links", "keystand settings set magic_links on"];
  }
  return null;
}

/** Routes a recipe names (signIn.sso, signIn.emailCode), when access.json has nothing for the site. */
function recipeRoutes(r: Obj | null): string[] | null {
  const si = r && typeof r.signIn === "object" && r.signIn ? r.signIn : null;
  if (!si) return null;
  const out: string[] = [];
  for (const s of Array.isArray(si.sso) ? si.sso : []) if (SSO.includes(s)) out.push(s);
  if (si.emailCode) out.push("email-code");
  if (si.magicLink) out.push("magic-link");
  return out.length ? out : null;
}

export async function buildPlan(inputs: string[], d: PlanData): Promise<Obj> {
  const items = new Map<string, Item>();
  const add = (row: SiteRow | null, it: Omit<Item, "sites">) => {
    const cur = items.get(it.id) ?? { ...it, sites: [] };
    if (row?.site && !cur.sites.includes(row.site)) cur.sites.push(row.site);
    cur.blocking ||= it.blocking;
    items.set(it.id, cur);
    if (row && it.blocking) row.steps.push(it.text.replaceAll("{sites}", row.site ?? ""));
  };
  const known = new Set([
    ...Object.keys(d.domains),
    ...Object.keys(d.access.access?.sites ?? {}),
    ...Object.values(d.envMap),
  ]);
  for (const x of await listRecipes({ ...d.places, warn: () => {} })) known.add(x.site);

  // inputs -> sites (dedupe; an env name shows as "site (VAR)")
  const rows: SiteRow[] = [];
  const bySite = new Map<string, SiteRow>();
  const blank = (input: string, site: string | null): SiteRow => ({
    input,
    site,
    group: "not_learned",
    how: null,
    steps: [],
    reasons: [],
    notes: [],
    mints: false,
    recipe: { found: false, level: null, source: null, minEngine: null },
    reuse: null,
    access: null,
    profile: null,
    route: null,
    noAccountSeen: false,
  });
  for (const raw of inputs) {
    const input = raw.trim();
    if (!input) continue;
    let site: string | null;
    if (ENV_NAME_RE.test(input)) site = siteForVar(input, d.envMap, known);
    else site = pyMatch(SITE_RE, input.toLowerCase()) ? input.toLowerCase() : null;
    if (site && bySite.has(site)) {
      const r = bySite.get(site)!;
      if (input !== site && !r.input.split(", ").includes(input)) r.input += `, ${input}`;
      continue;
    }
    const row = blank(input, site);
    if (!site) {
      row.reasons.push(
        ENV_NAME_RE.test(input)
          ? `no site Keystand knows uses ${input}: name the site instead (keystand plan <site>)`
          : `${JSON.stringify(input.slice(0, 64))} isn't a site name (lowercase letters, digits, - and _)`,
      );
    } else bySite.set(site, row);
    rows.push(row);
  }

  const live = d.helper ? d.helper.map((x) => String(x.profile)) : [];
  const accessSites = d.access.access?.sites ?? {};
  for (const row of rows) {
    const site = row.site;
    if (!site) continue;
    const [r, meta] = await resolveRecipe(site, { ...d.places, warn: () => {} });
    const level = meta?.level ?? null;
    row.recipe = { found: !!r, level, source: meta?.source ?? null, minEngine: r ? minEngineOf(r) : null };
    const acc = accessSites[site] ?? null;
    if (acc) {
      const last = A.lastChecked(acc);
      row.access = {
        endToEnd: acc.endToEnd,
        signIn: acc.signIn,
        signUp: acc.signUp,
        blockers: acc.blockers,
        humanSteps: acc.humanSteps,
        checked: last ? { by: last.by, date: last.date } : null,
      };
    }
    const domain = d.domains[site]?.[0] ?? null;

    // 1. a tracked key: get reuses it (the same pool as get: live, value known)
    const pool = d.ledger.filter((e) =>
      e && e.site === site && e.status === "active" && e.valueKnown !== false && typeof e.id === "string"
    );
    if (pool.length === 1) {
      row.group = "ready";
      row.route = "reuse";
      row.reuse = { key_id: pool[0].id, label: pool[0].label ?? null };
      row.how = `reuse the key Keystand already has (${pool[0].label ?? pool[0].id})`;
      continue;
    }
    if (pool.length > 1) {
      row.group = "you_first";
      row.route = "reuse";
      add(row, {
        id: `steps:${site}:choose`,
        text: `Say which of the ${pool.length} live ${site} keys to use: keystand get ${site} --id <key_id> ` +
          "(keystand list shows them)",
        blocking: true,
        order: 2,
      });
      continue;
    }

    // 2. access.json says it can't be done
    if (acc?.endToEnd === "no") {
      row.group = "cant";
      row.reasons.push(
        ...(acc.blockers.length ? acc.blockers.map((b) => BLOCKER_TEXT[b]) : acc.humanSteps.slice(0, 1)),
      );
      if (!row.reasons.length) row.reasons.push(`Keystand can't get a ${site} key by itself`);
      row.notes.push(...acc.humanSteps);
      continue;
    }

    // 3. no recipe (or one only written from the docs). access.json still says what the human does first
    if (!r || level === "docs-only") {
      const learn = `keystand learn start ${site}${!r && !known.has(site) ? " --domains <its domain>" : ""}`;
      if (acc?.endToEnd === "after-setup") {
        const steps = acc.humanSteps.length
          ? acc.humanSteps
          : acc.blockers.map((b) => `${site} ${BLOCKER_TEXT[b]}: do that part yourself`);
        if (!steps.length) steps.push(`Set up your ${site} account first`);
        steps.forEach((s, i) => add(row, { id: `steps:${site}:${i}`, text: s, blocking: true, order: 2 }));
        row.notes.push(`then an agent learns it the first time (${learn})`);
        row.group = "you_first";
        continue;
      }
      row.group = "not_learned";
      row.reasons.push(
        r
          ? `only written from ${site}'s docs, never run: an agent tests it first (keystand recipe test ${site}) or learns it (${learn})`
          : acc
          ? `an agent learns it the first time (${learn})`
          : known.has(site)
          ? `not learned yet: an agent would have to learn it (${learn})`
          : `Keystand doesn't know ${site} yet: an agent would have to learn it (${learn})`,
      );
      continue;
    }

    // 4. Keystand knows the site: what stands between the human and a new key
    row.mints = true;
    let target: string | null = d.profile;
    if (d.helper && live.length && !d.playwright) {
      const rt = sites.route(
        d.sitesDoc,
        d.manual,
        d.profile,
        site,
        null,
        live,
        (d.config as Obj | null)?.default_profile as string | null ?? null,
      );
      target = rt.target ?? (live.length === 1 ? live[0] : null);
      if (rt.error) {
        add(row, {
          id: `profile:${site}`,
          text: `Choose the Chrome profile for {sites}: keystand plan ${site} --profile EMAIL ` +
            `(or keystand profiles set ${site} <profile>)`,
          blocking: true,
          order: 1,
        });
      }
      const eng = target ? d.helper.find((x) => x.profile === target)?.engine : undefined;
      const need = row.recipe.minEngine ?? 0;
      if (typeof eng === "number" && eng < need) {
        add(row, {
          id: `engine:${need}`,
          text: `Update the Keystand extension (it runs engine ${eng}; {sites} needs engine ${need})`,
          blocking: true,
          order: 0,
        });
      }
    }
    row.profile = target;
    const pol = P.forConfig(d.config, target, d.projectPolicy);

    if (acc?.endToEnd === "after-setup") {
      const steps = acc.humanSteps.length
        ? acc.humanSteps
        : acc.blockers.map((b) => `${site} ${BLOCKER_TEXT[b]}: do that part yourself`);
      steps.forEach((s, i) => add(row, { id: `steps:${site}:${i}`, text: s, blocking: true, order: 2 }));
      if (!steps.length) {
        add(row, { id: `steps:${site}`, text: `Set up your ${site} account first`, blocking: true, order: 2 });
      }
    }

    const siteRows = d.sitesDoc.sites[site] ?? [];
    const mine = siteRows.filter((x) => !target || x.profile === target);
    const signedIn = mine.some((x) => x.state === "signed-in");
    const hadAccount = signedIn || mine.some((x) => x.state === "signed-out") ||
      d.ledger.some((e) => e && e.site === site);
    row.noAccountSeen = !hadAccount;
    if (signedIn) {
      row.route = "signed-in";
      row.how = "you're signed in, so Keystand makes the key";
    } else {
      const inRoutes = acc ? acc.signIn : recipeRoutes(r); // null: not known
      const upRoutes = acc ? acc.signUp : inRoutes;
      // a sign-up Keystand can do by itself: sign_up and accept_terms on, and an allowed route (any, when unknown)
      const okUp = hadAccount
        ? []
        : upRoutes === null
        ? (pol.sign_up ? ["?"] : [])
        : ordered(upRoutes.filter((x) => signUpAllowed(pol, x)));
      const upTerms = okUp.length > 0 && pol.accept_terms;
      if (inRoutes === null || !inRoutes.length) {
        row.how = hadAccount
          ? "make the key (signs in if needed; sign-in routes not checked yet)"
          : "make the key (no account? sign up there first; sign-in routes not checked yet)";
      } else {
        const okIn = ordered(inRoutes.filter((x) => signInAllowed(pol, x)));
        if (okIn.length) {
          row.route = okIn[0];
          const via = ROUTE_TEXT[okIn[0]];
          row.how = hadAccount
            ? `sign in with ${via} if needed, then make the key`
            : upTerms && okUp.includes(okIn[0])
            ? `no account seen: Keystand signs you up with ${via}, then makes the key`
            : `sign in with ${via} and make the key (no account? sign up there first)`;
          if (okIn[0] === "password") row.notes.push("Chrome must have your password saved; else sign in yourself");
        } else {
          const adv = signInAdvice(pol, inRoutes);
          const where = domain ? ` (${domain})` : "";
          add(row, {
            id: `signin:${adv ? adv[0] : "self"}:${site}`,
            text: adv
              ? `Sign in to {sites}${where} in Chrome yourself, or let Keystand do it: ${adv[1]}`
              : `Sign in to {sites}${where} in Chrome yourself (Keystand can't use ${
                inRoutes.map((x) => ROUTE_TEXT[x]).join(" or ")
              })`,
            blocking: true,
            order: 3,
          });
        }
        if ((row.route === "google" || (okUp[0] === "google" && upTerms)) && pol.trusted_clicks !== "chooser") {
          add(row, {
            id: "trusted_clicks",
            text: "Google's account chooser may need your click for {sites} (or let Keystand click your own " +
              "account there: keystand settings set trusted_clicks chooser)",
            blocking: false,
            order: 7,
          });
        }
      }
      if (!hadAccount && !upTerms) {
        const why = !pol.sign_up
          ? "Keystand won't create one: sign_up is off; to let it: keystand settings set sign_up on"
          : !okUp.length
          ? "Keystand can't sign up there by itself"
          : "a sign-up needs accept_terms: keystand settings set accept_terms on";
        add(row, {
          id: `account:${why}`,
          text: `If you have no account on {sites} yet, make one first (${why})`,
          blocking: false,
          order: 5,
        });
      }
    }
    const terms = row.noAccountSeen ? await loadTerms(site, d.termsDirs ?? [], d.termsFeedDir ?? null) : null;
    const links = [...new Set((terms?.agreements ?? []).flatMap((a) => a.links))];
    if (links.length) {
      add(row, {
        id: `terms:${site}`,
        text: `Signing up for {sites} means accepting ${links.join(" , ")} (more: keystand terms ${site})`,
        blocking: false,
        order: 5,
      });
    }
    if (acc?.endToEnd === "yes" && acc.blockers.length) {
      row.notes.push(...acc.blockers.map((b) => `${site} ${BLOCKER_TEXT[b]}`));
    }
    row.group = row.steps.length ? "you_first" : "ready";
  }

  // the helper and the approvals, once for every site that makes a key
  const minting = rows.filter((x) => x.mints && (x.group === "ready" || x.group === "you_first"));
  if (minting.length) {
    if (d.helper === null) {
      items.set("serve", {
        id: "serve",
        text: "Start Keystand: keystand start",
        blocking: false,
        order: 0,
        sites: minting.map((x) => x.site!),
      });
    } else if (!live.length && !d.playwright) {
      items.set("pair", {
        id: "pair",
        text: `Pair Chrome: ${pairNext(Deno.build.os)} (already paired? open Chrome)`,
        blocking: true,
        order: 0,
        sites: minting.map((x) => x.site!),
      });
    }
    const pols = minting.map((x) => P.forConfig(d.config, x.profile, d.projectPolicy).mint_approval);
    const n = (m: string) => pols.filter((p) => p === m).length;
    if (n("popup")) {
      items.set("mint_popup", {
        id: "mint_popup",
        text: d.playwright && !live.length
          ? `Type yes at the terminal for ${n("popup")} new key${n("popup") > 1 ? "s" : ""} (the Playwright way has ` +
            "no popup; an agent's keystand get --yes is that yes) (or let agents make keys without asking: " +
            "keystand settings set mint_approval trusted)"
          : `Approve ${n("popup")} new key${n("popup") > 1 ? "s" : ""} in the Keystand popup when it asks ` +
            "(or let agents make keys without asking: keystand settings set mint_approval trusted)",
        blocking: false,
        order: 6,
        sites: minting.filter((_, i) => pols[i] === "popup").map((x) => x.site!),
      });
    }
    if (n("terminal")) {
      items.set("mint_terminal", {
        id: "mint_terminal",
        text: `Type yes at the terminal for ${n("terminal")} new key${n("terminal") > 1 ? "s" : ""} ` +
          "(mint_approval is terminal: an agent's get stops there; popup or trusted work for agents)",
        blocking: true,
        order: 6,
        sites: minting.filter((_, i) => pols[i] === "terminal").map((x) => x.site!),
      });
    }
  }

  const count = (g: Group) => rows.filter((x) => x.group === g).length;
  const checklist = [...items.values()].sort((a, b) => a.order - b.order).map((it) => {
    const own = it.id.startsWith("steps:");
    const s = it.sites.join(", ");
    return {
      id: it.id,
      text: own ? `${s}: ${it.text}` : it.text.replaceAll("{sites}", s),
      sites: it.sites,
      blocking: it.blocking,
    };
  });
  const blocking = checklist.some((c) => c.blocking);
  const allReady = rows.length > 0 && count("ready") === rows.length;
  // the ready sites no blocking item names (pairing, terminal approvals): an agent can get these now
  const held = new Set(checklist.filter((c) => c.blocking).flatMap((c) => c.sites));
  const startNow = rows.filter((x) => x.group === "ready" && x.site && !held.has(x.site)).map((x) => x.site!);
  return {
    schema: SCHEMA,
    status: allReady && !blocking ? "ok" : startNow.length ? "partly_ready" : "needs_human",
    startNow,
    summary: {
      total: rows.length,
      ready: count("ready"),
      youFirst: count("you_first"),
      cant: count("cant"),
      notLearned: count("not_learned"),
      text: summaryText(rows.length, count),
    },
    profile: d.profile,
    helper: d.helper === null ? { running: false, connected: [] } : {
      running: true,
      connected: live,
      engines: Object.fromEntries(d.helper.map((x) => [x.profile, x.engine ?? null])),
    },
    accessFile: d.access.source,
    sites: rows,
    beforeYouStart: checklist,
  };
}

function summaryText(total: number, count: (g: Group) => number): string {
  if (!total) return "no sites";
  if (count("ready") === total) return total === 1 ? "1 site, ready" : `All ${total} ready`;
  const parts = [`${count("ready")} of ${total} ready`];
  if (count("you_first")) parts.push(`${count("you_first")} need${count("you_first") === 1 ? "s" : ""} you first`);
  if (count("cant")) parts.push(`${count("cant")} can't be done`);
  if (count("not_learned")) parts.push(`${count("not_learned")} not learned yet`);
  return parts.join("; ");
}

/** The human text: summary, the four groups, then the checklist, once. READY is one line per way Keystand gets the
 * key ("sign in with Google if needed, then make the key: a, b, c"); YOU FIRST names each site and the checklist
 * steps it waits for, and the checklist holds every step (nothing is printed twice). */
export function renderText(p: Obj): string[] {
  const out: string[] = [];
  if (p.project) {
    out.push(...wrapLine("Found in this project: ", p.project.vars.join(", ")));
    if (p.project.unrecognised.length) {
      out.push(...wrapLine("Not sites Keystand knows: ", p.project.unrecognised.join(", ")));
    }
    out.push("");
  }
  out.push(p.summary.text, "");
  const rows = p.sites as SiteRow[];
  const cl = p.beforeYouStart as Obj[];
  const name = (r: SiteRow) => {
    const other = r.input.split(", ").filter((x) => x !== r.site);
    return r.site && other.length ? `${r.site} (${other.join(", ")})` : r.input;
  };
  const w = Math.min(34, Math.max(10, ...rows.map((r) => name(r).length))) + 2;
  const pad = (s: string) => s.length >= w ? s + "  " : s + " ".repeat(w - s.length);
  const listed = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
  for (const [g, title] of GROUPS) {
    const rs = rows.filter((r) => r.group === g);
    if (!rs.length) continue;
    out.push(title);
    if (g === "ready") {
      const byHow = new Map<string, string[]>();
      for (const r of rs) {
        const how = r.route === "reuse" ? "reuse the key Keystand already has" : r.how ?? "make the key";
        const who = r.route === "reuse" && r.reuse ? `${name(r)} (${r.reuse.label ?? r.reuse.key_id})` : name(r);
        byHow.set(how, [...(byHow.get(how) ?? []), who]);
      }
      for (const [how, who] of byHow) out.push(...wrapLine(`  ${how}: `, who.join(", ")));
    } else if (g === "you_first") {
      for (const r of rs) {
        const nums = cl.flatMap((c, i) => c.blocking && r.site && c.sites.includes(r.site) ? [i + 1] : []);
        const after = nums.length ? `after step${nums.length > 1 ? "s" : ""} ${listed(nums.map(String))} below` : "";
        const then = r.notes.filter((n) => n.startsWith("then "));
        out.push(`  ${pad(name(r))}${[after, ...then].filter(Boolean).join(", ")}`.trimEnd());
      }
    } else for (const r of rs) out.push(`  ${pad(name(r))}${r.reasons.join("; ")}`);
    out.push("");
  }
  if (cl.length) {
    out.push("Before you start");
    cl.forEach((c, i) => out.push(`  ${i + 1}. ${c.text}`));
  } else out.push("Nothing to do first.");
  const now = p.startNow as string[];
  if (now.length && now.length < p.summary.ready) { // a ready site held back by a step (a terminal approval)
    out.push("", `Ready now: ${now.join(", ")} (the other ready sites wait for the steps above)`);
  }
  return out;
}

/** `head` then `text` wrapped at 100 columns, continuation lines indented under the head's first word. */
function wrapLine(head: string, text: string, width = 100): string[] {
  const out: string[] = [];
  let line = head;
  for (const word of text.split(" ")) {
    if (line.length + word.length > width && line.trim() && line !== head) {
      out.push(line.trimEnd());
      line = "    ";
    }
    line += (line === head || line === "    " ? "" : " ") + word;
  }
  out.push(line.trimEnd());
  return out;
}

// ---------- the command ----------
async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readText(path));
  } catch {
    return null;
  }
}

export interface PlanDeps {
  helper?: () => Promise<Obj[] | null>;
  projectPolicy?: unknown;
  access?: A.Loaded;
  domains?: Record<string, string[]>;
  playwright?: boolean;
}

/** Everything plan reads, from disk (and the helper's /profiles when it answers). */
export async function gather(c: Ctx, profile: string | null, deps: PlanDeps = {}): Promise<PlanData> {
  const helper = deps.helper ?? (async () => {
    try {
      const [st, b] = await call(c.home, "GET", "/profiles", undefined, 3000);
      return st === 200 && Array.isArray(b) ? b : [];
    } catch {
      return null;
    }
  });
  const cfg = await readJson(join(c.home, "config.json"));
  const manual = await readJson(join(c.home, "profiles.json"));
  let led: Obj[] = [];
  try {
    led = await new Ledger(join(c.home, "ledger.json")).load();
  } catch { /* unreadable ledger: plan as if no keys are tracked */ }
  return {
    places: c.places,
    access: deps.access ?? await A.loadAccess(c.repo),
    domains: deps.domains ?? await A.loadDomains(c.repo),
    envMap: await envMap(c.places, c.repo),
    config: cfg ?? {},
    projectPolicy: "projectPolicy" in deps ? deps.projectPolicy : await projectPolicy(),
    profile,
    helper: await helper(),
    playwright: deps.playwright ?? await browserIsPlaywright(c.home, Deno.cwd()),
    ledger: led,
    sitesDoc: sites.normalize(await readJson(join(c.home, "sites.json"))),
    manual: manual && typeof manual === "object" && !Array.isArray(manual) ? manual as sites.Manual : {},
    termsFeedDir: c.places.feedDir ?? null,
    termsDirs: [c.places.userRecipes ?? null, c.repo ? join(c.repo, "recipes") : null],
  };
}

export async function cmdPlan(
  c: Ctx,
  pos: string[],
  flags: Record<string, string | true>,
  deps: PlanDeps = {},
): Promise<number> {
  const inputs = [...pos];
  const file = flags["--file"];
  if (file === true) throw new UsageError("--file needs a path");
  if (typeof file === "string") {
    const f = resolve(file);
    fs.allow(f);
    let text: string;
    try {
      text = await fs.readText(f);
    } catch (e) {
      c.err(`keystand: can't read ${file}: ${(e as Error).message.split("\n")[0]}`);
      return 1;
    }
    inputs.push(...parseList(text));
  }
  const profile = typeof flags["--profile"] === "string" ? flags["--profile"] : env("PROFILE") ?? null;
  const data = await gather(c, profile, deps);
  if (flags["--all"]) { // every site Keystand knows: recipes and the access directory
    const names = new Set<string>(Object.keys(data.access.access?.sites ?? {}));
    for (const x of await listRecipes({ ...c.places, warn: () => {} })) names.add(x.site);
    inputs.push(...[...names].sort());
  }
  let project: Obj | null = null;
  if (!inputs.length && !flags["--all"] && file === undefined) { // no names: the env vars this project reads
    const root = Deno.cwd();
    fs.allow(root);
    const known = new Set([...Object.keys(data.domains), ...Object.keys(data.access.access?.sites ?? {})]);
    const found = Object.keys((await scan(root)).vars).sort();
    const vars = found.filter((v) => {
      const s = siteForVar(v, data.envMap, known);
      return !!s && (!!data.envMap[v] || known.has(s));
    });
    if (vars.length) {
      inputs.push(...vars);
      project = { vars, unrecognised: found.filter((v) => !vars.includes(v) && /(_KEY|_TOKEN|_SECRET)$/.test(v)) };
    }
  }
  if (!inputs.length) {
    throw new UsageError(
      "plan <site|VAR> [<site|VAR>...] | --all [--file list.txt] [--profile EMAIL] [--json]\n" +
        "with no names it looks for env vars in this folder; none here belong to a site Keystand knows",
    );
  }
  const p = await buildPlan(inputs, data);
  if (project) p.project = project;
  if (flags["--json"]) c.out(dumps(p, { indent: 2, ensureAscii: false }));
  else for (const l of renderText(p)) c.out(l);
  return planExit(p);
}

/** 0 when some site can start now (status ok or partly_ready), 2 when none can without the human. */
export const planExit = (p: Obj): number => p.status === "needs_human" ? 2 : 0;
