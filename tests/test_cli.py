"""CLI commands with the helper stubbed out (no browser, no network)."""
import contextlib
import io
import json
import subprocess
import sys
import types
import unittest
import urllib.parse

from _kg import FIXTURES, ROOT, fresh_home, kg

CANARY = {"site": "example", "steps": [{"i": 0, "action": "click", "text": "Create key", "ok": True},
                                       {"i": 1, "action": "click", "text": "Create", "ok": True, "mints": True, "clicked": False}],
          "status": "ok", "cleanup": "clicked Cancel", "keyRows": 2, "account": "someone@example.org",
          "at": "https://app.example.com/login?email=someone@example.org"}


def fake_call(method, path, body=None, timeout=400):
    if path == "/recipes":
        return 200, [{"site": "example"}]
    if path == "/profiles":
        return 200, [{"profile": "p@example.org", "lastPoll": 1, "doing": None}]
    if path == "/request":
        return 200, {"ok": True, "data": dict(CANARY)}
    raise AssertionError(path)


class CliTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        kg.SITE_PROFILES = self.home / "profiles.json"
        self._call = kg.call
        kg.call = fake_call

    def tearDown(self):
        kg.call = self._call

    def run_test(self, **kw):
        a = types.SimpleNamespace(**{"site": "example", "all": False, "json": True, "with_account": False, **kw})
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = kg.cmd_test(a)
        return code, out.getvalue()

    def test_json_omits_account_and_page_urls(self):
        code, out = self.run_test()
        self.assertEqual(code, 0)
        rows = json.loads(out)
        self.assertEqual(rows[0]["status"], "ok")
        self.assertNotIn("account", rows[0])
        self.assertNotIn("@", out)
        self.assertNotIn("://", out)

    def test_json_with_account(self):
        _, out = self.run_test(with_account=True)
        self.assertEqual(json.loads(out)[0]["account"], "someone@example.org")

    def test_report_url_has_identifiers_only(self):
        u = kg.report_url("example", {"source": "feed", "version": 202612041530, "hash": "sha256:ab"},
                          {"kind": "step-failed", "step": 2, "action": "click"})
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(u).query))
        self.assertEqual(q["template"], "broken-recipe.yml")
        self.assertEqual(set(q), {"template", "title", "site", "version", "hash", "source", "step", "action", "kind", "engine"})
        self.assertEqual(q["engine"], str(kg.ENGINE))

    def test_rm_and_show(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        kg.USER_RECIPES.mkdir(parents=True, exist_ok=True)
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(kg.cmd_show(types.SimpleNamespace(site="example")), 0)
        self.assertEqual(json.loads(out.getvalue())["meta"]["source"], "user")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(kg.cmd_rm(types.SimpleNamespace(site="example")), 0)
        self.assertFalse((kg.USER_RECIPES / "example.json").exists())
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(kg.cmd_rm(types.SimpleNamespace(site="example")), 1)

    def test_lint_command_exit_codes(self):
        ok = subprocess.run([sys.executable, str(ROOT / "keyrack"), "recipe", "lint"], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout)
        bad = subprocess.run([sys.executable, str(ROOT / "keyrack"), "recipe", "lint", str(FIXTURES / "bad" / "off-domain-check.json")],
                             capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("check.url", bad.stdout)


if __name__ == "__main__":
    unittest.main()
