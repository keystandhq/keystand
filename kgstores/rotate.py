"""`keystand-py rotate`: replace a key everywhere it lives, then retire the old one after a grace period.

State is kept on the OLD ledger row (`rotation`), so a crash at any point is resumable and nothing in it
is a secret or a path:
  {"id", "state": minting|writing|retiring|finished|aborted, "startedAt", "newId", "graceUntil",
   "targets": [{"store", "opts", "name", "certainty", "project"?, "file"?, "state": todo|done|failed, "error"?}],
   "unconfirmed": [{"store", "name", "where", "certainty"}]}

Steps (docs/stores-plan.md section 4):
  plan (where) -> old row "retiring" (frees its label) -> mint the new key (same site, label, perms, scope,
  profile) -> check it -> write every confirmed place -> "retiring" with graceUntil -> later `--finish`
  revokes the old key once the grace passed and the site doesn't show it used since the rotation.
Failure before the writes: the old row goes back to "active"; a new key is revoked (or kept as "orphan",
out of reuse). Failure during the writes: the targets say exactly which places have the new value;
`rotate --resume` (or `keystand-py sync` for the recorded pending deliveries) finishes them.

The mint, check, revoke and last-used calls are injected (the CLI wires the helper, the recipe check and
Cloudflare's API), so every branch is tested with fakes.
"""
import datetime
import uuid
from pathlib import Path

from . import facts as _facts
from . import fingerprint as _fp
from . import flow as _flow
from . import stores as _h
from .base import InvalidIdent, NotSupported, StoreError, now, valid
from .registry import STORES

SCHEMA = "keystand.rotate/1"
DEFAULT_GRACE = datetime.timedelta(days=3)
NO_SIGNAL_WAIT = datetime.timedelta(days=7)   # sites that don't show last use (docs/key-lifecycle-ux.md §8.3)
EXIT = {"ok": 0, "needs_human": 2, "partial": 3, "error": 1}
NEVER = datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)   # last_used: "the site says never used"


def parse_duration(s) -> datetime.timedelta:
    """'3d', '12h', '30m', '0' -> timedelta. Raises ValueError."""
    s = str(s).strip().lower()
    if s in ("0", "0d", "0h", "none"):
        return datetime.timedelta(0)
    unit = s[-1:]
    try:
        n = int(s[:-1]) if unit in "dhm" else int(s)
    except ValueError:
        raise ValueError(f"bad duration {s!r}: use 3d, 12h or 30m")
    if n < 0 or n > 3650 * 24 * 60:
        raise ValueError(f"bad duration {s!r}")
    return {"d": datetime.timedelta(days=n), "h": datetime.timedelta(hours=n), "m": datetime.timedelta(minutes=n)}.get(
        unit, datetime.timedelta(days=n))


def _iso(dt):
    return dt.astimezone(datetime.timezone.utc).isoformat(timespec="seconds")


