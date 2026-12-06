"""Which Chrome profile is signed in to which site, and as which site account.

Pure functions over plain dicts (the helper and the CLI own the file I/O and the lock), so the
routing rules can be tested without a browser.

~/.keystand/sites.json (keystand.sites/1):
  {"schema": "keystand.sites/1",
   "profiles": {"<chrome profile email>": {"firstSeen": iso, "lastSeen": iso}},
   "sites":    {"<site>": [{"profile", "account", "state", "checkedAt", "source"}]}}
state is signed-in | signed-out | unknown; source is scan | mint | manual.

~/.keystand/profiles.json ({site: profile}) is hand-written and stays authoritative: it is read as
"manual" entries, never rewritten by a scan, and only `keystand-py profiles set|unset` edits it.
Nothing here holds a cookie, a key or a page URL.
"""
import datetime

SCHEMA = "keystand.sites/1"
STATES = ("signed-in", "signed-out", "unknown")
SOURCES = ("scan", "mint", "manual")
FMT = "%Y-%m-%dT%H:%M:%SZ"


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime(FMT)


def _parse(iso):
    try:
        return datetime.datetime.strptime(iso, FMT).replace(tzinfo=datetime.timezone.utc)
    except (TypeError, ValueError):
        return None


def age_seconds(iso, at=None):
    t = _parse(iso)
    if t is None:
        return None
    ref = _parse(at) if at else datetime.datetime.now(datetime.timezone.utc)
    return max(0, int((ref - t).total_seconds()))


def age_text(secs) -> str:
    if secs is None:
        return "-"
    for n, unit in ((86400, "d"), (3600, "h"), (60, "m")):
        if secs >= n:
            return f"{secs // n}{unit} ago"
    return "just now"


def empty() -> dict:
    return {"schema": SCHEMA, "profiles": {}, "sites": {}}


def _row(x):
    if not isinstance(x, dict) or not isinstance(x.get("profile"), str) or not x["profile"]:
        return None
    acct = x.get("account")
    return {"profile": x["profile"], "account": acct if isinstance(acct, str) and acct else None,
            "state": x.get("state") if x.get("state") in STATES else "unknown",
            "checkedAt": x.get("checkedAt") if isinstance(x.get("checkedAt"), str) else None,
            "source": x.get("source") if x.get("source") in SOURCES else "scan"}


def normalize(raw) -> dict:
    """Whatever was on disk -> a valid document. Accepts the wrapped form, a bare {site: [rows]}
    map, and a profiles.json-style {site: "profile"} map (kept as unknown-state manual rows)."""
    d = empty()
    if not isinstance(raw, dict):
        return d
    from .compat import schema_is
    wrapped = schema_is(raw.get("schema"), SCHEMA) or isinstance(raw.get("sites"), dict)
    sites = raw.get("sites") if wrapped else raw
    if wrapped and isinstance(raw.get("profiles"), dict):
        for p, v in raw["profiles"].items():
            if isinstance(p, str) and isinstance(v, dict):
                d["profiles"][p] = {"firstSeen": v.get("firstSeen"), "lastSeen": v.get("lastSeen")}
    for site, rows in (sites or {}).items():
        if not isinstance(site, str):
            continue
        if isinstance(rows, str):  # legacy {site: profile}
            rows = [{"profile": rows, "state": "unknown", "source": "manual"}]
        if isinstance(rows, list):
            good = [r for r in (_row(x) for x in rows) if r]
            if good:
                d["sites"][site] = good
    return d


def touch_profile(d, profile, at=None, min_gap=300):
    """Record that a Chrome profile polled. True if the document changed (a new profile, or lastSeen
    older than min_gap seconds), so the caller can skip a disk write."""
    if not profile or profile == "unknown":
        return False
    at = at or now()
    p = d["profiles"].get(profile)
    if p is None:
        d["profiles"][profile] = {"firstSeen": at, "lastSeen": at}
        return True
    age = age_seconds(p.get("lastSeen"), at)
    if age is None or age >= min_gap:
        p["lastSeen"] = at
        p.setdefault("firstSeen", at)
        return True
    return False


def record(d, site, profile, account, state, source, at=None):
    """Upsert the (site, profile) row. A mint keeps the earlier account if it didn't read one."""
    if not site or not profile or state not in STATES:
        return None
    rows = d["sites"].setdefault(site, [])
    prev = next((r for r in rows if r["profile"] == profile), None)
    if account is not None and not (isinstance(account, str) and 0 < len(account) <= 200):
        account = None
    if account is None and prev and source == "mint" and state == "signed-in":
        account = prev.get("account")
    new = {"profile": profile, "account": account, "state": state, "checkedAt": at or now(), "source": source}
    if prev:
        rows[rows.index(prev)] = new
    else:
        rows.append(new)
    return new


