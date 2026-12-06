"""keystand-py rotate: the state machine in kgstores/rotate.py with fake mint/check/revoke/last-used and the
fake CLIs. Success, failure at each step, resume, grace, still-in-use, unconfirmed places, dry run, and
no value anywhere in the output or the ledger."""
import datetime
import io
import json
import os
import types
import unittest
import uuid
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from _kg import Fakes, fresh_home, kg

from kgstores import flow as F
from kgstores import rotate as R
from kgstores.base import Secret

KEY = "kgr_" + uuid.uuid4().hex + "M3" + uuid.uuid4().hex[:10]
KEY2 = "kgr_" + uuid.uuid4().hex + "N4" + uuid.uuid4().hex[:10]
T0 = datetime.datetime(2026, 12, 5, 12, 0, tzinfo=datetime.timezone.utc)


class Clock:
    def __init__(self):
        self.t = T0

    def __call__(self):
        return self.t


class Base(unittest.TestCase):
    TO = "env,gh-secret:repo=me/app,fly:app=app1"

    def setUp(self):
        self.home = Path(fresh_home())
        self.proj = self.home / "proj"
        self.proj.mkdir()
        self.fl = F.Flow(kg.HOME, kg.LEDGER, env={})
        r = self.fl.get("example", var="EXAMPLE_API_KEY", env_file=self.proj / ".env", to=self.TO,
                        mint=lambda l: {"key": KEY}, label="svc")
        self.assertEqual(r["status"], "ok", r)
        self.old_id = r["key_id"]
        self.calls = {"mint": 0, "revoke": [], "check": 0}
        self.mint_value = KEY2
        self.mint_error = None
        self.check_result = True
        self.revoke_ok = True
        self.used_at = None
        self.clock = Clock()

    def mint(self, old, label):
        self.calls["mint"] += 1
        if self.mint_error == "raise":
            raise RuntimeError("extension went away")
        if self.mint_error:
            return F.result("error", site=old["site"], error=self.mint_error)
        return self.fl.import_key(old["site"], Secret(self.mint_value), var=old["var"], label=label)

    def check(self, e):
        self.calls["check"] += 1
        return self.check_result

    def revoke(self, e):
        self.calls["revoke"].append(e["id"])
        if not self.revoke_ok:
            return F.result("error", site=e["site"], error="site said no")
        deleted, pending = self.fl.cleanup(e["id"], F.Project.at(self.fl.cfg, start=self.proj))
        return F.result("partial" if pending else "ok", action="revoked", site=e["site"], entry=e, delivered=deleted,
                        pending=pending)

    def rt(self):
        return R.Rotator(self.fl, mint=self.mint, check=self.check, revoke=self.revoke,
                         last_used=lambda e: self.used_at, recipes={"example": {"envVar": "EXAMPLE_API_KEY"}},
                         clock=self.clock)

    def old(self):
        return self.fl.ledger.get(self.old_id)

    def clean(self, *texts):
        for t in texts:
            for k in (KEY, KEY2):
                self.assertNotIn(k, t)
                self.assertNotIn(k[6:-6], t)

    def rotate(self, **kw):
        kw.setdefault("repo", self.proj)
        kw.setdefault("grace", datetime.timedelta(days=3))
        res = self.rt().rotate(self.old(), **kw)
        self.clean(json.dumps(res), kg.LEDGER.read_text())
        return res


