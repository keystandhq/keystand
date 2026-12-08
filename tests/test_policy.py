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
import unittest.mock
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
                                "magic_links": False, "sso_providers": ["google", "github", "microsoft"],
                                "mint_approval": "popup", "revoke_approval": "popup", "delete_click_approval": "popup",
                                "recipe_review": "popup", "consent": "basic_only", "trusted_clicks": "delete_only",
                                "sso_popups": "off", "anonymous_telemetry": True})
        self.assertNotIn("anonymous_telemetry", P.for_job(None, None), "a job never carries per-machine settings")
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

    def test_sso_popups_default_off_human_only_per_profile(self):
        # docs/settings.md: Chrome may allow the site's pop-ups for one provider press only when a human turned it on
        self.assertEqual((P.DEFAULTS["sso_popups"], P.DENY["sso_popups"]), ("off", "off"))
        self.assertEqual(P.PRESETS["trusted-defaults"]["sso_popups"], "on")
        self.write({"version": 1})
        self.assertEqual(P.set_value(self.home, "sso_popups", "on", stdin=Term(False, "yes\n"), stdout=Term(True)), 2)
        self.assertEqual(P.set_value(self.home, "sso_popups", "on", as_json=True, stdin=Term(True, "yes\n"),
                                     stdout=Term(True)), 2)
        self.assertEqual(self.pol(), {})
        out = Term(True)
        self.assertEqual(P.set_value(self.home, "sso_popups", "on", stdin=Term(True, "yes\n"), stdout=out), 0)
        self.assertIn("pop-ups", out.getvalue())
        self.assertEqual(self.pol(), {"sso_popups": "on"})
        self.assertEqual(P.effective({"sso_popups": "on"}, {"sso_popups": "off"})[0]["sso_popups"], "off")
        vals, src = P.effective(None, {"sso_popups": "on"})
        self.assertEqual(vals["sso_popups"], "off", "a project can't turn it on")
        cfg = {"policy": {"sso_popups": "on"}, "profilePolicy": {"w@example.com": {"sso_popups": "off"}}}
        self.assertEqual(P.for_config(cfg, "w@example.com", None)["sso_popups"], "off")
        self.assertEqual(P.for_config(cfg, "me@example.com", None)["sso_popups"], "on")
        self.assertEqual(P.for_puller(cfg, "unknown", None)["sso_popups"], "off", "an unknown puller: the strictest")
        with unittest.mock.patch.dict(os.environ, {"KEYSTAND_SSO_POPUPS": "on"}):
            self.assertEqual(P.effective()[0]["sso_popups"], "off", "no env var loosens")
        self.assertEqual(P.set_value(self.home, "sso_popups", "off", stdin=Term(False), stdout=Term(False)), 0)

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


