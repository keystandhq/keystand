"""The contract every store passes, against fake CLIs (tests/fakes/fakecli.py) or in-process fake
REST servers. No real vault, no network.

For each store: status ready / not installed / logged out; store returns a pointer with no secret and
no path; the secret is never in argv or env (stdin or a deleted 0600 temp file); store is idempotent;
a 300-character value with special characters reads back exactly; find works without a pointer;
delete only removes Keystand-marked items (any marker spelling) and is idempotent; errors map to kinds; timeouts kill the
child; tool output is redacted; describe() is safe; write-only stores refuse read/find.
"""
import json
import os
import threading
import time
import unittest
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from _kg import Fakes, fresh_home, kg  # noqa: F401

import kgstores
from kgstores.base import KeyCtx, NotSupported, Query, Secret, StoreError

VALUE = ("kgc_" + uuid.uuid4().hex + "+/=$\"\\!&;|<>()`#%^*~ []{}?@:,."
         + "".join(chr(c) for c in range(0x41, 0x5b)) * 10)[:300]
assert len(VALUE) == 300


def ctx_for(value=VALUE, site="example", proj=None, meta=None):
    sha = Secret(value).sha256()
    kw = {"meta": meta} if meta else {}
    if proj:
        kw.update(project_id="p-0000abcd", project_root=proj, env_file=proj / ".env")
    return KeyCtx(key_id=sha[:12], site=site, var="EXAMPLE_API_KEY", sha256=sha, **kw)


