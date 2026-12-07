"""The helper's HTTP API, run on a random port in a thread (no browser)."""
import json
import os
import unittest
from unittest import mock

from _kg import FIXTURES, Server, fresh_home, kg
from kgstores.policy import APPROVAL_DEFAULTS as APPROVALS   # every job also carries the approval settings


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

    def test_rebound_host_refused(self):
        # DNS rebinding: same-origin page on an attacker hostname sends the header itself
        with Server() as s:
            code, _ = s.call("GET", "/profiles", headers={"Host": f"evil.test:{s.port}"})
        self.assertEqual(code, 403)


def reset_state():
    for d in (kg.workers, kg.engines, kg.doing, kg.results, kg.events, kg.unacked):
        d.clear()
    kg.jobs.items.clear()


def install_user_recipe(name="full"):
    r = json.loads((FIXTURES / "good" / f"{name}.json").read_text())
    kg.USER_RECIPES.mkdir(parents=True, exist_ok=True)
    (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))
    return r


class EngineGateTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        reset_state()
        install_user_recipe()

    def test_jobbox_filters_by_engine(self):
        import queue
        kg.jobs.put({"id": "j1", "cmd": "get", "minEngine": 2})
        with self.assertRaises(queue.Empty):
            kg.jobs.get("p", timeout=0.1, engine=1)
        self.assertEqual(kg.jobs.get("p", timeout=0.1, engine=2)["id"], "j1")

    def test_old_extension_refused(self):
        import time
        kg.workers["a@example.com"], kg.engines["a@example.com"] = time.time(), 1
        with Server() as s:
            code, body = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True})
        self.assertEqual(code, 409)
        self.assertIn("Update the Keystand extension", body["error"])
        self.assertEqual(kg.jobs.items, [])

    def test_profile_routing_still_refuses_ambiguity(self):
        import time
        for p in ("a@example.com", "b@example.com"):
            kg.workers[p], kg.engines[p] = time.time(), 2
        with Server() as s:
            code, body = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True})
        self.assertEqual(code, 409)
        self.assertIn("several Chrome profiles", body["error"])

    def test_job_carries_resolved_recipe_and_error_info(self):
        import threading
        prof = "a@example.com"
        seen = {}
        with Server() as s:
            def worker():
                code, job = s.call("GET", "/next", headers={"X-Keystand-Profile": prof, "X-Keystand-Engine": "2"}, timeout=30)
                seen["job"] = job
                s.call("POST", "/ack", {"id": job["id"]})
                s.call("POST", "/result", {"id": job["id"], "error": "Couldn't click", "errorInfo": {"kind": "step-failed", "step": 1, "action": "fill"}})
            th = threading.Thread(target=worker)
            th.start()
            import time
            while prof not in kg.workers:
                time.sleep(0.02)
            code, body = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True}, timeout=30)
            th.join(5)
        self.assertEqual(code, 502)
        self.assertEqual(body["errorInfo"], {"kind": "step-failed", "step": 1, "action": "fill"})
        self.assertEqual(body["recipeMeta"]["source"], "user")
        job = seen["job"]
        self.assertEqual(job["args"]["recipe"]["site"], "example")
        self.assertEqual(job["args"]["recipeMeta"]["hash"], kg.recipe_hash(job["args"]["recipe"]))
        self.assertEqual(job["minEngine"], 2)
        self.assertFalse((self.home / ".env").exists())

    def test_bad_recipe_envvar_refused(self):
        import time
        r = install_user_recipe()
        r["envVar"] = "PATH"
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))
        kg.workers["a@example.com"], kg.engines["a@example.com"] = time.time(), 2
        with Server() as s:
            code, body = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True})
        # A user recipe that fails lint is refused outright (it used to load with a warning).
        self.assertEqual(code, 404)
        self.assertIn("no recipe", body["error"])
        self.assertEqual(kg.jobs.items, [])


