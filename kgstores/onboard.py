"""Onboarding a repo or folder (docs/onboarding-init.md): how it stores and reads secrets, what Keystand recommends,
the run-script wiring for a vault's own runner, and whether every name the code reads is provided.

Nothing here reads a secret value: .env files give names only (kgstores/project.scan), code files are matched for
the way they read env vars, manifests for dependencies. Wiring edits only run scripts and config files (package.json
scripts, Makefile recipes, Procfile.dev, README.md, .env.tpl), never application source, and only when the caller
applies it after a confirmation. The Deno port is src/helper/onboard.ts; keep both in step (differential tests).
"""
import difflib
import json
import re
from pathlib import Path

from .project import MAX_BYTES, TEMPLATES, _read, _walk

MANIFESTS = ("package.json", "pubspec.yaml", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml",
             "deno.json", "deno.jsonc")
PROJECT_FILES = (".keystand.json", ".keyrack.json", ".keygal.json")
TEMPLATE_SUFFIXES = (".example", ".sample", ".template", ".tpl")
TITLES = {"doppler": "Doppler", "infisical": "Infisical", "op": "1Password", "env": ".env file",
          "vault": "HashiCorp Vault", "aws-sm": "AWS Secrets Manager", "gcp-sm": "Google Secret Manager",
          "gh-secret": "GitHub Actions secrets", "vercel": "Vercel", "netlify": "Netlify", "fly": "Fly.io",
          "wrangler": "Cloudflare Workers", "supabase": "Supabase", "firebase": "Firebase", "railway": "Railway",
          "render": "Render", "docker-compose": "docker-compose env_file", "env-file": ".env file"}
MECH_ORDER = ("env-file", "doppler", "infisical", "op", "vault", "aws-sm", "gcp-sm", "gh-secret", "vercel", "netlify",
              "fly", "wrangler", "supabase", "firebase", "railway", "render", "docker-compose")
RUNNERS = {"doppler": "doppler run -- ", "infisical": "infisical run -- ", "op": "op run --env-file=.env.tpl -- "}
RUNNER_MARKS = ("doppler run", "infisical run", "op run")
HOSTING = ("vercel", "netlify", "fly", "wrangler")
# names a runtime or platform sets itself: never "missing"
NOT_SECRET = {"NODE_ENV", "PORT", "HOST", "HOSTNAME", "CI", "DEBUG", "TZ", "MODE", "DEV", "PROD", "SSR", "BASE_URL",
              "NEXT_RUNTIME", "TERM", "SHELL", "LOG_LEVEL"}
NOT_SECRET_PREFIX = ("NPM_", "VERCEL_", "NETLIFY", "FLY_", "CF_PAGES", "GITHUB_", "RUNNER_", "RENDER_", "RAILWAY_")
PUBLIC_PREFIX = ("NEXT_PUBLIC_", "VITE_", "EXPO_PUBLIC_", "REACT_APP_", "PUBLIC_")
KEYISH = re.compile(r"(?:KEY|TOKEN|SECRET|PASSWORD)")

# code readers: (kind, file suffixes, pattern)
CODE_READERS = (
    ("process.env", (".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"), r"\bprocess\.env\b"),
    ("import.meta.env", (".js", ".jsx", ".ts", ".tsx", ".mjs", ".vue", ".svelte", ".astro"), r"\bimport\.meta\.env\b"),
    ("Deno.env", (".js", ".ts", ".tsx", ".mjs"), r"\bDeno\.env\.get\("),
    ("python-dotenv", (".py",), r"\bload_dotenv\("),
    ("os.environ", (".py",), r"\bos\.(?:environ|getenv)\b"),
    ("dart-define", (".dart",), r"\bString\.fromEnvironment\("),
    ("os.Getenv", (".go",), r"\bos\.(?:Getenv|LookupEnv)\("),
    ("std::env", (".rs",), r"\benv::var\("),
)
CODE_SUFFIXES = (".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro", ".py", ".dart", ".go", ".rs")
READER_TEXT = {
    "next": "Next.js loads .env, .env.local and .env.<mode>(.local) into process.env itself",
    "vite": "Vite loads .env files itself; the browser build sees only VITE_* names (import.meta.env)",
    "dotenv": "dotenv loads .env into process.env",
    "react-native-config": "react-native-config compiles .env into the app",
    "react-native-dotenv": "react-native-dotenv compiles .env into the app",
    "process.env": "the code reads process.env",
    "import.meta.env": "the code reads import.meta.env",
    "Deno.env": "the code reads Deno.env",
    "python-dotenv": "python-dotenv loads .env into os.environ",
    "os.environ": "the code reads os.environ",
    "flutter_dotenv": "flutter_dotenv bundles .env as an app asset",
    "dart-define": "values compiled in at build time (--dart-define / --dart-define-from-file)",
    "godotenv": "godotenv loads .env into the environment",
    "os.Getenv": "the code reads os.Getenv",
    "dotenvy": "dotenvy loads .env into the environment",
    "std::env": "the code reads std::env::var",
}
READER_ORDER = tuple(READER_TEXT)
DART_DEFINE = re.compile(r"--dart-define(?:-from-file)?\b")
SCRIPT_FILES = ("Makefile", "justfile", "Justfile", "codemagic.yaml")


