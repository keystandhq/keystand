// Render legal/terms.md and legal/privacy.md into extension/terms.html and extension/privacy.html (local copies the
// extension can show offline).
//
// The website renders the same Markdown in site/build.ts. legal/*.md are the only sources; run this after editing them:
//
//     deno task legal          # write extension/terms.html and extension/privacy.html
//     deno task legal --check  # exit 1 if either is out of date
import { splitlines } from "./pii_check.ts";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const PAGES: [string, string][] = [["terms.md", "terms.html"], ["privacy.md", "privacy.html"]];

// Python's str.strip() whitespace
const WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const strip = (s: string) => s.replace(new RegExp(`^[${WS}]+`), "").replace(new RegExp(`[${WS}]+$`), "");
const stripChars = (s: string, chars: string, left = true, right = true) => {
  let a = 0, b = s.length;
  if (left) { while (a < b && chars.includes(s[a])) a++; }
  if (right) { while (b > a && chars.includes(s[b - 1])) b--; }
  return s.slice(a, b);
};

/** html.escape(s, quote=False) */
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function inline(s: string): string {
  s = escape(s);
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return s;
}

export function render(md: string): string {
  const out: string[] = [], para: string[] = [], items: string[] = [], rows: string[][] = [];
  const flush = () => {
    if (rows.length) {
      const [head, ...body] = rows;
      out.push(
        "<table><thead><tr>" + head.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>" +
          body.map((r) => "<tr>" + r.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>").join("") +
          "</tbody></table>",
      );
      rows.length = 0;
    }
    if (para.length) {
      out.push(`<p>${inline(para.join(" "))}</p>`);
      para.length = 0;
    }
    if (items.length) {
      out.push("<ul>" + items.map((i) => `<li>${inline(i)}</li>`).join("") + "</ul>");
      items.length = 0;
    }
  };
  for (const line of splitlines(md)) {
    if (line.startsWith("|")) {
      if (para.length || items.length) flush();
      const cells = stripChars(strip(line), "|").split("|").map(strip);
      if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) rows.push(cells);
      continue;
    }
    if (rows.length) flush();
    if (line.startsWith("# ")) {
      flush();
      out.push(`<h1>${inline(line.slice(2))}</h1>`);
    } else if (line.startsWith("## ")) {
      flush();
      out.push(`<h2>${inline(line.slice(3))}</h2>`);
    } else if (line.startsWith("- ")) {
      if (para.length) flush();
      items.push(line.slice(2));
    } else if (line.startsWith("  ") && items.length) {
      items[items.length - 1] += " " + strip(line);
    } else if (!strip(line)) {
      flush();
    } else {
      if (items.length) flush();
      para.push(strip(line));
    }
  }
  flush();
  return out.join("\n");
}

export function page(md: string, src: string): string {
  const body = render(md);
  const title = escape(strip(stripChars(splitlines(md)[0], "# ", true, false)));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<!-- GENERATED from legal/${src} by tools/build_legal.ts. Do not edit by hand. -->
<link rel="stylesheet" href="welcome.css">
<style>
  .legal { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
  .legal h1 { font: 800 30px/1.15 var(--ks-font); letter-spacing: -0.02em; color: var(--ks-ink); margin: 0 0 8px; }
  .legal h2 { font: 700 19px/1.3 var(--ks-font); color: var(--ks-ink); margin: 28px 0 8px; }
  .legal p, .legal li { font: 400 15px/24px var(--ks-font); color: var(--ks-text); }
  .legal ul { padding-left: 20px; }
  .legal code { font: 400 13px var(--ks-mono); }
  .legal table { border-collapse: collapse; margin: 12px 0; font: 400 14px/20px var(--ks-font); color: var(--ks-text); }
  .legal th, .legal td { border: 1px solid var(--ks-line, #ddd); padding: 6px 8px; text-align: left; vertical-align: top; }
</style>
</head>
<body>
<main class="legal">
${body}
</main>
</body>
</html>
`;
}

/** Python read_text(): universal newlines (\r\n and \r become \n). */
const readText = async (p: string) => (await Deno.readTextFile(p)).replace(/\r\n?/g, "\n");

export async function main(argv: string[], root = ROOT): Promise<number> {
  let bad = 0;
  for (const [src, dst] of PAGES) {
    const out = `${root}/extension/${dst}`;
    const want = page(await readText(`${root}/legal/${src}`), src);
    if (argv.includes("--check")) {
      let ok = false;
      try {
        ok = (await readText(out)) === want;
      } catch { /* missing */ }
      console.log(ok ? `extension/${dst} is up to date` : `extension/${dst} is out of date: run deno task legal`);
      if (!ok) bad++;
    } else {
      await Deno.writeTextFile(out, want);
      console.log(`wrote extension/${dst}`);
    }
  }
  return bad ? 1 : 0;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
