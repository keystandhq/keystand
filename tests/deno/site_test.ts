// The public site: builds from repo data, leaks nothing key- or person-shaped, every page has its SEO basics,
// key pages follow the content rules (site/STYLE.md), and the docs cover every command the CLI has.
import { assert, assertEquals } from "./_assert.ts";
import { build, freeLead, freePeriod, MAX_STEPS, PROPS, WORKS_WITH } from "../../site/build.ts";
import {
  cmdUrl,
  COMMANDS,
  dispatchedCommands,
  documentedFlags,
  GLOBAL_FLAG_NAMES,
  GROUPS,
  guides,
  recipeSubcommands,
  usageCommands,
  usageLines,
  usageSegments,
} from "../../site/docs.ts";
import { REF } from "../../site/commands.ts";
import { keyForms, RELEASE_KEYS } from "../../tools/release_sign.ts";

// Same shape as the engine's key pattern: 24+ key characters with a letter and a digit.
const KEY_RE = /[A-Za-z0-9_-]{24,}/g;
const looksLikeKey = (s: string) => /[A-Za-z]/.test(s) && /\d/.test(s);

/** Build once into a temp dir for every test in this file. */
async function withSite(fn: (out: string, files: string[]) => Promise<void>) {
  const out = await Deno.makeTempDir();
  try {
    await fn(out, await build(out));
  } finally {
    await Deno.remove(out, { recursive: true });
  }
}

const read = (out: string, rel: string) => Deno.readTextFile(`${out}/${rel}`);
const exists = (path: string) => Deno.stat(path).then(() => true, () => false);
const keyPages = (files: string[]) => files.filter((f) => /^get\/[^/]+\/index\.html$/.test(f));

Deno.test("site builds, and no page carries an email or a key-shaped string", () =>
  withSite(async (out, files) => {
    assert(files.includes("llms.txt") && files.includes("sitemap.xml") && files.includes("get/index.json"));
    // https://keystand.dev/install.sh is site/install.sh byte for byte (tests/deno/install_test.ts tests the script)
    assertEquals(
      await read(out, "install.sh"),
      await Deno.readTextFile(new URL("../../site/install.sh", import.meta.url)),
    );
    assertEquals(
      await read(out, "install.ps1"),
      await Deno.readTextFile(new URL("../../site/install.ps1", import.meta.url)),
    );
    // The release signing key's PUBLIC half is pinned in install.sh on purpose (tools/release_sign.ts); only its exact
    // pinned forms are allowed, nothing else key-shaped.
    const pins = await Promise.all(Object.entries(RELEASE_KEYS).map(([id, pub]) => keyForms(id, pub)));
    for (const rel of files) {
      let text = await read(out, rel);
      if (rel === "install.sh" || rel === "install.ps1") {
        for (const p of pins) {
          for (const f of [p.sshPublicKey, p.spkiB64, p.sshFingerprint]) text = text.replaceAll(f, "PIN");
        }
      }
      // URLs (sources, docs) may hold long ids; everything else may not.
      const stripped = text.replace(/https?:\/\/[^\s"'<>)\]]+/g, "URL").replace(/fonts\.googleapis\.com[^"]*/g, "");
      assert(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(stripped), `email-like text in ${rel}`);
      const keyish = (stripped.match(KEY_RE) ?? []).filter(looksLikeKey);
      assertEquals(keyish, [], `key-shaped text in ${rel}`);
      if (rel.endsWith(".html") && !text.includes('content="noindex"')) {
        assert(/<title>[^<]{10,}<\/title>/.test(text), `title in ${rel}`);
        assert(/<link rel="canonical" href="https:\/\//.test(text), `canonical in ${rel}`);
        assert(/<meta name="description" content="[^"]{30,}">/.test(text), `description in ${rel}`);
      }
    }
    const llms = await read(out, "llms.txt");
    for (const rel of files.filter((f) => /^keys\/[^/]+\.md$/.test(f))) {
      const html = await read(out, rel.replace(/\.md$/, "/index.html"));
      const pending = html.includes('content="noindex"');
      // reviewed pages are listed; swarm drafts awaiting review are built but never listed
      assertEquals(llms.includes(`/${rel}`), !pending, `llms.txt and ${rel}`);
    }
  }));

/** site/data by site id, for checking the free hub against the facts. */
// deno-lint-ignore no-explicit-any
const sitePages: Record<string, any> = Object.fromEntries(
  [...Deno.readDirSync(new URL("../../site/data", import.meta.url))]
    .filter((e) => e.name.endsWith(".json"))
    .map((e) => JSON.parse(Deno.readTextFileSync(new URL(`../../site/data/${e.name}`, import.meta.url))))
    .map((d) => [d.site, d]),
);

Deno.test("the free-tier hub: grouped cards with a logo tile, the command and only the badges the data supports", () =>
  withSite(async (out) => {
    const html = await read(out, "free-ai-api-keys/index.html");
    const md = await read(out, "free-ai-api-keys.md");
    const groups = [...html.matchAll(/<section class="fk-g[^"]*" id="([a-z-]+)"/g)].map((m) => m[1]);
    assertEquals(groups[0], "llm-tokens", "LLM tokens first");
    const js = await read(out, "site.js");
    assert(js.includes(".fk-jump") && js.includes("fk-all"), "the category chips filter the page");
    const jump = html.match(/<nav class="fk-jump"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
    assertEquals([...jump.matchAll(/href="#([a-z-]+)"/g)].map((m) => m[1]), groups, "one chip per group");
    const cards = [...html.matchAll(/<li class="fk-card"[\s\S]*?<\/li>/g)].map((m) => m[0]);
    const free = Object.values(sitePages).filter((d) => d.pricing?.value?.freeTier === true);
    assertEquals(cards.length, free.length, "one card per free tier, each site once");
    for (const d of free) {
      const card = cards.find((c) => c.includes(`data-site="${d.site}"`));
      assert(card, `card for ${d.site}`);
      assert(/class="tile tile-lg/.test(card), `logo tile for ${d.site}`);
      assert(card.includes(`data-copy="keystand get ${d.site}"`), `command for ${d.site}`);
      const need = d.pricing.value.cardRequired ?? d.signup?.value?.card ?? null;
      assertEquals(card.includes("No card needed"), need === false, `no-card badge for ${d.site}`);
      assertEquals(card.includes("Card needed"), need === true, `card badge for ${d.site}`);
      assert(md.includes(`\`keystand get ${d.site}\``), `${d.site} in the markdown twin`);
      // the big figure is a number from the site's own facts
      const lead = card.match(/<p class="fk-lead"><b>([^<]+)<\/b>/)?.[1];
      for (const n of lead?.replace(/,/g, "").match(/\d+/g) ?? []) {
        assert(String(d.pricing.value.free ?? "").replace(/,/g, "").includes(n), `${d.site}: ${n} is in its facts`);
      }
    }
  }));

Deno.test("the free-tier hub: a renewing or credits badge only when the pricing text says which", () => {
  assertEquals(freePeriod("1,000 free API credits per month"), "month");
  assertEquals(freePeriod("Free models allow 50 requests a day"), "day");
  assertEquals(freePeriod("A one-time $5 promotional credit"), "once");
  assertEquals(freePeriod("Free for up to 50,000 monthly retained users"), null);
  assertEquals(freePeriod("Free at $0 per seat / month with 512 MB of file storage"), null);
  assertEquals(freePeriod("The Starter plan has no monthly fee"), null);
  assertEquals(freePeriod("$100 in free credits with 2 concurrent sessions"), null);
  assertEquals(freeLead("tavily", "1,000 free API credits per month"), ["1,000", "credits / month"]);
  assertEquals(freeLead("tavily", "500 free API credits per month"), null);
});

Deno.test("the free-tier hub lists every site with a free tier, has a markdown twin, and home and docs link it", () =>
  withSite(async (out, files) => {
    assert(files.includes("free-ai-api-keys/index.html") && files.includes("free-ai-api-keys.md"));
    const free = await read(out, "free-ai-api-keys/index.html");
    assert(free.includes('rel="alternate"'), "alternate markdown link in the free hub");
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const isFree = sitePages[site].pricing?.value?.freeTier === true;
      assertEquals(free.includes(`href="/get/${site}/"`), isFree, `${site} is on the free hub iff its data says free`);
      assert((await read(out, `get/${site}.md`)).includes("/free-ai-api-keys/"), `free-tier link in ${site}.md`);
    }
    for (const page of ["index.html", "docs/index.html"]) {
      assert((await read(out, page)).includes('href="/free-ai-api-keys/"'), `${page} links the free hub`);
    }
    const llms = await read(out, "llms.txt");
    assert(llms.includes("/free-ai-api-keys.md"), "free twin in llms.txt");
    assert(llms.includes("## Commands") && llms.includes("/docs/"), "commands and docs in llms.txt");
    assert(
      llms.includes("/setup.md") && llms.includes("/llms-full.txt") && llms.includes("keystand start"),
      "setup for agents",
    );
    assert((await read(out, "llms-full.txt")).includes("keystand get"), "the one-file docs");
    assert((await read(out, "sitemap.xml")).includes("/free-ai-api-keys/"), "free hub in the sitemap");
  }));

Deno.test("key pages: '<Site> API key', the how-to answer is short steps then the keystand command", () =>
  withSite(async (out, files) => {
    const pages = keyPages(files);
    assert(pages.length > 10, "key pages built");
    for (const rel of pages) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      assert(/<h1>(Is the [^<]+ API key free\?|[^<]+ API key)<\/h1>/.test(html), `H1 is the free question in ${site}`);
      assert(/<h2>Use the [^<]+ API<\/h2>/.test(html), `"Use the <Site> API" in ${site}`);
      const how = html.match(/<section id="how" data-how>([\s\S]*?)<\/section>/)?.[1];
      assert(how, `"How to get" section in ${site}`);
      assert(/<h2>How to get an? [^<]+ API key<\/h2>/.test(how), `the question heading in ${site}`);
      assert(!/by hand<\/h2>/i.test(how), `no "by hand" heading in ${site}`);
      const steps = how.match(/<ol class="steps" data-manual-steps>([\s\S]*?)<\/ol>/)?.[1] ?? "";
      const n = (steps.match(/<li>/g) ?? []).length;
      assert(n >= 1 && n <= MAX_STEPS, `${site}: ${n} manual steps (1-${MAX_STEPS})`);
      assert(how.includes(`keystand get ${site}`), `the keystand command answers the question in ${site}`);
      assert(how.indexOf("<ol") < how.indexOf(`keystand get ${site}`), `steps first, then keystand, in ${site}`);
      // JSON-LD: an FAQ whose answer has both the steps and the command; never a HowTo
      assert(!/"@type":"HowTo"/.test(html), `no HowTo schema in ${site}`);
      const faq = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)]
        .map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "FAQPage");
      assert(faq, `FAQPage JSON-LD in ${site}`);
      const a = faq.mainEntity[0].acceptedAnswer.text as string;
      assert(
        /^Getting it by hand is a multi-step process: 1\. /.test(a) && a.includes(`keystand get ${site}`),
        `FAQ answer in ${site}`,
      );
      // the md twin has the same shape
      const md = await read(out, `get/${site}.md`);
      const mdHow = md.split(/^## How to get/m)[1]?.split(/^## /m)[0] ?? "";
      const mdSteps = (mdHow.match(/^\d+\. /gm) ?? []).length;
      assert(mdSteps >= 1 && mdSteps <= MAX_STEPS && mdHow.includes(`keystand get ${site}`), `md how-to in ${site}`);
    }
    const llms = await read(out, "llms.txt");
    for (const line of llms.split("\n").filter((l) => /^- \[.*\/get\/[a-z0-9-]+\.md\)/.test(l))) {
      // the index line carries the free/paid facts and the command; the steps live in the twin it links
      assert(/Or: `keystand get [a-z0-9-]+`/.test(line), `llms.txt line ends with the keystand command: ${line}`);
      assert(!line.includes("By hand:"), `llms.txt line has no inline steps: ${line}`);
    }
  }));

