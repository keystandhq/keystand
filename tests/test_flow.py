"""get / revoke / sync over real adapters and fake CLIs (no browser, no network, no real vaults)."""
import json
import os
import subprocess
import unittest
import uuid
from pathlib import Path

from _kg import Fakes, fresh_home, kg

from kgstores import config as C
from kgstores import flow as F
from kgstores.base import Secret

KEY = "ex_" + uuid.uuid4().hex + "+/=Ab" + "z" * 40


def write_cfg(home, data):
    (Path(home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16, **data}))


class Base(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        self.proj = Path(self.home) / "proj"
        self.proj.mkdir()
        subprocess.run(["git", "init", "-q", str(self.proj)], check=True)
        self.env = self.proj / ".env"
        self.minted = []

    def tearDown(self):
        C.platform_recovery = self._rec

    def flow(self, **kw):
        return F.Flow(self.home, self.home / "ledger.json", env={}, **kw)

    def mint(self, key=KEY, **extra):
        def m(label):
            ledger = json.loads((Path(self.home) / "ledger.json").read_text())
            assert any(e["status"] == "pending" for e in ledger), "pending row must exist before the mint"
            self.minted.append(label)
            return {"key": key, "account": "user@example.com", **extra}
        return m

    def get(self, fl=None, **kw):
        fl = fl or self.flow()
        args = dict(var="EXAMPLE_API_KEY", env_file=self.env, recipe=None, check=None, mint=self.mint(),
                    label="keygal-proj-2026-12-04", prefix="ex_")
        args.update(kw)
        return fl.get("example", **args)

    def ledger(self):
        return json.loads((Path(self.home) / "ledger.json").read_text())

    def assert_no_secret_or_path(self, *objs):
        for o in objs:
            text = json.dumps(o)
            self.assertNotIn(KEY, text)
            self.assertNotIn(KEY[3:20], text)
            self.assertNotIn(str(self.home), text)
            self.assertNotIn("/Users/", text)
            self.assertNotIn("/home/", text)


class DefaultBehaviourTest(Base):
    def test_mint_writes_env_and_keychain_like_before(self):
        r = self.get()
        self.assertEqual((r["status"], r["action"], r["exit"]), ("ok", "minted", 0))
        self.assertEqual(len(self.minted), 1)
        self.assertEqual(self.env.read_text(), f"EXAMPLE_API_KEY={KEY}\n")
        self.assertEqual(os.stat(self.env).st_mode & 0o777, 0o600)
        self.assertIn(".env", (self.proj / ".gitignore").read_text())
        e = self.ledger()[0]
        self.assertEqual(e["id"], kg.key_sha(KEY)[:12])
        self.assertEqual([p["store"] for p in e["pointers"]], ["keychain", "env"])
        self.assertEqual(e["pointers"][0]["loc"], f"example:{e['id']}")
        self.assertTrue(e["pointers"][0].get("verified"))
        items = Fakes.store("security")["items"]
        self.assertEqual(items[f"keygal|example:{e['id']}"]["value"], KEY)
        self.assertEqual(items[f"keygal|example:{e['id']}"]["comment"], f"keygal:{e['id']}")
        self.assert_no_secret_or_path(e, r)
        for c in Fakes.calls():
            self.assertNotIn(KEY, " ".join(c["argv"]))
            self.assertNotIn(KEY, json.dumps(c["env"]))

    def test_reuse_does_not_mint_again(self):
        self.get()
        self.env.unlink()
        r = self.get()
        self.assertEqual((r["action"], len(self.minted)), ("reused", 1))
        self.assertIn(KEY, self.env.read_text())

    def test_reuse_skips_invalid_key(self):
        self.get()
        r = self.get(check=lambda recipe, key: False, mint=self.mint("ex_" + "b" * 40))
        self.assertEqual(r["action"], "minted")
        statuses = sorted(e["status"] for e in self.ledger())
        self.assertEqual(statuses, ["active", "invalid"])

    def test_other_env_lines_kept_and_atomic(self):
        self.env.write_text("OTHER=1\n# comment\nEXAMPLE_API_KEY=old\n")
        os.chmod(self.env, 0o644)
        self.get()
        self.assertEqual(self.env.read_text(), f"OTHER=1\n# comment\nEXAMPLE_API_KEY={KEY}\n")
        self.assertEqual(os.stat(self.env).st_mode & 0o777, 0o600)
        self.assertEqual([f.name for f in self.proj.iterdir() if "keygal" in f.name], [])

    def test_tracked_env_refused(self):
        self.env.write_text("X=1\n")
        subprocess.run(["git", "-C", str(self.proj), "add", "-f", ".env"], check=True)
        r = self.get()
        self.assertEqual(r["status"], "partial")
        self.assertEqual(r["pending"][0]["store"], "env")
        self.assertNotIn(KEY, self.env.read_text())

    def test_env_symlink_refused(self):
        target = self.proj / "elsewhere"
        target.write_text("")
        self.env.symlink_to(target)
        r = self.get()
        self.assertEqual(r["pending"][0]["store"], "env")
        self.assertEqual(target.read_text(), "")


    def test_env_in_subfolder_pointer_has_no_path(self):
        sub = self.proj / "apps" / "web"
        sub.mkdir(parents=True)
        self.env = sub / ".env.local"
        r = self.get()
        e = self.ledger()[0]
        ptr = next(p for p in e["pointers"] if p["store"] == "env")
        self.assertIn("file_h", ptr["scope"])
        self.assert_no_secret_or_path(e)
        self.assertNotIn("apps", json.dumps(e))
        pj = F.Project.at(C.Config(self.home), start=self.proj)
        self.flow().cleanup(r["key_id"], pj)
        self.assertNotIn("EXAMPLE_API_KEY", self.env.read_text())


class RecoveryTest(Base):
    def test_no_recovery_store_refuses_to_mint(self):
        C.platform_recovery = lambda: None
        r = self.get()
        self.assertEqual((r["status"], r["exit"]), ("needs_human", 2))
        self.assertIn("recovery store", r["human"]["action"])
        self.assertEqual(self.minted, [])
        self.assertFalse((Path(self.home) / "ledger.json").exists() and self.ledger())

    def test_locked_recovery_store_refuses(self):
        Fakes.scenario({"security": {"mode": "locked"}})
        r = self.get()
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("Recovery store unavailable", r["human"]["action"])
        self.assertEqual(self.minted, [])

    def test_not_ready_target_refuses_before_mint(self):
        Fakes.scenario({"op": {"mode": "logged_out"}})
        r = self.get(to="env,op")
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("op:", r["human"]["action"])
        self.assertEqual(self.minted, [])

    def test_mint_failure_before_mint_step_drops_pending_row(self):
        def boom(label):
            raise F.MintFailed(502, {"error": "login needed"}, maybe_minted=False)
        with self.assertRaises(F.MintFailed):
            self.get(mint=boom)
        self.assertEqual(self.ledger(), [])

    def test_mint_failure_after_click_keeps_row_and_sync_flags_it(self):
        def boom(label):
            raise F.MintFailed(504, {"error": "timeout"}, maybe_minted=True)
        with self.assertRaises(F.MintFailed):
            self.get(mint=boom)
        self.assertEqual(self.ledger()[0]["status"], "pending")
        r = self.flow().sync(F.Project())
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("interrupted", r["human"]["action"])


class FanOutTest(Base):
    def test_partial_failure_goes_pending_then_sync(self):
        Fakes.scenario({"op": {"mode": "locked", "match": "item create"}})
        r = self.get(to="env,op,gh-secret:repo=me/app")
        self.assertEqual((r["status"], r["exit"]), ("partial", 3))
        self.assertEqual([p["store"] for p in r["pending"]], ["op"])
        self.assertEqual([d["store"] for d in r["delivered"]], ["keychain", "env", "gh-secret"])
        e = self.ledger()[0]
        self.assertEqual([x["store"] for x in e["pending"]], ["op"])
        self.assertEqual(Fakes.store("gh")["secrets"]["me/app|EXAMPLE_API_KEY"]["value"], KEY)
        self.assert_no_secret_or_path(e, r)
        Fakes.scenario({})
        s = self.flow().sync(F.Project.at(C.Config(self.home), start=self.proj))
        self.assertEqual(s["status"], "ok")
        e = self.ledger()[0]
        self.assertEqual(e["pending"], [])
        self.assertIn("op", [p["store"] for p in e["pointers"]])
        self.assertEqual(len(self.minted), 1)  # never re-minted

    def test_reuse_promotes_to_new_store(self):
        self.get()
        r = self.get(to="env,op:vault=Work")
        self.assertEqual((r["action"], len(self.minted)), ("reused", 1))
        self.assertIn("op", [p["store"] for p in self.ledger()[0]["pointers"]])
        ptr = next(p for p in self.ledger()[0]["pointers"] if p["store"] == "op")
        self.assertEqual(ptr["scope"]["vault"], "Work")

    def test_reuse_to_another_vault_stores_again(self):
        self.get(to="env,op:vault=Work")
        self.get(to="env,op:vault=Home")
        vaults = sorted(p["scope"]["vault"] for p in self.ledger()[0]["pointers"] if p["store"] == "op")
        self.assertEqual(vaults, ["Home", "Work"])
        self.get(to="env,op:vault=Home")
        self.assertEqual(len(Fakes.store("op")["items"]), 2)
        self.assertEqual(len(self.minted), 1)

    def test_reuse_blocked_when_store_locked_no_duplicate_mint(self):
        self.get()
        Fakes.scenario({"security": {"mode": "locked", "match": "find-generic-password"}})
        r = self.get(to="keychain")
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("won't mint a duplicate", r["human"]["action"])
        self.assertEqual(len(self.minted), 1)

    def test_adopt_from_vault_find(self):
        from kgstores.op import OpStore
        from kgstores.base import KeyCtx
        sha = kg.key_sha(KEY)
        OpStore({"vault": "KeyGal"}).store(KeyCtx(key_id=sha[:12], site="example", var="EXAMPLE_API_KEY", sha256=sha), Secret(KEY))
        write_cfg(self.home, {"reuse_from": ["op"]})
        r = self.get()
        self.assertEqual((r["action"], self.minted), ("adopted", []))
        e = self.ledger()[0]
        self.assertEqual(e["source"], "adopted:op")
        self.assertEqual(sorted(p["store"] for p in e["pointers"]), ["env", "keychain", "op"])

    def test_adopt_refuses_mismatched_id(self):
        from kgstores.op import OpStore
        from kgstores.base import KeyCtx
        OpStore({"vault": "KeyGal"}).store(KeyCtx(key_id="0" * 12, site="example", var="EXAMPLE_API_KEY", sha256="x"), Secret(KEY))
        write_cfg(self.home, {"reuse_from": ["op"]})
        r = self.get()
        self.assertEqual(r["action"], "minted")


class RevokeTest(Base):
    def setUp(self):
        super().setUp()
        self.r = self.get(to="env,op,gh-secret:repo=me/app")
        self.eid = self.r["key_id"]
        self.pj = F.Project.at(C.Config(self.home), start=self.proj)

    def test_cleanup_deletes_everything_recovery_last(self):
        deleted, pending = self.flow().cleanup(self.eid, self.pj)
        self.assertEqual(pending, [])
        self.assertEqual(deleted[-1]["store"], "keychain")
        self.assertEqual(self.ledger()[0]["status"], "revoked")
        self.assertEqual(self.ledger()[0]["pointers"], [])
        self.assertNotIn("EXAMPLE_API_KEY", self.env.read_text())
        self.assertEqual(Fakes.store("security")["items"], {})
        self.assertEqual(Fakes.store("op")["items"], {})
        self.assertEqual(Fakes.store("gh")["secrets"], {})

    def test_partial_failure_recorded_then_sync(self):
        Fakes.scenario({"op": {"mode": "error", "match": "item delete"}})
        deleted, pending = self.flow().cleanup(self.eid, self.pj)
        self.assertEqual([p["store"] for p in pending], ["op"])
        e = self.ledger()[0]
        self.assertEqual([p["store"] for p in e["pointers"]], ["op"])
        self.assertEqual(e["pending"][0]["op"], "delete")
        Fakes.scenario({})
        s = self.flow().sync(self.pj)
        self.assertEqual(s["status"], "ok")
        self.assertEqual(self.ledger()[0]["pointers"], [])

    def test_env_line_kept_if_value_changed(self):
        self.env.write_text("EXAMPLE_API_KEY=someone-elses-value\n")
        deleted, _ = self.flow().cleanup(self.eid, self.pj)
        self.assertIn("someone-elses-value", self.env.read_text())
        self.assertEqual(next(d for d in deleted if d["store"] == "env")["result"], "absent")

    def test_env_unreachable_from_other_project(self):
        other = F.Project.at(C.Config(self.home), start=self.home)
        _, pending = self.flow().cleanup(self.eid, other)
        self.assertEqual([p["store"] for p in pending], ["env"])
        self.assertIn("EXAMPLE_API_KEY", self.env.read_text())

    def test_untagged_vault_item_left_alone(self):
        d = Fakes.store("op")
        for it in d["items"].values():
            it["tags"] = []
        (Fakes.state / "op.json").write_text(json.dumps(d))
        _, pending = self.flow().cleanup(self.eid, self.pj)
        self.assertEqual(pending[0]["error"], "refused")
        self.assertEqual(len(Fakes.store("op")["items"]), 1)

    def test_write_only_superseded_by_newer_key_not_deleted(self):
        r2 = self.get(to="gh-secret:repo=me/app", new=True, mint=self.mint("ex_" + "c" * 40))
        self.assertEqual(r2["action"], "minted")
        deleted, _ = self.flow().cleanup(self.eid, self.pj)
        self.assertEqual(next(d for d in deleted if d["store"] == "gh-secret")["result"], "superseded")
        self.assertIn("me/app|EXAMPLE_API_KEY", Fakes.store("gh")["secrets"])


class MigrationTest(Base):
    def test_v1_ledger_migrates_and_adopts_keychain_item(self):
        a, b = "a" * 12, "b" * 12
        v1 = [{"id": a, "site": "virlo", "status": "active", "hint": "x", "sha256": a + "0" * 52, "createdAt": "2026-12-03T00:00:00+00:00", "source": "extension"},
              {"id": b, "site": "virlo", "status": "active", "hint": "y", "sha256": b + "0" * 52, "createdAt": "2026-12-03T00:00:00+00:00", "source": "extension"}]
        (Path(self.home) / "ledger.json").write_text(json.dumps(v1))
        (Fakes.state / "security.json").write_text(json.dumps({"items": {f"keygal|virlo:{a}": {"value": "k"}}}))
        entries = kg.load_ledger()
        self.assertEqual([e["v"] for e in entries], [2, 2])
        self.assertEqual(entries[0]["pointers"][0]["loc"], f"virlo:{a}")
        self.assertEqual(entries[1]["pointers"], [])
        bak = Path(self.home) / "ledger.json.v1.bak"
        self.assertEqual(json.loads(bak.read_text()), v1)
        self.assertEqual(os.stat(bak).st_mode & 0o777, 0o600)
        kg._migrated.clear()
        self.assertEqual(kg.ledger().migrate(), 0)        # idempotent
        self.assertEqual(len(kg.load_ledger()[0]["pointers"]), 1)


if __name__ == "__main__":
    unittest.main()
