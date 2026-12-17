// Which Chrome profile is signed in to which site (kgstores/siteprofiles.py): sites.json (keystand.sites/1)
// plus the hand-written profiles.json ({site: profile}, manual and authoritative), and the routing rule
// that picks the profile for a job. Pure functions over plain objects; the caller owns file I/O.
import { schemaIs } from "./compat.ts";
import { codePointCompare } from "./pyjson.ts";
import { defaultNotConnected } from "./defaultprofile.ts";

export const SCHEMA = "keystand.sites/1";
export const STATES = ["signed-in", "signed-out", "unknown"];
export const SOURCES = ["scan", "mint", "manual"];

export interface Row {
  profile: string;
  account: string | null;
  state: string;
  checkedAt: string | null;
  source: string;
}
export interface SitesDoc {
  schema: string;
  profiles: Record<string, { firstSeen?: string | null; lastSeen?: string | null }>;
  sites: Record<string, Row[]>;
}
export type Manual = Record<string, string>;

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

function parseIso(iso: unknown): number | null {
  if (typeof iso !== "string") return null;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Number.isNaN(t) ? null : t;
}

export function ageSeconds(iso: unknown, at?: string | null): number | null {
  const t = parseIso(iso);
  if (t === null) return null;
  const ref = at ? parseIso(at) : Date.now();
  if (ref === null) return null;
  return Math.max(0, Math.floor((ref - t) / 1000));
}

export function ageText(secs: number | null): string {
  if (secs === null) return "-";
  for (const [n, unit] of [[86400, "d"], [3600, "h"], [60, "m"]] as const) {
    if (secs >= n) return `${Math.floor(secs / n)}${unit} ago`;
  }
  return "just now";
}

export const empty = (): SitesDoc => ({ schema: SCHEMA, profiles: {}, sites: {} });

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

function row(x: unknown): Row | null {
  if (!isObj(x) || typeof x.profile !== "string" || !x.profile) return null;
  const acct = x.account;
  return {
    profile: x.profile,
    account: typeof acct === "string" && acct ? acct : null,
    state: STATES.includes(x.state) ? x.state : "unknown",
    checkedAt: typeof x.checkedAt === "string" ? x.checkedAt : null,
    source: SOURCES.includes(x.source) ? x.source : "scan",
  };
}

/** Whatever was on disk -> a valid document (wrapped form, bare {site: [rows]}, or {site: "profile"}). */
export function normalize(raw: unknown): SitesDoc {
  const d = empty();
  if (!isObj(raw)) return d;
  const wrapped = schemaIs(raw.schema, SCHEMA) || isObj(raw.sites);
  const sites = wrapped ? raw.sites : raw;
  if (wrapped && isObj(raw.profiles)) {
    for (const [p, v] of Object.entries(raw.profiles)) {
      if (isObj(v)) d.profiles[p] = { firstSeen: v.firstSeen ?? null, lastSeen: v.lastSeen ?? null };
    }
  }
  for (const [site, rows0] of Object.entries(isObj(sites) ? sites : {})) {
    let rows: unknown = rows0;
    if (typeof rows === "string") rows = [{ profile: rows, state: "unknown", source: "manual" }];
    if (Array.isArray(rows)) {
      const good = rows.map(row).filter((r): r is Row => !!r);
      if (good.length) d.sites[site] = good;
    }
  }
  return d;
}

export function touchProfile(d: SitesDoc, profile: string | null, at?: string, minGap = 300): boolean {
  if (!profile || profile === "unknown") return false;
  at = at || now();
  const p = d.profiles[profile];
  if (!p) {
    d.profiles[profile] = { firstSeen: at, lastSeen: at };
    return true;
  }
  const age = ageSeconds(p.lastSeen, at);
  if (age === null || age >= minGap) {
    p.lastSeen = at;
    if (!("firstSeen" in p)) p.firstSeen = at;
    return true;
  }
  return false;
}

export function record(
  d: SitesDoc,
  site: string,
  profile: string,
  account: unknown,
  state: string,
  source: string,
  at?: string,
): Row | null {
  if (!site || !profile || !STATES.includes(state)) return null;
  const rows = (d.sites[site] ??= []);
  const prev = rows.find((r) => r.profile === profile);
  let acct: string | null = account === null || account === undefined ? null : account as string;
  if (acct !== null && !(typeof acct === "string" && [...acct].length > 0 && [...acct].length <= 200)) acct = null;
  if (acct === null && prev && source === "mint" && state === "signed-in") acct = prev.account;
  const n: Row = { profile, account: acct, state, checkedAt: at || now(), source };
  if (prev) rows[rows.indexOf(prev)] = n;
  else rows.push(n);
  return n;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Profiles in `live` that `want` names: an exact email first, else any substring. */
export function matchProfile(want: string | null | undefined, live: string[]): string[] {
  const w = (want || "").toLowerCase();
  const exact = live.filter((p) => p.toLowerCase() === w);
  return exact.length ? exact : live.filter((p) => p.toLowerCase().includes(w));
}

export function rowsFor(d: SitesDoc, manual: Manual, site: string | null = null): Record<string, unknown>[] {
  const out: Record<string, any>[] = [];
  const sites = site === null
    ? [...new Set([...Object.keys(d.sites), ...Object.keys(manual)])].sort(codePointCompare)
    : [site];
  for (const s of sites) {
    const mp = manual[s];
    let seenManual = false;
    for (const r0 of d.sites[s] ?? []) {
      const r: Record<string, any> = { ...r0, site: s, via: r0.source };
      if (mp && r.profile === mp) {
        r.source = "manual";
        seenManual = true;
      }
      out.push(r);
    }
    if (mp && !seenManual) {
      out.push({ site: s, profile: mp, account: null, state: "unknown", checkedAt: null, source: "manual", via: null });
    }
  }
  const cols = ["site", "profile", "account", "state", "checkedAt", "source", "via"];
  out.sort((a, b) => codePointCompare(a.site, b.site) || codePointCompare(a.profile, b.profile));
  return out.map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? null])));
}

