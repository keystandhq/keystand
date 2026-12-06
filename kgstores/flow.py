"""get / revoke / sync orchestration over the stores. No HTTP, no browser: the mint step is a
callable the helper supplies, so tests drive every branch with fakes.

get:    ledger pointers (read, verify sha, recipe check) -> read-capable stores' find (Keystand-tagged
        items for the site; verify, check, adopt) -> mint. Before minting: every target store and the
        recovery store must be ready, else stop with a human action. A `pending` ledger row is written
        before the mint. After it: recovery store first, then the ledger, then every other store
        independently; failures land in entry.pending (exit 3) and `keystand-py sync` retries them.
        The mint is never retried automatically.
revoke: (site revoke happens first, in the helper) -> delete every pointer, recovery store last,
        only items that carry the Keystand marker and this ledger id; failures -> pending for sync.
"""
import os
import uuid
from pathlib import Path

from . import config as _config
from . import fingerprint as _fp
from . import labels as _labels
from . import perms as _perms
from .base import (InvalidIdent, KeyCtx, Query, Secret, StoreError, now, valid, validate)
from .ledger import Ledger
from .registry import STORES

SCHEMA = "keystand.result/1"
EXIT = {"ok": 0, "partial": 3, "needs_human": 2, "error": 1}


class MintFailed(Exception):
    """Raised by the mint callable; carries the helper's HTTP reply. `minted` says whether the
    failure may have happened after the mint click (keep the pending row) or certainly before."""

    def __init__(self, code, body, maybe_minted=False):
        super().__init__(body.get("error") if isinstance(body, dict) else str(body))
        self.code, self.body, self.maybe_minted = code, body, maybe_minted


def result(status, *, action="none", site=None, entry=None, var=None, delivered=(), pending=(), human=None,
           error=None, notes=(), candidates=None):
    """candidates: the live keys an ambiguous request matched (action "ambiguous"); listed so an agent
    can choose one with --id/--label. Never values."""
    r = {"schema": SCHEMA, "status": status, "action": action, "site": site,
         "key_id": (entry or {}).get("id"), "label": (entry or {}).get("label"), "hint": (entry or {}).get("hint"),
         "var": var, "delivered": list(delivered), "pending": list(pending), "human": human, "error": error,
         "notes": list(notes), "exit": EXIT[status],
         "perms": (entry or {}).get("perms") if _perms.known(entry) else None,
         "scope": (entry or {}).get("scope") if _perms.known(entry) else None}
    if candidates is not None:
        r["candidates"] = list(candidates)
    return r


def human(action, then=None):
    return {"who": "human", "action": action, **({"then": then} if then else {})}


def key_hint(key: str, prefix: str = "") -> str:
    """Enough to match the site's masked row; not enough to use. Short keys: length only.
    prefix=None (a recipe's readKey.prefix: null, a prefixless site) means the same as "": no prefix."""
    n = len(prefix) if prefix else 0
    if len(key) < 20:
        return f"({len(key)} chars)"
    return f"{key[:n + 8]}…{key[-4:]}"


class Project:
    def __init__(self, root=None, pid=None, env_file=None):
        self.root, self.id, self.env_file = root, pid, env_file

    @classmethod
    def at(cls, cfg, start=None, env_file=None):
        if env_file:
            env_file = Path(env_file)
            root = _config.project_root(env_file.parent)
        elif start:
            root = _config.project_root(start)
        else:
            return cls()
        return cls(root, cfg.project_id(root), env_file)


