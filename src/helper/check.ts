// `check`: is a key still valid? The recipe's free check endpoint (check_key in keystand-py), called by
// the helper when its host is baked into the binary (CHECK_HOSTS, src/permissions.ts), else by the extension
// (a `check` job: it has host access to the recipe's own domains). Never to a host outside the recipe's domains as
// the domain ceiling caps them (src/core/ceiling.ts: the baked registry's domains for the site; a site the registry
// doesn't list gets no check at all); no redirects; the key goes only into the request. Env refs: only CHECK_ENV_ALLOW.
import { urlOn, urlsplit } from "../core/pyurl.ts";
import { CHECK_ENV_ALLOW, checkUrlAllowed, ENV_REF } from "../core/ceiling.ts";
import { CHECK_HOSTS, STORE_AUTH_ENV } from "../permissions.ts";
import { checkHeadersProblems, type Obj } from "../core/recipe/lint_v1.ts";

export function recipeDomains(r: Obj): string[] {
  if (Array.isArray(r?.domains) && r.domains.length) return r.domains;
  return [];
}

export type Verdict = boolean | null;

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
): [string, null] | [null, string] {
  const matches = [...template.matchAll(B64_TPL)];
  if (template.includes("{b64(") && !matches.length) return [null, "check.value: {b64( template never closes"];
  let out = "";
  let pos = 0;
  for (const m of matches) {
    out += template.slice(pos, m.index!);
    const [resolved, why] = expandEnvVars(m[1].replaceAll("{key}", key), env, "check.value");
    if (resolved === null) return [null, why!];
    out += b64Utf8(resolved);
    pos = m.index! + m[0].length;
  }
  out += template.slice(pos);
  return [out.replaceAll("{key}", key), null];
}

/** A check the extension runs (check host not baked into the helper): templates that need env vars or
 * base64 are resolved HERE, because the extension has no process env and only substitutes {key}.
 * A recipe with no template in sight goes as is ({key} stays the extension's job).
 * Returns [recipe for the dispatch, null], or [null, why]. */
export function preExpandForExtension(
  recipe: Obj,
  key: string,
  env: EnvGet = denoEnvGet,
): [Obj, null] | [null, string] {
  const chk = recipe?.check;
  if (!chk) return [recipe, null];
  const rawUrl = String(chk.url ?? "");
  const raw = String(chk.value ?? "Bearer {key}");
  if (!rawUrl.includes("$") && !raw.includes("$") && !raw.includes("{b64(")) return [recipe, null];
  const [url, urlWhy] = expandEnvVars(rawUrl, env, "check.url");
  if (url === null) return [null, urlWhy!];
  const [value, why] = raw.includes("{b64(") ? expandCheckValue(raw, key, env) : expandEnvVars(raw, env, "check.value");
  if (value === null) return [null, why!];
  return [{ ...recipe, check: { ...chk, url, value } }, null];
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
export function checkJobRecipe(recipe: Obj, key: string, env: EnvGet = denoEnvGet): [Obj, null] | [null, string] {
  const [pre, why] = preExpandForExtension(recipe, key, env);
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
): Promise<Verdict> {
  const chk = recipe?.check;
  if (!chk) return null;
  const rawUrl = String(chk.url ?? "");
  const [url] = expandEnvVars(rawUrl, denoEnvGet, "check.url");
  const ok = url !== null &&
    (checkUrlAllowed(recipe, rawUrl, url) || (madeUpKey && urlOn(url, recipeDomains(recipe!))));
  if (!ok) {
    return null; // never send a key off the recipe's domains as the ceiling caps them (checked post-expansion)
  }
  const method = chk.method ?? "GET";
  if (method !== "GET" && method !== "POST") return null;
  const raw = String(chk.value ?? "Bearer {key}");
  const [value] = raw.includes("{b64(") ? expandCheckValue(raw, key) : [raw.replace("{key}", key)];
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