Deno.test("no key formats anywhere on the site: no format section, no formats hub, no prefix fields", () =>
  withSite(async (out, files) => {
    assert(!files.some((f) => f.startsWith("api-key-formats")), "no formats hub page or twin");
    for (const rel of files) {
      const text = await read(out, rel);
      assert(!text.includes("api-key-formats"), `link to the formats hub in ${rel}`);
      if (rel.startsWith("get/") || rel === "index.html" || rel.startsWith("free-ai-api-keys")) {
        // (an SDK error may quote "Invalid API key format"; that's the site's own message, not a format section)
        assert(
          !/(>|^|- )Key format|Keys? starts? with|Starts with<|what a key looks like/im.test(text),
          `key-format text in ${rel}`,
        );
      }
    }
    const idx = JSON.parse(await read(out, "get/index.json"));
    for (const [site, s] of Object.entries<Record<string, unknown>>(idx.sites)) {
      for (const k of ["prefixes", "length", "regex", "shownOnce", "steps"]) {
        assert(!(k in s), `${k} for ${site} in index.json`);
      }
    }
    // no "by hand" section heading survives anywhere (the question is asked, steps stay short)
    for (const rel of files.filter((f) => f.endsWith(".html") || f.endsWith(".md"))) {
      const text = await read(out, rel);
      assert(!/Get (an? )?[^<\n]*key by hand/i.test(text), `old "by hand" section in ${rel}`);
    }
  }));

Deno.test("recipe notes never reach the site (same rule as the feed)", () =>
  withSite(async (out, files) => {
    const all = (await Promise.all(files.map((f) => read(out, f)))).join("\n");
    for (const site of ["groq", "openai", "virlo"]) {
      const r = JSON.parse(await Deno.readTextFile(new URL(`../../recipes/${site}.json`, import.meta.url)));
      const notes = [r.verified?.notes, ...r.steps.map((s: { note?: string }) => s.note), r.revoke?.note].filter(
        Boolean,
      );
      for (const n of notes) assert(!all.includes(String(n).slice(0, 40)), `recipe note from ${site} leaked`);
    }
  }));