def _json(text):
    try:
        d = json.loads(text or "{}")
    except ValueError:
        return {}
    return d if isinstance(d, dict) else {}


def _deps(pkg: dict) -> dict:
    out = {}
    for k in ("dependencies", "devDependencies"):
        if isinstance(pkg.get(k), dict):
            out.update(pkg[k])
    return out


def is_template(rel: str) -> bool:
    name = rel.rsplit("/", 1)[-1]
    return name in TEMPLATES or name.endswith(TEMPLATE_SUFFIXES)


def is_env_file(rel: str) -> bool:
    name = rel.rsplit("/", 1)[-1]
    return name.startswith(".env") or name.endswith(".env")


# ---------- where init looks ----------
def _upward(start: Path, stop: Path):
    d = start
    while True:
        yield d
        if d == stop or d.parent == d:
            return
        d = d.parent


def git_top(start: Path):
    for d in (start, *start.parents):
        if (d / ".git").exists():
            return d
    return None


def init_root(start) -> Path:
    """The folder `init` (no path) works on: the nearest folder up to the git top level that holds a project file,
    else one that holds an app manifest, else the git top level (else `start`)."""
    start = Path(start).resolve()
    top = git_top(start) or start
    for d in _upward(start, top):
        if any((d / n).is_file() for n in PROJECT_FILES):
            return d
    for d in _upward(start, top):
        if any((d / n).is_file() for n in MANIFESTS):
            return d
    return top