class GetThroughHelperTest(unittest.TestCase):
    """The full mint path over HTTP with a stub extension: key goes to Keychain (fake) + .env, never back."""

    def setUp(self):
        from kgstores import config as C
        self.home = fresh_home()
        reset_state()
        install_user_recipe()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"

    def tearDown(self):
        from kgstores import config as C
        C.platform_recovery = self._rec

    def run_get(self, key, body_extra=None, reply_extra=None):
        import threading
        import time
        prof = "a@example.com"
        with Server() as s:
            def worker():
                code, job = s.call("GET", "/next", headers={"X-Keystand-Profile": prof, "X-Keystand-Engine": "2"}, timeout=30)
                s.call("POST", "/ack", {"id": job["id"]})
                ledger = json.loads(kg.LEDGER.read_text())
                self.pending_seen = any(e["status"] == "pending" for e in ledger)
                s.call("POST", "/result", {"id": job["id"], "key": key, "account": "user@example.com", **(reply_extra or {})})
            th = threading.Thread(target=worker)
            th.start()
            while prof not in kg.workers:
                time.sleep(0.02)
            body = {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True, "cwd": str(self.home)}
            code, out = s.call("POST", "/request", {**body, **(body_extra or {})}, timeout=30)
            th.join(5)
        return code, out

    def test_get_mints_and_never_returns_the_key(self):
        key = "ex_" + "k9" * 20
        code, out = self.run_get(key)
        self.assertEqual(code, 200, out)
        self.assertTrue(self.pending_seen)
        res = out["result"]
        self.assertEqual((res["schema"], res["status"], res["action"]), ("keystand.result/1", "ok", "minted"))
        self.assertNotIn(key, json.dumps(out))
        self.assertIn(key, (self.home / ".env").read_text())
        self.assertEqual([d["store"] for d in res["delivered"]], ["keychain", "env"])
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual(e["status"], "active")
        self.assertNotIn(key, kg.LEDGER.read_text())

    def test_mint_records_valid_until_from_recipe_expiry(self):
        import datetime
        r = install_user_recipe()
        r["expiry"] = {"days": 90}
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))
        code, out = self.run_get("ex_" + "k9" * 20)
        self.assertEqual(code, 200, out)
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual(e["validUntil"], (datetime.date.today() + datetime.timedelta(days=90)).isoformat())

    def test_cloudflare_token_creator_goes_only_to_the_recovery_store(self):
        # whoever asks (cloudflare setup, get --label keystand-token-creator, up): never .env or another store
        from kgstores import cloudflare as CF
        r = install_user_recipe()
        r["site"] = "cloudflare"
        (kg.USER_RECIPES / "cloudflare.json").write_text(json.dumps(r))
        key = "ex_" + "c7" * 20
        code, out = self.run_get(key, {"site": "cloudflare", "label": CF.CREATOR_LABEL, "to": "env",
                                       "var": "SOMETHING_ELSE"})
        self.assertEqual(code, 200, out)
        res = out["result"]
        self.assertEqual(res["status"], "ok", res)
        self.assertEqual([d["store"] for d in res["delivered"]], ["keychain"])
        self.assertIn(CF.CREATOR_ONLY_NOTE, res["notes"])
        self.assertFalse((self.home / ".env").exists() and key in (self.home / ".env").read_text())
        e = next(x for x in json.loads(kg.LEDGER.read_text()) if x.get("id") == res["key_id"])
        self.assertEqual((e["label"], e["var"]), (CF.CREATOR_LABEL, CF.CREATOR_VAR))
        self.assertEqual([p_["store"] for p_ in e["pointers"]], ["keychain"])

    def test_unknown_store_in_to_is_an_error_not_a_mint(self):
        import time
        kg.workers["a@example.com"], kg.engines["a@example.com"] = time.time(), 2
        with Server() as s:
            code, out = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"),
                                                   "new": True, "to": "webhook"})
        self.assertEqual(code, 200)
        self.assertEqual(out["result"]["status"], "error")
        self.assertEqual(kg.jobs.items, [])


