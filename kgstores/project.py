"""`keystand-py init`: read a repo, work out which keys it needs and where they should go, and build a
.keystand.json the existing config rules accept. Stdlib only; no network, no subprocess except
`git` (remote URL, ignore check) through env_file's git helper. Values in .env files are never kept or printed: only variable
names, plus whether a value is a 1Password `op://` reference.

Vault detection is a hint. A store is written into the project file only if the global config
enables it (project files can't enable stores); a detected store that is ready but not enabled is
suggested with the one-line global change, anything else is "detected but not set up".
"""
import copy
import difflib
import json
import os
import re
from pathlib import Path

from .base import valid
from .env_file import _git

SKIP_DIRS = {"node_modules", ".git", "vendor", "venv", ".venv", "env", "dist", "build", "__pycache__", ".next",
             ".nuxt", ".svelte-kit", "target", ".tox", ".mypy_cache", ".pytest_cache", "coverage", ".turbo"}
MAX_FILES = 5000           # files looked at (code + env + workflows)
MAX_BYTES = 512 * 1024     # bigger files are skipped
CODE_EXT = {".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro", ".py", ".rb", ".rs", ".go",
            ".php", ".ex", ".exs", ".dart"}
TEMPLATES = (".env.example", ".env.sample", ".env.template", ".env.tpl")
_V = r"([A-Za-z_][A-Za-z0-9_]{0,63})"
CODE_RES = [
    re.compile(r"process\.env\." + _V + r"\b"),
    re.compile(r"process\.env\[\s*['\"`]" + _V + r"['\"`]\s*\]"),
    re.compile(r"import\.meta\.env\." + _V + r"\b"),
    re.compile(r"os\.environ\[\s*['\"]" + _V + r"['\"]\s*\]"),
    re.compile(r"os\.environ\.get\(\s*['\"]" + _V + r"['\"]"),
    re.compile(r"os\.getenv\(\s*['\"]" + _V + r"['\"]"),
    re.compile(r"\bENV\[\s*['\"]" + _V + r"['\"]\s*\]"),
    re.compile(r"\bENV\.fetch\(\s*['\"]" + _V + r"['\"]"),
    re.compile(r"\benv::var\(\s*\"" + _V + r"\""),
    re.compile(r"os\.Getenv\(\s*\"" + _V + r"\""),
    re.compile(r"os\.LookupEnv\(\s*\"" + _V + r"\""),
    re.compile(r"\bDeno\.env\.get\(\s*['\"`]" + _V + r"['\"`]"),
    re.compile(r"\bString\.fromEnvironment\(\s*['\"]" + _V + r"['\"]"),
    re.compile(r"\bdotenv\.env\[\s*['\"]" + _V + r"['\"]\s*\]"),
    re.compile(r"\bdotenv\.get\(\s*['\"]" + _V + r"['\"]"),
]
WF_RE = re.compile(r"\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}")
ENV_LINE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,63})\s*=\s*(.*)$")
KEYISH = re.compile(r"(?:_API_KEY|_KEY|_TOKEN|_SECRET)$")
# GitHub/CI tokens and the like are never ours to mint
NOT_OURS = {"GITHUB_TOKEN", "GH_TOKEN", "GITLAB_TOKEN", "NPM_TOKEN", "PYPI_TOKEN", "CARGO_REGISTRY_TOKEN",
            "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "ACTIONS_RUNTIME_TOKEN", "CODECOV_TOKEN"}
VAULTS = ("doppler", "infisical", "op")            # one primary store, in this order of preference
DEPLOY = ("fly", "wrangler", "vercel")
REQUIRED = {"doppler": ("project", "config"), "infisical": ("project_id", "environment"), "fly": ("app",),
            "wrangler": ("worker",), "vercel": ("project",), "gh-secret": ("repo",), "supabase": ("project_ref",),
            "firebase": ("project",), "railway": ("service",), "render": ("service_id",)}
LOADS_ENV = ("next", "vite", "nuxt", "@remix-run/dev", "astro", "@sveltejs/kit", "react-scripts", "@nestjs/config",
             "dotenv")


def _read(f: Path):
    try:
        if f.is_symlink() or not f.is_file() or f.stat().st_size > MAX_BYTES:
            return None
        return f.read_text(errors="ignore")
    except OSError:
        return None


def _add(d, var, where):
    var = var.upper()
    if valid("var", var):
        d.setdefault(var, [])
        if where not in d[var]:
            d[var].append(where)


def env_file_names(text):
    """(names, has_op_ref) for a dotenv-style file. Values are looked at only to see whether they are
    `op://` references and are never returned."""
    names, op = [], False
    for line in text.splitlines():
        m = ENV_LINE.match(line)
        if not m:
            continue
        names.append(m.group(1))
        if m.group(2).strip().strip("'\"").startswith("op://"):
            op = True
    return names, op


def _walk(root: Path):
    n = 0
    for d, dirs, files in os.walk(root):
        dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not (Path(d) / x).is_symlink()
                         and (x == ".github" or x == ".vercel" or not x.startswith(".")))
        for f in sorted(files):
            n += 1
            if n > MAX_FILES:
                return
            yield Path(d) / f


