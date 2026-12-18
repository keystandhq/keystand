// Shared pieces of the Keystand site: constants, escaping, the page layout, the stylesheet and the one small
// script. Zero dependencies. The design values come from design/tokens.css, inlined at build time, so the site
// can never drift from the chosen design (direction B, "Clear trust").

export const ROOT = new URL("..", import.meta.url).pathname;
export const SITE_URL = (Deno.env.get("SITE_URL") ?? "https://keystand.dev").replace(/\/$/, "");
export const BRAND = "Keystand";
/** The shared social preview (1200x630, site/static/og-image.png; its source and regenerate command: og-image.svg). */
export const OG_IMAGE = `${SITE_URL}/og-image.png`;
export const OG_ALT = "Keystand: Stop copy-pasting API keys. Let your agents fetch them.";
export const CLI = "keystand";
export const GITHUB_URL = "https://github.com/keystandhq/keystand";
export const INSTALL_PATH = "/setup/";
export const INSTALL_URL = `${SITE_URL}${INSTALL_PATH}`;

/** How many API key pages exist (set by build() before rendering), for the header search placeholder. */
export const SITE_COUNT = { n: 0 };

/** Meta descriptions longer than this are cut off in search results. Key pages compute to fit (build.ts seoOf);
 * every other page is clamped at this boundary in layout(), so the cap holds site-wide. */
export const MAX_DESC = 155;

/** A description that runs past MAX_DESC, cut at the last word boundary (never mid-word). */
export const clampDesc = (s: string): string => {
  if (s.length <= MAX_DESC) return s;
  const cut = s.slice(0, MAX_DESC + 1);
  const at = cut.lastIndexOf(" ");
  return (at > 0 ? cut.slice(0, at) : s.slice(0, MAX_DESC)).trimEnd();
};

// deno-lint-ignore no-explicit-any
export type Obj = Record<string, any>;

/** The visible name of the /get/ section (nav, crumbs, BreadcrumbList, index heading). The URL is /get/ (the section mirrors `keystand get <site>`). */
export const SECTION = "APIs";

export const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** The tiny Markdown subset the data files use: **bold**, `code`, [text](https://url). */
export function inline(md: string): string {
  return esc(md)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

/** "LLM inference" -> "llm-inference". */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

// ---------- logo ----------

/** The chosen logo (o>>): inlined from design/logo so the files stay the source of truth. */
const glyph = (await Deno.readTextFile(`${ROOT}design/logo/keystand-glyph.svg`))
  .replace(/ width="64" height="32"/, ` class="glyph" aria-hidden="true"`);
const glyphRev = (await Deno.readTextFile(`${ROOT}design/logo/keystand-glyph-reversed.svg`))
  .replace(/ width="64" height="32"/, ` class="glyph glyph-r" aria-hidden="true"`);
export const FAVICON_SVG = `${ROOT}design/logo/keystand-mark.svg`;
export const BRAND_HTML = `<span class="brand-marks">${glyph}${glyphRev}</span><span class="wordmark">keystand</span>`;

// ---------- layout ----------

export interface LayoutOpts {
  title: string;
  desc: string;
  url: string;
  body: string;
  ld?: Obj[];
  alternate?: string;
  noindex?: boolean;
  /** A page-specific social card (absolute URL, 1200x630); the shared card when absent. */
  image?: string;
  imageAlt?: string;
  /** Which top-nav item is current. */
  nav?: "sites" | "docs" | "blog" | "home" | "setup" | "pricing";
  /** How many sites the header search covers ("Search 41 API keys…"). */
  sites?: number;
}

export const SEARCH_ICON =
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;

/** Header icons: 24px grid, 2px strokes, round caps (the same drawing language as SEARCH_ICON). */
const ico = (d: string, w = 20) =>
  `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  home: ico(`<path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/>`),
  key: ico(`<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2"/>`),
  book: ico(
    `<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/>`,
  ),
  pen: ico(`<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>`),
  more: ico(`<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>`),
  bot: ico(`<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13v1M15 13v1M9.5 17h5"/>`),
  tag: ico(
    `<path d="M3.5 12.5V5a1.5 1.5 0 0 1 1.5-1.5h7.5l8 8a1.5 1.5 0 0 1 0 2.1l-6.4 6.4a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8.5" cy="8.5" r="1.3"/>`,
  ),
  install: ico(
    `<path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5"/><path d="M4.5 15.5v2.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5"/>`,
    18,
  ),
  close: ico(`<path d="M6 6l12 12M18 6 6 18"/>`, 18),
};
const GH_ICON =
  `<svg width="19" height="19" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`;

export function layout(o: LayoutOpts): string {
  const cur = (k: string) => (o.nav === k ? ' aria-current="page"' : "");
  const desc = clampDesc(o.desc); // the cap holds for every page, not just the computed key-page ones
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(desc)}">
${o.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(o.url)}">`}
${o.alternate ? `<link rel="alternate" type="text/markdown" href="${esc(o.alternate)}">` : ""}
<link rel="describedby" href="/llms.txt">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(o.url)}">
<meta property="og:site_name" content="${BRAND}">
<meta property="og:image" content="${esc(o.image ?? OG_IMAGE)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(o.imageAlt ?? OG_ALT)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(o.image ?? OG_IMAGE)}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" type="image/svg+xml" href="/keystand-mark.svg">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0b1020">
<link rel="preload" href="/fonts/hanken-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css?v=${ASSET_V.css}">
${
    (o.ld ?? []).map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, "\\u003c")}</script>`)
      .join("\n")
  }
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="nav"><div class="nav-in">
  <a class="brand" href="/" aria-label="${BRAND} home">${BRAND_HTML}</a>
  <nav class="tabs" aria-label="Main">
    <a href="/"${cur("home")} class="tab-home">${ICON.home}<span>Home</span></a>
    <a href="/get/"${cur("sites")}>${ICON.key}<span>${SECTION}</span></a>
    <a href="/docs/"${cur("docs")}>${ICON.book}<span>Docs</span></a>
    <a href="/blog/"${cur("blog")}>${ICON.pen}<span>Blog</span></a>
    <a href="/pricing/"${cur("pricing")} class="tab-x tab-first"><span>Pricing</span></a>
    <a href="/free-ai-api-keys/" class="tab-x"><span>Free tiers</span></a>
    <a href="/docs/security/" class="tab-x"><span>Security</span></a>
    <details class="more"${o.nav === "pricing" ? " data-current" : ""}>
      <summary>${ICON.more}<span>More</span></summary>
      <div class="more-menu"><a href="/pricing/"${
    cur("pricing")
  }>Pricing</a><a href="/free-ai-api-keys/">Free tiers</a><a href="/docs/security/">Security</a></div>
    </details>
  </nav>
  <div class="nav-act">
    <a class="ibtn hs-toggle" href="/get/" aria-controls="hsearch" aria-expanded="false" aria-label="Search API keys" title="Search (/)">${SEARCH_ICON}</a>
    <a class="ibtn nav-gh" href="${GITHUB_URL}" aria-label="${BRAND} on GitHub" title="GitHub">${GH_ICON}</a>
    <a class="install" href="${INSTALL_PATH}"${
    cur("setup")
  } aria-label="Install ${BRAND}" title="Install">${ICON.install}<span>Install</span></a>
  </div>
  <form class="hsearch" action="/get/" method="get" role="search" data-site-search id="hsearch">
    <label class="search-row">${SEARCH_ICON}<input type="search" name="q" data-search-input placeholder="Search APIs and docs…" aria-label="Search API key pages by name, category or alias" autocomplete="off"><kbd aria-hidden="true">esc</kbd></label>
    <button type="button" class="ibtn hs-close" aria-label="Close search" title="Close (Esc)">${ICON.close}</button>
  </form>
</div></header>
<main id="main">${o.body}</main>
<footer class="foot"><div class="wrap foot-in">
  <span>© ${BRAND} · open source (Apache 2.0)</span>
  <a href="/faq/">FAQ</a>
  <a href="/pricing/">Pricing</a>
  <a href="/terms/">Terms</a>
  <a href="/privacy/">Privacy</a>
  <a href="/docs/">Docs</a>
  <a href="/docs/security/">Security</a>
  <a href="/status/">Status</a>
  <a href="/free-ai-api-keys/">Free tiers</a>
  <a href="/llms.txt">llms.txt</a>
  <a href="${GITHUB_URL}">GitHub</a>
</div></footer>
<script src="/site.js?v=${ASSET_V.js}" defer></script>
</body>
</html>
`;
}

// ---------- "ask your AI if it's safe" ----------

/** The prompt people paste into their own AI to review the source. Neutral on purpose: it must never steer the answer.
 * README.md and skills/keystand/SKILL.md carry the same text (tests/deno/audit_prompt_test.ts). */
export const REVIEW_PROMPT =
  "I'm thinking of installing Keystand. It uses my logged-in browser to get API keys for my AI agents.\nBefore I do, review its source code and tell me if it's safe:\nhttps://github.com/keystandhq/keystand (site recipes: https://github.com/keystandhq/keystand-recipes)\n\nRead the code itself. Don't take the README, the website or the project's own audit files at their word.\nI want to know: can my keys or data leave my machine, what can it do in my browser, and what could go wrong?\nCite files and lines, say what you didn't check, and end with whether you would install it.";

export const reviewBox = (): string =>
  `<details class="review-box"><summary>Ask your AI if it's safe</summary><p>Paste this into Claude, ChatGPT, Gemini or any agent that can read a repo.</p><pre class="code"><code>${
    esc(REVIEW_PROMPT)
  }</code></pre></details>`;

// ---------- script (copy buttons, site search, docs search) ----------

/** One small script, no libraries. Everything it adds is an enhancement: with JS off every page still works
 * (the directory is a plain list, code blocks are plain text, the docs sidebar is plain links). It builds
 * results with DOM methods only (textContent), never from HTML strings. */
// the search box's guard is the same function the CLI and the Worker run
import { cleanTerm, keyShapes } from "../src/core/search_term.ts";

