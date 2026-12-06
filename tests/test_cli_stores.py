"""CLI: get --json (schema + exit codes), stores, doctor, where, sync, list. Helper stubbed or absent."""
import contextlib
import io
import json
import socket
import subprocess
import sys
import types
import unittest
from pathlib import Path

from _kg import Fakes, ROOT, fresh_home, kg

from kgstores import config as C
from kgstores import flow as F

KEY = "ex_" + "q7" * 22


def run(fn, **kw):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = fn(types.SimpleNamespace(**kw))
    return code, out.getvalue(), err.getvalue()


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Base(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec, self._call, self._port = C.platform_recovery, kg.call, kg.PORT
        C.platform_recovery = lambda: "keychain"
        kg.PORT = free_port()   # never the real helper on 8799

    def tearDown(self):
        C.platform_recovery, kg.call, kg.PORT = self._rec, self._call, self._port


class GetJsonTest(Base):
    def stub(self, code, body):
        def call(method, path, body_=None, timeout=400, raise_down=False):
            self.sent = body_
            return code, body
        kg.call = call

    def test_exit_codes_and_schema(self):
        for status, want in (("ok", 0), ("partial", 3), ("needs_human", 2), ("error", 1)):
            res = F.result(status, action="minted", site="example", entry={"id": "a" * 12, "hint": "ex_…"},
                           var="EXAMPLE_API_KEY", delivered=[{"store": "env", "to": ".env: X"}],
                           pending=[{"store": "op", "error": "locked", "message": "op: locked"}] if status == "partial" else [],
                           human=F.human("unlock 1Password") if status == "needs_human" else None)
            self.stub(200, {"ok": True, "result": res})
            code, out, _ = run(kg.cmd_get, site="example", env=".env", var=None, new=False, to="env,op", json=True)
            self.assertEqual(code, want, status)
            d = json.loads(out)
            for k in ("schema", "status", "key_id", "delivered", "pending", "human"):
                self.assertIn(k, d)
            self.assertEqual(d["status"], status)
        self.assertEqual(self.sent["to"], "env,op")
        self.assertTrue(Path(self.sent["cwd"]).is_absolute())

    def test_helper_down_is_needs_human(self):
        code, out, _ = run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        self.assertEqual(code, 2)
        self.assertIn("keystand-py serve", json.loads(out)["human"]["action"])

    def test_extension_missing_is_needs_human_and_failure_is_error(self):
        self.stub(504, {"error": "The extension didn't answer. Is Chrome open with Keystand installed?"})
        code, out, _ = run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        self.assertEqual((code, json.loads(out)["status"]), (2, "needs_human"))
        self.stub(502, {"error": "Couldn't click", "recipeMeta": {"source": "user"}})
        code, out, _ = run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        self.assertEqual((code, json.loads(out)["status"]), (1, "error"))

    def test_forward_env_only_from_global_config(self):
        import os
        (Path(self.home) / "config.json").write_text(json.dumps({"install_salt": "ab" * 16,
                                                                 "stores": {"op": {"forward_env": ["OP_SERVICE_ACCOUNT_TOKEN"]}}}))
        os.environ["OP_SERVICE_ACCOUNT_TOKEN"] = "ops_x"
        os.environ["BW_SESSION"] = "not-forwarded"
        try:
            self.stub(200, {"result": F.result("ok")})
            run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        finally:
            os.environ.pop("OP_SERVICE_ACCOUNT_TOKEN")
            os.environ.pop("BW_SESSION")
        self.assertEqual(self.sent["fwd_env"], {"OP_SERVICE_ACCOUNT_TOKEN": "ops_x"})


class StoresDoctorTest(Base):
    def test_stores_json(self):
        code, out, _ = run(kg.cmd_stores, json=True)
        self.assertEqual(code, 0)
        d = json.loads(out)
        names = [s["store"] for s in d["stores"]]
        self.assertIn("op", names)
        self.assertIn("authsome", names)
        op = next(s for s in d["stores"] if s["store"] == "op")
        self.assertTrue(op["installed"] and op["ready"])      # fake op
        self.assertEqual(next(s for s in d["stores"] if s["store"] == "authsome")["mode"], "detect-only")
        self.assertTrue(next(s for s in d["stores"] if s["store"] == "azure-kv")["experimental"])
        self.assertEqual(d["recovery"], "keychain")
        self.assertTrue(next(s for s in d["stores"] if s["store"] == "keychain")["recovery"])

    def test_stores_text_one_action_per_line(self):
        Fakes.scenario({"op": {"mode": "logged_out"}})
        code, out, _ = run(kg.cmd_stores, json=False)
        line = next(l for l in out.splitlines() if l.startswith("op "))
        self.assertIn("unlock 1Password", line)

    def test_doctor_without_helper(self):
        code, out, _ = run(kg.cmd_doctor, json=True)
        self.assertEqual(code, 1)
        checks = json.loads(out)["checks"]
        self.assertEqual(checks[0]["level"], "fail")
        self.assertEqual(checks[0]["next"], "keystand-py serve")
        self.assertTrue(any("recovery store" in c["text"] and c["level"] == "ok" for c in checks))

    def test_doctor_with_helper(self):
        from _kg import Server
        with Server() as s:
            kg.PORT = s.port
            code, out, _ = run(kg.cmd_doctor, json=False)
        self.assertIn("helper running", out)
        self.assertIn("no Keystand extension connected", out)


class LedgerCommandsTest(Base):
    def seed(self, to="env,op"):
        proj = Path(self.home) / "proj"
        proj.mkdir(exist_ok=True)
        fl = F.Flow(kg.HOME, kg.LEDGER, env={})
        Fakes.scenario({"op": {"mode": "locked", "match": "item create"}})
        r = fl.get("example", var="EXAMPLE_API_KEY", env_file=proj / ".env", to=to, mint=lambda l: {"key": KEY}, label="l")
        Fakes.scenario({})
        return r, proj

    def test_where_shows_pointers_not_values(self):
        r, _ = self.seed()
        code, out, _ = run(kg.cmd_where, id=r["key_id"][:6], json=False, scan=False, roots=[], roots_given=False)
        self.assertEqual(code, 0)
        self.assertIn("Keychain", out)
        self.assertIn(".env: EXAMPLE_API_KEY", out)
        self.assertIn("pending store -> op", out)
        self.assertNotIn(KEY, out)
        code, out, _ = run(kg.cmd_where, id=r["key_id"], json=True, scan=False, roots=[], roots_given=False)
        self.assertEqual(len(json.loads(out)["pointers"]), 2)

    def test_list_and_sync(self):
        r, proj = self.seed()
        code, out, _ = run(kg.cmd_ledger_list)
        self.assertIn("-> keychain,env", out)
        self.assertIn("[pending: op]", out)
        import os
        cwd = os.getcwd()
        os.chdir(proj)
        try:
            code, out, _ = run(kg.cmd_sync, id=None, json=True)
        finally:
            os.chdir(cwd)
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(out)["delivered"][0]["store"], "op")
        self.assertNotIn(KEY, out)

    def test_import_goes_to_recovery_store(self):
        proj = Path(self.home) / "proj2"
        proj.mkdir()
        (proj / ".env").write_text(f"EXAMPLE_API_KEY={KEY}\n")
        code, out, _ = run(kg.cmd_import, site="example", env=str(proj / ".env"), var="EXAMPLE_API_KEY",
                           label=None, account=None, prefix="ex_")
        self.assertEqual(code, 0)
        self.assertNotIn(KEY, out)
        e = kg.load_ledger()[0]
        self.assertEqual([p["store"] for p in e["pointers"]], ["keychain"])


