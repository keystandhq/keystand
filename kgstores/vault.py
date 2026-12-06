"""HashiCorp Vault / OpenBao KV v2 over HTTP (stdlib urllib; no CLI, no argv at all).

Verified against https://developer.hashicorp.com/vault/api-docs/secret/kv/kv-v2 and
https://openbao.org/docs/api/secret/kv/kv-v2/ (2026-12-04):
  POST   /v1/<mount>/data/<path>      {"data": {...}}
  GET    /v1/<mount>/data/<path>      -> data.data
  GET    /v1/<mount>/metadata/<path>?list=true -> data.keys
  POST   /v1/<mount>/metadata/<path>  {"custom_metadata": {...}}
  DELETE /v1/<mount>/metadata/<path>  (all versions)
  GET    /v1/auth/token/lookup-self
Token: VAULT_TOKEN. Address: stores.vault.addr in the global config, else VAULT_ADDR. The address used
is recorded in the pointer; reads and deletes refuse a different address. https only (http allowed
for 127.0.0.1/localhost dev servers); redirects are never followed (the token would go along).
"""
import json
import urllib.error
import urllib.parse
import urllib.request

from .base import (Caps, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, STORED_NAME, STORED_NAMES, Secret, Store, StoreError,
                   StoreStatus, field_value, is_marker, pointer, valid, validate)
from .runner import redact
from . import facts as _facts


