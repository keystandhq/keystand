"""Key names (labels) and picking one key out of several.

A label is the name a key has in the ledger. Rules for text a user or agent gives:
  - the identifier allowlist (kgstores.base "label": letters, digits, . _ -, starting with a letter or
    digit, up to 128 chars), and
  - the same secret check as perms/scope (kgstores.perms): nothing that looks like a key (KEY_RE shape)
    and no "@" (emails).
Labels are unique per site and account among live keys. Live = status "active". An unknown account
(None) is treated as the same account as any other, so a label can't be shared by accident.

The helper's automatic labels (keystand-<project>-<date>; keyrack-/keygal- before the renames) may look key-shaped to the secret check; they
can still be used to *pick* a key that already has them, but a new label must pass `check`.

Renaming (`keystand-py label`) changes only the ledger. The key's name on the website stays what it was
when it was made; it is kept as `siteLabel` because revoke/match find rows by it (revoke.rowText).
No store stores the label (stores store id, site and perms metadata only), so there is nothing else to
update.
"""
import fnmatch
import re

from . import perms as _perms
from .base import valid

LIVE = ("active",)
ID_REF_RE = re.compile(r"^[0-9a-f]{4,12}$")


class LabelError(ValueError):
    pass


def check(label) -> str:
    """A new label (rename, mint, import): allowlist + not key-like + no email."""
    if not isinstance(label, str) or not valid("label", label):
        raise LabelError(f"invalid label {label!r}: letters, digits, . _ - (max 128 chars), starting with a "
                         "letter or digit, like prod or ci-runner")
    if _perms._looks_secret(label):
        raise LabelError("invalid label: it looks like a key or an email; use a short name like prod or ci-runner")
    return label


def shape_ok(label) -> bool:
    """Good enough to look a label up (existing labels may be the helper's automatic ones)."""
    return isinstance(label, str) and valid("label", label)


def is_live(e) -> bool:
    return isinstance(e, dict) and e.get("status") in LIVE


def same_account(a, b) -> bool:
    return a is None or b is None or a == b


def taken_by(entries, site, label, account=None, exclude=None):
    """The live key on this site (and account) that already has this label, or None."""
    for x in entries:
        if (is_live(x) and x.get("site") == site and x.get("label") == label and x.get("id") != exclude
                and same_account(x.get("account"), account)):
            return x
    return None


def resolve_id(entries, ref):
    """(entry, None) for an exact id or a unique prefix (4-12 hex chars); else (None, problem, hits)."""
    if not isinstance(ref, str) or not ID_REF_RE.fullmatch(ref):
        return None, f"{ref!r} isn't a key id (4-12 hex characters; see `keystand-py list`)", []
    hits = [x for x in entries if isinstance(x, dict) and str(x.get("id", "")).startswith(ref)]
    exact = [x for x in hits if x.get("id") == ref]
    if exact:
        return exact[0], None, exact
    if not hits:
        return None, f"no key {ref} in the ledger (keystand-py list)", []
    if len(hits) > 1:
        return None, f"{len(hits)} keys start with {ref}; give more of the id", hits
    return hits[0], None, hits


def candidate(e) -> dict:
    """What an agent needs to choose a key (never a value)."""
    known = _perms.known(e)
    return {"key_id": e.get("id"), "label": e.get("label"), "site": e.get("site"), "account": e.get("account"),
            "status": e.get("status"), "hint": e.get("hint"), "createdAt": e.get("createdAt"),
            "perms": e.get("perms") if known else None, "scope": e.get("scope") if known else None}


def describe(c) -> str:
    """One line for a candidate (stderr listings)."""
    return (f"{c.get('key_id')}  {c.get('label') or '(no label)':<28} {c.get('account') or '-':<24} "
            f"[{_perms.describe(c) if c.get('perms') is not None or c.get('scope') is not None else 'perms ?'}]")


def how_to_choose(site) -> str:
    return (f"say which: keystand-py get {site} --id <key_id>, or --label <label>, or narrow it with --perm/--scope "
            f"(keystand-py list --json shows them)")


def glob(entries, pattern):
    """Entries whose label matches a shell glob (case-sensitive; '*' also matches unlabelled keys)."""
    return [e for e in entries if fnmatch.fnmatchcase(e.get("label") or "", pattern)]


def site_label(e):
    """The key's name on the website (row matching for revoke/match): kept across ledger renames."""
    return e.get("siteLabel") or e.get("label")
