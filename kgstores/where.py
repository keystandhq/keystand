"""`keystand-py where`: everywhere a key is (ledger deliveries checked live, store listings, a local scan),
or, with --repo, every key name a repo needs/has mapped to stores and ledger keys.

Output (keystand.where/2) carries store names, item names, paths, line numbers, variable names, key ids
and certainties. Never a value, never matched text. Paths are output only: nothing found here is written
to the ledger (only fingerprints are backfilled, which are keyed hashes).
"""
import os
from pathlib import Path

from . import fingerprint as _fp
from . import stores as _h
from . import labels as _labels
from . import scan as _scan
from .base import InvalidIdent, StoreError, valid

SCHEMA = "keystand.where/2"
LIVE = ("active", "retiring")


def resolve(entries, ref):
    """(entry, None, []) for an id / unique id prefix / label; else (None, problem, candidates)."""
    if isinstance(ref, str) and _labels.ID_REF_RE.fullmatch(ref):
        e, prob, hits = _labels.resolve_id(entries, ref)
        if e or len(hits) > 1:
            return e, prob, hits
    hits = [x for x in entries if isinstance(x, dict) and x.get("label") == ref]
    live = [x for x in hits if x.get("status") in LIVE]
    hits = live or hits
    if len(hits) == 1:
        return hits[0], None, hits
    if len(hits) > 1:
        return None, f"{len(hits)} keys are labelled {ref}; give the key id (keystand-py list --label {ref})", hits
    return None, f"no key {ref!r} in the ledger (an id, a unique id prefix, or a label: keystand-py list)", []


def backfill(fl, entries=None) -> dict:
    """Add a fingerprint to rows that lack one, reading the value from the recovery store / pointers in
    memory. Returns counts only."""
    done, skipped, failed = 0, 0, 0
    try:
        store = _fp.store_for(fl.home)
        store.get()
    except (StoreError, OSError, ValueError) as x:
        return {"done": 0, "skipped": 0, "failed": 0, "error": str(x)}
    for e in entries if entries is not None else fl.ledger.load():
        if not isinstance(e, dict) or e.get("fingerprint") or not valid("key_id", e.get("id") or "") \
                or not e.get("sha256"):
            continue
        if e.get("status") not in ("active", "retiring", "invalid", "orphan"):
            skipped += 1
            continue
        try:
            s = fl._read_any(e)[0]
        except (StoreError, InvalidIdent):
            s = None
        if s is None:
            failed += 1
            continue
        fpv = store.fingerprint(s)
        fl.ledger.update(e["id"], lambda x, fpv=fpv: x.__setitem__("fingerprint", fpv))
        done += 1
    return {"done": done, "skipped": skipped, "failed": failed}


def _salt(fl):
    try:
        return _fp.store_for(fl.home).get(create=False)
    except (StoreError, OSError, ValueError):
        return None


def local_scan(fl, entries, *, repo=None, home=None, git=True, extra=(), exclude=()):
    salt = _salt(fl)
    sc = _scan.Scanner([_scan.Target(e, salt) for e in entries], home=home, extra_paths=extra, exclude=exclude)
    if repo:
        sc.scan_repo(repo)
        if git:
            sc.scan_git_history(repo)
    sc.scan_home()
    return sc.report()


def _clean_place(p):
    return {k: v for k, v in p.items() if k != "pointer"}


def where_key(fl, entry, *, repo=None, recipes=None, scan=True, home=None, git=True, extra=(), exclude=(), cwd=None):
    from .flow import Project
    cx = _h.Ctx(fl, fl.ledger.load(), proj=Project.at(fl.cfg, start=repo or cwd or os.getcwd()))
    out = {"schema": SCHEMA, "mode": "key", "key_id": entry["id"], "label": entry.get("label"),
           "site": entry.get("site"), "status": entry.get("status"), "hint": entry.get("hint"),
           "fingerprint": bool(entry.get("fingerprint"))}
    r = _h.where_key(cx, entry)
    out["places"] = [_clean_place(p) for p in r["places"]]
    out["pending"] = r["pending"]
    if repo:
        rr = _h.where_repo(cx, repo, recipes)
        names = {entry.get("var")} | _h.recipe_names(recipes, entry.get("site"))
        seen = {(p["store"], p["name"]) for p in out["places"]}
        for name, items in rr["names"].items():
            for it in items:
                if (it.get("store"), name) in seen and it.get("key_id") == entry["id"]:
                    continue
                if it.get("key_id") == entry["id"] or (it.get("key_id") is None and name in names):
                    out["places"].append({"store": it["store"], "name": name, "where": it.get("target"),
                                          "source": "listing", "key_id": it.get("key_id"),
                                          "certainty": it.get("certainty"), "updated": it.get("updated"),
                                          **({"note": it["note"]} if it.get("note") else {})})
        out["repo"] = {"root": str(repo), "stores": rr["stores"]}
    if scan:
        out["scan"] = local_scan(fl, [entry], repo=repo, home=home, git=git, extra=extra, exclude=exclude)
    return out