class ManualFinishTest(unittest.TestCase):
    """A run that fails at/after the mint click: `get` answers needs_human (exit 2) with a paste-box
    token; the key pasted in the popup goes through /manual into the same delivery path."""

    KEY = "ex_" + "fake0" * 8

    def setUp(self):
        from kgstores import config as C
        self.home = fresh_home()
        reset_state()
        install_user_recipe()
        self._rec, self._check = C.platform_recovery, kg.check_key
        C.platform_recovery = lambda: "keychain"
        self.check_result = None
        kg.check_key = lambda recipe, key: self.check_result   # never a real network call
        kg.manual_slots.clear()

    def tearDown(self):
        from kgstores import config as C
        C.platform_recovery, kg.check_key = self._rec, self._check

    def failed_get(self, s, step=3, kind="no-key"):
        import threading
        import time
        prof, seen = "a@example.com", {}

        def worker():
            code, job = s.call("GET", "/next", headers={"X-Keystand-Profile": prof, "X-Keystand-Engine": "3"}, timeout=30)
            seen["job"] = job
            s.call("POST", "/ack", {"id": job["id"]})
            s.call("POST", "/result", {"id": job["id"], "error": "Flow ran but no key appeared",
                                       "errorInfo": {"kind": kind, "step": step, "action": "readKey"}})
        th = threading.Thread(target=worker)
        th.start()
        while prof not in kg.workers:
            time.sleep(0.02)
        code, out = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"),
                                               "new": True, "cwd": str(self.home)}, timeout=30)
        th.join(5)
        return code, out, seen["job"]

    def paste(self, s, key, token, origin="chrome-extension://abc"):
        return s.call("POST", "/manual", {"site": "example", "token": token, "key": key},
                      headers={"Origin": origin} if origin else None)

    def test_get_job_carries_the_sign_in_policy(self):
        # docs/agent-sign-in.md#settings: the extension default-denies a job without one
        with Server() as s:
            _code, _out, job = self.failed_get(s)
            self.assertEqual(job["args"]["policy"], {"sign_in": True, "sign_up": False, "accept_terms": False,
                                                     "email_codes": True, "magic_links": False,
                                                     "sso_providers": ["google", "github", "microsoft"],
                                                     **APPROVALS})

    def test_get_job_carries_the_routed_profiles_policy(self):
        # config.json profilePolicy: the job routed to a@example.com gets that profile's own values
        (kg.HOME / "config.json").write_text(json.dumps({
            "version": 1, "policy": {"sign_up": True},
            "profilePolicy": {"a@example.com": {"sign_in": False, "sign_up": False, "magic_links": True},
                              "b@example.com": {"email_codes": False}}}))
        with Server() as s:
            _code, _out, job = self.failed_get(s)
            self.assertEqual(job["profile"], "a@example.com")
            self.assertEqual(job["args"]["policy"], {"sign_in": False, "sign_up": False, "accept_terms": False,
                                                     "email_codes": True, "magic_links": True,
                                                     "sso_providers": ["google", "github", "microsoft"],
                                                     **APPROVALS})

    def pulled_unrouted_get(self, s, profile):
        """Queue a get while no profile is connected (an unrouted job), then pull it as `profile` (None: no header)."""
        import threading
        import time
        out = {}

        def request():
            out["r"] = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"),
                                                   "new": True, "cwd": str(self.home)}, timeout=30)
        th = threading.Thread(target=request)
        th.start()
        for _ in range(500):
            if kg.jobs.items:
                break
            time.sleep(0.02)
        self.assertIsNone(kg.jobs.items[0].get("profile"), "queued with no profile")
        h = {"X-Keystand-Engine": "7"} | ({"X-Keystand-Profile": profile} if profile else {})
        _code, job = s.call("GET", "/next", headers=h, timeout=30)
        s.call("POST", "/ack", {"id": job["id"]})
        s.call("POST", "/result", {"id": job["id"], "error": "stopped",
                                   "errorInfo": {"kind": "no-key", "step": 1, "action": "fill"}})
        th.join(10)
        return job

    def test_unrouted_job_gets_the_pulling_profiles_policy(self):
        # computed at hand-out: never looser than the effective policy of the profile that runs it
        (kg.HOME / "config.json").write_text(json.dumps({
            "version": 1, "policy": {"sign_up": True, "magic_links": True},
            "profilePolicy": {"work@example.com": {"sign_in": False, "sign_up": False},
                              "b@example.com": {"email_codes": False, "sso_providers": ["github"]}}}))
        with Server() as s:
            job = self.pulled_unrouted_get(s, "work@example.com")
            self.assertEqual(job["args"]["policy"], {"sign_in": False, "sign_up": False, "accept_terms": False,
                                                     "email_codes": True, "magic_links": True,
                                                     "sso_providers": ["google", "github", "microsoft"],
                                                     **APPROVALS})
        reset_state()
        with Server() as s:
            job = self.pulled_unrouted_get(s, None)   # no profile header: the strictest across global and every profile
            self.assertEqual(job["args"]["policy"], {"sign_in": False, "sign_up": False, "accept_terms": False,
                                                     "email_codes": False, "magic_links": True,
                                                     "sso_providers": ["github"], **APPROVALS})

    def test_finish_by_hand_end_to_end(self):
        with Server() as s:
            code, out, job = self.failed_get(s)
            self.assertEqual(code, 200, out)
            res = out["result"]
            self.assertEqual((res["status"], res["action"], res["exit"]), ("needs_human", "manual", 2))
            self.assertIn("Keystand popup", res["human"]["action"])
            self.assertIn("https://app.example.com/keys", res["human"]["action"])
            token = job["args"]["manual"]["token"]
            self.assertEqual(job["args"]["manual"]["prefix"], "ex_")
            self.assertEqual([e["status"] for e in json.loads(kg.LEDGER.read_text())], ["pending"])
            self.assertEqual(self.paste(s, self.KEY, token, origin=None)[0], 403)        # CLI can't
            self.assertEqual(self.paste(s, self.KEY, token, origin="https://evil.test")[0], 403)
            code, body = self.paste(s, "sk-" + "fake0" * 8, token)
            self.assertEqual(code, 400)
            self.assertIn("start with ex_", body["error"])
            self.assertEqual(self.paste(s, self.KEY, "0" * 32)[0], 410)
            self.check_result = False
            code, body = self.paste(s, self.KEY, token)
            self.assertEqual(code, 400)
            self.assertIn("doesn't work", body["error"])
            self.check_result = None
            code, body = self.paste(s, self.KEY, token)
            self.assertEqual(code, 200, body)
            self.assertNotIn(self.KEY, json.dumps(body))
            self.assertIn("Keychain", body["summary"])
            self.assertEqual(self.paste(s, self.KEY, token)[0], 410)                  # single use
        self.assertIn(self.KEY, (self.home / ".env").read_text())
        from _kg import Fakes
        for c in Fakes.calls():   # the pasted key reached the Keychain on stdin only
            self.assertNotIn(self.KEY, " ".join(c["argv"]))
            self.assertNotIn(self.KEY, json.dumps(c["env"]))
        self.assertTrue(any(c["tool"] == "security" for c in Fakes.calls()))
        led = json.loads(kg.LEDGER.read_text())
        self.assertEqual([(e["status"], e["source"]) for e in led], [("active", "manual")])
        self.assertNotIn(self.KEY, kg.LEDGER.read_text())

    def test_failure_before_the_mint_offers_no_paste_box(self):
        with Server() as s:
            code, out, job = self.failed_get(s, step=1, kind="step-failed")
        self.assertEqual(code, 502)
        self.assertNotIn("manual", out)
        self.assertEqual(kg.manual_slots, {})

    def test_popup_run_paste_goes_to_recovery_and_ledger(self):
        with Server() as s:
            code, body = self.paste(s, self.KEY, None)
        self.assertEqual(code, 200, body)
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual((e["site"], e["source"], [p["store"] for p in e["pointers"]]), ("example", "manual", ["keychain"]))
        self.assertFalse((self.home / ".env").exists())

    def test_cli_exit_2_and_message(self):
        import contextlib
        import io
        res = kg.storeflow.result("needs_human", action="manual", site="example",
                                 human=kg.storeflow.human(kg.finish_by_hand("example", install_user_recipe()), "keystand-py get example"))
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(kg.emit(res, False), 2)
        self.assertIn("Finish by hand in the Keystand popup", err.getvalue())
        self.assertIn("starts with ex_", err.getvalue())

    def test_validate_key_matches_the_extension_rules(self):
        dotted = ("feedface0" * 4)[:32] + "." + "fake0" * 5
        self.assertEqual(kg.validate_key(f" {self.KEY}\n", "ex_"), (self.KEY, None))
        self.assertEqual(kg.validate_key(dotted, "")[0], dotted)
        for bad in ("", "short1", f"{self.KEY} {self.KEY}", "not a key"):
            k, why = kg.validate_key(bad, "")
            self.assertIsNone(k)
            self.assertNotIn("fake0", why)


