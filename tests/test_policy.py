"""Sign-in settings (kgstores/policy.py, `keystand-py settings`) and sign-in history (kgstores/signin.py).
docs/agent-sign-in.md#settings: loosening needs a human at a TTY; projects and env vars can only tighten; a job
always carries the effective policy and a broken one fails closed."""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from _kg import ROOT, kg

from kgstores import config as storeconfig
from kgstores import facts as kgfacts
from kgstores import policy as P
from kgstores import signin as SI


class Term(io.StringIO):
    """A fake terminal: isatty() says what the test wants; reads come from `answer`."""
    def __init__(self, tty, answer=""):
        super().__init__(answer)
        self.tty = tty

    def isatty(self):
        return self.tty


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.cfg = self.home / "config.json"

    def write(self, d):
        self.cfg.write_text(json.dumps(d))

    def pol(self):
        return json.loads(self.cfg.read_text()).get("policy") or {}

    def test_defaults(self):
        vals, src = P.effective()
        self.assertEqual(vals, {"sign_in": True, "sign_up": False, "accept_terms": False, "email_codes": True,
                                "magic_links": False, "sso_providers": ["google", "github", "microsoft"]})
        self.assertEqual(set(src.values()), {"default"})

    def test_project_only_tightens(self):
        vals, src = P.effective({"sign_up": True}, {"sign_in": False, "sign_up": True, "accept_terms": True,
                                                    "sso_providers": ["google", "apple"][:1]})
        self.assertFalse(vals["sign_in"])
        self.assertEqual(src["sign_in"], "project (.keystand.json)")
        self.assertTrue(vals["sign_up"], "global on stays on")
        self.assertFalse(vals["accept_terms"], "a project can't turn it on")
        self.assertIn("ignored", src["accept_terms"])
        self.assertEqual(vals["sso_providers"], ["google"])
        vals, src = P.effective({"sso_providers": ["github"]}, {"sso_providers": ["github", "google"]})
        self.assertEqual(vals["sso_providers"], ["github"], "a project can't add providers")
        self.assertIn("ignored", src["sso_providers"])

    def test_project_file_accepts_policy(self):
        self.assertEqual(storeconfig.check_project({"policy": {"sign_in": False}})["policy"], {"sign_in": False})

    def test_bad_policy_fails_closed_for_jobs(self):
        for bad in ({"sign_in": "yes"}, {"surprise": True}, {"sso_providers": ["apple"]}, ["x"]):
            self.assertEqual(P.for_job(bad, None), P.DENY)
            self.assertEqual(P.for_job(None, bad), P.DENY)

    def test_env_vars_never_loosen(self):
        os.environ["KEYSTAND_SIGN_UP"] = "1"
        os.environ["KEYSTAND_POLICY"] = json.dumps({"sign_up": True, "accept_terms": True})
        try:
            self.assertFalse(P.effective()[0]["sign_up"])
            self.assertFalse(P.for_job(None, None)["accept_terms"])
        finally:
            os.environ.pop("KEYSTAND_SIGN_UP")
            os.environ.pop("KEYSTAND_POLICY")

    def test_tightening_works_anywhere(self):
        self.write({"version": 1})
        self.assertEqual(P.set_value(self.home, "sign_in", "off", stdin=Term(False), stdout=Term(False)), 0)
        self.assertEqual(self.pol(), {"sign_in": False})
        self.assertEqual(P.set_value(self.home, "sso_providers", "google", as_json=True, stdin=Term(False), stdout=Term(False)), 0)
        self.assertEqual(self.pol()["sso_providers"], ["google"])
        self.assertEqual(oct(self.cfg.stat().st_mode & 0o777), "0o600")

    def test_loosening_refused_without_a_tty_or_with_json(self):
        self.write({"version": 1})
        for stdin, stdout, js in ((Term(False, "yes\n"), Term(True), False), (Term(True, "yes\n"), Term(False), False),
                                  (Term(True, "yes\n"), Term(True), True)):
            self.assertEqual(P.set_value(self.home, "sign_up", "on", as_json=js, stdin=stdin, stdout=stdout), 2)
        self.assertEqual(self.pol(), {})
        self.write({"version": 1, "policy": {"sso_providers": ["google"]}})
        self.assertEqual(P.set_value(self.home, "sso_providers", "google,github", stdin=Term(False), stdout=Term(False)), 2,
                         "adding a provider is loosening")

    def test_magic_links_default_off_human_only(self):
        self.assertFalse(P.effective()[0]["magic_links"])
        self.assertFalse(P.DENY["magic_links"])
        self.write({"version": 1})
        self.assertEqual(P.set_value(self.home, "magic_links", "on", stdin=Term(False, "yes\n"), stdout=Term(True)), 2)
        self.assertEqual(self.pol(), {})
        out = Term(True)
        self.assertEqual(P.set_value(self.home, "magic_links", "on", stdin=Term(True, "yes\n"), stdout=out), 0)
        self.assertIn("sign-in link", out.getvalue())
        self.assertEqual(self.pol(), {"magic_links": True})
        vals, src = P.effective({"magic_links": True}, {"magic_links": False})
        self.assertFalse(vals["magic_links"], "a project may turn it off")
        vals, src = P.effective(None, {"magic_links": True})
        self.assertFalse(vals["magic_links"], "a project can't turn it on")
        self.assertIn("ignored", src["magic_links"])
        self.assertEqual(P.set_value(self.home, "magic_links", "off", stdin=Term(False), stdout=Term(False)), 0)

    def test_loosening_at_a_tty_needs_yes(self):
        self.write({"version": 1})
        out = Term(True)
        self.assertEqual(P.set_value(self.home, "sign_up", "on", stdin=Term(True, "y\n"), stdout=out), 1)
        self.assertEqual(self.pol(), {})
        self.assertIn("create an account", out.getvalue(), "the prompt says what it allows")
        self.assertEqual(P.set_value(self.home, "sign_up", "on", stdin=Term(True, "yes\n"), stdout=Term(True)), 0)
        self.assertEqual(self.pol(), {"sign_up": True})

    def test_parse(self):
        self.assertEqual(P.parse_value("sso_providers", "google, github"), ["google", "github"])
        self.assertEqual(P.parse_value("sso_providers", "none"), [])
        for name, v in (("sign_in", "maybe"), ("sso_providers", "apple"), ("nope", "on")):
            with self.assertRaises(P.PolicyError):
                P.parse_value(name, v)

    def test_show_json(self):
        self.write({"version": 1, "policy": {"sign_up": True}})
        out = io.StringIO()
        self.assertEqual(P.show(self.home, {"sign_in": False}, as_json=True, out=out), 0)
        d = json.loads(out.getvalue())
        self.assertEqual(d["schema"], "keystand.settings/1")
        self.assertEqual(d["settings"]["sign_up"], {"value": True, "source": "global config"})
        self.assertEqual(d["settings"]["sign_in"]["source"], "project (.keystand.json)")

    def test_cli_set_without_tty_refuses_loosening(self):
        env = {**os.environ, "HOME": str(self.home.parent / "clihome")}
        Path(env["HOME"]).mkdir(exist_ok=True)
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "settings", "set", "accept_terms", "on"],
                           env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertIn("needs you at a terminal", r.stderr)
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "settings", "--json"], env=env,
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual(json.loads(r.stdout)["settings"]["accept_terms"]["value"], False)

    def test_job_policy_reads_global_and_project(self):
        self.assertTrue(callable(kg.job_policy))
        d = Path(tempfile.mkdtemp())
        (d / ".git").mkdir()
        (d / ".keystand.json").write_text(json.dumps({"policy": {"email_codes": False}}))
        pol = kg.job_policy(str(d))
        self.assertFalse(pol["email_codes"])
        (d / ".keystand.json").write_text("{bad json")
        self.assertEqual(kg.job_policy(str(d)), P.DENY, "a broken project file fails closed")


