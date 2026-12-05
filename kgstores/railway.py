"""Railway service variables via the `railway` CLI (experimental: flags from source, not run live).

From railwayapp/cli src/commands/variable.rs (2026-12-05): `railway variable set NAME --stdin
--skip-deploys` reads the value from stdin and doesn't trigger a deploy; `railway variable list --json`
prints {NAME: value} (sealed variables show null); `railway variable delete NAME`; `--service` and
`--environment` pick the target (otherwise the folder's linked service). Auth: `railway login`, or
RAILWAY_TOKEN (project token) / RAILWAY_API_TOKEN. A new value takes effect on the next deploy
(`railway redeploy`).
"""
from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate


class RailwayStore(Store):
    name = "railway"
    title = "Railway variable"
    caps = Caps(read=True, find=False, delete=True, scoped_to_project=True)
    binary = "railway"
    auth_env = ("RAILWAY_TOKEN", "RAILWAY_API_TOKEN")
    verified_docs = False
    experimental = True
    docs = "https://docs.railway.com/reference/cli-api"
    options = {"service": ("name", {"global", "project", "inline"}),
               "environment": ("envname", {"global", "project", "inline"})}
    install_hint = "brew install railway"
    login_hint = "run `railway login` (or set RAILWAY_TOKEN and list it in stores.railway.forward_env)"
    timeout = 60.0

    def target(self, service=None, environment=None):
        s = service or self.opt("service")
        if not s:
            raise StoreError("railway: set the service (--to railway:service=NAME)", kind="invalid")
        e = environment or self.opt("environment")
        return ["--service", validate("name", s)] + (["--environment", validate("envname", e)] if e else [])

    def _t(self, ptr):
        sc = (ptr or {}).get("scope") or {}
        return self.target(sc.get("service"), sc.get("environment"))

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["whoami"], timeout=20)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        return StoreStatus(True, True, "logged in")

    def store(self, ctx, secret):
        t = self.target()
        self.cli(["variable", "set", ctx.var, "--stdin", "--skip-deploys"] + t, stdin=secret, secrets=(secret,))
        sc = {"service": t[1], **({"environment": t[3]} if len(t) > 2 else {})}
        return pointer(self.name, f"railway:{t[1]}:{ctx.var}", sc)

    def _values(self, t):
        d = self.cli(["variable", "list", "--json"] + t).json() or {}
        return d if isinstance(d, dict) else {}

    def read(self, ptr, ctx=None):
        self.check_pointer(ptr)
        var = validate("var", ptr["loc"].rsplit(":", 1)[-1])
        v = self._values(self._t(ptr)).get(var)
        if not isinstance(v, str):
            raise StoreError("railway: variable not found (or sealed)", kind="not_found")
        return Secret(v)

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        t, var = self._t(ptr), validate("var", ptr["loc"].rsplit(":", 1)[-1])
        v = self._values(t).get(var)
        if v is None:
            return "absent"
        if ctx is not None and isinstance(v, str) and Secret(v).sha256() != ctx.sha256:
            return "absent"   # another value now
        self.cli(["variable", "delete", var] + t)
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"Railway service {sc.get('service')}" + (f" ({sc['environment']})" if sc.get("environment") else "") \
            + f": {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    detect_rules = ({"file": ("railway.json", "railway.toml"), "why": "railway.json/toml", "opts": {}},)
    list_by = "value"
    after = "redeploy"
    after_note = "set with --skip-deploys: the service gets the value on its next deploy"

    def list_held(self):
        return [{"name": k} for k, v in self._values(self.target()).items() if isinstance(k, str)]

    def held_secret(self, row):
        v = self._values(self.target()).get(row["name"])
        if not isinstance(v, str):
            raise StoreError("railway: sealed or missing", kind="not_found")
        return Secret(v)

    def after_command(self, ptr=None):
        sc = (ptr or {}).get("scope") or {}
        s = sc.get("service") or self.opt("service")
        return "railway redeploy" + (f" --service {validate('name', s)}" if s else "")


STORES = [RailwayStore]
