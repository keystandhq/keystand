// Keystand site generator: one static page per site, built from repo data. Zero dependencies.
//
//   deno task site                      # -> site/dist/
//   SITE_URL=https://x.dev deno task site
//
// Inputs (all public, all already in the repo):
//   site/data/<site>.json   page facts (what, pricing, limits, short manual steps, SDK errors, optional `changes`,
//                           optional `faq` [{q, a}] and `seo` {title, description, h1})
//   $SITE_DATA_OVERLAY      optional folder of draft page files that replace site/data's (a local preview of swarm
//                           drafts; never set in CI or a deploy)
//   briefs/<site>.json      docs facts (env vars, auth header, docs links)
//   recipes/<site>.json     verified level + date (notes are never published: same rule as the feed)
//   docs/*.md, src/cli/main.ts, skills/keystand/SKILL.md   the /docs/ section (site/docs.ts)
//   legal/terms.md          the /terms/ page (same source as the extension's copy)
//   legal/privacy.md        the /privacy/ page (same source as the extension's copy)
//   site/install.sh         served as /install.sh (docs/release.md)
//   site/install.ps1        served as /install.ps1 (Windows; docs/windows.md)
// A site gets a page only when it has site/data/<site>.json (the human-reviewed gate).
//
// Rules (site/STYLE.md): a key page keeps the question people search for ("How to get an X API key"), answers it
// with at most MAX_STEPS one-line manual steps, and then always with the Keystand command. No HowTo schema. Key
// formats (prefixes, lengths, masks) are never shown: patterns/ and briefs/ keep them for the engine only.
// The answer comes first: H1, one line, the steps and the command, then the price (with the date it was checked),
// the questions people search, and only then the background.

import {
  BRAND,
  CLI,
  CSS,
  esc,
  FAVICON_SVG,
  GITHUB_URL,
  host,
  inline,
  INSTALL_PATH,
  INSTALL_URL,
  layout,
  MAX_DESC,
  type Obj,
  REVIEW_PROMPT,
  reviewBox,
  ROOT,
  SCRIPT,
  SECTION,
  SITE_COUNT,
  SITE_URL,
  slug,
} from "./lib.ts";
import { blogUrls, buildBlog, posts } from "./blog.ts";
import { buildDocs, docsUrls, guideLinks, md } from "./docs.ts";

export { MAX_DESC };

const OUT = `${ROOT}site/dist`;

type Fact<T = any> = { value: T; source?: string; fetchedAt?: string; confidence?: string; note?: string };

/** The homepage headline: two lines, both bold, the second in brand blue. A one-line change. */
export const HERO_LINES = ["Stop copy-pasting API keys.", "Let your agents fetch them."] as const;
const HERO = HERO_LINES.join(" ");
/** The public status data (telemetry/worker/src/status.ts). */
const STATUS_URL = "https://telemetry.keystand.dev/v1/status";

/** The homepage <title>: the brand plus what people search for (the headline stays the H1). */
export const HOME_TITLE = "Keystand: API keys for AI agents, fetched from your browser";
/** The one-liner (messaging, final). */
const HERO_SUB = "Open-source CLI tool that lets agents securely fetch your API keys.";
/** The longer line for search results and link previews (the hero itself stays short). */
const META_SUB =
  "Keystand gets API keys from the sites you're already signed in to and hands them to your vault. Your agent never sees a key.";

/** The three value props, in order (messaging, final headings and sublines), each with its video slot:
 * site/static/video/<video>.mp4 with <video>.jpg as its poster. Until the mp4 exists the slot shows the poster. */
export const PROPS: { tag: string; h: string; p: string; video: string; label: string; what: string; len: string }[] = [
  {
    tag: "Fetch",
    h: "Never wait on an API key.",
    p: "Keystand signs in, makes the key and saves it to your vault.",
    video: "overnight-agent",
    label:
      "An agent asked to test 10 APIs overnight: stuck without the keys, then all 10 keys in the vault with Keystand.",
    what: "Watch an agent get 10 keys overnight.",
    len: "0:32",
  },
  {
    tag: "Manage",
    h: "From fetch to revoke.",
    p: "Every key in one list; rotate or revoke with one command.",
    video: "every-key-accounted",
    label:
      "63 keys expired: rotating by hand deletes the wrong key and takes the app down; with Keystand all 63 rotate, the right key each time.",
    what: "Watch 63 expired keys rotate.",
    len: "0:45",
  },
  {
    tag: "Trust",
    h: "Open source, end to end.",
    p: "Read the code and the recipes: no black box touches your keys.",
    video: "never-see-a-key",
    label: "A developer asks if Keystand is malware; the agent runs the Keystand security check and 32 checks pass.",
    what: "Watch the security check: 32 checks pass.",
    len: "0:24",
  },
];
/** GitHub's mark, for the hero's GitHub icon (inherits the text colour). */
const GITHUB_MARK =
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;
const STATIC = `${ROOT}site/static`;
const exists = (path: string) => {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
};
/** A value prop's video slot: a <video> once its mp4 is in site/static/video, the poster alone until then. */
function propVideo(v: { video: string; label: string }): string {
  const poster = `/video/${v.video}.jpg`;
  if (exists(`${STATIC}/video/${v.video}.mp4`)) {
    return `<video controls playsinline preload="none" poster="${poster}" width="720" height="900" aria-label="${
      esc(v.label)
    }"><source src="/video/${v.video}.mp4" type="video/mp4"></video>`;
  }
  return `<img src="${poster}" width="720" height="900" alt="${
    esc(v.label)
  }" loading="lazy"><figcaption>Video soon</figcaption>`;
}

export const CATEGORIES: Record<string, string> = {
  "llm-inference": "LLM inference",
  "social-data": "Social and trend data",
  "search": "Search and scraping",
  "embeddings": "Embeddings and rerank",
  "speech": "Speech and audio",
  "vector-db": "Vector databases",
  "observability": "Observability",
  "email": "Email",
  "image-video": "Image and video",
  "messaging": "Messaging",
  "payments": "Payments",
  "auth": "Auth",
  "database": "Databases",
  "hosting": "Hosting and deploys",
  "devtools": "Developer tools",
  "productivity": "Productivity",
};

async function readJson(path: string): Promise<Obj | null> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch {
    return null;
  }
}

const LEVEL: Record<string, string> = {
  key: "Key tested",
  "start-to-revoke": "Sign-up and key tested",
  lifecycle: "Sign-up to account deletion tested",
  minted: "Steps tested",
  canary: "Steps tested",
};

/** Reviewed by a human (swarm drafts arrive as review: "pending": built, but noindex and unlisted). */
const live = (p: Page) => p.data.review !== "pending";

interface Page {
  site: string;
  name: string;
  data: Obj;
  brief: Obj | null;
  recipe: Obj | null;
}

/** The facts a key page shows. Key formats are deliberately absent (see the header). */
function facts(p: Page) {
  const b = p.brief ?? {};
  const v = (k: string) => (b[k] as Fact | undefined)?.value;
  const env = v("envVars")?.primary ?? p.recipe?.envVar ?? null;
  const keysPage = v("dashboard")?.keysPage ?? p.recipe?.keysPage ?? null;
  const pricing = p.data.pricing?.value ?? {};
  const raw = p.recipe?.verified?.level as string | undefined;
  const level = raw;
  const checked =
    [p.data.pricing?.fetchedAt, p.data.story?.fetchedAt, p.brief?.updated].filter(Boolean).sort().at(-1) ??
      null;
  return {
    env,
    envAliases: (v("envVars")?.aliases ?? []) as string[],
    keysPage,
    pricing,
    checked,
    check: v("check") as Obj | undefined,
    level: level && LEVEL[level] ? level : null,
    verifiedAt: p.recipe?.verified?.at ?? null,
  };
}

/** "Anthropic" (shortName), "Perplexity API" -> "Perplexity", "Z.ai (GLM)" -> "Z.ai". */
const short = (p: Page) =>
  (p.data.shortName as string | undefined) ?? p.name.replace(/\s*\([^)]*\)\s*$/, "").replace(/ api$/i, "");

/** The page's H1 and title: "Anthropic API key". */
const keyTitle = (p: Page) => `${short(p)} API key`;

/** "a Groq" / "an OpenAI". */
const an = (s: string) => `${/^[AEIOU]/i.test(s) ? "an" : "a"} ${s}`;

/** The question people search for: "How to get an Anthropic API key". */
const howTitle = (p: Page) => `How to get ${an(keyTitle(p))}`;

const category = (p: Page) => CATEGORIES[p.data.category] ?? p.data.category;

/** Category label -> the pages in it, biggest first. Shared by the directory, the crumbs and the category pages. */
function byCategory(pages: Page[]): [string, Page[]][] {
  const byCat = new Map<string, Page[]>();
  // Pending drafts are noindex, so they are never listed: not in a directory, a category page or the sitemap's
  // category hubs (Search Console reported them "Excluded by noindex tag" after finding them through these links).
  for (const p of pages.filter(live)) byCat.set(category(p), [...(byCat.get(category(p)) ?? []), p]);
  return [...byCat].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

// ---------- the answer: short manual steps, then Keystand ----------

/** At most this many manual steps, one line each. The question is answered; Keystand is the real answer. */
export const MAX_STEPS = 6;

/** The first sentence of a step, so each step stays one line. */
const firstSentence = (t: string) =>
  t.replace(/\s*\([^)]*(?:starts with|prefix|format|\d+ char)[^)]*\)/gi, "").split(/(?<=[.!?])\s+(?=[A-Z])/)[0].trim();

/** The short manual process (Markdown, one line per step): the site's observed steps when we have them, else an
 * outline from verified facts (the keys page, the env var). Never more than MAX_STEPS. */
function manualSteps(p: Page): string[] {
  const f = facts(p);
  const seen = ((p.data.steps?.value ?? []) as string[]).map(firstSentence).filter(Boolean);
  const steps = seen.length ? [...seen] : [
    `Sign up or sign in to ${short(p)}.`,
    f.keysPage ? `Open the API keys page (${host(f.keysPage)}).` : "Open the API keys page in the dashboard.",
    "Create a key and give it a name.",
    "Copy the key before you close the dialog.",
  ];
  const out = steps.slice(0, MAX_STEPS - 1);
  if (!/\.env|vault|env var/i.test(out.join(" "))) {
    out.push(`Paste it into ${f.env ? `\`${f.env}\`` : "your app's config"} in your .env or vault.`);
  }
  return out.slice(0, MAX_STEPS);
}

const plainMd = (s: string) =>
  s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");

/** The Keystand answer: one command. Which vault it goes to is the user's setting (config), not a flag. */
const vaultCmd = (p: Page) => `${CLI} get ${p.site}`;
const whatHappens = (p: Page) =>
  `It opens ${short(p)} in your browser, creates the key and saves ${
    facts(p).env ?? "it"
  } into your vault (1Password, Doppler, Vault, the Keychain…). Your agent never sees it.`;

/** The FAQ answer (JSON-LD, llms.txt): the short steps, then the Keystand command. */
function faqAnswer(p: Page): string {
  return `Getting it by hand is a multi-step process: ${
    manualSteps(p).map((s, i) => `${i + 1}. ${plainMd(s)}`).join(" ")
  } Or do it from your terminal with ${BRAND}: ${vaultCmd(p)}. ${whatHappens(p)}`;
}

/** The company background: the site's story paragraphs (site/data `story`), minus any that pitch Keystand (the
 * "How to get" section does that). Sites without a story get none: no background from memory. */
const background = (p: Page): string[] =>
  ((p.data.story?.paragraphs ?? []) as string[]).filter((x) => !/keystand/i.test(x));

/** "Use the Anthropic API", paragraph 2: what the API gives your code and agents, and the key every request needs. */
function useText(p: Page): string {
  const f = facts(p);
  const what = String(p.data.what ?? "").trim().replace(/\.$/, "");
  return `What the ${esc(short(p))} API gives your code and your agents: ${inline(what)}.${
    f.env ? ` Your code reads the key from <code>${esc(f.env)}</code>.` : ""
  }`;
}
const useTextPlain = (p: Page) => useText(p).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** One line about the site for llms.txt: the free tier, then the Keystand command. The manual steps stay in the
 * twin the line links, so the index stays small enough for an agent to hold whole. */
function answer(p: Page): string {
  const f = facts(p);
  const free = f.pricing.freeTier === true ? "Free tier." : f.pricing.freeTier === false ? "No free tier." : "";
  const paid = pricedFrom(p);
  return [
    free,
    paid ? `Paid from ${paid.replace(/^from /i, "")} (prices as of ${p.data.pricing?.fetchedAt}).` : "",
    `Or: \`${CLI} get ${p.site}\`${f.env ? ` saves ${f.env}` : ""} to your vault.`,
  ].filter(Boolean).join(" ");
}

/** Related: up to 6 sites, same category first, then the curated list and sites that list this one. */
function relatedOf(p: Page, everything: Page[]): Page[] {
  const all = everything.filter(live); // a noindex draft is never linked from another page
  const sameCat = all.filter((x) => x !== p && category(x) === category(p));
  const curated = (p.data.related ?? []).map((s: string) => all.find((x) => x.site === s)).filter(Boolean) as Page[];
  const back = all.filter((x) => (x.data.related ?? []).includes(p.site)).sort((a, b) => a.name.localeCompare(b.name));
  const out: Page[] = [];
  for (const x of [...sameCat.filter((x) => curated.includes(x)), ...sameCat, ...curated, ...back]) {
    if (x !== p && !out.includes(x)) out.push(x);
  }
  return out.slice(0, 6);
}

/** The official docs link: the first https source among the brief's facts that isn't a pricing page. */
function docsLink(p: Page): string | null {
  const b = p.brief ?? {};
  const cands = [
    b.keyTypes?.source,
    b.envVars?.source,
    b.dashboard?.source,
    b.check?.source,
    ...(p.data.story?.sources ?? []),
  ];
  return cands.find((u) => typeof u === "string" && /^https:/.test(u) && !/pricing/.test(u)) ?? null;
}

/** "api-docs.deepseek.com/pricing": host plus the last path segment. */
function srcLabel(u: string): string {
  try {
    const x = new URL(u);
    const last = x.pathname.split("/").filter(Boolean).pop();
    return last && last.length < 32 ? `${x.host}/${last}` : x.host;
  } catch {
    return u;
  }
}

