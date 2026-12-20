// Cloudflare API tokens with real permissions, through Cloudflare's own API (kgstores/cloudflare.py; no dashboard
// driving).
//
//     keystand get cloudflare --perm r2:edit --scope bucket=media --label media-uploader
//
// A "token creator" token (User > API Tokens > Edit, the dashboard's "Create additional tokens" template) is kept in
// the project's stores like any key (variable CLOUDFLARE_TOKEN_CREATOR, never CLOUDFLARE_API_TOKEN; changed by the
// maintainer 2026-12-20, it used to be the recovery store only) and tracked in the ledger as site "cloudflare", label
// CREATOR_LABEL, perms ["api_tokens:edit"]. Two explicit steps (cliGet): step 1 `keystand get cloudflare --creator`
// makes it (the browser recipe; `--paste`: a person at a terminal), step 2 `keystand get cloudflare --perm ...` makes
// tokens with it. With it Keystand calls (https://api.cloudflare.com/client/v4 only):
//
//     GET    /user/tokens/permission_groups   ids, names, scopes (cached in <keystand home>/cloudflare.json)
//     GET    /accounts, /zones?name=          resolve account=<name>, zone=<domain> (optional)
//     POST   /user/tokens                     create: {name, policies, expires_on, condition}
//     GET    /user/tokens/{id}                read back what Cloudflare granted
//     DELETE /user/tokens/{id}                revoke
//     GET    /user/tokens                     list (discover: rows with no values)
//     GET    /user/tokens/verify              (with the minted token itself) is it valid?
//
// With no --perm, `get` asks for the wrangler preset (PRESETS.wrangler, also `--preset wrangler`): what Wrangler needs
// for everyday work on the account (Workers, KV, R2, D1, Pages, Queues, tail, zones/DNS/SSL in the account, user
// details and memberships), resolved against the live permission groups; groups the account doesn't offer are
// skipped and named in notes. Next to CLOUDFLARE_API_TOKEN in a .env it writes CLOUDFLARE_ACCOUNT_ID (public).
//
// Account ids: when the creator can't list accounts (the "Create additional tokens" template has no Account Settings
// Read), `detectAccounts` (the CLI: a helper job in the creator's Chrome profile that reads dash.cloudflare.com's URL
// path / account switcher) finds them; they are recorded on the creator (`cloudflare.accounts`).
//
// Perms are short aliases (`r2:read`, `dns:edit`, ...; `:write` = `:edit`) or the exact Cloudflare permission group
// name ("Workers R2 Storage Write"). The ledger records canonical perms: the alias, or `cf:<slugged group name>` for
// groups without one, with permsSource "cloudflare-api": what Cloudflare *says* the token has, read back after
// creation.
//
// Scope: account=<name|id> (default: the only account), zone=<domain|zone id>, bucket=<name> (+ jurisdiction=eu|
// fedramp, default "default"), ttl=90d|12h|none (default 90d), ip=<cidr> (repeatable), s3=true (deliver R2 S3
// credentials). Recorded scope (used for reuse matching): account=<first 8 hex of the id>, zone=<domain> (or
// z-<first 8 hex>), bucket=<name>, jurisdiction.
//
// R2 S3 credentials (developers.cloudflare.com/r2/api/tokens): Access Key ID = the token id; Secret Access Key =
// SHA-256 hex of the token value. With `--format s3` the token itself goes only to the recovery store and two linked
// ledger entries (derivedFrom = the token's ledger id, no perms, so a plain `get` never hands them out) are delivered
// as R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY.
//
// Secrets: the creator and minted tokens live in memory as `Secret` and only ever go into an Authorization header
// or a store; error text is redacted. Nothing here prints. Network: only the injected fetchFn, only
// https://api.cloudflare.com/client/v4, never following a redirect.
// deno-lint-ignore-file no-explicit-any
import * as fs from "../../core/fs.ts";
import * as permsMod from "../../core/perms.ts";
import { join, resolve as resolvePath } from "../../core/path.ts";
import { pyRepr } from "../../core/pyrepr.ts";
import { codePointCompare, dumps } from "../../core/pyjson.ts";
import { ConfigError } from "../../core/config.ts";
import { InvalidIdent, now, Secret, StoreError, valid } from "../stores/base.ts";
import { redact } from "../stores/runner.ts";
import { checkEnvPath, writeEnv } from "../stores/env_file.ts";
import { KEY_RE } from "../../core/patterns.ts";
import {
  check as checkLabel,
  creatorLabel,
  defaultLabel,
  freeLabel,
  isCreatorLabel,
  isLive,
  nameClash,
} from "../../core/labels.ts";
import { RECHECK_DELAYS_MS } from "../../playwright/revoke_proof.ts";
import { type Entry, type Flow, human, MintFailed, Project, result, setOn, type Target } from "../flow.ts";

export const SITE = "cloudflare";
export const API_MINT = "cloudflare"; // recipe field `apiMint: "cloudflare"` routes perm requests here
/** The first token creator's label; the n-th is `ks-cf-N` (creatorLabel). Older names stay creators (isCreatorLabel). */
export const CREATOR_LABEL = creatorLabel(1);
export const CREATOR_LABELS = [
  CREATOR_LABEL,
  "keystand-creator", // 1.0.68 (and keystand-creator-<profile>, by isCreatorLabel)
  "keystand-token-creator",
  "keyrack-token-creator",
  "keygal-token-creator",
]; // + labels from before
export { isCreatorLabel }; // ks-cf-N, and every older creator name
export const CREATOR_PERMS = ["api_tokens:edit"];
export const CREATOR_VAR = "CLOUDFLARE_TOKEN_CREATOR";
export const DEFAULT_VAR = "CLOUDFLARE_API_TOKEN"; // what wrangler and the Cloudflare SDKs read
export const S3_VARS = ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
export const SOURCE = "cloudflare-api";
export const API = "https://api.cloudflare.com/client/v4";
export const TIMEOUT = 20; // seconds
export const DEFAULT_TTL_DAYS = 90;
const DAY = 86_400_000, HOUR = 3_600_000;
export const CACHE_MAX_AGE = 7 * DAY;

export const ACCOUNT = "account", ZONE = "zone", BUCKET = "bucket", USER = "user";
// most specific first
export const SCOPE_KIND: Array<[string, string]> = [
  ["com.cloudflare.edge.r2.bucket", BUCKET],
  ["com.cloudflare.api.account.zone", ZONE],
  ["com.cloudflare.api.account", ACCOUNT],
  ["com.cloudflare.api.user", USER],
];

// alias -> exact Cloudflare permission group name. Checked against the live list at use: an alias whose group
// Cloudflare doesn't list is an error that names it (use the exact name instead).
export const ALIASES: Record<string, string> = {
  "account:read": "Account Settings Read",
  "account:edit": "Account Settings Write",
  "analytics:read": "Analytics Read",
  "account-analytics:read": "Account Analytics Read",
  "cache:purge": "Cache Purge",
  "d1:read": "D1 Read",
  "d1:edit": "D1 Write",
  "dns:read": "DNS Read",
  "dns:edit": "DNS Write",
  "kv:read": "Workers KV Storage Read",
  "kv:edit": "Workers KV Storage Write",
  "pages:read": "Pages Read",
  "pages:edit": "Pages Write",
  "queues:read": "Queues Read",
  "queues:edit": "Queues Write",
  "r2:read": "Workers R2 Storage Read",
  "r2:edit": "Workers R2 Storage Write",
  "r2-objects:read": "Workers R2 Storage Bucket Item Read",
  "r2-objects:edit": "Workers R2 Storage Bucket Item Write",
  "ssl:read": "SSL and Certificates Read",
  "ssl:edit": "SSL and Certificates Write",
  "workers:read": "Workers Scripts Read",
  "workers:edit": "Workers Scripts Write",
  "workers-routes:read": "Workers Routes Read",
  "workers-routes:edit": "Workers Routes Write",
  "workers-tail:read": "Workers Tail Read",
  "workers-ai:read": "Workers AI Read",
  "workers-ai:edit": "Workers AI Write",
  "zone:read": "Zone Read",
  "zone:edit": "Zone Write",
  "zone-settings:read": "Zone Settings Read",
  "zone-settings:edit": "Zone Settings Write",
};
// With bucket=<name>, account-level R2 perms can't be limited to a bucket; these are what can.
export const BUCKET_SWAP: Record<string, string> = { "r2:read": "r2-objects:read", "r2:edit": "r2-objects:edit" };

// Presets: named sets of permission groups (each item: Cloudflare's names for one group, first listed wins). Account
// groups cover the account, zone groups every zone in it, user groups the creator's own user. A group the account's
// list doesn't have is skipped (named in notes).
export const PRESETS: Record<string, string[][]> = {
  // what `wrangler` needs for everyday work (deploy, dev, tail, kv/r2/d1/queues/pages, routes, DNS)
  wrangler: [
    ["Account Settings Read"],
    ["User Details Read"],
    ["Memberships Read"],
    ["Workers Scripts Write"],
    ["Workers Routes Write"],
    ["Workers KV Storage Write"],
    ["Workers R2 Storage Write"],
    ["D1 Write"],
    ["Pages Write", "Cloudflare Pages Write"],
    ["Queues Write"],
    ["Workers Tail Read"],
    ["Zone Write"],
    ["Zone Settings Write"],
    ["DNS Write"],
    ["Email Routing Rules Write"],
    ["Email Routing Addresses Write"],
    ["SSL and Certificates Write"],
  ],
};
export const DEFAULT_PRESET = "wrangler";
/** `--preset master`: every permission group, over the whole account and the creator's user. Only on request. */
export const MASTER_PRESET = "master";
export const ACCOUNT_ID_VAR = "CLOUDFLARE_ACCOUNT_ID"; // what wrangler reads next to CLOUDFLARE_API_TOKEN

/** A preset's groups: [resolved (account/zone/bucket groups), user-level groups, names the account doesn't offer]. */
/** Cloudflare refuses a token (made through the API) that can manage tokens: "sub-token is not allowed to have
 * permissions to manage other tokens". Master leaves those groups out. */
const MANAGES_TOKENS = /api tokens|account api tokens/i;

export function resolvePreset(
  name: string,
  groups: any[],
): { resolved: Resolved; user: Resolved; missing: string[]; skipped?: string[] } {
  if (name.toLowerCase() === MASTER_PRESET) { // every permission group the account offers (the user asked for it)
    const res = new Map<string, any[]>(), user = new Map<string, any[]>(), skipped = new Set<string>();
    for (const g of groups) {
      const k = groupKind(g);
      if (k === "other") continue;
      if (MANAGES_TOKENS.test(String(g.name))) {
        skipped.add(String(g.name));
        continue;
      }
      const m = k === USER ? user : res;
      const c = canonical(g.name);
      m.set(c, [...(m.get(c) ?? []), g]);
    }
    const sort = (m: Map<string, any[]>): Resolved => [...m.entries()].sort((a, b) => codePointCompare(a[0], b[0]));
    return { resolved: sort(res), user: sort(user), missing: [], skipped: [...skipped].sort(codePointCompare) };
  }
  const items = PRESETS[name.toLowerCase()];
  if (!items) {
    throw new CFError(
      `unknown preset ${pyRepr(name)}; presets: ${[...Object.keys(PRESETS), MASTER_PRESET].join(", ")}`,
    );
  }
  const byName = new Map<string, any[]>();
  for (const g of groups) {
    const k = String(g.name).toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k)!.push(g);
  }
  const res = new Map<string, any[]>(), user = new Map<string, any[]>(), missing: string[] = [];
  for (const alts of items) {
    const hit = alts.map((n) => byName.get(n.toLowerCase())).find((gs) => gs && gs.length);
    if (!hit) {
      missing.push(alts[0]);
      continue;
    }
    const kinds = hit.map(groupKind);
    if (kinds.includes("other")) {
      missing.push(alts[0]);
      continue;
    }
    const usr = hit.filter((g) => groupKind(g) === USER), rest = hit.filter((g) => groupKind(g) !== USER);
    if (rest.length) res.set(canonical(rest[0].name), rest);
    if (usr.length) user.set(canonical(usr[0].name), usr);
  }
  const sort = (m: Map<string, any[]>): Resolved => [...m.entries()].sort((a, b) => codePointCompare(a[0], b[0]));
  return { resolved: sort(res), user: sort(user), missing };
}
const REVERSE: Record<string, string> = Object.fromEntries(
  Object.entries(ALIASES).map(([k, v]) => [v.toLowerCase(), k]),
);
export const SCOPE_NAMES = ["account", "zone", "bucket", "jurisdiction", "ttl", "ip", "s3"];
const HEX32 = /^[0-9a-f]{32}$/;
const has = (o: object, k: string) => Object.hasOwn(o, k);
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const cpSlice = (s: string, n: number) => [...s].slice(0, n).join("");

export type ErrKind = "error" | "needs_human" | "denied" | "not_found" | "unreachable";

/** A safe-to-print problem. kind: error | needs_human | denied | not_found | unreachable. */
export class CFError extends Error {
  constructor(msg: string, public kind: ErrKind = "error", public then: string | null = null) {
    super(msg);
  }
}

export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 61);
}

/** The ledger perm for a Cloudflare group name: its alias, else cf:<slug>. */
export function canonical(name: string): string {
  return REVERSE[name.toLowerCase()] || "cf:" + slug(name);
}

