"""Latchkey (github.com/imbue-ai/latchkey) via `latchkey auth set` (write-only, opt-in, experimental).

From Latchkey's README/SKILL.md as read for docs/research/latchkey.md (2026-12-04), not re-checked
against upstream docs here, hence experimental: `latchkey auth set <service> -H "Authorization: Bearer
<key>"` stores a header that `latchkey curl ...` later injects. It takes the credential only on the
command line, where other local users' `ps` and shell audit tools can see it. KeyGal therefore refuses
this sink unless the global config sets `"allow_argv_secrets": true` and lists `latchkey` (experimental
sinks must be listed). Until then `keygal sinks` shows it as detected only, with that next step.

No verified delete command: on revoke the pointer is dropped and the user is told the (now dead) key
is still in Latchkey. Prefer an upstream change that reads the header from stdin.
"""
from .base import Caps, Secret, Sink, SinkError, SinkStatus, pointer, validate

ALLOW_FIX = 'set "allow_argv_secrets": true and list "latchkey" in ~/.keygal/config.json (the key goes on its command line)'


class LatchkeySink(Sink):
    name = "latchkey"
    title = "Latchkey"
    caps = Caps(write_only=True, delete=True, argv_secret=True)
    binary = "latchkey"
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
            return SinkStatus(True, False, "installed; detect only (Latchkey takes keys on the command line)", ALLOW_FIX)
        try:
            self.cli(["--version"], timeout=10)
        except SinkError as e:
            return SinkStatus(True, False, f"installed; {e.kind}", None)
        return SinkStatus(True, True, "installed; allowed to take keys on its command line (allow_argv_secrets)")

    def store(self, ctx, secret):
        if not self.allowed():
            raise SinkError("latchkey: refused: it only takes a key on the command line", kind="refused", fix=ALLOW_FIX)
        svc = validate("name", self.opt("service") or ctx.site)
        header = Secret(b"Authorization: Bearer " + secret.reveal().strip())
        self.cli(["auth", "set", svc, "-H", header.reveal_str()], secrets=(secret, header), argv_secret_ok=True)
        return pointer(self.name, f"latchkey:{svc}", {"service": svc})

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        return "left in Latchkey (no verified delete; the key is already revoked on the site)"

    def describe(self, ptr):
        return f"Latchkey service {(ptr.get('scope') or {}).get('service')}"


SINKS = [LatchkeySink]
