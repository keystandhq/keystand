"""Key facts: what travels with a key in a vault item so other machines can list, check and adopt it
(docs/multi-machine.md). Pure functions only (no I/O), so the Deno port is a straight translation.

- `build(entry)` turns a ledger row into the `keystand_*` fields, built from an ALLOWLIST: each field is computed
  from one named ledger field and validated; nothing is copied from the row wholesale.
- `parse(raw)` validates facts read back from a store (types, lengths, allowlisted states/sources/events, dates)
  and drops everything else.
- Never in facts: a key value, its hint or masked display, sha256/fingerprint, siteRecord/row identity (only the
  site's own key id, as a hint for `match --pick`, never consent to revoke), file paths or page text.

Facts are data: they fill `list`, start an `adopt`, and pre-select a row for a human. They never authorise a revoke.
"""
import datetime
import re
import socket

from . import perms as _perms
from .base import valid

PREFIX = "keystand_"
FIELDS = ("keystand_id", "keystand_site", "keystand_account", "keystand_label", "keystand_site_key_id",
          "keystand_created", "keystand_expires", "keystand_state", "keystand_perms", "keystand_source",
          "keystand_made_on", "keystand_delivered", "keystand_minting", "keystand_history", "keystand_updated")
STATES = ("live", "expiring", "invalid", "rotating", "revoked")
SOURCES = ("site", "discovered", "imported", "pasted")
EVENTS = ("minted", "discovered", "imported", "pasted", "adopted", "delivered", "state changed", "expiring",
          "row confirmed", "rotated", "revoked", "label renamed",
          "signin", "terms accepted", "consent accepted",   # agent sign-in (kgstores/signin.py)
          "mint approved by setting", "revoke approved by setting")   # approvals a setting gave (docs/settings.md)
HISTORY_KEEP = 10            # the vault keeps the last 10 events; the ledger keeps all
MINTING_FRESH = 600          # seconds: a minting marker older than this is stale and ignored
EXPIRING_DAYS = 14           # same window as `list`'s "expiring soon"
MARKER_ID = "000000000000"   # the per-site minting-marker item (keystand/<site>/000000000000); never a real key id
MARKER_VALUE = "keystand-minting-marker"   # what the marker item holds instead of a key

MACHINE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
SITE_KEY_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?$")
DETAIL_RE = re.compile(r"^[A-Za-z0-9 ._:@,()/+=>#-]{0,160}$")
DELIVERED_RE = re.compile(r"^[a-z][a-z0-9-]{0,31}(:[A-Za-z0-9][A-Za-z0-9_./@-]{0,127})?$")
HISTORY_LINE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})  ([A-Za-z0-9][A-Za-z0-9._-]{0,62})  (.+)$")
MAX_DELIVERED = 16
MAX_VALUE = 512              # Vault custom_metadata's limit; every store's own limit is applied by its writer
SPLIT_RE = re.compile(r"[\s\-_,:/.@()=+>#|;]+")
VIA_RE = re.compile(r"^(site|env|keychain|import|paste|vault:[a-z][a-z0-9-]{0,31})$")


# ---------------------------------------------------------------- small checks
def keylike(v) -> bool:
    """A token of 20+ characters mixing letters and digits looks like (part of) a key. Separators split tokens,
    so automatic labels (keystand-proj-2026-12-06) and uuids pass, and a real key (or a long slice of one) doesn't."""
    if not isinstance(v, str):
        return False
    if _perms.KEYLIKE_RE.search(v.replace("-", " ").replace("_", " ")):
        return True
    for t in SPLIT_RE.split(v):
        if len(t) >= 20 and re.search(r"\d", t) and re.search(r"[A-Za-z]", t):
            return True
    return False


def pathlike(v) -> bool:
    return isinstance(v, str) and bool(re.search(r"(^|[\s\"'=])(/Users/|/home/|/private/|/tmp/|/var/|[A-Za-z]:\\|~/)", v))