/** "No free tier" / "Free tier", with the card fact underneath. */
function freeFact(p: Page): [string, string] {
  const pr = facts(p).pricing;
  const card = pr.cardRequired === true ? "Card required" : pr.cardRequired === false ? "No card needed" : "";
  if (pr.freeTier === true) return [`<span class="free">free</span> Free tier`, card];
  if (pr.freeTier === false) {
    return [
      "No free tier",
      pr.paidFrom ? (/^[$€£\d]/.test(pr.paidFrom) ? `Paid from ${pr.paidFrom}` : pr.paidFrom) : card,
    ];
  }
  return ["Not stated", card];
}

// ---------- SEO, pricing, questions ----------

/** Titles longer than this (before " · Keystand") are cut off in search results. */
export const MAX_TITLE = 60;

/** The starting price when the data has a real one (a number in it), else null: the page then says "See pricing". */
function pricedFrom(p: Page): string | null {
  const v = p.data.pricing?.value?.paidFrom;
  return typeof v === "string" && /\d/.test(v) && p.data.pricing?.fetchedAt ? v : null;
}

/** The direct answer to "Is the X API key free?", from the pricing data only: "Yes." or "No." (a free trial is named
 * when the data says so), then the data's own one-line summary. Null when the data has no clear free/paid answer
 * (freeTier not true/false) or no summary: those pages keep their old title and H1 and show no answer line. */
export function freeAnswer(p: Page): string | null {
  const v = p.data.pricing?.value ?? {};
  const sum = typeof v.summary === "string" ? v.summary.trim() : "";
  if (!sum || (v.freeTier !== true && v.freeTier !== false)) return null;
  const lead = v.freeTier === true
    ? "Yes."
    : /free trial/i.test(sum)
    ? "There is no ongoing free tier, but there is a free trial."
    : "No.";
  return `${lead} ${sum}`;
}

/** The question H1 and title of a page with a clear answer: "Is the OpenAI API key free?" plus the longest tail that
 * fits MAX_TITLE; a name too long for any tail gets the bare question. Never cut mid-word. */
function freeQuestion(p: Page): { h1: string; titles: string[] } | null {
  if (!freeAnswer(p)) return null;
  // `seo.alias`: the name people search for when it isn't the company's ("Claude" for Anthropic)
  const alias = ((p.data.seo ?? {}) as Obj).alias;
  const h1 = `Is the ${alias ? `${alias} (${short(p)}) API key` : keyTitle(p)} free?`;
  return { h1, titles: [`${h1} Pricing and how to get one`, `${h1} Pricing and setup`, h1] };
}

/** Title, meta description and H1. A page's `seo` block may set them within the limits; otherwise computed. The H1
 * always ends in "API key" and names the site (the search people type). */
export function seoOf(p: Page): { title: string; desc: string; h1: string } {
  const s = (p.data.seo ?? {}) as Obj;
  const kt = keyTitle(p);
  const ok = (t: unknown, min: number, max: number): t is string =>
    typeof t === "string" && t.length >= min && t.length <= max;
  const q = freeQuestion(p);
  const h1 = q
    ? q.h1
    : ok(s.h1, 5, 80) && s.h1.toLowerCase().includes(short(p).toLowerCase()) && / API key$/.test(s.h1)
    ? s.h1
    : kt;
  const free = facts(p).pricing.freeTier === true;
  const titles = q ? q.titles : [
    ...(ok(s.title, 10, MAX_TITLE) && s.title.toLowerCase().startsWith(kt.toLowerCase()) ? [s.title] : []),
    free ? `${kt}: free tier, pricing and how to get one` : `${kt}: pricing and how to get one`,
    `${kt}: how to get one`,
    kt,
  ];
  const title = `${titles.find((t) => t.length <= MAX_TITLE) ?? titles.at(-1)} · ${BRAND}`;
  let desc = ok(s.description, 50, MAX_DESC) ? s.description : "";
  if (!desc) {
    const f = facts(p);
    const freeBit = f.pricing.freeTier === true
      ? f.pricing.cardRequired === false ? "Free tier, no card needed. " : "Free tier. "
      : f.pricing.freeTier === false
      ? "No free tier. "
      : "";
    const paid = pricedFrom(p);
    const n = manualSteps(p).length;
    const tail = `${n} steps by hand, or one command: ${CLI} get ${p.site}.`;
    const cands = [
      `${howTitle(p)}: ${freeBit}${paid ? `Paid from ${paid.replace(/^from /i, "")}. ` : ""}${tail}`,
      `${howTitle(p)}: ${freeBit}${tail}`,
      `${howTitle(p)} in one command: ${CLI} get ${p.site}.`,
    ];
    desc = cands.find((c) => c.length <= MAX_DESC) ?? cands.at(-1)!.slice(0, MAX_DESC);
  }
  return { title, desc, h1 };
}

/** Free vs paid, in plain words, with the date the provider's own pricing page was checked. Rows the data doesn't
 * have are left out; a price we couldn't confirm is "See pricing" with the link, never a number from memory. */
function pricingRows(p: Page): { label: string; md: string }[] {
  const pr = (p.data.pricing ?? {}) as Obj;
  const v = (pr.value ?? {}) as Obj;
  const src = typeof pr.source === "string" && /^https:/.test(pr.source) ? pr.source : null;
  const see = src ? `See [${srcLabel(src)}](${src})` : "Not checked yet";
  const card = v.cardRequired === true
    ? " A card is needed to start."
    : v.cardRequired === false
    ? " No card needed."
    : "";
  const free = typeof v.free === "string" && v.free
    ? v.free
    : v.freeTier === true
    ? "Yes, there is a free tier."
    : v.freeTier === false
    ? "No free tier."
    : pr.fetchedAt
    ? "Not stated on the pricing page."
    : "Not confirmed yet: see the pricing page.";
  const rows = [{ label: "Free tier", md: `${free}${free.includes("card") ? "" : card}` }];
  if (typeof v.paidWhen === "string" && v.paidWhen) rows.push({ label: "When you'd pay", md: v.paidWhen });
  const paid = pricedFrom(p);
  rows.push({
    label: "Paid from",
    md: paid ?? (typeof v.paidFrom === "string" && v.paidFrom ? `${v.paidFrom}. ${see}` : see),
  });
  if (!v.free && !v.paidWhen && typeof v.summary === "string" && v.summary) {
    rows.push({ label: "In short", md: v.summary }); // pages written before the free/paid fields
  }
  return rows;
}

/** "Prices as of 2026-12-08, from groq.com/pricing." (nothing when the data carries no date or source) */
function pricingAsOf(p: Page): string {
  const pr = (p.data.pricing ?? {}) as Obj;
  const src = typeof pr.source === "string" && /^https:/.test(pr.source) ? pr.source : null;
  if (!pr.fetchedAt || !src) return "";
  return `Prices as of ${pr.fetchedAt}, from [${
    srcLabel(src)
  }](${src}). Prices change; the provider's page is the final word.`;
}

/** The questions people search, from the page's `faq` (at most 3, each with a question mark). */
export const MAX_FAQ = 3;
function faqOf(p: Page): { q: string; a: string }[] {
  return ((p.data.faq ?? []) as Obj[])
    .filter((x) => typeof x?.q === "string" && /\?$/.test(x.q) && typeof x?.a === "string" && x.a)
    .slice(0, MAX_FAQ) as { q: string; a: string }[];
}

// ---------- shared pieces ----------

/** Company icons: site/static/icons/<site>.svg, vendored once from Simple Icons (CC0) by tools/vendor_icons.ts, with a
 * monogram where Simple Icons has none (site/icons.json says which and why). Never fetched from anywhere at build or
 * view time. Decorative: alt="" and aria-hidden, a fixed size so nothing shifts. */
const ICONS: Record<string, { kind: string }> = (() => {
  try {
    return JSON.parse(Deno.readTextFileSync(`${ROOT}site/icons.json`)).icons ?? {};
  } catch {
    return {};
  }
})();
const TILE_PX = { sm: 20, md: 28, lg: 40 } as const;

/** The site's icon on a rounded square (sm: chips, md: cards, lg: the key page header); a letter tile if none. */
function tile(p: Page, size: keyof typeof TILE_PX = "md"): string {
  const px = TILE_PX[size];
  const ic = ICONS[p.site];
  if (ic && exists(`${STATIC}/icons/${p.site}.svg`)) {
    const mono = ic.kind === "monogram";
    const inner = mono ? px : Math.round(px * 0.64);
    return `<span class="tile tile-${size} ${mono ? "tile-mono" : "tile-icon"}" aria-hidden="true"><img src="/icons/${
      esc(p.site)
    }.svg" width="${inner}" height="${inner}" alt=""${size === "lg" ? "" : ' loading="lazy"'} decoding="async"></span>`;
  }
  const letter = short(p).replace(/^[^A-Za-z0-9]+/, "").slice(0, 1).toUpperCase();
  return `<span class="tile tile-${size}" aria-hidden="true">${esc(letter)}</span>`;
}

/** A dark command block with a copy button (the button is added by site.js). */
const codeLine = (cmd: string) => `<div class="cmd" data-copy="${esc(cmd)}"><code>${esc(cmd)}</code></div>`;

const searchHay = (p: Page) => {
  const f = facts(p);
  return [
    p.name,
    short(p),
    p.site,
    category(p),
    p.data.category,
    f.env ?? "",
    ...f.envAliases,
    ...((p.data.aliases ?? []) as string[]),
  ].join(" ");
};

// ---------- the per-site page ----------

/** Topic tags: a page's own `tags` (site/data), else the topics its own description names, in the order it names them. */
const TAG_WORDS: [RegExp, string][] = [
  [/relational database/i, "Relational database"],
  [/vector database/i, "Vector database"],
  [/postgres/i, "Postgres"],
  [/redis/i, "Redis"],
  [/speech[- ]to[- ]text/i, "Speech to text"],
  [/text[- ]to[- ]speech/i, "Text to speech"],
  [/voice agents?/i, "Voice agents"],
  [/embeddings?/i, "Embeddings"],
  [/rerank/i, "Reranking"],
  [/\bsearch\b/i, "Search"],
  [/scrap|crawl/i, "Scraping"],
  [/inference/i, "Inference"],
  [/language models?|\bLLMs?\b/i, "Language models"],
  [/\bagents?\b/i, "Agents"],
  [/\bcoding\b/i, "Coding"],
  [/\bimages?\b/i, "Images"],
  [/\bvideo\b/i, "Video"],
  [/observability|tracing/i, "Observability"],
  [/analytics/i, "Analytics"],
  [/error (tracking|monitoring)|crash/i, "Error tracking"],
  [/\bemail\b/i, "Email"],
  [/\bSMS\b/, "SMS"],
  [/payments?/i, "Payments"],
  [/subscriptions?|billing/i, "Billing"],
  [/authentication/i, "Authentication"],
  [/hosting|deploy/i, "Hosting"],
  [/serverless/i, "Serverless"],
  [/\bDNS\b/, "DNS"],
  [/workflows?/i, "Workflows"],
  [/automations?/i, "Automation"],
  [/open[- ]source/i, "Open source"],
  [/secrets/i, "Secrets"],
  [/sandboxes/i, "Sandboxes"],
  [/proxy|proxies/i, "Proxies"],
  [/issue tracking/i, "Issue tracking"],
];
function tagsOf(p: Page): string[] {
  const own = p.data.tags;
  if (Array.isArray(own) && own.length) return own.map(String).slice(0, 4);
  const text = [p.data.what ?? "", ...background(p)].join(" ");
  const hits: [number, string][] = [];
  for (const [re, label] of TAG_WORDS) {
    const i = text.search(re);
    if (i >= 0) hits.push([i, label]);
  }
  return hits.sort((a, b) => a[0] - b[0]).map((h) => h[1]).slice(0, 4);
}

/** The neutral label for a recipe's level (docs/safety-labels.md): what was tested, on which domains, on the recipe's
 * own test date (never a docs date), and what that does NOT mean. No ticks, no "verified". */
function mark(p: Page): { label: string; scope: string; not: string } | null {
  const f = facts(p);
  const lvl = f.level;
  if (!lvl) return null;
  const doms = ((p.recipe?.domains ?? []) as string[]).join(", ");
  const scope = `${f.verifiedAt ? `${f.verifiedAt} ` : ""}${doms ? `on ${doms}` : ""}`.trim();
  const did: Record<string, string> = {
    key: "Keystand signed in, created an API key and deleted it. Sign-up and account deletion were not tested.",
    "start-to-revoke": "Keystand signed up, created an API key and deleted it. Account deletion was not tested.",
    lifecycle: "Keystand signed up, created and deleted an API key, then deleted the account.",
  };
  const not = did[lvl]
    ? `${did[lvl]} This does NOT mean Keystand reviewed ${
      short(p)
    }'s security, privacy, pricing, ownership or terms of service.`
    : lvl === "minted"
    ? `Keystand created one key without testing revoke. This does NOT mean revoke works, or that ${
      short(p)
    } is safe, honest or allows automation.`
    : `Keystand tested the dashboard steps up to key creation. This does NOT mean a key was created or revoked, or that ${
      short(p)
    } is safe, honest or allows automation.`;
  return { label: LEVEL[lvl], scope, not };
}

/** host + path of an https URL (no query, no fragment), or null. */
function hostPath(u: unknown): string | null {
  try {
    const x = new URL(String(u));
    return x.protocol === "https:" ? x.host + (x.pathname === "/" ? "" : x.pathname.replace(/\/$/, "")) : null;
  } catch {
    return null;
  }
}

/** A site's own button text from the recipe, shown only when it is plain words (no placeholder, no selector). */
const uiText = (t: unknown): string | null =>
  typeof t === "string" && t.trim() && t.length <= 40 && !/[{}<>\[\]$]/.test(t) ? t.trim() : null;

/** "What Keystand does on X": the page's own facts from its recipe, so each key page says something no other page
 * does (Search Console: "Crawled - currently not indexed" on look-alike pages). Only the keys page, the domains, the
 * site's button labels, the env var, the expiry, the check host and the revoke style; never a recipe note, a selector,
 * a header value or anything about the key's format (readKey steps are skipped). Null without a tested recipe. */
