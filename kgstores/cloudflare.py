"""Cloudflare API tokens with real permissions, through Cloudflare's own API (no dashboard driving).

    keystand-py get cloudflare --perm r2:edit --scope bucket=media --label media-uploader

A "token creator" token (User > API Tokens > Edit, the dashboard's "Create additional tokens"
template) is kept in the recovery store and tracked in the ledger as site "cloudflare", label
CREATOR_LABEL, perms ["api_tokens:edit"]. It is minted by the browser recipe (recipes/cloudflare.json,
`keystand-py get cloudflare --label keystand-token-creator`) or pasted once (`keystand-py cloudflare setup --paste`).
With it Keystand calls (https://api.cloudflare.com/client/v4 only):

    GET    /user/tokens/permission_groups   ids, names, scopes (cached in ~/.keystand/cloudflare.json)
    GET    /accounts, /zones?name=          resolve account=<name>, zone=<domain> (optional)
    POST   /user/tokens                     create: {name, policies, expires_on, condition}
    GET    /user/tokens/{id}                read back what Cloudflare granted
    DELETE /user/tokens/{id}                revoke
    GET    /user/tokens/verify              (with the minted token itself) is it valid?

Perms are short aliases (`r2:read`, `dns:edit`, ...; `:write` = `:edit`) or the exact Cloudflare
permission group name ("Workers R2 Storage Write"). The ledger records canonical perms: the alias,
or `cf:<slugged group name>` for groups without one, with permsSource "cloudflare-api": what
Cloudflare *says* the token has, read back after creation (unlike recipe/user perms).

Scope: account=<name|id> (default: the only account), zone=<domain|zone id>, bucket=<name>
(+ jurisdiction=eu|fedramp, default "default"), ttl=90d|12h|none (default 90d), ip=<cidr>
(repeatable), s3=true (deliver R2 S3 credentials). Recorded scope (used for reuse matching):
account=<first 8 hex of the id>, zone=<domain> (or z-<first 8 hex>), bucket=<name>, jurisdiction.

R2 S3 credentials (developers.cloudflare.com/r2/api/tokens): Access Key ID = the token id; Secret
Access Key = SHA-256 hex of the token value. With `--format s3` the token itself goes only to the
recovery store and two linked ledger entries (derivedFrom = the token's ledger id, no perms, so a
plain `get` never hands them out) are delivered as R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY.

Secrets: the creator and minted tokens live in memory as `Secret` and only ever go into an
Authorization header or a store; error text is redacted. Nothing here prints.
"""
import datetime
import difflib
import hashlib
import ipaddress
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path

from . import flow as _flow
from . import perms as _perms
from .base import InvalidIdent, Secret, StoreError, now, valid

SITE = "cloudflare"
API_MINT = "cloudflare"                 # recipe field `apiMint: "cloudflare"` routes perm requests here
CREATOR_LABEL = "keystand-token-creator"
CREATOR_LABELS = (CREATOR_LABEL, "keyrack-token-creator", "keygal-token-creator")   # + the label creators made before the rename carry
CREATOR_PERMS = ["api_tokens:edit"]
CREATOR_VAR = "CLOUDFLARE_TOKEN_CREATOR"
DEFAULT_VAR = "CLOUDFLARE_API_TOKEN"     # what wrangler and the Cloudflare SDKs read
S3_VARS = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
SOURCE = "cloudflare-api"
API = "https://api.cloudflare.com/client/v4"
TIMEOUT = 20
DEFAULT_TTL_DAYS = 90
CACHE_MAX_AGE = datetime.timedelta(days=7)

ACCOUNT, ZONE, BUCKET, USER = "account", "zone", "bucket", "user"
SCOPE_KIND = {"com.cloudflare.edge.r2.bucket": BUCKET, "com.cloudflare.api.account.zone": ZONE,
              "com.cloudflare.api.account": ACCOUNT, "com.cloudflare.api.user": USER}

# alias -> exact Cloudflare permission group name. Checked against the live list at use: an alias whose
# group Cloudflare doesn't list is an error that names it (use the exact name instead).
ALIASES = {
    "account:read": "Account Settings Read", "account:edit": "Account Settings Write",
    "analytics:read": "Analytics Read", "account-analytics:read": "Account Analytics Read",
    "cache:purge": "Cache Purge",
    "d1:read": "D1 Read", "d1:edit": "D1 Write",
    "dns:read": "DNS Read", "dns:edit": "DNS Write",
    "kv:read": "Workers KV Storage Read", "kv:edit": "Workers KV Storage Write",
    "pages:read": "Pages Read", "pages:edit": "Pages Write",
    "queues:read": "Queues Read", "queues:edit": "Queues Write",
    "r2:read": "Workers R2 Storage Read", "r2:edit": "Workers R2 Storage Write",
    "r2-objects:read": "Workers R2 Storage Bucket Item Read", "r2-objects:edit": "Workers R2 Storage Bucket Item Write",
    "ssl:read": "SSL and Certificates Read", "ssl:edit": "SSL and Certificates Write",
    "workers:read": "Workers Scripts Read", "workers:edit": "Workers Scripts Write",
    "workers-routes:read": "Workers Routes Read", "workers-routes:edit": "Workers Routes Write",
    "workers-tail:read": "Workers Tail Read",
    "workers-ai:read": "Workers AI Read", "workers-ai:edit": "Workers AI Write",
    "zone:read": "Zone Read", "zone:edit": "Zone Write",
    "zone-settings:read": "Zone Settings Read", "zone-settings:edit": "Zone Settings Write",
}
# With bucket=<name>, account-level R2 perms can't be limited to a bucket; these are what can.
BUCKET_SWAP = {"r2:read": "r2-objects:read", "r2:edit": "r2-objects:edit"}
REVERSE = {v.lower(): k for k, v in ALIASES.items()}
SCOPE_NAMES = ("account", "zone", "bucket", "jurisdiction", "ttl", "ip", "s3")
HEX32 = re.compile(r"^[0-9a-f]{32}$")


class CFError(Exception):
    """A safe-to-print problem. kind: error | needs_human | denied | not_found | unreachable."""

    def __init__(self, msg, kind="error", then=None):
        super().__init__(msg)
        self.kind, self.then = kind, then


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:61]


def canonical(name: str, kind=None) -> str:
    """The ledger perm for a Cloudflare group name: its alias, else cf:<slug>."""
    return REVERSE.get(name.lower()) or "cf:" + slug(name)


