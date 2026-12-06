// `check`: is a key still valid? The recipe's free check endpoint (check_key in the keyrack script), called by
// the helper when its host is baked into the binary (CHECK_HOSTS, src/permissions.ts), else by the extension
// (a `check` job: it has host access to the recipe's own domains). Never to a host outside the recipe's domains;
// no redirects; the key goes only into the request.
import { urlOn } from "../core/pyurl.ts";
import { CHECK_HOSTS } from "../permissions.ts";
import type { Obj } from "../core/recipe/lint_v1.ts";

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
// ${any_name} is always an env ref; a bare $REF only when UPPER_CASE (a literal "$select" in a URL must
// stay a literal; check.url expands the same refs as check.value).
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Z_][A-Z0-9_]*)/g;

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
  const out = text.replace(ENV_REF, (_whole, braced: string, bare: string) => {
    const name = braced || bare;
    const v = env(name);
    if (!v) {
      missing.add(name);
      return "";
    }
    return v;
  });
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
export function expandCheckValue(template: string, key: string, env: EnvGet = denoEnvGet): [string, null] | [null, string] {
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
export function preExpandForExtension(recipe: Obj, key: string, env: EnvGet = denoEnvGet): [Obj, null] | [null, string] {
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

/** true / false (401/403) / null (no check, unsafe, or no clear answer). */
export async function checkKey(recipe: Obj | null, key: string, fetchFn: typeof fetch = fetch): Promise<Verdict> {
  const chk = recipe?.check;
  if (!chk) return null;
  const [url] = expandEnvVars(String(chk.url ?? ""), denoEnvGet, "check.url");
  if (url === null || !urlOn(url, recipeDomains(recipe!))) {
    return null; // never send a key to a host outside the recipe's own domains (checked post-expansion)
  }
  const method = chk.method ?? "GET";
  if (method !== "GET" && method !== "POST") return null;
  const raw = String(chk.value ?? "Bearer {key}");
  const [value] = raw.includes("{b64(") ? expandCheckValue(raw, key) : [raw.replace("{key}", key)];
  if (value === null) return null; // a template needed an env var that isn't set (or is malformed): no request, no verdict
  const headers: Record<string, string> = { [chk.header ?? "Authorization"]: value };
  let body: string | undefined;
  if (method === "POST" && chk.body !== undefined && chk.body !== null) {
    body = String(chk.body).replace("{key}", key);
    headers["Content-Type"] = "application/json";
  }
  try {
    const r = await fetchFn(chk.url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(15000) });
    await r.body?.cancel();
    if (r.status >= 200 && r.status < 300) return true;
    return r.status === 401 || r.status === 403 ? false : null;
  } catch {
    return null;
  }
}