/** R2 S3 Secret Access Key: SHA-256 hex of the token value (Cloudflare R2 docs). Unlike Secret.sha256, unstripped. */
export async function s3Secret(value: Secret): Promise<Secret> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", value.reveal() as unknown as ArrayBuffer));
  return new Secret([...d].map((b) => b.toString(16).padStart(2, "0")).join(""));
}

/** Secrets (every encoding runner.redact knows) and any Bearer value out; at most 300 chars. */
export function redactText(text: unknown, secrets: Array<Secret | string | null | undefined> = []): string {
  const t = redact(String(text), secrets.filter((s): s is Secret | string => !!s));
  return cpSlice(t.replace(/(bearer\s+)\S+/gi, "$1<redacted>"), 300);
}

// ---------- HTTP ----------
export type FetchFn = typeof fetch;

/** [status, body bytes] (urllib_transport). HTTPS to api.cloudflare.com/client/v4 only; never follows a redirect
 * (the token would go along); timeout in seconds. Network errors are thrown as they come (Client wraps them). */
export async function apiRequest(
  fetchFn: FetchFn,
  method: string,
  url: string,
  headers: Record<string, string>,
  body: Uint8Array | null,
  timeout: number,
): Promise<[number, Uint8Array]> {
  if (!url.startsWith(API + "/")) throw new CFError("refusing a request outside https://api.cloudflare.com/client/v4");
  const r = await fetchFn(url, {
    method,
    headers,
    body: body as BodyInit | null,
    redirect: "manual",
    signal: AbortSignal.timeout(timeout * 1000),
  });
  return [r.status, new Uint8Array(await r.arrayBuffer())];
}

export class Client {
  readonly #t: Secret;
  readonly fetchFn: FetchFn;
  readonly timeout: number;
  constructor(token: Secret, fetchFn: FetchFn | null = null, timeout = TIMEOUT) {
    if (!(token instanceof Secret)) throw new TypeError("Client needs a Secret");
    this.#t = token;
    this.fetchFn = fetchFn ?? ((...a: Parameters<FetchFn>) => fetch(...a));
    this.timeout = timeout;
  }

  async call(method: string, path: string, body: unknown = null, o: { ok404?: boolean } = {}): Promise<any> {
    if (!path.startsWith("/") || path.includes("://") || path.includes("..")) throw new CFError("bad API path");
    const headers = {
      "Authorization": "Bearer " + this.#t.revealStr(),
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Agent": "keystand",
    };
    const data = body !== null && body !== undefined ? new TextEncoder().encode(JSON.stringify(body)) : null;
    let status: number, raw: Uint8Array;
    try {
      [status, raw] = await apiRequest(this.fetchFn, method, API + path, headers, data, this.timeout);
    } catch (x) {
      if (x instanceof CFError) throw x;
      const why = (x as Error)?.name === "TimeoutError" ? "timed out" : (x as Error)?.message ?? x;
      throw new CFError(`Cloudflare API unreachable (${redactText(why, [this.#t])})`, "unreachable");
    }
    if (status === 404 && o.ok404) return null;
    let d: any;
    try {
      const t = new TextDecoder().decode(raw);
      d = JSON.parse(t || "{}");
    } catch {
      d = {};
    }
    if (!(status >= 200 && status < 300) || (isObj(d) && d.success === false)) {
      const errs = isObj(d) && Array.isArray(d.errors) ? d.errors : [];
      const msg = errs.filter(isObj).map((e: any) => pyStr(e.message)).join("; ") || `HTTP ${status}`;
      const kind: ErrKind = status === 401 || status === 403 ? "denied" : status === 404 ? "not_found" : "error";
      throw new CFError(`Cloudflare ${method} ${path.split("?")[0]}: ${redactText(msg, [this.#t])}`, kind);
    }
    return isObj(d) ? d.result ?? null : null;
  }
}

/** kgstores/stores.py ts(): an ISO stamp ("Z" allowed; naive = UTC) -> epoch ms, else null. */
function pyTs(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = s.replace("Z", "+00:00").match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,6})?)?)?([+-]\d{2}:\d{2})?$/,
  );
  if (!m) return null;
  const t = Date.parse(
    `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? "00"}:${m[5] ?? "00"}:${m[6] ?? "00"}${(m[7] ?? "").slice(0, 4)}${m[8] ?? "Z"}`,
  );
  return Number.isFinite(t) ? t : null;
}

function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return typeof v === "string" ? v : typeof v === "object" ? pyRepr(v) : String(v);
}

// ---------- request parsing ----------
/** --perm values (comma lists, repeatable) -> list of raw strings (aliases or exact names). */
export function splitPerms(values: unknown[] | null | undefined): string[] {
  const out: string[] = [];
  for (const v of values ?? []) out.push(...String(v).split(",").map((x) => x.trim()).filter(Boolean));
  return out;
}

export interface ScopeReq {
  ip: string[];
  [k: string]: any;
}

/** --scope k=v (comma lists, repeatable; ip may repeat) -> {name: value, ip: [cidr, ...]}. */
export function parseScope(values: unknown[] | null | undefined): ScopeReq {
  const out: ScopeReq = { ip: [] };
  for (const v of values ?? []) {
    for (let part of String(v).split(",")) {
      part = part.trim();
      if (!part) continue;
      const i = part.indexOf("=");
      const k = (i < 0 ? part : part.slice(0, i)).trim().toLowerCase(), val = i < 0 ? "" : part.slice(i + 1).trim();
      if (i < 0 || !val) throw new CFError(`scope needs name=value, got ${pyRepr(part)}`);
      if (!SCOPE_NAMES.includes(k)) {
        throw new CFError(`unknown Cloudflare scope ${pyRepr(k)}; use one of: ${SCOPE_NAMES.join(", ")}`);
      }
      if (k === "ip") {
        try {
          out.ip.push(ipNetwork(val));
        } catch {
          throw new CFError(`ip=${val} isn't an IP address or CIDR range`);
        }
      } else out[k] = val;
    }
  }
  return out;
}

/** '90d' | '12h' | 'none' -> milliseconds, or null (no expiry; only when said explicitly). */
export function parseTtl(v: string | null | undefined): number | null {
  if (v === null || v === undefined) return DEFAULT_TTL_DAYS * DAY;
  const s = String(v).toLowerCase();
  if (s === "none") return null;
  const m = s.match(/^([0-9]{1,4})([dh])$/);
  if (!m || parseInt(m[1], 10) < 1) {
    throw new CFError(`ttl=${v}: use e.g. 90d, 12h, or none (a token that never expires)`);
  }
  return parseInt(m[1], 10) * (m[2] === "d" ? DAY : HOUR);
}

export function groupKind(g: any): string {
  const scopes: unknown[] = Array.isArray(g?.scopes) ? g.scopes : [];
  for (const [s, k] of SCOPE_KIND) if (scopes.includes(s)) return k;
  return !scopes.length ? USER : "other";
}

export function suggest(word: string, groups: any[], n = 4): string[] {
  const pool = [...Object.keys(ALIASES), ...groups.map((g) => g.name)];
  const low = new Map<string, string>();
  for (const p of pool) low.set(p.toLowerCase(), p);
  return getCloseMatches(word.toLowerCase(), [...low.keys()], n, 0.5).map((h) => low.get(h)!);
}

export type Resolved = Array<[string, any[]]>;

/** [[canonical perm, [group, ...]]] for the requested aliases / exact names, sorted by perm. Throws CFError for
 * unknown names (with suggestions). User-level groups (API Tokens, memberships, user details) are refused unless
 * allowUser: a real request asks for them (the user decides how powerful their own token is). */
export function resolvePerms(raw: string[], groups: any[], bucket = false, allowUser = false): Resolved {
  const byName = new Map<string, any[]>();
  for (const g of groups) {
    const k = g.name.toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k)!.push(g);
  }
  const bySlug = new Map<string, any[]>();
  for (const [n, v] of byName) bySlug.set("cf:" + slug(n), v);
  const out = new Map<string, any[]>();
  for (const item of raw) {
    let low = item.toLowerCase();
    if (/^[a-z0-9-]+:write$/.test(low)) low = low.slice(0, -"write".length) + "edit";
    if (bucket && has(BUCKET_SWAP, low)) low = BUCKET_SWAP[low];
    let gs: any[] | undefined;
    if (has(ALIASES, low)) {
      gs = byName.get(ALIASES[low].toLowerCase());
      if (!gs) {
        throw new CFError(
          `${item} maps to Cloudflare's "${ALIASES[low]}", which your account's permission ` +
            "list doesn't have; pick an exact name from `keystand perms --known cloudflare`",
        );
      }
    } else if (bySlug.has(low)) gs = bySlug.get(low)!;
    else if (byName.has(low)) gs = byName.get(low)!;
    else {
      const close = suggest(item, groups);
      throw new CFError(
        `unknown Cloudflare permission ${pyRepr(item)}` +
          (close.length ? `; did you mean: ${close.join(", ")}?` : "") +
          " (all of them: keystand perms --known cloudflare)",
      );
    }
    if (gs.some((g) => (allowUser ? ["other"] : [USER, "other"]).includes(groupKind(g)))) {
      throw new CFError(
        `${item} ("${gs[0].name}") is a user-level permission; Keystand only creates account/zone/bucket tokens`,
      );
    }
    out.set(canonical(gs[0].name), gs);
  }
  return [...out.entries()].sort((a, b) => codePointCompare(a[0], b[0]));
}

/** One allow policy per resource kind. Resource keys from developers.cloudflare.com
 * (fundamentals/api/how-to/create-via-api, r2/api/tokens). */
