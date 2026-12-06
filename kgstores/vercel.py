"""Vercel environment variables via `vercel env` (write-only: sensitive values can't be read back).

Verified against https://vercel.com/docs/cli/env and /docs/cli/global-options (2026-12-04), CLI >= 64.6:
  vercel env add NAME --environment E --sensitive --force --yes --project P   (value on stdin)
  vercel env remove NAME --environment E --yes --project P
  vercel whoami
Auth: `vercel login` or VERCEL_TOKEN (env, never --token).
"""
from .base import Caps, Store, StoreError, StoreStatus, pointer, validate


class VercelStore(Store):
    name = "vercel"
    title = "Vercel env"
    caps = Caps(write_only=True, delete=True, scoped_to_project=True)
    binary = "vercel"
    auth_env = ("VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID")
    verified_docs = True
    docs = "https://vercel.com/docs/cli/env"
    options = {"project": ("name", {"global", "project", "inline"}),
               "environment": ("envname", {"global", "project", "inline"}), "scope": ("name", {"global"})}
    install_hint = "npm i -g vercel (64.6 or newer)"
    login_hint = "run `vercel login` (or set VERCEL_TOKEN and list it in stores.vercel.forward_env)"
    timeout = 40.0

    def target(self, project=None, environment=None, scope=None):
        p = project or self.opt("project")
        if not p:
            raise StoreError("vercel: set the project (--to vercel:project=NAME or stores.vercel.project)", kind="invalid")
        a = ["--environment", validate("envname", environment or self.opt("environment") or "production"),
             "--project", validate("name", p), "--non-interactive"]
        s = scope or self.opt("scope")
        return a + (["--scope", validate("name", s)] if s else [])

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["whoami", "--non-interactive"], timeout=15)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        return StoreStatus(True, True, "logged in")

    def store(self, ctx, secret):
        t = self.target()
        self.cli(["env", "add", ctx.var] + t + ["--sensitive", "--force", "--yes"], stdin=secret, secrets=(secret,))
        return pointer(self.name, f"vercel:{t[3]}:{t[1]}:{ctx.var}", {"project": t[3], "environment": t[1],
                                                                       **({"scope": t[-1]} if "--scope" in t else {})})

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        var = validate("var", ptr["loc"].rsplit(":", 1)[-1])
        try:
            self.cli(["env", "remove", var] + self.target(sc.get("project"), sc.get("environment"), sc.get("scope"))
                     + ["--yes"])
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        return "deleted"

    # ---- store ----
    detect_rules = ({"dir": ".vercel", "why": ".vercel/",
                     "opts": {"project": (".vercel/project.json", "json", "projectName")}},
                    {"file": "vercel.json", "why": "vercel.json", "opts": {"project": ("vercel.json", "json", "name")}})
    list_by = None        # `vercel env ls` prints a table only: matching relies on Keystand's delivery record
    after = "redeploy"
    after_note = "running deployments keep the old value until the next deployment"

    def after_command(self, ptr=None):
        return "vercel deploy --prod  (in the project folder; or redeploy from the dashboard)"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"Vercel: {sc.get('project')} ({sc.get('environment')}) {ptr['loc'].rsplit(':', 1)[-1]}"


STORES = [VercelStore]
