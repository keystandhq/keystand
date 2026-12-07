"""Sign-in / sign-up settings (`keystand-py settings`; docs/agent-sign-in.md#settings).

The global ~/.keystand/config.json holds them under "policy" (the default for every Chrome profile) and, per Chrome
profile, under "profilePolicy": {"<profile email>": {<any subset>}}: a profile's values replace the global ones for
jobs routed to that profile (looser or tighter). Only the global config may hold either. A project's .keystand.json
may only tighten the result (a false, a narrower provider list), never loosen. No KEYSTAND_* (or old) env var is
read here.

Loosening needs a human at a real terminal who types "yes": refused when stdin or stdout isn't a TTY, or with
--json, and no flag bypasses it. A change loosens when it makes the effective policy of any profile, or of a job
routed to no profile, looser (off -> on, adding a provider); removing a profile override that is tighter than the
global value loosens too. Tightening works anywhere, so agents may tighten.

The helper sends `for_config(...)` (for the profile the job is routed to) with every get job; the extension enforces
it and denies everything when a job carries no policy (an older helper, a popup run).
"""
import json
import re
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
PROFILE_MAX = 200
EMAIL_RE = re.compile(r"[^\s@]{1,100}@[^\s@]{1,99}")
CLI = "keystand-py"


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


def check_profiles(d) -> dict:
    """A validated copy of config.json "profilePolicy": {Chrome profile email: policy subset}."""
    if d is None:
        return {}
    if not isinstance(d, dict):
        raise PolicyError("config.json profilePolicy: must be an object")
    out = {}
    for prof, pol in d.items():
        if not (isinstance(prof, str) and 0 < len(prof) <= PROFILE_MAX and prof.strip() == prof
                and not any(ord(ch) < 32 for ch in prof)):
            raise PolicyError("config.json profilePolicy: each key is a Chrome profile email")
        out[prof] = check(pol, f"config.json profilePolicy.{prof}")
    return out


def profile_key(profiles, profile):
    """Which of `profiles` names `profile`: the exact spelling, else the only one that differs just in case."""
    if not profile:
        return None
    if profile in profiles:
        return profile
    hits = [p for p in profiles if p.lower() == profile.lower()]
    return hits[0] if len(hits) == 1 else None


def effective(global_policy=None, project_policy=None, profile_policy=None):
    """(values, sources): defaults, then the global config, then the Chrome profile's overrides (may loosen or
    tighten), then the project file (tightening only). A project value that would loosen is ignored (and named in
    sources as such)."""
    vals = {k: (list(v) if isinstance(v, list) else v) for k, v in DEFAULTS.items()}
    src = {k: "default" for k in NAMES}
    for k, v in check(global_policy, "config.json policy").items():
        vals[k], src[k] = v, "global config"
    for k, v in check(profile_policy, "config.json profilePolicy").items():
        vals[k], src[k] = v, "profile config"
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


def for_job(global_policy, project_policy, profile_policy=None):
    """The policy a job carries. A broken file fails closed: everything off."""
    try:
        return effective(global_policy, project_policy, profile_policy)[0]
    except PolicyError:
        return dict(DENY, sso_providers=[])


def for_config(cfg, profile, project_policy):
    """The policy a get job routed to Chrome profile `profile` (None: routed to none) carries, from the parsed global
    config. A broken config, policy or profilePolicy (any profile's) fails closed: everything off."""
    try:
        if not isinstance(cfg, dict):
            raise PolicyError("config must be a JSON object")
        pp = check_profiles(cfg.get("profilePolicy"))
        key = profile_key(pp, profile)
        return effective(cfg.get("policy"), project_policy, pp[key] if key else None)[0]
    except PolicyError:
        return dict(DENY, sso_providers=[])


def strictest(cfg, project_policy):
    """The most restrictive effective policy across the global values and every profile's overrides (each tightened
    by the project): what a job gets when the helper can't tell which profile runs it. Broken -> everything off."""
    try:
        if not isinstance(cfg, dict):
            raise PolicyError("config must be a JSON object")
        pp = check_profiles(cfg.get("profilePolicy"))
        cands = [effective(cfg.get("policy"), project_policy, v)[0] for v in [None, *pp.values()]]
    except PolicyError:
        return dict(DENY, sso_providers=[])
    out = cands[0]
    for c in cands[1:]:
        for k in BOOLS:
            out[k] = out[k] and c[k]
        out["sso_providers"] = [p for p in out["sso_providers"] if p in c["sso_providers"]]
    return out


def for_puller(cfg, profile, project_policy):
    """The policy a job gets when Chrome profile `profile` pulls it (GET /next): that profile's effective policy; an
    unknown puller (no profile header) gets the strictest one."""
    if not profile or profile == "unknown":
        return strictest(cfg, project_policy)
    return for_config(cfg, profile, project_policy)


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


