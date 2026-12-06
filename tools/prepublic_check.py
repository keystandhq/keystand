#!/usr/bin/env python3
"""Pre-public scan of ALL git history (every branch/tag) plus the working tree.

Reports commit hash, path and KIND of finding only, never the matched value.
Exit 1 if anything is found.

Finds: emails (except noreply@anthropic.com, *@users.noreply.github.com, example.com/.org/.net,
*.test), key-like strings (regexes reused from tools/pii_check.py), private-key blocks,
.env files ever committed, personal identifiers, and author/committer emails.

Personal identifiers (one per line, case-insensitive, '#' comments) come from the env var
KEYSTAND_PREPUBLIC_IDENTIFIERS (comma separated; old name KEYRACK_PREPUBLIC_IDENTIFIERS) and/or
~/.keystand/prepublic-identifiers.txt (an unmoved ~/.keyrack is read too).
Never commit that file.
"""
import ast
import collections
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_pii_patterns():
    """Pull EMAIL / KEYS regexes out of pii_check.py without running it (it scans on import)."""
    tree = ast.parse((ROOT / "tools" / "pii_check.py").read_text())
    ns = {"re": re}
    for node in tree.body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") in ("EMAIL", "KEYS"):
            exec(compile(ast.Module([node], []), "pii_check", "exec"), ns)
    return ns["EMAIL"], ns["KEYS"]


EMAIL, KEYS = load_pii_patterns()
ALLOWED_DOMAIN = re.compile(r"(^|\.)(example\.(com|org|net)|test|users\.noreply\.github\.com)$")
ALLOWED_FULL = {"noreply@anthropic.com", "git@github.com"}
PRIVKEY = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----")
ENVFILE = re.compile(r"(^|/)(\.env(\..*)?|[^/]*\.env)$")
ENV_OK = re.compile(r"\.(example|sample|template|tpl)$")
SKIP_PREFIX = ("tests/fixtures/", "tests/vectors/")


def identifiers():
    raw = os.environ.get("KEYSTAND_PREPUBLIC_IDENTIFIERS") or os.environ.get("KEYRACK_PREPUBLIC_IDENTIFIERS") or ""
    ids = [s.strip() for s in raw.split(",")]
    for d in (".keystand", ".keyrack"):    # .keyrack: the data dir before the 2026-12-06 rename, if not moved yet
        f = Path.home() / d / "prepublic-identifiers.txt"
        if f.exists():
            ids += [l.strip() for l in f.read_text().splitlines()]
            break
    return [i.lower() for i in ids if i and not i.startswith("#")]


IDS = identifiers()
findings = collections.OrderedDict()  # (where, path, kind) -> count


def add(where, path, kind):
    findings[(where, path, kind)] = findings.get((where, path, kind), 0) + 1


def scan_line(where, path, line):
    if path.startswith(SKIP_PREFIX) or path == "LICENSE" or path.endswith("/LICENSE"):
        return
    for m in EMAIL.finditer(line):
        if m.group(0).lower() in ALLOWED_FULL or ALLOWED_DOMAIN.search(m.group(1).lower()):
            continue
        add(where, path, "email address")
    if KEYS.search(line):
        add(where, path, "key-like string")
    if PRIVKEY.search(line):
        add(where, path, "private-key block")
    low = line.lower()
    if any(i in low for i in IDS):
        add(where, path, "personal identifier")


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True,
                          errors="replace", check=True).stdout


def email_ok(e):
    e = e.lower()
    return e in ALLOWED_FULL or bool(ALLOWED_DOMAIN.search(e.rsplit("@", 1)[-1]))


def scan_history():
    out = git("log", "-p", "--all", "--no-color", "--format=@@COMMIT %h", "--no-ext-diff")
    commit = path = None
    for line in out.splitlines():
        if line.startswith("@@COMMIT "):
            commit, path = line.split()[1], "(commit)"
            continue
        if line.startswith("+++ "):
            path = line[4:].removeprefix("b/") if line != "+++ /dev/null" else path
            continue
        if line.startswith("--- ") or line.startswith("diff ") or line.startswith("index "):
            continue
        if line.startswith("+"):
            scan_line(commit, path, line[1:])
    # commit messages
    for entry in git("log", "--all", "--format=@@%h%n%B%n@@END").split("@@END"):
        parts = entry.strip().split("\n", 1)
        if len(parts) == 2 and parts[0].startswith("@@"):
            for l in parts[1].splitlines():
                scan_line(parts[0][2:], "(commit message)", l)
    # .env files ever committed
    names = git("log", "--all", "--name-only", "--format=@@COMMIT %h")
    commit = None
    for line in names.splitlines():
        if line.startswith("@@COMMIT "):
            commit = line.split()[1]
        elif line and ENVFILE.search(line) and not ENV_OK.search(line):
            add(commit, line, ".env file committed")
    # authors / committers
    for l in git("log", "--all", "--format=%h %ae %ce").splitlines():
        h, *emails = l.split()
        for role, e in zip(("author", "committer"), emails):
            if not email_ok(e):
                add(h, f"({role})", "non-noreply author/committer email")


def scan_tree():
    files = git("ls-files", "-co", "--exclude-standard").split("\n")
    for name in filter(None, files):
        try:
            text = (ROOT / name).read_text()
        except (UnicodeDecodeError, OSError):
            continue
        if ENVFILE.search(name) and not ENV_OK.search(name):
            add("worktree", name, ".env file present (untracked/ignored ok? check)")
        for line in text.splitlines():
            scan_line("worktree", name, line)


def main():
    if not IDS:
        print("note: no personal identifiers configured (set KEYSTAND_PREPUBLIC_IDENTIFIERS "
              "or ~/.keystand/prepublic-identifiers.txt); that check was skipped", file=sys.stderr)
    scan_history()
    scan_tree()
    kinds = collections.Counter()
    commits = collections.defaultdict(set)
    for (where, path, kind), n in findings.items():
        print(f"{where}\t{path}\t{kind}\tx{n}")
        kinds[kind] += n
        commits[kind].add(where)
    print("--- summary ---")
    for k, n in kinds.items():
        print(f"{k}: {n} finding(s) in {len(commits[k])} location(s)")
    print(f"prepublic check: {sum(kinds.values())} finding(s)")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
