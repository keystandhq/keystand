"""AWS Secrets Manager via the `aws` CLI v2.

Verified against https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/ (create-secret,
put-secret-value, get-secret-value, describe-secret, list-secrets, delete-secret) and
cli-usage-parameters-file (2026-12-04). The value goes in a 0600 temp file (`--secret-string
file://...`), deleted right after; never argv. Name keystand/<site>/<id>, tags managed_by/keystand_id/
keystand_site (+ keystand_perms: perms/scope as "b32-" base32, since tag values can't hold `*`, `,` or `;`).
Secrets from before the 2026-12-06 rename (keygal/... names, keygal_* tags) are still found, read and deleted.
Revoke schedules deletion with a recovery window (stores.aws-sm.recovery_window_days,
default 7; 0 = delete without recovery). `stores.aws-sm.endpoint` (global config only; https, or
http for localhost) is passed as `--endpoint-url`, e.g. for LocalStack or a VPC endpoint.
Key facts (docs/multi-machine.md) are tags too, written with `tag-resource --tags <JSON>` / `untag-resource
--tag-keys`: values up to 256 characters of letters, digits, spaces and _ . : / = + - @ (anything else, and the
history, is left out; `keystand_delivered` is space-separated).
"""
import json
import re

from . import facts as _facts
from .base import (Caps, FIELD_ID, FIELD_PERMS, FIELD_SITE, MARKER, STORED_NAMES, Secret, Store, StoreError, StoreStatus,
                   field_value, is_marker, item_name, parse_item_name, pointer, validate)
from .runner import secret_file