class RevokeByDisplayTest(GetThroughHelperTest):
    """Revoke when the site's only row ID is key-like (z.ai): the job carries the masked display,
    needs engine 4, and only a proven-gone row deletes our copies."""

    KEY = "feedface0feedface0feedface0feed1.secretpartXYZ9cDeF"

    def revoke(self, reply, engine="4"):
        import threading
        import time
        prof = "a@example.com"
        seen = {}
        with Server() as s:
            def worker():
                code, job = s.call("GET", "/next", headers={"X-Keystand-Profile": prof, "X-Keystand-Engine": engine}, timeout=30)
                seen["job"] = job
                s.call("POST", "/ack", {"id": job["id"]})
                s.call("POST", "/result", {"id": job["id"], **reply})
            th = threading.Thread(target=worker)
            th.start()
            while prof not in kg.workers:
                time.sleep(0.02)
            code, out = s.call("POST", "/request", {"cmd": "revoke", "id": self.eid, "cwd": str(self.home)}, timeout=30)
            th.join(5)
        return code, out, seen.get("job")

    def setUp(self):
        super().setUp()
        code, out = self.run_get(self.KEY)   # minted with the plain fixture (engine 2 stub)
        self.assertEqual(code, 200, out)
        r = install_user_recipe()
        r["revoke"] = {"rowButtonSelector": "td:last-child .cursor-pointer", "confirmButton": None}
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))
        self.eid = out["result"]["key_id"]
        kg.update_entry(self.eid, siteRecord={"display": "feed...cDeF", "siteKeyId": None, "confidence": "certain",
                                              "rowBy": "display", "matchedBy": "diff-at-creation"})
        kg.workers.clear()

    def test_job_carries_display_and_gone_row_cleans_up(self):
        code, out, job = self.revoke({"data": {"revoked": True, "by": "display", "display": "feed...cDeF"}})
        self.assertEqual(code, 200, out)
        self.assertEqual(job["minEngine"], 4)
        self.assertEqual(job["args"]["display"], "feed...cDeF")
        self.assertNotIn("siteKeyId", job["args"])
        self.assertEqual(job["args"]["rowButtonSelector"], "td:last-child .cursor-pointer")
        self.assertTrue(out["data"]["revoked"])
        self.assertNotIn(self.KEY, (self.home / ".env").read_text())

    def test_unhandled_confirm_is_an_error_and_deletes_nothing(self):
        code, out, _ = self.revoke({"error": "A confirm dialog appeared", "errorInfo": {"kind": "confirm-unhandled", "action": "revoke"}})
        self.assertEqual(code, 502)
        self.assertEqual(out["errorInfo"]["kind"], "confirm-unhandled")
        self.assertIn(self.KEY, (self.home / ".env").read_text())
        self.assertEqual(json.loads(kg.LEDGER.read_text())[0]["status"], "active")

    def test_row_not_proven_gone_keeps_the_key(self):
        code, out, _ = self.revoke({"data": {"revoked": False, "by": "display", "display": "feed...cDeF"}})
        self.assertEqual(code, 200)
        self.assertFalse(out["data"]["revoked"])
        self.assertIn(self.KEY, (self.home / ".env").read_text())

    def test_discovered_rows_are_never_revoked_here(self):
        """A key the user made (keystand discover) is refused outright: no job, nothing deleted, even with an
        exact site key ID and strong confidence. Only the Deno build's gated revoke may touch it."""
        import time
        variants = [{"origin": "discovered"}, {"valueKnown": False},
                    {"siteRecord": {"siteKeyId": "key_fake01xyz", "display": "feed...cDeF", "confidence": "strong",
                                    "rowBy": "siteKeyId", "matchedBy": "discover"}}]
        for extra in variants:
            with self.subTest(extra=extra):
                kg.update_entry(self.eid, **{"siteRecord": {"siteKeyId": "key_fake01xyz", "display": "feed...cDeF",
                                                            "confidence": "strong", "rowBy": "siteKeyId"}, **extra})
                kg.workers["a@example.com"], kg.engines["a@example.com"] = time.time(), kg.ENGINE
                with Server() as s:
                    code, out = s.call("POST", "/request", {"cmd": "revoke", "id": self.eid, "cwd": str(self.home)})
                self.assertEqual(code, 400, out)
                self.assertIn("discovered, not made by Keystand", out["error"])
                self.assertEqual(kg.jobs.items, [])
                self.assertIn(self.KEY, (self.home / ".env").read_text())
                for k in ("origin", "valueKnown"):
                    kg.update_entry(self.eid, **{k: None})

    def test_old_extension_refused(self):
        import time
        kg.workers["a@example.com"], kg.engines["a@example.com"] = time.time(), 3
        with Server() as s:
            code, out = s.call("POST", "/request", {"cmd": "revoke", "id": self.eid})
        self.assertEqual(code, 409)
        self.assertEqual(kg.jobs.items, [])

    def test_mint_records_display_identity_only_when_unique(self):
        masked = ["data-row-key=[KEY-LIKE 32 chars, starts feed…]"]
        new = [{"display": "feed...cDeF", "text": "agent-one", "ids": masked}]
        install_user_recipe()   # the plain fixture again (the engine 2 stub can mint with it)
        for shown, want in [(["abcd...wxyz", "feed...cDeF"], "display"), (["feed...cDeF", "feed...cDeF"], None), (None, None)]:
            with self.subTest(shown=shown):
                kg.workers.clear()
                reply = {"newRows": new, "sawBefore": True, **({"rowDisplays": shown} if shown else {})}
                code, out = self.run_get(self.KEY, reply_extra=reply)
                self.assertEqual(code, 200, out)
                sr = next(e for e in kg.load_ledger() if e["id"] == out["result"]["key_id"])["siteRecord"]
                self.assertEqual((sr["rowBy"], sr["confidence"], sr["display"]), (want, "certain", "feed...cDeF"))

    # the inherited mint tests are covered by GetThroughHelperTest
    test_get_mints_and_never_returns_the_key = None
    test_mint_records_valid_until_from_recipe_expiry = None
    test_unknown_store_in_to_is_an_error_not_a_mint = None