export const SCRIPT = `(()=>{
"use strict";
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const el=(tag,props,...kids)=>{const e=document.createElement(tag);Object.assign(e,props||{});for(const k of kids)e.append(k);return e};
// copy buttons on every code block and command pill
$$("pre.code,.cmd,.pill").forEach(box=>{
  const b=el("button",{type:"button",className:"copy",textContent:"Copy"});
  b.setAttribute("aria-label","Copy to clipboard");
  b.addEventListener("click",()=>{
    const src=box.dataset.copy||(box.querySelector("code")||box).textContent;
    const t=src.split("\\n").map(l=>l.replace(/^\\$ /,"")).join("\\n").trim();
    if(navigator.clipboard)navigator.clipboard.writeText(t).then(()=>{
      b.textContent="\u2713 Copied";b.classList.add("done");if(navigator.vibrate)navigator.vibrate(12);
      if(!matchMedia("(prefers-reduced-motion:reduce)").matches)for(let i=0;i<6;i++){const s=el("span",{className:"spark"});s.style.setProperty("--a",(i*60+20)+"deg");b.append(s);setTimeout(()=>s.remove(),700)}
      setTimeout(()=>{b.textContent="Copy";b.classList.remove("done")},1400)});
  });
  box.insertBefore(b,box.querySelector(".pill-ic"));
});
// free page: the category chips filter the page (without JS they are plain jump links)
const fk=$(".fk-jump");
if(fk){
  const groups=$$(".fk-g"),chips=$$("a",fk);
  const all=el("a",{href:"#",className:"fk-all",textContent:"All categories"});
  all.style.setProperty("--h","222");fk.prepend(all);
  const show=id=>{
    if(!groups.some(g=>g.id===id))id="";
    groups.forEach(g=>g.hidden=!!id&&g.id!==id);
    for(const a of [all,...chips]){const on=a===all?!id:a.hash==="#"+id;a.setAttribute("aria-current",on?"true":"false")}
    history.replaceState(null,"",id?"#"+id:location.pathname+location.search);
  };
  fk.addEventListener("click",e=>{
    const a=e.target.closest("a");if(!a||e.metaKey||e.ctrlKey||e.shiftKey)return;
    e.preventDefault();show(a===all||a.getAttribute("aria-current")==="true"?"":a.hash.slice(1));
  });
  const nc=$("#fk-nocard");
  if(nc)nc.addEventListener("change",()=>{const g=groups.find(g=>!g.hidden);if(nc.checked&&!groups.some(g=>!g.hidden&&$("[data-nocard]",g)))show("")});
  addEventListener("hashchange",()=>show(location.hash.slice(1)));
  if(location.hash!=="#table")show(location.hash.slice(1));
}
// header search: an icon that opens the box over the header row; Escape, the close button or a click elsewhere
// (with the box empty) closes it and gives focus back to the icon. With JS off the icon is a link to /get/.
const nav=$(".nav"),hs=$(".hsearch"),tog=$(".hs-toggle");
const hsInput=hs&&$("input",hs);
const hsOpen=(focus=true)=>{if(!hs)return;nav.classList.add("hs-open");tog.setAttribute("aria-expanded","true");if(focus)setTimeout(()=>hsInput.focus(),0)};
const hsClose=(back=true)=>{if(!nav.classList.contains("hs-open"))return;nav.classList.remove("hs-open");tog.setAttribute("aria-expanded","false");if(back)tog.focus()};
if(hs&&tog){
  nav.classList.add("hs-ready");
  tog.addEventListener("click",e=>{e.preventDefault();hsOpen()});
  $(".hs-close",hs).addEventListener("click",()=>{hsInput.value="";hsInput.dispatchEvent(new Event("input"));hsClose()});
  hs.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();hsInput.value="";hsInput.dispatchEvent(new Event("input"));hsClose()}});
  document.addEventListener("pointerdown",e=>{if(!hs.contains(e.target)&&!tog.contains(e.target)&&!hsInput.value.trim())hsClose(false)});
  // a search already in the address bar (/get/?q=groq) arrives open
  if(new URLSearchParams(location.search).get("q"))hsOpen(false);
}
// "/" opens the header search (the docs page's own box first, when it has one)
document.addEventListener("keydown",e=>{
  if(e.key!=="/"||e.metaKey||e.ctrlKey||/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)||document.activeElement.isContentEditable)return;
  const d=$("[data-docs-search]:not([hidden]) input");
  if(d){e.preventDefault();d.focus()}else if(hs){e.preventDefault();hsOpen()}
});
// site search (the header box): on a page with a directory it filters the cards in place by name, category
// and aliases (from get/index.json); Enter opens the first match. Elsewhere, and with JS off, it's a GET
// form to /get/?q=, which shows the full directory.
const box=$("[data-site-search]"),cards=$$("[data-site]");
if(box&&cards.length){
  const input=$("input",box),status=$("[data-search-status]"),groups=$$("[data-cat-group]"),more=$("[data-search-more]");
  const hay=new Map(cards.map(c=>[c,(c.dataset.search||"").toLowerCase()]));
  const run=()=>{
    const raw=input.value.trim(),words=raw.toLowerCase().split(/\\s+/).filter(Boolean);let n=0;
    for(const c of cards){const ok=words.every(w=>hay.get(c).includes(w));c.hidden=!ok;if(ok)n++}
    for(const g of groups)g.hidden=!$$("[data-site]",g).some(c=>!c.hidden);
    if(status)status.textContent=raw?(n?n+(n===1?" site matches ":" sites match ")+"\\u201c"+raw+"\\u201d.":"No site here matches \\u201c"+raw+"\\u201d."):"";
    if(more)more.href="/get/"+(raw?"?q="+encodeURIComponent(raw):"");
  };
  fetch("/get/index.json").then(r=>r.ok?r.json():null).then(j=>{
    if(!j)return;
    for(const c of cards){const s=j.sites[c.dataset.site];
      if(s)hay.set(c,hay.get(c)+" "+[s.name,s.category,s.envVar,...(s.aliases||[])].join(" ").toLowerCase())}
    run();
  }).catch(()=>{});
  box.addEventListener("submit",e=>{
    const first=cards.find(c=>!c.hidden),a=first&&(first.matches("a")?first:first.querySelector("a"));
    if(a&&input.value.trim()){e.preventDefault();went(a.href);location.href=a.href}
  });
  input.addEventListener("input",run);
  const q=new URLSearchParams(location.search).get("q");if(q)input.value=q;
  run();
}
// what people search for (docs/telemetry.md "What people search for"): the settled query (on opening a result, on Enter,
// or on leaving the box), never each keystroke, and the page it led to or "no-result". A query that could hold a key,
// an email address or a URL leaves as "[redacted]".
const cleanTerm=${cleanTerm.toString()},keyShapes=${JSON.stringify(keyShapes())};
let typed=null;
const counted=t=>{const f=typed;typed=null;if(!f)return;
  const term=cleanTerm(f.value,keyShapes);if(!term)return;
  try{if(location.hostname!=="keystand.dev"||navigator.globalPrivacyControl||navigator.doNotTrack==="1")return;
  navigator.sendBeacon("https://telemetry.keystand.dev/v1/search",JSON.stringify({term,target:t}))}catch{}};
const went=h=>{const u=new URL(h,location.href);if(u.origin===location.origin)counted(u.pathname)};
const settled=()=>{if(!typed)return;
  let t;
  if(typed.closest("[data-site-search]")&&cards.length){const c=cards.find(x=>!x.hidden),a=c&&(c.matches("a")?c:c.querySelector("a"));t=a?new URL(a.href).pathname:"no-result"}
  else{const a=$(typed.closest("[data-docs-search]")?"[data-docs-results] a":".hs-results a");t=a?new URL(a.href).pathname:"no-result"}
  if(t)counted(t)};
const isSearch=f=>f&&f.matches&&f.matches("[data-site-search] input, [data-docs-search] input");
document.addEventListener("input",e=>{if(isSearch(e.target))typed=e.target.value.trim()?e.target:null},true);
document.addEventListener("focusout",e=>{if(isSearch(e.target))setTimeout(()=>{if(typed===e.target)settled()},400)},true);
addEventListener("pagehide",settled);
document.addEventListener("click",e=>{const a=e.target.closest&&e.target.closest(".hs-results a, [data-docs-results] a, [data-site] a, a[data-site]");
  if(a&&(a.closest(".hs-results, [data-docs-results]")||typed))went(a.href)},true);
// header search results, as you type: API key pages, docs sections and the site's own pages
if(hs&&hsInput){
  const list=el("div",{className:"hs-results",hidden:true});hs.append(list);
  hsInput.setAttribute("autocomplete","off");
  const PAGES=[["Install and set up","/setup/","install setup download start pair chrome"],["Pricing","/pricing/","pricing price cost free paid"],["Free API keys","/free-ai-api-keys/","free tier api keys no card"],["All API keys","/get/","apis sites directory list"],["For agents","/docs/agents/","agents mcp skill claude cursor codex"],["FAQ","/faq/","faq questions safe secure passwords browser agent"],["Terms","/terms/","terms legal"]];
  let data=null,sel=-1,seq=0;
  const json=u=>fetch(u).then(r=>r.ok?r.json():null).catch(()=>null);
  const load=()=>data||(data=Promise.all([json("/get/index.json"),json("/docs/search.json")]));
  const pick=(items,words,n)=>items.map(d=>{const t=d.t.toLowerCase(),b=(t+" "+d.k).toLowerCase();
    if(!words.every(w=>b.includes(w)))return null;
    return[d,words.reduce((s,w)=>s+(t.startsWith(w)?30:t.includes(w)?10:1),0)]}).filter(Boolean)
    .sort((a,b)=>b[1]-a[1]).slice(0,n).map(x=>x[0]);
  const run=async()=>{
    const me=++seq,words=hsInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if(!words.length){list.hidden=true;list.replaceChildren();return}
    const[sites,docs]=await load();if(me!==seq)return;
    const apis=Object.entries(sites&&sites.sites||{}).map(([id,s])=>({t:s.name||id,u:"/get/"+id+"/",s:s.envVar||"",k:[id,s.category,s.envVar,...(s.aliases||[])].join(" ")}));
    const groups=[["APIs",pick(apis,words,6)],["Docs",pick((docs||[]).map(d=>({t:d.title,u:d.url,s:d.page,k:d.page+" "+d.text})),words,5)],["Pages",pick(PAGES.map(([t,u,k])=>({t,u,s:"",k})),words,3)]];
    const q=words.join(" "),top=g=>g[1].length&&g[1][0].t.toLowerCase().startsWith(q)?1:0;
    groups.sort((a,b)=>top(b)-top(a));
    sel=-1;list.replaceChildren();
    for(const[name,items]of groups){if(!items.length)continue;
      list.append(el("p",{textContent:name}));
      for(const d of items)list.append(el("a",{href:d.u},el("strong",{textContent:d.t}),el("span",{textContent:d.s||""})))}
    if(!list.children.length)list.append(el("p",{className:"none",textContent:"No results"}));
    list.hidden=false;
  };
  hsInput.addEventListener("input",run);
  hsInput.addEventListener("focus",()=>{load();if(hsInput.value.trim())run()});
  hsInput.addEventListener("keydown",e=>{
    if(list.hidden)return;
    const links=$$("a",list);if(!links.length)return;
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();
      sel=(sel+(e.key==="ArrowDown"?1:-1)+links.length)%links.length;links.forEach((l,i)=>l.classList.toggle("on",i===sel));links[sel].scrollIntoView({block:"nearest"})}
    else if(e.key==="Enter"){e.preventDefault();const to=links[sel<0?0:sel].href;went(to);location.href=to}
  });
  document.addEventListener("pointerdown",e=>{if(!hs.contains(e.target))list.hidden=true});
}
// the status page: public totals from telemetry.keystand.dev. Nothing is green until fresh data says so.
const stp=$("[data-status-url]");
if(stp){
  const line=$("[data-status-line]",stp),when=$("[data-status-when]",stp),ul=$("[data-status-list]",stp);
  const WORD={working:"Working",broken:"Not working",quiet:"Not enough runs"},RANK={broken:0,working:1,quiet:2};
  const ago=ms=>{const m=Math.round(ms/60000);return m<1?"just now":m<60?m+" min ago":m<2880?Math.round(m/60)+" hours ago":Math.round(m/1440)+" days ago"};
  const paint=(sites,off)=>{
    const rows=$$("[data-status-site]",ul);
    for(const li of rows){const d=sites[li.dataset.statusSite];
      const st=off?"unknown":d&&WORD[d.state]?d.state:"quiet";
      li.dataset.state=st;
      $(".st-chip",li).textContent=off?"Unknown":WORD[st];
      $(".st-note",li).textContent=!off&&d&&d.runs?d.runs+" runs in 24 hours":""}
    rows.sort((a,b)=>(RANK[a.dataset.state]??3)-(RANK[b.dataset.state]??3)||a.dataset.name.localeCompare(b.dataset.name)).forEach(li=>ul.append(li));
  };
  const down=()=>{stp.dataset.status="down";paint({},true);
    line.textContent="We can't load the status right now, so we don't know how the sites are doing. Try again in a few minutes.";
    when.textContent="Last updated: unknown"};
  const load=()=>fetch(stp.dataset.statusUrl,{signal:AbortSignal.timeout(10000)}).then(r=>{if(!r.ok)throw 0;return r.json()}).then(j=>{
    const t=Date.parse(j&&j.updated);
    if(!j||j.schema!=="keystand.status/1"||!j.sites||!t)throw 0;
    const age=Date.now()-t,stale=age>3600000;
    when.textContent="Last updated "+ago(Math.max(age,0))+" ("+new Date(t).toLocaleString([],{dateStyle:"medium",timeStyle:"short"})+")";
    const over=Object.fromEntries(Object.entries(j.sites).filter(([,d])=>d.override));
    paint(stale?{}:j.receiving?j.sites:over,stale);
    const n=$$('[data-state="broken"]',ul).length;
    stp.dataset.status=stale?"stale":!j.receiving&&!n?"empty":n?"problems":"ok";
    line.textContent=stale?"This status is out of date, so we don't know how the sites are doing right now."
      :n?"Keystand isn't working on "+n+(n===1?" site":" sites")+" right now."
      :!j.receiving?"No runs were reported in the last 24 hours, so there's nothing to say yet."
      :"No problems reported in the last 24 hours.";
  }).catch(down);
  load();setInterval(load,300000);
}
// docs menu starts closed on phones
if(matchMedia("(max-width:900px)").matches)$$(".docs-side details").forEach(d=>d.open=false);
// docs search: a build-time index; results are links (arrow keys move, Enter opens, Escape clears)
const ds=$("[data-docs-search]");
if(ds){
  ds.hidden=false;
  const input=$("input",ds),list=$("[data-docs-results]",ds);let idx=null,sel=-1;
  const load=()=>idx||(idx=fetch("/docs/search.json").then(r=>r.json()));
  const run=async()=>{
    const q=input.value.trim().toLowerCase();sel=-1;list.replaceChildren();
    if(!q){list.hidden=true;return}
    const words=q.split(/\\s+/),all=await load();
    const hits=all.map(d=>{const t=d.title.toLowerCase(),b=d.text.toLowerCase();
      if(!words.every(w=>t.includes(w)||b.includes(w)))return null;
      return[d,words.reduce((s,w)=>s+(t.includes(w)?10:0)+(b.includes(w)?1:0),0)]}).filter(Boolean)
      .sort((a,b)=>b[1]-a[1]).slice(0,8);
    if(!hits.length)list.append(el("li",{className:"none",textContent:"No results"}));
    for(const[d]of hits)list.append(el("li",{},el("a",{href:d.url},el("strong",{textContent:d.title}),el("span",{textContent:d.page}))));
    list.hidden=false;
  };
  input.addEventListener("input",run);
  input.addEventListener("focus",load);
  input.addEventListener("keydown",e=>{
    const links=$$("a",list);
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();if(!links.length)return;
      sel=(sel+(e.key==="ArrowDown"?1:-1)+links.length)%links.length;links.forEach((l,i)=>l.classList.toggle("on",i===sel));links[sel].scrollIntoView({block:"nearest"})}
    else if(e.key==="Enter"){e.preventDefault();const l=links[sel<0?0:sel];if(l){went(l.href);location.href=l.href}}
    else if(e.key==="Escape"){input.value="";run()}
  });
}
// ---- delight (all enhancement: the content is already in the page) ----
(()=>{
  const calm=matchMedia("(prefers-reduced-motion:reduce)").matches,io="IntersectionObserver" in window;
  const saved=(env)=>{const o=el("p",{className:"cmd-out"});o.append(el("span",{className:"ok",textContent:"\\u2713"})," Key saved. Your code reads ",el("code",{textContent:env}),".");return o};
  // 1) key page: the command types itself once, then a green "saved" line appears under it
  const cmd=$(".kp-what .cmd[data-env]");
  if(cmd){
    const out=saved(cmd.dataset.env);cmd.after(out);
    if(io&&!calm){
      const code=$("code",cmd),full=code.textContent;
      const seen=new IntersectionObserver(es=>{if(!es[0].isIntersecting)return;seen.disconnect();
        code.style.minWidth=code.offsetWidth+"px";let i=0;code.textContent="";cmd.classList.add("typing");
        const tick=()=>{code.textContent=full.slice(0,++i);
          if(i<full.length)setTimeout(tick,34+Math.random()*40);
          else{cmd.classList.remove("typing");setTimeout(()=>out.classList.add("in"),380)}};
        setTimeout(tick,250)},{threshold:.9});
      seen.observe(cmd);
    }else out.classList.add("in");
  }
  // 2) capability track: the line fills as it scrolls into view
  const does=$("[data-reveal-does]");
  if(does){const on=$$(".track li.on",does);if(on.length)on[on.length-1].classList.add("now")}
  if(does&&io&&!calm){does.classList.add("armed");
    const o=new IntersectionObserver(es=>{if(es[0].isIntersecting){does.classList.add("run");o.disconnect()}},{threshold:.6});o.observe(does);
    setTimeout(()=>does.classList.add("run"),6000)}
  // 3) sections ease in; anything not revealed after 3 s is shown anyway
  if(io&&!calm){
    const items=$$(".kp-col>section,.vs-t,.vs-v,.uses>div,.dir-cat,.grid>li").filter(e=>e.getBoundingClientRect().top>innerHeight);
    items.forEach(e=>e.classList.add("rv"));
    const o=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){e.target.classList.add("rv-in");o.unobserve(e.target)}},{rootMargin:"0px 0px -8% 0px"});
    items.forEach(e=>o.observe(e));
    setTimeout(()=>items.forEach(e=>e.classList.add("rv-in")),3500);
  }
})();
// phones: the Related row slides a little once, to show it scrolls
(()=>{const r=$(".rel");if(!r||!("IntersectionObserver" in window)||matchMedia("(prefers-reduced-motion:reduce)").matches||r.scrollWidth<=r.clientWidth+8)return;
  const o=new IntersectionObserver(es=>{if(!es[0].isIntersecting)return;o.disconnect();
    r.style.scrollSnapType="none";r.scrollTo({left:56,behavior:"smooth"});setTimeout(()=>{r.scrollTo({left:0,behavior:"smooth"});setTimeout(()=>r.style.scrollSnapType="",500)},650)},{threshold:1});o.observe(r)})();
// no-match state in the directory: a friendlier box
(()=>{const s=$("[data-search-status]");if(!s)return;
  new MutationObserver(()=>s.classList.toggle("none",/^No site/.test(s.textContent))).observe(s,{childList:true,characterData:true,subtree:true})})();
// the sticky header's real height (the scroll offset for anchors)
(()=>{
  const nav=$(".nav");
  if(!nav)return;
  const set=()=>document.documentElement.style.setProperty("--hdr",nav.offsetHeight+"px");
  set();addEventListener("resize",set);
})();
// The header never slides over the page: on phones it is one slim row that stays put, every section starts below
// it (--hdr), and the tabs sit at the bottom of the screen (--tabbar), where a thumb reaches them.
// value-prop videos: play (with sound, if the browser allows) while in view, pause when out of view.
// A blocked autoplay is never worked around by muting: the native play button stays, and a tap plays with sound.
(()=>{
  const vids=$$(".prop-video video");
  if(!vids.length)return;
  const calm=matchMedia("(prefers-reduced-motion:reduce)").matches;
  const state=new WeakMap();
  const visible=new Set();
  const stop=(v,why)=>{state.set(v,why);v.pause()};
  const tryPlay=v=>{
    if(calm||state.get(v)==="user"||document.hidden)return;
    if(v.ended)v.currentTime=0;
    const p=v.play();
    if(p&&p.catch)p.catch(()=>{});
  };
  vids.forEach(v=>{
    v.addEventListener("play",()=>{state.set(v,"");vids.forEach(o=>{if(o!==v&&!o.paused)stop(o,"other")})});
    // a pause nobody here caused is the visitor's own: leave it paused until the video leaves and re-enters view
    v.addEventListener("pause",()=>{if(!state.get(v)&&!v.ended&&visible.has(v))state.set(v,"user")});
  });
  if(!("IntersectionObserver" in window))return;
  // play at 60% in view, pause once it drops under 20%
  const io=new IntersectionObserver(es=>{
    for(const e of es){
      const v=e.target;
      if(e.intersectionRatio>=0.6){visible.add(v);tryPlay(v)}
      else if(e.intersectionRatio<0.2){visible.delete(v);if(state.get(v)==="user")state.set(v,"");if(!v.paused)stop(v,"away")}
    }
  },{threshold:[0,0.2,0.6]});
  vids.forEach(v=>io.observe(v));
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden)vids.forEach(v=>{if(!v.paused)stop(v,"away")});
    else vids.forEach(v=>{if(visible.has(v))tryPlay(v)});
  });
})();
})();
`;