class Rotator:
    """mint(old_entry, label) -> keystand.result/1 (a new key in the recovery store + ledger).
    check(entry) -> True | False | None.  revoke(entry) -> keystand.result/1.
    last_used(entry) -> datetime | None (None = the site doesn't say).
    ready(store, opts) -> (ready: bool, detail, fix): is the store usable right now (unlocked, signed in)?
    Default: the store's own status() probe."""

    def __init__(self, fl, *, mint, check, revoke, last_used=None, recipes=None, clock=None, ready=None):
        self.fl = fl
        self.mint, self.check, self.revoke = mint, check, revoke
        self.last_used = last_used or (lambda e: None)
        self.ready = ready or self._store_ready
        self.recipes = recipes or {}
        self.clock = clock or (lambda: datetime.datetime.now(datetime.timezone.utc))

    # ---------- helpers ----------
    def _get(self, eid):
        return self.fl.ledger.get(eid)

    def _update(self, eid, fn):
        return self.fl.ledger.update(eid, fn)

    def _store_ready(self, store, opts):
        try:
            st = self.fl.open_store(store, opts=opts).status()
        except Exception as x:   # noqa: BLE001  (a probe that can't run is "not ready", never "ready")
            return False, f"couldn't check it ({type(x).__name__})", None
        return bool(st.ready), st.detail, st.fix

    def preflight(self, writes):
        """Every store the rotation will write (and the recovery store the new key lands in) must be
        ready now, before anything is minted. Returns the places that aren't: [{store, name, detail, fix}]."""
        probes, out = {}, []
        rec = self.fl.cfg.recovery()
        todo = [(t["store"], dict(t.get("opts") or {}), t.get("name")) for t in writes]
        if rec and rec in STORES:
            todo.append((rec, {}, None))
        for store, opts, name in todo:
            k = (store, tuple(sorted(opts.items())))
            if k not in probes:
                try:
                    probes[k] = self.ready(store, opts)
                except Exception as x:   # noqa: BLE001
                    probes[k] = (False, f"couldn't check it ({type(x).__name__})", None)
            ok, detail, fix = probes[k]
            if not ok and not any(o["store"] == store and o.get("name") == name for o in out):
                out.append({"store": store, "name": name, "detail": detail, "fix": fix})
        return out

    def _set_rot(self, eid, **fields):
        def f(x):
            r = dict(x.get("rotation") or {})
            r.update(fields)
            x["rotation"] = r
        return self._update(eid, f)

    def _result(self, status, *, old=None, new=None, plan=None, done=(), failed=(), after=(), notes=(), human=None,
                error=None, action="rotated", **extra):
        return {"schema": SCHEMA, "status": status, "exit": EXIT[status], "action": action, **extra,
                "key_id": (old or {}).get("id"), "label": (old or {}).get("label"), "site": (old or {}).get("site"),
                "new_key_id": (new or {}).get("id"), "new_hint": (new or {}).get("hint"),
                "plan": plan, "written": list(done), "failed": list(failed), "after": list(after),
                "notes": list(notes), "human": human, "error": error}

    def refuse(self, e):
        if not e:
            return "no such key"
        if e.get("label") in ("keystand-token-creator", "keyrack-token-creator", "keygal-token-creator"):   # + before the renames
            return "that is Keystand's Cloudflare token creator; rotate it in the Cloudflare dashboard, then " \
                   "`keystand-py cloudflare setup`"
        if e.get("derivedFrom"):
            return f"this key is derived from {e['derivedFrom']}; rotate that one"
        if e.get("status") != "active":
            return f"key is {e.get('status')}, not active"
        if not valid("key_id", e.get("id") or ""):
            return "not a finished ledger key"
        return None

    # ---------- plan ----------
    def plan(self, old, repo=None, scan_hits=()):
        """{"targets": [...writable confirmed places], "unconfirmed": [...], "manual": [...], "unwritable": [...]}.
        `scan_hits`: kgstores/scan.py hits for this key (paths are output only)."""
        cx = _h.Ctx(self.fl, self.fl.ledger.load(), proj=_flow.Project.at(self.fl.cfg, start=repo) if repo else None)
        rec = self.fl.cfg.recovery()
        targets, unconfirmed, unwritable, manual = [], [], [], []
        seen = set()

        def writable(store, opts):
            cls = STORES.get(store)
            if not cls or cls.caps.detect_only:
                return False, "this store can't be written"
            if cls.caps.argv_secret and not self.fl.cfg.allow_argv:
                return False, "it only takes keys on the command line (allow_argv_secrets)"
            return True, None

        for p in old.get("pointers") or []:
            if p.get("store") == rec and str(p.get("loc", "")).endswith(old["id"]):
                continue   # the old key's own recovery item: the new key gets its own
            place = _h.verify_pointer(cx, old, p)
            name = place["name"]
            t = {"store": p["store"], "opts": {k: v for k, v in (p.get("scope") or {}).items()},
                 "name": name, "certainty": place.get("certainty"), "where": place.get("where"), "state": "todo"}
            if p["store"] == "env":
                sc = p.get("scope") or {}
                t.update(project=sc.get("project"), file=sc.get("file"), opts={})
            key = (t["store"], name, tuple(sorted(t["opts"].items())), t.get("project"), t.get("file"))
            if key in seen:
                continue
            seen.add(key)
            if place.get("note") == "gone":
                t["certainty"] = "gone"
                unwritable.append({**t, "why": "no longer there"})
                continue
            ok, why = writable(t["store"], t["opts"])
            if not ok:
                unwritable.append({**t, "why": why})
            elif _h.confirmed(t["certainty"]) or place.get("error"):
                # an unreachable store (error) still has Keystand's delivery record: try to write it
                targets.append(t)
            else:
                unconfirmed.append(t)
        if repo:
            rr = _h.where_repo(cx, repo, self.recipes)
            names = {old.get("var")} | _h.recipe_names(self.recipes, old.get("site"))
            det = {(d["store"]): d for d in _h.detect(repo)}
            for name, items in rr["names"].items():
                for it in items:
                    if it.get("store") == "file":
                        continue
                    mine = it.get("key_id") == old["id"]
                    unknown = it.get("key_id") is None and name in names
                    if not (mine or unknown):
                        continue
                    opts = {k: v for k, v in ((det.get(it["store"]) or {}).get("opts") or {}).items()}
                    t = {"store": it["store"], "opts": opts, "name": name, "certainty": it.get("certainty"),
                         "where": it.get("target"), "state": "todo"}
                    if it["store"] == "env":
                        pid = self.fl.cfg.project_id(Path(repo).resolve())
                        t.update(project=pid, file=it.get("file") or ".env", opts={})
                    key = (t["store"], name, tuple(sorted(t["opts"].items())), t.get("project"), t.get("file"))
                    if key in seen:
                        continue
                    seen.add(key)
                    ok, why = writable(t["store"], t["opts"])
                    if not ok:
                        unwritable.append({**t, "why": why})
                    elif mine and _h.confirmed(t["certainty"]):
                        targets.append(t)
                    else:
                        unconfirmed.append(t)
        for h in scan_hits:
            if h.get("kind") == "repo" and repo:
                rel = Path(h["path"]).name
                if Path(h["path"]).parent == Path(repo).resolve() and (rel.startswith(".env") or rel.endswith(".env")) \
                        and h.get("var") and valid("var", h["var"]):
                    pid = self.fl.cfg.project_id(Path(repo).resolve())
                    key = ("env", h["var"], (), pid, rel)
                    if key not in seen:
                        seen.add(key)
                        targets.append({"store": "env", "opts": {}, "name": h["var"], "certainty": "fingerprint",
                                        "project": pid, "file": rel, "where": f".env: {h['var']} ({rel})", "state": "todo"})
                    continue
            manual.append({k: h.get(k) for k in ("path", "line", "var", "kind")})
        return {"targets": targets, "unconfirmed": unconfirmed, "unwritable": unwritable, "manual": manual}

    # ---------- the rotation ----------
    def rotate(self, old, *, grace=None, include_unconfirmed=False, dry_run=False, repo=None,
               scan_hits=(), redeploy=False):
        """grace None = the default (3 days; 7 after the rotation for sites that don't show last use).
        A grace the caller gives is used as given."""
        why = self.refuse(old)
        if why:
            return self._result("error", old=old, error=why)
        if _facts.needs_row_confirm(old):   # adopted from a vault: facts never authorise the old key's revoke
            return self._result("needs_human", old=old, action="refused", reason="confirm_row", human=_flow.human(
                confirm_row_text(old), f"keystand-py rotate {old['id']}"))
        grace_set = grace is not None
        grace = DEFAULT_GRACE if grace is None else grace
        plan = self.plan(old, repo, scan_hits)
        writes = plan["targets"] + (plan["unconfirmed"] if include_unconfirmed else [])
        public_plan = self._public_plan(plan, include_unconfirmed)
        # Preflight (G9): a locked or signed-out store found now costs nothing; found after the mint it
        # leaves a half-done rotation. Nothing has been changed yet.
        not_ready = self.preflight(writes)
        if not_ready:
            first = not_ready[0]
            names = ", ".join(f"{x['store']}" + (f" ({x['detail']})" if x.get("detail") else "") for x in not_ready)
            hum = _flow.human(f"{first.get('fix') or 'unlock or sign in to ' + first['store']}"
                              + (f" (and {len(not_ready) - 1} more: see notReady)" if len(not_ready) > 1 else ""),
                              f"keystand-py rotate {old['id']}")
            notes = self._plan_notes(plan, include_unconfirmed) + [
                f"not ready: {names}. Nothing was changed" + ("" if dry_run else "; no key was made")]
            return self._result("needs_human", old=old, plan=public_plan, action="dry-run" if dry_run else "refused",
                                reason="locked_store", notReady=not_ready, human=hum, notes=notes)
        if dry_run:
            return self._result("ok", old=old, plan=public_plan, action="dry-run", notes=self._plan_notes(plan, include_unconfirmed))
        rid = uuid.uuid4().hex[:8]
        started = _iso(self.clock())
        stored_targets = [{k: v for k, v in t.items() if k != "where"} for t in writes]
        unconf = [{"store": t["store"], "name": t["name"], "certainty": t["certainty"]} for t in plan["unconfirmed"]
                  if not include_unconfirmed]
        # what was left holding the old key, for --finish (no paths: kind and variable name only)
        manual = [{"kind": m.get("kind"), **({"var": m["var"]} if m.get("var") and valid("var", m["var"]) else {})}
                  for m in plan["manual"]]
        unwritable = [{"store": t["store"], "name": t["name"], "why": t.get("why")} for t in plan["unwritable"]
                      if t.get("certainty") != "gone"]
        self._update(old["id"], lambda x: (x.__setitem__("status", "retiring"), x.__setitem__("rotation", {
            "id": rid, "state": "minting", "startedAt": started, "targets": stored_targets, "unconfirmed": unconf,
            "manual": manual, "unwritable": unwritable,
            "graceSeconds": int(grace.total_seconds()), "graceSet": grace_set})))
        label = old.get("label")
        try:
            res = self.mint(old, label)
        except Exception as x:   # anything: the old key must not stay half-retired
            self._restore(old["id"], f"mint failed: {type(x).__name__}")
            return self._result("error", old=old, plan=public_plan, error=f"minting the new key failed ({x}); nothing changed")
        nid = (res or {}).get("key_id")
        if not nid or (res or {}).get("status") not in ("ok", "partial") or nid == old["id"]:
            self._restore(old["id"], "mint failed")
            st = "needs_human" if (res or {}).get("status") == "needs_human" else "error"
            return self._result(st, old=old, plan=public_plan, human=(res or {}).get("human"),
                                error=(res or {}).get("error") or "no new key was made; nothing changed")
        new = self._adopt_new(old, nid)
        ok = None
        try:
            ok = self.check(new)
        except Exception:   # noqa: BLE001  (a check that can't run is "unknown", not a failure)
            ok = None
        if ok is False:
            return self._abort_new(old, new, public_plan, "the new key failed the site's check")
        self._set_rot(old["id"], state="writing", newId=nid)
        self.fl.refresh_facts(old["id"], "rotated", _facts.detail("->", nid))   # the old key's facts: rotating
        return self._write(old["id"], public_plan, redeploy=redeploy, cwd=repo,
                           notes=[] if ok else ["the site has no check endpoint: the new key wasn't tested"])

    def _public_plan(self, plan, include_unconfirmed):
        def pub(t):
            return {k: t.get(k) for k in ("store", "name", "where", "certainty", "file") if t.get(k) is not None}
        return {"write": [pub(t) for t in plan["targets"] + (plan["unconfirmed"] if include_unconfirmed else [])],
                "unconfirmed": [] if include_unconfirmed else [pub(t) for t in plan["unconfirmed"]],
                "unwritable": [{**pub(t), "why": t.get("why")} for t in plan["unwritable"]],
                "manual": plan["manual"]}

    def _plan_notes(self, plan, include_unconfirmed):
        n = []
        if plan["unconfirmed"] and not include_unconfirmed:
            n.append(f"{len(plan['unconfirmed'])} place(s) may hold this key but can't be confirmed; they are left "
                     "alone (pass --include-unconfirmed to overwrite them)")
        if plan["manual"]:
            n.append(f"{len(plan['manual'])} other copy/copies found locally (shell history, other files, git "
                     "history): update or remove them by hand")
        return n

    def _restore(self, oid, why):
        def f(x):
            x["status"] = "active"
            r = dict(x.get("rotation") or {})
            r.update(state="aborted", abortedAt=now(), why=why)
            x["rotation"] = r
        self._update(oid, f)

    def _adopt_new(self, old, nid):
        def f(x):
            x["rotatedFrom"] = old["id"]
            if old.get("label"):
                if x.get("label") and x.get("label") != old["label"] and "siteLabel" not in x:
                    x["siteLabel"] = x["label"]
                x["label"] = old["label"]
            for k in ("perms", "scope", "permsSource", "permsAt"):
                if k in old and k not in x:
                    x[k] = old[k]
            if old.get("var") and not x.get("var"):
                x["var"] = old["var"]
            if old.get("profile") and not x.get("profile"):
                x["profile"] = old["profile"]
        new = self._update(nid, f)
        if not new.get("fingerprint"):
            try:
                s = self.fl._read_any(new)[0]
            except (StoreError, InvalidIdent):
                s = None
            fpv = _fp.try_fingerprint(self.fl.home, s) if s is not None else None
            if fpv:
                new = self._update(nid, lambda x: x.__setitem__("fingerprint", fpv))
        return new

    def _abort_new(self, old, new, plan, why):
        notes = []
        try:
            r = self.revoke(new)
            revoked = (r or {}).get("status") in ("ok", "partial")
        except Exception:   # noqa: BLE001
            revoked = False
        if not revoked:
            def orphan(x):
                x["status"] = "orphan"
                lab = f"orphan-{x['id']}"
                if x.get("label") and "siteLabel" not in x:
                    x["siteLabel"] = x["label"]
                x["label"] = lab
            self._update(new["id"], orphan)
            notes.append(f"the new key {new['id']} couldn't be revoked; it is marked orphan (never reused): revoke it "
                         f"on {new.get('site')} by hand")
        self._restore(old["id"], why)
        return self._result("error", old=old, new=new, plan=plan, notes=notes,
                            error=f"{why}; the old key is untouched and still active")

    def _ctx_project(self, t, cwd):
        if t["store"] != "env":
            return _flow.Project(), None
        root = None
        if cwd:
            from . import config as _config
            root = _config.project_root(cwd)
        if not root or self.fl.cfg.project_id(root) != t.get("project"):
            return None, "run `keystand-py rotate --resume` inside that project (its .env is there)"
        f = t.get("file") or ".env"
        return _flow.Project(root, t["project"], Path(root) / f), None

    def _write(self, oid, plan, *, redeploy=False, notes=(), cwd=None):
        old = self._get(oid)
        rot = old.get("rotation") or {}
        new = self._get(rot.get("newId") or "")
        if not new:
            return self._result("error", old=old, error="the new key isn't in the ledger any more")
        try:
            secret = self.fl._read_any(new)[0]
        except (StoreError, InvalidIdent):
            secret = None
        if secret is None:
            return self._result("partial", old=old, new=new, plan=plan, error="the new key isn't readable from the "
                                "recovery store; unlock it and run keystand-py rotate --resume", notes=notes)
        done, failed, after = [], [], []
        targets = list(rot.get("targets") or [])
        for i, t in enumerate(targets):
            if t.get("state") == "done":
                continue
            proj, why = self._ctx_project(t, cwd)
            if proj is None:
                t.update(state="failed", error=why)
                failed.append({"store": t["store"], "name": t["name"], "error": why})
                continue
            new = self._get(new["id"])
            _, delivered, pending, _ = self.fl._deliver(new, secret, [(t["store"], dict(t.get("opts") or {}))],
                                                        proj, t["name"])
            if delivered:
                t.update(state="done", at=now())
                t.pop("error", None)
                done.append({"store": t["store"], "name": t["name"], "to": delivered[0].get("to")})
                try:
                    h = self.fl.open_store(t["store"], opts=t.get("opts"))
                    a = h.after_update({"scope": t.get("opts") or {}})
                except (StoreError, InvalidIdent):
                    a = None
                if a and a.get("kind") != "none":
                    entry = {"store": t["store"], "name": t["name"], **a}
                    if redeploy and a.get("can_redeploy"):
                        try:
                            entry["redeployed"] = h.redeploy({"scope": t.get("opts") or {}})
                        except (StoreError, NotSupported) as x:
                            entry["redeploy_error"] = str(x)
                    if entry not in after:
                        after.append(entry)
            else:
                msg = (pending[0].get("message") if pending else "not delivered")
                t.update(state="failed", error=msg)
                failed.append({"store": t["store"], "name": t["name"], "error": msg,
                               "fix": pending[0].get("fix") if pending else None})
            targets[i] = t
            self._set_rot(oid, targets=targets)
        if failed:
            return self._result("partial", old=self._get(oid), new=new, plan=plan, done=done, failed=failed, after=after,
                                notes=list(notes) + ["some places still have the old key; `keystand-py rotate --resume` "
                                                     "(or `keystand-py sync`) retries them; the old key stays active until then"],
                                human=_flow.human(f"{failed[0]['store']}: {failed[0].get('fix') or failed[0]['error']}",
                                                  f"keystand-py rotate --resume {oid}"))
        grace = datetime.timedelta(seconds=int(rot.get("graceSeconds", DEFAULT_GRACE.total_seconds())))
        until = _iso(self.clock() + grace)
        self._set_rot(oid, state="retiring", graceUntil=until, writtenAt=_iso(self.clock()))
        old = self._get(oid)
        n = list(notes) + [f"old key {oid} stays valid until {until} (grace); then `keystand-py rotate --finish` revokes it"]
        unconf = rot.get("unconfirmed") or []
        manual = (plan or {}).get("manual") or []
        human = None
        if unconf or manual:
            human = _flow.human(f"{len(unconf)} unconfirmed place(s) and {len(manual)} local copy/copies still hold the "
                                "old key (listed above); update them before the grace period ends",
                                f"keystand-py where {oid}")
        return self._result("needs_human" if human else "ok", old=old, new=new, plan=plan, done=done, after=after,
                            notes=n, human=human)

    # ---------- resume ----------
    def resume(self, old, *, cwd=None, redeploy=False):
        rot = (old or {}).get("rotation") or {}
        st = rot.get("state")
        if st == "minting":
            later = [x for x in self.fl.ledger.load() if x.get("site") == old.get("site") and x.get("status") == "active"
                     and x.get("id") != old["id"] and (x.get("createdAt") or "") >= (rot.get("startedAt") or "~")
                     and (x.get("label") == old.get("label") or x.get("rotatedFrom") == old["id"])]
            if len(later) == 1:
                new = self._adopt_new(old, later[0]["id"])
                self._set_rot(old["id"], state="writing", newId=new["id"])
                return self._write(old["id"], None, redeploy=redeploy, cwd=cwd,
                                   notes=["resumed after an interrupted mint (the new key was found in the ledger)"])
            self._restore(old["id"], "interrupted mint")
            return self._result("needs_human", old=old, action="aborted", human=_flow.human(
                f"a rotation of {old['id']} was interrupted while minting; the old key is active again. Check "
                f"{old.get('site')}'s keys page for a key Keystand never stored, then run keystand-py rotate {old['id']} again"))
        if st == "writing":
            return self._write(old["id"], None, redeploy=redeploy, cwd=cwd, notes=["resumed"])
        return self._result("ok", old=old, action="nothing-to-resume",
                            notes=[f"rotation state is {st or 'none'}; nothing to resume"])

    # ---------- finish ----------
    def finish(self, only=None):
        """Revoke retiring keys whose grace has passed and that the site doesn't show in use since the
        rotation. Returns a keystand.rotate/1 summary over all of them."""
        rows, worst = [], "ok"
        order = {"ok": 0, "needs_human": 1, "partial": 2, "error": 3}
        for e in self.fl.ledger.load():
            if e.get("status") != "retiring" or (only and e.get("id") != only):   # only: an exact id
                continue
            rot = e.get("rotation") or {}
            row = {"key_id": e["id"], "site": e.get("site"), "label": e.get("label"), "new_key_id": rot.get("newId")}
            if rot.get("state") != "retiring":
                row.update(result="waiting", why=f"rotation is {rot.get('state')} (keystand-py rotate --resume {e['id']})")
                worst = max(worst, "needs_human", key=order.get)
                rows.append(row)
                continue
            until = _h.ts(rot.get("graceUntil"))
            if until and self.clock() < until:
                row.update(result="waiting", why=f"grace period until {rot['graceUntil']}")
                rows.append(row)
                continue
            try:
                lu = self.last_used(e)
            except Exception:   # noqa: BLE001
                lu = None
            started = _h.ts(rot.get("writtenAt") or rot.get("startedAt"))
            left = self._left(rot)
            if lu is None and left:
                # No usage signal and places were left with the old key: Keystand can't tell whether they still
                # use it, so it never revokes on its own (G11, decision 3).
                row.update(result="held", reason="unknown_usage", left=left,
                           why=f"{e.get('site')} doesn't show when a key was last used, and "
                               f"{self._describe_left(left)} may still hold the old key. Update or remove them "
                               f"(keystand-py where {e['id']}); then revoke it yourself if you're sure: "
                               f"keystand-py revoke {e['id']} --yes")
                worst = max(worst, "needs_human", key=order.get)
                rows.append(row)
                continue
            if lu is None and not rot.get("graceSet") and started and self.clock() < started + NO_SIGNAL_WAIT:
                row.update(result="waiting", why=f"{e.get('site')} doesn't show when a key was last used: the old "
                                                 f"key is revoked {NO_SIGNAL_WAIT.days} days after the rotation, from "
                                                 f"{_iso(started + NO_SIGNAL_WAIT)}")
                rows.append(row)
                continue
            if lu is not None and started and lu > started:
                row.update(result="still-used", lastUsed=_iso(lu),
                           why=f"the site says the old key was used at {_iso(lu)}, after the rotation; something still "
                               f"has it. Find it: keystand-py where {e['id']}")
                worst = max(worst, "needs_human", key=order.get)
                rows.append(row)
                continue
            try:
                r = self.revoke(e)
            except Exception as x:   # noqa: BLE001
                r = {"status": "error", "error": str(x)}
            if (r or {}).get("status") in ("ok", "partial"):
                self._set_rot(e["id"], state="finished", finishedAt=now())
                if left:
                    row["stale"] = left   # the site says nothing used the old key since: these copies are dead
                row.update(result="revoked", lastUsed=_iso(lu) if lu and lu != NEVER else None,
                           usage=("checked: never used" if lu == NEVER else "checked: not used since the rotation")
                           if lu is not None else "unknown (grace period only)")
                if r.get("status") == "partial":
                    worst = max(worst, "partial", key=order.get)
                    row["pending"] = r.get("pending")
            else:
                row.update(result="error", why=(r or {}).get("error") or "revoke failed",
                           human=(r or {}).get("human"))
                worst = max(worst, "needs_human" if (r or {}).get("status") == "needs_human" else "error", key=order.get)
            rows.append(row)
        return {"schema": SCHEMA, "action": "finish", "status": worst, "exit": EXIT[worst], "keys": rows}

    @staticmethod
    def _left(rot):
        """Places the rotation didn't replace: unconfirmed, by hand (local copies), or unwritable."""
        out = [{"place": "unconfirmed", "store": u.get("store"), "name": u.get("name")} for u in rot.get("unconfirmed") or []]
        out += [{"place": "by-hand", "kind": m.get("kind"), **({"name": m["var"]} if m.get("var") else {})}
                for m in rot.get("manual") or []]
        out += [{"place": "unwritable", "store": u.get("store"), "name": u.get("name")} for u in rot.get("unwritable") or []]
        return out

    @staticmethod
    def _describe_left(left):
        parts = []
        for x in left[:4]:
            if x["place"] == "by-hand":
                parts.append(f"a local copy ({x.get('kind') or 'file'}" + (f" {x['name']}" if x.get("name") else "") + ")")
            else:
                parts.append(f"{x.get('store')} {x.get('name') or ''}".strip() + f" ({x['place']})")
        more = f" and {len(left) - 4} more" if len(left) > 4 else ""
        return ", ".join(parts) + more


def confirm_row_text(e) -> str:
    """What a human does before a key this machine got from a vault (or an export) can be rotated or revoked."""
    hint = e.get("siteKeyIdHint")
    return (f"This {e.get('site')} key came from {(_facts.via_of(e) or 'elsewhere').replace('vault:', '')}, so this machine "
            f"hasn't seen its row on the site. Confirm the row yourself, in a terminal: keystand-py match {e['id']} --pick"
            + (f" (the row with site key id {hint} is pre-selected)" if hint else "") + ". Then run this again.")


def expiring(entries, within: datetime.timedelta, today=None):
    """Active keys whose validUntil is within `within` (or already past)."""
    today = today or datetime.datetime.now(datetime.timezone.utc).date()
    limit = today + datetime.timedelta(days=max(0, within.days))
    out = []
    for e in entries:
        if e.get("status") != "active" or not e.get("validUntil"):
            continue
        try:
            d = datetime.date.fromisoformat(str(e["validUntil"])[:10])
        except ValueError:
            continue
        if d <= limit:
            out.append(e)
    return out
