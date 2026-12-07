#!/usr/bin/env python3
"""Render legal/terms.md and legal/privacy.md into extension/terms.html and extension/privacy.html (local copies the
extension can show offline).

The website renders the same Markdown in site/build.ts. legal/*.md are the only sources; run this after editing them:

    python3 tools/build_legal.py          # write extension/terms.html and extension/privacy.html
    python3 tools/build_legal.py --check  # exit 1 if either is out of date
"""
import html
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAGES = [("terms.md", "terms.html"), ("privacy.md", "privacy.html")]


def inline(s: str) -> str:
    s = html.escape(s, quote=False)
    s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    s = re.sub(r"\[([^\]]+)\]\((https://[^)\s]+)\)", r'<a href="\2" target="_blank" rel="noopener">\1</a>', s)
    return s


def render(md: str) -> str:
    out, para, items, rows = [], [], [], []

    def flush():
        if rows:
            head, *body = rows
            out.append("<table><thead><tr>" + "".join(f"<th>{inline(c)}</th>" for c in head) + "</tr></thead><tbody>"
                       + "".join("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>" for r in body)
                       + "</tbody></table>")
            rows.clear()
        if para:
            out.append(f"<p>{inline(' '.join(para))}</p>")
            para.clear()
        if items:
            out.append("<ul>" + "".join(f"<li>{inline(i)}</li>" for i in items) + "</ul>")
            items.clear()

    for line in md.splitlines():
        if line.startswith("|"):
            if para or items:
                flush()
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if not all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
                rows.append(cells)
            continue
        if rows:
            flush()
        if line.startswith("# "):
            flush()
            out.append(f"<h1>{inline(line[2:])}</h1>")
        elif line.startswith("## "):
            flush()
            out.append(f"<h2>{inline(line[3:])}</h2>")
        elif line.startswith("- "):
            if para:
                flush()
            items.append(line[2:])
        elif line.startswith("  ") and items:
            items[-1] += " " + line.strip()
        elif not line.strip():
            flush()
        else:
            if items:
                flush()
            para.append(line.strip())
    flush()
    return "\n".join(out)


def page(md: str, src: str) -> str:
    body = render(md)
    title = html.escape(md.splitlines()[0].lstrip("# ").strip(), quote=False)
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<!-- GENERATED from legal/{src} by tools/build_legal.py. Do not edit by hand. -->
<link rel="stylesheet" href="welcome.css">
<style>
  .legal {{ max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }}
  .legal h1 {{ font: 800 30px/1.15 var(--ks-font); letter-spacing: -0.02em; color: var(--ks-ink); margin: 0 0 8px; }}
  .legal h2 {{ font: 700 19px/1.3 var(--ks-font); color: var(--ks-ink); margin: 28px 0 8px; }}
  .legal p, .legal li {{ font: 400 15px/24px var(--ks-font); color: var(--ks-text); }}
  .legal ul {{ padding-left: 20px; }}
  .legal code {{ font: 400 13px var(--ks-mono); }}
  .legal table {{ border-collapse: collapse; margin: 12px 0; font: 400 14px/20px var(--ks-font); color: var(--ks-text); }}
  .legal th, .legal td {{ border: 1px solid var(--ks-line, #ddd); padding: 6px 8px; text-align: left; vertical-align: top; }}
</style>
</head>
<body>
<main class="legal">
{body}
</main>
</body>
</html>
"""


def main(argv):
    bad = 0
    for src, dst in PAGES:
        out = ROOT / "extension" / dst
        want = page((ROOT / "legal" / src).read_text(), src)
        if "--check" in argv:
            ok = out.exists() and out.read_text() == want
            print(f"extension/{dst} is up to date" if ok else f"extension/{dst} is out of date: run tools/build_legal.py")
            bad += 0 if ok else 1
        else:
            out.write_text(want)
            print(f"wrote {out.relative_to(ROOT)}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