class CheckKeyTest(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self._orig = kg.urllib.request.urlopen

        class Resp:
            status = 200
            def __enter__(s): return s
            def __exit__(s, *a): return False

        def fake(req, timeout=None):
            self.calls.append(req)
            return Resp()
        kg.urllib.request.urlopen = fake

    def tearDown(self):
        kg.urllib.request.urlopen = self._orig

    def test_off_domain_check_never_sends_the_key(self):
        r = json.loads((FIXTURES / "bad" / "off-domain-check.json").read_text())
        self.assertIsNone(kg.check_key(r, "ex_testkey"))
        self.assertEqual(self.calls, [])

    def test_post_check_with_body(self):
        r = json.loads((FIXTURES / "good" / "post-check.json").read_text())
        self.assertTrue(kg.check_key(r, "ex_testkey"))
        req = self.calls[0]
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.data, b'{"q":"a"}')
        self.assertEqual(req.get_header("X-api-key"), "ex_testkey")

    def test_get_check(self):
        r = json.loads((FIXTURES / "good" / "full.json").read_text())
        self.assertTrue(kg.check_key(r, "ex_testkey"))
        self.assertEqual(self.calls[0].get_method(), "GET")
        self.assertEqual(self.calls[0].get_header("Authorization"), "Bearer ex_testkey")

    # {b64(...)}: base64 of the inside ({key}, $ENV_VAR, literal text) -- HTTP Basic for atlassian-style
    # checks. Fake values below ("user@example.com", "testtoken") are test fixtures, not secrets.
    B64_RECIPE = {
        "domains": ["api.atlassian.com"],
        "check": {"url": "https://api.atlassian.com/me", "method": "GET", "header": "Authorization",
                  "value": "Basic {b64($ATLASSIAN_EMAIL:{key})}"},
    }

    def test_b64_template_builds_basic_header(self):
        value, why = kg.expand_check_value("Basic {b64($ATLASSIAN_EMAIL:{key})}", "testtoken",
                                           env={"ATLASSIAN_EMAIL": "user@example.com"})
        self.assertIsNone(why)
        self.assertEqual(value, "Basic dXNlckBleGFtcGxlLmNvbTp0ZXN0dG9rZW4=")

    def test_b64_template_through_check_key(self):
        with mock.patch.dict(os.environ, {"ATLASSIAN_EMAIL": "user@example.com"}):
            self.assertTrue(kg.check_key(self.B64_RECIPE, "testtoken"))
        self.assertEqual(self.calls[0].get_header("Authorization"), "Basic dXNlckBleGFtcGxlLmNvbTp0ZXN0dG9rZW4=")

    def test_b64_template_missing_env_never_sends(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(kg.check_key(self.B64_RECIPE, "testtoken"))
        self.assertEqual(self.calls, [])

    def test_b64_missing_env_why_names_only_the_var(self):
        value, why = kg.expand_check_value("Basic {b64($ATLASSIAN_EMAIL:{key})}", "testtoken", env={})
        self.assertIsNone(value)
        self.assertIn("ATLASSIAN_EMAIL", why)
        self.assertNotIn("testtoken", why)

    def test_b64_template_malformed_never_sends_the_key(self):
        r = dict(self.B64_RECIPE, check=dict(self.B64_RECIPE["check"], value="Basic {b64($ATLASSIAN_EMAIL:{key}"))
        with mock.patch.dict(os.environ, {"ATLASSIAN_EMAIL": "user@example.com"}):
            self.assertIsNone(kg.check_key(r, "testtoken"))
        self.assertEqual(self.calls, [])

    # check.url expands the same $VAR / ${VAR} env refs (site-scoped checks: the site name comes from the
    # environment); the on-domain guard runs on the EXPANDED url. Fake values below are fixtures, not secrets.
    SITE_RECIPE = {
        "domains": ["atlassian.net"],
        "check": {"url": "https://$ATLASSIAN_SITE.atlassian.net/rest/api/3/myself", "method": "GET",
                  "header": "Authorization", "value": "Basic {b64($ATLASSIAN_EMAIL:{key})}"},
    }

    def test_url_env_expansion(self):
        url, why = kg.expand_env("https://$ATLASSIAN_SITE.atlassian.net/x", {"ATLASSIAN_SITE": "acme"}, "check.url")
        self.assertIsNone(why)
        self.assertEqual(url, "https://acme.atlassian.net/x")

    def test_url_template_through_check_key(self):
        env = {"ATLASSIAN_SITE": "acme", "ATLASSIAN_EMAIL": "user@example.com"}
        with mock.patch.dict(os.environ, env):
            self.assertTrue(kg.check_key(self.SITE_RECIPE, "testtoken"))
        self.assertEqual(self.calls[0].full_url, "https://acme.atlassian.net/rest/api/3/myself")
        self.assertEqual(self.calls[0].get_header("Authorization"), "Basic dXNlckBleGFtcGxlLmNvbTp0ZXN0dG9rZW4=")

    def test_url_template_missing_env_never_sends(self):
        with mock.patch.dict(os.environ, {"ATLASSIAN_EMAIL": "user@example.com"}):  # the site var is unset
            self.assertIsNone(kg.check_key(self.SITE_RECIPE, "testtoken"))
        self.assertEqual(self.calls, [])

    def test_url_expanded_off_domain_never_sends(self):
        r = dict(self.SITE_RECIPE, domains=["api.atlassian.com"])
        with mock.patch.dict(os.environ, {"ATLASSIAN_SITE": "acme", "ATLASSIAN_EMAIL": "user@example.com"}):
            self.assertIsNone(kg.check_key(r, "testtoken"))
        self.assertEqual(self.calls, [], "the on-domain guard decides on the expanded host")

    def test_url_literal_lower_dollar_word_stays_literal(self):
        url, why = kg.expand_env("https://x.test/p?$select=a", {}, "check.url")
        self.assertIsNone(why)
        self.assertEqual(url, "https://x.test/p?$select=a", "bare lower-case $word is never an env ref")

    def test_url_braced_any_case_is_a_ref(self):
        url, why = kg.expand_env("https://${site}.atlassian.net/", {}, "check.url")
        self.assertIsNone(url)
        self.assertEqual(why, "check.url needs the env var(s) $site (unset or empty)")


if __name__ == "__main__":
    unittest.main()


class RevokeIdPrefixTest(unittest.TestCase):
    """A short id prefix that fits several keys must never revoke the first one it finds."""

    def setUp(self):
        fresh_home()
        reset_state()
        kg.save_ledger([{"id": "abcd11112222", "site": "example", "status": "active", "label": "one"},
                        {"id": "abcd33334444", "site": "example", "status": "active", "label": "two"}])

    def test_ambiguous_prefix_is_refused_with_candidates(self):
        with Server() as s:
            code, out = s.call("POST", "/request", {"cmd": "revoke", "id": "abcd"}, timeout=10)
        self.assertEqual(code, 409, out)
        self.assertEqual(sorted(c["key_id"] for c in out["candidates"]), ["abcd11112222", "abcd33334444"])
        self.assertTrue(all(x["status"] == "active" for x in kg.load_ledger()))

    def test_match_ambiguous_prefix_is_refused(self):
        with Server() as s:
            code, out = s.call("POST", "/request", {"cmd": "match", "id": "abcd"}, timeout=10)
        self.assertEqual(code, 409, out)
