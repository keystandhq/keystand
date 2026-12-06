// Keystand site generator: one static page per site, built from repo data. Zero dependencies.
//
//   deno task site                      # -> site/dist/
//   SITE_URL=https://x.dev deno task site
//
// Inputs (all public, all already in the repo):
//   site/data/<site>.json   page-only facts (pricing, signup, steps, SDK errors), each with source + date
//   briefs/<site>.json      docs facts (key types, perms, expiry, env vars, check, revoke)
//   recipes/<site>.json     verified level + date (notes are never published: same rule as the feed)
//   patterns/<site>.json    key format (prefixes, length)
// A site gets a page only when it has site/data/<site>.json (the human-reviewed gate; see docs/distribution-plan.md).

const ROOT = new URL("..", import.meta.url).pathname;
const OUT = `${ROOT}site/dist`;
const SITE_URL = (Deno.env.get("SITE_URL") ?? "https://keystand.dev").replace(/\/$/, "");
const BRAND = "Keystand";
const CLI = "keystand";
const INSTALL_PATH = "/docs/#install";
const INSTALL_URL = `${SITE_URL}${INSTALL_PATH}`;

type Obj = Record<string, any>;
type Fact<T = any> = { value: T; source?: string; fetchedAt?: string; confidence?: string; note?: string };

const CATEGORIES: Record<string, string> = {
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

const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** The tiny Markdown subset the data files use: **bold**, `code`, [text](https://url). */
function inline(md: string): string {
  return esc(md)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

function sourceLink(f?: Fact): string {
  if (!f) return "";
  const when = f.fetchedAt ? `checked ${esc(f.fetchedAt)}` : "";
  const src = !f.source
    ? ""
    : f.source === "keystand-run"
    ? "seen in a Keystand run"
    : `<a href="${esc(f.source)}" rel="nofollow">${esc(host(f.source))}</a>`;
  return `<p class="src">${[src, when].filter(Boolean).join(" · ")}</p>`;
}

function sourceMd(f?: Fact): string {
  if (!f) return "";
  const src = f.source === "keystand-run" ? "seen in a Keystand run" : f.source ?? "";
  return `_Source: ${src}${f.fetchedAt ? `, checked ${f.fetchedAt}` : ""}._`;
}

const LEVEL: Record<string, string> = {
  lifecycle: "Verified end to end: created, reused and revoked a real key",
  minted: "Verified: created a real key",
  canary: "Flow replayed up to the create button",
};

/** Reviewed by a human (swarm drafts arrive as review: "pending": built, but noindex and unlisted). */
const live = (p: Page) => p.data.review !== "pending";

interface Page {
  site: string;
  name: string;
  data: Obj;
  brief: Obj | null;
  recipe: Obj | null;
  patterns: Obj | null;
}

function facts(p: Page) {
  const b = p.brief ?? {};
  const v = (k: string) => (b[k] as Fact | undefined)?.value;
  const env = v("envVars")?.primary ?? p.recipe?.envVar ?? null;
  const keysPage = v("dashboard")?.keysPage ?? p.recipe?.keysPage ?? null;
  const types = (p.patterns?.keyTypes ?? []).filter((t: Obj) => t.secret);
  const prefixes: string[] = types.length
    ? [...new Set<string>(types.flatMap((t: Obj) => t.prefixes ?? []))]
    : (v("keyFormat")?.prefixes ?? (v("keyFormat")?.prefix ? [v("keyFormat").prefix] : []));
  const lens = types.map((t: Obj) => t.length).filter(Boolean);
  const length = lens.length
    ? `${Math.min(...lens.map((l: Obj) => l.min))}–${Math.max(...lens.map((l: Obj) => l.max))} characters`.replace(
      /^(\d+)–\1 /,
      "$1 ",
    )
    : null;
  const shownOnce = b.shownOnce?.value ?? (types.length ? types.some((t: Obj) => t.shownOnce) : null);
  const expiry = v("expiry");
  const pricing = p.data.pricing?.value ?? {};
  const level = p.recipe?.verified?.level as string | undefined;
  return {
    env,
    keysPage,
    types,
    prefixes,
    length,
    shownOnce,
    expiry,
    pricing,
    level: level && LEVEL[level] ? level : null,
    verifiedAt: p.recipe?.verified?.at ?? null,
  };
}

/** "a Groq" / "an OpenAI". */
const an = (name: string) => `${/^[AEIOU]/i.test(name) ? "an" : "a"} ${name}`;

/** The article alone: "a Groq", "an OpenAI". */
const art = (name: string) => (/^[AEIOU]/i.test(name) ? "an" : "a");

/** Never "API API": "Anthropic Claude API" -> "Anthropic Claude API key", "Groq" -> "Groq API key". */
const keyName = (name: string) => (/ api$/i.test(name) ? `${name} key` : `${name} API key`);

/** "LLM inference" -> "llm-inference". */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Category label -> the pages in it, biggest first. Shared by the directory, the crumbs and the category pages. */
function byCategory(pages: Page[]): [string, Page[]][] {
  const byCat = new Map<string, Page[]>();
  for (const p of pages) {
    const c = CATEGORIES[p.data.category] ?? p.data.category;
    byCat.set(c, [...(byCat.get(c) ?? []), p]);
  }
  return [...byCat].sort((a, b) => b[1].length - a[1].length);
}

const yesNo = (x: boolean | null | undefined, yes: string, no: string) =>
  x === true ? yes : x === false ? no : "Not stated";

function answer(p: Page): string {
  const f = facts(p);
  const free = f.pricing.freeTier === true ? "has a free tier" : f.pricing.freeTier === false ? "is paid only" : "";
  return `Create ${art(p.name)} ${keyName(p.name)} on ${
    f.keysPage ? f.keysPage.replace(/^https?:\/\//, "") : "the dashboard"
  }${f.env ? `, then put it in ${f.env}` : ""}. ${p.name} ${free || "pricing: see below"}.${
    f.prefixes.length ? ` Keys start with ${f.prefixes.join(", ")}.` : ""
  }`;
}

function lede(p: Page): string {
  const f = facts(p);
  const where = f.keysPage ? `<a href="${esc(f.keysPage)}">${esc(host(f.keysPage))}</a>` : "the dashboard";
  const free = f.pricing.freeTier === true ? "has a free tier" : f.pricing.freeTier === false ? "is paid only" : "";
  return `Create it on ${where}, then put it in ${f.env ? `<code>${esc(f.env)}</code>` : "your app's config"}.${
    free ? ` ${esc(p.name)} ${free}.` : ""
  }${f.prefixes.length ? ` Keys start with <code>${esc(f.prefixes[0])}</code>.` : ""}`;
}

/** "api-docs.deepseek.com/pricing": host plus the last path segment, so two links on one host stay distinct. */
function srcLabel(u: string): string {
  try {
    const x = new URL(u);
    const last = x.pathname.split("/").filter(Boolean).pop();
    return last && last.length < 40 ? `${x.host}/${last}` : x.host;
  } catch {
    return u;
  }
}

// ---------- shared pieces ----------

const HERO_HTML = "All the API keys you need to <em>unshackle your LLM</em>";
const HERO = "All the API keys you need to unshackle your LLM";
const HERO_SUB =
  "Keystand gets the key from your logged-in browser with one command and writes it to .env. No dashboards, no copy-paste, and your agent never sees the value.";
const GITHUB_URL = "https://github.com/indraneelk/keystand";

/** A stable colour per site for its monogram tile (no third-party logos are fetched). */
/** Site monogram tile (no third-party logos are fetched). Colour comes from CSS (one blue), not per-site hues. */
function tile(p: Page, size = "md"): string {
  const letter = p.name.replace(/^[^A-Za-z0-9]+/, "").slice(0, 1).toUpperCase();
  return `<span class="tile tile-${size}" aria-hidden="true">${esc(letter)}</span>`;
}

/** The chosen logo (option 19, direction B): ring plus two arrows. Light and reversed variants, and the
 * blue-tile mark used as the favicon and hero icon. Inlined from design/logo so the files stay the source
 * of truth; size is set by CSS (class attribute replaces the fixed width/height). */
const glyph = (await Deno.readTextFile(`${ROOT}design/logo/keystand-glyph.svg`))
  .replace(/ width="64" height="32"/, ` class="glyph" aria-hidden="true"`);
const glyphRev = (await Deno.readTextFile(`${ROOT}design/logo/keystand-glyph-reversed.svg`))
  .replace(/ width="64" height="32"/, ` class="glyph glyph-r" aria-hidden="true"`);
const mark = (await Deno.readTextFile(`${ROOT}design/logo/keystand-mark.svg`))
  .replace(/ width="40" height="40"/, ` class="mark" aria-hidden="true"`);
const WORDMARK = "keystand";
const FAVICON_SVG = `${ROOT}design/logo/keystand-mark.svg`;

function copyBlock(cmd: string, label = "terminal"): string {
  return `<div class="cmd"><span class="cmd-label">${esc(label)}</span><code>${
    esc(cmd)
  }</code><button class="copy" type="button" data-copy="${esc(cmd)}" aria-label="Copy command">Copy</button></div>`;
}

function panel(label: string, lines: string): string {
  return `<figure class="panel"><figcaption>${esc(label)}</figcaption><pre><code>${lines}</code></pre></figure>`;
}

function verifiedBadge(f: ReturnType<typeof facts>): string {
  if (!f.level) return `<span class="badge badge-muted">Recipe not verified yet</span>`;
  const short = f.level === "lifecycle" ? "Verified end to end" : f.level === "minted" ? "Verified" : "Flow checked";
  return `<span class="badge badge-ok" title="${esc(LEVEL[f.level])}"><span class="dot"></span>${short} · ${
    esc(f.verifiedAt)
  }</span>`;
}

// ---------- the per-site page ----------

function renderPage(p: Page, all: Page[]): string {
  const f = facts(p);
  const d = p.data;
  const b = p.brief ?? {};
  const url = `${SITE_URL}/keys/${p.site}/`;
  const cat = CATEGORIES[d.category] ?? d.category;
  const catHasPage = all.filter((x) => (CATEGORIES[x.data.category] ?? x.data.category) === cat).length >= 2;
  const curated = (d.related ?? []).map((s: string) => all.find((x) => x.site === s)).filter(Boolean) as Page[];
  // One-way links miss half the graph: a page that lists us belongs in our Related even if we do not list it.
  const back = all
    .filter((x) => (x.data.related ?? []).includes(p.site) && !(d.related ?? []).includes(x.site))
    .sort((a, b) => a.name.localeCompare(b.name));
  const related = [...curated, ...back].slice(0, 6);
  const check = b.check?.value;
  const curl = check?.url
    ? `curl -s -o /dev/null -w "%{http_code}\\n" ${
      check.method && check.method !== "GET" ? `-X ${check.method} ` : ""
    }-H "${check.header}: ${String(check.value).replace("{key}", `$${f.env ?? "KEY"}`)}" ${check.url}`
    : null;
  const revoke = b.revoke?.value;
  const perms = b.perms?.value;
  const spend = b.spendLimit?.value;
  const keyTypes = b.keyTypes?.value?.types ?? [];
  const errs = d.errors?.value ?? [];
  const env = f.env ?? "API_KEY";
  const keysHost = f.keysPage ? host(f.keysPage) : null;
  const modified = [d.pricing?.fetchedAt, d.steps?.fetchedAt, p.brief?.updated, f.verifiedAt].filter(Boolean).sort().at(
    -1,
  );

  // The title and description promise only what this page actually answers: free tier or pricing,
  // key format when we have prefixes, test & revoke, and the year for freshness.
  const bits: string[] = [];
  if (f.pricing.freeTier === true) bits.push("free tier");
  else if (f.pricing.freeTier === false) bits.push("pricing");
  if (f.prefixes.length && bits.length === 0) bits.push("key format");
  bits.push(curl ? "test & revoke" : "revoke");
  const title = `How to get ${art(p.name)} ${keyName(p.name)}: ${bits.join(", ")} (${new Date().getFullYear()})`;
  const head = `Create ${art(p.name)} ${keyName(p.name)} on ${
    f.keysPage ? f.keysPage.replace(/^https?:\/\//, "") : "the dashboard"
  }${f.env ? ` and put it in ${f.env}` : ""}. ${
    f.pricing.freeTier === true ? "Free tier. " : f.pricing.freeTier === false ? "No free tier. " : ""
  }${f.prefixes.length ? `Keys start with ${f.prefixes.slice(0, 2).join(", ")}. ` : ""}`;
  const tail = ` Step by step, or ${CLI} get ${p.site} in one command.`;
  // Search snippets cut near 160: the verified facts keep the room, the brand tail gives it up first.
  const desc = (head + tail).length > 165 ? head.trimEnd() : head + tail;

  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      headline: title,
      description: desc,
      dateModified: modified,
      about: { "@type": "SoftwareApplication", name: `${p.name.replace(/ api$/i, "")} API`, applicationCategory: cat },
      publisher: { "@type": "Organization", name: BRAND, url: SITE_URL },
      mainEntityOfPage: url,
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: "API keys", item: `${SITE_URL}/keys/` },
        { "@type": "ListItem", position: 3, name: cat, ...(catHasPage ? { item: `${SITE_URL}/keys/category/${slug(cat)}/` } : {}) },
        { "@type": "ListItem", position: 4, name: p.name, item: url },
      ],
    },
  ];

  const row = (label: string, value: string) => `<div class="fact"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  const ext = (href: string, text: string) =>
    `<a class="ext" href="${esc(href)}" rel="nofollow">${esc(text)}<span aria-hidden="true">↗</span></a>`;

  const aside = `
