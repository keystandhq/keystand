"""Engine 7 and the safety fixes from the 20-site live run (715432c), helper side: structural row "ids" (Cohere's
data-component=ApiKeyName, Sentry's TableRow) are never a site key ID; revoke jobs carry every identity for the
engine to check before it clicks; typed confirmations (revoke.confirmType) and readKey.reveal are linted, gated and
filled; a revoke is never requeued; the key check's User-Agent and Cloudflare 403s; drive --session."""
import contextlib
import io
import json
import sys
import time
import unittest
import urllib.error

from _kg import FIXTURES, ROOT, kg


def recipe(**rv):
    r = json.loads((FIXTURES / "good" / "full.json").read_text())
    r["revoke"] = {"rowButton": "Delete", "confirmButton": "Delete", **rv}
    return r


def errs(r):
    return kg.lint_recipe(r)[0]


class StructuralIdTest(unittest.TestCase):
    COHERE = [{"display": "•" * 7 + "a12B", "text": "keyrack-cohere-test •••••••a12B Rename Delete",
               "ids": ["data-testid=td-before", "data-component=ApiKeyName", "data-component=ApiKeyString",
                       "data-source-file=KeyPreview.tsx", "data-component=ApiKeyActions", "data-element=Button"]},
              {"display": "•" * 7 + "cd3E", "text": "default •••••••cd3E Rename Delete",
               "ids": ["data-testid=td-before", "data-component=ApiKeyName", "data-component=ApiKeyString",
                       "data-source-file=KeyPreview.tsx", "data-component=ApiKeyActions", "data-element=Button"]}]

    def test_component_and_source_attributes_are_not_ids(self):
        for row in self.COHERE:
            self.assertIsNone(kg.site_id(row))
        self.assertIsNone(kg.site_id({"ids": ["data-sentry-component=TableRow"]}))
        self.assertIsNone(kg.site_id({"ids": ["reactKey=TableRow"]}))
        self.assertEqual(kg.site_id({"ids": ["data-row-key=rowfake01"]}), "rowfake01")

    def test_cohere_rows_are_recorded_by_display(self):
        key = "cohere_" + "k9" * 15 + "a12B"
        rec = kg.site_record(self.COHERE[0], "mask+label", "strong", rows=self.COHERE, key=key)
        self.assertEqual((rec["siteKeyId"], rec["rowBy"]), (None, "display"))

    def test_an_id_shared_by_several_rows_is_dropped(self):
        rows = [{"display": None, "text": "a", "ids": ["data-key=shared01"]}, {"display": None, "text": "b", "ids": ["data-key=shared01"]}]
        self.assertIsNone(kg.site_record(rows[0], "x", "certain", rows=rows)["siteKeyId"])

    def test_a_ledger_with_a_structural_id_must_be_matched_again(self):
        e = {"id": "k1", "site": "cohere", "label": "keyrack-cohere-test", "status": "active",
             "siteRecord": {"siteKeyId": "ApiKeyName", "display": "•" * 7 + "a12B", "confidence": "strong", "rowBy": "siteKeyId"}}
        self.assertIn("no way to find", kg.revoke_job_args(e, recipe())[2])

    def test_revoke_job_carries_every_identity(self):
        e = {"id": "k1", "site": "example", "label": "agent-one", "status": "active",
             "siteRecord": {"siteKeyId": "row-abc123", "display": "ex_ab…cd", "confidence": "certain"}}
        args, _, prob = kg.revoke_job_args(e, recipe())
        self.assertIsNone(prob)
        self.assertEqual((args["siteKeyId"], args["expectDisplay"], args["name"]), ("row-abc123", "ex_ab…cd", "agent-one"))