def s3_secret(value: Secret) -> Secret:
    """R2 S3 Secret Access Key: SHA-256 hex of the token value (Cloudflare R2 docs)."""
    return Secret(hashlib.sha256(value.reveal()).hexdigest())


def _redact(text, secrets=()):
    text = str(text)
    for s in secrets:
        if s:
            v = s.reveal_str() if isinstance(s, Secret) else str(s)
            if v:
                text = text.replace(v, "<redacted>")
    return re.sub(r"(?i)(bearer\s+)\S+", r"\1<redacted>", text)[:300]


# ---------- HTTP ----------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None   # never follow a redirect (the token would go along)


def urllib_transport(method, url, headers, body, timeout):
    """(status, bytes). HTTPS to api.cloudflare.com only; no redirects; no proxies from env."""
    if not url.startswith(API + "/"):
        raise CFError("refusing a request outside https://api.cloudflare.com/client/v4")
    opener = urllib.request.build_opener(_NoRedirect, urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with opener.open(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read() or b""


class Client:
    def __init__(self, token: Secret, transport=None, timeout=TIMEOUT):
        if not isinstance(token, Secret):
            raise TypeError("Client needs a Secret")
        self._t = token
        self.transport = transport or urllib_transport
        self.timeout = timeout

    def call(self, method, path, body=None, ok404=False):
        if not path.startswith("/") or "://" in path or ".." in path:
            raise CFError("bad API path")
        headers = {"Authorization": "Bearer " + self._t.reveal_str(), "Content-Type": "application/json",
                   "Accept": "application/json", "User-Agent": "keystand"}
        data = json.dumps(body).encode() if body is not None else None
        try:
            status, raw = self.transport(method, API + path, headers, data, self.timeout)
        except CFError:
            raise
        except (urllib.error.URLError, OSError, TimeoutError) as x:
            raise CFError(f"Cloudflare API unreachable ({_redact(getattr(x, 'reason', x), (self._t,))})",
                          kind="unreachable")
        if status == 404 and ok404:
            return None
        try:
            d = json.loads(raw or b"{}")
        except ValueError:
            d = {}
        if not (200 <= status < 300) or (isinstance(d, dict) and d.get("success") is False):
            errs = d.get("errors") if isinstance(d, dict) else None
            msg = "; ".join(str(e.get("message")) for e in errs or [] if isinstance(e, dict)) or f"HTTP {status}"
            kind = "denied" if status in (401, 403) else "not_found" if status == 404 else "error"
            raise CFError(f"Cloudflare {method} {path.split('?')[0]}: {_redact(msg, (self._t,))}", kind=kind)
        return d.get("result") if isinstance(d, dict) else None


# ---------- request parsing ----------
def split_perms(values):
    """--perm values (comma lists, repeatable) -> list of raw strings (aliases or exact names)."""
    out = []
    for v in values or []:
        out += [x.strip() for x in str(v).split(",") if x.strip()]
    return out


def parse_scope(values) -> dict:
    """--scope k=v (comma lists, repeatable; ip may repeat) -> {name: value, 'ip': [cidr, ...]}."""
    out = {"ip": []}
    for v in values or []:
        for part in str(v).split(","):
            part = part.strip()
            if not part:
                continue
            k, eq, val = part.partition("=")
            k, val = k.strip().lower(), val.strip()
            if not eq or not val:
                raise CFError(f"scope needs name=value, got {part!r}")
            if k not in SCOPE_NAMES:
                raise CFError(f"unknown Cloudflare scope {k!r}; use one of: {', '.join(SCOPE_NAMES)}")
            if k == "ip":
                try:
                    out["ip"].append(str(ipaddress.ip_network(val, strict=False)))
                except ValueError:
                    raise CFError(f"ip={val} isn't an IP address or CIDR range")
            else:
                out[k] = val
    return out


def parse_ttl(v):
    """'90d' | '12h' | 'none' -> timedelta or None (no expiry; only when said explicitly)."""
    if v is None:
        return datetime.timedelta(days=DEFAULT_TTL_DAYS)
    if str(v).lower() == "none":
        return None
    m = re.fullmatch(r"(\d{1,4})([dh])", str(v).lower())
    if not m or int(m.group(1)) < 1:
        raise CFError(f"ttl={v}: use e.g. 90d, 12h, or none (a token that never expires)")
    n = int(m.group(1))
    return datetime.timedelta(days=n) if m.group(2) == "d" else datetime.timedelta(hours=n)


def group_kind(g) -> str:
    scopes = g.get("scopes") or []
    for s, k in SCOPE_KIND.items():   # most specific first
        if s in scopes:
            return k
    return USER if not scopes else "other"


def suggest(word, groups, n=4):
    pool = list(ALIASES) + [g["name"] for g in groups]
    low = {p.lower(): p for p in pool}
    hits = difflib.get_close_matches(word.lower(), list(low), n=n, cutoff=0.5)
    return [low[h] for h in hits]


def resolve_perms(raw, groups, bucket=False):
    """[(canonical perm, [group, ...])] for the requested aliases / exact names. Raises CFError for unknown
    names (with suggestions) and for user-level groups (Keystand never mints user-level tokens)."""
    by_name = {}
    for g in groups:
        by_name.setdefault(g["name"].lower(), []).append(g)
    by_slug = {"cf:" + slug(n): v for n, v in by_name.items()}
    out = {}
    for item in raw:
        low = item.lower()
        if re.fullmatch(r"[a-z0-9-]+:write", low):
            low = low[:-len("write")] + "edit"
        if bucket and low in BUCKET_SWAP:
            low = BUCKET_SWAP[low]
        if low in ALIASES:
            gs = by_name.get(ALIASES[low].lower())
            if not gs:
                raise CFError(f"{item} maps to Cloudflare's \"{ALIASES[low]}\", which your account's permission "
                              "list doesn't have; pick an exact name from `keystand-py perms --known cloudflare`")
        elif low in by_slug:
            gs = by_slug[low]
        elif low in by_name:
            gs = by_name[low]
        else:
            close = suggest(item, groups)
            raise CFError(f"unknown Cloudflare permission {item!r}" +
                          (f"; did you mean: {', '.join(close)}?" if close else "") +
                          " (all of them: keystand-py perms --known cloudflare)")
        users = [g for g in gs if group_kind(g) in (USER, "other")]
        if users:
            raise CFError(f"{item} (\"{gs[0]['name']}\") is a user-level permission; Keystand only creates "
                          "account/zone/bucket tokens")
        out[canonical(gs[0]["name"])] = gs
    return sorted(out.items())


def build_policies(resolved, account_id, zone_id=None, bucket=None, jurisdiction="default"):
    """One allow policy per resource kind. Resource keys from developers.cloudflare.com
    (fundamentals/api/how-to/create-via-api, r2/api/tokens)."""
    acct = f"com.cloudflare.api.account.{account_id}"
    by_kind = {}
    for _, gs in resolved:
        for g in gs:
            by_kind.setdefault(group_kind(g), {})[g["id"]] = {"id": g["id"], "name": g["name"]}
    if zone_id and ZONE not in by_kind:
        raise CFError("zone= only limits zone permissions (dns:*, zone:*, cache:purge, ...); none were asked for")
    if bucket and BUCKET not in by_kind:
        raise CFError("bucket= only limits R2 object permissions (r2:read, r2:edit, r2-objects:*); none were asked for")
    pols = []
    for kind in (ACCOUNT, ZONE, BUCKET):
        if kind not in by_kind:
            continue
        if kind == ACCOUNT:
            res = {acct: "*"}
        elif kind == ZONE:
            res = {f"com.cloudflare.api.account.zone.{zone_id}": "*"} if zone_id else \
                {acct: {"com.cloudflare.api.account.zone.*": "*"}}
        else:
            res = {f"com.cloudflare.edge.r2.bucket.{account_id}_{jurisdiction}_{bucket}": "*"} if bucket else \
                {acct: {"com.cloudflare.edge.r2.bucket.*": "*"}}
        pols.append({"effect": "allow", "resources": res,
                     "permission_groups": sorted(by_kind[kind].values(), key=lambda g: g["name"])})
    return pols


def _resource_keys(res, out=None):
    out = [] if out is None else out
    for k, v in (res or {}).items():
        out.append(k)
        if isinstance(v, dict):
            _resource_keys(v, out)
    return out


def granted(policies):
    """(canonical perms, readable summary) from a token's policies as Cloudflare returns them."""
    perms, summary = set(), []
    for p in policies or []:
        if not isinstance(p, dict):
            continue
        names = [g.get("name") for g in p.get("permission_groups") or [] if isinstance(g, dict) and g.get("name")]
        if p.get("effect") == "allow":
            perms.update(canonical(n) for n in names)
        summary.append({"effect": p.get("effect"), "groups": sorted(names),
                        "resources": _resource_keys(p.get("resources"))})
    return sorted(perms), summary


def _iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def list_accounts(cf) -> list:
    """GET /accounts with a token: [{id, name}] (ids and names only); [] when it can't list them."""
    try:
        res = cf.call("GET", "/accounts?per_page=50") or []
    except CFError:
        res = []
    return [{"id": a["id"], "name": str(a.get("name") or "")[:200]} for a in (res if isinstance(res, list) else [])
            if isinstance(a, dict) and HEX32.match(str(a.get("id") or ""))]


def is_creator_request(site, label) -> bool:
    """Is this `get` minting Keystand's Cloudflare token creator? It goes only to the recovery store."""
    return site == SITE and isinstance(label, str) and label in CREATOR_LABELS


CREATOR_ONLY_NOTE = ("the Cloudflare token creator is kept only in the recovery store (Keychain / secret-tool), "
                     "never in .env or another store")


def creator_names(e) -> list:
    """What a token creator answers to (lowercase): its ledger id, Cloudflare login, Chrome profile, and the ids and
    names of the Cloudflare accounts it can see."""
    out = []
    for v in [e.get("id"), e.get("account"), e.get("profile")] + \
            [x for a in ((e.get("cloudflare") or {}).get("accounts") or []) if isinstance(a, dict)
             for x in (a.get("id"), a.get("name"))]:
        if isinstance(v, str) and v.strip() and v.strip().lower() not in out:
            out.append(v.strip().lower())
    return out


def _newest(xs):
    return max(xs, key=lambda e: e.get("createdAt") or "") if xs else None


# ---------- the module's state: creator token, caches ----------
class Cloudflare:
    def __init__(self, fl, transport=None, clock=None, account=None, hints=None):
        self.fl = fl
        self.transport = transport
        self.clock = clock or (lambda: datetime.datetime.now(datetime.timezone.utc))
        self.cache_path = Path(fl.home) / "cloudflare.json"
        self.want = account.strip() if account else None   # --account: the creator's login/profile/account (strict)
        self.hints = list(hints or [])                       # soft: --scope account=, the Chrome profile
        self.current = None                                  # the creator entry in use

    # -- cache (ids and names only) --
    def _cache(self) -> dict:
        try:
            d = json.loads(self.cache_path.read_text())
            return d if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save_cache(self, d):
        self.cache_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.cache_path.with_name(self.cache_path.name + ".tmp")
        fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(json.dumps(d, indent=2) + "\n")
        os.replace(tmp, self.cache_path)

    # -- creator: one per Cloudflare login (or Chrome profile); chosen by --account, never "the newest one" --
    def live_creators(self):
        return [e for e in self.fl.ledger.load() if e.get("site") == SITE and e.get("label") in CREATOR_LABELS
                and e.get("status") == "active"]

    _UNSET = object()

    def creator_entry(self, want=_UNSET, hints=_UNSET):
        """The creator for `want` (its login, Chrome profile, or one of the Cloudflare accounts it sees; strict).
        Nothing named: the only one, else the one a hint names; several and nothing chooses -> CFError needs_human."""
        want = self.want if want is self._UNSET else want
        hints = self.hints if hints is self._UNSET else hints
        live = self.live_creators()
        if want:
            return _newest([e for e in live if want.strip().lower() in creator_names(e)])
        if len(live) <= 1:
            return live[0] if live else None
        for h in hints:
            if h:
                hit = _newest([e for e in live if h.strip().lower() in creator_names(e)])
                if hit:
                    return hit
        raise CFError("several Cloudflare token creators (one per Cloudflare login): "
                      + "; ".join(f"{e['id']} ({', '.join(creator_names(e)[1:4]) or 'no account recorded'})" for e in live)
                      + "; say which with --account <login or Cloudflare account>", kind="needs_human",
                      then="keystand-py get cloudflare --account <login or Cloudflare account> ...")

    def learn_accounts(self):
        """Record on each creator that has none the Cloudflare accounts it can see (ids and names only)."""
        for e in self.live_creators():
            if isinstance((e.get("cloudflare") or {}).get("accounts"), list):
                continue
            try:
                tok = self.fl.read_key(e["id"])
            except (StoreError, InvalidIdent):
                tok = None
            if tok is None:
                continue
            accts = list_accounts(self.client(tok))
            if accts:
                self.note_accounts(e["id"], accts)

    def note_accounts(self, eid, accts):
        def f(x):
            x["cloudflare"] = {**(x.get("cloudflare") or {}), "accounts": accts}
        self.fl.ledger.update(eid, f)
        if self.current and self.current.get("id") == eid:
            self.current = self.fl.ledger.get(eid)

    def note_wanted(self, eid, want):
        """setup --account <Cloudflare account id>: the creator answers to it even when it can't list accounts."""
        if not HEX32.match(want or ""):
            return
        e = self.fl.ledger.get(eid) or {}
        accts = list((e.get("cloudflare") or {}).get("accounts") or [])
        if not any(isinstance(a, dict) and a.get("id") == want for a in accts):
            self.note_accounts(eid, accts + [{"id": want, "name": ""}])

    def creator(self) -> Client:
        e = self.creator_entry()
        if not e and self.want:
            self.learn_accounts()
            e = self.creator_entry()
        if not e:
            raise CFError(f"Keystand has no Cloudflare token-creator token for {self.want} yet" if self.want
                          else "Keystand has no Cloudflare token-creator token yet", kind="needs_human",
                          then=f"keystand-py cloudflare setup --account {self.want}" if self.want
                          else "keystand-py cloudflare setup")
        return self._client_of(e)

    def creator_for(self, e) -> Client:
        """The creator that made (or can see) a minted token: the one recorded on it, else the one whose accounts
        include the token's account, else the only one."""
        cid = (e.get("cloudflare") or {}).get("creatorId")
        mine = next((x for x in self.live_creators() if x.get("id") == cid), None) if cid else None
        if mine:
            return self._client_of(mine)
        if self.want:
            return self.creator()
        acct = (e.get("cloudflare") or {}).get("accountId")
        hit = self.creator_entry(None, [acct] if acct else [])
        return self._client_of(hit) if hit else self.creator()

    def _client_of(self, e) -> Client:
        self.current = e
        try:
            tok = self.fl.read_key(e["id"])
        except (StoreError, InvalidIdent) as x:
            raise CFError(f"the token-creator token couldn't be read from the recovery store ({x})",
                          kind="needs_human", then="keystand-py cloudflare setup")
        if tok is None:
            raise CFError("the token-creator token isn't readable from any store (keystand-py where "
                          f"{e['id']})", kind="needs_human", then="keystand-py cloudflare setup")
        return Client(tok, self.transport)

    def client(self, token: Secret) -> Client:
        return Client(token, self.transport)

    # -- permission groups / accounts --
    def groups(self, refresh=False, cf=None):
        c = self._cache()
        at = c.get("groupsAt")
        fresh = False
        try:
            fresh = bool(at) and self.clock() - datetime.datetime.fromisoformat(at) < CACHE_MAX_AGE
        except ValueError:
            pass
        if c.get("groups") and fresh and not refresh:
            return c["groups"]
        cf = cf or self.creator()
        res = cf.call("GET", "/user/tokens/permission_groups") or []
        gs = [{"id": g["id"], "name": g["name"], "scopes": list(g.get("scopes") or [])}
              for g in res if isinstance(g, dict) and isinstance(g.get("id"), str) and isinstance(g.get("name"), str)
              and HEX32.match(g["id"])]
        c["groups"], c["groupsAt"] = sorted(gs, key=lambda g: g["name"]), now()
        self._save_cache(c)
        return c["groups"]

    def accounts(self, cf, refresh=False):
        """The Cloudflare accounts the creator in use sees: recorded on its ledger entry (one creator per login),
        else the shared cache (only while there is at most one creator), else live."""
        mine = ((self.current or {}).get("cloudflare") or {}).get("accounts")
        mine = mine if isinstance(mine, list) else None
        if mine and not refresh:
            return mine
        c = self._cache()
        shared = len(self.live_creators()) <= 1
        if shared and c.get("accounts") and not refresh:
            return c["accounts"]
        accts = list_accounts(cf)
        if accts:
            c["accounts"] = accts
            self._save_cache(c)
            if self.current:
                self.note_accounts(self.current["id"], accts)
        return accts or (mine if mine is not None else (c.get("accounts") or [] if shared else []))

    def remember_account(self, account_id, name=""):
        c = self._cache()
        accts = [a for a in c.get("accounts") or [] if a.get("id") != account_id]
        c["accounts"] = accts + [{"id": account_id, "name": name}]
        self._save_cache(c)

    def resolve_account(self, cf, want):
        if want and HEX32.match(want.lower()):
            return want.lower()
        accts = self.accounts(cf)
        if want:
            hit = [a for a in accts if a["name"].lower() == want.lower()]
            if len(hit) == 1:
                return hit[0]["id"]
            raise CFError(f"no Cloudflare account named {want!r} visible to the token creator; pass "
                          "account=<account id> (`wrangler whoami` shows it)")
        if len(accts) == 1:
            return accts[0]["id"]
        if not accts:
            raise CFError("Keystand can't list your Cloudflare accounts with the creator token; pass "
                          "--scope account=<account id> (`wrangler whoami` shows it) or re-run "
                          "`keystand-py cloudflare setup --account <id>`")
        raise CFError("several Cloudflare accounts; say which with --scope account=<name or id>: " +
                      ", ".join(f"{a['name'] or '?'} ({a['id'][:8]}…)" for a in accts))

    def resolve_zone(self, cf, want, account_id):
        if HEX32.match(want.lower()):
            return want.lower(), "z-" + want.lower()[:8]
        dom = want.lower().rstrip(".")
        if not re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)+", dom):
            raise CFError(f"zone={want}: give the domain (example.com) or the zone id")
        try:
            res = cf.call("GET", f"/zones?name={dom}&account.id={account_id}") or []
        except CFError as x:
            raise CFError(f"couldn't look up zone {dom} ({x}); give the token creator Zone:Read, or pass "
                          "zone=<zone id>")
        hit = [z for z in res if isinstance(z, dict) and z.get("name") == dom and HEX32.match(str(z.get("id") or ""))]
        if not hit:
            raise CFError(f"zone {dom} not found in that account (or the creator token can't read zones; "
                          "pass zone=<zone id>)")
        return hit[0]["id"], dom

    # -- the request --
    def plan_request(self, raw_perms, scope_values, cf=None):
        """Everything a mint needs, plus what reuse matches on. No token is created here."""
        if not raw_perms:
            raise CFError("say what the token may do: --perm r2:read (list: keystand-py perms --known cloudflare)")
        sc = parse_scope(scope_values)
        cf = cf or self.creator()
        groups = self.groups(cf=cf)
        bucket = sc.get("bucket")
        if bucket and not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,62}", bucket):
            raise CFError(f"bucket={bucket}: R2 bucket names are lowercase letters, digits and -")
        jur = sc.get("jurisdiction", "default").lower()
        if jur not in ("default", "eu", "fedramp"):
            raise CFError("jurisdiction must be default, eu or fedramp")
        try:
            resolved = resolve_perms(raw_perms, groups, bucket=bool(bucket))
        except CFError:
            groups = self.groups(refresh=True, cf=cf)   # maybe Cloudflare added it since the cache
            resolved = resolve_perms(raw_perms, groups, bucket=bool(bucket))
        account_id = self.resolve_account(cf, sc.get("account"))
        zone_id = zone_rec = None
        if sc.get("zone"):
            zone_id, zone_rec = self.resolve_zone(cf, sc["zone"], account_id)
        ttl = parse_ttl(sc.get("ttl"))
        policies = build_policies(resolved, account_id, zone_id, bucket, jur)
        match_scope = {"account": account_id[:8]}
        if zone_rec:
            match_scope["zone"] = zone_rec
        if bucket:
            match_scope["bucket"] = bucket
            if jur != "default":
                match_scope["jurisdiction"] = jur
        s3 = str(sc.get("s3", "")).lower() in ("true", "1", "yes")
        return {"perms": [p for p, _ in resolved], "scope": _perms.check_scope(match_scope), "policies": policies,
                "account_id": account_id, "zone_id": zone_id, "ttl": ttl, "ip": sc["ip"], "s3": s3}

    def create(self, cf, name, req):
        body = {"name": name, "policies": req["policies"]}
        if req["ttl"] is not None:
            body["expires_on"] = _iso(self.clock() + req["ttl"])
        if req["ip"]:
            body["condition"] = {"request.ip": {"in": req["ip"]}}
        r = cf.call("POST", "/user/tokens", body)
        if not isinstance(r, dict) or not r.get("value") or not HEX32.match(str(r.get("id") or "")):
            raise CFError("Cloudflare created no usable token (no id/value in the reply)")
        return r

    def readback(self, cf, token_id):
        r = cf.call("GET", f"/user/tokens/{token_id}")
        return r if isinstance(r, dict) else {}

    def record_fields(self, token_id, req, tok):
        perms, summary = granted(tok.get("policies"))
        exp = tok.get("expires_on")
        f = {"apiMinted": SITE, "permsSource": SOURCE, "permsAt": now(), "perms": _perms.check_perms(perms),
             "scope": _perms.check_scope(req["scope"]),
             "cloudflare": {"tokenId": token_id, "accountId": req["account_id"], "zoneId": req["zone_id"],
                            "policies": summary, "ip": req["ip"], "expiresOn": exp, "status": tok.get("status"),
                            "readAt": now(),
                            **({"creatorId": req["creator_id"]} if req.get("creator_id") else {})},
             "siteRecord": {"siteKeyId": token_id, "matchedBy": "api", "confidence": "certain", "rowBy": "api"}}
        if exp:
            f["validUntil"] = str(exp)[:10]
        return f

    def _set(self, eid, fields):
        return self.fl.ledger.update(eid, lambda e: e.update(fields))

    # -- get --
    def get(self, raw_perms, scope_values, *, var=None, env_file=None, to=None, new=False, label=None,
            pick_id=None, start=None, fmt=None, reuse_only=False):
        try:
            try:   # several creators (one per Cloudflare login): --scope account= may name the creator's account
                acct = parse_scope(scope_values).get("account")
            except CFError:
                acct = None
            if acct:
                self.hints = [acct] + self.hints
            cf = self.creator()
            req = self.plan_request(raw_perms, scope_values, cf)
        except CFError as x:
            return self._as_result(x)
        s3 = req["s3"] or fmt == "s3"
        vars_ = [v.strip() for v in (var or "").split(",") if v.strip()]
        if s3:
            vars_ = vars_ or list(S3_VARS)
            if len(vars_) != 2:
                return _flow.result("error", site=SITE, error="--format s3 takes --var ID_VAR,SECRET_VAR (two names)")
            tvar = "CLOUDFLARE_R2_TOKEN"
        else:
            if len(vars_) > 1:
                return _flow.result("error", site=SITE, error="--var takes one name (two only with --format s3)")
            tvar = vars_[0] if vars_ else DEFAULT_VAR
        for v in vars_:
            if not valid("var", v):
                return _flow.result("error", site=SITE, error=f"variable name {v} isn't allowed")
        if label is not None and label in CREATOR_LABELS:
            return _flow.result("error", site=SITE, error=f"{label} is reserved for the token creator")
        minted = {}

        def mint(lbl):
            name = lbl or label or f"keystand-{self.clock().date().isoformat()}"
            try:
                tok = self.create(cf, name, req)
            except CFError as x:
                raise _flow.MintFailed(502, {"error": str(x)}, maybe_minted=False)
            minted.update(id=tok["id"], tok=tok)
            return {"key": tok["value"], "account": req["account_id"]}

        def check(_recipe, value):
            return self.verify_value(Secret(value))

        kw = {}
        if label is not None:
            kw["pick_label"] = label
        if pick_id is not None:
            kw["pick_id"] = pick_id
        recovery = self.fl.cfg.recovery()
        res = self.fl.get(SITE, var=tvar, env_file=env_file, to=([(recovery, {})] if s3 and recovery else to),
                          new=new, recipe=None, check=check, mint=mint, label=label, prefix="", start=start,
                          reuse_only=reuse_only, perms=req["perms"], scope=req["scope"], **kw)
        notes = []
        if minted and res.get("key_id"):
            tok = minted["tok"]
            try:
                back = self.readback(cf, minted["id"])
                if back.get("policies") is not None:
                    tok = {**tok, **back}
                else:
                    notes.append("Cloudflare's read-back had no policies; recorded the create reply")
            except CFError as x:
                notes.append(f"couldn't read the token back ({x}); recorded the create reply")
            fields = self.record_fields(minted["id"], {**req, "creator_id": (self.current or {}).get("id")}, tok)
            e = self._set(res["key_id"], fields)
            res["perms"], res["scope"] = e.get("perms"), e.get("scope")
            short = _perms.missing(e, req["perms"], req["scope"])
            if short:
                notes.append("Cloudflare granted less than asked: missing " + ", ".join(short))
            notes.append(f"Cloudflare token {minted['id'][:8]}… "
                         + (f"expires {fields.get('validUntil')}" if fields.get("validUntil") else "never expires"))
        res["notes"] = list(res.get("notes") or []) + notes
        if s3 and res.get("status") in ("ok", "partial") and res.get("key_id"):
            return self._deliver_s3(res, vars_, env_file, to, start)
        return res

    def _deliver_s3(self, res, vars_, env_file, to, start):
        fl = self.fl
        e = fl.ledger.get(res["key_id"])
        tid = ((e or {}).get("cloudflare") or {}).get("tokenId")
        if not tid:
            return _flow.result("error", site=SITE, entry=e, error="that key has no Cloudflare token id "
                                "(not made through the API), so it can't give S3 credentials")
        tok = fl.read_key(e["id"])
        if tok is None:
            return _flow.result("needs_human", site=SITE, entry=e, human=_flow.human(
                "the R2 token isn't readable from the recovery store", f"keystand-py where {e['id']}"))
        proj = _flow.Project.at(fl.cfg, start=start, env_file=env_file)
        try:
            pl = fl.plan(SITE, to, proj)
        except Exception as x:   # ConfigError / InvalidIdent: safe text
            return _flow.result("error", site=SITE, error=str(x))
        if "env" in pl.names() and not env_file:
            return _flow.result("error", site=SITE, error="env store needs a .env path (--env)")
        delivered, pending, notes = list(res.get("delivered") or []), list(res.get("pending") or []), list(res["notes"])
        worst = "ok"
        for kind, secret, var in (("s3-access-key-id", Secret(tid), vars_[0]), ("s3-secret-access-key", s3_secret(tok), vars_[1])):
            r = fl.record_new(SITE, secret, pl, proj, var, source="derived", account=e.get("account"))
            if r.get("key_id"):
                fl.ledger.update(r["key_id"], lambda x, kind=kind: (
                    x.update({"derivedFrom": e["id"], "derived": kind, "apiMinted": SITE}),
                    [x.pop(k, None) for k in ("perms", "scope", "permsSource", "permsAt")]))
            delivered += [{**d, "var": var} for d in r.get("delivered") or []]
            pending += r.get("pending") or []
            if r["status"] != "ok":
                worst = r["status"] if worst == "ok" or r["status"] == "error" else worst
        out = _flow.result("partial" if pending and worst == "ok" else worst, action=res.get("action"), site=SITE,
                           entry=e, var=",".join(vars_), delivered=delivered, pending=pending, notes=notes)
        return out

    def _as_result(self, x: CFError):
        if x.kind == "needs_human":
            return _flow.result("needs_human", site=SITE, human=_flow.human(str(x), x.then))
        return _flow.result("error", site=SITE, error=str(x))

    # -- verify / check / refresh / revoke --
    def verify_value(self, token: Secret):
        """True/False/None: GET /user/tokens/verify with the token itself."""
        try:
            r = self.client(token).call("GET", "/user/tokens/verify")
        except CFError as x:
            return False if x.kind == "denied" else None
        return isinstance(r, dict) and r.get("status") == "active"

    def check_entry(self, e):
        """(True|False|None, why) for an API-minted token (or one derived from it)."""
        parent = self.fl.ledger.get(e["derivedFrom"]) if e.get("derivedFrom") else e
        if not parent:
            return None, "its Cloudflare token isn't in the ledger"
        tok = self.fl.read_key(parent["id"])
        if tok is not None:
            ok = self.verify_value(tok)
            return ok, None if ok is not None else "Cloudflare's verify endpoint didn't give a clear answer"
        tid = (parent.get("cloudflare") or {}).get("tokenId")
        if not tid:
            return None, "no readable copy (keystand-py where)"
        try:
            r = self.creator_for(parent).call("GET", f"/user/tokens/{tid}", ok404=True)
        except CFError as x:
            return None, str(x)
        if r is None:
            return False, "Cloudflare has no such token"
        return r.get("status") == "active", None

    def refresh(self, e):
        """Re-read an API-minted token's policies; record what Cloudflare grants now. Returns the entry."""
        tid = (e.get("cloudflare") or {}).get("tokenId")
        if not tid:
            raise CFError("this key wasn't made through the Cloudflare API (no token id); its perms can't be "
                          "checked with Cloudflare")
        tok = self.creator_for(e).call("GET", f"/user/tokens/{tid}", ok404=True)
        if tok is None:
            raise CFError("Cloudflare has no such token any more (revoked or expired)", kind="not_found")
        req = {"scope": e.get("scope") or {}, "account_id": (e.get("cloudflare") or {}).get("accountId"),
               "zone_id": (e.get("cloudflare") or {}).get("zoneId"), "ip": (e.get("cloudflare") or {}).get("ip") or [],
               "creator_id": (e.get("cloudflare") or {}).get("creatorId")}
        return self._set(e["id"], self.record_fields(tid, req, tok))

    def revoke(self, e, proj=None):
        """DELETE the token with the creator, then every stored copy (and the derived S3 entries)."""
        if e.get("derivedFrom"):
            return _flow.result("error", site=SITE, entry=e, error=f"this is derived from Cloudflare token "
                                f"{e['derivedFrom']}; revoke that one: keystand-py revoke {e['derivedFrom']} --yes")
        if e.get("label") in CREATOR_LABELS:
            return _flow.result("error", site=SITE, entry=e, error="that is Keystand's token creator; delete it in "
                                "the Cloudflare dashboard (My Profile > API Tokens), then `keystand-py cloudflare setup`")
        if e.get("status") not in ("active", "retiring", "orphan"):   # retiring/orphan: keystand-py rotate
            return _flow.result("error", site=SITE, entry=e, error=f"key is {e.get('status')}, not active")
        tid = (e.get("cloudflare") or {}).get("tokenId")
        if not tid:
            return _flow.result("error", site=SITE, entry=e, error="no Cloudflare token id recorded")
        try:
            gone = self.creator_for(e).call("DELETE", f"/user/tokens/{tid}", ok404=True) is None
        except CFError as x:
            return self._as_result(x)
        deleted, pending = self.fl.cleanup(e["id"], proj)
        for d in [x for x in self.fl.ledger.load() if x.get("derivedFrom") == e["id"] and x.get("status") == "active"]:
            dd, pp = self.fl.cleanup(d["id"], proj)
            deleted += dd
            pending += pp
        notes = ["Cloudflare had already removed it"] if gone else []
        h = _flow.human(f"{pending[0]['store']}: {pending[0].get('fix') or pending[0]['message']}", "keystand-py sync") \
            if pending else None
        return _flow.result("partial" if pending else "ok", action="revoked", site=SITE, entry=e,
                            delivered=deleted, pending=pending, human=h, notes=notes)

    # -- bootstrap (paste) --
    def import_creator(self, token: Secret, account=None, replace=None):
        """Verify a pasted creator token, store it (recovery store + ledger), record the accounts it sees. It
        replaces `replace`, else the creator of the same login (or that sees the same accounts)."""
        c = self.client(token)
        try:
            v = c.call("GET", "/user/tokens/verify")
        except CFError as x:
            raise CFError(f"Cloudflare didn't accept that token ({x})")
        if not isinstance(v, dict) or v.get("status") != "active":
            raise CFError("that token isn't active")
        try:
            self.groups(refresh=True, cf=c)
        except CFError as x:
            raise CFError("that token works but can't list permission groups, so it can't create tokens: use the "
                          f"\"Create additional tokens\" template ({x})")
        listed = list_accounts(c)
        want = account.strip().lower() if account else None
        if want and HEX32.match(want) and not any(a["id"] == want for a in listed):
            listed.append({"id": want, "name": ""})
        old = replace or self.replaces(want, listed)
        res = self.fl.import_key(SITE, token, var=CREATOR_VAR,
                                 label=None if self.live_creators() else CREATOR_LABEL,   # set below
                                 perms=CREATOR_PERMS, scope={}, keychain_only=True)
        if res.get("key_id"):
            cfd = {"tokenId": v.get("id") if HEX32.match(str(v.get("id") or "")) else None,
                   "expiresOn": v.get("expires_on")}
            if listed:
                cfd["accounts"] = listed
            fields = {"label": CREATOR_LABEL, "cloudflare": cfd}
            if v.get("expires_on"):
                fields["validUntil"] = str(v["expires_on"])[:10]
            # the creator's own name: the login given, else its one Cloudflare account (labels are unique per account)
            who = want if want and valid("account", want) else listed[0]["id"] if len(listed) == 1 else None
            if who:
                fields["account"] = who
            if old and old["id"] != res["key_id"]:   # the new creator replaces the old one (same login)
                self.retire(old)
            self.fl.ledger.update(res["key_id"], lambda x: x.update(fields))
            if want:
                self.remember_account(want)
            elif listed:
                cc = self._cache()
                cc["accounts"] = listed
                self._save_cache(cc)
        return res

    def replaces(self, want, listed, exclude=None):
        """The live creator a new one for `want` (or for these accounts) replaces: the one with that login or account,
        else the one that sees any of the same accounts, else (one creator, no accounts recorded) that one."""
        self.learn_accounts()
        live = [e for e in self.live_creators() if e.get("id") != exclude]
        if want:
            hit = _newest([e for e in live if want in creator_names(e)])
            if hit:
                return hit
        ids = {a["id"] for a in listed}
        same = _newest([e for e in live if any(isinstance(a, dict) and a.get("id") in ids
                                               for a in ((e.get("cloudflare") or {}).get("accounts") or []))])
        if same:
            return same
        if len(live) == 1 and not isinstance((live[0].get("cloudflare") or {}).get("accounts"), list):
            return live[0]   # from before accounts were recorded
        return None

    def retire(self, old):
        self.fl.ledger.update(old["id"], lambda x: x.update({"label": CREATOR_LABEL + "-old", "status": "replaced"}))

    # -- the vocabulary an agent picks from --
    def known(self):
        """{aliases: [...], groups: [...], source}: live (or cached) groups when the creator exists."""
        groups, source, problem = [], "none", None
        try:
            groups, source = self.groups(), "cloudflare"
        except CFError as x:
            groups, problem = self._cache().get("groups") or [], str(x)
            source = "cache" if groups else "none"
        names = {g["name"].lower() for g in groups}
        aliases = [{"perm": a, "cloudflare": n, "available": (n.lower() in names) if groups else None,
                    "note": "with bucket=, maps to " + BUCKET_SWAP[a] if a in BUCKET_SWAP else None}
                   for a, n in sorted(ALIASES.items())]
        gl = [{"name": g["name"], "perm": canonical(g["name"]), "kind": group_kind(g)} for g in groups
              if group_kind(g) in (ACCOUNT, ZONE, BUCKET)]
        return {"schema": "keystand.perms-known/1", "site": SITE, "source": source, "problem": problem,
                "aliases": aliases, "groups": gl, "scope": list(SCOPE_NAMES),
                "usage": "keystand-py get cloudflare --perm <perm or exact name>[,...] --scope account=<name|id>"
                         "[,zone=<domain>][,bucket=<name>][,ttl=90d][,ip=<cidr>] --label <name> [--format s3]"}


