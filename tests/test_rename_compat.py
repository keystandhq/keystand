"""The renames (KeyGal -> Keyrack on 2026-12-05, Keyrack -> Keystand on 2026-12-06, and sink -> store): an
existing install keeps working.

Data dir move (~/.keyrack or ~/.keygal -> ~/.keystand + symlink), the Keychain service fallback, the fingerprint
salt, old helper headers, the `keyrack`/`keygal` commands, old env vars, old project files, old schema names, old
store item markers, old config/ledger field names, the `sinks` command and the kgsinks package. Everything runs in
temp folders (the real HOME is never touched) and against the fake CLIs."""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import types
import unittest
import unittest.mock
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from _kg import ROOT, Fakes, Server, fresh_home, kg
from test_init_up import run as run_cmd
from test_store_contract import SPECS, FakeRest, ctx_for, infisical_handler, vault_handler

import kgstores
from kgstores import base as B, compat, config as C, fingerprint as FP
from kgstores.base import KeyCtx, Query, Secret
from kgstores.keychain import KeychainStore
from kgstores.ledger import Ledger

KEY = "kgtest" + "R7" * 15
SHA = Secret(KEY).sha256()
OLD = ("keyrack", "keygal")


class HomeMigrationTest(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="keystand-mig-"))

    def test_moves_keyrack_dir_and_leaves_a_symlink(self):
        old = self.base / ".keyrack"
        (old / "recipes").mkdir(parents=True)
        (old / "ledger.json").write_text("[]\n")
        ino = os.stat(old).st_ino
        got = compat.migrate_home(self.base)
        new = self.base / ".keystand"
        self.assertEqual(got, new)
        self.assertTrue(new.is_dir() and not new.is_symlink())
        self.assertEqual(os.stat(new).st_ino, ino)                   # renamed, not copied
        self.assertTrue(old.is_symlink())
        self.assertEqual(os.readlink(old), ".keystand")             # relative: survives a moved home
        self.assertEqual((new / "ledger.json").read_text(), "[]\n")  # the Python ledger moves with the dir
        self.assertEqual((old / "ledger.json").read_text(), "[]\n")  # old tools still find their files
        (old / "recipes" / "x.json").write_text("{}")               # and write through to the new place
        self.assertTrue((new / "recipes" / "x.json").exists())
        self.assertEqual(compat.migrate_home(self.base), new)       # idempotent

    def test_keygal_symlink_chain_keeps_resolving(self):
        (self.base / ".keyrack").mkdir()
        (self.base / ".keyrack" / "config.json").write_text("{}")
        os.symlink(".keyrack", self.base / ".keygal")               # what the KeyGal rename left
        self.assertEqual(compat.migrate_home(self.base), self.base / ".keystand")
        self.assertEqual((self.base / ".keygal" / "config.json").read_text(), "{}")
        self.assertEqual(os.path.realpath(self.base / ".keygal"), os.path.realpath(self.base / ".keystand"))

    def test_unmoved_keygal_dir_moves_straight_to_keystand(self):
        (self.base / ".keygal").mkdir()
        (self.base / ".keygal" / "ledger.json").write_text("[]")
        self.assertEqual(compat.migrate_home(self.base), self.base / ".keystand")
        self.assertTrue((self.base / ".keygal").is_symlink())
        self.assertEqual(os.readlink(self.base / ".keygal"), ".keystand")
        self.assertFalse(os.path.lexists(self.base / ".keyrack"))

    def test_no_old_dir_creates_nothing(self):
        self.assertEqual(compat.migrate_home(self.base), self.base / ".keystand")
        self.assertEqual(list(self.base.iterdir()), [])

    def test_both_exist_uses_new_and_warns_once(self):
        (self.base / ".keyrack").mkdir()
        (self.base / ".keystand").mkdir()
        compat._warned.clear()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(compat.migrate_home(self.base), self.base / ".keystand")
            self.assertEqual(compat.migrate_home(self.base), self.base / ".keystand")
        self.assertEqual(err.getvalue().count("both"), 1, err.getvalue())
        self.assertFalse((self.base / ".keyrack").is_symlink())     # nothing is merged or removed

    def test_losing_the_move_race_uses_the_new_dir(self):
        """Another process renames ~/.keyrack first (before its symlink exists) and our rename fails: use ~/.keystand,
        never the old path (whose first write would recreate a real ~/.keyrack)."""
        (self.base / ".keyrack").mkdir()
        (self.base / ".keyrack" / "ledger.json").write_text("[]")
        real = os.rename

        def other_process_wins(a, b):
            real(a, b)
            raise FileNotFoundError(a)
        with unittest.mock.patch.object(compat.os, "rename", other_process_wins):
            self.assertEqual(compat.migrate_home(self.base), self.base / ".keystand")
        self.assertFalse(os.path.lexists(self.base / ".keyrack"))
        self.assertEqual((self.base / ".keystand" / "ledger.json").read_text(), "[]")
        # a rename that fails with nothing moved: the old folder is read where it is
        other = Path(tempfile.mkdtemp(prefix="keystand-mig-"))
        (other / ".keyrack").mkdir()
        with unittest.mock.patch.object(compat.os, "rename", side_effect=PermissionError("no")):
            self.assertEqual(compat.migrate_home(other), other / ".keyrack")

    def test_cli_first_run_migrates_temp_home(self):
        for cmd in ("keystand-py", "keyrack"):
            with self.subTest(cmd=cmd):
                home = Path(tempfile.mkdtemp(prefix="keystand-mig-cli-"))
                (home / ".keyrack").mkdir()
                (home / ".keyrack" / "config.json").write_text(json.dumps(
                    {"version": 1, "install_salt": "ab" * 16, "sinks": {"op": {"vault": "Work"}}}))
                env = {k: v for k, v in os.environ.items() if not k.startswith(("KEYSTAND_", "KEYRACK_", "KEYGAL_"))}
                r = subprocess.run([sys.executable, str(ROOT / cmd), "stores", "--json"], capture_output=True,
                                   text=True, env={**env, "HOME": str(home)}, timeout=60)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual(json.loads(r.stdout)["schema"], "keystand.stores/1")
                self.assertTrue((home / ".keystand" / "config.json").exists())
                self.assertTrue((home / ".keyrack").is_symlink())
                self.assertIn('"sinks"', (home / ".keystand" / "config.json").read_text())   # read, not rewritten


class KeychainFallbackTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self.ctx = KeyCtx(key_id=SHA[:12], site="example", var="EXAMPLE_API_KEY", sha256=SHA)

    def test_old_service_items_are_read_found_and_deleted(self):
        for svc in OLD:
            with self.subTest(service=svc):
                Fakes.reset()
                old = KeychainStore({"service": svc}).store(self.ctx, Secret(KEY))    # a pre-rename key
                self.assertIn(f"{svc}|example:{SHA[:12]}", Fakes.store("security")["items"])
                kc = KeychainStore({})                                   # the new default
                self.assertEqual(kc.service(), "keystand")
                ptr = {**old, "scope": {}}                               # even without the pointer's service
                self.assertEqual(kc.read(ptr, self.ctx).reveal_str(), KEY)
                self.assertTrue(kc.exists("example", SHA[:12]))
                self.assertEqual(kc.delete(ptr, self.ctx), "deleted")
                self.assertEqual(Fakes.store("security")["items"], {})
                self.assertEqual(kc.delete(ptr, self.ctx), "absent")

    def test_new_items_go_to_keystand_only(self):
        p = KeychainStore({}).store(self.ctx, Secret(KEY))
        self.assertEqual(p["scope"], {"service": "keystand"})
        items = Fakes.store("security")["items"]
        self.assertEqual(list(items), [f"keystand|example:{SHA[:12]}"])
        self.assertEqual(items[f"keystand|example:{SHA[:12]}"]["comment"], f"keystand:{SHA[:12]}")

    def test_old_pointer_scope_reads_old_service(self):
        KeychainStore({"service": "keyrack"}).store(self.ctx, Secret(KEY))
        from kgstores import flow as F
        fl = F.Flow(self.home, self.home / "ledger.json", cfg=C.Config(self.home, data={"version": 1, "install_salt": "ab" * 16}))
        s = fl.open_store("keychain", scope={"service": "keyrack"})
        self.assertEqual(s.read({"store": "keychain", "loc": f"example:{SHA[:12]}", "scope": {"service": "keyrack"}},
                                self.ctx).reveal_str(), KEY)


class SaltFallbackTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def test_existing_old_salt_is_kept_and_copied(self):
        for svc in ("keyrack-fingerprint", "keygal-fingerprint"):
            with self.subTest(service=svc):
                Fakes.reset()
                salt = os.urandom(32)
                cmd = (f'add-generic-password -U -s "{svc}" -a "salt:install" -l "old fingerprint salt" '
                       f'-j "old:salt" -X {salt.hex().encode().hex()}\n').encode()
                subprocess.run(["security", "-i"], input=cmd, check=True)
                got = FP.SaltStore(self.home, backend="keychain").get()
                self.assertEqual(got, salt)                          # no new salt: old fingerprints still match
                items = Fakes.store("security")["items"]
                self.assertEqual(bytes.fromhex(items["keystand-fingerprint|salt:install"]["value"]), salt)
                self.assertIn(f"{svc}|salt:install", items)          # the old item is left alone
                self.assertEqual(FP.SaltStore(self.home, backend="keychain").get(), salt)

    def test_keyrack_salt_wins_over_keygal(self):
        a, b = os.urandom(32), os.urandom(32)
        for svc, salt in (("keyrack-fingerprint", a), ("keygal-fingerprint", b)):
            subprocess.run(["security", "-i"], check=True, input=(
                f'add-generic-password -U -s "{svc}" -a "salt:install" -l "old salt" -j "old:salt" '
                f'-X {salt.hex().encode().hex()}\n').encode())
        self.assertEqual(FP.SaltStore(self.home, backend="keychain").get(), a)

    def test_secret_tool_old_salt(self):
        for svc in ("keyrack-fingerprint", "keygal-fingerprint"):
            with self.subTest(service=svc):
                Fakes.reset()
                salt = os.urandom(32)
                subprocess.run(["secret-tool", "store", "--label=x", "service", svc, "account", "salt:install"],
                               input=salt.hex().encode(), check=True)
                self.assertEqual(FP.SaltStore(self.home, backend="secret-tool").get(), salt)


class HeaderTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def req(self, srv, path, headers):
        r = urllib.request.Request(f"http://127.0.0.1:{srv.port}{path}", headers=headers)
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status
        except urllib.error.HTTPError as e:
            return e.code

    def test_all_header_names_accepted(self):
        with Server() as srv:
            for h in ("X-Keystand", "X-Keyrack", "X-KeyGal"):           # old: an extension not reloaded yet
                self.assertEqual(self.req(srv, "/health", {h: "1"}), 200, h)
                self.assertEqual(self.req(srv, "/health", {h: "0"}), 403, h)
            self.assertEqual(self.req(srv, "/health", {}), 403)
            self.assertEqual(self.req(srv, "/health", {"X-Keystand": "1", "Origin": "https://evil.example"}), 403)

    def test_profile_and_engine_headers_in_order(self):
        for prefix in ("X-Keystand", "X-Keyrack", "X-KeyGal"):
            h = types.SimpleNamespace(get={f"{prefix}-Profile": "p@example.com", f"{prefix}-Engine": "5"}.get)
            self.assertEqual((kg._hdr(h, "Profile"), kg._hdr(h, "Engine")), ("p@example.com", "5"), prefix)
        h = types.SimpleNamespace(get={"X-Keystand-Profile": "new@example.com", "X-Keyrack-Profile": "mid",
                                       "X-KeyGal-Profile": "x"}.get)
        self.assertEqual(kg._hdr(h, "Profile"), "new@example.com")
        h = types.SimpleNamespace(get={"X-Keyrack-Profile": "mid@example.com", "X-KeyGal-Profile": "x"}.get)
        self.assertEqual(kg._hdr(h, "Profile"), "mid@example.com")

    def test_header_names(self):
        self.assertEqual(compat.header_names("-Token"), ("X-Keystand-Token", "X-Keyrack-Token", "X-KeyGal-Token"))

    def test_cli_sends_new_and_old_marker(self):
        seen = {}

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                seen.update({k: v for k, v in self.headers.items() if k.lower().startswith("x-key")})
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        old_port = kg.PORT
        kg.PORT = httpd.server_address[1]
        try:
            self.assertEqual(kg.call("GET", "/health")[0], 200)
        finally:
            kg.PORT = old_port
            httpd.shutdown()
            httpd.server_close()
        self.assertEqual({k.lower(): v for k, v in seen.items()}, {"x-keystand": "1", "x-keyrack": "1"})