class ConfirmTypeTest(unittest.TestCase):
    def test_lint(self):
        for ok in ("{label}", "{siteLabel}", "DELETE", "Delete"):
            with self.subTest(ok=ok):
                self.assertEqual(errs(recipe(confirmType=ok)), [])
        for bad in ("delete it", "DELETE!", "x" * 21, "{name}", "", 3, "someone@example.com"):
            with self.subTest(bad=bad):
                self.assertTrue(any("confirmType" in x for x in errs(recipe(confirmType=bad))))
        self.assertTrue(any("needs a confirmButton" in x for x in errs(recipe(confirmType="DELETE", confirmButton=None))))

    def test_engine_gate(self):
        self.assertGreaterEqual(kg.ENGINE, 7)   # 8: checkPerms (tests/test_engine8_perms.py)
        self.assertEqual(kg.recipe_min_engine(recipe(confirmType="DELETE")), 7)
        self.assertLess(kg.recipe_min_engine(recipe()), 7)

    def test_value_is_filled_by_the_helper(self):
        e = {"id": "k1", "site": "example", "label": "agent-one", "status": "active",
             "siteRecord": {"siteKeyId": "row-abc123", "confidence": "certain"}}
        for ct, want in (("{label}", "agent-one"), ("DELETE", "DELETE")):
            args, need, _ = kg.revoke_job_args(e, recipe(confirmType=ct))
            self.assertEqual((args["confirmValue"], need), (want, 7))
            self.assertNotIn("confirmType", args)
        # a renamed ledger label keeps the name on the site (siteLabel)
        e2 = dict(e, label="new-name", siteLabel="agent-one")
        self.assertEqual(kg.revoke_job_args(e2, recipe(confirmType="{siteLabel}"))[0]["confirmValue"], "agent-one")
        # {label} types the same name: the one the site shows, never the local rename
        self.assertEqual(kg.revoke_job_args(e2, recipe(confirmType="{label}"))[0]["confirmValue"], "agent-one")

    def test_discovered_rows_get_no_revoke_job(self):
        e = {"id": "k1", "site": "example", "label": None, "siteLabel": "old laptop", "status": "active",
             "siteRecord": {"siteKeyId": "row-abc123", "confidence": "strong", "rowBy": "siteKeyId"}}
        self.assertIsNone(kg.revoke_job_args(e, recipe())[2])
        for extra in ({"origin": "discovered"}, {"valueKnown": False},
                      {"siteRecord": dict(e["siteRecord"], matchedBy="discover")}):
            with self.subTest(extra=extra):
                args, _, prob = kg.revoke_job_args(dict(e, **extra), recipe())
                self.assertIsNone(args)
                self.assertIn("discovered, not made by Keystand", prob)


class RevealTest(unittest.TestCase):
    def with_reveal(self, rv):
        r = recipe()
        next(s for s in r["steps"] if s["action"] == "readKey")["reveal"] = rv
        return r

    def test_lint(self):
        for ok in ({"text": "Show API key"}, {"text": ["Show", "Reveal"]}, {"selector": "button[aria-label=Reveal]"}):
            with self.subTest(ok=ok):
                self.assertEqual(errs(self.with_reveal(ok)), [])
                self.assertEqual(kg.recipe_min_engine(self.with_reveal(ok)), 9)
        for bad in ({}, {"text": "Show", "selector": "b"}, {"href": "x"}, "Show", {"text": "Delete key"},
                    {"text": "Billing"}, {"selector": "a, b"}):
            with self.subTest(bad=bad):
                self.assertTrue(any("reveal" in x for x in errs(self.with_reveal(bad))))
        # only on readKey
        r = recipe()
        r["steps"][0]["reveal"] = {"text": "Show"}
        self.assertTrue(any("unknown field 'reveal'" in x for x in errs(r)))

    def test_engine9_gate(self):
        """An engine-8 extension silently drops readKey.reveal: the job is refused (v1 step field or v2 parameter)."""
        r = self.with_reveal({"text": "Show API key"})
        self.assertEqual(kg.recipe_min_engine(r), 9)
        v2 = {"steps": [{"type": "customStep", "name": "keystand.readKey", "parameters": {"reveal": {"text": "Show"}}}]}
        self.assertEqual(kg.recipe_min_engine(v2), 9)
        v2["steps"][0]["parameters"] = {}
        self.assertLess(kg.recipe_min_engine(v2), 9)
        old = dict(kg.engines)
        try:
            kg.engines["me@example.com"] = 8
            err = kg.engine_error("me@example.com", kg.recipe_min_engine(r))
            self.assertIn("needs Keystand engine 9", err)
            kg.engines["me@example.com"] = 9
            self.assertIsNone(kg.engine_error("me@example.com", kg.recipe_min_engine(r)))
        finally:
            kg.engines.clear(); kg.engines.update(old)

    def test_schema_mirrors_lint(self):
        sch = json.loads((ROOT / "schema" / "recipe.schema.json").read_text())
        rk = next(v for v in sch["$defs"]["step"]["oneOf"] if v["properties"].get("action", {}).get("const") == "readKey")
        self.assertEqual(set(rk["properties"]) - {"action", "note"}, kg.STEP_KEYS["readKey"] - {"action", "note"})


class RecipesUseTheNewFieldsTest(unittest.TestCase):
    def test_library(self):
        lib = {f.stem: json.loads(f.read_text()) for f in (ROOT / "recipes").glob("*.json")}
        self.assertEqual(lib["algolia"]["revoke"]["confirmType"], "DELETE")
        self.assertEqual(lib["fireworks"]["revoke"]["confirmType"], "{siteLabel}")
        self.assertIn("reveal", next(s for s in lib["firecrawl"]["steps"] if s["action"] == "readKey"))
        self.assertEqual(next(s for s in lib["langfuse"]["steps"] if s["action"] == "readKey")["prefix"], "sk-lf-")
        self.assertNotIn("a", next(s for s in lib["mistral"]["steps"] if s["action"] == "select")["option"])
        for site, i in (("groq", 2), ("voyage", 2)):
            self.assertEqual(lib[site]["steps"][i]["expect"], "[role=listbox]")