def scan(root) -> dict:
    """Variable names the repo needs, and the vault/deploy markers it carries."""
    root = Path(root).resolve()
    out = {"vars": {}, "workflow_vars": {}, "env_files": [], "op_files": [], "files": 0, "truncated": False}
    count = 0
    for f in _walk(root):
        count += 1
        rel = str(f.relative_to(root))
        name = f.name
        if name.startswith(".env") or name.endswith(".env"):
            text = _read(f)
            if text is None:
                continue
            out["env_files"].append(rel)
            names, op = env_file_names(text)
            for v in names:
                _add(out["vars"], v, rel)
            if op:
                out["op_files"].append(rel)
        elif rel.startswith(".github/workflows/") and f.suffix in (".yml", ".yaml"):
            text = _read(f)
            for m in WF_RE.finditer(text or ""):
                _add(out["workflow_vars"], m.group(1), rel)
        elif f.suffix in CODE_EXT:
            text = _read(f)
            if not text:
                continue
            for rx in CODE_RES:
                for m in rx.finditer(text):
                    _add(out["vars"], m.group(1), rel)
    out["files"] = count
    out["truncated"] = count >= MAX_FILES
    out["markers"] = markers(root, out)
    out["start"] = start_command(root)
    return out


# ---------- markers ----------
def _first(rx, text):
    m = re.search(rx, text or "", re.M)
    return m.group(1) if m else None


def _ok(kind, v):
    return v if v is not None and valid(kind, v) else None


def github_repo(root):
    """owner/name of the `origin` remote if it is on github.com, validated; else None."""
    r = _git(root, "remote", "get-url", "origin")
    url = r.stdout.decode(errors="ignore").strip() if r is not None and r.returncode == 0 else ""
    m = re.match(r"^(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/\s]+/[^/\s]+?)(?:\.git)?/?$", url)
    return _ok("repo", m.group(1)) if m else None


