"""Holders: where a key LIVES (recipes say where it comes FROM). See docs/holders-plan.md.

Every sink in kgsinks/registry.py is a holder. Each declares, as class attributes, how to detect that a
repo uses it (`detect_rules`, a table read by `detect_table`), whether and how it can list what it holds
(`list_by` + `list_held`), and what makes a new value take effect (`after` / `after_update`). This module
holds the generic parts: detection, certainty matching, and `keygal where` (one key, or a whole repo).

Certainty (best first): fingerprint (value readable, hash equal), digest (the holder's own digest equals
ours; verified schemes only), delivery (KeyGal's ledger pointer for this place, not changed since our
write), name+date (name present, updated within 10 minutes of the key's creation; no pointer), none.
Rotation writes only to CONFIRMED places (fingerprint, digest, delivery).

Nothing here prints or stores a value: values are read into `Secret`s, hashed in memory and dropped.
"""
import datetime
import hmac
import json
import os
import re
from pathlib import Path

from .base import InvalidIdent, NotSupported, SinkError, valid
from .registry import SINKS

CERTAINTY = ("fingerprint", "digest", "delivery", "name+date", "none")
CONFIRMED = ("fingerprint", "digest", "delivery")
SLACK = datetime.timedelta(minutes=2)
NEAR = datetime.timedelta(minutes=10)
MAX_READ = 256 * 1024
# options a holder needs before it can list (else: "detected, not set up")
REQUIRED = {"fly": ("app",), "wrangler": ("worker",), "vercel": ("project",), "gh-secret": ("repo",),
            "supabase": ("project_ref",), "firebase": ("project",), "railway": ("service",),
            "render": ("service_id",), "doppler": ("project", "config"), "infisical": ("project_id", "environment")}


def ts(s):
    try:
        d = datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)


def rank(c) -> int:
    return CERTAINTY.index(c) if c in CERTAINTY else len(CERTAINTY)


def confirmed(c) -> bool:
    return c in CONFIRMED


# ---------------- detection ----------------
def _read(f: Path):
    try:
        if f.is_symlink() or not f.is_file() or f.stat().st_size > MAX_READ:
            return None
        return f.read_text(errors="ignore")
    except OSError:
        return None


def _json_path(text, path):
    try:
        d = json.loads(text or "")
    except ValueError:
        # jsonc: drop // comments, then retry
        try:
            d = json.loads(re.sub(r"(?m)^\s*//.*$", "", text or ""))
        except ValueError:
            return None
    for part in path.split("."):
        if not isinstance(d, dict):
            return None
        d = d.get(part)
    return d if isinstance(d, str) else None


def _opt_value(root: Path, spec):
    files, kind, pat = spec
    for fn in (files if isinstance(files, tuple) else (files,)):
        text = _read(root / fn)
        if text is None:
            continue
        if kind == "re":
            m = re.search(pat, text, re.M)
            v = m.group(1) if m else None
        elif kind == "json":
            v = _json_path(text, pat)
        else:   # "text": the whole (stripped) file, if it matches pat
            v = text.strip()
            v = v if re.fullmatch(pat, v) else None
        if v is not None and valid("name", v):
            return v
    return None


def detect_table(root) -> list:
    """[{"holder", "why", "opts"}] from every holder's detect_rules."""
    root = Path(root)
    out = []
    for name, cls in SINKS.items():
        for rule in cls.detect_rules:
            hit = None
            for f in (rule.get("file") if isinstance(rule.get("file"), tuple) else (rule.get("file"),)):
                if f and (root / f).is_file():
                    hit = f
                    break
            if not hit and rule.get("dir") and (root / rule["dir"]).is_dir():
                hit = rule["dir"]
            if not hit:
                continue
            opts = {k: v for k, v in ((k, _opt_value(root, spec)) for k, spec in rule.get("opts", {}).items()) if v}
            out.append({"holder": name, "why": rule.get("why") or hit, "opts": opts})
            break
    return out


WF_SECRET = re.compile(r"\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}")
WF_ENV = re.compile(r"^\s*environment:\s*(?:\n\s+name:\s*)?['\"]?([a-z][a-z0-9_-]{0,39})['\"]?\s*$", re.M)


