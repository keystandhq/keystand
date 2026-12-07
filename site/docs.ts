// The /docs/ section, generated at build time from the source of truth so it can't drift:
//   src/cli/main.ts      the Deno CLI's usage block (HELP) and its command dispatch
//   docs/cli.md          the command reference (shared by both builds; `keystand-py` lines are the legacy build)
//   docs/stores.md, docs/agent-sign-in.md, docs/multi-machine.md, docs/recipes.md   concept pages
//   skills/keystand/SKILL.md                                                         the agent page
// What is hand-written here: one-line summaries per command, the grouping into pages and short page intros.
// tests/deno/site_test.ts fails when a command in the usage block (or the dispatch) has no entry in COMMANDS.

import { BRAND, CLI, esc, GITHUB_URL, layout, ROOT, SITE_URL, slug } from "./lib.ts";

const read = (rel: string) => Deno.readTextFileSync(`${ROOT}${rel}`);

// ---------------------------------------------------------------- a small Markdown renderer

/** Where a relative link in a repo doc points on the site. Anything else in the repo links to GitHub. */
const DOC_LINKS: Record<string, string> = {
  "cli.md": "/docs/commands/",
  "cli.md#sign-in-settings": "/docs/concepts/settings/#sign-in-settings",
  "cli.md#several-chrome-profiles": "/docs/concepts/profiles/#several-chrome",
  "stores.md": "/docs/concepts/stores/",
  "agent-sign-in.md": "/docs/concepts/settings/",
  "agent-sign-in.md#settings": "/docs/concepts/settings/#settings",
  "multi-machine.md": "/docs/concepts/multi-machine/",
  "recipes.md": "/docs/concepts/recipes/",
};