export function buildPolicies(
  resolved: Resolved,
  accountId: string,
  zoneId: string | null = null,
  bucket: string | null = null,
  jurisdiction = "default",
  userId: string | null = null,
): any[] {
  const acct = `com.cloudflare.api.account.${accountId}`;
  const byKind = new Map<string, Map<string, { id: string; name: string }>>();
  for (const [, gs] of resolved) {
    for (const g of gs) {
      const k = groupKind(g);
      if (!byKind.has(k)) byKind.set(k, new Map());
      byKind.get(k)!.set(g.id, { id: g.id, name: g.name });
    }
  }
  // zone= / bucket= with no permission of that kind: nothing to limit, so they are ignored (planRequest says so)
  const pols: any[] = [];
  for (const kind of [ACCOUNT, ZONE, BUCKET]) {
    if (!byKind.has(kind)) continue;
    let res: Record<string, any>;
    if (kind === ACCOUNT) res = { [acct]: "*" };
    else if (kind === ZONE) {
      res = zoneId
        ? { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" }
        : { [acct]: { "com.cloudflare.api.account.zone.*": "*" } };
    } else {
      res = bucket
        ? { [`com.cloudflare.edge.r2.bucket.${accountId}_${jurisdiction}_${bucket}`]: "*" }
        : { [acct]: { "com.cloudflare.edge.r2.bucket.*": "*" } };
    }
    const groups = [...byKind.get(kind)!.values()].map((g, i) => [g, i] as const).sort((a, b) =>
      codePointCompare(a[0].name, b[0].name) || a[1] - b[1]
    ).map(([g]) => g);
    pols.push({ effect: "allow", resources: res, permission_groups: groups });
  }
  if (byKind.has(USER)) { // user-level groups sit on the creator's own user, never on an account
    if (!userId) throw new CFError("couldn't read the token creator's user id, which user-level permissions need");
    const groups = [...byKind.get(USER)!.values()].sort((a, b) => codePointCompare(a.name, b.name));
    pols.push({
      effect: "allow",
      resources: { [`com.cloudflare.api.user.${userId}`]: "*" },
      permission_groups: groups,
    });
  }
  return pols;
}

function resourceKeys(res: unknown, out: string[] = []): string[] {
  if (!isObj(res)) return out;
  for (const [k, v] of Object.entries(res)) {
    out.push(k);
    if (isObj(v)) resourceKeys(v, out);
  }
  return out;
}

export interface PolicySummary {
  effect: unknown;
  groups: string[];
  resources: string[];
}

/** [canonical perms, readable summary] from a token's policies as Cloudflare returns them. */
export function granted(policies: unknown): [string[], PolicySummary[]] {
  const perms = new Set<string>(), summary: PolicySummary[] = [];
  for (const p of Array.isArray(policies) ? policies : []) {
    if (!isObj(p)) continue;
    const names: string[] = (Array.isArray(p.permission_groups) ? p.permission_groups : [])
      .filter((g: unknown) => isObj(g) && g.name).map((g: any) => g.name);
    if (p.effect === "allow") { for (const n of names) perms.add(canonical(n)); }
    summary.push({
      effect: p.effect ?? null,
      groups: [...names].sort(codePointCompare),
      resources: resourceKeys(p.resources),
    });
  }
  return [[...perms].sort(codePointCompare), summary];
}

/** Python strftime("%Y-%m-%dT%H:%M:%SZ") of a UTC instant. */
export function iso(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The scope a token's policies limit it to, in the recorded form (account=<8 hex>, zone=z-<8 hex>,
 * bucket=<name>, jurisdiction): only names with exactly one value across the allow policies. */
export function scopeFromPolicies(policies: unknown): Record<string, string> {
  const accts = new Set<string>(), zones = new Set<string>(), buckets = new Set<string>(), jurs = new Set<string>();
  for (const p of Array.isArray(policies) ? policies : []) {
    if (!isObj(p) || p.effect !== "allow") continue;
    for (const k of resourceKeys(p.resources)) {
      let m = k.match(/^com\.cloudflare\.api\.account\.([0-9a-f]{32})$/);
      if (m) accts.add(m[1]);
      m = k.match(/^com\.cloudflare\.api\.account\.zone\.([0-9a-f]{32})$/);
      if (m) zones.add(m[1]);
      m = k.match(/^com\.cloudflare\.edge\.r2\.bucket\.([0-9a-f]{32})_([a-z]+)_([a-z0-9][a-z0-9-]{1,62})$/);
      if (m) {
        accts.add(m[1]);
        jurs.add(m[2]);
        buckets.add(m[3]);
      }
    }
  }
  const out: Record<string, string> = {};
  if (accts.size === 1) out.account = [...accts][0].slice(0, 8);
  if (zones.size === 1) out.zone = "z-" + [...zones][0].slice(0, 8);
  if (buckets.size === 1) {
    out.bucket = [...buckets][0];
    if (jurs.size === 1 && [...jurs][0] !== "default") out.jurisdiction = [...jurs][0];
  }
  try {
    return permsMod.checkScope(out);
  } catch {
    return {};
  }
}

export interface TokenRow {
  siteKeyId: string;
  siteLabel: string | null;
  status: string | null;
  createdOnSite: string | null;
  lastUsed: string | null;
  expiresOn: string | null;
  perms: string[];
  scope: Record<string, string>;
  permsSource: "site";
  policies: PolicySummary[];
}

/** Perms as a discovered row records them: the canonical form, the creator's User > API Tokens > Edit as
 * api_tokens:edit (what the ledger's creator entry carries); anything checkPerms refuses is dropped. */
function rowPerms(policies: unknown): string[] {
  const [perms] = granted(policies);
  const out = perms.map((p) => p === "cf:api-tokens-write" ? CREATOR_PERMS[0] : p).filter((p) => {
    try {
      permsMod.checkPerm(p);
      return true;
    } catch {
      return false;
    }
  });
  return [...new Set(out)].sort(codePointCompare).slice(0, permsMod.MAX_PERMS);
}

const strOrNull = (v: unknown) => typeof v === "string" && v ? v : null;

/** Every token the client's user has (GET /user/tokens, paged), as discover rows: no values. */
export async function listTokens(cf: Client, perPage = 50, maxPages = 40): Promise<TokenRow[]> {
  const out: TokenRow[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await cf.call("GET", `/user/tokens?page=${page}&per_page=${perPage}`);
    const items = Array.isArray(res) ? res : [];
    for (const t of items) {
      if (!isObj(t) || !HEX32.test(String(t.id ?? ""))) continue;
      out.push({
        siteKeyId: t.id,
        siteLabel: typeof t.name === "string" ? cpSlice(t.name, 200) : null,
        status: strOrNull(t.status),
        createdOnSite: strOrNull(t.issued_on),
        lastUsed: strOrNull(t.last_used_on),
        expiresOn: strOrNull(t.expires_on),
        perms: rowPerms(t.policies),
        scope: scopeFromPolicies(t.policies),
        permsSource: "site",
        policies: granted(t.policies)[1],
      });
    }
    if (items.length < perPage) break;
  }
  return out;
}

/** GET /user/tokens/verify with the token itself: {id, status} (status "invalid" when Cloudflare refuses it).
 * Throws CFError when Cloudflare can't be asked or gives no clear answer. */
export async function verifyToken(
  token: Secret,
  fetchFn: FetchFn | null = null,
): Promise<{ id: string | null; status: string | null }> {
  let r: any;
  try {
    r = await new Client(token, fetchFn).call("GET", "/user/tokens/verify");
  } catch (x) {
    if (x instanceof CFError && x.kind === "denied") return { id: null, status: "invalid" };
    throw x;
  }
  if (!isObj(r)) throw new CFError("Cloudflare's verify endpoint didn't give a clear answer");
  return { id: HEX32.test(String(r.id ?? "")) ? r.id : null, status: strOrNull(r.status) };
}

/** GET /accounts with a token: [{id, name}] (ids and names only); [] when it can't list them. */
export async function listAccounts(cf: Client): Promise<Array<{ id: string; name: string }>> {
  let res: any;
  try {
    res = (await cf.call("GET", "/accounts?per_page=50")) || [];
  } catch (x) {
    if (!(x instanceof CFError)) throw x;
    res = [];
  }
  return (Array.isArray(res) ? res : []).filter((a: any) => isObj(a) && HEX32.test(pyStr(a.id || "")))
    .map((a: any) => ({ id: a.id as string, name: cpSlice(pyStr(a.name || ""), 200) }));
}

/** Cloudflare accounts read from the dashboard (the extension's cfaccounts job): [{id, name}] with ids exactly 32
 * lowercase hex, names only when short, one line and not key-like or an email (else ""). Deduplicated, at most 50. */
export function cleanAccounts(raw: unknown): Array<{ id: string; name: string }> {
  const out = new Map<string, string>();
  for (const a of Array.isArray(raw) ? raw : []) {
    const id = typeof a === "string" ? a : isObj(a) ? a.id : null;
    if (typeof id !== "string" || !HEX32.test(id) || out.size >= 50) continue;
    const n = isObj(a) && typeof a.name === "string" ? a.name.trim() : "";
    const name = n.length <= 100 && !/[\n\r@]/.test(n) && !KEY_RE.test(n) ? n : "";
    if (!out.has(id) || (!out.get(id) && name)) out.set(id, name);
  }
  return [...out].map(([id, name]) => ({ id, name }));
}

/** Is this `get` minting Keystand's Cloudflare token creator? Its variable is always CREATOR_VAR. */
export function isCreatorRequest(site: string, label: unknown): boolean {
  return site === SITE && isCreatorLabel(label);
}
export const CREATOR_NOTE = "the Cloudflare token creator went to this project's stores like any key, as " +
  `${CREATOR_VAR} (never CLOUDFLARE_API_TOKEN, so an app doesn't pick it up); Keystand never prints it`;

/** What a token creator answers to (lowercase): its Cloudflare login, its Chrome profile, and the ids and names of
 * the Cloudflare accounts it can see. */
export function creatorNames(e: Entry): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === "string" && v.trim() && !out.includes(v.trim().toLowerCase())) out.push(v.trim().toLowerCase());
  };
  add(e.id);
  add(e.account);
  add(e.profile);
  for (const a of Array.isArray(e.cloudflare?.accounts) ? e.cloudflare.accounts : []) {
    add(a?.id);
    add(a?.name);
  }
  return out;
}

function newestOf(xs: Entry[]): Entry | null {
  let best: Entry | null = null;
  for (const e of xs) if (!best || (e.createdAt || "") > (best.createdAt || "")) best = e;
  return best;
}

// ---------- the module's state: creator token, caches ----------
export interface PlannedRequest {
  perms: string[];
  scope: Record<string, string>;
  policies: any[];
  account_id: string;
  zone_id: string | null;
  ttl: number | null;
  ip: string[];
  s3: boolean;
  /** the preset asked for (none when --perm named the groups) */
  preset?: string | null;
  /** what the plan wants said (preset groups skipped) */
  notes?: string[];
}

export interface GetOpts {
  varName?: string | null;
  envFile?: string | null;
  to?: string | Target[] | null;
  isNew?: boolean;
  label?: string | null;
  pickId?: string | null;
  start?: string | null;
  format?: string | null;
  reuseOnly?: boolean;
  /** --preset NAME (PRESETS); with no perms and no preset, DEFAULT_PRESET */
  preset?: string | null;
}

/** Finds the Cloudflare accounts a creator's Chrome profile sees on dash.cloudflare.com (the CLI: a helper job).
 * Answers anything; cleanAccounts() keeps only valid ids. */
export type DetectAccounts = (creator: Entry) => Promise<unknown>;

export class Cloudflare {
  readonly fl: Flow;
  readonly fetchFn: FetchFn | null;
  readonly clock: () => Date;
  readonly cachePath: string;
  /** --account: the creator's Cloudflare login, Chrome profile or one of its Cloudflare accounts (strict) */
  readonly want: string | null;
  /** --profile: the Chrome profile whose Cloudflare login the creator belongs to (strict: never another's) */
  readonly profile: string | null;
  /** soft choices when several creators exist: --scope account= */
  hints: Array<string | null>;
  /** the creator entry in use (set by creator() / creatorFor()) */
  current: Entry | null = null;
  /** reads account ids from the dashboard when the creator can't list them (null: don't) */
  detectAccounts: DetectAccounts | null;
  readonly sleep: (ms: number) => Promise<void>;

  constructor(fl: Flow, o: {
    fetchFn?: FetchFn | null;
    clock?: (() => Date) | null;
    account?: string | null;
    profile?: string | null;
    hints?: Array<string | null>;
    detectAccounts?: DetectAccounts | null;
    /** the wait between the rechecks of a revoked token that still verified (tests pass their own) */
    sleep?: ((ms: number) => Promise<void>) | null;
  } = {}) {
    this.fl = fl;
    this.sleep = o.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
    this.detectAccounts = o.detectAccounts ?? null;
    this.fetchFn = o.fetchFn ?? fl.fetchFn ?? null;
    this.clock = o.clock ?? (() => new Date());
    this.cachePath = join(fl.home, "cloudflare.json");
    this.want = o.account ? o.account.trim() : null;
    this.profile = o.profile ? o.profile.trim() : null;
    this.hints = o.hints ?? [];
  }

  // -- cache (ids and names only) --
  async cache(): Promise<Record<string, any>> {
    try {
      const d = JSON.parse(await fs.readText(this.cachePath));
      return isObj(d) ? d : {};
    } catch {
      return {};
    }
  }

  async saveCache(d: Record<string, any>): Promise<void> {
    await fs.writeAtomic0600(this.cachePath, dumps(d, { indent: 2 }) + "\n");
  }

  // -- creator: one per Cloudflare login (or Chrome profile); chosen by --account, never "the newest one" --
  /** Is this creator another Chrome profile's (or another Cloudflare login's)? A creator belongs to one login: one
   * made or pasted under another profile, or recorded for another login, is never reused, chosen or retired. */
  foreign(e: Entry, profile: string | null = this.profile, login: string | null = null): boolean {
    const lc = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
    if (profile && lc(e.profile) !== lc(profile)) return true;
    if (login && login.includes("@") && lc(e.account).includes("@") && lc(e.account) !== lc(login)) return true;
    return false;
  }

  /** The label a new creator gets, decided before the create click (decided 2026-12-20 by the maintainer: short,
   * the index at the end): `ks-cf-N`, N the lowest index no live key holds and no key that may still be listed on
   * Cloudflare carries (labels are unique per site). Nothing personal: the login is the ledger's profile/account. */
  async creatorLabelFor(): Promise<string> {
    const known = await this.fl.ledger.load();
    for (let n = 1; n < 10000; n++) {
      const l = creatorLabel(n);
      if (!known.some((x) => isLive(x) && x.site === SITE && x.label === l) && !nameClash(known, SITE, l, false)) {
        checkLabel(l);
        return l;
      }
    }
    throw new CFError("couldn't find a free label for a new token creator");
  }

  async liveCreators(): Promise<Entry[]> {
    return (await this.fl.ledger.load()).filter((e) =>
      e?.site === SITE && isCreatorLabel(e.label) && e.status === "active"
    );
  }

  /** The token creator for `want` (its login, Chrome profile, or one of the Cloudflare accounts it sees; strict).
   * Nothing named: the only one, else the one a hint names (--scope account=, the Chrome profile); several and
   * nothing chooses -> CFError needs_human with the candidates. */
  async creatorEntry(want: string | null = this.want, hints: Array<string | null> = this.hints): Promise<Entry | null> {
    const live = (await this.liveCreators()).filter((e) => !this.foreign(e, this.profile, want));
    if (want) return newestOf(live.filter((e) => creatorNames(e).includes(want.trim().toLowerCase())));
    if (live.length <= 1) return live[0] ?? null;
    for (const h of hints) {
      if (!h) continue;
      const hit = newestOf(live.filter((e) => creatorNames(e).includes(h.trim().toLowerCase())));
      if (hit) return hit;
    }
    throw new CFError(
      "several Cloudflare token creators (one per Cloudflare login): " +
        live.map((e) => `${e.id} (${creatorNames(e).slice(1, 4).join(", ") || "no account recorded"})`).join("; ") +
        "; say which with --account <login or Cloudflare account> or --profile <Chrome profile>",
      "needs_human",
      "keystand get cloudflare --account <login or Cloudflare account> ...",
    );
  }

  /** Record on each creator that has none the Cloudflare accounts it can see (ids and names only), so --account
   * can find it. Best effort: a creator that can't be read or can't list accounts is left as it is. */
  async learnAccounts(): Promise<void> {
    for (const e of await this.liveCreators()) {
      if (Array.isArray(e.cloudflare?.accounts)) continue;
      let tok: Secret | null = null;
      try {
        tok = await this.fl.readKey(e.id);
      } catch { /* unreadable: leave it */ }
      if (!tok) continue;
      const accts = await listAccounts(this.client(tok));
      if (accts.length) await this.noteAccounts(e.id, accts);
      // --account <Cloudflare account id> and this creator can't list accounts: ask its Chrome profile's dashboard
      else if (this.want && HEX32.test(this.want.toLowerCase())) await this.detectFor(e);
    }
  }

