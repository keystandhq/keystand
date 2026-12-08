"""Keystand's settings (`keystand-py settings`; docs/settings.md): sign-in / sign-up, and every human-approval gate.

The global ~/.keystand/config.json holds them under "policy" (the default for every Chrome profile) and, per Chrome
profile, under "profilePolicy": {"<profile email>": {<any subset>}}: a profile's values replace the global ones for
jobs routed to that profile (looser or tighter). Only the global config may hold either. A project's .keystand.json
may only tighten the result (a false, a narrower provider list, a stricter approval mode), never loosen. No
KEYSTAND_* (or old) env var is read here.

The approval settings (ENUMS) take one of a few modes, strictest first: mint_approval popup|terminal|trusted,
revoke_approval popup|trusted_own|trusted, delete_click_approval popup|trusted, recipe_review popup|trusted, consent
basic_only|any. Moving one later in its list loosens it. The Deno helper enforces them (src/helper/approvals.ts); this
build validates, shows and changes them, and sends them with every job's policy.

Loosening needs a human at a real terminal who types "yes": refused when stdin or stdout isn't a TTY, or with
--json, and no flag bypasses it. A change loosens when it makes the effective policy of any profile, or of a job
routed to no profile, looser (off -> on, adding a provider); removing a profile override that is tighter than the
global value loosens too. Tightening works anywhere, so agents may tighten.

The helper sends `for_config(...)` (for the profile the job is routed to) with every get job; the extension enforces
it and denies everything when a job carries no policy (an older helper, a popup run).

MACHINE_BOOLS (anonymous_telemetry, docs/telemetry.md) are per-machine settings the Deno build uses (this build sends
no telemetry): validated, shown and changed here like the others (off by anyone, on only at a terminal), accepted in
the global config and a project file (tightening), refused in profilePolicy, and never part of a job's policy.
"""
import json
import re
import sys

PROVIDERS = ("google", "github", "microsoft")
BOOLS = ("sign_in", "sign_up", "accept_terms", "email_codes", "magic_links")
# approval modes, strictest first (index = how loose); the first one is the default and what a broken file gives
ENUMS = {
    "mint_approval": ("popup", "terminal", "trusted"),
    "revoke_approval": ("popup", "trusted_own", "trusted"),
    "delete_click_approval": ("popup", "trusted"),
    "recipe_review": ("popup", "trusted"),
    "consent": ("basic_only", "any"),
    "trusted_clicks": ("delete_only", "chooser"),
    "sso_popups": ("off", "on"),
}
MACHINE_BOOLS = ("anonymous_telemetry",)
NAMES = BOOLS + ("sso_providers",) + tuple(ENUMS) + MACHINE_BOOLS
MACHINE_DEFAULTS = {"anonymous_telemetry": True}
APPROVAL_DEFAULTS = {k: v[0] for k, v in ENUMS.items()}
DEFAULTS = {"sign_in": True, "sign_up": False, "accept_terms": False, "email_codes": True, "magic_links": False,
            "sso_providers": list(PROVIDERS), **{k: v[0] for k, v in ENUMS.items()}}
SETTINGS_DEFAULTS = {**DEFAULTS, **MACHINE_DEFAULTS}
# Everything off / strictest: what a broken policy file gives a job (fail closed).
DENY = {"sign_in": False, "sign_up": False, "accept_terms": False, "email_codes": False, "magic_links": False,
        "sso_providers": [], **{k: v[0] for k, v in ENUMS.items()}}
# `settings set --all trusted-defaults`: one yes at a terminal turns these on. Debug stage (founder rule): it collects
# EVERY loosenable setting in BOOLS and ENUMS at its loosest useful value, so a new permission goes in here too; the
# tests fail until it is in the preset or in PRESET_EXCLUDED. Not consent=any, not recipe_review.
PRESETS = {"trusted-defaults": {"sign_in": True, "sign_up": True, "accept_terms": True, "email_codes": True,
                                "magic_links": True, "mint_approval": "trusted", "revoke_approval": "trusted_own",
                                "delete_click_approval": "trusted", "trusted_clicks": "chooser",
                                "sso_popups": "on"}}