class CommandAliasTest(unittest.TestCase):
    def cli(self, name, *args):
        return subprocess.run([sys.executable, str(ROOT / name), *args], capture_output=True, text=True, timeout=60)

    def test_old_entries_are_identical(self):
        new = self.cli("keystand-py", "stores", "--json")
        self.assertEqual(json.loads(new.stdout)["schema"], "keystand.stores/1")
        for old in ("keyrack", "keygal"):
            self.assertTrue((ROOT / old).is_symlink())
            self.assertEqual(os.readlink(ROOT / old), "keystand-py")
            r = self.cli(old, "stores", "--json")
            self.assertEqual((r.returncode, r.stdout), (new.returncode, new.stdout))
            self.assertIn("usage: keystand-py", self.cli(old, "--help").stdout)

    def test_sinks_is_a_hidden_alias(self):
        r = self.cli("keyrack", "sinks", "--json")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["schema"], "keystand.stores/1")
        self.assertNotIn("sinks", self.cli("keystand-py", "--help").stdout)


class EnvTest(unittest.TestCase):
    NAMES = ("KEYSTAND_X_TEST", "KEYRACK_X_TEST", "KEYGAL_X_TEST")

    def tearDown(self):
        for k in self.NAMES:
            os.environ.pop(k, None)

    def test_order_keystand_keyrack_keygal(self):
        self.assertIsNone(compat.env("X_TEST"))
        os.environ["KEYGAL_X_TEST"] = "oldest"
        self.assertEqual(compat.env("X_TEST"), "oldest")
        os.environ["KEYRACK_X_TEST"] = "old"
        self.assertEqual(compat.env("X_TEST"), "old")
        os.environ["KEYSTAND_X_TEST"] = "new"
        self.assertEqual(compat.env("X_TEST"), "new")

    def script_values(self, env):
        code = ("import os,sys; sys.argv=['keystand-py','--help']; import importlib.machinery as m, importlib.util as u;"
                f"l=m.SourceFileLoader('k', {str(ROOT / 'keystand-py')!r}); s=u.spec_from_loader('k', l); k=u.module_from_spec(s);"
                "l.exec_module(k); print(k.PROFILE, k.feed_url(), k.dev_mode())")
        base = {k: v for k, v in os.environ.items() if not k.startswith(("KEYSTAND_", "KEYRACK_", "KEYGAL_"))}
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env={**base, **env}, timeout=60)
        return r.stdout.split(), r.stderr

    def test_profile_feed_dev(self):
        for prefix in ("KEYGAL_", "KEYRACK_", "KEYSTAND_"):
            got, err = self.script_values({prefix + "PROFILE": "p@example.com",
                                           prefix + "FEED_URL": "https://example.com/f.json", prefix + "DEV": "0"})
            self.assertEqual(got, ["p@example.com", "https://example.com/f.json", "False"], (prefix, err))
        got, err = self.script_values({"KEYSTAND_PROFILE": "new@example.com", "KEYRACK_PROFILE": "old@example.com",
                                       "KEYGAL_PROFILE": "oldest@example.com"})
        self.assertEqual(got[0], "new@example.com", err)

    def test_feed_default_and_issues_repo(self):
        got, err = self.script_values({})
        self.assertEqual(got[1], "https://indraneelk.github.io/keystand-recipes/v1/recipes.json", err)
        self.assertEqual(kg.ISSUES_REPO, "indraneelk/keystand")
        self.assertEqual(kg.CHECK_UA, "keystand/0.2")


class ProjectFileTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def test_lookup_order(self):
        root = Path(tempfile.mkdtemp(dir=self.home))
        self.assertEqual(compat.project_file(root).name, ".keystand.json")          # to create
        (root / ".keygal.json").write_text(json.dumps({"sinks": ["env"], "sink_options": {},
                                                       "sites": {"example": {"sinks": ["env"]}}}))
        self.assertEqual(compat.project_file(root).name, ".keygal.json")
        d = C.load_project(root)
        self.assertEqual((d["stores"], d["sites"]["example"]["stores"]), (["env"], ["env"]))
        (root / ".keyrack.json").write_text(json.dumps({"stores": ["keychain"]}))
        self.assertEqual(compat.project_file(root).name, ".keyrack.json")
        self.assertEqual(C.load_project(root)["stores"], ["keychain"])
        (root / ".keystand.json").write_text(json.dumps({"stores": ["env", "keychain"]}))
        self.assertEqual(C.load_project(root)["stores"], ["env", "keychain"])        # the new file wins

    def init_from(self, old_name, body):
        (Path(self.home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16}))
        root = Path(tempfile.mkdtemp(dir=self.home))
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / old_name).write_text(json.dumps(body))
        old = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        try:
            code, out, err = run_cmd(kg.cmd_init, path=str(root), yes=True, json=False)
        finally:
            C.platform_recovery = old
        self.assertEqual(code, 0, err)
        return root, out

    def test_init_writes_new_file_from_old(self):
        for old_name, body in ((".keyrack.json", {"version": 1, "stores": ["env"], "sites": {}}),
                               (".keygal.json", {"version": 1, "sinks": ["env"], "sites": {}})):
            with self.subTest(old=old_name):
                root, out = self.init_from(old_name, body)
                new = json.loads((root / ".keystand.json").read_text())
                self.assertEqual(new["stores"], ["env"])
                self.assertNotIn("sinks", new)
                self.assertIn(f"{old_name} is no longer read", out)
                self.assertTrue((root / old_name).exists())          # the user's file is left for them to remove

    def test_up_reads_old_project_file(self):
        root = Path(tempfile.mkdtemp(dir=self.home))
        (root / ".keyrack.json").write_text(json.dumps({"stores": ["env"], "sites": {}}))
        cwd = os.getcwd()
        os.chdir(root)
        try:
            code, out, err = run_cmd(kg.cmd_up, json=False, dry_run=True, new=False)
        finally:
            os.chdir(cwd)
        self.assertNotIn("no .keystand.json", out + err)
        self.assertIn("lists no sites", out + err)                   # it read the old file


