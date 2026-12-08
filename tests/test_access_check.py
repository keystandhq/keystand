"""tools/access_check.py: shape, vocabulary and evidence rules for sites/access.json (docs/access.md)."""
import copy
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("access_check", ROOT / "tools" / "access_check.py")
ac = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ac)

GOOD = {"version": 1, "sites": {
    "groq": {"endToEnd": "yes", "signIn": ["google", "github"], "signUp": ["google"], "blockers": [], "humanSteps": [],
             "checked": [{"by": "live-run", "date": "2026-12-05", "result": "full lifecycle"}]},
    "serper": {"endToEnd": "after-setup", "signIn": ["password"], "signUp": ["password"], "blockers": ["password-only"],
               "humanSteps": ["Create a Serper account with email and password, then stay signed in"],
               "checked": [{"by": b, "date": "2026-12-08", "result": "email + password only"}
                           for b in ("public-page", "docs", "second-check")]},
}}


def bad(mutate):
    doc = copy.deepcopy(GOOD)
    mutate(doc)
    return ac.check(doc)


class AccessCheck(unittest.TestCase):
    def test_good(self):
        self.assertEqual(ac.check(GOOD), [])

    def test_real_file(self):
        self.assertEqual(ac.main(["access_check.py"]), 0)

    def test_vocabulary(self):
        self.assertTrue(bad(lambda d: d["sites"]["groq"].update(endToEnd="maybe")))
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["signIn"].append("facebook")))
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["blockers"].append("slow")))
        # passkey (a provider's Touch ID / passkey page: the human finishes) is a known blocker
        self.assertFalse(bad(lambda d: d["sites"]["serper"]["blockers"].append("passkey")))
        self.assertIn("passkey", ac.BLOCKERS)

    def test_kimi_is_one_site(self):
        import json
        doc = json.loads((ROOT / "sites" / "access.json").read_text())
        self.assertNotIn("moonshot", doc["sites"], "moonshot is kimi (recipes/kimi.json, the registry)")
        self.assertEqual(sorted(doc["sites"]["kimi"]["blockers"]), ["captcha", "passkey"])
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["checked"][0].update(by="hunch")))
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["checked"][0].update(date="Dec 5")))

    def test_shape(self):
        self.assertTrue(bad(lambda d: d["sites"]["groq"].update(extra=1)))
        self.assertTrue(bad(lambda d: d["sites"]["groq"].pop("checked")))
        self.assertTrue(bad(lambda d: d.update(more=1)))
        self.assertTrue(bad(lambda d: d["sites"]["groq"].update(checked=[])))

    def test_consistency(self):
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["humanSteps"].append("do a thing")))
        self.assertTrue(bad(lambda d: d["sites"]["serper"].update(humanSteps=[])))
        self.assertTrue(bad(lambda d: d["sites"]["serper"]["signIn"].append("google")))

    def test_password_only_needs_three_checks(self):
        self.assertTrue(bad(lambda d: d["sites"]["serper"]["checked"].pop()))

    def test_closed_or_captcha_needs_a_sighting(self):
        def closed(d):
            s = d["sites"]["groq"]
            s.update(endToEnd="no", signUp=[], blockers=["signups-closed"], humanSteps=["Nothing to do"])
            s["checked"] = [{"by": "docs", "date": "2026-12-08", "result": "notice"}]
        self.assertTrue(bad(closed))

    def test_no_personal_data(self):
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["checked"][0].update(result="signed in as someone@example.org")))
        self.assertTrue(bad(lambda d: d["sites"]["groq"]["checked"][0].update(result="key sk-abcdefghijklmnop")))


if __name__ == "__main__":
    unittest.main()