# Settings the preset leaves out on purpose (a test checks every setting is in one or the other).
PRESET_EXCLUDED = (
    "consent",  # broader consent than basic identity stays a deliberate, separate choice
    "recipe_review",  # trusting recipes is not something one yes should bundle
    "sso_providers",  # a list, not a loosenable flag: the default is already every provider
    "anonymous_telemetry",  # not a permission (a per-machine privacy setting), so it never rides along
)
HELP = {
    "sign_in": "sign in for you on a site's login page (SSO with this Chrome profile's account, a password Chrome filled)",
    "sign_up": "create an account on a site when there isn't one (SSO or this profile's email + an emailed code)",
    "accept_terms": "tick a site's terms/privacy checkbox and accept a basic-identity consent screen during a sign-up "
                    "(with sign_up), or a site's updated terms on an existing account (with sign_in); recorded in the "
                    "key's history",
    "email_codes": "read a sign-in code from this profile's own Gmail and type it into the site",
    "magic_links": "open the one sign-in link a site emailed to this profile's own Gmail (only from the recipe's sender, "
                   "only to the recipe's own domains), in the run's tab",
    "sso_providers": "which 'Sign in with ...' providers Keystand may use",
    "mint_approval": "create a key (drive click --mint, learn mint, webmcp mint): popup = a click on Approve in the "
                     "Keystand popup; terminal = you type yes where the command runs; trusted = no question (recorded "
                     "in the key's history)",
    "revoke_approval": "revoke or rotate a key on its site: popup = a click in the Keystand popup; trusted_own = "
                       "keys Keystand made go ahead without one; trusted = also keys Keystand didn't make (and "
                       "discovered rows pinned by the site's own id, unused 30+ days). Row identity checks always apply",
    "delete_click_approval": "a drive rowclick on a delete/revoke-like button: popup or trusted",
    "recipe_review": "save a learned or healed recipe the injection check flags for review: popup or trusted (a "
                     "session that saw hidden instructions to an AI agent always asks in the popup)",
    "consent": "which OAuth consent screens a sign-up may accept (with sign_up and accept_terms): basic_only = basic "
               "identity (name, email, picture); any = broader access too (recorded in the key's history)",
    "anonymous_telemetry": "send anonymous usage events (command, site, outcome; no keys, accounts, IP or ID) once a "
                           "day; see exactly what with keystand telemetry show (docs/telemetry.md; the Deno build)",
    "trusted_clicks": "real (trusted) mouse clicks through Chrome's debugger: delete_only = only a revoke's delete "
                      "click, after page clicks had no effect; chooser = also this profile's own account row on "
                      "Google/GitHub/Microsoft's account chooser, after a page click had no effect (nothing else on "
                      "those pages)",
    "sso_popups": "a site that opens its 'Sign in with ...' in a pop-up window: off = Chrome blocks the window "
                  "Keystand's press opens (you press the button); on = Keystand allows pop-ups for that site's own "
                  "address only for the one press, then puts your Chrome setting back",
}
VALUE_HELP = {
    ("mint_approval", "terminal"): "a person types yes in the terminal that runs the create command (never over MCP)",
    ("mint_approval", "trusted"): "an agent may create keys without asking; each one is recorded in the key's history",
    ("revoke_approval", "trusted_own"): "an agent may revoke or rotate keys Keystand made without a popup click",
    ("revoke_approval", "trusted"): "an agent may revoke or rotate any key Keystand tracks without a popup click, "
                                    "including keys Keystand didn't make",
    ("delete_click_approval", "trusted"): "an agent may click a delete/revoke-like button in a key row without a "
                                          "popup click",
    ("recipe_review", "trusted"): "a recipe the injection check flags is saved without a popup click (not after a "
                                  "page that hid instructions to an AI agent)",
    ("consent", "any"): "a sign-up may accept OAuth consent screens that ask for more than basic identity",
    ("trusted_clicks", "chooser"): "sign-in may make one real click on this Chrome profile's own account in a "
                                   "provider's account chooser (exact email match) when the page ignored a scripted "
                                   "click",
    ("sso_popups", "on"): "for one sign-in press, Chrome allows pop-ups from the site's own address (never a "
                          "provider, mail or bank site); your own pop-up setting comes back right after",
}
SCHEMA = "keystand.settings/1"
PROFILE_MAX = 200
EMAIL_RE = re.compile(r"[^\s@]{1,100}@[^\s@]{1,99}")
CLI = "keystand-py"


class PolicyError(ValueError):
    pass


