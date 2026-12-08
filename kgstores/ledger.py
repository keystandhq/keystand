"""~/.keystand/ledger.json: metadata and pointers only (no secrets, no file paths).

Entry v2 adds:
  "v": 2,
  "pointers": [{"store", "loc", "scope", "at", ...}],   where copies of the key live
  "pending":  [{"op": "store"|"delete", "store", ...}],  work `keystand-py sync` still owes
Optional (kgstores/perms.py; missing = unknown, so older ledgers need no migration):
  "perms": ["r2:read", ...], "scope": {"bucket": "media", ...}, "permsSource", "permsAt"
A row with status "pending" is written before a mint click and replaced once the key is stored.
"""
import json
import os
import re
import shutil
import threading
from contextlib import contextmanager
from pathlib import Path

from . import perms as _perms

LOCK = threading.RLock()
PATHLIKE = re.compile(r"(^|[\s\"'=])(/Users/|/home/|/private/|/tmp/|/var/|[A-Za-z]:\\\\|~/)")


def _write_0600(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _store_field(item):
    """Older ledgers name the store in a pointer / pending item "sink"; read it as "store"."""
    if isinstance(item, dict) and "sink" in item:
        old = item.pop("sink")
        item.setdefault("store", old)
    return item


def upgrade_entry(e):
    """Field renames, applied on every load (old ledgers are read forever; saves write the new names)."""
    if isinstance(e, dict):
        for k in ("pointers", "pending"):
            if isinstance(e.get(k), list):
                e[k] = [_store_field(p) for p in e[k]]
    return e


class Ledger:
    def __init__(self, path):
        self.path = Path(path)

    def load(self) -> list:
        if not self.path.exists():
            return []
        d = json.loads(self.path.read_text() or "[]")
        return [upgrade_entry(e) for e in d] if isinstance(d, list) else []

    def save(self, entries: list):
        text = json.dumps(entries, indent=2) + "\n"
        for e in entries:   # belt and braces: the ledger must never hold a path
            for p in e.get("pointers") or []:
                if PATHLIKE.search(json.dumps(p)):
                    raise ValueError("refusing to write a file path into the ledger")
            _perms.validate_entry(e)   # perms/scope: allowlisted short strings only
        self.path.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(self.path.parent, 0o700)
        _write_0600(self.path, text)

    @contextmanager
    def edit(self):
        """Lock (thread + file), load, yield the list, save. Helper and CLI may both write."""
        with LOCK:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            lockf = self.path.with_name(self.path.name + ".lock")
            fd = os.open(str(lockf), os.O_RDWR | os.O_CREAT, 0o600)
            try:
                try:
                    import fcntl
                    fcntl.flock(fd, fcntl.LOCK_EX)
                except ImportError:  # pragma: no cover (Windows)
                    pass
                entries = self.load()
                yield entries
                self.save(entries)
            finally:
                os.close(fd)

    def get(self, prefix):
        return next((e for e in self.load() if e.get("id", "").startswith(prefix or "-")), None)

    def update(self, eid, fn):
        with self.edit() as entries:
            for e in entries:
                if e.get("id") == eid:
                    fn(e)
                    return e
        raise KeyError(eid)

    def needs_migration(self) -> bool:
        try:
            # The ledger floor (docs/multipart-credentials.md §3): only v1 rows
            # (v < 2) migrate. v3 rows (multi-part) are read as-is and never
            # rewritten by this build; anything newer is refused elsewhere.
            return any(isinstance(e, dict) and e.get("v", 1) < 2 for e in self.load())
        except ValueError:
            return False

    def migrate(self, keychain_has=None) -> int:
        """v1 -> v2. Backs the file up first (ledger.json.v1.bak, 0600), adopts the existing
        Keychain item (service keygal: v1 predates the rename, account <site>:<id>) as a pointer. Idempotent.
        Never touches v > 2 rows (multi-part rows from a newer keystand; leave them verbatim)."""
        if not self.needs_migration():
            return 0
        bak = self.path.with_name(self.path.name + ".v1.bak")
        if not bak.exists():
            shutil.copyfile(self.path, bak)
            os.chmod(bak, 0o600)
        n = 0
        with self.edit() as entries:
            for e in entries:
                if not isinstance(e, dict) or e.get("v", 1) >= 2:
                    continue
                e["v"] = 2
                e.setdefault("pointers", [])
                e.setdefault("pending", [])
                if e.get("status") in ("active", "invalid") and keychain_has and keychain_has(e.get("site"), e.get("id")):
                    if not any(p.get("store") == "keychain" for p in e["pointers"]):
                        e["pointers"].append({"store": "keychain", "loc": f"{e['site']}:{e['id']}",
                                              "scope": {"service": "keygal"}, "at": e.get("createdAt") or "",
                                              "adopted": True})
                n += 1
        return n