def check_addr(addr):
    from .config import ConfigError
    u = urllib.parse.urlsplit(addr or "")
    local = u.hostname in ("127.0.0.1", "localhost", "::1")
    if u.scheme not in ("https", "http") or (u.scheme == "http" and not local) or not u.hostname \
            or u.username or u.password or u.query or u.fragment:
        raise ConfigError("endpoint must be https://host[:port] (http only for 127.0.0.1/localhost)")
    return addr.rstrip("/")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def http_json(method, url, headers, body=None, timeout=15, secrets=()):
    """(status, json) ; raises StoreError(timeout/unavailable) on network errors. Never follows redirects."""
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={**headers, "Content-Type": "application/json"})
    try:
        with _OPENER.open(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        try:
            raw = e.read()
            return e.code, (json.loads(raw) if raw else None)
        except ValueError:
            return e.code, None
    except (urllib.error.URLError, OSError) as e:
        if "timed out" in str(e):
            raise StoreError("request timed out", kind="timeout")
        raise StoreError(redact(f"can't reach the server ({getattr(e, 'reason', e)})", secrets)[:200], kind="unavailable")


class VaultStore(Store):
    name = "vault"
    title = "HashiCorp Vault / OpenBao (KV v2)"
    caps = Caps(read=True, find=True, delete=True)
    auth_env = ("VAULT_TOKEN", "VAULT_ADDR", "VAULT_NAMESPACE", "BAO_TOKEN", "BAO_ADDR")
    verified_docs = True
    docs = "https://developer.hashicorp.com/vault/api-docs/secret/kv/kv-v2"
    options = {"addr": ("url", {"global"}), "mount": ("name", {"global", "project", "inline"}),
               "prefix": ("name", {"global"}), "namespace": ("item", {"global"})}
    install_hint = "set VAULT_ADDR (or stores.vault.addr) and VAULT_TOKEN"
    login_hint = "run `vault login` and export VAULT_TOKEN (list it in stores.vault.forward_env)"

    def __init__(self, opts=None, *, env=None, runner=None, home=None, http=None):
        super().__init__(opts, env=env, runner=runner, home=home)
        self.http = http or http_json

    def addr(self):
        a = self.opts.get("addr") or self.env.get("VAULT_ADDR") or self.env.get("BAO_ADDR")
        if not a:
            return None
        try:
            return check_addr(a)
        except ValueError as e:
            raise StoreError(f"vault: {e}", kind="invalid")

    def token(self):
        return self.env.get("VAULT_TOKEN") or self.env.get("BAO_TOKEN")

    def mount(self):
        return self.opt("mount") or "secret"

    def prefix(self):
        return self.opt("prefix") or STORED_NAME

    def _call(self, method, path, body=None, secrets=(), addr=None):
        a = addr or self.addr()
        if not a or not self.token():
            raise StoreError("vault: no address or token", kind="not_ready", fix=self.login_hint)
        h = {"X-Vault-Token": self.token()}
        ns = self.opts.get("namespace") or self.env.get("VAULT_NAMESPACE")
        if ns:
            h["X-Vault-Namespace"] = validate("item", ns)
        code, d = self.http(method, f"{a}/v1/{path}", h, body, secrets=tuple(secrets) + (Secret(self.token()),), timeout=self.timeout)
        if code == 404:
            raise StoreError("vault: not found", kind="not_found")
        if code in (401, 403):
            raise StoreError("vault: permission denied (token expired or policy)", kind="denied", fix=self.login_hint)
        if code == 503:
            raise StoreError("vault: sealed or unavailable", kind="not_ready")
        if code >= 300:
            raise StoreError(f"vault: HTTP {code}", kind="error")
        return d or {}

    def status(self):
        if not self.addr():
            return StoreStatus(False, False, "no Vault address", "set stores.vault.addr (or VAULT_ADDR)")
        if not self.token():
            return StoreStatus(True, False, "no token", self.login_hint)
        try:
            self._call("GET", "auth/token/lookup-self")
        except StoreError as e:
            return StoreStatus(True, False, str(e), e.fix or self.login_hint)
        return StoreStatus(True, True, f"token ok; {self.mount()}/{self.prefix()}/")

    def _path(self, site, kid, prefix=None):
        return f"{prefix or self.prefix()}/{validate('site', site)}/{validate('key_id', kid)}"

    def store(self, ctx, secret):
        p = self._path(ctx.site, ctx.key_id)
        meta = {"managed_by": MARKER, FIELD_ID: ctx.key_id, FIELD_SITE: ctx.site}
        body = json.dumps({"data": {"value": secret.reveal_str(), **meta}}).encode()
        self._call("POST", f"{self.mount()}/data/{p}", body, secrets=(secret,))
        if ctx.meta and len(ctx.meta) <= 512:   # custom_metadata values: up to 512 bytes
            meta[FIELD_PERMS] = ctx.meta
        meta.update(_facts.flat(ctx.facts, max_len=512, skip=_facts.OWN_FIELDS))
        self._call("POST", f"{self.mount()}/metadata/{p}", {"custom_metadata": meta})
        host = urllib.parse.urlsplit(self.addr()).netloc
        return pointer(self.name, f"{self.mount()}/{p}", {"addr": host, "mount": self.mount()})

    def _parse(self, ptr):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        if urllib.parse.urlsplit(self.addr() or "").netloc != sc.get("addr"):
            raise StoreError("vault: this key was stored on a different Vault address", kind="unreachable")
        mount, _, rest = ptr["loc"].partition("/")
        parts = rest.split("/")
        if len(parts) != 3 or not valid("site", parts[1]) or not valid("key_id", parts[2]):
            raise StoreError("vault: malformed pointer", kind="invalid")
        return validate("name", mount), rest

    def read(self, ptr, ctx=None):
        mount, rest = self._parse(ptr)
        d = self._call("GET", f"{mount}/data/{rest}")
        v = ((d.get("data") or {}).get("data") or {}).get("value")
        if not v:
            raise StoreError("vault: no value", kind="not_found")
        return Secret(v)

    def find(self, q):
        # with no prefix configured, also the default prefixes from before the renames (keyrack/, keygal/)
        prefixes = [self.opt("prefix")] if self.opt("prefix") else list(STORED_NAMES)
        host = urllib.parse.urlsplit(self.addr()).netloc
        out = []
        for prefix in prefixes:
            try:
                d = self._call("GET", f"{self.mount()}/metadata/{prefix}/{q.site}/?list=true")
            except StoreError as e:
                if e.kind == "not_found":
                    continue
                raise
            out += [pointer(self.name, f"{self.mount()}/{self._path(q.site, k, prefix)}", {"addr": host, "mount": self.mount()},
                            key_id=k) for k in (d.get("data") or {}).get("keys") or [] if valid("key_id", k)]
        return out

    def meta(self, ptr):
        mount, rest = self._parse(ptr)
        cm = (self._call("GET", f"{mount}/metadata/{rest}").get("data") or {}).get("custom_metadata") or {}
        return field_value(cm.get, "perms")

    def delete(self, ptr, ctx):
        mount, rest = self._parse(ptr)
        try:
            d = self._call("GET", f"{mount}/metadata/{rest}")
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        cm = (d.get("data") or {}).get("custom_metadata") or {}
        if not is_marker(cm.get("managed_by")) or field_value(cm.get, "id") != ctx.key_id:
            raise StoreError("vault: secret isn't Keystand's (metadata mismatch); left alone", kind="refused")
        self._call("DELETE", f"{mount}/metadata/{rest}")
        return "deleted"

    def describe(self, ptr):
        return f"Vault: {(ptr.get('scope') or {}).get('addr')} {ptr.get('loc')}"

    # ---- key facts: custom_metadata (values up to 512 bytes) ----
    facts_on_create = True
    marker_item = True

    def write_facts(self, ptr, ctx, facts):
        mount, rest = self._parse(ptr)
        cm = (self._call("GET", f"{mount}/metadata/{rest}").get("data") or {}).get("custom_metadata") or {}
        d = self._call("GET", f"{mount}/data/{rest}")
        v = Secret(((d.get("data") or {}).get("data") or {}).get("value") or "")
        if not is_marker(cm.get("managed_by")) or field_value(cm.get, "id") != ctx.key_id or not self.matches(v, ctx.sha256):
            raise StoreError("vault: secret isn't Keystand's (metadata/value mismatch); facts not written", kind="refused")
        keep = {k: x for k, x in cm.items() if not (_facts.is_fact_field(k) and k not in _facts.OWN_FIELDS)}
        # custom_metadata on this endpoint replaces the whole map, so the marker and id are sent again
        keep.update(_facts.flat(facts, max_len=512, skip=_facts.OWN_FIELDS))
        self._call("POST", f"{mount}/metadata/{rest}", {"custom_metadata": keep}, secrets=(v,))

    def read_facts(self, ptr):
        mount, rest = self._parse(ptr)
        cm = (self._call("GET", f"{mount}/metadata/{rest}").get("data") or {}).get("custom_metadata") or {}
        if not is_marker(cm.get("managed_by")):
            return None
        return {k: x for k, x in cm.items() if _facts.is_fact_field(k) and isinstance(x, str)}

    def find_all(self):
        prefixes = [self.opt("prefix")] if self.opt("prefix") else list(STORED_NAMES)
        host = urllib.parse.urlsplit(self.addr()).netloc
        out = []
        for prefix in prefixes:
            try:
                sites = (self._call("GET", f"{self.mount()}/metadata/{prefix}/?list=true").get("data") or {}).get("keys") or []
            except StoreError as e:
                if e.kind == "not_found":
                    continue
                raise
            for site in [x.rstrip("/") for x in sites if isinstance(x, str)]:   # folders end in "/"
                if not valid("site", site):
                    continue
                d = self._call("GET", f"{self.mount()}/metadata/{prefix}/{site}/?list=true")
                out += [pointer(self.name, f"{self.mount()}/{self._path(site, k, prefix)}", {"addr": host, "mount": self.mount()},
                                key_id=k, site=site) for k in (d.get("data") or {}).get("keys") or [] if valid("key_id", k)]
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "apps reading Vault at start need a restart"

STORES = [VaultStore]