def markers(root: Path, sc: dict) -> dict:
    """{store: {"why": str, "opts": {...}, ...}} for every vault / deploy target the repo hints at."""
    found = {}
    for n in ("doppler.yaml", "doppler.yml"):
        f = root / n
        if f.is_file():
            t = _read(f) or ""
            found["doppler"] = {"why": n, "opts": {k: v for k, v in (
                ("project", _ok("name", _first(r"^\s*-?\s*project:\s*['\"]?([^'\"\s#]+)", t))),
                ("config", _ok("name", _first(r"^\s*-?\s*config:\s*['\"]?([^'\"\s#]+)", t)))) if v}}
            break
    f = root / ".infisical.json"
    if f.is_file():
        try:
            d = json.loads(_read(f) or "{}")
        except ValueError:
            d = {}
        d = d if isinstance(d, dict) else {}
        found["infisical"] = {"why": ".infisical.json", "opts": {k: v for k, v in (
            ("project_id", _ok("opaque", d.get("workspaceId"))),
            ("environment", _ok("name", d.get("defaultEnvironment")))) if v}}
    if sc["op_files"]:
        tpl = next((x for x in sc["op_files"] if x.endswith(".env.tpl")), sc["op_files"][0])
        found["op"] = {"why": f"op:// references in {tpl}", "opts": {}, "env_file": tpl}
    f = root / "fly.toml"
    if f.is_file():
        app = _ok("name", _first(r"^\s*app\s*=\s*['\"]([^'\"]+)['\"]", _read(f)))
        found["fly"] = {"why": "fly.toml", "opts": {"app": app} if app else {}}
    for n in ("wrangler.toml", "wrangler.jsonc", "wrangler.json"):
        f = root / n
        if f.is_file():
            t = _read(f) or ""
            w = _first(r"^\s*name\s*=\s*['\"]([^'\"]+)['\"]", t) if n.endswith(".toml") else \
                _first(r"\"name\"\s*:\s*\"([^\"]+)\"", t)
            w = _ok("name", w)
            found["wrangler"] = {"why": n, "opts": {"worker": w} if w else {}}
            break
    if (root / ".vercel").is_dir() or (root / "vercel.json").is_file():
        proj = None
        for f in (root / ".vercel" / "project.json", root / "vercel.json"):
            try:
                d = json.loads(_read(f) or "{}") if f.is_file() else {}
            except ValueError:
                d = {}
            if isinstance(d, dict):
                proj = proj or _ok("name", d.get("projectName") or d.get("name"))
        found["vercel"] = {"why": ".vercel/" if (root / ".vercel").is_dir() else "vercel.json",
                           "opts": {"project": proj} if proj else {}}
    if sc["workflow_vars"]:
        repo = github_repo(root)
        found["gh-secret"] = {"why": "${{ secrets.* }} in .github/workflows", "opts": {"repo": repo} if repo else {},
                              **({} if repo else {"missing_why": "no github.com `origin` remote"})}
    # stores declared as tables (supabase, firebase, railway, render, netlify, ...): kgstores/stores.py
    from .stores import detect_table
    for row in detect_table(root):
        found.setdefault(row["store"], {"why": row["why"], "opts": row["opts"]})
    return found


# ---------- how the app gets its keys ----------
def start_command(root: Path) -> dict:
    """{"cmd": str|None, "from": str|None, "loads_env": str|None}."""
    out = {"cmd": None, "from": None, "loads_env": None}
    pj = root / "package.json"
    if pj.is_file():
        try:
            d = json.loads(_read(pj) or "{}")
        except ValueError:
            d = {}
        d = d if isinstance(d, dict) else {}
        pm = "pnpm" if (root / "pnpm-lock.yaml").exists() else "yarn" if (root / "yarn.lock").exists() else \
            "bun" if (root / "bun.lockb").exists() or (root / "bun.lock").exists() else "npm"
        scripts = d.get("scripts") if isinstance(d.get("scripts"), dict) else {}
        if "dev" in scripts:
            out.update(cmd=f"{pm} run dev", **{"from": "package.json scripts.dev"})
        elif "start" in scripts:
            out.update(cmd=f"{pm} start" if pm in ("npm", "yarn", "pnpm") else f"{pm} run start",
                       **{"from": "package.json scripts.start"})
        deps = {}
        for k in ("dependencies", "devDependencies"):
            if isinstance(d.get(k), dict):
                deps.update(d[k])
        out["loads_env"] = next((x for x in LOADS_ENV if x in deps), None)
    if not out["cmd"] and (root / "Procfile").is_file():
        web = _first(r"^web:\s*(.+)$", _read(root / "Procfile"))
        if web:
            out.update(cmd=_printable(web), **{"from": "Procfile"})
    if not out["loads_env"]:
        for n in ("requirements.txt", "pyproject.toml", "Gemfile"):
            t = (_read(root / n) or "").lower()
            if "python-dotenv" in t or "dotenv-rails" in t or re.search(r"^gem ['\"]dotenv", t, re.M):
                out["loads_env"] = "python-dotenv" if n != "Gemfile" else "dotenv"
                break
    return out