  /** The accounts the creator's Chrome profile sees on dash.cloudflare.com (detectAccounts), recorded on the creator
   * (merged with what it has) and in the shared cache while there is one creator. [] when none could be read. */
  async detectFor(e: Entry): Promise<Array<{ id: string; name: string }>> {
    if (!this.detectAccounts) return [];
    let found: Array<{ id: string; name: string }>;
    try {
      found = cleanAccounts(await this.detectAccounts(e));
    } catch {
      return [];
    }
    if (!found.length) return [];
    const cur = await this.fl.ledger.get(e.id);
    const had: Array<{ id: string; name: string }> = Array.isArray(cur?.cloudflare?.accounts)
      ? cur!.cloudflare.accounts
      : [];
    const merged = [...had];
    for (const a of found) {
      const i = merged.findIndex((x: any) => x?.id === a.id);
      if (i < 0) merged.push(a);
      else if (!merged[i].name && a.name) merged[i] = a;
    }
    await this.noteAccounts(e.id, merged);
    if ((await this.liveCreators()).length <= 1) {
      const c = await this.cache();
      c.accounts = merged;
      await this.saveCache(c);
    }
    return merged;
  }

  async noteAccounts(eid: string, accts: Array<{ id: string; name: string }>): Promise<void> {
    await this.fl.ledger.update(eid, (x) => {
      x.cloudflare = { ...(isObj(x.cloudflare) ? x.cloudflare : {}), accounts: accts };
    });
    if (this.current?.id === eid) this.current = await this.fl.ledger.get(eid);
  }

  async creator(): Promise<Client> {
    let e = await this.creatorEntry();
    if (!e && this.want) {
      await this.learnAccounts();
      e = await this.creatorEntry();
    }
    if (!e) {
      const others = (await this.liveCreators()).length;
      throw new CFError(
        `Keystand has no Cloudflare token-creator token${forWhom(this.want, this.profile)} yet` +
          (others ? ` (it has ${others} for other logins, and never uses another login's creator)` : ""),
        "needs_human",
        creatorCommand(this.want, false, this.profile),
      );
    }
    return await this.clientOf(e);
  }

  /** The creator that made (or can see) a minted token: the one recorded on it, else the one whose accounts
   * include the token's account, else the only one. */
  async creatorFor(e: Entry): Promise<Client> {
    const cid = e.cloudflare?.creatorId;
    const live = await this.liveCreators();
    const mine = cid ? live.find((x) => x.id === cid) : undefined;
    if (mine) return await this.clientOf(mine);
    if (this.want) return await this.creator();
    const acct = e.cloudflare?.accountId ?? null;
    const hit = acct ? await this.creatorEntry(null, [acct]) : await this.creatorEntry(null, []);
    if (!hit) return await this.creator();
    return await this.clientOf(hit);
  }

  private async clientOf(e: Entry): Promise<Client> {
    this.current = e;
    let tok: Secret | null;
    try {
      tok = await this.fl.readKey(e.id);
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
      throw new CFError(
        `the token-creator token couldn't be read from its store (${x.message})`,
        "needs_human",
        creatorCommand(this.want, false, this.profile),
      );
    }
    if (tok === null) {
      throw new CFError(
        `the token-creator token isn't readable from any store (keystand where ${e.id})`,
        "needs_human",
        creatorCommand(this.want, false, this.profile),
      );
    }
    return new Client(tok, this.fetchFn);
  }

  client(token: Secret): Client {
    return new Client(token, this.fetchFn);
  }

  // -- permission groups / accounts --
  async groups(o: { refresh?: boolean; cf?: Client | null } = {}): Promise<any[]> {
    const c = await this.cache();
    const at = c.groupsAt;
    let fresh = false;
    if (at && typeof at === "string") {
      const t = Date.parse(at);
      fresh = Number.isFinite(t) && this.clock().getTime() - t < CACHE_MAX_AGE;
    }
    if (Array.isArray(c.groups) && c.groups.length && fresh && !o.refresh) return c.groups;
    const cf = o.cf ?? await this.creator();
    const res = (await cf.call("GET", "/user/tokens/permission_groups")) || [];
    const gs = (Array.isArray(res) ? res : []).filter((g: any) =>
      isObj(g) && typeof g.id === "string" && typeof g.name === "string" && HEX32.test(g.id)
    ).map((g: any) => ({ id: g.id, name: g.name, scopes: Array.isArray(g.scopes) ? [...g.scopes] : [] }));
    c.groups = gs.map((g, i) => [g, i] as const).sort((a, b) => codePointCompare(a[0].name, b[0].name) || a[1] - b[1])
      .map(([g]) => g);
    c.groupsAt = now();
    await this.saveCache(c);
    return c.groups;
  }

  /** The Cloudflare accounts the creator in use sees: recorded on its ledger entry (one creator per login), else
   * the shared cache (only while there is at most one creator), else live. */
  async accounts(cf: Client, refresh = false): Promise<Array<{ id: string; name: string }>> {
    const mine = Array.isArray(this.current?.cloudflare?.accounts) ? this.current!.cloudflare.accounts : null;
    if (mine && mine.length && !refresh) return mine;
    const c = await this.cache();
    const shared = (await this.liveCreators()).length <= 1;
    if (shared && Array.isArray(c.accounts) && c.accounts.length && !refresh) return c.accounts;
    const accts = await listAccounts(cf);
    if (accts.length) {
      c.accounts = accts;
      await this.saveCache(c);
      if (this.current) await this.noteAccounts(this.current.id, accts);
    }
    return accts.length ? accts : mine ?? (shared && Array.isArray(c.accounts) ? c.accounts : []);
  }

  async rememberAccount(accountId: string, name = ""): Promise<void> {
    const c = await this.cache();
    const accts = (Array.isArray(c.accounts) ? c.accounts : []).filter((a: any) => a?.id !== accountId);
    c.accounts = [...accts, { id: accountId, name }];
    await this.saveCache(c);
  }

  async resolveAccount(cf: Client, want: string | null | undefined): Promise<string> {
    if (want && HEX32.test(want.toLowerCase())) return want.toLowerCase();
    let accts = await this.accounts(cf);
    // the creator can't list accounts (no Account Settings Read): read them from the dashboard in its Chrome profile
    if (!accts.length && this.current) accts = await this.detectFor(this.current);
    if (want) {
      const hit = accts.filter((a) => a.name.toLowerCase() === want.toLowerCase());
      if (hit.length === 1) return hit[0].id;
      throw new CFError(
        `no Cloudflare account named ${pyRepr(want)} visible to the token creator. ${ID_HELP}`,
      );
    }
    if (accts.length === 1) return accts[0].id;
    if (!accts.length) {
      throw new CFError(
        "Keystand can't list your Cloudflare accounts with the creator token and couldn't read one from " +
          "dash.cloudflare.com in Chrome (is the helper running and the profile signed in? see `keystand profiles`). " +
          ID_HELP,
      );
    }
    throw new CFError(
      "several Cloudflare accounts; say which with --scope account=<name or id>: " +
        accts.map((a) => `${a.name || "?"} (${a.id.slice(0, 8)}…)`).join(", "),
    );
  }