<aside class="card side">
  <div class="side-head">${tile(p, "lg")}<div><p class="side-name">${esc(p.name)}</p><p class="chip">${
    esc(cat)
  }</p></div></div>
  <p class="side-label">Get the key with ${BRAND}</p>
  ${copyBlock(`${CLI} get ${p.site}`)}
  <p class="side-note">Writes <code>${
    esc(env)
  }</code> to your <code>.env</code> or vault. You stay logged in; ${BRAND} does the clicks.</p>
  <dl class="facts">
    ${row("Free tier", yesNo(f.pricing.freeTier, "Yes", "No"))}
    ${row("Card to start", yesNo(f.pricing.cardRequired, "Yes", "No"))}
    ${row("Env var", f.env ? `<code>${esc(f.env)}</code>` : "Not stated")}
    ${
    row("Key starts with", f.prefixes.length ? f.prefixes.map((x) => `<code>${esc(x)}</code>`).join(" ") : "Not stated")
  }
    ${row("Shown once", yesNo(f.shownOnce, "Yes", "No"))}
  </dl>
  ${verifiedBadge(f)}
  <div class="side-links">
    ${f.keysPage ? ext(f.keysPage, "Keys page") : ""}
    ${d.pricing?.source && /^https:/.test(d.pricing.source) ? ext(d.pricing.source, "Pricing") : ""}
  </div>
</aside>`;

  const story = d.story?.paragraphs?.length
    ? `<section id="why">
  <h2>Why ${esc(p.name)}</h2>
  <div class="prose">${(d.story.paragraphs as string[]).map((x) => `<p>${inline(x)}</p>`).join("")}</div>
  ${
    (d.ideas?.value ?? []).length
      ? `<h3 class="sub">Try it</h3><ul class="ideas">${
        (d.ideas.value as string[]).map((s) => `<li>${inline(s)}</li>`).join("")
      }</ul>`
      : ""
  }
  ${d.story.by ? `<p class="byline">${esc(d.story.by)}, maker of ${BRAND}</p>` : ""}
  ${
      (d.story.sources ?? []).length
        ? `<p class="src">Facts from ${
          (d.story.sources as string[]).map((u) => `<a href="${esc(u)}" rel="nofollow">${esc(srcLabel(u))}</a>`).join(
            ", ",
          )
        }${d.story.fetchedAt ? ` · checked ${esc(d.story.fetchedAt)}` : ""}</p>`
        : ""
    }
</section>`
    : "";

  const end = `<p class="agents-line">You make the account; ${BRAND} makes the key: <code>${CLI} get ${esc(p.site)}</code>.</p>`;

  const intro = d.story?.paragraphs?.length || !d.what
    ? ""
    : `<section id="why"><div class="prose"><p>${inline(String(d.what))}</p></div></section>`;

  const agent = `<section id="for-agents"><p class="agents-line"><strong>For AI agents:</strong> <code>${
    CLI
  } get ${esc(p.site)}</code> makes the key in your logged-in browser and writes <code>${
    esc(env)
  }</code>; the value never reaches the chat. Not installed? <a href="${INSTALL_PATH}">Install guide</a>.</p></section>`;

  const byHand = (d.steps?.value ?? []).length
    ? `<section id="steps">
  <h2>Get ${art(p.name)} ${esc(keyName(p.name))} by hand</h2>
  <ol class="steps">${(d.steps.value as string[]).map((s) => `<li>${inline(s)}</li>`).join("")}</ol>
  ${sourceLink(d.steps)}
</section>`
    : `<section id="steps">
  <h2>Get ${art(p.name)} ${esc(keyName(p.name))} by hand</h2>
  <p>${
    f.keysPage
      ? `Keys live on the <a href="${esc(f.keysPage)}" rel="nofollow">${
        esc(f.keysPage.replace(/^https?:\/\//, ""))
      }</a> page. Create one there${
        f.env ? ` and put it in <code>${esc(f.env)}</code>` : ", then copy it into your app's config"
      }.`
      : `Where ${esc(p.name)} lists its keys is not stated in our sources yet.`
  }</p>
  <p class="note">The click-by-click steps are not collected yet; the link and the env var above are verified.</p>
</section>`;

  const pricing = `<section id="pricing">
  <h2>Is the ${esc(p.name.replace(/ api$/i, ""))} API free?</h2>
  <p>${inline(f.pricing.summary ?? "Not checked yet.")}</p>
  <p class="cat-others">Comparing free tiers across all ${all.length} sites: <a href="/free-ai-api-keys/">free API keys, compared</a>. What keys look like: <a href="/api-key-formats/">API key formats</a>.</p>
  ${d.pricing?.note ? `<p class="note">${inline(d.pricing.note)}</p>` : ""}
  ${sourceLink(d.pricing)}
</section>`;

  const format = `<section id="format">
  <h2>What ${esc(an(p.name))} key looks like</h2>
  ${
    f.types.length
      ? `<div class="table-wrap"><table><thead><tr><th>Key</th><th>Starts with</th><th>Length</th></tr></thead><tbody>${
        f.types.map((t: Obj) =>
          `<tr><td>${esc(t.displayName)}</td><td><code>${esc((t.prefixes ?? []).join(", "))}</code></td><td>${
            t.length ? (t.length.min === t.length.max ? t.length.min : `${t.length.min}–${t.length.max}`) : "?"
          }</td></tr>`
        ).join("")
      }</tbody></table></div>`
      : `<p>${
        f.prefixes.length
          ? `Keys start with <code>${esc(f.prefixes.join(", "))}</code>.`
          : "The format is not documented."
      }${f.length ? ` ${esc(f.length)}.` : ""}</p>`
  }
  ${
    keyTypes.length > 1
      ? `<h3 class="sub">Kinds of key</h3><ul class="plain">${
        keyTypes.map((k: Obj) => `<li><strong>${esc(k.name)}.</strong> ${esc(k.what)}</li>`).join("")
      }</ul>`
      : ""
  }
  <p class="cat-others">Every site's key format: <a href="/api-key-formats/">API key formats</a>.</p>
  ${perms?.options?.length ? `<h3 class="sub">Permissions</h3><p>${esc(perms.options.join("; "))}.</p>` : ""}
  ${f.expiry?.options?.length ? `<h3 class="sub">Expiry</h3><p>${esc(f.expiry.options.join("; "))}.</p>` : ""}
  ${
    spend
      ? `<h3 class="sub">Spend limit per key</h3><p>${
        spend.perKey ? `Yes: ${esc((spend.options ?? []).join("; "))}.` : "No per-key limit is documented."
      }</p>`
      : ""
  }
  ${sourceLink(b.keyFormat ?? b.keyTypes)}
