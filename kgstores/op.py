"""1Password via `op` (desktop-app integration or a service account: OP_SERVICE_ACCOUNT_TOKEN).

Verified against https://www.1password.dev/cli/reference/management-commands/item and
https://www.1password.dev/cli/item-template-json (2026-12-04):
  op item create --vault V --category "API Credential" --title T --tags keystand --format json -   (JSON on stdin)
  op item list --vault V --tags keystand --format json
  op item get <id> --vault V --format json --reveal
  op item delete <id> --vault V [--archive]
  op item edit <id> --vault V --format json   (the edited item JSON piped on stdin: key facts, docs/multi-machine.md)
  op whoami
  op vault list --format json   (with no vault configured: which default vault exists; `op` can't create one)
Items (names from base.STORED_NAME etc.): title keystand/<site>/<id>, tag "keystand", fields credential (CONCEALED),
keystand_id, keystand_site. Items made before the 2026-12-06 rename (keygal/..., tag "keygal", keygal_* fields, default
vault "KeyGal") are still found, read, and deleted: every marker spelling is accepted, a pointer's recorded vault is used
for reads/deletes, and with no vault configured `find` also looks in the old default vaults.
Service accounts can't see the Private vault and need --vault: set stores.op.vault.
With no vault configured, new items go to the first of Keystand, Keyrack, KeyGal that exists; with none of them, op is
not ready ("create a vault named Keystand, or set stores.op.vault").
"""
import json

from . import facts as _facts
from .base import (Caps, DEFAULT_FOLDER, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, MARKERS, OLD_DEFAULT_FOLDERS, Secret, Store,
                   StoreError, StoreStatus, field_value, is_marker, item_name, parse_item_name, pointer, validate)