  async resolveZone(cf: Client, want: string, accountId: string): Promise<[string, string]> {
    if (HEX32.test(want.toLowerCase())) return [want.toLowerCase(), "z-" + want.toLowerCase().slice(0, 8)];
    const dom = want.toLowerCase().replace(/\.+$/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dom)) {
      throw new CFError(`zone=${want}: give the domain (example.com) or the zone id`);
    }
    let res: any;
    try {
      res = (await cf.call("GET", `/zones?name=${dom}&account.id=${accountId}`)) || [];
    } catch (x) {
      if (!(x instanceof CFError)) throw x;
      throw new CFError(
        `couldn't look up zone ${dom} (${x.message}); this creator has no Zone Read. ${ID_HELP}`,
      );
    }
    const hit = (Array.isArray(res) ? res : []).filter((z: any) =>
      isObj(z) && z.name === dom && HEX32.test(pyStr(z.id || ""))
    );
    if (!hit.length) {
      throw new CFError(
        `zone ${dom} not found in that account (or the creator token can't read zones). ${ID_HELP}`,
      );
    }
    return [hit[0].id, dom];
  }

  // -- the request --
  /** Everything a mint needs, plus what reuse matches on. No token is created here. */
  async planRequest(
    rawPerms: string[],
    scopeValues: unknown[],
    cf: Client | null = null,
    preset: string | null = null,
  ): Promise<PlannedRequest> {
    if (preset !== null && rawPerms.length) { // both: the preset's groups plus the named ones, one token
      const a = await this.planPreset(preset, scopeValues, cf);
      const b = await this.planRequest(rawPerms, scopeValues, cf, null);
      return {
        ...a,
        perms: [...new Set([...a.perms, ...b.perms])].sort(codePointCompare),
        policies: [...a.policies, ...b.policies],
        notes: [...(a.notes ?? []), ...(b.notes ?? [])],
      };
    }
    if (!rawPerms.length) return await this.planPreset(preset ?? DEFAULT_PRESET, scopeValues, cf);
    const sc = parseScope(scopeValues);
    const c = cf ?? await this.creator();
    let groups = await this.groups({ cf: c });
    const bucket: string | null = sc.bucket ?? null;
    if (bucket && !/^[a-z0-9][a-z0-9-]{1,62}$/.test(bucket)) {
      throw new CFError(`bucket=${bucket}: R2 bucket names are lowercase letters, digits and -`);
    }
    const jur = String(sc.jurisdiction ?? "default").toLowerCase();
    if (!["default", "eu", "fedramp"].includes(jur)) throw new CFError("jurisdiction must be default, eu or fedramp");
    let resolved: Resolved;
    try {
      resolved = resolvePerms(rawPerms, groups, !!bucket, true);
    } catch (x) {
      if (!(x instanceof CFError)) throw x;
      groups = await this.groups({ refresh: true, cf: c }); // maybe Cloudflare added it since the cache
      resolved = resolvePerms(rawPerms, groups, !!bucket, true);
    }
    const accountId = await this.resolveAccount(c, sc.account);
    let zoneId: string | null = null, zoneRec: string | null = null;
    if (sc.zone) [zoneId, zoneRec] = await this.resolveZone(c, sc.zone, accountId);
    const ttl = parseTtl(sc.ttl);
    const wantsUser = resolved.some(([, gs]) => gs.some((g: any) => groupKind(g) === USER));
    const kinds = new Set(resolved.flatMap(([, gs]) => gs.map((g: any) => groupKind(g))));
    const notes: string[] = [];
    if (zoneId && !kinds.has(ZONE)) {
      notes.push("zone= limits only zone permissions (dns:*, zone:*, ...); none asked, ignored");
    }
    if (bucket && !kinds.has(BUCKET)) {
      notes.push("bucket= limits only R2 object permissions (r2:read, r2:edit, ...); none asked, ignored");
    }
    const policies = buildPolicies(
      resolved,
      accountId,
      zoneId,
      bucket,
      jur,
      wantsUser ? await this.creatorUserId(c) : null,
    );
    const match: Record<string, string> = { account: accountId.slice(0, 8) };
    if (zoneRec) match.zone = zoneRec;
    if (bucket) {
      match.bucket = bucket;
      if (jur !== "default") match.jurisdiction = jur;
    }
    const s3 = ["true", "1", "yes"].includes(String(sc.s3 ?? "").toLowerCase());
    return {
      perms: resolved.map(([p]) => p),
      scope: permsMod.checkScope(match),
      policies,
      account_id: accountId,
      zone_id: zoneId,
      ttl,
      ip: sc.ip,
      s3,
      notes,
    };
  }

  /** A preset's request (PRESETS): its groups that the account offers, over the whole account (zone groups: every
   * zone in it, or zone=), user groups on the creator's own user. Skipped groups go in notes. */
  async planPreset(name: string, scopeValues: unknown[], cf: Client | null = null): Promise<PlannedRequest> {
    const sc = parseScope(scopeValues);
    if (sc.bucket) throw new CFError("bucket= doesn't go with a preset; ask with --perm r2:edit --scope bucket=...");
    const c = cf ?? await this.creator();
    let groups = await this.groups({ cf: c });
    let p = resolvePreset(name, groups);
    if (p.missing.length) { // maybe Cloudflare added them since the cache
      groups = await this.groups({ refresh: true, cf: c });
      p = resolvePreset(name, groups);
    }
    const accountId = await this.resolveAccount(c, sc.account);
    let zoneId: string | null = null, zoneRec: string | null = null;
    if (sc.zone) [zoneId, zoneRec] = await this.resolveZone(c, sc.zone, accountId);
    const ttl = parseTtl(sc.ttl);
    const notes: string[] = [];
    if (p.missing.length) {
      notes.push(`preset ${name}: your account's permission list has no ${p.missing.join(", ")}; skipped`);
    }
    let user = p.user;
    if (p.skipped?.length) {
      notes.push(
        `preset ${name}: left out ${
          p.skipped.join(", ")
        }; Cloudflare doesn't let a token made through the API manage tokens`,
      );
    }
    if (user.length) {
      const uid = await this.creatorUserId(c);
      if (!uid) {
        notes.push(
          `preset ${name}: couldn't read the creator's user id, so ${
            user.map(([, gs]) => gs[0].name).join(", ")
          } were skipped`,
        );
        user = [];
      } else {
        const pols = buildPolicies(p.resolved, accountId, zoneId, null);
        const gs = user.flatMap(([, x]) => x).map((g: any) => ({ id: g.id, name: g.name }));
        pols.push({ effect: "allow", resources: { [`com.cloudflare.api.user.${uid}`]: "*" }, permission_groups: gs });
        return this.planned(p.resolved.concat(user), pols, accountId, zoneId, zoneRec, ttl, sc, name, notes);
      }
    }
    if (!p.resolved.length) throw new CFError(`preset ${name}: none of its permission groups are on your account`);
    const pols = buildPolicies(p.resolved, accountId, zoneId, null);
    return this.planned(p.resolved, pols, accountId, zoneId, zoneRec, ttl, sc, name, notes);
  }

  private planned(
    resolved: Resolved,
    policies: any[],
    accountId: string,
    zoneId: string | null,
    zoneRec: string | null,
    ttl: number | null,
    sc: ScopeReq,
    preset: string,
    notes: string[],
  ): PlannedRequest {
    const match: Record<string, string> = { account: accountId.slice(0, 8) };
    if (zoneRec) match.zone = zoneRec;
    const perms = [...new Set(resolved.map(([q]) => q))].sort(codePointCompare);
    return {
      perms,
      scope: permsMod.checkScope(match),
      policies,
      account_id: accountId,
      zone_id: zoneId,
      ttl,
      ip: sc.ip,
      s3: ["true", "1", "yes"].includes(String(sc.s3 ?? "").toLowerCase()),
      preset,
      notes,
    };
  }

  /** The creator's own Cloudflare user id (for user-level groups): from the creator token's own policy, which covers
   * com.cloudflare.api.user.<id>. null when it can't be read. */
  async creatorUserId(cf: Client): Promise<string | null> {
    const ids = new Set<string>();
    try {
      let tid = this.current?.cloudflare?.tokenId;
      if (!(typeof tid === "string" && HEX32.test(tid))) {
        const v = await cf.call("GET", "/user/tokens/verify");
        tid = isObj(v) && HEX32.test(pyStr(v.id || "")) ? v.id : null;
      }
      if (!tid) return null;
      const t = await cf.call("GET", `/user/tokens/${tid}`, null, { ok404: true });
      for (const p of isObj(t) && Array.isArray(t.policies) ? t.policies : []) {
        if (!isObj(p) || p.effect !== "allow") continue;
        for (const k of resourceKeys(p.resources)) {
          const m = k.match(/^com\.cloudflare\.api\.user\.([0-9a-f]{32})$/);
          if (m) ids.add(m[1]);
        }
      }
    } catch (x) {
      if (!(x instanceof CFError)) throw x;
      return null;
    }
    return ids.size === 1 ? [...ids][0] : null;
  }

  async create(cf: Client, name: string, req: PlannedRequest): Promise<Record<string, any>> {
    const body: Record<string, any> = { name, policies: req.policies };
    if (req.ttl !== null) body.expires_on = iso(new Date(this.clock().getTime() + req.ttl));
    if (req.ip.length) body.condition = { "request.ip": { in: req.ip } };
    const r = await cf.call("POST", "/user/tokens", body);
    if (!isObj(r) || !r.value || !HEX32.test(pyStr(r.id || ""))) {
      throw new CFError("Cloudflare created no usable token (no id/value in the reply)");
    }
    return r;
  }

  async readback(cf: Client, tokenId: string): Promise<Record<string, any>> {
    const r = await cf.call("GET", `/user/tokens/${tokenId}`);
    return isObj(r) ? r : {};
  }

  recordFields(
    tokenId: string,
    req: {
      scope: Record<string, string>;
      account_id: string | null;
      zone_id: string | null;
      ip: string[];
      creator_id?: string | null;
    },
    tok: Record<string, any>,
  ): Entry {
    const [perms, summary] = granted(tok.policies);
    const exp = tok.expires_on ?? null;
    const f: Entry = {
      apiMinted: SITE,
      permsSource: SOURCE,
      permsAt: now(),
      perms: permsMod.checkPerms(perms),
      scope: permsMod.checkScope(req.scope),
      cloudflare: {
        tokenId,
        accountId: req.account_id ?? null,
        zoneId: req.zone_id ?? null,
        policies: summary,
        ip: req.ip,
        expiresOn: exp,
        status: tok.status ?? null,
        readAt: now(),
        ...(req.creator_id ? { creatorId: req.creator_id } : {}), // the creator (one per Cloudflare login) that made it
      },
      siteRecord: { siteKeyId: tokenId, matchedBy: "api", confidence: "certain", rowBy: "api" },
    };
    if (exp) f.validUntil = pyStr(exp).slice(0, 10);
    return f;
  }

  private set(eid: string, fields: Entry): Promise<Entry> {
    return this.fl.ledger.update(eid, (e) => Object.assign(e, fields));
  }

  // -- get --
  async get(rawPerms: string[], scopeValues: unknown[], o: GetOpts = {}): Promise<Record<string, any>> {
    let cf: Client, req: PlannedRequest;
    try {
      // several creators (one per Cloudflare login): --account picks one, else --scope account= may name its account
      const sc0 = (() => {
        try {
          return parseScope(scopeValues);
        } catch {
          return {} as ScopeReq;
        }
      })();
      if (sc0.account) this.hints = [sc0.account, ...this.hints];
      cf = await this.creator();
      req = await this.planRequest(rawPerms, scopeValues, cf, o.preset ?? null);
    } catch (x) {
      if (x instanceof CFError) return asResult(x);
      throw x;
    }
    const s3 = req.s3 || o.format === "s3";
    let vars = (o.varName ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    let tvar: string;
    if (s3) {
      if (!vars.length) vars = [...S3_VARS];
      if (vars.length !== 2) {
        return result("error", { site: SITE, error: "--format s3 takes --var ID_VAR,SECRET_VAR (two names)" });
      }
      tvar = "CLOUDFLARE_R2_TOKEN";
    } else {
      if (vars.length > 1) {
        return result("error", { site: SITE, error: "--var takes one name (two only with --format s3)" });
      }
      tvar = vars.length ? vars[0] : DEFAULT_VAR;
    }
    for (const v of vars) {
      if (!valid("var", v)) return result("error", { site: SITE, error: `variable name ${v} isn't allowed` });
    }
    if (o.label != null && isCreatorLabel(o.label)) {
      return result("error", { site: SITE, error: `${o.label} is reserved for the token creator` });
    }
    // no --label: the name is decided here, before the create call, unique on the site (src/core/labels.ts), and the
    // ledger row carries it (before, the row and the result said label null while Cloudflare got a random name)
    const label = o.label ?? freeLabel(await this.fl.ledger.load(), SITE, false, () => defaultLabel(o.start ?? ""));
    const minted: { id?: string; tok?: Record<string, any> } = {};
    const mint = async (lbl: string | null) => {
      const name = lbl || label || defaultLabel("");
      let tok: Record<string, any>;
      try {
        tok = await this.create(cf, name, req);
      } catch (x) {
        if (x instanceof CFError) throw new MintFailed(502, { error: x.message }, false);
        throw x;
      }
      minted.id = tok.id;
      minted.tok = tok;
      return { key: tok.value, account: req.account_id };
    };
    const check = (_recipe: unknown, value: string) => this.verifyValue(new Secret(value));
    const recovery = this.fl.cfg.recovery();
    const res = await this.fl.get(SITE, {
      varName: tvar,
      envFile: o.envFile ?? null,
      to: s3 && recovery ? [[recovery, {}]] : o.to ?? null,
      isNew: !!o.isNew,
      recipe: null,
      check,
      mint,
      label,
      prefix: "",
      start: o.start ?? null,
      reuseOnly: !!o.reuseOnly,
      perms: req.perms,
      scope: req.scope,
      ...(o.label != null ? { pickLabel: o.label } : {}),
      ...(o.pickId != null ? { pickId: o.pickId } : {}),
    });
    const notes: string[] = [];
    if (minted.id && res.key_id) {
      let tok = minted.tok!;
      try {
        const back = await this.readback(cf, minted.id);
        if (back.policies !== undefined && back.policies !== null) tok = { ...tok, ...back };
        else notes.push("Cloudflare's read-back had no policies; recorded the create reply");
      } catch (x) {
        if (!(x instanceof CFError)) throw x;
        notes.push(`couldn't read the token back (${x.message}); recorded the create reply`);
      }
      delete tok.value;
      const fields = this.recordFields(minted.id, { ...req, creator_id: this.current?.id ?? null }, tok);
      const e = await this.set(res.key_id, fields);
      res.perms = e.perms ?? null;
      res.scope = e.scope ?? null;
      const short = permsMod.missing(e, req.perms, req.scope);
      if (short.length) notes.push("Cloudflare granted less than asked: missing " + short.join(", "));
      notes.push(
        `Cloudflare token ${minted.id.slice(0, 8)}… ` +
          (fields.validUntil ? `expires ${fields.validUntil}` : "never expires"),
      );
    }
    minted.tok = undefined;
    if (req.preset && minted.id) notes.unshift(`preset ${req.preset}: ${req.perms.length} permission groups`);
    res.notes = [...(res.notes ?? []), ...(minted.id ? req.notes ?? [] : []), ...notes];
    if (s3 && ["ok", "partial"].includes(res.status) && res.key_id) {
      return await this.deliverS3(res, vars, o.envFile ?? null, o.to ?? null, o.start ?? null);
    }
    if (tvar === DEFAULT_VAR && ["ok", "partial"].includes(res.status) && res.key_id) {
      const got = (await this.fl.ledger.get(res.key_id))?.cloudflare?.accountId; // the key's own account (--id, reuse)
      await this.deliverAccountId(res, typeof got === "string" ? got : req.account_id, o.envFile ?? null);
    }
    return res;
  }

  /** CLOUDFLARE_ACCOUNT_ID next to CLOUDFLARE_API_TOKEN, so `wrangler` works from the .env. The account id is a
   * public identifier: written as a plain line in the .env the token went to; for other stores a note says it. */
  private async deliverAccountId(res: Record<string, any>, accountId: string, envFile: string | null): Promise<void> {
    if (!HEX32.test(accountId)) return;
    const toEnv = (res.delivered ?? []).some((d: any) => d?.store === "env");
    if (toEnv && envFile) {
      try {
        await writeEnv(await checkEnvPath(envFile), ACCOUNT_ID_VAR, new Secret(accountId));
        res.notes = [...(res.notes ?? []), `${ACCOUNT_ID_VAR} (the account id, not a secret) is in the .env too`];
        return;
      } catch (x) {
        if (!(x instanceof StoreError) && !(x instanceof InvalidIdent)) throw x;
      }
    }
    res.notes = [
      ...(res.notes ?? []),
      `wrangler also reads ${ACCOUNT_ID_VAR}=${accountId} (the account id, not a secret); set it where the token is`,
    ];
  }

  private async deliverS3(
    res: Record<string, any>,
    vars: string[],
    envFile: string | null,
    to: string | Target[] | null,
    start: string | null,
  ): Promise<Record<string, any>> {
    const fl = this.fl;
    const e = await fl.ledger.get(res.key_id);
    const tid = e?.cloudflare?.tokenId;
    if (!tid) {
      return result("error", {
        site: SITE,
        entry: e,
        error: "that key has no Cloudflare token id (not made through the API), so it can't give S3 credentials",
      });
    }
    const tok = await fl.readKey(e!.id);
    if (tok === null) {
      return result("needs_human", {
        site: SITE,
        entry: e,
        human: human("the R2 token isn't readable from the recovery store", `keystand where ${e!.id}`),
      });
    }
    const proj = await Project.at(fl.cfg, { start, envFile });
    let pl;
    try {
      pl = await fl.plan(SITE, to, proj);
    } catch (x) {
      return result("error", { site: SITE, error: String((x as Error)?.message ?? x) });
    }
    if (pl.targets.some(([n]) => n === "env") && !envFile) {
      return result("error", { site: SITE, error: "env store needs a .env path (--env)" });
    }
    const delivered = [...(res.delivered ?? [])], pending = [...(res.pending ?? [])], notes = [...res.notes];
    let worst = "ok";
    const pairs: Array<[string, Secret, string]> = [
      ["s3-access-key-id", new Secret(tid), vars[0]],
      ["s3-secret-access-key", await s3Secret(tok), vars[1]],
    ];
    for (const [kind, secret, varName] of pairs) {
      const r = await fl.recordNew(SITE, secret, pl, proj, varName, { source: "derived", account: e!.account ?? null });
      if (r.key_id) {
        await fl.ledger.update(r.key_id, (x) => {
          Object.assign(x, { derivedFrom: e!.id, derived: kind, apiMinted: SITE });
          for (const k of ["perms", "scope", "permsSource", "permsAt"]) delete x[k];
        });
      }
      delivered.push(...(r.delivered ?? []).map((d: any) => ({ ...d, var: varName })));
      pending.push(...(r.pending ?? []));
      if (r.status !== "ok") worst = worst === "ok" || r.status === "error" ? r.status : worst;
    }
    return result((pending.length && worst === "ok" ? "partial" : worst) as any, {
      action: res.action ?? undefined,
      site: SITE,
      entry: e,
      variable: vars.join(","),
      delivered,
      pending,
      notes,
    });
  }

  // -- verify / check / refresh / revoke --
  /** true/false/null: GET /user/tokens/verify with the token itself. */
  async verifyValue(token: Secret): Promise<boolean | null> {
    let r: any;
    try {
      r = await this.client(token).call("GET", "/user/tokens/verify");
    } catch (x) {
      if (x instanceof CFError) return x.kind === "denied" ? false : null;
      throw x;
    }
    return isObj(r) && r.status === "active";
  }

  /** {id, status} of a token, asked with the token itself (status "invalid" when Cloudflare refuses it). */
  verifyToken(token: Secret): Promise<{ id: string | null; status: string | null }> {
    return verifyToken(token, this.fetchFn);
  }

  /** Every token of the creator's user, as discover rows (no values). */
  async listTokens(): Promise<TokenRow[]> {
    return await listTokens(await this.creator());
  }

  /** [true|false|null, why] for an API-minted token (or one derived from it). */
  async checkEntry(e: Entry): Promise<[boolean | null, string | null]> {
    const parent = e.derivedFrom ? await this.fl.ledger.get(e.derivedFrom) : e;
    if (!parent) return [null, "its Cloudflare token isn't in the ledger"];
    const tok = await this.fl.readKey(parent.id);
    if (tok !== null) {
      const ok = await this.verifyValue(tok);
      return [ok, ok !== null ? null : "Cloudflare's verify endpoint didn't give a clear answer"];
    }
    const tid = parent.cloudflare?.tokenId;
    if (!tid) return [null, "no readable copy (keystand where)"];
    let r: any;
    try {
      r = await (await this.creatorFor(parent)).call("GET", `/user/tokens/${tid}`, null, { ok404: true });
    } catch (x) {
      if (x instanceof CFError) return [null, x.message];
      throw x;
    }
    if (r === null) return [false, "Cloudflare has no such token"];
    return [r?.status === "active", null];
  }

  /** When Cloudflare last saw the token used, as epoch ms for the rotator (keystand-py rotation_last_used): null when
   * the site doesn't say (not API-minted, or no clear answer); 0 (rotate.ts NEVER) when Cloudflare answered with no
   * last_used_on. Throws CFError when the creator can't be used. */
  async lastUsed(e: Entry): Promise<number | null> {
    const tid = e.cloudflare?.tokenId;
    if (e.apiMinted !== SITE || !tid) return null;
    const t = await (await this.creatorFor(e)).call("GET", `/user/tokens/${tid}`, null, { ok404: true });
    if (!isObj(t)) return null;
    return pyTs(t.last_used_on) ?? 0;
  }

  /** Re-read an API-minted token's policies; record what Cloudflare grants now. Returns the entry. */
  async refresh(e: Entry): Promise<Entry> {
    const tid = e.cloudflare?.tokenId;
    if (!tid) {
      throw new CFError(
        "this key wasn't made through the Cloudflare API (no token id); its perms can't be checked with Cloudflare",
      );
    }
    const tok = await (await this.creatorFor(e)).call("GET", `/user/tokens/${tid}`, null, { ok404: true });
    if (tok === null) throw new CFError("Cloudflare has no such token any more (revoked or expired)", "not_found");
    const cf = e.cloudflare ?? {};
    const req = {
      scope: e.scope ?? {},
      account_id: cf.accountId ?? null,
      zone_id: cf.zoneId ?? null,
      ip: cf.ip || [],
      creator_id: cf.creatorId ?? null,
    };
    return await this.set(e.id, this.recordFields(tid, req, isObj(tok) ? tok : {}));
  }

  /** DELETE the token with the creator, then every stored copy (and the derived S3 entries). */
  async revoke(e: Entry, proj: Project | null = null): Promise<Record<string, any>> {
    if (e.derivedFrom) {
      return result("error", {
        site: SITE,
        entry: e,
        error: `this is derived from Cloudflare token ${e.derivedFrom}; revoke that one: ` +
          `keystand revoke ${e.derivedFrom} --yes`,
      });
    }
    if (isCreatorLabel(e.label)) {
      return result("error", {
        site: SITE,
        entry: e,
        error: "that is Keystand's token creator; delete it in the Cloudflare dashboard (My Profile > API Tokens), " +
          "then `" + creatorCommand() + "`",
      });
    }
    if (!["active", "retiring", "orphan"].includes(e.status)) { // retiring/orphan: keystand rotate
      return result("error", { site: SITE, entry: e, error: `key is ${pyStr(e.status)}, not active` });
    }
    const tid = e.cloudflare?.tokenId;
    if (!tid) return result("error", { site: SITE, entry: e, error: "no Cloudflare token id recorded" });
    // The proof (docs/revoke-simple.md, src/playwright/revoke_proof.ts): (a) `request`: Cloudflare's own 2xx answer to
    // DELETE /user/tokens/<our token id> (the URL names our id); (b) `check`: the token itself then asking the verify
    // endpoint and being refused (401/403). A token that still verifies after the rechecks is a failure: nothing local
    // is deleted, nothing is retried. A 404 is Cloudflare saying it has no such token: already gone.
    let held: Secret | null = null;
    try {
      held = await this.fl.readKey(e.id); // read before any stored copy goes; only into the verify request's header
    } catch { /* no readable copy: no check */ }
    let gone: boolean;
    try {
      gone = (await (await this.creatorFor(e)).call("DELETE", `/user/tokens/${tid}`, null, { ok404: true })) === null;
    } catch (x) {
      if (x instanceof CFError) return { ...asResult(x), proof: "unverified" };
      throw x;
    }
    let ck: boolean | null = null;
    if (held) {
      for (let i = 0;; i++) {
        ck = await this.verifyValue(held);
        if (ck !== true || i >= RECHECK_DELAYS_MS.length) break;
        await this.sleep(RECHECK_DELAYS_MS[i]);
      }
    }
    const checkSaid = ck === false
      ? "refused (401/403)"
      : ck === true
      ? "still valid"
      : held === null
      ? "not run (no readable copy)"
      : "no clear answer";
    held = null;
    if (ck === true) {
      await this.fl.addEvent(e.id, "revoke proof", "check: the token still works after rechecks").catch(() => {});
      return {
        ...result("error", {
          site: SITE,
          entry: e,
          error: "Cloudflare answered the delete, but the token still verifies, so it is NOT revoked; nothing was " +
            "deleted from the stores and nothing was retried",
        }),
        reason: "key_still_valid",
        proof: "check",
        proofs: [],
        check: checkSaid,
      };
    }
    // every proof that held, the decisive one first: the delete answer, then the token's own refusal
    const proofs = [...(!gone ? ["request"] : []), ...(ck === false ? ["check"] : [])];
    const proof = proofs[0] ?? "list"; // a 404 alone: Cloudflare lists no such token
    await this.fl.addEvent(e.id, "revoke proof", proofs.join("+") || "not-found").catch(() => {});
    let [deleted, pending] = await this.fl.cleanup(e.id, proj);
    for (const d of (await this.fl.ledger.load()).filter((x) => x?.derivedFrom === e.id && x?.status === "active")) {
      const [dd, pp] = await this.fl.cleanup(d.id, proj);
      deleted = [...deleted, ...dd];
      pending = [...pending, ...pp];
    }
    const notes = gone
      ? ["Cloudflare had already removed it (not found on Cloudflare, assumed already deleted)"]
      : ["Cloudflare answered the delete of this token's id"];
    notes.push(`the token's own verify: ${checkSaid}`);
    const h = pending.length
      ? human(`${pending[0].store}: ${pending[0].fix || pending[0].message}`, "keystand sync")
      : null;
    return {
      ...result(pending.length ? "partial" : "ok", {
        action: "revoked",
        site: SITE,
        entry: e,
        delivered: deleted,
        pending,
        human: h,
        notes,
      }),
      proof,
      proofs,
      check: checkSaid,
    };
  }

  // -- bootstrap (paste) --
  /** Verify a pasted creator token, store it (the project's stores, as `keystand import` does + ledger), cache
   * groups/accounts. */
  async importCreator(
    token: Secret,
    account: string | null = null,
    replace: Entry | null = null,
    where: { start?: string | null; envFile?: string | null } = {},
  ): Promise<Record<string, any>> {
    const c = this.client(token);
    let v: any;
    try {
      v = await c.call("GET", "/user/tokens/verify");
    } catch (x) {
      if (x instanceof CFError) throw new CFError(`Cloudflare didn't accept that token (${x.message})`);
      throw x;
    }
    if (!isObj(v) || v.status !== "active") throw new CFError("that token isn't active");
    try {
      await this.groups({ refresh: true, cf: c });
    } catch (x) {
      if (!(x instanceof CFError)) throw x;
      throw new CFError(
        "that token works but can't list permission groups, so it can't create tokens: use the " +
          `"Create additional tokens" template (${x.message})`,
      );
    }
    const listed = await listAccounts(c);
    const want = account ? account.trim().toLowerCase() : null;
    if (want && HEX32.test(want) && !listed.some((a) => a.id === want)) listed.push({ id: want, name: "" });
    const old = replace ?? await this.replaces(want, listed);
    const res = await this.fl.importKey(SITE, token, {
      start: where.start ?? null,
      envFile: where.envFile ?? null,
      varName: CREATOR_VAR,
      label: await this.creatorLabelFor(), // one creator per login, each with its own label
      perms: CREATOR_PERMS,
      scope: {},
    });
    if (res.key_id) {
      const fields: Entry = {
        ...(this.profile ? { profile: this.profile } : {}),
        cloudflare: {
          tokenId: HEX32.test(pyStr(v.id || "")) ? v.id : null,
          expiresOn: v.expires_on ?? null,
          ...(listed.length ? { accounts: listed } : {}),
        },
      };
      if (v.expires_on) fields.validUntil = pyStr(v.expires_on).slice(0, 10);
      // the creator's own name: the login given, else its one Cloudflare account (labels are unique per account)
      const who = want && valid("account", want) ? want : listed.length === 1 ? listed[0].id : null;
      if (who) fields.account = who;
      if (old && old.id !== res.key_id) await this.retire(old); // the new creator replaces the old one (same login)
      await this.fl.ledger.update(res.key_id, (x) => Object.assign(x, fields));
      if (want) await this.rememberAccount(want);
      else if (listed.length) {
        const cc = await this.cache();
        cc.accounts = listed;
        await this.saveCache(cc);
      }
    }
    return res;
  }

  /** The live creator a new one for `want` (or for these Cloudflare accounts) replaces: the one with that login or
   * account, else the one that sees any of the same accounts, else (only one creator, nothing recorded) that one. */
  async replaces(
    want: string | null,
    listed: Array<{ id: string; name: string }>,
    exclude: string | null = null,
  ): Promise<Entry | null> {
    await this.learnAccounts();
    const made = exclude ? await this.fl.ledger.get(exclude) : null;
    const live = (await this.liveCreators()).filter((e) =>
      e.id !== exclude && !this.foreign(e, this.profile ?? made?.profile ?? null, want ?? made?.account ?? null)
    );
    if (want) {
      const hit = newestOf(live.filter((e) => creatorNames(e).includes(want)));
      if (hit) return hit;
    }
    const ids = listed.map((a) => a.id);
    const same = newestOf(
      live.filter((e) =>
        (Array.isArray(e.cloudflare?.accounts) ? e.cloudflare.accounts : []).some((a: any) => ids.includes(a?.id))
      ),
    );
    if (same) return same;
    // from before accounts were recorded (never when a login was named: that creator may be another login's)
    if (!want && live.length === 1 && !Array.isArray(live[0].cloudflare?.accounts)) return live[0]; // from before accounts were recorded
    return null;
  }

  /** setup --account <Cloudflare account id>: the creator answers to it even when it can't list accounts. */
  async noteWanted(eid: string, want: string): Promise<void> {
    if (!HEX32.test(want)) return;
    const e = await this.fl.ledger.get(eid);
    const accts = Array.isArray(e?.cloudflare?.accounts) ? e!.cloudflare.accounts : [];
    if (!accts.some((a: any) => a?.id === want)) await this.noteAccounts(eid, [...accts, { id: want, name: "" }]);
  }

  async retire(old: Entry): Promise<void> {
    await this.fl.ledger.update(
      old.id,
      (x) => Object.assign(x, { label: "retired-creator", status: "replaced" }),
    );
  }

  // -- the vocabulary an agent picks from --
  /** {aliases: [...], groups: [...], source}: live (or cached) groups when the creator exists. */
  async known(): Promise<Record<string, any>> {
    let groups: any[] = [], source = "none", problem: string | null = null;
    try {
      groups = await this.groups();
      source = "cloudflare";
    } catch (x) {
      if (!(x instanceof CFError)) throw x;
      const c = await this.cache();
      groups = Array.isArray(c.groups) ? c.groups : [];
      problem = x.message;
      source = groups.length ? "cache" : "none";
    }
    const names = new Set(groups.map((g) => g.name.toLowerCase()));
    const aliases = Object.entries(ALIASES).sort((a, b) => codePointCompare(a[0], b[0])).map(([a, n]) => ({
      perm: a,
      cloudflare: n,
      available: groups.length ? names.has(n.toLowerCase()) : null,
      note: has(BUCKET_SWAP, a) ? "with bucket=, maps to " + BUCKET_SWAP[a] : null,
    }));
    const gl = groups.filter((g) => [ACCOUNT, ZONE, BUCKET].includes(groupKind(g))).map((g) => ({
      name: g.name,
      perm: canonical(g.name),
      kind: groupKind(g),
    }));
    return {
      schema: "keystand.perms-known/1",
      site: SITE,
      source,
      problem,
      aliases,
      groups: gl,
      scope: [...SCOPE_NAMES],
      usage: "keystand get cloudflare --perm <perm or exact name>[,...] --scope account=<name|id>" +
        "[,zone=<domain>][,bucket=<name>][,ttl=90d][,ip=<cidr>] --label <name> [--format s3]",
    };
  }
}

