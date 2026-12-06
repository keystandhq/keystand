"""The one way Keystand runs an external CLI (MUST rules 3 and 4).

- shell=False, argv list only; the binary is resolved to an absolute path at call time
  (or pinned by the global config);
- the child's env is built from scratch: a small base (PATH, HOME, ...) plus only the auth
  variables the store allows;
- stdin is either the data we supply or /dev/null; the child runs in its own session, so it
  has no controlling TTY and can't prompt;
- a timeout kills the whole process group;
- output is captured, never forwarded, and every message derived from it is redacted.
"""
import base64
import binascii
import json
import os
import shutil
import signal
import subprocess
import tempfile
import urllib.parse
from contextlib import contextmanager

from .base import Secret, StoreError

# Base env every child gets. HOME/USER locate the tool's own login files; LANG/LC_ALL keep output
# parseable; TMPDIR is needed by several CLIs on macOS. Nothing else from the caller's env passes.
BASE_ENV = ("PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR")


class Result:
    def __init__(self, rc, out, err, timed_out, secrets=()):
        self.rc, self.out, self.err, self.timed_out = rc, out or b"", err or b"", timed_out
        self._secrets = tuple(secrets)

    def text(self) -> str:
        return self.out.decode(errors="replace")

    def json(self):
        try:
            return json.loads(self.out.decode(errors="replace") or "null")
        except ValueError:
            raise StoreError("unexpected output from the tool (not JSON)", kind="error")

    def safe_err(self, secrets=(), limit=200) -> str:
        msg = (self.err or self.out).decode(errors="replace").strip().splitlines()
        msg = msg[-1] if msg else f"exit {self.rc}"
        return redact(msg, tuple(secrets) + self._secrets)[:limit]


def _forms(s: bytes):
    """Every encoding of a secret we scrub from text."""
    out = {s}
    for b in (s, s.strip()):
        out.add(base64.b64encode(b))
        out.add(base64.b64encode(b).rstrip(b"="))
        out.add(base64.urlsafe_b64encode(b))
        out.add(base64.urlsafe_b64encode(b).rstrip(b"="))
        out.add(binascii.hexlify(b))
        out.add(binascii.hexlify(b).upper())
        out.add(urllib.parse.quote(b, safe="").encode())
        out.add(urllib.parse.quote_plus(b).encode())
        out.add(json.dumps(b.decode(errors="replace"))[1:-1].encode())
    return sorted((f for f in out if len(f) >= 4), key=len, reverse=True)


def redact(text, secrets=()) -> str:
    """Replace each secret and its raw/base64/hex/urlencoded/json forms with <redacted>."""
    if isinstance(text, bytes):
        text = text.decode(errors="replace")
    text = str(text)
    for s in secrets:
        raw = s.reveal() if isinstance(s, Secret) else (s.encode() if isinstance(s, str) else s)
        if not raw or len(raw) < 4:
            continue
        for f in _forms(raw):
            text = text.replace(f.decode(errors="replace"), "<redacted>")
    return text


def resolve(name, pinned=None):
    """Absolute path of a binary: the global config's pin if given, else PATH lookup now."""
    if pinned:
        if os.path.isabs(pinned) and os.access(pinned, os.X_OK) and not os.path.isdir(pinned):
            return pinned
        return None
    return shutil.which(name, path=os.environ.get("PATH", os.defpath))


def child_env(auth=None) -> dict:
    env = {k: os.environ[k] for k in BASE_ENV if k in os.environ}
    env.setdefault("PATH", os.defpath)
    for k, v in (auth or {}).items():
        if isinstance(v, str) and "\x00" not in v:
            env[k] = v
    return env


def run_cli(argv, *, stdin=None, timeout=20.0, env=None, secrets=(), cwd=None, binary=None, argv_secret_ok=False) -> Result:
    """Run argv[0] (resolved) with argv[1:]. `stdin` is bytes or a Secret; `env` holds the store's
    auth variables only. Raises StoreError(kind='unavailable') if the binary isn't there and
    StoreError(kind='refused') if a secret would reach argv or env. `argv_secret_ok` lifts the argv
    check for one call; only an argv_secret store passes it, and only when the global config's
    allow_argv_secrets is set (the env check always applies)."""
    if not argv or not isinstance(argv[0], str):
        raise StoreError("no command", kind="error")
    secrets = tuple(secrets) + ((stdin,) if isinstance(stdin, Secret) else ())
    raws = [s.reveal() for s in secrets if isinstance(s, Secret) and len(s) >= 4]
    for a in argv:
        if not isinstance(a, str):
            raise StoreError("argv must be strings", kind="error")
        if not argv_secret_ok and any(r.decode(errors="ignore") in a for r in raws):
            raise StoreError("refusing to put a secret on a command line", kind="refused")
    for v in (env or {}).values():
        if any(r.decode(errors="ignore") in str(v) for r in raws):
            raise StoreError("refusing to put a secret in a child's environment", kind="refused")
    exe = resolve(argv[0], binary)
    if not exe:
        raise StoreError(f"{os.path.basename(argv[0])} not found", kind="unavailable")
    data = stdin.reveal() if isinstance(stdin, Secret) else stdin
    try:
        p = subprocess.Popen([exe] + list(argv[1:]), stdin=subprocess.PIPE if data is not None else subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=child_env(env), cwd=cwd,
                             shell=False, close_fds=True, start_new_session=True)
    except OSError as e:
        raise StoreError(f"{os.path.basename(argv[0])} could not start ({e.strerror})", kind="unavailable")
    try:
        out, err = p.communicate(input=data, timeout=timeout)
        return Result(p.returncode, out, err, False, secrets)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        out, err = p.communicate()
        return Result(-9, out, err, True, secrets)


@contextmanager
def secret_file(secret: Secret, home):
    """A 0600 temp file holding the secret, in a 0700 dir under ~/.keystand/run, deleted in finally.
    Only for CLIs that can't read the value from stdin."""
    d = os.path.join(str(home), "run")
    os.makedirs(d, mode=0o700, exist_ok=True)
    os.chmod(d, 0o700)
    fd, path = tempfile.mkstemp(dir=d, prefix="s-")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(secret.reveal())
        yield path
    finally:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
