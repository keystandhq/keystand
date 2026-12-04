"""CLI: get --json (schema + exit codes), sinks, doctor, where, sync, list. Helper stubbed or absent."""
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

from kgsinks import config as C
from kgsinks import flow as F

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
                           var="EXAMPLE_API_KEY", delivered=[{"sink": "env", "to": ".env: X"}],
                           pending=[{"sink": "op", "error": "locked", "message": "op: locked"}] if status == "partial" else [],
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
        self.assertIn("keygal serve", json.loads(out)["human"]["action"])

    def test_extension_missing_is_needs_human_and_failure_is_error(self):
        self.stub(504, {"error": "The extension didn't answer. Is Chrome open with KeyGal installed?"})
        code, out, _ = run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        self.assertEqual((code, json.loads(out)["status"]), (2, "needs_human"))
        self.stub(502, {"error": "Couldn't click", "recipeMeta": {"source": "user"}})
        code, out, _ = run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        self.assertEqual((code, json.loads(out)["status"]), (1, "error"))

    def test_forward_env_only_from_global_config(self):
        import os
        (Path(self.home) / "config.json").write_text(json.dumps({"install_salt": "ab" * 16,
                                                                 "sinks": {"op": {"forward_env": ["OP_SERVICE_ACCOUNT_TOKEN"]}}}))
        os.environ["OP_SERVICE_ACCOUNT_TOKEN"] = "ops_x"
        os.environ["BW_SESSION"] = "not-forwarded"
        try:
            self.stub(200, {"result": F.result("ok")})
            run(kg.cmd_get, site="example", env=".env", var=None, new=False, to=None, json=True)
        finally:
            os.environ.pop("OP_SERVICE_ACCOUNT_TOKEN")
            os.environ.pop("BW_SESSION")
        self.assertEqual(self.sent["fwd_env"], {"OP_SERVICE_ACCOUNT_TOKEN": "ops_x"})


class SinksDoctorTest(Base):
    def test_sinks_json(self):
        code, out, _ = run(kg.cmd_sinks, json=True)
        self.assertEqual(code, 0)
        d = json.loads(out)
        names = [s["sink"] for s in d["sinks"]]
        self.assertIn("op", names)
        self.assertIn("authsome", names)
        op = next(s for s in d["sinks"] if s["sink"] == "op")
        self.assertTrue(op["installed"] and op["ready"])      # fake op
        self.assertEqual(next(s for s in d["sinks"] if s["sink"] == "authsome")["mode"], "detect-only")
        self.assertTrue(next(s for s in d["sinks"] if s["sink"] == "azure-kv")["experimental"])
        self.assertEqual(d["recovery"], "keychain")
        self.assertTrue(next(s for s in d["sinks"] if s["sink"] == "keychain")["recovery"])

    def test_sinks_text_one_action_per_line(self):
        Fakes.scenario({"op": {"mode": "logged_out"}})
        code, out, _ = run(kg.cmd_sinks, json=False)
        line = next(l for l in out.splitlines() if l.startswith("op "))
        self.assertIn("unlock 1Password", line)

    def test_doctor_without_helper(self):
        code, out, _ = run(kg.cmd_doctor, json=True)
        self.assertEqual(code, 1)
        checks = json.loads(out)["checks"]
        self.assertEqual(checks[0]["level"], "fail")
        self.assertEqual(checks[0]["next"], "keygal serve")
        self.assertTrue(any("recovery store" in c["text"] and c["level"] == "ok" for c in checks))

    def test_doctor_with_helper(self):
        from _kg import Server
        with Server() as s:
            kg.PORT = s.port
            code, out, _ = run(kg.cmd_doctor, json=False)
        self.assertIn("helper running", out)
        self.assertIn("no KeyGal extension connected", out)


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
        self.assertEqual(json.loads(out)["delivered"][0]["sink"], "op")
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
        self.assertEqual([p["sink"] for p in e["pointers"]], ["keychain"])


class SubprocessCliTest(Base):
    def test_sinks_runs_from_a_checkout_on_python39_floor(self):
        r = subprocess.run([sys.executable, str(ROOT / "keygal"), "sinks", "--json"], capture_output=True, text=True,
                           timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["schema"], "keygal.sinks/1")


if __name__ == "__main__":
    unittest.main()