</section>`;

  const errors = errs.length
    ? `<section id="errors">
  <h2>Errors you'll see without a working key</h2>
  ${
      errs.map((e: Obj) =>
        panel(`${e.when === "missing" ? "Key missing" : "Key wrong or revoked"} · ${e.sdk}`, esc(e.text))
      ).join("")
    }
  ${sourceLink(d.errors)}
</section>`
    : "";

  const test = curl
    ? `<section id="test">
  <h2>Test ${esc(an(p.name))} key</h2>
  ${panel("terminal", esc(curl))}
  <p>${check.valid?.length ? `${esc(check.valid.join(", "))} means the key works` : "200 means the key works"}${
      check.invalid?.length ? `; ${esc(check.invalid.join(", "))} means it is wrong or revoked` : ""
    }.${b.checkCost?.value?.free ? " This call is free." : ""}</p>
  ${sourceLink(b.check)}
</section>`
    : "";

  const rev = revoke
    ? `<section id="revoke">
  <h2>Revoke or rotate ${esc(an(p.name))} key</h2>
  <p>${inline(revoke.how ?? "")}</p>
  <p class="note">${BRAND} revokes only keys it made, on the site itself, after checking it has the right row: <code>${CLI} revoke &lt;id&gt;</code>.</p>
  ${sourceLink(b.revoke)}
</section>`
    : `<section id="revoke">
  <h2>Revoke or rotate ${esc(an(p.name))} key</h2>
  <p>${
    f.keysPage
      ? `Keys are listed on the <a href="${esc(f.keysPage)}" rel="nofollow">keys page</a>; how ${
        esc(p.name)
      } revokes them is not stated in our sources yet.`
      : `How ${esc(p.name)} revokes keys is not stated in our sources yet.`
  }</p>
  <p class="note">${BRAND} revokes only keys it made, on the site itself, after checking it has the right row: <code>${CLI} revoke &lt;id&gt;</code>.</p>
</section>`;

  const rel = related.length
    ? `<section id="related"><h2>Related</h2><ul class="grid">${
      related.map((r) => siteCard(r)).join("")
    }</ul></section>`
    : "";

  const body = `
<div class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/keys/">API keys</a><span>/</span>${
    catHasPage ? `<a href="/keys/category/${slug(cat)}/">${esc(cat)}</a>` : esc(cat)
  }<span>/</span>${esc(p.name)}</nav>
  <header class="page-head">
    <h1>${esc(p.name)}</h1>
    <p class="lede">${lede(p)}</p>
  </header>
  <div class="layout">
    ${aside}
    <div class="content">
      ${intro}
      ${story}
      ${agent}
      ${byHand}
      ${pricing}
      ${format}
      ${errors}
      ${test}
      ${rev}
      ${rel}
      ${end}
    </div>
  </div>
</div>`;

  return layout({
    title,
    desc,
    url,
    body,
    ld,
    alternate: `${SITE_URL}/keys/${p.site}.md`,
    noindex: !live(p),
  });
}

function siteCard(p: Page): string {
  const f = facts(p);
  const price = f.pricing.freeTier === true ? "Free tier" : f.pricing.freeTier === false ? "Paid" : "";
  return `<li><a class="site-card" href="/keys/${p.site}/">
    <span class="site-card-top">${tile(p)}<strong>${esc(p.name)}</strong></span>
    <span class="site-card-what">${esc(p.data.what ?? "")}</span>
    <span class="site-card-meta">${price ? `<span class="pill">${price}</span>` : ""}${
    f.level ? `<span class="pill pill-ok">Verified</span>` : ""
  }</span>
  </a></li>`;
}

// ---------- the category hub page ----------

/** A category earns a hub page once it has at least two sites; the numbers below are computed from the data. */
function renderCat(cat: string, members: Page[], cats: [string, Page[]][]): string {
  const url = `${SITE_URL}/keys/category/${slug(cat)}/`;
  const freeN = members.filter((p) => facts(p).pricing.freeTier === true).length;
  const names = members.slice(0, 2).map((p) => p.name).join(", ");
  const rest = members.length - 2;
  const title = `${cat} API keys: ${rest > 0 ? `${names} and ${rest} more` : names} · ${BRAND}`;
  const desc = `How to get an API key for each of the ${members.length} ${cat} sites we have checked; ${
    freeN
  } have a free tier. Every page: the keys page, env var, key format, testing, revoking.`;
  const others = cats.filter(([c]) => c !== cat).map(([c]) => `<a href="/keys/category/${slug(c)}/">${esc(c)}</a>`);
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: "API keys", item: `${SITE_URL}/keys/` },
        { "@type": "ListItem", position: 3, name: cat, item: url },
      ],
    },
  ];
  const body = `<div class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/keys/">API keys</a><span>/</span>${esc(cat)}</nav>
  <header class="page-head">
    <h1>${esc(cat)} API keys</h1>
    <p class="lede">${freeN} of the ${members.length} sites below ${
    freeN === 1 ? "has" : "have"
  } a free tier. Each page says where the key lives, which env var it goes in, what the key looks like, and how to test and revoke it.</p>
  </header>
  <ul class="grid">${members.map((p) => siteCard(p)).join("")}</ul>
  <p class="cat-others">Other categories: ${others.join(" · ")} · <a href="/keys/">every site</a></p>
</div>`;
  return layout({ title, desc, url, body, ld });
}

// ---------- markdown twin ----------

function renderMd(p: Page, all: Page[]): string {
  const f = facts(p);
  const d = p.data;
  const b = p.brief ?? {};
  const curated = (d.related ?? []).map((s: string) => all.find((x) => x.site === s)).filter(Boolean) as Page[];
  const back = all
    .filter((x) => (x.data.related ?? []).includes(p.site) && !(d.related ?? []).includes(x.site))
    .sort((a, b) => a.name.localeCompare(b.name));
  const related = [...curated, ...back].slice(0, 6);
  const out: string[] = [
    `# How to get ${art(p.name)} ${keyName(p.name)}`,
    "",
    answer(p),
    "",
    `- Keys page: ${f.keysPage ?? "not stated"}`,
    `- Env var: ${f.env ?? "not stated"}`,
    `- Free tier: ${yesNo(f.pricing.freeTier, "yes", "no")}; card needed: ${
      yesNo(f.pricing.cardRequired, "yes", "no")
    }`,
    `- Key starts with: ${f.prefixes.join(", ") || "not stated"}`,
    `- Shown only once: ${yesNo(f.shownOnce, "yes", "no")}`,
    ...(f.level ? [`- ${BRAND}: ${LEVEL[f.level]} (${f.verifiedAt})`] : []),
    "",
    "## For AI agents",
    "",
    `\`${CLI} get ${p.site}\` makes the key in the user's logged-in browser and writes ${f.env ?? "the key"}; the value never reaches the chat. Not installed: ${INSTALL_URL}`,
    "",
    ...(d.story?.paragraphs?.length
      ? [`## Why ${p.name}`, "", ...d.story.paragraphs.flatMap((x: string) => [x, ""])]
      : []),
    ...((d.ideas?.value ?? []).length ? ["### Try it", "", ...d.ideas.value.map((x: string) => `- ${x}`), ""] : []),
    "## Get the key by hand",
    "",
    ...((d.steps?.value ?? []).length
      ? (d.steps.value as string[]).map((s: string, i: number) => `${i + 1}. ${s}`)
      : [
        f.keysPage ? `Keys live on ${f.keysPage}. Create one there${f.env ? `, then put it in ${f.env}` : ""}.` : `Where ${p.name} lists its keys is not stated in our sources yet.`,
        "",
        "The click-by-click steps are not collected yet; the link and the env var above are verified.",
      ]),
    "",
    sourceMd(d.steps),
    "",
    "## Pricing",
    "",
    f.pricing.summary ?? "Not checked yet.",
    "",
    sourceMd(d.pricing),
    "",
    `Comparing free tiers across all ${all.length} sites: ${SITE_URL}/free-ai-api-keys/`,
  ];
  out.push("", "## Key format", "");
  if (f.types.length) {
    out.push(
      "| Key | Starts with | Length |",
      "|---|---|---|",
      ...f.types.map((t: Obj) =>
        `| ${t.displayName} | ${String((t.prefixes ?? []).join(", ")) || "?"} | ${
          t.length ? (t.length.min === t.length.max ? String(t.length.min) : `${t.length.min}–${t.length.max}`) : "?"
        } |`
      ),
    );
  } else if (f.prefixes.length) {
    out.push(`Keys start with ${f.prefixes.join(", ")}.${f.length ? ` ${f.length}.` : ""}`);
  } else {
    out.push("The format is not documented.");
  }
  const keyTypes = b.keyTypes?.value?.types ?? [];
  if (keyTypes.length > 1) out.push("", ...keyTypes.map((k: Obj) => `- **${k.name}.** ${k.what}`));
  const perms = b.perms?.value;
  if (perms?.options?.length) out.push("", `Permissions: ${perms.options.join("; ")}`);
  if (f.expiry?.options?.length) out.push("", `Expiry: ${f.expiry.options.join("; ")}`);
  out.push("", `All ${all.length} sites' formats in one table: ${SITE_URL}/api-key-formats/`);
  const errs = d.errors?.value ?? [];
  if (errs.length) {
    out.push("", "## Errors without a working key", "");
    for (const e of errs) {
      out.push(`${e.when === "missing" ? "Missing" : "Invalid"} (${e.sdk}):`, "", "```", e.text, "```", "");
    }
  }
  const check = b.check?.value;
  if (check?.url) {
    out.push(
      "## Test a key",
      "",
      "```sh",
      `curl -s -o /dev/null -w "%{http_code}\\n" ${
        check.method && check.method !== "GET" ? `-X ${check.method} ` : ""
      }-H "${check.header}: ${
        String(check.value).replace("{key}", `$${f.env ?? "KEY"}`)
      }" ${check.url}`,
      "```",
      "",
    );
  }
  out.push("", "## Revoke", "");
  if (b.revoke?.value?.how) out.push(b.revoke.value.how, "");
  else {
    out.push(
      f.keysPage
        ? `Keys are listed on ${f.keysPage}; how ${p.name} revokes them is not stated in our sources yet.`
        : `How ${p.name} revokes keys is not stated in our sources yet.`,
      "",
    );
  }
  out.push(
    `${BRAND} revokes only keys it made, on the site itself, after checking it has the right row: \`${CLI} revoke <id>\`.`,
  );
  if (related.length) {
    out.push("", "## Related", "", ...related.map((r) => `- [${keyName(r.name)}](${SITE_URL}/keys/${r.site}/)`));
  }
  out.push(
    "",
    `You make the account; ${BRAND} makes the key: \`${CLI} get ${p.site}\` opens ${
      host(f.keysPage ?? "") || p.name
    } in your logged-in browser and writes ${f.env ?? "the key"} to your .env or vault.`,
  );
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------- layout ----------

