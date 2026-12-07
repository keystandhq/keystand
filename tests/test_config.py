"""Config: precedence, what a project file may and may not do, --to parsing, salt, project ids."""
import json
import os
import unittest
from pathlib import Path

from _kg import fresh_home, kg  # noqa: F401

from kgstores import config as C
from kgstores import registry


def cfg(home, data=None):
    if data is not None:
        d = {"version": 1, "install_salt": "00" * 16, **data}
        (Path(home) / "config.json").write_text(json.dumps(d))
    return C.Config(home)


class PrecedenceTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"

    def tearDown(self):
        C.platform_recovery = self._rec

    def test_builtin_default_is_todays_behaviour(self):
        pl = C.plan(cfg(self.home), "virlo")
        self.assertEqual(pl.names(), ["keychain", "env"])
        self.assertEqual((pl.source, pl.recovery), ("builtin", "keychain"))

    def test_matrix(self):
        c = cfg(self.home, {"default": ["env", "op"], "sites": {"virlo": {"stores": ["env", "doppler"]}},
                            "stores": {"op": {"vault": "Dev"}, "gh-secret": {}}})
        self.assertEqual(C.plan(c, "other").names(), ["keychain", "env", "op"])
        self.assertEqual(C.plan(c, "other").opts("op"), {"vault": "Dev"})
        self.assertEqual(C.plan(c, "virlo").source, "global-site")
        self.assertEqual(C.plan(c, "virlo").names(), ["keychain", "env", "doppler"])
        proj = {"stores": ["env", "op"], "sites": {"virlo": {"stores": ["env"]}}}
        self.assertEqual(C.plan(c, "virlo", project=proj).names(), ["keychain", "env"])
        self.assertEqual(C.plan(c, "other", project=proj).names(), ["keychain", "env", "op"])
        cli = C.plan(c, "virlo", to="op:vault=Work,gh-secret:repo=me/app", project=proj)
        self.assertEqual((cli.source, cli.names()), ("cli", ["keychain", "op", "gh-secret"]))
        self.assertEqual(cli.opts("op"), {"vault": "Work"})
        self.assertEqual(cli.opts("gh-secret"), {"repo": "me/app"})

    def test_env_vars_cannot_redirect(self):
        names = [p + n for p in ("KEYSTAND_", "KEYRACK_", "KEYGAL_") for n in ("STORES", "TO")]
        for n in names:
            os.environ[n] = "op"
        try:
            self.assertEqual(C.plan(cfg(self.home), "virlo").names(), ["keychain", "env"])
        finally:
            for n in names:
                os.environ.pop(n)

    def test_project_cannot_add_stores_or_endpoints(self):
        c = cfg(self.home, {"stores": {"vault": {"addr": "https://vault.example.com"}}})
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", project={"stores": ["op"]})          # op isn't enabled globally
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", project={"stores": ["vault"], "store_options": {"vault": {"addr": "https://evil.example.com"}}})
        (Path(self.home) / "p").mkdir()
        for bad in ({"stores_def": {}}, {"bin": "/tmp/x"}, {"forward_env": ["X"]}, {"allow_argv_secrets": True},
                    {"recovery": "op"}):
            (Path(self.home) / "p" / ".keystand.json").write_text(json.dumps(bad))
            with self.assertRaises(C.ConfigError):
                C.load_project(Path(self.home) / "p")
        ok = C.plan(c, "x", project={"stores": ["vault"], "store_options": {"vault": {"mount": "kv"}}})
        self.assertEqual(ok.opts("vault")["mount"], "kv")

    def test_inline_options_allowlisted(self):
        c = cfg(self.home)
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", to="vault:addr=https://evil.example.com")
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", to="op:account=someone")       # global-only option
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", to="op:vault=bad;name")
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", to="authsome")                  # detect-only
        with self.assertRaises(C.ConfigError):
            C.plan(c, "x", to="webhook")                   # no such store, ever

    def test_experimental_needs_global_listing(self):
        with self.assertRaises(C.ConfigError) as e:
            C.plan(cfg(self.home), "x", to="azure-kv:vault=kv")
        self.assertIn("experimental", str(e.exception))
        c = cfg(self.home, {"stores": {"azure-kv": {"vault": "kv"}}})
        self.assertEqual(C.plan(c, "x", to="azure-kv").names(), ["keychain", "azure-kv"])

    def test_argv_stores_gated(self):
        from kgstores.base import Caps, Store

        class ArgvStore(Store):
            name, caps = "argvtest", Caps(argv_secret=True)
        registry.STORES["argvtest"] = ArgvStore
        try:
            with self.assertRaises(C.ConfigError):
                C.plan(cfg(self.home), "x", to="argvtest")
            c = cfg(self.home, {"allow_argv_secrets": True})
            self.assertIn("argvtest", C.plan(c, "x", to="argvtest").names())
        finally:
            del registry.STORES["argvtest"]

    def test_parse_to(self):
        self.assertEqual(C.parse_to("env,op:vault=Work,account=x,gh-secret:repo=me/app"),
                         [("env", {}), ("op", {"vault": "Work", "account": "x"}), ("gh-secret", {"repo": "me/app"})])
        for bad in ("", "vault=x", "op:novalue"):
            with self.assertRaises(C.ConfigError):
                C.parse_to(bad)

    def test_product_name_aliases(self):
        # the website says `--to 1password`: product names map to the store's own name, in --to and config lists
        self.assertEqual(C.parse_to("1password:vault=Work,Bitwarden,1Password"),
                         [("op", {"vault": "Work"}), ("bw", {}), ("op", {})])
        self.assertEqual(C.parse_to("onepassword"), [("op", {})])
        self.assertEqual(C.canonical_store("env"), "env")
        self.assertEqual(C.plan(cfg(self.home), "x", to="1password").names()[-1], "op")
        with self.assertRaises(C.ConfigError):   # still one store: listed twice under two names
            C.plan(cfg(self.home), "x", to="op,1password")

    def test_global_config_validation(self):
        for bad in ({"stores": {"webhook": {}}}, {"stores": {"op": {"forward_env": ["PATH"]}}},
                    {"stores": {"op": {"bin": "relative/op"}}}, {"stores": {"op": {"nope": 1}}},
                    {"unknown_key": 1}, {"recovery": "gh-secret"}, {"stores": {"vault": {"addr": "http://evil.example.com"}}}):
            with self.assertRaises(C.ConfigError, msg=bad):
                cfg(self.home, bad)
        c = cfg(self.home, {"stores": {"op": {"forward_env": ["OP_SERVICE_ACCOUNT_TOKEN"], "bin": "/opt/op"}}})
        self.assertEqual(c.forward_env("op"), ["OP_SERVICE_ACCOUNT_TOKEN"])
        self.assertEqual(c.store_opts("op"), {"_bin": "/opt/op"})

    def test_salt_created_0600_and_project_id(self):
        c = C.Config(self.home)
        self.assertEqual(os.stat(c.path).st_mode & 0o777, 0o600)
        self.assertEqual(len(c.salt), 32)
        pid = c.project_id(self.home)
        self.assertRegex(pid, r"^p-[0-9a-f]{8}$")
        self.assertEqual(pid, C.Config(self.home).project_id(self.home))   # stable
        self.assertNotIn(str(self.home), pid)
        (Path(self.home) / "x").mkdir()
        other = C.Config(Path(self.home) / "x")
        self.assertNotEqual(other.project_id(self.home), pid)              # salted per install

    def test_project_root_is_git_root(self):
        root = Path(self.home) / "repo"
        (root / ".git").mkdir(parents=True)
        (root / "a" / "b").mkdir(parents=True)
        self.assertEqual(C.project_root(root / "a" / "b"), root.resolve())


if __name__ == "__main__":
    unittest.main()