Deno.test("homepage: the HERO_LINES headline, bold not italic, three value props with video slots, a short hero", () =>
  withSite(async (out) => {
    const home = await read(out, "index.html");
    assert(home.includes("<span>Stop copy-pasting API keys.</span><span>Let your agents fetch them.</span>"));
    assert(home.includes("<title>Keystand: API keys for AI agents, fetched from your browser</title>"));
    for (
      const h of [
        "Never wait on an API key.",
        "From fetch to revoke.",
        "Open source, end to end.",
      ]
    ) {
      assert(home.includes(`<h2>${h}</h2>`), `value prop: ${h}`);
    }
    // every slot has a poster that ships; a <video> only where its mp4 ships too (local files, no embeds)
    assert(!/<iframe|youtube\.com|youtu\.be/.test(home), "no embedded players");
    for (const v of PROPS.map((p) => p.video)) {
      assert(home.includes(`/video/${v}.jpg`), `poster for ${v}`);
      assert(await exists(`${out}/video/${v}.jpg`), `poster file for ${v}`);
      if (home.includes(`src="/video/${v}.mp4"`)) assert(await exists(`${out}/video/${v}.mp4`), `video file ${v}`);
    }
    // icons: the .ico (old browsers, crawlers), the SVG, a 192 PNG and the iOS home-screen icon all ship and are linked
    for (const f of ["favicon.ico", "keystand-mark.svg", "icon-192.png", "apple-touch-icon.png"]) {
      assert(home.includes(`href="/${f}"`), `head links ${f}`);
      assert(await exists(`${out}/${f}`), `${f} ships`);
    }
    // the value props are vertical sections (one per prop, alternating sides), not a row of three cards
    assert((home.match(/<section class="prop prop-[ab]"/g) ?? []).length === 3, "three stacked value-prop sections");
    // the hero ends at the install line, which carries the GitHub icon (the copy icon is added by the script)
    const hero = home.slice(home.indexOf('<section class="hero"'), home.indexOf("</section>"));
    assert(hero.includes("curl -fsSL https://keystand.dev/install.sh | sh"));
    assert(hero.includes('class="pill-ic" href="https://github.com/keystandhq/keystand"'), "GitHub icon in the line");
    assert(!/class="btn|terms-line|class="term"/.test(hero), "no buttons, fine print or terminal in the hero");
    const css = await read(out, "style.css");
    assert(!/font-style:\s*italic/.test(css), "no italics in the stylesheet");
    for (const rel of ["index.html", "get/groq/index.html", "docs/index.html"]) {
      assert(!/<(h[1-4])[^>]*>[^<]*<(em|i)>/.test(await read(out, rel)), `no italic heading in ${rel}`);
    }
  }));

Deno.test("search: a GET form to /get/ on every page, cards carry their search text, get/index.json has aliases", () =>
  withSite(async (out) => {
    for (const rel of ["index.html", "get/index.html", "get/openai/index.html"]) {
      const html = await read(out, rel);
      assert(
        /<form class="hsearch" action="\/get\/" method="get" role="search" data-site-search id="hsearch">/.test(html),
        rel,
      );
    }
    const keys = await read(out, "get/index.html");
    assert(/data-site="openai" data-search="[^"]*OPENAI_API_KEY/.test(keys), "the directory card is searchable");
    const idx = JSON.parse(await read(out, "get/index.json"));
    assert(Object.values<Record<string, unknown>>(idx.sites).every((s) => Array.isArray(s.aliases)), "aliases");
  }));

Deno.test("terms: /terms/ is built from legal/terms.md, carries its version line, and every page links it", () =>
  withSite(async (out, files) => {
    const src = await Deno.readTextFile(new URL("../../legal/terms.md", import.meta.url));
    const version = src.split("\n").find((l) => /^Version: /.test(l))!;
    assert(version, "legal/terms.md has a version line");
    assert(files.includes("terms/index.html"), "/terms/ built");
    const terms = await read(out, "terms/index.html");
    assert(terms.includes(version.replace(/^Version: /, "").split(" ")[0]), "the version date on /terms/");
    assert(terms.includes("Version: "), "the version line on /terms/");
    for (const rel of files.filter((f) => f.endsWith(".html"))) {
      assert((await read(out, rel)).includes('href="/terms/">Terms</a>'), `footer Terms link in ${rel}`);
    }
  }));

Deno.test("docs: every command in the CLI usage block and dispatch has a docs entry", () =>
  withSite(async (out, files) => {
    const usage = usageCommands(usageLines());
    assert(usage.length > 30, `usage block parsed (${usage.length} commands)`);
    for (const c of ["get", "doctor", "settings", "profiles", "mcp", "skill-md", "learn", "heal", "facts", "adopt"]) {
      assert(usage.includes(c), `usage parser finds ${c}`);
    }
    const all = [...new Set([...usage, ...dispatchedCommands(), ...recipeSubcommands()])];
    assert(all.includes("recipe lint") && all.includes("copy") && all.includes("readkey"), "recipe subcommands parsed");
    const missing = all.filter((c) => !COMMANDS[c]);
    assertEquals(missing, [], "commands without a docs entry in site/commands.ts REF");
    const docs = (await Promise.all(
      files.filter((f) => f.startsWith("docs/") && f.endsWith(".html")).map((f) => read(out, f)),
    ))
      .join("\n");
    for (const c of Object.keys(REF)) {
      assert(docs.includes(`id="cmd-${c.replace(/ /g, "-")}"`), `docs anchor for ${c}`);
    }
    const index = JSON.parse(await read(out, "docs/search.json"));
    assert(index.length > 50 && index.some((e: { url: string }) => e.url.includes("#cmd-get")), "docs search index");
    for (const c of Object.keys(REF)) {
      assert(index.some((e: { url: string }) => e.url.endsWith(`#cmd-${c.replace(/ /g, "-")}`)), `search covers ${c}`);
    }
    for (const g of guides()) {
      assert(index.some((e: { url: string }) => e.url === `/docs/${g.path}/`), `search covers guide ${g.path}`);
    }
    for (
      const p of ["docs/concepts/stores/index.html", "docs/concepts/settings/index.html"]
    ) {
      assert(files.includes(p), `${p} built`);
    }
  }));

Deno.test("docs: every flag the CLI's usage text names is in that command's flags table", () => {
  const segs = usageSegments();
  assert(segs.some((s) => s.source === "error"), "usage errors read from src/cli");
  const gaps: string[] = [];
  for (const s of segs) {
    const flags = s.text.match(/--[a-z][a-z0-9-]*/g) ?? [];
    if (s.key === null) {
      for (const f of flags) if (!GLOBAL_FLAG_NAMES.has(f)) gaps.push(`global ${f}`);
      continue;
    }
    const r = REF[s.key];
    if (!r) {
      gaps.push(`no entry for "${s.key}" (${s.text})`);
      continue;
    }
    const have = documentedFlags(r);
    for (const f of flags) if (!have.has(f)) gaps.push(`${s.key}: ${f} (from "${s.text}")`);
  }
  assertEquals(gaps, [], "flags without a row in site/commands.ts");
});

