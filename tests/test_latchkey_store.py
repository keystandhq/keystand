"""The opt-in Latchkey store: the only store that puts a key on a command line, and only when the global
config says `allow_argv_secrets: true` (and lists it, being experimental). Fake `latchkey` CLI only."""
import json
import unittest
from pathlib import Path

from _kg import Fakes, fresh_home, kg  # noqa: F401

import kgstores
from kgstores import config as C
from kgstores import flow as F
from kgstores.base import Secret, StoreError

KEY = "sk-or-v1-" + "fake0" * 10


def cfg(home, **data):
    (Path(home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "00" * 16, **data}))
    return C.Config(home)


class LatchkeyStoreTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        self.proj = Path(self.home) / "proj"
        self.proj.mkdir()

    def tearDown(self):
        C.platform_recovery = self._rec

    def latchkey_calls(self):
        return Fakes.calls("latchkey")

    def test_refused_without_the_global_opt_in(self):
        c = cfg(self.home, stores={"latchkey": {}})
        with self.assertRaises(C.ConfigError) as x:
            C.plan(c, "openrouter", to="latchkey")
        self.assertIn("allow_argv_secrets", str(x.exception))
        # not listed (experimental) is refused too, even with the opt-in
        with self.assertRaises(C.ConfigError):
            C.plan(cfg(self.home, allow_argv_secrets=True), "openrouter", to="latchkey")
        # a project file can't turn it on
        (self.proj / ".keystand.json").write_text(json.dumps({"allow_argv_secrets": True}))
        with self.assertRaises(C.ConfigError):
            C.load_project(self.proj)

    def test_detect_only_until_allowed(self):
        st = kgstores.make("latchkey", {}, home=self.home).status()
        self.assertTrue(st.installed)
        self.assertFalse(st.ready)
        self.assertIn("allow_argv_secrets", st.fix)
        with self.assertRaises(StoreError) as x:
            kgstores.make("latchkey", {}, home=self.home).store(_ctx(), Secret(KEY))
        self.assertEqual(x.exception.kind, "refused")
        self.assertEqual([c for c in self.latchkey_calls() if "auth" in c["argv"]], [])
        # a user/project option can't smuggle the flag in either: Flow.store drops it
        fl = F.Flow(self.home, cfg=cfg(self.home, stores={"latchkey": {}}), env={})
        self.assertNotIn("_allow_argv", fl.open_store("latchkey", {"_allow_argv": True}).opts)

    def test_delivers_when_allowed_and_only_latchkey_sees_argv(self):
        c = cfg(self.home, allow_argv_secrets=True, stores={"latchkey": {"service": "openrouter"}})
        fl = F.Flow(self.home, cfg=c, env={})
        self.assertTrue(fl.open_store("latchkey").status().ready)
        r = fl.get("openrouter", var="OPENROUTER_API_KEY", env_file=self.proj / ".env", to="env,latchkey",
                   mint=lambda l: {"key": KEY}, label="l")
        self.assertEqual(r["status"], "ok", r)
        self.assertEqual([d["store"] for d in r["delivered"]], ["keychain", "env", "latchkey"])
        self.assertEqual(Fakes.store("latchkey"), {"openrouter": f"Authorization: Bearer {KEY}"})
        for call in Fakes.calls():
            if call["tool"] != "latchkey":
                self.assertNotIn(KEY, " ".join(call["argv"]))
            self.assertNotIn(KEY, json.dumps(call["env"]))
        self.assertNotIn(KEY, json.dumps(r))
        self.assertNotIn(KEY, kg.LEDGER.read_text() if kg.LEDGER.exists() else "")
        e = F.Ledger(self.home / "ledger.json").load()[0]
        self.assertIn({"store": "latchkey", "loc": "latchkey:openrouter"}, [{k: p[k] for k in ("store", "loc")} for p in e["pointers"]])
        deleted, pending = fl.cleanup(e["id"])
        self.assertNotIn("latchkey", [p["store"] for p in pending])
        how = next(d["result"] for d in deleted if d["store"] == "latchkey")
        self.assertIn("left in Latchkey", how)
        self.assertIn("latchkey auth clear openrouter", how)

    def test_unknown_service_says_how_to_fix(self):
        # real latchkey 3.30: `auth set` refuses services that aren't built in or registered
        s = kgstores.make("latchkey", {"_allow_argv": True}, home=self.home)
        from kgstores.base import KeyCtx
        k = Secret(KEY)
        ctx = KeyCtx(key_id=k.sha256()[:12], site="openai", var="OPENAI_API_KEY", sha256=k.sha256())
        with self.assertRaises(StoreError) as x:
            s.store(ctx, k)
        self.assertEqual(x.exception.kind, "unsupported")
        self.assertIn("services register", x.exception.fix)
        self.assertNotIn(KEY, str(x.exception))

    def test_forwards_only_its_own_store_env(self):
        s = kgstores.make("latchkey", {"_allow_argv": True}, env={"LATCHKEY_DIRECTORY": "/tmp/x",
                         "LATCHKEY_ENCRYPTION_KEY": "k", "LATCHKEY_GATEWAY": "y"}, home=self.home)
        self.assertEqual(sorted(s.child_env()), ["LATCHKEY_DIRECTORY", "LATCHKEY_ENCRYPTION_KEY"])

    def test_tool_output_is_redacted(self):
        Fakes.scenario({"latchkey": {"mode": "leak"}})
        s = kgstores.make("latchkey", {"_allow_argv": True}, home=self.home)
        with self.assertRaises(StoreError) as x:
            s.store(_ctx(), Secret(KEY))
        self.assertNotIn(KEY, str(x.exception))
        self.assertNotIn(KEY[-12:], str(x.exception))

    def test_other_stores_still_cannot_use_argv(self):
        s = kgstores.make("fly", {"app": "app", "_allow_argv": True}, home=self.home)
        with self.assertRaises(StoreError) as x:
            s.cli(["secrets", "set", KEY], secrets=(Secret(KEY),), argv_secret_ok=True)
        self.assertEqual(x.exception.kind, "refused")


def _ctx():
    from kgstores.base import KeyCtx
    s = Secret(KEY)
    return KeyCtx(key_id=s.sha256()[:12], site="openrouter", var="OPENROUTER_API_KEY", sha256=s.sha256())


if __name__ == "__main__":
    unittest.main()