class ValidityTest(Base):
    """Ledger validUntil and validity (keystand-py check / list --check). The check endpoint is stubbed."""
    seed = LedgerCommandsTest.seed

    def setUp(self):
        super().setUp()
        self._check = kg.check_key
        self.answer, self.seen = True, []

        def fake(recipe, key):
            self.seen.append(key == KEY)
            return self.answer
        kg.check_key = fake
        r = json.loads((ROOT / "tests" / "fixtures" / "good" / "full.json").read_text())
        kg.USER_RECIPES.mkdir(parents=True, exist_ok=True)
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))

    def tearDown(self):
        kg.check_key = self._check
        super().tearDown()

    def test_valid_until_from_recipe(self):
        import datetime
        d = datetime.date(2026, 12, 4)
        self.assertEqual(kg.recipe_valid_until({"expiry": {"days": 90}}, d), "2027-03-04")
        self.assertEqual(kg.recipe_valid_until({"steps": [{"action": "fill", "value": "{date+30}"}]}, d), "2027-01-03")
        self.assertIsNone(kg.recipe_valid_until({"steps": [{"action": "fill", "value": "{date}"}]}, d))
        self.assertEqual(kg.expiry_note({"validUntil": "2026-12-10"}, d), ("expires in 6d", True))
        self.assertEqual(kg.expiry_note({"validUntil": "2026-12-01"}, d), ("EXPIRED", True))
        self.assertEqual(kg.expiry_note({"validUntil": "2027-12-01"}, d)[1], False)

    def test_check_marks_valid_then_invalid_and_never_prints_the_key(self):
        r, _ = self.seed(to="env")
        code, out, _ = run(kg.cmd_check, id=None, json=True)
        self.assertEqual(code, 0)
        self.assertNotIn(KEY, out)
        self.assertEqual(json.loads(out)["checks"][0]["validity"], "valid")
        self.assertEqual(self.seen, [True])   # the real key was read from the store and checked
        self.answer = False
        # two strikes (G23): one "unauthorised" is "check failed, will retry", never invalid
        code, out, _ = run(kg.cmd_check, id=r["key_id"][:6], json=True)
        row = json.loads(out)["checks"][0]
        self.assertEqual(row["validity"], "unknown")
        self.assertIn("unauthorised once", row["why"])
        e = kg.load_ledger()[0]
        self.assertEqual((e["validity"], e["status"]), ("unknown", "active"))
        first = e["checkFailedAt"]
        run(kg.cmd_check, id="l", json=False)   # a second answer within 10 minutes: still not invalid
        e = kg.load_ledger()[0]
        self.assertEqual((e["validity"], e["status"], e["checkFailedAt"]), ("unknown", "active", first))
        self.assertTrue(kg.load_ledger()[0]["checkedAt"])
        import datetime
        later = kg.kgstoreinfo.ts(first) + datetime.timedelta(minutes=10)
        rows = kg.check_entries(kg.load_ledger(), only=r["key_id"], clock=lambda: later)
        self.assertEqual(rows[0]["validity"], "invalid")
        e = kg.load_ledger()[0]
        self.assertEqual((e["validity"], e["status"]), ("invalid", "invalid"))
        self.assertNotIn("checkFailedAt", e)
        self.answer = None
        code, out, _ = run(kg.cmd_check, id=None, json=True)
        self.assertEqual(json.loads(out)["checks"][0]["validity"], "unknown")
        self.assertEqual(kg.load_ledger()[0]["status"], "invalid")   # unknown never changes a verdict
        self.answer = True
        run(kg.cmd_check, id=None, json=True)
        self.assertEqual(kg.load_ledger()[0]["status"], "active")

    def test_one_failure_then_valid_clears_the_strike(self):
        r, _ = self.seed(to="env")
        self.answer = False
        run(kg.cmd_check, id=None, json=True)
        self.assertIn("checkFailedAt", kg.load_ledger()[0])
        self.answer = True
        run(kg.cmd_check, id=None, json=True)
        e = kg.load_ledger()[0]
        self.assertEqual((e["validity"], e["status"]), ("valid", "active"))
        self.assertNotIn("checkFailedAt", e)

    def test_check_resolves_one_key_never_a_prefix_family(self):
        r, _ = self.seed(to="env")
        kid = r["key_id"]
        led = kg.load_ledger()
        twin = dict(led[0], id=kid[:4] + "ffffffff"[: len(kid) - 4], label="twin")
        if twin["id"] == kid:
            twin["id"] = kid[:4] + "eeeeeeee"[: len(kid) - 4]
        kg.save_ledger(led + [twin])
        code, out, err = run(kg.cmd_check, id=kid[:4], json=True)
        self.assertEqual(code, 2)
        o = json.loads(out)
        self.assertEqual((o["status"], o["checks"]), ("needs_human", []))
        self.assertEqual(sorted(c["key_id"] for c in o["candidates"]), sorted([kid, twin["id"]]))
        self.assertEqual(self.seen, [])   # nothing was checked
        code, out, _ = run(kg.cmd_check, id="nope-label", json=False)
        self.assertEqual(code, 1)

    def test_list_shows_expiry_and_check(self):
        import datetime
        r, _ = self.seed(to="env")
        soon = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()
        kg.update_entry(r["key_id"], validUntil=soon)
        code, out, _ = run(kg.cmd_ledger_list, check=True, json=False)
        self.assertIn("[expires in 3d]", out)
        self.assertIn("[check: valid", out)
        self.assertIn("expiring soon", out)
        self.assertNotIn(KEY, out)
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=True)
        k = json.loads(out)["keys"][0]
        self.assertEqual((k["validUntil"], k["expiringSoon"], k["validity"]), (soon, True, "valid"))


