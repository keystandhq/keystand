// Where recipes come from (recipe_candidates/resolve_recipe/list_recipes in keystand-py):
//   1. user:     ~/.keystand/recipes/<site>.json (always wins; must pass lint)
//   2. dev:      the repo's recipes/, only in dev mode (KEYSTAND_DEV=1)
//   3. official: the newer of the verified feed cache and the verified bundled snapshot (feed disabled while
//                TRUSTED_KEYS holds the placeholder, exactly as in the Python build)
// Every candidate, whatever its source, runs capped by the domain ceiling (src/core/ceiling.ts): its domains are the
// declared ones under the baked registry's domains for the site, and `site` is the name it was resolved under.
import { clampRecipe, unlistedFeedProblem } from "./ceiling.ts";
import * as fs from "./fs.ts";
import { join, stem } from "./path.ts";
import { recipeHash } from "./pyjson.ts";
import { pyMatch, SITE_RE } from "./patterns.ts";
import { feedEnabled, type FeedError, verifyBundle } from "./feed.ts";
import { lintAny } from "./recipe/lint_v2.ts";
import { isObj, type Obj } from "./recipe/lint_v1.ts";

export const ENGINE = 16; // the extension engine keystand serves recipes for (= ENGINE in extension/background.js)

export interface Places {
  userRecipes: string;
  devRecipes: string | null; // null when not in dev mode
  feedDir: string;
  bundled: string | null; // extension/recipes.json, when there is one
  warn?: (msg: string) => void;
}

export interface Meta {
  source: string;
  version: number | null;
  hash: string;
  level: string | null;
  shadows?: string[];
}

const warned = new Map<string, number | null>();

/** User recipes get the same lint as the feed; a file that fails is refused (said once per file version). */
async function userRecipeOk(f: string, r: unknown, warn: (m: string) => void): Promise<boolean> {
  const [errs] = lintAny(r, stem(f));
  if (!errs.length) return true;
  const stamp = await fs.mtime(f);
  if (warned.get(f) !== stamp) {
    warned.set(f, stamp);
    const name = f.slice(f.lastIndexOf("/") + 1);
    for (const m of errs) warn(`keystand: refused your recipe ${name}: ${m}`);
    warn(`keystand: fix it (keystand recipe lint --user) or remove it (keystand recipe rm ${stem(f)})`);
  }
  return false;
}

/** Why the user's own recipe file for `site` can't run (not JSON, or fails lint); null when there is none or it is fine.
 * resolveRecipe skips such a file, which is right for listing and checking; anything that can make a key asks this
 * first, or another recipe would run in its place. */
export async function userRecipeProblem(site: string, p: Places): Promise<string | null> {
  if (!pyMatch(SITE_RE, site || "")) return null;
  const f = join(p.userRecipes, `${site}.json`);
  if (!(await fs.exists(f))) return null;
  let why: string;
  try {
    const [errs] = lintAny(JSON.parse(await fs.readText(f)), site);
    if (!errs.length) return null;
    why = errs.slice(0, 3).join("; ") + (errs.length > 3 ? ` (and ${errs.length - 3} more)` : "");
  } catch {
    why = "it can't be read as JSON";
  }
  return `your recipe ${f} doesn't load: ${why}. Nothing was done: the official recipe doesn't run in its place. ` +
    `Fix it (keystand recipe lint --user) or remove it (keystand recipe rm ${site})`;
}

const verifiedCache = new Map<string, Obj | null>();