def loosened_for(before, after, name) -> list:
    """Who a config change (before -> after, parsed config dicts) loosens `name` for: None (jobs routed to no
    profile, and every profile without its own value) and/or profile emails. Empty = not loosening."""
    pb, pa = check_profiles(before.get("profilePolicy")), check_profiles(after.get("profilePolicy"))
    out = []
    for who in [None] + sorted(set(pb) | set(pa)):
        old = effective(before.get("policy"), None, pb.get(who) if who else None)[0][name]
        new = effective(after.get("policy"), None, pa.get(who) if who else None)[0][name]
        if loosens(name, old, new):
            out.append(who)
    return out


def known_profiles(home) -> list:
    """The Chrome profiles Keystand knows: seen by the helper or in a site row (sites.json), or named in
    profiles.json (what `keystand-py profiles` lists)."""
    from . import siteprofiles as kgsites
    try:
        d = kgsites.normalize(json.loads((home / "sites.json").read_text()))
    except (OSError, ValueError):
        d = kgsites.empty()
    names = list(d["profiles"]) + [r["profile"] for rows in d["sites"].values() for r in rows]
    try:
        m = json.loads((home / "profiles.json").read_text())
    except (OSError, ValueError):
        m = None
    if isinstance(m, dict):
        names += [v for v in m.values() if isinstance(v, str)]
    return sorted({n for n in names if n and n != "unknown"})


def _shown(name, v):
    return (", ".join(v) or "none") if name == "sso_providers" else ("on" if v else "off")


def _describe(name, value):
    if name == "sso_providers":
        return f"sso_providers = {', '.join(value) or 'none'}: Keystand may click 'Sign in with ...' for these providers " \
               "and pick this Chrome profile's account in their chooser."
    return f"{name} = on: Keystand may {HELP[name]}."


def _who(w):
    return f"Chrome profile {w}" if w else "every Chrome profile without its own value"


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


def show(home, project_policy=None, as_json=False, out=None, profile=None) -> int:
    """`settings [--profile EMAIL]`: the global values (then each profile's overrides), or one profile's effective
    values, each with its source."""
    out = out or sys.stdout
    try:
        d = _read_config(home / "config.json")
        pp = check_profiles(d.get("profilePolicy"))
        key = profile_key(pp, profile) if profile else None
        vals, src = effective(d.get("policy"), project_policy, pp[key] if key else None)
    except PolicyError as x:
        print(f"keystand: {x}", file=sys.stderr)
        return 1
    overrides = {p: v for p, v in sorted(pp.items()) if v}
    who = (key or profile) if profile else None
    if as_json:
        print(json.dumps({"schema": SCHEMA, "profile": who,
                          "settings": {k: {"value": vals[k], "source": src[k]} for k in NAMES},
                          "profiles": overrides}, indent=2), file=out)
        return 0
    if who:
        print(f"Chrome profile {who}" + ("" if key else " (no settings of its own: the global values apply)"), file=out)
    for k in NAMES:
        print(f"{k:14} {_shown(k, vals[k]):26} {src[k]}", file=out)
    if not profile and overrides:
        print("\nPer Chrome profile (these replace the values above for jobs in that profile):", file=out)
        for p, v in overrides.items():
            print(f"  {p}", file=out)
            for k in NAMES:
                if k in v:
                    print(f"    {k:14} {_shown(k, v[k])}", file=out)
    print(f"\nChange one: {CLI} settings set <name> on|off [--profile EMAIL]   (sso_providers: set sso_providers google,github)\n"
          f"Remove a profile's own value: {CLI} settings unset <name> --profile EMAIL (or --all-profiles)\n"
          "Turning something on needs you at a terminal; turning it off works anywhere. A project's .keystand.json can "
          "only turn things off.", file=out)
    return 0


def _profile_for_change(home, d, want, force, tty):
    """-> (profile key, None) or (None, (exit code, message)). Only profiles Keystand knows (or that already have
    settings); --force-unknown-profile takes another email, only from a human at a terminal."""
    known = sorted(set(known_profiles(home)) | set(check_profiles(d.get("profilePolicy"))))
    k = profile_key(known, want)
    if k:
        return k, None
    if not force:
        return None, (1, f"unknown Chrome profile {want!r} (known: {', '.join(known) or 'none yet'}; see `{CLI} profiles`). "
                         "A human at a terminal can add --force-unknown-profile.")
    if not tty:
        return None, (2, "--force-unknown-profile needs you at a terminal")
    if not EMAIL_RE.fullmatch(want or ""):
        return None, (1, f"{want!r} doesn't look like a Chrome profile email")
    return want, None


