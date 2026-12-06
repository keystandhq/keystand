"""Google Secret Manager via `gcloud`.

Verified against https://docs.cloud.google.com/sdk/gcloud/reference/secrets/ (create, versions add,
versions access, list, describe, delete) and the label rules page (2026-12-04):
  gcloud secrets create ID --replication-policy=automatic --labels=k=v,... --data-file=- --project=P
  gcloud secrets versions add ID --data-file=-          (value on stdin)
  gcloud secrets versions access latest --secret=ID
  gcloud secrets list --filter=labels.k=v --format=json
  gcloud secrets delete ID --quiet
Secret id keystand-<site>-<id>; labels managed_by=keystand, keystand_id, keystand_site, and keystand_perms_0..7
(perms/scope as "b32-" + lowercase base32 split into 63-char pieces, since label values allow only
[a-z0-9_-] up to 63 chars; left off when it needs more than 8 labels, and adoption then records
perms as unknown). Secrets from before the 2026-12-06 rename (keygal-..., keygal_* labels) are still found,
read and deleted.
Key facts (docs/multi-machine.md): labels too, ids, dates and states only (no history, account, label or machine
names), lowercase [a-z0-9_-] up to 63 characters; times as 20261206t100200z. Written with
`gcloud secrets update ID --update-labels=... --remove-labels=...`.
"""
import re

from . import facts as _facts

from .base import (Caps, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, STORED_NAME, STORED_NAMES, Secret, Store, StoreError,
                   StoreStatus, field_names, field_value, is_marker, pointer, validate)

PERM_LABELS = 8   # perms/scope labels at most (GCP allows 64 labels per secret)
ID_RE = re.compile(rf"^(?:{'|'.join(STORED_NAMES)})-([a-z0-9][a-z0-9_-]{{0,63}})-([0-9a-f]{{12}})$")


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
            if field_value((cur.get("labels") or {}).get, "id") != ctx.key_id:
                raise StoreError("gcp-sm: a secret with that id isn't Keystand's", kind="conflict")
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
        out, seen = [], set()
        for marker in STORED_NAMES:     # keystand labels, then labels from before the renames
            d = self.cli(["secrets", "list", f"--filter=labels.{marker}_site={q.site} AND labels.managed_by={marker}",
                          "--format=json"] + self.common()).json() or []
            for s in d if isinstance(d, list) else []:
                sid = (s.get("name") or "").rsplit("/", 1)[-1]
                m = ID_RE.match(sid)
                if m and m.group(1) == q.site and sid not in seen:
                    seen.add(sid)
                    out.append(pointer(self.name, sid, {"project": self.opt("project")}, key_id=m.group(2)))
        return out

    def meta(self, ptr):
        lab = (self._describe(self._sid(ptr)) or {}).get("labels") or {}
        for field in field_names("perms"):
            parts = [lab.get(f"{field}_{i}") for i in range(PERM_LABELS)]
            parts = parts[:parts.index(None)] if None in parts else parts
            if parts:
                return "".join(parts)
        return None

    def delete(self, ptr, ctx):
        sid = self._sid(ptr)
        cur = self._describe(sid)
        if not cur:
            return "absent"
        lab = cur.get("labels") or {}
        if not is_marker(lab.get("managed_by")) or field_value(lab.get, "id") != ctx.key_id:
            raise StoreError("gcp-sm: secret isn't Keystand's (label mismatch); left alone", kind="refused")
        self.cli(["secrets", "delete", sid] + self.common())
        return "deleted"

    def describe(self, ptr):
        return f"Google Secret Manager: {(ptr.get('scope') or {}).get('project')}/{ptr.get('loc')}"

    # ---- key facts: labels (ids, dates, states) ----
    marker_item = True
    LABEL_FACTS = ("keystand_site_key_id", "keystand_created", "keystand_expires", "keystand_state", "keystand_source",
                   "keystand_minting", "keystand_updated")
    LABEL_VALUE = re.compile(r"^[a-z0-9_-]{1,63}$")

    @staticmethod
    def _time_label(v):
        t = _facts.parse_time(v)
        return t.astimezone(_facts.datetime.timezone.utc).strftime("%Y%m%dt%H%M%Sz") if t else None

    @staticmethod
    def _time_back(v):
        m = re.fullmatch(r"(\d{4})(\d{2})(\d{2})t(\d{2})(\d{2})(\d{2})z", v or "")
        return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}Z" if m else None

    @classmethod
    def fact_labels(cls, facts) -> dict:
        out = {}
        for k, v in _facts.flat(facts, max_len=100, history=False, only=cls.LABEL_FACTS).items():
            if k == "keystand_updated":
                v = cls._time_label(v)
            elif k == "keystand_minting":
                m, _, t = v.partition(" ")
                t = cls._time_label(t)
                v = f"{m.lower()}_{t}" if t and re.fullmatch(r"[a-z0-9-]{1,40}", m.lower()) else None
            if v and cls.LABEL_VALUE.fullmatch(v):
                out[k] = v
        return out

    def write_facts(self, ptr, ctx, facts):
        sid = self._sid(ptr)
        cur = self._describe(sid)
        lab = (cur or {}).get("labels") or {}
        if not cur or not is_marker(lab.get("managed_by")) or field_value(lab.get, "id") != ctx.key_id:
            raise StoreError("gcp-sm: secret isn't Keystand's (label mismatch); facts not written", kind="refused")
        v = self.read(ptr)
        if not self.matches(v, ctx.sha256):
            raise StoreError("gcp-sm: secret holds another value; facts not written", kind="refused")
        new = self.fact_labels(facts)
        gone = [k for k in lab if k in self.LABEL_FACTS and k not in new]
        args = ["secrets", "update", sid]
        if new:
            args.append("--update-labels=" + ",".join(f"{k}={x}" for k, x in new.items()))
        if gone:
            args.append("--remove-labels=" + ",".join(gone))
        if new or gone:
            self.cli(args + self.common(), secrets=(v,))

    def read_facts(self, ptr):
        lab = (self._describe(self._sid(ptr)) or {}).get("labels") or {}
        if not is_marker(lab.get("managed_by")):
            return None
        out = {k: lab[k] for k in (FIELD_ID, FIELD_SITE) + self.LABEL_FACTS if isinstance(lab.get(k), str)}
        if "keystand_updated" in out:
            out["keystand_updated"] = self._time_back(out["keystand_updated"])
        if "keystand_minting" in out:
            m, _, t = out["keystand_minting"].rpartition("_")
            out["keystand_minting"] = f"{m} {self._time_back(t)}" if m and self._time_back(t) else None
        return {k: v for k, v in out.items() if v}

    def find_all(self):
        out, seen = [], set()
        for marker in STORED_NAMES:
            d = self.cli(["secrets", "list", f"--filter=labels.managed_by={marker}", "--format=json"] + self.common()).json() or []
            for s in d if isinstance(d, list) else []:
                sid = (s.get("name") or "").rsplit("/", 1)[-1]
                m = ID_RE.match(sid)
                if m and sid not in seen:
                    seen.add(sid)
                    out.append(pointer(self.name, sid, {"project": self.opt("project")}, key_id=m.group(2), site=m.group(1)))
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "apps that cached the secret need a restart or redeploy"

STORES = [GcpSmStore]
