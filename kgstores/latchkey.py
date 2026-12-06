"""Latchkey (github.com/imbue-ai/latchkey) via `latchkey auth set` (write-only, opt-in, experimental).

From Latchkey's README/SKILL.md as read for docs/research/latchkey.md (2026-12-04), not re-checked
against upstream docs here, hence experimental: `latchkey auth set <service> -H "Authorization: Bearer
<key>"` stores a header that `latchkey curl ...` later injects. It takes the credential only on the
command line, where other local users' `ps` and shell audit tools can see it. Keystand therefore refuses
this store unless the global config sets `"allow_argv_secrets": true` and lists `latchkey` (experimental
stores must be listed). Until then `keystand-py stores` shows it as detected only, with that next step.

Checked live against latchkey 3.30.1 (2026-12-04, docs/research/stores-live-results.md):
- `auth set` only accepts a built-in service (`latchkey services list`) or one added with
  `latchkey services register <name> --base-api-url https://...`; anything else exits 1 with
  "Unknown service". The service defaults to the site name, so set stores.latchkey.service when they
  differ (e.g. openai isn't built in).
- Latchkey's store is encrypted with a key kept in the system keychain unless LATCHKEY_ENCRYPTION_KEY
  is set; LATCHKEY_DIRECTORY moves the store. Both are forwarded when set (headless machines need them).
- `auth clear <service>` exists (idempotent), but a Latchkey credential carries no Keystand marker or id,
  so Keystand can't prove it's the key it wrote: on revoke the pointer is dropped and the user is given
  that command. Prefer an upstream change that reads the header from stdin.
"""
from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate

ALLOW_FIX = 'set "allow_argv_secrets": true and list "latchkey" in ~/.keystand/config.json (the key goes on its command line)'


class LatchkeyStore(Store):
    name = "latchkey"
    title = "Latchkey"
    caps = Caps(write_only=True, delete=True, argv_secret=True)
    binary = "latchkey"
    auth_env = ("LATCHKEY_DIRECTORY", "LATCHKEY_ENCRYPTION_KEY")
    verified_docs = False
    experimental = True
    docs = "https://github.com/imbue-ai/latchkey"
    options = {"service": ("name", {"global", "project", "inline"})}
    install_hint = "npm install -g latchkey"
    consumes = "Latchkey keeps credentials in its own store and injects them: `latchkey curl ...`"

    def allowed(self) -> bool:
        return self.opts.get("_allow_argv") is True   # set by the flow only from the global config

    def status(self):
        if not self.which():
            return self.not_installed()
        if not self.allowed():
            return StoreStatus(True, False, "installed; detect only (Latchkey takes keys on the command line)", ALLOW_FIX)
        try:
            self.cli(["--version"], timeout=10)
        except StoreError as e:
            return StoreStatus(True, False, f"installed; {e.kind}", None)
        return StoreStatus(True, True, "installed; allowed to take keys on its command line (allow_argv_secrets)")

    def error_kind(self, r):
        if b"Unknown service" in r.err + r.out:
            return "unsupported"
        return super().error_kind(r)

    def fix_for(self, kind):
        if kind == "unsupported":
            return ("set stores.latchkey.service to a built-in Latchkey service (`latchkey services list`) or run "
                    "`latchkey services register <name> --base-api-url https://...`")
        return super().fix_for(kind)

    def store(self, ctx, secret):
        if not self.allowed():
            raise StoreError("latchkey: refused: it only takes a key on the command line", kind="refused", fix=ALLOW_FIX)
        svc = validate("name", self.opt("service") or ctx.site)
        header = Secret(b"Authorization: Bearer " + secret.reveal().strip())
        self.cli(["auth", "set", svc, "-H", header.reveal_str()], secrets=(secret, header), argv_secret_ok=True)
        return pointer(self.name, f"latchkey:{svc}", {"service": svc})

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        svc = (ptr.get("scope") or {}).get("service")
        how = f"`latchkey auth clear {validate('name', svc)}`" if svc else "`latchkey auth clear <service>`"
        return f"left in Latchkey (it can't be checked as Keystand's; the key is already revoked on the site): {how}"

    def describe(self, ptr):
        return f"Latchkey service {(ptr.get('scope') or {}).get('service')}"


STORES = [LatchkeyStore]
