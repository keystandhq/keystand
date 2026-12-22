// A recipe's check through fetch: does the key work? 200-299 valid; 401/403 invalid; anything else unknown. The URL must be on the
// recipe's own domains (https). The key goes only in the header the recipe names and is never printed.
import { urlOn } from "../src/core/pyurl.ts";

export type CheckVerdict = "valid" | "invalid" | "unknown" | "none";

export async function checkKey(
  recipe: {
    domains: string[];
    check?: {
      url: string;
      header?: string;
      value?: string;
      method?: string;
      body?: string;
      bodyType?: string;
      headers?: Record<string, string>;
    };
  },
  key: string,
  fetchFn: typeof fetch = fetch,
): Promise<CheckVerdict> {
  const c = recipe.check;
  if (!c) return "none";
  if (!urlOn(c.url, recipe.domains)) return "unknown";
  // a two-part key's check ({part:id}) is the helper's: it holds both parts. Nothing is sent from here.
  if (JSON.stringify(c).includes("{part:")) return "unknown";
  // check.headers: the recipe's fixed extra headers (Anthropic refuses a request without anthropic-version), never the key
  const headers: Record<string, string> = {};
  for (const [n, v] of Object.entries(c.headers ?? {})) if (!v.includes("{")) headers[n] = v;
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
      signal: AbortSignal.timeout(CHECK_ANSWER_MS),
    });
    if (r.ok && /\/graphql\b/i.test(c.url)) return graphqlVerdict(await r.text().catch(() => ""));
    if (r.status === 402 || r.status === 403) {
      if (saysNoCredits(await r.text().catch(() => ""))) return "valid";
      return r.status === 403 ? "invalid" : "unknown";
    }
    await r.body?.cancel();
    return r.ok ? "valid" : r.status === 401 || r.status === 403 ? "invalid" : "unknown";
  } catch {
    return "unknown";
  }
}

/** An API's own JSON answer that the account has no credits (Friendli's new accounts: 403 "Your team doesn't have enough
 * credits"): it knew the key and refused the spend. A page, or any other 403, is not this. */
function saysNoCredits(body: string): boolean {
  try {
    const j = JSON.parse(body);
    return !!j && typeof j === "object" &&
      !/invalid|unauthori[sz]ed|incorrect|unknown[\s_-]*(api[\s_-]*)?key|not[\s_-]*found/i.test(body) &&
      /\b(not have enough|doesn't have enough|don't have enough|insufficient) (credits?|balance|funds)\b/i.test(body);
  } catch {
    return false;
  }
}

/** The longest one check request is given (checkKey's own timeout). */
export const CHECK_ANSWER_MS = 15_000;

/** The check right after a mint. Some sites' new keys answer 401 for the first seconds (New Relic) or minutes (Deepgram),
 * so only `invalid` is asked again, after each wait; any other answer stands at once. */
export async function checkNewKey(
  recipe: Parameters<typeof checkKey>[0],
  key: string,
  fetchFn: typeof fetch = fetch,
  waits: readonly number[] = [5_000, 15_000, 30_000, 60_000, 90_000],
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  /** stop asking again once the next wait (and its answer) would end after this time (ms since the epoch): the key is
   * in hand and must reach the store before the run's own time is up; `keystand check` can ask later */
  until?: number,
  now: () => number = Date.now,
): Promise<CheckVerdict> {
  let v = await checkKey(recipe, key, fetchFn);
  for (const ms of waits) {
    if (v !== "invalid") break;
    if (until !== undefined && now() + ms + CHECK_ANSWER_MS > until) break;
    await sleep(ms);
    v = await checkKey(recipe, key, fetchFn);
  }
  return v;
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

/** The raw status the recipe's check answers with this key, or null (no check, off-domain, no answer). What an expiry is
 * proved by: a verdict folds 403 into "invalid", and a 403 is not a dead key. */
export async function checkStatus(
  recipe: Parameters<typeof checkKey>[0],
  key: string,
  fetchFn: typeof fetch = fetch,
): Promise<number | null> {
  let status: number | null = null;
  await checkKey(
    recipe,
    key,
    (async (u: string | URL | Request, i?: RequestInit) => {
      const r = await fetchFn(u, i);
      status = r.status;
      return r;
    }) as typeof fetch,
  );
  return status;
}