class AwsSmStore(Store):
    name = "aws-sm"
    title = "AWS Secrets Manager"
    caps = Caps(read=True, find=True, delete=True)
    binary = "aws"
    auth_env = ("AWS_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
                "AWS_SESSION_TOKEN", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE")
    verified_docs = True
    docs = "https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/create-secret.html"
    options = {"region": ("region", {"global", "project", "inline"}), "profile": ("name", {"global"}),
               "recovery_window_days": ("int", {"global"}), "endpoint": ("url", {"global"})}
    install_hint = "install the AWS CLI v2 and run `aws configure` or `aws sso login`"
    login_hint = "run `aws sso login` (or `aws configure`)"
    timeout = 30.0

    def endpoint(self):
        from .config import ConfigError
        from .vault import check_addr
        e = self.opts.get("endpoint")
        if not e:
            return None
        try:
            return check_addr(e)
        except ConfigError as x:
            raise StoreError(f"aws-sm: {x}", kind="invalid")

    def common(self):
        a = ["--output", "json"]
        if self.endpoint():
            a += ["--endpoint-url", self.endpoint()]
        if self.opt("region"):
            a += ["--region", self.opt("region")]
        if self.opt("profile"):
            a += ["--profile", self.opt("profile")]
        return a

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            who = self.cli(["sts", "get-caller-identity"] + self.common(), timeout=15).json() or {}
        except StoreError as e:
            return StoreStatus(True, False, f"no AWS credentials ({e.kind})", self.login_hint)
        return StoreStatus(True, True, f"account {who.get('Account', '?')}")

    def error_kind(self, r):
        e = r.err.decode(errors="replace")
        if "ResourceNotFoundException" in e or "marked for deletion" in e:
            return "not_found"
        if r.rc == 253 or "ExpiredToken" in e or "Unable to locate credentials" in e or "sso" in e.lower():
            return "not_ready"
        if "AccessDenied" in e:
            return "denied"
        return super().error_kind(r)

    def _describe(self, name):
        try:
            return self.cli(["secretsmanager", "describe-secret", "--secret-id", name] + self.common()).json() or {}
        except StoreError as e:
            if e.kind == "not_found":
                return None
            raise

    @staticmethod
    def _tags(d):
        return {t.get("Key"): t.get("Value") for t in (d or {}).get("Tags") or []}

    def store(self, ctx, secret):
        name = item_name(ctx.site, ctx.key_id)
        cur = self._describe(name)
        with secret_file(secret, self.home) as f:
            if cur and not cur.get("DeletedDate"):
                if field_value(self._tags(cur).get, "id") != ctx.key_id:
                    raise StoreError("aws-sm: a secret with that name isn't Keystand's", kind="conflict")
                self.cli(["secretsmanager", "put-secret-value", "--secret-id", name, "--secret-string",
                          f"file://{f}"] + self.common(), secrets=(secret,))
            else:
                tags = [f"Key=managed_by,Value={MARKER}", f"Key={FIELD_ID},Value={ctx.key_id}",
                        f"Key={FIELD_SITE},Value={ctx.site}"]
                if ctx.meta:
                    from .perms import decode, encode_b32
                    b = encode_b32(*decode(ctx.meta))
                    tags += [f"Key={FIELD_PERMS},Value={b}"] if len(b) <= 256 else []
                self.cli(["secretsmanager", "create-secret", "--name", name, "--secret-string", f"file://{f}",
                          "--description", "Managed by Keystand", "--tags"] + tags + self.common(),
                         secrets=(secret,))
        return pointer(self.name, name, {"region": self.opt("region")} if self.opt("region") else {})

    def _name(self, ptr):
        self.check_pointer(ptr)
        if not parse_item_name(ptr["loc"]):
            raise StoreError("aws-sm: malformed pointer", kind="invalid")
        return ptr["loc"]

    def read(self, ptr, ctx=None):
        d = self.cli(["secretsmanager", "get-secret-value", "--secret-id", self._name(ptr)] + self.common()).json() or {}
        if not d.get("SecretString"):
            raise StoreError("aws-sm: no value", kind="not_found")
        return Secret(d["SecretString"])

    def find(self, q):
        out = []
        for prefix in STORED_NAMES:     # keystand/..., then names from before the renames
            d = self.cli(["secretsmanager", "list-secrets", "--filters", f"Key=name,Values={prefix}/{q.site}/",
                          f"Key=tag-key,Values={prefix}_id"] + self.common()).json() or {}
            for s in d.get("SecretList") or []:
                parsed = parse_item_name(s.get("Name"))
                if parsed and parsed[0] == q.site and is_marker(self._tags(s).get("managed_by")):
                    out.append(pointer(self.name, s["Name"], {"region": self.opt("region")} if self.opt("region") else {},
                                       key_id=parsed[1]))
        return out

    def meta(self, ptr):
        return field_value(self._tags(self._describe(self._name(ptr))).get, "perms")

    def delete(self, ptr, ctx):
        name = self._name(ptr)
        cur = self._describe(name)
        if not cur or cur.get("DeletedDate"):
            return "absent"
        t = self._tags(cur)
        if not is_marker(t.get("managed_by")) or field_value(t.get, "id") != ctx.key_id:
            raise StoreError("aws-sm: secret isn't Keystand's (tag mismatch); left alone", kind="refused")
        days = self.opt("recovery_window_days")
        days = 7 if days is None else days
        extra = ["--force-delete-without-recovery"] if days == 0 else ["--recovery-window-in-days", str(max(7, min(30, days)))]
        self.cli(["secretsmanager", "delete-secret", "--secret-id", name] + extra + self.common())
        return "deleted"

    def describe(self, ptr):
        return f"AWS Secrets Manager: {ptr.get('loc')}"

    # ---- key facts: tags ----
    marker_item = True
    marker_keep = True    # a deleted secret's name stays reserved for the recovery window
    TAG_VALUE = re.compile(r"^[\w .:/=+\-@]{1,256}$")

    @classmethod
    def fact_tags(cls, facts) -> dict:
        flat = _facts.flat(facts, max_len=256, history=False, skip=_facts.OWN_FIELDS)
        if "keystand_delivered" in flat:
            flat["keystand_delivered"] = flat["keystand_delivered"].replace(", ", " ")
        return {k: v for k, v in flat.items() if cls.TAG_VALUE.fullmatch(v)}

    def write_facts(self, ptr, ctx, facts):
        name = self._name(ptr)
        cur = self._describe(name)
        t = self._tags(cur)
        if not cur or cur.get("DeletedDate") or not is_marker(t.get("managed_by")) or field_value(t.get, "id") != ctx.key_id:
            raise StoreError("aws-sm: secret isn't Keystand's (tag mismatch); facts not written", kind="refused")
        v = self.read(ptr)
        if not self.matches(v, ctx.sha256):
            raise StoreError("aws-sm: secret holds another value; facts not written", kind="refused")
        new = self.fact_tags(facts)
        gone = [k for k in t if _facts.is_fact_field(k) and k not in _facts.OWN_FIELDS and k not in new]
        if new:
            self.cli(["secretsmanager", "tag-resource", "--secret-id", name, "--tags",
                      json.dumps([{"Key": k, "Value": x} for k, x in new.items()])] + self.common(), secrets=(v,))
        if gone:
            self.cli(["secretsmanager", "untag-resource", "--secret-id", name, "--tag-keys"] + gone + self.common(),
                     secrets=(v,))

    def read_facts(self, ptr):
        t = self._tags(self._describe(self._name(ptr)))
        if not is_marker(t.get("managed_by")):
            return None
        out = {k: v for k, v in t.items() if _facts.is_fact_field(k) and isinstance(v, str) and k != FIELD_PERMS}
        if "keystand_delivered" in out:
            out["keystand_delivered"] = ", ".join(out["keystand_delivered"].split())
        return out

    def find_all(self):
        out = []
        for prefix in STORED_NAMES:
            d = self.cli(["secretsmanager", "list-secrets", "--filters", f"Key=name,Values={prefix}/",
                          f"Key=tag-key,Values={prefix}_id"] + self.common()).json() or {}
            for s in d.get("SecretList") or []:
                parsed = parse_item_name(s.get("Name"))
                if parsed and is_marker(self._tags(s).get("managed_by")):
                    out.append(pointer(self.name, s["Name"], {"region": self.opt("region")} if self.opt("region") else {},
                                       key_id=parsed[1], site=parsed[0]))
        return out


    # ---- store ----
    list_by = "value"   # pointer read / find
    after = "restart"
    after_note = "apps that cached the secret need a restart or redeploy"

STORES = [AwsSmStore]