def where_repo(fl, root, *, recipes=None, scan=True, home=None, git=True, extra=(), exclude=()):
    entries = fl.ledger.load()
    cx = _h.Ctx(fl, entries)
    r = _h.where_repo(cx, root, recipes)
    out = {"schema": SCHEMA, "mode": "repo", "root": str(root), "needed": r["needed"], "names": r["names"],
           "stores": r["stores"]}
    if scan:
        live = [e for e in cx.entries if e.get("status") in LIVE]
        rep = local_scan(fl, live, repo=root, home=home, git=git, extra=extra, exclude=exclude)
        for h in rep["hits"]:
            if h.get("kind") == "repo" and h.get("var"):
                out["names"].setdefault(h["var"], []).append(
                    {"store": "file", "path": h["path"], "line": h["line"], "key_id": h["key_id"],
                     "certainty": "fingerprint"})
        out["scan"] = rep
    return out


def summary(places) -> dict:
    c = {}
    for p in places:
        c[p.get("certainty") or "none"] = c.get(p.get("certainty") or "none", 0) + 1
    return c


def text_key(r) -> list:
    L = [f"{r['key_id']}  {r.get('label') or '(no label)'}  {r.get('site')}  {r.get('status')}  {r.get('hint') or ''}"]
    if not r["places"] and not r["pending"]:
        L.append("  (no deliveries recorded)")
    for p in r["places"]:
        mark = "✓" if _h.confirmed(p.get("certainty")) else "?" if p.get("certainty") == "name+date" else "✗"
        L.append(f"  {mark} {p.get('where') or p.get('store')}  [{p.get('certainty')}"
                 + ("" if p.get("checked", True) else ", not checked live") + "]"
                 + (f"  ({p['note']})" if p.get("note") else "") + (f"  ({p['error']})" if p.get("error") else ""))
    for x in r["pending"]:
        L.append(f"  … pending {x['op']} -> {x['store']} ({x['error']})")
    L += text_scan(r.get("scan"))
    return L


def text_scan(s) -> list:
    if not s:
        return []
    L = []
    for h in s["hits"]:
        L.append(f"  found  {h['path']}:{h['line']}" + (f"  {h['var']}" if h.get("var") else "") + f"  ({h['key_id']})")
    for u in s["unreadable"]:
        L.append(f"  {u['error']}: {u['path']} ({u.get('why')})")
    for f in s["findings"]:
        L.append(f"  cleanup: {f['finding']} at {f['path']}:{f['line']} ({f['key_id']}): {f['advice']}")
    L.append(f"  (scanned {s['files']} files" + ("; some places couldn't be read, so this list may be incomplete)"
                                                if s["unreadable"] else ")"))
    return L


def text_repo(r) -> list:
    L = [f"repo {r['root']}"]
    for h in r["stores"]:
        L.append(f"  store {h['store']}: {h.get('state')}" + (f" {h['count']} name(s)" if "count" in h else "")
                 + (f" ({h['why']})" if h.get("why") else "")
                 + (f" -> {h['next']}" if h.get("next") else "") + (f"  [{h['error']}]" if h.get("error") else ""))
    for name, items in r["names"].items():
        if not items:
            L.append(f"  {name}: needed, not found in any store")
            continue
        for it in items:
            where = it.get("path") and f"{it['path']}:{it['line']}" or f"{it['store']} {it.get('target') or ''}".strip()
            who = f"{it['key_id']} ({it.get('label') or it.get('site') or ''})" if it.get("key_id") else "unknown copy"
            L.append(f"  {name}: {where} -> {who} [{it.get('certainty')}]")
    L += text_scan(r.get("scan"))
    return L
