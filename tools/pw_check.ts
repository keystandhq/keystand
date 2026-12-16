// A recipe's check through fetch: does the key work? 200-299 valid; 401/403 invalid; anything else unknown. The URL must be on the
// recipe's own domains (https). The key goes only in the header the recipe names and is never printed.
import { urlOn } from "../src/core/pyurl.ts";

export type CheckVerdict = "valid" | "invalid" | "unknown" | "none";

export async function checkKey(
  recipe: {
    domains: string[];
    check?: { url: string; header?: string; value?: string; method?: string; body?: string; bodyType?: string };
  },
  key: string,
  fetchFn: typeof fetch = fetch,
): Promise<CheckVerdict> {
  const c = recipe.check;
  if (!c) return "none";
  if (!urlOn(c.url, recipe.domains)) return "unknown";
  const headers: Record<string, string> = {};
  if (c.header) headers[c.header] = (c.value ?? "{key}").replaceAll("{key}", key);
  // as the helper's check: a body with no type goes out as text/plain, which a JSON API refuses (and a good key reads unknown)
  if (c.body) {
    headers["Content-Type"] = c.bodyType === "form" ? "application/x-www-form-urlencoded" : "application/json";
  }
  try {
    const r = await fetchFn(c.url, {
      method: c.method ?? "GET",
      headers,
      ...(c.body ? { body: c.body.replaceAll("{key}", key) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    await r.body?.cancel();
    return r.ok ? "valid" : r.status === 401 || r.status === 403 ? "invalid" : "unknown";
  } catch {
    return "unknown";
  }
}
