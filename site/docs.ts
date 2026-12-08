// The /docs/ section, generated at build time from the source of truth so it can't drift:
//   src/cli/main.ts      the Deno CLI's usage block (HELP) and its command dispatch
//   src/cli/*.ts         the usage errors each command throws (usage for commands HELP doesn't list)
//   site/commands.ts     the hand-written half of the command reference: purpose, flags, examples, related
//   site/guides/*.md     the task guides (they can pull live sections from docs/*.md with {{include}})
//   docs/stores.md, docs/agent-sign-in.md, docs/multi-machine.md, docs/recipes.md, docs/cli.md   concept pages
//   skills/keystand/SKILL.md                                                                     the agent guide
// tests/deno/site_test.ts fails when a command or flag in the usage text has no entry in site/commands.ts.

import { BRAND, CLI, esc, GITHUB_URL, layout, ROOT, SITE_URL, slug } from "./lib.ts";
import { GLOBAL_FLAGS, REF, type Ref } from "./commands.ts";

const read = (rel: string) => Deno.readTextFileSync(`${ROOT}${rel}`);

// ---------------------------------------------------------------- a small Markdown renderer

/** Where a relative link in a repo doc points on the site. Anything else in the repo links to GitHub. */
const DOC_LINKS: Record<string, string> = {
  "cli.md": "/docs/commands/",
  "cli.md#sign-in-settings": "/docs/concepts/settings/#settings",
  "cli.md#settings": "/docs/concepts/settings/#settings",
  "settings.md": "/docs/concepts/settings/",
  "cli.md#several-chrome-profiles": "/docs/concepts/profiles/#several-chrome",
  "stores.md": "/docs/concepts/stores/",
  "agent-sign-in.md": "/docs/concepts/settings/",
  "agent-sign-in.md#settings": "/docs/concepts/settings/#settings",
  "multi-machine.md": "/docs/concepts/multi-machine/",
  "recipes.md": "/docs/concepts/recipes/",
};

function linkTarget(href: string, base: string): string {
  if (href.startsWith("cmd:")) return cmdUrl(href.slice(4).replace(/_/g, " "));
  if (/^(https?:|mailto:|#|\/)/.test(href)) return href;
  if (DOC_LINKS[href]) return DOC_LINKS[href];
  const [file, hash] = href.split("#");
  if (DOC_LINKS[file]) return DOC_LINKS[file] + (hash ? `#${hash}` : "");
  // resolve against the doc's folder, then link the file on GitHub
  const parts = `${base}/${file}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return `${GITHUB_URL}/blob/main/${out.join("/")}${hash ? `#${hash}` : ""}`;
}

/** Inline Markdown: `code`, **bold**, [text](link). Single-star emphasis is dropped (no italics on this site). */
function mdInline(s: string, base: string): string {
  const codes: string[] = [];
  let t = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code>${esc(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  t = esc(t)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, txt, href) => `<a href="${esc(linkTarget(href, base))}">${txt}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,;:!?]|$)/g, "$1$2");
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[+i]);
}

const plain = (s: string) =>
  s.replace(/`([^`]+)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

