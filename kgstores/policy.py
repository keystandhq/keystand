"""Sign-in / sign-up settings (`keystand-py settings`; docs/agent-sign-in.md#settings).

The global ~/.keystand/config.json holds them under "policy". A project's .keystand.json may only tighten them
(a false, a narrower provider list), never loosen. No KEYSTAND_* (or old) env var is read here. Loosening a
setting (off -> on, adding a provider) needs a human at a real terminal who types "yes": refused when stdin or
stdout isn't a TTY, or with --json, and no flag bypasses it. Tightening works anywhere, so agents may tighten.

The helper sends `effective(...)` with every get job; the extension enforces it and denies everything when a
job carries no policy (an older helper).
"""
import json
import sys

PROVIDERS = ("google", "github", "microsoft")
BOOLS = ("sign_in", "sign_up", "accept_terms", "email_codes", "magic_links")
NAMES = BOOLS + ("sso_providers",)
DEFAULTS = {"sign_in": True, "sign_up": False, "accept_terms": False, "email_codes": True, "magic_links": False,
            "sso_providers": list(PROVIDERS)}
# Everything off: what a broken policy file gives a job (fail closed).
DENY = {"sign_in": False, "sign_up": False, "accept_terms": False, "email_codes": False, "magic_links": False,
        "sso_providers": []}
HELP = {
    "sign_in": "sign in for you on a site's login page (SSO with this Chrome profile's account, a password Chrome filled)",
    "sign_up": "create an account on a site when there isn't one (SSO or this profile's email + an emailed code)",
    "accept_terms": "tick a site's terms/privacy checkbox and accept a basic-identity consent screen during a sign-up "
                    "(only with sign_up; recorded in the key's history)",
    "email_codes": "read a sign-in code from this profile's own Gmail and type it into the site",
    "magic_links": "open the one sign-in link a site emailed to this profile's own Gmail (only from the recipe's sender, "
                   "only to the recipe's own domains), in the run's tab",
    "sso_providers": "which 'Sign in with ...' providers Keystand may use",
}
SCHEMA = "keystand.settings/1"


class PolicyError(ValueError):
    pass


def check(d, where="policy") -> dict:
    """A validated copy of a policy object (only known names, the right types)."""
    if d is None:
        return {}
    if not isinstance(d, dict):
        raise PolicyError(f"{where}: must be an object")
    bad = sorted(set(d) - set(NAMES))
    if bad:
        raise PolicyError(f"{where}: unknown setting(s) {', '.join(bad)} (known: {', '.join(NAMES)})")
    out = {}
    for k in BOOLS:
        if k in d:
            if not isinstance(d[k], bool):
                raise PolicyError(f"{where}.{k}: true or false")
            out[k] = d[k]
    if "sso_providers" in d:
        v = d["sso_providers"]
        if not (isinstance(v, list) and all(isinstance(x, str) and x in PROVIDERS for x in v) and len(set(v)) == len(v)):
            raise PolicyError(f"{where}.sso_providers: a list from {', '.join(PROVIDERS)} (no repeats)")
        out["sso_providers"] = list(v)
    return out


def effective(global_policy=None, project_policy=None):
    """(values, sources): defaults, then the global config, then the project file (tightening only).
    A project value that would loosen is ignored (and named in sources as such)."""
    vals = {k: (list(v) if isinstance(v, list) else v) for k, v in DEFAULTS.items()}
    src = {k: "default" for k in NAMES}
    for k, v in check(global_policy, "config.json policy").items():
        vals[k], src[k] = v, "global config"
    for k, v in check(project_policy, ".keystand.json policy").items():
        if k == "sso_providers":
            narrowed = [p for p in vals[k] if p in v]
            if narrowed != vals[k]:
                vals[k], src[k] = narrowed, "project (.keystand.json)"
            elif set(v) - set(vals[k]):
                src[k] += " (project tried to add providers: ignored)"
        elif v is False and vals[k] is True:
            vals[k], src[k] = False, "project (.keystand.json)"
        elif v is True and vals[k] is False:
            src[k] += " (project tried to turn it on: ignored)"
    return vals, src


