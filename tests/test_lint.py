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


GOOD = sorted((FIXTURES / "good").glob("*.json"))
BAD = json.loads((FIXTURES / "bad" / "expected.json").read_text())


class LintTest(unittest.TestCase):
    def test_good_fixtures_pass(self):
        self.assertTrue(GOOD)
        for f in GOOD:
            with self.subTest(f=f.name):
                errs, _ = kg.lint_recipe(json.loads(f.read_text()))
                self.assertEqual(errs, [])

    def test_bad_fixtures_fail_for_the_right_reason(self):
        for name, want in BAD.items():
            with self.subTest(f=name):
                errs, _ = kg.lint_recipe(json.loads((FIXTURES / "bad" / f"{name}.json").read_text()))
                self.assertTrue(any(want in e for e in errs), f"{name}: wanted '{want}' in {errs}")

    def test_every_bad_fixture_is_listed(self):
        files = {f.stem for f in (FIXTURES / "bad").glob("*.json")} - {"expected"}
        self.assertEqual(files, set(BAD))

    def test_repo_recipes_pass_lint(self):
        res = kg.lint_files(sorted((ROOT / "recipes").glob("*.json")))
        self.assertEqual(len(res), len(list((ROOT / "recipes").glob("*.json"))))
        for f, (errs, _) in res.items():
            with self.subTest(f=f.name):
                self.assertEqual(errs, [])

    def test_site_must_match_filename(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        self.assertTrue(any("file name" in e for e in kg.lint_recipe(r, "other")[0]))

    def test_duplicate_envvar_across_files(self):
        import tempfile
        d = kg.Path(tempfile.mkdtemp())
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        (d / "example.json").write_text(json.dumps(r))
        r2 = dict(r, site="example2")
        (d / "example2.json").write_text(json.dumps(r2))
        res = kg.lint_files([d / "example.json", d / "example2.json"])
        self.assertTrue(any("also used by" in e for e in res[d / "example2.json"][0]))

    def test_docs_only_and_placeholder_warnings(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        r["verified"]["level"] = "docs-only"
        r["revoke"]["rowButton"] = "Actions for {rowName}"
        errs, warns = kg.lint_recipe(r)
        self.assertEqual(errs, [])
        self.assertTrue(any("docs-only" in w for w in warns))
        self.assertTrue(any("{rowName}" in w for w in warns))

    def test_url_on(self):
        self.assertTrue(kg.url_on("https://a.b.example.com/x", ["example.com"]))
        self.assertTrue(kg.url_on("https://example.com", ["example.com"]))
        self.assertFalse(kg.url_on("https://badexample.com", ["example.com"]))
        self.assertFalse(kg.url_on("https://example.com:8443/", ["example.com"]))
        self.assertFalse(kg.url_on("javascript:alert(1)", ["example.com"]))


class NormalizeTest(unittest.TestCase):
    def test_recorded_recipe_is_tidied_and_passes(self):
        rec = {"site": "example", "envVar": "EXAMPLE_API_KEY", "startUrl": "https://app.example.com/keys",
               "steps": [{"action": "click", "text": "New key", "selector": "#new", "url": "https://app.example.com/keys"},
                         {"action": "fill", "selector": "#name", "value": "my key", "label": "#name"},
                         {"action": "click", "text": "Create", "selector": "#go", "url": "https://app.example.com/keys"},
                         {"action": "readKey", "prefix": "ex_", "selector": None, "via": "dom"}]}
        r = kg.normalize_user_recipe(rec, "example")
        self.assertEqual(r["domains"], ["example.com"])
        self.assertTrue(r["steps"][2]["mints"])
        self.assertNotIn("url", r["steps"][0])
        self.assertNotIn("via", r["steps"][3])
        self.assertEqual(kg.lint_recipe(r, "example")[0], [])

    def test_off_domain_check_still_rejected(self):
        r = json.loads((FIXTURES / "bad" / "off-domain-check.json").read_text())
        r = kg.normalize_user_recipe(r, "example")
        self.assertTrue(kg.lint_recipe(r, "example")[0])


class ScrubTest(unittest.TestCase):
    def test_scrub_fixtures(self):
        d = FIXTURES / "scrub"
        cases = sorted(d.glob("*.in.json"))
        self.assertGreaterEqual(len(cases), 3)
        for f in cases:
            with self.subTest(f=f.name):
                want = json.loads((d / f.name.replace(".in.", ".out.")).read_text())
                self.assertEqual(kg.scrub_recipe(json.loads(f.read_text())), want)

    def test_scrubbed_output_has_no_pii(self):
        for f in sorted((FIXTURES / "scrub").glob("*.in.json")):
            s = json.dumps(kg.scrub_recipe(json.loads(f.read_text())))
            self.assertNotIn("@", s.replace("[email]", ""))
            self.assertIsNone(kg.KEY_RE.search(s))

    def test_submit_url_falls_back_when_long(self):
        big = {"site": "example", "steps": [{"action": "click", "text": "Next page please"}] * 400}
        url, fits = kg.submit_url("example", kg.scrub_recipe(big))
        self.assertFalse(fits)
        self.assertNotIn("recipe=", url)
        self.assertTrue(kg.submit_url("example", {"site": "example"})[1])