class Flow:
    def __init__(self, home, ledger_path=None, *, cfg=None, env=None, forwarded=None, runner=None, registry=None):
        self.home = Path(home)
        self.ledger = Ledger(ledger_path or self.home / "ledger.json")
        self.cfg = cfg or _config.Config(self.home)
        self.env = dict(os.environ if env is None else env)   # auth candidates (this process's env)
        self.fwd = dict(forwarded or {})                       # values the CLI forwarded (global forward_env only)
        self.runner = runner
        self.registry = registry or STORES

    # ---------- stores ----------
    def open_store(self, name, opts=None, scope=None):
        cls = self.registry[name]
        allowed = set(cls.auth_env)
        env = {k: v for k, v in self.env.items() if k in allowed}
        fw = set(self.cfg.forward_env(name))
        env.update({k: v for k, v in self.fwd.items() if k in fw and k in allowed})
        o = dict(self.cfg.store_opts(name))
        for k, v in (scope or {}).items():         # a pointer's scope names where it was stored
            if k in cls.options and cls.options[k][0] not in ("url", "bool", "int"):
                o[k] = v
        o.update({k: v for k, v in (opts or {}).items() if not k.startswith("_allow")})
        if cls.caps.argv_secret and self.cfg.allow_argv:   # only the global config can allow argv secrets
            o["_allow_argv"] = True
        return cls(o, env=env, runner=self.runner, home=self.home)

    def ctx(self, e, proj=None, var=None):
        proj = proj or Project()
        return KeyCtx(key_id=e["id"], site=e["site"], var=var or e.get("var") or f"{e['site'].upper().replace('-', '_')}_API_KEY",
                      sha256=e["sha256"], label=e.get("label"), account=e.get("account"), project_id=proj.id,
                      project_root=proj.root, env_file=proj.env_file,
                      meta=_perms.encode(*_perms.of(e)) if _perms.known(e) else None)

    @staticmethod
    def _clean(ptr):
        return {k: v for k, v in ptr.items() if not k.startswith("_") and k != "key_id"}

    def _read_any(self, e, prefer=()):
        """(Secret, None) from the first readable pointer whose value hashes to the entry, or (None, errors)."""
        ptrs = [p for p in e.get("pointers") or [] if p.get("store") in self.registry
                and self.registry[p["store"]].caps.read]
        order = list(prefer) + [self.cfg.recovery()]
        ptrs.sort(key=lambda p: order.index(p["store"]) if p["store"] in order else len(order))
        errors, gone = [], []
        for p in ptrs:
            try:
                s = self.open_store(p["store"], scope=p.get("scope")).read(p, self.ctx(e))
            except StoreError as x:
                (gone if x.kind == "not_found" else errors).append((p, x))
                continue
            except InvalidIdent as x:
                errors.append((p, StoreError(str(x), kind="invalid")))
                continue
            if s.sha256() != e.get("sha256"):
                errors.append((p, StoreError(f"{p['store']}: value there doesn't match this key", kind="conflict")))
                continue
            return s, errors
        if gone:
            locs = {(p["store"], p["loc"]) for p, _ in gone}
            self.ledger.update(e["id"], lambda x: x.__setitem__(
                "pointers", [q for q in x.get("pointers") or [] if (q["store"], q["loc"]) not in locs]))
        return None, errors

    def read_key(self, eid):
        e = self.ledger.get(eid)
        return self._read_any(e)[0] if e else None

    # ---------- delivery ----------
    def _deliver(self, e, secret, targets, proj, var, skip=()):
        delivered, pending, notes = [], [], []
        for name, opts in targets:
            if name in skip:
                continue
            cls = self.registry[name]
            held = next((p for p in e.get("pointers") or [] if p["store"] == name and all(
                (p.get("scope") or {}).get(k, v) == v for k, v in opts.items() if not k.startswith("_"))), None)
            if not cls.caps.scoped_to_project and held:
                delivered.append({"store": name, "to": self._describe(held), "already": True})
                continue
            try:
                p = self.open_store(name, opts).store(self.ctx(e, proj, var), secret)
            except (StoreError, InvalidIdent) as x:
                kind = getattr(x, "kind", "invalid")
                item = {"op": "store", "store": name, "opts": {k: v for k, v in opts.items() if not k.startswith("_")},
                        "var": var, "project": proj.id, "error": kind,
                        "file": proj.env_file.name if name == "env" and proj.env_file and valid("file", proj.env_file.name) else None, "fix": getattr(x, "fix", None),
                        "message": str(x)[:200], "at": now()}
                pending.append({"store": name, "error": kind, "message": str(x)[:200], "fix": item["fix"]})

                def add_pending(x_, item=item):
                    x_["pending"] = [q for q in x_.get("pending") or [] if not (q.get("op") == "store" and q.get("store") == item["store"])] + [item]
                self.ledger.update(e["id"], add_pending)
                continue
            if p.get("_note"):
                notes.append(p["_note"])
            p = self._clean(p)
            p.setdefault("name", var)   # the name the key has in that store (env var / secret name)

            def add_ptr(x_, p=p, name=name):
                x_["pointers"] = [q for q in x_.get("pointers") or [] if not (q["store"] == p["store"] and q["loc"] == p["loc"])] + [p]
                x_["pending"] = [q for q in x_.get("pending") or [] if not (q.get("op") == "store" and q.get("store") == name)]
            e = self.ledger.update(e["id"], add_ptr)
            delivered.append({"store": name, "to": self._describe(p)})
        return e, delivered, pending, notes

    def _describe(self, p):
        try:
            return self.registry[p["store"]]({}).describe(p)
        except Exception:
            return f"{p.get('store')}: {p.get('loc')}"

    def _outcome(self, action, site, e, var, delivered, pending, notes=()):
        if pending:
            first = pending[0]
            h = human(f"{first['store']}: {first.get('fix') or first['message']}", "keystand-py sync") \
                if first.get("fix") else None
            return result("partial", action=action, site=site, entry=e, var=var, delivered=delivered,
                          pending=pending, human=h, notes=notes)
        return result("ok", action=action, site=site, entry=e, var=var, delivered=delivered, notes=notes)

    # ---------- get ----------
    def plan(self, site, to=None, proj=None):
        project_cfg = _config.load_project(proj.root) if proj and proj.root else {}
        return _config.plan(self.cfg, site, to=to, project=project_cfg)

    def get(self, site, *, var, env_file=None, to=None, new=False, recipe=None, check=None, mint=None,
            label=None, prefix="", start=None, reuse_only=False, perms=None, scope=None, pick_label=None,
            pick_id=None):
        """perms/scope: only reuse/adopt a key whose recorded perms grant every requested one and
        whose scope has every requested name=value (kgstores/perms.py). None = any key (as before).
        pick_label: only the live key with this label; none -> mint one with it (`label` is then the
        same). pick_id: exactly this key (id or unique prefix); never mints. More than one live key
        matching -> needs_human "ambiguous" with the candidates (kgstores/labels.py)."""
        validate("site", site)
        validate("var", var)
        try:
            want = (_perms.check_perms(perms or []), _perms.check_scope(scope or {}))
        except _perms.PermsError as x:
            return result("error", site=site, error=str(x), var=var)
        if pick_id is not None and (pick_label is not None or new):
            return result("error", site=site, var=var, error="--id picks one existing key; don't combine it with "
                                                             "--label or --new")
        if pick_label is not None and not _labels.shape_ok(pick_label):
            return result("error", site=site, var=var, error=f"invalid label {pick_label!r}: letters, digits, . _ - "
                                                             "(max 128 chars)")
        proj = Project.at(self.cfg, start=start, env_file=env_file)
        try:
            pl = self.plan(site, to, proj)
        except (_config.ConfigError, InvalidIdent) as x:
            return result("error", site=site, error=str(x), var=var)
        if "env" in pl.names() and not env_file:
            return result("error", site=site, error="env store needs a .env path (--env)", var=var)
        if pl.strict:
            h = self._preflight(pl)
            if h:
                return result("needs_human", site=site, var=var, human=h)
        if pick_id is not None:
            return self._get_by_id(site, pick_id, pl, proj, var, recipe, check, want)
        why = []
        if pick_label is not None:
            named = [x for x in self.ledger.load() if _labels.is_live(x) and x.get("site") == site
                     and x.get("label") == pick_label and valid("key_id", x.get("id") or "")]
            if not new:
                r = self._reuse(site, pl, proj, var, recipe, check, want, only=[x for x in named if _perms.matches(x, *want)])
                if r:
                    return r
            named = [x for x in self.ledger.load() if _labels.is_live(x) and x.get("site") == site
                     and x.get("label") == pick_label]
            if named:   # the name is taken by a live key we can't (or were told not to) reuse
                lack = ", ".join(_perms.missing(named[0], *want)) if not new else ""
                return result("needs_human", action="label_taken", site=site, var=var,
                              candidates=[_labels.candidate(x) for x in named], human=human(
                                  f"The {site} key named {pick_label} ({named[0]['id']}) "
                                  + (f"doesn't have {lack}" if lack else "already has that name") +
                                  f", and labels are unique per site. Use another --label, rename it "
                                  f"(keystand-py label {named[0]['id']} NEW) or revoke it.", f"keystand-py get {site} --label <other>"))
            try:
                _labels.check(pick_label)   # it becomes a new key's name
            except _labels.LabelError as x:
                return result("error", site=site, var=var, error=str(x))
            label = pick_label
            if any(want):
                others = [x for x in self.ledger.load() if x.get("site") == site and x.get("status") == "active"]
                why = [w for w in [_perms.why_none(site, others, *want)] if w]
        elif not new:
            r = self._reuse(site, pl, proj, var, recipe, check, want)
            if r:
                return r
            r = self._adopt(site, pl, proj, var, recipe, check, prefix, want)
            if r:
                return r
            if any(want):
                others = [x for x in self.ledger.load() if x.get("site") == site and x.get("status") == "active"]
                why = [w for w in [_perms.why_none(site, others, *want)] if w]
        rec_perms = (self.new_key_perms(recipe) or {}).get("perms")
        short = [p for p in want[0] if not any(_perms.grants(h, p) for h in rec_perms or [])] if rec_perms else []
        if short:   # the recipe says what its keys can do, and it isn't enough: minting would be futile
            return result("needs_human", site=site, var=var, notes=why, human=human(
                f"The {site} recipe creates keys with {','.join(rec_perms)}; it can't make one with {','.join(short)}. "
                f"Create that key on the site yourself, then record it: keystand-py import {site} --var {var} "
                f"--perm {','.join(want[0])}" + "".join(f" --scope {k}={v}" for k, v in want[1].items())))
        if reuse_only:   # `keystand-py up` phase 1: nothing to reuse; the caller decides whether to mint
            return result("needs_human", action="mint_needed", site=site, var=var, notes=why,
                          human=human(f"no reusable {site} key" + (f" ({why[0]})" if why else "") +
                                      "; a new one has to be created", f"keystand-py get {site}"))
        h = self._preflight(pl)
        if h:
            return result("needs_human", site=site, var=var, human=h, notes=why)
        if mint is None:
            return result("needs_human", site=site, var=var, notes=why, human=human(
                (why[0] + ". " if why else "") + "No working key found and minting isn't available here "
                "(the browser isn't connected): start `keystand-py serve` with Chrome open", f"keystand-py get {site}"))
        rec = self.new_key_perms(recipe, *want)
        row = {"id": "pending-" + uuid.uuid4().hex[:8], "site": site, "status": "pending", "label": label,
               "createdAt": now(), "v": 2, "pointers": [], "pending": [], "var": var}
        with self.ledger.edit() as entries:
            entries.append(row)
        try:
            r = mint(label)
        except MintFailed as x:
            if why and isinstance(x.body, dict):
                x.body["hints"] = why + list(x.body.get("hints") or [])
            self._drop_or_flag(row["id"], x.maybe_minted)
            x.row_id = row["id"]   # a "finish by hand" paste replaces this row
            raise
        except BaseException:
            self._drop_or_flag(row["id"], True)
            raise
        if not r or not r.get("key"):
            self._drop_or_flag(row["id"], False)
            return result("error", site=site, var=var, error="the extension returned no key")
        secret = Secret(str(r["key"]).strip())
        res = self.record_new(site, secret, pl, proj, var, row_id=row["id"], label=label, prefix=prefix,
                              account=r.get("account"), profile=r.get("profile"), source=r.get("source") or "extension",
                              perms=rec)
        res["notes"] = why + res["notes"]
        return res

    @staticmethod
    def new_key_perms(recipe, want_perms=(), want_scope=None):
        """What a newly minted key is recorded with (never verified with the site): the recipe's
        declared `perms` if it has them, else the requested perms; the requested scope. None = unknown."""
        try:
            rp = _perms.check_perms((recipe or {}).get("perms")) or None
        except _perms.PermsError:
            rp = None
        want_perms, want_scope = list(want_perms or ()), dict(want_scope or {})
        if not (want_perms or want_scope or rp):
            return None
        return {"perms": rp if rp is not None else want_perms, "scope": want_scope,
                "source": "user" if (want_perms and rp is None) or want_scope else "recipe"}

    def _drop_or_flag(self, rid, maybe_minted):
        with self.ledger.edit() as entries:
            for i, x in enumerate(entries):
                if x.get("id") == rid:
                    if maybe_minted:
                        x["status"], x["note"] = "pending", "may have minted a key that was never stored; check the site's keys page"
                    else:
                        del entries[i]
                    break

    def _preflight(self, pl):
        if not pl.recovery or pl.recovery not in self.registry:
            return human("No recovery store on this machine, so Keystand won't mint (a new key must land somewhere "
                         "it can be read back). Install and unlock one: macOS Keychain, or on Linux "
                         "`apt install libsecret-tools` in a desktop session; or set \"recovery\" in ~/.keystand/config.json.")
        bad = self.not_ready(pl.targets)
        if not bad:
            return None
        rec = [b for b in bad if b[0] == pl.recovery]
        lead = "Recovery store unavailable, so Keystand won't mint. " if rec else ""
        return human(lead + "; ".join(f"{n}: {f or d}" for n, d, f in bad))

    def not_ready(self, targets):
        """[(name, detail, fix)] for every target store whose status isn't ready."""
        bad = []
        for name, opts in targets:
            try:
                st = self.open_store(name, opts).status()
            except (StoreError, InvalidIdent) as x:
                bad.append((name, str(x), getattr(x, "fix", None)))
                continue
            if not st.ready:
                bad.append((name, st.detail, st.fix))
        return bad

    def _reuse(self, site, pl, proj, var, recipe, check, want=((), {}), only=None):
        """Reuse the one live ledger key that matches (only: these candidates instead of every
        matching key). Several -> needs_human "ambiguous" listing them; never a silent pick."""
        pool = only if only is not None else [x for x in self.ledger.load() if x.get("site") == site
                                               and x.get("status") == "active" and valid("key_id", x.get("id") or "")
                                               and _perms.matches(x, *want)]
        entries = sorted(pool, key=lambda x: x.get("createdAt") or "", reverse=True)
        if len(entries) > 1:
            cands = [_labels.candidate(x) for x in entries]
            return result("needs_human", action="ambiguous", site=site, var=var, candidates=cands,
                          human=human(f"{len(entries)} live {site} keys match; Keystand won't pick one for you. "
                                      + _labels.how_to_choose(site), f"keystand-py get {site} --id {entries[0]['id']}"))
        blocked = []
        for e in entries:
            secret, errors = self._read_any(e, prefer=pl.names())
            if secret is None:
                blocked += errors
                continue
            ok = check(recipe, secret.reveal_str()) if check else None
            if ok is False:
                self.ledger.update(e["id"], lambda x: x.__setitem__("status", "invalid"))
                continue
            e = self.ledger.get(e["id"])
            e, delivered, pending, notes = self._deliver(e, secret, pl.targets, proj, var)
            self.ledger.update(e["id"], lambda x: x.__setitem__("var", var))
            return self._outcome("reused", site, e, var, delivered, pending, notes)
        if blocked:
            p, x = blocked[0]
            return result("needs_human", site=site, var=var,
                          human=human(f"A {site} key exists but {p['store']} couldn't be read ({x.kind}): "
                                      f"{x.fix or 'unlock it'}. Keystand won't mint a duplicate.",
                                      f"keystand-py get {site} (or --new to mint another key anyway)"))
        return None

    def _get_by_id(self, site, ref, pl, proj, var, recipe, check, want):
        """`get --id`: exactly this key, or needs_human (exit 2). Never mints, never adopts."""
        e, prob, hits = _labels.resolve_id(self.ledger.load(), ref)
        then = f"keystand-py list (then keystand-py get {site} --id <key_id>)"
        if prob:
            return result("needs_human", action="not_found", site=site, var=var, human=human(prob, then),
                          candidates=[_labels.candidate(x) for x in hits] if len(hits) > 1 else None)
        if e.get("site") != site:
            return result("needs_human", action="not_found", site=site, var=var,
                          human=human(f"key {e['id']} is a {e.get('site')} key, not {site}", then))
        if e.get("status") != "active":
            return result("needs_human", action="not_found", site=site, var=var,
                          human=human(f"key {e['id']} is {e.get('status')}, so it can't be used; --id never mints. "
                                      f"Pick another key, or make one: keystand-py get {site} --label <name>", then))
        lack = _perms.missing(e, *want)
        if lack:
            return result("needs_human", action="not_found", site=site, var=var,
                          human=human(f"key {e['id']} isn't recorded with {', '.join(lack)} "
                                      f"(keystand-py perms {e['id']} to see or record what it can do)", then))
        r = self._reuse(site, pl, proj, var, recipe, check, want, only=[e])
        if r:
            return r
        return result("needs_human", action="not_found", site=site, var=var, human=human(
            f"key {e['id']} failed the site's check and is now marked invalid; --id never mints. "
            f"Make a new one: keystand-py get {site} --label <name>", then))

    def _adopt(self, site, pl, proj, var, recipe, check, prefix, want=((), {})):
        known = {x.get("id") for x in self.ledger.load()}
        sources = []
        for n in [pl.recovery] + pl.names() + self.cfg.reuse_from():
            if n and n in self.registry and n not in sources and self.registry[n].caps.find:
                sources.append(n)
        for n in sources:
            try:
                s = self.open_store(n, pl.opts(n))
                found = s.find(Query(site))
            except (StoreError, InvalidIdent):
                continue
            for p in found:
                kid = p.get("key_id")
                if not valid("key_id", kid or "") or kid in known:
                    continue
                try:
                    secret = self.open_store(n, scope=p.get("scope")).read(p)
                except (StoreError, InvalidIdent):
                    continue
                if secret.sha256()[:12] != kid:
                    continue   # the item's id doesn't match its value: tampered or not ours
                meta = None
                try:   # perms/scope the item carries (stores with labels/tags/fields); else unknown
                    meta = _perms.decode(self.open_store(n, scope=p.get("scope")).meta(p))
                except (StoreError, InvalidIdent):
                    pass
                cand = {"perms": meta[0], "scope": meta[1]} if meta else {}
                if any(want) and not _perms.matches(cand, *want):
                    continue
                if check and check(recipe, secret.reveal_str()) is False:
                    continue
                e = {"id": kid, "site": site, "status": "active", "label": None, "account": None, "profile": None,
                     "hint": key_hint(secret.reveal_str(), prefix), "sha256": secret.sha256(), "createdAt": now(),
                     "source": f"adopted:{n}", "v": 2, "pointers": [self._clean(p)], "pending": [], "var": var}
                if meta:
                    _perms.set_on(e, meta[0], meta[1], source="import", at=now())   # restored from the store
                with self.ledger.edit() as entries:
                    entries.append(e)
                e, delivered, pending, notes = self._deliver(e, secret, pl.targets, proj, var)
                return self._outcome("adopted", site, e, var, delivered, pending, notes)
        return None

    def record_new(self, site, secret, pl, proj, var, *, row_id=None, label=None, prefix="", account=None,
                   profile=None, source="extension", perms=None):
        """A freshly minted key: recovery store first, then the ledger, then the other stores.
        perms: {"perms": [...], "scope": {...}, "source": "user"|"recipe"|"import"} to record, or None."""
        sha = secret.sha256()
        kid = sha[:12]
        e = {"id": kid, "site": site, "status": "active", "label": label if valid("label", label or "") else None,
             "account": account if valid("account", account or "") else None,
             "profile": profile if valid("account", profile or "") else None,
             "hint": key_hint(secret.reveal_str(), prefix), "sha256": sha, "createdAt": now(), "source": source,
             "v": 2, "pointers": [], "pending": [], "var": var}
        fp = _fp.try_fingerprint(self.home, secret)   # keyed hash (kgstores/fingerprint.py); None if no salt store
        if fp:
            e["fingerprint"] = fp
        if perms:
            _perms.set_on(e, perms.get("perms") or [], perms.get("scope") or {}, source=perms.get("source") or "user",
                          at=e["createdAt"])
        rec_ptr, rec_err = None, None
        if pl.recovery:
            try:
                rec_ptr = self._clean(self.open_store(pl.recovery, pl.opts(pl.recovery)).store(self.ctx(e, proj, var), secret))
            except (StoreError, InvalidIdent) as x:
                rec_err = x
        with self.ledger.edit() as entries:
            old = next((x for x in entries if x.get("sha256") == sha), None)
            entries[:] = [x for x in entries if x.get("id") != row_id]
            if old:
                if perms:
                    for k in ("perms", "scope", "permsSource", "permsAt"):
                        old[k] = e[k]
                if fp and not old.get("fingerprint"):
                    old["fingerprint"] = fp
                e = old
                e.setdefault("pointers", [])
                e.setdefault("pending", [])
                e["v"] = 2
            else:
                entries.append(e)
            if rec_ptr:
                e["pointers"] = [q for q in e["pointers"] if not (q["store"] == rec_ptr["store"] and q["loc"] == rec_ptr["loc"])] + [rec_ptr]
            elif pl.recovery:
                e["pending"].append({"op": "store", "store": pl.recovery, "opts": {}, "var": var, "project": proj.id,
                                     "error": getattr(rec_err, "kind", "error"), "message": str(rec_err)[:200], "at": now()})
        rest = [(n, o) for n, o in pl.targets if n != pl.recovery]
        e, delivered, pending, notes = self._deliver(e, secret, rest, proj, var)
        if rec_ptr:
            delivered.insert(0, {"store": pl.recovery, "to": self._describe(rec_ptr)})
        else:
            readable = [p for p in e.get("pointers") or [] if self.registry[p["store"]].caps.read]
            pending.insert(0, {"store": pl.recovery, "error": getattr(rec_err, "kind", "error"),
                               "message": str(rec_err)[:200], "fix": getattr(rec_err, "fix", None)})
            where = ", ".join(p["store"] for p in readable) or "nowhere readable"
            return result("needs_human", action="minted", site=site, entry=e, var=var, delivered=delivered,
                          pending=pending, notes=notes,
                          human=human(f"The new key couldn't be saved to the recovery store ({rec_err}); it is in: "
                                      f"{where}. Fix the store, then run `keystand-py sync`" +
                                      ("" if readable else f", or revoke the key on {site}: keystand-py revoke {e['id']} --yes"),
                                      "keystand-py sync"))
        return self._outcome("minted", site, e, var, delivered, pending, notes)

    def import_key(self, site, secret, *, var, label=None, account=None, prefix="", source="import", perms=None,
                   scope=None):
        """Track a key the user already has: recovery store + ledger (no other delivery).
        perms/scope (optional): what the user says this key can do, recorded with permsSource "import"."""
        validate("site", site)
        if label is not None:
            try:
                _labels.check(label)
            except _labels.LabelError as x:
                return result("error", site=site, error=str(x), var=var)
            other = _labels.taken_by(self.ledger.load(), site, label, account, exclude=secret.sha256()[:12])
            if other:
                return result("error", site=site, var=var, error=f"label {label} is already used by live {site} key "
                              f"{other['id']}; labels are unique per site and account (keystand-py label <id> NEW renames)")
        rec = None
        if perms is not None or scope is not None:
            try:
                rec = {"perms": _perms.check_perms(perms or []), "scope": _perms.check_scope(scope or {}),
                       "source": "import"}
            except _perms.PermsError as x:
                return result("error", site=site, error=str(x), var=var)
        pl = _config.Plan([(self.cfg.recovery(), self.cfg.store_opts(self.cfg.recovery() or ""))] if self.cfg.recovery() else [],
                          self.cfg.recovery(), "import")
        h = self._preflight(pl)
        if h:
            return result("needs_human", site=site, var=var, human=h)
        return self.record_new(site, secret, pl, Project(), var, label=label, prefix=prefix, account=account,
                               source=source, perms=rec)

    # ---------- revoke (after the site said yes) ----------
    def _superseded(self, e, p):
        for x in self.ledger.load():
            if x.get("id") != e["id"] and x.get("status") == "active":
                for q in x.get("pointers") or []:
                    if q.get("store") == p.get("store") and q.get("loc") == p.get("loc") and (q.get("at") or "") >= (p.get("at") or ""):
                        return True
        return False

    def _delete_one(self, e, p, proj):
        if p.get("store") not in self.registry:
            raise StoreError("unknown store in pointer", kind="invalid")
        if self._superseded(e, p):
            return "superseded"
        return self.open_store(p["store"], scope=p.get("scope")).delete(p, self.ctx(e, proj))

    def cleanup(self, eid, proj=None):
        """Delete every copy of a revoked key, recovery store last. Returns (deleted, pending)."""
        proj = proj or Project()
        e = self.ledger.update(eid, lambda x: (x.__setitem__("status", "revoked"),
                                               x.setdefault("revokedAt", now())))
        rec = self.cfg.recovery()
        ptrs = sorted(e.get("pointers") or [], key=lambda p: p.get("store") == rec)
        deleted, pending = [], []
        for p in ptrs:
            try:
                how = self._delete_one(e, p, proj)
            except (StoreError, InvalidIdent) as x:
                kind = getattr(x, "kind", "invalid")
                item = {"op": "delete", "store": p["store"], "loc": p["loc"], "error": kind, "message": str(x)[:200],
                        "fix": getattr(x, "fix", None), "at": now()}
                pending.append({"store": p["store"], "error": kind, "message": str(x)[:200], "fix": item["fix"]})
                self.ledger.update(eid, lambda x_, item=item: x_.__setitem__("pending", [
                    q for q in x_.get("pending") or [] if not (q.get("op") == "delete" and q.get("loc") == item["loc"])] + [item]))
                continue
            deleted.append({"store": p["store"], "to": self._describe(p), "result": how})
            self.ledger.update(eid, lambda x_, p=p: (
                x_.__setitem__("pointers", [q for q in x_.get("pointers") or [] if not (q["store"] == p["store"] and q["loc"] == p["loc"])]),
                x_.__setitem__("pending", [q for q in x_.get("pending") or [] if not (q.get("op") == "delete" and q.get("loc") == p["loc"])])))
        return deleted, pending

    # ---------- sync ----------
    def sync(self, proj=None, only=None):
        """Retry every pending store/delete. Returns a result dict (status ok|partial|needs_human)."""
        proj = proj or Project()
        done, left, attention = [], [], []
        for e in self.ledger.load():
            if only and e.get("id") != only:   # only: an exact id (the CLI resolves prefixes and labels)
                continue
            if e.get("status") == "pending":
                attention.append(f"{e['site']}: a mint was interrupted ({e.get('createdAt')}); check the site's keys "
                                 "page for a key Keystand never stored")
                continue
            items = list(e.get("pending") or [])
            if not items:
                continue
            secret = None
            for it in items:
                name = it.get("store")
                if name not in self.registry:
                    continue
                if it.get("op") == "delete":
                    p = next((q for q in e.get("pointers") or [] if q["store"] == name and q["loc"] == it.get("loc")), None)
                    if not p:
                        self.ledger.update(e["id"], lambda x, it=it: x.__setitem__("pending", [q for q in x.get("pending") or [] if q is not it and q != it]))
                        continue
                    try:
                        how = self._delete_one(e, p, proj)
                    except (StoreError, InvalidIdent) as x:
                        left.append({"store": name, "key_id": e["id"], "op": "delete", "error": getattr(x, "kind", "invalid"),
                                     "fix": getattr(x, "fix", None), "message": str(x)[:200]})
                        continue
                    self.ledger.update(e["id"], lambda x, p=p, it=it: (
                        x.__setitem__("pointers", [q for q in x.get("pointers") or [] if not (q["store"] == p["store"] and q["loc"] == p["loc"])]),
                        x.__setitem__("pending", [q for q in x.get("pending") or [] if q != it])))
                    done.append({"store": name, "key_id": e["id"], "op": "delete", "result": how})
                    continue
                if e.get("status") != "active":
                    continue
                if name == "env" and it.get("project") != proj.id:
                    left.append({"store": name, "key_id": e["id"], "op": "store", "error": "unreachable",
                                 "fix": "run `keystand-py sync` inside that project", "message": "env: different project"})
                    continue
                if secret is None:
                    secret, errs = self._read_any(e)
                    if secret is None:
                        left.append({"store": name, "key_id": e["id"], "op": "store", "error": "no_source",
                                     "fix": (errs[0][1].fix if errs else None),
                                     "message": "no readable copy of the key is reachable"})
                        continue
                p_proj = proj
                if name == "env":
                    p_proj = Project(proj.root, proj.id, Path(proj.root) / (it.get("file") or ".env"))
                ee, delivered, pend, _ = self._deliver(e, secret, [(name, it.get("opts") or {})], p_proj,
                                                       it.get("var") or e.get("var"))
                if delivered:
                    done.append({"store": name, "key_id": e["id"], "op": "store", "to": delivered[0]["to"]})
                else:
                    left += [{**p_, "key_id": e["id"], "op": "store"} for p_ in pend]
        status = "ok" if not left else "partial"
        h = None
        if left and left[0].get("fix"):
            h = human(f"{left[0]['store']}: {left[0]['fix']}", "keystand-py sync")
        if attention and not left:
            status, h = "needs_human", human(attention[0])
        r = result(status, action="synced", delivered=done, pending=left, human=h, notes=attention)
        return r
