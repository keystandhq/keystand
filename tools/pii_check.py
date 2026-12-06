#!/usr/bin/env python3
"""Fail if tracked files contain an email address, a real-looking API key, or a fragment of one.

A fragment is a key prefix, a random-looking run, an ellipsis and a tail (a prefix, 4+ visible characters, `…`, a tail), i.e. a key's first and
last characters or a dashboard's masked display copied into a note. Policy: no key material is ever committed;
refer to a key by its ledger id or label. Placeholders (`xxxx`, `AbCd…wxyz`, `1234`, `@@FAKEKEY@@`) pass.

A mask is any visible run, an ellipsis (`…`, `...`) or a bullet/asterisk run, and a visible tail: prefixed or not, a
short head (`cohere_A…`) or a tail only (`sk-...wxYz`, `••••1ab2`). It is flagged when a visible run looks random
(two or more character classes, not a word or identifier, not a placeholder such as `abcd`, `wxyz`, `1234`, `a1b2`
or `AbCd` whose letters and digits each count up). A bare `...name` (JavaScript spread, prose) is never a mask.

`--staged` checks what is being committed (the index, `git show :path`), not the working tree; the pre-commit hook
uses it.

Test fixtures (tests/fixtures, tests/vectors) hold deliberately fake ones and are skipped for emails and keys
(never for fragments).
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

FRAGMENT = re.compile(r"\b([A-Za-z][A-Za-z0-9]{0,9}[_-](?:[A-Za-z0-9]{1,10}[_-])?)([A-Za-z0-9]{4,})(?:…|\.\.\.)([A-Za-z0-9]{3,})\b")
PLACEHOLDER = re.compile(r"^(?:x+|X+|0+|\.+|abcd\w*|AbCd\w*|ABCD\w*|1234\w*|wxyz|WXYZ|tail|head|last\d?|end|beef|dead\w*)$")
# a masked display: optional key prefix, optional visible head, an ellipsis or bullet run, a visible tail
MASK = re.compile(r"(?:([A-Za-z][A-Za-z0-9]{0,9}[_-](?:[A-Za-z0-9]{1,10}[_-])?)|(?<![A-Za-z0-9_-]))([A-Za-z0-9]+)?"
                  r"(…|\.\.\.|[•*]{3,})([A-Za-z0-9]{3,})(?![A-Za-z0-9])")
WORDLIKE = re.compile(r"^(?:[A-Z]?[a-z]+|[A-Z]{2,}s?|[a-z]{3,}(?:[A-Z][a-z]{2,})+)\d{0,3}$|^\d+$")
PLACE_PART = re.compile(r"x{3,}|0000|abc|bcd|cde|def|wxy|xyz|123|234|345|fake|test|dead|beef", re.I)
PUBLIC = {"T3BlbkFJ"}  # base64 "OpenAI": the documented constant inside OpenAI keys


def counts_up(s):
    """Letters (case-insensitive) and digits each in counting order: a1b2, AbCd, A1B, 0a1, 2b34."""
    def run(xs):
        return all(ord(b) - ord(a) == 1 for a, b in zip(xs, xs[1:]))
    return run([c.lower() for c in s if c.isalpha()]) and run([c for c in s if c.isdigit()])


def placeholder_run(s):
    return s in PUBLIC or bool(PLACE_PART.search(s)) or counts_up(s) or len(set(s)) <= 2


def random_run(s):
    if not s or placeholder_run(s) or WORDLIKE.match(s):
        return False
    return sum(bool(re.search(p, s)) for p in ("[a-z]", "[A-Z]", "[0-9]")) >= 2


def fragment(line):
    """A key fragment that looks real: the visible run mixes cases/digits and isn't a placeholder."""
    for m in FRAGMENT.finditer(line):
        mid, tail = m.group(2), m.group(3)
        if PLACEHOLDER.match(mid) or PLACEHOLDER.match(tail) or len(set(mid)) <= 2:
            continue
        kinds = sum(bool(re.search(p, mid)) for p in ("[a-z]", "[A-Z]", "[0-9]"))
        if kinds >= 2:
            return m.group(0)
    for m in MASK.finditer(line):
        prefix, head, dots, tail = m.groups()
        if not prefix and not head and dots == "...":
            continue  # `...name`: a spread or prose, not a mask
        if not prefix and head and len(head) < 3:
            continue
        if head and len(head) < 3:
            head = None  # one or two visible head characters say nothing on their own
        if (head and placeholder_run(head)) or placeholder_run(tail):
            continue
        if random_run(head) or random_run(tail):
            return m.group(0)
    return None


def tracked(staged):
    if staged:
        out = subprocess.run(["git", "-C", str(ROOT), "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
                             capture_output=True, text=True, check=True).stdout
        return [n for n in out.split("\0") if n]
    return subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z"], capture_output=True, text=True,
                          check=True).stdout.split("\0")[:-1] or []


def content(name, staged):
    if staged:
        r = subprocess.run(["git", "-C", str(ROOT), "show", f":{name}"], capture_output=True, check=False)
        if r.returncode:
            raise OSError(name)
        return r.stdout.decode("utf-8")
    p = ROOT / name
    if p.is_symlink():
        raise OSError(name)
    return p.read_text()


def main(argv):
    staged = "--staged" in argv
    files = tracked(staged)
    bad = 0
    for name in files:
        skipped = name.startswith(SKIP) or name.endswith(SKIP)
        try:
            text = content(name, staged)
        except (UnicodeDecodeError, OSError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            if (f := fragment(line)) and "@@FAKE" not in line:  # fixtures too: a fragment is never a deliberate fake
                print(f"{name}:{n}: key fragment ({f[:6]}…)")
                bad += 1
            if skipped:
                continue
            for m in EMAIL.finditer(line):
                if not ALLOWED.search(m.group(1).lower()) and m.group(0) not in ("git@github.com", "noreply@anthropic.com"):  # SSH remotes, co-author trailer
                    print(f"{name}:{n}: email address")
                    bad += 1
            if KEYS.search(line):
                print(f"{name}:{n}: key-like string")
                bad += 1
    print(f"pii check: {bad} finding(s) in {len(files)} {'staged' if staged else 'tracked'} files")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
