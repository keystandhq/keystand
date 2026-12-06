""".env file in the project (today's default delivery).

- Written atomically: temp file created 0600 with os.open, then renamed; other lines are kept.
- Single-line values only; the final path component must not be a symlink.
- If the folder is a git repo, the file is added to .gitignore and verified ignored (and not
  tracked) *before* the value is written; otherwise Keystand refuses.
- The pointer names the project by id (salted hash of its root) and the variable, never a path.
- Revoke removes the line only if its value still hashes to the ledger's sha256.
"""
import hashlib
import os
import re
import subprocess
from pathlib import Path

from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, valid, validate

SAFE_VALUE = re.compile(r"^[A-Za-z0-9_\-.:+/=~@%^,]+$")
ENV_NAME = re.compile(r"^(\.env[A-Za-z0-9_.-]{0,60}|[A-Za-z0-9_.-]{1,60}\.env)$")
FORBIDDEN_DIRS = (".ssh", ".aws", ".gnupg", ".keystand", ".keyrack", ".keygal", ".config")   # .keyrack/.keygal: pre-rename data dirs


def _line_re(var):
    return re.compile(rf"^\s*(export\s+)?{re.escape(var)}\s*=")


def _value_of(line):
    return line.split("=", 1)[1].strip().strip("'\"") if "=" in line else None


def _sha(v: str) -> str:
    return hashlib.sha256(v.strip().strip("'\"").encode()).hexdigest()


def _git(d, *args):
    try:
        return subprocess.run(["git", "-C", str(d), *args], capture_output=True, timeout=10,
                              stdin=subprocess.DEVNULL, shell=False)
    except (OSError, subprocess.TimeoutExpired):
        return None


def check_env_path(path: Path) -> Path:
    path = Path(path)
    if not path.is_absolute():
        raise StoreError("env file path must be absolute", kind="invalid")
    if not ENV_NAME.match(path.name):
        raise StoreError("env file must be named .env* or *.env", kind="invalid")
    parent = path.parent.resolve()
    home = Path.home().resolve()
    for d in FORBIDDEN_DIRS:
        if parent == home / d or (home / d) in parent.parents:
            raise StoreError(f"refusing to write an env file under ~/{d}", kind="refused")
    if os.path.islink(path):
        raise StoreError("refusing to write through a symlink", kind="refused")
    if not parent.is_dir():
        raise StoreError("the env file's folder doesn't exist", kind="invalid")
    return parent / path.name


def ensure_gitignored(env: Path):
    """Make sure a git repo will ignore the file. Returns a note or None; raises if it can't."""
    d = env.parent
    r = _git(d, "rev-parse")
    if r is None or r.returncode != 0:
        return None
    t = _git(d, "ls-files", "--error-unmatch", "--", env.name)
    if t is not None and t.returncode == 0:
        raise StoreError(f"{env.name} is tracked by git; refusing to write a key into it", kind="refused",
                        fix=f"git rm --cached {env.name}")
    c = _git(d, "check-ignore", "-q", "--", env.name)
    if c is not None and c.returncode == 0:
        return None
    gi = d / ".gitignore"
    existing = gi.read_text() if gi.exists() else ""
    with open(gi, "a") as f:
        f.write(("" if existing.endswith("\n") or not existing else "\n") + env.name + "\n")
    c = _git(d, "check-ignore", "-q", "--", env.name)
    if c is not None and c.returncode != 0:
        raise StoreError(f"couldn't make git ignore {env.name}; refusing to write the key", kind="refused")
    return f"added {env.name} to .gitignore"


def _read_lines(path: Path) -> list:
    if not path.exists():
        return []
    fd = os.open(str(path), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "r", errors="ignore") as f:
        return f.read().splitlines()


def _write_atomic(path: Path, lines: list):
    tmp = path.with_name(f".{path.name}.keystand.{os.getpid()}.tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w") as f:
            f.write("\n".join(lines) + ("\n" if lines else ""))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise
    os.chmod(path, 0o600)


def write_env(path: Path, var: str, secret: Secret):
    """Set VAR in the file, keeping every other line. Atomic, 0600 from creation."""
    validate("var", var)
    v = secret.reveal_str()
    if any(c in v for c in "\n\r\x00"):
        raise StoreError("the key has a line break; refusing to write it to an env file", kind="refused")
    if SAFE_VALUE.match(v):
        line = f"{var}={v}"
    elif "'" not in v:
        line = f"{var}='{v}'"          # single quotes: no expansion in dotenv parsers or shells
    elif not any(c in v for c in '"$`\\'):
        line = f'{var}="{v}"'
    else:
        raise StoreError("the key has characters an env file can't hold safely", kind="refused")
    lines = [l for l in _read_lines(path) if not _line_re(var).match(l)]
    lines.append(line)
    _write_atomic(path, lines)


