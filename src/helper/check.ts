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
  // A plain client User-Agent: Cloudflare-fronted APIs (Groq, Clerk) refuse unknown clients. Nothing identifying.
  setDefault(headers, "User-Agent", CHECK_UA);
  setDefault(headers, "Accept", "application/json");
  try {
    const r = await fetchFn(chk.url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(15000) });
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

export const CHECK_UA = "keyrack/0.2"; // generic client name and version only (Python CHECK_UA)

/** headers.setdefault, case-sensitive like the Python dict. */
function setDefault(h: Record<string, string>, k: string, v: string) {
  if (!(k in h)) h[k] = v;
}

/** challenge_403 in the keyrack script: is this 403 a CDN/bot challenge page (HTML, Cloudflare) rather than the API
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
