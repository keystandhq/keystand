"""The KeyGal -> Keyrack and sink -> store renames: an existing install keeps working.

Data dir move (~/.keygal -> ~/.keyrack + symlink), the Keychain service fallback, the fingerprint salt,
old helper headers, the `keygal` command, old env vars, old config/project/ledger field names, the `sinks`
command and the kgsinks package. Everything runs in temp folders (the real HOME is never touched) and
against the fake `security` CLI."""
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from _kg import ROOT, Fakes, Server, fresh_home, kg
from test_init_up import run as run_cmd

from kgstores import compat, config as C, fingerprint as FP
from kgstores.base import KeyCtx, Secret
from kgstores.keychain import KeychainStore
from kgstores.ledger import Ledger

KEY = "kgtest" + "R7" * 15
SHA = Secret(KEY).sha256()


class HomeMigrationTest(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="keyrack-mig-"))

    def test_moves_old_dir_and_leaves_a_symlink(self):
        old = self.base / ".keygal"
        (old / "recipes").mkdir(parents=True)
        (old / "ledger.json").write_text("[]\n")
        ino = os.stat(old).st_ino
        got = compat.migrate_home(self.base)
        new = self.base / ".keyrack"
        self.assertEqual(got, new)
        self.assertTrue(new.is_dir() and not new.is_symlink())
        self.assertEqual(os.stat(new).st_ino, ino)                   # renamed, not copied
        self.assertTrue(old.is_symlink())
        self.assertEqual(os.readlink(old), ".keyrack")              # relative: survives a moved home
        self.assertEqual((old / "ledger.json").read_text(), "[]\n")  # old tools still find their files
        (old / "recipes" / "x.json").write_text("{}")               # and write through to the new place
        self.assertTrue((new / "recipes" / "x.json").exists())
        self.assertEqual(compat.migrate_home(self.base), new)       # idempotent

    def test_no_old_dir_creates_nothing(self):
        self.assertEqual(compat.migrate_home(self.base), self.base / ".keyrack")
        self.assertEqual(list(self.base.iterdir()), [])

    def test_both_exist_leaves_both(self):
        (self.base / ".keygal").mkdir()
        (self.base / ".keyrack").mkdir()
        self.assertEqual(compat.migrate_home(self.base), self.base / ".keyrack")
        self.assertFalse((self.base / ".keygal").is_symlink())

    def test_cli_first_run_migrates_temp_home(self):
        home = self.base
        (home / ".keygal").mkdir()
        (home / ".keygal" / "config.json").write_text(json.dumps(
            {"version": 1, "install_salt": "ab" * 16, "sinks": {"op": {"vault": "Work"}}}))
        env = {**os.environ, "HOME": str(home)}
        r = subprocess.run([sys.executable, str(ROOT / "keyrack"), "stores", "--json"], capture_output=True, text=True,
                           env=env, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["schema"], "keyrack.stores/1")
        self.assertTrue((home / ".keyrack" / "config.json").exists())
        self.assertTrue((home / ".keygal").is_symlink())
        # the old "sinks" key was read, not rewritten
        self.assertIn('"sinks"', (home / ".keyrack" / "config.json").read_text())


class KeychainFallbackTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self.ctx = KeyCtx(key_id=SHA[:12], site="example", var="EXAMPLE_API_KEY", sha256=SHA)

    def test_old_service_items_are_read_found_and_deleted(self):
        old = KeychainStore({"service": "keygal"}).store(self.ctx, Secret(KEY))    # a pre-rename key
        self.assertIn(f"keygal|example:{SHA[:12]}", Fakes.store("security")["items"])
        kc = KeychainStore({})                                       # the new default
        self.assertEqual(kc.service(), "keyrack")
        ptr = {**old, "scope": {}}                                   # even without the pointer's service
        self.assertEqual(kc.read(ptr, self.ctx).reveal_str(), KEY)
        self.assertTrue(kc.exists("example", SHA[:12]))
        self.assertEqual(kc.delete(ptr, self.ctx), "deleted")
        self.assertEqual(Fakes.store("security")["items"], {})
        self.assertEqual(kc.delete(ptr, self.ctx), "absent")

    def test_new_items_go_to_keyrack_only(self):
        p = KeychainStore({}).store(self.ctx, Secret(KEY))
        self.assertEqual(p["scope"], {"service": "keyrack"})
        self.assertEqual(list(Fakes.store("security")["items"]), [f"keyrack|example:{SHA[:12]}"])

    def test_old_pointer_scope_reads_old_service(self):
        KeychainStore({"service": "keygal"}).store(self.ctx, Secret(KEY))
        from kgstores import flow as F
        fl = F.Flow(self.home, self.home / "ledger.json", cfg=C.Config(self.home, data={"version": 1, "install_salt": "ab" * 16}))
        s = fl.open_store("keychain", scope={"service": "keygal"})
        self.assertEqual(s.read({"store": "keychain", "loc": f"example:{SHA[:12]}", "scope": {"service": "keygal"}},
                                self.ctx).reveal_str(), KEY)


class SaltFallbackTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def test_existing_old_salt_is_kept_and_copied(self):
        salt = os.urandom(32)
        cmd = (f'add-generic-password -U -s "keygal-fingerprint" -a "salt:install" -l "keygal fingerprint salt" '
               f'-j "keygal:salt" -X {salt.hex().encode().hex()}\n').encode()
        subprocess.run(["security", "-i"], input=cmd, check=True)
        got = FP.SaltStore(self.home, backend="keychain").get()
        self.assertEqual(got, salt)                                  # no new salt: old fingerprints still match
        items = Fakes.store("security")["items"]
        self.assertEqual(bytes.fromhex(items["keyrack-fingerprint|salt:install"]["value"]), salt)
        self.assertIn("keygal-fingerprint|salt:install", items)      # the old item is left alone
        self.assertEqual(FP.SaltStore(self.home, backend="keychain").get(), salt)

    def test_secret_tool_old_salt(self):
        salt = os.urandom(32)
        subprocess.run(["secret-tool", "store", "--label=x", "service", "keygal-fingerprint", "account", "salt:install"],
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

    def test_both_header_names_accepted(self):
        with Server() as srv:
            self.assertEqual(self.req(srv, "/health", {"X-Keyrack": "1"}), 200)
            self.assertEqual(self.req(srv, "/health", {"X-KeyGal": "1"}), 200)   # an extension not reloaded yet
            self.assertEqual(self.req(srv, "/health", {}), 403)
            self.assertEqual(self.req(srv, "/health", {"X-Keyrack": "0"}), 403)

    def test_old_profile_and_engine_headers(self):
        h = types.SimpleNamespace(get={"X-KeyGal-Profile": "old@example.com", "X-KeyGal-Engine": "5"}.get)
        self.assertEqual(kg._hdr(h, "Profile"), "old@example.com")
        self.assertEqual(kg._hdr(h, "Engine"), "5")
        h = types.SimpleNamespace(get={"X-Keyrack-Profile": "new@example.com", "X-KeyGal-Profile": "x"}.get)
        self.assertEqual(kg._hdr(h, "Profile"), "new@example.com")


class CommandAliasTest(unittest.TestCase):
    def cli(self, name, *args):
        return subprocess.run([sys.executable, str(ROOT / name), *args], capture_output=True, text=True, timeout=60)

    def test_keygal_entry_is_identical(self):
        self.assertTrue((ROOT / "keygal").is_symlink())
        new, old = self.cli("keyrack", "stores", "--json"), self.cli("keygal", "stores", "--json")
        self.assertEqual((old.returncode, old.stdout), (new.returncode, new.stdout))
        self.assertEqual(json.loads(old.stdout)["schema"], "keyrack.stores/1")
        self.assertIn("usage: keyrack", self.cli("keygal", "--help").stdout)

    def test_sinks_is_a_hidden_alias(self):
        r = self.cli("keyrack", "sinks", "--json")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["schema"], "keyrack.stores/1")
        self.assertNotIn("sinks", self.cli("keyrack", "--help").stdout)


class EnvTest(unittest.TestCase):
    def tearDown(self):
        for k in ("KEYRACK_X_TEST", "KEYGAL_X_TEST"):
            os.environ.pop(k, None)

    def test_old_env_names_honoured_new_win(self):
        self.assertIsNone(compat.env("X_TEST"))
        os.environ["KEYGAL_X_TEST"] = "old"
        self.assertEqual(compat.env("X_TEST"), "old")
        os.environ["KEYRACK_X_TEST"] = "new"
        self.assertEqual(compat.env("X_TEST"), "new")

    def test_profile_feed_dev(self):
        code = ("import os,sys; sys.argv=['keyrack','--help']; import importlib.machinery as m, importlib.util as u;"
                f"l=m.SourceFileLoader('k', {str(ROOT / 'keyrack')!r}); s=u.spec_from_loader('k', l); k=u.module_from_spec(s);"
                "l.exec_module(k); print(k.PROFILE, k.feed_url(), k.dev_mode())")
        env = {**os.environ, "KEYGAL_PROFILE": "p@example.com", "KEYGAL_FEED_URL": "https://example.com/f.json",
               "KEYGAL_DEV": "0"}
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(r.stdout.split(), ["p@example.com", "https://example.com/f.json", "False"], r.stderr)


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

    def test_project_files(self):
        root = Path(tempfile.mkdtemp(dir=self.home))
        (root / ".keygal.json").write_text(json.dumps({"sinks": ["env"], "sink_options": {},
                                                       "sites": {"example": {"sinks": ["env"]}}}))
        self.assertEqual(compat.project_file(root).name, ".keygal.json")
        d = C.load_project(root)
        self.assertEqual((d["stores"], d["sites"]["example"]["stores"]), (["env"], ["env"]))
        (root / ".keyrack.json").write_text(json.dumps({"stores": ["keychain"]}))
        self.assertEqual(C.load_project(root)["stores"], ["keychain"])   # the new file wins

    def test_init_writes_new_file_from_old(self):
        (Path(self.home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16}))
        root = Path(tempfile.mkdtemp(dir=self.home))
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / ".keygal.json").write_text(json.dumps({"version": 1, "sinks": ["env"], "sites": {}}))
        old = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        try:
            code, out, err = run_cmd(kg.cmd_init, path=str(root), yes=True, json=False)
        finally:
            C.platform_recovery = old
        self.assertEqual(code, 0, err)
        new = json.loads((root / ".keyrack.json").read_text())
        self.assertEqual(new["stores"], ["env"])
        self.assertNotIn("sinks", new)
        self.assertIn(".keygal.json is no longer read", out)
        self.assertTrue((root / ".keygal.json").exists())            # the user's file is left for them to remove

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

    def test_sites_json_old_schema(self):
        from kgstores import siteprofiles as S
        d = S.normalize({"schema": "keygal.sites/1", "profiles": {}, "sites": {}})
        self.assertEqual(d["schema"], "keyrack.sites/1")
        self.assertTrue(compat.schema_is("keygal.result/1", "keyrack.result/1"))
        self.assertFalse(compat.schema_is("other.result/1", "keyrack.result/1"))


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
