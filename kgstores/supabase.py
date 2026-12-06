"""Supabase Edge Function secrets via `supabase secrets` (write-only: only a digest comes back).

Checked 2026-12-05 against `supabase secrets set|list|unset --help` (CLI 2.75 and the 3.x source,
apps/cli/src/commands/secrets/*): `set --env-file <file>` reads a dotenv file (npm `dotenv` rules; names
starting SUPABASE_ are skipped); there is no stdin flag, so Keystand writes one `NAME='value'` line to a 0600
temp file under ~/.keystand/run and deletes it in `finally`. `--yes` answers prompts (piped answers are
never read); `--project-ref` picks the project (v4 renames it `--remote`). `list -o json` prints
`[{name, value, updated_at?}]` where `value` is the server's DIGEST, sha256 hex of the value (verified,
see list_by below); it is never the secret. Auth: `supabase login` or SUPABASE_ACCESS_TOKEN.
Secrets reach Edge Functions without a redeploy.
"""
import datetime
import hashlib

from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate
from .runner import secret_file


def dotenv_line(var, secret: Secret) -> Secret:
    """NAME='value' for npm dotenv (single quotes: literal). Values with ' or a newline are refused."""
    v = secret.reveal_str()
    if any(c in v for c in "\n\r\x00'"):
        raise StoreError("the key has characters a dotenv file can't hold literally", kind="refused")
    return Secret(f"{validate('var', var)}='{v}'\n")


def _ts(s):
    try:
        return datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


class SupabaseStore(Store):
    name = "supabase"
    title = "Supabase Edge Function secret"
    caps = Caps(write_only=True, delete=True, scoped_to_project=True)
    binary = "supabase"
    auth_env = ("SUPABASE_ACCESS_TOKEN",)
    verified_docs = True
    docs = "https://supabase.com/docs/reference/cli/supabase-secrets-set"
    options = {"project_ref": ("name", {"global", "project", "inline"})}
    install_hint = "brew install supabase/tap/supabase"
    login_hint = "run `supabase login` (or set SUPABASE_ACCESS_TOKEN and list it in stores.supabase.forward_env)"
    timeout = 60.0

    def target(self, ref=None):
        r = ref or self.opt("project_ref")
        if not r:
            raise StoreError("supabase: set the project (--to supabase:project_ref=REF; `supabase link` writes "
                            "supabase/.temp/project-ref)", kind="invalid")
        return ["--project-ref", validate("name", r)]

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            self.cli(["projects", "list", "-o", "json"], timeout=30)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        return StoreStatus(True, True, "logged in")

    def store(self, ctx, secret):
        if ctx.var.startswith("SUPABASE_"):
            raise StoreError("supabase: names starting SUPABASE_ are reserved", kind="invalid")
        t = self.target()
        line = dotenv_line(ctx.var, secret)
        with secret_file(line, self.home) as path:
            self.cli(["secrets", "set", "--env-file", path, "--yes"] + t, secrets=(secret, line))
        return pointer(self.name, f"supabase:{t[1]}:{ctx.var}", {"project_ref": t[1]})

    def _rows(self, ref=None):
        rows = self.cli(["secrets", "list", "-o", "json"] + self.target(ref)).json() or []
        if isinstance(rows, dict):
            rows = rows.get("secrets") or []
        return [r for r in rows if isinstance(r, dict) and isinstance(r.get("name"), str)]

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        ref = (ptr.get("scope") or {}).get("project_ref")
        var = validate("var", ptr["loc"].rsplit(":", 1)[-1])
        row = next((r for r in self._rows(ref) if r["name"] == var), None)
        if not row:
            return "absent"
        upd, ours = _ts(row.get("updated_at")), _ts(ptr.get("at"))
        if upd and ours and upd > ours + datetime.timedelta(minutes=2):
            return "absent"   # changed after Keystand wrote it
        self.cli(["secrets", "unset", var, "--yes"] + self.target(ref))
        return "deleted"

    def describe(self, ptr):
        return f"Supabase project {(ptr.get('scope') or {}).get('project_ref')}: {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    detect_rules = ({"file": "supabase/config.toml", "why": "supabase/config.toml",
                     "opts": {"project_ref": ("supabase/.temp/project-ref", "text", r"^[a-z0-9]{20}$")}},
                    {"dir": "supabase/functions", "why": "supabase/functions/",
                     "opts": {"project_ref": ("supabase/.temp/project-ref", "text", r"^[a-z0-9]{20}$")}})
    # DIGEST = sha256 hex of the raw value. Verified live 2026-12-05 (read-only): a project's built-in
    # SUPABASE_URL secret, whose value is known (https://<ref>.supabase.co), listed with exactly
    # sha256(value); not with a trailing slash, not HMAC(ref, value). CLI 2.75.
    list_by = "digest"
    digest_verified = True
    after = "none"
    after_note = "Edge Functions read secrets at invocation; no redeploy needed"

    def list_held(self):
        return [{"name": r["name"], "updated": r.get("updated_at"), "digest": r.get("value")} for r in self._rows()]

    def digest(self, secret):
        return hashlib.sha256(secret.reveal()).hexdigest()


STORES = [SupabaseStore]