class RotateTest(Base):
    def test_success_writes_every_confirmed_place_and_retires_old(self):
        res = self.rotate()
        self.assertEqual(res["status"], "ok", res)
        new = self.fl.ledger.get(res["new_key_id"])
        self.assertEqual((new["label"], new["rotatedFrom"], new["status"]), ("svc", self.old_id, "active"))
        self.assertTrue(new["fingerprint"].startswith("h1:"))
        self.assertIn(f"EXAMPLE_API_KEY={KEY2}", (self.proj / ".env").read_text())
        self.assertEqual(Fakes.store("gh")["secrets"]["me/app|EXAMPLE_API_KEY"]["value"], KEY2)
        self.assertEqual(Fakes.store("fly")["app1|EXAMPLE_API_KEY"], KEY2)
        old = self.old()
        self.assertEqual(old["status"], "retiring")
        self.assertEqual(old["rotation"]["state"], "retiring")
        self.assertEqual(old["rotation"]["graceUntil"], "2026-12-08T12:00:00+00:00")
        self.assertEqual(sorted(t["store"] for t in old["rotation"]["targets"]), ["env", "fly", "gh-secret"])
        self.assertTrue(all(t["state"] == "done" for t in old["rotation"]["targets"]))
        self.assertEqual([a["command"] for a in res["after"] if a["store"] == "fly"], ["fly secrets deploy -a app1"])
        self.assertEqual(self.calls["revoke"], [])   # never revoked right away

    def test_dry_run_changes_nothing(self):
        before = kg.LEDGER.read_text()
        res = self.rotate(dry_run=True)
        self.assertEqual(res["action"], "dry-run")
        self.assertEqual(sorted(t["store"] for t in res["plan"]["write"]), ["env", "fly", "gh-secret"])
        self.assertEqual(kg.LEDGER.read_text(), before)
        self.assertEqual(self.calls["mint"], 0)

    def test_mint_failure_restores_old(self):
        for err in ("raise", "no account"):
            self.mint_error = err
            res = self.rotate()
            self.assertEqual(res["status"], "error")
            self.assertEqual(res["exit"], 1)
            old = self.old()
            self.assertEqual(old["status"], "active")
            self.assertEqual(old["rotation"]["state"], "aborted")
            self.assertIn(f"EXAMPLE_API_KEY={KEY}", (self.proj / ".env").read_text())

    def test_check_failure_revokes_new_and_keeps_old(self):
        self.check_result = False
        res = self.rotate()
        self.assertEqual(res["status"], "error")
        self.assertEqual(self.calls["revoke"], [res["new_key_id"]])
        self.assertEqual(self.old()["status"], "active")
        self.assertEqual(self.fl.ledger.get(res["new_key_id"])["status"], "revoked")
        self.assertIn(f"EXAMPLE_API_KEY={KEY}", (self.proj / ".env").read_text())

    def test_check_failure_and_revoke_failure_leaves_orphan(self):
        self.check_result, self.revoke_ok = False, False
        res = self.rotate()
        new = self.fl.ledger.get(res["new_key_id"])
        self.assertEqual(new["status"], "orphan")
        self.assertEqual(new["label"], f"orphan-{new['id']}")
        self.assertEqual(self.old()["status"], "active")
        self.assertTrue(any("orphan" in n for n in res["notes"]))

    def test_failure_midway_is_partial_and_resumable(self):
        Fakes.scenario({"gh": {"mode": "logged_out", "match": "secret set"}})
        res = self.rotate()
        self.assertEqual((res["status"], res["exit"]), ("partial", 3))
        self.assertEqual([f["store"] for f in res["failed"]], ["gh-secret"])
        old = self.old()
        self.assertEqual(old["rotation"]["state"], "writing")
        st = {t["store"]: t["state"] for t in old["rotation"]["targets"]}
        self.assertEqual(st, {"env": "done", "fly": "done", "gh-secret": "failed"})
        self.assertTrue(any(p["store"] == "gh-secret" for p in self.fl.ledger.get(res["new_key_id"])["pending"]))
        # finish must not revoke a key whose rotation isn't written everywhere
        self.clock.t = T0 + datetime.timedelta(days=10)
        fin = self.rt().finish()
        self.assertEqual(fin["keys"][0]["result"], "waiting")
        self.assertEqual(self.calls["revoke"], [])
        Fakes.scenario({})
        res2 = self.rt().resume(self.old(), cwd=self.proj)
        self.assertEqual(res2["status"], "ok", res2)
        self.assertEqual(Fakes.store("gh")["secrets"]["me/app|EXAMPLE_API_KEY"]["value"], KEY2)
        self.assertEqual(self.old()["rotation"]["state"], "retiring")

    def test_resume_after_interrupted_mint(self):
        self.fl.ledger.update(self.old_id, lambda x: (x.__setitem__("status", "retiring"), x.__setitem__(
            "rotation", {"id": "r1", "state": "minting", "startedAt": F.now(), "targets": [], "graceSeconds": 0})))
        res = self.rt().resume(self.old())
        self.assertEqual(res["status"], "needs_human")
        self.assertEqual(self.old()["status"], "active")

    def test_finish_respects_grace_and_usage(self):
        res = self.rotate()
        rt = self.rt()
        fin = rt.finish()
        self.assertEqual(fin["keys"][0]["result"], "waiting")
        self.clock.t = T0 + datetime.timedelta(days=4)
        self.used_at = T0 + datetime.timedelta(days=1)   # used after the rotation: something still has it
        fin = rt.finish()
        self.assertEqual((fin["keys"][0]["result"], fin["exit"]), ("still-used", 2))
        self.assertIn(f"keystand-py where {self.old_id}", fin["keys"][0]["why"])
        self.assertEqual(self.calls["revoke"], [])
        self.used_at = T0 - datetime.timedelta(days=1)   # last used before the rotation
        fin = rt.finish()
        self.assertEqual((fin["keys"][0]["result"], fin["exit"]), ("revoked", 0))
        self.assertEqual(self.calls["revoke"], [self.old_id])
        self.assertEqual(self.old()["status"], "revoked")
        # places the new key took over stay (superseded), with the new value
        self.assertIn(f"EXAMPLE_API_KEY={KEY2}", (self.proj / ".env").read_text())
        self.assertEqual(Fakes.store("gh")["secrets"]["me/app|EXAMPLE_API_KEY"]["value"], KEY2)
        self.assertEqual(self.fl.ledger.get(res["new_key_id"])["status"], "active")
        self.assertEqual(self.rt().finish()["keys"], [])

    def test_grace_zero_unknown_usage(self):
        self.rotate(grace=datetime.timedelta(0))
        fin = self.rt().finish()
        self.assertEqual(fin["keys"][0]["result"], "revoked")
        self.assertEqual(fin["keys"][0]["usage"], "unknown (grace period only)")

    def test_revoke_failure_at_finish(self):
        self.rotate(grace=datetime.timedelta(0))
        self.revoke_ok = False
        fin = self.rt().finish()
        self.assertEqual((fin["keys"][0]["result"], fin["exit"]), ("error", 1))
        self.assertEqual(self.old()["status"], "retiring")

    def test_refusals(self):
        rt = self.rt()
        self.fl.ledger.update(self.old_id, lambda x: x.__setitem__("label", "keyrack-token-creator"))
        self.assertIn("token creator", rt.rotate(self.old())["error"])
        self.fl.ledger.update(self.old_id, lambda x: (x.__setitem__("label", "svc"), x.__setitem__("status", "revoked")))
        self.assertIn("not active", rt.rotate(self.old())["error"])
        self.assertEqual(self.calls["mint"], 0)


