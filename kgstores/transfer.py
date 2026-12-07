"""`keystand copy`: copy (or, with --migrate, move) keys between stores through the store adapters
(docs/onboarding-init.md section 4). The Deno port is src/helper/transfer.ts; keep both in step.

Rules:
- values are read into `Secret`s through an adapter (a .env file through the env store's held_secret, a vault through
  its pointer), checked against the ledger's sha256 where Keystand knows the key, handed to the target adapter and
  dropped; never printed, logged, put in argv or a child's env;
- a plan (names, stores, tracked or not) is all a dry run shows; nothing happens without confirmation;
- untracked keys (a .env line Keystand didn't make) need a human at a TTY, or --include-untracked with --yes; they
  are recorded as `imported` (recovery store first, like `import`) with an env pointer for the line they came from;
- --migrate removes the source only after the target is verified (read back and hashed, or the store's verified
  digest), and only through the source adapter's delete, which removes only an item with the Keystand marker and the
  matching id, a .env line whose value still hashes to the ledger's sha256, a Doppler secret that still matches;
- the recovery store is never a migrate source; a key is never copied onto the store it comes from.
"""
import re
from pathlib import Path

from . import config as _config
from . import facts as _facts
from .base import InvalidIdent, StoreError, valid
from .flow import Project, human, result

SCHEMA = "keystand.copy/1"
KEYISH = re.compile(r"(?:KEY|TOKEN|SECRET|PASSWORD)")
LIVE = ("active", "retiring", "invalid", "orphan")


def _env_rows(fl, proj):
    """[{"name", "file"}] in the project's .env files (names only; values stay in the store)."""
    if not proj.root:
        raise StoreError("env: no project here (run inside the project folder)", kind="unreachable")
    return fl.open_store("env", {"_root": str(proj.root)}).list_held()


def _env_secret(fl, proj, row):
    return fl.open_store("env", {"_root": str(proj.root)}).held_secret(row)


def _by_sha(entries, sha):
    return next((e for e in entries if isinstance(e, dict) and e.get("sha256") == sha and e.get("status") in LIVE),
                None)


def _scope_match(p, opts):
    sc = p.get("scope") or {}
    return all(sc.get(k) == v for k, v in (opts or {}).items() if not k.startswith("_") and k in sc)


def env_pointer(fl, e, proj, var, file):
    """The env pointer for VAR in `file` of this project (what the env store would have written)."""
    from .base import pointer
    p = Project(proj.root, proj.id, Path(proj.root) / file)
    ctx = fl.ctx(e, p, var)
    scope = fl.open_store("env")._scope(ctx, Path(proj.root) / file)
    out = pointer("env", f"env:{proj.id}:{var}", scope)
    out["name"] = var
    return out