class DryRunTest(Base):
    """--dry-run resolves everything and acts on nothing: no job, no mint, no revoke, no deletes."""
    seed = LedgerCommandsTest.seed

    def setUp(self):
        super().setUp()
        r = json.loads((ROOT / "tests" / "fixtures" / "good" / "full.json").read_text())
        kg.USER_RECIPES.mkdir(parents=True, exist_ok=True)
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))
        self.proj = Path(self.home) / "dry"
        self.proj.mkdir()
        self.calls = []

    def helper(self, profiles):
        def call(method, path, body_=None, timeout=400, raise_down=False):
            self.calls.append((method, path))
            assert path == "/profiles", path   # nothing that acts
            return 200, profiles
        kg.call = call

    def get(self, **kw):
        args = dict(site="example", env=str(self.proj / ".env"), var=None, new=False, to=None)
        args.update(kw)
        code, out, _ = run(kg.cmd_dry_get, **args)
        return code, json.loads(out)

    def test_get_without_helper_needs_a_human_and_mints_nothing(self):
        code, r = self.get()
        self.assertEqual((code, r["status"], r["schema"]), (2, "needs_human", "keystand.dryrun/1"))
        self.assertEqual(r["recipe"]["source"], "user")
        self.assertEqual(r["recipe"]["mintStep"], 2)
        self.assertEqual([t["store"] for t in r["delivery"]["targets"]], ["keychain", "env"])
        self.assertIn("keystand-py serve", " ".join(r["problems"]))
        self.assertEqual(r["wouldDo"], "mint a new key")
        self.assertEqual(kg.load_ledger(), [])
        self.assertFalse((self.proj / ".env").exists())

    def test_get_routes_and_gates_engine(self):
        self.helper([{"profile": "a@example.com", "engine": 3}])
        code, r = self.get()
        self.assertEqual((code, r["status"]), (0, "ok"), r)
        self.assertEqual(r["profiles"]["target"], "a@example.com")   # the only connected profile
        self.assertEqual(r["profiles"]["connected"], ["a@example.com"])
        self.helper([{"profile": "a@example.com", "engine": 1}])
        code, r = self.get()
        self.assertEqual(code, 2)
        self.assertIn("update Keystand", " ".join(r["problems"]))
        self.helper([{"profile": "a@example.com", "engine": 3}, {"profile": "b@example.com", "engine": 3}])
        code, r = self.get()
        self.assertEqual(code, 2)
        self.assertIn("several Chrome profiles", " ".join(r["problems"]))

    def test_get_reports_reuse_candidates(self):
        self.helper([])
        r_, _ = self.seed(to="env")
        code, r = self.get()
        self.assertEqual(r["ledger"][0]["key_id"], r_["key_id"])
        self.assertTrue(r["wouldDo"].startswith("reuse"))
        self.assertEqual(code, 0)
        self.assertNotIn(KEY, json.dumps(r))
        code, r = self.get(new=True)
        self.assertEqual((code, r["wouldDo"]), (2, "mint a new key"))

    def test_get_unknown_site_and_bad_store(self):
        code, r = self.get(site="nosuchsite")
        self.assertEqual((code, r["status"]), (1, "error"))
        code, r = self.get(to="webhook")
        self.assertEqual(code, 1)

    def test_revoke_dry_run(self):
        self.helper([{"profile": "a@example.com", "engine": 3}])
        r_, _ = self.seed(to="env")
        code, out, _ = run(kg.cmd_dry_revoke, id=r_["key_id"][:6])
        r = json.loads(out)
        self.assertEqual(code, 1)
        self.assertIn("keystand-py match", " ".join(r["problems"]))
        kg.update_entry(r_["key_id"], siteRecord={"display": "ex_ab…cd", "siteKeyId": "k1", "confidence": "certain"})
        code, out, _ = run(kg.cmd_dry_revoke, id=r_["key_id"])
        r = json.loads(out)
        self.assertEqual((code, r["status"]), (0, "ok"), r)
        self.assertEqual(sorted(d["store"] for d in r["wouldDelete"]), ["env", "keychain"])
        self.assertEqual(kg.load_ledger()[0]["status"], "active")   # nothing happened
        self.assertEqual(self.calls, [("GET", "/profiles")])

    def test_recipe_test_dry_run(self):
        self.helper([{"profile": "a@example.com", "engine": 3}])
        code, out, _ = run(kg.cmd_dry_test, site="example", all=False)
        r = json.loads(out)
        self.assertEqual(code, 0, r)
        steps = r["sites"][0]["wouldRun"]
        self.assertEqual([s_["i"] for s_ in steps], [0, 1, 2])
        self.assertTrue(steps[-1]["dryRun"])


class SubprocessCliTest(Base):
    def test_skill_md_prints_the_repo_skill(self):
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "skill-md"], capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        skill = (ROOT / "skills" / "keystand" / "SKILL.md").read_text()
        self.assertTrue(r.stdout.startswith(skill))                 # the one skill (the Deno CLI's), verbatim
        self.assertTrue(r.stdout.startswith("---\nname: keystand\n"))
        self.assertIn("`keystand-py` (also `keyrack`) is the legacy Python build", r.stdout[len(skill):])
        for must in ("never see", "needs_human", "keystand get", "keystand revoke", "--dry-run"):
            self.assertIn(must, r.stdout)

    def test_stores_runs_from_a_checkout_on_python39_floor(self):
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "stores", "--json"], capture_output=True, text=True,
                           timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["schema"], "keystand.stores/1")


if __name__ == "__main__":
    unittest.main()
