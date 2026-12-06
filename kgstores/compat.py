"""Keystand used to be called Keyrack (renamed 2026-12-06), and before that KeyGal (renamed 2026-12-05).
What the old names still reach.

For one release the old spellings keep working; data written under an old name is read forever:
- data dir: ~/.keyrack (or a ~/.keygal that was never moved) is moved to ~/.keystand once (one atomic rename)
  and a symlink ~/.keyrack -> .keystand (or ~/.keygal -> .keystand) keeps old tools and an old running helper
  working; an existing ~/.keygal -> .keyrack symlink keeps resolving through it. Nothing is copied, so no
  secret lands anywhere new. Both ~/.keystand and ~/.keyrack real folders: ~/.keystand is used, warned once.
- env vars: KEYSTAND_<NAME> wins, else KEYRACK_<NAME>, else the oldest KEYGAL_<NAME> (env()).
- project file: .keystand.json, else .keyrack.json, else .keygal.json (project_file()); `init` writes the new one.
- JSON schema names keystand.*; where something reads one, keyrack.* and keygal.* are accepted too (schema_is()).
- HTTP headers X-Keystand* (the helper also accepts X-Keyrack* and X-KeyGal*; the CLI sends X-Keystand* and
  X-Keyrack*), the `keyrack` and `keygal` commands (symlinks to `keystand-py`) and the `sinks` command: in the
  keystand-py script.
- the Keychain services "keyrack"/"keygal" (keychain.py) and the fingerprint salts "keyrack-fingerprint"/
  "keygal-fingerprint" (fingerprint.py): read (and deleted) as a fallback; new items go under the new names.
- names inside other stores (item prefix, tags, fields, default folder): new items get the keystand spelling,
  readers accept keystand, keyrack and keygal (base.STORED_NAMES, field_value, is_marker).
"""
import os
import sys
from pathlib import Path

NAME = "keystand"
OLD_NAMES = ("keyrack", "keygal")      # newest first
OLD_NAME = OLD_NAMES[-1]               # the oldest name (kept for callers from the KeyGal rename)
NAMES = (NAME,) + OLD_NAMES
DIR = ".keystand"
OLD_DIRS = (".keyrack", ".keygal")
OLD_DIR = OLD_DIRS[0]
PROJECT_FILE = ".keystand.json"
OLD_PROJECT_FILES = (".keyrack.json", ".keygal.json")
OLD_PROJECT_FILE = OLD_PROJECT_FILES[-1]
ENV_PREFIXES = ("KEYSTAND_", "KEYRACK_", "KEYGAL_")
USER_AGENT = "keystand/0.2"
CMD = "keystand-py"                    # this build's command (the Deno build owns `keystand`)

_warned = set()


def env(name, default=None):
    """KEYSTAND_<name>, else KEYRACK_<name>, else the oldest KEYGAL_<name>, else `default`."""
    for prefix in ENV_PREFIXES:
        v = os.environ.get(prefix + name)
        if v is not None:
            return v
    return default


def _real_dir(p: Path) -> bool:
    return p.is_dir() and not p.is_symlink()


def migrate_home(base=None) -> Path:
    """The data dir (~/.keystand), moving an old ~/.keyrack (or an unmoved ~/.keygal) there first if needed.

    Only when ~/.keystand doesn't exist and the old folder is a real folder: os.rename (atomic on one file
    system; open files and locks keep working), then a relative symlink old -> .keystand. If the move can't
    happen, the old folder keeps being used. Never copies anything. When ~/.keystand and ~/.keyrack are both
    real folders, ~/.keystand is used and a warning goes to stderr once per process."""
    base = Path(base) if base is not None else Path.home()
    new = base / DIR
    if not os.path.lexists(new):
        for od in OLD_DIRS:
            old = base / od
            if _real_dir(old):
                try:
                    os.rename(old, new)
                except OSError:
                    # another process may have moved it first: then `new` exists now and is used below (never the
                    # old path, which would recreate a real ~/.keyrack); else we may not move it: decided below
                    pass
                else:
                    try:
                        os.symlink(DIR, old)
                    except OSError:
                        pass
                break
    if new.is_dir():
        for od in OLD_DIRS:
            old = base / od
            if _real_dir(old) and _real_dir(new) and str(old) not in _warned:
                _warned.add(str(old))
                sys.stderr.write(f"keystand: both {new} and {old} exist; using {new} (move anything you still "
                                 f"need from {old}, then remove it)\n")
        return new
    for od in OLD_DIRS:
        if (base / od).is_dir():
            return base / od
    return new


def project_file(root) -> Path:
    """The project's file: .keystand.json, else .keyrack.json, else .keygal.json, else (to create) .keystand.json."""
    root = Path(root)
    new = root / PROJECT_FILE
    if new.exists():
        return new
    for name in OLD_PROJECT_FILES:
        if (root / name).exists():
            return root / name
    return new


def schema_is(value, schema) -> bool:
    """`value` names `schema` (keystand.x/N, or any old spelling of it), under the new or an old name."""
    if not isinstance(value, str) or not isinstance(schema, str):
        return False
    if value == schema:
        return True
    head, dot, rest = schema.partition(".")
    if not dot or head not in NAMES:
        return False
    return any(value == n + "." + rest for n in NAMES)


def schema(name) -> str:
    """The schema name this build writes: schema("result/1") -> "keystand.result/1"."""
    return f"{NAME}.{name}"


def header_names(suffix="") -> tuple:
    """The HTTP header spellings a helper accepts, newest first: X-Keystand<suffix>, X-Keyrack.., X-KeyGal..."""
    return (f"X-Keystand{suffix}", f"X-Keyrack{suffix}", f"X-KeyGal{suffix}")
