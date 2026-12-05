"""1Password via `op` (desktop-app integration or a service account: OP_SERVICE_ACCOUNT_TOKEN).

Verified against https://www.1password.dev/cli/reference/management-commands/item and
https://www.1password.dev/cli/item-template-json (2026-12-04):
  op item create --vault V --category "API Credential" --title T --tags keygal --format json -   (JSON on stdin)
  op item list --vault V --tags keygal --format json
  op item get <id> --vault V --format json --reveal
  op item delete <id> --vault V [--archive]
  op whoami
Items (names from base.STORED_NAME etc., unchanged by the rename): title keygal/<site>/<id>, tag "keygal", fields credential (CONCEALED), keygal_id, keygal_site.
Service accounts can't see the Private vault and need --vault: set stores.op.vault.
"""
import json

from .base import (Caps, DEFAULT_FOLDER, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, Secret, Store, StoreError, StoreStatus, item_name,
                   parse_item_name, pointer, validate)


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

    def common(self):
        v = self.opt("vault") or DEFAULT_FOLDER
        a = ["--vault", v]
        if self.opt("account"):
            a += ["--account", self.opt("account")]
        return a

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["whoami"] + (["--account", self.opt("account")] if self.opt("account") else []), timeout=10)
        except StoreError as e:
            return StoreStatus(True, False, f"not signed in ({e.kind})", self.login_hint)
        return StoreStatus(True, True, f"signed in; vault {self.opt('vault') or DEFAULT_FOLDER}")

    def error_kind(self, r):
        e = r.err.decode(errors="replace").lower()
        if "isn't an item" in e or "not found" in e or "no item" in e:
            return "not_found"
        if "not currently signed in" in e or "no accounts configured" in e or "authorization prompt dismissed" in e \
                or "lostconnectiontoapp" in e or "signin" in e:
            return "not_ready"
        return super().error_kind(r)

    def _items(self):
        r = self.cli(["item", "list", "--tags", MARKER, "--format", "json"] + self.common())
        d = r.json() or []
        return d if isinstance(d, list) else []

    def _get(self, item_id):
        validate("opaque", item_id)
        return self.cli(["item", "get", item_id, "--format", "json", "--reveal"] + self.common()).json() or {}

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
            ] + ([{"id": FIELD_PERMS, "label": FIELD_PERMS, "type": "STRING", "value": ctx.meta}] if ctx.meta else []),
        }).encode()

    def store(self, ctx, secret):
        title = item_name(ctx.site, ctx.key_id)
        existing = next((i for i in self._items() if i.get("title") == title), None)
        if existing:
            item = self._get(existing["id"])
            if self._field(item, FIELD_ID) == ctx.key_id and self.matches(
                    Secret(self._field(item, "credential") or ""), ctx.sha256):
                return pointer(self.name, existing["id"], {"vault": self.opt("vault") or DEFAULT_FOLDER, "title": title},
                               verified=None)
        r = self.cli(["item", "create", "--category", "API Credential", "--title", title, "--tags", MARKER,
                      "--format", "json"] + self.common() + ["-"], stdin=Secret(self._template(ctx, secret)),
                     secrets=(secret,))
        d = r.json() or {}
        iid = d.get("id")
        if not iid:
            raise StoreError("op: created the item but got no id back", kind="error")
        return pointer(self.name, validate("opaque", iid), {"vault": self.opt("vault") or DEFAULT_FOLDER, "title": title})

    def read(self, ptr, ctx=None):
        self.check_pointer(ptr)
        v = self._field(self._get(ptr["loc"]), "credential")
        if not v:
            raise StoreError("op: item has no credential", kind="not_found")
        return Secret(v)

    def find(self, q):
        out = []
        for i in self._items():
            parsed = parse_item_name(i.get("title"))
            if parsed and parsed[0] == q.site and MARKER in (i.get("tags") or []):
                out.append(pointer(self.name, validate("opaque", i["id"]),
                                   {"vault": self.opt("vault") or DEFAULT_FOLDER, "title": i["title"]}, key_id=parsed[1]))
        return out

    def meta(self, ptr):
        self.check_pointer(ptr)
        return self._field(self._get(ptr["loc"]), FIELD_PERMS)

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        try:
            item = self._get(ptr["loc"])
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        if MARKER not in (item.get("tags") or []) or self._field(item, FIELD_ID) != ctx.key_id:
            raise StoreError("op: item isn't Keyrack's (tag/id mismatch); left alone", kind="refused")
        self.cli(["item", "delete", ptr["loc"]] + self.common() + (["--archive"] if self.opt("archive") else []))
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"1Password: {sc.get('vault', '?')} / {sc.get('title', ptr.get('loc'))}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "`op run` / `op read` pick it up on the next start"

STORES = [OpStore]
