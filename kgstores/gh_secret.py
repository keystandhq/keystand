"""GitHub Actions secrets via `gh secret` (write-only: GitHub never returns a value).

Verified against https://cli.github.com/manual/gh_secret_set, gh_secret_delete, gh_secret_list,
gh_auth_status (2026-12-04): `gh secret set NAME --repo R [--env E]` reads the value from stdin when
--body is omitted; `gh secret list --json name,updatedAt`; `gh auth status` exits 1 when logged out.

Deploy targets carry no metadata, so the "marker" is the ledger itself: Keystand deletes NAME only if
the secret's updatedAt is not later than Keystand's own write and no newer Keystand key took the name
(checked by the flow).
"""
import datetime

from .base import Caps, Store, StoreError, StoreStatus, pointer, validate


def _ts(s):
    try:
        return datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


class GhSecretStore(Store):
    name = "gh-secret"
    title = "GitHub Actions secret"
    caps = Caps(write_only=True, delete=True, scoped_to_project=True)
    binary = "gh"
    auth_env = ("GH_TOKEN", "GH_HOST", "GH_CONFIG_DIR")
    verified_docs = True
    docs = "https://cli.github.com/manual/gh_secret_set"
    options = {"repo": ("repo", {"global", "project", "inline"}), "env": ("envname", {"global", "project", "inline"}),
               "app": ("envname", {"global", "project", "inline"})}   # actions (default) | dependabot | codespaces
    APPS = ("actions", "dependabot", "codespaces")
    install_hint = "brew install gh"
    login_hint = "run `gh auth login`"

    def target(self):
        repo = self.opt("repo")
        if not repo:
            raise StoreError("gh-secret: set the repo (--to gh-secret:repo=owner/name or .keystand.json store_options)",
                            kind="invalid")
        return self._args(repo, self.opt("env"), self.opt("app"))

    def _args(self, repo, env=None, app=None):
        if app and app not in self.APPS:
            raise StoreError("gh-secret: app must be actions, dependabot or codespaces", kind="invalid")
        if env and app and app != "actions":
            raise StoreError("gh-secret: environment secrets are Actions secrets only", kind="invalid")
        return (["--repo", validate("repo", repo)] + (["--env", validate("envname", env)] if env else [])
                + (["--app", app] if app and app != "actions" else []))

    @staticmethod
    def _scope_of(t):
        sc = {"repo": t[1]}
        if "--env" in t:
            sc["env"] = t[t.index("--env") + 1]
        if "--app" in t:
            sc["app"] = t[t.index("--app") + 1]
        return sc

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["auth", "status"], timeout=10)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        return StoreStatus(True, True, "logged in" + (f"; repo {self.opt('repo')}" if self.opt("repo") else ""))

    def store(self, ctx, secret):
        if ctx.var.startswith("GITHUB_"):
            raise StoreError("gh-secret: names can't start with GITHUB_", kind="invalid")
        t = self.target()
        self.cli(["secret", "set", ctx.var] + t, stdin=secret, secrets=(secret,))
        sc = self._scope_of(t)
        where = "".join(f"{k}={sc[k]}:" for k in ("env", "app") if k in sc)
        return pointer(self.name, f"gh:{t[1]}:{where}{ctx.var}", sc)

    def _parse(self, ptr):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        t = self._args(sc.get("repo"), sc.get("env"), sc.get("app"))
        return t, validate("var", ptr["loc"].rsplit(":", 1)[-1])

    def delete(self, ptr, ctx):
        t, var = self._parse(ptr)
        rows = self.cli(["secret", "list", "--json", "name,updatedAt"] + t).json() or []
        row = next((r for r in rows if r.get("name") == var), None)
        if not row:
            return "absent"
        upd, ours = _ts(row.get("updatedAt")), _ts(ptr.get("at"))
        if upd and ours and upd > ours + datetime.timedelta(minutes=2):
            return "absent"   # changed after Keystand wrote it: someone else's value now
        self.cli(["secret", "delete", var] + t)
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"GitHub secret: {sc.get('repo')} {ptr['loc'].rsplit(':', 1)[-1]}" + (f" (env {sc['env']})" if sc.get("env") else "") \
            + (f" ({sc['app']})" if sc.get("app") else "")

    # ---- store ----
    # detection is custom (kgstores/stores.py detect_github: workflows, environments, dependabot.yml)
    list_by = "date"
    after = "none"
    after_note = "the next workflow run reads the new value"

    def list_held(self):
        rows = self.cli(["secret", "list", "--json", "name,updatedAt"] + self.target()).json() or []
        return [{"name": r["name"], "updated": r.get("updatedAt")} for r in rows
                if isinstance(r, dict) and isinstance(r.get("name"), str)]


STORES = [GhSecretStore]
