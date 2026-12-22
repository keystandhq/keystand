// `check`: is a key still valid? The recipe's free check endpoint (check_key in keystand-py), called by
// the helper when its host is baked into the binary (CHECK_HOSTS, src/permissions.ts), else by the extension
// (a `check` job: it has host access to the recipe's own domains). Never to a host outside the recipe's domains as
// the domain ceiling caps them (src/core/ceiling.ts: the baked registry's domains for the site; a site the registry
// doesn't list gets no check at all); no redirects; the key goes only into the request. Env refs: only CHECK_ENV_ALLOW.
import { urlOn, urlsplit } from "../core/pyurl.ts";
import { CHECK_ENV_ALLOW, checkUrlAllowed, ENV_REF } from "../core/ceiling.ts";
import { CHECK_HOSTS, STORE_AUTH_ENV } from "../permissions.ts";
import { checkHeadersProblems, type Obj } from "../core/recipe/lint_v1.ts";
import { checkUsesPart, PART_REF, PART_VALUE_RE } from "../core/recipe/parts.ts";

export function recipeDomains(r: Obj): string[] {
  if (Array.isArray(r?.domains) && r.domains.length) return r.domains;
  return [];
}

export type Verdict = boolean | null;

/** Non-secret, per-key facts a check template may use: `checkVars` captured at the mint (check.vars: `{var:appId}`)
 * and the Chrome profile's email the get ran under (`{profileEmail}`). Never printed or logged. */
export interface CheckCtx {
  vars?: Record<string, string> | null;
  profileEmail?: string | null;
  /** a two-part key's id part (`{part:id}` in check.value), read from a store for this one call: in memory only,
   * never in the ledger, a log, an error or a job for the extension */
  parts?: { id?: string | null } | null;
}

/** A captured value is a short run of letters, digits, dash and underscore: it can't move a host, a path or a query. */
export const CHECK_VAR_VALUE_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const CHECK_VAR_NAME_RE = /^[A-Za-z][A-Za-z0-9]{0,30}$/;
const VAR_REF = /\{var:([A-Za-z][A-Za-z0-9]{0,30})\}/g;

/** The check context of a ledger row: its captured `checkVars`, and the profile email recorded for it (else the
 * extension's profile / account when that is an email). Values are checked again where they are used. */
export function checkCtxOf(e: Obj | null | undefined): CheckCtx {
  if (!e) return {};
  const em = [e.checkEmail, e.profile, e.account].find((x) => typeof x === "string" && x.includes("@"));
  return { vars: e.checkVars && typeof e.checkVars === "object" ? e.checkVars : null, profileEmail: em ?? null };
}