SETUP_STEPS = """\
Cloudflare: give Keystand a "token creator" token (once). Keystand uses it only to create, read back and
delete the tokens you ask for; it stays in your recovery store and is never printed.

  1. Open https://dash.cloudflare.com/profile/api-tokens and click "Create Token".
  2. Use the "Create Additional Tokens" template (permission: User > API Tokens > Edit).
  3. Recommended additions so names work (account=<name>, zone=<domain>): Account > Account Settings > Read
     (all accounts) and Zone > Zone > Read (all zones). Optional: Client IP filtering, a TTL.
  4. Continue to summary > Create Token, copy the token, and paste it below (input is hidden).
"""


def routes_to_api(site, recipe=None, label=None) -> bool:
    """Should this `get` go through the Cloudflare API module instead of the browser recipe?
    Everything for cloudflare except the token creator itself (the browser recipe mints that)."""
    return (site == SITE or (recipe or {}).get("apiMint") == API_MINT) and label not in CREATOR_LABELS


# ---------- CLI glue (the `keystand-py` script calls these; kept here so its edits stay small) ----------
def scope_list(scope):
    """--scope values as given (list of 'k=v'), or a .keystand.json scope dict -> list of 'k=v'."""
    if isinstance(scope, dict):
        return [f"{k}={v}" for k, v in scope.items()]
    return list(scope or [])