# ---------- detection ----------
def detect(root, sc: dict) -> dict:
    """How the project stores and reads secrets. `sc` is kgstores.project.scan(root). Names and files only."""
    root = Path(root)
    pkg = _json(_read(root / "package.json")) if (root / "package.json").is_file() else None
    deps = _deps(pkg) if pkg is not None else {}
    pubspec = (_read(root / "pubspec.yaml") or "") if (root / "pubspec.yaml").is_file() else None
    py = "".join((_read(root / n) or "").lower() for n in ("requirements.txt", "pyproject.toml", "Pipfile")
                 if (root / n).is_file())
    gomod = (_read(root / "go.mod") or "") if (root / "go.mod").is_file() else None
    cargo = (_read(root / "Cargo.toml") or "") if (root / "Cargo.toml").is_file() else None
    deno = next((n for n in ("deno.json", "deno.jsonc") if (root / n).is_file()), None)
    kinds = []
    if pkg is not None:
        kinds.append("node")
        for k, dep in (("next", "next"), ("vite", "vite"), ("react-native", "react-native"), ("expo", "expo")):
            if dep in deps:
                kinds.append(k)
    if py or any((root / n).is_file() for n in ("requirements.txt", "pyproject.toml", "Pipfile")):
        kinds.append("python")
    if pubspec is not None and re.search(r"^\s*flutter\s*:", pubspec, re.M):
        kinds.append("flutter")
    elif pubspec is not None:
        kinds.append("dart")
    if gomod is not None:
        kinds.append("go")
    if cargo is not None:
        kinds.append("rust")
    if deno:
        kinds.append("deno")
    readers = {}

    def reader(kind, why):
        readers.setdefault(kind, why)
    for dep, kind in (("next", "next"), ("vite", "vite"), ("dotenv", "dotenv"), ("dotenv-cli", "dotenv"),
                      ("@nestjs/config", "dotenv"), ("react-native-config", "react-native-config"),
                      ("react-native-dotenv", "react-native-dotenv")):
        if dep in deps:
            reader(kind, f"package.json ({dep})")
    if "python-dotenv" in py:
        reader("python-dotenv", "requirements (python-dotenv)")
    if pubspec and re.search(r"^\s*flutter_dotenv\s*:", pubspec, re.M):
        reader("flutter_dotenv", "pubspec.yaml (flutter_dotenv)")
    if gomod and "joho/godotenv" in gomod:
        reader("godotenv", "go.mod (joho/godotenv)")
    if cargo and re.search(r"^\s*dotenvy?\s*=", cargo, re.M):
        reader("dotenvy", "Cargo.toml (dotenvy)")
    mech = []
    for rel in sc.get("env_files") or []:
        if not is_template(rel) and rel not in (sc.get("op_files") or []):
            mech.append({"kind": "env-file", "why": rel})
    for name, m in (sc.get("markers") or {}).items():
        mech.append({"kind": name, "why": m.get("why")})
    extra = {}
    if "node-vault" in deps or "hvac" in py or "VAULT_ADDR" in (sc.get("vars") or {}):
        extra["vault"] = "package.json (node-vault)" if "node-vault" in deps else \
            "requirements (hvac)" if "hvac" in py else "VAULT_ADDR in the code"
    if "@aws-sdk/client-secrets-manager" in deps:
        extra["aws-sm"] = "package.json (@aws-sdk/client-secrets-manager)"
    if "@google-cloud/secret-manager" in deps or "google-cloud-secret-manager" in py:
        extra["gcp-sm"] = "package.json (@google-cloud/secret-manager)" if "@google-cloud/secret-manager" in deps \
            else "requirements (google-cloud-secret-manager)"
    apps = []
    for f in _walk(root):
        rel = str(f.relative_to(root))
        name = f.name
        parent = rel.rsplit("/", 1)[0] if "/" in rel else ""
        if name in MANIFESTS and parent and parent not in apps and parent.count("/") < 3:
            apps.append(parent)
        low = name.lower()
        if (low.startswith("docker-compose") or low.startswith("compose")) and f.suffix in (".yml", ".yaml"):
            if re.search(r"^\s*env_file\s*:", _read(f) or "", re.M):
                extra.setdefault("docker-compose", rel)
            continue
        if name in SCRIPT_FILES or f.suffix == ".sh" or name == "package.json" and not parent:
            if DART_DEFINE.search(_read(f) or ""):
                reader("dart-define", rel)
            continue
        if f.suffix not in CODE_SUFFIXES:
            continue
        text = _read(f)
        if not text:
            continue
        for kind, sfx, rx in CODE_READERS:
            if f.suffix in sfx and kind not in readers and re.search(rx, text):
                reader(kind, rel)
        if "aws-sm" not in extra and re.search(r"SecretsManagerClient|client\(\s*['\"]secretsmanager['\"]", text):
            extra["aws-sm"] = rel
        if "gcp-sm" not in extra and "SecretManagerServiceClient" in text:
            extra["gcp-sm"] = rel
    for k, why in extra.items():
        mech.append({"kind": k, "why": why})
    order = {k: i for i, k in enumerate(MECH_ORDER)}
    mech.sort(key=lambda m: (order.get(m["kind"], len(order)), m["kind"], m["why"] or ""))
    names = {"code": [], "templates": [], "env": [], "workflows": sorted(sc.get("workflow_vars") or {})}
    for var in sorted(sc.get("vars") or {}):
        srcs = sc["vars"][var]
        if any(not is_env_file(s) for s in srcs):
            names["code"].append(var)
        if any(is_env_file(s) and is_template(s) for s in srcs):
            names["templates"].append(var)
        if any(is_env_file(s) and not is_template(s) for s in srcs):
            names["env"].append(var)
    scripts = {"package.json": sorted((pkg or {}).get("scripts") or {}) if isinstance((pkg or {}).get("scripts"), dict) else [],
               "Makefile": make_targets(_read(root / "Makefile") or "") if (root / "Makefile").is_file() else [],
               "Procfile.dev": (root / "Procfile.dev").is_file()}
    return {"kinds": kinds, "client": any(k in kinds for k in ("flutter", "react-native", "expo")),
            "readers": [{"kind": k, "why": readers[k], "how": READER_TEXT[k]} for k in READER_ORDER if k in readers],
            "mechanisms": mech, "names": names, "apps": sorted(apps)[:20], "scripts": scripts}