export function asResult(x: CFError): Record<string, any> {
  if (x.kind === "needs_human") {
    return result("needs_human", { site: SITE, human: human(x.message, x.then ?? undefined) });
  }
  return result("error", { site: SITE, error: x.message });
}

/** Said by every error that stops on a missing Cloudflare id: the ids are public and any agent can pass them. */
export const ID_HELP =
  "Both ids are public. Pass them yourself: --scope account=<32-hex account id> --scope zone=<32-hex " +
  "zone id> (or --scope zone=<domain> once the creator has Zone Read). `keystand cloudflare ids` prints the account " +
  "ids it can find and how to read the zone id; the account id is also the first part of every " +
  "dash.cloudflare.com/<id>/... address, and a zone's id is on its Overview page under API.";

export const SETUP_STEPS =
  `Cloudflare: give Keystand a "token creator" token (once). Keystand uses it only to create, read back and
delete the tokens you ask for; it is kept in your stores like any key and is never printed.

  1. Open https://dash.cloudflare.com/profile/api-tokens and click "Create Token".
  2. Use the "Create Additional Tokens" template (permission: User > API Tokens > Edit).
  3. Recommended additions so names work (account=<name>, zone=<domain>): Account > Account Settings > Read
     (all accounts) and Zone > Zone > Read (all zones). Optional: Client IP filtering, a TTL.
  4. Continue to summary > Create Token, copy the token, and paste it below (input is hidden).
`;