class ProfilePolicyTest(unittest.TestCase):
    """Per-Chrome-profile settings: config.json "profilePolicy" (global config only)."""
    WORK, ME = "work@corp.example", "me@example.com"

    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.cfg = self.home / "config.json"
        (self.home / "sites.json").write_text(json.dumps({"schema": "keystand.sites/1", "profiles": {
            self.WORK: {"firstSeen": "2026-12-01T00:00:00Z", "lastSeen": "2026-12-01T00:00:00Z"}},
            "sites": {"example": [{"profile": self.ME, "state": "signed-in", "source": "scan"}]}}))

    def write(self, d):
        self.cfg.write_text(json.dumps(d))

    def conf(self):
        return json.loads(self.cfg.read_text())

    def test_precedence_global_then_profile_then_project_tightens(self):
        g = {"sign_up": True, "sso_providers": ["google"]}
        prof = {"sign_up": False, "magic_links": True, "sso_providers": ["google", "github"]}
        vals, src = P.effective(g, None, prof)
        self.assertEqual((vals["sign_up"], vals["magic_links"], vals["sso_providers"]), (False, True, ["google", "github"]),
                         "a profile may tighten or loosen relative to global")
        self.assertEqual((src["sign_up"], src["sign_in"]), ("profile config", "default"))
        vals, src = P.effective(g, {"magic_links": False, "sign_up": True, "sso_providers": ["github", "microsoft"]}, prof)
        self.assertEqual((vals["magic_links"], vals["sign_up"], vals["sso_providers"]), (False, False, ["github"]),
                         "the project still only tightens")
        self.assertEqual(src["magic_links"], "project (.keystand.json)")
        self.assertIn("ignored", src["sign_up"])

    def test_for_config_picks_the_routed_profile(self):
        cfg = {"policy": {"sign_up": True}, "profilePolicy": {self.WORK: {"sign_up": False, "sign_in": False}}}
        self.assertFalse(P.for_config(cfg, self.WORK, None)["sign_in"])
        self.assertFalse(P.for_config(cfg, "WORK@corp.example", None)["sign_up"], "the email's case doesn't matter")
        self.assertTrue(P.for_config(cfg, self.ME, None)["sign_up"], "another profile gets the global values")
        self.assertTrue(P.for_config(cfg, None, None)["sign_up"], "a job routed to no profile gets the global values")
        for bad in ({"profilePolicy": {self.WORK: {"sign_in": "on"}}}, {"profilePolicy": ["x"]},
                    {"profilePolicy": {"": {}}}, {"profilePolicy": {self.ME: {"nope": True}}}, []):
            self.assertEqual(P.for_config(bad, None, None), P.DENY, f"broken {bad!r} fails closed for every job")
        self.assertEqual(storeconfig.check_project({"policy": {}})["policy"], {})
        with self.assertRaises(storeconfig.ConfigError):
            storeconfig.check_project({"profilePolicy": {self.WORK: {"sign_up": True}}})

    def test_puller_policy_unknown_gets_the_strictest(self):
        cfg = {"policy": {"sign_up": True, "magic_links": True},
               "profilePolicy": {self.WORK: {"sign_in": False}, self.ME: {"sso_providers": ["github"], "magic_links": True}}}
        self.assertEqual(P.for_puller(cfg, self.WORK, None), P.for_config(cfg, self.WORK, None))
        self.assertEqual(P.for_puller(cfg, "other@example.org", None)["sign_in"], True, "a profile without overrides: global")
        for unknown in (None, "", "unknown"):
            self.assertEqual(P.for_puller(cfg, unknown, {"sign_up": False}), {
                "sign_in": False, "sign_up": False, "accept_terms": False, "email_codes": True, "magic_links": True,
                "sso_providers": ["github"], **P.APPROVAL_DEFAULTS})
        self.assertEqual(P.strictest({"profilePolicy": {self.WORK: {"x": 1}}}, None), P.DENY)

    def test_profile_loosening_refused_without_a_tty(self):
        self.write({"version": 1})
        for js, tin, tout in ((False, Term(False, "yes\n"), Term(False)), (True, Term(True, "yes\n"), Term(True))):
            self.assertEqual(P.set_value(self.home, "sign_up", "on", profile=self.WORK, as_json=js, stdin=tin, stdout=tout), 2)
        self.assertNotIn("profilePolicy", self.conf())
        # at a TTY, with yes: written for that profile only
        out = Term(True)
        self.assertEqual(P.set_value(self.home, "sign_up", "on", profile=self.WORK, stdin=Term(True, "yes\n"), stdout=out), 0)
        self.assertIn(self.WORK, out.getvalue())
        self.assertEqual(self.conf()["profilePolicy"], {self.WORK: {"sign_up": True}})
        self.assertNotIn("policy", self.conf())

    def test_profile_tightening_works_anywhere(self):
        self.write({"version": 1})
        self.assertEqual(P.set_value(self.home, "sign_in", "off", profile=self.ME, as_json=True,
                                     stdin=Term(False), stdout=Term(False)), 0)
        self.assertEqual(P.set_value(self.home, "sso_providers", "google", profile="ME@example.com",
                                     stdin=Term(False), stdout=Term(False)), 0)
        self.assertEqual(self.conf()["profilePolicy"], {self.ME: {"sign_in": False, "sso_providers": ["google"]}},
                         "stored under the known spelling")
        # re-tightening an override that matches global but loosens nothing: fine; loosening the override back: refused
        self.assertEqual(P.set_value(self.home, "sign_in", "on", profile=self.ME, stdin=Term(False), stdout=Term(False)), 2)
        # a global loosening refused; a global change no profile's effective value loosens from: allowed
        self.assertEqual(P.set_value(self.home, "sign_up", "on", stdin=Term(False), stdout=Term(False)), 2)
        self.assertEqual(P.set_value(self.home, "sign_up", "off", stdin=Term(False), stdout=Term(False)), 0)

    def test_unset_semantics(self):
        self.write({"version": 1, "policy": {"sign_up": True},
                    "profilePolicy": {self.WORK: {"sign_up": False, "email_codes": False},
                                      self.ME: {"sign_up": False}}})
        no = dict(stdin=Term(False), stdout=Term(False))
        self.assertEqual(P.unset_value(self.home, "sign_up", **no), 2, "needs --profile or --all-profiles")
        self.assertEqual(P.unset_value(self.home, "sign_up", profile=self.WORK, all_profiles=True, **no), 2)
        # removing a tighter override when global is looser: loosening
        self.assertEqual(P.unset_value(self.home, "sign_up", profile=self.WORK, **no), 2)
        self.assertEqual(P.unset_value(self.home, "sign_up", all_profiles=True, as_json=True, **no), 2)
        self.assertEqual(self.conf()["profilePolicy"][self.WORK]["sign_up"], False)
        # email_codes off -> the global value (default on) is loosening too
        self.assertEqual(P.unset_value(self.home, "email_codes", profile=self.WORK, **no), 2)
        self.assertEqual(self.conf()["profilePolicy"][self.WORK].get("email_codes"), False)
        self.write({"version": 1, "policy": {"sign_up": False},
                    "profilePolicy": {self.WORK: {"sign_up": False, "email_codes": False}, self.ME: {"sign_up": True}}})
        self.assertEqual(P.unset_value(self.home, "sign_up", all_profiles=True, **no), 0, "tightening for me, same for work")
        self.assertEqual(self.conf()["profilePolicy"], {self.WORK: {"email_codes": False}})
        self.assertEqual(P.unset_value(self.home, "sign_up", profile=self.WORK, **no), 0, "nothing to remove")
        out = Term(True)
        self.assertEqual(P.unset_value(self.home, "email_codes", profile=self.WORK, stdin=Term(True, "yes\n"), stdout=out), 0)
        self.assertNotIn("profilePolicy", self.conf(), "an empty profilePolicy is removed")

    def test_unknown_profile_refused(self):
        self.write({"version": 1})
        err = io.StringIO()
        with unittest.mock.patch("sys.stderr", err):
            self.assertEqual(P.set_value(self.home, "sign_in", "off", profile="who@else.example",
                                         stdin=Term(False), stdout=Term(False)), 1)
            self.assertEqual(P.set_value(self.home, "sign_in", "off", profile="who@else.example", force_unknown_profile=True,
                                         stdin=Term(False), stdout=Term(False)), 2, "--force-unknown-profile only at a TTY")
        self.assertIn(self.WORK, err.getvalue())
        self.assertIn(self.ME, err.getvalue())
        self.assertNotIn("profilePolicy", self.conf())
        self.assertEqual(P.set_value(self.home, "sign_in", "off", profile="who@else.example", force_unknown_profile=True,
                                     stdin=Term(True), stdout=Term(True)), 0)
        self.assertEqual(self.conf()["profilePolicy"], {"who@else.example": {"sign_in": False}})
        self.assertEqual(P.known_profiles(self.home), [self.ME, self.WORK])

    def test_show_global_and_per_profile(self):
        self.write({"version": 1, "policy": {"sign_up": True}, "profilePolicy": {self.WORK: {"sign_up": False}}})
        out = io.StringIO()
        self.assertEqual(P.show(self.home, None, out=out), 0)
        self.assertIn("Per Chrome profile", out.getvalue())
        self.assertIn(self.WORK, out.getvalue())
        out = io.StringIO()
        self.assertEqual(P.show(self.home, {"sign_in": False}, as_json=True, out=out, profile=self.WORK), 0)
        d = json.loads(out.getvalue())
        self.assertEqual(d["profile"], self.WORK)
        self.assertEqual(d["settings"]["sign_up"], {"value": False, "source": "profile config"})
        self.assertEqual(d["settings"]["sign_in"]["source"], "project (.keystand.json)")
        self.assertEqual(d["settings"]["email_codes"]["source"], "default")
        out = io.StringIO()
        P.show(self.home, None, as_json=True, out=out, profile=self.ME)
        self.assertEqual(json.loads(out.getvalue())["settings"]["sign_up"]["source"], "global config")

    def test_job_policy_uses_the_routed_profile(self):
        old = kg.HOME
        kg.HOME = self.home
        try:
            self.write({"version": 1, "policy": {"email_codes": True},
                        "profilePolicy": {self.WORK: {"email_codes": False, "sign_up": True}}})
            d = Path(tempfile.mkdtemp())
            (d / ".git").mkdir()
            self.assertFalse(kg.job_policy(str(d), self.WORK)["email_codes"])
            self.assertTrue(kg.job_policy(str(d), self.WORK)["sign_up"])
            self.assertTrue(kg.job_policy(str(d), self.ME)["email_codes"])
            self.assertTrue(kg.job_policy(str(d), None)["email_codes"])
            (d / ".keystand.json").write_text(json.dumps({"policy": {"sign_up": False}}))
            self.assertFalse(kg.job_policy(str(d), self.WORK)["sign_up"], "the project tightens the profile's value")
        finally:
            kg.HOME = old

    def test_cli_profile_flag(self):
        env = {**os.environ, "HOME": str(self.home.parent / "clihome2"), "KEYSTAND_PROFILE": self.WORK}
        kh = Path(env["HOME"]) / ".keystand"
        kh.mkdir(parents=True, exist_ok=True)
        (kh / "sites.json").write_text((self.home / "sites.json").read_text())

        def run(*args):
            return subprocess.run([sys.executable, str(ROOT / "keystand-py"), *args], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, timeout=60)
        r = run("settings", "set", "sign_up", "on", "--profile", self.WORK)
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertIn("needs you at a terminal", r.stderr)
        r = run("settings", "set", "sign_in", "off", "--profile", self.WORK)
        self.assertEqual(r.returncode, 0, r.stderr)
        r = run("settings", "set", "sign_in", "off")   # KEYSTAND_PROFILE never picks the target: this is global
        self.assertEqual(r.returncode, 0, r.stderr)
        c = json.loads((kh / "config.json").read_text())
        self.assertEqual((c["policy"], c["profilePolicy"]), ({"sign_in": False}, {self.WORK: {"sign_in": False}}))
        r = run("settings", "unset", "sign_in", "--all-profiles", "--json")
        self.assertEqual(json.loads(r.stdout)["profiles"], [self.WORK], r.stderr)
        r = run("settings", "--json", "--profile", self.WORK)
        self.assertEqual(json.loads(r.stdout)["settings"]["sign_in"]["source"], "global config")