def check(d, where="policy", machine=True) -> dict:
    """A validated copy of a policy object (only known names, the right types). `machine` False: the per-machine
    settings aren't allowed (a Chrome profile's overrides)."""
    if d is None:
        return {}
    if not isinstance(d, dict):
        raise PolicyError(f"{where}: must be an object")
    bad = sorted(set(d) - set(NAMES))
    if bad:
        raise PolicyError(f"{where}: unknown setting(s) {', '.join(bad)} (known: {', '.join(NAMES)})")
    per_machine = [k for k in d if k in MACHINE_BOOLS]
    if not machine and per_machine:
        raise PolicyError(f"{where}: {', '.join(per_machine)} is per machine, not per Chrome profile")
    out = {}
    for k in BOOLS + MACHINE_BOOLS:
        if k in d:
            if not isinstance(d[k], bool):
                raise PolicyError(f"{where}.{k}: true or false")
            out[k] = d[k]
    if "sso_providers" in d:
        v = d["sso_providers"]
        if not (isinstance(v, list) and all(isinstance(x, str) and x in PROVIDERS for x in v) and len(set(v)) == len(v)):
            raise PolicyError(f"{where}.sso_providers: a list from {', '.join(PROVIDERS)} (no repeats)")
        out["sso_providers"] = list(v)
    for k, modes in ENUMS.items():
        if k in d:
            if d[k] not in modes:
                raise PolicyError(f"{where}.{k}: one of {', '.join(modes)}")
            out[k] = d[k]
    return out


def rank(name, value) -> int:
    """How loose an approval mode is (0 = strictest)."""
    return ENUMS[name].index(value)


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
        out[prof] = check(pol, f"config.json profilePolicy.{prof}", machine=False)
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
    vals = {k: (list(v) if isinstance(v, list) else v) for k, v in SETTINGS_DEFAULTS.items()}
    src = {k: "default" for k in NAMES}
    for k, v in check(global_policy, "config.json policy").items():
        vals[k], src[k] = v, "global config"
    for k, v in check(profile_policy, "config.json profilePolicy", machine=False).items():
        vals[k], src[k] = v, "profile config"
    for k, v in check(project_policy, ".keystand.json policy").items():
        if k == "sso_providers":
            narrowed = [p for p in vals[k] if p in v]
            if narrowed != vals[k]:
                vals[k], src[k] = narrowed, "project (.keystand.json)"
            elif set(v) - set(vals[k]):
                src[k] += " (project tried to add providers: ignored)"
        elif k in ENUMS:
            if rank(k, v) < rank(k, vals[k]):
                vals[k], src[k] = v, "project (.keystand.json)"
            elif rank(k, v) > rank(k, vals[k]):
                src[k] += " (project tried to loosen it: ignored)"
        elif v is False and vals[k] is True:
            vals[k], src[k] = False, "project (.keystand.json)"
        elif v is True and vals[k] is False:
            src[k] += " (project tried to turn it on: ignored)"
    return vals, src


def job_only(settings) -> dict:
    """A job's policy: the settings without the per-machine ones."""
    return {k: v for k, v in settings.items() if k not in MACHINE_BOOLS}


def for_job(global_policy, project_policy, profile_policy=None):
    """The policy a job carries. A broken file fails closed: everything off."""
    try:
        return job_only(effective(global_policy, project_policy, profile_policy)[0])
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
        return job_only(effective(cfg.get("policy"), project_policy, pp[key] if key else None)[0])
    except PolicyError:
        return dict(DENY, sso_providers=[])


def strictest(cfg, project_policy):
    """The most restrictive effective policy across the global values and every profile's overrides (each tightened
    by the project): what a job gets when the helper can't tell which profile runs it. Broken -> everything off."""
    try:
        if not isinstance(cfg, dict):
            raise PolicyError("config must be a JSON object")
        pp = check_profiles(cfg.get("profilePolicy"))
        cands = [job_only(effective(cfg.get("policy"), project_policy, v)[0]) for v in [None, *pp.values()]]
    except PolicyError:
        return dict(DENY, sso_providers=[])
    out = cands[0]
    for c in cands[1:]:
        for k in BOOLS:
            out[k] = out[k] and c[k]
        out["sso_providers"] = [p for p in out["sso_providers"] if p in c["sso_providers"]]
        for k in ENUMS:
            out[k] = min(out[k], c[k], key=lambda v, k=k: rank(k, v))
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
    if name in ENUMS:
        t = t.replace("-", "_")
        if t not in ENUMS[name]:
            raise PolicyError(f"{name}: one of {', '.join(ENUMS[name])}")
        return t
    if t in ("on", "true", "yes"):
        return True
    if t in ("off", "false", "no"):
        return False
    raise PolicyError(f"{name}: on or off")


def loosens(name, old, new) -> bool:
    if name == "sso_providers":
        return bool(set(new) - set(old))
    if name in ENUMS:
        return rank(name, new) > rank(name, old)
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
    if name in ENUMS:
        return v
    return (", ".join(v) or "none") if name == "sso_providers" else ("on" if v else "off")


