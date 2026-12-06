"""Firebase (Cloud Functions for Firebase) secrets via `firebase functions:secrets:*`.

Checked 2026-12-05 against firebase-tools src/commands/functions-secrets-{set,get,access,destroy}.ts and
https://firebase.google.com/docs/functions/config-env: `functions:secrets:set NAME --data-file -` reads
the value from stdin; `functions:secrets:access NAME` prints the latest value (Keystand reads it in memory
only, to match by fingerprint; it is never shown); `functions:secrets:get NAME` lists versions;
`functions:secrets:destroy NAME --force` deletes. Functions that use a secret must be redeployed to get a
new value (`firebase deploy --only functions`). Auth: `firebase login` (or GOOGLE_APPLICATION_CREDENTIALS).
The CLI has no "list every secret" command, so listing checks the names the repo uses (defineSecret).
"""
from .base import Caps, Secret, Store, StoreError, StoreStatus, pointer, validate


class FirebaseStore(Store):
    name = "firebase"
    title = "Firebase Functions secret"
    caps = Caps(read=True, find=False, delete=True, scoped_to_project=True)
    binary = "firebase"
    auth_env = ("GOOGLE_APPLICATION_CREDENTIALS", "FIREBASE_TOKEN")
    verified_docs = True
    docs = "https://firebase.google.com/docs/functions/config-env#secret-manager"
    options = {"project": ("name", {"global", "project", "inline"})}
    install_hint = "npm i -g firebase-tools"
    login_hint = "run `firebase login`"
    timeout = 60.0

    def target(self, project=None):
        p = project or self.opt("project")
        if not p:
            raise StoreError("firebase: set the project (--to firebase:project=ID; .firebaserc has it)", kind="invalid")
        return ["--project", validate("name", p), "--non-interactive"]

    def status(self):
        if not self.which():
            return self.not_installed()
        try:
            r = self.cli(["login:list", "--json"], timeout=30)
        except StoreError as e:
            return StoreStatus(True, False, f"not logged in ({e.kind})", self.login_hint)
        d = r.json() if r.out.strip().startswith(b"{") else {}
        if isinstance(d, dict) and d.get("status") == "success" and not d.get("result"):
            return StoreStatus(True, False, "not logged in", self.login_hint)
        return StoreStatus(True, True, "logged in")

    def store(self, ctx, secret):
        t = self.target()
        self.cli(["functions:secrets:set", ctx.var, "--data-file", "-"] + t, stdin=secret, secrets=(secret,))
        return pointer(self.name, f"firebase:{t[1]}:{ctx.var}", {"project": t[1]})

    def _parse(self, ptr):
        self.check_pointer(ptr)
        return (ptr.get("scope") or {}).get("project"), validate("var", ptr["loc"].rsplit(":", 1)[-1])

    def _access(self, project, var):
        try:
            r = self.cli(["functions:secrets:access", var] + self.target(project))
        except StoreError as e:
            if e.kind == "not_found":
                return None
            raise
        v = r.out.rstrip(b"\r\n")
        return Secret(v) if v else None

    def read(self, ptr, ctx=None):
        s = self._access(*self._parse(ptr))
        if s is None:
            raise StoreError("firebase: secret not found", kind="not_found")
        return s

    def delete(self, ptr, ctx):
        project, var = self._parse(ptr)
        cur = self._access(project, var)
        if cur is None:
            return "absent"
        if ctx is not None and cur.sha256() != ctx.sha256:
            return "absent"   # holds another value now: not ours to delete
        self.cli(["functions:secrets:destroy", var, "--force"] + self.target(project))
        return "deleted"

    def describe(self, ptr):
        return f"Firebase project {(ptr.get('scope') or {}).get('project')}: {ptr['loc'].rsplit(':', 1)[-1]}"

    # ---- store ----
    detect_rules = ({"file": "firebase.json", "why": "firebase.json",
                     "opts": {"project": (".firebaserc", "json", "projects.default")}},)
    list_by = "value"
    after = "redeploy"
    after_note = "functions that use the secret get the new value when redeployed"

    def list_held(self):
        out = []
        for name in self.opts.get("_names") or []:
            if not isinstance(name, str) or not name.isupper():
                continue
            if self._access(None, validate("var", name)) is not None:
                out.append({"name": name})
        return out

    def held_secret(self, row):
        s = self._access(None, validate("var", row["name"]))
        if s is None:
            raise StoreError("firebase: secret not found", kind="not_found")
        return s

    def after_command(self, ptr=None):
        p = ((ptr or {}).get("scope") or {}).get("project") or self.opt("project")
        return "firebase deploy --only functions" + (f" --project {validate('name', p)}" if p else "")


STORES = [FirebaseStore]
