"""Tools Keystand detects but doesn't write to (no store): shown by `keystand-py stores` with how they get keys.

authsome (https://authsome.ai/docs/reference/cli.md, 2026-12-04): no non-interactive store command;
  `authsome onboard` imports API keys from .env files / the process env, then `authsome run -- cmd`
  injects them through its proxy. So deliver with the env store, then run `authsome onboard`.
OneCLI (https://onecli.sh/docs/cli/onecli-cli.md, 2026-12-04): keys are added in its dashboard, or with
  `onecli vaults items add --vault V --name N --host H` (value on stdin). Not wired as a store yet
  (it needs a host binding per key); add the key there, agents use `onecli exec -- cmd`.
"""
from .base import Caps, Store, StoreError, StoreStatus


class _Detect(Store):
    caps = Caps(detect_only=True)
    probe = ()

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(list(self.probe), timeout=10)
        except StoreError as e:
            return StoreStatus(True, False, f"installed; {e.kind}", self.login_hint)
        return StoreStatus(True, True, "installed (detect only; Keystand doesn't write here)")

    def store(self, ctx, secret):
        raise StoreError(f"{self.name}: {self.consumes}", kind="unsupported")


class AuthsomeDetect(_Detect):
    name = "authsome"
    title = "authsome (detect only)"
    binary = "authsome"
    probe = ("--version",)
    verified_docs = True
    docs = "https://authsome.ai/docs/reference/cli.md"
    install_hint = "pip install authsome"
    consumes = "authsome reads keys from .env on `authsome onboard`: deliver with --to env, then run `authsome onboard`"


class OnecliDetect(_Detect):
    name = "onecli"
    title = "OneCLI (detect only)"
    binary = "onecli"
    probe = ("status",)
    verified_docs = True
    docs = "https://onecli.sh/docs/cli/onecli-cli.md"
    install_hint = "see https://github.com/onecli/onecli"
    login_hint = "run `onecli login`"
    consumes = "OneCLI holds keys in its own vault (dashboard or `onecli vaults items add`); agents use `onecli exec -- cmd`"


STORES = [AuthsomeDetect, OnecliDetect]