def safe_text(v, rule=None, max_len=MAX_VALUE) -> bool:
    return (isinstance(v, str) and 0 < len(v) <= max_len and "\n" not in v and "\r" not in v and not keylike(v)
            and not pathlike(v) and (rule is None or bool(rule.fullmatch(v))))


def date_ok(v) -> bool:
    if not isinstance(v, str) or not DATE_RE.fullmatch(v):
        return False
    try:
        datetime.date.fromisoformat(v)
        return True
    except ValueError:
        return False


def parse_time(v):
    """An aware datetime from an ISO time we wrote (Z or an offset; none = UTC), else None."""
    if not isinstance(v, str) or not TIME_RE.fullmatch(v):
        return None
    try:
        t = datetime.datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=datetime.timezone.utc)


def iso(t) -> str:
    return t.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utcnow():
    return datetime.datetime.now(datetime.timezone.utc)


def _date_of(v):
    """YYYY-MM-DD from a date or ISO time string we recorded, else None."""
    if not isinstance(v, str):
        return None
    d = v[:10]
    return d if date_ok(d) else None


# ---------------------------------------------------------------- machine label
def clean_machine(name):
    """A machine label from free text (a hostname): letters, digits, . _ -; None if nothing usable is left."""
    if not isinstance(name, str):
        return None
    s = re.sub(r"[^A-Za-z0-9._-]+", "-", name.split(".")[0]).strip("-._")[:63]
    return s if s and MACHINE_RE.fullmatch(s) and not keylike(s) else None


def machine_label(cfg_data=None, hostname=None) -> str:
    """The global config's `machine_label` (validated), else this machine's short hostname, else "machine"."""
    v = (cfg_data or {}).get("machine_label")
    if isinstance(v, str) and MACHINE_RE.fullmatch(v) and not keylike(v):
        return v
    try:
        h = hostname if hostname is not None else socket.gethostname()
    except OSError:
        h = None
    return clean_machine(h) or "machine"


# ---------------------------------------------------------------- ledger -> facts
def state_of(e, today=None):
    """The shared state of a ledger row: live | expiring | invalid | rotating | revoked, or None (pending, orphan…)."""
    st = (e or {}).get("status")
    if st in ("revoked", "revoked-on-site", "gone"):
        return "revoked"
    if st == "retiring":
        return "rotating"
    if st == "invalid" or (st == "active" and e.get("validity") == "invalid"):
        return "invalid"
    if st == "elsewhere":   # imported from another machine's export: what that machine said
        s = e.get("sharedState")
        return s if s in STATES else None
    if st != "active":
        return None
    until = _date_of(e.get("validUntil"))
    if until:
        today = today or utcnow().date()
        if (datetime.date.fromisoformat(until) - today).days <= EXPIRING_DAYS:
            return "expiring"
    return "live"


def source_of(e):
    """How the key first entered Keystand (shared): site | discovered | imported | pasted, or None."""
    s = (e or {}).get("sharedSource")
    if s in SOURCES:
        return s
    if (e or {}).get("origin") == "discovered" or (e or {}).get("valueKnown") is False:
        return "discovered"
    return {"extension": "site", "derived": "site", "cloudflare": "site", "import": "imported",
            "manual": "pasted", "paste": "pasted"}.get((e or {}).get("source"))


def via_of(e):
    """How THIS machine got its copy (local only, never written to a vault)."""
    v = (e or {}).get("via")
    if isinstance(v, str) and VIA_RE.fullmatch(v):
        return v
    s = (e or {}).get("source") or ""
    if s.startswith("adopted:"):
        n = s.split(":", 1)[1]
        return "keychain" if n in ("keychain", "secret-tool") else f"vault:{n}" if re.fullmatch(r"[a-z][a-z0-9-]{0,31}", n) else None
    return {"extension": "site", "derived": "site", "import": "import", "manual": "paste"}.get(s)