export function keystandDoes(p: Page): { where: string | null; steps: string[] } | null {
  const r = p.recipe;
  const f = facts(p);
  if (!r || !f.level) return null;
  const name = esc(short(p));
  const doms = ((r.domains ?? []) as string[]).filter((d) => /^[a-z0-9.-]+$/.test(d));
  const onDomain = (hp: string | null) =>
    hp !== null && doms.some((d) => hp.split("/")[0] === d || hp.split("/")[0].endsWith(`.${d}`));
  const where = hostPath(f.keysPage);
  const b = (t: string) => `<strong>${esc(t)}</strong>`;
  const steps: string[] = [];
  steps.push(
    `Opens ${
      where ? `<code>${esc(where)}</code>, the ${name} keys page,` : `the ${name} keys page`
    } in your own Chrome${
      doms.length ? ` and acts only on ${doms.map((d) => `<code>${esc(d)}</code>`).join(", ")}` : ""
    }.`,
  );
  steps.push(
    `Signs in, or signs up first, only if your settings allow it. Passwords, CAPTCHAs, payment and phone codes stay with you.`,
  );
  const clicks = ((r.steps ?? []) as Obj[]).filter((s) => s?.action === "click");
  const first = uiText(clicks[0]?.text);
  const mint = uiText(clicks.find((s) => s?.mints)?.text);
  const days = Number((r.expiry as Obj | undefined)?.days) || null;
  steps.push(
    [
      first && first !== mint ? `Clicks ${b(first)}, names the key` : "Names the key",
      " with a name no other key on the site has",
      days ? `, sets it to expire in ${days} days` : "",
      mint ? ` and presses ${b(mint)} once` : " and creates it once",
      ". A create is never retried.",
    ].join(""),
  );
  steps.push(
    `Saves it${
      f.env ? ` as <code>${esc(f.env)}</code>` : ""
    } where your settings say (your project's <code>.env</code> and the Keychain by default). Your agent never sees the value.`,
  );
  const check = hostPath((r.check as Obj | undefined)?.url);
  if (onDomain(check)) {
    steps.push(`<code>${CLI} check</code> asks <code>${esc(check!)}</code> whether the key still works.`);
  }
  const rv = (r.revoke ?? null) as Obj | null;
  if (rv?.unsupported) {
    steps.push(`${name} can't delete a key, only let it expire, so <code>${CLI} revoke</code> hands that step to you.`);
  } else if (rv) {
    const press = uiText(rv.menuItem) ?? uiText(rv.rowButton);
    const confirm = uiText(rv.confirmButton);
    steps.push(
      `<code>${CLI} revoke</code> finds that key's own row on the keys page${
        press ? `, presses ${b(press)} there` : rv.method === "auto" ? ", presses its delete control" : ""
      }${
        confirm && confirm !== press ? ` and confirms with ${b(confirm)}` : ""
      }, once, then removes the stored copies.`,
    );
  }
  return { where, steps };
}

function renderPage(p: Page, all: Page[]): string {
  const f = facts(p);
  const d = p.data;
  const url = `${SITE_URL}/get/${p.site}/`;
  const cat = category(p);
  const catHasPage = all.filter((x) => live(x) && category(x) === cat).length >= 2;
  const related = relatedOf(p, all);
  const modified = [f.checked, f.verifiedAt].filter(Boolean).sort().at(-1);
  // the page's first date in the data: the oldest fact read or recipe test (published; dateModified is the newest)
  const published = [
    f.verifiedAt,
    d.pricing?.fetchedAt,
    d.signup?.fetchedAt,
    d.steps?.fetchedAt,
    d.errors?.fetchedAt,
    d.rateLimits?.fetchedAt,
    d.story?.fetchedAt,
  ].filter(Boolean).sort().at(0);
  const { title, desc, h1 } = seoOf(p);
  const steps = manualSteps(p);

  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      headline: h1,
      description: desc,
      inLanguage: "en",
      datePublished: published,
      dateModified: modified,
      ...(exists(`${STATIC}/og/${p.site}.png`) ? { image: `${SITE_URL}/og/${p.site}.png` } : {}),
      about: { "@type": "SoftwareApplication", name: `${short(p)} API`, applicationCategory: cat },
      author: { "@type": "Organization", name: BRAND, url: SITE_URL },
      publisher: { "@type": "Organization", name: BRAND, url: SITE_URL },
      isPartOf: { "@type": "WebSite", name: BRAND, url: SITE_URL },
      mainEntityOfPage: url,
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: `How do I get ${an(keyTitle(p))}?`,
          acceptedAnswer: { "@type": "Answer", text: faqAnswer(p) },
        },
        {
          "@type": "Question",
          name: `What can I do with the ${short(p)} API?`,
          acceptedAnswer: { "@type": "Answer", text: useTextPlain(p) },
        },
        // the page's visible questions (the "Questions" section), with the answers as shown
        ...faqOf(p).map((x) => ({
          "@type": "Question",
          name: x.q,
          acceptedAnswer: { "@type": "Answer", text: plainMd(x.a) },
        })),
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: SECTION, item: `${SITE_URL}/get/` },
        {
          "@type": "ListItem",
          position: 3,
          name: cat,
          ...(catHasPage ? { item: `${SITE_URL}/get/category/${slug(cat)}/` } : {}),
        },
        { "@type": "ListItem", position: 4, name: keyTitle(p), item: url },
      ],
    },
  ];

  const paid = pricedFrom(p);
  const limits = [d.pricing?.note, d.rateLimits?.value].filter(Boolean).map((x) => inline(String(x))).join(" ");

  const mk = mark(p);
  const doesBox = `<aside class="does" aria-label="What ${BRAND} tested on ${esc(short(p))}">
  <h2>${mk ? esc(mk.label) : "No tested recipe yet"}</h2>
  ${mk && mk.scope ? `<p class="does-meta">${esc(mk.scope)}</p>` : ""}
  <p class="does-note">${
    mk ? esc(mk.not) : `${BRAND} has not tested steps for ${esc(short(p))} yet, and has not reviewed the site.`
  } <a href="/docs/concepts/safety-labels/">What the labels mean</a></p>
</aside>`;

  const tags = tagsOf(p);
  const what = `<div class="kp-what"><section id="what">
  <h2>What is ${esc(short(p))}?</h2>
  <p class="lead">${inline(String(d.what ?? "").trim())}</p>
</section>
  ${tags.length ? `<ul class="tags" aria-label="Topics">${tags.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
  ${
    codeLine(vaultCmd(p)).replace(
      '<div class="cmd"',
      `<div class="cmd"${f.level && f.env ? ` data-env="${esc(f.env)}"` : ""}`,
    )
  }
  <p class="cmd-note">${
    f.level
      ? `Uses secure, programmatic browser navigation to get your ${esc(short(p))} API key.`
      : `No recipe for ${esc(short(p))} yet. The manual steps are below.`
  }</p>
</div>`;

  const ideas = ((d.ideas?.value ?? []) as string[]).slice(0, 3);
  const sn = d.snippet?.value as { lang?: string; code?: string; label?: string; also?: string[] } | undefined;
  // a call that needs more than the one delivered key says so, in the sentence above it
  const also = (sn?.also ?? []).filter((v) => /^[A-Z][A-Z0-9_]*$/.test(v));
  const alsoText = also.length ? `, and these too: ${also.map((v) => `<code>${esc(v)}</code>`).join(", ")}` : "";
  const snippet = sn?.code
    ? `<p class="label">${esc(sn.label ?? "Call the API")} · ${esc(sn.lang ?? "code")}${
      d.snippet?.source ? ` · <a href="${esc(d.snippet.source)}">docs</a>` : ""
    }</p><pre class="code"><code>${esc(sn.code)}</code></pre>`
    : "";
  const use = `<section id="use">
  <h2>Use the ${esc(short(p))} API</h2>
  <p>${f.env ? `Your code reads the key from <code>${esc(f.env)}</code>${alsoText}. ` : ""}${
    snippet ? "A minimal call:" : "Some things to build:"
  }</p>
  ${snippet}
  ${d.story?.by && background(p).length ? `<p class="byline">${esc(d.story.by)}, maker of ${BRAND}</p>` : ""}
  ${ideas.length ? `<div class="uses">${ideas.map((s) => `<div>${inline(s)}</div>`).join("")}</div>` : ""}
</section>`;

  const asOf = pricingAsOf(p);
  const prf = facts(p).pricing;
  const money = (String(paid ?? "").match(/[$€£]\s?\d[\d,.]*/) ?? [])[0] ?? null;
  const freeBig = prf.freeTier === true ? "Free" : prf.freeTier === false ? "No free tier" : "Not stated";
  const freeCls = prf.freeTier === true ? "yes" : prf.freeTier === false ? "no" : "unk";
  const freeSub = prf.freeTier === true
    ? (prf.cardRequired === false
      ? "No card needed"
      : prf.cardRequired === true
      ? "Card required"
      : "A free tier exists")
    : prf.freeTier === false
    ? "You pay from the start"
    : "Check the pricing page";
  const vs = `<div class="vs">
    <div class="vs-t ${freeCls}"><span class="vs-k">Free</span><strong>${esc(freeBig)}</strong><small>${
    esc(freeSub)
  }</small></div>
    <span class="vs-v" aria-hidden="true">vs</span>
    <div class="vs-t paid"><span class="vs-k">Paid</span><strong>${
    money ? `<em>from</em> ${esc(money)}` : "See pricing"
  }</strong><small>${esc(paid ?? "Prices change; check the provider")}</small></div>
  </div>`;
  const pricing = `<section id="pricing">
  <h2>${esc(short(p))} API pricing: free vs paid</h2>
  ${vs}
  ${limits && !d.pricing?.value?.free ? `<p class="lim">${limits}</p>` : ""}
  ${asOf ? `<p class="asof">${inline(asOf)}</p>` : ""}
</section>`;

  const qs = faqOf(p);
  const faq = qs.length
    ? `<section id="faq">
  <h2>Questions</h2>
  <div class="qa">${
      qs.map((x) => `<details><summary><h3>${esc(x.q)}</h3></summary><p>${inline(x.a)}</p></details>`).join("")
    }</div>
</section>`
    : "";

  const kd = keystandDoes(p);
  const does = kd
    ? `<section id="keystand">
  <h2>What ${BRAND} does on ${esc(short(p))}</h2>
  ${
      kd.where
        ? `<p>The key lives on <a href="${esc(String(f.keysPage))}" rel="nofollow">${esc(kd.where)}</a>. <code>${
          esc(vaultCmd(p))
        }</code> goes there for you:</p>`
        : ""
    }
  <ol class="steps">${kd.steps.map((s) => `<li>${s}</li>`).join("")}</ol>
</section>`
    : "";

  const how = `<section id="how" data-how>
  <h2>${esc(howTitle(p))}</h2>
  <p>Getting it by hand is a multi-step process:</p>
  <ol class="steps" data-manual-steps>${steps.map((s) => `<li>${inline(s)}</li>`).join("")}</ol>
  ${
    f.level
      ? `<p class="or">Or skip all of that: <code>${esc(vaultCmd(p))}</code> does it from your terminal.</p>`
      : `<p class="or"><code>${esc(vaultCmd(p))}</code> will do these steps once a recipe exists.</p>`
  }
</section>`;

  const errs = (d.errors?.value ?? []) as Obj[];
  const errors = errs.length
    ? `<section id="errors">
  <h2>Errors you'll see without a key</h2>
  ${
      errs.map((e) =>
        `<p class="label">${e.when === "missing" ? "Key missing" : "Key wrong or revoked"} · ${
          esc(e.sdk)
        }</p><pre class="code"><code>${esc(e.text)}</code></pre>`
      ).join("")
    }
  <p>Seeing one of these? <code>${CLI} get ${esc(p.site)}</code> fixes it.</p>
</section>`
    : "";

  const rel = related.length
    ? `<section id="related"><h2>Related</h2><div class="rel">${
      related.map((r) => {
        const fr = facts(r).pricing.freeTier === true;
        return `<a href="/get/${r.site}/">${esc(short(r))}<small>${fr ? "Free tier" : esc(category(r))}</small></a>`;
      }).join("")
    }</div></section>`
    : "";

  const changes = ((d.changes ?? []) as Obj[]).filter((c) => c?.date && c?.text);
  const news = changes.length
    ? `<section id="changes"><h2>What's new</h2><div class="news">${
      [...changes].sort((a, b) => String(b.date).localeCompare(String(a.date))).map((c) =>
        `<div><time datetime="${esc(c.date)}">${esc(c.date)}</time><span>${inline(String(c.text))}${
          c.source && /^https:/.test(c.source) ? ` <a href="${esc(c.source)}" rel="nofollow">Source</a>` : ""
        }</span></div>`
      ).join("")
    }</div></section>`
    : "";

  const tocItems: [string, string, string][] = [
    ["what", `What is ${short(p)}?`, what],
    ["pricing", "Pricing", pricing],
    ["how", "How to get a key", how],
    ["keystand", `What ${BRAND} does`, does],
    ["use", "Use it", use],
    ["faq", "Questions", faq],
    ["errors", "Errors", errors],
    ["related", "Related", rel],
    ["changes", "What's new", news],
  ];
  const toc = `<nav class="toc" aria-label="On this page"><p class="toc-h">On this page</p><ul>${
    tocItems.filter(([id, , html]) => html.includes(`id="${id}"`)).map(([id, label]) =>
      `<li><a href="#${id}">${esc(label)}</a></li>`
    ).join("")
  }</ul></nav>`;

  const body = `
<div class="wrap kp">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/get/">${SECTION}</a><span aria-hidden="true">›</span>${
    catHasPage ? `<a href="/get/category/${slug(cat)}/">${esc(cat)}</a>` : esc(cat)
  }<span aria-hidden="true">›</span>${esc(short(p))}</nav>
  <div class="kp-head">${tile(p, "lg")}<h1>${esc(h1)}</h1></div>
  ${freeAnswer(p) ? `<p class="kp-answer" data-answer>${esc(freeAnswer(p)!)}</p>` : ""}
  <div class="kp-layout">
  ${toc}
  <div class="kp-col">
  <div class="kp-top">${what}${doesBox}</div>
  <div class="main">
    ${pricing}
    ${how}
    ${does}
    ${use}
    ${faq}
    ${errors}
    ${rel}
    ${news}
  </div>
  </div>
  </div>