class SchemaTest(unittest.TestCase):
    def test_schema_is_accepts_every_spelling(self):
        for old in ("keystand", "keyrack", "keygal"):
            self.assertTrue(compat.schema_is(f"{old}.result/1", "keystand.result/1"), old)
            self.assertTrue(compat.schema_is(f"{old}.result/1", "keyrack.result/1"), old)   # old callers
        self.assertFalse(compat.schema_is("keystand.result/2", "keystand.result/1"))
        self.assertFalse(compat.schema_is("other.result/1", "keystand.result/1"))
        self.assertFalse(compat.schema_is(None, "keystand.result/1"))
        self.assertEqual(compat.schema("result/1"), "keystand.result/1")

    def test_sites_json_old_schemas(self):
        from kgstores import siteprofiles as S
        for old in ("keygal", "keyrack"):
            d = S.normalize({"schema": f"{old}.sites/1", "profiles": {"a@example.com": {}},
                             "sites": {"example": [{"profile": "a@example.com", "state": "signed-in"}]}})
            self.assertEqual(d["schema"], "keystand.sites/1")
            self.assertIn("example", d["sites"])

    def test_written_schemas_are_new(self):
        from kgstores import flow as F, rotate as R, where as W
        self.assertEqual((F.SCHEMA, R.SCHEMA, W.SCHEMA), ("keystand.result/1", "keystand.rotate/1", "keystand.where/2"))

    def test_v2_gmail_step_old_and_new_names_lint(self):
        r = json.loads((ROOT / "recipes" / "openai.json").read_text())
        for name, seen in (("keystand.gmailCode", True), ("keyrack.gmailCode", True), ("other.gmailCode", False)):
            _, warns = kg.lint_recipe(dict(r, steps=[{"type": "customStep", "name": name}] + r["steps"]), "openai")
            self.assertEqual(any("gmailCode step runs" in w for w in warns), seen, name)


@contextlib.contextmanager
def old_spelling(module, name="keygal", folder="KeyGal"):
    """Write items the way a pre-rename build did: patch the marker names in base and in the adapter."""
    saved = {}
    vals = {"STORED_NAME": name, "MARKER": name, "FIELD_ID": f"{name}_id", "FIELD_SITE": f"{name}_site",
            "FIELD_PERMS": f"{name}_perms", "DEFAULT_FOLDER": folder}
    for mod in (B, module):
        for k, v in vals.items():
            if hasattr(mod, k):
                saved[(mod, k)] = getattr(mod, k)
                setattr(mod, k, v)
    try:
        yield
    finally:
        for (mod, k), v in saved.items():
            setattr(mod, k, v)


