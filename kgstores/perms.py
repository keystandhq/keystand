"""Permissions and scope of a key: what the user / recipe / import *recorded*, never verified with the site.

Ledger fields (metadata only, no secrets, no paths):
  "perms":       sorted list of short strings, e.g. ["r2:read", "zone:dns:edit"]   (missing = unknown)
  "scope":       {"bucket": "media", "project": "myapp", ...}                  (missing = unknown)
  "permsSource": "recipe" | "user" | "import" | "site" | "cloudflare-api" (read back from the site's API)
  "permsAt":     ISO time they were recorded

Matching (`keystand-py get <site> --perm ... --scope k=v`): a key qualifies when every requested perm is
granted and every requested scope pair is equal. A granted perm grants a requested one when they are
equal, or when both have the same number of `:` segments (two or more) and each granted segment is
the same or `*` ("r2:*" grants "r2:read"; "r2:*" doesn't grant "r2:bucket:read"). A bare "*" or
"admin" grants only itself: there is no implied hierarchy. A scope value "*" on the key matches any
requested value for that name.
"""
import base64
import re

PERM_RE = re.compile(r"^[a-z0-9*][a-z0-9:._*-]{0,63}$")
SCOPE_KEY_RE = re.compile(r"^[a-z][a-z0-9_.-]{0,31}$")
SCOPE_VAL_RE = re.compile(r"^[a-z0-9*][a-z0-9:._*-]{0,63}$")
# Same shape as keystand-py's KEY_RE: a long run of letters+digits with no separators looks like a key.
KEYLIKE_RE = re.compile(r"(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}")
MAX_PERMS = 32
MAX_SCOPE = 12
SOURCES = ("recipe", "user", "import", "site", "cloudflare-api")   # cloudflare-api: read back from Cloudflare


class PermsError(ValueError):
    pass


def _looks_secret(v: str) -> bool:
    return bool(KEYLIKE_RE.search(v)) or "@" in v


def check_perm(p) -> str:
    if not isinstance(p, str) or not PERM_RE.fullmatch(p) or "::" in p or p.endswith(":") or _looks_secret(p):
        raise PermsError(f"invalid permission {p!r}: lowercase a-z 0-9 : . _ * - (max 64 chars), like r2:read")
    return p


def check_perms(perms) -> list:
    if not isinstance(perms, (list, tuple)):
        raise PermsError("perms must be a list of strings")
    out = sorted({check_perm(p) for p in perms})
    if len(out) > MAX_PERMS:
        raise PermsError(f"at most {MAX_PERMS} permissions per key")
    return out


def check_scope(scope) -> dict:
    if not isinstance(scope, dict):
        raise PermsError("scope must be an object of name -> value")
    if len(scope) > MAX_SCOPE:
        raise PermsError(f"at most {MAX_SCOPE} scope entries per key")
    for k, v in scope.items():
        if not isinstance(k, str) or not SCOPE_KEY_RE.fullmatch(k):
            raise PermsError(f"invalid scope name {k!r}: lowercase a-z 0-9 _ . - (max 32 chars), like bucket")
        if not isinstance(v, str) or not SCOPE_VAL_RE.fullmatch(v) or _looks_secret(v):
            raise PermsError(f"invalid scope value for {k}: lowercase a-z 0-9 : . _ * - (max 64 chars); "
                             "a name or short id, never a key, token or email")
    return {k: scope[k] for k in sorted(scope)}


def parse_perms(values) -> list:
    """['r2:read,r2:write', 'admin'] (repeatable, comma lists) -> checked sorted list."""
    out = []
    for v in values or []:
        out += [x.strip() for x in str(v).split(",") if x.strip()]
    return check_perms(out)


def parse_scope(values) -> dict:
    """['bucket=media', 'account=main,zone=example.com'] -> checked dict."""
    out = {}
    for v in values or []:
        for part in str(v).split(","):
            part = part.strip()
            if not part:
                continue
            if "=" not in part:
                raise PermsError(f"scope needs name=value, got {part!r}")
            k, _, val = part.partition("=")
            out[k.strip()] = val.strip()
    return check_scope(out)


def known(e) -> bool:
    """Has anyone recorded perms or scope for this ledger entry?"""
    return isinstance(e, dict) and ("perms" in e or "scope" in e)


def of(e):
    """(perms list, scope dict) of a ledger entry; missing (old ledgers) = empty."""
    p = e.get("perms") if isinstance(e, dict) else None
    s = e.get("scope") if isinstance(e, dict) else None
    return (list(p) if isinstance(p, list) else []), (dict(s) if isinstance(s, dict) else {})