def plan(fl, *, src, dst, proj, ref=None, all_=False, var_sites=None, site=None, to=None, project_cfg=None):
    """What a copy would do. Returns {"items": [...], "skipped": [...], "error": str|None}. Items carry names, key ids,
    stores and whether Keystand made the key; never a value."""
    var_sites = var_sites or {}
    items, skipped = [], []
    if src == dst and not to:
        return {"items": [], "skipped": [], "error": "--from and --to are the same store"}
    for n in (src, dst):
        if n not in fl.registry:
            return {"items": [], "skipped": [], "error": f"unknown store {n}"}
    cls = fl.registry[src]
    if not cls.caps.read:
        return {"items": [], "skipped": [], "error": f"{src} can't be read back, so nothing can be copied from it"}
    entries = fl.ledger.load()
    if src == "env":
        try:
            rows = _env_rows(fl, proj)
        except StoreError as x:
            return {"items": [], "skipped": [], "error": str(x)}
        want, want_sha = None, None
        if ref and not all_:
            if valid("var", ref):
                want = ref
            else:
                from .where import resolve
                e0, prob, _ = resolve(entries, ref)
                if not e0:
                    return {"items": [], "skipped": [], "error": prob}
                want_sha = e0.get("sha256")
        elif not all_:
            return {"items": [], "skipped": [], "error": "name a key (id, label or VAR) or pass --all"}
        for row in rows:
            if want and row["name"] != want:
                continue
            try:
                s = _env_secret(fl, proj, row)
            except (StoreError, InvalidIdent):
                continue
            if not s:
                skipped.append({"var": row["name"], "file": row["file"], "why": "empty value"})
                continue
            sha = s.sha256()
            del s
            if want_sha and sha != want_sha:
                continue
            e = _by_sha(entries, sha)
            var = row["name"]
            it = {"var": var, "file": row["file"], "key_id": e["id"] if e else sha[:12], "sha": sha,
                  "site": e["site"] if e else (site or var_sites.get(var)), "tracked": bool(e)}
            if not e:
                if all_ and not KEYISH.search(var) and var not in var_sites:
                    skipped.append({"var": var, "file": row["file"], "why": "doesn't look like a key; copy it by name "
                                    "to include it"})
                    continue
                if not it["site"]:
                    skipped.append({"var": var, "file": row["file"], "why": "untracked and no recipe names it; pass "
                                    "--site to copy it"})
                    continue
            items.append(it)
    else:
        sel = None
        if ref and not all_:
            if valid("var", ref):
                sel = lambda e, p: (p.get("name") or e.get("var")) == ref   # noqa: E731
            else:
                from .where import resolve
                e0, prob, _ = resolve(entries, ref)
                if not e0:
                    return {"items": [], "skipped": [], "error": prob}
                sel = lambda e, p: e["id"] == e0["id"]   # noqa: E731
        elif not all_:
            return {"items": [], "skipped": [], "error": "name a key (id, label or VAR) or pass --all"}
        sopts = dict(fl.cfg.store_opts(src))
        sopts.update(((project_cfg or {}).get("store_options") or {}).get(src) or {})
        for e in entries:
            if not isinstance(e, dict) or e.get("status") not in LIVE or not valid("key_id", e.get("id") or ""):
                continue
            for p in e.get("pointers") or []:
                if p.get("store") != src or (src != "env" and not _scope_match(p, sopts)):
                    continue
                if sel and not sel(e, p):
                    continue
                items.append({"var": p.get("name") or e.get("var"), "key_id": e["id"], "sha": e.get("sha256"),
                              "site": e["site"], "tracked": True, "loc": p["loc"]})
                break
        if not items and all_:
            skipped.append({"var": None, "why": f"Keystand tracks no key in {src} (items it didn't make are never read)"})
    for it in items:
        if it["tracked"]:
            e = next(x for x in entries if x.get("id") == it["key_id"])
            held = [p for p in e.get("pointers") or [] if p.get("store") == dst and
                    (dst != "env" or (p.get("scope") or {}).get("project") == proj.id)]
            it["action"] = "already" if held and not fl.registry[dst].caps.scoped_to_project else "copy"
        else:
            it["action"] = "import"
    return {"items": items, "skipped": skipped, "error": None}


def public(items):
    """Items as shown (no sha)."""
    return [{k: v for k, v in it.items() if k != "sha"} for it in items]


def _verify(fl, dst, ptr, e, proj, secret):
    """"value" | "digest" | None: is the copy in `dst` this key?"""
    cls = fl.registry[dst]
    s = fl.open_store(dst, scope=ptr.get("scope"))
    if cls.caps.read:
        try:
            got = s.read(ptr, fl.ctx(e, proj))
        except (StoreError, InvalidIdent):
            return None
        return "value" if got.sha256() == e.get("sha256") else None
    if cls.list_by == "digest" and cls.digest_verified:
        try:
            want = s.digest(secret)
            rows = s.list_held()
        except (StoreError, InvalidIdent):
            return None
        name = ptr.get("name") or e.get("var")
        return "digest" if any(r.get("name") == name and r.get("digest") == want for r in rows) else None
    return None


