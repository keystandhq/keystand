"""Configuration: which stores a key goes to.

Global ~/.keystand/config.json (0600) is the only file that may define stores, endpoints, binaries
or env forwarding. A per-project .keystand.json may only choose among stores the global config
enables and may only make things stricter. No KEYSTAND_* (or old KEYRACK_*/KEYGAL_*) env var is read here.

Precedence for the delivery set: --to > project (site, then default) > global per-site >
global default > built-in ["env"]. The Keychain (secret-tool on Linux, or the configured recovery store) is
added to every set unless "keychain": false (global config, or the project's .keystand.json for itself); when
it is off it is still the safety net that holds a new key temporarily if every chosen delivery fails.
"""
import hashlib
import json
import os
import secrets as _secrets
import sys
from pathlib import Path

from . import labels as _labels
from . import perms as _perms
from .base import InvalidIdent, valid, validate

GLOBAL_KEYS = {"version", "install_salt", "recovery", "default", "sites", "stores", "reuse_from",
               "allow_argv_secrets", "where", "machine_label", "keychain", "policy",
               "profilePolicy"}   # policy, profilePolicy: kgstores/policy.py (global only)
GLOBAL_STORE_KEYS = {"bin", "forward_env"}        # plus the store's own options
PROJECT_KEYS = {"version", "stores", "sites", "store_options", "strict", "env_file", "keychain", "policy"}   # policy: tighten only


class ConfigError(ValueError):
    pass


# Renamed keys ("sink" became "store"). Old files keep loading: the old name is read as the new one.
LEGACY_KEYS = {"sinks": "stores", "sink_options": "store_options"}


def _rename_legacy(d, where):
    """Read old key names as the new ones (in place). Both spellings at once is an error."""
    if not isinstance(d, dict):
        return d
    for old, new in LEGACY_KEYS.items():
        if old in d:
            if new in d:
                raise ConfigError(f"{where}: give {new!r} or the old {old!r}, not both")
            d[new] = d.pop(old)
    return d


def normalize(d, where="config"):
    """A config or project dict with legacy key names (top level and per site) renamed."""
    _rename_legacy(d, where)
    sites = d.get("sites") if isinstance(d, dict) else None
    if isinstance(sites, dict):
        for name, e in sites.items():
            _rename_legacy(e, f"{where}: sites.{name}")
    return d


def platform_recovery():
    if sys.platform == "darwin":
        return "keychain"
    if sys.platform.startswith("linux"):
        return "secret-tool"
    return None