Deno.test("docs: each command entry has a purpose, an example, a page, and links that resolve", () => {
  const groups = new Set(GROUPS.map((g) => g.id));
  for (const [k, r] of Object.entries(REF)) {
    assert(groups.has(r.group), `${k}: group ${r.group} exists`);
    assert(r.summary.length > 20, `${k}: a summary`);
    assert(r.examples.length >= 1 && r.examples.length <= 3, `${k}: 1-3 examples`);
    for (const [cmd] of r.examples) {
      assert(!/keystand-py|@/.test(cmd), `${k}: example uses keystand and placeholders (${cmd})`);
    }
    for (const rel of r.related) cmdUrl(rel); // throws for an unknown command
  }
});

Deno.test("docs: guides, sidebar groups, on-this-page, pager, and no Python build anywhere", () =>
  withSite(async (out, files) => {
    const gs = guides();
    assert(gs.length >= 9, `${gs.length} guides`);
    for (const g of gs) assert(files.includes(`docs/${g.path}/index.html`), `guide ${g.path} built`);
    const page = await read(out, "docs/guides/first-key/index.html");
    for (const s of ["Get started", "Guides", "Commands", "Concepts", "Security"]) {
      assert(page.includes(`<p class="label">${s}</p>`), `sidebar group ${s}`);
    }
    assert(page.includes('aria-label="On this page"') && page.includes('class="pager"'), "toc and pager");
    for (const rel of files.filter((f) => f.startsWith("docs/") && f.endsWith(".html"))) {
      const html = await read(out, rel);
      assert(!html.includes("{{include"), `unexpanded include in ${rel}`);
      assert(!html.includes("TODO"), `a TODO reached ${rel}`);
      assert(!/keystand-py|docs\/legacy/.test(html.replace(/href="[^"]*"/g, "")), `the removed Python build in ${rel}`);
    }
  }));

// ---------- answer first, free vs paid with a date, questions, SEO limits (site/STYLE.md "Key pages") ----------

const visible = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/g, " ").split(/\s+/).filter(Boolean);

Deno.test("key pages answer first: at most 150 words from the H1 to the keystand command, the facts strip after", () =>
  withSite(async (out, files) => {
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      const body = html.slice(html.indexOf("<h1"));
      const before = body.slice(0, body.indexOf('<div class="cmd"'));
      const n = visible(before).length;
      assert(n <= 150, `${site}: ${n} words before the keystand command`);
      assert(body.indexOf('id="pricing"') < body.indexOf('id="how"'), `${site}: the pricing before the how-to`);
      assert(body.indexOf('id="how"') < body.indexOf('id="use"'), `${site}: the how-to before the background`);
      assert(!body.includes('class="rail"'), `${site}: no separate facts strip (it repeated the pricing)`);
      assert(!/Bearer token|in the <code>[A-Za-z-]+<\/code> header/.test(html), `${site}: no auth-header jargon`);
    }
  }));

Deno.test("SEO: titles fit 60 characters before the brand, descriptions 155; a clear free/paid answer makes the title and H1 the question", () =>
  withSite(async (out, files) => {
    for (const rel of keyPages(files)) {
      const html = await read(out, rel);
      const site = rel.split("/")[1];
      const data = JSON.parse(await Deno.readTextFile(new URL(`../../site/data/${site}.json`, import.meta.url)));
      const clear = typeof data.pricing?.value?.freeTier === "boolean" && !!data.pricing.value.summary;
      const h1 = html.match(/<h1>([^<]+)<\/h1>/)![1].replace(/&#39;/g, "'");
      const rawTitle = html.match(/<title>([^<]*)<\/title>/)![1];
      if (clear) {
        assert(/^Is the .+ API key free\?$/.test(h1), `question H1 in ${site}: ${h1}`);
        assert(rawTitle.replace(/&#39;/g, "'").startsWith(`${h1} `), `title leads with the H1 in ${site}`);
        assert(html.includes(`<meta property="og:title" content="${rawTitle}">`), `og:title in ${site}`);
        // the answer is the first thing after the H1, in the page and in the .md twin
        const after = html.slice(html.indexOf("</h1>"));
        assert(/^<\/h1><\/div>\s*<p class="kp-answer" data-answer>(Yes\.|No\.|There is no ongoing)/.test(after), site);
        assert(/^(Yes\.|No\.|There is no ongoing)/.test((await read(out, `get/${site}.md`)).split("\n")[2]), site);
        const ld = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)]
          .map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "TechArticle");
        assertEquals(ld.headline, h1, `TechArticle headline matches the H1 in ${site}`);
      } else {
        assert(/ API key/.test(h1) && !h1.startsWith("Is the"), `unchanged H1 in ${site}: ${h1}`);
      }
      const title = html.match(/<title>([^<]*)<\/title>/)![1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
      const desc = html.match(/<meta name="description" content="([^"]*)">/)![1].replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'");
      assert(title.endsWith(" · Keystand") && title.length - " · Keystand".length <= 60, `title length: ${title}`);
      assert(/ API key/.test(title), `title says "API key": ${title}`);
      assert(desc.length <= 155 && desc.length >= 50, `description length ${desc.length}: ${desc}`);
    }
  }));

