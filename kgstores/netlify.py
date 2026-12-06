"""Netlify site environment variables via the `netlify` CLI (experimental; argv opt-in).

From cli.netlify.com/commands/env and netlify-cli src/commands/env/env.ts (2026-12-05): `env:set KEY VALUE`
takes the value ONLY on the command line (`env:import FILE` replaces from a file, but can't be scoped to
one key safely), so writing is refused unless the global config sets "allow_argv_secrets": true and lists
"netlify". `env:list --json` prints {KEY: value} for the linked site (values hidden for --secret vars),
which lets `keystand-py where` match by fingerprint without writing anything. `env:unset KEY`. The CLI uses the
folder's link (.netlify/state.json) or NETLIFY_SITE_ID; auth `netlify login` or NETLIFY_AUTH_TOKEN.
A new value needs a new deploy.
"""
from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate

ALLOW_FIX = ('set "allow_argv_secrets": true and list "netlify" in ~/.keystand/config.json (netlify env:set takes '
             'the key on its command line), or set it in the Netlify UI')


class NetlifyStore(Store):
    name = "netlify"
    title = "Netlify env var"
    caps = Caps(write_only=True, delete=True, argv_secret=True, scoped_to_project=True)
    binary = "netlify"
    auth_env = ("NETLIFY_AUTH_TOKEN", "NETLIFY_SITE_ID")
    verified_docs = False
    experimental = True
    docs = "https://cli.netlify.com/commands/env"
    options = {"context": ("envname", {"global", "project", "inline"})}
    install_hint = "npm i -g netlify-cli"
    login_hint = "run `netlify login` and `netlify link` in the project folder"
    consumes = "Netlify reads env vars at build/deploy time"
    timeout = 60.0

    def _cwd(self):
        return self.opts.get("_root")   # live only (the linked project folder); never stored

    def _ctx(self):
        c = self.opt("context")
        return ["--context", c] if c else []

    def allowed(self):
        return self.opts.get("_allow_argv") is True

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["status"], timeout=20, cwd=self._cwd())
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        if not self.allowed():
            return StoreStatus(True, False, "listing only (netlify env:set takes keys on the command line)", ALLOW_FIX)
        return StoreStatus(True, True, "logged in; allowed to take keys on its command line")

    def store(self, ctx, secret):
        if not self.allowed():
            raise StoreError("netlify: refused: env:set only takes a key on the command line", kind="refused",
                            fix=ALLOW_FIX)
        self.cli(["env:set", ctx.var, secret.reveal_str()] + self._ctx(), secrets=(secret,), argv_secret_ok=True,
                 cwd=self._cwd())
        return pointer(self.name, f"netlify:{ctx.var}", {})

    def _values(self):
        d = self.cli(["env:list", "--json"] + self._ctx(), cwd=self._cwd()).json() or {}
        return d if isinstance(d, dict) else {}

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        var = validate("var", ptr["loc"].rsplit(":", 1)[-1])
        v = self._values().get(var)
        if v is None:
            return "absent"
        if isinstance(v, str) and ctx is not None and Secret(v).sha256() != ctx.sha256:
            return "absent"
        self.cli(["env:unset", var] + self._ctx(), cwd=self._cwd())
        return "deleted"

    def describe(self, ptr):
        return f"Netlify (linked site): {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    detect_rules = ({"file": "netlify.toml", "why": "netlify.toml", "opts": {}},
                    {"dir": ".netlify", "why": ".netlify/", "opts": {}})
    list_by = "value"
    after = "redeploy"
    after_note = "builds and functions get the new value on the next deploy"

    def list_held(self):
        return [{"name": k} for k in self._values() if isinstance(k, str)]

    def held_secret(self, row):
        v = self._values().get(row["name"])
        if not isinstance(v, str):
            raise StoreError("netlify: secret value hidden or missing", kind="not_found")
        return Secret(v)

    def after_command(self, ptr=None):
        return "netlify deploy --prod --build  (in the project folder; or trigger a deploy in the Netlify UI)"


STORES = [NetlifyStore]
