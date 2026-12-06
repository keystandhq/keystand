"""Several machines (docs/multi-machine.md): keys this machine knows only from vault facts, `adopt --from <store>`,
`check` of vault-only keys, `facts export/import` and the pure rules of `match --pick`.

Values are read only to verify an item's id (sha256(value)[:12]) and, for adopt/check, kept in memory. Nothing
here prints, logs or writes a value; facts are validated with kgstores.facts.parse before use and never authorise
a revoke (rows made here carry no siteRecord).
"""
import json
import os
from pathlib import Path

from . import facts as _facts
from . import fingerprint as _fp
from .base import InvalidIdent, NotSupported, Store, StoreError, now, valid

EXPORT_SCHEMA = "keystand.facts-export/1"
OLD_EXPORT_SCHEMAS = ("keystand.ledger-export/1",)   # written before the `ledger export` -> `facts export` rename
ADOPT_SCHEMA = "keystand.adopt/1"


# ---------------------------------------------------------------- which vaults
def vault_sources(fl):
    """Stores the global config uses (default, reuse_from, per-site, configured) that carry facts and can list every
    Keystand item. Doppler can't list (named after the env var), local and write-only stores carry no facts."""
    d = fl.cfg.data if hasattr(fl.cfg, "data") else {}
    names = list(d.get("default") or []) + list(d.get("reuse_from") or []) + list((d.get("stores") or {}).keys())
    for s in (d.get("sites") or {}).values():
        names += list((s or {}).get("stores") or [])
    out = []
    for n in names:
        cls = fl.registry.get(n)
        if cls and n not in out and cls.carries_facts() and cls.find_all is not Store.find_all:
            out.append(n)
    return out


def _local_ids(fl):
    return {x.get("id") for x in fl.ledger.load() if x.get("status") != "elsewhere"}


def vault_keys(fl, sources=None, include_known=False):
    """([{store, title, ptr, facts}], [{store, error}]) for every Keystand item with valid facts in these stores that
    this machine's ledger doesn't hold (include_known: those too). Marker items and items whose facts name another
    id are skipped. No value is read."""
    known = set() if include_known else _local_ids(fl)
    found, errors = [], []
    for name in sources if sources is not None else vault_sources(fl):
        try:
            s = fl.open_store(name)
            ptrs = s.find_all()
        except NotSupported:
            continue
        except (StoreError, InvalidIdent) as x:
            errors.append({"store": name, "error": getattr(x, "kind", "invalid"), "message": str(x)[:200]})
            continue
        for p in ptrs:
            kid = p.get("key_id")
            if kid == _facts.MARKER_ID or not valid("key_id", kid or "") or kid in known:
                continue
            try:
                f = _facts.parse(s.read_facts(p))
            except (StoreError, InvalidIdent) as x:
                errors.append({"store": name, "error": getattr(x, "kind", "invalid"), "message": str(x)[:200]})
                continue
            if not f or f.get("keystand_id") != kid or f.get("keystand_site") != p.get("site"):
                continue
            found.append({"store": name, "title": fl.registry[name].title, "ptr": fl._clean(p), "facts": f})
    return found, errors


def list_row(v) -> dict:
    """One `list` row for a key read from a vault (keystand.list/1 `fromVaults`)."""
    f = v["facts"]
    return {"id": f["keystand_id"], "site": f["keystand_site"], "label": f.get("keystand_label"),
            "account": f.get("keystand_account"), "state": f.get("keystand_state"),
            "createdAt": f.get("keystand_created"), "validUntil": f.get("keystand_expires"),
            "madeOn": f.get("keystand_made_on"), "source": f.get("keystand_source"),
            "delivered": f.get("keystand_delivered"), "updated": f.get("keystand_updated"),
            "readFrom": v["store"], "readFromTitle": v["title"]}


SOURCE_TEXT = {"site": "from the site", "discovered": "found on the site", "imported": "imported", "pasted": "pasted"}