def _printable(s):
    s = "".join(c for c in s if c.isprintable()).strip()
    return s[:200]


def run_command(stores, start: dict, env_file=".env", op_file=None, infisical_env=None) -> dict:
    """How the app receives the keys Keystand placed: {"command", "how"}."""
    cmd = (start or {}).get("cmd") or "<your start command>"
    stores = set(stores)
    if "doppler" in stores:
        return {"command": f"doppler run -- {cmd}", "how": "Doppler injects the secrets as env vars"}
    if "infisical" in stores:
        e = f" --env={infisical_env}" if infisical_env else ""
        return {"command": f"infisical run{e} -- {cmd}", "how": "Infisical injects the secrets as env vars"}
    if "op" in stores:
        f = op_file or ".env.tpl"
        return {"command": f"op run --env-file {f} -- {cmd}",
                "how": f"1Password resolves the op:// references in {f} (point them at the Keystand items)"}
    if "env" in stores:
        le = (start or {}).get("loads_env")
        if le:
            return {"command": cmd, "how": f"{le} loads {env_file} for you"}
        return {"command": cmd, "how": f"load {env_file} into the environment first (e.g. `dotenv run -- {cmd}`), "
                                      "unless your framework already does"}
    return {"command": cmd, "how": "the keys are in your deploy targets' secrets"}


# ---------- the plan ----------
def recipe_vars(recipes: dict) -> dict:
    """{VAR: site} from each recipe's envVar and envAliases."""
    out = {}
    for site, r in sorted(recipes.items()):
        if not isinstance(r, dict):
            continue
        for v in [r.get("envVar")] + list(r.get("envAliases") or []):
            if isinstance(v, str) and valid("var", v):
                out.setdefault(v, site)
    return out


