"""Recipe lint tests (the lint itself lands with `keystand-py recipe lint`)."""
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


class Engine3LintTest(unittest.TestCase):
    """Fields from the Latchkey ideas: label lists/regex, pick, expect, select, readKey.from,
    loginCookie, reauthPatterns, expiry, {date+N}."""

    def recipe(self):
        return json.loads((FIXTURES / "good" / "engine3.json").read_text())

    def test_engine3_fixture_needs_engine_3(self):
        r = self.recipe()
        self.assertEqual(kg.lint_recipe(r), ([], []))
        self.assertEqual(kg.recipe_min_engine(r), 3)
        self.assertGreaterEqual(kg.ENGINE, 3)

    def test_graceful_fields_need_no_new_engine(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        r.update(loginCookie="sid", reauthPatterns=["/sudo"], expiry={"days": 30})
        self.assertEqual(kg.lint_recipe(r)[0], [])
        self.assertEqual(kg.recipe_min_engine(r), 2)

    def test_no_expiry_choice_warns(self):
        r = self.recipe()
        r["steps"][3]["option"] = ["No expiration"]
        errs, warns = kg.lint_recipe(r)
        self.assertEqual(errs, [])
        self.assertTrue(any("prefer an expiry" in w for w in warns), warns)

    def test_pick_without_note_warns(self):
        r = self.recipe()
        del r["steps"][4]["note"]
        self.assertTrue(any("picks by position" in w for w in kg.lint_recipe(r)[1]))

    def test_regex_rules(self):
        ok = ["(?:new|create) (?:api )?key", "new key|create key", "[a-z]+ key", "((ab)+)c"]
        bad = ["(a+)+", "(x*)*y", "((?:a)?)+", "a{2,}", "(?=x)", "(?<n>x)", r"(a)\1", "(", "", "x" * 101]
        for s in ok:
            self.assertIsNone(kg.regex_problem(s), s)
        for s in bad:
            self.assertIsNotNone(kg.regex_problem(s), s)

    def test_label_lists_checked(self):
        r = self.recipe()
        r["steps"][0]["text"] = []
        self.assertTrue(any("steps[0].text" in e for e in kg.lint_recipe(r)[0]))
        r["steps"][0]["text"] = ["x" * 81]
        self.assertTrue(any("steps[0].text" in e for e in kg.lint_recipe(r)[0]))
        r = self.recipe()
        r["revoke"]["menuItem"] = [1]
        self.assertTrue(any("revoke.menuItem" in e for e in kg.lint_recipe(r)[0]))

    def test_response_read_needs_url_prefix_with_path(self):
        r = self.recipe()
        r["steps"][6]["urlPrefix"] = "https://app.example.com"
        self.assertTrue(any("include a path" in e for e in kg.lint_recipe(r)[0]))
        del r["steps"][6]["urlPrefix"]
        self.assertTrue(any("urlPrefix" in e for e in kg.lint_recipe(r)[0]))

    def test_key_pattern_reads_dotted_keys(self):
        dotted = ("feedface0" * 4)[:32] + "." + "fake0" * 5
        self.assertEqual(kg.KEY_RE.findall(f"key {dotted}. Next"), [dotted])
        self.assertEqual(kg.KEY_RE.findall("feed...face and generativelanguage.googleapis.com"), [])

    def test_scrubber_keeps_new_fields_and_masks_dotted_keys(self):
        r = self.recipe()
        r["steps"][0]["note"] = "x"
        dotted = ("feedface0" * 4)[:32] + "." + "fake0" * 5
        r["reauthPatterns"].append(f"key {dotted}")
        s = kg.scrub_recipe(r)
        self.assertEqual(s["loginCookie"], "__Secure-session")
        self.assertEqual(s["expiry"], {"days": 90})
        self.assertEqual(s["steps"][6]["from"], "response")
        self.assertNotIn("note", s["steps"][0])
        self.assertNotIn(dotted[:20], json.dumps(s))


class RevokeRowIdentityTest(unittest.TestCase):
    """Engine 4: icon-only row buttons (rowButtonSelector), rows picked by masked display when the
    only row ID is key-like (z.ai), or by label + key suffix when no masked key shows (OpenRouter)."""

    def recipe(self, **rv):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        r["revoke"] = rv
        return r

    def errs(self, **rv):
        return kg.lint_recipe(self.recipe(**rv))[0]

    def test_selector_makes_rowbutton_optional(self):
        self.assertEqual(self.errs(rowButtonSelector="td:last-child .cursor-pointer", confirmButton=None), [])
        self.assertEqual(self.errs(rowButtonSelector="td:last-child .cursor-pointer", rowButton=None), [])
        self.assertTrue(any("rowButton: required" in e for e in self.errs(menuItem="Delete")))
        self.assertTrue(any("rowButton: required" in e for e in self.errs(rowButton=None)))
        self.assertEqual(kg.recipe_min_engine(self.recipe(rowButtonSelector="td .x")), 4)
        self.assertEqual(kg.recipe_min_engine(self.recipe(rowButton="Revoke")), 2)

    def test_selector_rules(self):
        for bad, why in [("", "1-100"), ("x" * 101, "1-100"), (5, "1-100"),
                         ("a:has(b):has(c)", ":has("), ("td .a, td .b", "one selector"),
                         ('[data-owner="someone@example.com"]', "no emails"),
                         ("[data-row-key=" + "abc123" * 5 + "]", "no emails"),
                         ("[data-id=12345678]", "no emails"),
                         ('[title="a-very-long-per-account-value"]', "short")]:
            with self.subTest(bad=bad):
                es = self.errs(rowButtonSelector=bad)
                self.assertTrue(any("rowButtonSelector" in e and why in e for e in es), es)
        # Fine inside revoke even with destructive-looking class names; not allowed in steps at all.
        self.assertEqual(self.errs(rowButtonSelector="td:last-child .delete-icon"), [])
        r = self.recipe(rowButton="Revoke")
        r["steps"][0]["rowButtonSelector"] = "td .x"
        self.assertTrue(kg.lint_recipe(r)[0])

    def test_row_text_rules_and_render(self):
        self.assertEqual(self.errs(rowButton="Row actions", rowText="{label}({last3})"), [])
        self.assertEqual(kg.recipe_min_engine(self.recipe(rowButton="x", rowText="{label}({last3})")), 4)
        for bad in ["{label}", "({last3})", "{label}({last2})", "{label}{last3}{last4}", "{label}{name}{last3}",
                    "{label} someone@example.com {last3}", 7]:
            with self.subTest(bad=bad):
                self.assertTrue(any("rowText" in e for e in self.errs(rowButton="x", rowText=bad)))
        key = "sk-test-" + "k9" * 12 + "ad3f"
        self.assertEqual(kg.render_row_text("{label}({last3})", "agent-1", key), "agent-1(d3f)")
        self.assertEqual(kg.render_row_text("{last4} {label}", "agent-1", key), "ad3f agent-1")
        self.assertIsNone(kg.render_row_text("{label}({last3})", None, key))
        self.assertIsNone(kg.render_row_text("{label}", "agent-1", key))

    def test_schema_mirrors_lint(self):
        sch = json.loads((ROOT / "schema" / "recipe.schema.json").read_text())
        props = sch["properties"]["revoke"]["oneOf"][1]["properties"]
        self.assertEqual(set(props), kg.REVOKE_KEYS)

    # ---- site_record / match / revoke job args ----

    KEY = "feedface0feedface0feedface0feed1.secretpartXYZ9cDeF"

    def zai_rows(self):
        masked = "data-row-key=[KEY-LIKE 32 chars, starts feed…]"
        return [{"display": "feed...cDeF", "text": "agent-one [KEY] feed...cDeF", "ids": [masked]},
                {"display": "abcd...wxyz", "text": "agent-two [KEY] abcd...wxyz", "ids": [masked]}]

    def test_masked_id_row_recorded_by_display(self):
        rows = self.zai_rows()
        row, how = kg.match_rows(rows, self.KEY, "")
        self.assertIs(row, rows[0])
        self.assertEqual(how, ("mask-fits-one-row", "strong"))
        rec = kg.site_record(row, *how, rows=rows, key=self.KEY)
        self.assertIsNone(rec["siteKeyId"])
        self.assertEqual((rec["rowBy"], rec["display"], rec["confidence"]), ("display", "feed...cDeF", "strong"))
        # The same display twice on the page: no identity (revoke will refuse).
        dup = rows + [dict(rows[0], text="agent-three")]
        self.assertIsNone(kg.site_record(rows[0], "diff-at-creation", "certain", rows=dup, key=self.KEY)["rowBy"])
        # Two different displays that both fit the key: no identity either.
        fits2 = rows + [{"display": "feedf...DeF", "text": "x", "ids": []}]
        self.assertIsNone(kg.site_record(rows[0], "diff-at-creation", "certain", rows=fits2, key=self.KEY)["rowBy"])
        # No picture of the page: don't claim uniqueness.
        self.assertIsNone(kg.site_record(rows[0], "diff-at-creation", "certain")["rowBy"])
        # A real (non-key-like) site ID always wins.
        rid = dict(rows[0], ids=["data-id=row-abc123"])
        self.assertEqual(kg.site_record(rid, "x", "certain")["rowBy"], "siteKeyId")

    def test_rows_without_display_never_crash_mask_matching(self):
        rows = [{"display": None, "text": "agent-one (d3f) Never $0.000", "ids": []}]
        self.assertEqual(kg.match_rows(rows, self.KEY, "")[1], ("mask-fits-none", "none"))

    def test_row_text_match(self):
        key = "sk-test-" + "k9" * 12 + "ad3f"
        rows = [{"display": None, "text": "agent-one (d3f) Never $0.000", "ids": []},
                {"display": None, "text": "agent-two (d3f) Never $0.000", "ids": []},
                {"display": None, "text": "agent-one (a01) Never $0.000", "ids": []}]
        lit = kg.render_row_text("{label}({last3})", "agent-one", key)
        row, how = kg.match_rows(rows, key, "sk-test-", "agent-one", lit)
        self.assertIs(row, rows[0])
        self.assertEqual(how, ("label+key-suffix", "strong"))
        rec = kg.site_record(row, *how, rows=rows, key=key, row_match=lit)
        self.assertEqual((rec["rowBy"], rec["rowMatch"]), ("rowText", "agent-one(d3f)"))
        twice = rows + [dict(rows[0])]
        self.assertEqual(kg.match_rows(twice, key, "sk-test-", "agent-one", lit), (None, ("row-text-2-rows", "ambiguous")))

    def test_short_tail_plus_own_label_is_strong(self):
        key = "sk-proj-" + "k9" * 20 + "WxYz"
        rows = [{"display": "sk-...WxYz", "text": "agent-one Active sk-...WxYz", "ids": []},
                {"display": "sk-...b23C", "text": "old Active sk-...b23C", "ids": []}]
        self.assertEqual(kg.match_rows(rows, key, "sk-", "agent-one"), (rows[0], ("mask+label", "strong")))
        self.assertEqual(kg.match_rows(rows, key, "sk-")[1], ("mask-fits-one-row", "weak"))       # no label
        other = [dict(rows[0], text="someone Active sk-...WxYz"), rows[1]]
        self.assertEqual(kg.match_rows(other, key, "sk-", "agent-one")[1], ("mask-fits-one-row", "weak"))
        twice = rows + [{"display": "sk-...zzzz", "text": "agent-one Revoked sk-...zzzz", "ids": []}]
        self.assertEqual(kg.match_rows(twice, key, "sk-", "agent-one")[1], ("mask-fits-one-row", "weak"))

    def test_tail_only_display_counts_all_shown_chars(self):
        # ElevenLabs shows "••••••123a" (no "sk_" prefix): the 4 shown characters are all random.
        key = "sk_" + "k9" * 20 + "123a"
        self.assertEqual(kg.visible_random("\u2022" * 6 + "123a", "sk_"), 4)
        self.assertEqual(kg.visible_random("sk-...WxYz", "sk-"), 4)
        rows = [{"display": "\u2022" * 6 + "123a", "text": "agent-one \u2022\u2022\u2022\u2022\u2022\u2022123a Dec 5", "ids": []}]
        self.assertEqual(kg.match_rows(rows, key, "sk_", "agent-one"), (rows[0], ("mask+label", "strong")))

    def test_tooltip_attribute_is_not_a_site_id(self):
        self.assertIsNone(kg.site_id({"ids": ["data-state=closed", "data-agent-tooltip=Disable"]}))
        self.assertEqual(kg.site_id({"ids": ["data-agent-tooltip=Disable", "data-row-key=rowfake01"]}), "rowfake01")

    def entry(self, **sr):
        return {"id": "k1", "site": "example", "label": "agent-one", "status": "active", "siteRecord": sr}

    def test_revoke_job_args(self):
        rec = self.recipe(rowButtonSelector="td:last-child .cursor-pointer", confirmButton=None, note="free text")
        # By display (no site key ID): engine 4, display carried, no siteKeyId.
        e = self.entry(display="feed...cDeF", siteKeyId=None, confidence="strong", rowBy="display")
        args, need, prob = kg.revoke_job_args(e, rec, self.KEY)
        self.assertIsNone(prob)
        self.assertEqual(need, 4)
        self.assertEqual(args["display"], "feed...cDeF")
        self.assertNotIn("siteKeyId", args)
        self.assertEqual(args["rowButtonSelector"], "td:last-child .cursor-pointer")
        self.assertNotIn("note", args)
        self.assertEqual(args["url"], rec["keysPage"])
        # The recorded display must still fit the key from the recovery store.
        self.assertIn("doesn't fit", kg.revoke_job_args(e, rec, "zz" + self.KEY)[2])
        # Weak/unknown confidence, or no identity at all: refused (never position or name).
        self.assertIn("keystand-py match", kg.revoke_job_args(dict(e, siteRecord=dict(e["siteRecord"], confidence="weak")), rec)[2])
        self.assertIn("no way to find", kg.revoke_job_args(self.entry(display="feed...cDeF", confidence="certain"), rec)[2])
        self.assertIn("no way to find", kg.revoke_job_args(self.entry(display="feed...cDeF", confidence="certain", rowBy="display"
                                                                      ) | {"siteRecord": {"confidence": "certain", "rowBy": "display"}}, rec)[2])
        # Site key ID: the old path, recipe engine only.
        args, need, _ = kg.revoke_job_args(self.entry(display="ex_ab…cd", siteKeyId="k-1", confidence="certain"), self.recipe(rowButton="Revoke"))
        self.assertEqual((args["siteKeyId"], need), ("k-1", 2))
        self.assertNotIn("display", args)
        # rowText: the filled literal goes out, not the template; it must agree with label + key.
        rt = self.recipe(rowButton="Row actions", rowText="{label}({last3})")
        key = "sk-test-" + "k9" * 12 + "ad3f"
        e = self.entry(display=None, confidence="strong", rowBy="rowText", rowMatch="agent-one(d3f)")
        args, need, prob = kg.revoke_job_args(e, rt, key)
        self.assertEqual((args["rowText"], need, prob), ("agent-one(d3f)", 4, None))
        self.assertIn("doesn't match", kg.revoke_job_args(e, rt, key[:-1] + "x")[2])
        self.assertIn("doesn't know how to revoke", kg.revoke_job_args(e, {"keysPage": "https://x"})[2])


class ScopePlaceholderTest(unittest.TestCase):
    """{scope:NAME} in click text picks the user's own org/project; values come from --scope."""

    R = {"steps": [{"action": "click", "text": "Select projects"},
                   {"action": "click", "text": "{scope:project}"},
                   {"action": "fill", "selector": "input", "value": "{label}"}]}

    def test_renders_to_flexible_anchored_textre(self):
        import re
        out, missing = kg.render_scope(self.R, {"project": "acme-golf"})
        self.assertEqual(missing, [])
        step = out["steps"][1]
        self.assertNotIn("text", step)
        self.assertTrue(re.fullmatch(f"(?:{step['textRe']})", "Acme Golf", re.I))
        self.assertFalse(re.fullmatch(f"(?:{step['textRe']})", "Acme Dance", re.I))
        self.assertEqual(self.R["steps"][1]["text"], "{scope:project}")   # the original is untouched

    def test_missing_scope_is_reported(self):
        self.assertEqual(kg.render_scope(self.R, {})[1], ["project"])

    def test_values_are_regex_escaped(self):
        import re
        step = kg.render_scope(self.R, {"project": "a.b"})[0]["steps"][1]
        self.assertFalse(re.fullmatch(f"(?:{step['textRe']})", "axb", re.I))


class InjectionHardeningTest(unittest.TestCase):
    """Zero-width / look-alike characters can't sneak destructive words past lint; risky areas are refused."""

    def steps_with(self, step):
        r = {"site": "example", "domains": ["example.com"], "envVar": "EXAMPLE_API_KEY",
             "startUrl": "https://example.com/keys", "learnedBy": "agent", "verified": {"level": "docs-only"},
             "steps": [step, {"action": "click", "text": "Create", "mints": True}, {"action": "readKey", "prefix": "ex_"}]}
        return kg.lint_recipe(r, "example")[0]

    def test_zero_width_and_homoglyphs_are_caught(self):
        for t in ("De​lete", "Rеvоkе"):
            errs = self.steps_with({"action": "click", "text": t})
            self.assertTrue(any("destructive" in e or "invisible" in e for e in errs), (t, errs))

    def test_risky_selectors_refused(self):
        for sel in (".danger-zone .btn", "#invite-member", "a[href*=billing]", "button.sign-out", "[data-webhook]"):
            errs = self.steps_with({"action": "click", "selector": sel})
            self.assertTrue(any("risky area" in e for e in errs), (sel, errs))

    def test_benign_words_pass(self):
        for t in ("New key", "Create API key", "Generate token", "Continue", "Remember me", "Members only docs?"):
            errs = [e for e in self.steps_with({"action": "click", "text": t}) if "risky" in e or "destructive" in e]
            if t.startswith("Members"):
                continue   # 'members' is deliberately risky
            self.assertEqual(errs, [], t)


class SignInLintTest(unittest.TestCase):
    """recipe.signIn (docs/agent-sign-in.md): optional, strict; ignored by older engines (no ENGINE gate)."""

    def lint(self, si):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        r["signIn"] = si
        return kg.lint_recipe(r)[0], r

    def test_good(self):
        for si in ({"sso": ["google", "github"]}, {"emailCode": {"from": "example.com"}},
                   {"sso": ["microsoft"], "emailCode": {"from": "noreply", "since": 10}, "note": "x"}):
            errs, r = self.lint(si)
            self.assertEqual(errs, [], si)
            self.assertEqual(kg.recipe_min_engine(r), 2, "degrades gracefully: no newer engine needed")

    def test_bad(self):
        for si, want in (([], "signIn: must be an object"), ({}, "signIn: needs sso or emailCode"),
                         ({"sso": ["google"], "password": "x"}, "signIn: unknown field 'password'"),
                         ({"sso": []}, "signIn.sso"), ({"sso": ["google", "google"]}, "signIn.sso"),
                         ({"sso": ["apple"]}, "signIn.sso"), ({"sso": "google"}, "signIn.sso"),
                         ({"emailCode": {}}, "signIn.emailCode"), ({"emailCode": {"from": ""}}, "signIn.emailCode"),
                         ({"emailCode": {"from": "a", "since": 61}}, "signIn.emailCode"),
                         ({"emailCode": {"from": "a", "since": True}}, "signIn.emailCode"),
                         ({"emailCode": {"from": "a", "want": "link"}}, "signIn.emailCode"),
                         ({"emailCode": {"from": "someone@example.com"}}, "contains an email address")):
            errs, _ = self.lint(si)
            self.assertTrue(any(want in e for e in errs), (si, errs))

    def test_api_step_url_off_domain(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        r["kind"] = "api"
        r["apiSteps"] = [{"action": "post", "url": "https://evil.example.com/v1/agent/identity",
                          "body": {"type": "anonymous"}, "capture": "identity_assertion"}]
        r["steps"] = []
        r["domains"] = {"value": {"official": ["polar.sh", "api.polar.sh"]}}
        self.assertIn("apiSteps[0].url: must be an https URL on the recipe domains", kg.lint_recipe(r)[0])