def origin_text(made_on, source, via=None, titles=None) -> str:
    """'made on laptop from the site · this copy from 1Password' (empty when nothing is known)."""
    parts = []
    if made_on or source:
        parts.append(" ".join(x for x in (f"made on {made_on}" if made_on else "made", SOURCE_TEXT.get(source)) if x))
    if via:
        if via.startswith("vault:"):
            n = via.split(":", 1)[1]
            parts.append(f"this copy from {(titles or {}).get(n, n)}")
        else:
            parts.append({"site": "this copy from the site", "env": "this copy found in .env", "keychain":
                          "this copy found in the keychain", "import": "this copy imported",
                          "paste": "this copy pasted"}.get(via, f"this copy via {via}"))
    return " · ".join(p for p in parts if p and p != "made")


# ---------------------------------------------------------------- adopt --from <store>
def _verified_value(s, p):
    """The item's value if sha256(value)[:12] equals its id, else None (never returned to a caller that prints)."""
    v = s.read(p)
    return v if v.sha256()[:12] == p.get("key_id") else None


def adopt_from(fl, name, prefix_for=None):
    """Rebuild ledger rows from a vault's facts: no row identity (no siteRecord), via=vault:<store>, the shared
    source kept, the vault's history plus an `adopted` event. Rotating keys are left to the machine rotating them.
    Returns a keystand.adopt/1 dict (ids, sites and reasons only)."""
    from .flow import key_hint
    if name not in fl.registry or not fl.registry[name].carries_facts():
        return {"schema": ADOPT_SCHEMA, "status": "error", "store": name, "adopted": [], "skipped": [], "errors": [],
                "error": f"{name} doesn't carry key facts (vaults that do: op, bw, pass, vault, infisical, aws-sm, gcp-sm)"}
    found, errors = vault_keys(fl, [name])
    adopted, skipped = [], []
    s = fl.open_store(name)
    for v in found:
        f, p = v["facts"], v["ptr"]
        kid = f["keystand_id"]
        if f.get("keystand_state") == "rotating":
            skipped.append({"key_id": kid, "site": f["keystand_site"], "why": "being rotated on "
                            + (f.get("keystand_made_on") or "another machine") + "; adopt again when it's done"})
            continue
        try:
            secret = _verified_value(s, dict(p, key_id=kid))
        except (StoreError, InvalidIdent) as x:
            skipped.append({"key_id": kid, "site": f["keystand_site"], "why": f"couldn't read it ({getattr(x, 'kind', 'invalid')})"})
            continue
        if secret is None:
            skipped.append({"key_id": kid, "site": f["keystand_site"], "why": "the item's id doesn't match its value"})
            continue
        e = _facts.row_from_facts(f, via=f"vault:{name}", machine=fl.machine, at=now())
        prefix = (prefix_for(e["site"]) if prefix_for else "") or ""
        e.update(sha256=secret.sha256(), hint=key_hint(secret.reveal_str(), prefix), source=f"adopted:{name}",
                 pointers=[p])
        var = next((d.split(":", 1)[1] for d in (f.get("keystand_delivered") or "").split(", ")
                    if d.startswith(f"{name}:") and valid("var", d.split(":", 1)[1])), None)
        if var:
            e["var"] = var
        fpv = _fp.try_fingerprint(fl.home, secret)
        if fpv:
            e["fingerprint"] = fpv
        _facts.event(e, fl.machine, "adopted", _facts.detail("from", name,
                                                             f"(made on {f['keystand_made_on']})" if f.get("keystand_made_on") else None))
        with fl.ledger.edit() as entries:
            old = next((x for x in entries if x.get("id") == kid), None)
            if old and old.get("status") != "elsewhere":
                continue
            if old:   # a row from a facts export: keep its history, now with a copy on this machine
                e["history"] = (old.get("history") or []) + [h for h in e["history"] if h not in (old.get("history") or [])]
                entries.remove(old)
            entries.append(e)
        fl.refresh_facts(kid)   # the adopted event goes back to the vault (history)
        adopted.append({"key_id": kid, "site": e["site"], "label": e.get("label"), "account": e.get("account"),
                        "status": e["status"], "madeOn": e.get("madeOn")})
    status = "ok" if not errors else "partial"
    return {"schema": ADOPT_SCHEMA, "status": status, "store": name, "adopted": adopted, "skipped": skipped,
            "errors": errors, "notes": ["rows adopted from a vault have no row identity: the first rotate or revoke "
                                        "of each asks for `keystand-py match <id> --pick`"] if adopted else []}


