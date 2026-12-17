// The /blog/ section: one page per site/blog/<slug>.md (front matter: title, date, desc), newest first.
import { md } from "./docs.ts";
import { embed } from "./blog-embeds.ts";
import { BRAND, esc, layout, ROOT, SITE_URL } from "./lib.ts";

type Post = { slug: string; title: string; date: string; desc: string; src: string };

export function posts(): Post[] {
  const dir = `${ROOT}site/blog`;
  return [...Deno.readDirSync(dir)].filter((e) => e.isFile && e.name.endsWith(".md")).map((e) => {
    const m = Deno.readTextFileSync(`${dir}/${e.name}`).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!m) throw new Error(`site/blog/${e.name}: no front matter`);
    const get = (k: string) => {
      const v = m[1].match(new RegExp(`^${k}: (.+)$`, "m"))?.[1];
      if (!v) throw new Error(`site/blog/${e.name}: no ${k}`);
      return v;
    };
    return { slug: e.name.slice(0, -3), title: get("title"), date: get("date"), desc: get("desc"), src: m[2] };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export function buildBlog(): [string, string][] {
  const list = posts();
  const files: [string, string][] = [[
    "blog/index.html",
    layout({
      title: `${BRAND} blog`,
      desc: `Notes on building ${BRAND}, API keys and working with coding agents.`,
      url: `${SITE_URL}/blog/`,
      nav: "blog",
      body: `<div class="wrap blog"><h1>Blog</h1><ul class="blog-list">${
        list.map((p) =>
          `<li><a href="/blog/${p.slug}/"><time datetime="${p.date}">${day(p.date)}</time><strong>${
            esc(p.title)
          }</strong><span>${esc(p.desc)}</span></a></li>`
        ).join("")
      }</ul></div>`,
    }),
  ]];
  for (const p of list) {
    const url = `${SITE_URL}/blog/${p.slug}/`;
    files.push([
      `blog/${p.slug}/index.html`,
      layout({
        title: `${p.title} · ${BRAND}`,
        desc: p.desc,
        url,
        nav: "blog",
        ld: [{
          "@context": "https://schema.org",
          "@type": "BlogPosting",
          headline: p.title,
          description: p.desc,
          datePublished: p.date,
          publisher: { "@type": "Organization", name: BRAND, url: SITE_URL },
          mainEntityOfPage: url,
        }],
        body:
          `<article class="wrap blog docs-body"><nav class="crumbs" aria-label="Breadcrumb"><a href="/blog/">Blog</a></nav><h1>${
            esc(p.title)
          }</h1><p class="blog-date"><time datetime="${p.date}">${day(p.date)}</time></p>${
            embed(md(p.src).html).html
          }</article>`,
      }),
    ]);
  }
  return files;
}

export const blogUrls = () => [
  { path: "/blog/", date: posts()[0].date },
  ...posts().map((p) => ({
    path: `/blog/${p.slug}/`,
    date: p.date,
  })),
];
