"""Store building blocks: the Secret wrapper, identifier validation, errors, capabilities
and the Store base class every adapter extends.

Rules every adapter follows (tests enforce them):
- the secret only ever travels as `Secret`; `.reveal()` is called right where it is handed
  to a child's stdin, a 0600 temp file or an HTTP body, never into argv or env;
- every identifier is validated here (and again by the adapter) before it reaches a command;
- methods never print; they raise StoreError with a message that is already safe to show;
- a pointer is a small dict with no secret and no file path.
"""
import datetime
import hashlib
import re

# Names written INTO the stores (item names, tags, fields, default vault/folder). New items get the Keystand
# spelling (renamed 2026-12-06). Items already in people's vaults carry the spelling of the product at the time
# (KeyGal: the Keyrack rename kept it; nothing ever wrote "keyrack", but it is accepted too), so every reader
# (find/delete/meta) accepts all of them: an item is ours if it carries ANY marker spelling plus the matching id
# (field_value / is_marker / parse_item_name). (The macOS Keychain service: see keychain.py.)
STORED_NAME = "keystand"       # item prefix: keystand/<site>/<id>, keystand-<site>-<id>; pass dir; vault prefix
MARKER = "keystand"            # tag / label / field value that marks an item as ours
FIELD_ID = "keystand_id"       # field / attribute / tag name holding the ledger id
FIELD_SITE = "keystand_site"
FIELD_PERMS = "keystand_perms"   # perms/scope text (kgstores.perms.encode), where a store can carry it
DEFAULT_FOLDER = "Keystand"    # 1Password vault / Bitwarden folder when none is configured
# Read only, never written: the spellings before the rename, newest first.
OLD_STORED_NAMES = ("keyrack", "keygal")
STORED_NAMES = (STORED_NAME,) + OLD_STORED_NAMES
MARKERS = STORED_NAMES
OLD_DEFAULT_FOLDERS = ("Keyrack", "KeyGal")


def field_names(kind) -> tuple:
    """Every spelling of a field: field_names("id") -> ("keystand_id", "keyrack_id", "keygal_id")."""
    return tuple(f"{n}_{kind}" for n in STORED_NAMES)


def field_value(get, kind):
    """The first value present under any spelling of field `kind`; `get` maps a field name to a value (or None)."""
    for n in field_names(kind):
        v = get(n)
        if v is not None:
            return v
    return None


def is_marker(value) -> bool:
    """`value` is our marker under the current or an old spelling."""
    return value in MARKERS


class Secret:
    """A key value that can't leak by accident: repr/str/format are redacted and it refuses
    to be serialised (copy/serialisation hooks raise)."""
    __slots__ = ("_b",)

    def __init__(self, value):
        if isinstance(value, Secret):
            value = value._b
        if isinstance(value, str):
            value = value.encode()
        if not isinstance(value, (bytes, bytearray)):
            raise TypeError("Secret needs bytes or str")
        object.__setattr__(self, "_b", bytes(value))

    def __setattr__(self, *a):
        raise AttributeError("Secret is immutable")

    def reveal(self) -> bytes:
        return self._b

    def reveal_str(self) -> str:
        return self._b.decode()

    def sha256(self) -> str:
        return hashlib.sha256(self._b.strip().strip(b"'\"")).hexdigest()

    def __len__(self):
        return len(self._b)

    def __bool__(self):
        return bool(self._b)

    def __eq__(self, other):
        import hmac
        return isinstance(other, Secret) and hmac.compare_digest(self._b, other._b)

    def __hash__(self):
        return hash(("Secret", self.sha256()))

    def __repr__(self):
        return "Secret(<redacted>)"

    __str__ = __repr__

    def __format__(self, spec):
        return "<redacted>"

    def __reduce__(self):
        raise TypeError("Secret is not serialisable")

    def __reduce_ex__(self, proto):
        raise TypeError("Secret is not serialisable")


# ---------- identifier validation (MUST rule 5) ----------
ENV_DENY_EXACT = {"PATH", "HOME", "SHELL", "ENV", "BASH_ENV", "IFS", "NODE_OPTIONS", "PS4", "PROMPT_COMMAND",
                  "USER", "LOGNAME", "TMPDIR", "LANG", "PWD", "OLDPWD", "EDITOR", "VISUAL", "PAGER"}
ENV_DENY_PREFIX = ("LD_", "DYLD_", "PYTHON", "GIT_", "SSH_", "KEYSTAND_", "KEYRACK_", "KEYGAL_", "NODE_", "PERL", "RUBY")

