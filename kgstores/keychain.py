"""macOS Keychain via `security` (the default recovery store on macOS).

Writes go through `security -i` with the command on stdin, so nothing secret is in argv.
The value is passed as hex (`-X`), so any key works (the old SAFE_RE refusal is gone) and the
command line `security -i` parses can't be broken out of: every other interpolated piece is
checked against a strict allowlist first (fuzz-tested).
Items: service "keygal", account "<site>:<id>", label "keygal <site>:<id>", comment "keygal:<id>".
"""
import binascii
import re

from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate

STRICT = re.compile(r"^[A-Za-z0-9_.:-]{1,140}$")
NOT_FOUND = 44   # errSecItemNotFound exit status of `security`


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
        return self.opt("service") or "keygal"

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
        cmd = (f"add-generic-password -U -s {_q(svc)} -a {_q(account)} -l {_q('keygal ' + account)} "
               f"-j {_q('keygal:' + kid)} -X {hexv}\n")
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
        r = self.cli(["find-generic-password", "-s", self.service(), "-a", acct, "-w"], ok=(0, NOT_FOUND))
        if r.rc == NOT_FOUND:
            return None
        v = r.out.rstrip(b"\n")
        return Secret(v) if v else None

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
        r = self.cli(["find-generic-password", "-s", self.service(), "-a", account_of(site, key_id)],
                     ok=(0, NOT_FOUND))
        return r.rc == 0

    def delete(self, ptr, ctx):
        acct = self._acct(ptr)
        if acct.split(":")[1] != ctx.key_id:   # the account name is the KeyGal marker + id
            raise StoreError("keychain: pointer doesn't belong to this key", kind="refused")
        r = self.cli(["delete-generic-password", "-s", self.service(), "-a", acct], ok=(0, NOT_FOUND))
        return "absent" if r.rc == NOT_FOUND else "deleted"

    def error_kind(self, r):
        if r.rc == NOT_FOUND:
            return "not_found"
        e = r.err.decode(errors="replace").lower()
        if "interaction is not allowed" in e or "locked" in e or r.rc == 36:
            return "locked"
        return super().error_kind(r)

    def describe(self, ptr):
        return f"Keychain: {(ptr.get('scope') or {}).get('service', 'keygal')} / {ptr.get('loc')}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "none"
    after_note = "programs read the Keychain when they need the key"

STORES = [KeychainStore]