def detect_github(root, repo=None) -> list:
    """Repo-level Actions secrets, environment secrets (jobs with `environment:`) and Dependabot secrets."""
    root = Path(root)
    out = []
    wf = root / ".github" / "workflows"
    names, envs = set(), set()
    if wf.is_dir():
        for f in sorted(list(wf.glob("*.yml")) + list(wf.glob("*.yaml"))):
            t = _read(f) or ""
            names |= set(WF_SECRET.findall(t))
            envs |= set(WF_ENV.findall(t))
    base = {"repo": repo} if repo else {}
    if names:
        out.append({"holder": "gh-secret", "why": "${{ secrets.* }} in .github/workflows", "opts": dict(base),
                    "names": sorted(names)})
        for e in sorted(envs):
            out.append({"holder": "gh-secret", "why": f"jobs with environment: {e}", "opts": {**base, "env": e},
                        "names": sorted(names)})
    for n in ("dependabot.yml", "dependabot.yaml"):
        t = _read(root / ".github" / n)
        if t and WF_SECRET.search(t):
            out.append({"holder": "gh-secret", "why": f".github/{n} registries", "opts": {**base, "app": "dependabot"},
                        "names": sorted(set(WF_SECRET.findall(t)))})
            break
    return out


COMPOSE = ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml")
SSM_RE = re.compile(r"\$\{ssm(?:\([a-z0-9-]*\))?:([^}\s]+)\}|\{\{resolve:ssm(?:-secure)?:([^}:\s]+)")
SM_RE = re.compile(r"\{\{resolve:secretsmanager:([^}:\s]+)|secretsmanager:([A-Za-z0-9/_+=.@-]+)")


def detect_misc(root) -> list:
    """docker-compose env_file entries; AWS SSM / Secrets Manager references (hints only)."""
    root = Path(root)
    out = []
    for n in COMPOSE:
        t = _read(root / n)
        if t is None:
            continue
        files = re.findall(r"env_file:[ \t]*\[?[ \t]*['\"]?([A-Za-z0-9_.][A-Za-z0-9_./-]*)", t) + \
            re.findall(r"^\s*-\s*['\"]?(\.?[A-Za-z0-9_./-]*\.env[A-Za-z0-9_.-]*)['\"]?\s*$", t, re.M)
        if files or "env_file" in t:
            out.append({"holder": "env", "why": f"{n} env_file", "opts": {},
                        "files": sorted({f for f in files if ".." not in f})[:10]})
        break
    refs = []
    for n in ("serverless.yml", "serverless.yaml", "template.yaml", "template.yml", "samconfig.toml"):
        t = _read(root / n)
        if t:
            refs += [("ssm", a or b) for a, b in SSM_RE.findall(t)] + [("secretsmanager", a or b) for a, b in SM_RE.findall(t)]
            if refs:
                out.append({"holder": "aws-sm", "why": f"{n}: {', '.join(sorted({k for k, _ in refs}))} references",
                            "opts": {}, "hint_only": True, "refs": len(refs)})
                break
    return out


def detect(root, sc=None, repo=None) -> list:
    """Every holder the repo uses: project.markers (vaults/deploy targets of `keygal init`), the holder
    tables, GitHub (repo/env/dependabot) and misc hints. One row per (holder, options)."""
    from . import project as _project
    root = Path(root)
    sc = sc if sc is not None else _project.scan(root)
    rows = []
    for name, m in (sc.get("markers") or {}).items():
        if name == "gh-secret":
            continue
        rows.append({"holder": name, "why": m.get("why"), "opts": dict(m.get("opts") or {})})
    seen = {r["holder"] for r in rows}
    rows += [r for r in detect_table(root) if r["holder"] not in seen]
    rows += detect_github(root, repo if repo is not None else _project.github_repo(root))
    rows += detect_misc(root)
    if (sc.get("env_files") or []) and not any(r["holder"] == "env" for r in rows):
        rows.append({"holder": "env", "why": ".env files", "opts": {}})
    return rows


# ---------------- matching ----------------
def certainty(holder, row, entry, ptr=None, secret_of=None) -> str:
    """How sure we are that `row` (from holder.list_held) is this ledger key. Values only in memory."""
    lb = holder.list_by
    if lb == "value":
        try:
            v = holder.held_secret(row)
        except (SinkError, NotSupported, InvalidIdent, OSError, KeyError):
            v = None
        if v is not None:
            return "fingerprint" if v.sha256() == entry.get("sha256") else "none"
    if row.get("digest") and holder.digest_verified and secret_of is not None:
        s = secret_of(entry)
        if s is not None:
            try:
                ours = holder.digest(s)
            except NotSupported:
                ours = None
            if ours:
                return "digest" if hmac.compare_digest(str(ours).lower(), str(row["digest"]).lower()) else "none"
    upd = ts(row.get("updated"))
    if ptr is not None:
        ours = ts(ptr.get("at"))
        if upd and ours and upd > ours + SLACK:
            return "none"   # changed after KeyGal's write: someone else's value now
        return "delivery"
    if upd:
        times = [ts(entry.get("createdAt"))] + [ts(p.get("at")) for p in entry.get("pointers") or []]
        if any(t and abs(upd - t) <= NEAR for t in times):
            return "name+date"
    return "none"