MAKE_TARGET = re.compile(r"^([A-Za-z0-9_.-]+)\s*:(?!=)")
WRAP_TARGETS = ("dev", "run", "serve", "start")


def make_targets(text: str) -> list:
    return sorted({m.group(1) for m in (MAKE_TARGET.match(l) for l in text.splitlines()) if m})


def wrap_scripts(names) -> list:
    return [n for n in names if n in ("dev", "develop", "serve") or n.startswith("dev:")]


# ---------- recommendation ----------
def used_names(det: dict) -> list:
    out = set(det["names"]["code"]) | set(det["names"]["templates"])
    return sorted(n for n in out if n not in NOT_SECRET and not n.startswith(NOT_SECRET_PREFIX))


def vault_in_use(det: dict):
    kinds = [m["kind"] for m in det["mechanisms"]]
    return next((k for k in ("doppler", "infisical", "op", "vault", "aws-sm", "gcp-sm") if k in kinds), None)


def default_wiring(det: dict, store: str) -> str:
    if store not in RUNNERS:
        return "env" if store == "env" else "none"
    has = bool(wrap_scripts(det["scripts"]["package.json"]) or "start" in det["scripts"]["package.json"]
               or any(t in WRAP_TARGETS for t in det["scripts"]["Makefile"]) or det["scripts"]["Procfile.dev"])
    return "runner" if has else "env"


def recommend(det: dict, tools: dict) -> dict:
    """tools: {"op"|"doppler"|"infisical": {"installed": bool, "ready": bool}}. Returns the suggestion; never applied here."""
    mech = det["mechanisms"]
    files = [m["why"] for m in mech if m["kind"] == "env-file"]
    where = (", ".join(files) if files else "") + ("; " if files and len(mech) > len(files) else "") + \
        "; ".join(f"{TITLES.get(m['kind'], m['kind'])} ({m['why']})" for m in mech if m["kind"] != "env-file")
    how = ", ".join(r["kind"] for r in det["readers"])
    current = (f"secrets live in: {where}" if where else "no secrets store found") + \
        (f"; the code reads them with: {how}" if how else "")
    op_ready = bool((tools.get("op") or {}).get("ready"))
    alts, warnings, reasons = [], [], []
    inuse = vault_in_use(det)
    if det["client"]:
        app = "Flutter" if "flutter" in det["kinds"] else "React Native"
        store = "env"
        reasons = [f"{app} apps read config at build time (a bundled .env or --dart-define-from-file), so a build-time "
                   "file is what the build needs",
                   "Keystand keeps that file gitignored and 0600, and can refresh it from a vault"]
        warnings.append("Anything compiled into an app binary is public: anyone can extract it. Ship only publishable "
                        "keys in the app; keep server keys (payments, AI, admin) on a server or backend function and "
                        "call that.")
        alts.append({"store": "doppler", "title": TITLES["doppler"],
                     "why": "keep the master copy in Doppler (free Developer plan) and refresh the build file from it "
                            "(keystand copy --all --from doppler --to env --yes)"})
        if op_ready:
            alts.append({"store": "op", "title": TITLES["op"],
                         "why": "`op` is installed and signed in here; keep the master copy in 1Password"})
    elif inuse:
        store = inuse
        if inuse in RUNNERS:
            reasons = [f"this project already uses {TITLES[inuse]}", "Keystand writes new keys there; the code keeps "
                       f"reading env vars through `{RUNNERS[inuse].strip()} <cmd>`"]
        else:
            reasons = [f"the code already reads {TITLES[inuse]} at runtime",
                       f"Keystand writes new keys there with the {inuse} store"]
    else:
        store = "doppler"
        reasons = ["free Developer plan: one copy for every machine and teammate instead of .env files",
                   "`doppler run -- <cmd>` injects the secrets as env vars, so code that reads them "
                   "(process.env, os.environ, ...) works unchanged",
                   "Keystand writes new keys straight into it and can copy your .env keys there (keystand copy)"]
        if op_ready:
            alts.append({"store": "op", "title": TITLES["op"],
                         "why": "`op` is installed and signed in here; `op run --env-file=.env.tpl -- <cmd>` "
                                "resolves op:// references"})
        alts.append({"store": "infisical", "title": TITLES["infisical"],
                     "why": "free and open source (cloud or self-hosted); `infisical run -- <cmd>`"})
    deploy = [{"store": m["kind"], "title": TITLES[m["kind"]],
               "why": f"{m['why']}: production secrets go there (keystand get <site> --to {m['kind']}); the vault "
                      "stays the copy for local dev"} for m in mech if m["kind"] in HOSTING]
    public = [n for n in used_names(det) + det["names"]["env"] if n.startswith(PUBLIC_PREFIX) and KEYISH.search(n)]
    public = sorted(set(public))
    if public:
        warnings.append(f"{', '.join(public)}: names starting NEXT_PUBLIC_, VITE_, EXPO_PUBLIC_ or REACT_APP_ are "
                        "bundled into the browser or app build and are public; use them only for publishable keys.")
    return {"current": current, "store": store, "title": TITLES[store], "reasons": reasons,
            "wiring": default_wiring(det, store), "alternatives": alts, "deploy": deploy, "warnings": warnings}


