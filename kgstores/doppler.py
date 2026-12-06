"""Doppler via the `doppler` CLI (DOPPLER_TOKEN or `doppler login`).

Verified against https://docs.doppler.com/docs/setting-secrets and the CLI source
(pkg/cmd/secrets.go, 2026-12-04):
  doppler secrets set NAME --silent --no-interactive -p P -c C   (value on stdin; --silent stops it
                                                                   printing the secrets table)
  doppler secrets get NAME --plain -p P -c C                      ("Could not find requested secret")
  doppler secrets delete NAME --yes --silent -p P -c C
  doppler me --json
Doppler has no tags: the secret is named after the env var (that's what `doppler run` injects), and
Keystand only deletes it when the stored value still hashes to the ledger's sha256.
"""
from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate


class DopplerStore(Store):
    name = "doppler"
    title = "Doppler"
    caps = Caps(read=True, find=False, delete=True)
    binary = "doppler"
    auth_env = ("DOPPLER_TOKEN", "DOPPLER_CONFIG_DIR")
    verified_docs = True
    docs = "https://docs.doppler.com/docs/setting-secrets"
    options = {"project": ("name", {"global", "project", "inline"}), "config": ("name", {"global", "project", "inline"})}
    install_hint = "brew install dopplerhq/cli/doppler"
    login_hint = "run `doppler login` (or set DOPPLER_TOKEN and list it in stores.doppler.forward_env)"

    def scope_args(self):
        p, c = self.opt("project"), self.opt("config")
        if not p or not c:
            raise StoreError("doppler: set stores.doppler.project and .config (or --to doppler:project=P,config=C)",
                            kind="invalid")
        return ["-p", p, "-c", c]

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["me", "--json"], timeout=10)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        if not (self.opt("project") and self.opt("config")):
            return StoreStatus(True, False, "logged in; no project/config set",
                              "set stores.doppler.project and stores.doppler.config in ~/.keystand/config.json")
        return StoreStatus(True, True, f"logged in; {self.opt('project')}/{self.opt('config')}")

    def error_kind(self, r):
        if b"could not find requested secret" in r.err.lower():
            return "not_found"
        return super().error_kind(r)

    def store(self, ctx, secret):
        a = self.scope_args()
        self.cli(["secrets", "set", ctx.var, "--silent", "--no-interactive"] + a, stdin=secret, secrets=(secret,))
        return pointer(self.name, f"doppler:{a[1]}/{a[3]}/{ctx.var}", {"project": a[1], "config": a[3]})

    def _parse(self, ptr):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        var = ptr["loc"].rsplit("/", 1)[-1]
        return ["-p", validate("name", sc.get("project")), "-c", validate("name", sc.get("config"))], validate("var", var)

    def read(self, ptr, ctx=None):
        a, var = self._parse(ptr)
        r = self.cli(["secrets", "get", var, "--plain"] + a)
        return Secret(r.out.rstrip(b"\n"))

    def delete(self, ptr, ctx):
        a, var = self._parse(ptr)
        try:
            cur = self.read(ptr)
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        if not self.matches(cur, ctx.sha256):
            return "absent"   # someone changed it since: not our key any more
        self.cli(["secrets", "delete", var, "--yes", "--silent"] + a)
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"Doppler: {sc.get('project')}/{sc.get('config')} {ptr['loc'].rsplit('/', 1)[-1]}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "`doppler run` picks it up on the next start"

STORES = [DopplerStore]