_RULES = {
    "site": re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$"),
    "key_id": re.compile(r"^[0-9a-f]{12}$"),
    "var": re.compile(r"^[A-Z][A-Z0-9_]{0,63}$"),
    "label": re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"),
    "account": re.compile(r"^[A-Za-z0-9][A-Za-z0-9._%+@-]{0,253}$"),
    "name": re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$"),          # project/config/app/worker names
    "vault": re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.@-]{0,99}$"),        # 1Password/Bitwarden names may have spaces
    "item": re.compile(r"^[A-Za-z0-9][A-Za-z0-9_./-]{0,250}$"),        # item / secret / path names Keystand builds
    "repo": re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$"),
    "project_id": re.compile(r"^p-[0-9a-f]{8}$"),
    "opaque": re.compile(r"^[A-Za-z0-9][A-Za-z0-9_:./@=+-]{0,511}$"),  # ids/ARNs/uuids returned by a backend
    "region": re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$"),
    "file": re.compile(r"^\.env[A-Za-z0-9_.-]{0,60}$"),               # an env file's basename
    "envname": re.compile(r"^[a-z][a-z0-9_-]{0,39}$"),                 # deploy environments (production, preview)
}


class InvalidIdent(ValueError):
    pass


def validate(kind: str, value, *, optional=False):
    """Return value if it passes the allowlist for its kind, else raise InvalidIdent.
    Rejects leading '-', trailing space, quotes, control characters and newlines."""
    if value is None and optional:
        return None
    rule = _RULES[kind]
    if not isinstance(value, str) or not rule.match(value) or value != value.strip() \
            or value.startswith("-") or ".." in value.split("/"):
        raise InvalidIdent(f"invalid {kind}")
    if kind == "var" and (value in ENV_DENY_EXACT or value.startswith(ENV_DENY_PREFIX)):
        raise InvalidIdent(f"invalid {kind}: {value} is reserved")
    return value


def valid(kind: str, value) -> bool:
    try:
        validate(kind, value)
        return True
    except InvalidIdent:
        return False


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


# ---------- errors, status, capabilities ----------
KINDS = ("unavailable", "not_ready", "locked", "denied", "not_found", "conflict", "timeout", "invalid",
         "unsupported", "refused", "unreachable", "error")


class StoreError(Exception):
    """A store failed. `str(e)` is already safe to print (redacted, no secret, no path)."""

    def __init__(self, msg, *, kind="error", fix=None):
        super().__init__(msg)
        self.kind = kind if kind in KINDS else "error"
        self.fix = fix


class NotSupported(StoreError):
    def __init__(self, msg="not supported by this store"):
        super().__init__(msg, kind="unsupported")


class StoreStatus:
    """installed: the tool exists. ready: authenticated/unlocked, usable without a prompt.
    detail: one safe line. fix: the one next action for a human, if any."""

    def __init__(self, installed, ready, detail="", fix=None):
        self.installed, self.ready, self.detail, self.fix = installed, ready, detail, fix

    def as_dict(self):
        return {"installed": self.installed, "ready": self.ready, "detail": self.detail, "fix": self.fix}


class Caps:
    def __init__(self, *, read=True, find=True, delete=True, write_only=False, argv_secret=False,
                 scoped_to_project=False, recovery=False, detect_only=False):
        if write_only or detect_only:
            read = find = False
        if detect_only:
            delete = False
        self.read, self.find, self.delete = read, find, delete
        self.write_only, self.argv_secret = write_only, argv_secret
        self.scoped_to_project, self.recovery, self.detect_only = scoped_to_project, recovery, detect_only

    def as_dict(self):
        return dict(self.__dict__)


class KeyCtx:
    """Everything a store may use to name an item. Never holds the secret.
    `project_root` is live (from the caller) and is never persisted."""

    def __init__(self, *, key_id, site, var, sha256, label=None, account=None, project_id=None,
                 project_root=None, env_file=None, meta=None, facts=None):
        self.key_id = validate("key_id", key_id)
        self.site = validate("site", site)
        self.var = validate("var", var)
        self.sha256 = sha256
        self.label = label if valid("label", label or "") else None
        self.account = account if valid("account", account or "") else None
        self.project_id = validate("project_id", project_id, optional=True)
        self.project_root = project_root      # Path, live only
        self.env_file = env_file              # Path, live only (the env store's target)
        # perms/scope as kgstores.perms.encode() text (None = unknown): stores with labels/tags/fields
        # store it next to the Keystand marker so adoption on another machine restores them.
        from .perms import decode
        self.meta = meta if decode(meta) is not None else None
        # key facts (kgstores/facts.py) for stores that write them in the same create (facts_on_create); never secret
        self.facts = dict(facts) if isinstance(facts, dict) else None