function linkTarget(href: string, base: string): string {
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
  const lines = src.replace(/\r/g, "").split("\n");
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
  const isBlockStart = (l: string) => /^(#{1,6}\s|```|\|)/.test(l) || isList(l);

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
  return ["## " + heading, ...lines.slice(at + 1, end).map((l) => {
    const m = l.match(/^(#+)(\s.*)$/);
    return m ? "#".repeat(Math.max(3, m[1].length - level + 2)) + m[2] : l;
  })].join("\n");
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

/** Every command name a usage line mentions: the first word of each " | " alternative that isn't a flag. */
function namesIn(line: string): string[] {
  const names: string[] = [];
  let depth = 0, seg = "";
  const segs: string[] = [];
  const u = usagePart(line);
  for (const [i, ch] of [...u].entries()) {
    if (ch === "[" || ch === "(") depth++;
    if (ch === "]" || ch === ")") depth--;
    // only " | " separates commands; "on|off" and "--label L|--id ID" are one argument
    if (ch === "|" && depth === 0 && u[i - 1] === " " && u[i + 1] === " ") {
      segs.push(seg);
      seg = "";
    } else seg += ch;
  }
  segs.push(seg);
  for (const s of segs) {
    const w = s.trim().split(/\s+/)[0];
    if (w && /^[a-z][a-z-]*$/.test(w)) names.push(w);
  }
  return names;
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

/** Lines of docs/cli.md's command block for one command (the shared reference), with their comment lines. */
function cliMdLines(name: string): string[] {
  const block = read("docs/cli.md").match(/## Commands\s+```\n([\s\S]*?)```/)?.[1] ?? "";
  const out: string[] = [];
  let take = false;
  for (const l of block.split("\n")) {
    const m = l.match(/^keystand ([a-z|-]+)/);
    if (m) take = m[1].split("|").includes(name);
    else if (!/^\s+#/.test(l)) take = false;
    if (take) out.push(l);
  }
  return out;
}

/** Python-only commands, from docs/cli.md (the `keystand-py` lines): the one place legacy is listed. */
function legacyLines(): string[] {
  const block = read("docs/cli.md").match(/## Commands\s+```\n([\s\S]*?)```/)?.[1] ?? "";
  return block.split("\n").filter((l) => /^keystand-py /.test(l));
}

/** Usage strings thrown by the command handlers (for commands the HELP block doesn't list). */
function usageErrors(name: string): string[] {
  const out: string[] = [];
  for (const f of ["src/cli/phase4.ts", "src/cli/lifecycle.ts", "src/cli/pick.ts"]) {
    for (const m of read(f).matchAll(/UsageError\(\s*"([^"]+)"/g)) {
      if (m[1].split(/\s/)[0] === name) out.push(`keystand ${m[1]}`);
    }
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- what each command is for (hand-written)

type Cmd = { group: string; summary: string };

export const COMMANDS: Record<string, Cmd> = {
  // get
  get:
    { group: "get", summary: "Get a key for a site: reuse a working one, adopt one Keystand already put in a vault, or make a new one in your logged-in browser. The key goes to your stores; the command prints only the env var name, a hint and where it went." },
  import: { group: "get", summary: "Bring a key you already have under Keystand: stored like a new key and recorded in the ledger." },
  sync: { group: "get", summary: "Retry deliveries and deletions that failed (the key's pending list). Run it inside the project for .env." },
  // list / check
  list: { group: "list", summary: "Every key Keystand knows: id, label, site, account, where it lives, expiry, perms. Keys known only from vault facts are marked. Never the value." },
  check: { group: "list", summary: "Is each key still valid? Calls the site's free check endpoint. A key is marked invalid only after two unauthorised answers 10+ minutes apart." },
  where: { group: "list", summary: "Everywhere a key is: store items, deploy secrets, local files (path, line and variable only). With --repo: every key name a repo needs, the store it's in and the ledger key it matches." },
  label: { group: "list", summary: "Rename a key in the ledger and in its vault facts. The site's own name for the key doesn't change." },
  perms: { group: "list", summary: "Show or record what a key may do and what it is limited to. Recorded from you, the recipe or an import; never verified with the site." },
  info: { group: "list", summary: "What a key from a site can do, from the site's brief: kinds of key, permissions, expiry, how it is revoked. Without a site, inside a session: the session's tab." },
  // rotate / revoke
  rotate: { group: "rotate", summary: "Make a new key, put it everywhere the old one was, and retire the old one after a grace period. --dry-run shows the plan; --finish revokes retired keys nothing uses any more." },
  revoke: { group: "rotate", summary: "Revoke a key on the website itself, then delete every stored copy, the recovery store last. Only keys Keystand made, only after it matched the exact row. Never retried." },
  // init / up
  init: { group: "init", summary: "Scan a repo or app folder: which keys it needs, how it stores and reads them, and which store to use and why. Writes .keystand.json after you confirm (or --yes); --apply-wiring runs the dev scripts under your vault's runner." },
  up: { group: "init", summary: "Get every key .keystand.json lists: reuse first, check that every store is ready, then make only what's missing." },
  copy: { group: "init", summary: "Copy keys from one store to another (a .env to Doppler, Doppler to 1Password) without printing them. Shows the plan first; --migrate removes the old copy only after the new one checks out." },
  stores: { group: "init", summary: "Every store: installed, ready, mode, and one next step per line." },
  // settings
  settings: { group: "settings", summary: "Show the sign-in and sign-up settings and where each value came from. settings set turns one on or off; only you, at a terminal, typing yes, can turn one on." },
  // profiles
  profiles: { group: "profiles", summary: "The Chrome profiles Keystand is loaded in and which site each is signed in to, and as whom. scan re-checks logins (creates nothing); set and unset pin a default." },
  // learn / heal
  learn: { group: "learn", summary: "Teach Keystand a site by recording: start, mark the create click, finish to build, lint and save the recipe to your own recipes, then test it." },
  heal: { group: "learn", summary: "Replay a recipe up to the create click and fix a step whose selectors stopped matching. Never goes past a create click." },
  session: { group: "learn", summary: "Start or end a drive session: a work tab of its own, bound to one site." },
  open: { group: "learn", summary: "Open a URL in the session's tab (only on the site's own domains; sign-in pages excepted)." },
  snapshot: { group: "learn", summary: "The page as numbered refs, for click and fill." },
  look: { group: "learn", summary: "What the page shows, with key-like strings masked." },
  click: { group: "learn", summary: "Click the element with that ref. A delete- or revoke-like label must match exactly one element." },
  fill: { group: "learn", summary: "Type a value into the field with that ref." },
  rows: { group: "learn", summary: "The key rows the engine finds on the page, masked, and the internal IDs it saw." },
  screenshot: { group: "learn", summary: "Not for agents (use snapshot). A human can run keystand debug screenshot." },
  debug: { group: "learn", summary: "debug screenshot <file.png>: a screenshot of the session tab, for a human at a terminal only." },
  readkey: { group: "learn", summary: "After a create click marked with click --mint (you approve it in the popup): the new key goes to your stores. Only a key that appeared after that click counts; the agent never sees it." },
  rowclick: { group: "learn", summary: "Click a button inside exactly one key row, by the site's own key ID. A delete- or revoke-like label asks you in the popup first." },
  openlink: { group: "learn", summary: "Open a link's own URL in the session's tab, only when it points to the site's own domains." },
  tabs: { group: "learn", summary: "The open tabs on the session's site (host, short path, title). Tabs on other sites are never listed." },
  closetabs: { group: "learn", summary: "Close tabs on the session's site (the work tab stays)." },
  tidytabs: { group: "learn", summary: "Close duplicate tabs on the session's site, one per host (the work tab stays)." },
  signin: { group: "learn", summary: "Sign in on the session's tab with the same routine get uses (SSO with this profile's own account, an emailed code, a password Chrome filled), only as your sign-in settings allow. It never types a password; CAPTCHAs, phone codes, passkeys and payment stay yours." },
  clear: { group: "learn", summary: "Forget the page's run state (baseline keys, the pre-create snapshot)." },
  save: { group: "learn", summary: "Write your own recipe from the learn session (the same as learn finish)." },
  recipes: { group: "learn", summary: "The sites this Keystand has a recipe for, one per line (recipe list shows where each comes from)." },
  sites: { group: "learn", summary: "sites test <site> or --all: the same canary as recipe test. Alone: the site names, like recipes." },
  reload: { group: "doctor", summary: "Reload the paired extension after a code change (pages already open keep the old scripts until they navigate)." },
  cloudflare: { group: "get", summary: "cloudflare setup: give Keystand its Cloudflare token creator, one per Cloudflare login (--account picks it). Made in your browser or pasted at a hidden prompt; kept only in the Keychain." },
  gmail: { group: "learn", summary: "Not in this build (the Python build's Gmail API commands): use gmail-code." },
  "gmail-code": { group: "learn", summary: "Read the newest emailed verification code from the profile's own Gmail search page. Read-only; types nothing." },
  recipe: { group: "learn", summary: "Lint, list, show, test, convert or import recipes. recipe test replays a recipe up to, and never including, the create click." },
  brief: { group: "learn", summary: "Lint the site briefs (the docs facts per site) or show one." },
  feed: { group: "learn", summary: "feed pull: fetch and verify the signed recipe feed now (it is also pulled hourly)." },
  webmcp: { group: "learn", summary: "Use a site's own WebMCP create-key tool when it offers one (behind KEYSTAND_WEBMCP=1, with your approval)." },
  // facts / adopt
  adopt: { group: "facts", summary: "Rebuild ledger rows from the key facts a vault holds (a new laptop). They carry no row identity, so the first rotate or revoke of each key asks for one confirmation." },
  facts: { group: "facts", summary: "Export or import every key's facts and history (no values, hints, hashes or paths), to move between machines without a shared vault." },
  // match / resolve / forget
  match: { group: "match", summary: "Find a key's row on the site's keys page (masked display, site key ID or row text). --pick lets a human at a terminal choose the row." },
  resolve: { group: "match", summary: "A human looks at conflicting evidence about a key's row and picks its owner. Human only." },
  forget: { group: "match", summary: "Drop a key from the ledger only; the site is untouched. --revoked-by-hand when you revoked it yourself." },
  discover: { group: "match", summary: "Read a site's keys page: every row becomes a tracked entry without a value, so Keystand knows the keys you made yourself." },
  identify: { group: "match", summary: "Which site and key type a local value is, and which ledger key or site row it fits. Values are read in memory only." },
  link: { group: "match", summary: "Link a local copy (an env file line or a store item) to a tracked key when it fits that row exactly." },
  track: { group: "match", summary: "Findings over tracked keys: expiring, unused, no local copy, stale checks." },
  replace: { group: "match", summary: "Write a new value you supply to every confirmed place of an old key: rotation without making a key." },
  ledger: { group: "match", summary: "The ledger's status, and the sync between the SQLite ledger and ledger.json (shared with the Python build)." },
  // mcp / skill-md
  mcp: { group: "mcp", summary: "The MCP server on stdio, so agents call Keystand as tools: claude mcp add keystand -- keystand mcp." },
  "skill-md": { group: "mcp", summary: "Print the agent skill (skills/keystand/SKILL.md) for Claude Code and other agents." },
  // doctor and setup
  doctor: { group: "doctor", summary: "Check the helper, the extension, the config, the Keychain, the stores, the ledger and pending work, with one next step for each problem." },
  serve: { group: "doctor", summary: "Run the helper on 127.0.0.1:8798 and keep it running; the extension polls it for jobs." },
  pair: { group: "doctor", summary: "Pair the Chrome extension with this helper: the popup shows a code, you confirm it here. list and revoke manage pairings." },
  licenses: { group: "doctor", summary: "The third-party notices baked into the binary." },
  permissions: { group: "doctor", summary: "The Deno permissions baked into this binary, and why each one is needed." },
};

interface Group {
  id: string;
  title: string;
  intro: string;
}

const GROUPS: Group[] = [
  { id: "get", title: "get", intro: "The command your agent runs when a key is missing. It reuses before it makes anything new, and it never prints the key." },
  { id: "list", title: "list, check, where", intro: "See what Keystand knows about your keys, whether they still work and where every copy lives. None of these ever shows a value." },
  { id: "rotate", title: "rotate, revoke", intro: "Replace a key everywhere it lives, or kill it on the site and clean up every copy. Ask the human before either." },
  { id: "init", title: "init, up, copy, stores", intro: "Set up a whole repo at once: find the keys it needs, choose where they go, move the ones you have, then get the rest." },
  { id: "settings", title: "settings", intro: "What Keystand may do on a sign-in or sign-up page. Loosening a setting is a human's decision at a terminal; tightening works anywhere." },
  { id: "profiles", title: "profiles", intro: "Which Chrome profile, and which account on the site, a key is made in. Keystand never guesses between two." },
  { id: "learn", title: "learn, heal, recipes", intro: "Teach Keystand a new site, fix one whose page changed, and the drive commands both use. Everything runs in a session's own tab, and nothing goes past the create click without approval." },
  { id: "facts", title: "facts, adopt", intro: "Move what Keystand knows about your keys to another machine. Values move through your vault, never through Keystand." },
  { id: "match", title: "match, resolve, forget", intro: "Tie ledger keys to the rows on a site's keys page, and track keys you made yourself." },
  { id: "mcp", title: "mcp, skill-md", intro: "Give an agent Keystand as MCP tools or as a skill." },
  { id: "doctor", title: "doctor, serve, pair", intro: "Run the helper, pair the extension and check that everything is ready." },
];

// ---------------------------------------------------------------- pages

interface DocPage {
  path: string; // "" for /docs/, "concepts/stores" etc.
  nav: string; // sidebar label
  section: "Start" | "Concepts" | "Commands" | "More";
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
  heads.map((h) => md(section(file, h), { base: file.replace(/\/[^/]+$/, ""), ids: set }).html).join("\n");

function commandEntry(name: string, help: string[]): string {
  const c = COMMANDS[name];
  const helpHits = help.filter((l) => namesIn(l).includes(name)).map((l) => l.trim());
  const ref = cliMdLines(name);
  const fallback = helpHits.length || ref.length ? [] : usageErrors(name);
  const fmt = (l: string) => {
    const [cmd, ...rest] = l.split(/(?=\s{2,}#|\s{2,}[a-z(])/);
    const tail = rest.join("");
    return `${esc(cmd)}${tail ? `<span class="t-dim">${esc(tail)}</span>` : ""}`;
  };
  const blocks: string[] = [];
  if (helpHits.length || fallback.length) blocks.push(pre([...helpHits, ...fallback].map(fmt).join("\n")));
  if (ref.length) {
    blocks.push(
      `<p class="label">Reference</p>${pre(ref.map((l) => /^\s+#/.test(l) ? `<span class="t-dim">${esc(l)}</span>` : fmt(l)).join("\n"))}`,
    );
  }
  return `<section class="cmd-entry"><h2 id="cmd-${name}"><code>${CLI} ${esc(name)}</code></h2><p>${esc(c.summary)}</p>${
    blocks.join("")
  }</section>`;
}

function pages(sites: number): DocPage[] {
  const help = usageLines();
  const all = [...new Set([...usageCommands(help), ...dispatchedCommands()])];
  const groupPage = (g: Group): DocPage => ({
    path: `commands/${g.id}`,
    nav: g.title,
    section: "Commands",
    title: g.title.split(", ").map((t) => `${CLI} ${t}`).join(", "),
    desc: `${g.intro} Usage and flags for ${g.title.split(", ").map((t) => `${CLI} ${t}`).join(", ")}.`,
    body: () =>
      Object.entries(COMMANDS).filter(([, c]) => c.group === g.id).map(([n]) => commandEntry(n, help)).join("\n") +
      from("src/cli/main.ts", "docs/cli.md"),
  });
  const commandIndex = (): string => {
    const rows = GROUPS.map((g) => {
      const names = Object.entries(COMMANDS).filter(([, c]) => c.group === g.id).map(([n]) => n);
      return `<h2 id="${g.id}"><a href="/docs/commands/${g.id}/">${esc(g.title)}</a></h2><div class="table-wrap"><table><tbody>${
        names.map((n) =>
          `<tr><td><a href="/docs/commands/${g.id}/#cmd-${n}"><code>${CLI} ${esc(n)}</code></a></td><td>${
            esc(COMMANDS[n].summary.split(/(?<=\.)\s/)[0])
          }</td></tr>`
        ).join("")
      }</tbody></table></div>`;
    });
    return `<p>Every command of the <code>${CLI}</code> CLI, by task. <code>${CLI} --help</code> prints the same usage. The Python build's own commands are on <a href="/docs/legacy/">Python build (legacy)</a>.</p>${
      rows.join("\n")
    }<h2 id="usage">The usage text</h2><p>Exactly what <code>${CLI} --help</code> prints (the version line left out).</p>${
      pre(esc(help.map((l) => l.trim()).join("\n")))
    }${from("src/cli/main.ts")}`;
  };
  void all;

  return [
    {
      path: "",
      nav: "Quickstart",
      section: "Start",
      title: "Quickstart",
      desc:
        `Install ${BRAND}, pair the Chrome extension and get your first API key into your vault in a few minutes. ${BRAND} fetches keys from your logged-in browser; your agent never sees them.`,
      body: () => `
<p class="lede">${BRAND} is a small helper on your machine plus a Chrome extension. Your agent asks for a key; ${BRAND} fetches it in the browser where you are already logged in and hands it to your vault or <code>.env</code>. The agent never sees the value.</p>
<div class="callout callout-warn">Early preview. macOS and Linux, Chrome 137 or newer. The Deno build (<code>${CLI}</code>) is documented here; the older Python build is on <a href="/docs/legacy/">its own page</a>.</div>
<h2 id="install">Install</h2>
<ol>
<li>Get the code and build the two binaries (<code>dist/${CLI}</code>, the CLI, and <code>dist/${CLI}-helper</code>, the helper). Needs <a href="https://deno.com">Deno</a>.${
        pre(`git clone ${GITHUB_URL}\ncd keystand\ndeno task compile`)
      }Put <code>dist/</code> on your <code>PATH</code>.</li>
<li>Start the helper and leave it running. It listens on 127.0.0.1 only.${pre(`${CLI} serve`)}</li>
<li>Load the extension in your main Chrome profile, the one where you're logged in to things: open <code>chrome://extensions</code>, turn on Developer mode, click <strong>Load unpacked</strong> and pick the <code>extension/</code> folder.</li>
<li>Pair them. The extension's popup shows a code; confirm it here.${pre(`${CLI} pair 123456`)}</li>
<li>Check everything.${pre(`${CLI} doctor`)}</li>
</ol>
<p class="note">By installing, you agree to the <a href="/terms/">Terms</a>. Provided as is, without warranty.</p>
<h2 id="setup">Choose where keys go</h2>
<p>By default a key goes to the project's <code>.env</code> (0600, gitignored) plus a recovery copy in the macOS Keychain or the Linux keyring. To use a vault, see which stores are ready, then name one per call or set a default in <code>~/.keystand/config.json</code>.</p>
${pre(`${CLI} stores\n${CLI} get groq --to op:vault=Dev`)}
<p>Every store and its options: <a href="/docs/concepts/stores/">Stores and vaults</a>.</p>
<h2 id="first-key">Your first key</h2>
<p>Log in to the site in Chrome (say, <a href="/keys/groq/">Groq</a>). Then, from your project folder:</p>
${
        pre(
          `<span class="t-dim">$</span> ${CLI} get groq --to op:vault=Dev\n<span class="t-dim">  opening console.groq.com in your browser…</span>\n<span class="t-ok">ok</span>  GROQ_API_KEY saved to 1Password (vault Dev)`,
        )
      }
<p>Run it again and ${BRAND} reuses the same key instead of making a new one. Each <a href="/keys/">API key page</a> has the exact command for its site. Comparing sites: <a href="/free-ai-api-keys/">free tiers</a> for all ${sites}.</p>
<h2 id="next">Next</h2>
<ul>
<li>Tell your agent about ${BRAND}: <a href="/docs/agents/">For agents</a> (skill, MCP, exit codes).</li>
<li>A whole repo at once: <a href="/docs/commands/init/"><code>${CLI} init</code> and <code>${CLI} up</code></a>.</li>
<li>Rotate and revoke: <a href="/docs/commands/rotate/"><code>${CLI} rotate</code>, <code>${CLI} revoke</code></a>.</li>
</ul>`,
    },
    {
      path: "concepts/recipes",
      nav: "Recipes",
      section: "Concepts",
      title: "Recipes",
      desc:
        `How ${BRAND} knows each site's flow: recipes are declarative data, signed, acting only on their own site's domains. Resolution order, the signed feed, contributions and teaching a new site.`,
      body: () =>
        `<p class="lede">Each site's flow (where the keys page is, which button makes a key, where the key appears) is saved once as a recipe: plain data, no secrets, no code. Official recipes are signed and checked before they run, and a recipe can act only on its own site's domains.</p>` +
        mdSections("docs/recipes.md", ["Resolution order (helper and extension)", "The feed", "Contributions (no backend)", "Teaching a new site"]) +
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
        mdSections("docs/stores.md", ["Labels and choosing a key (kgstores/labels.py)", "Permissions and scope (kgstores/perms.py)"]) +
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
        `<p class="lede">${BRAND} can run in more than one Chrome profile. The helper sends each job to the profile signed in to the site, as the account you want, and asks you when it can't tell.</p>` +
        mdSections("docs/cli.md", ["Several Chrome profiles", "Which account is logged in"]) + from("docs/cli.md"),
    },
    {
      path: "concepts/settings",
      nav: "Sign-in settings",
      section: "Concepts",
      title: "Sign-in settings and policy",
      desc:
        `What ${BRAND} may do on a sign-in or sign-up page: SSO, emailed codes, magic links, terms. Defaults, the stop lines that stay with the human, and how settings change.`,
      body: () =>
        `<p class="lede">Signing in (and, if you allow it, signing up) can be the agent's job when a key you asked for needs it. ${BRAND} only uses routes that need no password, and CAPTCHAs, payments and phone checks always stay with you.</p>` +
        (() => {
          const set = ids();
          return mdSections("docs/agent-sign-in.md", ["Decision", "Settings", "Allowed during sign-up", "Stop lines (the human's, always)"], set) +
            mdSections("docs/cli.md", ["Sign-in settings"], set);
        })() + from("docs/agent-sign-in.md", "docs/cli.md"),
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
        mdSections("docs/multi-machine.md", ["The flow", "Two computers with Chrome", "Machines without a browser", "Store by store", "Behaviour", "Rules"]) +
        from("docs/multi-machine.md"),
    },
    {
      path: "commands",
      nav: "All commands",
      section: "Commands",
      title: "Commands",
      desc: `Every ${CLI} command by task: get, list and check, rotate and revoke, init and up, settings, profiles, learn and heal, facts, match, mcp, doctor.`,
      body: commandIndex,
    },
    ...GROUPS.map(groupPage),
    {
      path: "security",
      nav: "Security",
      section: "More",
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
<li>Revoke happens only for keys ${BRAND} made, only after it has matched the exact row on the site, and is never retried.</li>
</ul>` + mdSections("docs/stores.md", ["Security rules (enforced; see tests)"]) + from("docs/stores.md"),
    },
    {
      path: "agents",
      nav: "For agents",
      section: "More",
      title: "For AI agents",
      desc:
        `How an AI agent uses ${BRAND}: never ask for a key in chat, run ${CLI} get <site>, read the exit code. The skill, the MCP server, llms.txt and the JSON catalog.`,
      body: () =>
        `<p class="lede">Agents should never ask a person to paste an API key into chat. When a key is missing, run <code>${CLI} get &lt;site&gt; --json</code> and follow the exit code.</p>
${pre(`${CLI} get &lt;site&gt; --json`)}
<h2 id="install-skill">Skill and MCP</h2>
<p>The skill ships with the CLI: <code>${CLI} skill-md</code> prints it. For MCP clients: <code>claude mcp add keystand -- ${CLI} mcp</code>. Both are described on <a href="/docs/commands/mcp/">mcp, skill-md</a>.</p>
<h2 id="machine-readable">Machine-readable</h2>
<ul>
<li><a href="/llms.txt">/llms.txt</a>: every API key page as Markdown, the command vocabulary and the exit codes.</li>
<li><a href="/keys/index.json">/keys/index.json</a>: every site's keys page, env var, key prefixes, free tier and verification date.</li>
<li>A Markdown twin of every API key page (<a href="/keys/deepseek.md">example</a>), and of the <a href="/free-ai-api-keys.md">free-tier comparison</a>.</li>
</ul>` +
        (() => {
          const set = ids();
          set.add("install-skill");
          set.add("machine-readable");
          return mdSections("skills/keystand/SKILL.md", ["Rules", "Results (`--json`, schema `keystand.result/1`)", "Choosing a key (several keys for one site)"], set);
        })() + from("skills/keystand/SKILL.md"),
    },
    {
      path: "legacy",
      nav: "Python build (legacy)",
      section: "More",
      title: "Python build (legacy)",
      desc:
        `${BRAND}'s Python build, keystand-py: the fallback until the Deno build is proven live. Its own commands, listed in one place.`,
      body: () =>
        `<p class="lede"><code>keystand-py</code> is the original Python build (also reachable as <code>keyrack</code>). It shares <code>~/.keystand</code>, the ledger and the recipes with <code>${CLI}</code> and stays the fallback until the Deno build is proven in a real browser. Everything else on these pages works in both; these commands exist only in the Python build.</p>
${pre(legacyLines().map((l) => {
          const [c, ...r] = l.split(/(?=\s{2,}#)/);
          return `${esc(c)}${r.length ? `<span class="t-dim">${esc(r.join(""))}</span>` : ""}`;
        }).join("\n"))}
<p>The Python helper listens on 127.0.0.1:8799 (<code>./keystand-py serve</code>); the Deno helper on 8798.</p>` + from("docs/cli.md"),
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
  const sections = ["Start", "Concepts", "Commands", "More"] as const;

  for (const [n, p] of list.entries()) {
    const body = p.body();
    const h2s = [...body.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g)].map((m) => ({
      id: m[1],
      text: m[2].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
    }));
    // search: one entry per page, one per h2 (with that section's text)
    const text = (h: string) =>
      h.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ").trim();
    index.push({ title: p.title, page: p.section, url: urlOf(p), text: text(body).slice(0, 400) });
    const chunks = body.split(/(?=<h2 id=")/);
    for (const c of chunks) {
      const m = c.match(/^<h2 id="([^"]+)">([\s\S]*?)<\/h2>/);
      if (m) index.push({ title: text(m[2]), page: p.title, url: `${urlOf(p)}#${m[1]}`, text: text(c).slice(0, 600) });
    }
    const side = `<aside class="docs-side" aria-label="Docs"><details open><summary>Docs menu</summary>
<form class="search docs-search" data-docs-search role="search" hidden onsubmit="return false"><label class="search-row">${SEARCH_ICON}<input type="search" data-search-input placeholder="Search docs" aria-label="Search the docs" autocomplete="off"></label><ul class="docs-results" data-docs-results hidden></ul></form>
<nav class="docs-nav">${
      sections.map((s) =>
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
      title: p.path ? `${p.title} · ${BRAND} docs` : `${BRAND} docs: quickstart, concepts and commands`,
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
      body: `<div class="wrap docs">${side}<article class="docs-body"><nav class="crumbs" aria-label="Breadcrumb"><a href="/docs/">Docs</a><span>/</span>${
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
