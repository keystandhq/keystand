"""Azure Key Vault via `az` (EXPERIMENTAL: flags are documented, but the JSON shapes Keystand parses
(tags in `secret list`, `.value` in `secret show`) aren't shown in the docs, and `secret delete` is
marked deprecated there).

https://learn.microsoft.com/en-us/cli/azure/keyvault/secret?view=azure-cli-latest (2026-12-04):
  az keyvault secret set --vault-name V --name N --file F --encoding utf-8 --tags k=v ...   (0600 temp file)
  az keyvault secret show --vault-name V --name N -o json
  az keyvault secret list --vault-name V -o json
  az keyvault secret delete --vault-name V --name N   [+ purge if stores.azure-kv.purge]
Name keystand-<site>-<id> (only letters, digits, '-'), tags managed_by/keystand_id/keystand_site. Secrets from
before the 2026-12-06 rename (keygal-..., keygal_* tags) are still found and deleted.
"""
import re

from .base import (Caps, FIELD_ID, FIELD_SITE, MARKER, STORED_NAME, STORED_NAMES, Secret, Store, StoreError, StoreStatus,
                   field_value, is_marker, pointer, validate)
from .runner import secret_file

NAME_RE = re.compile(rf"^(?:{'|'.join(STORED_NAMES)})-([a-z0-9-]{{1,64}})-([0-9a-f]{{12}})$")


class AzureKvStore(Store):
    name = "azure-kv"
    title = "Azure Key Vault"
    caps = Caps(read=True, find=True, delete=True)
    binary = "az"
    auth_env = ("AZURE_CONFIG_DIR",)
    verified_docs = False
    experimental = True
    docs = "https://learn.microsoft.com/en-us/cli/azure/keyvault/secret?view=azure-cli-latest"
    options = {"vault": ("name", {"global", "project", "inline"}), "purge": ("bool", {"global"})}
    install_hint = "install the Azure CLI (az)"
    login_hint = "run `az login`"
    timeout = 40.0

    def vault(self):
        v = self.opt("vault")
        if not v:
            raise StoreError("azure-kv: set stores.azure-kv.vault", kind="invalid")
        return v

    @staticmethod
    def sname(site, kid):
        return f"{STORED_NAME}-{validate('site', site).replace('_', '-')}-{validate('key_id', kid)}"

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["account", "show", "-o", "json"], timeout=15)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        if not self.opt("vault"):
            return StoreStatus(True, False, "logged in; no vault set", "set stores.azure-kv.vault")
        return StoreStatus(True, True, f"vault {self.opt('vault')}")

    def error_kind(self, r):
        e = r.err.decode(errors="replace")
        if "SecretNotFound" in e or "was not found" in e:
            return "not_found"
        if "az login" in e:
            return "not_ready"
        if "Forbidden" in e:
            return "denied"
        return super().error_kind(r)

    def _show(self, name):
        try:
            return self.cli(["keyvault", "secret", "show", "--vault-name", self.vault(), "--name", name, "-o", "json"]).json() or {}
        except StoreError as e:
            if e.kind == "not_found":
                return None
            raise

    def store(self, ctx, secret):
        name = self.sname(ctx.site, ctx.key_id)
        with secret_file(secret, self.home) as f:
            self.cli(["keyvault", "secret", "set", "--vault-name", self.vault(), "--name", name, "--file", f,
                      "--encoding", "utf-8", "--tags", f"managed_by={MARKER}", f"{FIELD_ID}={ctx.key_id}",
                      f"{FIELD_SITE}={ctx.site}", "-o", "none"], secrets=(secret,))
        return pointer(self.name, name, {"vault": self.vault()})

    def _name(self, ptr):
        self.check_pointer(ptr)
        if not NAME_RE.match(ptr["loc"]):
            raise StoreError("azure-kv: malformed pointer", kind="invalid")
        return ptr["loc"]

    def read(self, ptr, ctx=None):
        d = self._show(self._name(ptr))
        if not d or not d.get("value"):
            raise StoreError("azure-kv: no value", kind="not_found")
        return Secret(d["value"])

    def find(self, q):
        d = self.cli(["keyvault", "secret", "list", "--vault-name", self.vault(), "-o", "json"]).json() or []
        out = []
        for s in d if isinstance(d, list) else []:
            t = s.get("tags") or {}
            name = (s.get("name") or s.get("id") or "").rstrip("/").rsplit("/", 1)[-1]
            if is_marker(t.get("managed_by")) and field_value(t.get, "site") == q.site and NAME_RE.match(name):
                out.append(pointer(self.name, name, {"vault": self.vault()}, key_id=field_value(t.get, "id")))
        return out

    def delete(self, ptr, ctx):
        name = self._name(ptr)
        cur = self._show(name)
        if not cur:
            return "absent"
        t = cur.get("tags") or {}
        if not is_marker(t.get("managed_by")) or field_value(t.get, "id") != ctx.key_id:
            raise StoreError("azure-kv: secret isn't Keystand's (tag mismatch); left alone", kind="refused")
        self.cli(["keyvault", "secret", "delete", "--vault-name", self.vault(), "--name", name, "-o", "none"])
        if self.opt("purge"):
            self.cli(["keyvault", "secret", "purge", "--vault-name", self.vault(), "--name", name])
        return "deleted"

    def describe(self, ptr):
        return f"Azure Key Vault: {(ptr.get('scope') or {}).get('vault')}/{ptr.get('loc')}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "apps that cached the secret need a restart or redeploy"

STORES = [AzureKvStore]
