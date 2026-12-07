#!/usr/bin/env python3
"""Render legal/terms.md into extension/terms.html (a local copy the extension can show offline).

The website renders the same Markdown in site/build.ts. legal/terms.md is the only source; run this after editing it:

    python3 tools/build_legal.py          # write extension/terms.html
    python3 tools/build_legal.py --check  # exit 1 if extension/terms.html is out of date
"""
import html
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "legal" / "terms.md"
OUT = ROOT / "extension" / "terms.html"


def inline(s: str) -> str:
    s = html.escape(s, quote=False)
    s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    return s


def render(md: str) -> str:
    out, para, items = [], [], []

    def flush():
        if para:
            out.append(f"<p>{inline(' '.join(para))}</p>")
            para.clear()
        if items:
            out.append("<ul>" + "".join(f"<li>{inline(i)}</li>" for i in items) + "</ul>")
            items.clear()

    for line in md.splitlines():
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


def page(md: str) -> str:
    body = render(md)
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Keystand Terms of Use</title>
<!-- GENERATED from legal/terms.md by tools/build_legal.py. Do not edit by hand. -->
<link rel="stylesheet" href="welcome.css">
<style>
  .legal {{ max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }}
  .legal h1 {{ font: 800 30px/1.15 var(--ks-font); letter-spacing: -0.02em; color: var(--ks-ink); margin: 0 0 8px; }}
  .legal h2 {{ font: 700 19px/1.3 var(--ks-font); color: var(--ks-ink); margin: 28px 0 8px; }}
  .legal p, .legal li {{ font: 400 15px/24px var(--ks-font); color: var(--ks-text); }}
  .legal ul {{ padding-left: 20px; }}
  .legal code {{ font: 400 13px var(--ks-mono); }}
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
    want = page(SRC.read_text())
    if "--check" in argv:
        ok = OUT.exists() and OUT.read_text() == want
        print("extension/terms.html is up to date" if ok else "extension/terms.html is out of date: run tools/build_legal.py")
        return 0 if ok else 1
    OUT.write_text(want)
    print(f"wrote {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