# ---------- wiring ----------
INLINE = (re.compile(r"\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*=[^\s$]"),
          re.compile(r"[A-Za-z0-9_\-]{32,}"))


def inline_value(s: str) -> bool:
    """A script line that may carry a value inline: never printed, never wired."""
    if INLINE[0].search(s):
        return True
    return any(re.search(r"[0-9]", m.group(0)) and re.search(r"[A-Za-z]", m.group(0)) for m in INLINE[1].finditer(s))


def _wrapped(s: str) -> bool:
    return any(x in s for x in RUNNER_MARKS)


def udiff(name, old, new) -> str:
    return "".join(difflib.unified_diff(old.splitlines(True), new.splitlines(True), f"{name} (now)",
                                        f"{name} (after wiring)"))


def _scripts_span(text):
    """(start, end) of the "scripts" object's body in package.json text, or None."""
    m = re.search(r"\"scripts\"\s*:\s*\{", text)
    if not m:
        return None
    i, depth, ins, esc = m.end(), 1, False, False
    while i < len(text):
        c = text[i]
        if ins:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == "\"":
                ins = False
        elif c == "\"":
            ins = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return m.end(), i
        i += 1
    return None


def wire_package(text: str, prefix: str, pm: str):
    """(new text, changes, skipped) for package.json: dev scripts wrapped; no dev script -> a start:local script."""
    pkg = _json(text)
    scripts = pkg.get("scripts") if isinstance(pkg.get("scripts"), dict) else {}
    span = _scripts_span(text)
    if not scripts or not span:
        return text, [], []
    changes, skipped = [], []
    a, b = span
    body = text[a:b]
    targets = wrap_scripts(scripts)
    for n in targets:
        v = scripts[n]
        if not isinstance(v, str) or _wrapped(v):
            continue
        if inline_value(v):
            skipped.append({"file": "package.json", "what": f"scripts.{n}", "why": "it has an inline value; move it to "
                            "the vault first"})
            continue
        m = re.search(r"(\"" + re.escape(n) + r"\"\s*:\s*\")", body)
        if not m:
            continue
        body = body[:m.end()] + prefix + body[m.end():]
        changes.append({"file": "package.json", "what": f"scripts.{n}"})
    if not targets and isinstance(scripts.get("start"), str) and "start:local" not in scripts \
            and not _wrapped(scripts["start"]):
        m = re.search(r"([ \t]*)\"start\"\s*:\s*\"(?:[^\"\\]|\\.)*\"", body)
        if m:
            run = f"{pm} start" if pm in ("npm", "yarn", "pnpm") else f"{pm} run start"
            body = body[:m.end()] + f",\n{m.group(1)}\"start:local\": \"{prefix}{run}\"" + body[m.end():]
            changes.append({"file": "package.json", "what": "scripts.start:local", "why": "start also runs in "
                            "production, where the vault CLI may be missing, so it is left alone"})
    return text[:a] + body + text[b:], changes, skipped


