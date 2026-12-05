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

/** true / false (401/403) / null (no check, unsafe, or no clear answer). */
export async function checkKey(recipe: Obj | null, key: string, fetchFn: typeof fetch = fetch): Promise<Verdict> {
  const chk = recipe?.check;
  if (!chk || !urlOn(chk.url, recipeDomains(recipe!))) return null;
  const method = chk.method ?? "GET";
  if (method !== "GET" && method !== "POST") return null;
  const headers: Record<string, string> = {
    [chk.header ?? "Authorization"]: String(chk.value ?? "Bearer {key}").replace("{key}", key),
  };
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