def delivered_of(pointers, extra=()):
    """'store:name' for every place the key went (store kinds and names only, never paths or locations)."""
    out = []
    for store, name in [(p.get("store"), p.get("name")) for p in pointers or [] if isinstance(p, dict)] + list(extra):
        item = f"{store}:{name}" if name else f"{store}"
        if isinstance(store, str) and safe_text(item, DELIVERED_RE) and item not in out:
            out.append(item)
    return out[:MAX_DELIVERED]


def history_line(ev):
    """One event as the vault shows it: '2026-12-06  laptop  minted from groq …', or None if it isn't valid."""
    if not isinstance(ev, dict):
        return None
    d, m, kind, det = _date_of(ev.get("at")), ev.get("machine"), ev.get("event"), ev.get("detail")
    if not d or not (isinstance(m, str) and MACHINE_RE.fullmatch(m)) or kind not in EVENTS:
        return None
    line = f"{d}  {m}  {kind}" + (f" {det}" if det and safe_text(det, DETAIL_RE) else "")
    return line if safe_text(line, max_len=220) else None


def history_lines(e, keep=HISTORY_KEEP):
    lines = [x for x in (history_line(ev) for ev in (e or {}).get("history") or []) if x]
    return lines[-keep:] if keep else lines


def build(e, *, now=None, extra_delivered=(), minting=None, today=None) -> dict:
    """The facts for a ledger row, field by field from the allowlist. Values that fail their check are left out."""
    e = e or {}
    f = {}

    def put(field, value, ok):
        if value is not None and ok(value):
            f[field] = value

    put("keystand_id", e.get("id"), lambda v: valid("key_id", v))
    put("keystand_site", e.get("site"), lambda v: valid("site", v))
    put("keystand_account", e.get("account"), lambda v: valid("account", v) and not keylike(v))
    put("keystand_label", e.get("label"), lambda v: valid("label", v) and not keylike(v))
    sr = e.get("siteRecord") if isinstance(e.get("siteRecord"), dict) else {}
    put("keystand_site_key_id", sr.get("siteKeyId") or e.get("siteKeyIdHint"), lambda v: safe_text(v, SITE_KEY_ID_RE))
    put("keystand_created", _date_of(e.get("createdAt")), date_ok)
    put("keystand_expires", _date_of(e.get("validUntil")), date_ok)
    put("keystand_state", state_of(e, today), lambda v: v in STATES)
    if _perms.known(e):
        try:
            put("keystand_perms", _perms.encode(*_perms.of(e)), lambda v: _perms.decode(v) is not None and len(v) <= MAX_VALUE)
        except _perms.PermsError:
            pass
    put("keystand_source", source_of(e), lambda v: v in SOURCES)
    put("keystand_made_on", e.get("madeOn"), lambda v: safe_text(v, MACHINE_RE))
    dl = delivered_of(e.get("pointers"), extra_delivered)
    if dl:
        f["keystand_delivered"] = ", ".join(dl)
    put("keystand_minting", minting, minting_ok)
    h = history_lines(e)
    if h:
        f["keystand_history"] = h
    f["keystand_updated"] = iso(now or utcnow())
    return f


def same(a, b) -> bool:
    """Two facts dicts say the same thing (the write time aside)."""
    strip = lambda d: {k: v for k, v in (d or {}).items() if k != "keystand_updated"}   # noqa: E731
    return strip(a) == strip(b)


# ---------------------------------------------------------------- facts read back
def minting_ok(v) -> bool:
    if not safe_text(v, max_len=100):
        return False
    m, _, t = v.partition(" ")
    return bool(MACHINE_RE.fullmatch(m)) and parse_time(t) is not None


