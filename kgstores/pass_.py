"""`pass`, the standard unix password manager.

Verified against password-store.sh (https://git.zx2c4.com/password-store/plain/src/password-store.sh):
  pass insert -m -f -- NAME   (stdin to EOF)    pass show -- NAME    pass rm -f -- NAME
  not found: "Error: NAME is not in the password store." exit 1. `pass ls` output is a tree; we walk
  the store directory instead.
Entry keystand/<site>/<id>: line 1 the key, then managed_by / keystand_id / keystand_site lines. Entries from before
the 2026-12-06 rename (keygal/<site>/<id>, keygal lines) are still found, read and deleted.
"""
import os
from pathlib import Path

from . import facts as _facts
from .base import Caps, FIELD_ID, FIELD_SITE, MARKER, STORED_NAMES, Secret, Store, StoreError, StoreStatus, item_name, \
    parse_item_name, pointer, valid


class PassStore(Store):
    name = "pass"
    title = "pass"
    caps = Caps(read=True, find=True, delete=True)
    binary = "pass"
    auth_env = ("PASSWORD_STORE_DIR", "GNUPGHOME", "GPG_AGENT_INFO", "PASSWORD_STORE_GPG_OPTS")
    verified_docs = True
    docs = "https://git.zx2c4.com/password-store/plain/src/password-store.sh"
    install_hint = "install pass (brew install pass / apt install pass), then `pass init <gpg-id>`"
    login_hint = "unlock your GPG key (gpg-agent) so pass can decrypt without a prompt"

    def store_dir(self) -> Path:
        d = self.env.get("PASSWORD_STORE_DIR") or os.environ.get("PASSWORD_STORE_DIR")
        return Path(d) if d else Path.home() / ".password-store"

    def status(self):
        if not self.which():
            return self.not_installed()
        if not (self.store_dir() / ".gpg-id").exists():
            return StoreStatus(True, False, "password store not initialised", "run `pass init <gpg-id>`")
        return StoreStatus(True, True, "password store found (GPG may prompt if the agent is locked)")

    def error_kind(self, r):
        if b"is not in the password store" in r.err:
            return "not_found"
        return super().error_kind(r)

    @staticmethod
    def _fact_lines(facts) -> str:
        """Key facts as metadata lines (history: one `keystand_history:` line per event)."""
        out = ""
        for k, v in _facts.flat(facts, skip=(FIELD_ID, FIELD_SITE)).items():
            for line in (v.split("\n") if k == "keystand_history" else [v]):
                out += f"{k}: {line}\n"
        return out

    def store(self, ctx, secret):
        name = item_name(ctx.site, ctx.key_id)
        body = secret.reveal() + (f"\nmanaged_by: {MARKER}\n{FIELD_ID}: {ctx.key_id}\n{FIELD_SITE}: {ctx.site}\n"
                                  + self._fact_lines(ctx.facts)).encode()
        self.cli(["insert", "-m", "-f", "--", name], stdin=Secret(body), secrets=(secret,))
        return pointer(self.name, name)

    def _show(self, name):
        r = self.cli(["show", "--", name], timeout=30)
        return r.out.decode(errors="replace").split("\n")

    def _name(self, ptr):
        self.check_pointer(ptr)
        if not parse_item_name(ptr["loc"]):
            raise StoreError("pass: malformed pointer", kind="invalid")
        return ptr["loc"]

    def read(self, ptr, ctx=None):
        lines = self._show(self._name(ptr))
        if not lines or not lines[0]:
            raise StoreError("pass: entry is empty", kind="not_found")
        return Secret(lines[0])

    def find(self, q):
        out = []
        for prefix in STORED_NAMES:     # keystand/, then the folders from before the renames
            d = self.store_dir() / prefix / q.site
            if d.is_dir():
                for f in sorted(d.glob("*.gpg")):
                    if valid("key_id", f.stem):
                        out.append(pointer(self.name, f"{prefix}/{q.site}/{f.stem}", key_id=f.stem))
        return out

    def delete(self, ptr, ctx):
        name = self._name(ptr)
        try:
            lines = self._show(name)
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        if not any(f"managed_by: {m}" in lines and f"{m}_id: {ctx.key_id}" in lines for m in STORED_NAMES):
            raise StoreError("pass: entry isn't Keystand's (marker/id mismatch); left alone", kind="refused")
        self.cli(["rm", "-f", "--", name])
        return "deleted"

    def describe(self, ptr):
        return f"pass: {ptr.get('loc')}"

    # ---- key facts: metadata lines 2+ ----
    facts_on_create = True
    marker_item = True

    def write_facts(self, ptr, ctx, facts):
        name = self._name(ptr)
        lines = self._show(name)
        if not lines or not any(f"managed_by: {m}" in lines and f"{m}_id: {ctx.key_id}" in lines for m in STORED_NAMES) \
                or not self.matches(Secret(lines[0]), ctx.sha256):
            raise StoreError("pass: entry isn't Keystand's (marker/id/value mismatch); facts not written", kind="refused")
        value = Secret(lines[0])
        keep = [l for l in lines[1:] if l and not (_facts.is_fact_field(l.split(":", 1)[0])
                                                    and l.split(":", 1)[0] not in (FIELD_ID, FIELD_SITE))]
        body = value.reveal() + ("\n" + "\n".join(keep) + "\n" + self._fact_lines(facts)).encode()
        self.cli(["insert", "-m", "-f", "--", name], stdin=Secret(body), secrets=(value,))

    def read_facts(self, ptr):
        lines = self._show(self._name(ptr))
        if not any(f"managed_by: {m}" in lines for m in STORED_NAMES):
            return None
        out = {}
        for l in lines[1:]:
            k, sep, v = l.partition(": ")
            if sep and _facts.is_fact_field(k):
                if k == "keystand_history":
                    out.setdefault(k, []).append(v)
                else:
                    out[k] = v
        return out

    def find_all(self):
        out = []
        for prefix in STORED_NAMES:
            root = self.store_dir() / prefix
            if not root.is_dir():
                continue
            for d in sorted(x for x in root.iterdir() if x.is_dir() and valid("site", x.name)):
                for f in sorted(d.glob("*.gpg")):
                    if valid("key_id", f.stem):
                        out.append(pointer(self.name, f"{prefix}/{d.name}/{f.stem}", key_id=f.stem, site=d.name))
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "picked up on the next start"

STORES = [PassStore]