/** Should this `get` go through the Cloudflare API module instead of the browser recipe? Everything for cloudflare
 * except the token creator itself (the browser recipe mints that). */
export function routesToApi(site: string, recipe: any = null, label: string | null = null): boolean {
  return (site === SITE || recipe?.apiMint === API_MINT) && !isCreatorLabel(label);
}

// ---------- CLI glue (the CLI calls these) ----------
/** --scope values as given (list of 'k=v'), or a .keystand.json scope object -> list of 'k=v'. */
export function scopeList(scope: unknown): string[] {
  if (isObj(scope)) return Object.entries(scope).map(([k, v]) => `${k}=${pyStr(v)}`);
  return Array.isArray(scope) ? [...scope] : [];
}

/** `keystand get cloudflare ...` -> keystand.result/1. perms/scope are the raw CLI values (or lists from
 * .keystand.json); exact Cloudflare names with spaces are fine here. */
export async function runGet(fl: Flow, o: {
  perms: unknown[] | null;
  scope: unknown;
  env?: string | null;
  varName?: string | null;
  /** alias of varName (the Python keyword) */
  var?: string | null;
  isNew?: boolean;
  to?: string | Target[] | null;
  cwd?: string | null;
  label?: string | null;
  keyId?: string | null;
  format?: string | null;
  /** alias of format (the Python keyword) */
  fmt?: string | null;
  reuseOnly?: boolean;
  /** --account: which token creator (one per Cloudflare login) */
  account?: string | null;
  /** --profile: the Chrome profile whose login's creator is used (strict: never another login's) */
  profile?: string | null;
  /** soft choices among several creators: --scope account=, the old token's creator */
  hints?: Array<string | null>;
  /** --preset NAME (default: wrangler when no --perm) */
  preset?: string | null;
  /** reads account ids from the dashboard when the creator can't list them */
  detectAccounts?: DetectAccounts | null;
  fetchFn?: FetchFn | null;
  clock?: (() => Date) | null;
}): Promise<Record<string, any>> {
  const env = o.env === undefined ? ".env" : o.env;
  try {
    return await new Cloudflare(fl, {
      fetchFn: o.fetchFn,
      clock: o.clock,
      account: o.account,
      profile: o.profile,
      hints: o.hints,
      detectAccounts: o.detectAccounts,
    }).get(
      splitPerms(o.perms),
      scopeList(o.scope),
      {
        varName: o.varName ?? o.var ?? null,
        envFile: env ? resolvePath(env) : null,
        to: o.to ?? null,
        isNew: !!o.isNew,
        label: o.label ?? null,
        pickId: o.keyId ?? null,
        start: o.cwd ?? resolvePath("."),
        format: o.format ?? o.fmt ?? null,
        reuseOnly: !!o.reuseOnly,
        preset: o.preset ?? null,
      },
    );
  } catch (x) {
    if (x instanceof MintFailed) return result("error", { site: SITE, error: String(x.body?.error || x.message) });
    if (x instanceof CFError) return asResult(x);
    if (x instanceof InvalidIdent || x instanceof StoreError || x instanceof ConfigError) {
      return result("error", { site: SITE, error: x.message });
    }
    throw x;
  }
}

/** Step 1, `keystand get cloudflare --creator`: reuse a working creator; else the browser recipe (browser(): the
 * recipe's run, delivered to the project's stores like any key); else (or with --paste)
 * show the steps and read the token at the hidden prompt, only when canPrompt (a person at a terminal); without one,
 * needs_human with reason CREATOR_NEEDED / PASTE_NEEDS_TTY and the exact next command. Returns keystand.result/1. */
export async function creatorStep(cf: Cloudflare, o: {
  /** the browser recipe's run for a creator with this label (decided before the create click) */
  browser?: ((label: string) => Promise<Record<string, any> | null>) | null;
  paste?: boolean;
  account?: string | null;
  readToken: () => Promise<Secret | null>;
  say: (m: string) => void;
  /** a person at a terminal can answer the hidden prompt (false: an agent, a pipe; never prompt, --paste refused) */
  canPrompt?: boolean;
  /** the project a pasted creator is stored for (its cwd and .env) */
  start?: string | null;
  envFile?: string | null;
}): Promise<Record<string, any>> {
  const { say, account = null, paste = false, browser = null, canPrompt = true } = o;
  const want = account ? account.trim().toLowerCase() : null;
  if (paste && !canPrompt) return pasteNeedsTty(account, cf.profile);
  let e: Entry | null;
  try { // one creator per Cloudflare login: --account picks it (several and none named: needs_human)
    e = await cf.creatorEntry(want, []);
    if (!e && want) {
      await cf.learnAccounts();
      e = await cf.creatorEntry(want, []);
    }
  } catch (x) {
    if (x instanceof CFError) return asResult(x);
    throw x;
  }
  if (e && !paste) {
    const tok = await cf.fl.readKey(e.id);
    if (tok !== null && (await cf.verifyValue(tok))) {
      cf.current = e;
      try {
        await cf.groups({ refresh: true, cf: cf.client(tok) });
        await cf.accounts(cf.client(tok), true);
      } catch (x) {
        if (!(x instanceof CFError)) throw x;
      }
      if (want) {
        await cf.rememberAccount(want);
        await cf.noteWanted(e.id, want);
      }
      const notes = ["the Cloudflare token creator is already set up and working"];
      await ensureAccounts(cf, e.id, notes);
      return result("ok", {
        action: "ready",
        site: SITE,
        entry: (await cf.fl.ledger.get(e.id)) ?? e,
        notes,
      });
    }
    say("the recorded token creator doesn't work any more; making a new one");
  }
  if (browser && !paste) {
    const before = new Set((await cf.liveCreators()).map((x) => x.id));
    // its own label (ks-cf-N), decided before the create click: labels are unique on the site
    const label = await cf.creatorLabelFor();
    const res = (await browser(label)) ?? {};
    if (["ok", "partial"].includes(res.status) && res.key_id && before.has(res.key_id) && res.key_id !== e?.id) {
      // a creator belongs to one Cloudflare login: never adopt, re-record or retire another login's creator
      return result("error", {
        site: SITE,
        error: `the browser step returned an existing token creator (${res.key_id}) that is not ` +
          `${want ? `for ${want}` : "the one asked for"}; nothing was changed`,
      });
    }
    if (["ok", "partial"].includes(res.status) && res.key_id) {
      const kid = res.key_id;
      try {
        const tok = await cf.fl.readKey(kid);
        if (tok === null || !(await cf.verifyValue(tok))) {
          throw new CFError("the token the browser made doesn't verify");
        }
        const listed = await listAccounts(cf.client(tok));
        const made = await cf.fl.ledger.get(kid);
        let old = e ?? await cf.replaces(made?.account ? String(made.account).toLowerCase() : want, listed, kid);
        // never retire another login's (or another Chrome profile's) creator
        if (old && cf.foreign(old, made?.profile ?? cf.profile, made?.account ?? want)) old = null;
        await cf.fl.ledger.update(kid, (x) => {
          if (!isCreatorLabel(x.label)) x.label = label;
          setOn(x, CREATOR_PERMS, {}, "recipe", now());
          if (listed.length) x.cloudflare = { ...(isObj(x.cloudflare) ? x.cloudflare : {}), accounts: listed };
        });
        if (old && old.id !== kid) await cf.retire(old);
        await cf.groups({ refresh: true, cf: cf.client(tok) });
        if (want) {
          await cf.rememberAccount(want);
          await cf.noteWanted(kid, want);
        } else if (listed.length) {
          const cc = await cf.cache();
          cc.accounts = listed;
          await cf.saveCache(cc);
        }
        res.notes = [...(res.notes ?? []), "Cloudflare token creator ready (made in the browser)"];
        await ensureAccounts(cf, kid, res.notes);
        res.entry = (await cf.fl.ledger.get(kid)) ?? res.entry;
        return res;
      } catch (x) {
        if (!(x instanceof CFError)) throw x;
        await cf.fl.ledger.update(kid, (x) => {
          if (!isCreatorLabel(x.label)) x.label = label;
          setOn(x, CREATOR_PERMS, {}, "recipe", now());
        });
        say(`browser setup made a token, but: ${x.message}`);
      }
    } else {
      const why = res.error || res.human?.action || "no token";
      if (!canPrompt) return creatorNeeded(account, res, cf.profile);
      say(`couldn't make the token creator in the browser (${why}); paste one instead`);
    }
  }
  if (!canPrompt) return creatorNeeded(account, null, cf.profile);
  say(SETUP_STEPS.trimEnd());
  const tok = await o.readToken();
  if (!tok || !tok.truthy) return result("error", { site: SITE, error: "no token given" });
  let res: Record<string, any>;
  try {
    res = await cf.importCreator(tok, account, e, { start: o.start ?? null, envFile: o.envFile ?? null });
  } catch (x) {
    if (x instanceof CFError) return result("error", { site: SITE, error: x.message });
    throw x;
  }
  res.notes = [
    ...(res.notes ?? []),
    "Cloudflare token creator ready: keystand perms --known cloudflare lists what you can ask for",
  ];
  if (res.key_id) {
    await ensureAccounts(cf, res.key_id, res.notes);
    res.entry = (await cf.fl.ledger.get(res.key_id)) ?? res.entry;
  }
  return res;
}

/** Reason codes (a needs_human result's `reason`): step 2 found no creator; --paste with nobody at a terminal. */
export const CREATOR_NEEDED = "cloudflare_creator_needed";
export const PASTE_NEEDS_TTY = "paste_needs_tty";

/** Step 1, the command that makes (or checks) the token creator; `--account` when one was named. */
export function creatorCommand(account: string | null = null, paste = false, profile: string | null = null): string {
  return `keystand get cloudflare --creator${account ? ` --account ${account}` : ""}` +
    (profile ? ` --profile ${profile}` : "") + (paste ? " --paste" : "");
}

/** " for <login>" / " for Chrome profile <p>" / "" (whose creator a message is about). */
export function forWhom(account: string | null, profile: string | null): string {
  if (account && profile) return ` for ${account} (Chrome profile ${profile})`;
  if (account) return ` for ${account}`;
  return profile ? ` for Chrome profile ${profile}` : "";
}

function pasteNeedsTty(account: string | null, profile: string | null = null): Record<string, any> {
  return {
    ...result("needs_human", {
      site: SITE,
      human: human(
        "--paste reads the token creator at a hidden prompt: only a person at a terminal can give it",
        creatorCommand(account, true, profile),
      ),
      notes: ["nothing was made or stored"],
    }),
    reason: PASTE_NEEDS_TTY,
  };
}

/** Step 1 didn't make a creator (the browser leg made nothing and nobody can be asked to paste one). The browser's
 * own needs_human (a sign-in, an approval) is kept; the reason and the exact next command are added. */
function creatorNeeded(
  account: string | null,
  browserRes: Record<string, any> | null,
  profile: string | null = null,
): Record<string, any> {
  const then = creatorCommand(account, false, profile);
  const base = browserRes && browserRes.status === "needs_human" && browserRes.human
    ? { ...browserRes, key_id: null, hint: null, human: { ...browserRes.human, then: browserRes.human.then ?? then } }
    : result("needs_human", {
      site: SITE,
      human: human(
        "Keystand couldn't make its Cloudflare token creator in the browser" +
          (browserRes?.error ? ` (${browserRes.error})` : "") +
          `; run \`${then}\` again, or a person runs \`${
            creatorCommand(account, true, profile)
          }\` at a terminal to paste one`,
        then,
      ),
    });
  return { ...base, site: SITE, reason: CREATOR_NEEDED };
}

/** Step 2 with no creator for this login: never a browser; the exact step-1 command. */
function noCreator(account: string | null, profile: string | null, others: number): Record<string, any> {
  return {
    ...result("needs_human", {
      site: SITE,
      human: human(
        `Keystand has no Cloudflare token creator${forWhom(account, profile)} yet` +
          (others ? ` (it has ${others} for other logins, and never uses another login's creator)` : "") +
          ": make it first (the browser; it goes to this project's stores like any key), then run this command again",
        creatorCommand(account, false, profile),
      ),
      notes: ["nothing was made"],
    }),
    reason: CREATOR_NEEDED,
  };
}

/** `keystand get cloudflare ...` (decided 2026-12-20 by the maintainer: two explicit steps, the standard for every
 * apiMint site). Step 1, `creator: true` (`--creator`, or a creator label as --label): make or check the token
 * creator (creatorStep: the browser recipe, delivered to the project's stores like any key; `--paste`: a person's
 * hidden prompt), and record its account ids. Step 2, anything else: the token through the API, reading the creator
 * back from its stores (ledger pointers, in memory only); with no creator, needs_human with the step-1 command and no
 * browser. The creator is never handed out. */
