// The recipe check the CLI runs in its own process (add, link, replace, rotate), behind the signed block list: a
// blocked site, recipe or domain gets no request at all, so no key is sent there (the verdict is unknown).
import { blockFor } from "../core/blocklist.ts";
import { type CheckCtx, checkKey, type Verdict } from "./check.ts";
import type { Obj } from "../core/recipe/lint_v1.ts";

export async function checkKeyUnlessBlocked(
  places: { feedDir: string; bundled: string | null },
  site: string,
  recipe: Obj | null,
  key: string,
  fetchFn?: typeof fetch,
  ctx?: CheckCtx,
): Promise<Verdict> {
  if (await blockFor(places, { site, recipe })) return null;
  return await checkKey(recipe, key, fetchFn, false, ctx);
}