def run(fl, pl, *, src, dst, proj, to=None, migrate=False, untracked_ok=False, prefix_for=None):
    """Do the copy (and migrate). Returns per-item results; values never leave the adapters."""
    out = []
    targets_for = {}
    rec = fl.cfg.recovery()
    for it in pl["items"]:
        r = {k: v for k, v in it.items() if k != "sha"}
        out.append(r)
        if it["action"] == "import" and not untracked_ok:
            r.update(result="needs-confirm", why="not made by Keystand: confirm at a terminal, or pass "
                     "--include-untracked with --yes")
            continue
        try:
            site = it["site"]
            if site not in targets_for:
                tp = fl.plan(site, to or dst, proj)
                targets_for[site] = [(n, o) for n, o in tp.targets if n == dst] or [(dst, fl.cfg.store_opts(dst))]
            targets = targets_for[site]
            iproj = Project(proj.root, proj.id, Path(proj.root) / it["file"]) if it.get("file") and proj.root else proj
            # read the value
            if src == "env":
                secret = _env_secret(fl, proj, {"name": it["var"], "file": it["file"]})
                if secret.sha256() != it["sha"]:
                    r.update(result="changed", why="the .env value changed since the plan; run again")
                    continue
            else:
                e = fl.ledger.get(it["key_id"])
                secret, errs = fl._read_any(e, prefer=[src])
                if secret is None:
                    r.update(result="unreadable", why=(str(errs[0][1])[:200] if errs else f"{src}: not readable"))
                    continue
            if it["action"] == "import":
                pl2 = _config.Plan(([(rec, fl.cfg.store_opts(rec))] if rec and rec != dst and fl.plan(
                    site, None, proj).keychain else []) + targets, rec, "import")
                h = fl._preflight(pl2)
                if h:
                    r.update(result="not-ready", why=h["action"])
                    continue
                res = fl.record_new(site, secret, pl2, iproj, it["var"], source="import",
                                    prefix=(prefix_for(site) if prefix_for else "") or "")
                e = fl.ledger.get(it["key_id"])
                if not e:
                    r.update(result="error", why=res.get("error") or "not recorded")
                    continue
                if it.get("file"):   # the line it came from is a copy Keystand now knows about
                    ep = env_pointer(fl, e, proj, it["var"], it["file"])
                    fl.ledger.update(e["id"], lambda x, ep=ep: x.__setitem__("pointers", [
                        q for q in x.get("pointers") or [] if not (q["store"] == "env" and q["loc"] == ep["loc"])] + [ep]))
                    e = fl.ledger.get(e["id"])
                pend = [p for p in res.get("pending") or [] if p.get("store") == dst]
                if pend:
                    r.update(result="pending", why=pend[0].get("message"), fix=pend[0].get("fix"))
                    continue
                r.update(result="imported", tracked=True)
            elif it["action"] == "already":
                e = fl.ledger.get(it["key_id"])
                r.update(result="already")
            else:
                e = fl.add_event(it["key_id"], "delivered", _facts.detail("copied", "from", src, "->", dst))
                e, delivered, pending, _ = fl._deliver(e, secret, targets, iproj, it["var"], facts="always")
                if pending:
                    r.update(result="pending", why=pending[0].get("message"), fix=pending[0].get("fix"))
                    continue
                r.update(result="copied")
            if not migrate:
                continue
            # verify the target, then remove the source
            ptr = next((p for p in reversed(e.get("pointers") or []) if p.get("store") == dst), None)
            how = _verify(fl, dst, ptr, e, iproj, secret) if ptr else None
            r["verified"] = how
            if not how:
                r["removed"] = False
                r["why"] = f"{dst} can't be read back or checked here, so the {src} copy was left"
                continue
            if src == "env":
                sp = next((p for p in e.get("pointers") or [] if p.get("store") == "env" and
                           p.get("loc") == f"env:{proj.id}:{it['var']}" and
                           ((p.get("scope") or {}).get("file") == it["file"] or not (p.get("scope") or {}).get("file"))),
                          None) or env_pointer(fl, e, proj, it["var"], it["file"])
            else:
                sp = next((p for p in e.get("pointers") or [] if p.get("store") == src and p.get("loc") == it.get("loc")),
                          None)
            if not sp:
                r.update(removed=False, why=f"no {src} copy left to remove")
                continue
            try:
                gone = fl._delete_one(e, sp, iproj)
            except (StoreError, InvalidIdent) as x:
                r.update(removed=False, why=str(x)[:200])
                continue
            r["removed"] = gone == "deleted"
            if gone != "deleted":
                r["why"] = f"the {src} copy isn't provably Keystand's ({gone}), so it was left"
            fl.ledger.update(e["id"], lambda x, sp=sp: x.__setitem__("pointers", [
                q for q in x.get("pointers") or [] if not (q["store"] == sp["store"] and q["loc"] == sp["loc"])]))
            fl.refresh_facts(e["id"], proj=iproj)
        except (StoreError, InvalidIdent, _config.ConfigError) as x:
            r.update(result="error", why=str(x)[:200])
        finally:
            secret = None   # noqa: F841 (drop the value)
    return out


def summarize(src, dst, migrate, dry, items, skipped, notes=(), cmd="keystand"):
    """The keystand.copy/1 result and its exit code."""
    done = [i for i in items if i.get("result") in ("copied", "imported", "already")]
    bad = [i for i in items if i.get("result") in ("error", "pending", "unreadable", "not-ready", "changed")]
    wait = [i for i in items if i.get("result") == "needs-confirm"]
    if dry:
        status = "needs_human" if items else "ok"
    elif bad and not done:
        status = "error" if all(i.get("result") == "error" for i in bad) else "partial"
    elif bad:
        status = "partial"
    elif wait:
        status = "needs_human"
    else:
        status = "ok"
    h = None
    if dry and items:
        h = human(f"confirm the copy of {len(items)} key(s) from {src} to {dst}",
                  f"{cmd} copy … --yes" + (" --include-untracked" if any(not i["tracked"] for i in items) else ""))
    elif wait:
        h = human(f"{len(wait)} key(s) weren't made by Keystand; confirm at a terminal or pass --include-untracked --yes")
    exit_ = {"ok": 0, "needs_human": 2, "partial": 3, "error": 1}[status]
    return {"schema": SCHEMA, "status": status, "from": src, "to": dst, "migrate": migrate, "dry_run": dry,
            "items": items, "skipped": skipped, "notes": list(notes), "human": h, "exit": exit_}
