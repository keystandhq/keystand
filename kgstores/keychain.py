"""macOS Keychain via `security` (the default recovery store on macOS).

Writes go through `security -i` with the command on stdin, so nothing secret is in argv.
The value is passed as hex (`-X`), so any key works (the old SAFE_RE refusal is gone) and the
command line `security -i` parses can't be broken out of: every other interpolated piece is
checked against a strict allowlist first (fuzz-tested).
Items: service "keystand", account "<site>:<id>", label "keystand <site>:<id>", comment "keystand:<id>".
Keys made before the renames live under service "keyrack" (2026-12-05..06) or "keygal" (OLD_SERVICES). They
are not moved: reads, `exists` and deletes look under the configured service, then "keystand", then "keyrack",
then "keygal"; writes only go to the first. The account names a single key, so finding it under either service is the same key.
"""
import binascii
import re

from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate

STRICT = re.compile(r"^[A-Za-z0-9_.:-]{1,140}$")
NOT_FOUND = 44   # errSecItemNotFound exit status of `security`
SERVICE = "keystand"
OLD_SERVICES = ("keyrack", "keygal")   # before the renames (newest first): read and deleted, never written
OLD_SERVICE = OLD_SERVICES[-1]         # kept for callers from the KeyGal rename


def _q(s: str) -> str:
    """Quote one token for `security -i`. Only allowlisted characters ever get here."""
    if not STRICT.match(s.replace(" ", "_")) or '"' in s or "\\" in s or "\n" in s:
        raise StoreError("keychain: unexpected characters; refusing", kind="refused")
    return f'"{s}"'


def account_of(site, key_id) -> str:
    return f"{validate('site', site)}:{validate('key_id', key_id)}"


class KeychainStore(Store):
    name = "keychain"
    title = "macOS Keychain"
    caps = Caps(read=True, find=False, delete=True, recovery=True)
    binary = "security"
    verified_docs = True      # `security add-generic-password -h` / man security (local)
    docs = "man security"
    options = {"service": ("name", {"global"})}
    install_hint = "macOS only (the `security` tool)"
    login_hint = "unlock your login keychain (security unlock-keychain)"

    def service(self):
        return self.opt("service") or SERVICE

    def services(self):
        """Where to look for an existing item, in order (writes use only service())."""
        out = []
        for s in (self.service(), SERVICE, *OLD_SERVICES):
            if s not in out:
                out.append(s)
        return out

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["default-keychain"], timeout=5)
        except StoreError as e:
            return StoreStatus(True, False, str(e), self.login_hint)
        return StoreStatus(True, True, f'service "{self.service()}"')

    def store_cmd(self, account, secret: Secret) -> bytes:
        svc = self.service()
        hexv = binascii.hexlify(secret.reveal()).decode()
        kid = account.split(":")[1]
        cmd = (f"add-generic-password -U -s {_q(svc)} -a {_q(account)} -l {_q('keystand ' + account)} "
               f"-j {_q('keystand:' + kid)} -X {hexv}\n")
        return cmd.encode()

    def store(self, ctx, secret):
        acct = account_of(ctx.site, ctx.key_id)
        r = self.cli(["-i"], stdin=self.store_cmd(acct, secret), secrets=(secret,))
        if r.err.strip():
            raise StoreError(f"keychain: write failed ({r.safe_err((secret,))})", kind=self.error_kind(r))
        p = pointer(self.name, acct, {"service": self.service()})
        if self.matches(self._read(acct), ctx.sha256):
            p["verified"] = p["at"]
        return p

    def _read(self, acct):
        for svc in self.services():
            r = self.cli(["find-generic-password", "-s", svc, "-a", acct, "-w"], ok=(0, NOT_FOUND))
            if r.rc == NOT_FOUND:
                continue
            v = r.out.rstrip(b"\n")
            return Secret(v) if v else None
        return None

    def _acct(self, ptr):
        self.check_pointer(ptr)
        site, _, kid = ptr["loc"].partition(":")
        return account_of(site, kid)

    def read(self, ptr, ctx=None):
        s = self._read(self._acct(ptr))
        if s is None:
            raise StoreError("keychain: item not found", kind="not_found")
        return s

    def exists(self, site, key_id) -> bool:
        acct = account_of(site, key_id)
        return any(self.cli(["find-generic-password", "-s", svc, "-a", acct], ok=(0, NOT_FOUND)).rc == 0
                   for svc in self.services())

    def delete(self, ptr, ctx):
        acct = self._acct(ptr)
        if acct.split(":")[1] != ctx.key_id:   # the account name is the Keystand marker + id
            raise StoreError("keychain: pointer doesn't belong to this key", kind="refused")
        gone = [self.cli(["delete-generic-password", "-s", svc, "-a", acct], ok=(0, NOT_FOUND)).rc != NOT_FOUND
                for svc in self.services()]
        return "deleted" if any(gone) else "absent"

    def error_kind(self, r):
        if r.rc == NOT_FOUND:
            return "not_found"
        e = r.err.decode(errors="replace").lower()
        if "interaction is not allowed" in e or "locked" in e or r.rc == 36:
            return "locked"
        return super().error_kind(r)

    def describe(self, ptr):
        return f"Keychain: {(ptr.get('scope') or {}).get('service', SERVICE)} / {ptr.get('loc')}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "none"
    after_note = "programs read the Keychain when they need the key"

STORES = [KeychainStore]
