/** API-only recipes (`kind: "api"`): the mint runs here in the helper - no browser, no extension job.
 * The steps are declarative data from the recipe: a POST/GET sequence whose last step captures a field from
 * the JSON response; that value is the key, validated like a readKey and delivered through the normal
 * pipeline (pending row first, mint approval before this runs, ledger, stores, check).
 * Polar's autonomous agent signup (auth.md / the agent-auth well-known) is the first such site.
 * Security shape: every step's url must be https, on the recipe's own domains AND baked into CHECK_HOSTS
 * (the compiled helper's --allow-net is exactly that list - anything else would fail there anyway, so it is
 * refused up front, clearly). Redirects are refused (redirect: "error"), because a redirect could take the
 * POST off the checked host, past the gates. Any step after the first POST - and any POST, including step 0
 * - that fails (network error, timeout, non-2xx, bad JSON) is maybeMinted: the POST may have created the
 * key even though we never saw the answer, so the pending row stays for keystand sync. Only a failing GET
 * before any POST passes false. Errors never echo response bodies or the key. */
import { urlOn } from "../core/pyurl.ts";
import { CHECK_UA, checkHostBaked } from "./check.ts";
import { checkManualKey } from "../learn/hooks.ts";
import { MintFailed } from "./flow.ts";
import type { Obj } from "../core/recipe/lint_v1.ts";

type ApiStep = { action?: string; url?: string; body?: unknown; capture?: string; prefix?: string; note?: string };

/** Runs the apiSteps; returns the mint result ({key, account, profile, source}) like an extension get job.
 * `fetchFn` is the helper's (fakes in tests); `brief` supplies the key pattern when the step has no prefix. */
export async function apiMint(
  recipe: Obj,
  label: string | null,
  fetchFn: typeof fetch,
  brief: Obj | null = null,
): Promise<Obj> {
  const steps = (Array.isArray(recipe.apiSteps) ? recipe.apiSteps : []) as ApiStep[];
  const afterAPost = (i: number): boolean => steps.slice(0, i).some((s) => (s.action ?? "post") !== "get");
  let last: Obj | null = null;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const action = st.action === "get" ? "GET" : "POST"; // POST is the default; both are the whole vocabulary
    const url = String(st.url ?? "");
    // gates before any fetch: https + on the recipe's own domains + on the helper's baked host list
    if (!urlOn(url, recipe.domains) || !checkHostBaked(url)) {
      throw new MintFailed(
        502,
        { error: `api step ${i}: the url is not on the recipe's domains and the helper's baked host list` },
        afterAPost(i),
      );
    }
    let body: string | undefined;
    if (action === "POST") {
      const b = st.body ?? {};
      const text = typeof b === "string" ? b : JSON.stringify(b);
      body = text.replace(/\{label\}/g, label ?? ""); // {label} is the only placeholder
    }
    let r: Response;
    try {
      r = await fetchFn(url, {
        method: action,
        headers: { "Content-Type": "application/json", "User-Agent": CHECK_UA, Accept: "application/json" },
        body,
        redirect: "error", // a redirect could take the POST off the checked host: refuse, never follow
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      // a timed-out or unreachable POST may still have created the key on the site
      throw new MintFailed(
        502,
        { error: `api step ${i}: ${action} failed before an answer` },
        action === "POST" || afterAPost(i),
      );
    }
    if (!(r.status >= 200 && r.status < 300)) {
      throw new MintFailed(
        502,
        {
          error: `api step ${i}: ${action} ${safeHost(url)} answered ${r.status}`,
          errorInfo: { kind: "api-http", step: i, action },
        },
        action === "POST" || afterAPost(i),
      );
    }
    const ct = r.headers.get("content-type") ?? "";
    if (!ct.includes("json")) {
      throw new MintFailed(502, { error: `api step ${i}: expected JSON back` }, true);
    }
    last = await r.json().catch(() => null);
    if (!last || typeof last !== "object") {
      throw new MintFailed(502, { error: `api step ${i}: unparseable JSON` }, true);
    }
  }
  const st = steps[steps.length - 1] as ApiStep | undefined;
  const capture = String(st?.capture ?? "");
  const key = capture && last ? (last as Record<string, unknown>)[capture] : undefined;
  if (typeof key !== "string" || !key.trim()) {
    throw new MintFailed(502, { error: `api step ${steps.length - 1}: no ${capture || "key"} in the answer` }, true);
  }
  // the captured value must look like this site's key, exactly like a readKey (never echoes the key)
  const bad = checkManualKey(key.trim(), {
    brief,
    prefix: typeof st?.prefix === "string" && st.prefix ? st.prefix : null,
  });
  if (bad) {
    throw new MintFailed(502, {
      error: `api step ${steps.length - 1}: the captured value is not a key of this site (${bad})`,
    }, true);
  }
  return { key: key.trim(), account: null, profile: null, source: "api" };
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the site";
  }
}