class StoreMarkerTest(unittest.TestCase):
    """Items written with the keygal (or keyrack) spelling are found, read, their perms read back, and deleted
    by the new code; new items carry only the keystand spelling."""
    STORES = ("op", "bw", "pass", "aws-sm", "gcp-sm", "azure-kv", "vault", "infisical", "secret-tool")
    META = {"op", "bw", "aws-sm", "gcp-sm", "vault", "infisical"}

    def setUp(self):
        self.home = fresh_home()
        self.rest = None

    def tearDown(self):
        if self.rest:
            self.rest.close()

    def open(self, name, **opts):
        o, env = dict(SPECS[name][0]), dict(SPECS[name][1])
        o.pop("vault", None) if name == "op" else None             # the default vault: KeyGal before, Keystand now
        if name == "vault":
            o["addr"] = self.rest.url
        if name == "infisical":
            o["domain"] = self.rest.url
        if name == "pass":
            (Path(self.home) / "pass").mkdir(exist_ok=True)
            (Path(self.home) / "pass" / ".gpg-id").write_text("fake\n")
            env["PASSWORD_STORE_DIR"] = str(Path(self.home) / "pass")
        return kgstores.make(name, {**o, **opts}, env=env, home=self.home)

    def module(self, name):
        return sys.modules[type(kgstores.make(name, dict(SPECS[name][0]), env=dict(SPECS[name][1]),
                                              home=self.home)).__module__]

    def write_old(self, name, old, ctx, value):
        s = self.open(name)
        if name == "secret-tool":
            return s.cli(["store", "--label=old"] + s.attrs(ctx.site, ctx.key_id, old), stdin=Secret(value))
        with old_spelling(self.module(name), old, "KeyGal" if old == "keygal" else "Keyrack"):
            s = self.open(name)
            return s.store(ctx, Secret(value))

    def roundtrip(self, name, old):
        self.home = fresh_home()
        if self.rest:
            self.rest.close()
        self.rest = FakeRest(vault_handler) if name == "vault" else FakeRest(infisical_handler) \
            if name == "infisical" else None
        value = "kgold_" + name.replace("-", "") + old + "Z9" * 12
        meta = "r2:read;bucket=media" if name in self.META else None
        ctx = ctx_for(value, meta=meta)
        self.write_old(name, old, ctx, value)
        s = self.open(name)
        found = s.find(Query("example"))
        self.assertEqual([p.get("key_id") for p in found], [ctx.key_id], found)
        ptr = found[0]
        self.assertEqual(s.read(ptr, ctx).reveal_str(), value)
        if meta:
            from kgstores.perms import decode, encode_b32
            self.assertIn(s.meta(ptr), (meta, encode_b32(*decode(meta))))   # aws/gcp keep base32 (decoded by flow)
        other = KeyCtx(key_id="0" * 12, site="example", var="EXAMPLE_API_KEY", sha256="0" * 64)
        if name not in ("secret-tool", "infisical"):
            with self.assertRaises(kgstores.StoreError):   # the marker alone is not enough: the id must match
                s.delete(ptr, other)
        self.assertEqual(s.delete(ptr, ctx), "deleted")
        self.assertEqual(s.find(Query("example")), [])

    def test_old_items_found_read_and_deleted(self):
        for name in self.STORES:
            for old in OLD:
                with self.subTest(store=name, spelling=old):
                    self.roundtrip(name, old)

    def test_new_items_use_keystand_names(self):
        self.assertEqual((B.STORED_NAME, B.MARKER, B.FIELD_ID, B.FIELD_SITE, B.FIELD_PERMS, B.DEFAULT_FOLDER),
                         ("keystand", "keystand", "keystand_id", "keystand_site", "keystand_perms", "Keystand"))
        self.assertEqual(B.item_name("example", "a" * 12), "keystand/example/" + "a" * 12)
        for n in ("keystand", "keyrack", "keygal"):
            self.assertEqual(B.parse_item_name(f"{n}/example/" + "a" * 12), ("example", "a" * 12))
        self.assertIsNone(B.parse_item_name("other/example/" + "a" * 12))
        self.assertTrue(all(B.is_marker(m) for m in ("keystand", "keyrack", "keygal")))
        self.assertFalse(B.is_marker("KeyStand") or B.is_marker(None))
        ctx = ctx_for("kgnew_" + "Q8" * 14, meta="r2:read;bucket=media")
        self.open("op").store(ctx, Secret("kgnew_" + "Q8" * 14))
        items = list(Fakes.store("op")["items"].values())
        self.assertEqual((items[0]["vault"], items[0]["tags"], items[0]["title"]),
                         ("Keystand", ["keystand"], f"keystand/example/{ctx.key_id}"))
        self.assertEqual({f["label"] for f in items[0]["fields"]},
                         {"credential", "keystand_id", "keystand_site", "keystand_perms"})

    def op_vaults(self, names):
        import json
        Fakes.reset()
        (Fakes.state / "op.json").write_text(json.dumps({"items": {}, "vaults": names}))

    def test_op_default_vault_must_exist(self):
        """op can't create vaults: with none configured, write to Keystand, else an old default that exists, else
        report not ready with the fix (and never create an item anywhere)."""
        ctx = ctx_for("kgnew_" + "Q8" * 14)
        for names, want in ((["Private", "Keystand", "KeyGal"], "Keystand"), (["Private", "Keyrack", "KeyGal"], "Keyrack"),
                            (["Private", "KeyGal"], "KeyGal")):
            with self.subTest(vaults=names):
                self.op_vaults(names)
                st = self.open("op").status()
                self.assertEqual((st.ready, st.detail), (True, f"signed in; vault {want}"))
                ptr = self.open("op").store(ctx, Secret("kgnew_" + "Q8" * 14))
                self.assertEqual(ptr["scope"]["vault"], want)
                self.assertEqual([i["vault"] for i in Fakes.store("op")["items"].values()], [want])
        self.op_vaults(["Private"])
        st = self.open("op").status()
        self.assertFalse(st.ready)
        self.assertIn("no vault named Keystand", st.detail)
        self.assertIn("create a vault named Keystand in 1Password, or set stores.op.vault", st.fix)
        with self.assertRaises(kgstores.StoreError) as cm:
            self.open("op").store(ctx, Secret("kgnew_" + "Q8" * 14))
        self.assertEqual(cm.exception.kind, "not_ready")
        self.assertEqual(Fakes.store("op")["items"], {})
        # a configured vault is used as is (its existence is op's to report)
        self.assertEqual(self.open("op", vault="Private").status().detail, "signed in; vault Private")
        # find with no vault configured skips default vaults that don't exist; only when every one fails is it an error
        self.op_vaults(["KeyGal"])
        self.assertEqual(self.open("op").find(Query("example")), [])
        self.op_vaults(["Private"])
        with self.assertRaises(kgstores.StoreError):
            self.open("op").find(Query("example"))

    def test_old_and_new_items_both_found(self):
        a, b = "kgold_" + "A1" * 14, "kgnew_" + "B2" * 14
        ca, cb = ctx_for(a), ctx_for(b)
        self.write_old("aws-sm", "keygal", ca, a)
        self.open("aws-sm").store(cb, Secret(b))
        self.assertEqual(sorted(p["key_id"] for p in self.open("aws-sm").find(Query("example"))),
                         sorted([ca.key_id, cb.key_id]))