class EnvStore(Store):
    name = "env"
    title = ".env file"
    caps = Caps(read=True, find=False, delete=True, scoped_to_project=True)
    verified_docs = True
    docs = "https://github.com/motdotla/dotenv#what-rules-does-the-parsing-engine-follow"
    options = {"file": ("file", {"global", "project", "inline"})}

    def status(self):
        return StoreStatus(True, True, "plaintext file in the project (gitignored, 0600); agents can read it")

    def _scope(self, ctx, path):
        root = Path(ctx.project_root).resolve()
        rel = os.path.relpath(str(path), str(root))
        scope = {"project": ctx.project_id}
        if "/" not in rel and valid("file", rel):
            scope["file"] = rel
        else:
            scope["file_h"] = hashlib.sha256((ctx.project_id + rel).encode()).hexdigest()[:8]
        return scope

    def store(self, ctx, secret):
        if not ctx.env_file or not ctx.project_id or not ctx.project_root:
            raise StoreError("env: no project here (run from the project folder or pass --env)", kind="unreachable")
        path = check_env_path(ctx.env_file)
        note = ensure_gitignored(path)
        write_env(path, ctx.var, secret)
        p = pointer(self.name, f"env:{ctx.project_id}:{ctx.var}", self._scope(ctx, path))
        if note:
            p["_note"] = note       # not persisted (flow drops keys starting with _)
        return p

    def _locate(self, ptr, ctx):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        if not ctx or not ctx.project_root or sc.get("project") != ctx.project_id:
            raise StoreError("env: that project isn't reachable from here; run `keystand-py sync` inside it",
                            kind="unreachable")
        root = Path(ctx.project_root).resolve()
        if sc.get("file"):
            return root / validate("file", sc["file"])
        want = sc.get("file_h")
        for depth_glob in (".env*", "*/.env*", "*/*/.env*", "*/*/*/.env*", "*.env", "*/*.env"):
            for f in root.glob(depth_glob):
                rel = os.path.relpath(str(f), str(root))
                if hashlib.sha256((ctx.project_id + rel).encode()).hexdigest()[:8] == want and f.is_file():
                    return f
        return None

    def _var(self, ptr):
        loc = ptr["loc"].split(":")
        if len(loc) != 3 or loc[0] != "env":
            raise StoreError("env: malformed pointer", kind="invalid")
        return validate("var", loc[2])

    def read(self, ptr, ctx=None):
        f, var = self._locate(ptr, ctx), self._var(ptr)
        if not f or not f.exists():
            raise StoreError("env: file is gone", kind="not_found")
        for l in reversed(_read_lines(f)):
            if _line_re(var).match(l):
                return Secret(_value_of(l))
        raise StoreError(f"env: {var} not in the file", kind="not_found")

    def delete(self, ptr, ctx):
        f, var = self._locate(ptr, ctx), self._var(ptr)
        if not f or not f.exists():
            return "absent"
        lines = _read_lines(f)
        keep = [l for l in lines if not (_line_re(var).match(l) and _sha(_value_of(l) or "") == ctx.sha256)]
        if len(keep) == len(lines):
            return "absent"     # the line is gone or now holds a different value: not ours to delete
        _write_atomic(f, keep)
        return "deleted"

    # ---- store ----
    list_by = "value"
    after = "restart"
    after_note = "processes that already loaded the .env keep the old value until restarted"

    def list_held(self):
        """Names in the project's .env files (opts: _root = project root, live only). Values stay in memory."""
        root = self.opts.get("_root")
        if not root:
            raise StoreError("env: no project folder", kind="unreachable")
        root = Path(root)
        out = []
        for f in sorted(set(root.glob(".env*")) | set(root.glob("*.env"))):
            if not f.is_file() or f.is_symlink() or not ENV_NAME.match(f.name) or f.name.endswith(
                    (".example", ".sample", ".template", ".tpl")):
                continue
            try:
                lines = _read_lines(f)
            except OSError:
                continue
            for l in lines:
                m = re.match(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", l)
                if m:
                    out.append({"name": m.group(1), "file": f.name})
        return out

    def held_secret(self, row):
        f = Path(self.opts["_root"]) / validate("file", row["file"]) if row.get("file", "").startswith(".env") \
            else Path(self.opts["_root"]) / row["file"]
        for l in reversed(_read_lines(f)):
            if _line_re(row["name"]).match(l):
                return Secret(_value_of(l) or "")
        raise StoreError("env: name not in the file", kind="not_found")

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f".env: {self._var(ptr)} in project {sc.get('project')}" + (f" ({sc['file']})" if sc.get("file") else "")


STORES = [EnvStore]
