"""The local half of `keystand-py where`: look for copies of ledger keys in a FIXED list of likely places.

What is scanned (never the whole disk):
  - the repo: .env*, *.env, config files, docker-compose files, scripts and code (same skips and limits as
    `keystand-py init`: no node_modules/.git/vendor/venv/dist/build, <= 5000 files, <= 512 KB each);
  - the repo's git history, via pickaxe (`git log -S<hint head>`; the head is the ledger hint, already
    public in `keystand-py list`), capped in commits, bytes and time;
  - shell history (~/.zsh_history, ~/.bash_history, fish) and shell rc files;
  - a short list of dotfiles where keys end up (~/.npmrc, ~/.netrc, ~/.aws/*, ~/.config/<depth 3>, ...);
  - extra paths from the global config (`"where": {"paths": [...], "exclude": [...]}`).
Never browser profiles, mail, messages, photos, the Keychain, ~/.ssh, ~/.gnupg or ~/.keystand, even if
the config names them.

How a copy is recognised: candidates are narrowed by the key's hint (prefix + 8 chars ... last 4), then
CONFIRMED by hash (the ledger's HMAC fingerprint, or its sha256 for rows that have none). A hint match
alone is never reported.

What is reported: path, line number, variable name (when the line has one), key id, and the kind of
place. NEVER the matched text or anything around it. A file that can't be read is reported as
"couldn't read" with the reason (macOS privacy/TCC or permissions), never as "no copies".
"""
import hashlib
import os
import re
import subprocess
from pathlib import Path

from . import fingerprint as _fp

MAX_FILES = 5000
MAX_BYTES = 512 * 1024
MAX_HISTORY_BYTES = 32 * 1024 * 1024
GIT_MAX_COMMITS = 200
GIT_MAX_BYTES = 64 * 1024 * 1024
GIT_TIMEOUT = 60
SKIP_DIRS = {"node_modules", ".git", "vendor", "venv", ".venv", "env", "dist", "build", "__pycache__", ".next",
             ".nuxt", ".svelte-kit", "target", ".tox", ".mypy_cache", ".pytest_cache", "coverage", ".turbo"}
TEXT_EXT = {".env", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".properties", ".sh",
            ".bash", ".zsh", ".fish", ".ps1", ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".rb", ".go",
            ".rs", ".php", ".java", ".kt", ".swift", ".cs", ".ex", ".exs", ".tf", ".tfvars", ".hcl", ".txt", ".md",
            ".xml", ".plist", ".vue", ".svelte", ".astro", ".dockerfile", ".http", ".rest"}
TEXT_NAMES = {"Dockerfile", "Makefile", "Procfile", "Justfile", ".npmrc", ".netrc", ".pypirc", ".envrc", ".profile",
              ".bashrc", ".zshrc", ".bash_profile", ".zprofile", ".zshenv", "credentials", "config"}
SHELL_HISTORY = ("~/.zsh_history", "~/.bash_history", "~/.local/share/fish/fish_history", "~/.history",
                 "~/.python_history", "~/.node_repl_history", "~/.psql_history", "~/.mysql_history")
HOME_FILES = ("~/.zshrc", "~/.zshenv", "~/.zprofile", "~/.bashrc", "~/.bash_profile", "~/.profile",
              "~/.config/fish/config.fish", "~/.npmrc", "~/.yarnrc", "~/.yarnrc.yml", "~/.netrc", "~/.pypirc",
              "~/.gitconfig", "~/.git-credentials", "~/.env", "~/.envrc", "~/.aws/credentials", "~/.aws/config",
              "~/.docker/config.json", "~/.kube/config", "~/.terraformrc", "~/.cargo/credentials.toml",
              "~/.gem/credentials", "~/.config")
