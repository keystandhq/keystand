// The public site: builds from repo data, leaks nothing key- or person-shaped, and every page has its SEO basics.
import { assert, assertEquals } from "./_assert.ts";
import { build } from "../../site/build.ts";

// Same shape as the engine's key pattern: 24+ key characters with a letter and a digit.
const KEY_RE = /[A-Za-z0-9_-]{24,}/g;
const looksLikeKey = (s: string) => /[A-Za-z]/.test(s) && /\d/.test(s);

Deno.test("site builds, and no page carries an email or a key-shaped string", async () => {
  const out = await Deno.makeTempDir();
  try {
    const files = await build(out);
    assert(files.includes("llms.txt") && files.includes("sitemap.xml") && files.includes("keys/index.json"));
    for (const rel of files) {
      const text = await Deno.readTextFile(`${out}/${rel}`);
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
    const llms = await Deno.readTextFile(`${out}/llms.txt`);
    for (const rel of files.filter((f) => /^keys\/[^/]+\.md$/.test(f))) {
      const html = await Deno.readTextFile(`${out}/${rel.replace(/\.md$/, "/index.html")}`);
      const pending = html.includes('content="noindex"');
      // reviewed pages are listed; swarm drafts awaiting review are built but never listed
      assertEquals(llms.includes(`/${rel}`), !pending, `llms.txt and ${rel}`);
    }
  } finally {
    await Deno.remove(out, { recursive: true });
  }
});

Deno.test("the two comparison hubs cross-link, carry markdown twins and list every site", async () => {
  const out = await Deno.makeTempDir();
  try {
    const files = await build(out);
    for (const hub of ["free-ai-api-keys", "api-key-formats"]) {
      assert(files.includes(`${hub}/index.html`), `${hub} page built`);
      assert(files.includes(`${hub}.md`), `${hub} markdown twin built`);
      const html = await Deno.readTextFile(`${out}/${hub}/index.html`);
      assert(html.includes('rel="alternate"'), `alternate markdown link in ${hub}`);
    }
    const free = await Deno.readTextFile(`${out}/free-ai-api-keys/index.html`);
    const formats = await Deno.readTextFile(`${out}/api-key-formats/index.html`);
    assert(free.includes('href="/api-key-formats/"'), "free hub links to formats hub");
    assert(formats.includes('href="/free-ai-api-keys/"'), "formats hub links to free hub");
    // every site page is a row in both tables and links back to the formats hub,
    // and every markdown twin carries both comparison-hub URLs
    const siteFiles = files.filter((f) => /^keys\/[^/]+\/index\.html$/.test(f) || /^keys\/[^/]+\.md$/.test(f));
    for (const rel of siteFiles) {
      const isMd = rel.endsWith(".md");
      const site = rel.split("/")[1].replace(/\.md$/, "");
      assert(free.includes(`href="/keys/${site}/"`), `row for ${site} in free hub`);
      assert(formats.includes(`href="/keys/${site}/"`), `row for ${site} in formats hub`);
      const text = await Deno.readTextFile(`${out}/${rel}`);
      if (isMd) {
        assert(text.includes("/free-ai-api-keys/"), `free-tier link in ${site} md twin`);
        assert(text.includes("/api-key-formats/"), `formats link in ${site} md twin`);
      } else {
        assert(text.includes('href="/api-key-formats/"'), `format-section link in ${site}`);
      }
    }
    // the homepage and the docs page link both comparison hubs
    const home = await Deno.readTextFile(`${out}/index.html`);
    const docs = await Deno.readTextFile(`${out}/docs/index.html`);
    for (const page of [home, docs]) {
      assert(page.includes('href="/free-ai-api-keys/"'), "home/docs links the free hub");
      assert(page.includes('href="/api-key-formats/"'), "home/docs links the formats hub");
    }
    const llms = await Deno.readTextFile(`${out}/llms.txt`);
    assert(llms.includes("/api-key-formats.md") && llms.includes("/free-ai-api-keys.md"), "both twins in llms.txt");
    assert(llms.includes("## Commands"), "command vocabulary in llms.txt");
    assert(llms.includes("/docs/"), "docs link in llms.txt");
    const sm = await Deno.readTextFile(`${out}/sitemap.xml`);
    assert(sm.includes("/api-key-formats/") && sm.includes("/free-ai-api-keys/"), "both hubs in sitemap");
  } finally {
    await Deno.remove(out, { recursive: true });
  }
});

Deno.test("recipe notes never reach the site (same rule as the feed)", async () => {
  const out = await Deno.makeTempDir();
  try {
    const files = await build(out);
    const all = (await Promise.all(files.map((f) => Deno.readTextFile(`${out}/${f}`)))).join("\n");
    for (const site of ["groq", "openai", "virlo"]) {
      const r = JSON.parse(await Deno.readTextFile(new URL(`../../recipes/${site}.json`, import.meta.url)));
      const notes = [r.verified?.notes, ...r.steps.map((s: { note?: string }) => s.note), r.revoke?.note].filter(
        Boolean,
      );
      for (const n of notes) assert(!all.includes(String(n).slice(0, 40)), `recipe note from ${site} leaked`);
    }
  } finally {
    await Deno.remove(out, { recursive: true });
  }
});
