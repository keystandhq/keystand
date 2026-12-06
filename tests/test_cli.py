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
        ok = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "recipe", "lint"], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout)
        bad = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "recipe", "lint", str(FIXTURES / "bad" / "off-domain-check.json")],
                             capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("check.url", bad.stdout)


if __name__ == "__main__":
    unittest.main()


class RevokeJsonTest(unittest.TestCase):
    """G12: `keystand-py revoke --json` prints a keystand.result/1 envelope; ids resolve to exactly one key (G13)."""
    HINT = "ex_AbCdEfGh…wxyz"

    def setUp(self):
        fresh_home()
        kg.save_ledger([{"id": "abcd11112222", "site": "example", "status": "active", "label": "one", "hint": self.HINT,
                         "account": "me@example.org"},
                        {"id": "abcd33334444", "site": "example", "status": "active", "label": "two", "hint": self.HINT},
                        {"id": "beef55556666", "site": "example", "status": "revoked", "label": "old"}])
        self._call = kg.call
        self.sent, self.reply = [], (200, {"ok": True, "data": {"revoked": True, "display": "ex_...wxyz"}})

        def call(method, path, body=None, timeout=400, raise_down=False):
            self.sent.append(body)
            if self.reply == "down":
                raise kg.HelperDown()
            return self.reply
        kg.call = call

    def tearDown(self):
        kg.call = self._call

    def revoke(self, id_, yes=True, as_json=True):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = kg.cmd_revoke(types.SimpleNamespace(id=id_, yes=yes, json=as_json, dry_run=False))
        return code, (json.loads(out.getvalue()) if as_json else out.getvalue()), err.getvalue()

    def test_ambiguous_prefix_never_reaches_the_helper(self):
        code, r, _ = self.revoke("abcd")
        self.assertEqual((code, r["status"], r["reason"], r["schema"]), (2, "needs_human", "ambiguous", "keystand.result/1"))
        self.assertEqual(sorted(c["key_id"] for c in r["candidates"]), ["abcd11112222", "abcd33334444"])
        self.assertEqual(self.sent, [])

    def test_without_yes_asks_the_human(self):
        code, r, _ = self.revoke("one", yes=False)
        self.assertEqual((code, r["status"], r["reason"]), (2, "needs_human", "needs_confirmation"))
        self.assertEqual(r["human"]["then"], "keystand-py revoke abcd11112222 --yes --json")
        self.assertEqual(self.sent, [])
        code, _, err = self.revoke("one", yes=False, as_json=False)
        self.assertEqual(code, 1)
        self.assertIn("--yes", err)

    def test_success_sends_the_full_id_and_reports(self):
        self.reply = (200, {"ok": True, "data": {"revoked": True, "display": "ex_...wxyz"},
                            "result": kg.storeflow.result("ok", action="revoked", site="example",
                                                          entry=kg.load_ledger()[0])})
        code, r, _ = self.revoke("abcd1111")
        self.assertEqual((code, r["status"], r["action"], r["key_id"], r["display"]),
                         (0, "ok", "revoked", "abcd11112222", "ex_...wxyz"))
        self.assertEqual(self.sent[0]["id"], "abcd11112222")
        self.assertEqual(self.sent[0]["cmd"], "revoke")

    def test_already_revoked_is_ok(self):
        code, r, _ = self.revoke("beef")
        self.assertEqual((code, r["status"], r["already"]), (0, "ok", True))
        self.assertEqual(self.sent, [])

    def test_failures_are_envelopes(self):
        self.reply = (200, {"ok": True, "data": {"revoked": False, "display": "ex_...wxyz"}})
        code, r, _ = self.revoke("one")
        self.assertEqual((code, r["status"], r["reason"]), (1, "error", "not_confirmed"))
        self.reply = (502, {"error": "A confirm dialog appeared", "hints": ["Report it: keystand-py recipe report"]})
        code, r, _ = self.revoke("one")
        self.assertEqual((code, r["reason"], r["error"]), (1, "site_failed", "A confirm dialog appeared"))
        self.assertIn("nothing was deleted locally", r["notes"])
        self.reply = (409, {"error": "2 keys start with abcd", "candidates": [{"key_id": "abcd11112222"}]})
        code, r, _ = self.revoke("one")
        self.assertEqual((code, r["reason"]), (2, "ambiguous"))
        self.reply = "down"
        code, r, _ = self.revoke("one")
        self.assertEqual((code, r["reason"]), (1, "helper_down"))
        code, r, _ = self.revoke("nope")
        self.assertEqual((code, r["reason"]), (1, "not_found"))

    def test_argv_accepts_json(self):
        import sys as _sys
        old = _sys.argv
        _sys.argv = ["keyrack", "revoke", "abcd", "--yes", "--json"]
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as x:
                kg.main()
        finally:
            _sys.argv = old
        self.assertEqual(x.exception.code, 2)
        self.assertEqual(json.loads(out.getvalue())["reason"], "ambiguous")