def _write_0600(path: Path, data: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(data, indent=2) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


class Config:
    def __init__(self, home, data=None):
        self.home = Path(home)
        self.path = self.home / "config.json"
        if data is None:
            data = self._load()
        self.data = normalize(data, self.path.name)
        self._check()

    def _load(self) -> dict:
        if self.path.exists():
            try:
                d = json.loads(self.path.read_text())
            except ValueError:
                raise ConfigError(f"{self.path.name} is not valid JSON")
            if not isinstance(d, dict):
                raise ConfigError("config must be a JSON object")
        else:
            d = {"version": 1}
        if not isinstance(d.get("install_salt"), str) or len(d["install_salt"]) < 16:
            d["install_salt"] = _secrets.token_hex(16)
            try:
                _write_0600(self.path, d)
            except OSError:
                pass
        return d

    def _check(self):
        from . import registry
        d = self.data
        unknown = set(d) - GLOBAL_KEYS
        if unknown:
            raise ConfigError(f"unknown config keys: {', '.join(sorted(unknown))}")
        for name in self.listed():
            if name not in registry.STORES:
                raise ConfigError(f"unknown store {name!r} in config")
        stores = d.get("stores") or {}
        if not isinstance(stores, dict):
            raise ConfigError("stores must be an object")
        for name, o in stores.items():
            if not isinstance(o, dict):
                raise ConfigError(f"stores.{name} must be an object")
            cls = registry.STORES[name]
            bad = set(o) - GLOBAL_STORE_KEYS - set(cls.options)
            if bad:
                raise ConfigError(f"stores.{name}: unknown option(s) {', '.join(sorted(bad))}")
            if "bin" in o and not (isinstance(o["bin"], str) and os.path.isabs(o["bin"])):
                raise ConfigError(f"stores.{name}.bin must be an absolute path")
            for v in o.get("forward_env") or []:
                if v not in cls.auth_env:
                    raise ConfigError(f"stores.{name}.forward_env: {v} is not an auth variable of {name}")
            for k, v in o.items():
                if k in cls.options:
                    _check_opt(cls, k, v, f"stores.{name}")
        w = d.get("where")
        if w is not None:   # keystand-py where: extra places to scan (global only; never the whole disk)
            if not isinstance(w, dict) or set(w) - {"paths", "exclude"}:
                raise ConfigError('where must be {"paths": [...], "exclude": [...]}')
            for k in ("paths", "exclude"):
                v = w.get(k) or []
                if not isinstance(v, list) or len(v) > 50 or not all(
                        isinstance(x, str) and 0 < len(x) < 512 and "\x00" not in x
                        and (x.startswith("~/") or os.path.isabs(x)) for x in v):
                    raise ConfigError(f"where.{k} must be a list of absolute or ~/ paths")
                if k == "paths" and any(os.path.abspath(os.path.expanduser(x)) in ("/", os.path.expanduser("~"))
                                        for x in v):
                    raise ConfigError("where.paths can't be / or your whole home folder")
        if "keychain" in d and not isinstance(d["keychain"], bool):
            raise ConfigError("keychain must be true or false (false: no Keychain copy unless a delivery fails)")
        m = d.get("machine_label")
        if m is not None:   # docs/multi-machine.md: names this machine in vault facts and history (global only)
            from .facts import MACHINE_RE, keylike
            if not isinstance(m, str) or not MACHINE_RE.fullmatch(m) or keylike(m):
                raise ConfigError("machine_label must be letters, digits, . _ - (max 63 chars), like laptop")
        r = d.get("recovery")
        if r is not None:
            if r not in registry.STORES or not registry.STORES[r].caps.read or registry.STORES[r].caps.detect_only:
                raise ConfigError("recovery must be a store that can read keys back (keychain, secret-tool, ...)")

    # which stores the user listed anywhere in the global config
    def listed(self) -> set:
        d = self.data
        out = set((d.get("stores") or {}).keys()) | set(d.get("default") or []) | set(d.get("reuse_from") or [])
        for s in (d.get("sites") or {}).values():
            out |= set((s or {}).get("stores") or [])
        if d.get("recovery"):
            out.add(d["recovery"])
        return out

    def enabled(self) -> set:
        """Stores a project file may select: listed in the global config, plus the built-in default."""
        return self.listed() | set(self.builtin_default())

    @property
    def salt(self) -> str:
        return self.data["install_salt"]

    @property
    def allow_argv(self) -> bool:
        return self.data.get("allow_argv_secrets") is True

    def recovery(self):
        return self.data.get("recovery") or platform_recovery()

    def builtin_default(self) -> list:
        r = self.recovery()
        return ["env"] + ([r] if r else [])

    def keychain(self) -> bool:
        """The Keychain (secret-tool on Linux, or the configured recovery store) gets a copy of every key unless the
        global config says \"keychain\": false (a project's .keystand.json may say otherwise for itself)."""
        return self.data.get("keychain") is not False

    def store_opts(self, name) -> dict:
        o = dict((self.data.get("stores") or {}).get(name) or {})
        out = {k: v for k, v in o.items() if k not in GLOBAL_STORE_KEYS}
        if o.get("bin"):
            out["_bin"] = o["bin"]
        return out

    def forward_env(self, name) -> list:
        return list(((self.data.get("stores") or {}).get(name) or {}).get("forward_env") or [])

    def machine_label(self) -> str:
        from .facts import machine_label
        return machine_label(self.data)

    def reuse_from(self) -> list:
        return list(self.data.get("reuse_from") or [])

    def project_id(self, root) -> str:
        return "p-" + hashlib.sha256((self.salt + str(Path(root).resolve())).encode()).hexdigest()[:8]


def _check_opt(cls, key, value, where):
    kind = cls.options[key][0]
    if kind == "bool":
        if not isinstance(value, bool):
            raise ConfigError(f"{where}.{key} must be true/false")
    elif kind == "int":
        if not isinstance(value, int) or isinstance(value, bool):
            raise ConfigError(f"{where}.{key} must be a number")
    elif kind == "url":
        from .vault import check_addr
        check_addr(value)
    else:
        try:
            validate(kind, value)
        except InvalidIdent as e:
            raise ConfigError(f"{where}.{key}: {e}")


PROJECT_FILES = (".keystand.json", ".keyrack.json", ".keygal.json")


def project_root(start) -> Path:
    """The project `start` is in: the nearest folder up to the git toplevel that holds a project file (monorepos:
    one .keystand.json per app folder), else the git toplevel, else `start` itself."""
    p = Path(start).resolve()
    top = next((d for d in (p, *p.parents) if (d / ".git").exists()), None)
    if top is None:
        return p
    d = p
    while True:
        if any((d / n).is_file() for n in PROJECT_FILES):
            return d
        if d == top or d.parent == d:
            return top
        d = d.parent


def load_project(root) -> dict:
    from .compat import project_file
    f = project_file(root)   # .keystand.json, else an old .keyrack.json / .keygal.json
    if not f.exists():
        return {}
    try:
        d = json.loads(f.read_text())
    except ValueError:
        raise ConfigError(f"{f.name} is not valid JSON")
    return check_project(d)


PROJECT_SITE_KEYS = {"stores", "var", "perms", "scope", "label", "id"}   # perms/scope/label/id: what `keystand-py up` asks for
                                                                  # (kgstores/perms.py, kgstores/labels.py)


def check_project(d) -> dict:
    """Shape checks for a project file (what it may choose is checked by plan())."""
    if not isinstance(d, dict):
        raise ConfigError(".keystand.json must be a JSON object")
    normalize(d, ".keystand.json")
    bad = set(d) - PROJECT_KEYS
    if bad:
        raise ConfigError(f".keystand.json: not allowed here: {', '.join(sorted(bad))} "
                          "(a project file can only choose among stores your global config enables)")
    sites = d.get("sites")
    if sites is not None:
        if not isinstance(sites, dict):
            raise ConfigError(".keystand.json: sites must be an object")
        for site, e in sites.items():
            if not valid("site", site):
                raise ConfigError(f".keystand.json: {site!r} is not a site name")
            if e is None:
                continue
            if not isinstance(e, dict):
                raise ConfigError(f".keystand.json: sites.{site} must be an object")
            bad = set(e) - PROJECT_SITE_KEYS
            if bad:
                raise ConfigError(f".keystand.json: sites.{site}: not allowed here: {', '.join(sorted(bad))}")
            if "var" in e and not valid("var", e["var"]):
                raise ConfigError(f".keystand.json: sites.{site}.var is not an allowed variable name")
            try:
                if "perms" in e:
                    _perms.check_perms(e["perms"])
                if "scope" in e:
                    _perms.check_scope(e["scope"])
            except _perms.PermsError as x:
                raise ConfigError(f".keystand.json: sites.{site}: {x}")
            if "label" in e and not _labels.shape_ok(e["label"]):
                raise ConfigError(f".keystand.json: sites.{site}.label must be a key name: letters, digits, . _ - "
                                  "(max 128 chars)")
            if "id" in e and not (isinstance(e["id"], str) and _labels.ID_REF_RE.fullmatch(e["id"])):
                raise ConfigError(f".keystand.json: sites.{site}.id must be a key id (4-12 hex characters)")
            if "label" in e and "id" in e:
                raise ConfigError(f".keystand.json: sites.{site}: give label or id, not both")
    if "env_file" in d and not valid("file", d["env_file"]):
        raise ConfigError(".keystand.json: env_file must be a .env* file name")
    if "keychain" in d and not isinstance(d["keychain"], bool):
        raise ConfigError(".keystand.json: keychain must be true or false")
    return d


# Product names people type for a store (the website says `--to 1password`); the store's own name is canonical.
STORE_ALIASES = {"1password": "op", "onepassword": "op", "bitwarden": "bw"}


def canonical_store(name):
    """'1Password' -> 'op', 'Bitwarden' -> 'bw'; any other name unchanged."""
    return STORE_ALIASES.get(name.strip().lower(), name.strip()) if isinstance(name, str) else name


def parse_to(spec: str) -> list:
    """'env,op:vault=Work,account=x,gh-secret:repo=me/app' -> [(name, {opts})]. 1password/bitwarden = op/bw."""
    out = []
    for tok in [t.strip() for t in (spec or "").split(",") if t.strip()]:
        if "=" in tok and (":" not in tok or tok.index("=") < tok.index(":")):
            if not out:
                raise ConfigError(f"--to: option {tok!r} has no store before it")
            k, v = tok.split("=", 1)
            out[-1][1][k.strip()] = v.strip()
            continue
        name, _, rest = tok.partition(":")
        opts = {}
        if rest:
            if "=" not in rest:
                raise ConfigError(f"--to: expected name:key=value, got {tok!r}")
            k, v = rest.split("=", 1)
            opts[k.strip()] = v.strip()
        out.append((canonical_store(name), opts))
    if not out:
        raise ConfigError("--to: no stores given")
    return out


class Plan:
    def __init__(self, targets, recovery, source, strict=False, keychain=True):
        self.targets = targets          # [(name, opts)] in delivery order; the Keychain (recovery store) first
        self.recovery = recovery        # name or None: the Keychain/secret-tool, also the safety net after a mint
        self.keychain = keychain        # the Keychain is one of the targets (on unless "keychain": false)
        self.source = source            # cli | project | global-site | global | builtin
        self.strict = strict

    def names(self):
        return [n for n, _ in self.targets]

    def opts(self, name):
        return next((o for n, o in self.targets if n == name), {})


def plan(cfg: Config, site: str, *, to=None, project=None) -> Plan:
    """Resolve the delivery set for one key. Raises ConfigError with a human-readable reason."""
    from . import registry
    validate("site", site)
    project = project or {}
    g = cfg.data
    strict = project.get("strict") is True
    picked, source = None, None
    if to:
        picked, source = parse_to(to) if isinstance(to, str) else list(to), "cli"
    else:
        psite = ((project.get("sites") or {}).get(site) or {}).get("stores")
        for lst, src in ((psite, "project"), (project.get("stores"), "project"),
                         (((g.get("sites") or {}).get(site) or {}).get("stores"), "global-site"),
                         (g.get("default"), "global")):
            if lst:
                if not isinstance(lst, list) or not all(isinstance(x, str) for x in lst):
                    raise ConfigError(f"{src}: stores must be a list of names")
                picked, source = [(n, {}) for n in lst], src
                break
        if picked is None:
            picked, source = [("env", {})], "builtin"
    enabled, listed = cfg.enabled(), cfg.listed()
    popts = project.get("store_options") or {}
    if not isinstance(popts, dict):
        raise ConfigError(".keystand.json: store_options must be an object")
    out, seen = [], set()
    for name, inline in picked:
        name = canonical_store(name)
        cls = registry.STORES.get(name)
        if not cls:
            raise ConfigError(f"unknown store {name!r} (see `keystand-py stores`)")
        if cls.caps.detect_only:
            raise ConfigError(f"{name} can't store keys; {cls.consumes}")
        if cls.experimental and name not in listed:
            raise ConfigError(f"{name} is experimental (flags not verified against its docs); "
                              f"list it in ~/.keystand/config.json to use it")
        if source == "project" and name not in enabled:
            raise ConfigError(f".keystand.json selects {name}, which your global config doesn't enable")
        if cls.caps.argv_secret and not cfg.allow_argv:
            raise ConfigError(f"{name} can only take the key on a command line; set allow_argv_secrets in "
                              "~/.keystand/config.json to allow it")
        opts = cfg.store_opts(name)
        po = popts.get(name) or {}
        if po:
            if name not in enabled:
                raise ConfigError(f".keystand.json: store_options for {name}, which your global config doesn't enable")
            for k, v in po.items():
                if k not in cls.options or "project" not in cls.options[k][1]:
                    raise ConfigError(f".keystand.json: {name}.{k} can't be set by a project")
                _check_opt(cls, k, v, f"store_options.{name}")
                opts[k] = v
        for k, v in inline.items():
            if k not in cls.options or "inline" not in cls.options[k][1]:
                raise ConfigError(f"--to: {name}:{k} isn't an option you can set inline")
            _check_opt(cls, k, v, f"--to {name}")
            opts[k] = v
        if name in seen:
            raise ConfigError(f"{name} listed twice")
        seen.add(name)
        out.append((name, opts))
    rec = cfg.recovery()
    pk = project.get("keychain")
    on = pk if isinstance(pk, bool) else cfg.keychain()   # the project's choice, else the global one (default on)
    if rec and on and rec not in seen:
        out.insert(0, (rec, cfg.store_opts(rec)))
        seen.add(rec)
    elif rec in seen:   # listed by hand: it stays, first
        out.sort(key=lambda t: t[0] != rec)
    if project.get("env_file") and "env" in seen:
        f = project["env_file"]
        if not valid("file", f):
            raise ConfigError(".keystand.json: env_file must be a .env* file name")
    return Plan(out, rec, source, strict, keychain=bool(rec) and rec in seen)