def _history_in(v):
    if isinstance(v, str):
        v = v.split("\n")
    if not isinstance(v, list):
        return None
    out = []
    for line in v[-HISTORY_KEEP:]:
        if not isinstance(line, str):
            continue
        m = HISTORY_LINE_RE.fullmatch(line)
        if not m or not date_ok(m.group(1)) or not safe_text(line, max_len=220):
            continue
        rest = m.group(3)
        kind = next((k for k in sorted(EVENTS, key=len, reverse=True) if rest == k or rest.startswith(k + " ")), None)
        if kind and (rest == kind or DETAIL_RE.fullmatch(rest[len(kind) + 1:])):
            out.append(line)
    return out or None


CHECKS = {
    "keystand_id": lambda v: valid("key_id", v),
    "keystand_site": lambda v: valid("site", v),
    "keystand_account": lambda v: valid("account", v) and not keylike(v),
    "keystand_label": lambda v: valid("label", v) and not keylike(v),
    "keystand_site_key_id": lambda v: safe_text(v, SITE_KEY_ID_RE),
    "keystand_created": date_ok,
    "keystand_expires": date_ok,
    "keystand_state": lambda v: v in STATES,
    "keystand_perms": lambda v: len(v) <= MAX_VALUE and _perms.decode(v) is not None,
    "keystand_source": lambda v: v in SOURCES,
    "keystand_made_on": lambda v: safe_text(v, MACHINE_RE),
    "keystand_delivered": lambda v: len(v) <= MAX_VALUE and all(safe_text(x, DELIVERED_RE) for x in v.split(", ")),
    "keystand_minting": minting_ok,
    "keystand_updated": lambda v: parse_time(v) is not None,
}


def parse(raw):
    """Validated facts from what a store gave back ({field: str}, history as a list or newline-joined text).
    Unknown fields, wrong types, bad values and anything key-like are dropped. None without a valid id and site."""
    if not isinstance(raw, dict):
        return None
    out = {}
    for k, check in CHECKS.items():
        v = raw.get(k)
        if isinstance(v, str) and 0 < len(v) <= MAX_VALUE and not keylike(v) and not pathlike(v):
            try:
                if check(v):
                    out[k] = v
            except (ValueError, TypeError):
                pass
    h = _history_in(raw.get("keystand_history"))
    if h:
        out["keystand_history"] = h
    if "keystand_id" not in out or "keystand_site" not in out:
        return None
    return out


def minting_of(facts, me=None, now=None):
    """(machine, started) of a FRESH minting marker another machine wrote, else None. Stale (10+ minutes) and our
    own markers are ignored; a marker up to a minute in the future (clock skew) counts as fresh."""
    v = (facts or {}).get("keystand_minting")
    if not isinstance(v, str) or not minting_ok(v):
        return None
    m, _, t = v.partition(" ")
    started = parse_time(t)
    age = ((now or utcnow()) - started).total_seconds()
    if m == me or age >= MINTING_FRESH or age < -60:
        return None
    return m, started


def minting_value(me, now=None) -> str:
    return f"{me} {iso(now or utcnow())}"


# ---------------------------------------------------------------- history (ledger side)
def event(e, machine, kind, detail=None, at=None) -> dict:
    """Append one event to e["history"] (the ledger keeps all). The detail is dropped unless it is plain text."""
    if kind not in EVENTS:
        raise ValueError(f"unknown event {kind!r}")
    ev = {"at": at or iso(utcnow()), "machine": machine if isinstance(machine, str) and MACHINE_RE.fullmatch(machine)
          else "machine", "event": kind}
    if detail and safe_text(detail, DETAIL_RE):
        ev["detail"] = detail
    e.setdefault("history", []).append(ev)
    return ev