class UnconfirmedTest(Base):
    TO = "env"

    def test_unknown_copy_needs_flag(self):
        # a Fly secret with the key's name that Keystand never wrote: unconfirmed
        (self.proj / "fly.toml").write_text('app = "app9"\n')
        Fakes.store("fly")
        import json as _j
        (Fakes.state / "fly.json").write_text(_j.dumps({"app9|EXAMPLE_API_KEY": "someone-else-value-1234567"}))
        (Fakes.state / "clock.json").write_text(_j.dumps({"fly": {"app9|EXAMPLE_API_KEY": "2020-01-01T00:00:00Z"}}))
        res = self.rotate()
        self.assertEqual(res["status"], "needs_human", res)
        self.assertEqual([(t["store"], t["name"]) for t in res["plan"]["unconfirmed"]], [("fly", "EXAMPLE_API_KEY")])
        self.assertEqual(Fakes.store("fly")["app9|EXAMPLE_API_KEY"], "someone-else-value-1234567")
        self.assertIn(f"EXAMPLE_API_KEY={KEY2}", (self.proj / ".env").read_text())

    def test_include_unconfirmed_overwrites(self):
        (self.proj / "fly.toml").write_text('app = "app9"\n')
        (Fakes.state / "fly.json").write_text(json.dumps({"app9|EXAMPLE_API_KEY": "someone-else-value-1234567"}))
        res = self.rotate(include_unconfirmed=True)
        self.assertEqual(res["status"], "ok", res)
        self.assertEqual(Fakes.store("fly")["app9|EXAMPLE_API_KEY"], KEY2)

    def test_manual_places_listed_not_written(self):
        hits = [{"path": str(self.home / "notes.txt"), "line": 3, "var": None, "kind": "extra", "key_id": self.old_id},
                {"path": str(self.home / ".zsh_history"), "line": 9, "var": "EXAMPLE_API_KEY", "kind": "shell-history",
                 "key_id": self.old_id}]
        res = self.rotate(scan_hits=hits)
        self.assertEqual(res["status"], "needs_human")
        self.assertEqual(len(res["plan"]["manual"]), 2)
        self.assertNotIn(str(self.home), kg.LEDGER.read_text())   # paths are never stored


