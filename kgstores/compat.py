"""Keyrack used to be called KeyGal. What the old name still reaches.

For one release the old spellings keep working; data written under the old name is read forever:
- data dir: ~/.keygal is moved to ~/.keyrack once (one atomic rename) and a symlink ~/.keygal -> .keyrack
  keeps old tools and an old running helper working. Nothing is copied, so no secret lands anywhere new.
- env vars: KEYRACK_<NAME> wins, else the old KEYGAL_<NAME> (env()).
- project file: .keyrack.json, else the old .keygal.json (project_file()); `init` writes the new one.
- JSON schema names keyrack.*; where something reads one, keygal.* is accepted too (schema_is()).
- HTTP headers X-Keyrack* (the helper also accepts X-KeyGal*), the `keygal` command (a symlink to
  `keyrack`) and the `sinks` command: in the keyrack script.
- the Keychain service "keygal" (keychain.py) and the fingerprint salt "keygal-fingerprint"
  (fingerprint.py): read (and deleted) as a fallback; new items go under the new names.
- names inside other stores (item prefix, tags, fields): unchanged, see base.STORED_NAME.
"""
import os
from pathlib import Path

NAME = "keyrack"
OLD_NAME = "keygal"
DIR = ".keyrack"
OLD_DIR = ".keygal"
PROJECT_FILE = ".keyrack.json"
OLD_PROJECT_FILE = ".keygal.json"


def env(name, default=None):
    """KEYRACK_<name>, else the old KEYGAL_<name>, else `default`."""
    for prefix in ("KEYRACK_", "KEYGAL_"):
        v = os.environ.get(prefix + name)
        if v is not None:
            return v
    return default


def migrate_home(base=None) -> Path:
    """The data dir (~/.keyrack), moving an old ~/.keygal there first if needed.

    Only when ~/.keyrack doesn't exist and ~/.keygal is a real folder: os.rename (atomic on one file
    system; open files and locks keep working), then a relative symlink ~/.keygal -> .keyrack. If the
    move can't happen, the old folder keeps being used. Never copies anything."""
    base = Path(base) if base is not None else Path.home()
    new, old = base / DIR, base / OLD_DIR
    if not os.path.lexists(new) and old.is_dir() and not old.is_symlink():
        try:
            os.rename(old, new)
        except OSError:
            pass   # another process moved it first, or we may not: decided below
        else:
            try:
                os.symlink(DIR, old)
            except OSError:
                pass
    if new.is_dir():
        return new
    if old.is_dir():
        return old
    return new


def project_file(root) -> Path:
    """The project's file: .keyrack.json, else an old .keygal.json, else (to create) .keyrack.json."""
    root = Path(root)
    new, old = root / PROJECT_FILE, root / OLD_PROJECT_FILE
    if not new.exists() and old.exists():
        return old
    return new


def schema_is(value, schema) -> bool:
    """`value` names `schema` (keyrack.x/N), or the same schema under the old name (keygal.x/N)."""
    return value == schema or (isinstance(value, str) and schema.startswith(NAME + ".")
                               and value == OLD_NAME + schema[len(NAME):])