def events_from_lines(lines):
    """Ledger events from vault history lines (adopt/import keep what other machines did)."""
    out = []
    for line in lines or []:
        m = HISTORY_LINE_RE.fullmatch(line) if isinstance(line, str) else None
        if not m:
            continue
        rest = m.group(3)
        kind = next((k for k in sorted(EVENTS, key=len, reverse=True) if rest == k or rest.startswith(k + " ")), None)
        if not kind:
            continue
        ev = {"at": m.group(1), "machine": m.group(2), "event": kind}
        det = rest[len(kind) + 1:]
        if det and safe_text(det, DETAIL_RE):
            ev["detail"] = det
        out.append(ev)
    return out


def detail(*parts) -> str:
    """Join safe parts into an event detail; parts that aren't plain text are skipped."""
    out = " ".join(p for p in parts if isinstance(p, str) and p and safe_text(p, DETAIL_RE))
    return out[:160]


# ---------------------------------------------------------------- the row gate (facts never authorise a revoke)
def needs_row_confirm(e) -> bool:
    """A row this machine got from a vault (or an export) has no verified row identity of its own: rotate/revoke
    need a human's `match --pick` first. Facts (even keystand_site_key_id) never count."""
    via = via_of(e) or ""
    if not (via.startswith("vault:") or (e or {}).get("status") == "elsewhere"):
        return False
    sr = (e or {}).get("siteRecord") if isinstance((e or {}).get("siteRecord"), dict) else {}
    return not ("human-pick" in str(sr.get("matchedBy") or "") and sr.get("confidence") in ("certain", "strong")
                and sr.get("rowBy"))


# ---------------------------------------------------------------- facts -> ledger row (adopt / import)
STATUS_OF_STATE = {"live": "active", "expiring": "active", "invalid": "invalid", "revoked": "revoked"}


def row_from_facts(f, *, via, machine, at=None):
    """A ledger row from validated facts, with NO row identity (no siteRecord) and no value fields; the caller adds
    sha256/hint after reading and verifying the value. `rotating` keys are left to the machine rotating them."""
    st = f.get("keystand_state")
    e = {"id": f["keystand_id"], "site": f["keystand_site"], "status": STATUS_OF_STATE.get(st, "active"),
         "label": f.get("keystand_label"), "account": f.get("keystand_account"), "profile": None,
         "createdAt": (f.get("keystand_created") + "T00:00:00+00:00") if f.get("keystand_created") else (at or iso(utcnow())),
         "v": 2, "pointers": [], "pending": [], "via": via}
    if f.get("keystand_expires"):
        e["validUntil"] = f["keystand_expires"]
    if f.get("keystand_source"):
        e["sharedSource"] = f["keystand_source"]
    if f.get("keystand_made_on"):
        e["madeOn"] = f["keystand_made_on"]
    if f.get("keystand_site_key_id"):
        e["siteKeyIdHint"] = f["keystand_site_key_id"]   # pre-selects a row for match --pick; never a row identity
    if f.get("keystand_perms"):
        d = _perms.decode(f["keystand_perms"])
        if d:
            _perms.set_on(e, d[0], d[1], source="import", at=at or iso(utcnow()))
    e["history"] = events_from_lines(f.get("keystand_history"))
    return e


# ---------------------------------------------------------------- store representations
OWN_FIELDS = ("keystand_id", "keystand_site", "keystand_perms")   # written at create by every marked store already


def flat(facts, *, max_len=MAX_VALUE, history=True, only=None, skip=()) -> dict:
    """{field: text} for stores with string fields: history newline-joined, oldest lines dropped to fit max_len;
    a value that doesn't fit is left out."""
    out = {}
    for k, v in (facts or {}).items():
        if k not in FIELDS or k in skip or (only and k not in only):
            continue
        if k == "keystand_history":
            if not history or not isinstance(v, list):
                continue
            lines = list(v)
            while lines and len("\n".join(lines).encode()) > max_len:
                lines.pop(0)
            if lines:
                out[k] = "\n".join(lines)
        elif isinstance(v, str) and len(v.encode()) <= max_len:
            out[k] = v
    return out


def is_fact_field(name) -> bool:
    return name in FIELDS
