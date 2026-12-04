"""GitHub Actions secrets via `gh secret` (write-only: GitHub never returns a value).

Verified against https://cli.github.com/manual/gh_secret_set, gh_secret_delete, gh_secret_list,
gh_auth_status (2026-12-04): `gh secret set NAME --repo R [--env E]` reads the value from stdin when
--body is omitted; `gh secret list --json name,updatedAt`; `gh auth status` exits 1 when logged out.

Deploy targets carry no metadata, so the "marker" is the ledger itself: KeyGal deletes NAME only if
the secret's updatedAt is not later than KeyGal's own write and no newer KeyGal key took the name
(checked by the flow).
"""
import datetime

from .base import Caps, Sink, SinkError, SinkStatus, pointer, validate


def _ts(s):
    try:
        return datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


class GhSecretSink(Sink):
    name = "gh-secret"
    title = "GitHub Actions secret"
    caps = Caps(write_only=True, delete=True, scoped_to_project=True)
    binary = "gh"
    auth_env = ("GH_TOKEN", "GH_HOST", "GH_CONFIG_DIR")
    verified_docs = True
    docs = "https://cli.github.com/manual/gh_secret_set"
    options = {"repo": ("repo", {"global", "project", "inline"}), "env": ("envname", {"global", "project", "inline"})}
    install_hint = "brew install gh"
    login_hint = "run `gh auth login`"

    def target(self):
        repo = self.opt("repo")
        if not repo:
            raise SinkError("gh-secret: set the repo (--to gh-secret:repo=owner/name or .keygal.json sink_options)",
                            kind="invalid")
        return ["--repo", repo] + (["--env", self.opt("env")] if self.opt("env") else [])

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["auth", "status"], timeout=10)
        except SinkError as e:
            return SinkStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        return SinkStatus(True, True, "logged in" + (f"; repo {self.opt('repo')}" if self.opt("repo") else ""))

    def store(self, ctx, secret):
        if ctx.var.startswith("GITHUB_"):
            raise SinkError("gh-secret: names can't start with GITHUB_", kind="invalid")
        t = self.target()
        self.cli(["secret", "set", ctx.var] + t, stdin=secret, secrets=(secret,))
        return pointer(self.name, f"gh:{t[1]}:{ctx.var}", {"repo": t[1], **({"env": t[3]} if len(t) > 2 else {})})

    def _parse(self, ptr):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        t = ["--repo", validate("repo", sc.get("repo"))] + (["--env", validate("envname", sc["env"])] if sc.get("env") else [])
        return t, validate("var", ptr["loc"].rsplit(":", 1)[-1])

    def delete(self, ptr, ctx):
        t, var = self._parse(ptr)
        rows = self.cli(["secret", "list", "--json", "name,updatedAt"] + t).json() or []
        row = next((r for r in rows if r.get("name") == var), None)
        if not row:
            return "absent"
        upd, ours = _ts(row.get("updatedAt")), _ts(ptr.get("at"))
        if upd and ours and upd > ours + datetime.timedelta(minutes=2):
            return "absent"   # changed after KeyGal wrote it: someone else's value now
        self.cli(["secret", "delete", var] + t)
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"GitHub secret: {sc.get('repo')} {ptr['loc'].rsplit(':', 1)[-1]}" + (f" (env {sc['env']})" if sc.get("env") else "")


SINKS = [GhSecretSink]