export async function cliGet(
  fl: Flow,
  o: Parameters<typeof runGet>[1] & {
    creator?: boolean;
    browser?: ((label: string) => Promise<Record<string, any> | null>) | null;
    paste?: boolean;
    readToken?: (() => Promise<Secret | null>) | null;
    say?: (m: string) => void;
    canPrompt?: boolean;
  },
): Promise<Record<string, any>> {
  const creatorStepOnly = !!o.creator || isCreatorLabel(o.label);
  const canPrompt = !!o.canPrompt && !!o.readToken;
  const cf = new Cloudflare(fl, {
    fetchFn: o.fetchFn,
    clock: o.clock,
    account: o.account,
    profile: o.profile,
    hints: o.hints,
    detectAccounts: o.detectAccounts,
  });
  if (!creatorStepOnly) {
    if (o.paste) {
      return result("error", {
        site: SITE,
        error: `--paste gives Keystand its token creator: ${creatorCommand(o.account ?? null, true, cf.profile)}`,
      });
    }
    let e: Entry | null;
    try {
      e = await cf.creatorEntry();
      if (!e && cf.want) {
        await cf.learnAccounts();
        e = await cf.creatorEntry();
      }
    } catch (x) {
      if (x instanceof CFError) return asResult(x);
      throw x;
    }
    if (!e) return noCreator(o.account ?? null, cf.profile, (await cf.liveCreators()).length);
    // the creator is read back from its stores by ledger pointer: a project .env needs this project to find it
    if (!fl.here && o.cwd) {
      const env = o.env === undefined ? ".env" : o.env;
      fl.here = await Project.at(fl.cfg, { start: o.cwd, envFile: env ? resolvePath(env) : null });
    }
    return await runGet(fl, o); // step 2: the API only, no browser
  }
  if (o.label && !isCreatorLabel(o.label)) {
    return result("error", { site: SITE, error: "--creator takes no --label (the creator is labelled by Keystand)" });
  }
  if (splitPerms(o.perms).length || o.preset || o.keyId || o.format) {
    return result("error", {
      site: SITE,
      error: "the token creator (--creator) takes no --perm, --preset, --id or --format: make it first, then ask " +
        "for your token with a second `keystand get cloudflare ...`",
    });
  }
  if (o.paste && !canPrompt) return pasteNeedsTty(o.account ?? null, cf.profile);
  const res = await creatorStep(cf, {
    browser: o.browser ?? null,
    paste: !!o.paste,
    account: o.account ?? null,
    readToken: o.readToken ?? (() => Promise.resolve(null)),
    say: o.say ?? (() => {}),
    canPrompt,
    start: o.cwd ?? null,
    envFile: o.env === undefined ? resolvePath(".env") : o.env ? resolvePath(o.env) : null,
  });
  if (["ok", "partial"].includes(res.status)) {
    const made = res.key_id ? await fl.ledger.get(res.key_id) : null;
    res.notes = [
      ...(res.notes ?? []),
      ...(made?.label ? [`token creator ${made.label} (${made.id})${forWhom(null, made.profile ?? null)}`] : []),
      CREATOR_NOTE,
      "next: `keystand get cloudflare --perm ...` (or no --perm: the wrangler preset)",
    ];
  }
  return res;
}

/** `keystand cloudflare ids`: the Cloudflare ids Keystand can find without asking the human (account ids from the token
 * creator or the dashboard) and what the creator can read, so an agent knows what to pass. Public ids only. */
export async function cliIds(cf: Cloudflare): Promise<Record<string, any>> {
  let e: Entry | null;
  try {
    e = await cf.creatorEntry(cf.want, []);
  } catch (x) {
    if (x instanceof CFError) return asResult(x);
    throw x;
  }
  if (!e) {
    return result("needs_human", {
      site: SITE,
      human: {
        who: "human",
        action: `${creatorCommand(cf.want, false, cf.profile)} (no Cloudflare token creator yet)`,
      },
      notes: [ID_HELP],
    });
  }
  const tok = await cf.fl.readKey(e.id);
  const c = tok ? cf.client(tok) : null;
  let accounts = c ? await listAccounts(c) : [];
  const listsAccounts = accounts.length > 0;
  if (!accounts.length) accounts = await cf.detectFor(e);
  let listsZones = false;
  if (c) {
    try {
      await c.call("GET", "/zones?per_page=1");
      listsZones = true;
    } catch (x) {
      if (!(x instanceof CFError)) throw x;
    }
  }
  const notes: string[] = [];
  if (!accounts.length) notes.push("no account id found. " + ID_HELP);
  if (!listsZones) {
    notes.push(
      "this creator can't read zones, so pass --scope zone=<32-hex zone id> (zone=<domain> won't resolve). " +
        "One-time fix by a person: `" + creatorCommand(null, true) + "` with Zone > Zone > Read and " +
        "Account > Account Settings > Read.",
    );
  }
  return {
    schema: "keystand.cloudflare-ids/1",
    status: "ok",
    site: SITE,
    creator: e.id,
    accounts,
    creatorCanListAccounts: listsAccounts,
    creatorCanReadZones: listsZones,
    zoneIdHelp: "a zone's id is on its Overview page in the dashboard (right column, API); it is a public id",
    notes,
  };
}

/** A creator with no Cloudflare account recorded (it can't list them: the "Create additional tokens" template has
 * no Account Settings Read) gets the ones its Chrome profile sees on dash.cloudflare.com, so later gets just work. */
export async function ensureAccounts(cf: Cloudflare, eid: string, notes: string[]): Promise<void> {
  const e = await cf.fl.ledger.get(eid);
  if (!e || (Array.isArray(e.cloudflare?.accounts) && e.cloudflare.accounts.length)) return;
  const found = await cf.detectFor(e);
  notes.push(
    found.length
      ? `the token creator can't list accounts; recorded ${found.length === 1 ? "the account" : "the accounts"} ` +
        `read from dash.cloudflare.com: ${found.map((a) => a.id).join(", ")}`
      : "the token creator can't list Cloudflare accounts and none could be read from dash.cloudflare.com; " +
        "re-run with --account <account id> (`wrangler whoami` shows it)",
  );
}

export function knownText(k: Record<string, any>): string {
  const src = k.source === "cloudflare"
    ? "live from Cloudflare"
    : k.source === "cache"
    ? "cached"
    : "no token creator yet: aliases only";
  const lines = [`Cloudflare permissions (${src})`];
  if (k.problem && k.source !== "cloudflare") lines.push(`  (${k.problem})`);
  lines.push("aliases (`:write` = `:edit`):");
  for (const a of k.aliases) {
    const mark = a.available === true || a.available === null ? "" : "  [not in your account's list]";
    lines.push(`  ${a.perm.padEnd(22)} ${a.cloudflare}` + (a.note ? `  (${a.note})` : "") + mark);
  }
  if (k.groups.length) {
    lines.push("every permission group (pass the exact name, or the cf:... form):");
    for (const g of k.groups) lines.push(`  ${g.kind.padEnd(8)} ${g.name.padEnd(48)} ${g.perm}`);
  }
  lines.push("scope: " + k.scope.join(", "));
  lines.push("usage: " + k.usage);
  return lines.join("\n");
}

// ---------- Python ipaddress.ip_network(v, strict=False) -> str ----------
function parseV4(s: string): number {
  const parts = s.split(".");
  if (parts.length !== 4) throw new Error("bad v4");
  let n = 0;
  for (const p of parts) {
    if (!/^[0-9]{1,3}$/.test(p) || (p.length > 1 && p[0] === "0")) throw new Error("bad octet");
    const v = parseInt(p, 10);
    if (v > 255) throw new Error("bad octet");
    n = n * 256 + v;
  }
  return n;
}

const v4Str = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");

function v4Prefix(s: string): number {
  if (/^[0-9]+$/.test(s)) {
    const n = parseInt(s, 10);
    if (n > 32) throw new Error("bad prefix");
    return n;
  }
  const m = parseV4(s);
  const bits = m.toString(2).padStart(32, "0");
  if (/^1*0*$/.test(bits)) return bits.indexOf("0") < 0 ? 32 : bits.indexOf("0"); // netmask
  if (/^0*1*$/.test(bits)) return bits.indexOf("1") < 0 ? 32 : bits.indexOf("1"); // hostmask
  throw new Error("bad netmask");
}

/** ipaddress.IPv6Address._ip_int_from_string */
function parseV6(s: string): bigint {
  const parts = s.split(":");
  if (parts.length < 3) throw new Error("bad v6");
  if (parts[parts.length - 1].includes(".")) {
    const v4 = parseV4(parts.pop()!);
    parts.push(Math.floor(v4 / 65536).toString(16), (v4 % 65536).toString(16));
  }
  if (parts.length > 9) throw new Error("bad v6");
  let skip: number | null = null;
  for (let i = 1; i < parts.length - 1; i++) {
    if (!parts[i]) {
      if (skip !== null) throw new Error("bad v6");
      skip = i;
    }
  }
  let hi: number, lo: number, skipped: number;
  if (skip !== null) {
    hi = skip;
    lo = parts.length - skip - 1;
    if (!parts[0] && --hi) throw new Error("bad v6");
    if (!parts[parts.length - 1] && --lo) throw new Error("bad v6");
    skipped = 8 - (hi + lo);
    if (skipped < 1) throw new Error("bad v6");
  } else {
    if (parts.length !== 8 || !parts[0] || !parts[parts.length - 1]) throw new Error("bad v6");
    hi = parts.length;
    lo = 0;
    skipped = 0;
  }
  const hextet = (h: string) => {
    if (!/^[0-9a-fA-F]{1,4}$/.test(h)) throw new Error("bad hextet");
    return BigInt(parseInt(h, 16));
  };
  let n = 0n;
  for (let i = 0; i < hi; i++) n = (n << 16n) | hextet(parts[i]);
  n <<= BigInt(16 * skipped);
  for (let i = parts.length - lo; i < parts.length; i++) n = (n << 16n) | hextet(parts[i]);
  return n;
}

function v6Str(n: bigint): string {
  const hs = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(16 * (7 - i))) & 0xffffn).toString(16));
  let best = -1, bestLen = 0, cur = -1, curLen = 0;
  hs.forEach((h, i) => {
    if (h === "0") {
      if (cur < 0) cur = i;
      curLen = i - cur + 1;
      if (curLen > bestLen) {
        best = cur;
        bestLen = curLen;
      }
    } else {
      cur = -1;
      curLen = 0;
    }
  });
  if (bestLen > 1) {
    const out = [...hs.slice(0, best), "", ...hs.slice(best + bestLen)];
    if (best === 0) out.unshift("");
    if (best + bestLen === 8) out.push("");
    return out.join(":");
  }
  return hs.join(":");
}

/** str(ipaddress.ip_network(value, strict=False)); throws on anything that isn't an address or network. */
export function ipNetwork(value: string): string {
  const parts = value.split("/");
  if (parts.length > 2 || !parts[0]) throw new Error("bad network");
  const [addr, pfx] = parts;
  try {
    const a = parseV4(addr);
    const p = pfx === undefined ? 32 : v4Prefix(pfx);
    const size = 2 ** (32 - p);
    return `${v4Str(Math.floor(a / size) * size)}/${p}`;
  } catch { /* not IPv4: try IPv6 */ }
  const pc = addr.indexOf("%");
  let base = addr, scopeId = "";
  if (pc >= 0) {
    base = addr.slice(0, pc);
    scopeId = addr.slice(pc + 1);
    if (!scopeId || scopeId.includes("%")) throw new Error("bad scope id");
  }
  const a = parseV6(base);
  if (pfx !== undefined && !/^[0-9]+$/.test(pfx)) throw new Error("bad prefix");
  const p = pfx === undefined ? 128 : parseInt(pfx, 10);
  if (p > 128) throw new Error("bad prefix");
  const mask = p === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - p)) - 1n);
  return `${v6Str(a & mask)}${scopeId ? "%" + scopeId : ""}/${p}`;
}

// ---------- Python difflib.get_close_matches (SequenceMatcher, isjunk=None, autojunk=True) ----------
function matchingTotal(a: string[], b: string[]): number {
  const b2j = new Map<string, number[]>();
  b.forEach((x, j) => {
    if (!b2j.has(x)) b2j.set(x, []);
    b2j.get(x)!.push(j);
  });
  if (b.length >= 200) {
    const ntest = Math.floor(b.length / 100) + 1;
    for (const [k, v] of [...b2j]) if (v.length > ntest) b2j.delete(k);
  }
  const longest = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let besti = alo, bestj = blo, bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>();
      for (const j of b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = newj2len;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  };
  let total = 0;
  const queue: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      total += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return total;
}

/** SequenceMatcher(None, a, b).ratio() */
export function ratio(a: string, b: string): number {
  const A = [...a], B = [...b];
  const len = A.length + B.length;
  return len ? (2.0 * matchingTotal(A, B)) / len : 1.0;
}

export function getCloseMatches(word: string, possibilities: string[], n = 3, cutoff = 0.6): string[] {
  const hits: Array<[number, string]> = [];
  for (const x of possibilities) {
    const r = ratio(x, word);
    if (r >= cutoff) hits.push([r, x]);
  }
  hits.sort((p, q) => q[0] - p[0] || -codePointCompare(p[1], q[1]));
  return hits.slice(0, n).map(([, x]) => x);
}