def grants(have: str, want: str) -> bool:
    if have == want:
        return True
    hs, ws = have.split(":"), want.split(":")
    if len(hs) < 2 or len(hs) != len(ws) or "*" not in hs:
        return False
    return all(h == w or h == "*" for h, w in zip(hs, ws))


def missing(e, want_perms=(), want_scope=None) -> list:
    """What this entry lacks for the request: ['r2:write', 'bucket=media'] (empty = it matches)."""
    perms, scope = of(e)
    out = [w for w in want_perms or () if not any(grants(h, w) for h in perms)]
    for k, v in (want_scope or {}).items():
        if scope.get(k) not in (v, "*"):
            out.append(f"{k}={v}")
    return out


def allowed_of(recipe):
    """The recipe's `permsAllowed` (engine 8: the only checkbox labels its checkPerms step may tick), checked;
    None when it has none (or an invalid one: then nothing may be chosen)."""
    pa = (recipe or {}).get("permsAllowed") if isinstance(recipe, dict) else None
    if not (isinstance(pa, list) and pa and all(isinstance(x, str) and "*" not in x for x in pa)):
        return None
    try:
        return check_perms(pa)
    except PermsError:
        return None


def matches(e, want_perms=(), want_scope=None) -> bool:
    return not missing(e, want_perms, want_scope)


def set_on(e, perms=None, scope=None, source="user", at=None):
    """Write checked perms/scope onto a ledger entry (either may be None = leave as is)."""
    if perms is not None:
        e["perms"] = check_perms(perms)
    if scope is not None:
        e["scope"] = check_scope(scope)
    if perms is not None or scope is not None:
        if source not in SOURCES:
            raise PermsError(f"permsSource must be one of {', '.join(SOURCES)}")
        e["permsSource"] = source
        if at:
            e["permsAt"] = at
    return e


def validate_entry(e):
    """Belt and braces before the ledger is written: perms/scope present must be valid."""
    if "perms" in e:
        check_perms(e["perms"])
    if "scope" in e:
        check_scope(e["scope"])
    if "permsSource" in e and e["permsSource"] not in SOURCES:
        raise PermsError("invalid permsSource")


def describe(e, unknown="perms ?") -> str:
    """Compact one-liner for `keystand-py list`: 'r2:read,r2:write bucket=media' / 'perms ?'."""
    if not known(e):
        return unknown
    perms, scope = of(e)
    s = ",".join(perms) or "(none)"
    if scope:
        s += " " + ",".join(f"{k}={v}" for k, v in scope.items())
    return s


def why_none(site, entries, want_perms=(), want_scope=None) -> str:
    """'2 cloudflare keys exist but none has r2:write on bucket=media' (or '' when nothing exists)."""
    if not entries:
        return ""
    need = ",".join(want_perms or ())
    on = ",".join(f"{k}={v}" for k, v in (want_scope or {}).items())
    what = (need + (f" on {on}" if on else "")) if need else (on or "the requested scope")
    unknown = sum(1 for x in entries if not known(x))
    n = len(entries)
    tail = f" ({unknown} with no perms recorded: `keystand-py perms <id> --set ...`)" if unknown else ""
    return f"{n} {site} key{'s' if n != 1 else ''} exist{'s' if n == 1 else ''} but none has {what}{tail}"


# ---------- portable encoding for store metadata (adoption on another machine) ----------
def encode(perms, scope) -> str:
    """'r2:read,r2:write;bucket=media' (both parts checked). Empty string when nothing is known."""
    perms, scope = check_perms(perms or []), check_scope(scope or {})
    return ",".join(perms) + ";" + ",".join(f"{k}={v}" for k, v in scope.items())


def encode_b32(perms, scope) -> str:
    """For stores whose label/tag values only allow [a-z0-9_-] (GCP) or no '*' ',' ';' (AWS):
    'b32-' + lowercase unpadded base32 of encode()."""
    return "b32-" + base64.b32encode(encode(perms, scope).encode()).decode().rstrip("=").lower()


def decode(s):
    """(perms, scope) from encode()/encode_b32() output; None if it isn't valid."""
    if not isinstance(s, str) or len(s) > 1024:
        return None
    try:
        if s.startswith("b32-"):
            raw = s[4:].upper()
            s = base64.b32decode(raw + "=" * (-len(raw) % 8)).decode()
        p, sep, sc = s.partition(";")
        if not sep:
            return None
        perms = check_perms([x for x in p.split(",") if x])
        scope = {}
        for part in [x for x in sc.split(",") if x]:
            k, eq, v = part.partition("=")
            if not eq:
                return None
            scope[k] = v
        return perms, check_scope(scope)
    except (ValueError, PermsError, UnicodeDecodeError):
        return None