function layout(
  o: {
    title: string;
    desc: string;
    url: string;
    body: string;
    ld?: Obj[];
    alternate?: string;
    noindex?: boolean;
    dark?: boolean;
  },
) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.desc)}">
<link rel="canonical" href="${esc(o.url)}">
${o.noindex ? '<meta name="robots" content="noindex">' : ""}
${o.alternate ? `<link rel="alternate" type="text/markdown" href="${esc(o.alternate)}">` : ""}
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.desc)}">
<meta property="og:url" content="${esc(o.url)}">
<meta property="og:site_name" content="${BRAND}">
<meta name="twitter:card" content="summary">
<link rel="icon" type="image/svg+xml" href="/keystand-mark.svg">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0b1020">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;600&display=swap">
<link rel="stylesheet" href="/style.css">
${
    (o.ld ?? []).map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, "\\u003c")}</script>`)
      .join("\n")
  }
</head>
<body${o.dark ? ' class="home"' : ""}>
<header class="nav"><div class="nav-in">
  <a class="brand" href="/"><span class="brand-marks">${glyph}${glyphRev}</span><span class="wordmark">${WORDMARK}</span></a>
  <nav class="nav-links"><a href="/keys/">Sites</a><a href="/docs/">Docs</a><a href="/docs/#agents">For agents</a><a href="/#how">How it works</a><a href="${GITHUB_URL}">GitHub</a></nav>
  <a class="btn btn-sm" href="${INSTALL_PATH}">Install</a>
</div></header>
<main>${o.body}</main>
<footer class="foot"><div class="wrap foot-in">
  <span class="brand"><span class="brand-marks">${glyph}${glyphRev}</span><span class="wordmark">${WORDMARK}</span></span>
  <p>Get API keys from your own logged-in browser. Every fact on this site links to its source and the date we checked it.</p>
  <p class="foot-links"><a href="/keys/">All sites</a><a href="/docs/">Docs</a><a href="/docs/#security">Security</a><a href="/llms.txt">llms.txt</a><a href="/keys/index.json">JSON</a><a href="${GITHUB_URL}">GitHub</a></p>
</div></footer>
<script>document.addEventListener("click",e=>{const t=e.target.closest("[data-group]");if(t){const g=t.dataset.group,k=t.dataset.key;document.querySelectorAll('[data-group="'+g+'"]').forEach(x=>x.classList.toggle("on",x===t));document.querySelectorAll('[data-panel="'+g+'"]').forEach(x=>{x.hidden=x.dataset.key!==k});return}const b=e.target.closest("[data-copy]");if(!b)return;navigator.clipboard&&navigator.clipboard.writeText(b.dataset.copy).then(()=>{b.textContent="Copied";setTimeout(()=>b.textContent="Copy",1400)})});</script>
</body>
</html>
`;
}

// ---------- home and directory ----------

function directory(pages: Page[], heading: string): string {
  const cats = byCategory(pages);
  return `<section class="dir wrap" id="sites">
  <div class="dir-head"><h2>${
    esc(heading)
  }</h2><p class="muted">${pages.length} sites. Each page says where the key lives, what it costs, and how to get it in one command.</p></div>
  <div class="dir-layout">
    <nav class="dir-cats" aria-label="Categories">${
    cats.map(([c, ps]) => `<a href="#${slug(c)}">${esc(c)}<span>${ps.length}</span></a>`).join("")
  }</nav>
    <div>${
    cats.map(([c, ps]) =>
      `<h3 class="dir-cat" id="${slug(c)}">${
        ps.length >= 2 ? `<a href="/keys/category/${slug(c)}/">${esc(c)}</a>` : esc(c)
      }</h3><ul class="grid">${ps.map((p) => siteCard(p)).join("")}</ul>`
    ).join("")
  }</div>
  </div>
</section>`;
}

function siteTerminal(p: Page, i: number): string {
  const f = facts(p);
  const h = host(f.keysPage ?? "") || p.name;
  return `<pre data-panel="site" data-key="${esc(p.site)}"${i ? " hidden" : ""}><code><span class="ln">1</span><span class="t-dim">$</span> ${CLI} get ${
    esc(p.site)
  }
<span class="ln">2</span><span class="t-dim">  opening ${esc(h)} in your browser…</span>
<span class="ln">3</span><span class="t-ok">✓</span> key created
<span class="ln">4</span><span class="t-ok">✓</span> ${esc(f.env ?? "API_KEY")} → .env  <span class="t-dim">(value hidden)</span>
<span class="ln">5</span>
<span class="ln">6</span><span class="t-dim"># full guide:</span> <a href="/keys/${esc(p.site)}/">keystand.dev/keys/${esc(p.site)}</a></code></pre>`;
}

function renderIndex(pages: Page[]): string {
  const ready = pages.filter((p) => live(p) && facts(p).level);
  const pick = [...ready, ...pages.filter((p) => !ready.includes(p) && live(p))].slice(0, 8);
  const icons = pick.map((p, i) =>
    `<button type="button" class="ic${i ? "" : " on"}" data-group="site" data-key="${esc(p.site)}">${
      tile(p, "ic")
    }${esc(p.name)}</button>`
  ).join("");
  const body = `
<section class="hero">
  <div class="hero-icon">${mark}</div>
  <h1>${HERO_HTML}</h1>
  <p class="hero-sub">${esc(HERO_SUB)}</p>
  <div class="hero-cta"><a class="btn" href="${INSTALL_PATH}">Install ${BRAND}</a><a class="ghost" href="/keys/">Browse ${pages.length} sites →</a></div>
</section>
<section class="sec">
  <h2>Get a key <em>this morning</em></h2>
  <p class="lead">One command per site. Pick one.</p>
  <div class="icons">${icons}</div>
  <div class="term"><div class="term-bar"><span></span><span></span><span></span><em>terminal</em></div>${
    pick.map(siteTerminal).join("")
  }</div>
</section>
<section class="how wrap" id="how">
  <h2 class="center">How it works</h2>
  <div class="how-grid">
    <div><span class="num">1</span><h3>Stay logged in</h3><p>Use the sites you already use. Accounts, payments and paid plans stay with you.</p></div>
    <div><span class="num">2</span><h3>Your agent asks</h3><p>It runs <code>${CLI} get &lt;site&gt;</code> instead of asking you to paste a key into chat.</p></div>
    <div><span class="num">3</span><h3>The key lands in .env</h3><p>${BRAND} makes the key in your browser and writes it to .env or your vault. Your agent uses it without ever seeing it.</p></div>
  </div>
</section>
<div class="cards wrap">
  <div class="c">
    <div class="row"><span>k_7f3a</span><span>openai</span><span class="chip g">active</span></div>
    <div class="row"><span>k_21c9</span><span>groq</span><span class="chip g">active</span></div>
    <div class="row"><span>k_b04e</span><span>deepseek</span><span class="chip y">expires in 4 days</span></div>
    <div class="row"><span>k_9d12</span><span>resend</span><span class="chip r">revoked</span></div>
    <h3>Remembers every key</h3><p>Which site, which account, which row on the keys page. It reuses a working key instead of making another.</p>
  </div>
  <div class="c">
<pre class="c-pre"><code>$ ${CLI} revoke k_9d12 --yes
<span class="t-ok">✓</span> matched the row on resend.com
<span class="t-ok">✓</span> revoked on the site
<span class="t-ok">✓</span> removed from .env and the Keychain</code></pre>
    <h3>Revokes on the site itself</h3><p>Only keys it made, only after it has matched the exact row. Then it cleans up every copy.</p>
  </div>
</div>
${directory(pages.filter(live), "Get an API key for…")}
<p class="cat-others wrap">Comparing options: <a href="/free-ai-api-keys/">which sites are free</a> · <a href="/api-key-formats/">every key format</a>.</p>`;
  return layout({
    title: `${BRAND}: API keys for your agent, from your own browser`,
    desc: `${HERO}. ${HERO_SUB}`,
    url: `${SITE_URL}/`,
    body,
    dark: true,
    ld: [{
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: BRAND,
      url: `${SITE_URL}/`,
      description: `${HERO}. ${HERO_SUB}`,
    }],
  });
}