# ---------------------------------------------------------------- check of vault-only keys
def check_vault(fl, check, recipe_for, site=None, clock=None):
    """Check keys known only from vault facts. Writes back only a key that works again (invalid -> live): `invalid`
    needs two unauthorised answers 10+ minutes apart, and this machine keeps no record between runs for a key it
    doesn't track (adopt it for that). Returns keystand.check/1 rows (never a value)."""
    rows = []
    found, errors = vault_keys(fl)
    for v in found:
        f, p = v["facts"], v["ptr"]
        if (site and f["keystand_site"] != site) or f.get("keystand_state") == "revoked":
            continue
        row = {"key_id": f["keystand_id"], "site": f["keystand_site"], "readFrom": v["store"],
               "checkedAt": _facts.iso(clock() if clock else _facts.utcnow()), "validUntil": f.get("keystand_expires")}
        s = fl.open_store(v["store"], scope=p.get("scope"))
        try:
            secret = _verified_value(s, dict(p, key_id=f["keystand_id"]))
        except (StoreError, InvalidIdent) as x:
            secret, row["why"] = None, f"couldn't read it ({getattr(x, 'kind', 'invalid')})"
        recipe = recipe_for(f["keystand_site"])
        if secret is None:
            ok = None
            row.setdefault("why", "the item's id doesn't match its value")
        elif not (recipe or {}).get("check"):
            ok, row["why"] = None, "the recipe has no check endpoint"
        else:
            ok = check(recipe, secret.reveal_str())
            if ok is False:
                ok, row["why"] = None, ("the site said unauthorised; not written to the vault (invalid needs a second "
                                        "answer 10+ minutes later: adopt the key to track it)")
            elif ok is None:
                row["why"] = "the check endpoint didn't give a clear answer"
        row["validity"] = {True: "valid", None: "unknown"}[ok]
        if ok is True and f.get("keystand_state") == "invalid":
            e = _facts.row_from_facts(f, via=f"vault:{v['store']}", machine=fl.machine)
            e.update(sha256=secret.sha256(), pointers=[p], status="active")
            _facts.event(e, fl.machine, "state changed", "invalid -> live")
            try:
                s.write_facts(p, fl.ctx(e), _facts.build(e))
                row["written"] = True
            except (StoreError, InvalidIdent) as x:
                row["why"] = f"couldn't write the state back ({getattr(x, 'kind', 'invalid')})"
        rows.append(row)
    return rows, errors


# ---------------------------------------------------------------- facts export / import (no vault)
def export_facts(entries, machine):
    """Facts and full history of every key (never values, hints, hashes, paths or siteRecord)."""
    keys = []
    for e in entries:
        if not valid("key_id", (e or {}).get("id") or "") or not valid("site", e.get("site") or ""):
            continue
        f = _facts.build(e)
        f.pop("keystand_minting", None)
        f["keystand_history"] = _facts.history_lines(e, keep=0)
        keys.append(f)
    return {"schema": EXPORT_SCHEMA, "exportedAt": _facts.iso(_facts.utcnow()), "machine": machine, "keys": keys}