/** Only the vars the recipe declares (check.vars), each a short safe value; null when none. */
export function cleanCheckVars(got: unknown, recipe: Obj | null | undefined): Record<string, string> | null {
  const decl = recipe?.check?.vars;
  if (!got || typeof got !== "object" || !decl || typeof decl !== "object") return null;
  const out: Record<string, string> = {};
  for (const n of Object.keys(decl)) {
    const v = (got as Obj)[n];
    if (CHECK_VAR_NAME_RE.test(n) && typeof v === "string" && CHECK_VAR_VALUE_RE.test(v)) out[n] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** Does the recipe's check template use the profile's email? */
export function checkNeedsEmail(recipe: Obj | null | undefined): boolean {
  const c = recipe?.check;
  return !!c && String(c.value ?? "").includes("{profileEmail}");
}

/** `{var:name}` and `{profileEmail}` in a template -> values, or [null, why] (names only in the why, never values). */
function fillCtx(
  text: string,
  ctx: CheckCtx | undefined,
  what: string,
  encode = false,
): [string, null] | [null, string] {
  let why: string | null = null;
  const enc = (v: string) => (encode ? encodeURIComponent(v) : v);
  let out = text.replace(VAR_REF, (_w, name: string) => {
    const v = ctx?.vars?.[name];
    if (typeof v !== "string" || !CHECK_VAR_VALUE_RE.test(v)) {
      why ??= `${what} needs the per-key value ${name} (none was captured at the mint)`;
      return "";
    }
    return enc(v);
  });
  if (why) return [null, why];
  // a two-part key's id (docs/two-part-keys.md): only in check.value, only a plain value (PART_VALUE_RE)
  if (out.includes("{part:")) {
    if (what !== "check.value") return [null, `${what}: {part:id} may sit only in check.value`];
    out = out.replace(PART_REF, (_w, name: string) => {
      const v = name === "id" ? ctx?.parts?.id : null;
      if (typeof v !== "string" || !PART_VALUE_RE.test(v)) {
        why ??= `${what} needs the key's ${name} part (no stored copy of it could be read)`;
        return "";
      }
      return v;
    });
    if (why) return [null, why];
    if (out.includes("{part:")) return [null, `${what}: a {part:...} that is not {part:id}`];
  }
  if (out.includes("{profileEmail}")) {
    const em = ctx?.profileEmail;
    if (typeof em !== "string" || !/^[^\s@{}]{1,64}@[^\s@{}]{1,255}$/.test(em)) {
      return [null, `${what} needs the profile email (this key's Chrome profile is not known)`];
    }
    out = out.replaceAll("{profileEmail}", enc(em));
  }
  return [out, null];
}

/** The scheme and authority of a URL template (`https://host:port`), to the first `/`, `?` or `#`. */
export function urlAuthority(raw: string): string {
  const m = raw.match(/^[a-z]+:\/\/[^/?#]*/i);
  return m ? m[0] : raw;
}

/** check.url -> the URL to call. `{key}` only after the host, in the path or query (percent-encoded; MapTiler's
 * `?key={key}`, Algolia's `/1/keys/{key}`); `{var:x}` and env refs anywhere. Never `{key}` in the scheme or host. */
export function expandCheckUrl(
  raw: string,
  key: string,
  ctx: CheckCtx | undefined,
  env: EnvGet = denoEnvGet,
): [string, null] | [null, string] {
  const auth = urlAuthority(raw);
  if (auth.includes("{key}")) return [null, "check.url: {key} may not sit in the host"];
  const [a1, w1] = expandEnvVars(auth, env, "check.url");
  if (a1 === null) return [null, w1!];
  const [a2, w2] = fillCtx(a1, ctx, "check.url");
  if (a2 === null) return [null, w2!];
  const rest = raw.slice(auth.length);
  const q = rest.indexOf("?");
  const [p1, w3] = expandEnvVars(q < 0 ? rest : rest.slice(0, q), env, "check.url");
  if (p1 === null) return [null, w3!];
  const [p2, w4] = fillCtx(p1, ctx, "check.url");
  if (p2 === null) return [null, w4!];
  const [q1, w5] = expandEnvVars(q < 0 ? "" : rest.slice(q), env, "check.url");
  if (q1 === null) return [null, w5!];
  const [q2, w6] = fillCtx(q1, ctx, "check.url", true);
  if (q2 === null) return [null, w6!];
  return [a2 + (p2 + q2).replaceAll("{key}", encodeURIComponent(key)), null];
}

/** check.headers with `{var:x}` filled (nothing else is a template there). */
export function expandCheckHeaders(chk: Obj, ctx: CheckCtx | undefined): [Obj, null] | [null, string] {
  const h = chk?.headers;
  if (!h || typeof h !== "object") return [chk, null];
  const out: Record<string, unknown> = {};
  for (const [n, v] of Object.entries(h)) {
    if (typeof v !== "string" || !v.includes("{var:")) {
      out[n] = v;
      continue;
    }
    const [x, why] = fillCtx(v, ctx, `check.headers.${n}`);
    if (x === null) return [null, why!];
    out[n] = x;
  }
  return [{ ...chk, headers: out }, null];
}

export function checkHostBaked(url: string, hosts: readonly string[] = CHECK_HOSTS): boolean {
  try {
    return hosts.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

const B64_TPL = /\{b64\((.*?)\)\}/g;
// ENV_REF (src/core/ceiling.ts): ${any_name} is always an env ref; a bare $REF only when UPPER_CASE (a literal
// "$select" in a URL must stay a literal; check.url expands the same refs as check.value).

/** May a check template read this env var? Only the harmless names on CHECK_ENV_ALLOW, and never a store's auth
 * variable (the helper's process may hold those: PHASE4_HELPER's --allow-env). */
export const checkEnvAllowed = (name: string): boolean => CHECK_ENV_ALLOW.has(name) && !STORE_AUTH_ENV.includes(name);

export type EnvGet = (name: string) => string | undefined;

const denoEnvGet: EnvGet = (name) => {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined; // no permission to read env: treated as unset
  }
};

const b64Utf8 = (s: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/** $VAR / ${VAR} env refs in a check field (url or value) -> [text, null], or [null, why]. The why
 * carries at most env var NAMES (deduped); values never reach it, a log or an error message.
 * Bare $REF is UPPER_CASE only; ${any_name} always a ref. */
export function expandEnvVars(text: string, env: EnvGet, what: string): [string, null] | [null, string] {
  const missing = new Set<string>();
  const refused = new Set<string>();
  const out = text.replace(ENV_REF, (_whole, braced: string, bare: string) => {
    const name = braced || bare;
    if (!checkEnvAllowed(name)) { // never read: not even to see whether it is set
      refused.add(name);
      return "";
    }
    const v = env(name);
    if (!v) {
      missing.add(name);
      return "";
    }
    return v;
  });
  if (refused.size) {
    const names = [...refused].map((n) => `$${n}`).join(", ");
    return [null, `${what} names the env var(s) ${names}, which a check may not read`];
  }
  if (missing.size) {
    const names = [...missing].map((n) => `$${n}`).join(", ");
    return [null, `${what} needs the env var(s) ${names} (unset or empty)`];
  }
  return [out, null];
}

/** check.value with {key} and {b64(...)} applied -> [value, null], or [null, why]. The why carries at most
 * env var NAMES; values (and the key) never reach it, a log or an error message.
 * Inside {b64(...)}: {key} is the key, $VAR / ${VAR} an env var, everything else literal; the whole inside
 * becomes one standard base64 string (HTTP Basic: "Basic {b64($EMAIL:{key})}"). The b64 blocks resolve
 * first, so the key text is never re-scanned; a {b64( that never closes refuses the check (nothing sent). */
export function expandCheckValue(
  template: string,
  key: string,
  env: EnvGet = denoEnvGet,
  ctx?: CheckCtx,
): [string, null] | [null, string] {
  const matches = [...template.matchAll(B64_TPL)];
  if (template.includes("{b64(") && !matches.length) return [null, "check.value: {b64( template never closes"];
  let out = "";
  let pos = 0;
  for (const m of matches) {
    const [lit, w0] = fillCtx(template.slice(pos, m.index!), ctx, "check.value");
    if (lit === null) return [null, w0!];
    out += lit;
    const [inner, w1] = fillCtx(m[1], ctx, "check.value");
    if (inner === null) return [null, w1!];
    const [resolved, why] = expandEnvVars(inner.replaceAll("{key}", key), env, "check.value");
    if (resolved === null) return [null, why!];
    out += b64Utf8(resolved);
    pos = m.index! + m[0].length;
  }
  const [rest, w2] = fillCtx(template.slice(pos), ctx, "check.value");
  if (rest === null) return [null, w2!];
  return [(out + rest).replaceAll("{key}", key), null];
}

/** A check the extension runs (check host not baked into the helper): templates that need env vars or
 * base64 are resolved HERE, because the extension has no process env and only substitutes {key}.
 * A recipe with no template in sight goes as is ({key} stays the extension's job).
 * Returns [recipe for the dispatch, null], or [null, why]. */
export function preExpandForExtension(
  recipe: Obj,
  key: string,
  env: EnvGet = denoEnvGet,
  ctx?: CheckCtx,
): [Obj, null] | [null, string] {
  const chk = recipe?.check;
  if (!chk) return [recipe, null];
  // a two-part key's parts never leave the helper: no check job carries them
  if (checkUsesPart(chk)) {
    return [null, "a two-part key is checked by the helper only (its check host is not one the helper may call)"];
  }
  const rawUrl = String(chk.url ?? "");
  const raw = String(chk.value ?? "Bearer {key}");
  const hv = JSON.stringify(chk.headers ?? "");
  const tpl = (t: string) => t.includes("$") || t.includes("{var:") || t.includes("{profileEmail}");
  if (!tpl(rawUrl) && !tpl(raw) && !tpl(hv) && !raw.includes("{b64(") && !rawUrl.includes("{key}")) {
    return [recipe, null];
  }
  const [url, urlWhy] = expandCheckUrl(rawUrl, key, ctx, env);
  if (url === null) return [null, urlWhy!];
  const [envd, envWhy] = raw.includes("{b64(") ? [raw, null] : expandEnvVars(raw, env, "check.value");
  if (envd === null) return [null, envWhy!];
  const [value, why] = raw.includes("{b64(") || envd.includes("{var:") || envd.includes("{profileEmail}")
    ? expandCheckValue(envd, key, env, ctx)
    : [envd, null];
  if (value === null) return [null, why!];
  const [withH, hWhy] = expandCheckHeaders({ ...chk, url, value }, ctx);
  if (!withH) return [null, hWhy!];
  return [{ ...recipe, check: withH }, null];
}

/** Is the (already expanded) check.url on the recipe's own domains, as the domain ceiling caps them? The helper asks
 * this before a key goes into a `check` job for the extension, as checkKey does before its own request: an env ref in
 * the URL may have moved the host, and a dev-tier recipe isn't linted. `rawUrl`: check.url before expansion (a tenant
 * template such as https://$ATLASSIAN_SITE.atlassian.net/ names the person's own tenant host). */
export function checkUrlOnDomains(recipe: Obj | null | undefined, rawUrl?: string): boolean {
  if (!recipe?.check) return false;
  const url = String(recipe.check.url ?? "");
  return checkUrlAllowed(recipe, rawUrl ?? url, url);
}

/** The recipe a `check` job carries to the extension, or [null, why]: templates expanded here (preExpandForExtension),
 * the URL checked against the ceiling, and `domains` narrowed to the one host the check calls, so the extension's own
 * domain test (checkInExtension) can't be wider than the helper's. */
export function checkJobRecipe(
  recipe: Obj,
  key: string,
  env: EnvGet = denoEnvGet,
  ctx?: CheckCtx,
): [Obj, null] | [null, string] {
  const [pre, why] = preExpandForExtension(recipe, key, env, ctx);
  if (!pre) return [null, why!];
  if (!checkUrlOnDomains(pre, String(recipe?.check?.url ?? ""))) {
    return [null, "the recipe's check.url is not on the recipe's own domains"];
  }
  const host = urlsplit(String(pre.check.url)).hostname ?? "";
  return [{ ...pre, domains: [host] }, null];
}

/** check.headers as sent: only when they pass the lint rule (literal, allowlisted names); else none at all. */
export function checkExtraHeaders(chk: Obj | null | undefined): Record<string, string> {
  const h = chk?.headers;
  if (!h || checkHeadersProblems(h, typeof chk?.header === "string" ? chk.header : "Authorization").length) return {};
  return { ...(h as Record<string, string>) };
}

/** A made-up key of the recipe's shape (its prefix, then random letters and digits): never a real key. */
export function bogusKey(prefix: string | null | undefined, length = 40): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const b = crypto.getRandomValues(new Uint8Array(Math.max(24, length)));
  let s = [...b].map((x) => A[x % 62]).join("");
  s = s.slice(0, -2) + "x7"; // a letter and a digit, as every key pattern wants
  return String(prefix ?? "") + s;
}

/**
 * Is the recipe's check a real check? Before a recipe with a `check` is saved, the endpoint is called with a made-up
 * key of the right shape: it must answer 401/403 ("rejects"). A 2xx means it answers anyone (Novita's model list),
 * so it would call every dead key valid ("public": refused). Anything else is "unclear" (network, 404, 5xx).
 */
export async function probeCheck(
  recipe: Obj,
  prefix: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<"rejects" | "public" | "unclear"> {
  // a made-up key, never a stored one: a site the registry doesn't list may be probed on its recipe's own domains
  const v = await checkKey(recipe, bogusKey(prefix), fetchFn, true).catch(() => null);
  return v === true ? "public" : v === false ? "rejects" : "unclear";
}

/** true / false (401/403) / null (no check, unsafe, or no clear answer). `madeUpKey` (probeCheck only): the key is a
 * bogusKey, so an unlisted site's own declared domains are enough. */
export async function checkKey(
  recipe: Obj | null,
  key: string,
  fetchFn: typeof fetch = fetch,
  madeUpKey = false,
  ctx?: CheckCtx,
): Promise<Verdict> {
  let chk = recipe?.check;
  if (!chk) return null;
  // {part:id} only in check.value: anywhere else nothing is sent
  if (checkUsesPart({ ...chk, value: "" })) return null;
  const rawUrl = String(chk.url ?? "");
  const [url] = expandCheckUrl(rawUrl, key, ctx, denoEnvGet);
  const [chkH] = expandCheckHeaders(chk, ctx);
  if (!chkH) return null; // a per-key header value that was never captured: no request, no verdict
  chk = chkH;
  const ok = url !== null &&
    (checkUrlAllowed(recipe, rawUrl, url) || (madeUpKey && urlOn(url, recipeDomains(recipe!))));
  if (!ok) {
    return null; // never send a key off the recipe's domains as the ceiling caps them (checked post-expansion)
  }
  const method = chk.method ?? "GET";
  if (method !== "GET" && method !== "POST") return null;
  const raw = String(chk.value ?? "Bearer {key}");
  const [value] = expandCheckValue(raw, key, denoEnvGet, ctx);
  if (value === null) return null; // a template needed an env var that isn't set (or is malformed): no request, no verdict
  const headers: Record<string, string> = { ...checkExtraHeaders(chk), [chk.header ?? "Authorization"]: value };
  let body: string | undefined;
  if (method === "POST" && chk.body !== undefined && chk.body !== null) {
    body = String(chk.body).replace("{key}", key);
    // bodyType "form" is for token-exchange endpoints that require application/x-www-form-urlencoded
    // (Polar's agent-auth jwt-bearer grant); the default stays JSON.
    headers["Content-Type"] = chk.bodyType === "form" ? "application/x-www-form-urlencoded" : "application/json";
  }
  // A plain client User-Agent: Cloudflare-fronted APIs (Groq, Clerk) refuse unknown clients. Nothing identifying.
  setDefault(headers, "User-Agent", CHECK_UA);
  setDefault(headers, "Accept", "application/json");
  try {
    const r = await fetchFn(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(15000) });
    if (r.status >= 200 && r.status < 300) {
      // check.rejectedIf: an API that refuses a dead key with 200 and an error in the body (Railway's GraphQL answers
      // 200 {"errors":[{"message":"Not Authorized"}]}). Its text in the first 8 KB means rejected; the body is read in
      // memory only, never kept or logged.
      if (typeof chk.rejectedIf === "string" && chk.rejectedIf) {
        const text = await headText(r, 8192);
        return text === null ? null : !text.toLowerCase().includes(chk.rejectedIf.toLowerCase());
      }
      await r.body?.cancel();
      return true;
    }
    if (r.status === 403 && await challenge403(r)) return null; // a bot wall, not the API saying no: unknown
    await r.body?.cancel().catch(() => {});
    return r.status === 401 || r.status === 403 ? false : null;
  } catch {
    return null;
  }
}

export const CHECK_UA = "keystand/0.2"; // generic client name and version only (Python CHECK_UA)

/** headers.setdefault, case-sensitive like the Python dict. */
function setDefault(h: Record<string, string>, k: string, v: string) {
  if (!(k in h)) h[k] = v;
}

/** The first `max` bytes of a response body as text (the rest is cancelled); null when it can't be read. */
async function headText(r: Response, max: number): Promise<string | null> {
  try {
    const buf = new Uint8Array(max);
    let n = 0;
    const rd = r.body?.getReader();
    if (rd) {
      while (n < buf.length) {
        const { done, value } = await rd.read();
        if (done || !value) break;
        const take = Math.min(value.length, buf.length - n);
        buf.set(value.subarray(0, take), n);
        n += take;
      }
      await rd.cancel().catch(() => {});
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, n));
  } catch {
    return null;
  }
}

/** challenge_403 in keystand-py: is this 403 a CDN/bot challenge page (HTML, Cloudflare) rather than the API
 * refusing the key? Reads at most 4 KB of the body. */
export async function challenge403(r: Response): Promise<boolean> {
  let ctype = "", cf = false, text = "";
  try {
    ctype = (r.headers.get("Content-Type") ?? "").toLowerCase();
    cf = !!r.headers.get("cf-mitigated") || (r.headers.get("Server") ?? "").toLowerCase().includes("cloudflare");
    const buf = new Uint8Array(4096);
    let n = 0;
    const rd = r.body?.getReader();
    if (rd) {
      while (n < buf.length) {
        const { done, value } = await rd.read();
        if (done || !value) break;
        const take = Math.min(value.length, buf.length - n);
        buf.set(value.subarray(0, take), n);
        n += take;
      }
      await rd.cancel().catch(() => {});
    }
    text = new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, n)).toLowerCase();
  } catch {
    return false;
  }
  const html = ctype.includes("text/html") || /^\s*(?:<!doctype html|<html)/.test(text);
  const wall = [
    "cloudflare",
    "cf-chl",
    "challenge-platform",
    "attention required",
    "just a moment",
    "access denied",
    "enable javascript and cookies",
  ].some((w) => text.includes(w));
  return (html && (cf || wall)) || (cf && !ctype.startsWith("application/json"));
}
