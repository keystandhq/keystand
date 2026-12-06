"""Infisical over its REST API v4 (the CLI can only take a value from argv or a file path).

Verified against https://infisical.com/docs/api-reference/endpoints/secrets/{create,read,list,update,delete}
(2026-12-04):
  POST   /api/v4/secrets/{name}  {projectId, environment, secretPath, secretValue, secretComment, secretMetadata}
  PATCH  /api/v4/secrets/{name}  (same body; update)
  GET    /api/v4/secrets/{name}?projectId&environment&secretPath&viewSecretValue=true -> secret.secretValue
  GET    /api/v4/secrets?projectId&environment&secretPath&viewSecretValue=false&metadataFilter=key=K,value=V
  DELETE /api/v4/secrets/{name}  (JSON body: projectId, environment, secretPath, type)
Auth: Authorization: Bearer $INFISICAL_TOKEN. The secret is named after the env var (what
`infisical run` injects); secretMetadata carries managed_by / keystand_id / keystand_site
(secrets from before the 2026-12-06 rename carry keygal / keygal_* and are still found and deleted).
"""
import json
import urllib.parse

from .base import (Caps, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, Secret, Store, StoreError, StoreStatus, field_names,
                   field_value, is_marker, pointer, valid, validate)
from .vault import check_addr, http_json
from . import facts as _facts


