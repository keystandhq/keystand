// The public site: builds from repo data, leaks nothing key- or person-shaped, every page has its SEO basics,
// key pages follow the content rules (site/STYLE.md), and the docs cover every command the CLI has.
import { assert, assertEquals } from "./_assert.ts";
import { build, MAX_STEPS, PROPS } from "../../site/build.ts";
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
const keyPages = (files: string[]) => files.filter((f) => /^keys\/[^/]+\/index\.html$/.test(f));

Deno.test("site builds, and no page carries an email or a key-shaped string", () =>
  withSite(async (out, files) => {
    assert(files.includes("llms.txt") && files.includes("sitemap.xml") && files.includes("keys/index.json"));
    // https://keystand.dev/install.sh is site/install.sh byte for byte (tests/deno/install_test.ts tests the script)
    assertEquals(
      await read(out, "install.sh"),
      await Deno.readTextFile(new URL("../../site/install.sh", import.meta.url)),
    );
    // The release signing key's PUBLIC half is pinned in install.sh on purpose (tools/release_sign.ts); only its exact
    // pinned forms are allowed, nothing else key-shaped.
    const pins = await Promise.all(Object.entries(RELEASE_KEYS).map(([id, pub]) => keyForms(id, pub)));
    for (const rel of files) {
      let text = await read(out, rel);
      if (rel === "install.sh") {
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

Deno.test("the free-tier hub lists every site, has a markdown twin, and home and docs link it", () =>
  withSite(async (out, files) => {
    assert(files.includes("free-ai-api-keys/index.html") && files.includes("free-ai-api-keys.md"));
    const free = await read(out, "free-ai-api-keys/index.html");
    assert(free.includes('rel="alternate"'), "alternate markdown link in the free hub");
    for (const rel of keyPages(files)) {
      const site = rel.split("/")[1];
      assert(free.includes(`href="/keys/${site}/"`), `row for ${site} in the free hub`);
      assert((await read(out, `keys/${site}.md`)).includes("/free-ai-api-keys/"), `free-tier link in ${site}.md`);
    }
    for (const page of ["index.html", "docs/index.html"]) {
      assert((await read(out, page)).includes('href="/free-ai-api-keys/"'), `${page} links the free hub`);
    }
    const llms = await read(out, "llms.txt");
    assert(llms.includes("/free-ai-api-keys.md"), "free twin in llms.txt");
    assert(llms.includes("## Commands") && llms.includes("/docs/"), "commands and docs in llms.txt");
    assert((await read(out, "sitemap.xml")).includes("/free-ai-api-keys/"), "free hub in the sitemap");
  }));

Deno.test("key pages: '<Site> API key', the how-to answer is short steps then the keystand command", () =>
  withSite(async (out, files) => {
    const pages = keyPages(files);
    assert(pages.length > 10, "key pages built");
    for (const rel of pages) {
      const site = rel.split("/")[1];
      const html = await read(out, rel);
      assert(/<h1>[^<]+ API key<\/h1>/.test(html), `H1 is "<Site> API key" in ${site}`);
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
      const md = await read(out, `keys/${site}.md`);
      const mdHow = md.split(/^## How to get/m)[1]?.split(/^## /m)[0] ?? "";
      const mdSteps = (mdHow.match(/^\d+\. /gm) ?? []).length;
      assert(mdSteps >= 1 && mdSteps <= MAX_STEPS && mdHow.includes(`keystand get ${site}`), `md how-to in ${site}`);
    }
    const llms = await read(out, "llms.txt");
    for (const line of llms.split("\n").filter((l) => /^- \[.*\/keys\/[a-z0-9-]+\.md\)/.test(l))) {
      assert(/By hand: .*Or: `keystand get [a-z0-9-]+`/.test(line), `llms.txt line: steps, then keystand: ${line}`);
    }
  }));

Deno.test("no key formats anywhere on the site: no format section, no formats hub, no prefix fields", () =>
  withSite(async (out, files) => {
    assert(!files.some((f) => f.startsWith("api-key-formats")), "no formats hub page or twin");
    for (const rel of files) {
      const text = await read(out, rel);
      assert(!text.includes("api-key-formats"), `link to the formats hub in ${rel}`);
      if (rel.startsWith("keys/") || rel === "index.html" || rel.startsWith("free-ai-api-keys")) {
        // (an SDK error may quote "Invalid API key format"; that's the site's own message, not a format section)
        assert(
          !/(>|^|- )Key format|Keys? starts? with|Starts with<|what a key looks like/im.test(text),
          `key-format text in ${rel}`,
        );
      }
    }
    const idx = JSON.parse(await read(out, "keys/index.json"));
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

Deno.test("homepage: the HERO_LINES headline, bold not italic, three value props with video slots, a vault terminal", () =>
  withSite(async (out) => {
    const home = await read(out, "index.html");
    assert(home.includes("<span>Stop copy-pasting API keys.</span><span>Let your agents fetch them.</span>"));
    assert(home.includes("<title>Keystand: Stop copy-pasting API keys. Let your agents fetch them.</title>"));
    for (
      const h of [
        "No more &quot;I need an API key to continue&quot;.",
        "Every key accounted for.",
        "Secure by design: your agents never see a key.",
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
    assert(home.includes("curl -fsSL https://keystand.dev/install.sh | sh") && home.includes("keystand setup"));
    assert(home.includes("ANTHROPIC_API_KEY saved to"), "terminal ends in a vault");
    assert(home.includes('href="/terms/"') && home.includes("Provided as is, without warranty."), "terms line");
    const css = await read(out, "style.css");
    assert(!/font-style:\s*italic/.test(css), "no italics in the stylesheet");
    for (const rel of ["index.html", "keys/groq/index.html", "docs/index.html"]) {
      assert(!/<(h[1-4])[^>]*>[^<]*<(em|i)>/.test(await read(out, rel)), `no italic heading in ${rel}`);
    }
  }));

Deno.test("search: a GET form to /keys/ on every page, cards carry their search text, keys/index.json has aliases", () =>
  withSite(async (out) => {
    for (const rel of ["index.html", "keys/index.html", "keys/openai/index.html"]) {
      const html = await read(out, rel);
      assert(/<form class="hsearch" action="\/keys\/" method="get" role="search" data-site-search>/.test(html), rel);
    }
    const keys = await read(out, "keys/index.html");
    assert(/data-site="openai" data-search="[^"]*OPENAI_API_KEY/.test(keys), "the directory card is searchable");
    const idx = JSON.parse(await read(out, "keys/index.json"));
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
      for (const name of [rel, `keys/${site}.md`]) {
        const t = strip(await read(out, name));
        for (const pre of prefixes) {
          const re = new RegExp(`(?<![\\w-])${pre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
          assert(!re.test(t), `key prefix ${pre} in ${name}`);
        }
        assert(!lengthOrPrefix.test(t), `key length or prefix in ${name}`);
      }
    }
  }));