class Query:
    """Pointer-less lookup: does this store hold a Keystand key for this site (and account)?"""

    def __init__(self, site, account=None):
        self.site = validate("site", site)
        self.account = account if valid("account", account or "") else None


def pointer(store, loc, scope=None, **extra) -> dict:
    p = {"store": store, "loc": loc, "scope": dict(scope or {}), "at": now()}
    p.update({k: v for k, v in extra.items() if v is not None})
    return p


def item_name(site, key_id, sep="/") -> str:
    """keystand/<site>/<key_id>: the deterministic name Keystand gives items in vault-style stores."""
    return validate("item", f"{STORED_NAME}{sep}{validate('site', site)}{sep}{validate('key_id', key_id)}")


_NAMES_RE = "|".join(STORED_NAMES)


def parse_item_name(name, sep="/"):
    """(site, key_id) from a Keystand item name (or one written before a rename: keyrack/, keygal/), or None."""
    m = re.match(rf"^(?:{_NAMES_RE}){re.escape(sep)}([a-z0-9][a-z0-9_-]{{0,63}}){re.escape(sep)}([0-9a-f]{{12}})$",
                 name or "")
    return (m.group(1), m.group(2)) if m else None


# ---------- the Store base class ----------
class Store:
    """Base adapter. Subclasses set the class attributes and implement what their caps allow."""
    name = "base"
    title = "base"
    caps = Caps()
    binary = None             # CLI the store shells out to (None for REST/file stores)
    auth_env = ()             # env vars the child may receive (auth only; allowlist)
    verified_docs = False     # flags checked against the vendor's docs
    experimental = False      # usable only when listed explicitly in the global config
    docs = ""
    timeout = 20.0
    # options: {key: (validator kind, where)} where ⊆ {"global", "project", "inline"}.
    # Endpoints, binaries and env forwarding are never options a project or --to may set.
    options = {}
    install_hint = None
    consumes = None           # detect-only stores: how that tool gets keys

    def __init__(self, opts=None, *, env=None, runner=None, home=None):
        from . import runner as _runner
        self.opts = dict(opts or {})
        self.env = dict(env or {})        # auth env candidates (already filtered by the caller)
        self.run = runner or _runner.run_cli
        self.home = home

    def opt(self, key, default=None):
        v = self.opts.get(key, default)
        if v is None:
            return None
        kind = self.options.get(key, ("name",))[0]
        if kind == "bool":
            return bool(v)
        if kind == "int":
            return int(v)
        return validate(kind, v)

    def child_env(self) -> dict:
        return {k: v for k, v in self.env.items() if k in self.auth_env and isinstance(v, str)}

    def cli(self, args, *, stdin=None, secrets=(), timeout=None, cwd=None, ok=(0,), argv_secret_ok=False):
        """Run this store's binary; raises StoreError(kind) on failure. Returns the Result."""
        extra = {}
        if argv_secret_ok:   # only argv_secret stores, only when the global config allows it
            if not (self.caps.argv_secret and self.opts.get("_allow_argv") is True):
                raise StoreError(f"{self.name}: refusing to put a secret on a command line", kind="refused")
            extra["argv_secret_ok"] = True
        r = self.run([self.binary] + list(args), stdin=stdin, env=self.child_env(), secrets=secrets,
                     timeout=timeout or self.timeout, cwd=cwd, binary=self.opts.get("_bin"), **extra)
        if r.timed_out:
            raise StoreError(f"{self.name}: timed out after {timeout or self.timeout:g}s", kind="timeout")
        if r.rc not in ok:
            kind = self.error_kind(r)
            raise StoreError(f"{self.name}: {kind.replace('_', ' ')} ({r.safe_err(secrets)})", kind=kind,
                            fix=self.fix_for(kind))
        return r

    def error_kind(self, r) -> str:
        """Map a failed Result to a kind. Adapters override with the tool's own messages."""
        e = (r.err + r.out).decode(errors="replace").lower()
        if r.rc == 127 or "command not found" in e:
            return "unavailable"
        if "not found" in e or "no such" in e or "doesn't exist" in e or "does not exist" in e or "isn't in" in e:
            return "not_found"
        if "locked" in e:
            return "locked"
        if "not signed in" in e or "not logged in" in e or "unauthenticated" in e or "log in" in e \
                or "login" in e or "sign in" in e or "signin" in e:
            return "not_ready"
        if "denied" in e or "forbidden" in e or "permission" in e or "unauthorized" in e or "403" in e:
            return "denied"
        return "error"

    def fix_for(self, kind):
        if kind in ("locked", "not_ready"):
            return self.login_hint
        if kind == "unavailable":
            return self.install_hint
        return None

    login_hint = None

    def which(self):
        from . import runner as _runner
        return _runner.resolve(self.binary, self.opts.get("_bin")) if self.binary else None

    def not_installed(self):
        return StoreStatus(False, False, f"{self.binary} not found", self.install_hint)

    # ---- interface ----
    def status(self) -> StoreStatus:
        raise NotImplementedError

    def store(self, ctx: KeyCtx, secret: Secret) -> dict:
        raise NotImplementedError

    def find(self, q: Query) -> list:
        raise NotSupported()

    def read(self, ptr: dict, ctx: KeyCtx = None) -> Secret:
        raise NotSupported()

    def delete(self, ptr: dict, ctx: KeyCtx) -> str:
        """'deleted' | 'absent'. Only deletes an item that carries the Keystand marker and ctx.key_id."""
        raise NotSupported()

    def meta(self, ptr: dict):
        """The perms/scope text this store stored with the item (kgstores.perms.encode), or None when
        the store can't carry it or the item has none. Used only when adopting an item."""
        return None

    def describe(self, ptr: dict) -> str:
        return f"{self.title}: {ptr.get('loc')}"

    # ---- key facts (kgstores/facts.py, docs/multi-machine.md) ----
    facts_on_create = False      # store() writes ctx.facts in the same write as the value
    marker_item = False          # items are named keystand/<site>/<id>, so a per-site minting-marker item can exist
    marker_keep = False          # clear the marker's field instead of deleting the item (a deleted name isn't reusable soon)

    @classmethod
    def carries_facts(cls) -> bool:
        return cls.write_facts is not Store.write_facts

    def write_facts(self, ptr: dict, ctx: KeyCtx, facts: dict):
        """Rewrite the key facts on this item. Only an item that carries the Keystand marker and ctx.key_id (and, where
        the store can tell, still holds the value with ctx.sha256) is rewritten; otherwise StoreError(kind="refused")."""
        raise NotSupported("this store can't carry key facts")

    def read_facts(self, ptr: dict):
        """The raw facts on this item ({field: text}), or None. Validate with kgstores.facts.parse before use."""
        return None

    def find_all(self) -> list:
        """Pointers (with key_id and site) to every Keystand item this store holds, for `list` and `adopt --from`."""
        raise NotSupported("can't list every Keystand item in this store")

    def check_pointer(self, ptr: dict) -> dict:
        """Pointers come from a file anyone with the user's rights can edit: parse strictly."""
        if not isinstance(ptr, dict) or ptr.get("store") != self.name or not valid("opaque", ptr.get("loc") or ""):
            raise StoreError(f"{self.name}: malformed pointer", kind="invalid")
        if not isinstance(ptr.get("scope", {}), dict):
            raise StoreError(f"{self.name}: malformed pointer", kind="invalid")
        return ptr

    @staticmethod
    def matches(secret, sha256: str) -> bool:
        return secret is not None and secret.sha256() == sha256

    # ---- store interface (kgstores/stores.py drives it; see docs/stores-plan.md) ----
    # detect_rules: rows {"file"|"dir": str or tuple, "why": str, "opts": {opt: (file, "re"|"json"|"text", pattern)}}
    detect_rules = ()
    # how list_held() rows can be matched to a ledger key: None (can't list), "value" (held_secret reads
    # the value), "digest" (row["digest"], compared with self.digest()), "date" (name + updated), "name"
    list_by = None
    digest_verified = False      # True only after the digest scheme was checked with a known value
    after = "none"               # what makes a new value take effect: none | restart | redeploy | reload
    after_note = ""

    def list_held(self) -> list:
        """[{"name", "updated"?, "digest"?}] for this store's target. Never values."""
        raise NotSupported("can't list what this store holds")

    def held_secret(self, row) -> Secret:
        """The value behind a list_held() row (list_by "value" only). In memory only; never printed."""
        raise NotSupported()

    def digest(self, secret) -> str:
        raise NotSupported()

    def target_label(self) -> str:
        """Where list_held() looks, for output: app/project/repo names only."""
        return ", ".join(f"{k}={v}" for k, v in sorted(self.opts.items()) if not k.startswith("_") and v)

    def after_command(self, ptr=None):
        return None

    def after_update(self, ptr=None) -> dict:
        """{"kind", "command", "note", "can_redeploy"}: what makes a new value take effect. `command` is
        printed, never run unless the user passes --redeploy and the store implements redeploy()."""
        return {"kind": self.after, "command": self.after_command(ptr), "note": self.after_note or None,
                "can_redeploy": type(self).redeploy is not Store.redeploy}

    def redeploy(self, ptr=None):
        raise NotSupported("Keystand doesn't redeploy this store; run the printed command")