Deno.test("SEO audit fixes: unique titles, the 155 cap on every page, hub ItemList, describedby, dated articles, llms-full contents", () =>
  withSite(async (out, files) => {
    // every title unique (the two "Several machines" docs pages were the one duplicate), and the concept page
    // is the one renamed to tell them apart
    const titles = new Map<string, string>();
    for (const rel of files.filter((f) => f.endsWith(".html"))) {
      const html = await read(out, rel);
      const title = html.match(/<title>([^<]*)<\/title>/)![1];
      assert(!titles.has(title), `duplicate title "${title}" in ${rel} and ${titles.get(title)}`);
      titles.set(title, rel);
    }
    assert(
      (await read(out, "docs/concepts/multi-machine/index.html")).includes("<h1>Several machines: the design</h1>"),
      "the concept page is the design page",
    );
    assert(
      (await read(out, "docs/guides/several-machines/index.html")).includes("<h1>Several machines</h1>"),
      "the guide keeps the plain title",
    );
    // the description cap holds on every page (docs and category pages ran past it before the layout clamp)
    for (const rel of files.filter((f) => f.endsWith(".html"))) {
      const html = await read(out, rel);
      const desc = html.match(/<meta name="description" content="([^"]*)">/)![1]
        .replace(/&amp;/g, "&").replace(/&#39;/g, "'");
      assert(desc.length <= 155, `${rel}: description is ${desc.length} chars`);
    }
    // category descriptions: the verb agrees with the count ("1 has", "5 have")
    for (const rel of files.filter((f) => /^get\/category\//.test(f))) {
      const html = await read(out, rel);
      const m = html.match(/content="API keys for the \d+ [^"]*? sites we checked; (\d+) (has|have) a free tier\./);
      assert(m, `counted category description in ${rel}`);
      assertEquals(m![2], Number(m![1]) === 1 ? "has" : "have", `verb agrees with the count in ${rel}`);
    }
    // the names people search for are in the two titles that need them
    assert(
      (await read(out, "get/anthropic/index.html")).includes("<h1>Is the Claude (Anthropic) API key free?</h1>"),
      "claude api key",
    );
    assert(
      (await read(out, "get/google-ai-studio/index.html")).includes(
        "<h1>Is the Gemini (Google AI Studio) API key free?</h1>",
      ),
      "gemini api key",
    );
    // the /get/ hub ships an ItemList over the live pages, like the free-tier hub
    const hub = await read(out, "get/index.html");
    const lds = [...hub.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map((m) =>
      JSON.parse(m[1])
    );
    const list = lds.find((x) => x["@type"] === "ItemList");
    assert(list && list.name === "API key pages", "ItemList on the hub");
    const live: string[] = [];
    for (const rel of keyPages(files)) {
      if (!(await read(out, rel)).includes('content="noindex"')) live.push(rel);
    }
    assertEquals(list.itemListElement.length, live.length, "one entry per live key page");
    assert(
      list.itemListElement.every((i: { url: string }) => /^https:\/\/keystand\.dev\/get\/[a-z0-9-]+\/$/.test(i.url)),
      "each entry is a key page URL",
    );
    assertEquals(lds.find((x) => x["@type"] === "BreadcrumbList").itemListElement[1].name, "APIs", "hub breadcrumb");
    // llms.txt v2.1 discovery: the head link and the HTTP Link header
    assert(hub.includes('<link rel="describedby" href="/llms.txt">'), "describedby in the head");
    assert((await read(out, "_headers")).includes('Link: </llms.txt>; rel="describedby"'), "Link header");
    // TechArticle carries datePublished (the page's oldest fact or test date), never after dateModified
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      const ld = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)]
        .map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "TechArticle");
      assert(/^\d{4}-\d{2}-\d{2}$/.test(ld.datePublished), `datePublished in ${site}`);
      assert(ld.datePublished <= ld.dateModified, `${site}: published before modified`);
    }
    // llms-full: a contents index up top, then every live site twin whole
    const full = await read(out, "llms-full.txt");
    assert(full.startsWith("# Keystand: everything in one file"), "the file opens with its index");
    assert(full.includes("## Contents") && full.includes("# Sites: how to get each API key"), "contents and sites");
    for (const rel of files.filter((f) => /^get\/[^/]+\.md$/.test(f))) {
      const pending = (await read(out, rel.replace(/\.md$/, "/index.html"))).includes('content="noindex"');
      assertEquals(full.includes((await read(out, rel)).trim()), !pending, `llms-full holds ${rel}`);
    }
    // the blog post is linked from the home page and the why-keystand guide, not just /blog/
    const post = "/blog/nightly-claude-runs-api-keys/";
    assert(/href="\/blog\/[a-z0-9-]+\/"/.test(await read(out, "index.html")), "home links the newest post");
    assert((await read(out, "docs/guides/why-keystand/index.html")).includes(`href="${post}"`), "guide links the post");
  }));

Deno.test("pricing: a free-vs-paid block on every key page, dated when sourced; no price without a date", () =>
  withSite(async (out, files) => {
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      const sec = html.match(/<section id="pricing">([\s\S]*?)<\/section>/)?.[1];
      assert(sec && /<h2>[^<]+ API pricing: free vs paid<\/h2>/.test(sec), `pricing block in ${site}`);
      assert(sec.includes('class="vs-t ') && sec.includes("vs-t paid"), `free and paid tiles: ${site}`);
      const data = JSON.parse(await Deno.readTextFile(new URL(`../../site/data/${site}.json`, import.meta.url)));
      if (data?.pricing?.fetchedAt && data?.pricing?.source) {
        assert(sec.includes(`Prices as of ${data.pricing.fetchedAt}`), `as-of date in ${site}`);
      }
      const md = await read(out, `get/${site}.md`);
      assert(/^## .+ API pricing: free vs paid$/m.test(md), `pricing block in ${site}.md`);
      assert(md.indexOf("API pricing: free vs paid") < md.indexOf("## How to get"), `${site}.md: pricing, then how-to`);
    }
  }));

/** Build with a draft folder laid over site/data (the swarm preview): `SITE_DATA_OVERLAY`. */
async function withDraft(draft: Record<string, unknown>, fn: (out: string, files: string[]) => Promise<void>) {
  const dir = await Deno.makeTempDir();
  const out = await Deno.makeTempDir();
  const prev = Deno.env.get("SITE_DATA_OVERLAY");
  try {
    await Deno.writeTextFile(`${dir}/${draft.site}.json`, JSON.stringify(draft));
    await Deno.writeTextFile(`${dir}/_report.json`, "{}"); // the validator's report sits beside drafts: skipped
    Deno.env.set("SITE_DATA_OVERLAY", dir);
    await fn(out, await build(out));
  } finally {
    prev === undefined ? Deno.env.delete("SITE_DATA_OVERLAY") : Deno.env.set("SITE_DATA_OVERLAY", prev);
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(out, { recursive: true });
  }
}

const DRAFT = {
  format: "keystand.page/1",
  site: "testsite",
  name: "Testsite",
  category: "search",
  review: "pending",
  what: "Search the web from code.",
  seo: {
    title: "Testsite API key: free tier, pricing and how to get one",
    description: "How to get a Testsite API key: 1,000 free searches a month, no card. Then from $5. Or one command.",
    h1: "Testsite API key",
  },
  pricing: {
    value: {
      freeTier: true,
      free: "1,000 free searches a month, no card needed.",
      cardRequired: false,
      paidWhen: "Once you go past 1,000 searches in a month.",
      paidFrom: "$5 per 1,000 searches",
      summary: "Free to start, then pay per search.",
    },
    source: "https://testsite.example/pricing",
    fetchedAt: "2026-12-08",
  },
  faq: [
    { q: "Is the Testsite API free?", a: "Yes: 1,000 free searches a month, no card needed." },
    { q: "How much does the Testsite API cost?", a: "From $5 per 1,000 searches after the free ones." },
    { q: "How long does it take to get a Testsite API key?", a: "Four short steps, or `keystand get testsite`." },
    { q: "A fourth question is dropped?", a: "At most three are shown." },
  ],
  steps: { value: ["Sign in.", "Open **API keys**.", "Click **Create key**.", "Copy the key."] },
};