class ApprovalSettingsTest(unittest.TestCase):
    """docs/settings.md: every human-approval gate is a setting; same rules as the sign-in ones."""
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.cfg = self.home / "config.json"
        self.cfg.write_text(json.dumps({"version": 1}))

    def conf(self):
        return json.loads(self.cfg.read_text())

    def test_modes_defaults_project_and_strictest(self):
        for k, modes in P.ENUMS.items():
            self.assertEqual((P.DEFAULTS[k], P.DENY[k]), (modes[0], modes[0]))
        self.assertEqual(P.effective({"mint_approval": "trusted"}, {"mint_approval": "popup"})[0]["mint_approval"], "popup")
        vals, src = P.effective({"mint_approval": "popup"}, {"mint_approval": "trusted"})
        self.assertEqual(vals["mint_approval"], "popup")
        self.assertIn("ignored", src["mint_approval"])
        self.assertEqual(P.for_config({"policy": {"revoke_approval": "all"}}, None, None), P.DENY, "bad mode fails closed")
        cfg = {"policy": {"mint_approval": "trusted"}, "profilePolicy": {"w@example.com": {"mint_approval": "terminal"}}}
        self.assertEqual(P.for_puller(cfg, "unknown", None)["mint_approval"], "terminal")
        self.assertEqual(P.for_puller(cfg, "me@example.com", None)["mint_approval"], "trusted")
        self.assertEqual(P.parse_value("revoke_approval", "trusted-own"), "trusted_own")
        with self.assertRaises(P.PolicyError):
            P.parse_value("consent", "everything")
        self.assertTrue(P.loosens("revoke_approval", "trusted_own", "trusted"))
        self.assertFalse(P.loosens("revoke_approval", "trusted", "popup"))
        with unittest.mock.patch.dict(os.environ, {"KEYSTAND_MINT_APPROVAL": "trusted"}):
            self.assertEqual(P.effective()[0]["mint_approval"], "popup", "no env var loosens")

    def test_loosening_needs_a_tty_and_yes(self):
        self.assertEqual(P.set_value(self.home, "mint_approval", "trusted", stdin=Term(False, "yes\n"), stdout=Term(True)), 2)
        self.assertEqual(P.set_value(self.home, "mint_approval", "trusted", as_json=True, stdin=Term(True, "yes\n"),
                                     stdout=Term(True)), 2)
        self.assertNotIn("policy", self.conf())
        out = Term(True)
        self.assertEqual(P.set_value(self.home, "mint_approval", "trusted", stdin=Term(True, "yes\n"), stdout=out), 0)
        self.assertIn("create keys without asking", out.getvalue())
        self.assertEqual(self.conf()["policy"], {"mint_approval": "trusted"})
        self.assertEqual(P.set_value(self.home, "mint_approval", "popup", stdin=Term(False), stdout=Term(False)), 0,
                         "tightening works anywhere")

    def test_preset_one_yes(self):
        self.assertEqual(P.set_preset(self.home, "trusted-defaults", stdin=Term(False, "yes\n"), stdout=Term(False)), 2)
        self.assertNotIn("policy", self.conf())
        out = Term(True)
        self.assertEqual(P.set_preset(self.home, "trusted-defaults", stdin=Term(True, "yes\n"), stdout=out), 0)
        self.assertEqual(out.getvalue().count("Type yes"), 1, "one yes for the whole preset")
        self.assertEqual(self.conf()["policy"], P.PRESETS["trusted-defaults"])
        self.assertNotIn("consent", self.conf()["policy"], "consent = any is never in the preset")
        self.assertEqual(P.set_preset(self.home, "nope", stdin=Term(True, "yes\n"), stdout=Term(True)), 1)

    def test_cli_preset_without_tty_refused(self):
        env = {**os.environ, "HOME": str(self.home.parent / "clihome-preset")}
        Path(env["HOME"]).mkdir(exist_ok=True)
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "settings", "set", "--all", "trusted-defaults"],
                           env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertIn("needs you at a terminal", r.stderr)
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "settings", "set", "mint_approval", "popup"],
                           env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        r = subprocess.run([sys.executable, str(ROOT / "keystand-py"), "settings", "--json"], env=env,
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual(json.loads(r.stdout)["settings"]["mint_approval"]["value"], "popup")

    def test_history_events(self):
        e = {}
        kgfacts.event(e, "laptop", "mint approved by setting", "(trusted)")
        for kind, det in SI.history([{"event": "consent accepted (broad, by setting)", "provider": "github"}], "example", []):
            kgfacts.event(e, "laptop", kind, det)
        lines = kgfacts.history_lines(e)
        self.assertTrue(lines[0].endswith("mint approved by setting (trusted)"), lines)
        self.assertTrue(lines[1].endswith("consent accepted (broad, consent=any) example github"), lines)
        self.assertEqual([x["event"] for x in kgfacts.events_from_lines(lines)],
                         ["mint approved by setting", "consent accepted"])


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


class MachineSettingsTest(unittest.TestCase):
    """anonymous_telemetry (docs/telemetry.md): this build sends nothing, but reads the shared config without
    crashing, shows the setting, and changes it under the same rules (off anywhere, on only at a TTY)."""

    def test_accepted_shown_and_gated(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            (home / "config.json").write_text(json.dumps({"policy": {"anonymous_telemetry": False}}))
            vals, src = P.effective({"anonymous_telemetry": False})
            self.assertFalse(vals["anonymous_telemetry"])
            self.assertTrue(P.effective()[0]["anonymous_telemetry"], "on by default")
            self.assertNotIn("anonymous_telemetry", P.for_config({"policy": {"anonymous_telemetry": False}}, None, None))
            self.assertFalse(P.effective(None, {"anonymous_telemetry": False})[0]["anonymous_telemetry"])
            self.assertTrue(P.effective({"anonymous_telemetry": False}, {"anonymous_telemetry": True})[0]
                            ["anonymous_telemetry"] is False, "a project can't turn it on")
            with self.assertRaises(P.PolicyError):
                P.check_profiles({"me@example.com": {"anonymous_telemetry": False}})
            out = io.StringIO()
            self.assertEqual(P.show(home, out=out), 0)
            self.assertIn("anonymous_telemetry", out.getvalue())
            writes = []
            rc = P.set_value(home, "anonymous_telemetry", "on", stdin=Term(False), stdout=Term(False),
                             write=lambda p, d: writes.append(d))
            self.assertEqual((rc, writes), (2, []), "turning it on needs a human at a terminal")
            rc = P.set_value(home, "anonymous_telemetry", "on", stdin=Term(True, "yes\n"), stdout=Term(True),
                             write=lambda p, d: writes.append(d))
            self.assertEqual(rc, 0)
            self.assertTrue(writes[-1]["policy"]["anonymous_telemetry"])
            (home / "config.json").write_text("{}")
            rc = P.set_value(home, "anonymous_telemetry", "off", as_json=True, stdin=Term(False), stdout=Term(False),
                             write=lambda p, d: writes.append(d))
            self.assertEqual(rc, 0)
            self.assertFalse(writes[-1]["policy"]["anonymous_telemetry"])


class PresetCoverageTest(unittest.TestCase):
    def test_every_setting_is_in_the_preset_or_excluded(self):
        preset = P.PRESETS["trusted-defaults"]
        for name in list(P.BOOLS) + list(P.ENUMS):
            self.assertTrue(
                name in preset or name in P.PRESET_EXCLUDED,
                f"new setting {name!r}: add it to PRESETS['trusted-defaults'] (debug stage: the preset collects "
                "every new permission) or, if it is not a permission, to PRESET_EXCLUDED, in kgstores/policy.py "
                "and src/core/policy.ts")
        for name in preset:
            self.assertNotIn(name, P.PRESET_EXCLUDED, name)

    def test_preset_values_are_loosening(self):
        for name, v in P.PRESETS["trusted-defaults"].items():
            if name in P.ENUMS:
                self.assertIn(v, P.ENUMS[name])
                self.assertGreater(P.ENUMS[name].index(v), 0, name)
            else:
                self.assertIs(v, True, name)

    def test_ts_and_python_presets_match(self):
        import re
        ts = (ROOT / "src" / "core" / "policy.ts").read_text()
        body = re.search(r'"trusted-defaults": \{(.*?)\n  \},', ts, re.S).group(1)
        got = {}
        for k, v in re.findall(r'(\w+): ("[^"]*"|true|false),', body):
            got[k] = True if v == "true" else False if v == "false" else v.strip('"')
        self.assertEqual(got, P.PRESETS["trusted-defaults"])
        excl = re.search(r"PRESET_EXCLUDED: readonly string\[\] = \[(.*?)\];", ts, re.S).group(1)
        self.assertEqual(sorted(re.findall(r'"(\w+)",', excl)), sorted(P.PRESET_EXCLUDED))


if __name__ == "__main__":
    unittest.main()