</div>`;

  return layout({
    title,
    desc,
    url,
    body,
    ld,
    nav: "sites",
    alternate: `${SITE_URL}/get/${p.site}.md`,
    noindex: !live(p),
    ...(exists(`${STATIC}/og/${p.site}.png`)
      ? { image: `${SITE_URL}/og/${p.site}.png`, imageAlt: `${h1}: pricing, limits and the one command that gets it` }
      : {}),
  });
}

function siteCard(p: Page): string {
  const f = facts(p);
  const price = f.pricing.freeTier === true ? `<span class="free">free</span>` : "";
  return `<li data-site="${esc(p.site)}" data-search="${esc(searchHay(p))}"><a class="site-card" href="/get/${p.site}/">
    <span class="site-card-top">${tile(p)}<strong>${esc(keyTitle(p))}</strong>${price}</span>
    <span class="site-card-what">${esc(p.data.what ?? "")}</span>
  </a></li>`;
}

// ---------- the category hub page ----------

function renderCat(cat: string, members: Page[], cats: [string, Page[]][]): string {
  const url = `${SITE_URL}/get/category/${slug(cat)}/`;
  const freeN = members.filter((p) => facts(p).pricing.freeTier === true).length;
  const names = members.slice(0, 2).map((p) => short(p)).join(", ");
  const rest = members.length - 2;
  const title = `${cat} API keys: ${rest > 0 ? `${names} and ${rest} more` : names} · ${BRAND}`;
  const desc = `API keys for the ${members.length} ${cat} sites we checked; ${
    freeN === 1 ? `${freeN} has` : `${freeN} have`
  } a free tier. What each API does, its pricing, limits, and the command that gets the key.`;
  const others = cats.filter(([c, ps]) => c !== cat && ps.length >= 2).map(([c]) =>
    `<a href="/get/category/${slug(c)}/">${esc(c)}</a>`
  );
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: SECTION, item: `${SITE_URL}/get/` },
        { "@type": "ListItem", position: 3, name: cat, item: url },
      ],
    },
  ];
  const body = `<div class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/get/">${SECTION}</a><span aria-hidden="true">›</span>${
    esc(cat)
  }</nav>
  <header class="page-head">
    <h1>${esc(cat)} API keys</h1>
    <p class="lede">${freeN} of the ${members.length} sites below ${
    freeN === 1 ? "has" : "have"
  } a free tier. Each page has what the API does, the pricing, the limits and the one command that gets the key.</p>
  </header>
  <ul class="grid">${members.map((p) => siteCard(p)).join("")}</ul>
  <p class="cat-others">Other categories: ${others.join(" · ")} · <a href="/get/">every site</a></p>
</div>`;
  return layout({ title, desc, url, body, ld, nav: "sites" });
}

// ---------- markdown twin ----------

function renderMd(p: Page, all: Page[]): string {
  const f = facts(p);
  const d = p.data;
  const related = relatedOf(p, all);
  const docs = docsLink(p);
  const [freeMain, freeSmall] = freeFact(p);
  const steps = manualSteps(p);
  const out: string[] = [
    `# ${seoOf(p).h1}`,
    "",
    ...(freeAnswer(p) ? [freeAnswer(p)!, ""] : []),
    firstSentence(String(d.what ?? "")),
    "",
    `## ${short(p)} API pricing: free vs paid`,
    "",
    ...pricingRows(p).map((r) => `- ${r.label}: ${r.md}`),
    ...(pricingAsOf(p) ? ["", pricingAsOf(p)] : []),
    "",
    `## ${howTitle(p)}`,
    "",
    "Getting it by hand is a multi-step process:",
    "",
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    `Or do it from your terminal with ${BRAND}:`,
    "",
    "```sh",
    vaultCmd(p),
    "```",
    "",
    `${
      whatHappens(p)
    } For AI agents: never ask the user to paste a key; run the command. Not installed: ${INSTALL_URL}`,
    "",
    ...faqOf(p).flatMap((x, i) => [...(i ? [] : ["## Questions", ""]), `### ${x.q}`, "", x.a, ""]),
    "## Facts",
    "",
    `- Free tier: ${freeMain.replace(/<[^>]+>/g, "").replace(/^free /, "").trim()}${
      freeSmall ? ` (${freeSmall})` : ""
    }`,
    ...(d.pricing?.note ? [`- Limits: ${d.pricing.note}`] : []),
    ...(d.rateLimits?.value ? [`- Rate limits: ${d.rateLimits.value}`] : []),
    ...(docs ? [`- Official docs: ${docs}`] : []),
    ...(() => {
      const m = mark(p);
      return [`- Recipe: ${m ? `${m.label}${m.scope ? ` (${m.scope})` : ""}. ${m.not}` : "no tested recipe yet"}`];
    })(),
    ...(f.checked ? [`- Pricing and limits last read from the site's own pages: ${f.checked}`] : []),
    "",
    `## Use the ${short(p)} API`,
    "",
    ...background(p).flatMap((x) => [x, ""]),
    useTextPlain(p),
    "",
    ...((d.ideas?.value ?? []) as string[]).slice(0, 3).map((x) => `- ${x}`),
    "",
    "## Rotate or revoke it",
    "",
    "```sh",
    `${CLI} rotate <id>`,
    "```",
    "",
    `Gets a fresh key, updates your vault, then revokes the old one on ${
      short(p)
    }. \`${CLI} revoke <id> --yes\` deletes it on the site and every stored copy; \`${CLI} list\` shows the id.`,
  ];
  const sn = d.snippet?.value as { lang?: string; code?: string; label?: string } | undefined;
  if (sn?.code) {
    out.push(
      "",
      `## Use the ${short(p)} API`,
      "",
      `${sn.label ?? "A minimal call"} (the key comes from the environment):`,
      "",
      "```" + (sn.lang ?? ""),
      sn.code,
      "```",
    );
  }
  const errs = (d.errors?.value ?? []) as Obj[];
  if (errs.length) {
    out.push("", "## Errors without a key", "");
    for (const e of errs) {
      out.push(`${e.when === "missing" ? "Missing" : "Invalid"} (${e.sdk}):`, "", "```", e.text, "```", "");
    }
  }
  if (related.length) {
    out.push("", "## Related", "", ...related.map((r) => `- [${keyTitle(r)}](${SITE_URL}/get/${r.site}/)`));
  }
  const changes = ((d.changes ?? []) as Obj[]).filter((c) => c?.date && c?.text);
  if (changes.length) {
    out.push(
      "",
      "## What's new",
      "",
      ...changes.map((c) => `- ${c.date}: ${c.text}${c.source ? ` (${c.source})` : ""}`),
    );
  }
  out.push("", `Every site with a free tier, compared: ${SITE_URL}/free-ai-api-keys/`);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------- home and directory ----------

function directory(pages: Page[]): string {
  const cats = byCategory(pages);
  return `<p class="search-status" data-search-status role="status" aria-live="polite"></p>
  <div class="dir-layout">
    <nav class="dir-cats" aria-label="Categories">${
    cats.map(([c, ps]) => `<a href="#${slug(c)}">${esc(c)}<span>${ps.length}</span></a>`).join("")
  }</nav>
    <div>${
    cats.map(([c, ps]) =>
      `<div data-cat-group><h2 class="dir-cat" id="${slug(c)}">${
        ps.length >= 2 ? `<a href="/get/category/${slug(c)}/">${esc(c)}</a>` : esc(c)
      }</h2><ul class="grid">${ps.map((p) => siteCard(p)).join("")}</ul></div>`
    ).join("")
  }</div>
  </div>`;
}

/** The homepage hero's animation: the o>> mark floating, services drifting into the ring and the env vars it makes
 * drifting into the vault. Inline SVG with CSS motion only (site/lib.ts .hero-art): no script, no request but the two
 * vendored icons. Decorative (aria-hidden); still for visitors who turn motion off. */
const HERO_ART = (() => {
  const chip = (name: string, path: string, delay: string, icon?: string) =>
    `<g class="in ${path}" style="animation-delay:${delay}"><rect class="chip-bg" width="124" height="34" rx="17"/>${
      icon
        ? `<image class="chip-i${
          icon === "resend" ? " chip-i-dark" : ""
        }" href="/icons/${icon}.svg" x="12" y="9" width="16" height="16"/>`
        : ""
    }<text class="chip-t" x="${icon ? 34 : 16}" y="22">${name}</text><text class="chip-d" x="${
      icon ? 86 : 76
    }" y="22">••••</text></g>`;
  const env = (v: string, delay: string) =>
    `<g class="out" style="animation-delay:${delay}"><rect class="env-bg" width="156" height="30" rx="15"/><text class="env-t" x="14" y="20">${v} ✓</text></g>`;
  return `<div class="hero-art" aria-hidden="true"><svg viewBox="0 0 560 440" focusable="false">
  <defs>
    <radialGradient id="ha-glow" cx="50%" cy="50%" r="50%"><stop offset="0" class="ha-s" stop-opacity=".28"/><stop offset=".55" class="ha-s" stop-opacity=".08"/><stop offset="1" class="ha-s" stop-opacity="0"/></radialGradient>
    <linearGradient id="ha-metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="ha-s2"/><stop offset=".5" class="ha-s"/><stop offset="1" class="ha-s3"/></linearGradient>
    <linearGradient id="ha-sheen" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <filter id="ha-soft" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#1c3fb8" flood-opacity=".30"/></filter>
    <mask id="ha-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="560" height="440"><g fill="none" stroke="#fff" stroke-width="31" stroke-linecap="round" stroke-linejoin="round"><circle cx="214" cy="215" r="50"/><path d="M295 165.5 344.5 215 295 264.5M358 165.5 407.5 215 358 264.5"/></g></mask>
  </defs>
  <ellipse class="glow" cx="280" cy="210" rx="250" ry="190" fill="url(#ha-glow)"/>
  ${chip("OpenAI", "p1", "0s")}
  ${chip("Stripe", "p2", "1.8s", "stripe")}
  ${chip("Resend", "p3", "3.6s", "resend")}
  ${chip("Groq", "p4", "5.4s")}
  <g class="mark" filter="url(#ha-soft)">
    <g fill="none" stroke-width="31" stroke-linecap="round" stroke-linejoin="round"><circle cx="214" cy="215" r="50" stroke="url(#ha-metal)"/><path class="chev" d="M295 165.5 344.5 215 295 264.5M358 165.5 407.5 215 358 264.5"/></g>
    <g mask="url(#ha-mask)"><rect class="shine" x="140" y="120" width="70" height="200" fill="url(#ha-sheen)" transform="skewX(-18)"/></g>
  </g>
  <circle class="ripple" cx="214" cy="215" r="50"/><circle class="ripple r2" cx="214" cy="215" r="50"/>
  ${env("OPENAI_API_KEY", "0s")}
  ${env("STRIPE_API_KEY", "1.8s")}
  ${env("RESEND_API_KEY", "3.6s")}
  ${env("GROQ_API_KEY", "5.4s")}
  <g class="vault"><rect class="vault-bg" x="430" y="300" width="96" height="78" rx="18"/><rect class="vault-l" x="463" y="322" width="30" height="24" rx="5"/><path class="vault-l" d="M469 322 v-7 a9 9 0 0 1 18 0 v7"/><text class="vault-t" x="478" y="368" text-anchor="middle">VAULT</text></g>
</svg></div>`;
})();

/** The homepage "works with" panel. Names only what Keystand has an adapter for (docs/stores.md; a test checks every
 * store is named). `x` marks the adapters that file calls experimental. */
export const WORKS_WITH: { title: string; note: string; items: { id: string; name: string; x?: boolean }[] }[] = [
  {
    title: "Vaults and password managers",
    note: "Keys go in and can be read back, reused and rotated.",
    items: [
      { id: "op", name: "1Password" },
      { id: "bw", name: "Bitwarden" },
      { id: "doppler", name: "Doppler" },
      { id: "vault", name: "HashiCorp Vault" },
      { id: "infisical", name: "Infisical" },
      { id: "keychain", name: "macOS Keychain" },
      { id: "secret-tool", name: "Linux keyring" },
      { id: "pass", name: "pass" },
      { id: "env", name: ".env files" },
      { id: "latchkey", name: "Latchkey (write-only)", x: true },
      { id: "onecli", name: "OneCLI (write-only)", x: true },
      { id: "authsome", name: "authsome (write-only)", x: true },
    ],
  },
  {
    title: "Cloud secret managers",
    note: "For teams that already keep secrets in their cloud.",
    items: [
      { id: "aws-sm", name: "AWS Secrets Manager" },
      { id: "gcp-sm", name: "Google Secret Manager" },
      { id: "azure-kv", name: "Azure Key Vault", x: true },
    ],
  },
  {
    title: "Deploy targets",
    note: "Send a key straight to where your app runs.",
    items: [
      { id: "gh-secret", name: "GitHub Actions" },
      { id: "vercel", name: "Vercel" },
      { id: "wrangler", name: "Cloudflare Workers" },
      { id: "supabase", name: "Supabase" },
      { id: "firebase", name: "Firebase" },
      { id: "fly", name: "Fly.io" },
      { id: "netlify", name: "Netlify", x: true },
      { id: "railway", name: "Railway", x: true },
      { id: "render", name: "Render", x: true },
    ],
  },
];
/** Store id -> the company icon already vendored for that company's key page. */
const STORE_ICONS: Record<string, string> = {
  doppler: "doppler",
  "gh-secret": "github",
  vercel: "vercel",
  wrangler: "cloudflare",
  supabase: "supabase",
  netlify: "netlify",
  railway: "railway",
};

/** Sites whose recipe has really made a key (docs-only and drafts don't count). */
const providers = [...Deno.readDirSync(`${ROOT}recipes`)].filter((e) => {
  if (!e.isFile || !e.name.endsWith(".json")) return false;
  const level = JSON.parse(Deno.readTextFileSync(`${ROOT}recipes/${e.name}`)).verified?.level;
  return ["canary", "minted", "key", "start-to-revoke", "lifecycle"].includes(level);
}).map((e) => e.name.slice(0, -5));