def for_job(global_policy, project_policy):
    """The policy a job carries. A broken file fails closed: everything off."""
    try:
        return effective(global_policy, project_policy)[0]
    except PolicyError:
        return dict(DENY, sso_providers=[])


def parse_value(name, text):
    if name not in NAMES:
        raise PolicyError(f"unknown setting {name!r} (known: {', '.join(NAMES)})")
    t = str(text).strip().lower()
    if name == "sso_providers":
        items = [] if t in ("", "none", "off") else [x.strip() for x in t.split(",") if x.strip()]
        bad = [x for x in items if x not in PROVIDERS]
        if bad or len(set(items)) != len(items):
            raise PolicyError(f"sso_providers: a comma-separated list from {', '.join(PROVIDERS)} (or none)")
        return items
    if t in ("on", "true", "yes"):
        return True
    if t in ("off", "false", "no"):
        return False
    raise PolicyError(f"{name}: on or off")


def loosens(name, old, new) -> bool:
    if name == "sso_providers":
        return bool(set(new) - set(old))
    return new is True and old is not True


def _describe(name, value):
    if name == "sso_providers":
        return f"sso_providers = {', '.join(value) or 'none'}: Keystand may click 'Sign in with ...' for these providers " \
               "and pick this Chrome profile's account in their chooser."
    return f"{name} = on: Keystand may {HELP[name]}."


def _read_config(path):
    if path.exists():
        try:
            d = json.loads(path.read_text())
        except ValueError:
            raise PolicyError(f"{path.name} is not valid JSON")
        if not isinstance(d, dict):
            raise PolicyError("config must be a JSON object")
        return d
    return {"version": 1}


def show(home, project_policy=None, as_json=False, out=None) -> int:
    out = out or sys.stdout
    try:
        d = _read_config(home / "config.json")
        vals, src = effective(d.get("policy"), project_policy)
    except PolicyError as x:
        print(f"keystand: {x}", file=sys.stderr)
        return 1
    if as_json:
        print(json.dumps({"schema": SCHEMA, "settings": {k: {"value": vals[k], "source": src[k]} for k in NAMES}}, indent=2), file=out)
        return 0
    for k in NAMES:
        v = ", ".join(vals[k]) or "none" if k == "sso_providers" else ("on" if vals[k] else "off")
        print(f"{k:14} {v:26} {src[k]}", file=out)
    print("\nChange one: keystand-py settings set <name> on|off   (sso_providers: set sso_providers google,github)\n"
          "Turning something on needs you at a terminal; turning it off works anywhere. A project's .keystand.json can "
          "only turn things off.", file=out)
    return 0


def set_value(home, name, text, *, as_json=False, stdin=None, stdout=None, write=None) -> int:
    """`settings set <name> <value>` in the global config. Loosening asks a human at a TTY to type yes."""
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    path = home / "config.json"
    try:
        new = parse_value(name, text)
        d = _read_config(path)
        cur = effective(d.get("policy"))[0]   # the global value (no project: projects can't loosen anyway)
    except PolicyError as x:
        print(f"keystand: {x}", file=sys.stderr)
        return 1
    if loosens(name, cur[name], new):
        tty = hasattr(stdin, "isatty") and stdin.isatty() and hasattr(stdout, "isatty") and stdout.isatty()
        if as_json or not tty:
            print(f"keystand: turning on {name} needs you at a terminal (an agent can't loosen settings). "
                  f"Run it yourself: keystand-py settings set {name} {text}", file=sys.stderr)
            return 2
        print(_describe(name, new) + "\nType yes to allow it: ", end="", file=stdout, flush=True)
        if stdin.readline().strip() != "yes":
            print("Not changed.", file=stdout)
            return 1
    pol = dict(d.get("policy") or {})
    pol[name] = new
    d["policy"] = pol
    if write is None:
        from .config import _write_0600 as write
    write(path, d)
    if as_json:
        print(json.dumps({"schema": SCHEMA, "set": {name: new}}), file=stdout)
    else:
        shown = ", ".join(new) or "none" if name == "sso_providers" else ("on" if new else "off")
        print(f"{name} = {shown}", file=stdout)
    return 0
