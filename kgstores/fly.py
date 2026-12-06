"""Fly.io secrets via `fly secrets` (write-only).

Verified against https://docs.fly.io/flyctl/secrets-set, secrets-unset, secrets-list, auth-whoami
(2026-12-04): `fly secrets set NAME=- -a APP --stage` reads the value from piped stdin (64 KiB max);
`--stage` saves without restarting machines (run `fly secrets deploy` later); `fly secrets unset NAME
-a APP --stage`; `fly secrets list -a APP --json`; auth `fly auth login` or FLY_API_TOKEN.
"""
from .base import Caps, Store, StoreError, StoreStatus, pointer, validate
from .runner import resolve


class FlyStore(Store):
    name = "fly"
    title = "Fly.io secret"
    caps = Caps(write_only=True, delete=True, scoped_to_project=True)
    binary = "fly"
    auth_env = ("FLY_API_TOKEN", "FLY_ACCESS_TOKEN")
    verified_docs = True
    docs = "https://docs.fly.io/flyctl/secrets-set"
    options = {"app": ("name", {"global", "project", "inline"}), "stage": ("bool", {"global"})}
    install_hint = "brew install flyctl"
    login_hint = "run `fly auth login` (or set FLY_API_TOKEN and list it in stores.fly.forward_env)"
    timeout = 60.0

    def __init__(self, opts=None, **kw):
        super().__init__(opts, **kw)
        if not self.opts.get("_bin") and not resolve("fly") and resolve("flyctl"):
            self.binary = "flyctl"

    def target(self, app=None):
        a = app or self.opt("app")
        if not a:
            raise StoreError("fly: set the app (--to fly:app=NAME)", kind="invalid")
        stage = self.opt("stage")
        return ["-a", validate("name", a)] + (["--stage"] if stage is None or stage else [])

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["auth", "whoami"], timeout=15)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        return StoreStatus(True, True, "logged in")

    def store(self, ctx, secret):
        t = self.target()
        self.cli(["secrets", "set", f"{ctx.var}=-"] + t, stdin=secret, secrets=(secret,))
        return pointer(self.name, f"fly:{t[1]}:{ctx.var}", {"app": t[1]})

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        t = self.target((ptr.get("scope") or {}).get("app"))
        var = validate("var", ptr["loc"].rsplit(":", 1)[-1])
        rows = self.cli(["secrets", "list", "--json", "-a", t[1]]).json() or []
        if var not in [r.get("name") or r.get("Name") for r in rows if isinstance(r, dict)]:
            return "absent"
        self.cli(["secrets", "unset", var] + t)
        return "deleted"

    def describe(self, ptr):
        return f"Fly.io app {(ptr.get('scope') or {}).get('app')}: {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    # DIGEST in `fly secrets list` is computed server-side with a key (Fly staff, community.fly.io/t/1049;
    # flyctl passes fly-go AppSecret.Digest through): it can't be recomputed from a value, so matching is by
    # name + updated time and Keystand's own delivery record, never by digest.
    detect_rules = ({"file": "fly.toml", "why": "fly.toml",
                     "opts": {"app": ("fly.toml", "re", r"^\s*app\s*=\s*['\"]([^'\"]+)['\"]")}},)
    list_by = "date"
    after = "redeploy"
    after_note = "secrets are staged; machines get them on the next deploy"

    def list_held(self):
        app = self.target()[1]
        rows = self.cli(["secrets", "list", "--json", "-a", app]).json() or []
        out = []
        for r in rows if isinstance(rows, list) else []:
            if not isinstance(r, dict):
                continue
            name = r.get("name") or r.get("Name")
            if isinstance(name, str):
                out.append({"name": name, "updated": r.get("updated_at") or r.get("UpdatedAt") or r.get("created_at")
                            or r.get("CreatedAt"), "status": r.get("status")})
        return out

    def after_command(self, ptr=None):
        app = ((ptr or {}).get("scope") or {}).get("app") or self.opt("app")
        return f"fly secrets deploy -a {validate('name', app)}" if app else "fly secrets deploy -a <app>"

    def redeploy(self, ptr=None):
        app = ((ptr or {}).get("scope") or {}).get("app") or self.opt("app")
        self.cli(["secrets", "deploy", "-a", validate("name", app)], timeout=600)
        return "deployed"


STORES = [FlyStore]