Deno.test("drafts preview over site/data: noindex, unlisted, with the free/paid rows, the date and the FAQ", () =>
  withDraft(DRAFT, async (out, files) => {
    assert(files.includes("get/testsite/index.html"), "the draft is built");
    const html = await read(out, "get/testsite/index.html");
    assert(html.includes('content="noindex"'), "pending drafts are noindex");
    assert(!(await read(out, "llms.txt")).includes("/get/testsite"), "pending drafts are not in llms.txt");
    assert(!(await read(out, "sitemap.xml")).includes("/get/testsite/"), "or the sitemap");
    // and no other page links to it (Search Console found noindex drafts through the directory, the category pages
    // and Related, and listed them as "Excluded by noindex tag")
    for (const rel of files.filter((f) => f.endsWith(".html") && f !== "get/testsite/index.html")) {
      assert(!(await read(out, rel)).includes('href="/get/testsite/"'), `${rel} links the pending draft`);
    }
    assert(html.includes("<title>Is the Testsite API key free? Pricing and how to get one · Keystand</title>"));
    assert(html.includes("<h1>Is the Testsite API key free?</h1>"));
    assert(html.includes("data-answer>Yes. Free to start, then pay per search.</p>"), "the answer after the H1");
    assert(html.includes(`content="${DRAFT.seo.description}"`), "the draft's description");
    assert(
      html.includes('<span class="vs-k">Free</span>') && html.includes('<span class="vs-k">Paid</span>'),
      "free and paid tiles",
    );
    assert(html.includes("$5 per 1,000 searches") && html.includes("Prices as of 2026-12-08"), "price with its date");
    const faq = html.match(/<section id="faq">([\s\S]*?)<\/section>/)?.[1] ?? "";
    assertEquals((faq.match(/<h3>/g) ?? []).length, 3, "at most three questions");
    assert(faq.includes("<code>keystand get testsite</code>"), "inline code in answers");
    // FAQPage JSON-LD: its two generated questions, then the page's visible questions (the maintainer, 2026-12-09)
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)]
      .map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "FAQPage");
    assertEquals(ld.mainEntity.length, 5);
    const shown = [...faq.matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1].replace(/&#39;/g, "'"));
    assertEquals(ld.mainEntity.slice(2).map((x: { name: string }) => x.name), shown, "the visible questions, in order");
    assert(
      ld.mainEntity.slice(2).every((x: { acceptedAnswer: { text: string } }) => !/[`*]/.test(x.acceptedAnswer.text)),
    );
    const md = await read(out, "get/testsite.md");
    assert(md.includes("### Is the Testsite API free?") && md.includes("- When you'd pay: Once you go past"));
  }));

Deno.test("a price without a fetch date, or without a number, shows 'See pricing', never a bare claim", () =>
  withDraft({
    ...DRAFT,
    seo: { title: "x".repeat(70), description: "too short", h1: "Something else" },
    pricing: { value: { freeTier: false, paidFrom: "$20/month" }, source: "https://testsite.example/pricing" },
  }, async (out) => {
    const html = await read(out, "get/testsite/index.html");
    const tile = html.match(/<div class="vs-t paid">[\s\S]*?<\/div>/)![0];
    assert(tile.includes("See pricing") && !tile.includes("$20"), "undated price is not shown in the paid tile");
    assert(!html.includes("Prices as of"), "no as-of line without a date");
    assert(html.includes("<h1>Testsite API key</h1>"), "an off-pattern H1 falls back");
    assert(/<title>Testsite API key: pricing and how to get one · Keystand<\/title>/.test(html), "title falls back");
    const desc = html.match(/<meta name="description" content="([^"]*)">/)![1];
    assert(desc.startsWith("How to get a Testsite API key: No free tier."), `description falls back: ${desc}`);
  }));

// The "no key formats" test above looks for wording ("Key format", "starts with"), so it can't see a prefix written
// any other way: "prefixed with xoxb-", "(`sk_`)", "the `ntn_` key", "`grok_` + 97 characters". This one checks every
// key page against that site's own prefixes in patterns/, and for a key length.
Deno.test("no key prefix from patterns/ and no key length on any key page or .md twin (SDK errors aside)", () =>
  withSite(async (out, files) => {
    const lengthOrPrefix =
      /[`'"]\s*\+\s*\d{2,3} characters|\b\d{2,3}-character key|(?:prefixed|begins?) with [`'"]?[a-z]{2,8}[_-]/i;
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const pat = JSON.parse(
        await Deno.readTextFile(new URL(`../../patterns/${site}.json`, import.meta.url)).catch(() => "{}"),
      );
      const prefixes = ((pat.keyTypes ?? []) as { prefixes?: string[] }[]).flatMap((t) => t.prefixes ?? [])
        .filter((x) => x.length >= 3);
      // the site's own SDK error messages are quoted verbatim; URLs may hold anything
      const strip = (t: string) =>
        t.replace(/<section id="errors">[\s\S]*?<\/section>/, "")
          .replace(/## Errors without a key[\s\S]*?(?=\n## |$)/, "")
          .replace(/https?:\/\/[^\s"'<>)\]]+/g, "URL");
      for (const name of [rel, `get/${site}.md`]) {
        const t = strip(await read(out, name));
        for (const pre of prefixes) {
          const re = new RegExp(`(?<![\\w-])${pre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
          assert(!re.test(t), `key prefix ${pre} in ${name}`);
        }
        assert(!lengthOrPrefix.test(t), `key length or prefix in ${name}`);
      }
    }
  }));

Deno.test("the /get/ section is labelled 'APIs' (nav, crumbs, BreadcrumbList, heading); its URL stays /get/", () =>
  withSite(async (out, files) => {
    const idx = await read(out, "get/index.html");
    assert(idx.includes("<h1>APIs</h1>"), "index heading");
    assert(idx.indexOf('class="free-line" href="/free-ai-api-keys/"') > 0, "free keys link on the APIs page");
    assert(
      idx.indexOf('class="free-line"') < idx.indexOf('class="dir-cats"'),
      "the free keys link is above the categories",
    );
    for (const rel of [...keyPages(files), "index.html", "get/index.html", "free-ai-api-keys/index.html"]) {
      const html = await read(out, rel);
      assert(html.includes('<a href="/get/"') && />APIs(<\/span>)?<\/a>/.test(html), `nav label in ${rel}`);
      assert(!/>Keys<\/a>/.test(html), `old "Keys" label in ${rel}`);
    }
    for (const rel of keyPages(files)) {
      const html = await read(out, rel);
      const crumbs = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)]
        .map((m) => JSON.parse(m[1])).find((x) => x["@type"] === "BreadcrumbList");
      assertEquals(crumbs.itemListElement[1].name, "APIs", rel);
      assert(crumbs.itemListElement[1].item.endsWith("/get/"), `crumb URL unchanged in ${rel}`);
    }
  }));

Deno.test("company icons: every site in site/data has a vendored icon or a monogram, recorded with its source", async () => {
  const root = new URL("../../", import.meta.url);
  const manifest = JSON.parse(await Deno.readTextFile(new URL("site/icons.json", root)));
  assertEquals(manifest.source.license, "CC0-1.0");
  assert((await Deno.readTextFile(new URL("THIRD_PARTY_NOTICES", root))).includes("Simple Icons"), "notice");
  for await (const e of Deno.readDir(new URL("site/data/", root))) {
    if (!e.name.endsWith(".json")) continue;
    const site = e.name.slice(0, -5);
    const icon = manifest.icons[site];
    assert(icon, `${site}: no icon entry in site/icons.json`);
    assert(
      (icon.kind === "simple-icons" && icon.slug && icon.fill) ||
        (icon.kind === "monogram" && icon.letter && icon.reason),
      `${site}: icon entry ${JSON.stringify(icon)}`,
    );
    const svg = await Deno.readTextFile(new URL(`site/static/icons/${site}.svg`, root));
    assert(/^<svg[\s>]/.test(svg.trim()), `${site}.svg is an SVG`);
    assert(!/<(script|image|use|foreignObject)\b|href=|url\(/i.test(svg), `${site}.svg loads nothing and runs nothing`);
  }
});

Deno.test("icons on key pages and home chips: local, decorative, sized; no page loads an external image", () =>
  withSite(async (out, files) => {
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      const head = html.match(/<div class="kp-head">([\s\S]*?)<\/div>/)?.[1] ?? "";
      assert(
        new RegExp(
          `<span class="tile tile-lg[^"]*" aria-hidden="true"><img src="/icons/${site}\\.svg" width="\\d+" height="\\d+" alt=""`,
        )
          .test(head),
        `header icon in ${site}`,
      );
      assert(await exists(`${out}/icons/${site}.svg`), `icons/${site}.svg is published`);
    }
    assert(/class="tile tile-sm[^"]*"[^>]*><img src="\/icons\//.test(await read(out, "index.html")), "home chips");
    for (const rel of files.filter((f) => /\.(html|css|js|md)$/.test(f))) {
      const text = await read(out, rel);
      assert(!/<img\b[^>]*\bsrcset?="(?:https?:)?\/\//i.test(text), `external image in ${rel}`);
      assert(
        !/url\(\s*["']?(?:https?:)?\/\//i.test(text.replace(/fonts\.googleapis\.com[^"')]*/g, "")),
        `external CSS url() in ${rel}`,
      );
      for (const img of text.match(/<img\b[^>]*src="\/icons\/[^>]*>/g) ?? []) {
        assert(/\balt=""/.test(img) && /\bwidth="\d+" height="\d+"/.test(img), `icon img in ${rel}: ${img}`);
      }
    }
  }));

Deno.test("key page: 'What is X?' first, topic tags, a neutral safety label that follows the recipe's level (no ticks, no 'verified'), old /keys/ URLs redirect", () =>
  withSite(async (out, files) => {
    const label = (html: string) => html.match(/<aside class="does"[^>]*>\s*<h2>([^<]*)<\/h2>/)?.[1];
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      assert(/<section id="what">\s*<h2>What is [^<]+\?<\/h2>/.test(html), `What is X? in ${site}`);
      assert(
        html.indexOf('id="what"') < html.indexOf('class="cmd"'),
        `${site}: the description comes before the command`,
      );
      assert(!html.includes("Time to a key"), `${site}: no "time to a key" row`);
      const l = label(html);
      assert(
        [
          "Key tested",
          "Sign-up and key tested",
          "Sign-up to account deletion tested",
          "Steps tested",
          "No tested recipe yet",
        ].includes(l ?? ""),
        `${site}: a neutral label, got ${l}`,
      );
      assert(
        /<p class="does-note">[^<]*(does NOT mean|has not tested)/.test(html),
        `${site}: says what it does not mean`,
      );
      assert(!/Last verified/i.test(html) && !html.includes('class="mk"'), `${site}: no last-verified line, no ticks`);
      assert(!/>\s*(Verified|Trusted|Vetted|Safe)\s*</i.test(html), `${site}: no endorsement words`);
      assert(!/\b(a trusted|trusted,|verified API|safe API)\b/i.test(html), `${site}: no trust claims`);
    }
    const lvl = async (site: string) =>
      JSON.parse(await Deno.readTextFile(new URL(`../../recipes/${site}.json`, import.meta.url))).verified?.level;
    const air = await read(out, "get/airtable/index.html");
    assertEquals(await lvl("airtable"), "key");
    assertEquals(label(air), "Key tested");
    assert(/<p class="does-meta">\d{4}-\d{2}-\d{2} on /.test(air), "the recipe's own test date and its domains");
    assert(air.includes("<li>Relational database</li>"), "tags come from the site's own description");
    const apify = await read(out, "get/comet/index.html");
    assertEquals(await lvl("comet"), "minted");
    assertEquals(label(apify), "Steps tested");
    const none = await read(out, "get/stripe/index.html");
    assertEquals(label(none), "No tested recipe yet");
    assert(none.includes("No recipe for Stripe yet"), "no recipe says so");
    const redirects = await read(out, "_redirects");
    // no slash after :splat: the splat already carries one for /keys/<site>/, and files like <site>.md must not get one
    assert(redirects.includes("/keys/* /get/:splat 301"), "old key-page URLs redirect to /get/");
    assert(redirects.includes("/keys /get/ 301"), "the bare /keys redirect ends in a slash too");
    // one hop for each old key page, before the fallback (first match wins; the fallback needs Pages' 308 as well)
    const exact = redirects.indexOf("/keys/airtable /get/airtable/ 301");
    assert(exact >= 0 && exact < redirects.indexOf("/keys/* /get/:splat 301"), "exact /keys/<site> rule first");
    assert(redirects.includes("/keys/airtable.md /get/airtable.md 301"), "the old .md twin too");
    assert(redirects.includes("/docs/uninstall/ /docs/teardown/ 301"), "renamed docs pages redirect");
    assert((await read(out, "_headers")).includes("/*.md\n  X-Robots-Tag: noindex"), ".md twins are not indexed");
    // What Keystand does: the page's own recipe facts, never a key prefix or a header value
    const does = air.match(/<section id="keystand">([\s\S]*?)<\/section>/)?.[1] ?? "";
    assert(does.includes("<code>airtable.com/create/tokens</code>"), "where the key lives");
    assert(does.includes("<code>api.airtable.com/v0/meta/whoami</code>"), "the check host, path only");
    assert(!/Bearer|\{key\}|\{label\}/.test(does), "no header value or placeholder");
    // every category page linked from another category page is built
    for (
      const [, c] of (await read(out, "get/category/llm-inference/index.html")).matchAll(
        /href="\/get\/category\/([^"]+)\/"/g,
      )
    ) {
      assert(exists(`${out}/get/category/${c}/index.html`), `category ${c} is linked but not built`);
    }
  }));

Deno.test("homepage value props: phone sections are one screen (dvh) with touch-only mandatory snapping that can't skip; desktop video is capped", () =>
  withSite(async (out) => {
    const css = await read(out, "style.css");
    assert(
      /\.prop\{height:calc\(100svh - var\(--hdr\) - var\(--tabbar\)\);height:calc\(100dvh - var\(--hdr\) - var\(--tabbar\)\)/
        .test(css),
      "a phone section is the current screen (dvh, so a collapsing address bar leaves no peek) less the slim header and the tab bar, which never cover it",
    );
    assert(
      /\(pointer:coarse\)\{\s*html:has\(\.prop\)\{scroll-snap-type:y mandatory\}/.test(css),
      "snapping is touch only (a mouse wheel fights mandatory snapping)",
    );
    assert(/\.prop\{scroll-snap-stop:always\}/.test(css), "a swipe can't skip a section");
    assert(/\.prop-stage\{container-type:size/.test(css), "the video is sized to fit its cell at 4:5, never cropped");
    assert(
      /--vw:clamp\(260px,calc\(60vh \* \.8\),340px\)/.test(css),
      "the desktop video is capped by width and screen height",
    );
    const js = await read(out, "site.js");
    assert(js.includes('"--hdr"'), "the header measures itself (the scroll offset for anchors)");
    assert(!js.includes("nav-hide") && !/nav-hide/.test(css), "the header never slides back over a heading");
  }));

Deno.test("header: tabs (a bottom bar on phones), a search icon that opens the box, an Install icon button to /setup/", () =>
  withSite(async (out) => {
    const css = await read(out, "style.css"), js = await read(out, "site.js");
    for (const rel of ["index.html", "get/openai/index.html", "docs/index.html", "setup/index.html"]) {
      const html = await read(out, rel);
      const head = html.slice(html.indexOf('<header class="nav">'), html.indexOf("</header>"));
      assert(/<nav class="tabs" aria-label="Main">/.test(head), `${rel}: main tabs`);
      for (const href of ["/", "/get/", "/docs/", "/blog/", "/pricing/", "/free-ai-api-keys/", "/docs/security/"]) {
        assert(head.includes(`<a href="${href}"`), `${rel}: tab ${href}`);
      }
      assert(
        /<a class="ibtn hs-toggle" href="\/get\/" aria-controls="hsearch" aria-expanded="false" aria-label="Search API keys"/
          .test(head),
        `${rel}: search is an icon (a link to /get/ without JS)`,
      );
      assert(
        /<a class="install" href="\/setup\/"[^>]*aria-label="Install Keystand" title="Install">/.test(head),
        `${rel}: install icon`,
      );
      assert(!/>Set up</.test(head), `${rel}: no "Set up" button in the header`);
      assert(/aria-label="Close search"/.test(head), `${rel}: the open search has a close button`);
    }
    assert(
      /<a class="install" href="\/setup\/" aria-current="page"/.test(await read(out, "setup/index.html")),
      "Install is current on /setup/",
    );
    assert(
      /<a href="\/" aria-current="page" class="tab-home">/.test(await read(out, "index.html")),
      "Home tab is current on /",
    );
    assert(/\.tabs\{position:fixed;left:0;right:0;bottom:0/.test(css), "phones: the tabs are a bar at the bottom");
    assert(/\.tabs a\{[^}]*min-height:44px/.test(css), "phones: tab targets are at least 44px");
    assert(/body\{padding-bottom:var\(--tabbar\)\}/.test(css), "the tab bar never covers the end of a page");
    assert(js.includes('e.key==="Escape"') && js.includes("hs-open"), "Escape closes the search");
  }));

Deno.test("homepage headline: on phones the font scales so each sentence stays on one line (two lines, not four)", () =>
  withSite(async (out) => {
    const css = await read(out, "style.css");
    // it must out-rank `.hero-grid h1` (which comes later in the sheet): lost to it once, 30px at every width
    assert(
      /@media \(max-width:560px\)\{\.hero \.hero-grid h1\{font-size:clamp\(20px,calc\(\(100vw - 32px\) \/ 12\.2\),30px\)\}\}/
        .test(css),
      "phone headline font scales with the screen width",
    );
    assert(/\.hero h1 span\{display:block;white-space:nowrap\}/.test(css), "a sentence is one line on phones");
  }));

Deno.test("assets are versioned: /style.css?v=<hash> and /site.js?v=<hash> change with their content (they are cached for 4 hours)", () =>
  withSite(async (out, files) => {
    const css = await read(out, "style.css"), js = await read(out, "site.js");
    const h = async (x: string) =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x)))].slice(0, 5)
        .map((b) => b.toString(16).padStart(2, "0")).join("");
    for (const rel of ["index.html", ...keyPages(files).slice(0, 3), "docs/index.html"]) {
      const html = await read(out, rel);
      assert(html.includes(`href="/style.css?v=${await h(css)}"`), `${rel}: versioned stylesheet`);
      assert(html.includes(`src="/site.js?v=${await h(js)}"`), `${rel}: versioned script`);
    }
  }));

Deno.test("social preview: every page carries og:image and a large twitter card; the 1200x630 PNG is built", () =>
  withSite(async (out, files) => {
    const pages = files.filter((f) => f.endsWith(".html"));
    assert(pages.length > 50);
    for (const rel of pages) {
      const html = await read(out, rel);
      // a site's own page has its own card (tools/og_images.ts) when one exists; every other page the shared one
      const own = /^get\/([a-z0-9-]+)\/index\.html$/.exec(rel)?.[1];
      const card = own && await Deno.stat(`${out}/og/${own}.png`).then(() => true, () => false)
        ? `og/${own}.png`
        : "og-image.png";
      const need = [
        `<meta property="og:image" content="https://keystand.dev/${card}">`,
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="630">',
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:image" content="https://keystand.dev/${card}">`,
      ];
      for (const t of need) assert(html.includes(t), `${rel} lacks ${t}`);
      assert(/<meta property="og:image:alt" content="[^"]{10,}">/.test(html), `og:image:alt in ${rel}`);
    }
    const png = await Deno.readFile(`${out}/og-image.png`);
    assertEquals([...png.slice(1, 4)], [80, 78, 71], "a PNG");
    const v = new DataView(png.buffer, png.byteOffset);
    assertEquals([v.getUint32(16), v.getUint32(20)], [1200, 630]);
    assert(png.length < 300_000, `og-image.png is ${png.length} bytes`);
    for await (const e of Deno.readDir(`${out}/og`)) {
      const f = `og/${e.name}`;
      const c = await Deno.readFile(`${out}/${f}`);
      const dv = new DataView(c.buffer, c.byteOffset);
      assertEquals([dv.getUint32(16), dv.getUint32(20)], [1200, 630], f);
      assert(c.length < 300_000, `${f} is ${c.length} bytes`);
    }
  }));

Deno.test("homepage: the works-with panel names every store Keystand can write to", async () => {
  const listed = new Set(WORKS_WITH.flatMap((g) => g.items.map((i) => i.id)));
  const { STORES } = await import("../../src/helper/stores/registry.ts");
  // wincred waits for the Windows release
  const missing = Object.keys(STORES).filter((n) => !listed.has(n) && n !== "wincred");
  assertEquals(missing, []);
});

Deno.test("the status page is built knowing nothing, takes its states from data, and the CSP lets it ask", () =>
  withSite(async (out) => {
    const html = await read(out, "status/index.html");
    assert(html.includes('data-status-url="https://telemetry.keystand.dev/v1/status"'));
    const rows = [...html.matchAll(/data-status-site="[^"]+" data-name="[^"]*" data-state="([a-z]+)"/g)];
    assert(rows.length > 20);
    assert(rows.every((m) => m[1] === "unknown"), "no state, and so no green, before the data arrives");
    assert(html.includes("Last updated: unknown"));
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    assert(!/helper/i.test(main));
    assert((await read(out, "sitemap.xml")).includes("/status/"));
    assert(/connect-src [^;]*https:\/\/telemetry\.keystand\.dev/.test(await read(out, "_headers")));
    const js = await read(out, "site.js");
    // the search box sends one settled term, through the same guard as the CLI and the Worker
    assert(!/input[^\n]*sendBeacon/.test(js), "nothing is sent per keystroke");
    assertEquals([...js.matchAll(/sendBeacon\(/g)].length, 1);
    const from = js.indexOf("const cleanTerm="), to = js.indexOf("let typed=null");
    const [clean, shapes] = new Function(js.slice(from, to) + ";return [cleanTerm,keyShapes]")();
    assertEquals(clean("  Speech to TEXT ", shapes), "speech to text");
    assertEquals(clean("sk-proj-" + "a1B2".repeat(12), shapes), "[redacted]", "a pasted key never leaves the page");
    assertEquals(clean("me@example.com", shapes), "[redacted]");
  }));