class InfisicalStore(Store):
    name = "infisical"
    title = "Infisical"
    caps = Caps(read=True, find=True, delete=True)
    auth_env = ("INFISICAL_TOKEN", "INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN")
    verified_docs = True
    docs = "https://infisical.com/docs/api-reference/endpoints/secrets/create"
    options = {"domain": ("url", {"global"}), "project_id": ("opaque", {"global", "project", "inline"}),
               "environment": ("name", {"global", "project", "inline"}), "path": ("item", {"global", "project"})}
    install_hint = "set stores.infisical.project_id/environment and INFISICAL_TOKEN (machine identity)"
    login_hint = "export INFISICAL_TOKEN (a machine-identity access token) and list it in stores.infisical.forward_env"

    def __init__(self, opts=None, *, env=None, runner=None, home=None, http=None):
        super().__init__(opts, env=env, runner=runner, home=home)
        self.http = http or http_json

    def base(self):
        try:
            return check_addr(self.opts.get("domain") or "https://us.infisical.com")
        except ValueError as e:
            raise StoreError(f"infisical: {e}", kind="invalid")

    def token(self):
        return self.env.get("INFISICAL_TOKEN") or self.env.get("INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN")

    def scope(self):
        pid, env = self.opt("project_id"), self.opt("environment")
        if not pid or not env:
            raise StoreError("infisical: set stores.infisical.project_id and .environment", kind="invalid")
        # pointers record secretPath ("/" at the root) and Flow feeds it back as the `path` option, so
        # normalise before validating (found live: "/" failed the item check and broke find/read/delete)
        raw = self.opts.get("path") or ""
        path = raw.strip("/") if isinstance(raw, str) else raw
        return {"projectId": pid, "environment": env, "secretPath": "/" + (validate("item", path) if path else "")}

    def _call(self, method, path, body=None, query=None, secrets=()):
        if not self.token():
            raise StoreError("infisical: no token", kind="not_ready", fix=self.login_hint)
        url = f"{self.base()}{path}" + (("?" + urllib.parse.urlencode(query)) if query else "")
        code, d = self.http(method, url, {"Authorization": f"Bearer {self.token()}"}, body,
                            secrets=tuple(secrets) + (Secret(self.token()),), timeout=self.timeout)
        if code == 404:
            raise StoreError("infisical: not found", kind="not_found")
        if code in (401, 403):
            raise StoreError("infisical: permission denied", kind="denied", fix=self.login_hint)
        if code >= 300:
            raise StoreError(f"infisical: HTTP {code}", kind="conflict" if code in (400, 409, 422) else "error")
        return d or {}

    def status(self):
        if not self.token():
            return StoreStatus(True, False, "no token", self.login_hint)
        try:
            self._call("GET", "/api/v4/secrets", query={**self.scope(), "viewSecretValue": "false"})
        except StoreError as e:
            if e.kind == "not_found":   # live: a secretPath whose folders don't exist yet is a 404
                sc = self.scope()
                return StoreStatus(True, False, f"infisical: no folder {sc['secretPath']} in {sc['environment']} (or no such project)",
                                  f"create the folder {sc['secretPath']} in Infisical, or change stores.infisical.path")
            return StoreStatus(True, False, str(e), e.fix or self.login_hint)
        return StoreStatus(True, True, f"token ok; {self.opt('environment')}")

    def store(self, ctx, secret):
        sc = self.scope()
        meta = [{"key": "managed_by", "value": MARKER}, {"key": FIELD_ID, "value": ctx.key_id},
                {"key": FIELD_SITE, "value": ctx.site}] + ([{"key": FIELD_PERMS, "value": ctx.meta}] if ctx.meta else []) \
            + [{"key": k, "value": v} for k, v in _facts.flat(ctx.facts, skip=_facts.OWN_FIELDS).items()]
        body = json.dumps({**sc, "secretValue": secret.reveal_str(), "secretComment": "Managed by Keystand",
                           "secretMetadata": meta, "type": "shared"}).encode()
        try:
            d = self._call("POST", f"/api/v4/secrets/{ctx.var}", body, secrets=(secret,))
        except StoreError as e:
            if e.kind != "conflict":
                raise
            d = self._call("PATCH", f"/api/v4/secrets/{ctx.var}", body, secrets=(secret,))
        if "approval" in d and "secret" not in d:
            raise StoreError("infisical: the change needs approval in Infisical first", kind="conflict")
        return pointer(self.name, f"infisical:{sc['projectId']}/{sc['environment']}/{ctx.var}",
                       {"project_id": sc["projectId"], "environment": sc["environment"], "path": sc["secretPath"]})

    def _parse(self, ptr):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        q = {"projectId": validate("opaque", sc.get("project_id")), "environment": validate("name", sc.get("environment")),
             "secretPath": sc.get("path") or "/"}
        if q["secretPath"] != "/":
            validate("item", q["secretPath"].strip("/"))
        return q, validate("var", ptr["loc"].rsplit("/", 1)[-1])

    def _get(self, ptr):
        q, var = self._parse(ptr)
        return (self._call("GET", f"/api/v4/secrets/{var}", query={**q, "viewSecretValue": "true"}).get("secret") or {})

    def read(self, ptr, ctx=None):
        v = self._get(ptr).get("secretValue")
        if not v:
            raise StoreError("infisical: no value", kind="not_found")
        return Secret(v)

    @staticmethod
    def _meta(s):
        return {m.get("key"): m.get("value") for m in s.get("secretMetadata") or [] if isinstance(m, dict)}

    def find(self, q):
        sc = self.scope()
        out, seen = [], set()
        for site_field in field_names("site"):   # keystand_site, then the spellings from before the renames
            d = self._call("GET", "/api/v4/secrets", query={**sc, "viewSecretValue": "false",
                                                             "metadataFilter": f"key={site_field},value={q.site}"})
            for s in d.get("secrets") or []:
                m = self._meta(s)
                if is_marker(m.get("managed_by")) and field_value(m.get, "site") == q.site and s.get("secretKey") \
                        and s["secretKey"] not in seen:
                    seen.add(s["secretKey"])
                    out.append(pointer(self.name, f"infisical:{sc['projectId']}/{sc['environment']}/{validate('var', s['secretKey'])}",
                                       {"project_id": sc["projectId"], "environment": sc["environment"],
                                        "path": sc["secretPath"]}, key_id=field_value(m.get, "id")))
        return out

    def meta(self, ptr):
        return field_value(self._meta(self._get(ptr)).get, "perms")

    def delete(self, ptr, ctx):
        q, var = self._parse(ptr)
        try:
            s = self._get(ptr)
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        m = self._meta(s)
        if not is_marker(m.get("managed_by")) or field_value(m.get, "id") != ctx.key_id:
            return "absent"   # the name now holds something else; not ours to delete
        self._call("DELETE", f"/api/v4/secrets/{var}", {**q, "type": "shared"})
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"Infisical: {sc.get('environment')} {ptr['loc'].rsplit('/', 1)[-1]}"

    # ---- key facts: secretMetadata (no minting-marker item: secrets are named after the env var) ----
    facts_on_create = True

    def write_facts(self, ptr, ctx, facts):
        q, var = self._parse(ptr)
        s = self._get(ptr)
        m = self._meta(s)
        v = Secret(s.get("secretValue") or "")
        if not is_marker(m.get("managed_by")) or field_value(m.get, "id") != ctx.key_id or not self.matches(v, ctx.sha256):
            raise StoreError("infisical: secret isn't Keystand's (metadata/value mismatch); facts not written", kind="refused")
        keep = [x for x in s.get("secretMetadata") or [] if isinstance(x, dict)
                and not (_facts.is_fact_field(x.get("key")) and x.get("key") not in _facts.OWN_FIELDS)]
        meta = [{"key": x.get("key"), "value": x.get("value")} for x in keep] \
            + [{"key": k, "value": x} for k, x in _facts.flat(facts, skip=_facts.OWN_FIELDS).items()]
        # PATCH without secretValue: only the metadata changes
        self._call("PATCH", f"/api/v4/secrets/{var}", json.dumps({**q, "secretMetadata": meta, "type": "shared"}).encode(),
                   secrets=(v,))

    def read_facts(self, ptr):
        m = self._meta(self._get(ptr))
        if not is_marker(m.get("managed_by")):
            return None
        return {k: x for k, x in m.items() if _facts.is_fact_field(k) and isinstance(x, str)}

    def find_all(self):
        sc = self.scope()
        out, seen = [], set()
        d = self._call("GET", "/api/v4/secrets", query={**sc, "viewSecretValue": "false",
                                                         "metadataFilter": f"key=managed_by,value={MARKER}"})
        for s in d.get("secrets") or []:
            m = self._meta(s)
            kid, site = field_value(m.get, "id"), field_value(m.get, "site")
            if is_marker(m.get("managed_by")) and s.get("secretKey") and s["secretKey"] not in seen \
                    and valid("key_id", kid or "") and valid("site", site or ""):
                seen.add(s["secretKey"])
                out.append(pointer(self.name, f"infisical:{sc['projectId']}/{sc['environment']}/{validate('var', s['secretKey'])}",
                                   {"project_id": sc["projectId"], "environment": sc["environment"], "path": sc["secretPath"]},
                                   key_id=kid, site=site))
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "`infisical run` picks it up on the next start"

STORES = [InfisicalStore]