class KeyRegexTest(unittest.TestCase):
    def test_from_the_catalog(self):
        groq = json.loads((ROOT / "recipes" / "groq.json").read_text())
        self.assertEqual(kg.key_regex_for("groq", groq), "(?:gsk_[A-Za-z0-9]{52})")
        self.assertIsNone(kg.key_regex_for("no-such-site", groq))
        # a catalog regex that disagrees with the recipe's prefix is not used
        self.assertIsNone(kg.key_regex_for("groq", {"steps": [{"action": "readKey", "prefix": "zz_"}]}))


class RevokeNeverRetriedTest(unittest.TestCase):
    def tearDown(self):
        kg.unacked.clear()
        kg.results.clear()
        kg.events.clear()
        kg.jobs.items.clear()

    def test_unacked_revoke_is_failed_not_requeued(self):
        import threading
        ev = threading.Event()
        kg.events["r1"], kg.events["g1"] = ev, threading.Event()
        kg.unacked["r1"] = ({"id": "r1", "cmd": "revoke"}, time.time() - 60)
        kg.unacked["g1"] = ({"id": "g1", "cmd": "rows"}, time.time() - 60)
        # one pass of the requeue loop (it sleeps 1 s, then checks)
        t = threading.Thread(target=kg.requeue_lost_jobs, daemon=True)
        with contextlib.redirect_stderr(io.StringIO()):
            t.start()
            ev.wait(5)
        self.assertTrue(ev.is_set())
        self.assertEqual(kg.results["r1"]["errorInfo"]["kind"], "revoke-not-acked")
        self.assertEqual([j["id"] for j in kg.jobs.items], ["g1"], "other jobs are still requeued; the revoke is not")

    def test_drop(self):
        kg.jobs.put({"id": "x1", "cmd": "revoke"})
        self.assertTrue(kg.jobs.drop("x1"))
        self.assertFalse(kg.jobs.drop("x1"))


class CheckKeyHeadersTest(unittest.TestCase):
    def setUp(self):
        self._orig = kg.urllib.request.urlopen
        self.calls = []

    def tearDown(self):
        kg.urllib.request.urlopen = self._orig

    def answer(self, code, body=b"", headers=None):
        def fake(req, timeout=None):
            self.calls.append(req)
            raise urllib.error.HTTPError(req.full_url, code, "x", headers or {}, io.BytesIO(body))
        kg.urllib.request.urlopen = fake
        return kg.check_key(json.loads((FIXTURES / "good" / "full.json").read_text()), "ex_testkey")

    def test_generic_user_agent(self):
        self.answer(401)
        ua = self.calls[0].get_header("User-agent")
        self.assertTrue(ua.startswith("keystand/"), ua)
        self.assertNotIn("@", ua)
        self.assertNotIn("Python-urllib", ua)

    def test_cloudflare_challenge_403_is_unknown(self):
        page = b"<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-chl</body></html>"
        self.assertIsNone(self.answer(403, page, {"Content-Type": "text/html; charset=UTF-8", "Server": "cloudflare", "cf-mitigated": "challenge"}))
        self.assertIsNone(self.answer(403, b"<html>Attention Required! | Cloudflare</html>", {"Content-Type": "text/html"}))
        # an API's own 403 / 401 is still "unauthorised"
        self.assertIs(self.answer(403, b'{"error":"forbidden"}', {"Content-Type": "application/json"}), False)
        self.assertIs(self.answer(401, b'{"error":"invalid key"}', {"Content-Type": "application/json"}), False)


class DriveSessionTest(unittest.TestCase):
    def test_session_goes_with_drive_commands_only(self):
        sent = []
        orig_call, orig_argv, orig_s = kg.call, sys.argv, kg.SESSION

        def fake(method, path, body=None, timeout=400, raise_down=False):
            sent.append(body)
            return 200, {"ok": True, "data": {}}
        kg.call = fake
        try:
            kg.SESSION = "agent-a"
            for argv in (["keyrack", "look"], ["keyrack", "click", "Next"], ["keyrack", "open", "https://example.com/x"]):
                sys.argv = argv
                with contextlib.redirect_stdout(io.StringIO()):
                    kg.main()
            self.assertTrue(all(b["args"]["session"] == "agent-a" for b in sent), sent)
            kg.SESSION = "../bad"
            sys.argv = ["keyrack", "look"]
            with self.assertRaises(SystemExit), contextlib.redirect_stdout(io.StringIO()):
                kg.main()
            kg.SESSION = None
            sent.clear()
            sys.argv = ["keyrack", "look"]
            with contextlib.redirect_stdout(io.StringIO()):
                kg.main()
            self.assertNotIn("session", sent[0]["args"])
        finally:
            kg.call, sys.argv, kg.SESSION = orig_call, orig_argv, orig_s


if __name__ == "__main__":
    unittest.main()
