"""The helper's HTTP API, run on a random port in a thread (no browser)."""
import json
import unittest

from _kg import FIXTURES, Server, fresh_home, kg


class PostRecipeTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def test_good_recipe_saved(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        with Server() as s:
            code, body = s.call("POST", "/recipes/example", r)
        self.assertEqual(code, 200, body)
        self.assertTrue((kg.USER_RECIPES / "example.json").exists())

    def test_poisoned_recipe_rejected(self):
        r = json.loads((FIXTURES / "bad" / "off-domain-check.json").read_text())
        with Server() as s:
            code, body = s.call("POST", "/recipes/example", r)
        self.assertEqual(code, 400)
        self.assertIn("check.url", body["error"])
        self.assertFalse((kg.USER_RECIPES / "example.json").exists())

    def test_web_origin_refused(self):
        with Server() as s:
            code, _ = s.call("POST", "/recipes/example", {}, headers={"Origin": "https://evil.test"})
        self.assertEqual(code, 403)


if __name__ == "__main__":
    unittest.main()