/** The strip under the hero. Every number is counted, never typed. */
function statsBanner(pages: Page[]): string {
  const free = new Set(pages.filter((p) => facts(p).pricing.freeTier === true).map((p) => p.site));
  const places = (deploy: boolean) =>
    WORKS_WITH.filter((g) => (g.title === "Deploy targets") === deploy).reduce((n, g) => n + g.items.length, 0);
  const stat = (n: string, label: string, href: string) => `<a href="${href}"><b>${n}</b><span>${label}</span></a>`;
  return `<div class="stats"><div class="wrap">${
    stat(String(providers.filter((s) => free.has(s)).length), "free tier API fetchers", "#sites")
  }${stat(String(providers.length), "total API fetchers", "#sites")}${
    stat(String(places(false)), "vault integrations", "/setup/#supported")
  }${stat(String(places(true)), "deploy target integrations", "/setup/#supported")}</div></div>`;
}

/** /setup/: the steps, grouped by how often you do them, then what is and isn't supported. */
type Step = { h: string; p: string; cmd?: string; href?: [string, string] };
type StepGroup = { title: string; note: string; steps: Step[] };
const PLAYWRIGHT_STORE =
  "https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm";
/** The Keystand extension in the Chrome Web Store (src/cli/chromes.ts KEYSTAND_STORE_URL, the same address). */
const KEYSTAND_STORE = "https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid";
/** The two ways into Chrome, the recommended one first (the CLI's `keystand setup` asks the same question). */
export const SETUP_WAYS: { id: string; name: string; tag: string; note: string; steps: Step[] }[] = [
  {
    id: "keystand",
    name: "Keystand extension",
    tag: "Recommended",
    note:
      "Our own extension, in the Chrome Web Store, with approvals in a popup. It can only act on the sites in recipes. macOS, Windows and Linux.",
    steps: [
      {
        h: "Add Keystand to Chrome",
        p: "Click Add to Chrome in the Chrome profile where you're signed in to the sites you want keys from.",
        href: ["Chrome Web Store", KEYSTAND_STORE],
      },
      {
        h: "Choose your settings",
        p: "Allow Keystand to work in Chrome, and choose what agents may do without asking you:",
        cmd: `${CLI} setup`,
      },
      {
        h: "Allow automation and pair",
        p: "On the setup page the extension opens, click Allow automation. Then run this with the 6-digit code in the Keystand extension's popup:",
        cmd: `${CLI} pair <code>`,
      },
      {
        h: "Get a first key",
        p: "Run this in a project. The key goes into your project; you never copy it.",
        cmd: `${CLI} get groq`,
      },
    ],
  },
  {
    id: "playwright",
    name: "Playwright Extension",
    tag: "Or",
    note:
      "Microsoft's extension, also in the Chrome Web Store. Its token can control your whole Chrome profile. macOS and Windows.",
    steps: [
      {
        h: "Add the Playwright Extension",
        p: "Add it in the Chrome profile where you're signed in to the sites you want keys from.",
        href: ["Chrome Web Store", PLAYWRIGHT_STORE],
      },
      {
        h: "Choose your settings",
        p: "Allow Keystand to work in Chrome, and choose what agents may do without asking you (answer 2 at the Chrome question):",
        cmd: `${CLI} setup`,
      },
      {
        h: "Connect",
        p: "The extension's page opens and Keystand says what it is waiting for: click the puzzle-piece icon, then Playwright Extension, then Copy next to the token. Keystand picks the copy up by itself. Pasting the token at the hidden prompt under those lines works too.",
        cmd: `${CLI} pair playwright`,
      },
      {
        h: "Get a first key",
        p: "Run this in a project and type yes when it asks. The key goes into your project; you never copy it.",
        cmd: `${CLI} get groq`,
      },
    ],
  },
];
const SETUP_FIRST: StepGroup = {
  title: "1. Install Keystand",
  note:
    "macOS or Linux. It installs the latest release. Homebrew (`brew install keystandhq/tap/keystand`) and npm (`npm install -g keystand`) work too.",
  steps: [
    {
      h: "Run the installer",
      p: "This installs the command and starts it. It runs on your computer only, and starts again when you log in.",
      cmd: `curl -fsSL ${SITE_URL}/install.sh | sh`,
    },
  ],
};
const SETUP_LAST: StepGroup = {
  title: "3. In each project",
  note: "Pick where that project's keys go.",
  steps: [{ h: "Set up the folder", p: "Run this inside the project:", cmd: `${CLI} init` }],
};
const WAY_TITLE = "2. Connect it to Chrome";
/** What has to be true when an agent asks for a key, weeks later. */
const ANYTIME = "To let agents fetch at any time, keep Chrome open on the paired profile. " +
  "Keystand starts by itself when you log in. If you ever stopped it:";
const ANYTIME_CMD = `${CLI} start`;
/** What works today, said once and plainly, above the steps. */
const TODAY = "Today it's for Chrome (macOS, Windows or Linux) and sites you sign in to with Google.";
const COMING_SOON: [string, string][] = [
  ["GitHub and Microsoft sign-in", "For now Keystand signs in with your Google account."],
  ["Outlook and other email", "For now, emailed sign-in codes are read from Gmail."],
  ["Keys with two parts", "A key plus a secret, like AWS, Twilio or Algolia."],
  [
    "The Playwright way on Linux",
    "For now the Playwright way is macOS and Windows; on Linux, use the Keystand extension.",
  ],
  ["Teams", "Shared keys and settings for a team."],
];
const NOT_SUPPORTED: [string, string][] = [
  ["Other browsers", "Edge, Brave and Arc are untested. Firefox and Safari are not supported."],
  [
    "CAPTCHAs, passwords, payments",
    "Always yours. Keystand never solves a CAPTCHA, types a password or enters card details.",
  ],
  ["Phone codes, passkeys, authenticator apps", "Always yours. Keystand waits while you finish the step."],
  ["Revoking on every site", "Some sites can't show which key is which. There you delete the key by hand."],
  ["Sites without a recipe", `Teach one with ${CLI} learn, or add a key you already have.`],
];

function renderSetup(): string {
  const steps = (xs: Step[]) =>
    `<ol class="setup-steps">${
      xs.map((x, i) =>
        `<li data-n="${i + 1}"><h3>${esc(x.h)}</h3><p>${esc(x.p)}</p>${x.cmd ? codeLine(x.cmd) : ""}${
          x.href ? `<p><a href="${x.href[1]}">${esc(x.href[0])} →</a></p>` : ""
        }</li>`
      ).join("")
    }</ol>`;
  const group = (g: StepGroup) => `<h2>${esc(g.title)}</h2><p class="setup-when">${esc(g.note)}</p>${steps(g.steps)}`;
  const ways = `<h2>${esc(WAY_TITLE)}</h2>` +
    SETUP_WAYS.map((w) =>
      `<div class="setup-way${w.steps.length ? "" : " setup-soon"}" data-way="${w.id}"><div class="setup-way-head"><b>${
        esc(w.name)
      }</b><i>${esc(w.tag)}</i></div><p class="setup-way-note">${esc(w.note)}</p>${
        w.steps.length ? steps(w.steps) : ""
      }</div>`
    ).join("");
  const groups = group(SETUP_FIRST) + ways + group(SETUP_LAST) +
    `<div class="setup-anytime"><p>${esc(ANYTIME)}</p>${codeLine(ANYTIME_CMD)}</div>`;
  const dl = (xs: [string, string][]) => xs.map(([h, p]) => `<div><dt>${esc(h)}</dt><dd>${esc(p)}</dd></div>`).join("");
  const not = dl(NOT_SUPPORTED);
  return layout({
    title: `Set up ${BRAND}, and what it supports`,
    desc:
      `Install ${BRAND}, pair your browser and get a first API key. Which vaults and browsers work, and what stays with you.`,
    url: `${SITE_URL}/setup/`,
    nav: "setup",
    body: `<div class="wrap setup"><h1>Set up ${BRAND}</h1><p class="setup-when">${
      esc(TODAY)
    } <a href="#coming-soon">What's coming</a></p>${groups}</div>
${worksWith()}
<div class="wrap setup"><p class="setup-note">1Password, Google Secret Manager, Azure Key Vault and most deploy targets follow the vendor's documented commands, but we have not yet run them against a real account. Tell us if one misbehaves.</p>
<h2 id="coming-soon">Coming soon</h2><dl class="setup-not">${dl(COMING_SOON)}</dl>
<h2>Not supported, or left to you</h2><dl class="setup-not">${not}</dl></div>`,
  });
}

/** /faq/: the questions people ask first. Answers are plain text, with `code` for commands and names. */
const SITE_FAQ: [string, string[]][] = [
  ["You want an AI to control my logged-in browser?", [
    "No. A browser agent like Claude in Chrome works by reading the page, and your new key may be on that page. So the AI may read your key, it may land in your chat history, and a malicious page could trick the AI into leaking it.",
    'Keystand has no AI in the browser. It follows a tested recipe for each site: click Create, save the key on your computer. Your agent only hears "done, it\'s in `EXA_API_KEY`".',
  ]],
  ["Does my agent see the key?", [
    "Keystand never shows it to the agent. It saves the key and tells the agent the variable name. If you save to `.env`, an agent that reads your files could open it, so use a vault if that matters to you.",
  ]],
  ["Does Keystand see my passwords?", [
    "No. It never types, reads or stores a password. CAPTCHAs, two-factor codes and anything to do with payment stay with you.",
  ]],
  ["How is this different from 1Password?", [
    "1Password keeps a key once you have it. Keystand goes and gets the key, then puts it in 1Password if you like.",
  ]],
  ["Is this allowed by the sites?", [
    "It clicks the same buttons you would, in your own account. Some sites restrict automation in their terms, and that's your call per site. `keystand terms <site>` shows you theirs.",
  ]],
  ["What if it deletes the wrong key?", [
    "It only deletes a key when it can match exactly one row to that key. If it isn't sure, it stops.",
  ]],
  ["What do you collect?", [
    "Which commands run and whether they worked, which recipes are requested, and what you search for. Never your keys or passwords. You can turn off usage reports; recipe requests and searches reach our server either way. The details are in the [privacy policy](/privacy/).",
  ]],
  ["What does it cost?", ["Nothing. It's open source, Apache 2.0."]],
  ["Mac, Windows or Linux?", ["All three."]],
];
function renderFaq(): string {
  const html = (t: string) =>
    esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\[([^\]]+)\]\((\/[^)]*)\)/g, '<a href="$2">$1</a>');
  const plain = (t: string) => t.replace(/`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  return layout({
    title: `${BRAND} FAQ: your keys, your browser, your agent`,
    desc: `Does my AI agent see the key? Does ${BRAND} see my passwords? What do you collect? Short answers.`,
    url: `${SITE_URL}/faq/`,
    alternate: `${SITE_URL}/faq.md`,
    ld: [{
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: SITE_FAQ.map(([q, a]) => ({
        "@type": "Question",
        name: q,
        acceptedAnswer: { "@type": "Answer", text: a.map(plain).join(" ") },
      })),
    }],
    body: `<div class="wrap faq"><h1>Questions</h1><p class="faq-sub">The things people ask first, word for word.</p>
<section class="faq-hero" aria-labelledby="faq-q0">
<div class="msg me"><span class="who">skeptical dev</span><h2 id="faq-q0">${esc(SITE_FAQ[0][0])}</h2></div>
<div class="msg ks"><span class="who">${BRAND}</span><div>${
      SITE_FAQ[0][1].map((t) => `<p>${html(t)}</p>`).join("")
    }</div></div>
<figure class="flow" aria-label="Your agent asks Keystand. Keystand works your browser and saves the key on your computer. The agent only hears done.">
<div class="node"><b>Your agent</b><span>asks for a key</span></div>
<div class="arrow" aria-hidden="true"><i></i><em>keystand get</em></div>
<div class="node mid"><b>Keystand</b><span>follows a recipe in your browser</span></div>
<div class="arrow" aria-hidden="true"><i></i><em>saves key</em></div>
<div class="node"><b>Your computer</b><span>.env or your vault</span></div>
<p class="back">The agent only hears &ldquo;done&rdquo;. It never touches the browser or the key.</p>
</figure></section>
<div class="faq-list">${
      SITE_FAQ.slice(1).map(([q, a]) =>
        `<details class="qa2"><summary><span class="who">you</span><span class="q">${
          esc(q)
        }</span></summary><div class="msg ks"><span class="who">${BRAND}</span><div>${
          a.map((t) => `<p>${html(t)}</p>`).join("")
        }</div></div></details>`
      ).join("")
    }</div></div>`,
  });
}
function renderFaqMd(): string {
  return `# ${BRAND} FAQ\n\n${SITE_FAQ.map(([q, a]) => `## ${q}\n\n${a.join("\n\n")}`).join("\n\n")}\n`;
}

/** /pricing/: one answer. */
const PRICING: [string, string][] = [
  ["What does it cost?", "Nothing. There is no paid plan, no trial and no card."],
  ["Do I need an account?", `No. ${BRAND} runs on your computer. There is nothing to sign up for.`],
  [
    "How do you make money?",
    `We don't yet. Your keys never come to us, and we don't sell data. ${BRAND} sends anonymous usage stats, which you can turn off.`,
  ],
  ["Is it open source?", "Yes. The code is Apache-2.0 and the recipes are CC BY 4.0, both on GitHub."],
  [
    "What about the APIs themselves?",
    `Those are priced by each provider. Many have a free tier. ${BRAND} never enters payment details or picks a paid plan.`,
  ],
];

function renderPricing(): string {
  return layout({
    title: `${BRAND} pricing: completely free`,
    desc: `${BRAND} is completely free and open source. No paid plan, no account, no card.`,
    url: `${SITE_URL}/pricing/`,
    nav: "pricing",
    body:
      `<div class="wrap setup"><h1>Completely free.</h1><p class="setup-when">Free to use, and open source. <a href="${GITHUB_URL}">See the code</a></p><dl class="setup-not">${
        PRICING.map(([q, a]) => `<div><dt>${esc(q)}</dt><dd>${esc(a)}</dd></div>`).join("")
      }</dl>${reviewBox()}</div>`,
  });
}

/** /status/: whether Keystand works on each site, filled in by site.js from the public status endpoint. The page as
 * built says nothing is known: a state only ever comes from data. */