class PreflightTest(Base):
    """G9: every store the rotation will write must be ready before anything is minted."""

    def test_signed_out_store_refuses_before_minting(self):
        before = kg.LEDGER.read_text()
        env_before = (self.proj / ".env").read_text()
        Fakes.scenario({"gh": {"mode": "logged_out"}})   # `gh auth status` fails too
        res = self.rotate()
        self.assertEqual((res["status"], res["exit"], res["reason"], res["action"]),
                         ("needs_human", 2, "locked_store", "refused"))
        self.assertEqual([x["store"] for x in res["notReady"]], ["gh-secret"])
        self.assertIn("Nothing was changed", " ".join(res["notes"]))
        self.assertEqual(res["human"]["then"], f"keystand-py rotate {self.old_id}")
        self.assertEqual(self.calls["mint"], 0)
        self.assertEqual(kg.LEDGER.read_text(), before)            # old key untouched, still active
        self.assertEqual((self.proj / ".env").read_text(), env_before)
        self.assertEqual(Fakes.store("fly")["app1|EXAMPLE_API_KEY"], KEY)
        # the dry run says the same, and also changes nothing
        res = self.rotate(dry_run=True)
        self.assertEqual((res["status"], res["exit"], res["action"]), ("needs_human", 2, "dry-run"))
        Fakes.scenario({})
        self.assertEqual(self.rotate()["status"], "ok")

    def test_locked_recovery_store_refuses(self):
        rec = self.fl.cfg.recovery()
        seen = []

        def ready(store, opts):
            seen.append(store)
            return (store != rec, "locked", "unlock it")
        rt = R.Rotator(self.fl, mint=self.mint, check=self.check, revoke=self.revoke, clock=self.clock, ready=ready,
                       recipes={"example": {"envVar": "EXAMPLE_API_KEY"}})
        res = rt.rotate(self.old(), repo=self.proj)
        self.assertEqual((res["exit"], [x["store"] for x in res["notReady"]]), (2, [rec]))
        self.assertEqual(res["human"]["action"], "unlock it")
        self.assertEqual(sorted(set(seen)), sorted({"env", "gh-secret", "fly", rec}))
        self.assertEqual((self.calls["mint"], self.old()["status"]), (0, "active"))

    def test_probe_that_raises_is_not_ready(self):
        def ready(store, opts):
            raise RuntimeError("boom")
        rt = R.Rotator(self.fl, mint=self.mint, check=self.check, revoke=self.revoke, clock=self.clock, ready=ready)
        res = rt.rotate(self.old(), repo=self.proj)
        self.assertEqual((res["exit"], self.calls["mint"]), (2, 0))