const fmt = (p: string, r: Row | undefined) => r && r.account ? `${p} (as ${r.account})` : p;

function ambiguous(site: string, profiles: string[], forSite: Record<string, Row>): string {
  return `several Chrome profiles are signed in to ${site}: ${profiles.map((p) => fmt(p, forSite[p])).join(", ")}. ` +
    `Choose one with --profile <email>, or --account <${site} login>, ` +
    `or save a default: keystand profiles set ${site} <profile>.`;
}

export interface Route {
  target: string | null;
  error: string | null;
  kind: string | null;
  candidates: { profile: string; account: string | null }[];
}

/** Which connected profile runs a job. Never guesses. (kgstores.siteprofiles.route) */
export function route(
  d: SitesDoc,
  manual: Manual,
  want: string | null,
  site: string | null,
  account: string | null,
  live0: string[],
  dflt: string | null = null,
): Route {
  const live = [...live0];
  const forSite: Record<string, Row> = {};
  if (site) { for (const r of d.sites[site] ?? []) forSite[r.profile] = r; }
  const out = (
    target: string | null = null,
    error: string | null = null,
    kind: string | null = null,
    cands: string[] = [],
  ): Route => ({
    target,
    error,
    kind,
    candidates: cands.map((p) => ({ profile: p, account: forSite[p]?.account ?? null })),
  });
  const state = (p: string) => forSite[p]?.state;
  let pool = live;
  if (want) {
    const hits = matchProfile(want, live);
    if (hits.length !== 1) {
      return out(
        null,
        `no single connected Chrome profile matches '${want}' (connected: ${live.join(", ") || "none"})`,
        "no-match",
        hits,
      );
    }
    if (!account) return out(hits[0]);
    pool = hits;
  }
  if (account) {
    if (!site) return out(null, "--account needs a site", "no-account");
    const ok = pool.filter((p) => state(p) === "signed-in" && same(forSite[p].account, account));
    if (ok.length === 1) return out(ok[0]);
    if (ok.length > 1) return out(null, ambiguous(site, ok, forSite), "ambiguous", ok);
    // Some sites (Cloudflare) never show their login email, so a signed-in profile's site account stays unknown. The
    // account then names a Chrome profile (its own email) that is signed in and unrecorded: that is the one.
    const named = pool.filter((p) =>
      state(p) === "signed-in" && !forSite[p].account && matchProfile(account, [p]).length === 1
    );
    if (named.length === 1) return out(named[0]);
    const known = pool.filter((p) => state(p) === "signed-in").map((p) => fmt(p, forSite[p]));
    return out(
      null,
      `no connected Chrome profile is known to be signed in to ${site} as '${account}'` +
        (known.length ? ` (signed in: ${known.join(", ")})` : "") +
        `. Run \`keystand profiles scan ${site}\` to refresh, or pass --profile.`,
      "no-account",
      pool,
    );
  }
  const mp = site ? manual[site] : null;
  if (mp) {
    const hit = matchProfile(mp, live);
    if (hit.length === 1) return out(hit[0]);
  }
  if (!live.length) return out();
  // the human's default Chrome profile (settings default_profile): only when several are connected and nothing above
  // named one; a default that isn't connected is said, never swapped for another profile
  if (dflt && live.length > 1) {
    const hit = matchProfile(dflt, live);
    if (hit.length === 1) return out(hit[0]);
    return out(null, defaultNotConnected(dflt, live), "default-not-connected", live);
  }
  if (!site) {
    if (live.length > 1) {
      return out(
        null,
        `Keystand is running in several Chrome profiles (${
          live.join(", ")
        }). Pass --profile <email> or set KEYSTAND_PROFILE.`,
        "none-signed-in",
        live,
      );
    }
    return out(live[0]);
  }
  const signed = live.filter((p) => state(p) === "signed-in");
  if (signed.length === 1) return out(signed[0]);
  if (signed.length > 1) return out(null, ambiguous(site, signed, forSite), "ambiguous", signed);
  if (live.length === 1) return out(live[0]);
  const maybe = live.filter((p) => state(p) !== "signed-out");
  if (maybe.length === 1) return out(maybe[0]);
  return out(
    null,
    `no connected Chrome profile is known to be signed in to ${site} (several Chrome profiles are connected: ` +
      `${live.join(", ")}). Sign in to ${site} in one of them, then \`keystand profiles scan ${site}\`; ` +
      `or pass --profile <email>, or save a default: keystand profiles set ${site} <profile>.`,
    "none-signed-in",
    live,
  );
}