def _same(a, b):
    return bool(a) and bool(b) and a.strip().lower() == b.strip().lower()


def match_profile(want, live):
    """Profiles in `live` that `want` names: an exact email first, else any substring."""
    w = (want or "").lower()
    exact = [p for p in live if p.lower() == w]
    return exact or [p for p in live if w in p.lower()]


def rows_for(d, manual, site=None):
    """The table: every stored row plus the manual mapping, as
    {site, profile, account, state, checkedAt, source, via}. A manual pair shows source "manual"
    (via = how its state was last learned)."""
    out = []
    sites = sorted({*d["sites"], *manual}) if site is None else [site]
    for s in sites:
        mp = manual.get(s)
        seen_manual = False
        for r in d["sites"].get(s, []):
            r = dict(r, site=s, via=r["source"])
            if mp and r["profile"] == mp:
                r["source"], seen_manual = "manual", True
            out.append(r)
        if mp and not seen_manual:
            out.append({"site": s, "profile": mp, "account": None, "state": "unknown", "checkedAt": None,
                        "source": "manual", "via": None})
    cols = ("site", "profile", "account", "state", "checkedAt", "source", "via")
    return [{k: r.get(k) for k in cols} for r in sorted(out, key=lambda r: (r["site"], r["profile"]))]


def _fmt(p, row):
    return f"{p} (as {row['account']})" if row and row.get("account") else p


def _ambiguous(site, profiles, for_site):
    return (f"several Chrome profiles are signed in to {site}: {', '.join(_fmt(p, for_site.get(p)) for p in profiles)}. "
            f"Choose one with --profile <email>, or --account <{site} login>, "
            f"or save a default: keystand-py profiles set {site} <profile>.")


def route(d, manual, want, site, account, live):
    """Which connected profile runs a job. Never guesses.
    -> {"target": email|None, "error": str|None, "kind": str|None, "candidates": [{profile, account}]}
    kinds: no-match (--profile names none or several), ambiguous (several signed in), none-signed-in,
    no-account (--account matches no signed-in profile). target None with no error = nobody connected."""
    live = list(live)
    for_site = {r["profile"]: r for r in d["sites"].get(site, [])} if site else {}

    def out(target=None, error=None, kind=None, cands=()):
        return {"target": target, "error": error, "kind": kind,
                "candidates": [{"profile": p, "account": (for_site.get(p) or {}).get("account")} for p in cands]}

    def state(p):
        return (for_site.get(p) or {}).get("state")
    pool = live
    if want:
        hits = match_profile(want, live)
        if len(hits) != 1:
            return out(error=f"no single connected Chrome profile matches '{want}' (connected: {', '.join(live) or 'none'})",
                       kind="no-match", cands=hits)
        if not account:
            return out(hits[0])
        pool = hits
    if account:
        if not site:
            return out(error="--account needs a site", kind="no-account")
        ok = [p for p in pool if state(p) == "signed-in" and _same(for_site[p].get("account"), account)]
        if len(ok) == 1:
            return out(ok[0])
        if len(ok) > 1:
            return out(error=_ambiguous(site, ok, for_site), kind="ambiguous", cands=ok)
        known = [_fmt(p, for_site[p]) for p in pool if state(p) == "signed-in"]
        return out(error=f"no connected Chrome profile is known to be signed in to {site} as '{account}'"
                         + (f" (signed in: {', '.join(known)})" if known else "")
                         + f". Run `keystand-py profiles scan {site}` to refresh, or pass --profile.", kind="no-account", cands=pool)
    mp = manual.get(site) if site else None
    if mp:
        hit = match_profile(mp, live)
        if len(hit) == 1:
            return out(hit[0])
    if not live:
        return out()
    if not site:
        if len(live) > 1:
            return out(error=f"Keystand is running in several Chrome profiles ({', '.join(live)}). "
                             "Pass --profile <email> or set KEYSTAND_PROFILE.", kind="none-signed-in", cands=live)
        return out(live[0])
    signed = [p for p in live if state(p) == "signed-in"]
    if len(signed) == 1:
        return out(signed[0])
    if len(signed) > 1:
        return out(error=_ambiguous(site, signed, for_site), kind="ambiguous", cands=signed)
    if len(live) == 1:
        return out(live[0])
    maybe = [p for p in live if state(p) != "signed-out"]
    if len(maybe) == 1:
        return out(maybe[0])
    return out(error=f"no connected Chrome profile is known to be signed in to {site} (several Chrome profiles are connected: "
                     f"{', '.join(live)}). Sign in to {site} in one of them, then `keystand-py profiles scan {site}`; "
                     f"or pass --profile <email>, or save a default: keystand-py profiles set {site} <profile>.",
               kind="none-signed-in", cands=live)