class FinishHoldTest(Base):
    """G11 / decision 3: no usage signal -> hold when places were left; otherwise wait 7 days."""
    TO = "env"

    def _unknown_fly_copy(self):
        (self.proj / "fly.toml").write_text('app = "app9"\n')
        (Fakes.state / "fly.json").write_text(json.dumps({"app9|EXAMPLE_API_KEY": "someone-else-value-1234567"}))

    def test_unconfirmed_place_and_no_signal_holds(self):
        self._unknown_fly_copy()
        self.rotate(grace=datetime.timedelta(0))
        self.clock.t = T0 + datetime.timedelta(days=30)
        fin = self.rt().finish()
        k = fin["keys"][0]
        self.assertEqual((k["result"], k["reason"], fin["exit"]), ("held", "unknown_usage", 2))
        self.assertEqual(k["left"], [{"place": "unconfirmed", "store": "fly", "name": "EXAMPLE_API_KEY"}])
        self.assertIn("fly EXAMPLE_API_KEY (unconfirmed)", k["why"])
        self.assertEqual(self.calls["revoke"], [])
        self.assertEqual(self.old()["status"], "retiring")

    def test_manual_copy_and_no_signal_holds(self):
        hits = [{"path": str(self.home / ".zsh_history"), "line": 9, "var": "EXAMPLE_API_KEY", "kind": "shell-history",
                 "key_id": self.old_id}]
        self.rotate(scan_hits=hits, grace=datetime.timedelta(0))
        self.assertEqual(self.old()["rotation"]["manual"], [{"kind": "shell-history", "var": "EXAMPLE_API_KEY"}])
        self.assertNotIn(str(self.home), kg.LEDGER.read_text())
        fin = self.rt().finish()
        self.assertEqual((fin["keys"][0]["result"], fin["exit"]), ("held", 2))
        self.assertIn("local copy (shell-history EXAMPLE_API_KEY)", fin["keys"][0]["why"])
        self.assertEqual(self.calls["revoke"], [])

    def test_left_places_with_a_quiet_usage_signal_revoke_and_list_stale_copies(self):
        self._unknown_fly_copy()
        self.rotate(grace=datetime.timedelta(0))
        self.used_at = T0 - datetime.timedelta(days=2)   # the site shows last use, before the rotation
        fin = self.rt().finish()
        k = fin["keys"][0]
        self.assertEqual((k["result"], fin["exit"]), ("revoked", 0))
        self.assertEqual(k["stale"], [{"place": "unconfirmed", "store": "fly", "name": "EXAMPLE_API_KEY"}])

    def test_no_signal_default_grace_waits_seven_days(self):
        self.rotate(grace=None)
        rot = self.old()["rotation"]
        self.assertEqual((rot["graceSeconds"], rot["graceSet"]), (3 * 86400, False))
        self.clock.t = T0 + datetime.timedelta(days=4)   # past the 3-day grace, inside the 7 days
        fin = self.rt().finish()
        self.assertEqual((fin["keys"][0]["result"], fin["exit"]), ("waiting", 0))
        self.assertIn("7 days after the rotation", fin["keys"][0]["why"])
        self.assertEqual(self.calls["revoke"], [])
        self.clock.t = T0 + datetime.timedelta(days=7, minutes=1)
        fin = self.rt().finish()
        self.assertEqual(fin["keys"][0]["result"], "revoked")

    def test_old_rotation_without_new_fields_still_holds_on_unconfirmed(self):
        self._unknown_fly_copy()
        self.rotate(grace=datetime.timedelta(0))

        def strip(x):
            r = dict(x["rotation"])
            for k in ("manual", "unwritable", "graceSet"):
                r.pop(k, None)
            x["rotation"] = r
        self.fl.ledger.update(self.old_id, strip)
        self.clock.t = T0 + datetime.timedelta(days=30)
        self.assertEqual(self.rt().finish()["keys"][0]["result"], "held")


class HelpersTest(unittest.TestCase):
    def test_parse_duration(self):
        self.assertEqual(R.parse_duration("3d"), datetime.timedelta(days=3))
        self.assertEqual(R.parse_duration("12h"), datetime.timedelta(hours=12))
        self.assertEqual(R.parse_duration("0"), datetime.timedelta(0))
        for bad in ("x", "-1d", "3w"):
            with self.assertRaises(ValueError):
                R.parse_duration(bad)

    def test_expiring(self):
        today = datetime.date(2026, 12, 5)
        es = [{"id": "a", "status": "active", "validUntil": "2026-12-10"},
              {"id": "b", "status": "active", "validUntil": "2027-03-01"},
              {"id": "c", "status": "revoked", "validUntil": "2026-12-06"},
              {"id": "d", "status": "active"}]
        self.assertEqual([e["id"] for e in R.expiring(es, datetime.timedelta(days=14), today)], ["a"])