HOME_DIR_DEPTH = 3
# Never scanned, whatever the config says: browser, mail, messages, photos, key stores.
DENY = ("~/Library/Mail", "~/Library/Messages", "~/Library/Safari", "~/Library/Cookies", "~/Library/Keychains",
        "~/Library/Containers", "~/Library/Group Containers", "~/Library/Photos", "~/Pictures", "~/Movies",
        "~/Music", "~/Library/Application Support/Google", "~/Library/Application Support/Firefox",
        "~/Library/Application Support/BraveSoftware", "~/Library/Application Support/Microsoft Edge",
        "~/Library/Application Support/Arc", "~/Library/Application Support/com.apple.TCC",
        "~/Library/Application Support/AddressBook", "~/Library/Calendars", "~/.mozilla", "~/.thunderbird",
        "~/.config/google-chrome", "~/.config/chromium", "~/.config/BraveSoftware", "~/.config/microsoft-edge",
        "~/.ssh", "~/.gnupg", "~/.keystand", "~/.keyrack", "~/.keygal", "~/.password-store", "~/.local/share/keyrings")
KEYCH = r"A-Za-z0-9_\-."
STOP = set(" \t\r\n\"'`,;()[]{}<>|\\")
VAR_LEFT = re.compile(r"([A-Za-z_][A-Za-z0-9_.\-]{0,63})[\"']?\s*(?:=|:|=>|\s)\s*[\"']?\s*$")
UNREADABLE = "couldn't read: grant access"


def _expand(p) -> Path:
    return Path(os.path.expanduser(str(p)))


def denied(path: Path) -> bool:
    p = os.path.abspath(str(path))
    for d in DENY:
        d = os.path.abspath(os.path.expanduser(d))
        if p == d or p.startswith(d + os.sep):
            return True
    return False


class Target:
    """One ledger key to look for. Only metadata from the ledger: id, hint, sha256, fingerprint."""

    def __init__(self, entry, salt=None):
        self.id = entry.get("id")
        self.sha = entry.get("sha256")
        self.fp = entry.get("fingerprint") if salt is not None else None
        self.salt = salt
        hint = entry.get("hint") or ""
        self.head, self.tail, self.length = None, None, None
        if "…" in hint:
            self.head, self.tail = hint.split("…", 1)
        else:
            m = re.match(r"^\((\d+) chars\)$", hint)
            if m:
                self.length = int(m.group(1))

    def usable(self) -> bool:
        return bool(self.sha or self.fp) and bool((self.head and len(self.head) >= 6) or self.length)

    def confirm(self, cand: str) -> bool:
        if self.fp and self.salt is not None:
            return _fp.same(_fp.compute(self.salt, cand), self.fp)
        v = cand.strip().strip("'\"").encode()
        return bool(self.sha) and hashlib.sha256(v).hexdigest() == self.sha


def _candidates(line: str, t: Target):
    """(start, candidate) pairs in a line that could be this key: start at the hint head, end where the
    hint's last 4 chars end. Short keys (no head): tokens of exactly the hinted length."""
    if t.head:
        i = line.find(t.head)
        while i >= 0:
            j = i
            while j < len(line) and line[j] not in STOP and j - i <= 1024:
                j += 1
            run = line[i:j]
            for end in range(len(t.head) + len(t.tail or ""), len(run) + 1):
                if not t.tail or run[:end].endswith(t.tail):
                    yield i, run[:end]
            i = line.find(t.head, i + 1)
    elif t.length:
        for m in re.finditer(rf"(?<![{KEYCH}])[{KEYCH}]{{{t.length}}}(?![{KEYCH}])", line):
            yield m.start(), m.group(0)


def var_name(line: str, start: int):
    """The variable / field name the value at `start` is assigned to, if the line says (KEY=..., "key": ...,
    key: ..., export KEY=..., --header NAME ...). Only an identifier is returned."""
    m = VAR_LEFT.search(line[:start])
    if not m:
        return None
    name = m.group(1)
    return name if not name.startswith("-") and len(name) <= 64 else None