class CloudflareLabelTest(unittest.TestCase):
    def test_creator_labels(self):
        from kgstores import cloudflare as CF
        self.assertEqual(CF.CREATOR_LABEL, "keystand-token-creator")
        self.assertEqual(set(CF.CREATOR_LABELS), {"keystand-token-creator", "keyrack-token-creator", "keygal-token-creator"})
        for lbl in CF.CREATOR_LABELS:
            self.assertFalse(CF.routes_to_api("cloudflare", None, lbl), lbl)   # old creators still run the browser recipe


class OldFieldNamesTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def test_config_sinks_read_as_stores(self):
        cfg = C.Config(self.home, data={"version": 1, "install_salt": "ab" * 16, "default": ["env", "op"],
                                        "sinks": {"op": {"vault": "Work"}},
                                        "sites": {"example": {"sinks": ["env"]}}})
        self.assertEqual(cfg.store_opts("op"), {"vault": "Work"})
        self.assertEqual(C.plan(cfg, "example").names()[-1], "env")
        with self.assertRaises(C.ConfigError):
            C.Config(self.home, data={"version": 1, "install_salt": "ab" * 16, "sinks": {}, "stores": {}})

    def test_ledger_sink_fields(self):
        f = Path(self.home) / "ledger.json"
        f.write_text(json.dumps([{"v": 2, "id": "a" * 12, "site": "example", "status": "active",
                                  "pointers": [{"sink": "keychain", "loc": "example:" + "a" * 12, "scope": {}, "at": ""}],
                                  "pending": [{"op": "store", "sink": "env", "error": "locked"}]}]))
        lg = Ledger(f)
        e = lg.load()[0]
        self.assertEqual((e["pointers"][0]["store"], e["pending"][0]["store"]), ("keychain", "env"))
        self.assertNotIn("sink", e["pointers"][0])
        with lg.edit():
            pass
        text = f.read_text()
        self.assertIn('"store": "keychain"', text)
        self.assertNotIn('"sink"', text)


class KgsinksShimTest(unittest.TestCase):
    def test_old_package_and_names(self):
        import kgstores
        import kgsinks
        from kgsinks import flow
        from kgsinks.base import SinkError
        self.assertIs(flow, kgstores.flow)
        self.assertIs(SinkError, kgstores.StoreError)
        self.assertIs(kgsinks.SINKS, kgstores.STORES)


if __name__ == "__main__":
    unittest.main()