class CliTest(Base):
    def run_cli(self, **kw):
        a = dict(target=None, finish=False, resume=False, expiring=None, grace="3d", include_unconfirmed=False,
                 redeploy=False, repo=str(self.proj), no_scan=True, no_git=True, dry_run=False, json=True, roots=[])
        a.update(kw)
        o, e = io.StringIO(), io.StringIO()
        orig = kg.rotator
        kg.rotator = lambda fl, cfg, entries=None: R.Rotator(fl, mint=self.mint, check=self.check, revoke=self.revoke,
                                                             last_used=lambda x: None, clock=self.clock)
        try:
            with redirect_stdout(o), redirect_stderr(e):
                code = kg.cmd_rotate(types.SimpleNamespace(**a))
        finally:
            kg.rotator = orig
        self.clean(o.getvalue(), e.getvalue())
        return code, o.getvalue(), e.getvalue()

    def test_cli_dry_run_then_rotate_then_finish(self):
        code, out, _ = self.run_cli(target="svc", dry_run=True)
        self.assertEqual((code, json.loads(out)["action"]), (0, "dry-run"))
        code, out, err = self.run_cli(target="svc", json=False, grace="0")
        self.assertEqual(code, 0, err)
        self.assertIn("rotated", out)
        self.assertIn("fly secrets deploy -a app1", out)
        code, out, _ = self.run_cli(finish=True)
        self.assertEqual((code, json.loads(out)["keys"][0]["result"]), (0, "revoked"))

    def test_cli_finish_and_resume_resolve_one_key(self):
        code, _, err = self.run_cli(target="svc", grace="0")
        self.assertEqual(code, 0, err)
        # a second retiring key whose id shares the first 4 characters
        twin = dict(self.old(), id=self.old_id[:4] + ("f" * 8 if self.old_id[4:] != "f" * 8 else "e" * 8))
        kg.save_ledger(kg.load_ledger() + [twin])
        code, out, _ = self.run_cli(finish=True, target=self.old_id[:4])
        o = json.loads(out)
        self.assertEqual((code, o["reason"]), (2, "ambiguous"))
        self.assertEqual(sorted(c["key_id"] for c in o["candidates"]), sorted([self.old_id, twin["id"]]))
        self.assertEqual(self.calls["revoke"], [])
        code, out, _ = self.run_cli(finish=True, target=self.old_id)
        self.assertEqual([k["key_id"] for k in json.loads(out)["keys"]], [self.old_id])
        self.assertEqual(self.calls["revoke"], [self.old_id])
        code, out, _ = self.run_cli(finish=True, target="no-such")
        self.assertEqual((code, json.loads(out)["keys"]), (0, []))
        code, out, _ = self.run_cli(resume=True, target=self.old_id[:4])
        self.assertEqual((code, json.loads(out)["action"]), (0, "nothing-to-resume"))

    def test_cli_rotate_with_a_signed_out_store_exits_2(self):
        Fakes.scenario({"fly": {"mode": "logged_out"}})
        code, out, err = self.run_cli(target="svc", json=False)
        self.assertEqual(code, 2)
        self.assertIn("not ready: fly", err)
        self.assertEqual(self.calls["mint"], 0)
        self.assertEqual(self.old()["status"], "active")

    def test_cli_expiring_and_bad_input(self):
        code, out, _ = self.run_cli(expiring="14d")
        self.assertEqual(json.loads(out)["keys"], [])
        self.fl.ledger.update(self.old_id, lambda x: x.__setitem__("validUntil", "2026-12-06"))
        code, out, _ = self.run_cli(expiring="99999d", dry_run=True)
        self.assertEqual(code, 0)
        code, _, err = self.run_cli(target="no-such-label", json=False)
        self.assertEqual(code, 1)
        code, _, err = self.run_cli(grace="soon", target="svc", json=False)
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