def ptr_name(p) -> str:
    return p.get("name") or str(p.get("loc") or "").rsplit(":", 1)[-1]


def ptr_matches_target(p, holder_name, opts) -> bool:
    """Does this pointer name the same place as a detected target (same holder, same scope options)?"""
    if p.get("sink") != holder_name:
        return False
    sc = p.get("scope") or {}
    return all(sc.get(k) == v for k, v in opts.items() if not k.startswith("_") and k in sc)


class Ctx:
    """What `where` needs from the caller: a Flow (sinks with the global config's options and auth),
    the ledger entries, and a cache of recovered key values (read once, in memory)."""

    def __init__(self, flow, entries, proj=None):
        self.flow = flow
        self.proj = proj   # flow.Project of the folder we run in: .env pointers are readable only inside it
        self.entries = [e for e in entries if isinstance(e, dict) and valid("key_id", e.get("id") or "")]
        self._secrets = {}

    def secret_of(self, e):
        if e["id"] not in self._secrets:
            try:
                self._secrets[e["id"]] = self.flow._read_any(e)[0]
            except (SinkError, InvalidIdent):
                self._secrets[e["id"]] = None
        return self._secrets[e["id"]]

    def holder(self, name, opts=None, scope=None):
        return self.flow.sink(name, opts=opts, scope=scope)


def _after(h, ptr=None):
    try:
        return h.after_update(ptr)
    except (SinkError, InvalidIdent):
        return {"kind": h.after, "command": None, "note": h.after_note or None, "can_redeploy": False}


def verify_pointer(cx, e, p, live_rows=None):
    """One ledger delivery, checked live where possible. Returns a place dict (no values)."""
    name = p.get("sink")
    place = {"holder": name, "name": ptr_name(p), "where": cx.flow._describe(p), "source": "ledger",
             "key_id": e["id"], "at": p.get("at"), "certainty": "delivery", "checked": False, "pointer": p}
    if name not in SINKS:
        place.update(certainty="none", error="unknown holder")
        return place
    try:
        h = cx.holder(name, scope=p.get("scope"))
    except (SinkError, InvalidIdent) as x:
        place.update(error=str(x))
        return place
    place["after"] = _after(h, p)
    if h.caps.read:
        try:
            ctx = cx.flow.ctx(e, cx.proj)
        except (KeyError, InvalidIdent):
            ctx = None
        try:
            v = h.read(p, ctx)
            place.update(checked=True, certainty="fingerprint" if v.sha256() == e.get("sha256") else "none")
            if place["certainty"] == "none":
                place["note"] = "holds a different value now"
        except NotSupported:
            pass
        except (SinkError, InvalidIdent) as x:
            if getattr(x, "kind", None) == "not_found":
                place.update(checked=True, certainty="none", note="gone")
            else:
                place["error"] = str(x)
        return place
    try:
        rows = live_rows if live_rows is not None else h.list_held()
    except NotSupported:
        place["note"] = "this holder can't list; trusting KeyGal's delivery record"
        return place
    except (SinkError, InvalidIdent) as x:
        place["error"] = str(x)
        return place
    row = next((r for r in rows if r.get("name") == place["name"]), None)
    place["checked"] = True
    if row is None:
        place.update(certainty="none", note="gone")
    else:
        place["certainty"] = certainty(h, row, e, p, cx.secret_of)
        place["updated"] = row.get("updated")
        if place["certainty"] == "none":
            place["note"] = "changed after KeyGal wrote it"
    return place


def where_key(cx, e) -> dict:
    """Ledger deliveries for one key, each checked live where the holder allows. (The local scan is added
    by the caller: kgsinks/scan.py.)"""
    places = [verify_pointer(cx, e, p) for p in e.get("pointers") or []]
    pend = [{"op": x.get("op"), "holder": x.get("sink"), "error": x.get("error")} for x in e.get("pending") or []]
    return {"places": places, "pending": pend}


def recipe_names(recipes, site):
    r = (recipes or {}).get(site) or {}
    return {v for v in [r.get("envVar")] + list(r.get("envAliases") or []) if isinstance(v, str)}