def write_export(path, data):
    """Write the export 0600 (never through a symlink)."""
    path = Path(path)
    if path.is_symlink():
        raise ValueError("refusing to write through a symlink")
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(json.dumps(data, indent=2) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def import_facts(fl, data):
    """Rows from another machine's export, status `elsewhere`: listed, never reused, checked, rotated or revoked here
    (no value, no row identity). A key this ledger already holds keeps its row; its history gains the other
    machine's events. Returns {imported, merged, skipped}."""
    if not isinstance(data, dict) or data.get("schema") not in (EXPORT_SCHEMA,) + OLD_EXPORT_SCHEMAS or not isinstance(data.get("keys"), list):
        raise ValueError(f"not a {EXPORT_SCHEMA} file")
    imported, merged, skipped = [], [], []
    with fl.ledger.edit() as entries:
        by_id = {x.get("id"): x for x in entries}
        for raw in data["keys"][:10000]:
            f = _facts.parse({**(raw if isinstance(raw, dict) else {}),
                              "keystand_history": ((raw or {}).get("keystand_history") or [])[-_facts.HISTORY_KEEP:]
                              if isinstance(raw, dict) else None})
            if not f:
                skipped.append({"why": "not valid facts"})
                continue
            full = raw.get("keystand_history") if isinstance(raw.get("keystand_history"), list) else []
            hist = _facts.events_from_lines([x for x in full[-1000:] if isinstance(x, str) and _facts._history_in([x])])
            kid = f["keystand_id"]
            old = by_id.get(kid)
            if old:
                have = old.get("history") or []
                add = [h for h in hist if h not in have]
                if add:
                    old["history"] = sorted(have + add, key=lambda h: str(h.get("at")))
                merged.append({"key_id": kid, "site": f["keystand_site"], "events": len(add)})
                continue
            e = _facts.row_from_facts(f, via="import", machine=fl.machine, at=now())
            e["status"] = "elsewhere"
            if f.get("keystand_state"):
                e["sharedState"] = f["keystand_state"]
            e["history"] = hist
            _facts.event(e, fl.machine, "imported", _facts.detail("from a facts export",
                                                                  f"(machine {data['machine']})" if isinstance(data.get("machine"), str)
                                                                  and _facts.MACHINE_RE.fullmatch(data["machine"]) else None))
            entries.append(e)
            by_id[kid] = e
            imported.append({"key_id": kid, "site": e["site"], "label": e.get("label"), "state": e.get("sharedState")})
    return {"imported": imported, "merged": merged, "skipped": skipped}


# ---------------------------------------------------------------- match --pick (pure rules)
def claims(x, row_id, display):
    sr = (x or {}).get("siteRecord") or {}
    if row_id and sr.get("siteKeyId"):
        return sr["siteKeyId"] == row_id
    return bool(display) and sr.get("display") == display


def pick_candidates(entries, e, rows, site_id):
    """Rows a human may pick for `e`: rows with a site id or a masked display that no other live key of the same
    site and account already holds. [(row, site key id or None)]."""
    out = []
    for r in rows or []:
        sid, disp = site_id(r), r.get("display")
        if not (sid or disp):
            continue
        if any(x.get("id") != e.get("id") and x.get("site") == e.get("site")
               and (x.get("account") or None) == (e.get("account") or None)
               and x.get("status") in ("active", "retiring") and claims(x, sid, disp) for x in entries):
            continue
        out.append((r, sid))
    return out


def preselect(cands, hint):
    """The 1-based index of the candidate whose site key id equals the vault's keystand_site_key_id, else None."""
    if not hint:
        return None
    hits = [i for i, (_, sid) in enumerate(cands) if sid == hint]
    return hits[0] + 1 if len(hits) == 1 else None


def row_identity(row, sid, rows):
    """How the picked row can be found again: its own site id, else a masked display no other row shows."""
    if sid:
        return "siteKeyId"
    d = row.get("display")
    if d and [r.get("display") for r in rows].count(d) == 1:
        return "display"
    return None


def picked_record(row, sid, by, at):
    """The siteRecord a human pick writes: STRONG at most (never certain: that only comes from seeing it appear)."""
    return {"display": row.get("display"), "siteKeyId": sid if by == "siteKeyId" else None, "rowText": None,
            "matchedBy": "human-pick", "confidence": "strong", "rowBy": by, "checkedAt": at}