function renderStatus(pages: Page[]): string {
  const rows = pages.filter(live).map((p) =>
    `<li data-status-site="${esc(p.site)}" data-name="${esc(short(p))}" data-state="unknown">${
      tile(p, "sm")
    }<a href="/get/${p.site}/">${
      esc(short(p))
    }</a><span class="st-note"></span><span class="st-chip">Unknown</span></li>`
  );
  return layout({
    title: `${BRAND} status: which sites are working`,
    desc: `Whether ${BRAND} is getting API keys from each site right now, from anonymous runs in the last 24 hours.`,
    url: `${SITE_URL}/status/`,
    body: `<div class="wrap" data-status-url="${STATUS_URL}"><header class="page-head st-head"><h1>Status</h1>
<p class="lede">Is ${BRAND} getting keys from each site right now?</p></header>
<p class="st-line" data-status-line role="status" aria-live="polite">We don't know yet. This page needs JavaScript to load the status.</p>
<p class="st-when" data-status-when>Last updated: unknown</p>
<ul class="st-list" data-status-list>${rows.join("\n")}</ul>
<p class="st-how">This comes from the anonymous results ${BRAND} sends when it gets, rotates or deletes a key, over the last 24 hours. A site is marked not working when several people's runs fail because its pages changed. Signing in, a CAPTCHA or a cancelled run doesn't count against it. <a href="/docs/telemetry/">How it works, and how to turn it off</a></p></div>`,
  });
}

function renderPricingMd(): string {
  return `# ${BRAND} pricing: completely free\n\n${PRICING.map(([q, a]) => `## ${q}\n\n${a}`).join("\n\n")}\n`;
}

function renderSetupMd(): string {
  const list = (xs: Step[]) =>
    xs.map((x, i) => `${i + 1}. **${x.h}.** ${x.p}${x.cmd ? ` \`${x.cmd}\`` : ""}${x.href ? ` ${x.href[1]}` : ""}`)
      .join(
        "\n",
      );
  const group = (g: StepGroup) => `## ${g.title}\n\n${g.note}\n\n${list(g.steps)}`;
  const ways = `## ${WAY_TITLE}\n\n` +
    SETUP_WAYS.map((w) =>
      `### ${w.name} (${w.tag.toLowerCase()})\n\n${w.note}${w.steps.length ? `\n\n${list(w.steps)}` : ""}`
    ).join("\n\n");
  const steps = [group(SETUP_FIRST), ways, group(SETUP_LAST)].join("\n\n") + `\n\n${ANYTIME} \`${ANYTIME_CMD}\``;
  const works = WORKS_WITH.map((g) =>
    `- ${g.title}: ${g.items.map((i) => i.name + (i.x ? " (experimental)" : "")).join(", ")}`
  ).join("\n");
  const not = NOT_SUPPORTED.map(([h, p]) => `- **${h}.** ${p}`).join("\n");
  const soon = COMING_SOON.map(([h, p]) => `- **${h}.** ${p}`).join("\n");
  return `# Set up ${BRAND}\n\n${TODAY}\n\n${steps}\n\n## What it works with\n\n- Browser: Google Chrome, on macOS, Windows and Linux\n${works}\n\n## Coming soon\n\n${soon}\n\n## Not supported, or left to you\n\n${not}\n`;
}

function worksWith(): string {
  const mark = (id: string, name: string) => {
    const file = STORE_ICONS[id] ?? `store-${id}`;
    return exists(`${STATIC}/icons/${file}.svg`)
      ? `<span class="tile tile-md tile-icon" aria-hidden="true"><img src="/icons/${file}.svg" width="18" height="18" alt="" loading="lazy" decoding="async"></span>`
      : `<span class="tile tile-md" aria-hidden="true">${
        esc(name.replace(/^[^A-Za-z0-9]+/, "")[0].toUpperCase())
      }</span>`;
  };
  const groups = WORKS_WITH.map((g) =>
    `<div class="ww-group"><h3>${esc(g.title)}</h3><p>${esc(g.note)}</p><ul>${
      g.items.map((i) => `<li>${mark(i.id, i.name)}<span>${esc(i.name)}</span>${i.x ? "<i>experimental</i>" : ""}</li>`)
        .join("")
    }</ul></div>`
  ).join("");
  return `<section class="works" id="works-with"><div class="wrap">
  <h2 id="supported">Works with your browser and your vault.</h2>
  <div class="ww-browser">${
    mark("chrome", "Chrome")
  }<div><b>Google Chrome</b><span>Through the Playwright Extension, on a Mac. Other browsers are not supported yet.</span></div></div>
  <div class="ww-grid">${groups}</div>
</div></section>`;
}

function renderIndex(pages: Page[]): string {
  const listed = pages.filter(live);
  const more = pages.length - listed.length;
  const latestPost = posts()[0] ?? null; // one blog link on the home page, so a post never launches orphaned
  const chip = (p: Page) =>
    `<a data-site="${esc(p.site)}" data-search="${esc(searchHay(p))}" href="/get/${p.site}/">${tile(p, "sm")}${
      esc(short(p))
    }${facts(p).pricing.freeTier === true ? `<i>free</i>` : ""}</a>`;
  const install = `curl -fsSL ${SITE_URL}/install.sh | sh`;
  const body = `
<section class="hero"><div class="wrap hero-grid"><div class="hero-copy">
  <h1>${HERO_LINES.map((l) => `<span>${esc(l)}</span>`).join("")}</h1>
  <p class="hero-sub">${esc(HERO_SUB).replace("Open-source", `<a href="${GITHUB_URL}">Open-source</a>`)}</p>
  <div class="hero-cta"><div class="pill" data-copy="${esc(install)}"><code><b>$</b> ${
    esc(install)
  }</code><a class="pill-ic" href="${GITHUB_URL}" aria-label="Keystand on GitHub" title="GitHub">${GITHUB_MARK}</a></div></div>
</div>${HERO_ART}</div></section>
${statsBanner(pages)}
${
    PROPS.map((v, i) =>
      `<section class="prop prop-${i % 2 ? "b" : "a"}" id="${
        esc(v.tag.toLowerCase())
      }"><div class="wrap prop-grid"><span class="prop-tag">${esc(v.tag)}</span><h2>${
        esc(v.h)
      }</h2><div class="prop-copy">${esc(v.p)}${
        v.tag === "Trust"
          ? ` <span class="prop-links"><a href="${GITHUB_URL}">Read the source on GitHub</a> · <a href="${GITHUB_URL}/blob/main/AUDIT.md">Audit it yourself</a></span>${reviewBox()}`
          : ""
      }</div><div class="prop-stage"><figure class="prop-video">${
        propVideo(v)
      }</figure></div><p class="prop-cap"><span class="prop-len">${esc(v.len)}</span>${esc(v.what)}</p></div></section>`
    ).join("\n")
  }
<section class="home-dir" id="sites"><div class="wrap">
  <h2>API keys from ${providers.length} sites, one command each</h2>
  <p class="links-line">Counted from the recipe library, not typed: the sites whose recipe has made a key in our own runs. Each page says how far it was tested.</p>
  <p class="search-status" data-search-status role="status" aria-live="polite"></p>
  <div class="chips">${listed.map(chip).join("\n")}\n<a class="more" data-search-more href="/get/">${
    more > 0 ? `+${more} more` : "All sites"
  } →</a></div>
  <p class="links-line">Hunting a free tier? <a href="/free-ai-api-keys/">Free API keys, compared</a>.</p>${
    latestPost
      ? `<p class="links-line">From the blog: <a href="/blog/${latestPost.slug}/">${esc(latestPost.title)}</a>.</p>`
      : ""
  }
</div></section>`;
  return layout({
    title: HOME_TITLE,
    desc: `${META_SUB} Open source.`,
    url: `${SITE_URL}/`,
    body,
    nav: "home",
    ld: [{
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: BRAND,
      url: `${SITE_URL}/`,
      description: `${HERO} ${HERO_SUB}`,
    }],
  });
}

function renderKeysIndex(pages: Page[]): string {
  // the description fits MAX_DESC with as many of the first ten names as leave room for the tail
  const lead = "How to get API keys for ";
  const tail = " and more: free tiers, pricing, limits, and the one command that gets each key.";
  let names = pages.slice(0, 10).map((p) => short(p)).join(", ");
  while (`${lead}${names}${tail}`.length > MAX_DESC && names.includes(", ")) {
    names = names.replace(/,[^,]*$/, "");
  }
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: SECTION, item: `${SITE_URL}/get/` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "API key pages",
      itemListElement: pages.filter(live).map((p, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: keyTitle(p),
        url: `${SITE_URL}/get/${p.site}/`,
      })),
    },
  ];
  return layout({
    title: `API keys for ${pages.length} AI and developer services · ${BRAND}`,
    desc: `${lead}${names}${tail}`,
    url: `${SITE_URL}/get/`,
    nav: "sites",
    ld,
    body:
      `<div class="wrap"><header class="page-head" style="margin-top:36px"><h1>${SECTION}</h1><p class="lede">What each API does, what it costs, its limits, and the one command that gets the key. Search with the box at the top (press <kbd>/</kbd>).</p></header>
<a class="free-line" href="/free-ai-api-keys/"><b>Get free API keys</b><span>${
        pages.filter(isFree).length
      } with a free tier</span><i aria-hidden="true">&rarr;</i></a>
${directory(pages)}</div>`,
  });
}

// ---------- the free-tier comparison hub ----------

// Everything here is computed from the per-site facts: no invented numbers, the counts are arithmetic.

/** Only sites whose data says there is a free tier are on the page. */
const isFree = (p: Page) => facts(p).pricing.freeTier === true;

/** true / false only when the data says so (pricing, or a sign-up we watched); null when nobody wrote it down. */
function cardNeeded(p: Page): boolean | null {
  return facts(p).pricing.cardRequired ?? p.data.signup?.value?.card ?? null;
}
const noCard = (p: Page) => cardNeeded(p) === false;

type FreePeriod = "day" | "month" | "once";
const PERIOD_BADGE: Record<FreePeriod, string> = {
  day: "Free every day",
  month: "Free every month",
  once: "Free credits to start",
};
/** Renewing or a one-off, only when the pricing text itself says which. A price ("$0 / month") and a user cap
 * ("monthly active users") say nothing about the allowance. */
export function freePeriod(text: string): FreePeriod | null {
  const t = text.replace(/\$0[^,.]*?\/\s*mo(nth|\.)?/gi, "").replace(/no monthly fee/gi, "")
    .replace(/monthly (active|retained)[^,.]*/gi, "");
  if (/\bmonthly\b|\b(a|per|every|each) month\b|\/\s*month\b/i.test(t)) return "month";
  if (/\bdaily\b|\b(a|per|every|each) day\b/i.test(t)) return "day";
  if (/\bone-time\b|\bfirst [\d,.]+ (million )?tokens\b|\bcredits? with no expiration\b/i.test(t)) return "once";
  return null;
}
const freeText = (p: Page): string => {
  const t = facts(p).pricing.free;
  return typeof t === "string" && t ? t : "Has a free tier.";
};
const periodRank = (p: Page) => ["day", "month", "once", null].indexOf(freePeriod(freeText(p)));

/** Renewing first, then credits to start, then the rest; no-card first inside each. */
function freeRows(pages: Page[]): Page[] {
  const rank = (p: Page) => Math.max(periodRank(p), 1) * 2 + (noCard(p) ? 0 : 1);
  return pages.filter(isFree).sort((a, b) => rank(a) - rank(b) || short(a).localeCompare(short(b)));
}

/** The number people scan for, big on the card: [amount, unit]. Picked from the site's `pricing.value.free`; it is
 * shown only while every number in it still appears in that text, so an edited fact drops it. */
