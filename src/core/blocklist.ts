// The signed block list (the feed's kill-switch): an optional `blocklist` array inside the signed feed bundle, under
// the same Ed25519 signature and anti-rollback as the recipes. It lets the maintainer switch off a bad service, a bad
// recipe (by its hash) or a domain without a new binary or a Chrome Web Store review. Enforced by the helper (and the
// CLI for the checks it runs itself), never by the extension: the extension fetches nothing but the helper.
//
// Which list applies: of the verified bundles this machine has (the feed cache, the block cache the helper keeps
// beside it, the bundled snapshot), the newest one that carries a valid `blocklist` field. A bundle without the field
// (or with a malformed one) changes nothing, so the last verified list stays in force until a newer bundle carries
// an explicit list (an empty one lifts every block). There is no local command to remove a block: a block is the
// maintainer's signed statement that running that recipe may harm the user, and a local "ignore" switch is exactly
// what a prompt-injected agent would flip.
import * as fs from "./fs.ts";
import { join } from "./path.ts";
import { recipeHash } from "./pyjson.ts";
import { pyMatch, SITE_RE } from "./patterns.ts";
import { verifyBundle } from "./feed.ts";
import { officialBundles } from "./resolve.ts";
import { isObj, type Obj } from "./recipe/lint_v1.ts";

/** The fixed reasons. Only these words travel; the text shown for each is the fixed sentence here. */
export const BLOCK_REASONS: Record<string, string> = {
  "unsafe-recipe": "its recipe was found unsafe",
  "broken-recipe": "its recipe is broken in a way that could make duplicate or wrong keys",
  "compromised": "the site or its domain may be compromised",
  "site-request": "the site asked not to be automated",
  "legal": "it was withdrawn for legal reasons",
  "other": "the Keystand maintainer switched it off",
};

export interface BlockEntry {
  site: string; // a site name, or "*" (any site) together with a domain
  recipe?: string; // "sha256:<hex>" of one recipe (the feed's `hash`): only that recipe is blocked
  domain?: string; // any recipe acting on this domain (or a subdomain of it)
  reason: string; // a key of BLOCK_REASONS
  since: string; // YYYY-MM-DD
}

export const BLOCK_CACHE = "blocklist-bundle.json"; // the signed bundle whose list is in force (+ .sig), in feedDir
export const MAX_BLOCKS = 500;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One entry, validated, or null. Unknown fields are dropped (a later format may add some). */
export function parseBlockEntry(x: unknown): BlockEntry | null {
  if (!isObj(x)) return null;
  const site = x.site;
  if (typeof site !== "string" || !(site === "*" || pyMatch(SITE_RE, site))) return null;
  if (typeof x.reason !== "string" || !Object.hasOwn(BLOCK_REASONS, x.reason)) return null;
  if (typeof x.since !== "string" || !DATE_RE.test(x.since)) return null;
  const out: BlockEntry = { site, reason: x.reason, since: x.since };
  if (x.recipe !== undefined) {
    if (typeof x.recipe !== "string" || !HASH_RE.test(x.recipe)) return null;
    out.recipe = x.recipe;
  }
  if (x.domain !== undefined) {
    if (typeof x.domain !== "string" || !DOMAIN_RE.test(x.domain)) return null;
    out.domain = x.domain;
  }
  if (site === "*" && !out.domain) return null; // "*" alone would switch off everything: never by accident
  return out;
}

/** The bundle's `blocklist` field: the entries, [] for an explicit empty list, or null (absent or malformed: the
 * previous list stays in force). Fail closed per list: one bad entry drops the whole field, never just that entry. */
export function parseBlocklist(x: unknown): BlockEntry[] | null {
  if (!Array.isArray(x) || x.length > MAX_BLOCKS) return null;
  const out: BlockEntry[] = [];
  for (const e of x) {
    const p = parseBlockEntry(e);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

const verified = new Map<string, Obj | null>();

async function loadVerified(path: string, trusted?: Record<string, string>): Promise<Obj | null> {
  let data: Uint8Array, sig: Uint8Array;
  try {
    data = await fs.readBytes(path);
    sig = await fs.readBytes(path + ".sig");
  } catch {
    return null;
  }
  // keyed by the exact bytes (not size and mtime: a same-size file replaced within one millisecond is verified again)
  const digest = async (b: Uint8Array) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) =>
      x.toString(16).padStart(2, "0")
    ).join("");
  const k = [path, await digest(data), await digest(sig)].join(":") + (trusted ? ":" + JSON.stringify(trusted) : "");
  if (!verified.has(k)) {
    try {
      verified.set(k, await verifyBundle(data, sig, trusted));
    } catch {
      verified.set(k, null);
    }
  }
  return verified.get(k)!;
}