def wire_makefile(text: str, prefix: str):
    lines = text.split("\n")
    out, changes, skipped, cur = [], [], [], None
    for l in lines:
        m = MAKE_TARGET.match(l)
        if m:
            cur = m.group(1)
        elif l and not l.startswith("\t"):
            cur = None if not l.startswith("#") else cur
        r = re.match(r"^\t([@+-]*)(.*)$", l)
        if r and cur in WRAP_TARGETS and r.group(2).strip() and not _wrapped(r.group(2)) \
                and not re.match(r"^(\$\(MAKE\)|make\b)", r.group(2)):
            if inline_value(r.group(2)):
                skipped.append({"file": "Makefile", "what": f"{cur}", "why": "a recipe line has an inline value; "
                                "move it to the vault first"})
            else:
                l = "\t" + r.group(1) + prefix + r.group(2)
                if not any(c["what"] == cur for c in changes):
                    changes.append({"file": "Makefile", "what": cur})
        out.append(l)
    return "\n".join(out), changes, skipped


def wire_procfile(text: str, prefix: str):
    out, changes, skipped = [], [], []
    for l in text.split("\n"):
        m = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", l)
        if m and m.group(2).strip() and not _wrapped(m.group(2)):
            if inline_value(m.group(2)):
                skipped.append({"file": "Procfile.dev", "what": m.group(1), "why": "it has an inline value"})
            else:
                l = f"{m.group(1)}: {prefix}{m.group(2)}"
                changes.append({"file": "Procfile.dev", "what": m.group(1)})
        out.append(l)
    return "\n".join(out), changes, skipped


def op_reference(entries, name):
    """op://<vault>/<item id>/credential for the newest live ledger key named `name` with a 1Password copy, or None."""
    best = None
    for e in entries or []:
        if not isinstance(e, dict) or e.get("status") not in ("active", None):
            continue
        for p in e.get("pointers") or []:
            if p.get("store") == "op" and (p.get("name") or e.get("var")) == name:
                vault = (p.get("scope") or {}).get("vault")
                if isinstance(vault, str) and isinstance(p.get("loc"), str) and \
                        re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _.@-]{0,99}", vault) and re.fullmatch(r"[A-Za-z0-9]{1,64}", p["loc"]):
                    at = e.get("createdAt") or ""
                    if best is None or at > best[0]:
                        best = (at, f"op://{vault}/{p['loc']}/credential")
    return best[1] if best else None


def env_tpl(existing, names, entries, cmd="keystand"):
    """The .env.tpl for `op run`: references only (never values). Existing lines are kept; missing names added."""
    have = set()
    lines = existing.splitlines() if existing else [
        "# 1Password references for `op run --env-file=.env.tpl -- <cmd>` (no values; written by keystand init)"]
    for l in lines:
        m = re.match(r"^\s*#?\s*([A-Z][A-Z0-9_]*)\s*=", l)
        if m:
            have.add(m.group(1))
    add = []
    for n in names:
        if n in have:
            continue
        ref = op_reference(entries, n)
        if ref:
            add.append(f"{n}=\"{ref}\"" if " " in ref else f"{n}={ref}")
        else:
            add.append(f"# {n}=  (not in 1Password yet: {cmd} copy {n} --from env --to op)")
    if not add:
        return existing, []
    return "\n".join(lines + add) + "\n", add