async function loadVerified(
  path: string,
  warn: (m: string) => void,
  trusted?: Record<string, string>,
): Promise<Obj | null> {
  if (!feedEnabled(trusted)) return null;
  let data: Uint8Array, sig: Uint8Array;
  try {
    data = await fs.readBytes(path);
    sig = await fs.readBytes(path + ".sig");
  } catch {
    return null;
  }
  // keyed by the files' sizes AND change times: a replaced file of the same size is verified again, never answered
  // from the copy (or the refusal) remembered for the bytes that were there before; other pinned keys (tests) apart
  const k = [path, data.length, sig.length, await fs.mtime(path), await fs.mtime(path + ".sig")].join(":") +
    (trusted ? ":" + JSON.stringify(trusted) : "");
  if (!verifiedCache.has(k)) {
    try {
      verifiedCache.set(k, await verifyBundle(data, sig, trusted));
    } catch (e) {
      warn(`keystand: ignoring ${path}: ${(e as FeedError).message}`);
      verifiedCache.set(k, null);
    }
  }
  return verifiedCache.get(k)!;
}

/** `trusted`: other pinned feed keys (tests only; default TRUSTED_KEYS). */
export async function officialBundles(p: Places, trusted?: Record<string, string>): Promise<[string, Obj][]> {
  const warn = p.warn ?? (() => {});
  const out: [string, Obj][] = [];
  const feed = await loadVerified(join(p.feedDir, "recipes.json"), warn, trusted);
  if (feed) out.push(["feed", feed]);
  const bundled = p.bundled ? await loadVerified(p.bundled, warn, trusted) : null;
  if (bundled) out.push(["bundled", bundled]);
  return out.sort((a, b) => b[1].version - a[1].version);
}

export async function recipeCandidates(site: string, p: Places): Promise<[Obj, Meta][]> {
  const warn = p.warn ?? ((m: string) => console.error(m));
  if (!pyMatch(SITE_RE, site || "")) return [];
  const out: [Obj, Meta][] = [];
  for (const [source, d] of [["user", p.userRecipes], ["dev", p.devRecipes]] as [string, string | null][]) {
    if (d === null) continue;
    const f = join(d, `${site}.json`);
    if (!(await fs.exists(f))) continue;
    let r: Obj;
    try {
      r = JSON.parse(await fs.readText(f));
    } catch {
      warn(`keystand: warning: ${f} is not valid JSON; skipped`);
      continue;
    }
    if (source === "user" && !(await userRecipeOk(f, r, warn))) continue;
    out.push([clampRecipe(site, r), {
      source,
      version: null,
      hash: await recipeHash(r),
      level: isObj(r) ? (isObj(r.verified) ? r.verified.level ?? null : null) : null,
    }]);
  }
  for (const [source, b] of await officialBundles(p)) {
    const e = b.recipes[site];
    if (e && (e.minEngine ?? 1) <= ENGINE) {
      const bad = unlistedFeedProblem(site, e.recipe?.domains);
      if (bad) {
        warn(`keystand: warning: the ${source} recipe for ${site} was skipped: ${bad}`);
        continue;
      }
      out.push([clampRecipe(site, e.recipe), { source, version: b.version, hash: e.hash, level: e.verified ?? null }]);
    }
  }
  return out;
}

export async function resolveRecipe(site: string, p: Places): Promise<[Obj | null, Meta | null]> {
  const c = await recipeCandidates(site, p);
  if (!c.length) return [null, null];
  const [r, meta] = c[0];
  return [r, { ...meta, shadows: c.slice(1).map(([, m]) => m.source) }];
}

export async function listRecipes(p: Places): Promise<Obj[]> {
  const sites = new Set<string>();
  for (const f of await fs.list(p.userRecipes, ".json")) sites.add(stem(f));
  if (p.devRecipes !== null) { for (const f of await fs.list(p.devRecipes, ".json")) sites.add(stem(f)); }
  for (const [, b] of await officialBundles(p)) for (const s of Object.keys(b.recipes)) sites.add(s);
  const out: Obj[] = [];
  for (const s of [...sites].sort()) {
    const [r, m] = await resolveRecipe(s, p);
    if (r && m) {
      out.push({ site: s, source: m.source, version: m.version, hash: m.hash, level: m.level, shadows: m.shadows });
    }
  }
  return out;
}
