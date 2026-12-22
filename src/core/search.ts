// `keystand search <words>` (and the MCP tool keystand_search): find a site in the official library by what it does.
// The index is baked into the binary (src/generated/search.ts, from site/data/ by tools/compile.ts); ranking is plain
// word matching with a few synonyms. Whether Keystand can get a key there is decided on this machine: the recipes that
// resolve here, and the list baked at build time while no official recipes have been pulled yet; never a blocked site.
import { CATEGORIES, INDEX, type SearchSite } from "../generated/search.ts";
import { activeBlocklist, matchBlock } from "./blocklist.ts";
import { listRecipes, officialBundles, type Places } from "./resolve.ts";

export const SCHEMA = "keystand.search/1";
export const TOP = 8;

/** Recipe levels that ship (the feed's rule): anything less is a draft and is not offered. */
export const GETTABLE_LEVELS = new Set(["canary", "minted", "key", "start-to-revoke", "lifecycle"]);

const STOP = new Set(
  "a an and api apis app apps for from get i in into key keys me my need of on or service services some that the to use with"
    .split(" "),
);

/** What people type -> the words the descriptions use. */
const SYNONYMS: Record<string, string> = {
  tts: "text speech",
  stt: "speech text",
  transcribe: "speech text",
  transcription: "speech text",
  asr: "speech text",
  voice: "speech",
  llm: "llm",
  llms: "llm",
  gpt: "llm",
  chatbot: "llm",
  db: "database",
  sql: "database postgres",
  emails: "email",
  mail: "email",
  sms: "sms",
  texts: "sms",
  scrape: "scrap",
  scraping: "scrap",
  scraper: "scrap",
  crawl: "crawl",
  crawling: "crawl",
  crawler: "crawl",
  deploy: "hosting",
  host: "hosting",
  login: "auth",
  authentication: "auth",
  logs: "log",
  logging: "log",
  errors: "error",
  payment: "payment",
  billing: "payment",
  embedding: "embedding",
  embeddings: "embedding",
  rag: "embedding",
  pictures: "image",
  photo: "image",
  photos: "image",
  maps: "map",
  forecast: "weather",
};

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
}
const stemOf = (w: string) => w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;

export function queryTerms(query: string): string[] {
  const out = new Set<string>();
  for (const w of words(query)) {
    if (STOP.has(w)) continue;
    for (const t of (SYNONYMS[w] ?? stemOf(w)).split(" ")) out.add(t);
  }
  return [...out];
}

/** How well one term matches a field: a whole word, or the start of one (3+ letters typed). */
function fieldHas(field: string[], term: string): boolean {
  return field.some((w) => stemOf(w) === term || (term.length >= 3 && w.startsWith(term)));
}

/** [terms matched, terms matched in the name, category or description, score] */
function scoreOf(s: SearchSite, terms: string[], phrase: string): [number, number, number] {
  const name = words(`${s.site} ${s.name}`), cat = words(CATEGORIES[s.category] ?? s.category);
  // the description without the site's own name in it: "LLM.kiwi is..." says nothing about LLMs
  const what = words(s.what.startsWith(s.name) ? s.what.slice(s.name.length) : s.what), more = words(s.more);
  let matched = 0, strong = 0, score = 0;
  for (const t of terms) {
    let best = 0;
    if (t.length >= 4 && name.includes(t)) best = 12; // "llm" is not a search for LLM.kiwi
    else if (fieldHas(cat, t)) best = 8;
    else if (fieldHas(what, t)) best = 5;
    else if (fieldHas(more, t)) best = 1;
    if (best) matched++;
    if (best >= 5) strong++;
    score += best + (best === 8 && fieldHas(what, t) ? 2 : 0);
  }
  // the whole phrase in the description, more so near its start (what the site is, not one more thing it does)
  const at = phrase.includes(" ") ? ` ${what.join(" ")} `.indexOf(` ${phrase} `) : -1;
  if (at >= 0) score += 10 + Math.max(0, 6 - Math.floor(at / 12));
  if (words(s.site).join(" ") === phrase || words(s.name).join(" ") === phrase) score += 100;
  return [matched, strong, score];
}

/** The sites that match, best first. Every word matching beats some words matching; then gettable, then a free tier. */
export function rank(query: string, gettable: (site: string) => boolean, index: SearchSite[] = INDEX): SearchSite[] {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const phrase = words(query).join(" ").replace(/^tts$/, "text to speech").replace(/^stt$/, "speech to text");
  const scored = index.map((s) => ({ s, m: scoreOf(s, terms, phrase) })).filter((x) => x.m[0] > 0);
  const most = Math.max(0, ...scored.map((x) => x.m[0]));
  let best = scored.filter((x) => x.m[0] === most);
  // a site that only mentions the words in an example use is noise next to one that is about them
  const about = best.filter((x) => x.m[1] === most);
  if (about.length) best = about;
  return best.sort((a, b) =>
    Number(gettable(b.s.site)) - Number(gettable(a.s.site)) || b.m[2] - a.m[2] ||
    Number(b.s.freeTier === true) - Number(a.s.freeTier === true) || Number(!!b.s.free) - Number(!!a.s.free) ||
    a.s.site.localeCompare(b.s.site)
  ).map((x) => x.s);
}

/** The sites Keystand can get a key from on this machine. */
export async function gettableSites(places: Places): Promise<Set<string>> {
  const quiet = { ...places, warn: () => {} };
  const out = new Set<string>();
  if (!(await officialBundles(quiet)).length && places.devRecipes === null) {
    for (const s of INDEX) if (s.gettable) out.add(s.site);
  }
  for (const r of await listRecipes(quiet)) {
    if (r.source === "user" || GETTABLE_LEVELS.has(r.level)) out.add(r.site);
  }
  const { entries } = await activeBlocklist(places);
  for (const s of [...out]) if (await matchBlock(entries, { site: s })) out.delete(s);
  return out;
}

export interface SearchResult {
  site: string;
  name: string;
  what: string;
  category: string;
  freeTier: boolean | null;
  free: string | null;
  gettable: boolean;
  get: string | null;
}

export function searchDoc(query: string, can: Set<string>) {
  const found = rank(query, (s) => can.has(s));
  const results: SearchResult[] = found.slice(0, TOP).map((s) => ({
    site: s.site,
    name: s.name,
    what: s.what,
    category: s.category,
    freeTier: s.freeTier,
    free: s.free,
    gettable: can.has(s.site),
    get: can.has(s.site) ? `keystand get ${s.site}` : null,
  }));
  return { schema: SCHEMA, query, total: found.length, results };
}

export function categoriesDoc() {
  const n: Record<string, number> = {};
  for (const s of INDEX) n[s.category] = (n[s.category] ?? 0) + 1;
  const categories = Object.entries(n).map(([id, sites]) => ({ id, name: CATEGORIES[id] ?? id, sites }))
    .sort((a, b) => b.sites - a.sites || a.name.localeCompare(b.name));
  return { schema: SCHEMA, categories };
}
