"""Render service environment variables over Render's REST API (experimental: written from the API
reference, not run live). The `render` CLI has no command for a service's env vars.

https://api-docs.render.com (2026-12-05): GET /v1/services/{id}/env-vars -> [{envVar: {key, value}, cursor}];
PUT /v1/services/{id}/env-vars/{key} {"value": ...} (value in the HTTPS body, never a URL);
DELETE /v1/services/{id}/env-vars/{key}; POST /v1/services/{id}/deploys starts a deploy.
Token: RENDER_API_KEY (env, forwarded only if listed in stores.render.forward_env). Service id: option
`service_id` (render.yaml has names, not ids). A new value takes effect on the next deploy.
"""
import urllib.parse

from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate
from .vault import check_addr, http_json

API = "https://api.render.com"


class RenderStore(Store):
    name = "render"
    title = "Render env var"
    caps = Caps(read=True, find=False, delete=True, scoped_to_project=True)
    auth_env = ("RENDER_API_KEY",)
    verified_docs = False
    experimental = True
    docs = "https://api-docs.render.com/reference/update-env-var"
    options = {"service_id": ("name", {"global", "project", "inline"}), "api": ("url", {"global"})}
    install_hint = "create an API key in the Render dashboard and export RENDER_API_KEY"
    login_hint = "export RENDER_API_KEY (and list it in stores.render.forward_env)"

    def __init__(self, opts=None, *, env=None, runner=None, home=None, http=None):
        super().__init__(opts, env=env, runner=runner, home=home)
        self.http = http or http_json

    def _api(self):
        try:
            return check_addr(self.opts.get("api") or API)
        except ValueError as e:
            raise StoreError(f"render: {e}", kind="invalid")

    def _svc(self, sid=None):
        s = sid or self.opt("service_id")
        if not s:
            raise StoreError("render: set the service (--to render:service_id=srv-...)", kind="invalid")
        return validate("name", s)

    def _call(self, method, path, body=None, secrets=()):
        tok = self.env.get("RENDER_API_KEY")
        if not tok:
            raise StoreError("render: no RENDER_API_KEY", kind="not_ready", fix=self.login_hint)
        code, d = self.http(method, f"{self._api()}/v1/{path}", {"Authorization": f"Bearer {tok}",
                                                                 "Accept": "application/json"}, body,
                            secrets=tuple(secrets) + (Secret(tok),), timeout=self.timeout)
        if code == 404:
            raise StoreError("render: not found", kind="not_found")
        if code in (401, 403):
            raise StoreError("render: permission denied", kind="denied", fix=self.login_hint)
        if code >= 300:
            raise StoreError(f"render: HTTP {code}", kind="error")
        return d

    def status(self):
        if not self.env.get("RENDER_API_KEY"):
            return StoreStatus(False, False, "no RENDER_API_KEY", self.login_hint)
        try:
            self._call("GET", "owners?limit=1")
        except StoreError as e:
            return StoreStatus(True, False, str(e), e.fix or self.login_hint)
        return StoreStatus(True, True, "API key works")

    def _values(self, sid=None):
        d = self._call("GET", f"services/{self._svc(sid)}/env-vars?limit=100") or []
        out = {}
        for row in d if isinstance(d, list) else []:
            ev = (row or {}).get("envVar") or row
            if isinstance(ev, dict) and isinstance(ev.get("key"), str):
                out[ev["key"]] = ev.get("value")
        return out

    def store(self, ctx, secret):
        sid = self._svc()
        self._call("PUT", f"services/{sid}/env-vars/{urllib.parse.quote(ctx.var)}", {"value": secret.reveal_str()},
                   secrets=(secret,))
        return pointer(self.name, f"render:{sid}:{ctx.var}", {"service_id": sid})

    def _parse(self, ptr):
        self.check_pointer(ptr)
        return (ptr.get("scope") or {}).get("service_id"), validate("var", ptr["loc"].rsplit(":", 1)[-1])

    def read(self, ptr, ctx=None):
        sid, var = self._parse(ptr)
        v = self._values(sid).get(var)
        if not isinstance(v, str):
            raise StoreError("render: env var not found", kind="not_found")
        return Secret(v)

    def delete(self, ptr, ctx):
        sid, var = self._parse(ptr)
        v = self._values(sid).get(var)
        if v is None:
            return "absent"
        if ctx is not None and isinstance(v, str) and Secret(v).sha256() != ctx.sha256:
            return "absent"
        self._call("DELETE", f"services/{self._svc(sid)}/env-vars/{urllib.parse.quote(var)}")
        return "deleted"

    def describe(self, ptr):
        return f"Render service {(ptr.get('scope') or {}).get('service_id')}: {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    detect_rules = ({"file": "render.yaml", "why": "render.yaml", "opts": {}},)
    list_by = "value"
    after = "redeploy"
    after_note = "the service gets the value on its next deploy"

    def list_held(self):
        return [{"name": k} for k in self._values()]

    def held_secret(self, row):
        v = self._values().get(row["name"])
        if not isinstance(v, str):
            raise StoreError("render: not found", kind="not_found")
        return Secret(v)

    def after_command(self, ptr=None):
        sid = ((ptr or {}).get("scope") or {}).get("service_id") or self.opt("service_id")
        return (f"trigger a deploy of {sid or '<service>'} in the Render dashboard "
                f"(or POST /v1/services/{sid or '<id>'}/deploys)")


STORES = [RenderStore]
