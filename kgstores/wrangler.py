"""Cloudflare Workers secrets via `wrangler secret` (write-only).

Verified against https://developers.cloudflare.com/workers/wrangler/commands/workers/ and the
workers-sdk source (2026-12-04): `wrangler secret put KEY --name W [--env E]` reads piped stdin;
`wrangler secret delete KEY --name W` has no --yes flag and auto-confirms when stdin isn't a TTY
(our runner gives it /dev/null); `wrangler secret list --name W --format json`; `wrangler whoami --json`
exits non-zero when not authenticated. Note: each put/delete deploys a new Worker version.
"""
from .base import Caps, Store, StoreError, StoreStatus, pointer, validate


class WranglerStore(Store):
    name = "wrangler"
    title = "Cloudflare Workers secret"
    caps = Caps(write_only=True, delete=True, scoped_to_project=True)
    binary = "wrangler"
    auth_env = ("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID")
    verified_docs = True
    docs = "https://developers.cloudflare.com/workers/wrangler/commands/workers/"
    options = {"worker": ("name", {"global", "project", "inline"}), "env": ("envname", {"global", "project", "inline"})}
    install_hint = "npm i -g wrangler"
    login_hint = "run `wrangler login` (or set CLOUDFLARE_API_TOKEN and list it in stores.wrangler.forward_env)"
    timeout = 60.0

    def target(self, worker=None, env=None):
        w = worker or self.opt("worker")
        if not w:
            raise StoreError("wrangler: set the worker (--to wrangler:worker=NAME)", kind="invalid")
        e = env or self.opt("env")
        return ["--name", validate("name", w)] + (["--env", validate("envname", e)] if e else [])

    def status(self):
        if not self.which():
            return self.not_installed()
        # wrangler 4.33 has no `whoami --json` ("Unknown argument: json", exit 1) and `whoami` exits 0
        # even when logged out, so read its text (checked locally with no credentials, 2026-12-04)
        try:
            r = self.cli(["whoami"], timeout=20)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        text = (r.out + r.err).decode(errors="replace").lower()
        if "not authenticated" in text or "logged in" not in text:
            return StoreStatus(True, False, "not logged in", self.login_hint)
        return StoreStatus(True, True, "logged in")

    def store(self, ctx, secret):
        t = self.target()
        self.cli(["secret", "put", ctx.var] + t, stdin=secret, secrets=(secret,))
        return pointer(self.name, f"wrangler:{t[1]}:{ctx.var}", {"worker": t[1], **({"env": t[3]} if len(t) > 2 else {})})

    def delete(self, ptr, ctx):
        self.check_pointer(ptr)
        sc = ptr.get("scope") or {}
        t = self.target(sc.get("worker"), sc.get("env"))
        var = validate("var", ptr["loc"].rsplit(":", 1)[-1])
        names = [s.get("name") for s in (self.cli(["secret", "list", "--format", "json"] + t).json() or [])]
        if var not in names:
            return "absent"
        self.cli(["secret", "delete", var] + t)
        return "deleted"

    def describe(self, ptr):
        sc = ptr.get("scope") or {}
        return f"Cloudflare Worker {sc.get('worker')}: {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    detect_rules = (
        {"file": "wrangler.toml", "why": "wrangler.toml",
         "opts": {"worker": ("wrangler.toml", "re", r"^\s*name\s*=\s*['\"]([^'\"]+)['\"]")}},
        {"file": ("wrangler.jsonc", "wrangler.json"), "why": "wrangler.json",
         "opts": {"worker": (("wrangler.jsonc", "wrangler.json"), "re", r"\"name\"\s*:\s*\"([^\"]+)\"")}},
    )
    list_by = "name"      # names only: no updated time, no digest
    after = "none"
    after_note = "each `wrangler secret put` deploys a new Worker version"

    def list_held(self):
        rows = self.cli(["secret", "list", "--format", "json"] + self.target()).json() or []
        return [{"name": r["name"]} for r in rows if isinstance(r, dict) and isinstance(r.get("name"), str)]


STORES = [WranglerStore]
