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
        self.assertIn("Update the KeyGal extension", body["error"])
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
                code, job = s.call("GET", "/next", headers={"X-KeyGal-Profile": prof, "X-KeyGal-Engine": "2"}, timeout=30)
                seen["job"] = job
                s.call("POST", "/ack", {"id": job["id"]})
                s.call("POST", "/result", {"id": job["id"], "error": "Couldn't click", "errorInfo": {"kind": "step-failed", "step": 2, "action": "click"}})
            th = threading.Thread(target=worker)
            th.start()
            import time
            while prof not in kg.workers:
                time.sleep(0.02)
            code, body = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True}, timeout=30)
            th.join(5)
        self.assertEqual(code, 502)
        self.assertEqual(body["errorInfo"], {"kind": "step-failed", "step": 2, "action": "click"})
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
        from kgsinks import config as C
        self.home = fresh_home()
        reset_state()
        install_user_recipe()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"

    def tearDown(self):
        from kgsinks import config as C
        C.platform_recovery = self._rec

    def run_get(self, key, body_extra=None):
        import threading
        import time
        prof = "a@example.com"
        with Server() as s:
            def worker():
                code, job = s.call("GET", "/next", headers={"X-KeyGal-Profile": prof, "X-KeyGal-Engine": "2"}, timeout=30)
                s.call("POST", "/ack", {"id": job["id"]})
                ledger = json.loads(kg.LEDGER.read_text())
                self.pending_seen = any(e["status"] == "pending" for e in ledger)
                s.call("POST", "/result", {"id": job["id"], "key": key, "account": "user@example.com"})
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
        self.assertEqual((res["schema"], res["status"], res["action"]), ("keygal.result/1", "ok", "minted"))
        self.assertNotIn(key, json.dumps(out))
        self.assertIn(key, (self.home / ".env").read_text())
        self.assertEqual([d["sink"] for d in res["delivered"]], ["keychain", "env"])
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual(e["status"], "active")
        self.assertNotIn(key, kg.LEDGER.read_text())

    def test_unknown_sink_in_to_is_an_error_not_a_mint(self):
        import time
        kg.workers["a@example.com"], kg.engines["a@example.com"] = time.time(), 2
        with Server() as s:
            code, out = s.call("POST", "/request", {"cmd": "get", "site": "example", "env": str(self.home / ".env"),
                                                   "new": True, "to": "webhook"})
        self.assertEqual(code, 200)
        self.assertEqual(out["result"]["status"], "error")
        self.assertEqual(kg.jobs.items, [])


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


if __name__ == "__main__":
    unittest.main()