function renderDocs(pages: Page[]): string {
  const toc: [string, string][] = [
    ["install", "Install"],
    ["first-key", "Your first key"],
    ["how", "How it works"],
    ["commands", "Commands"],
    ["stores", "Where keys go"],
    ["agents", "For AI agents"],
    ["human", "When you're needed"],
    ["security", "Security"],
  ];
  const code = (s: string) => `<pre class="code"><code>${s}</code></pre>`;
  const cmds: [string, string][] = [
    [`${CLI} get &lt;site&gt;`, "Reuse a working key for the site, or make one. Writes it to .env (or your stores)."],
    [`${CLI} get &lt;site&gt; --to env,op`, "Also file the key in 1Password. Any built-in store works."],
    [`${CLI} get &lt;site&gt; --dry-run`, "Show what would happen. Touches nothing."],
    [`${CLI} init`, "Scan a repo: which keys it needs and where they should go. Writes .keystand.json."],
    [`${CLI} up`, "Get every key the repo lists. Reuses first, makes only what's missing."],
    [`${CLI} list`, "Every key it made: id, site, account, where it lives, expiry."],
    [`${CLI} check`, "Is each key still valid? Uses the site's free check endpoint."],
    [`${CLI} where &lt;id&gt;`, "Everywhere a key is: stores, deploy secrets, local files. Never the value."],
    [`${CLI} rotate &lt;id&gt;`, "New key everywhere the old one was; the old one retires after a grace period."],
    [`${CLI} revoke &lt;id&gt; --yes`, "Revoke on the website, then delete every stored copy."],
    [`${CLI} doctor`, "Check the helper, the extension and your stores."],
  ];
  const stores = [
    ".env (default, 0600, gitignored)",
    "macOS Keychain",
    "1Password",
    "Bitwarden",
    "Doppler",
    "HashiCorp Vault",
    "Infisical",
    "AWS Secrets Manager",
    "GCP Secret Manager",
    "pass",
    "GitHub Actions secrets",
    "Vercel",
    "Cloudflare Workers",
    "Fly.io",
    "Supabase",
    "Firebase",
  ];
  const body = `
<div class="wrap docs">
  <nav class="docs-toc" aria-label="On this page"><p class="side-label">Docs</p>${
    toc.map(([id, t]) => `<a href="#${id}">${t}</a>`).join("")
  }<p class="side-label" style="margin-top:18px">Sites</p><a href="/keys/">All ${pages.length} sites</a></nav>
  <article class="docs-body">
    <header class="page-head"><p class="eyebrow">Docs</p><h1>Get API keys <em>without the chore</em></h1>
    <p class="lede">${BRAND} is a small helper on your machine plus a Chrome extension. Your agent asks for a key; ${BRAND} makes it in the browser where you're already logged in and writes it where your code reads it.</p>
    <p class="note">Early preview. It runs on macOS and Linux with Chrome 137 or newer and Python 3.9+, nothing else to install. In the repo, the command is called <code>keystand-py</code> (the Python build); it was called <code>keyrack</code> before 2026-12-06.</p></header>

    <section id="install"><h2>Install</h2>
      <ol class="steps">
        <li>Get the code from <a href="${GITHUB_URL}">GitHub</a> and put the folder somewhere permanent.${
    code(`git clone ${GITHUB_URL}\ncd keystand`)
  }</li>
        <li>Start the helper and leave it running. It listens on 127.0.0.1 only.${code(`./keystand-py serve`)}</li>
        <li>Load the extension: open <code>chrome://extensions</code>, turn on Developer mode, click <b>Load unpacked</b> and pick the <code>extension/</code> folder. Use your main Chrome profile, the one where you're logged in to things.</li>
        <li>Check the setup.${code(`./keystand-py doctor`)}</li>
      </ol>
    </section>

    <section id="first-key"><h2>Your first key</h2>
      <p>Log in to the site in Chrome (say, <a href="/keys/groq/">Groq</a>). Then, from your project folder:</p>
      ${
    code(
      `<span class="t-dim">$</span> ${CLI} get groq\n  <span class="t-dim">opening console.groq.com in your browser…</span>\n  <span class="t-ok">✓</span> key created\n  <span class="t-ok">✓</span> GROQ_API_KEY → .env  <span class="t-dim">(value hidden)</span>`,
    )
  }
      <p>Run it again and ${BRAND} reuses the same key instead of making a new one. Each <a href="/keys/">site page</a> shows the exact command, the env var and what the key looks like.</p>
    </section>

    <section id="how"><h2>How it works</h2>
      ${
    code(
      `agent ── ${CLI} get groq ──▶ helper (127.0.0.1) ◀── Chrome extension
                                │                  (your logged-in browser)
                                ▼
                   GROQ_API_KEY → .env, Keychain, 1Password…`,
    )
  }
      <ul class="plain">
        <li><b>Recipes.</b> Each site's flow (where the keys page is, which button makes a key, where the key appears) is saved as a recipe: plain data, no secrets, no code. Official recipes are signed and checked before they run.</li>
        <li><b>The extension</b> replays the recipe in your browser and reads the new key. It can sign you in when a site asks, and pauses for you on a CAPTCHA or a paid plan.</li>
        <li><b>The helper</b> puts the key in your stores and remembers it in a ledger: site, account, label, where it went. Never the value.</li>
      </ul>
    </section>

    <section id="commands"><h2>Commands</h2>
      <div class="table-wrap"><table><tbody>${
    cmds.map(([c, d]) => `<tr><td><code>${c}</code></td><td>${d}</td></tr>`).join("")
  }</tbody></table></div>
    </section>

    <section id="stores"><h2>Where keys go</h2>
      <p>By default, your project's <code>.env</code> plus a recovery copy in the macOS Keychain (or the Linux keyring). Point it anywhere else with <code>--to</code> or a config file:</p>
      <ul class="pills">${stores.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p class="note">${BRAND} only places keys. Your vault's own tools (<code>op run</code>, <code>doppler run</code>, framework .env loading) hand them to your app.</p>
    </section>

    <section id="agents"><h2>For AI agents</h2>
      <p>Agents should never ask a user to paste an API key into chat. When a key is missing:</p>
      ${code(`${CLI} get &lt;site&gt; --json`)}
      <div class="table-wrap"><table><thead><tr><th>Exit</th><th>Means</th><th>Do</th></tr></thead><tbody>
        <tr><td><code>0</code></td><td>ok</td><td>The key is in the env var. Use it through the environment; don't print it.</td></tr>
        <tr><td><code>2</code></td><td>needs a human</td><td>Tell the user the one step in <code>human.action</code> (unlock a vault, solve a CAPTCHA) and stop.</td></tr>
        <tr><td><code>3</code></td><td>partial</td><td>The key works; some stores are pending. <code>${CLI} sync</code> retries.</td></tr>
        <tr><td><code>1</code></td><td>error</td><td>Report <code>error</code> to the user.</td></tr>
      </tbody></table></div>
      <p>Machine-readable: <a href="/llms.txt">llms.txt</a>, <a href="/keys/index.json">keys/index.json</a>, the <a href="/free-ai-api-keys/">free-tier comparison</a> and <a href="/api-key-formats/">key formats</a> as Markdown, and a Markdown copy of every site page (<a href="/keys/deepseek.md">example</a>). The skill for Claude Code ships with the CLI: <code>${CLI} skill-md</code>.</p>
    </section>

    <section id="human"><h2>When you're needed</h2>
      <p>CAPTCHAs, paying, paid plans and accepting terms stay with you. ${BRAND} never does those. Signed out of a site? Your agent can sign you in, or Keystand waits for you.</p>
      <p>If something fails at or after the "create key" click, a key may already exist, so ${BRAND} never retries by itself. The extension popup shows the keys page and a paste box, and the pasted key is stored like any other.</p>
    </section>

    <section id="security"><h2>Security</h2>
      <ul class="plain">
        <li>Your agent never sees a key. Nothing prints it; it goes straight to .env (0600, gitignored) or your vault.</li>
        <li>The helper binds to localhost and refuses web pages. Only the CLI can ask for a key.</li>
        <li>Recipes are signed data, not code, and can act only on their own site's domains.</li>
        <li>The ledger holds metadata: site, account, label, a hash. No keys, no file paths.</li>
        <li>Revoke happens only for keys ${BRAND} made, only after it has matched the exact row on the site.</li>
      </ul>
    </section>
  </article>
</div>`;
  return layout({
    title: `Docs · ${BRAND}`,
    desc:
      `Install ${BRAND}, get your first API key, and learn the commands, stores and rules for agents. ${BRAND} makes API keys in your logged-in browser and writes them to .env.`,
    url: `${SITE_URL}/docs/`,
    body,
    dark: true,
  });
}

// ---------- the free-tier comparison hub ----------

// Everything here is computed from the per-site facts: no invented numbers, the lede is arithmetic.
function freeRows(pages: Page[]): Page[] {
  const rank = (p: Page) => (facts(p).pricing.freeTier === true ? 0 : facts(p).pricing.freeTier === null ? 1 : 2);
  return [...pages].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function renderFreeHtml(pages: Page[]): string {
  const rows = freeRows(pages);
  const freeN = pages.filter((p) => facts(p).pricing.freeTier === true).length;
  const cardFreeN = pages.filter((p) => facts(p).pricing.freeTier === true && facts(p).pricing.cardRequired === true)
    .length;
  const total = pages.length;
  const url = `${SITE_URL}/free-ai-api-keys/`;
  const title = `Free API keys: ${freeN} of ${total} sites have one (${new Date().getFullYear()}) · ${BRAND}`;
  const cardBit = cardFreeN === 0
    ? "none of them needs a card first"
    : `${cardFreeN} of them ${cardFreeN === 1 ? "asks" : "ask"} for a card first`;
  const desc = `${freeN} of the ${total} sites we have checked have a free tier; ${cardBit}. Key prefixes, env vars and the verified keys page for each site.`;
  const cell = (v: boolean | null) => (v === true ? "yes" : v === false ? "no" : "not checked");
  const body = `<div class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/keys/">API keys</a><span>/</span>free</nav>
  <header class="page-head">
    <h1>Free API keys, compared</h1>
    <p class="lede">${freeN} of the ${total} sites below have a free tier; ${cardBit}. Each row links to that site's page: where the key lives, the env var it goes in, the key format, how to test it and how to revoke it.</p>
  </header>
  <div class="table-wrap"><table><thead><tr><th>Site</th><th>Free tier</th><th>Card needed</th><th>Key starts with</th><th>Env var</th><th>Checked</th></tr></thead><tbody>${
    rows.map((p) => {
      const f = facts(p);
      return `<tr><td><a href="/keys/${p.site}/">${esc(p.name)}</a></td><td>${
        cell(f.pricing.freeTier)
      }</td><td>${cell(f.pricing.cardRequired)}</td><td>${
        f.prefixes.length ? `<code>${esc(f.prefixes.join(", "))}</code>` : "not stated"
      }</td><td>${f.env ? `<code>${esc(f.env)}</code>` : "not stated"}</td><td>${
        f.verifiedAt ?? "not yet"
      }</td></tr>`;
    }).join("")
  }</tbody></table></div>
  <p class="cat-others">Dates are when we last checked the site's own pages. <a href="/api-key-formats/">API key formats</a> · <a href="/keys/">every site</a>, page by page.</p>
</div>`;
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: "API keys", item: `${SITE_URL}/keys/` },
        { "@type": "ListItem", position: 3, name: "Free API keys", item: url },
      ],
    },
  ];
  return layout({ title, desc, url, body, ld, alternate: `${SITE_URL}/free-ai-api-keys.md` });
}