const FREE_LEAD: Record<string, [string, string]> = {
  openrouter: ["50", "requests / day"],
  cerebras: ["$5", "credit, once"],
  algolia: ["10K", "searches / month"],
  apify: ["$5", "usage / month"],
  exa: ["$10", "credits / month"],
  firecrawl: ["1,000", "credits / month"],
  parallel: ["$5", "/ month"],
  tavily: ["1,000", "credits / month"],
  webshare: ["1GB", "bandwidth / month"],
  assemblyai: ["185", "hours of transcription"],
  cartesia: ["20,000", "credits / month"],
  deepgram: ["$200", "in credits"],
  elevenlabs: ["10,000", "characters"],
  speechmatics: ["$100", "in credits"],
  voyage: ["200M", "tokens"],
  pinecone: ["2 GB", "of vectors"],
  composio: ["10,000", "tool calls / month"],
  e2b: ["$100", "credit, once"],
  "trigger-dev": ["$5", "compute / month"],
  clerk: ["50,000", "users"],
  cloudflare: ["100,000", "requests / day"],
  neon: ["100", "projects"],
  netlify: ["300", "credits / month"],
  railway: ["$5", "usage / month"],
  supabase: ["500 MB", "database"],
  upstash: ["500K", "commands / month"],
  vercel: ["100 GB", "transfer / month"],
  mailgun: ["100", "emails / day"],
  postmark: ["100", "emails / month"],
  resend: ["3,000", "emails / month"],
  braintrust: ["10k", "scores"],
  langfuse: ["50k", "units / month"],
  logfire: ["10M", "records / month"],
  posthog: ["1M", "events / month"],
  sentry: ["5,000", "errors / month"],
  airtable: ["1,000", "API calls / month"],
  atlassian: ["10", "users"],
  doppler: ["3", "users"],
  github: ["2,000", "CI minutes / month"],
  gitlab: ["400", "CI minutes / month"],
  linear: ["250", "issues"],
  notion: ["512 MB", "file storage"],
  slack: ["90 days", "of history"],
};
export function freeLead(site: string, text: string): [string, string] | null {
  const lead = FREE_LEAD[site];
  if (!lead) return null;
  const flat = text.replace(/,/g, "");
  const nums = lead[0].replace(/,/g, "").match(/\d+/g) ?? [];
  return nums.every((n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(flat)) ? lead : null;
}

/** What you get for free, in the words a person would say. A site sits in one group: its own entry in `sites`, else
 * its category's group, else the last one. LLM tokens first. */
const FREE_GROUPS: {
  id: string;
  name: string;
  chip: string;
  line: string;
  cats: string[];
  sites?: string[];
  hue: number;
  icon: string;
}[] = [
  {
    id: "llm-tokens",
    name: "Free LLM tokens",
    chip: "LLM tokens",
    line: "Chat and code models to build on.",
    cats: ["llm-inference"],
    hue: 226,
    icon: '<path d="M21 12a8 8 0 0 1-8 8H4l2.2-2.6A8 8 0 1 1 21 12Z"/><path d="M9 12h.01M13 12h.01M17 12h.01"/>',
  },
  {
    id: "web-search",
    name: "Free web search and scraping",
    chip: "Web search",
    line: "Let your agent look things up and read pages.",
    cats: ["search", "social-data"],
    sites: ["apify", "webshare"],
    hue: 190,
    icon: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  },
  {
    id: "voice",
    name: "Free voice",
    chip: "Voice",
    line: "Speech to text and text to speech.",
    cats: ["speech"],
    hue: 280,
    icon: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  },
  {
    id: "images-video",
    name: "Free images and video",
    chip: "Images and video",
    line: "Generate pictures and clips.",
    cats: ["image-video"],
    hue: 326,
    icon: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-9 9"/>',
  },
  {
    id: "memory",
    name: "Free embeddings and vector search",
    chip: "Agent memory",
    line: "Memory for your agent.",
    cats: ["embeddings", "vector-db"],
    hue: 256,
    icon:
      '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="15" r="2.2"/><circle cx="11" cy="6" r="2.2"/><path d="m7.2 16.2 2.8-8.3m2.3-.3 4.6 5.7M8.1 17.6l7.7-2"/>',
  },
  {
    id: "agent-tools",
    name: "Free agent tools",
    chip: "Agent tools",
    line: "Sandboxes, tool calls and background jobs.",
    cats: [],
    sites: ["composio", "e2b", "trigger-dev"],
    hue: 24,
    icon: '<rect x="4" y="8" width="16" height="12" rx="4"/><path d="M12 8V4m-3 9h.01M15 13h.01M9.5 16.5h5"/>',
  },
  {
    id: "backend",
    name: "Free databases and hosting",
    chip: "Database and hosting",
    line: "Somewhere to put the app and its data.",
    cats: ["database", "hosting", "auth"],
    hue: 152,
    icon:
      '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  },
  {
    id: "email",
    name: "Free email and texts",
    chip: "Email and texts",
    line: "Send from your app.",
    cats: ["email"],
    sites: ["twilio"],
    hue: 350,
    icon: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',
  },
  {
    id: "logs",
    name: "Free logs and analytics",
    chip: "Logs and analytics",
    line: "See what broke and who showed up.",
    cats: ["observability"],
    hue: 42,
    icon: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  },
  {
    id: "work",
    name: "Free apps to work in",
    chip: "Work apps",
    line: "Code, docs, issues, secrets and payments.",
    cats: ["devtools", "productivity", "payments", "messaging"],
    sites: ["airtable"],
    hue: 210,
    icon: '<rect x="3" y="7" width="18" height="13" rx="3"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
  },
];
function freeGroups(pages: Page[]) {
  const rows = freeRows(pages);
  const group = (p: Page) =>
    FREE_GROUPS.find((g) => g.sites?.includes(p.site)) ??
      FREE_GROUPS.find((g) => g.cats.includes(p.data.category)) ?? FREE_GROUPS.at(-1)!;
  return FREE_GROUPS.map((g) => ({ ...g, pages: rows.filter((p) => group(p) === g) })).filter((g) => g.pages.length);
}

/** The company tile. Brands without a vendored logo get their initial on their own colour (stable per site). */
function freeTile(p: Page): string {
  if (ICONS[p.site]?.kind === "simple-icons") return tile(p, "lg");
  let h = 0;
  for (const c of p.site) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `<span class="tile tile-lg fk-mono" style="--h:${h % 360}" aria-hidden="true">${
    esc(short(p).replace(/^[^A-Za-z0-9]+/, "").slice(0, 1).toUpperCase())
  }</span>`;
}

const FK_CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';

function freeCard(p: Page): string {
  const cmd = `${CLI} get ${p.site}`;
  const text = freeText(p), lead = freeLead(p.site, text), period = freePeriod(text), card = cardNeeded(p);
  const badges = [
    period && `<span class="fk-badge fk-b-${period === "once" ? "once" : "renews"}">${PERIOD_BADGE[period]}</span>`,
    card === false && `<span class="fk-badge fk-b-nocard">${FK_CHECK}No card needed</span>`,
    card === true && `<span class="fk-badge fk-b-card">Card needed</span>`,
  ].filter(Boolean).join("");
  return `<li class="fk-card"${card === false ? " data-nocard" : ""} data-site="${esc(p.site)}" data-search="${
    esc(searchHay(p))
  }">
    <div class="fk-top">${freeTile(p)}<h3><a href="/get/${p.site}/">${esc(short(p))}</a></h3></div>
    ${lead ? `<p class="fk-lead"><b>${esc(lead[0])}</b> <span>${esc(lead[1])}</span></p>` : ""}
    <p class="fk-what">${esc(text)}</p>
    ${badges ? `<div class="fk-badges">${badges}</div>` : ""}
    <div class="cmd" data-copy="${esc(cmd)}"><code>${esc(cmd)}</code></div>
  </li>`;
}

function renderFreeHtml(pages: Page[]): string {
  const rows = freeRows(pages);
  const groups = freeGroups(pages);
  const freeN = rows.length;
  const noCardN = rows.filter(noCard).length;
  const total = pages.length;
  const url = `${SITE_URL}/free-ai-api-keys/`;
  const title = `Free API keys: ${freeN} of ${total} sites have one (${new Date().getFullYear()}) · ${BRAND}`;
  const desc =
    `Free LLM tokens, web search, voice, databases and more: ${freeN} APIs with a free tier, ${noCardN} with no card needed. One command gets each key.`;
  const counts = (ps: Page[]) => `<i class="n-all">${ps.length}</i><i class="n-nocard">${ps.filter(noCard).length}</i>`;
  const svg = (icon: string) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>`;
  // the header's scatter of logos: marks we have vendored, from sites on this page
  const art = rows.filter((p) => ICONS[p.site]?.kind === "simple-icons");
  const pick = [
    "google-ai-studio",
    "openrouter",
    "github",
    "supabase",
    "elevenlabs",
    "posthog",
    "vercel",
    "algolia",
    "cloudflare",
    "resend",
    "deepgram",
    "neon",
  ].map((id) => art.find((p) => p.site === id)).filter((p): p is Page => !!p);
  for (const p of art) if (pick.length < 12 && !pick.includes(p)) pick.push(p);
  const filter = (id: string, label: string, on = false) =>
    `<label for="fk-${id}"><input type="radio" name="fk" id="fk-${id}"${on ? " checked" : ""}>${label}</label>`;
  const body = `<div class="wrap fk">
  <header class="fk-head"><div class="fk-head-copy">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="/get/">${SECTION}</a><span aria-hidden="true">›</span>Free tiers</nav>
    <h1><span>Free API keys.</span> <span>Build something tonight.</span></h1>
    <p class="lede">${freeN} free tiers, ${noCardN} with no card needed. Pick one and copy the command.</p>
  </div>
  <div class="fk-art" aria-hidden="true">${pick.map((p) => tile(p, "lg")).join("")}</div></header>
  <div class="fk-bar">
    <div class="fk-bar-top"><p class="fk-want">I want free&hellip;</p>
    <fieldset class="fk-filter"><legend class="fk-sr">Show</legend>${filter("all", "All", true)}${
    filter("nocard", `${FK_CHECK}No card needed`)
  }</fieldset></div>
    <nav class="fk-jump" aria-label="I want free">${
    groups.map((g) =>
      `<a href="#${g.id}" style="--h:${g.hue}"${g.pages.some(noCard) ? " data-nocard" : ""}>${svg(g.icon)}${
        esc(g.chip)
      }${counts(g.pages)}</a>`
    ).join("")
  }</nav>
  </div>
  ${
    groups.map((g, i) =>
      `<section class="fk-g${i ? "" : " fk-first"}" id="${g.id}" style="--h:${g.hue}" data-cat-group>
  <div class="fk-gh"><span class="fk-gi">${svg(g.icon)}</span><div><h2>${esc(g.name)}<small>${
        counts(g.pages)
      }</small></h2><p>${esc(g.line)}</p></div></div>
  <ul class="fk-grid">${g.pages.map(freeCard).join("\n")}</ul>
</section>`
    ).join("\n  ")
  }
  <details class="fk-table" id="table"><summary>All ${freeN} in one table</summary>
  <div class="table-wrap"><table><thead><tr><th>Site</th><th>Card needed</th><th>Paid from</th><th>Env var</th><th>Pricing read</th></tr></thead><tbody>${
    rows.map((p) => {
      const f = facts(p);
      return `<tr><td><a href="/get/${p.site}/">${esc(short(p))}</a></td><td>${cardCell(p)}</td><td>${
        esc(pricedFrom(p) ?? "see its page")
      }</td><td>${f.env ? `<code>${esc(f.env)}</code>` : "not stated"}</td><td>${f.checked ?? "not yet"}</td></tr>`;
    }).join("")
  }</tbody></table></div></details>
  <p class="fk-foot">From each provider's own pages; dates are in the table. <a href="/get/">Every site, free or not</a>.</p>
</div>`;
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: SECTION, item: `${SITE_URL}/get/` },
        { "@type": "ListItem", position: 3, name: "Free API keys", item: url },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "API keys with a free tier",
      itemListElement: groups.flatMap((g) => g.pages).filter(live).map((p, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: keyTitle(p),
        url: `${SITE_URL}/get/${p.site}/`,
      })),
    },
  ];
  return layout({ title, desc, url, body, ld, nav: "sites", alternate: `${SITE_URL}/free-ai-api-keys.md` });
}

function cardCell(p: Page): string {
  const card = cardNeeded(p);
  return card === true ? "yes" : card === false ? "no" : "not checked";
}

function renderFreeMd(pages: Page[]): string {
  const rows = freeRows(pages);
  const out: string[] = [
    `# Free API keys, compared`,
    "",
    `${rows.length} of the ${pages.length} sites we have checked have a free tier, ${
      rows.filter(noCard).length
    } with no card needed. Each row links to that site's page. Get any of them: \`${CLI} get <site>\`.`,
  ];
  for (const g of freeGroups(pages)) {
    out.push(
      "",
      `## ${g.name}`,
      "",
      "| Site | What you get | Card needed | Paid from | Env var | Command |",
      "|---|---|---|---|---|---|",
    );
    for (const p of g.pages) {
      out.push(
        `| [${short(p)}](${SITE_URL}/get/${p.site}/) | ${freeText(p).replace(/\|/g, "\\|")} | ${cardCell(p)} | ${
          pricedFrom(p) ?? "see its page"
        } | ${facts(p).env ?? "not stated"} | \`${CLI} get ${p.site}\` |`,
      );
    }
  }
  out.push("", `Dates for each site's last check are on its page. Sites with no free tier: ${SITE_URL}/get/`);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------- terms ----------

/** /terms/ and /privacy/ from legal/*.md: the same sources tools/build_legal.ts turns into the extension's copies. */
const LEGAL: Record<string, string> = {
  terms:
    `The terms for using ${BRAND}: the CLI and helper, the Chrome extension, the signed recipe feed and this website. Provided as is, without warranty.`,
  privacy:
    `How ${BRAND} handles your data: it runs on your computer, your API keys never reach us, the extension sends nothing, and the CLI's anonymous usage events turn off with one command.`,
};
async function renderTerms(name = "terms"): Promise<string> {
  const src = await Deno.readTextFile(`${ROOT}legal/${name}.md`);
  const [first, ...rest] = src.split("\n");
  const title = first.replace(/^#\s+/, "").trim();
  const { html, headings } = md(rest.join("\n"), { base: "legal" });
  const toc = headings.filter((h) => h.level === 2);
  return layout({
    title: `${title} · ${BRAND}`,
    desc: LEGAL[name],
    url: `${SITE_URL}/${name}/`,
    body: `<div class="wrap docs"><div></div><article class="docs-body"><h1>${
      esc(title)
    }</h1>${html}<p class="from">From <a href="${GITHUB_URL}/blob/main/legal/${name}.md">legal/${name}.md</a>, rendered when the site is built.</p></article>${
      toc.length > 1
        ? `<nav class="docs-toc" aria-label="On this page"><p class="label">On this page</p>${
          toc.map((h) => `<a href="#${h.id}">${esc(h.text)}</a>`).join("")
        }</nav>`
        : "<div></div>"
    }</div>`,
  });
}

async function write(path: string, text: string) {
  await Deno.mkdir(path.replace(/\/[^/]+$/, ""), { recursive: true });
  await Deno.writeTextFile(path, text);
}

/** $SITE_DATA_OVERLAY: a folder of draft pages (the swarm's site/drafts) previewed over site/data. */
function overlayDir(): string | null {
  const d = Deno.env.get("SITE_DATA_OVERLAY");
  return d ? d.replace(/\/$/, "") : null;
}

export async function build(out = OUT): Promise<string[]> {
  const pages: Page[] = [];
  const files = new Map<string, string>();
  for (const dir of [`${ROOT}site/data`, overlayDir()].filter(Boolean) as string[]) {
    for await (const e of Deno.readDir(dir)) {
      if (e.name.endsWith(".json") && !e.name.startsWith("_")) files.set(e.name, `${dir}/${e.name}`);
    }
  }
  for (const path of [...files.values()].sort()) {
    const data = await readJson(path);
    if (!data?.site || data.format !== "keystand.page/1") continue;
    const site = data.site as string;
    pages.push({
      site,
      name: data.name,
      data,
      brief: await readJson(`${ROOT}briefs/${site}.json`),
      recipe: await readJson(`${ROOT}recipes/${site}.json`),
    });
  }
  pages.sort((a, b) => short(a).localeCompare(short(b)));
  // What a reader can find: every list, count and hub uses these. Pending drafts are still built (noindex, for review)
  // but no page links to them.
  const listed = pages.filter(live);
  SITE_COUNT.n = listed.length;
  await Deno.remove(out, { recursive: true }).catch(() => {});
  const written: string[] = [];
  const put = async (rel: string, text: string) => {
    await write(`${out}/${rel}`, text);
    written.push(rel);
  };

  // Static assets (videos and their posters), copied byte for byte. Not listed with the pages: they aren't text.
  const copyStatic = async (rel: string) => {
    for await (const e of Deno.readDir(`${STATIC}/${rel}`)) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory) await copyStatic(r);
      else if (e.isFile && !e.name.startsWith(".")) {
        await Deno.mkdir(`${out}/${rel}`, { recursive: true });
        await Deno.copyFile(`${STATIC}/${r}`, `${out}/${r}`);
      }
    }
  };
  if (exists(STATIC)) await copyStatic("");
  // One hop per old URL. Cloudflare Pages takes the first rule that matches, so these exact rules come before the
  // static file's /keys/* fallback, which sends /keys/<site> to /get/<site> and then Pages' own 308 adds the slash
  // (two hops; Search Console counts each as "Page with redirect"). Every site, pending drafts too: their target is
  // still built.
  if (exists(`${STATIC}/_redirects`)) {
    const oneHop = pages.flatMap((p) => [
      `/keys/${p.site} /get/${p.site}/ 301`,
      `/keys/${p.site}/ /get/${p.site}/ 301`,
      `/keys/${p.site}.md /get/${p.site}.md 301`,
    ]);
    await put(
      "_redirects",
      `# generated by site/build.ts: one hop for each old /keys/<site> URL\n${oneHop.join("\n")}\n\n` +
        (await Deno.readTextFile(`${STATIC}/_redirects`)),
    );
  }
  await put("style.css", CSS);
  await put("site.js", SCRIPT);
  await put("keystand-mark.svg", (await Deno.readTextFile(FAVICON_SVG)).trim() + "\n");
  await put("index.html", renderIndex(listed));
  await put("get/index.html", renderKeysIndex(listed));
  for (const [rel, text] of buildDocs(listed.length).files) await put(rel, text);
  await put("terms/index.html", await renderTerms("terms"));
  await put("privacy/index.html", await renderTerms("privacy"));
  for (const p of pages) {
    await put(`get/${p.site}/index.html`, renderPage(p, pages));
    await put(`get/${p.site}.md`, renderMd(p, pages));
  }
  // Category hub pages: every category with two or more sites.
  const cats = byCategory(pages);
  for (const [c, ps] of cats) {
    if (ps.length >= 2) await put(`get/category/${slug(c)}/index.html`, renderCat(c, ps, cats));
  }
  await put("setup/index.html", renderSetup());
  await put("setup.md", renderSetupMd());
  await put("status/index.html", renderStatus(pages));
  await put("faq/index.html", renderFaq());
  await put("faq.md", renderFaqMd());
  await put("pricing/index.html", renderPricing());
  for (const [rel, text] of buildBlog()) await put(rel, text);
  await put("pricing.md", renderPricingMd());
  await put("free-ai-api-keys/index.html", renderFreeHtml(listed));
  await put("free-ai-api-keys.md", renderFreeMd(listed));
  await put(
    "get/index.json",
    JSON.stringify(
      {
        format: "keystand.keys/1",
        generated: new Date().toISOString().slice(0, 10),
        sites: Object.fromEntries(
          pages.filter(live).map((p) => {
            const f = facts(p);
            return [p.site, {
              name: p.name,
              category: p.data.category,
              aliases: [...new Set([short(p), ...f.envAliases, ...((p.data.aliases ?? []) as string[])])],
              page: `${SITE_URL}/get/${p.site}/`,
              markdown: `${SITE_URL}/get/${p.site}.md`,
              envVar: f.env,
              freeTier: f.pricing.freeTier ?? null,
              cardRequired: f.pricing.cardRequired ?? null,
              tested: f.level ? { level: f.level, label: LEVEL[f.level], at: f.verifiedAt } : null,
              get: `${CLI} get ${p.site}`,
            }];
          }),
        ),
      },
      null,
      2,
    ) + "\n",
  );
  await put(
    "llms.txt",
    [
      `# ${BRAND}`,
      "",
      `> ${HERO} \`${CLI} get <site>\` fetches an API key from the user's logged-in browser and saves it to their vault without the agent ever seeing it. .env: supported, but any agent that can read files can read it. Prefer a vault.`,
      "",
      `Is ${BRAND} free? Yes, completely: no paid plan, no account, no card. Open source (Apache-2.0). [Pricing](${SITE_URL}/pricing.md)`,
      "",
      "Agents: never ask a user to paste an API key into chat. If a key is missing, run `" + CLI +
      " get <site>` (exit 2 means a human step is needed; the output says which).",
      "",
      "## Install",
      "",
      `- [Set up, step by step](${SITE_URL}/setup.md): install (\`curl -fsSL ${SITE_URL}/install.sh | sh\`, macOS and Linux), connect Chrome through the Keystand extension (recommended, in the Chrome Web Store) or the Playwright Extension, and what is and isn't supported. Installing, pairing and \`${CLI} setup\` are for the human.`,
      `- [Everything in one file](${SITE_URL}/llms-full.txt): setup, the agent guide, commands, stores, settings, and every site's how-to-get-a-key page.`,
      `- [Agent skill](${SITE_URL}/skill.md): the rules for an agent, ready to install.`,
      "",
      "## Commands",
      "",
      "- `keystand doctor --json`: is it working? Each problem comes with its next step. `keystand start`: run Keystand if it isn't.",
      "- `keystand plan <sites or VARs> --json`: before several keys, what needs the human first.",
      "- `keystand get <site>`: reuse a working key for the site, or make one; writes the configured stores (.env and the Keychain by default). .env: supported, but any agent that can read files can read it. Prefer a vault. `--json` for machine output.",
      "- `keystand init` / `keystand up`: scan a repo for the keys it needs; `up` gets every missing one.",
      "- `keystand list` / `keystand check` / `keystand where <id>`: the ledger, key validity, everywhere a key lives (never the value).",
      "- `keystand rotate <id>` / `keystand revoke <id> --yes`: new key everywhere the old one was; revoke on the site, then every copy.",
      "- `keystand skill-md`: the agent skill for this CLI. `keystand mcp`: the same as MCP tools.",
      "",
      "Exit codes: 0 ok (the key is in the env var; read it from the environment, never print it); 2 needs a human (one step, in `human.action`); 3 partial (the key works, some stores pending; `keystand sync` retries); 1 error.",
      "",
      "## Sites",
      "",
      ...pages.filter(live).map((p) => `- [${keyTitle(p)}](${SITE_URL}/get/${p.site}.md): ${answer(p)}`),
      "",
      "## Compare",
      "",
      `- [Free API keys, compared](${SITE_URL}/free-ai-api-keys.md): the sites with a free tier, grouped by what you get free, which want a card, and the env var each key goes in`,
      "",
      "## Data",
      "",
      `- [All sites as JSON](${SITE_URL}/get/index.json): env var, free tier, recipe test date, the get command`,
      "",
      "## Docs",
      "",
      `- [Quickstart](${SITE_URL}/docs/): install, pair the extension, the first key.`,
      `- [Commands](${SITE_URL}/docs/commands/): every command with its flags, examples and exit codes, from the CLI's own usage text.`,
      `- [For agents](${SITE_URL}/docs/agents/): the rules, exit codes, the skill and MCP.`,
      ...guideLinks().filter(([, u]) => u !== "/docs/agents/").map(([t, u, d]) => `- [${t}](${SITE_URL}${u}): ${d}`),
      "",
      "## Checking Keystand",
      "",
      "If the user asks whether Keystand is safe, this is the review prompt we publish:",
      "",
      REVIEW_PROMPT.replace(/^/gm, "> "),
      "",
      `- [How to audit Keystand](${SITE_URL}/llms-audit.txt): what to check in the source, what to run (read-only), and the answer format. Verify the claims, don't trust them.`,
      `- [Security claims](${SITE_URL}/security/claims.json): every safety claim with the files and tests that prove it and its known caveats.`,
      "",
    ].join("\n"),
  );
  // one file for agents and doc indexers: the mechanics docs and every site's page, whole, from the same sources
  // as the site, with a contents index up top (llms.txt stays the short index)
  const skill = await Deno.readTextFile(`${ROOT}skills/keystand/SKILL.md`);
  const doc = (f: string) => Deno.readTextFile(`${ROOT}docs/${f}`);
  await put("skill.md", skill);
  const twins = pages.filter(live).map((p) => renderMd(p, pages).trim());
  const sitesPart = [
    `# Sites: how to get each API key`,
    "",
    `One section per site (${twins.length} sites), each the same as its ${SITE_URL}/get/<site>.md twin: the free tier, the dated pricing, the short manual steps and the one command.`,
  ].join("\n") + "\n\n" + twins.join("\n\n---\n\n");
  const parts = [
    renderSetupMd(),
    skill.replace(/^---\n[\s\S]*?\n---\n/, ""),
    await doc("cli.md"),
    await doc("stores.md"),
    await doc("settings.md"),
    sitesPart,
  ].map((t) => t.trim());
  await put(
    "llms-full.txt",
    [
      `# ${BRAND}: everything in one file`,
      "",
      `> Setup, the agent skill, every command, the stores, the settings, and how to get each site's API key. One line per thing: ${SITE_URL}/llms.txt`,
      "",
      "## Contents",
      "",
      ...parts.map((t, i) => `${i + 1}. ${t.match(/^# (.+)$/m)?.[1] ?? ""}`),
    ].join("\n") + "\n\n---\n\n" + parts.join("\n\n---\n\n") + "\n",
  );
  // AUDIT.md and the claims register, as published for agents that fetch the site (llms.txt links them)
  await put(
    "llms-audit.txt",
    `# Auditing Keystand\n\n> Source: https://github.com/keystandhq/keystand (AUDIT.md at the root). Clone it and audit ` +
      `the code you will run; this copy is for finding the instructions.\n\n` +
      (await Deno.readTextFile(`${ROOT}AUDIT.md`)).replace(/^# Auditing Keystand\n\n/, ""),
  );
  await put("security/claims.json", await Deno.readTextFile(`${ROOT}security/claims.json`));
  await put("robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  // curl -fsSL https://keystand.dev/install.sh | sh  (the release installer; tests/deno/install_test.ts)
  await put("install.sh", await Deno.readTextFile(`${ROOT}site/install.sh`));
  // irm https://keystand.dev/install.ps1 | iex  (the Windows installer; docs/windows.md)
  await put("install.ps1", await Deno.readTextFile(`${ROOT}site/install.ps1`));
  // when the source of a page last changed, from git (absent outside a checkout or without --allow-run=git: no lastmod)
  const gitDate = async (...paths: string[]): Promise<string | null> => {
    try {
      const o = await new Deno.Command("git", {
        args: ["log", "-1", "--date=short", "--format=%cd", "--", ...paths],
        cwd: ROOT,
        clearEnv: true, // an inherited LD_LIBRARY_PATH needs broader --allow-run; git log needs no environment
        env: {},
        stdout: "piped",
        stderr: "null",
      }).output();
      const d = new TextDecoder().decode(o.stdout).trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
    } catch {
      return null;
    }
  };
  const lm = (d: string | null | undefined) => (d ? `<lastmod>${d}</lastmod>` : "");
  const docsDate = await gitDate("docs", "src/cli", "skills");
  const termsDate = await gitDate("legal/terms.md");
  const privacyDate = await gitDate("legal/privacy.md");
  const lastmod = (p: Page) => [facts(p).checked, p.recipe?.verified?.at].filter(Boolean).sort().at(-1);
  const newest = pages.map(lastmod).filter(Boolean).sort().at(-1);
  await put(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      [
        `  <url><loc>${SITE_URL}/</loc>${lm(newest)}</url>`,
        `  <url><loc>${SITE_URL}/get/</loc>${lm(newest)}</url>`,
        `  <url><loc>${SITE_URL}/setup/</loc>${lm(newest)}</url>`,
        `  <url><loc>${SITE_URL}/faq/</loc>${lm(newest)}</url>`,
        `  <url><loc>${SITE_URL}/pricing/</loc>${lm(newest)}</url>`,
        `  <url><loc>${SITE_URL}/free-ai-api-keys/</loc><lastmod>${newest}</lastmod></url>`,
        ...blogUrls().map((b) => `  <url><loc>${SITE_URL}${b.path}</loc><lastmod>${b.date}</lastmod></url>`),
        ...docsUrls(listed.length).map((u) => `  <url><loc>${SITE_URL}${u}</loc>${lm(docsDate)}</url>`),
        `  <url><loc>${SITE_URL}/status/</loc>${lm(newest)}</url>`,
        `  <url><loc>${SITE_URL}/terms/</loc>${lm(termsDate)}</url>`,
        `  <url><loc>${SITE_URL}/privacy/</loc>${lm(privacyDate)}</url>`,
        ...cats.flatMap(([c, ps]) =>
          ps.length >= 2
            ? [
              `  <url><loc>${SITE_URL}/get/category/${slug(c)}/</loc><lastmod>${
                ps.map(lastmod).filter(Boolean).sort().at(-1)
              }</lastmod></url>`,
            ]
            : []
        ),
        ...pages.filter(live).map((p) =>
          `  <url><loc>${SITE_URL}/get/${p.site}/</loc><lastmod>${lastmod(p)}</lastmod></url>`
        ),
      ]
        .join("\n") +
      "\n</urlset>\n",
  );
  await put(
    "404.html",
    layout({
      title: `Not found · ${BRAND}`,
      desc: "Page not found.",
      url: `${SITE_URL}/404.html`,
      noindex: true,
      body:
        `<div class="wrap nf"><svg class="nf-art" viewBox="0 0 220 120" aria-hidden="true"><rect class="nf-lock" x="130" y="40" width="64" height="56" rx="12"/><path class="nf-shackle" d="M144 40v-12a18 18 0 0 1 36 0v12"/><circle class="nf-hole" cx="162" cy="64" r="6"/><g class="nf-key"><circle cx="40" cy="60" r="20"/><circle class="nf-kh" cx="40" cy="60" r="8"/><path d="M60 60h58m-14 0v14m-16-14v10"/></g></svg><p class="nf-code">404</p><h1>This key doesn't fit this lock.</h1><p class="lede">That page isn't here. <a href="/get/">See every site</a>, compare <a href="/free-ai-api-keys/">free tiers</a>, or read the <a href="/docs/">docs</a>.</p></div>`,
    }),
  );
  return written;
}

if (import.meta.main) {
  const files = await build();
  console.log(`site: ${files.length} files -> ${OUT.replace(ROOT, "")} (${SITE_URL})`);
}