class SignInHistoryTest(unittest.TestCase):
    def test_events_to_history(self):
        evs = [{"event": "signin", "route": "sso", "outcome": "ok", "line": "ignored"},
               {"event": "signin", "route": "autofill", "outcome": "stopped", "reason": "needs-gesture"},
               {"event": "terms accepted", "site": "example", "url": "https://app.example.com/legal/terms?x=1#y"},
               {"event": "terms accepted", "url": "https://evil.example.net/terms"},
               {"event": "consent accepted (basic identity)", "provider": "google"},
               {"event": "signin", "route": "sso", "outcome": "stopped", "reason": "Click <b>here</b>"},
               {"event": "page text", "text": "anything"}, "junk",
               {"event": "signin", "route": "magic-link", "outcome": "stopped", "reason": "message-stale"},
               {"event": "signin", "route": "magic-link", "outcome": "stopped", "reason": "https://app.example.com/x"}]
        self.assertEqual(SI.history(evs, "example", ["example.com"]), [
            ("signin", "sso ok"), ("signin", "autofill stopped (needs-gesture)"),
            ("terms accepted", "example https://app.example.com/legal/terms"), ("terms accepted", "example"),
            ("consent accepted", "(basic identity) example google"),
            ("signin", "magic-link stopped (message-stale)")])
        self.assertEqual(SI.history(None, "example", []), [])

    def test_history_lines_round_trip(self):
        e = {}
        for kind, det in SI.history([{"event": "terms accepted", "url": "https://app.example.com/terms"}], "example", ["example.com"]):
            kgfacts.event(e, "laptop", kind, det)
        lines = kgfacts.history_lines(e)
        self.assertEqual(len(lines), 1)
        self.assertTrue(lines[0].endswith("terms accepted example https://app.example.com/terms"), lines)
        self.assertEqual(kgfacts.events_from_lines(lines)[0]["event"], "terms accepted")


if __name__ == "__main__":
    unittest.main()