class Scanner:
    def __init__(self, targets, *, home=None, extra_paths=(), exclude=()):
        self.targets = [t for t in targets if t.usable()]
        self.home = Path(home) if home else Path.home()
        self.extra = [_expand(p) for p in extra_paths]
        self.exclude = [os.path.abspath(str(_expand(p))) for p in exclude]
        self.hits, self.unreadable, self.findings = [], [], []
        self.files = 0
        self._seen = set()
        heads = sorted({t.head for t in self.targets if t.head}, key=len, reverse=True)
        self._head_re = re.compile("|".join(re.escape(h) for h in heads)) if heads else None
        self._short = [t for t in self.targets if not t.head]

    # ---------- matching ----------
    def _scan_text(self, text: str, where: dict):
        found = []
        for n, line in enumerate(text.splitlines(), 1):
            if self._head_re is None and not self._short:
                break
            hit_heads = {m.group(0) for m in self._head_re.finditer(line)} if self._head_re else set()
            ts = [t for t in self.targets if t.head in hit_heads] + (self._short if self._short and len(line) < 4096 else [])
            for t in ts:
                for start, cand in _candidates(line, t):
                    if t.confirm(cand):
                        found.append({**where, "line": n, "var": var_name(line, start), "key_id": t.id})
                        break
        return found

    def _excluded(self, p: Path) -> bool:
        a = os.path.abspath(str(p))
        return denied(p) or any(a == x or a.startswith(x + os.sep) for x in self.exclude)

    def _read(self, f: Path, limit=MAX_BYTES):
        """Text or None. Unreadable files are recorded (never 'no copies')."""
        try:
            if f.is_symlink() or not f.is_file():
                return None
            if f.stat().st_size > limit:
                return None
            with open(f, "rb") as fh:
                data = fh.read(limit + 1)
        except PermissionError:
            self.unreadable.append({"path": str(f), "error": UNREADABLE,
                                    "why": "macOS privacy (Full Disk Access / Files and Folders) or file permissions"})
            return None
        except OSError as x:
            self.unreadable.append({"path": str(f), "error": "couldn't read", "why": x.strerror or type(x).__name__})
            return None
        if b"\x00" in data[:4096]:
            return None
        return data.decode(errors="ignore")

    def scan_file(self, f: Path, kind="file", limit=MAX_BYTES):
        key = os.path.abspath(str(f))
        if key in self._seen or self._excluded(f):
            return
        self._seen.add(key)
        text = self._read(f, limit)
        if text is None:
            return
        self.files += 1
        for h in self._scan_text(text, {"path": str(f), "kind": kind}):
            self.hits.append(h)
            if kind == "shell-history":
                self.findings.append({"finding": "key in shell history", "path": str(f), "line": h["line"],
                                      "key_id": h["key_id"], "advice": "delete that line from the history file "
                                      "(then open a new shell), and rotate the key: keystand-py rotate " + h["key_id"]})

    def _walk(self, root: Path, depth=None, text_only=True):
        n = 0
        try:
            it = os.walk(root, onerror=lambda e: self._walk_error(e))
            for d, dirs, files in it:
                rel_depth = len(Path(d).relative_to(root).parts)
                dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not (Path(d) / x).is_symlink()
                                 and not self._excluded(Path(d) / x)
                                 and (depth is None or rel_depth < depth))
                for name in sorted(files):
                    n += 1
                    if n > MAX_FILES:
                        return
                    f = Path(d) / name
                    if text_only and not (f.suffix.lower() in TEXT_EXT or name in TEXT_NAMES
                                          or name.startswith((".env", "docker-compose", "compose."))
                                          or name.endswith(".env")):
                        continue
                    yield f
        except OSError:
            return

    def _walk_error(self, e):
        if isinstance(e, PermissionError):
            self.unreadable.append({"path": getattr(e, "filename", None) or "?", "error": UNREADABLE,
                                    "why": "macOS privacy (Full Disk Access / Files and Folders) or folder permissions"})

    # ---------- places ----------
    def scan_repo(self, root):
        root = Path(root).resolve()
        if denied(root):
            return
        try:
            os.listdir(root)
        except PermissionError:
            self.unreadable.append({"path": str(root), "error": UNREADABLE,
                                    "why": "macOS privacy (Files and Folders for Desktop/Documents) or permissions"})
            return
        for f in self._walk(root):
            self.scan_file(f, "repo")

    def scan_home(self):
        for p in SHELL_HISTORY:
            f = self.home / p[2:]
            if f.exists() or f.is_symlink():
                self.scan_file(f, "shell-history", limit=MAX_HISTORY_BYTES)
            else:
                self._probe_parent(f)
        for p in HOME_FILES:
            f = self.home / p[2:]
            if f.is_dir() and not f.is_symlink():
                for g in self._walk(f, depth=HOME_DIR_DEPTH):
                    self.scan_file(g, "config")
            elif f.exists():
                self.scan_file(f, "config")
        for p in self.extra:
            if p.is_dir() and not p.is_symlink():
                for g in self._walk(p):
                    self.scan_file(g, "extra")
            elif p.exists():
                self.scan_file(p, "extra")

    def _probe_parent(self, f: Path):
        try:
            os.listdir(f.parent)
        except PermissionError:
            self.unreadable.append({"path": str(f.parent), "error": UNREADABLE, "why": "macOS privacy or permissions"})
        except OSError:
            pass

    def scan_git_history(self, root, run=None):
        """Pickaxe per hint head; confirm by hash in the added lines of each patch. Reports
        git:<short commit>:<path>, line number in that commit's version of the file, variable, key id."""
        root = Path(root).resolve()
        run = run or _git
        heads = {}
        for t in self.targets:
            if t.head:
                heads.setdefault(t.head, []).append(t)
        if not heads:
            return
        r = run(root, ["rev-parse", "--is-inside-work-tree"], 10)
        if r is None or r[0] != 0:
            return
        for head, ts in heads.items():
            r = run(root, ["log", "--all", "-p", "--no-color", "--no-ext-diff", "-U0", f"--max-count={GIT_MAX_COMMITS}",
                           "--format=commit %H", f"-S{head}"], GIT_TIMEOUT)
            if r is None:
                self.unreadable.append({"path": f"git history of {root}", "error": "couldn't read",
                                        "why": "git log timed out or failed"})
                continue
            rc, out = r
            if rc != 0:
                continue
            text = out[:GIT_MAX_BYTES].decode(errors="ignore")
            commit, path, newline = None, None, 0
            for line in text.splitlines():
                if line.startswith("commit ") and len(line) == 47:
                    commit, path = line[7:19], None
                elif line.startswith("+++ "):
                    path = line[4:][2:] if line[4:].startswith("b/") else None
                elif line.startswith("@@"):
                    m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)", line)
                    newline = int(m.group(1)) if m else 0
                elif line.startswith("+") and path is not None:
                    body = line[1:]
                    for t in ts:
                        for start, cand in _candidates(body, t):
                            if t.confirm(cand):
                                h = {"path": f"git:{commit}:{path}", "kind": "git-history", "line": newline,
                                     "var": var_name(body, start), "key_id": t.id, "commit": commit}
                                if h not in self.hits:
                                    self.hits.append(h)
                                    self.findings.append({
                                        "finding": "key in git history", "path": h["path"], "line": newline,
                                        "key_id": t.id, "advice": "the key is in this repo's history (and any clone or "
                                        "fork of it): rotate it (keystand-py rotate " + t.id + "); rewriting history "
                                        "(git filter-repo) only helps if nobody else has a copy"})
                                break
                    newline += 1
                elif line.startswith(" "):
                    newline += 1

    def report(self):
        return {"hits": self.hits, "unreadable": self.unreadable, "findings": self.findings, "files": self.files}


def _git(root, args, timeout):
    """(rc, stdout bytes) or None. Plain git, argv only, no shell, stdin closed, output captured."""
    try:
        p = subprocess.run(["git", "-C", str(root)] + list(args), capture_output=True, timeout=timeout,
                           stdin=subprocess.DEVNULL, shell=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return p.returncode, p.stdout
