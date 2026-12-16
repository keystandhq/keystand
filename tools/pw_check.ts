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
    if (r.ok && /\/graphql\b/i.test(c.url)) return graphqlVerdict(await r.text().catch(() => ""));
    await r.body?.cancel();
    return r.ok ? "valid" : r.status === 401 || r.status === 403 ? "invalid" : "unknown";
  } catch {
    return "unknown";
  }
}

/** A GraphQL API answers 200 to a bad key and says so in `errors` (Railway: "Not Authorized"), so the status proves nothing. */
function graphqlVerdict(body: string): CheckVerdict {
  try {
    const j = JSON.parse(body) as { errors?: Array<{ message?: unknown }> };
    const errors = Array.isArray(j.errors) ? j.errors : [];
    if (!errors.length) return "valid";
    return errors.some((e) =>
        /not authori[sz]ed|unauthori[sz]ed|unauthenticated|authentication/i.test(String(e?.message ?? ""))
      )
      ? "invalid"
      : "unknown";
  } catch {
    return "unknown";
  }
}