class OpStore(Store):
    name = "op"
    title = "1Password"
    caps = Caps(read=True, find=True, delete=True)
    binary = "op"
    auth_env = ("OP_SERVICE_ACCOUNT_TOKEN", "OP_ACCOUNT", "OP_BIOMETRIC_UNLOCK_ENABLED", "OP_CONFIG_DIR",
                "XDG_CONFIG_HOME")
    verified_docs = True
    docs = "https://www.1password.dev/cli/reference/management-commands/item"
    options = {"vault": ("vault", {"global", "project", "inline"}), "account": ("account", {"global"}),
               "archive": ("bool", {"global"})}
    install_hint = "brew install 1password-cli (then Settings > Developer > Integrate with 1Password CLI)"
    login_hint = "unlock 1Password (or set OP_SERVICE_ACCOUNT_TOKEN and list it in stores.op.forward_env)"
    timeout = 30.0

    def common(self, vault=None):
        a = ["--vault", validate("vault", vault or self.opt("vault") or DEFAULT_FOLDER)]
        if self.opt("account"):
            a += ["--account", self.opt("account")]
        return a

    NO_VAULT_FIX = f"create a vault named {DEFAULT_FOLDER} in 1Password, or set stores.op.vault"

    def write_vault(self):
        """Where new items go: the configured vault, else the first default (Keystand, then the pre-rename Keyrack and
        KeyGal) that exists. None when none does (`op` can't create vaults)."""
        if self.opt("vault"):
            return self.opt("vault")
        if getattr(self, "_write_vault", None) is None:
            r = self.cli(["vault", "list", "--format", "json"]
                         + (["--account", self.opt("account")] if self.opt("account") else []), timeout=15)
            d = r.json() or []
            names = {v.get("name") for v in d if isinstance(v, dict)} if isinstance(d, list) else set()
            self._write_vault = next((v for v in (DEFAULT_FOLDER, *OLD_DEFAULT_FOLDERS) if v in names), "")
        return self._write_vault or None

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["whoami"] + (["--account", self.opt("account")] if self.opt("account") else []), timeout=10)
        except StoreError as e:
            return StoreStatus(True, False, f"not signed in ({e.kind})", self.login_hint)
        try:
            vault = self.write_vault()
        except StoreError as e:
            return StoreStatus(True, False, f"couldn't list vaults ({e.kind})", self.NO_VAULT_FIX)
        if not vault:
            return StoreStatus(True, False, f"signed in; no vault named {DEFAULT_FOLDER}", self.NO_VAULT_FIX)
        return StoreStatus(True, True, f"signed in; vault {vault}")

    def error_kind(self, r):
        e = r.err.decode(errors="replace").lower()
        if "isn't an item" in e or "not found" in e or "no item" in e:
            return "not_found"
        if "not currently signed in" in e or "no accounts configured" in e or "authorization prompt dismissed" in e \
                or "lostconnectiontoapp" in e or "signin" in e:
            return "not_ready"
        return super().error_kind(r)

    def _items(self, tag=MARKER, vault=None):
        r = self.cli(["item", "list", "--tags", tag, "--format", "json"] + self.common(vault))
        d = r.json() or []
        return d if isinstance(d, list) else []

    @staticmethod
    def _ptr_vault(ptr):
        """The vault a pointer recorded (items made before the rename sit in the old default vault)."""
        v = (ptr.get("scope") or {}).get("vault") if isinstance(ptr, dict) else None
        return validate("vault", v) if v else None

    def _get(self, item_id, vault=None):
        validate("opaque", item_id)
        return self.cli(["item", "get", item_id, "--format", "json", "--reveal"] + self.common(vault)).json() or {}

    @staticmethod
    def _field(item, label):
        for f in item.get("fields") or []:
            if f.get("label") == label or f.get("id") == label:
                return f.get("value")
        return None

    def _template(self, ctx, secret):
        return json.dumps({
            "title": item_name(ctx.site, ctx.key_id),
            "fields": [
                {"id": "credential", "label": "credential", "type": "CONCEALED", "value": secret.reveal_str()},
                {"id": FIELD_ID, "label": FIELD_ID, "type": "STRING", "value": ctx.key_id},
                {"id": FIELD_SITE, "label": FIELD_SITE, "type": "STRING", "value": ctx.site},
            ] + ([{"id": FIELD_PERMS, "label": FIELD_PERMS, "type": "STRING", "value": ctx.meta}] if ctx.meta else [])
            + self._fact_fields(_facts.flat(ctx.facts, skip=_facts.OWN_FIELDS)),
            **({"sections": [self.SECTION]} if ctx.facts else {}),
        }).encode()

    SECTION = {"id": "keystand", "label": "Keystand"}

    @classmethod
    def _fact_fields(cls, flat):
        return [{"id": k, "label": k, "type": "STRING", "value": v, "section": {"id": cls.SECTION["id"]}}
                for k, v in flat.items()]

    def store(self, ctx, secret):
        title = item_name(ctx.site, ctx.key_id)
        vault = self.write_vault()
        if not vault:
            raise StoreError(f"op: no vault named {DEFAULT_FOLDER}; {self.NO_VAULT_FIX}", kind="not_ready")
        existing = next((i for i in self._items(vault=vault) if i.get("title") == title), None)
        if existing:
            item = self._get(existing["id"], vault)
            if self._field(item, FIELD_ID) == ctx.key_id and self.matches(
                    Secret(self._field(item, "credential") or ""), ctx.sha256):
                return pointer(self.name, existing["id"], {"vault": vault, "title": title}, verified=None)
        r = self.cli(["item", "create", "--category", "API Credential", "--title", title, "--tags", MARKER,
                      "--format", "json"] + self.common(vault) + ["-"], stdin=Secret(self._template(ctx, secret)),
                     secrets=(secret,))
        d = r.json() or {}
        iid = d.get("id")
        if not iid:
            raise StoreError("op: created the item but got no id back", kind="error")
        return pointer(self.name, validate("opaque", iid), {"vault": vault, "title": title})

    def read(self, ptr, ctx=None):
        self.check_pointer(ptr)
        v = self._field(self._get(ptr["loc"], self._ptr_vault(ptr)), "credential")
        if not v:
            raise StoreError("op: item has no credential", kind="not_found")
        return Secret(v)

    def _vaults(self):
        """Where `find` looks: the configured vault, else the default and the defaults from before the renames."""
        return [self.opt("vault")] if self.opt("vault") else [DEFAULT_FOLDER, *OLD_DEFAULT_FOLDERS]

    def find(self, q):
        out, seen, failed, vaults = [], set(), [], self._vaults()
        for vault in vaults:
            for tag in MARKERS:
                try:
                    items = self._items(tag, vault)
                except StoreError as e:
                    failed.append(e)   # with no vault configured, a default vault that doesn't exist is skipped
                    break
                for i in items:
                    parsed = parse_item_name(i.get("title"))
                    if parsed and parsed[0] == q.site and any(is_marker(t) for t in i.get("tags") or []) \
                            and i.get("id") not in seen:
                        seen.add(i.get("id"))
                        out.append(pointer(self.name, validate("opaque", i["id"]), {"vault": vault, "title": i["title"]},
                                           key_id=parsed[1]))
        if failed and (self.opt("vault") or len(failed) == len(vaults)):
            raise failed[-1]
        return out

    def meta(self, ptr):
        self.check_pointer(ptr)
        item = self._get(ptr["loc"], self._ptr_vault(ptr))
        return field_value(lambda n: self._field(item, n), "perms")

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        try:
            item = self._get(ptr["loc"], self._ptr_vault(ptr))
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        if not any(is_marker(t) for t in item.get("tags") or []) \
                or field_value(lambda n: self._field(item, n), "id") != ctx.key_id:
            raise StoreError("op: item isn't Keystand's (tag/id mismatch); left alone", kind="refused")
        self.cli(["item", "delete", ptr["loc"]] + self.common(self._ptr_vault(ptr))
                 + (["--archive"] if self.opt("archive") else []))
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"1Password: {sc.get('vault', '?')} / {sc.get('title', ptr.get('loc'))}"

    # ---- key facts: fields in a "Keystand" section (keystand_id/site/perms stay where create put them) ----
    facts_on_create = True
    marker_item = True

    def _ours(self, item, ctx):
        cred = self._field(item, "credential") or ""
        return any(is_marker(t) for t in item.get("tags") or []) \
            and field_value(lambda n: self._field(item, n), "id") == ctx.key_id and self.matches(Secret(cred), ctx.sha256)

    def write_facts(self, ptr, ctx, facts):
        self.check_pointer(ptr)
        vault = self._ptr_vault(ptr)
        item = self._get(ptr["loc"], vault)
        if not self._ours(item, ctx):
            raise StoreError("op: item isn't Keystand's (tag/id/value mismatch); facts not written", kind="refused")
        cred = Secret(self._field(item, "credential") or "")
        new = _facts.flat(facts, skip=_facts.OWN_FIELDS)
        fields = [f for f in item.get("fields") or [] if not (_facts.is_fact_field(f.get("label"))
                                                              and f.get("label") not in _facts.OWN_FIELDS)]
        item["fields"] = fields + self._fact_fields(new)
        secs = [x for x in item.get("sections") or [] if isinstance(x, dict) and x.get("id") != self.SECTION["id"]]
        item["sections"] = secs + ([self.SECTION] if new else [])
        self.cli(["item", "edit", ptr["loc"], "--format", "json"] + self.common(vault),
                 stdin=Secret(json.dumps(item)), secrets=(cred,))

    def read_facts(self, ptr):
        self.check_pointer(ptr)
        item = self._get(ptr["loc"], self._ptr_vault(ptr))
        if not any(is_marker(t) for t in item.get("tags") or []):
            return None
        return {f.get("label"): f.get("value") for f in item.get("fields") or []
                if _facts.is_fact_field(f.get("label")) and isinstance(f.get("value"), str)}

    def find_all(self):
        out, seen, failed, vaults = [], set(), [], self._vaults()
        for vault in vaults:
            for tag in MARKERS:
                try:
                    items = self._items(tag, vault)
                except StoreError as e:
                    failed.append(e)
                    break
                for i in items:
                    parsed = parse_item_name(i.get("title"))
                    if parsed and any(is_marker(t) for t in i.get("tags") or []) and i.get("id") not in seen:
                        seen.add(i.get("id"))
                        out.append(pointer(self.name, validate("opaque", i["id"]), {"vault": vault, "title": i["title"]},
                                           key_id=parsed[1], site=parsed[0]))
        if failed and (self.opt("vault") or len(failed) == len(vaults)):
            raise failed[-1]
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "`op run` / `op read` pick it up on the next start"

STORES = [OpStore]