# ---------------- fake REST servers ----------------
class FakeRest:
    def __init__(self, handler):
        self.store, self.meta, self.requests, self.mode = {}, {}, [], None
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _do(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else b""
                outer.requests.append({"method": self.command, "path": self.path, "headers": dict(self.headers),
                                       "body": body.decode(errors="replace")})
                if outer.mode == "timeout":
                    time.sleep(3)
                code, d = (503, None) if outer.mode == "locked" else (403, {"errors": ["permission denied"]}) \
                    if outer.mode == "denied" else handler(outer, self.command, self.path, body, self.headers)
                raw = json.dumps(d).encode() if d is not None else b""
                try:
                    self.send_response(code)
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            do_GET = do_POST = do_DELETE = do_PATCH = do_PUT = _do

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def vault_handler(srv, method, path, body, headers):
    if headers.get("X-Vault-Token") != "tok":
        return 403, {"errors": ["permission denied"]}
    u = urllib.parse.urlsplit(path)
    p = u.path
    if p == "/v1/auth/token/lookup-self":
        return 200, {"data": {"display_name": "token"}}
    if p.startswith("/v1/secret/data/"):
        k = p[len("/v1/secret/data/"):]
        if method == "POST":
            srv.store[k] = json.loads(body)["data"]
            return 200, {"data": {"version": 1}}
        return (200, {"data": {"data": srv.store[k], "metadata": {}}}) if k in srv.store else (404, {"errors": []})
    if p.startswith("/v1/secret/metadata/"):
        k = p[len("/v1/secret/metadata/"):]
        if "list=true" in u.query:
            keys = sorted({x[len(k):].split("/")[0] for x in srv.store if x.startswith(k)})
            return (200, {"data": {"keys": keys}}) if keys else (404, {"errors": []})
        if method == "POST":
            srv.meta[k] = json.loads(body)["custom_metadata"]
            return 204, None
        if k not in srv.store:
            return 404, {"errors": []}
        if method == "DELETE":
            srv.store.pop(k)
            srv.meta.pop(k, None)
            return 204, None
        return 200, {"data": {"custom_metadata": srv.meta.get(k, {})}}
    return 404, None


def infisical_handler(srv, method, path, body, headers):
    if headers.get("Authorization") != "Bearer tok":
        return 401, {"message": "unauthorized"}
    u = urllib.parse.urlsplit(path)
    q = dict(urllib.parse.parse_qsl(u.query))
    if u.path == "/api/v4/secrets":
        flt = q.get("metadataFilter", "")
        out = []
        for name, s in srv.store.items():
            md = {m["key"]: m["value"] for m in s["secretMetadata"]}
            if not flt or all(md.get(kv.split("=")[1]) == v.split("=")[1] for kv, v in [flt.split(",")]):
                out.append({"secretKey": name, "secretMetadata": s["secretMetadata"]})
        return 200, {"secrets": out}
    name = u.path.rsplit("/", 1)[-1]
    if method == "POST":
        if name in srv.store:
            return 400, {"message": "Secret already exist"}
        srv.store[name] = json.loads(body)
        return 200, {"secret": {"secretKey": name}}
    if method == "PATCH":   # real API: fields left out (secretValue on a metadata-only update) keep their values
        if name not in srv.store:
            return 404, {"message": "not found"}
        srv.store[name] = {**srv.store[name], **json.loads(body)}
        return 200, {"secret": {"secretKey": name}}
    if name not in srv.store:
        return 404, {"message": "not found"}
    if method == "DELETE":
        srv.store.pop(name)
        return 200, {"secret": {}}
    s = srv.store[name]
    return 200, {"secret": {"secretKey": name, "secretValue": s["secretValue"], "secretMetadata": s["secretMetadata"]}}


def render_handler(srv, method, path, body, headers):
    if headers.get("Authorization") != "Bearer tok":
        return 401, {"message": "unauthorized"}
    u = urllib.parse.urlsplit(path)
    if u.path == "/v1/owners":
        return 200, [{"owner": {"id": "own-1"}}]
    parts = u.path.split("/")   # ['', 'v1', 'services', id, 'env-vars', key?]
    if len(parts) < 5 or parts[2] != "services" or parts[4] != "env-vars":
        return 404, None
    if len(parts) == 5:
        return 200, [{"envVar": {"key": k, "value": v}, "cursor": k} for k, v in srv.store.items()]
    key = urllib.parse.unquote(parts[5])
    if method == "PUT":
        srv.store[key] = json.loads(body)["value"]
        return 200, {"key": key, "value": srv.store[key]}
    if method == "DELETE":
        if key not in srv.store:
            return 404, None
        srv.store.pop(key)
        return 204, None
    return 404, None


# ---------------- per-store setup ----------------
def count(tool, home):
    d = Fakes.store(tool)
    if tool == "pass":
        return len(list((Path(home) / "pass").rglob("*.gpg")))
    if tool in ("security", "secret-tool", "op", "bw"):   # bw: trashed items carry deletedDate
        items = d.get("items", {})
        items = items.values() if isinstance(items, dict) else items
        return len([x for x in items if not (isinstance(x, dict) and x.get("deletedDate"))])
    if tool == "aws":
        return len([x for x in d.get("secrets", {}).values() if not x.get("DeletedDate")])
    if tool in ("gcloud", "az", "gh"):
        return len(d.get("secrets", {}))
    if tool in ("supabase", "railway"):
        return sum(len(v) for v in d.values())
    return len(d)


SPECS = {
    # name: (opts, env, fake tool, value passed via)
    "keychain": ({}, {}, "security", "stdin"),
    "secret-tool": ({}, {}, "secret-tool", "stdin"),
    "op": ({"vault": "Keystand"}, {"OP_SERVICE_ACCOUNT_TOKEN": "ops_fake"}, "op", "stdin"),
    "bw": ({}, {"BW_SESSION": "sess"}, "bw", "stdin"),
    "pass": ({}, {}, "pass", "stdin"),
    "doppler": ({"project": "app", "config": "dev"}, {"DOPPLER_TOKEN": "dp.st.fake"}, "doppler", "stdin"),
    "aws-sm": ({"region": "us-east-1"}, {}, "aws", "file"),
    "gcp-sm": ({"project": "proj"}, {}, "gcloud", "stdin"),
    "azure-kv": ({"vault": "kv"}, {}, "az", "file"),
    "gh-secret": ({"repo": "me/app"}, {}, "gh", "stdin"),
    "vercel": ({"project": "app"}, {}, "vercel", "stdin"),
    "wrangler": ({"worker": "w"}, {}, "wrangler", "stdin"),
    "fly": ({"app": "app"}, {}, "fly", "stdin"),
    "supabase": ({"project_ref": "abcdefghijklmnopqrst"}, {}, "supabase", "file"),
    "firebase": ({"project": "proj"}, {}, "firebase", "stdin"),
    "railway": ({"service": "web"}, {}, "railway", "stdin"),
    "render": ({"service_id": "srv-1"}, {"RENDER_API_KEY": "tok"}, None, "body"),
    "vault": ({}, {"VAULT_TOKEN": "tok"}, None, "body"),
    "infisical": ({"project_id": "proj-1", "environment": "dev"}, {"INFISICAL_TOKEN": "tok"}, None, "body"),
    "env": ({}, {}, None, "file"),
}


META_STORES = {"gcp-sm", "aws-sm", "vault", "infisical", "op", "bw"}   # carry kgstores.perms text


class ContractBase:
    name = None

    def setUp(self):
        self.home = fresh_home()
        self.opts, self.env, self.tool, self.channel = SPECS[self.name]
        self.opts, self.env = dict(self.opts), dict(self.env)
        self.rest = None
        self.proj = None
        if self.name == "vault":
            self.rest = FakeRest(vault_handler)
            self.opts["addr"] = self.rest.url
        if self.name == "infisical":
            self.rest = FakeRest(infisical_handler)
            self.opts["domain"] = self.rest.url
        if self.name == "render":
            self.rest = FakeRest(render_handler)
            self.opts["api"] = self.rest.url
        if self.name == "pass":
            (Path(self.home) / "pass").mkdir()
            (Path(self.home) / "pass" / ".gpg-id").write_text("fake\n")
            self.env["PASSWORD_STORE_DIR"] = str(Path(self.home) / "pass")
        if self.name == "env":
            self.proj = Path(self.home) / "proj"
            self.proj.mkdir()

    def tearDown(self):
        if self.rest:
            self.rest.close()

    def open_store(self, **extra):
        return kgstores.make(self.name, {**self.opts, **extra}, env=self.env, home=self.home)

    def ctx(self, value=VALUE, site="example"):
        return ctx_for(value, site, self.proj)

    def items(self):
        if self.rest:
            return len(self.rest.store)
        if self.name == "env":
            return sum(1 for l in (self.proj / ".env").read_text().splitlines() if l.startswith("EXAMPLE_API_KEY="))
        return count(self.tool, self.home)

    # 1. status
    def test_status_ready(self):
        st = self.open_store().status()
        self.assertTrue(st.installed and st.ready, st.detail)

    def test_status_not_installed(self):
        if not self.tool:
            self.skipTest("no CLI")
        st = self.open_store(_bin="/nonexistent/tool").status()
        self.assertFalse(st.installed)
        self.assertFalse(st.ready)
        self.assertTrue(st.fix)

    def test_status_logged_out_has_next_action(self):
        if self.name in ("env", "pass"):
            self.skipTest("no login state")
        if self.rest:
            self.env = {}
        else:
            Fakes.scenario({self.tool: {"mode": "locked" if self.name in ("keychain", "bw") else "logged_out"}})
        st = self.open_store().status()
        self.assertFalse(st.ready)
        self.assertTrue(st.fix, st.detail)

    # 2-3. store: pointer safety, channel, idempotence
    def test_store_pointer_safe_and_secret_off_argv_env(self):
        p = self.open_store().store(self.ctx(), Secret(VALUE))
        p = {k: v for k, v in p.items() if not k.startswith("_")}
        self.assertEqual(p["store"], self.name)
        text = json.dumps(p)
        self.assertEqual(json.loads(text), p)
        self.assertNotIn(VALUE[:16], text)
        for bad in (str(self.home), "/Users/", "/home/", "/var/", "/tmp/"):
            self.assertNotIn(bad, text)
        desc = self.open_store().describe(p)
        self.assertNotIn(VALUE[:16], desc)
        self.assertNotIn(str(self.home), desc)
        calls = Fakes.calls()
        for c in calls:
            self.assertNotIn(VALUE[:16], " ".join(c["argv"]))
            self.assertNotIn(VALUE[:16], json.dumps(c["env"]))
        def carries(text):   # raw, JSON-escaped (op/vault/infisical), base64 JSON (bw) or hex (security -i)
            import base64
            forms = [VALUE, json.dumps(VALUE)[1:-1], VALUE.encode().hex()]
            try:
                forms_in = text + base64.b64decode(text.strip() or "", validate=True).decode(errors="ignore")
            except ValueError:
                forms_in = text
            return any(f in forms_in for f in forms)
        if self.channel == "stdin":
            self.assertTrue(any(carries(c["stdin"]) for c in calls))
        if self.channel == "body":
            self.assertTrue(any(carries(r["body"]) for r in self.rest.requests))
            self.assertFalse(any(VALUE[:16] in r["path"] or VALUE[:16] in json.dumps(r["headers"]) for r in self.rest.requests))
        run = Path(self.home) / "run"
        self.assertEqual(list(run.iterdir()) if run.exists() else [], [])   # temp files gone

    def test_store_idempotent(self):
        s = self.open_store()
        p1 = s.store(self.ctx(), Secret(VALUE))
        n = self.items()
        p2 = s.store(self.ctx(), Secret(VALUE))
        self.assertEqual(self.items(), n)
        self.assertEqual(n, 1)
        self.assertEqual((p1["store"], p1["loc"]), (p2["store"], p2["loc"]))

    # 4-6. read / find / delete
    def test_read_find_delete(self):
        s = self.open_store()
        ctx = self.ctx()
        p = {k: v for k, v in s.store(ctx, Secret(VALUE)).items() if not k.startswith("_")}
        if s.caps.read:
            self.assertEqual(s.read(p, ctx).reveal_str(), VALUE)
        else:
            with self.assertRaises(NotSupported):
                s.read(p, ctx)
        if s.caps.find:
            found = s.find(Query("example"))
            self.assertEqual([f["loc"] for f in found], [p["loc"]])
            self.assertEqual(found[0].get("key_id"), ctx.key_id)
            self.assertEqual(s.find(Query("other-site")), [])
        else:
            with self.assertRaises(NotSupported):
                s.find(Query("example"))
        self.assertEqual(s.delete(p, ctx), "deleted")
        self.assertEqual(self.items(), 0)
        self.assertEqual(s.delete(p, ctx), "absent")
        if s.caps.read:
            with self.assertRaises(StoreError) as c:
                s.read(p, ctx)
            self.assertEqual(c.exception.kind, "not_found")

    # perms/scope travel with the item where the store has labels/tags/fields (adoption elsewhere)
    def test_perms_meta_round_trip(self):
        from kgstores import perms as P
        perms, scope = ["r2:*", "zone:dns:edit"], {"bucket": "media", "account": "main"}
        s = self.open_store()
        ctx = ctx_for(VALUE, "example", self.proj, meta=P.encode(perms, scope))
        p = {k: v for k, v in s.store(ctx, Secret(VALUE)).items() if not k.startswith("_")}
        got = s.meta(p)
        if self.name in META_STORES:
            self.assertEqual(P.decode(got), (sorted(perms), dict(sorted(scope.items()))))
            if s.caps.read:
                self.assertEqual(s.read(p, ctx).reveal_str(), VALUE)   # metadata doesn't disturb the value
        else:
            self.assertIsNone(got)
        plain = ctx_for("another-value-without-perms-123", "example", self.proj)
        p2 = {k: v for k, v in s.store(plain, Secret("another-value-without-perms-123")).items() if not k.startswith("_")}
        self.assertIsNone(s.meta(p2) if self.name in META_STORES else None)

    def test_delete_needs_matching_ledger_id(self):
        s = self.open_store()
        p = {k: v for k, v in s.store(self.ctx(), Secret(VALUE)).items() if not k.startswith("_")}
        other = self.ctx("a-different-key-value-123")
        try:
            r = s.delete(p, other)
        except StoreError as e:
            r = e.kind
        if not s.caps.write_only:   # deploy targets carry no id; the flow checks the ledger instead
            self.assertIn(r, ("refused", "absent"))
            self.assertEqual(self.items(), 1)

    # 7-9. errors, timeouts, redaction
    def test_error_mapping(self):
        if self.name == "env":
            self.skipTest("file store")
        if self.rest:
            self.rest.mode = "denied"
        else:
            Fakes.scenario({self.tool: {"mode": "locked" if self.name in ("keychain", "bw", "op") else "logged_out"}})
        with self.assertRaises(StoreError) as c:
            self.open_store().store(self.ctx(), Secret(VALUE))
        self.assertIn(c.exception.kind, ("locked", "not_ready", "denied", "error"))
        self.assertNotIn(VALUE[:16], str(c.exception))

    def test_timeout(self):
        if self.name == "env":
            self.skipTest("file store")
        if self.rest:
            self.rest.mode = "timeout"
        else:
            Fakes.scenario({self.tool: {"mode": "timeout"}})
        s = self.open_store()
        s.timeout = 1
        t = time.time()
        with self.assertRaises(StoreError) as c:
            s.store(self.ctx(), Secret(VALUE))
        self.assertEqual(c.exception.kind, "timeout")
        self.assertLess(time.time() - t, 8)

    def test_leaky_tool_redacted(self):
        if not self.tool or self.channel != "stdin":
            self.skipTest("no stdin CLI")
        Fakes.scenario({self.tool: {"mode": "leak"}})
        with self.assertRaises(StoreError) as c:
            self.open_store().store(self.ctx(), Secret(VALUE))
        self.assertNotIn(VALUE[:16], str(c.exception))
        self.assertNotIn(VALUE[-16:], str(c.exception))

    def test_bad_identifiers_never_reach_the_tool(self):
        if self.name in ("env", "keychain", "secret-tool", "pass", "vault"):
            self.skipTest("no free-form options")
        key = next(k for k, v in type(self.open_store()).options.items() if v[0] in ("name", "vault", "repo", "opaque"))
        with self.assertRaises((StoreError, ValueError)):
            self.open_store(**{key: "-x; rm -rf ~"}).store(self.ctx(), Secret(VALUE))
        self.assertEqual([c for c in Fakes.calls() if "rm -rf" in " ".join(c["argv"])], [])


def _make(name):
    cls = type(f"Contract_{name.replace('-', '_')}", (ContractBase, unittest.TestCase), {"name": name})
    globals()[cls.__name__] = cls


for _n in SPECS:
    _make(_n)


ARGV_OPT_IN = {"latchkey", "netlify"}


class RegistryTest(unittest.TestCase):
    def test_every_store_has_a_contract_spec(self):
        storing = {n for n, c in kgstores.STORES.items() if not c.caps.detect_only and not c.caps.argv_secret}
        self.assertEqual(storing, set(SPECS))   # argv-secret stores have their own tests (test_latchkey_store)

    def test_caps_consistent_and_flags_declared(self):
        for n, c in kgstores.STORES.items():
            self.assertIsInstance(c.verified_docs, bool, n)
            if not c.verified_docs:
                self.assertTrue(c.experimental, f"{n}: unverified flags must be experimental")
            if c.caps.write_only:
                self.assertFalse(c.caps.read or c.caps.find, n)
            if c.caps.detect_only:
                self.assertTrue(c.consumes, n)
            if c.caps.argv_secret:   # opt-in only: experimental (must be listed) and refused without allow_argv_secrets
                self.assertIn(n, ARGV_OPT_IN, f"{n}: no other built-in store puts a secret in argv")
                self.assertTrue(c.experimental and c.caps.write_only, n)
            self.assertTrue(c.docs, n)
            for k, (kind, where) in c.options.items():
                self.assertTrue(where <= {"global", "project", "inline"}, n)
                if kind == "url":
                    self.assertEqual(where, {"global"}, f"{n}.{k}: endpoints are global-only")

    def test_no_generic_stores(self):
        for bad in ("webhook", "http", "exec", "script", "command", "plugin"):
            self.assertNotIn(bad, kgstores.STORES)


class EnvValueTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self.proj = Path(self.home) / "p"
        self.proj.mkdir()

    def test_quoting(self):
        s = kgstores.make("env")
        for v, line in (("abc+/=123", "K=abc+/=123"), ("a b", "K='a b'"), ("it's", 'K="it\'s"')):
            c = KeyCtx(key_id=Secret(v).sha256()[:12], site="x", var="K", sha256=Secret(v).sha256(),
                       project_id="p-00000000", project_root=self.proj, env_file=self.proj / ".env")
            s.store(c, Secret(v))
            self.assertIn(line, (self.proj / ".env").read_text())
            self.assertEqual(s.read({"store": "env", "loc": "env:p-00000000:K", "scope": {"project": "p-00000000", "file": ".env"}}, c).reveal_str(), v)

    def test_refuses_newline_and_unquotable(self):
        s = kgstores.make("env")
        for v in ("a\nB=1", "it's \"$x\""):
            c = KeyCtx(key_id="a" * 12, site="x", var="K", sha256="x", project_id="p-00000000",
                       project_root=self.proj, env_file=self.proj / ".env")
            with self.assertRaises(StoreError):
                s.store(c, Secret(v))

    def test_refuses_sensitive_dirs_and_names(self):
        s = kgstores.make("env")
        for f in (Path.home() / ".ssh" / ".env", self.proj / "config.json"):
            f.parent.mkdir(parents=True, exist_ok=True)
            c = KeyCtx(key_id="a" * 12, site="x", var="K", sha256="x", project_id="p-00000000",
                       project_root=self.proj, env_file=f)
            with self.assertRaises(StoreError):
                s.store(c, Secret("v12345"))



class LiveFindingsTest(unittest.TestCase):
    """Regressions for mismatches found by the live runs (docs/research/stores-live-results.md)."""

    def setUp(self):
        self.home = fresh_home()
        Fakes.reset()

    def test_bw_trashed_item_is_gone(self):
        s = kgstores.make("bw", {}, env={"BW_SESSION": "sess"}, home=self.home)
        ctx = ctx_for()
        p = s.store(ctx, Secret(VALUE))
        self.assertEqual(s.delete(p, ctx), "deleted")          # default: moves to the trash
        with self.assertRaises(StoreError) as c:
            s.read(p, ctx)                                     # `bw get item` still returns it
        self.assertEqual(c.exception.kind, "not_found")
        self.assertEqual(s.delete(p, ctx), "absent")
        self.assertEqual(s.find(Query("example")), [])

    def test_infisical_pointer_path_round_trips(self):
        # a pointer's scope says path "/" and Flow.store feeds it back as the option; it used to fail validation
        for given, want in (("/", "/"), ("", "/"), ("/kg/sub/", "/kg/sub"), ("kg/sub", "/kg/sub")):
            s = kgstores.make("infisical", {"project_id": "proj-1", "environment": "dev", "path": given}, home=self.home)
            self.assertEqual(s.scope()["secretPath"], want)
        from kgstores.base import InvalidIdent
        with self.assertRaises(InvalidIdent):
            kgstores.make("infisical", {"project_id": "proj-1", "environment": "dev", "path": "/../x"}, home=self.home).scope()

    def test_aws_endpoint_global_only_and_checked(self):
        from kgstores.config import Config, ConfigError
        s = kgstores.make("aws-sm", {"endpoint": "http://127.0.0.1:4566", "region": "us-east-1"}, home=self.home)
        self.assertEqual(s.common()[2:4], ["--endpoint-url", "http://127.0.0.1:4566"])
        for bad in ("http://example.com", "ftp://127.0.0.1", "https://user:pw@example.com"):
            with self.assertRaises(ConfigError):
                Config(self.home, data={"version": 1, "install_salt": "x" * 32, "stores": {"aws-sm": {"endpoint": bad}}})
        with self.assertRaises(StoreError):
            kgstores.make("aws-sm", {"endpoint": "http://example.com"}, home=self.home).common()
        self.assertEqual(kgstores.registry.STORES["aws-sm"].options["endpoint"][1], {"global"})

if __name__ == "__main__":
    unittest.main()
