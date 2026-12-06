"""Key fingerprints: HMAC-SHA256(salt, key) with a per-install random salt.

Why: the ledger needs a way to recognise a key (in a .env file, shell history, a vault) without
holding anything that lets someone *test a guess*. A plain hash can be checked against a guessed or
leaked key by anyone who reads the ledger; an HMAC can't without the salt, and the salt lives in the
OS secret store, not next to the ledger:
  macOS:  Keychain, service "keystand-fingerprint", account "salt:install" (written via `security -i`
          on stdin, like the Keychain store; never in argv)
  Linux:  secret-tool, attributes service=keystand-fingerprint account=salt:install
  else:   ~/.keystand/fp_salt (0600). Weaker; reported by `keystand-py doctor` style output as "file".
An install from before a rename has its salt under "keyrack-fingerprint" or "keygal-fingerprint"
(OLD_SERVICES, newest first). That salt keeps being used (every stored fingerprint depends on it): when the
new item is missing the old one is read and copied under the new name (best effort; the old item is left in
place). A new salt is made only when none exists.

The ledger keeps `fingerprint` = "h1:" + the first 32 hex chars of the HMAC (128 bits; enough to
confirm a candidate, short enough to be obviously not a key). Values are normalised like
Secret.sha256(): surrounding whitespace and quotes stripped.

Note: older ledger rows also carry `sha256` (and the id is its first 12 chars). Those predate the
fingerprint and still identify the key; dropping them is a separate migration.
"""
import binascii
import hashlib
import hmac
import os
import secrets as _secrets
import sys
from pathlib import Path

from .base import Secret, StoreError

SERVICE = "keystand-fingerprint"
OLD_SERVICES = ("keyrack-fingerprint", "keygal-fingerprint")   # before the renames: read, never written
OLD_SERVICE = OLD_SERVICES[-1]       # kept for callers from the KeyGal rename
ACCOUNT = "salt:install"
SCHEME = "h1"
DEFAULT_BACKEND = None   # None = by platform. Tests set "file" so the fake Keychain holds only store items.


def _norm(value) -> bytes:
    if isinstance(value, Secret):
        value = value.reveal()
    if isinstance(value, str):
        value = value.encode()
    return bytes(value).strip().strip(b"'\"")


def compute(salt: bytes, value) -> str:
    return f"{SCHEME}:" + hmac.new(salt, _norm(value), hashlib.sha256).hexdigest()[:32]


def same(fp_a, fp_b) -> bool:
    return isinstance(fp_a, str) and isinstance(fp_b, str) and hmac.compare_digest(fp_a, fp_b)


class SaltStore:
    """Load or create the install's fingerprint salt. `backend` is "keychain", "secret-tool" or
    "file"; `runner` is kgstores.runner.run_cli (tests pass the fake-CLI path through PATH)."""

    def __init__(self, home, backend=None, runner=None):
        from . import runner as _runner
        self.home = Path(home)
        self.run = runner or _runner.run_cli
        backend = backend or DEFAULT_BACKEND
        if backend is None:
            backend = "keychain" if sys.platform == "darwin" else "secret-tool" if sys.platform.startswith("linux") else "file"
            if backend != "file" and not _runner.resolve("security" if backend == "keychain" else "secret-tool"):
                backend = "file"
        self.backend = backend
        self._salt = None

    # ---- backends ----
    def _keychain_get(self, service=SERVICE):
        r = self.run(["security", "find-generic-password", "-s", service, "-a", ACCOUNT, "-w"], timeout=10)
        if r.rc == 44:
            return None
        if r.rc != 0:
            raise StoreError("fingerprint salt: Keychain not readable (locked?)", kind="locked",
                            fix="unlock your login keychain")
        v = r.out.strip()
        return binascii.unhexlify(v) if v else None

    def _keychain_put(self, salt: bytes):
        cmd = (f'add-generic-password -U -s "{SERVICE}" -a "{ACCOUNT}" -l "keystand fingerprint salt" '
               f'-j "keystand:salt" -X {binascii.hexlify(binascii.hexlify(salt)).decode()}\n').encode()
        r = self.run(["security", "-i"], stdin=cmd, timeout=10)
        if r.rc != 0 or r.err.strip():
            raise StoreError("fingerprint salt: couldn't write to the Keychain", kind="locked",
                            fix="unlock your login keychain")

    def _st_attrs(self, service=SERVICE):
        return ["service", service, "account", ACCOUNT]

    def _secret_tool_get(self, service=SERVICE):
        r = self.run(["secret-tool", "lookup"] + self._st_attrs(service), timeout=10, env={
            k: os.environ[k] for k in ("DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR") if k in os.environ})
        if r.rc not in (0, 1):
            raise StoreError("fingerprint salt: Secret Service not readable", kind="locked")
        v = r.out.strip()
        return binascii.unhexlify(v) if v else None

    def _secret_tool_put(self, salt: bytes):
        r = self.run(["secret-tool", "store", "--label=keystand fingerprint salt"] + self._st_attrs(),
                     stdin=Secret(binascii.hexlify(salt)), timeout=10, env={
                         k: os.environ[k] for k in ("DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR") if k in os.environ})
        if r.rc != 0:
            raise StoreError("fingerprint salt: couldn't write to the Secret Service", kind="locked")

    def _file(self):
        return self.home / "fp_salt"

    def _old_get(self, get):
        """The pre-rename salt, copied under the new name when found (best effort). None if absent."""
        if self.backend == "file":
            return None   # the file moved with the data dir
        salt = None
        for old in OLD_SERVICES:
            salt = get(old)
            if salt is not None:
                break
        if salt is not None:
            try:
                getattr(self, f"_{self.backend.replace('-', '_')}_put")(salt)
            except StoreError:
                pass   # still readable under the old name next time
        return salt

    def _file_get(self):
        f = self._file()
        if not f.exists():
            return None
        v = f.read_text().strip()
        return binascii.unhexlify(v) if v else None

    def _file_put(self, salt: bytes):
        self.home.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(self._file()), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(binascii.hexlify(salt).decode() + "\n")

    # ---- API ----
    def get(self, create=True) -> bytes:
        """The salt (32 random bytes), created on first use. Raises StoreError if the store is locked."""
        if self._salt is not None:
            return self._salt
        get = getattr(self, f"_{self.backend.replace('-', '_')}_get")
        put = getattr(self, f"_{self.backend.replace('-', '_')}_put")
        salt = get()
        if salt is None:
            salt = self._old_get(get)
        if salt is None:
            if not create:
                raise StoreError("no fingerprint salt yet", kind="not_found")
            put(_secrets.token_bytes(32))
            salt = get()   # read back: whatever the store holds wins (two processes racing)
            if salt is None:
                raise StoreError("fingerprint salt: written but not readable", kind="error")
        if len(salt) < 16:
            raise StoreError("fingerprint salt is malformed", kind="invalid")
        self._salt = salt
        return salt

    def fingerprint(self, value) -> str:
        return compute(self.get(), value)


_cache = {}


def store_for(home) -> SaltStore:
    """One SaltStore per Keystand home per process (the salt is read once)."""
    k = str(home)
    if k not in _cache:
        _cache[k] = SaltStore(home)
    return _cache[k]


def try_fingerprint(home, value):
    """Fingerprint or None when the salt store isn't usable (never raises: minting must not fail on it)."""
    try:
        return store_for(home).fingerprint(value)
    except (StoreError, OSError, ValueError, binascii.Error):
        return None
