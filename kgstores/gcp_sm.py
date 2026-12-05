"""Google Secret Manager via `gcloud`.

Verified against https://docs.cloud.google.com/sdk/gcloud/reference/secrets/ (create, versions add,
versions access, list, describe, delete) and the label rules page (2026-12-04):
  gcloud secrets create ID --replication-policy=automatic --labels=k=v,... --data-file=- --project=P
  gcloud secrets versions add ID --data-file=-          (value on stdin)
  gcloud secrets versions access latest --secret=ID
  gcloud secrets list --filter=labels.k=v --format=json
  gcloud secrets delete ID --quiet
Secret id keygal-<site>-<id>; labels managed_by=keygal, keygal_id, keygal_site, and keygal_perms_0..7
(perms/scope as "b32-" + lowercase base32 split into 63-char pieces, since label values allow only
[a-z0-9_-] up to 63 chars; left off when it needs more than 8 labels, and adoption then records
perms as unknown).
"""
import re

from .base import Caps, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, STORED_NAME, Secret, Store, StoreError, StoreStatus, pointer, validate

PERM_LABELS = 8   # perms/scope labels at most (GCP allows 64 labels per secret)
ID_RE = re.compile(rf"^{STORED_NAME}-([a-z0-9][a-z0-9_-]{{0,63}})-([0-9a-f]{{12}})$")


class GcpSmStore(Store):
    name = "gcp-sm"
    title = "Google Secret Manager"
    caps = Caps(read=True, find=True, delete=True)
    binary = "gcloud"
    auth_env = ("CLOUDSDK_CONFIG", "CLOUDSDK_CORE_PROJECT", "GOOGLE_APPLICATION_CREDENTIALS",
                "CLOUDSDK_ACTIVE_CONFIG_NAME")
    verified_docs = True
    docs = "https://docs.cloud.google.com/sdk/gcloud/reference/secrets/create"
    options = {"project": ("name", {"global", "project", "inline"})}
    install_hint = "install the Google Cloud SDK (gcloud)"
    login_hint = "run `gcloud auth login`"
    timeout = 30.0

    def common(self):
        p = self.opt("project")
        if not p:
            raise StoreError("gcp-sm: set stores.gcp-sm.project (or --to gcp-sm:project=P)", kind="invalid")
        return ["--project", p, "--quiet"]

    @staticmethod
    def sid(site, kid):
        return f"{STORED_NAME}-{validate('site', site)}-{validate('key_id', kid)}"

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["auth", "print-access-token", "--quiet"], timeout=15)   # output discarded, never shown
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        if not self.opt("project"):
            return StoreStatus(True, False, "logged in; no project set", "set stores.gcp-sm.project")
        return StoreStatus(True, True, f"project {self.opt('project')}")

    def error_kind(self, r):
        e = r.err.decode(errors="replace")
        if "NOT_FOUND" in e or "not found" in e.lower():
            return "not_found"
        if "gcloud auth login" in e or "reauthentication" in e.lower():
            return "not_ready"
        if "PERMISSION_DENIED" in e:
            return "denied"
        return super().error_kind(r)

    def _describe(self, sid):
        try:
            return self.cli(["secrets", "describe", sid, "--format=json"] + self.common()).json() or {}
        except StoreError as e:
            if e.kind == "not_found":
                return None
            raise

    def store(self, ctx, secret):
        sid = self.sid(ctx.site, ctx.key_id)
        cur = self._describe(sid)
        if cur:
            if (cur.get("labels") or {}).get(FIELD_ID) != ctx.key_id:
                raise StoreError("gcp-sm: a secret with that id isn't Keyrack's", kind="conflict")
            self.cli(["secrets", "versions", "add", sid, "--data-file=-"] + self.common(), stdin=secret, secrets=(secret,))
        else:
            extra = ""
            if ctx.meta:
                from .perms import decode, encode_b32
                b = encode_b32(*decode(ctx.meta))
                parts = [b[i:i + 63] for i in range(0, len(b), 63)]
                if len(parts) <= PERM_LABELS:
                    extra = "".join(f",{FIELD_PERMS}_{i}={v}" for i, v in enumerate(parts))
            self.cli(["secrets", "create", sid, "--replication-policy=automatic",
                      f"--labels=managed_by={MARKER},{FIELD_ID}={ctx.key_id},{FIELD_SITE}={ctx.site}{extra}",
                      "--data-file=-"] + self.common(), stdin=secret, secrets=(secret,))
        return pointer(self.name, sid, {"project": self.opt("project")})

    def _sid(self, ptr):
        self.check_pointer(ptr)
        if not ID_RE.match(ptr["loc"]):
            raise StoreError("gcp-sm: malformed pointer", kind="invalid")
        return ptr["loc"]

    def read(self, ptr, ctx=None):
        r = self.cli(["secrets", "versions", "access", "latest", f"--secret={self._sid(ptr)}"] + self.common())
        return Secret(r.out.rstrip(b"\n"))

    def find(self, q):
        d = self.cli(["secrets", "list", f"--filter=labels.{FIELD_SITE}={q.site} AND labels.managed_by={MARKER}",
                      "--format=json"] + self.common()).json() or []
        out = []
        for s in d if isinstance(d, list) else []:
            sid = (s.get("name") or "").rsplit("/", 1)[-1]
            m = ID_RE.match(sid)
            if m and m.group(1) == q.site:
                out.append(pointer(self.name, sid, {"project": self.opt("project")}, key_id=m.group(2)))
        return out

    def meta(self, ptr):
        lab = (self._describe(self._sid(ptr)) or {}).get("labels") or {}
        parts = [lab.get(f"{FIELD_PERMS}_{i}") for i in range(PERM_LABELS)]
        parts = parts[:parts.index(None)] if None in parts else parts
        return "".join(parts) or None

    def delete(self, ptr, ctx):
        sid = self._sid(ptr)
        cur = self._describe(sid)
        if not cur:
            return "absent"
        lab = cur.get("labels") or {}
        if lab.get("managed_by") != MARKER or lab.get(FIELD_ID) != ctx.key_id:
            raise StoreError("gcp-sm: secret isn't Keyrack's (label mismatch); left alone", kind="refused")
        self.cli(["secrets", "delete", sid] + self.common())
        return "deleted"

    def describe(self, ptr):
        return f"Google Secret Manager: {(ptr.get('scope') or {}).get('project')}/{ptr.get('loc')}"


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "apps that cached the secret need a restart or redeploy"

STORES = [GcpSmStore]
