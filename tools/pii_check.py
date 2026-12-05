#!/usr/bin/env python3
"""Fail if tracked files contain an email address or a real-looking API key.

Test fixtures (tests/fixtures, tests/vectors) hold deliberately fake ones and are skipped.
Placeholder domains (example.com/.org/.net, *.test), GitHub noreply addresses and
git@github.com SSH remotes are allowed.
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP = ("tests/fixtures/", "tests/vectors/", "LICENSE")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)")
ALLOWED = re.compile(r"(^|\.)(example\.(com|org|net)|example|invalid|test|users\.noreply\.github\.com)$")
KEYS = re.compile(r"\b(?:sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{20,}|virlo_tkn_[A-Za-z0-9]{12,}|hf_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}"
                  r"|r8_[A-Za-z0-9]{20,}|fc-[a-f0-9]{24,}|tvly-[A-Za-z0-9-]{20,}|re_[A-Za-z0-9_]{20,}|fw_[A-Za-z0-9]{20,}"
                  r"|sk_[a-f0-9]{30,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{20,})")

files = subprocess.run(["git", "-C", str(ROOT), "ls-files"], capture_output=True, text=True, check=True).stdout.split()
bad = 0
for name in files:
    if name.startswith(SKIP) or name.endswith(SKIP):
        continue
    try:
        text = (ROOT / name).read_text()
    except (UnicodeDecodeError, OSError):
        continue
    for n, line in enumerate(text.splitlines(), 1):
        for m in EMAIL.finditer(line):
            if not ALLOWED.search(m.group(1).lower()) and m.group(0) not in ("git@github.com", "noreply@anthropic.com"):  # SSH remotes, co-author trailer
                print(f"{name}:{n}: email address")
                bad += 1
        if KEYS.search(line):
            print(f"{name}:{n}: key-like string")
            bad += 1
print(f"pii check: {bad} finding(s) in {len(files)} tracked files")
sys.exit(1 if bad else 0)