def build(root, sc: dict, recipes: dict, cfg, status) -> dict:
    """The init plan. `status(name, opts)` returns a StoreStatus (probed by the caller).
    Returns {needed, unknown, vault, detected, deploy, config, run, ...}; never raises on content."""
    from .registry import STORES
    root = Path(root)
    byvar = recipe_vars(recipes)
    allvars = dict(sc["vars"])
    for v, w in sc["workflow_vars"].items():
        for x in w:
            _add(allvars, v, x)
    needed, unknown, sites = [], [], {}
    for var in sorted(allvars):
        site = byvar.get(var)
        if site:
            needed.append({"var": var, "site": site, "sources": allvars[var][:5],
                           "workflow": var in sc["workflow_vars"]})
            env_var = recipes[site].get("envVar")
            if site not in sites or var == env_var:
                sites[site] = var
        elif KEYISH.search(var) and var not in NOT_OURS and not var.startswith("GITHUB_"):
            unknown.append({"var": var, "sources": allvars[var][:5]})
    enabled, listed = cfg.enabled(), cfg.listed()
    detected = []
    usable = {}
    for name, m in sc["markers"].items():
        cls = STORES.get(name)
        if not cls:
            continue
        gopts = cfg.store_opts(name)
        opts = {k: v for k, v in m.get("opts", {}).items() if gopts.get(k) != v}
        merged = {**gopts, **m.get("opts", {})}
        row = {"store": name, "why": m["why"], "options": opts}
        missing = [o for o in REQUIRED.get(name, ()) if not merged.get(o)]
        if missing:
            row.update(state="not set up", next=(m.get("missing_why") + "; " if m.get("missing_why") else "") +
                       f"set {', '.join(f'{name}.{o}' for o in missing)} in ~/.keystand/config.json "
                       f"(stores.{name}) or .keystand.json store_options, then rerun keystand-py init")
            detected.append(row)
            continue
        st = status(name, {k: v for k, v in merged.items() if not k.startswith("_")})
        row["ready"] = bool(st.ready)
        if name in enabled and (not cls.experimental or name in listed):
            row["state"] = "use"
            if not st.ready:
                row["next"] = st.fix or st.detail
            usable[name] = row
        elif not cls.experimental and not cls.caps.detect_only and st.ready:
            row.update(state="suggested", next=f"ready, but your global config doesn't enable it: add \"{name}\" to "
                       f"\"default\" (or \"stores\": {{\"{name}\": {{}}}}) in ~/.keystand/config.json, then rerun keystand-py init")
        else:
            row.update(state="not set up", next=st.fix or cls.install_hint or st.detail)
        detected.append(row)
    vault = next((v for v in VAULTS if v in usable), None)
    base = [vault] if vault else ["env"]
    deploy = [d for d in DEPLOY if d in usable]
    base += deploy
    gh = "gh-secret" in usable
    conf = {"version": 1, "stores": base, "sites": {}}
    for site in sorted(sites):
        var = sites[site]
        e = {}
        if var != recipes[site].get("envVar"):
            e["var"] = var
        if gh and any(n["site"] == site and n["workflow"] for n in needed):
            e["stores"] = base + ["gh-secret"]
        conf["sites"][site] = e
    used = set(base) | ({"gh-secret"} if gh and any(e.get("stores") for e in conf["sites"].values()) else set())
    so = {n: usable[n]["options"] for n in sorted(used) if n in usable and usable[n]["options"]}
    if so:
        conf["store_options"] = so
    m = sc["markers"]
    if vault:
        why = f"{usable[vault]['why']} and your global config enables {vault}"
    else:
        why = "no vault detected that your global config enables: .env (gitignored) + the Keychain (the default; \"keychain\": false turns it off)"
    run = run_command(used, sc.get("start"), ".env", (m.get("op") or {}).get("env_file"),
                      merged_opt(cfg, m, "infisical", "environment"))
    notes = []
    if gh and "gh-secret" in used:
        notes.append("GitHub Actions reads ${{ secrets.NAME }}: the next workflow run picks the keys up")
    for d in deploy:
        notes.append({"fly": "fly: secrets are staged; the next `fly deploy` applies them",
                      "wrangler": "wrangler: each secret put deploys a new Worker version",
                      "vercel": "vercel: production env vars; redeploy to pick them up"}[d])
    return {"schema": "keystand.init/1", "root": str(root), "needed": needed, "unknown": unknown,
            "vault": {"store": vault or "env", "why": why}, "deploy": deploy, "detected": detected,
            "config": conf, "run": run, "notes": notes,
            "scan": {"files": sc["files"], "truncated": sc["truncated"], "env_files": sc["env_files"]}}


def merged_opt(cfg, markers_, name, key):
    v = ((markers_.get(name) or {}).get("opts") or {}).get(key)
    return v or cfg.store_opts(name).get(key)


# ---------- writing ----------
def merge_additive(old, new, path=""):
    """(merged, kept): `new`'s keys added where `old` lacks them; `old`'s values always win.
    `kept` lists [(path, old, new)] where init would have chosen something else."""
    out, kept = copy.deepcopy(old), []
    for k, v in new.items():
        p = f"{path}.{k}" if path else k
        if k not in out:
            out[k] = copy.deepcopy(v)
        elif isinstance(out[k], dict) and isinstance(v, dict):
            out[k], k2 = merge_additive(out[k], v, p)
            kept += k2
        elif out[k] != v:
            kept.append((p, out[k], v))
    return out, kept


def dumps(d) -> str:
    return json.dumps(d, indent=2) + "\n"


def diff(old_text: str, new_text: str) -> str:
    return "".join(difflib.unified_diff(old_text.splitlines(True), new_text.splitlines(True),
                                        ".keystand.json (now)", ".keystand.json (after init)"))


def gitignore_state(root: Path, name=".env") -> str:
    """'ignored' | 'missing' (would append) | 'tracked' | 'no-git'."""
    def git(*a):
        r = _git(root, *a)
        return r.returncode if r is not None else None
    if git("rev-parse") != 0:
        return "no-git"
    if git("ls-files", "--error-unmatch", "--", name) == 0:
        return "tracked"
    return "ignored" if git("check-ignore", "-q", "--", name) == 0 else "missing"