/** File references in headings ("Labels (kgstores/labels.py)") are for maintainers; the site drops them. */
const cleanHeading = (h: string) =>
  h.replace(/\s*\((?:kgstores|src|extension|tools)\/[^)]*\)/g, "").replace(/\s*\(`?kgstores[^)]*\)/g, "").trim();

export interface Rendered {
  html: string;
  headings: { level: number; text: string; id: string }[];
}

/** Block Markdown: headings, fenced code, tables, nested lists, paragraphs. `shift` lowers heading levels. */
export function md(src: string, opts: { base?: string; shift?: number; ids?: Set<string> } = {}): Rendered {
  const base = opts.base ?? "docs";
  const ids = opts.ids ?? new Set<string>();
  const headings: Rendered["headings"] = [];
  // <!-- comments --> are notes for maintainers (a TODO, say); they never reach the page
  const lines = src.replace(/\r/g, "").replace(/<!--[\s\S]*?-->\n?/g, "").split("\n");
  const out: string[] = [];
  let i = 0;
  const uniq = (full: string) => {
    // short ids: the first words only (a long id could look key-shaped to the site's leak check)
    const s = full.length <= 22 ? full : full.slice(0, 22).replace(/-[^-]*$/, "");
    let id = s || "section", n = 2;
    while (ids.has(id)) id = `${s}-${n++}`;
    ids.add(id);
    return id;
  };
  const isList = (l: string) => /^\s*(?:[-*]|\d+\.)\s+/.test(l);
  const isBlockStart = (l: string) => /^(#{1,6}\s|```|\||>\s?)/.test(l) || isList(l);

  function list(start: number, indent: number): [string, number] {
    const ordered = /^\s*\d+\./.test(lines[start]);
    const items: string[] = [];
    let j = start;
    while (j < lines.length) {
      const l = lines[j];
      const m = l.match(/^(\s*)(?:[-*]|\d+\.)\s+(.*)$/);
      if (!m || m[1].length !== indent) break;
      let text = m[2];
      let inner = "";
      j++;
      while (j < lines.length && lines[j].trim() !== "") {
        const l2 = lines[j];
        const lead = l2.match(/^(\s*)/)![1].length;
        if (isList(l2) && lead > indent) {
          const [h, nj] = list(j, lead);
          inner += h;
          j = nj;
          continue;
        }
        if (lead <= indent) break;
        if (/^\s*```/.test(l2)) {
          const code: string[] = [];
          j++;
          while (j < lines.length && !/^\s*```/.test(lines[j])) code.push(lines[j++].trim());
          j++;
          inner += `<pre class="code"><code>${esc(code.join("\n"))}</code></pre>`;
          continue;
        }
        text += " " + l2.trim();
        j++;
      }
      items.push(`<li>${mdInline(text, base)}${inner}</li>`);
      // a blank line between items of the same list keeps the list going
      if (j < lines.length && lines[j].trim() === "" && lines[j + 1] && isList(lines[j + 1])) {
        const lead = lines[j + 1].match(/^(\s*)/)![1].length;
        if (lead === indent) j++;
      }
    }
    return [`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`, j];
  }

  while (i < lines.length) {
    const l = lines[i];
    if (l.trim() === "") {
      i++;
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = Math.min(6, h[1].length + (opts.shift ?? 0));
      const text = cleanHeading(h[2]);
      const id = uniq(slug(plain(text)));
      headings.push({ level, text: plain(text), id });
      out.push(`<h${level} id="${id}">${mdInline(text, base)}</h${level}>`);
      i++;
      continue;
    }
    if (/^```/.test(l)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<pre class="code"><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^>\s?/.test(l)) {
      // "> text" is a callout; "> **Careful:** text" a warning one
      const q: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, "").trim());
      const text = q.join(" ");
      const warn = /^\*\*(Careful|Warning|Stop)/.test(text);
      out.push(`<div class="callout${warn ? " callout-warn" : ""}">${mdInline(text, base)}</div>`);
      continue;
    }
    if (/^\|/.test(l) && lines[i + 1] && /^\|[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
      const head = cells(l);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(
        `<div class="table-wrap"><table><thead><tr>${
          head.map((c) => `<th>${mdInline(c, base)}</th>`).join("")
        }</tr></thead><tbody>${
          rows.map((r) => `<tr>${r.map((c) => `<td>${mdInline(c, base)}</td>`).join("")}</tr>`).join("")
        }</tbody></table></div>`,
      );
      continue;
    }
    if (isList(l)) {
      const [html, j] = list(i, l.match(/^(\s*)/)![1].length);
      out.push(html);
      i = j;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && (para.length === 0 || !isBlockStart(lines[i]))) {
      para.push(lines[i++].trim());
    }
    out.push(`<p>${mdInline(para.join(" "), base)}</p>`);
  }
  return { html: out.join("\n"), headings };
}

/** One section of a Markdown file: the heading line and everything up to the next heading of the same or a
 * higher level. Throws when the heading is missing, so a renamed section fails the build instead of vanishing. */
export function section(file: string, heading: string): string {
  const lines = read(file).split("\n");
  const at = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s+/, "").trim() === heading);
  if (at < 0) throw new Error(`site/docs.ts: section "${heading}" not found in ${file}`);
  const level = lines[at].match(/^#+/)![0].length;
  let end = at + 1;
  while (end < lines.length && !(lines[end].match(/^(#+)\s/) && lines[end].match(/^#+/)![0].length <= level)) end++;
  // the section's own heading becomes an h2 on the page
  return [
    "## " + heading,
    ...lines.slice(at + 1, end).map((l) => {
      const m = l.match(/^(#+)(\s.*)$/);
      return m ? "#".repeat(Math.max(3, m[1].length - level + 2)) + m[2] : l;
    }),
  ].join("\n");
}

// ---------------------------------------------------------------- the CLI's own usage text

/** The HELP block of src/cli/main.ts, one line per usage line, with template values filled in. */
export function usageLines(mainSrc = read("src/cli/main.ts")): string[] {
  const m = mainSrc.match(/const HELP = `([\s\S]*?)`;/);
  if (!m) throw new Error("site/docs.ts: HELP block not found in src/cli/main.ts");
  return m[1].split("\n").filter((l) => /^\s+keystand\s/.test(l)).map((l) => l.replace(/\$\{[^}]+\}/g, "…").trimEnd());
}

/** "  keystand open <url> | snapshot | look   (in a session)" -> usage "open <url> | snapshot | look". */
function usagePart(line: string): string {
  return line.trim().replace(/^keystand\s+/, "").split(/\s{2,}/)[0];
}

/** Split a usage string at " | " outside brackets ("on|off" and "--label L|--id ID" stay one argument). */
function splitSegs(u: string): string[] {
  const segs: string[] = [];
  let depth = 0, seg = "";
  for (const [i, ch] of [...u].entries()) {
    if (ch === "[" || ch === "(" || ch === "<") depth++;
    if (ch === "]" || ch === ")" || ch === ">") depth--;
    if (ch === "|" && depth === 0 && u[i - 1] === " " && u[i + 1] === " ") {
      segs.push(seg.trim());
      seg = "";
    } else seg += ch;
  }
  segs.push(seg.trim());
  // a trailing note in parentheses ("(human only)") is description, not usage
  return segs.map((x) => x.replace(/\s+\([^)]*\)$/, "").trim()).filter(Boolean);
}

/** Every command name a usage line mentions: the first word of each " | " alternative that isn't a flag. */
function namesIn(line: string): string[] {
  return splitSegs(usagePart(line)).map((x) => x.split(/\s+/)[0]).filter((w) => /^[a-z][a-z-]*$/.test(w));
}

export function usageCommands(lines = usageLines()): string[] {
  return [...new Set(lines.flatMap(namesIn))];
}

/** Commands main() dispatches (the switch over cmd plus the `cmd === "…"` checks), for the drift test. */
export function dispatchedCommands(mainSrc = read("src/cli/main.ts")): string[] {
  const body = mainSrc.slice(mainSrc.indexOf("export async function main("));
  const sw = body.slice(body.indexOf("switch (cmd) {"), body.indexOf('if (cmd === "list")'));
  const names = [...sw.matchAll(/case "([a-z-]+)":/g)].map((x) => x[1]);
  names.push(...[...body.matchAll(/cmd === "([a-z-]+)"/g)].map((x) => x[1]));
  return [...new Set(names)].filter((n) => !["version", "help"].includes(n));
}

/** The `recipe` subcommands main() dispatches. */
export function recipeSubcommands(mainSrc = read("src/cli/main.ts")): string[] {
  const body = mainSrc.slice(mainSrc.indexOf('if (cmd === "recipe")'));
  const sw = body.slice(0, body.indexOf("err(`keystand: unknown command"));
  return [...sw.matchAll(/case "([a-z-]+)":/g)].map((x) => `recipe ${x[1]}`);
}

/** Which reference entry a usage segment belongs to: "recipe lint …" -> "recipe lint", "get <site> …" -> "get". */
export function refKeyOf(seg: string): string | null {
  const [w0, w1] = seg.split(/\s+/);
  if (!w0 || w0.startsWith("-")) return null;
  if (w1 && REF[`${w0} ${w1}`]) return `${w0} ${w1}`;
  return w0;
}

export interface UsageSeg {
  key: string | null; // the REF entry, or null for a global flag ("--version")
  text: string; // "get <site> --dry-run [--var V]" (no "keystand ")
  source: "help" | "error";
}

/** Every usage form the CLI states: each alternative of each HELP line, and each usage error the commands throw
 * (all alternatives of one error belong to its first command). */
export function usageSegments(): UsageSeg[] {
  const out: UsageSeg[] = [];
  for (const line of usageLines()) {
    for (const text of splitSegs(usagePart(line))) out.push({ key: refKeyOf(text), text, source: "help" });
  }
  for (const f of [...Deno.readDirSync(`${ROOT}src/cli`)].map((e) => e.name).filter((n) => n.endsWith(".ts")).sort()) {
    for (const m of read(`src/cli/${f}`).matchAll(/UsageError\(\s*"([^"]+)"/g)) {
      const u = m[1].split(/\s{2,}/)[0].trim();
      if (u.startsWith("-")) continue; // "--wiring runner|env": a message about one flag
      const segs = splitSegs(u);
      const key = refKeyOf(segs[0]);
      if (!key || !REF[key]) continue;
      // later alternatives may omit the command ("learn start <site> | mint <ref>"): prefix it back
      const w0 = segs[0].split(/\s+/)[0];
      for (const sg of segs) {
        out.push({ key, text: sg.startsWith(w0 + " ") || sg === w0 ? sg : `${w0} ${sg}`, source: "error" });
      }
    }
  }
  return out;
}

/** The flags a usage string names. */
export const flagsIn = (s: string) => [...new Set(s.match(/--[a-z][a-z0-9-]*/g) ?? [])];

/** The flags an entry documents (from the first column of its flags table). */
export const documentedFlags = (r: Ref) => new Set((r.flags ?? []).flatMap(([k]) => flagsIn(k)));

export const GLOBAL_FLAG_NAMES = new Set(GLOBAL_FLAGS.map(([k]) => k));

/** Python-only commands, from docs/cli.md (the `keystand-py` lines): the one place legacy is listed. */
function legacyLines(): string[] {
  const block = read("docs/cli.md").match(/## Commands\s+```\n([\s\S]*?)```/)?.[1] ?? "";
  return block.split("\n").filter((l) => /^keystand-py /.test(l));
}

// ---------------------------------------------------------------- the command pages

/** What each command is for, by name (the shape older code and tests use). */
export const COMMANDS: Record<string, { group: string; summary: string }> = Object.fromEntries(
  Object.entries(REF).map(([k, r]) => [k, { group: r.group, summary: r.summary }]),
);

/** The URL of a command's entry. Throws for an unknown command, so a broken cmd: link fails the build. */
export function cmdUrl(name: string): string {
  const r = REF[name];
  if (!r) throw new Error(`site/docs.ts: link to unknown command "${name}"`);
  return `/docs/commands/${r.group}/#cmd-${slug(name)}`;
}

interface Group {
  id: string;
  nav: string; // sidebar label
  title: string; // H1
  intro: string;
}

export const GROUPS: Group[] = [
  {
    id: "get",
    nav: "get, plan, import, sync",
    title: "Get keys: get, plan, import, sync",
    intro:
      "The command your agent runs when a key is missing. It reuses before it makes anything new, and it never prints the key.",
  },
  {
    id: "list",
    nav: "list, check, where",
    title: "See your keys: list, check, where",
    intro:
      "What Keystand knows about your keys, whether they still work and where every copy lives. None of these ever shows a value.",
  },
  {
    id: "rotate",
    nav: "rotate, revoke",
    title: "Rotate and revoke",
    intro:
      "Replace a key everywhere it lives, or kill it on the site and clean up every copy. Ask the human before either.",
  },
  {
    id: "init",
    nav: "init, up, copy, stores",
    title: "Projects and vaults: init, up, copy, stores",
    intro:
      "Set up a whole repo at once: find the keys it needs, choose where they go, move the ones you have, then get the rest.",
  },
  {
    id: "settings",
    nav: "settings",
    title: "Settings and approvals: settings",
    intro:
      "What Keystand may do without asking: sign in and sign up, create and revoke keys, delete clicks, consent screens. Loosening a setting is a human's decision at a terminal; tightening works anywhere.",
  },
  {
    id: "profiles",
    nav: "profiles",
    title: "Chrome profiles: profiles",
    intro: "Which Chrome profile, and which account on the site, a key is made in. Keystand never guesses between two.",
  },
  {
    id: "drive",
    nav: "session and drive",
    title: "Drive a site: session, snapshot, click, readkey…",
    intro:
      "Step through a site in a tab of its own, by numbered refs, to find its keys page or teach Keystand a new site. Everything stays on the site's own domains, page text is masked, and a create click waits for the human's Approve.",
  },
  {
    id: "learn",
    nav: "learn, heal",
    title: "Teach and fix sites: learn, heal",
    intro:
      "Record a new site's flow as a recipe, or fix a step that stopped matching. Neither goes past a create click without approval.",
  },
  {
    id: "recipes",
    nav: "recipe, recipes, feed",
    title: "Recipes: recipe, recipes, sites, feed, brief",
    intro:
      "Look at, test, share and update the recipes Keystand runs. Testing replays up to, never including, the create click.",
  },
  {
    id: "cloudflare",
    nav: "cloudflare",
    title: "Cloudflare: cloudflare setup",
    intro:
      "Cloudflare tokens are made through Cloudflare's own API, with exactly the permissions asked for. This sets that up.",
  },
  {
    id: "facts",
    nav: "facts, adopt",
    title: "Several machines: facts, adopt",
    intro:
      "Move what Keystand knows about your keys to another machine. Values move through your vault, never through Keystand.",
  },
  {
    id: "match",
    nav: "match, discover, forget",
    title: "Keys on the site: match, discover, forget…",
    intro: "Tie tracked keys to the rows on a site's keys page, and track keys you made yourself.",
  },
  {
    id: "mcp",
    nav: "mcp, skill-md",
    title: "For agents: mcp, skill-md",
    intro: "Give an agent Keystand as MCP tools or as a skill.",
  },
  {
    id: "doctor",
    nav: "serve, pair, doctor",
    title: "Setup and health: serve, pair, doctor",
    intro: "Run the helper, pair the extension and check that everything is ready.",
  },
];

const SECTIONS = ["Get started", "Guides", "Commands", "Concepts", "Security", "Legacy"] as const;
type Section = typeof SECTIONS[number];

interface DocPage {
  path: string; // "" for /docs/, "concepts/stores" etc.
  nav: string; // sidebar label
  section: Section;
  title: string; // H1
  desc: string;
  body: () => string; // HTML (h2s get ids for the on-this-page list)
}

const ids = () => new Set<string>();
const pre = (s: string) => `<pre class="code"><code>${s}</code></pre>`;
const from = (...files: string[]) =>
  `<p class="from">From ${
    files.map((f) => `<a href="${GITHUB_URL}/blob/main/${f}">${esc(f)}</a>`).join(", ")
  }, rendered when the site is built.</p>`;
const mdSections = (file: string, heads: string[], set = ids()) =>
  heads.map((h) => md(withoutLegacy(section(file, h)), { base: file.replace(/\/[^/]+$/, ""), ids: set }).html).join(
    "\n",
  );

/** The repo docs serve both builds; on the site the Python build lives only on /docs/legacy/. Drops the
 * "(and `keystand-py x`)" asides, and any list item or paragraph that is about the Python build. */
export function withoutLegacy(src: string): string {
  const t = src.replace(/\s*(?:\/|\(and)\s*`keystand-py [a-z-]+`\)?/g, "");
  const out: string[] = [];
  const lines = t.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const item = lines[i].match(/^(\s*)(?:[-*]|\d+\.)\s/);
    const para = !item && lines[i].trim() && (i === 0 || !lines[i - 1].trim());
    if (item || para) {
      // the block: this line plus its continuation lines
      let j = i + 1;
      while (
        j < lines.length && lines[j].trim() &&
        (item ? lines[j].match(/^\s*/)![0].length > item[1].length : !/^(\s*([-*]|\d+\.)\s|#|```|\|)/.test(lines[j]))
      ) j++;
      const block = lines.slice(i, j);
      if (!/^#|^```|^\|/.test(lines[i]) && block.join(" ").includes("keystand-py")) {
        i = j - 1;
        continue;
      }
    }
    out.push(lines[i]);
  }
  return out.join("\n");
}
/** Inline Markdown in hand-written reference text (site/commands.ts). */
const t = (s: string) => mdInline(s, "docs");
const table = (head: [string, string], rows: string[][]) =>
  `<div class="table-wrap"><table><thead><tr><th>${head[0]}</th><th>${head[1]}</th></tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")
  }</tbody></table></div>`;

/** One command's reference entry: purpose, usage (from the CLI), flags, examples, exit codes, related. */
function commandEntry(name: string, segs: UsageSeg[]): string {
  const r = REF[name];
  const seen = new Set<string>();
  const usage = segs.filter((s) => s.key === name).map((s) => `${CLI} ${s.text}`).filter((u) => {
    const k = u.replace(/\s+/g, " ");
    return seen.has(k) ? false : (seen.add(k), true);
  });
  const parts: string[] = [`<p>${t(r.summary)}</p>`];
  if (r.about) parts.push(`<p>${t(r.about)}</p>`);
  if (r.humanOnly) parts.push(`<div class="callout"><strong>People only.</strong> ${t(r.humanOnly)}</div>`);
  if (usage.length) parts.push(`<h3>Usage</h3>${pre(usage.map(esc).join("\n"))}`);
  if (r.subs?.length) {
    parts.push(
      `<h3>Subcommands</h3>${
        table(
          ["Subcommand", "What it does"],
          r.subs.map(([u, d]) => {
            const k = refKeyOf(u);
            const code = `<code>${esc(`${CLI} ${u}`)}</code>`;
            return [k && k !== name && REF[k] ? `<a href="${cmdUrl(k)}">${code}</a>` : code, t(d)];
          }),
        )
      }`,
    );
  }
  if (r.flags?.length) {
    parts.push(
      `<h3>Arguments and flags</h3>${
        table(["Argument or flag", "What it does"], r.flags.map(([k, d]) => [`<code>${esc(k)}</code>`, t(d)]))
      }`,
    );
  }
  parts.push(
    `<h3>Examples</h3>${
      pre(
        r.examples.map(([cmd, note]) => (note ? `<span class="t-dim"># ${esc(note)}</span>\n` : "") + esc(cmd)).join(
          "\n",
        ),
      )
    }`,
  );
  if (r.exit?.length) {
    parts.push(`<h3>Exit codes</h3>${table(["Exit", "Meaning"], r.exit.map(([c, d]) => [`<code>${c}</code>`, t(d)]))}`);
  }
  if (r.related.length) {
    parts.push(
      `<p class="related"><strong>Related:</strong> ${
        r.related.map((k) => `<a href="${cmdUrl(k)}"><code>${esc(`${CLI} ${k}`)}</code></a>`).join(", ")
      }</p>`,
    );
  }
  return `<section class="cmd-entry"><h2 id="cmd-${slug(name)}"><code>${CLI} ${esc(name)}</code></h2>${
    parts.join("")
  }</section>`;
}

// ---------------------------------------------------------------- guides (site/guides/*.md)

export interface Guide {
  file: string;
  path: string;
  nav: string;
  title: string;
  desc: string;
  lede: string;
  order: number;
  src: string;
}

/** The guides, in order. Front matter: title, nav, desc, lede, order, and path (default guides/<file name>). */
export function guides(): Guide[] {
  const dir = `${ROOT}site/guides`;
  const out: Guide[] = [];
  for (const e of [...Deno.readDirSync(dir)].filter((e) => e.name.endsWith(".md"))) {
    const text = Deno.readTextFileSync(`${dir}/${e.name}`);
    const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!m) throw new Error(`site/guides/${e.name}: front matter missing`);
    const fm: Record<string, string> = {};
    for (const l of m[1].split("\n")) {
      const kv = l.match(/^\s*([a-z]+):\s*(.*)$/);
      if (kv) fm[kv[1]] = /^".*"$/.test(kv[2].trim()) ? JSON.parse(kv[2].trim()) : kv[2].trim();
    }
    for (const k of ["title", "nav", "desc", "lede", "order"]) {
      if (!fm[k]) throw new Error(`site/guides/${e.name}: front matter needs ${k}`);
    }
    out.push({
      file: e.name,
      path: fm.path || `guides/${e.name.replace(/\.md$/, "")}`,
      nav: fm.nav,
      title: fm.title,
      desc: fm.desc,
      lede: fm.lede,
      order: Number(fm.order),
      src: m[2],
    });
  }
  return out.sort((a, b) => a.order - b.order);
}

/** {{include docs/file.md#Heading}} on a line of its own: that section of a repo doc, rendered live.
 * `{{include file#Heading | body}}` leaves out its heading; `| table` takes only its first table. */
function expandIncludes(src: string): string {
  return src.replace(
    /^\{\{include ([^#}\s]+)#([^}|]+?)\s*(?:\|\s*(body|table)\s*)?\}\}$/gm,
    (_, file, heading, mode) => {
      const s = withoutLegacy(section(file, heading.trim()));
      if (mode === "body") return s.split("\n").slice(1).join("\n");
      if (mode === "table") {
        const t = s.match(/^\|.*\n\|[\s:|-]+\|?\s*\n(?:\|.*(?:\n|$))*/m);
        if (!t) throw new Error(`site/docs.ts: no table in ${file} "${heading}"`);
        return t[0];
      }
      return s;
    },
  );
}

function guidePage(g: Guide): DocPage {
  return {
    path: g.path,
    nav: g.nav,
    section: "Guides",
    title: g.title,
    desc: g.desc,
    body: () =>
      `<p class="lede">${t(g.lede)}</p>` + md(expandIncludes(g.src), { ids: ids() }).html +
      from(`site/guides/${g.file}`),
  };
}

// ---------------------------------------------------------------- pages

function pages(sites: number): DocPage[] {
  const segs = usageSegments();
  const gs = guides();
  const groupPage = (g: Group): DocPage => {
    const names = Object.keys(REF).filter((n) => REF[n].group === g.id);
    return {
      path: `commands/${g.id}`,
      nav: g.nav,
      section: "Commands",
      title: g.title,
      desc: `${g.intro} Usage, flags and examples for ${names.slice(0, 6).map((n) => `${CLI} ${n}`).join(", ")}${
        names.length > 6 ? " and more" : ""
      }.`,
      body: () =>
        `<p class="lede">${esc(g.intro)}</p>` + names.map((n) => commandEntry(n, segs)).join("\n") +
        from("src/cli/main.ts", "site/commands.ts"),
    };
  };
  const commandIndex = (): string => {
    const rows = GROUPS.map((g) => {
      const names = Object.keys(REF).filter((n) => REF[n].group === g.id);
      return `<h2 id="${g.id}"><a href="/docs/commands/${g.id}/">${esc(g.nav)}</a></h2>${
        table(
          ["Command", "What it's for"],
          names.map((n) => [
            `<a href="${cmdUrl(n)}"><code>${CLI} ${esc(n)}</code></a>`,
            t(REF[n].summary.split(/(?<=\.)\s/)[0]),
          ]),
        )
      }`;
    });
    return `<p class="lede">Every command of the <code>${CLI}</code> CLI, by task, each with its flags, examples and exit codes. <code>${CLI} --help</code> prints the same usage.</p>` +
      rows.join("\n") +
      `<h2 id="exit-codes">Exit codes</h2><p>Commands that get, move or revoke keys print a result (with <code>--json</code>, the schema <code>keystand.result/1</code>) and exit with one of these. A usage mistake also exits 2, with the right usage on stderr.</p>${
        table(["Exit", "Meaning"], [
          ["<code>0</code>", "Done."],
          [
            "<code>2</code>",
            "A person has to do something first. The result's <code>human.action</code> says what, and <code>human.then</code> what to run after.",
          ],
          [
            "<code>3</code>",
            "Partly done: the key works, some stores are pending. <code>keystand sync</code> retries them.",
          ],
          ["<code>1</code>", "Error."],
        ])
      }<h2 id="global-flags">Flags every command takes</h2>${
        table(
          ["Flag", "What it does"],
          [...GLOBAL_FLAGS, ["--json", "Most commands: machine-readable output instead of text. Never contains a key."]]
            .map(([k, d]) => [`<code>${esc(k)}</code>`, t(d)]),
        )
      }<h2 id="usage">The usage text</h2><p>Exactly what <code>${CLI} --help</code> prints (the version line left out).</p>${
        pre(esc(usageLines().map((l) => l.trim()).join("\n")))
      }${from("src/cli/main.ts", "site/commands.ts")}`;
  };

  return [
    {
      path: "",
      nav: "Quickstart",
      section: "Get started",
      title: "Quickstart",
      desc:
        `Install ${BRAND}, pair the Chrome extension and get your first API key into your vault in a few minutes. ${BRAND} fetches keys from your logged-in browser; your agent never sees them.`,
      body: () => `
<p class="lede">${BRAND} is a small helper on your machine plus a Chrome extension. Your agent asks for a key; ${BRAND} fetches it in the browser where you are already logged in and hands it to your vault or <code>.env</code>. The agent never sees the value.</p>
<div class="callout callout-warn">Early preview. macOS and Linux, Chrome 137 or newer. The older Python build is on <a href="/docs/legacy/">its own page</a>.</div>
<h2 id="install">Install</h2>
<ol>
<li>Get the code and build the two binaries (<code>dist/${CLI}</code>, the CLI, and <code>dist/${CLI}-helper</code>, the helper). Needs <a href="https://deno.com">Deno</a>.${
        pre(`git clone ${GITHUB_URL}\ncd keystand\ndeno task compile`)
      }Put <code>dist/</code> on your <code>PATH</code>.</li>
<li>Start the helper and leave it running. It listens on 127.0.0.1 only.${pre(`${CLI} serve`)}</li>
<li>Load the extension in your main Chrome profile, the one where you're logged in to things: open <code>chrome://extensions</code>, turn on Developer mode, click <strong>Load unpacked</strong> and pick the <code>extension/</code> folder.</li>
<li>Run setup once. It pairs the extension (type the code its popup shows), lets you keep the safe approvals or trust agents more, and offers to let Claude Code run <code>${CLI}</code> without asking each time.${pre(`${CLI} setup`)}</li>
<li>Check everything.${pre(`${CLI} doctor`)}</li>
</ol>
<p class="note">By installing, you agree to the <a href="/terms/">Terms</a>. Provided as is, without warranty.</p>
<h2 id="setup">Choose where keys go</h2>
<p>By default a key goes to the project's <code>.env</code> (0600, gitignored) plus a recovery copy in the macOS Keychain or the Linux keyring. To use a vault, see which stores are ready, then name one per call or set a default in <code>~/.keystand/config.json</code>.</p>
${pre(`${CLI} stores\n${CLI} get groq --to op:vault=Dev`)}
<p>Every store and its options: <a href="/docs/concepts/stores/">Stores and vaults</a>. Moving to a vault: <a href="/docs/guides/vaults/">Use a vault</a>.</p>
<h2 id="first-key">Your first key</h2>
<p>Log in to the site in Chrome (say, <a href="/keys/groq/">Groq</a>). Then, from your project folder:</p>
${pre(`<span class="t-dim">$</span> ${CLI} get groq --to op:vault=Dev\n<span class="t-dim">  opening console.groq.com in your browser…</span>\n<span class="t-ok">ok</span>  GROQ_API_KEY saved to 1Password (vault Dev)`)}
<p>Run it again and ${BRAND} reuses the same key instead of making a new one. Each <a href="/keys/">API key page</a> has the exact command for its site. Comparing sites: <a href="/free-ai-api-keys/">free tiers</a> for all ${sites}.</p>
<h2 id="next">Next</h2>
<ul>
<li>The whole first run, step by step: <a href="/docs/guides/first-key/">Get your first key</a>.</li>
<li>Tell your agent about ${BRAND}: <a href="/docs/agents/">Use ${BRAND} from an agent</a> (skill, MCP, exit codes).</li>
<li>A whole repo at once: <a href="/docs/commands/init/"><code>${CLI} init</code> and <code>${CLI} up</code></a>.</li>
<li>Every command: <a href="/docs/commands/">Commands</a>.</li>
</ul>`,
    },
    {
      path: "guides",
      nav: "All guides",
      section: "Guides",
      title: "Guides",
      desc:
        `Step-by-step guides for ${BRAND}: your first key, vaults, Chrome profiles, agent sign-in, Cloudflare, teaching a new site, several machines, rotating and revoking, and agents.`,
      body: () =>
        `<p class="lede">Each guide walks through one job from start to finish. For every flag of every command, see <a href="/docs/commands/">Commands</a>.</p><div class="table-wrap"><table><tbody>${
          gs.map((g) =>
            `<tr><td><a href="/docs/${g.path}/"><strong>${esc(g.title)}</strong></a></td><td>${esc(g.desc)}</td></tr>`
          ).join("")
        }</tbody></table></div>`,
    },
    ...gs.map(guidePage),
    {
      path: "commands",
      nav: "All commands",
      section: "Commands",
      title: "Commands",
      desc:
        `Every ${CLI} command by task, with flags, examples and exit codes: get, list and check, rotate and revoke, init and up, settings, profiles, drive, learn, recipes, Cloudflare, facts, match, mcp, doctor.`,
      body: commandIndex,
    },
    ...GROUPS.map(groupPage),
    {
      path: "concepts/recipes",
      nav: "Recipes",
      section: "Concepts",
      title: "Recipes",
      desc:
        `How ${BRAND} knows each site's flow: recipes are declarative data, signed, acting only on their own site's domains. Resolution order, the signed feed, contributions and teaching a new site.`,
      body: () =>
        `<p class="lede">Each site's flow (where the keys page is, which button makes a key, where the key appears) is saved once as a recipe: plain data, no secrets, no code. Official recipes are signed and checked before they run, and a recipe can act only on its own site's domains.</p>` +
        mdSections("docs/recipes.md", [
          "Resolution order (helper and extension)",
          "The feed",
          "Contributions (no backend)",
          "Teaching a new site",
        ]) +
        from("docs/recipes.md"),
    },
    {
      path: "concepts/stores",
      nav: "Stores and vaults",
      section: "Concepts",
      title: "Stores and vaults",
      desc:
        `Where ${BRAND} puts a key: .env, the Keychain, 1Password, Bitwarden, Doppler, Vault, cloud secret managers and deploy secrets. Built-in adapters only, configured in one global file.`,
      body: () =>
        `<p class="lede">${BRAND} never keeps your keys. It hands each one to the systems you already use (a store), and records only where it went. Built-in adapters only: no webhook, script or plugin stores, ever.</p>` +
        mdSections("docs/stores.md", ["Model", "The stores", "Config"]) + from("docs/stores.md"),
    },
    {
      path: "concepts/ledger",
      nav: "The ledger",
      section: "Concepts",
      title: "The ledger",
      desc:
        `What ${BRAND} remembers about every key: site, account, label, where it lives, perms and scope. No values, no file paths. How labels pick between several keys.`,
      body: () =>
        `<p class="lede">The ledger is ${BRAND}'s memory: for every key it made or tracks, the site, the account, a label, the row on the site's keys page and pointers to where copies live. It never holds a key or a file path, so it can't become a map to your secrets.</p>` +
        mdSections("docs/stores.md", [
          "Labels and choosing a key (kgstores/labels.py)",
          "Permissions and scope (kgstores/perms.py)",
        ]) +
        from("docs/stores.md"),
    },
    {
      path: "concepts/profiles",
      nav: "Chrome profiles",
      section: "Concepts",
      title: "Chrome profiles and accounts",
      desc:
        `${BRAND} in several Chrome profiles: how the helper routes each job to the right profile and site account, and never guesses between two.`,
      body: () =>
        `<p class="lede">${BRAND} can run in more than one Chrome profile. The helper sends each job to the profile signed in to the site, as the account you want, and asks you when it can't tell. The task-by-task version: <a href="/docs/guides/chrome-profiles/">Several Chrome profiles</a>.</p>` +
        mdSections("docs/cli.md", ["Several Chrome profiles", "Which account is logged in"]) + from("docs/cli.md"),
    },
    {
      path: "concepts/settings",
      nav: "Settings",
      section: "Concepts",
      title: "Settings: sign-in and approvals",
      desc:
        `What ${BRAND} may do without asking you: sign in and sign up, create keys, revoke keys, delete clicks, consent screens. Defaults, the hard limits that stay with the human, and how settings change.`,
      body: () =>
        `<p class="lede">Every place ${BRAND} would stop and ask you is a setting. The defaults ask; you can let agents create keys, sign in and clean up on their own. CAPTCHAs, passwords, payments and seeing a key are never settings.</p>` +
        (() => {
          const set = ids();
          return mdSections("docs/settings.md", [
            "The settings",
            "Rules (both builds, tested)",
            "Trust agents in one go",
            "Hard limits (never settings)",
          ], set) + mdSections("docs/agent-sign-in.md", [
            "Decision",
            "Settings",
            "Allowed during sign-up",
            "Stop lines (the human's, always)",
          ], set) +
            mdSections("docs/cli.md", ["Settings"], set);
        })() + from("docs/settings.md", "docs/agent-sign-in.md", "docs/cli.md"),
    },
    {
      path: "telemetry",
      nav: "Anonymous telemetry",
      section: "Concepts",
      title: "Anonymous telemetry",
      desc:
        `Exactly what ${CLI} sends: one anonymous event per command (command, site, outcome, kinds of page seen, timings; no keys, accounts, URLs, IP or ID), at most once a day, and how to turn it off.`,
      body: () =>
        `<p class="lede">The ${CLI} command-line tool sends a few anonymous usage events so we can see which sites and steps break. The Chrome extension sends nothing. Turn it off with <code>${CLI} settings set anonymous_telemetry off</code>.</p>` +
        mdSections("docs/telemetry.md", [
          "Turn it off",
          "What is sent",
          "How it is sent",
          "The server",
        ]) + from("docs/telemetry.md"),
    },
    {
      path: "concepts/multi-machine",
      nav: "Several machines",
      section: "Concepts",
      title: "Several machines",
      desc:
        `Using ${BRAND} on a laptop, a desktop, a VM or a cloud agent: the key travels through your vault with its facts and history, and no machine mints a duplicate.`,
      body: () =>
        `<p class="lede">${BRAND} runs where Chrome is. Other machines get keys through your vault, and the vault item carries the key's facts and history too, so every machine can list, check and reuse it.</p>` +
        mdSections("docs/multi-machine.md", [
          "The flow",
          "Two computers with Chrome",
          "Machines without a browser",
          "Store by store",
          "Behaviour",
          "Rules",
        ]) +
        from("docs/multi-machine.md"),
    },
    {
      path: "security",
      nav: "Security",
      section: "Security",
      title: "Security",
      desc:
        `How ${BRAND} keeps keys away from agents and logs: localhost-only helper, signed declarative recipes, a ledger without secrets, row-checked revokes and a single subprocess path for stores.`,
      body: () =>
        `<p class="lede">The rule everything else follows: your agent never sees a key. Nothing prints it; it goes straight to your stores.</p>
<ul>
<li>The helper binds to 127.0.0.1, requires its own header, refuses web origins and needs the paired extension. Only the CLI can ask for a key.</li>
<li>Recipes are signed data, not code, and act only on their own site's domains.</li>
<li>The ledger holds metadata: site, account, label, a hash, pointers. No keys, no file paths.</li>
<li>A create click is never clicked twice, and a run that fails at or after it is never retried: you finish by hand in the popup.</li>
<li>Revoke happens only after ${BRAND} has matched the exact row on the site, and is never retried. Keys it didn't make need your click in the popup.</li>
</ul>` + mdSections("docs/stores.md", ["Security rules (enforced; see tests)"]) + from("docs/stores.md"),
    },
    {
      path: "legacy",
      nav: "Python build (legacy)",
      section: "Legacy",
      title: "Python build (legacy)",
      desc:
        `${BRAND}'s Python build, keystand-py: the fallback until the Deno build is proven live. Its own commands, listed in one place.`,
      body: () =>
        `<p class="lede"><code>keystand-py</code> is the original Python build (also reachable as <code>keyrack</code>). It shares <code>~/.keystand</code>, the ledger and the recipes with <code>${CLI}</code> and stays the fallback until the Deno build is proven in a real browser. Everything else on these pages is the <code>${CLI}</code> command; these exist only in the Python build.</p>
${
          pre(
            legacyLines().map((l) => {
              const [c, ...r] = l.split(/(?=\s{2,}#)/);
              return `${esc(c)}${r.length ? `<span class="t-dim">${esc(r.join(""))}</span>` : ""}`;
            }).join("\n"),
          )
        }
<p>The Python helper listens on 127.0.0.1:8799 (<code>./keystand-py serve</code>); the Deno helper on 8798.</p>` +
        from("docs/cli.md"),
    },
  ];
}

// ---------------------------------------------------------------- assembling

const SEARCH_ICON =
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;

const urlOf = (p: DocPage) => `/docs/${p.path ? `${p.path}/` : ""}`;

export function buildDocs(sites: number): { files: [string, string][] } {
  const list = pages(sites);
  const files: [string, string][] = [];
  const index: { title: string; page: string; url: string; text: string }[] = [];

  for (const [n, p] of list.entries()) {
    const body = p.body();
    const h2s = [...body.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g)].map((m) => ({
      id: m[1],
      text: m[2].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
    }));
    // search: one entry per page, one per h2 (with that section's text)
    const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ").trim();
    index.push({ title: p.title, page: p.section, url: urlOf(p), text: text(body).slice(0, 400) });
    const chunks = body.split(/(?=<h2 id=")/);
    for (const c of chunks) {
      const m = c.match(/^<h2 id="([^"]+)">([\s\S]*?)<\/h2>/);
      if (m) index.push({ title: text(m[2]), page: p.title, url: `${urlOf(p)}#${m[1]}`, text: text(c).slice(0, 1200) });
    }
    const side = `<aside class="docs-side" aria-label="Docs"><details open><summary>Docs menu</summary>
<form class="search docs-search" data-docs-search role="search" hidden onsubmit="return false"><label class="search-row">${SEARCH_ICON}<input type="search" data-search-input placeholder="Search docs" aria-label="Search the docs" autocomplete="off"></label><ul class="docs-results" data-docs-results hidden></ul></form>
<nav class="docs-nav">${
      SECTIONS.map((s) =>
        `<p class="label">${s}</p>${
          list.filter((x) => x.section === s).map((x) =>
            `<a href="${urlOf(x)}"${x === p ? ' aria-current="page"' : ""}>${esc(x.nav)}</a>`
          ).join("")
        }`
      ).join("")
    }</nav></details></aside>`;
    const toc = h2s.length > 1
      ? `<nav class="docs-toc" aria-label="On this page"><p class="label">On this page</p>${
        h2s.map((h) => `<a href="#${h.id}">${esc(h.text)}</a>`).join("")
      }</nav>`
      : "<div></div>";
    const prev = list[n - 1], next = list[n + 1];
    const pager = `<nav class="pager" aria-label="Previous and next">${
      prev ? `<a href="${urlOf(prev)}"><span>Previous</span>${esc(prev.nav)}</a>` : ""
    }${next ? `<a class="next" href="${urlOf(next)}"><span>Next</span>${esc(next.nav)}</a>` : ""}</nav>`;
    const html = layout({
      title: p.path ? `${p.title} · ${BRAND} docs` : `${BRAND} docs: quickstart, guides and commands`,
      desc: p.desc,
      url: `${SITE_URL}${urlOf(p)}`,
      nav: p.path === "agents" ? "agents" : "docs",
      ld: [{
        "@context": "https://schema.org",
        "@type": "TechArticle",
        headline: p.title,
        description: p.desc,
        publisher: { "@type": "Organization", name: BRAND, url: SITE_URL },
        mainEntityOfPage: `${SITE_URL}${urlOf(p)}`,
      }],
      body:
        `<div class="wrap docs">${side}<article class="docs-body"><nav class="crumbs" aria-label="Breadcrumb"><a href="/docs/">Docs</a><span>/</span>${
          esc(p.section)
        }</nav><h1>${esc(p.title)}</h1>${body}${pager}</article>${toc}</div>`,
    });
    files.push([`docs/${p.path ? `${p.path}/` : ""}index.html`, html]);
  }
  files.push(["docs/search.json", JSON.stringify(index) + "\n"]);
  return { files };
}

/** Every docs URL, for the sitemap. */
export const docsUrls = (sites: number) => pages(sites).map(urlOf);

/** The guides as [title, url, description], for llms.txt. */
export const guideLinks = () => guides().map((g) => [g.title, `/docs/${g.path}/`, g.desc] as const);