export interface ActiveList {
  entries: BlockEntry[];
  version: number | null; // the signed bundle the list came from
  source: string | null; // "feed" | "block-cache" | "bundled"
}

/** The block list in force on this machine (see the top of this file). Every source is verified on read. */
export async function activeBlocklist(
  p: { feedDir: string; bundled: string | null },
  trusted?: Record<string, string>,
): Promise<ActiveList> {
  const cands: [string, Obj][] = [];
  try {
    const places = { userRecipes: "", devRecipes: null, feedDir: p.feedDir, bundled: p.bundled, warn: () => {} };
    cands.push(...await officialBundles(places, trusted));
  } catch { /* no readable bundle */ }
  const cached = await loadVerified(join(p.feedDir, BLOCK_CACHE), trusted).catch(() => null);
  if (cached) cands.push(["block-cache", cached]);
  let best: ActiveList = { entries: [], version: null, source: null };
  for (const [source, b] of cands) {
    const list = parseBlocklist(b.blocklist);
    if (list === null) continue;
    if (best.version === null || Number(b.version) > best.version) {
      best = { entries: list, version: Number(b.version), source };
    }
  }
  return best;
}

const hostOf = (u: unknown): string | null => {
  if (typeof u !== "string" || !u) return null;
  try {
    return new URL(u).hostname.toLowerCase().replace(/\.$/, "") || null;
  } catch {
    return null;
  }
};

/** The hosts a recipe acts on or sends a key to: its domains and its check.url host. */
export function recipeHosts(recipe: unknown): string[] {
  if (!isObj(recipe)) return [];
  const out: string[] = [];
  if (Array.isArray(recipe.domains)) {
    for (const d of recipe.domains) if (typeof d === "string") out.push(d.toLowerCase().replace(/^\*\./, ""));
  }
  const h = isObj(recipe.check) ? hostOf(recipe.check.url) : null;
  if (h) out.push(h);
  return out;
}

const onDomain = (host: string, domain: string) => host === domain || host.endsWith("." + domain);

/** The first entry that blocks this site / recipe / these hosts, or null. Every field an entry names must match. */
export async function matchBlock(
  entries: BlockEntry[],
  t: { site?: string | null; recipe?: unknown; hash?: string | null; hosts?: string[] },
): Promise<BlockEntry | null> {
  if (!entries.length) return null;
  const hosts = [...(t.hosts ?? []), ...recipeHosts(t.recipe)];
  let hash = t.hash ?? null;
  for (const e of entries) {
    if (e.site !== "*" && e.site !== t.site) continue;
    if (e.recipe) {
      if (hash === null && isObj(t.recipe)) hash = await recipeHash(t.recipe);
      if (hash !== e.recipe) continue;
    }
    if (e.domain && !hosts.some((h) => onDomain(h, e.domain!))) continue;
    return e;
  }
  return null;
}

/** Is this site (and recipe) blocked here? Reads the active list; null when not. */
export async function blockFor(
  p: { feedDir: string; bundled: string | null },
  t: { site?: string | null; recipe?: unknown; hash?: string | null; hosts?: string[] },
  trusted?: Record<string, string>,
): Promise<BlockEntry | null> {
  const list = await activeBlocklist(p, trusted);
  return await matchBlock(list.entries, t);
}

/** The one line a human or agent sees: the site name, the reason word and its fixed sentence. Never feed text. */
export function blockMessage(site: string | null | undefined, e: BlockEntry): string {
  const what = e.domain && e.site === "*" ? `recipes on ${e.domain}` : `${site || e.site}`;
  return `${what} is switched off by a signed Keystand block (${e.reason}: ${BLOCK_REASONS[e.reason]}, since ` +
    `${e.since}); nothing was run or sent. It lifts when a newer signed feed removes it (keystand feed blocklist).`;
}

/** The helper's answer for a refused request or job: a fixed kind and the reason code, never page text. */
export function blockedBody(site: string | null | undefined, e: BlockEntry): Obj {
  return {
    error: blockMessage(site, e),
    kind: "blocked",
    errorInfo: { kind: "blocked", step: null, action: null },
    blocked: { site: e.site, reason: e.reason, since: e.since, ...(e.domain ? { domain: e.domain } : {}) },
  };
}

/** Does a built bundle ship a recipe its own block list blocks? (feed lint: the build must leave those out.) */
export async function selfBlocked(bundle: Obj): Promise<string[]> {
  const list = parseBlocklist(bundle.blocklist) ?? [];
  const out: string[] = [];
  for (const [site, e] of Object.entries(isObj(bundle.recipes) ? bundle.recipes : {})) {
    if (!isObj(e)) continue;
    if (await matchBlock(list, { site, recipe: e.recipe, hash: typeof e.hash === "string" ? e.hash : null })) {
      out.push(site);
    }
  }
  return out;
}