def _describe(name, value):
    if name == "anonymous_telemetry":
        return "anonymous_telemetry = on: Keystand may send anonymous usage events (command, site, outcome; no keys, " \
               "accounts, IP or ID) once a day. See exactly what: keystand telemetry show."
    if name in ENUMS:
        return f"{name} = {value}: " + VALUE_HELP.get((name, value), HELP[name]) + "."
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
        print(f"{k:22} {_shown(k, vals[k]):26} {src[k]}", file=out)
    if not profile and overrides:
        print("\nPer Chrome profile (these replace the values above for jobs in that profile):", file=out)
        for p, v in overrides.items():
            print(f"  {p}", file=out)
            for k in NAMES:
                if k in v:
                    print(f"    {k:22} {_shown(k, v[k])}", file=out)
    print(f"\nChange one: {CLI} settings set <name> <value> [--profile EMAIL]   (on|off; sso_providers google,github; "
          "mint_approval popup|terminal|trusted; ...)\n"
          f"Trust agents in one go: {CLI} settings set --all trusted-defaults\n"
          f"Remove a profile's own value: {CLI} settings unset <name> --profile EMAIL (or --all-profiles)\n"
          "Loosening a setting needs you at a terminal; tightening works anywhere. A project's .keystand.json can "
          "only tighten. Never settings: CAPTCHAs, passwords, payment, and an agent seeing a key.", file=out)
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
    """`name`: one setting, or a list of them (a preset): any of them loosening needs the one yes."""
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    path = home / "config.json"
    tty = hasattr(stdin, "isatty") and stdin.isatty() and hasattr(stdout, "isatty") and stdout.isatty()
    names = list(name) if isinstance(name, (list, tuple)) else [name]
    try:
        for n in names:
            if n not in NAMES:
                raise PolicyError(f"unknown setting {n!r} (known: {', '.join(NAMES)})")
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
        loose = [(n, loosened_for(d, after, n)) for n in names]
        loose = [(n, who) for n, who in loose if who]
    except PolicyError as x:
        print(f"keystand: {x}", file=sys.stderr)
        return 1
    if loose:
        if as_json or not tty:
            n0, who = loose[0]
            for_who = "" if who == [None] else " for " + ", ".join(_who(w) for w in who)
            what = n0 if len(loose) == 1 else ", ".join(n for n, _ in loose)
            print(f"keystand: turning on {what}{for_who} needs you at a terminal (an agent can't loosen settings). "
                  f"Run it yourself: {CLI} {again}", file=sys.stderr)
            return 2
        pa = check_profiles(after.get("profilePolicy"))
        for n, who in loose:
            w = who[0]
            newv = effective(after.get("policy"), None, pa.get(w) if w else None)[0][n]
            print(f"For {', '.join(_who(x) for x in who)}: " + _describe(n, newv), file=stdout)
        print("Type yes to allow " + ("it" if len(loose) == 1 else "all of these") + ": ", end="", file=stdout,
              flush=True)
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


def set_preset(home, preset, *, as_json=False, stdin=None, stdout=None, write=None, profile=None,
               force_unknown_profile=False) -> int:
    """`settings set --all trusted-defaults [--profile EMAIL]`: several settings at once (PRESETS); one yes at a
    terminal covers every one that loosens."""
    out = stdout or sys.stdout
    if preset not in PRESETS:
        print(f"keystand: unknown preset {preset!r} (known: {', '.join(PRESETS)})", file=sys.stderr)
        return 1
    vals = PRESETS[preset]

    def after_fn(d, key):
        if key:
            pp = dict(d.get("profilePolicy") or {})
            pp[key] = dict(pp.get(key) or {}, **vals)
            d["profilePolicy"] = pp
        else:
            d["policy"] = dict(d.get("policy") or {}, **vals)
        return d

    def done(_after, key):
        if as_json:
            print(json.dumps({"schema": SCHEMA, "profile": key, "set": vals}), file=out)
        else:
            print(f"{preset}: " + ", ".join(f"{k} = {_shown(k, v)}" for k, v in vals.items())
                  + (f" for Chrome profile {key}" if key else ""), file=out)

    again = f"settings set --all {preset}" + (f" --profile {profile}" if profile else "")
    return _change(home, list(vals), after_fn, as_json=as_json, stdin=stdin, stdout=stdout, write=write,
                   profile=profile, force_unknown=force_unknown_profile, again=again, done=done)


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