def run_get(fl, *, perms, scope, env=".env", var=None, new=False, to=None, cwd=None, label=None, key_id=None,
            fmt=None, reuse_only=False, transport=None, account=None, hints=None) -> dict:
    """`keystand-py get cloudflare ...` -> keystand.result/1. perms/scope are the raw CLI values (or lists from
    .keystand.json); exact Cloudflare names with spaces are fine here."""
    from . import config as _config
    try:
        return Cloudflare(fl, transport=transport, account=account, hints=hints).get(
            split_perms(perms), scope_list(scope), var=var, env_file=Path(env).resolve() if env else None, to=to,
            new=new, label=label, pick_id=key_id, start=cwd or os.getcwd(), fmt=fmt, reuse_only=reuse_only)
    except _flow.MintFailed as x:
        return _flow.result("error", site=SITE, error=str((x.body or {}).get("error") or x))
    except CFError as x:
        return Cloudflare(fl)._as_result(x)
    except (InvalidIdent, StoreError, _config.ConfigError) as x:
        return _flow.result("error", site=SITE, error=str(x))


def read_pasted_token(prompt="Cloudflare token-creator token (hidden): "):
    import getpass
    import sys
    if sys.stdin.isatty():
        return Secret(getpass.getpass(prompt).strip())
    return Secret(sys.stdin.readline().strip())