function renderFreeMd(pages: Page[]): string {
  const rows = freeRows(pages);
  const freeN = pages.filter((p) => facts(p).pricing.freeTier === true).length;
  const out: string[] = [
    `# Free API keys, compared`,
    "",
    `${freeN} of the ${pages.length} sites we have checked have a free tier. Each row links to that site's page: where the key lives, the env var, the key format, testing, revoking.`,
    "",
    "| Site | Free tier | Card needed | Key starts with | Env var |",
    "|---|---|---|---|---|",
  ];
  for (const p of rows) {
    const f = facts(p);
    const cell = (v: boolean | null) => (v === true ? "yes" : v === false ? "no" : "not checked");
    out.push(
      `| [${p.name}](${SITE_URL}/keys/${p.site}/) | ${cell(f.pricing.freeTier)} | ${
        cell(f.pricing.cardRequired)
      } | ${f.prefixes.join(", ") || "not stated"} | ${f.env ?? "not stated"} |`,
    );
  }
  out.push(
    "",
    `Dates for each site's last check are on its page. You make the account; ${BRAND} makes the key: \`${CLI} get <site>\`.`,
  );
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------- the key-format reference hub ----------

function renderFormatsHtml(pages: Page[]): string {
  const rows = [...pages].sort((a, b) => a.name.localeCompare(b.name));
  const prefixN = pages.filter((p) => facts(p).prefixes.length > 0).length;
  const shownN = pages.filter((p) => facts(p).shownOnce === true).length;
  const total = pages.length;
  const url = `${SITE_URL}/api-key-formats/`;
  const title = `API key formats: prefixes and lengths for ${total} sites (${new Date().getFullYear()}) · ${BRAND}`;
  const desc = `${prefixN} of ${total} keys start with a known prefix. Lengths, shown-only-once warnings and env vars for every site, each with its checked date.`;
  const once = (v: boolean | null) => (v === true ? "yes" : v === false ? "no" : "not stated");
  const body = `<div class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/keys/">API keys</a><span>/</span>formats</nav>
  <header class="page-head">
    <h1>API key formats</h1>
    <p class="lede">${prefixN} of the ${total} keys below start with a recognizable prefix; ${shownN} of the sites warn that the key is shown only once, so copy it when you make it. Each row links to that site's page: where the key lives, what it costs, how to test it and how to revoke it.</p>
  </header>
  <div class="table-wrap"><table><thead><tr><th>Site</th><th>Starts with</th><th>Length</th><th>Shown only once</th><th>Env var</th><th>Checked</th></tr></thead><tbody>${
    rows.map((p) => {
      const f = facts(p);
      return `<tr><td><a href="/keys/${p.site}/">${esc(p.name)}</a></td><td>${
        f.prefixes.length ? `<code>${esc(f.prefixes.join(", "))}</code>` : "not documented"
      }</td><td>${f.length ?? "not documented"}</td><td>${once(f.shownOnce)}</td><td>${
        f.env ? `<code>${esc(f.env)}</code>` : "not stated"
      }</td><td>${f.verifiedAt ?? "not yet"}</td></tr>`;
    }).join("")
  }</tbody></table></div>
  <p class="cat-others">Comparing costs? <a href="/free-ai-api-keys/">Free API keys, compared</a> · <a href="/keys/">every site</a>, page by page.</p>
</div>`;
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: "API keys", item: `${SITE_URL}/keys/` },
        { "@type": "ListItem", position: 3, name: "API key formats", item: url },
      ],
    },
  ];
  return layout({ title, desc, url, body, ld, alternate: `${SITE_URL}/api-key-formats.md` });
}