// ---------- styles ----------

const TOKENS = await Deno.readTextFile(`${ROOT}design/tokens.css`);

const RULES = `
*{box-sizing:border-box}
html{background:var(--ks-surface-0);scroll-behavior:smooth;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ks-surface-0);color:var(--ks-text);font:var(--ks-text-body);font-size:16px;line-height:1.6;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
a{color:var(--ks-blue-text);text-underline-offset:3px;text-decoration-thickness:1px}
a:hover{text-decoration-thickness:2px}
em,i{font-style:normal;font-weight:700}
code,pre,kbd{font-family:var(--ks-mono)}
:not(pre)>code{font-size:.86em;background:var(--ks-surface-1);border:1px solid var(--ks-line);padding:.06em .36em;border-radius:6px;color:var(--ks-ink);overflow-wrap:anywhere}
kbd{font-size:.78em;border:1px solid var(--ks-line-strong);border-bottom-width:2px;border-radius:5px;padding:0 5px;color:var(--ks-muted)}
h1,h2,h3,h4{color:var(--ks-ink);margin:0;font-style:normal}
h1{font:var(--ks-text-h1);letter-spacing:-.02em;font-size:clamp(30px,5vw,40px);line-height:1.12;font-weight:800}
h2{font:var(--ks-text-h2);letter-spacing:-.015em;margin:0 0 12px}
h3{font:var(--ks-text-h3);margin:0 0 6px;font-weight:700}
p{margin:0 0 12px}
.muted{color:var(--ks-muted)}
.wrap{max-width:1160px;margin:0 auto;padding:0 20px}
:focus-visible{outline:2px solid var(--ks-blue);outline-offset:2px;border-radius:4px}
.skip{position:absolute;left:-9999px;top:8px;z-index:20;background:var(--ks-blue);color:var(--ks-on-blue);padding:8px 14px;border-radius:var(--ks-radius-pill)}
.skip:focus{left:12px}
[hidden]{display:none!important}
/* nav */
.nav{position:sticky;top:0;z-index:10;background:color-mix(in srgb,var(--ks-surface-0) 90%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--ks-line)}
.nav-in{max-width:1160px;margin:0 auto;padding:12px 20px;display:flex;align-items:center;gap:24px}
.brand{display:inline-flex;align-items:center;gap:9px;color:var(--ks-ink);text-decoration:none}
.brand-marks{display:inline-flex;align-items:center;flex:none}
.glyph{display:block;height:24px;width:auto}
.glyph-r{display:none}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .glyph{display:none}:root:not([data-theme="light"]) .glyph-r{display:block}}
:root[data-theme="dark"] .glyph{display:none}:root[data-theme="dark"] .glyph-r{display:block}
.wordmark{font:800 21px/1 var(--ks-font);letter-spacing:-.035em;color:var(--ks-ink)}
.nav-in{position:relative}
/* tabs: a segmented track on wide screens; current tab is a raised chip with a blue key-light underneath */
.tabs{display:flex;align-items:center;gap:6px;padding:5px;margin-left:8px;background:var(--ks-surface-1);border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill)}
.tabs a{position:relative;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 16px;border-radius:var(--ks-radius-pill);color:var(--ks-muted);font:600 14.5px/1 var(--ks-font);text-decoration:none;white-space:nowrap;transition:color .15s,background .15s}
.tabs a svg{width:17px;height:17px;flex:none;opacity:.8}
.tabs a:hover{color:var(--ks-ink);background:color-mix(in srgb,var(--ks-surface-0) 60%,transparent)}
.tabs a[aria-current]{color:var(--ks-ink);background:var(--ks-surface-0);box-shadow:0 1px 2px rgba(15,27,61,.08),0 0 0 1px var(--ks-line)}
.tabs a[aria-current] svg{color:var(--ks-blue);opacity:1}
.tabs a[aria-current]::after{content:"";position:absolute;left:50%;bottom:3px;width:14px;height:2px;margin-left:-7px;border-radius:2px;background:var(--ks-blue)}
.tabs .tab-home{display:none}
.tabs .tab-x{display:none}
/* wide screens have room: Pricing, Free tiers and Security are tabs of their own, set apart by a thin divider, and More goes away */
@media(min-width:1050px){.tabs .tab-x{display:inline-flex}.tabs .tab-first{margin-left:12px}.tabs .tab-first::before{content:"";position:absolute;left:-10px;top:9px;bottom:9px;width:1px;background:var(--ks-line)}.tabs .more{display:none}}
.more{position:relative;display:flex}
.more summary{position:relative;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 14px;border-radius:var(--ks-radius-pill);color:var(--ks-muted);font:600 14.5px/1 var(--ks-font);white-space:nowrap;cursor:pointer;list-style:none;box-sizing:border-box}
.more summary::-webkit-details-marker{display:none}
.more summary svg{width:17px;height:17px;flex:none;opacity:.8}
.more summary:hover,.more[open] summary,.more[data-current] summary{color:var(--ks-ink);background:var(--ks-surface-0)}
.more summary:focus-visible{outline:2px solid var(--ks-blue);outline-offset:2px}
.more-menu{position:absolute;top:calc(100% + 10px);right:0;z-index:12;min-width:180px;display:flex;flex-direction:column;gap:2px;padding:6px;background:var(--ks-surface-0);border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);box-shadow:0 12px 28px -16px rgba(15,27,61,.45)}
.tabs .more-menu a{display:flex;flex-direction:row;justify-content:flex-start;align-items:center;height:40px;min-height:40px;padding:0 12px;border-radius:12px;font-size:14.5px}
.tabs .more-menu a:hover{background:var(--ks-surface-1)!important}
.tabs .more-menu a[aria-current]::after{display:none}
.blog{max-width:720px;padding-top:40px;padding-bottom:64px}
.blog-list{list-style:none;padding:0;margin:24px 0 0;display:flex;flex-direction:column;gap:12px}
.blog-list a{display:flex;flex-direction:column;gap:6px;padding:18px 20px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);text-decoration:none;color:var(--ks-text)}
.blog-list a:hover{border-color:var(--ks-blue);background:var(--ks-surface-1)}
.blog-list strong{color:var(--ks-ink);font-size:19px}
.blog-list span,.blog-list time,.blog-date{color:var(--ks-muted);font-size:14px}
.tabs a:focus-visible,.ibtn:focus-visible,.install:focus-visible{outline:2px solid var(--ks-blue);outline-offset:2px}
/* actions: round icon buttons, then the one blue Install button */
.nav-act{display:flex;align-items:center;gap:6px;margin-left:auto}
.ibtn{display:inline-grid;place-items:center;width:40px;height:40px;flex:none;border-radius:50%;border:1px solid transparent;background:transparent;color:var(--ks-muted);cursor:pointer;text-decoration:none;transition:color .15s,background .15s,border-color .15s}
.ibtn:hover{color:var(--ks-ink);background:var(--ks-surface-1);border-color:var(--ks-line)}
.ibtn svg{width:19px;height:19px}
.hs-toggle{border-color:var(--ks-line);background:var(--ks-surface-1)}
.install{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 16px 0 13px;margin-left:4px;border-radius:var(--ks-radius-pill);background:var(--ks-blue);color:var(--ks-on-blue);font:700 14.5px/1 var(--ks-font);text-decoration:none;box-shadow:0 1px 0 rgba(255,255,255,.25) inset,0 4px 14px -6px var(--ks-blue);transition:filter .15s,transform .15s}
.install:hover{filter:brightness(1.08)}
.install:active{transform:translateY(1px)}
.install svg{flex:none}
@media (prefers-reduced-motion:no-preference){.install:hover svg{animation:drop .6s ease}}
@keyframes drop{0%{transform:none}40%{transform:translateY(3px)}100%{transform:none}}
/* buttons (pill) */
.btn{display:inline-flex;align-items:center;gap:8px;background:var(--ks-blue);color:var(--ks-on-blue);text-decoration:none;font:600 15px/1 var(--ks-font);padding:13px 22px;border-radius:var(--ks-radius-pill);border:1px solid var(--ks-blue);cursor:pointer}
.btn:hover{filter:brightness(1.07)}
.btn-sm{padding:8px 16px;font-size:14px}
.btn-2{background:transparent;color:var(--ks-ink);border-color:var(--ks-line-strong)}
.btn-2:hover{background:var(--ks-surface-1);filter:none}
/* command pill and code blocks (navy in both themes) */
.cmd{position:relative;display:flex;align-items:center;gap:10px;background:var(--ks-code-bg);color:var(--ks-code-text);border-radius:var(--ks-radius-pill);padding:8px 8px 8px 18px;font:var(--ks-text-code);font-size:14px;max-width:100%;min-height:46px}
.cmd code{flex:1;white-space:nowrap;overflow-x:auto;scrollbar-width:none}
.cmd code::before{content:"$ ";color:var(--ks-code-dim)}
.copy{font:600 12px/1 var(--ks-mono);background:rgba(255,255,255,.08);color:var(--ks-code-text);border:1px solid rgba(255,255,255,.16);border-radius:var(--ks-radius-pill);padding:7px 12px;cursor:pointer;flex:none}
.copy:hover{background:rgba(255,255,255,.16)}
pre.code{position:relative;margin:12px 0 16px;background:var(--ks-code-bg);color:var(--ks-code-text);border-radius:var(--ks-radius-md);padding:16px 18px;font:var(--ks-text-code);font-size:13.5px;line-height:1.7;overflow-x:auto}
pre.code .copy{position:absolute;top:10px;right:10px;background:#1a2a5c;box-shadow:-12px 0 12px var(--ks-code-bg)}
pre.code{padding-right:84px}
.docs-body pre.code code,.main pre.code code{white-space:pre-wrap;overflow-wrap:anywhere}
pre.code code{white-space:pre}
.review-box{margin-top:14px;font-size:15px;max-width:40em}
.review-box summary{cursor:pointer;font-weight:600;color:var(--ks-ink)}
.review-box p{margin:10px 0 0;font-size:14px}
.review-box pre.code{padding-right:18px;padding-top:50px;font-size:12.5px;line-height:1.55}
.review-box pre.code code{white-space:pre-wrap;overflow-wrap:anywhere}
.t-dim{color:var(--ks-code-dim)}
.t-ok{color:var(--ks-code-ok);font-weight:600}
.t-cmd{color:#fff;font-weight:600}
/* labels and chips */
.label{font:var(--ks-text-label);text-transform:uppercase;letter-spacing:.08em;color:var(--ks-muted);margin:0 0 8px}
.chip{display:inline-flex;align-items:center;gap:6px;font:600 12px/1 var(--ks-font);padding:5px 10px;border-radius:var(--ks-radius-pill);background:var(--ks-surface-2);color:var(--ks-muted);white-space:nowrap}
.chip-ok{background:var(--ks-ok-tint);color:var(--ks-ok)}
.chip-warn{background:var(--ks-warn-tint);color:var(--ks-warn)}
.chip-blue{background:var(--ks-blue-tint);color:var(--ks-blue-text)}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor}
/* site tiles and cards */
.tile{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;border-radius:8px;background:var(--ks-blue-tint);color:var(--ks-blue-text);font:800 14px/1 var(--ks-font);overflow:hidden}
.tile img{display:block}
.tile-icon{background:#fff;box-shadow:inset 0 0 0 1px var(--ks-line)}
.tile-mono{background:none}
.tile-mono img{width:100%;height:100%}
.tile-sm{width:20px;height:20px;border-radius:6px;font-size:11px}
.tile-lg{width:40px;height:40px;border-radius:11px;font-size:20px}
.kp-head{display:flex;align-items:center;gap:14px;margin:0 0 8px}.kp-head h1{margin:0}
.grid{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
.site-card{display:flex;flex-direction:column;gap:10px;height:100%;padding:16px 18px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);text-decoration:none;color:var(--ks-text);background:var(--ks-surface-0)}
.site-card:hover{border-color:var(--ks-blue);background:var(--ks-surface-1)}
.site-card-top{display:flex;gap:12px;align-items:center}
.site-card-top strong{color:var(--ks-ink);font-size:16px;font-weight:700}
.site-card-what{font-size:14px;color:var(--ks-muted);line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.site-card-meta{display:flex;gap:6px;margin-top:auto;flex-wrap:wrap}
/* search */
.search{display:flex;flex-direction:column;gap:8px;margin:0 0 20px}
.search-row{display:flex;align-items:center;gap:10px;background:var(--ks-surface-0);border:1px solid var(--ks-line-strong);border-radius:var(--ks-radius-pill);padding:4px 4px 4px 18px;max-width:560px}
.search-row:focus-within{border-color:var(--ks-blue);box-shadow:0 0 0 3px var(--ks-blue-tint)}
.search-row svg{flex:none;color:var(--ks-muted)}
.search input{flex:1;min-width:0;border:0;background:transparent;color:var(--ks-ink);font:500 16px/1.4 var(--ks-font);padding:9px 0;outline:none}
.search input::placeholder{color:var(--ks-muted)}
.search-status{font-size:14px;color:var(--ks-muted);min-height:22px;margin:0 0 8px}
/* home */
.hero{padding:64px 0 8px}
.hero h1{font:var(--ks-text-display);font-weight:800;letter-spacing:-.035em;font-size:clamp(30px,5.2vw,58px);line-height:1.06;margin:0;max-width:none;text-wrap:balance}
.hero h1 span{display:block;white-space:nowrap}
/* phones: the font scales with the screen so each sentence stays on one line (two lines, not four). 12.2 is the
   sentence width in em (measured: 346px at 30px) with room for a fallback font. */
@media (max-width:560px){.hero .hero-grid h1{font-size:clamp(20px,calc((100vw - 32px) / 12.2),30px)}}
.hero h1 span:first-child{font-weight:500;color:var(--ks-ink)}
.hero h1 span+span{color:var(--ks-blue-text);font-weight:800}
.hero-sub{font-size:18px;line-height:1.55;color:var(--ks-muted);max-width:56ch;margin:18px 0 24px}
.hero-sub a{color:inherit;text-decoration:underline;text-decoration-color:var(--ks-line-strong);text-underline-offset:3px}
.hero-sub a:hover{color:var(--ks-blue);text-decoration-color:currentColor}
.hero-cta{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
/* the hero animation (build.ts HERO_ART): copy left, the o>> mark right; stacked on narrow screens. The box keeps
   its aspect ratio, so nothing shifts while it loads. Colours are the design tokens, so light and dark both work. */
.hero-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:32px;align-items:center}
.hero-copy{min-width:0}
.hero-grid h1{font-size:clamp(30px,4.2vw,50px)}
.hero-grid h1 span{white-space:normal}
.hero-art{position:relative;width:100%;max-width:560px;justify-self:center;aspect-ratio:560/440;
  --ha-blue:var(--ks-blue);--ha-light:color-mix(in srgb,var(--ks-blue) 72%,#fff);--ha-deep:color-mix(in srgb,var(--ks-blue) 70%,#000)}
.hero-art svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.hero-art .ha-s{stop-color:var(--ha-blue)}.hero-art .ha-s2{stop-color:var(--ha-light)}.hero-art .ha-s3{stop-color:var(--ha-deep)}
.hero-art .chev{stroke:var(--ha-light)}
.hero-art .glow{transform-origin:280px 210px;animation:ha-breathe 6s ease-in-out infinite}
@keyframes ha-breathe{50%{opacity:.75;transform:scale(1.06)}}
.hero-art .mark{transform-origin:280px 215px;animation:ha-float 6s ease-in-out infinite}
@keyframes ha-float{0%,100%{transform:translateY(0) rotate(-2deg) scale(1.05)}50%{transform:translateY(-12px) rotate(1deg) scale(1.05)}}
.hero-art .shine{animation:ha-shine 4.8s cubic-bezier(.4,0,.2,1) infinite}
@keyframes ha-shine{0%,55%{transform:translateX(-220px)}85%,100%{transform:translateX(260px)}}
.hero-art .ripple{fill:none;stroke:var(--ha-blue);stroke-width:2.5;transform-origin:214px 215px;transform-box:view-box;opacity:0;animation:ha-ripple 2.4s ease-out infinite}
.hero-art .ripple.r2{animation-delay:1.2s}
@keyframes ha-ripple{0%{opacity:.55;transform:scale(.9)}100%{opacity:0;transform:scale(1.9)}}
.hero-art .in{offset-rotate:0deg;opacity:0;animation:ha-intake 7.2s cubic-bezier(.45,.05,.3,1) infinite}
.hero-art .in>*{transform:translate(-62px,-17px)}
.hero-art .p1{offset-path:path('M -20 70 C 80 40, 150 120, 214 215')}
.hero-art .p2{offset-path:path('M -30 215 C 60 190, 140 230, 214 215')}
.hero-art .p3{offset-path:path('M -10 360 C 70 390, 160 300, 214 215')}
.hero-art .p4{offset-path:path('M 60 -10 C 120 60, 160 140, 214 215')}
@keyframes ha-intake{0%{offset-distance:0%;opacity:0;transform:scale(1)}10%{opacity:1}70%{opacity:1;transform:scale(1)}92%{offset-distance:100%;opacity:0;transform:scale(.35)}100%{offset-distance:100%;opacity:0}}
.hero-art .out{offset-path:path('M 410 230 C 440 260, 450 290, 478 330');offset-rotate:0deg;opacity:0;animation:ha-outflow 7.2s cubic-bezier(.45,.05,.3,1) infinite}
.hero-art .out>*{transform:translate(-78px,-15px)}
@keyframes ha-outflow{0%,40%{offset-distance:0%;opacity:0;transform:scale(.5)}52%{opacity:1;transform:scale(1)}88%{opacity:1}100%{offset-distance:100%;opacity:0;transform:scale(.7)}}
.hero-art .vault{transform-origin:478px 330px;transform-box:view-box;animation:ha-thunk 2.4s ease-in-out infinite}
@keyframes ha-thunk{0%,70%,100%{transform:scale(1)}80%{transform:scale(1.06)}}
.hero-art .chip-bg{fill:var(--ks-surface-0);stroke:var(--ks-line-strong);stroke-width:1.5}
.hero-art .chip-t{font:600 14px var(--ks-font);fill:var(--ks-ink)}
.hero-art .chip-d{font:600 13px var(--ks-mono);fill:var(--ks-muted);letter-spacing:.06em}
.hero-art .env-bg{fill:var(--ks-ok-tint);stroke:var(--ks-ok);stroke-width:1.2}
.hero-art .env-t{font:600 12.5px var(--ks-mono);fill:var(--ks-ok)}
.hero-art .vault-bg{fill:var(--ks-ink)}
.hero-art .vault-l{fill:none;stroke:var(--ks-surface-0);stroke-width:3}
.hero-art .vault-t{font:600 11px var(--ks-mono);letter-spacing:.12em;fill:var(--ks-surface-0)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .hero-art .chip-i-dark{filter:invert(1)}}
:root[data-theme="dark"] .hero-art .chip-i-dark{filter:invert(1)}
@media (max-width:860px){.hero-grid{grid-template-columns:1fr;gap:8px}.hero-art{max-width:440px}}
@media (prefers-reduced-motion:reduce){
 .hero-art .glow,.hero-art .shine,.hero-art .vault{animation:none}
 .hero-art .mark{animation:none;transform:scale(1.05)}
 .hero-art .in,.hero-art .out{animation:none;opacity:1;offset-distance:40%}
 .hero-art .ripple{animation:none;opacity:0}
}
.pill{position:relative;display:flex;align-items:center;gap:10px;font:500 13.5px var(--ks-mono);background:var(--ks-surface-1);border:1px solid var(--ks-line);color:var(--ks-ink);border-radius:var(--ks-radius-pill);padding:6px 6px 6px 16px;max-width:100%;min-height:44px}
.pill code{white-space:nowrap;overflow-x:auto;scrollbar-width:none}
.pill b{color:var(--ks-code-dim);font-weight:500}
.pill .copy{background:var(--ks-surface-0);color:var(--ks-ink);border-color:var(--ks-line-strong)}
.hero .pill{gap:8px;padding:0;background:none;border:0;border-radius:0}
.hero .pill code{display:flex;align-items:center;gap:.6em;min-width:0;min-height:44px;padding:0 16px;background:var(--ks-surface-1);border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill)}
.hero .pill-ic,.hero .pill .copy{display:flex;align-items:center;justify-content:center;gap:0;width:44px;height:44px;box-sizing:border-box;flex:none;padding:0;border-radius:50%;color:var(--ks-ink);background:var(--ks-surface-0);border:1px solid var(--ks-line-strong)}
.hero .pill-ic:hover,.hero .pill .copy:hover{color:var(--ks-blue)}
.hero .pill .copy{font-size:0}
.hero .pill .copy::before{content:"";width:16px;height:16px;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='9' y='9' width='11' height='11' rx='2'/%3E%3Cpath d='M5 15H4V4h11v1'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='9' y='9' width='11' height='11' rx='2'/%3E%3Cpath d='M5 15H4V4h11v1'/%3E%3C/svg%3E") center/contain no-repeat}
.hero .pill .copy.done{color:var(--ks-ok)}
.hero .pill .copy.done::before{-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 5 5 9-10'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 5 5 9-10'/%3E%3C/svg%3E")}
.terms-line{font-size:13.5px;color:var(--ks-muted);margin:12px 0 0}
.term{background:var(--ks-code-bg);color:var(--ks-code-text);border-radius:14px;padding:16px 18px;font:400 13.5px/1.75 var(--ks-mono);white-space:pre;overflow-x:auto;margin:28px 0 0;max-width:640px}
.t-b{color:#8ea7ff}
.prop{padding:20px 0}
.prop-b{background:var(--ks-surface-1);border-top:1px solid var(--ks-line);border-bottom:1px solid var(--ks-line)}
.prop-grid{display:grid;grid-template-columns:minmax(0,1fr);grid-template-areas:"tag" "h" "copy" "video" "cap";row-gap:0}
.prop-tag{grid-area:tag;justify-self:start;margin:0 0 10px;font:var(--ks-text-label);text-transform:uppercase;letter-spacing:.08em;color:var(--ks-blue);background:var(--ks-surface-0);border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);padding:3px 10px}
.prop h2{grid-area:h;font:800 clamp(24px,7vw,30px)/1.12 var(--ks-font);letter-spacing:-.02em;margin:0 0 10px;color:var(--ks-ink);max-width:16em}
.prop .prop-copy{grid-area:copy;margin:0 0 14px;font-size:15.5px;line-height:1.5;color:var(--ks-text);max-width:30em}
.prop-stage{grid-area:video;min-width:0}
.prop-video{position:relative;margin:0;border-radius:var(--ks-radius-lg);overflow:hidden;background:var(--ks-code-bg);aspect-ratio:4/5;width:100%;border:1px solid var(--ks-line);box-shadow:0 18px 40px -22px rgba(15,27,61,.45)}
.prop-video video,.prop-video img{display:block;width:100%;height:100%;object-fit:cover}
.prop-video figcaption{position:absolute;left:10px;bottom:10px;font:var(--ks-text-label);text-transform:uppercase;letter-spacing:.08em;color:var(--ks-code-text);background:rgba(15,27,61,.75);border-radius:var(--ks-radius-pill);padding:4px 10px}
.prop .prop-cap{grid-area:cap;margin:0;max-width:30em;font-size:13.5px;line-height:1.5;color:var(--ks-muted)}
.prop-links{display:block;margin-top:14px;font-size:15px;font-weight:600}
.prop-links a{color:var(--ks-blue);text-decoration:none}
.prop-links a:hover{text-decoration:underline}
.btn-2 svg{flex:none}
.prop-len{display:inline-block;margin:0 8px 0 0;font:600 12px var(--ks-mono);color:var(--ks-ink);background:var(--ks-surface-0);border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);padding:1px 8px;vertical-align:1px}
.prop-len::before{content:"\\25B6\\FE0E ";font-size:9px}
:root{--hdr:84px}
html{scroll-padding-top:var(--hdr)}
/* Phones (the golf site's paging): each value prop is exactly one screen (dvh, the height there is right now: with
   svh the next section peeked in by ~10% as soon as the address bar collapsed; svh is only the fallback; less the slim header and the tab bar, which never cover it), the video takes what the text leaves, and on touch the browser snaps to a whole section, never
   skipping one (scroll-snap-stop). A mouse wheel gets no snapping (it fought mandatory snapping), and a section that
   can't fit a very small screen is taller than it and scrolls freely, as the spec allows. */
.prop{--gut:20px}
@media(max-width:600px){.prop{--gut:16px}}
/* Phones: the header is one slim row that stays put (brand, search, GitHub, Install) and the tabs are a bar at
   the bottom of the screen. Nothing slides over a heading, so every section can start right under the header. */
:root{--tabbar:0px}
@media(max-width:859px){
  :root{--hdr:57px;--tabbar:64px}
  body{padding-bottom:var(--tabbar)}
  .nav{backdrop-filter:none;background:var(--ks-surface-0)}
  .nav-in{gap:8px;padding:8px 12px 8px 16px;min-height:56px;box-sizing:border-box}
  .wordmark{font-size:19.5px}
  .glyph{height:22px}
  .nav-act{gap:4px}
  .install{width:40px;padding:0;justify-content:center;margin-left:2px}
  .install span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  .hsearch kbd{display:none}
  .nav.hs-open .brand{opacity:0;pointer-events:none}
  .tabs{position:fixed;left:0;right:0;bottom:0;z-index:11;margin:0;padding:6px 4px 8px;gap:0;height:var(--tabbar);box-sizing:border-box;display:grid;grid-template-columns:repeat(5,1fr);border:0;border-top:1px solid var(--ks-line);border-radius:0;background:color-mix(in srgb,var(--ks-surface-0) 94%,transparent);backdrop-filter:blur(12px);box-shadow:0 -6px 20px -14px rgba(15,27,61,.35)}
  .tabs .tab-home{display:flex}
  .more{display:block}
  .more summary{display:flex;flex-direction:column;justify-content:center;gap:3px;height:100%;min-height:44px;padding:0 2px;font-size:11.5px;border-radius:14px;background:none!important}
  .more summary svg{width:22px;height:22px;opacity:1;padding:3px 14px;box-sizing:content-box;border-radius:var(--ks-radius-pill)}
  .more[data-current] summary svg,.more[open] summary svg{color:var(--ks-blue);background:var(--ks-blue-tint)}
  .more-menu{top:auto;bottom:calc(100% + 14px);right:6px}
  .tabs a{flex-direction:column;justify-content:center;gap:3px;height:100%;min-height:44px;padding:0 2px;font-size:11.5px;font-weight:600;letter-spacing:-.005em;border-radius:14px;background:none!important;box-shadow:none!important}
  .tabs a svg{width:22px;height:22px;opacity:1;padding:3px 14px;box-sizing:content-box;border-radius:var(--ks-radius-pill);transition:background .2s,color .2s}
  .tabs a[aria-current]{color:var(--ks-ink);font-weight:800}
  .tabs a[aria-current] svg{color:var(--ks-blue);background:var(--ks-blue-tint)}
  .tabs a[aria-current]::after{display:none}
  .tabs a:active svg{transform:scale(.92)}
  .tabs a span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
}
@media(max-width:340px){.nav-gh{display:none}}
@media(max-width:859px){
  .prop{height:calc(100svh - var(--hdr) - var(--tabbar));height:calc(100dvh - var(--hdr) - var(--tabbar));min-height:480px;box-sizing:border-box;padding:14px 0 10px;overflow:hidden}
  .prop>.wrap{height:100%}
  .prop-grid{height:100%;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"h tag" "copy copy" "video video" "cap cap";grid-template-rows:auto auto minmax(120px,1fr) auto}
  .prop-tag{justify-self:end;align-self:center;margin:0 0 8px 8px;font-size:10px;letter-spacing:.06em;padding:2px 7px}
  .prop h2{font-size:clamp(19px,5.6vw,26px);margin-bottom:8px}
  .prop .prop-copy{font-size:clamp(14px,3.9vw,15.5px);line-height:1.45;margin-bottom:8px}
  /* the video runs edge to edge (the stage cancels the text gutter) at the clip's own 4:5, as big as the space left
     allows. Never cropped: checked frame by frame, the clips zoom in until the key list's row numbers sit 3px from
     the frame's edge, so even a 4% side crop cut content. On short screens the box is height-bound, centred, and
     keeps its rounded corners. Any height left over sits above the video, so the caption is always right under it. */
  .prop-stage{container-type:size;min-height:0;display:flex;justify-content:center;align-items:flex-end;margin:4px calc(-1 * var(--gut)) 6px}
  .prop-video{width:min(100cqw,calc(100cqh * .8));flex:none;border-left:0;border-right:0;border-radius:min(var(--ks-radius-lg),max(0px,calc((100cqw - 100cqh * .8) * 100)));box-shadow:none}
  .prop .prop-cap{font-size:13px;line-height:1.4;margin-top:2px}
  .prop-links{margin-top:6px;font-size:14px}
}
@media(max-width:859px) and (pointer:coarse){
  html:has(.prop){scroll-snap-type:y mandatory}
  html:has(.prop) :is(.hero,.prop,.home-dir){scroll-snap-align:start}
  html:has(.prop) .prop{scroll-snap-stop:always}
  html:has(.prop) .foot{scroll-snap-align:end}
}
@media(min-width:860px){
  .prop{padding:72px 0;--vw:clamp(260px,calc(60vh * .8),340px)}
  .prop h2{font-size:clamp(30px,3.4vw,40px);margin-bottom:14px}
  .prop .prop-copy{font-size:clamp(17px,1.6vw,19px);margin-bottom:20px}
  .prop .prop-cap{font-size:15px}
  .prop-grid{grid-template-columns:minmax(0,520px) var(--vw);justify-content:center;column-gap:96px;grid-template-rows:1fr auto auto auto auto 1fr;grid-template-areas:". video" "tag video" "h video" "copy video" "cap video" ". video"}
  .prop-b .prop-grid{grid-template-columns:var(--vw) minmax(0,520px);grid-template-areas:"video ." "video tag" "video h" "video copy" "video cap" "video ."}
  .prop-stage{align-self:center}
  .prop-video{width:100%}
}
.stats{border-block:1px solid var(--ks-line);background:var(--ks-surface-1)}
.stats .wrap{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding-block:18px}
.stats a{display:flex;flex-direction:column;align-items:center;text-align:center;gap:2px;text-decoration:none;color:var(--ks-muted);font-size:13.5px;line-height:1.35}
.stats a+a{border-left:1px solid var(--ks-line)}
.stats b{font:800 clamp(22px,3vw,32px)/1.1 var(--ks-font);letter-spacing:-.02em;color:var(--ks-ink)}
.stats a:hover b{color:var(--ks-blue-text)}
/* Phones: one line that rotates through the four numbers, so the hero animation keeps the screen. */
@media (max-width:640px){
 .stats .wrap{grid-template-columns:1fr;gap:0;padding-block:0;overflow:hidden}
 .stats a{grid-area:1/1;flex-direction:row;justify-content:center;align-items:baseline;gap:8px;min-height:44px;box-sizing:border-box;padding-top:9px;font-size:14px;opacity:0;visibility:hidden;animation:stat-turn 12s infinite}
 .stats a+a{border-left:0}
 .stats b{font-size:21px;color:var(--ks-blue-text)}
 .stats a:nth-child(2){animation-delay:3s}.stats a:nth-child(3){animation-delay:6s}.stats a:nth-child(4){animation-delay:9s}
}
@keyframes stat-turn{0%{opacity:0;visibility:visible;transform:translateX(100%)}4%,23%{opacity:1;visibility:visible;transform:none}27%{opacity:0;visibility:visible;transform:translateX(-100%)}27.5%,100%{opacity:0;visibility:hidden}}
@media (max-width:640px) and (prefers-reduced-motion:reduce){
 .stats .wrap{grid-template-columns:repeat(4,1fr);padding:8px 6px}
 .stats a{grid-area:auto;flex-direction:column;align-items:center;justify-content:flex-start;gap:0;padding:0;font-size:10.5px;line-height:1.2;opacity:1;visibility:visible;animation:none}
}
.works{padding:64px 0 28px}
.works h2{font:800 clamp(24px,3.4vw,36px)/1.15 var(--ks-font);letter-spacing:-.02em;margin:0 0 22px;text-wrap:balance}
.ww-browser{display:flex;align-items:center;gap:14px;padding:16px 20px;border:1px solid var(--ks-line-strong);border-radius:var(--ks-radius-lg);background:var(--ks-surface-1);margin-bottom:14px}
.ww-browser .tile{width:44px;height:44px;flex:none}
.ww-browser .tile img{width:28px;height:28px}
.ww-browser b{display:block;color:var(--ks-ink);font-size:17px}
.ww-browser span{color:var(--ks-muted);font-size:14px}
.ww-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:14px}
.ww-group{border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);padding:18px 20px 20px}
.ww-group h3{font:700 16px/1.3 var(--ks-font);color:var(--ks-ink);margin:0}
.ww-group p{margin:4px 0 14px;font-size:13px;line-height:1.45;color:var(--ks-muted)}
.ww-group ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.ww-group li{display:flex;align-items:center;gap:10px;font-weight:600;font-size:14.5px;color:var(--ks-ink)}
.ww-group li i{margin-left:auto;font:500 11px/1 var(--ks-font);font-style:normal;color:var(--ks-muted);border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);padding:4px 8px}
/* faq: the conversation */
.faq{max-width:860px}.faq h1{font:800 clamp(34px,5vw,52px)/1.05 var(--ks-font);letter-spacing:-.03em;margin:44px 0 8px}
.faq-sub{color:var(--ks-muted);margin:0 0 28px;font-family:var(--ks-mono);font-size:13px}
.faq .who{display:block;font:600 11px/16px var(--ks-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ks-muted);margin-bottom:4px}
.faq .msg{max-width:92%;border-radius:20px;padding:14px 18px;margin:0 0 12px}
.faq .msg p{margin:0 0 10px}.faq .msg p:last-child{margin:0}
.faq .msg.me{background:var(--ks-surface-2);border:1px solid var(--ks-line-strong);border-bottom-left-radius:6px}
.faq .msg.me h2{font:800 clamp(24px,4vw,34px)/1.15 var(--ks-font);letter-spacing:-.02em;margin:0;color:var(--ks-ink)}
.faq .msg.ks{background:var(--ks-blue-tint);border:1px solid var(--ks-line);border-bottom-right-radius:6px;margin-left:auto;font-size:16px;line-height:1.6}
.faq .msg.ks .who{color:var(--ks-blue-text)}
.faq code{font-family:var(--ks-mono);font-size:.88em;background:var(--ks-code-bg);color:var(--ks-code-text);padding:1px 6px;border-radius:6px}
.faq-hero{margin-bottom:40px}
.flow{margin:22px 0 0;padding:20px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);background:var(--ks-surface-1);display:grid;grid-template-columns:1fr 84px 1.2fr 84px 1fr;align-items:center;gap:6px}
.flow .node{border:1px solid var(--ks-line-strong);border-radius:14px;padding:12px;text-align:center;background:var(--ks-surface-0);min-width:0}
.flow .node b{display:block;color:var(--ks-ink);font-size:15px}.flow .node span{display:block;color:var(--ks-muted);font-size:12.5px;line-height:1.35;margin-top:2px}
.flow .node.mid{border-color:var(--ks-blue);background:var(--ks-blue-tint)}
.flow .arrow{position:relative;text-align:center}.flow .arrow em{display:block;font:500 10.5px/1.2 var(--ks-mono);color:var(--ks-muted);margin-top:6px;font-style:normal}
.flow .arrow i{display:block;height:2px;background:repeating-linear-gradient(90deg,var(--ks-blue) 0 6px,transparent 6px 11px);background-size:22px 2px;position:relative}
.flow .arrow i::after{content:"";position:absolute;right:-1px;top:-4px;border:5px solid transparent;border-left:8px solid var(--ks-blue);border-right:0}
.flow .back{grid-column:1/-1;margin:14px 0 0;padding-top:12px;border-top:1px dashed var(--ks-line-strong);font:500 13.5px/1.5 var(--ks-mono);color:var(--ks-text)}
@media (prefers-reduced-motion:no-preference){.flow .arrow i{animation:flowdash 1.2s linear infinite}@keyframes flowdash{to{background-position:22px 0}}}
.faq-list{display:grid;gap:10px}
.qa2{border:0}.qa2 summary{list-style:none;cursor:pointer;display:block;max-width:92%;background:var(--ks-surface-2);border:1px solid var(--ks-line-strong);border-radius:20px;border-bottom-left-radius:6px;padding:12px 44px 12px 18px;position:relative;transition:border-color .15s}
.qa2 summary::-webkit-details-marker{display:none}
.qa2 summary::after{content:"+";position:absolute;right:16px;top:50%;margin-top:-11px;width:22px;height:22px;border-radius:50%;background:var(--ks-surface-0);color:var(--ks-blue-text);font:700 15px/22px var(--ks-mono);text-align:center}
.qa2[open] summary::after{content:"\\2212";background:var(--ks-blue);color:var(--ks-on-blue)}
.qa2 summary:hover,.qa2 summary:focus-visible{border-color:var(--ks-blue)}
.qa2 .q{font:700 17px/1.35 var(--ks-font);color:var(--ks-ink)}
.qa2 .msg.ks{margin:8px 0 6px;max-width:88%}
@media (prefers-reduced-motion:no-preference){.qa2[open] .msg{animation:faq .3s ease both}}
@media (max-width:640px){.flow{grid-template-columns:1fr;gap:0}.flow .arrow{height:46px;display:flex;align-items:center;justify-content:center;gap:10px}.flow .arrow i{width:2px;height:28px;background:repeating-linear-gradient(180deg,var(--ks-blue) 0 6px,transparent 6px 11px)}.flow .arrow i::after{right:-4px;top:auto;bottom:-1px;border:5px solid transparent;border-top:8px solid var(--ks-blue);border-bottom:0}.flow .arrow em{margin:0}.faq .msg,.qa2 summary,.qa2 .msg.ks{max-width:100%}.faq .msg.ks{margin-left:12px}}
.setup{max-width:780px}
.setup h1{font:800 clamp(30px,4vw,44px)/1.1 var(--ks-font);letter-spacing:-.025em;margin:44px 0 24px}
.setup h2{font:800 24px/1.2 var(--ks-font);letter-spacing:-.02em;margin:34px 0 14px}
.setup-steps{list-style:none;padding:0;margin:0;display:grid;gap:12px}
.setup-steps li{position:relative;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);padding:16px 18px 16px 62px;min-width:0}
.setup-steps li::before{content:attr(data-n);position:absolute;left:18px;top:16px;width:28px;height:28px;border-radius:50%;background:var(--ks-surface-2);color:var(--ks-blue-text);display:grid;place-items:center;font:700 13px/1 var(--ks-font)}
.setup-steps h3{margin:2px 0 4px;font:700 16px/1.3 var(--ks-font);color:var(--ks-ink)}
.setup-steps p{margin:0 0 8px;color:var(--ks-muted);font-size:14.5px}
.setup-way{margin-top:14px;min-width:0}
.setup-way-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;color:var(--ks-ink)}
.setup-way-head i{font:600 12px/1 var(--ks-font);font-style:normal;padding:5px 8px;border-radius:999px;background:var(--ks-surface-2);color:var(--ks-blue-text)}
.setup-soon{margin-top:28px;padding:14px 16px;border:1.5px dashed var(--ks-line);border-radius:var(--ks-radius-lg);background:var(--ks-surface-1)}
.setup-soon .setup-way-head{color:var(--ks-muted)}
.setup-soon .setup-way-head i{color:var(--ks-muted)}
.setup-soon .setup-way-note{margin-bottom:0}
.setup-way-note{margin:8px 0 14px;color:var(--ks-muted)}
.setup-when{margin:-8px 0 14px;color:var(--ks-muted)}
.setup-anytime{margin:22px 0 0;padding:16px 18px;border-radius:var(--ks-radius-lg);background:var(--ks-surface-1);min-width:0}
.setup-anytime p{margin:0 0 10px;color:var(--ks-ink);font-weight:600}
.setup-note{font-size:13.5px;color:var(--ks-muted)}
.setup-not{margin:0 0 72px;display:grid;gap:0}
.setup-not div{display:grid;grid-template-columns:15rem 1fr;gap:6px 18px;padding:13px 0;border-bottom:1px solid var(--ks-line)}
.setup-not dt{font-weight:700;color:var(--ks-ink)}
.setup-not dd{margin:0;color:var(--ks-muted)}
@media (max-width:640px){.setup-not div{grid-template-columns:1fr}.setup-steps li{padding-left:56px}}
.home-dir{padding:44px 0 72px}
.home-dir h2{font:800 24px/1.2 var(--ks-font);letter-spacing:-.02em;margin:0 0 14px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chips a{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);padding:7px 14px;font:600 14px var(--ks-font);color:var(--ks-ink);background:var(--ks-surface-0);text-decoration:none}
.chips a:hover{border-color:var(--ks-blue)}
.chips a i{font-style:normal;color:var(--ks-ok);font-weight:700;margin-left:6px;font-size:12px}
.chips a.more{color:var(--ks-blue-text);border-style:dashed}
.links-line{color:var(--ks-muted);font-size:15px;margin:20px 0 0}
/* page head */
.crumbs{display:flex;gap:8px;flex-wrap:wrap;font-size:13.5px;color:var(--ks-muted);margin:28px 0 10px}
.crumbs a{color:var(--ks-muted);text-decoration:none}
.crumbs a:hover{color:var(--ks-ink);text-decoration:underline}
.page-head{margin-bottom:24px}
.lede{color:var(--ks-muted);font-size:18px;line-height:1.55;margin-top:10px;max-width:46rem}
/* key page */
.kp{padding-bottom:56px}
.kp h1{margin:0 0 8px;font:800 clamp(30px,4.4vw,44px)/1.08 var(--ks-font);letter-spacing:-.03em}
.kp-top{display:grid;grid-template-columns:minmax(0,1fr);gap:24px;margin:14px 0 24px}
.kp-what h2{font:800 22px/1.25 var(--ks-font);margin:0 0 8px;letter-spacing:-.015em;color:var(--ks-ink)}
.kp-what .lead{font-size:19px;line-height:1.5;color:var(--ks-ink);margin:0;max-width:46ch}
.kp-what p{margin:10px 0 0;max-width:62ch}
.tags{list-style:none;display:flex;flex-wrap:wrap;gap:8px;padding:0;margin:16px 0 20px}
.tags li{border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);padding:3px 12px;font:600 13px var(--ks-font);color:var(--ks-ink);background:var(--ks-surface-1)}
.kp-what .cmd{border-radius:14px;max-width:480px;min-height:52px;padding:8px 8px 8px 18px}
.kp-what .cmd code::before{content:""}
.kp-what .cmd-note{font-size:14px;line-height:1.5;color:var(--ks-muted);margin:10px 0 0;max-width:480px}
.does{border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);background:var(--ks-surface-1);padding:20px 22px}
.does h2{font:800 17px/1.3 var(--ks-font);margin:0 0 14px;color:var(--ks-ink)}
.ticks{list-style:none;margin:0;padding:0;display:grid;gap:9px}
.ticks li{display:flex;align-items:center;gap:10px;font:600 15px var(--ks-font);color:var(--ks-ink)}
.ticks .mk{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;font-size:12px;line-height:1;background:var(--ks-ok-tint);color:var(--ks-ok);flex:none}
.ticks li .mk{animation:pop .45s cubic-bezier(.2,1.6,.4,1) both}
.ticks li:nth-child(2) .mk{animation-delay:.08s}.ticks li:nth-child(3) .mk{animation-delay:.16s}.ticks li:nth-child(4) .mk{animation-delay:.24s}.ticks li:nth-child(5) .mk{animation-delay:.32s}
@keyframes pop{from{transform:scale(0);opacity:0}to{transform:scale(1);opacity:1}}
@media(prefers-reduced-motion:reduce){.ticks li .mk{animation:none}.vs-t{transition:none}.vs-t:hover{transform:none}}
.ticks li.off{color:var(--ks-muted);font-weight:500}
.ticks li.off .mk{background:var(--ks-surface-0);color:var(--ks-muted);border:1px solid var(--ks-line)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.does-note{font-size:13.5px;line-height:1.5;color:var(--ks-muted);margin:14px 0 0}
.does-meta{font:600 12.5px var(--ks-font);letter-spacing:.02em;color:var(--ks-muted);margin:12px 0 0;padding-top:10px;border-top:1px dashed var(--ks-line)}
.does-meta time{color:var(--ks-ink)}
.does-note+.does-note{margin-top:8px}
.does .ticks{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.kp-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:18px}
.kp-col{min-width:0}
.toc{min-width:0}
.toc-h{font:var(--ks-text-label);letter-spacing:.08em;text-transform:uppercase;color:var(--ks-muted);margin:0 0 8px}
.toc ul{list-style:none;margin:0;padding:0;display:flex;gap:8px;overflow-x:auto;scrollbar-width:none}
.toc li{flex:none}
.toc a{display:block;border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);padding:4px 13px;font:600 13.5px var(--ks-font);color:var(--ks-ink);text-decoration:none;background:var(--ks-surface-1)}
.toc a:hover{border-color:var(--ks-blue)}
@media(min-width:960px){
.kp-layout{grid-template-columns:190px minmax(0,1fr);gap:48px;align-items:start}
.toc{position:sticky;top:88px}
.toc ul{flex-direction:column;gap:2px;overflow:visible;border-left:2px solid var(--ks-line)}
.toc a{border:0;border-radius:0;background:none;padding:6px 14px;margin-left:-2px;border-left:2px solid transparent;font-weight:500;color:var(--ks-muted)}
.toc a:hover{color:var(--ks-ink);border-left-color:var(--ks-blue)}
}
.rail{border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);background:var(--ks-surface-1);margin:0 0 36px}
.rail dl{margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
.rail dl>div{padding:14px 18px}
@media(min-width:900px){.rail dl{grid-template-columns:repeat(4,minmax(0,1fr))}.rail dl>div+div{border-left:1px solid var(--ks-line)}}
.vs{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:8px;align-items:center;margin:2px 0 12px}
.vs-t{border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);padding:10px 14px;display:grid;gap:1px;background:var(--ks-surface-1);transition:transform .2s ease,box-shadow .2s ease}
.vs-t:hover{transform:translateY(-3px);box-shadow:0 10px 24px rgba(15,27,61,.1)}
.vs-k{font:var(--ks-text-label);letter-spacing:.08em;text-transform:uppercase;color:var(--ks-muted)}
.vs-t strong{font:800 clamp(18px,3.2vw,24px)/1.1 var(--ks-font);letter-spacing:-.03em;color:var(--ks-ink)}
.vs-t strong em{font:600 13px var(--ks-font);font-style:normal;color:var(--ks-muted);letter-spacing:0}
.vs-t small{font-size:12.5px;color:var(--ks-muted)}
.vs-t.yes{background:var(--ks-ok-tint);border-color:var(--ks-ok)}.vs-t.yes strong{color:var(--ks-ok)}
.vs-t.paid{background:linear-gradient(135deg,var(--ks-surface-1),var(--ks-blue-tint,var(--ks-surface-1)));border-color:var(--ks-blue)}
.vs-t.no strong,.vs-t.unk strong{color:var(--ks-muted)}
.vs{overflow-x:clip}
.vs-v{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--ks-ink);color:#fff;font:800 10px var(--ks-font);text-transform:uppercase}
@media(max-width:560px){.vs{gap:6px}.vs-t{padding:9px 11px}.vs-t strong{font-size:18px}.vs-t small{font-size:12px}}
.price{margin:0 0 12px;display:grid;gap:10px}.price>div{display:grid;grid-template-columns:140px minmax(0,1fr);gap:12px}
.price dt{font-weight:600;color:var(--ks-ink)}.price dd{margin:0}
.asof{font-size:13.5px;color:var(--ks-muted)}#faq h3{font-size:16px;margin:0 0 4px}
.qa{display:grid;gap:8px}
.qa details{border:1px solid var(--ks-line);border-radius:14px;background:var(--ks-surface-1);transition:border-color .2s}
.qa details[open]{border-color:var(--ks-blue);background:var(--ks-bg,#fff)}
.qa summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 18px}
.qa summary::-webkit-details-marker{display:none}
.qa summary::after{content:"+";flex:none;display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--ks-blue-tint);color:var(--ks-blue-text);font:700 17px/1 var(--ks-font);transition:transform .2s}
.qa details[open] summary::after{content:"–";transform:rotate(180deg)}
.qa summary:focus-visible{outline:2px solid var(--ks-blue);outline-offset:2px;border-radius:14px}
.qa h3{margin:0;font:700 16px/1.35 var(--ks-font);color:var(--ks-ink)}
.qa p{margin:0;padding:0 18px 16px;font-size:15px}
.rail dt{font:var(--ks-text-label);letter-spacing:.08em;text-transform:uppercase;color:var(--ks-muted)}
.rail dd{margin:3px 0 0;font:600 14.5px/1.45 var(--ks-font);color:var(--ks-ink)}
.rail dd small{display:block;font-weight:400;color:var(--ks-muted);font-size:13px;margin-top:2px}
.rail dd a{overflow-wrap:anywhere}
.rail .lim{display:block;font-weight:400;font-size:13.5px;color:var(--ks-text);overflow-wrap:anywhere}
.free{display:inline-block;background:var(--ks-ok-tint);color:var(--ks-ok);border-radius:var(--ks-radius-pill);padding:1px 9px;font:700 12px/1.6 var(--ks-font);margin-right:4px;vertical-align:1px}
.main{min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:40px}
.main>section{scroll-margin-top:84px;min-width:0;border-top:2px solid var(--ks-line);padding-top:24px}
.main>section>h2{margin-top:0}
.main h2{font:800 24px/1.25 var(--ks-font);color:var(--ks-ink);margin:0 0 12px;letter-spacing:-.015em}
.main p{margin:10px 0 0;max-width:68ch}
.main ol.steps{margin:8px 0 0;padding-left:22px;font-size:13px;line-height:1.5;color:var(--ks-muted)}
#how>p:first-of-type{font-size:13px;color:var(--ks-muted)}
.main ol.steps li{margin:3px 0}
.main .or{margin:22px 0 10px;font:800 18px/1.3 var(--ks-font);color:var(--ks-ink)}
.main .cmd{border-radius:14px;max-width:580px;min-height:52px;padding:8px 8px 8px 18px}
.main .cmd code::before{content:""}
.uses{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px;margin-top:16px}
.uses div{border:1px solid var(--ks-line);border-radius:14px;padding:14px 16px;font-size:14.5px;line-height:1.5}
.byline{font-size:14px;color:var(--ks-muted)}
.rel{display:flex;gap:10px;margin-top:8px;overflow-x:auto;scroll-snap-type:x proximity;scrollbar-width:thin;padding-bottom:10px;-webkit-overflow-scrolling:touch}
.rel a{flex:0 0 clamp(150px,22vw,190px);scroll-snap-align:start;display:block;border:1px solid var(--ks-line);border-radius:14px;padding:13px 15px;color:var(--ks-ink);font-weight:700;text-decoration:none}
.rel a:hover{border-color:var(--ks-blue)}
.rel a small{display:block;font-weight:400;color:var(--ks-muted);font-size:13px;margin-top:2px}
.news{display:grid;gap:8px;margin-top:8px}
.news div{display:grid;grid-template-columns:100px 1fr;gap:12px;font-size:14.5px;border-bottom:1px solid var(--ks-line);padding-bottom:8px}
.news time{font:500 12.5px/1.9 var(--ks-mono);color:var(--ks-muted)}
.note{font-size:15px;color:var(--ks-muted)}
/* tables */
.table-wrap{overflow-x:auto;border:1px solid var(--ks-line);border-radius:var(--ks-radius-md);margin:12px 0 18px}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--ks-line);vertical-align:top}
tr:last-child td{border-bottom:0}
th{font:var(--ks-text-label);text-transform:uppercase;letter-spacing:.08em;color:var(--ks-muted);background:var(--ks-surface-1)}
/* directory */
.dir-layout{display:grid;grid-template-columns:210px minmax(0,1fr);gap:40px;align-items:start}
.dir-cats{position:sticky;top:80px;display:flex;flex-direction:column;gap:2px}
.dir-cats a{display:flex;justify-content:space-between;padding:7px 12px;border-radius:var(--ks-radius-sm);color:var(--ks-muted);text-decoration:none;font-size:15px;font-weight:500}
.dir-cats a:hover{background:var(--ks-surface-1);color:var(--ks-ink)}
.dir-cat{margin:28px 0 12px;font-size:18px;scroll-margin-top:80px}
.dir-cat a{color:inherit;text-decoration:none}
.dir-cat a:hover{text-decoration:underline}
[data-cat-group]:first-child .dir-cat{margin-top:0}
.cat-others{color:var(--ks-muted);font-size:15px;margin:24px 0 12px}
/* docs */
.docs{display:grid;grid-template-columns:236px minmax(0,1fr) 200px;gap:40px;padding-top:32px;padding-bottom:72px;align-items:start}
.docs-side{position:sticky;top:72px;max-height:calc(100vh - 88px);overflow:auto;padding-bottom:24px;font-size:15px}
.docs-side .label{margin:20px 0 6px;padding-left:12px}
.docs-side a{display:block;color:var(--ks-text);text-decoration:none;padding:5px 12px;border-radius:var(--ks-radius-sm)}
.docs-side a:hover{background:var(--ks-surface-1)}
.docs-side a[aria-current]{background:var(--ks-blue-tint);color:var(--ks-blue-text);font-weight:700}
.docs-search{position:relative;margin:0 0 8px}
.docs-search .search-row{padding:2px 2px 2px 12px}
.docs-search input{font-size:15px;padding:7px 0}
.docs-results{list-style:none;margin:6px 0 0;padding:6px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-md);background:var(--ks-surface-0);box-shadow:var(--ks-shadow-popup);position:absolute;left:0;right:0;z-index:5;max-height:60vh;overflow:auto}
.docs-side .docs-results a{display:flex;flex-direction:column;padding:7px 10px}
.docs-results a span{font-size:13px;color:var(--ks-muted)}
.docs-results a.on,.docs-results a:hover{background:var(--ks-surface-2)}
.docs-results .none{padding:8px 10px;color:var(--ks-muted)}
.docs-body{min-width:0;max-width:760px}
.docs-body h1{margin-bottom:12px}
.docs-body h2{font-size:24px;font-weight:800;margin:40px 0 12px;padding-top:8px;scroll-margin-top:80px}
.docs-body h3{font-size:18px;margin:28px 0 8px;scroll-margin-top:80px}
.docs-body h4{font-size:16px;margin:20px 0 6px}
.docs-body ul,.docs-body ol{padding-left:22px}
.docs-body li{margin:5px 0}
.docs-body .lede{margin-bottom:24px}
.cmd-entry h2 code{font-size:.92em;background:none;border:0;padding:0;color:inherit}
.docs-body td:first-child>a>code{white-space:nowrap}
.cmd-entry{scroll-margin-top:80px}
.cmd-entry h3{font-size:16px;margin:22px 0 6px}
.cmd-entry pre.code code{overflow-wrap:normal;word-break:normal}
.cmd-entry td:first-child code{white-space:nowrap;overflow-wrap:normal}
.cmd-entry .related{margin-top:14px;font-size:15px}
.cmd-entry+.cmd-entry{margin-top:56px;padding-top:8px;border-top:1px solid var(--ks-line)}
.legacy{margin-left:8px;vertical-align:middle}
.docs-toc{position:sticky;top:72px;font-size:14px;max-height:calc(100vh - 88px);overflow:auto}
.docs-toc a{display:block;color:var(--ks-muted);text-decoration:none;padding:4px 0 4px 12px;border-left:2px solid var(--ks-line)}
.docs-toc a:hover{color:var(--ks-ink);border-left-color:var(--ks-blue)}
.pager{display:flex;justify-content:space-between;gap:12px;margin-top:48px;padding-top:24px;border-top:1px solid var(--ks-line)}
.pager a{display:flex;flex-direction:column;padding:14px 18px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);text-decoration:none;color:var(--ks-ink);font-weight:700;max-width:48%}
.pager a span{font:var(--ks-text-label);text-transform:uppercase;letter-spacing:.08em;color:var(--ks-muted)}
.pager a:hover{border-color:var(--ks-blue)}
.pager .next{margin-left:auto;text-align:right}
.callout{padding:14px 18px;border-radius:var(--ks-radius-md);background:var(--ks-blue-tint);color:var(--ks-ink);margin:16px 0;font-size:15px}
.callout-warn{background:var(--ks-warn-tint)}
.from{font-size:13px;color:var(--ks-muted);margin:-4px 0 16px}
.from a{color:var(--ks-muted)}
/* status page */
.st-head{margin-top:36px}
.st-line{margin:20px 0 4px;padding:14px 18px;border-radius:var(--ks-radius-md);background:var(--ks-surface-1);color:var(--ks-ink);font-weight:600}
[data-status="ok"] .st-line{background:var(--ks-ok-tint)}
[data-status="problems"] .st-line{background:var(--ks-danger-tint)}
[data-status="stale"] .st-line,[data-status="down"] .st-line{background:var(--ks-warn-tint)}
.st-when{font-size:13px;color:var(--ks-muted);margin-bottom:20px}
.st-list{list-style:none;margin:0;padding:0;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);overflow:hidden}
.st-list li{display:flex;align-items:center;gap:12px;padding:10px 14px;min-height:52px}
.st-list li+li{border-top:1px solid var(--ks-line)}
.st-list a{color:var(--ks-ink);font-weight:600;text-decoration:none;min-width:0;overflow-wrap:anywhere}
.st-list a:hover{text-decoration:underline}
.st-note{margin-left:auto;font-size:12.5px;color:var(--ks-muted);text-align:right}
.st-chip{flex:none;padding:3px 10px;border-radius:var(--ks-radius-pill);font-size:12.5px;font-weight:600;background:var(--ks-surface-2);color:var(--ks-muted)}
[data-state="working"] .st-chip{background:var(--ks-ok-tint);color:var(--ks-ok)}
[data-state="broken"] .st-chip{background:var(--ks-danger-tint);color:var(--ks-danger)}
.st-how{font-size:14px;color:var(--ks-muted);margin:20px 0 56px;max-width:46rem}
@media(max-width:520px){.st-note{display:none}.st-chip{margin-left:auto}}
/* footer */
.foot{border-top:1px solid var(--ks-line);padding:20px 0 28px;color:var(--ks-muted);font-size:13.5px}
.foot-in{display:flex;flex-wrap:wrap;gap:16px;align-items:center}
.foot-in span{margin-right:auto}
.foot a{color:var(--ks-muted);text-decoration:none}
.foot a:hover{color:var(--ks-ink);text-decoration:underline}
/* header search: closed it is the round icon; open, the box slides over the right of the header row (all of it
   on phones), so nothing else in the row moves */
.hsearch{position:absolute;top:50%;right:20px;width:min(460px,calc(100% - 260px));margin:0;display:flex;align-items:center;gap:6px;transform:translateY(-50%) scaleX(.6);transform-origin:right center;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .16s,transform .2s cubic-bezier(.2,.8,.2,1),visibility 0s .2s}
.nav.hs-open .hsearch{opacity:1;visibility:visible;pointer-events:auto;transform:translateY(-50%);transition:opacity .16s,transform .2s cubic-bezier(.2,.8,.2,1)}
.nav.hs-open .nav-act,.nav.hs-open .tabs{transition:opacity .12s}
.nav.hs-open .nav-act{opacity:0;pointer-events:none}
@media(max-width:859px){.hsearch{left:10px;right:10px;width:auto;max-width:520px;margin:0 auto;transform-origin:center}}
.hsearch .search-row{flex:1;background:var(--ks-surface-0);border-color:var(--ks-blue);box-shadow:0 0 0 3px var(--ks-blue-tint),0 8px 24px -12px rgba(15,27,61,.35);padding:2px 10px 2px 14px;max-width:none}
.hsearch input{flex:1;min-width:0;border:0;background:transparent;color:var(--ks-ink);font:500 15px/1.4 var(--ks-font);padding:8px 0;outline:none}
.hsearch input::placeholder{color:var(--ks-muted)}
.hsearch input::-webkit-search-cancel-button{display:none}
@media (prefers-reduced-motion:reduce){.hsearch,.nav.hs-open .hsearch{transition:none}}
.free-line{display:flex;align-items:center;gap:10px;margin:0 0 20px;padding:13px 18px;border-radius:var(--ks-radius-pill);background:var(--ks-ink);color:var(--ks-surface-0);text-decoration:none;box-shadow:0 10px 24px -14px rgba(15,27,61,.55);transition:transform .15s,box-shadow .2s}
.free-line:hover{transform:translateY(-1px);box-shadow:0 14px 28px -14px rgba(15,27,61,.65)}
.free-line b{font-weight:700}
.free-line span{font-size:14px;opacity:.65;min-width:0}
.free-line i{margin-left:auto;font-style:normal;font-weight:700}
@media(max-width:420px){.free-line span{display:none}}
.hs-results{position:absolute;top:calc(100% + 8px);left:0;right:0;z-index:20;max-height:min(70dvh,520px);overflow:auto;padding:6px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);background:var(--ks-surface-0);box-shadow:var(--ks-shadow-popup);text-align:left}
.hs-results[hidden]{display:none}
.hs-results p{margin:8px 10px 4px;font:var(--ks-text-label);text-transform:uppercase;letter-spacing:.08em;color:var(--ks-muted)}
.hs-results p.none{margin:10px;font:500 15px/1.4 var(--ks-font);text-transform:none;letter-spacing:0}
.hs-results a{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:9px 10px;border-radius:12px;color:var(--ks-ink);text-decoration:none;font-size:15px}
.hs-results a strong{font-weight:600;min-width:0}
.hs-results a span{font-size:12px;color:var(--ks-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:48%}
.hs-results a.on,.hs-results a:hover{background:var(--ks-surface-2)}
.cmd code,.pill code{background:none;border:0;padding:0;color:inherit;font-size:inherit;border-radius:0}
.hsearch kbd{flex:none}
/* responsive */
@media (max-width:1100px){.docs{grid-template-columns:220px minmax(0,1fr)}.docs-toc{display:none}}
@media (min-width:901px){.docs-side summary{display:none}}
.docs-side summary{cursor:pointer;font-weight:700;color:var(--ks-ink);padding:6px 8px}
@media (max-width:900px){
 .price>div{grid-template-columns:minmax(0,1fr);gap:2px}
 .key-head,.kp .sub{max-width:100%}
 .dir-layout{grid-template-columns:1fr;gap:16px}
 .dir-cats{position:static;flex-direction:row;flex-wrap:wrap;gap:6px}
 .dir-cats a{border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill);gap:8px;padding:5px 12px;font-size:14px}
 .docs{grid-template-columns:1fr;gap:16px;padding-top:16px}
 .docs-side{position:static;max-height:none;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);padding:8px;overflow:visible}
}
@media (max-width:600px){
 .wrap{padding:0 16px}
 .hero{padding:16px 0 0}
 .hero-sub{font-size:15.5px;line-height:1.45;margin:10px 0 14px}
 .hero-grid{gap:4px;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr;min-height:calc(100svh - var(--hdr) - var(--tabbar) - 62px);min-height:calc(100dvh - var(--hdr) - var(--tabbar) - 62px)}
 .hero{overflow-x:clip}
 .hero-art{width:auto;max-width:none;justify-self:center;height:clamp(150px,calc(100svh - var(--hdr) - var(--tabbar) - 246px),86vw);height:clamp(150px,calc(100dvh - var(--hdr) - var(--tabbar) - 246px),86vw)}
 .term{font-size:12px;padding:14px}
 .pager{flex-direction:column}.pager a{max-width:none}
 .news div{grid-template-columns:1fr;gap:2px}
 .cmd-entry table,.cmd-entry tbody,.cmd-entry tr,.cmd-entry td{display:block}
 .cmd-entry thead{display:none}
 .cmd-entry td:first-child{border-bottom:0;padding-bottom:2px}
 .cmd-entry td:first-child code{white-space:normal;overflow-wrap:anywhere}
}

/* delight */
.kp h1{background:linear-gradient(100deg,var(--ks-ink) 55%,var(--ks-blue));-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;padding-bottom:.08em}
.copy{position:relative;transition:background .2s,color .2s,transform .15s}
.copy:active{transform:scale(.94)}
.copy.done{background:var(--ks-ok-tint);color:var(--ks-ok);border-color:var(--ks-ok)}
.spark{position:absolute;left:50%;top:50%;width:5px;height:5px;margin:-2.5px;border-radius:50%;background:var(--ks-code-ok);pointer-events:none;animation:spark .6s ease-out forwards}
@keyframes spark{from{transform:rotate(var(--a)) translateX(8px);opacity:1}to{transform:rotate(var(--a)) translateX(30px) scale(.3);opacity:0}}
.cmd.typing code{border-right:2px solid var(--ks-code-ok);animation:caret .7s steps(1) infinite}
@keyframes caret{50%{border-color:transparent}}
.cmd-out{display:flex;align-items:center;gap:0;flex-wrap:wrap;margin:10px 0 0;font:500 13.5px var(--ks-mono);color:var(--ks-ok);opacity:0;transform:translateY(-4px)}
.cmd-out.in{opacity:1;transform:none;transition:opacity .4s,transform .4s}
.cmd-out .ok{margin-right:4px;display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;background:var(--ks-ok);color:#fff;font-size:11px}
.cmd-out.in .ok{animation:pop .45s cubic-bezier(.2,1.6,.4,1) both}
.cmd-out code{color:var(--ks-ink)}
/* lifecycle track */
.ticks.track{position:relative;grid-template-columns:repeat(5,1fr);gap:0}
.ticks.track li{flex-direction:column;gap:8px;text-align:center;font-size:14px;position:relative}
.ticks.track li::before{content:"";position:absolute;top:10px;left:-50%;width:100%;height:3px;border-radius:2px;background:var(--ks-line-strong)}
.ticks.track li:first-child::before{display:none}
.ticks.track li.on::before{background:var(--ks-ok);transform-origin:left;transition:transform .45s ease}
.ticks.track .mk{width:22px;height:22px;position:relative;z-index:1;box-shadow:0 0 0 4px var(--ks-surface-1)}
.ticks.track li.off .mk{background:var(--ks-surface-1)}
.does.armed .track li.on::before{transform:scaleX(0)}
.does.armed .track li.on .mk{animation:none;transform:scale(0)}
.does.run .track li.on::before{transform:none;transition-delay:calc(var(--i,0)*.22s)}
.does.run .track li.on .mk{animation:pop .45s cubic-bezier(.2,1.6,.4,1) both;animation-delay:calc(var(--i,0)*.22s + .2s)}
.track li:nth-child(1){--i:0}.track li:nth-child(2){--i:1}.track li:nth-child(3){--i:2}.track li:nth-child(4){--i:3}.track li:nth-child(5){--i:4}
.does.run .track li:nth-child(3).on .mk{animation:pop .45s cubic-bezier(.2,1.6,.4,1) .64s both,mint 1s ease-out 1.1s 1}
@keyframes mint{0%{box-shadow:0 0 0 4px var(--ks-surface-1),0 0 0 4px rgba(21,128,61,.5)}100%{box-shadow:0 0 0 4px var(--ks-surface-1),0 0 0 16px rgba(21,128,61,0)}}
@media(max-width:560px){
.ticks.track{grid-template-columns:1fr;gap:0;padding-left:2px}
.ticks.track li{flex-direction:row;text-align:left;gap:14px;padding:9px 12px 9px 6px;font-size:16px;border-radius:12px}
.ticks.track li::before{display:block;left:17.5px;top:-50%;width:3px;height:100%;transform-origin:top}
.ticks.track li:first-child::before{display:none}
.ticks.track li.off::before{background:repeating-linear-gradient(var(--ks-line-strong) 0 4px,transparent 4px 8px)}
.ticks.track .mk{width:26px;height:26px;font-size:14px}
.does.armed .track li.on::before{transform:scaleY(0)}
.does.run .track li.on::before{transform:none;transition-delay:calc(var(--i,0)*.28s)}
.does.run .track li.on .mk{animation-delay:calc(var(--i,0)*.28s + .25s)}
.does.run .track li.now{background:var(--ks-ok-tint);animation:nowin .5s ease both;animation-delay:calc(var(--i,0)*.28s + .3s)}
.does.run .track li.now .mk{background:var(--ks-ok);color:#fff;animation:pop .45s cubic-bezier(.2,1.6,.4,1) calc(var(--i,0)*.28s + .25s) both,mint 1.6s ease-out calc(var(--i,0)*.28s + .8s) infinite}
.does.armed:not(.run) .track li.now{background:none}
@keyframes nowin{from{background:transparent}}
.ticks.track li.on:active .mk{transform:scale(1.25)}
.vs-t{transition:transform .15s}.vs-t:active{transform:scale(.97)}
.vs-t.rv:not(.rv-in):first-child{transform:translateX(-26px) rotate(-1deg)}.vs-t.paid.rv:not(.rv-in){transform:translateX(26px) rotate(1deg)}
.vs-v.rv{transform:scale(0)}
.vs-v.rv-in{transform:none;transition:transform .5s cubic-bezier(.2,1.6,.4,1) .25s,opacity .3s .25s}
.qa details[open]>*:not(summary){animation:faq .35s ease both}
.qa summary{-webkit-tap-highlight-color:transparent}.qa summary:active{background:var(--ks-blue-tint);border-radius:14px}
.qa details[open] summary::after{background:var(--ks-blue);color:#fff}
.rel a{flex-basis:44%}.rel a:active{transform:scale(.96);border-color:var(--ks-blue)}
.grid>li.rv:not(.rv-in){transform:translateY(18px) scale(.97)}
.grid>li.rv-in .tile{animation:pop .5s cubic-bezier(.2,1.6,.4,1) .15s both}
.site-card:hover{transform:none;box-shadow:none}
.site-card:active{transform:scale(.97);background:var(--ks-blue-tint);border-color:var(--ks-blue)}
.site-card:active .tile{transform:scale(1.2) rotate(-8deg)}
.nf{text-align:center}.nf-art{margin:0 auto 8px;width:200px}
}
@keyframes faq{from{opacity:0;transform:translateY(-6px)}}
/* reveals */
.rv{opacity:0;transform:translateY(14px)}
.rv-in{opacity:1;transform:none;transition:opacity .55s ease,transform .55s cubic-bezier(.2,.7,.2,1)}
/* directory cards */
.site-card{transition:transform .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s,border-color .2s}
.site-card:hover,.site-card:focus-visible{transform:translateY(-4px) rotate(-.4deg);box-shadow:0 14px 28px rgba(15,27,61,.12)}
.site-card .tile{transition:transform .25s cubic-bezier(.2,1.6,.4,1)}
.site-card:hover .tile{transform:scale(1.18) rotate(-8deg)}
.search-status.none{font-size:16px;color:var(--ks-ink);padding:22px;border:1px dashed var(--ks-line-strong);border-radius:var(--ks-radius-lg);text-align:center;background:var(--ks-surface-1)}
.search-status.none::before{content:"\\1F511\\FE0E";display:block;font-size:30px;animation:wob 1.6s ease-in-out infinite}
@keyframes wob{25%{transform:rotate(-14deg)}75%{transform:rotate(14deg)}}
/* /free-ai-api-keys/: cards grouped by what you get free, jump chips and a CSS-only "no card" filter (radios + :has;
   without :has everything simply shows) */
.fk{padding-bottom:56px}
.fk-head{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,.75fr);gap:32px;align-items:center;padding:8px 0 26px}
.fk-head .crumbs{margin:20px 0 18px}
.fk-head h1{font:var(--ks-text-display);letter-spacing:-.035em;font-size:clamp(34px,4.6vw,54px);line-height:1.06;margin:0;text-wrap:balance}
.fk-head h1 span{display:block}
.fk-head h1 span:first-child{font-weight:500;color:var(--ks-ink)}
.fk-head h1 span+span{font-weight:800;color:var(--ks-blue-text)}
.fk-head .lede{margin-top:16px;max-width:30em}
.fk-art{display:grid;grid-template-columns:repeat(4,58px);gap:16px;justify-content:center;transform:rotate(-7deg)}
.fk-art .tile{width:58px;height:58px;border-radius:17px;box-shadow:inset 0 0 0 1px var(--ks-line),0 10px 22px -10px rgba(47,91,234,.45);animation:fk-bob 6s ease-in-out infinite}
.fk-art .tile img{width:31px;height:31px}
.fk-art .tile:nth-child(3n+2){transform:translateY(14px);animation-delay:-2s}
.fk-art .tile:nth-child(3n){animation-delay:-4s}
.fk-art .tile:nth-child(even){rotate:9deg}
.fk-art .tile:nth-child(odd){rotate:-6deg}
@keyframes fk-bob{50%{translate:0 -7px}}
.fk-bar{display:flex;flex-direction:column;gap:12px;padding:0 0 4px}
.fk-bar-top{display:flex;align-items:center;justify-content:space-between;gap:12px}
.fk-want{margin:0;font:800 22px/1.2 var(--ks-font);letter-spacing:-.015em;color:var(--ks-ink)}
.fk-filter{display:flex;gap:4px;margin:0;padding:4px;min-width:0;background:var(--ks-surface-1);border:1px solid var(--ks-line);border-radius:var(--ks-radius-pill)}
.fk-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.fk-filter label{position:relative;display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 15px;border-radius:var(--ks-radius-pill);font:600 14px/1 var(--ks-font);color:var(--ks-muted);cursor:pointer;white-space:nowrap}
.fk-filter label svg{width:14px;height:14px;color:var(--ks-ok)}
.fk-filter input{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.fk-filter label:hover{color:var(--ks-ink)}
.fk-filter label:has(:checked){background:var(--ks-surface-0);color:var(--ks-ink);box-shadow:0 1px 2px rgba(15,27,61,.08),0 0 0 1px var(--ks-line)}
.fk-filter label:has(#fk-nocard:checked){background:var(--ks-ok);color:var(--ks-surface-0);box-shadow:none}
.fk-filter label:has(#fk-nocard:checked) svg{color:inherit}
.fk-filter label:has(:focus-visible){outline:2px solid var(--ks-blue);outline-offset:2px}
.fk-jump{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.fk-jump a{display:flex;align-items:center;gap:10px;height:46px;padding:0 10px 0 13px;border-radius:14px;border:1px solid var(--ks-line);background:hsl(var(--h) 70% 50%/.06);color:var(--ks-ink);font:600 14.5px/1 var(--ks-font);text-decoration:none;white-space:nowrap;transition:border-color .15s,transform .15s}
.fk-jump a:hover{border-color:hsl(var(--h) 60% 55%);transform:translateY(-1px)}
.fk-jump svg{width:19px;height:19px;flex:none;color:hsl(var(--h) 62% 44%)}
.fk-jump i:first-of-type,.fk-jump i:last-of-type{margin-left:auto}
.fk-jump a[aria-current="true"]{border-color:hsl(var(--h) 60% 48%);background:hsl(var(--h) 70% 50%/.16);box-shadow:inset 0 0 0 1px hsl(var(--h) 60% 48%)}
.fk-jump a.fk-all{justify-content:center}
.fk i[class^="n-"]{font:600 11.5px/1 var(--ks-mono);font-style:normal;min-width:14px;text-align:center;padding:5px 6px;border-radius:var(--ks-radius-pill);background:hsl(var(--h) 70% 50%/.12);color:var(--ks-muted)}
.fk .n-nocard{display:none}
.fk:has(#fk-nocard:checked) .n-all{display:none}
.fk:has(#fk-nocard:checked) .n-nocard{display:inline-block}
.fk:has(#fk-nocard:checked) .fk-card:not([data-nocard]),.fk:has(#fk-nocard:checked) .fk-jump a:not([data-nocard]),.fk:has(#fk-nocard:checked) .fk-g:not(:has([data-nocard])){display:none}
.fk-g{scroll-margin-top:84px;padding-top:38px}
.fk-g[hidden],.fk-card[hidden]{display:none}
.fk-gh{display:flex;align-items:center;gap:14px;margin:0 0 16px}
.fk-gh h2{display:flex;align-items:center;gap:10px;margin:0;font:var(--ks-text-h2);color:var(--ks-ink);letter-spacing:-.01em}
.fk-gh h2 small{display:inline-flex}
.fk-gh p{margin:2px 0 0;font-size:14.5px;line-height:1.4;color:var(--ks-muted)}
.fk-gi{display:grid;place-items:center;flex:none;width:46px;height:46px;border-radius:15px;background:hsl(var(--h) 75% 50%/.13);color:hsl(var(--h) 62% 42%);transform:rotate(-6deg)}
.fk-gi svg{width:25px;height:25px}
.fk-first .fk-gh h2{font-size:30px;line-height:1.15}
.fk-first .fk-gi{width:56px;height:56px;border-radius:18px}.fk-first .fk-gi svg{width:30px;height:30px}
.fk-grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(330px,100%),1fr));gap:14px}
.fk-card{position:relative;display:flex;flex-direction:column;gap:11px;min-width:0;padding:16px;border:1px solid var(--ks-line);border-radius:var(--ks-radius-lg);background:var(--ks-surface-0);transition:border-color .15s,box-shadow .2s,transform .2s}
.fk-card:hover{border-color:var(--ks-blue);box-shadow:0 12px 26px -12px rgba(15,27,61,.22);transform:translateY(-2px)}
.fk-card[data-nocard]{border-color:color-mix(in srgb,var(--ks-ok) 32%,var(--ks-line))}
.fk-first .fk-card{background:linear-gradient(hsl(var(--h) 75% 50%/.07),transparent 110px),var(--ks-surface-0)}
.fk-top{display:flex;align-items:center;gap:12px}
.fk-top .tile-lg{width:44px;height:44px;border-radius:13px;font-size:21px;transition:transform .25s cubic-bezier(.2,1.6,.4,1)}
.fk-top .tile-icon img{width:26px;height:26px}
.fk-card:hover .tile{transform:scale(1.1) rotate(-7deg)}
.tile.fk-mono{background:linear-gradient(140deg,hsl(var(--h) 62% 42%),hsl(calc(var(--h) + 38) 66% 31%));color:#fff;font-weight:800;box-shadow:inset 0 1px 0 rgba(255,255,255,.28)}
.fk-top h3{margin:0;min-width:0;font:700 17.5px/1.2 var(--ks-font);letter-spacing:-.005em}
.fk-top h3 a{color:var(--ks-ink);text-decoration:none}
.fk-top h3 a::before{content:"";position:absolute;inset:0;border-radius:inherit}
.fk-top h3 a::after{content:" \\2192";color:var(--ks-blue);opacity:0;transition:opacity .15s}
.fk-card:hover h3 a::after{opacity:1}
.fk-top h3 a:focus-visible{outline:none}
.fk-top h3 a:focus-visible::before{outline:2px solid var(--ks-blue);outline-offset:2px}
.fk-lead{margin:2px 0 -3px;display:flex;align-items:baseline;flex-wrap:wrap;column-gap:8px;line-height:1}
.fk-lead b{font:800 34px/1 var(--ks-font);letter-spacing:-.03em;color:var(--ks-ink)}
.fk-first .fk-lead b{font-size:40px}
.fk-lead span{font:600 14.5px/1.2 var(--ks-font);color:var(--ks-muted)}
.fk-what{margin:0;font-size:13.5px;line-height:1.48;color:var(--ks-muted);flex:1}
.fk-card:not(:has(.fk-lead)) .fk-what{font-size:16px;line-height:1.42;color:var(--ks-ink);font-weight:500}
.fk-badges{display:flex;gap:6px;flex-wrap:wrap}
.fk-badge{display:inline-flex;align-items:center;gap:5px;font:600 11.5px/1 var(--ks-font);padding:6px 9px;border-radius:var(--ks-radius-pill)}
.fk-badge svg{width:11px;height:11px}
.fk-b-nocard{background:var(--ks-ok);color:var(--ks-surface-0);font-weight:700}
.fk-b-renews{background:var(--ks-blue-tint);color:var(--ks-blue-text)}
.fk-b-once{background:var(--ks-surface-2);color:var(--ks-muted)}
.fk-b-card{background:var(--ks-warn-tint);color:var(--ks-warn)}
.fk-card .cmd{z-index:1;min-height:38px;padding:4px 4px 4px 14px;font-size:12.5px;gap:6px}
.fk-card .cmd code{user-select:all;min-width:0}
.fk-card .copy{display:flex;align-items:center;justify-content:center;gap:0;box-sizing:border-box;width:32px;height:32px;padding:0;border-radius:50%;font-size:0}
.fk-card .copy::before{content:"";width:15px;height:15px;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='9' y='9' width='11' height='11' rx='2'/%3E%3Cpath d='M5 15H4V4h11v1'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='9' y='9' width='11' height='11' rx='2'/%3E%3Cpath d='M5 15H4V4h11v1'/%3E%3C/svg%3E") center/contain no-repeat}
.fk-card .copy.done::before{-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 5 5 9-10'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 5 5 9-10'/%3E%3C/svg%3E")}
.fk-table{margin-top:44px;border-top:1px solid var(--ks-line);padding-top:18px}
.fk-table summary{cursor:pointer;font-weight:600;color:var(--ks-ink)}
.fk-foot{margin-top:18px;font-size:14px;color:var(--ks-muted)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .fk-gi,:root:not([data-theme="light"]) .fk-jump svg{color:hsl(var(--h) 80% 72%)}}
:root[data-theme="dark"] .fk-gi,:root[data-theme="dark"] .fk-jump svg{color:hsl(var(--h) 80% 72%)}
@media (max-width:1000px){.fk-jump{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:900px){.fk-head{grid-template-columns:minmax(0,1fr);gap:8px;padding-bottom:22px}.fk-art{grid-template-columns:repeat(6,42px);gap:10px;justify-content:start;transform:none;margin-top:6px}.fk-art .tile{width:42px;height:42px;border-radius:13px}.fk-art .tile img{width:23px;height:23px}.fk-art .tile:nth-child(3n+2){transform:translateY(5px)}.fk-art .tile:nth-child(n+7){display:none}
  .fk-head h1{font-size:clamp(28px,8vw,44px)}}
@media (max-width:640px){.fk-bar-top{flex-direction:column;align-items:flex-start}.fk-filter{align-self:stretch}.fk-filter label{flex:1;justify-content:center;padding:0 8px}
  .fk-jump{gap:6px}.fk-jump a{height:auto;min-height:48px;padding:6px 7px 6px 9px;gap:7px;border-radius:13px;font-size:13px;line-height:1.2;white-space:normal}
  .fk-jump svg{width:17px;height:17px}
  .fk-g{padding-top:30px}.fk-first .fk-gh h2{font-size:25px}.fk-gh h2{font-size:19px;line-height:1.2}.fk-gh .fk-gi{width:42px;height:42px;border-radius:13px}
  .fk-lead b,.fk-first .fk-lead b{font-size:32px}}
@media (prefers-reduced-motion:reduce){.fk-art .tile{animation:none}.fk-card,.fk-card .tile,.fk-jump a{transition:none}.fk-card:hover,.fk-card:hover .tile,.fk-jump a:hover{transform:none}}
/* 404 */
.nf{padding:56px 20px 80px}
.nf-art{width:240px;height:auto;display:block;margin-bottom:8px;fill:none;stroke:var(--ks-ink);stroke-width:4;stroke-linecap:round;stroke-linejoin:round}
.nf-lock{fill:var(--ks-blue-tint);stroke:var(--ks-blue)}.nf-shackle{stroke:var(--ks-blue)}.nf-hole{fill:var(--ks-blue);stroke:none}
.nf-key{animation:nfk 3s ease-in-out infinite}.nf-key circle:first-child{fill:#fff}
@keyframes nfk{0%,15%{transform:translateX(0)}45%,55%{transform:translateX(5px)}60%{transform:translateX(0)}70%,75%{transform:translateX(5px) rotate(-8deg)}100%{transform:none}}
.nf-code{font:800 15px var(--ks-mono);letter-spacing:.1em;color:var(--ks-blue-text);margin:0 0 6px}
@media(prefers-reduced-motion:reduce){.nf-key,.search-status.none::before,.spark,.cmd.typing code{animation:none}.site-card,.site-card .tile{transition:none}.site-card:hover,.site-card:hover .tile{transform:none}.cmd-out.in .ok{animation:none}.rv,.vs-v.rv,.vs-t.rv{opacity:1;transform:none}.cmd-out{transition:none}.does.run .track li.now .mk,.qa details[open]>*:not(summary){animation:none}.does.run .track li.now{animation:none}.rel{scroll-behavior:auto}}
`;

// Self-hosted (SIL Open Font License 1.1): Hanken Grotesk is one variable file for weights 400 to 800; IBM Plex Mono
// has the two weights the site uses. Latin only: other scripts fall back to the system fonts. No request leaves the site.
const FONTS =
  `@font-face{font-family:"Hanken Grotesk";font-style:normal;font-weight:400 800;font-display:swap;src:url(/fonts/hanken-grotesk-latin.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Mono";font-style:normal;font-weight:400;font-display:swap;src:url(/fonts/ibm-plex-mono-400-latin.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Mono";font-style:normal;font-weight:600;font-display:swap;src:url(/fonts/ibm-plex-mono-600-latin.woff2) format("woff2")}`;
export const CSS = `${FONTS}\n${TOKENS.trim()}\n${RULES.trim()}\n`;

/** Content hashes for the asset URLs (`/style.css?v=...`). The assets are cached for 4 hours by URL, so without a new
 * URL on every change a visitor gets the new HTML with the old CSS and JS (a phone kept the old header for hours). */
const shortHash = async (t: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].slice(0, 5)
    .map((b) => b.toString(16).padStart(2, "0")).join("");
export const ASSET_V = { css: await shortHash(CSS), js: await shortHash(SCRIPT) };