def where_repo(cx, root, recipes=None, sc=None, repo=None, global_opts=None) -> dict:
    """Every key name the repo needs or has -> each holder -> ledger key with certainty, or unknown copy."""
    from . import project as _project
    root = Path(root).resolve()
    sc = sc if sc is not None else _project.scan(root)
    # names that look like keys (not PORT, HOSTNAME, ...), plus every workflow secret
    needed = {v for v in (sc.get("vars") or {}) if _project.KEYISH.search(v) or any(
        v in recipe_names(recipes, s) for s in (recipes or {}))} | set(sc.get("workflow_vars") or {})
    targets = detect(root, sc, repo)
    names = {}
    holders_out = []
    by_sha = {e.get("sha256"): e for e in cx.entries if e.get("sha256")}

    def add(name, item):
        names.setdefault(name, []).append(item)

    for t in targets:
        hname = t["holder"]
        cls = SINKS.get(hname)
        info = {"holder": hname, "why": t.get("why"), "options": {k: v for k, v in t["opts"].items()}}
        if t.get("hint_only") or not cls:
            info["state"] = "hint"
            holders_out.append(info)
            continue
        opts = {**(global_opts(hname) if global_opts else {}), **t["opts"], "_root": str(root),
                "_names": sorted(needed | set(t.get("names") or []))}
        missing = [o for o in REQUIRED.get(hname, ()) if not opts.get(o)]
        if missing:
            info.update(state="not set up", next=f"set {', '.join(missing)} (.keygal.json sink_options.{hname} "
                        f"or ~/.keygal/config.json sinks.{hname})")
            holders_out.append(info)
            continue
        try:
            h = cx.holder(hname, opts=opts)
            rows = h.list_held()
        except NotSupported:
            info["state"] = "can't list"
            rows, h = None, cx.holder(hname, opts=opts)
        except (SinkError, InvalidIdent) as x:
            info.update(state="unavailable", error=str(x), next=getattr(x, "fix", None))
            holders_out.append(info)
            continue
        info["after"] = _after(h)
        target = h.target_label() if hasattr(h, "target_label") else ""
        if rows is None:   # can't list: only KeyGal's own delivery records
            for e in cx.entries:
                for p in e.get("pointers") or []:
                    if ptr_matches_target(p, hname, t["opts"]):
                        add(ptr_name(p), {"holder": hname, "target": target, "key_id": e["id"], "label": e.get("label"),
                                          "site": e.get("site"), "status": e.get("status"), "certainty": "delivery",
                                          "note": "this holder can't list; KeyGal's delivery record"})
            holders_out.append(info)
            continue
        info.update(state="listed", count=len(rows))
        holders_out.append(info)
        for row in rows:
            name = row.get("name")
            if not isinstance(name, str) or not re.match(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$", name):
                continue
            best = None
            if h.list_by == "value":
                try:
                    v = h.held_secret(row)
                except (SinkError, NotSupported, InvalidIdent, OSError, KeyError):
                    v = None
                e = by_sha.get(v.sha256()) if v is not None else None
                if e:
                    best = (e, "fingerprint")
            if best is None:
                cands = []
                for e in cx.entries:
                    p = next((p for p in e.get("pointers") or [] if ptr_matches_target(p, hname, t["opts"])
                              and ptr_name(p) == name), None)
                    if p or e.get("var") == name or name in recipe_names(recipes, e.get("site")):
                        if h.list_by == "value":
                            continue   # value readable and no ledger key has it
                        c = certainty(h, row, e, p, cx.secret_of)
                        if c != "none":
                            cands.append((rank(c), (e.get("createdAt") or ""), e, c))
                if cands:
                    cands.sort(key=lambda x: x[1], reverse=True)   # newest first,
                    cands.sort(key=lambda x: x[0])                   # then best certainty (stable)
                    best = (cands[0][2], cands[0][3])
            item = {"holder": hname, "target": target, "file": row.get("file"), "updated": row.get("updated")}
            if best:
                e, c = best
                item.update(key_id=e["id"], label=e.get("label"), site=e.get("site"), status=e.get("status"), certainty=c)
            else:
                item.update(key_id=None, certainty="none", note="unknown copy (not a ledger key, or can't tell)")
            add(name, {k: v for k, v in item.items() if v is not None})
    for n in sorted(needed):
        if n not in names:
            names[n] = []
    return {"names": dict(sorted(names.items())), "holders": holders_out, "needed": sorted(needed)}
