"""Recipe lint tests (the lint itself lands with `keygal recipe lint`)."""
import json
import unittest

from _kg import FIXTURES, ROOT, kg


class HarnessTest(unittest.TestCase):
    def test_script_loads(self):
        self.assertTrue(callable(kg.main))
        self.assertTrue(str(kg.HOME).startswith(str(kg.Path.home())))

    def test_fixtures_are_json(self):
        for f in sorted(FIXTURES.glob("*/*.json")):
            with self.subTest(f=f.name):
                json.loads(f.read_text())

    def test_repo_recipes_are_json(self):
        for f in sorted((ROOT / "recipes").glob("*.json")):
            with self.subTest(f=f.name):
                self.assertEqual(json.loads(f.read_text())["site"], f.stem)

    def test_mask_fits(self):
        self.assertTrue(kg.mask_fits("virlo_tkn_03uM••••", "virlo_tkn_03uMabcdef"))
        self.assertFalse(kg.mask_fits("virlo_tkn_03uX••••", "virlo_tkn_03uMabcdef"))


if __name__ == "__main__":
    unittest.main()