function renderFormatsMd(pages: Page[]): string {
  const rows = [...pages].sort((a, b) => a.name.localeCompare(b.name));
  const prefixN = pages.filter((p) => facts(p).prefixes.length > 0).length;
  const out: string[] = [
    "# API key formats",
    "",
    `${prefixN} of the ${pages.length} keys start with a recognizable prefix. Lengths, shown-only-once warnings and env vars for every site.`,
    "",
    "| Site | Starts with | Length | Shown only once | Env var |",
    "|---|---|---|---|---|",
  ];
  for (const p of rows) {
    const f = facts(p);
    const once = f.shownOnce === true ? "yes" : f.shownOnce === false ? "no" : "not stated";
    out.push(
      `| [${p.name}](${SITE_URL}/keys/${p.site}/) | ${f.prefixes.join(", ") || "not documented"} | ${
        f.length ?? "not documented"
      } | ${once} | ${f.env ?? "not stated"} |`,
    );
  }
  out.push(
    "",
    `Dates for each site's last check are on its page.`,
    `Comparing costs: ${SITE_URL}/free-ai-api-keys/. You make the account; ${BRAND} makes the key: \`${CLI} get <site>\`.`,
  );
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function renderKeysIndex(pages: Page[]): string {
  return layout({
    title: `How to get an API key for ${pages.length} AI and developer services · ${BRAND}`,
    desc: `Where to create API keys for ${
      pages.slice(0, 12).map((p) => p.name).join(", ")
    } and more: free tiers, key formats, testing and revoking.`,
    url: `${SITE_URL}/keys/`,
    body:
      `<div class="wrap page-head"><h1>API keys, site by site</h1><p class="lede">Where each key lives, what it costs, what it looks like, and how to get it with one command.</p><p class="cat-others">Hunting a free tier? <a href="/free-ai-api-keys/">Free API keys, compared</a>. Curious what a key looks like? <a href="/api-key-formats/">API key formats</a>.</p></div>${
        directory(pages, "All sites")
      }`,
  });
}

// ---------- styles ----------

const CSS = `
:root{color-scheme:light;
 --bg:#fff;--ink:#0f1b3d;--on-blue:#fff;--surface:#f4f6fb;--text:#1f2a44;--muted:#5a6683;--faint:#5a6683;--line:#e3e8f2;--line-2:#c9d2e3;
 --link:#2549c9;--link-2:#2549c9;--blue:#2f5bea;--blue-tint:#e8eeff;
 --ok:#15803d;--ok-tint:#dcfce7;--warn:#a16207;--warn-tint:#fef3c7;--danger:#c2410c;--danger-tint:#ffedd5;
 --code-bg:#0f1b3d;--code-ink:#dbe4ff;--code-dim:#8790a8;--code-title:#8ea7ff;--code-line:#1d2a52;
 --radius:18px;--shadow:0 1px 2px rgba(20,32,74,.07);--shadow-lg:0 16px 40px rgba(20,32,74,.15)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;
 --bg:#0b1020;--ink:#eef2ff;--on-blue:#0b1020;--code-bg:#060a16;--surface:#121a30;--text:#d5dcf0;--muted:#9aa6c4;--faint:#9aa6c4;--line:#26314f;--line-2:#3a4769;
 --link:#8ea7ff;--link-2:#8ea7ff;--blue:#6f8fff;--blue-tint:#1a2550;
 --ok:#34d399;--ok-tint:#0f2a1a;--warn:#fbbf24;--warn-tint:#2a2108;--danger:#fb923c;--danger-tint:#2b160a;
 --shadow:0 1px 2px rgba(0,0,0,.35);--shadow-lg:0 16px 40px rgba(0,0,0,.5)}}
*{box-sizing:border-box}
html{background:var(--bg);scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--text);font:400 16px/1.65 "Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
a{color:var(--link);text-decoration-color:color-mix(in srgb,var(--link) 35%,transparent);text-underline-offset:3px}
a:hover{color:var(--link-2);text-decoration-color:currentColor}
code,pre{font-family:"IBM Plex Mono",ui-monospace,monospace}
:not(pre)>code{font-size:.86em;background:var(--surface);border:1px solid var(--line);padding:.08em .38em;border-radius:6px;white-space:nowrap;color:var(--text)}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px}
h1,h2,h3{letter-spacing:-.02em;line-height:1.15;margin:0}
h1{font:700 clamp(2rem,4.2vw,2.8rem)/1.12 "Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.025em;color:var(--ink)}
h1 em,h2 em{color:var(--blue)}
h2{font:700 1.4rem/1.2 "Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;letter-spacing:-.015em;margin:0 0 14px;color:var(--ink)}
.agents-line{font-size:.92rem;color:var(--muted);margin:0}
.agents-line strong{color:var(--text);font-weight:600}
h3{font-size:1rem;font-weight:600}
p{margin:0 0 12px}
.muted{color:var(--muted)}
a:focus-visible,button:focus-visible{outline:2px solid rgba(47,91,234,.55);outline-offset:2px}
/* nav */
.nav{position:sticky;top:0;z-index:10;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.nav-in{max-width:1120px;margin:0 auto;padding:12px 20px;display:flex;align-items:center;gap:24px}
.brand{display:inline-flex;align-items:center;gap:10px;color:var(--text);text-decoration:none}
.brand-marks{display:inline-flex;align-items:center;flex:none}
.glyph{display:block;height:22px;width:auto}
.glyph-r{display:none}
@media (prefers-color-scheme:dark){.glyph{display:none}.glyph-r{display:block}}
.wordmark{font-weight:800;letter-spacing:-.035em;font-size:1.08rem;color:var(--ink)}
.nav-links{display:flex;gap:20px;margin-left:auto;font-size:.92rem}
.nav-links a{color:var(--muted);text-decoration:none}
.nav-links a:hover{color:var(--text)}
.btn{display:inline-flex;align-items:center;gap:8px;background:var(--blue);color:var(--on-blue);text-decoration:none;font-weight:600;
 padding:10px 20px;border-radius:999px;font-size:.95rem;border:0;box-shadow:0 6px 16px rgba(47,91,234,.28);transition:filter .15s,transform .15s}
.btn:hover{filter:brightness(1.06);transform:translateY(-1px)}
.btn-sm{padding:6px 14px;font-size:.88rem;box-shadow:none}
.btn-ghost{background:transparent;color:inherit;border:1px solid currentColor;box-shadow:none}
/* page head */
.crumbs{display:flex;gap:8px;flex-wrap:wrap;font-size:.85rem;color:var(--faint);margin:28px 0 18px}
.crumbs a{color:var(--muted);text-decoration:none}
.crumbs a:hover{color:var(--text)}
.page-head{margin-bottom:32px}
.page-head .lede,.lede{color:var(--muted);font-size:1.08rem;margin-top:10px;max-width:46rem}
/* two-column page */
.layout{display:grid;grid-template-columns:320px minmax(0,1fr);gap:48px;align-items:start;padding-bottom:64px}
.content>section{padding:0 0 36px;margin:0 0 36px;border-bottom:1px solid var(--line)}
.content>section:last-child{border-bottom:0}
.card{background:var(--bg);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.side{position:sticky;top:76px;padding:20px;background:var(--surface)}
.side-head{display:flex;gap:12px;align-items:center;margin-bottom:18px}
.side-name{font-weight:600;font-size:1.1rem;margin:0}
.chip{display:inline-block;margin:2px 0 0;font-size:.78rem;color:var(--muted)}
.side-label{font-size:.8rem;font-weight:500;color:var(--muted);margin:0 0 6px}
.side-note{font-size:.85rem;color:var(--muted);margin:8px 0 16px}
.facts{margin:0 0 14px;border-top:1px solid var(--line)}
.fact{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid var(--line);font-size:.9rem}
.fact dt{color:var(--muted)}
.fact dd{margin:0;text-align:right;font-weight:500;display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end}
.side-links{display:flex;gap:16px;margin-top:14px;font-size:.88rem}
.ext{color:var(--text);text-decoration:none;display:inline-flex;gap:3px}
.ext span{color:var(--faint)}
.badge{display:inline-flex;align-items:center;gap:7px;font-size:.8rem;font-weight:500;padding:4px 10px;border-radius:999px}
.badge-ok{background:var(--ok-tint);color:var(--ok)}
.badge-muted{background:var(--surface);color:var(--muted);border:1px solid var(--line)}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor}
/* command */
.cmd{display:flex;align-items:center;gap:10px;background:var(--code-bg);color:var(--code-ink);border-radius:12px;padding:10px 10px 10px 14px;font-size:.88rem}
.cmd-label{display:none}
.cmd code{background:none;border:0;padding:0;color:var(--code-ink);font-size:inherit;flex:1;font-family:"IBM Plex Mono",monospace;white-space:nowrap;overflow-x:auto}
.cmd code::before{content:"$ ";color:var(--code-dim)}
.copy{font:500 .75rem "IBM Plex Mono",monospace;background:#ffffff14;color:var(--code-ink);border:1px solid #ffffff1f;border-radius:6px;padding:4px 9px;cursor:pointer}
.copy:hover{background:#ffffff24}
/* tiles */
.tile{display:inline-grid;place-items:center;flex:none;border-radius:10px;background:var(--blue-tint);color:var(--blue);font-weight:700}
.tile-md{width:32px;height:32px;font-size:.95rem;border-radius:8px}
.tile-lg{width:48px;height:48px;font-size:1.3rem}
/* prose */
.prose p{font-size:1.04rem;line-height:1.75}
.byline{font-size:.88rem;color:var(--muted);margin-top:4px}
.src{font-size:.78rem;color:var(--faint);margin:10px 0 0}
.src a{color:var(--faint)}
.note{font-size:.92rem;color:var(--muted)}
.sub{margin:22px 0 10px}
/* flow (text left, panel right) */
.flow{list-style:none;padding:0;margin:0;display:grid;gap:14px}
.flow-step{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.05fr);gap:20px;align-items:center;padding:18px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg);box-shadow:var(--shadow)}
.flow-text h3{margin:8px 0 6px}
.flow-text p{color:var(--muted);font-size:.94rem;margin:0}
.num{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;border:1px solid var(--line-2);font:500 .78rem "IBM Plex Mono",monospace;color:var(--muted);background:var(--bg)}
.panel{margin:0;background:var(--code-bg);border-radius:12px;overflow:hidden;color:var(--code-ink)}
.panel figcaption{font:500 .72rem "IBM Plex Mono",monospace;color:var(--code-title);padding:8px 14px;border-bottom:1px solid var(--code-line)}
.panel pre{margin:0;padding:12px 14px;font-size:.84rem;line-height:1.6;overflow-x:auto}
.panel code{white-space:pre-wrap;word-break:break-word}
#errors .panel,#test .panel{margin-bottom:12px}
.t-dim{color:var(--code-dim)}
.t-ok{color:#4ade80}
.t-agent{color:var(--code-title)}
.ideas{list-style:none;padding:0;margin:0;display:grid;gap:8px}
.ideas li{padding:12px 14px;border:1px solid var(--line);border-radius:12px;font-size:.95rem;background:var(--surface)}
.agent{padding:20px;background:var(--surface)}
.content>section.agent{padding:20px;border:1px solid var(--line)}
.agent h2{font-size:1.05rem;margin-bottom:8px}
.agent p{margin:0;color:var(--muted);font-size:.95rem}
.steps{counter-reset:s;list-style:none;padding:0;margin:0}
.steps li{counter-increment:s;position:relative;padding:0 0 12px 38px}
.steps li::before{content:counter(s);position:absolute;left:0;top:1px;width:24px;height:24px;border-radius:50%;border:1px solid var(--line-2);
 display:grid;place-items:center;font:500 .78rem "IBM Plex Mono",monospace;color:var(--muted);background:var(--bg)}
.plain{padding-left:18px}
.plain li{margin:4px 0}
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:.93rem}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--muted);font-size:.8rem}
tbody tr:nth-child(even){background:color-mix(in srgb,var(--surface) 55%,transparent)}
/* cards grid */
.grid{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.site-card{display:flex;flex-direction:column;gap:10px;height:100%;padding:16px;border:1px solid var(--line);border-radius:var(--radius);
 text-decoration:none;color:var(--text);background:var(--bg);box-shadow:var(--shadow);transition:border-color .15s,transform .15s,box-shadow .15s}
.site-card:hover{border-color:color-mix(in srgb,var(--blue) 45%,var(--line));transform:translateY(-1px);box-shadow:var(--shadow-lg)}
.site-card-top{display:flex;gap:10px;align-items:center}
.site-card-what{font-size:.86rem;color:var(--muted);line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.site-card-meta{display:flex;gap:6px;margin-top:auto}
.pill{font-size:.72rem;font-weight:500;padding:2px 8px;border-radius:999px;background:var(--surface);border:1px solid var(--line);color:var(--muted)}
.pill-ok{color:var(--ok);background:var(--ok-tint);border-color:transparent}
/* home */
.hero{text-align:center;padding:96px 20px 80px;background:radial-gradient(600px 300px at 50% 0%,var(--blue-tint),transparent 70%)}
.hero-icon{width:64px;height:64px;margin:0 auto 34px;filter:drop-shadow(0 12px 28px rgba(47,91,234,.35))}
.hero-icon svg{width:100%;height:100%;display:block}
.hero h1{font-size:clamp(2.8rem,7vw,5.2rem);line-height:1;max-width:18ch;margin:0 auto 22px;text-wrap:balance}
.hero-sub{max-width:34rem;margin:0 auto 34px;color:var(--muted);font-size:1.08rem}
.hero-cta{display:flex;gap:20px;justify-content:center;align-items:center;flex-wrap:wrap}
.ghost{color:var(--link);text-decoration:none;font-weight:600}.ghost:hover{color:var(--link-2);text-decoration:underline}
.sec{max-width:880px;margin:0 auto;padding:56px 20px 72px;text-align:center}
.sec h2{font-size:clamp(2.2rem,5vw,2.9rem)}
.sec h2 em{color:var(--blue)}
.lead{color:var(--muted);margin:0 auto 30px}
.center{text-align:center}
.icons{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin-bottom:20px}
.ic{display:flex;flex-direction:column;align-items:center;gap:7px;font:400 .76rem "Hanken Grotesk",sans-serif;color:var(--faint);cursor:pointer;background:none;border:0;padding:0;width:64px}
.tile-ic{width:46px;height:46px;border-radius:12px;font-size:1rem;border:1px solid transparent;background:var(--surface);color:var(--muted);font-weight:700}
.ic:hover{color:var(--muted)}
.ic.on{color:var(--text)}.ic.on .tile-ic{background:var(--blue-tint);border-color:color-mix(in srgb,var(--blue) 30%,transparent);color:var(--blue);box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 18%,transparent)}
.term{margin:0;width:100%;text-align:left;background:var(--code-bg);border:1px solid var(--code-line);border-radius:14px;overflow:hidden;box-shadow:var(--shadow-lg)}
.term-bar{display:flex;gap:7px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--code-line)}
.term-bar span{width:11px;height:11px;border-radius:50%;background:#2e3a63}
.term-bar em{font:500 .75rem "IBM Plex Mono",monospace;color:var(--code-title);font-style:normal;margin-left:8px}
.term pre{margin:0;padding:20px 22px;font-size:.88rem;line-height:1.9;color:var(--code-ink);overflow-x:auto}
.term pre a{color:var(--code-title)}
.ln{color:#3a4a80;margin-right:18px;user-select:none}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding-top:8px;padding-bottom:40px}
.c{border:1px solid var(--line);border-radius:16px;background:var(--bg);padding:22px;min-height:280px;display:flex;flex-direction:column;box-shadow:var(--shadow)}
.c h3{font-size:1rem;font-weight:600;margin:auto 0 6px;color:var(--text)}
.c p{color:var(--muted);font-size:.92rem;margin:0}
.c .row{display:flex;gap:12px;align-items:center;font:.8rem "IBM Plex Mono",monospace;color:var(--muted);padding:9px 0;border-bottom:1px solid var(--line)}
.c-pre{margin:0;font-size:.8rem;line-height:1.9;color:var(--muted);white-space:pre-wrap}
.c .chip{margin-left:auto;font:.7rem "IBM Plex Mono",monospace;padding:2px 7px;border-radius:5px;color:inherit}
.g{background:var(--ok-tint);color:var(--ok)!important}.y{background:var(--warn-tint);color:var(--warn)!important}.r{background:var(--danger-tint);color:var(--danger)!important}
/* docs */
.eyebrow{display:inline-block;font:500 .74rem "IBM Plex Mono",monospace;text-transform:uppercase;letter-spacing:.08em;color:var(--blue);margin:0 0 14px}
.docs{display:grid;grid-template-columns:200px minmax(0,1fr);gap:56px;padding-top:56px;padding-bottom:80px}
.docs-toc{position:sticky;top:80px;align-self:start;display:flex;flex-direction:column;gap:2px}
.docs-toc a{color:var(--muted);text-decoration:none;font-size:.92rem;padding:5px 10px;border-radius:8px}
.docs-toc a:hover{background:var(--surface);color:var(--text)}
.docs-body{max-width:760px}
.docs-body section{padding:36px 0;border-top:1px solid var(--line);scroll-margin-top:70px}
.docs-body .steps li{padding-bottom:18px}
.code{margin:10px 0 4px;background:var(--code-bg);border:1px solid var(--code-line);border-radius:12px;padding:14px 16px;font-size:.86rem;line-height:1.7;color:var(--code-ink);overflow-x:auto}
.code code{white-space:pre}
.pills{list-style:none;padding:0;margin:14px 0;display:flex;flex-wrap:wrap;gap:8px}
.pills li{font-size:.85rem;padding:5px 11px;border:1px solid var(--line);border-radius:999px;color:var(--muted)}
td code{white-space:nowrap}
@media (max-width:900px){.docs{grid-template-columns:1fr;gap:24px}.docs-toc{position:static;flex-direction:row;flex-wrap:wrap}.cards{grid-template-columns:1fr}}
.how{padding:64px 20px 24px}
.how-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:28px}
.how-grid h3{margin:12px 0 6px;font-size:1.05rem}
.how-grid p{color:var(--muted);font-size:.95rem}
.dir{padding-top:40px;padding-bottom:72px}
.dir-head{margin-bottom:24px}
.dir-layout{display:grid;grid-template-columns:200px minmax(0,1fr);gap:40px;align-items:start}
.dir-cats{position:sticky;top:76px;display:flex;flex-direction:column;gap:2px}
.dir-cats a{display:flex;justify-content:space-between;padding:6px 10px;border-radius:8px;color:var(--muted);text-decoration:none;font-size:.9rem}
.dir-cats a:hover{background:var(--surface);color:var(--text)}
.dir-cats span{color:var(--faint);font-size:.8rem}
.dir-cat{margin:28px 0 12px;font-size:.95rem;color:var(--muted);font-weight:600;scroll-margin-top:80px}
.dir-cat a{color:inherit;text-decoration:none}
.dir-cat a:hover{text-decoration:underline}
.cat-others{color:var(--muted);font-size:.9rem;margin:24px 0 12px}
.cat-others a{color:var(--link);text-decoration:none}
.cat-others a:hover{text-decoration:underline}
.dir-cat:first-child{margin-top:0}
/* footer */
.foot{border-top:1px solid var(--line);padding:32px 0 48px;color:var(--muted);font-size:.88rem}
.foot-in{display:grid;gap:8px}
.foot .brand .glyph,.foot .brand .glyph-r{height:18px}
.foot .wordmark{font-size:1rem}
.foot-links{display:flex;gap:18px;flex-wrap:wrap}
.foot-links a{color:var(--muted)}
.foot-links a:hover{color:var(--text)}
/* responsive */
@media (max-width:900px){
 .layout{grid-template-columns:1fr;gap:28px}
 .side{position:static}
 .flow-step{grid-template-columns:1fr}
 .dir-layout{grid-template-columns:1fr}
 .dir-cats{position:static;flex-direction:row;flex-wrap:wrap;gap:6px}
 .dir-cats a{border:1px solid var(--line);gap:8px}
 .how-grid{grid-template-columns:1fr}
 .nav-links{display:none}
 .nav .btn{margin-left:auto}
}

`;

async function write(path: string, text: string) {
  await Deno.mkdir(path.replace(/\/[^/]+$/, ""), { recursive: true });
  await Deno.writeTextFile(path, text);
}

export async function build(out = OUT): Promise<string[]> {
  const pages: Page[] = [];
  for await (const e of Deno.readDir(`${ROOT}site/data`)) {
    if (!e.name.endsWith(".json")) continue;
    const data = (await readJson(`${ROOT}site/data/${e.name}`))!;
    const site = data.site as string;
    pages.push({
      site,
      name: data.name,
      data,
      brief: await readJson(`${ROOT}briefs/${site}.json`),
      recipe: await readJson(`${ROOT}recipes/${site}.json`),
      patterns: await readJson(`${ROOT}patterns/${site}.json`),
    });
  }
  pages.sort((a, b) => a.name.localeCompare(b.name));
  await Deno.remove(out, { recursive: true }).catch(() => {});
  const written: string[] = [];
  const put = async (rel: string, text: string) => {
    await write(`${out}/${rel}`, text);
    written.push(rel);
  };

  await put("style.css", CSS.trim() + "\n");
  await put("keystand-mark.svg", (await Deno.readTextFile(FAVICON_SVG)).trim() + "\n");
  await put("index.html", renderIndex(pages));
  await put("keys/index.html", renderKeysIndex(pages));
  await put("docs/index.html", renderDocs(pages));
  for (const p of pages) {
    await put(`keys/${p.site}/index.html`, renderPage(p, pages));
    await put(`keys/${p.site}.md`, renderMd(p, pages));
  }
  // Category hub pages: every category with two or more sites. Categories with one site get
  // no page (the directory anchor and the site page cover them).
  const cats = byCategory(pages);
  for (const [c, ps] of cats) {
    if (ps.length >= 2) await put(`keys/category/${slug(c)}/index.html`, renderCat(c, ps, cats));
  }
  await put("free-ai-api-keys/index.html", renderFreeHtml(pages));
  await put("free-ai-api-keys.md", renderFreeMd(pages));
  await put("api-key-formats/index.html", renderFormatsHtml(pages));
  await put("api-key-formats.md", renderFormatsMd(pages));
  await put(
    "keys/index.json",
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
              page: `${SITE_URL}/keys/${p.site}/`,
              markdown: `${SITE_URL}/keys/${p.site}.md`,
              keysPage: f.keysPage,
              envVar: f.env,
              prefixes: f.prefixes,
              length: f.length,
              freeTier: f.pricing.freeTier ?? null,
              cardRequired: f.pricing.cardRequired ?? null,
              shownOnce: f.shownOnce,
              verified: f.level ? { level: f.level, at: f.verifiedAt } : null,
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
      `> How to get an API key for AI and developer services, and a tool that gets it for you: \`${CLI} get <site>\` creates the key in the user's logged-in browser and writes it to their .env or vault without the agent ever seeing it.`,
      "",
      "Agents: never ask a user to paste an API key into chat. If a key is missing, run `" + CLI +
      " get <site>` (exit 2 means a human step is needed; the output says which).",
      "",
      "## Commands",
      "",
      "- `keystand get <site>`: reuse a working key for the site, or make one; writes .env or the configured stores. `--json` for machine output.",
      "- `keystand init` / `keystand up`: scan a repo for the keys it needs; `up` gets every missing one.",
      "- `keystand list` / `keystand check` / `keystand where <id>`: the ledger, key validity, everywhere a key lives — never the value.",
      "- `keystand rotate <id>` / `keystand revoke <id> --yes`: new key everywhere the old one was; revoke on the site, then every copy.",
      "- `keystand skill-md`: the agent skill for this CLI.",
      "",
      "Exit codes: 0 ok (the key is in the env var; read it from the environment, never print it); 2 needs a human (one step, in `human.action`); 3 partial (the key works, some stores pending; `keystand sync` retries); 1 error.",
      "",
      "## Sites",
      "",
      ...pages.filter(live).map((p) => `- [${keyName(p.name)}](${SITE_URL}/keys/${p.site}.md): ${answer(p)}`),
      "",
      "## Compare",
      "",
      `- [Free API keys, compared](${SITE_URL}/free-ai-api-keys.md): which of the ${pages.length} sites have a free tier, which want a card, key prefixes and env vars`,
      `- [API key formats](${SITE_URL}/api-key-formats.md): prefixes, lengths, shown-only-once warnings and env vars for every site`,
      "",
      "## Data",
      "",
      `- [All sites as JSON](${SITE_URL}/keys/index.json): keys page, env var, key prefixes and lengths, free tier, verification date`,
      "",
      "## Docs",
      "",
      `- [Install, commands, stores, security](${SITE_URL}/docs/): how the helper, the extension and the stores fit together.`,
      "",
    ].join("\n"),
  );
  await put("robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  const lastmod = (p: Page) =>
    [p.data.pricing?.fetchedAt, p.data.steps?.fetchedAt, p.brief?.updated, p.recipe?.verified?.at].filter(Boolean)
      .sort().at(-1);
  await put(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      [
        `  <url><loc>${SITE_URL}/</loc></url>`,
        `  <url><loc>${SITE_URL}/keys/</loc></url>`,
        `  <url><loc>${SITE_URL}/free-ai-api-keys/</loc><lastmod>${
          pages.map(lastmod).filter(Boolean).sort().at(-1)
        }</lastmod></url>`,
        `  <url><loc>${SITE_URL}/api-key-formats/</loc><lastmod>${
          pages.map(lastmod).filter(Boolean).sort().at(-1)
        }</lastmod></url>`,
        `  <url><loc>${SITE_URL}/docs/</loc></url>`,
        ...cats.flatMap(([c, ps]) =>
          ps.length >= 2
            ? [`  <url><loc>${SITE_URL}/keys/category/${slug(c)}/</loc><lastmod>${
              ps.map(lastmod).filter(Boolean).sort().at(-1)
            }</lastmod></url>`]
            : []
        ),
        ...pages.filter(live).map((p) =>
          `  <url><loc>${SITE_URL}/keys/${p.site}/</loc><lastmod>${lastmod(p)}</lastmod></url>`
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
      body: `<header class="hero"><h1>Not here.</h1><p class="lede"><a href="/keys/">See every site</a>, compare <a href="/free-ai-api-keys/">free tiers</a> and <a href="/api-key-formats/">key formats</a>.</p></header>`,
    }),
  );
  return written;
}

if (import.meta.main) {
  const files = await build();
  console.log(`site: ${files.length} files -> ${OUT.replace(ROOT, "")} (${SITE_URL})`);
}