def _change(home, name, after_fn, *, as_json, stdin, stdout, write, profile, force_unknown, again, done):
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    path = home / "config.json"
    tty = hasattr(stdin, "isatty") and stdin.isatty() and hasattr(stdout, "isatty") and stdout.isatty()
    try:
        if name not in NAMES:
            raise PolicyError(f"unknown setting {name!r} (known: {', '.join(NAMES)})")
        d = _read_config(path)
        check(d.get("policy"), "config.json policy")
        check_profiles(d.get("profilePolicy"))
        key = None
        if profile:
            key, bad = _profile_for_change(home, d, profile, force_unknown, tty and not as_json)
            if bad:
                print(f"keystand: {bad[1]}", file=sys.stderr)
                return bad[0]
        after = after_fn(json.loads(json.dumps(d)), key)
        if after is None:
            return 0
        who = loosened_for(d, after, name)
    except PolicyError as x:
        print(f"keystand: {x}", file=sys.stderr)
        return 1
    if who:
        for_who = "" if who == [None] else " for " + ", ".join(_who(w) for w in who)
        if as_json or not tty:
            print(f"keystand: turning on {name}{for_who} needs you at a terminal (an agent can't loosen settings). "
                  f"Run it yourself: {CLI} {again}", file=sys.stderr)
            return 2
        pa = check_profiles(after.get("profilePolicy"))
        w = who[0]
        newv = effective(after.get("policy"), None, pa.get(w) if w else None)[0][name]
        print(f"For {', '.join(_who(x) for x in who)}: " + _describe(name, newv) + "\nType yes to allow it: ",
              end="", file=stdout, flush=True)
        if stdin.readline().strip() != "yes":
            print("Not changed.", file=stdout)
            return 1
    if write is None:
        from .config import _write_0600 as write
    write(path, after)
    done(after, key)
    return 0


def set_value(home, name, text, *, as_json=False, stdin=None, stdout=None, write=None, profile=None,
              force_unknown_profile=False) -> int:
    """`settings set <name> <value> [--profile EMAIL]`: the global value (every profile without its own), or that
    Chrome profile's own value. Loosening asks a human at a TTY to type yes."""
    out = stdout or sys.stdout
    try:
        new = parse_value(name, text)
    except PolicyError as x:
        print(f"keystand: {x}", file=sys.stderr)
        return 1

    def after_fn(d, key):
        if key:
            pp = dict(d.get("profilePolicy") or {})
            pp[key] = dict(pp.get(key) or {}, **{name: new})
            d["profilePolicy"] = pp
        else:
            d["policy"] = dict(d.get("policy") or {}, **{name: new})
        return d

    def done(_after, key):
        if as_json:
            print(json.dumps({"schema": SCHEMA, "profile": key, "set": {name: new}}), file=out)
        else:
            print(f"{name} = {_shown(name, new)}" + (f" for Chrome profile {key}" if key else ""), file=out)

    again = f"settings set {name} {text}" + (f" --profile {profile}" if profile else "")
    return _change(home, name, after_fn, as_json=as_json, stdin=stdin, stdout=stdout, write=write, profile=profile,
                   force_unknown=force_unknown_profile, again=again, done=done)


def unset_value(home, name, *, profile=None, all_profiles=False, as_json=False, stdin=None, stdout=None, write=None,
                force_unknown_profile=False) -> int:
    """`settings unset <name> --profile EMAIL | --all-profiles`: remove a profile's own value (it then follows the
    global one). Loosening when the global value is looser than what it replaces: a human at a TTY types yes."""
    out = stdout or sys.stdout
    if bool(profile) == bool(all_profiles):
        print("keystand: usage: settings unset <name> --profile EMAIL | --all-profiles", file=sys.stderr)
        return 2
    removed = []

    def after_fn(d, key):
        pp = {p: dict(v or {}) for p, v in (d.get("profilePolicy") or {}).items()}
        targets = [key] if key else list(pp)
        for p in targets:
            if name in pp.get(p, {}):
                del pp[p][name]
                removed.append(p)
                if not pp[p]:
                    del pp[p]
        if not removed:
            msg = f"no profile has its own {name}" if all_profiles else f"Chrome profile {key} has no {name} of its own"
            print(json.dumps({"schema": SCHEMA, "unset": name, "profiles": []}) if as_json else f"Nothing to do: {msg}.",
                  file=out)
            return None
        if pp:
            d["profilePolicy"] = pp
        else:
            d.pop("profilePolicy", None)
        return d

    def done(_after, _key):
        if as_json:
            print(json.dumps({"schema": SCHEMA, "unset": name, "profiles": removed}), file=out)
        else:
            print(f"{name}: removed the own value of {', '.join(removed)} (the global value applies)", file=out)

    again = f"settings unset {name} " + (f"--profile {profile}" if profile else "--all-profiles")
    return _change(home, name, after_fn, as_json=as_json, stdin=stdin, stdout=stdout, write=write, profile=profile,
                   force_unknown=force_unknown_profile, again=again, done=done)