def wiring(root, det: dict, store: str, mode: str, start: dict, entries=(), cmd="keystand") -> dict:
    """The planned changes for this store and mode. Nothing is written here; `apply_wiring` writes `files`."""
    root = Path(root)
    out = {"store": store, "mode": mode, "changes": [], "skipped": [], "diff": "", "files": {}, "run": None,
           "notes": []}
    startcmd = (start or {}).get("cmd") or "<your start command>"
    if mode == "env":
        out["run"] = startcmd
        if store != "env":
            out["notes"].append(f"keep .env as a local copy (gitignored, 0600); refresh it from {TITLES.get(store, store)}"
                                f" with `{cmd} copy --all --from {store} --to env --yes` (rotate updates it too)")
        return out
    if mode != "runner" or store not in RUNNERS:
        out["mode"] = "none"
        out["run"] = startcmd
        if store not in ("env",):
            out["notes"].append(f"{TITLES.get(store, store)} has no runner: the code reads it itself")
        return out
    prefix = RUNNERS[store]
    out["run"] = prefix + startcmd
    pm = "pnpm" if (root / "pnpm-lock.yaml").exists() else "yarn" if (root / "yarn.lock").exists() else \
        "bun" if (root / "bun.lockb").exists() or (root / "bun.lock").exists() else "npm"
    edits = []
    if (root / "package.json").is_file():
        old = _read(root / "package.json")
        if old is not None:
            edits.append(("package.json", old) + wire_package(old, prefix, pm))
    if (root / "Makefile").is_file():
        old = _read(root / "Makefile")
        if old is not None:
            edits.append(("Makefile", old) + wire_makefile(old, prefix))
    if (root / "Procfile.dev").is_file():
        old = _read(root / "Procfile.dev")
        if old is not None:
            edits.append(("Procfile.dev", old) + wire_procfile(old, prefix))
    if store == "op":
        f = root / ".env.tpl"
        old = (_read(f) or "") if f.is_file() else ""
        new, added = env_tpl(old, sorted(set(used_names(det)) | set(det["names"]["env"])), entries, cmd)
        if added:
            edits.append((".env.tpl", old, new, [{"file": ".env.tpl", "what": f"{len(added)} reference line(s)"}], []))
    wired = any(new != old for _, old, new, _, _ in edits)
    readme = root / "README.md"
    if wired and readme.is_file():
        old = _read(readme)
        if old is not None and prefix.strip() not in old:
            new = old + ("" if old.endswith("\n") or not old else "\n") + \
                f"\n## Secrets\n\nThis project's secrets live in {TITLES[store]}. Run the app with `{out['run']}` " \
                "(the dev scripts already do). `keystand up` puts any missing key there.\n"
            edits.append(("README.md", old, new, [{"file": "README.md", "what": "a Secrets section"}], []))
    for name, old, new, ch, sk in edits:
        out["skipped"] += sk
        if new != old:
            out["changes"] += ch
            out["files"][name] = new
            out["diff"] += udiff(name, old, new)
    if not out["changes"] and not out["skipped"]:
        out["notes"].append(f"nothing to wrap: run the app with `{out['run']}`")
    return out


def apply_wiring(root, w: dict) -> list:
    """Write the planned files (atomic; mode kept). Only run scripts, README.md and .env.tpl."""
    import os
    root = Path(root)
    done = []
    for name, text in w["files"].items():
        if name not in ("package.json", "Makefile", "Procfile.dev", "README.md", ".env.tpl"):
            continue
        f = root / name
        if f.is_symlink():
            continue
        mode = f.stat().st_mode & 0o777 if f.exists() else 0o644
        tmp = f.with_name(f".{name}.keystand.tmp")
        tmp.write_text(text)
        os.chmod(tmp, mode)
        os.replace(tmp, f)
        done.append(name)
    return done


# ---------- coverage ----------
def coverage(det: dict, store: str, mode: str, entries=(), tpl_text=None) -> dict:
    """Is every name the code reads provided by the chosen path? Names only (ledger pointers, .env names, .env.tpl)."""
    used = used_names(det)
    in_store = set()
    for e in entries or []:
        if not isinstance(e, dict) or e.get("status") not in ("active", None):
            continue
        for p in e.get("pointers") or []:
            if p.get("store") == store:
                in_store.add(p.get("name") or e.get("var"))
    tpl = set()
    for l in (tpl_text or "").splitlines():
        m = re.match(r"^\s*([A-Z][A-Z0-9_]*)\s*=\s*\S", l)
        if m:
            tpl.add(m.group(1))
    env = set(det["names"]["env"])
    provided, gaps, copy = {}, [], []
    for n in used:
        if store != "env" and (n in in_store or (store == "op" and n in tpl)):
            provided[n] = store
        elif n in env:
            provided[n] = "env"
            if store != "env":
                copy.append(n)
        else:
            gaps.append(n)
    return {"store": store, "mode": mode, "used": used, "provided": provided, "gaps": gaps, "copy": copy}
