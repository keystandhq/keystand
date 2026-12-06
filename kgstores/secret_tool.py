"""Linux Secret Service via `secret-tool` (libsecret): the default recovery store on Linux.

store reads the secret from stdin; attributes are the Keystand marker and id (service/managed_by "keystand",
keystand_id, keystand_site). Items from before the 2026-12-06 rename carry the "keygal" spelling (the Keyrack
rename kept it): lookups, `find` and deletes try every spelling (base.STORED_NAMES); writes use only the new one.
Docs: secret-tool(1) and tool/secret-tool.c (lookup: exit 1, no output when not found;
search prints attributes on stderr).
"""
import re

from .base import Caps, STORED_NAME, STORED_NAMES, Secret, Store, StoreError, StoreStatus, pointer, validate
from .keychain import account_of


class SecretToolStore(Store):
    name = "secret-tool"
    title = "Secret Service (secret-tool)"
    caps = Caps(read=True, find=True, delete=True, recovery=True)
    binary = "secret-tool"
    verified_docs = True
    docs = "https://manpages.debian.org/testing/libsecret-tools/secret-tool.1.en.html"
    auth_env = ("DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "DISPLAY")
    install_hint = "install libsecret-tools (apt install libsecret-tools)"
    login_hint = "unlock your keyring (log in to the desktop session)"

    def __init__(self, opts=None, *, env=None, runner=None, home=None):
        import os
        env = dict(env or {})
        for k in self.auth_env:       # the session bus address is how secret-tool finds the keyring
            if k in os.environ and k not in env:
                env[k] = os.environ[k]
        super().__init__(opts, env=env, runner=runner, home=home)

    def attrs(self, site, key_id, name=STORED_NAME):
        """The attributes of an item; `name` is the marker spelling (writes: always STORED_NAME)."""
        return ["service", name, "account", account_of(site, key_id), f"{name}_id", key_id,
                f"{name}_site", site, "managed_by", name]

    def status(self):
        if not self.which():
            return self.not_installed()
        r = self.run([self.binary, "lookup", "service", "keystand-probe", "account", "none"], env=self.child_env(),
                     timeout=5, binary=self.opts.get("_bin"))
        if r.timed_out:
            return StoreStatus(True, False, "secret-tool didn't answer (keyring locked?)", self.login_hint)
        if r.rc not in (0, 1) or r.err.strip():
            return StoreStatus(True, False, "no Secret Service reachable", self.login_hint)
        return StoreStatus(True, True, "Secret Service reachable")

    def store(self, ctx, secret):
        self.cli(["store", f"--label=keystand {account_of(ctx.site, ctx.key_id)}"] + self.attrs(ctx.site, ctx.key_id),
                 stdin=secret, secrets=(secret,))
        p = pointer(self.name, account_of(ctx.site, ctx.key_id))
        if self.matches(self._lookup(ctx.site, ctx.key_id), ctx.sha256):
            p["verified"] = p["at"]
        return p

    def _lookup1(self, site, kid, name):
        r = self.cli(["lookup"] + self.attrs(site, kid, name), ok=(0, 1))
        if r.rc == 1 or not r.out:
            return None
        return Secret(r.out.rstrip(b"\n"))

    def _lookup(self, site, kid):
        for name in STORED_NAMES:
            s = self._lookup1(site, kid, name)
            if s is not None:
                return s
        return None

    def _parse(self, ptr):
        self.check_pointer(ptr)
        site, _, kid = ptr["loc"].partition(":")
        return validate("site", site), validate("key_id", kid)

    def read(self, ptr, ctx=None):
        s = self._lookup(*self._parse(ptr))
        if s is None:
            raise StoreError("secret-tool: item not found", kind="not_found")
        return s

    def find(self, q):
        ids = []
        for name in STORED_NAMES:
            r = self.cli(["search", "--all", "service", name, f"{name}_site", q.site, "managed_by", name], ok=(0, 1))
            ids += re.findall(rf"attribute\.{name}_id = ([0-9a-f]{{12}})", r.err.decode(errors="replace"))
        return [pointer(self.name, account_of(q.site, k), key_id=k) for k in dict.fromkeys(ids)]

    def delete(self, ptr, ctx):
        site, kid = self._parse(ptr)
        if kid != ctx.key_id:
            raise StoreError("secret-tool: pointer doesn't belong to this key", kind="refused")
        found = [n for n in STORED_NAMES if self._lookup1(site, kid, n) is not None]
        if not found:                            # only items with our marker + id match the attributes
            return "absent"
        for name in found:
            self.cli(["clear"] + self.attrs(site, kid, name))
        return "deleted"

    def describe(self, ptr):
        return f"Secret Service: {STORED_NAME} {ptr.get('loc')}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "none"
    after_note = "programs read the keyring when they need the key"

STORES = [SecretToolStore]