def cli_setup(cf: Cloudflare, *, browser=None, paste=False, account=None, read_token=read_pasted_token,
              say=None) -> dict:
    """`keystand-py cloudflare setup`: one token creator per Cloudflare login (--account picks it). Reuse a working
    one; else the browser recipe (browser() -> result of `get cloudflare --label keystand-token-creator`, delivered
    only to the recovery store); else (or with --paste) print the steps and read the token from a hidden prompt /
    stdin. Returns keystand.result/1."""
    import sys
    say = say or (lambda m: print(f"keystand: {m}", file=sys.stderr))
    want = account.strip().lower() if account else None
    try:
        e = cf.creator_entry(want, [])
        if not e and want:
            cf.learn_accounts()
            e = cf.creator_entry(want, [])
    except CFError as x:
        return cf._as_result(x)
    if e and not paste:
        tok = cf.fl.read_key(e["id"])
        if tok is not None and cf.verify_value(tok):
            cf.current = e
            try:
                cf.groups(refresh=True, cf=cf.client(tok))
                cf.accounts(cf.client(tok), refresh=True)
            except CFError:
                pass
            if want:
                cf.remember_account(want)
                cf.note_wanted(e["id"], want)
            return _flow.result("ok", action="ready", site=SITE, entry=cf.fl.ledger.get(e["id"]) or e,
                                notes=["the Cloudflare token creator is already set up and working"])
        say("the recorded token creator doesn't work any more; making a new one")
    if browser and not paste:
        res = browser() or {}
        if res.get("status") in ("ok", "partial") and res.get("key_id"):
            kid = res["key_id"]

            def label_it(x, listed=None):
                x.update({"label": CREATOR_LABEL})
                _perms.set_on(x, CREATOR_PERMS, {}, source="recipe", at=now())
                if listed:
                    x["cloudflare"] = {**(x.get("cloudflare") or {}), "accounts": listed}
            try:
                tok = cf.fl.read_key(kid)
                if tok is None or not cf.verify_value(tok):
                    raise CFError("the token the browser made doesn't verify")
                listed = list_accounts(cf.client(tok))
                made = cf.fl.ledger.get(kid) or {}
                old = e or cf.replaces(str(made["account"]).lower() if made.get("account") else want, listed, kid)
                cf.fl.ledger.update(kid, lambda x: label_it(x, listed))
                if old and old["id"] != kid:
                    cf.retire(old)
                cf.groups(refresh=True, cf=cf.client(tok))
                if want:
                    cf.remember_account(want)
                    cf.note_wanted(kid, want)
                elif listed:
                    cc = cf._cache()
                    cc["accounts"] = listed
                    cf._save_cache(cc)
            except CFError as x:
                cf.fl.ledger.update(kid, label_it)
                say(f"browser setup made a token, but: {x}")
            else:
                res["notes"] = list(res.get("notes") or []) + ["Cloudflare token creator ready (made in the browser)"]
                return res
        else:
            why = res.get("error") or ((res.get("human") or {}).get("action")) or "no token"
            say(f"couldn't make the token creator in the browser ({why}); paste one instead")
    say(SETUP_STEPS.rstrip())
    tok = read_token()
    if not tok:
        return _flow.result("error", site=SITE, error="no token given")
    try:
        res = cf.import_creator(tok, account=account, replace=e)
    except CFError as x:
        return _flow.result("error", site=SITE, error=str(x))
    res["notes"] = list(res.get("notes") or []) + ["Cloudflare token creator ready: keystand-py perms --known cloudflare "
                                                   "lists what you can ask for"]
    return res


def known_text(k) -> str:
    lines = [f"Cloudflare permissions ({'live from Cloudflare' if k['source'] == 'cloudflare' else 'cached' if k['source'] == 'cache' else 'no token creator yet: aliases only'})"]
    if k.get("problem") and k["source"] != "cloudflare":
        lines.append(f"  ({k['problem']})")
    lines.append("aliases (`:write` = `:edit`):")
    for a in k["aliases"]:
        mark = "" if a["available"] in (True, None) else "  [not in your account's list]"
        lines.append(f"  {a['perm']:<22} {a['cloudflare']}" + (f"  ({a['note']})" if a.get("note") else "") + mark)
    if k["groups"]:
        lines.append("every permission group (pass the exact name, or the cf:... form):")
        for g in k["groups"]:
            lines.append(f"  {g['kind']:<8} {g['name']:<48} {g['perm']}")
    lines.append("scope: " + ", ".join(k["scope"]))
    lines.append("usage: " + k["usage"])
    return "\n".join(lines)
