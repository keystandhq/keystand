"""Bitwarden Password Manager via `bw` (needs an unlocked session: BW_SESSION).

Verified against https://bitwarden.com/help/cli/ (2026-12-04): `bw status` JSON, `bw create item` and
`bw create folder` reading base64 JSON from stdin, `bw list items --search --folderid`, `bw get item`,
`bw delete item [--permanent]`, `bw edit item <id>` (base64 JSON on stdin: key facts), `--nointeraction`. Keystand never runs `bw unlock` or sees a password.
Items: folder "Keystand", name keystand/<site>/<id>, login.password = key, custom fields managed_by=keystand,
keystand_id, keystand_site. Items made before the 2026-12-06 rename (folder "KeyGal", keygal/... names, keygal_*
fields) are still found (with no folder configured, the old default folders are searched too), read and deleted.
"""
import base64
import json

from . import facts as _facts
from .base import (Caps, DEFAULT_FOLDER, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, OLD_DEFAULT_FOLDERS, STORED_NAMES, Secret,
                   Store, StoreError, StoreStatus, field_value, is_marker, item_name, parse_item_name, pointer, validate)


def _enc(obj) -> bytes:
    return base64.b64encode(json.dumps(obj).encode())


class BwStore(Store):
    name = "bw"
    title = "Bitwarden"
    caps = Caps(read=True, find=True, delete=True)
    binary = "bw"
    auth_env = ("BW_SESSION", "BITWARDENCLI_APPDATA_DIR", "NODE_EXTRA_CA_CERTS")   # CA: self-hosted servers on a private CA
    verified_docs = True
    docs = "https://bitwarden.com/help/cli/"
    options = {"folder": ("vault", {"global", "project", "inline"}), "permanent": ("bool", {"global"})}
    install_hint = "install the Bitwarden CLI (npm i -g @bitwarden/cli or brew install bitwarden-cli)"
    login_hint = "run `bw unlock`, export BW_SESSION, and list BW_SESSION in stores.bw.forward_env"
    timeout = 30.0

    def folder_name(self):
        return self.opt("folder") or DEFAULT_FOLDER

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            st = (self.cli(["status", "--nointeraction"], timeout=10).json() or {}).get("status")
        except StoreError as e:
            return StoreStatus(True, False, str(e), self.login_hint)
        if st == "unlocked":
            return StoreStatus(True, True, f"unlocked; folder {self.folder_name()}")
        if st == "locked":
            return StoreStatus(True, False, "vault locked", self.login_hint)
        return StoreStatus(True, False, "not logged in", "run `bw login`, then `bw unlock`")

    def error_kind(self, r):
        e = (r.err + r.out).decode(errors="replace").lower()
        if "not found" in e:
            return "not_found"
        if "vault is locked" in e or "you are not logged in" in e or "master password" in e:
            return "locked"
        return super().error_kind(r)

    def _folder_id(self, create, name=None):
        name = name or self.folder_name()
        for f in self.cli(["list", "folders", "--search", name, "--nointeraction"]).json() or []:
            if f.get("name") == name:
                return validate("opaque", f["id"])
        if not create:
            return None
        f = self.cli(["create", "folder", "--nointeraction"], stdin=_enc({"name": name})).json() or {}
        return validate("opaque", f["id"])

    def _items(self, fid, search):
        d = self.cli(["list", "items", "--folderid", fid, "--search", search, "--nointeraction"]).json() or []
        return d if isinstance(d, list) else []

    @staticmethod
    def _f(item, name):
        return next((f.get("value") for f in item.get("fields") or [] if f.get("name") == name), None)

    def _ours(self, item, kid):
        return is_marker(self._f(item, "managed_by")) and field_value(lambda n: self._f(item, n), "id") == kid

    def store(self, ctx, secret):
        fid = self._folder_id(create=True)
        name = item_name(ctx.site, ctx.key_id)
        for it in self._items(fid, name):
            if it.get("name") == name and self._ours(it, ctx.key_id) and \
                    self.matches(Secret(((it.get("login") or {}).get("password")) or ""), ctx.sha256):
                return pointer(self.name, validate("opaque", it["id"]), {"folder": self.folder_name(), "name": name})
        item = {"type": 1, "name": name, "folderId": fid, "notes": "Managed by Keystand", "favorite": False,
                "login": {"username": None, "password": secret.reveal_str(), "uris": []},
                "fields": [{"name": "managed_by", "value": MARKER, "type": 0},
                           {"name": FIELD_ID, "value": ctx.key_id, "type": 0},
                           {"name": FIELD_SITE, "value": ctx.site, "type": 0}]
                + ([{"name": FIELD_PERMS, "value": ctx.meta, "type": 0}] if ctx.meta else [])
                + [{"name": k, "value": v, "type": 0} for k, v in _facts.flat(ctx.facts, skip=_facts.OWN_FIELDS).items()]}
        out = self.cli(["create", "item", "--nointeraction"], stdin=Secret(_enc(item)), secrets=(secret,)).json() or {}
        if not out.get("id"):
            raise StoreError("bw: created the item but got no id back")
        return pointer(self.name, validate("opaque", out["id"]), {"folder": self.folder_name(), "name": name})

    def _get(self, iid):
        it = self.cli(["get", "item", validate("opaque", iid), "--nointeraction"]).json() or {}
        if it.get("deletedDate"):     # `bw get item` still returns items in the trash (seen live, bw 2026.11)
            raise StoreError("bw: item is in the trash", kind="not_found")
        return it

    def read(self, ptr, ctx=None):
        self.check_pointer(ptr)
        pw = ((self._get(ptr["loc"]).get("login") or {}).get("password"))
        if not pw:
            raise StoreError("bw: item has no password", kind="not_found")
        return Secret(pw)

    def find(self, q):
        folders = [self.opt("folder")] if self.opt("folder") else [DEFAULT_FOLDER, *OLD_DEFAULT_FOLDERS]
        out, seen = [], set()
        for folder in folders:
            fid = self._folder_id(create=False, name=folder)
            if not fid:
                continue
            for prefix in STORED_NAMES:
                for it in self._items(fid, f"{prefix}/{q.site}/"):
                    parsed = parse_item_name(it.get("name"))
                    if parsed and parsed[0] == q.site and self._ours(it, parsed[1]) and it.get("id") not in seen:
                        seen.add(it.get("id"))
                        out.append(pointer(self.name, validate("opaque", it["id"]), {"folder": folder,
                                                                                     "name": it["name"]}, key_id=parsed[1]))
        return out

    def meta(self, ptr):
        self.check_pointer(ptr)
        it = self._get(ptr["loc"])
        return field_value(lambda n: self._f(it, n), "perms")

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        try:
            it = self._get(ptr["loc"])
        except StoreError as e:
            if e.kind == "not_found":
                return "absent"
            raise
        if not self._ours(it, ctx.key_id):
            raise StoreError("bw: item isn't Keystand's (marker/id mismatch); left alone", kind="refused")
        self.cli(["delete", "item", ptr["loc"], "--nointeraction"] + (["--permanent"] if self.opt("permanent") else []))
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"Bitwarden: {sc.get('folder', '?')} / {sc.get('name', ptr.get('loc'))}"

    # ---- key facts: custom fields next to the marker ----
    facts_on_create = True
    marker_item = True

    def write_facts(self, ptr, ctx, facts):
        self.check_pointer(ptr)
        it = self._get(ptr["loc"])
        pw = Secret(((it.get("login") or {}).get("password")) or "")
        if not self._ours(it, ctx.key_id) or not self.matches(pw, ctx.sha256):
            raise StoreError("bw: item isn't Keystand's (marker/id/value mismatch); facts not written", kind="refused")
        keep = [f for f in it.get("fields") or [] if not (_facts.is_fact_field(f.get("name"))
                                                         and f.get("name") not in _facts.OWN_FIELDS)]
        it["fields"] = keep + [{"name": k, "value": v, "type": 0}
                               for k, v in _facts.flat(facts, skip=_facts.OWN_FIELDS).items()]
        self.cli(["edit", "item", ptr["loc"], "--nointeraction"], stdin=Secret(_enc(it)), secrets=(pw,))

    def read_facts(self, ptr):
        self.check_pointer(ptr)
        it = self._get(ptr["loc"])
        if not is_marker(self._f(it, "managed_by")):
            return None
        return {f.get("name"): f.get("value") for f in it.get("fields") or []
                if _facts.is_fact_field(f.get("name")) and isinstance(f.get("value"), str)}

    def find_all(self):
        folders = [self.opt("folder")] if self.opt("folder") else [DEFAULT_FOLDER, *OLD_DEFAULT_FOLDERS]
        out, seen = [], set()
        for folder in folders:
            fid = self._folder_id(create=False, name=folder)
            if not fid:
                continue
            for prefix in STORED_NAMES:
                for it in self._items(fid, f"{prefix}/"):
                    parsed = parse_item_name(it.get("name"))
                    if parsed and self._ours(it, parsed[1]) and it.get("id") not in seen:
                        seen.add(it.get("id"))
                        out.append(pointer(self.name, validate("opaque", it["id"]), {"folder": folder, "name": it["name"]},
                                           key_id=parsed[1], site=parsed[0]))
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "picked up on the next start"

STORES = [BwStore]
