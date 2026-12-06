"""Which Chrome profile is signed in to which site: routing, sites.json, learning, the CLI."""
import contextlib
import io
import json
import queue
import threading
import time
import types
import unittest

from _kg import Server, fresh_home, kg
from kgstores import siteprofiles as S
from test_server import install_user_recipe, reset_state

A, B, C = "alice@example.com", "bob@example.com", "carol@example.net"


def doc(*rows):
    d = S.empty()
    for site, profile, account, state, source in rows:
        S.record(d, site, profile, account, state, source, at="2026-12-01T10:00:00Z")
    return d


def go(d, manual=None, want=None, site="example", account=None, live=(A, B)):
    return S.route(d, manual or {}, want, site, account, list(live))


class RouteTest(unittest.TestCase):
    def test_manual_wins_over_what_scans_found(self):
        d = doc(("example", A, "a@site.example.com", "signed-in", "scan"))
        r = go(d, manual={"example": B})
        self.assertEqual((r["target"], r["error"]), (B, None))

    def test_manual_ignored_when_profile_not_connected(self):
        d = doc(("example", A, None, "signed-in", "scan"))
        r = go(d, manual={"example": C}, live=(A, B))
        self.assertEqual(r["target"], A)

    def test_exactly_one_signed_in_is_used(self):
        d = doc(("example", A, None, "signed-out", "scan"), ("example", B, "b@site.example.com", "signed-in", "scan"))
        self.assertEqual(go(d)["target"], B)

    def test_several_signed_in_refuses_and_lists_how_to_choose(self):
        d = doc(("example", A, "work@site.example.com", "signed-in", "scan"), ("example", B, "home@site.example.com", "signed-in", "mint"))
        r = go(d)
        self.assertIsNone(r["target"])
        self.assertEqual(r["kind"], "ambiguous")
        for want in (f"{A} (as work@site.example.com)", f"{B} (as home@site.example.com)", "--profile", "--account",
                     "keystand-py profiles set example"):
            self.assertIn(want, r["error"])
        self.assertEqual([c["profile"] for c in r["candidates"]], [A, B])

    def test_account_picks_the_profile_signed_in_as_it(self):
        d = doc(("example", A, "work@site.example.com", "signed-in", "scan"), ("example", B, "home@site.example.com", "signed-in", "scan"))
        self.assertEqual(go(d, account="HOME@site.example.com")["target"], B)

    def test_account_nobody_has_is_refused_not_guessed(self):
        d = doc(("example", A, "work@site.example.com", "signed-in", "scan"))
        r = go(d, account="who@site.example.com")
        self.assertIsNone(r["target"])
        self.assertEqual(r["kind"], "no-account")
        self.assertIn("keystand-py profiles scan example", r["error"])

    def test_account_ignores_signed_out_row(self):
        d = doc(("example", A, "work@site.example.com", "signed-out", "scan"))
        self.assertEqual(go(d, account="work@site.example.com")["kind"], "no-account")

    def test_profile_and_account_together(self):
        d = doc(("example", A, "x@site.example.com", "signed-in", "scan"), ("example", B, "x@site.example.com", "signed-in", "scan"))
        self.assertEqual(go(d, want="bob", account="x@site.example.com")["target"], B)
        self.assertEqual(go(d, account="x@site.example.com")["kind"], "ambiguous")

    def test_explicit_profile_beats_everything(self):
        d = doc(("example", A, None, "signed-in", "scan"))
        self.assertEqual(go(d, manual={"example": A}, want="bob")["target"], B)
        self.assertEqual(go(d, want="nobody")["kind"], "no-match")

    def test_nobody_signed_in_several_connected_refuses_with_sign_in_hint(self):
        r = go(doc(("example", A, None, "signed-out", "scan"), ("example", B, None, "signed-out", "scan")))
        self.assertIsNone(r["target"])
        self.assertIn("several Chrome profiles", r["error"])
        self.assertIn(A, r["error"])
        self.assertIn("keystand-py profiles set example", r["error"])

    def test_unknown_everywhere_with_several_connected_refuses(self):
        self.assertIn("several Chrome profiles", go(S.empty())["error"])

    def test_single_connected_profile_is_used_even_if_signed_out(self):
        d = doc(("example", A, None, "signed-out", "scan"))
        self.assertEqual(go(d, live=(A,))["target"], A)

    def test_only_possible_profile_when_the_rest_are_signed_out(self):
        d = doc(("example", A, None, "signed-out", "scan"))
        self.assertEqual(go(d)["target"], B)

    def test_rows_for_profiles_that_are_not_connected_are_ignored(self):
        d = doc(("example", C, None, "signed-in", "scan"), ("example", A, None, "signed-in", "scan"))
        self.assertEqual(go(d)["target"], A)

    def test_nobody_connected_is_not_an_error(self):
        r = go(S.empty(), live=())
        self.assertEqual((r["target"], r["error"]), (None, None))

    def test_no_site_keeps_the_old_rule(self):
        self.assertIn("--profile", go(S.empty(), site=None)["error"])
        self.assertEqual(go(S.empty(), site=None, live=(A,))["target"], A)


class StoreTest(unittest.TestCase):
    def test_legacy_shapes_migrate(self):
        d = S.normalize({"openai": B, "stripe": [{"profile": A, "account": "me@site.example.com", "state": "signed-in", "source": "scan"}]})
        self.assertEqual(d["schema"], S.SCHEMA)
        self.assertEqual(d["sites"]["openai"][0]["source"], "manual")
        self.assertEqual(d["sites"]["openai"][0]["state"], "unknown")
        self.assertEqual(d["sites"]["stripe"][0]["account"], "me@site.example.com")

    def test_garbage_gives_an_empty_document(self):
        for raw in (None, [], "x", {"sites": 5}, {"schema": S.SCHEMA, "sites": {"a": [{"nope": 1}, 3]}}):
            d = S.normalize(raw)
            self.assertEqual((d["profiles"], d["sites"]), ({}, {}))

    def test_record_upserts_one_row_per_site_and_profile(self):
        d = S.empty()
        S.record(d, "example", A, "a@site.example.com", "signed-in", "scan", at="2026-12-01T10:00:00Z")
        S.record(d, "example", A, None, "signed-out", "scan", at="2026-12-02T10:00:00Z")
        self.assertEqual(len(d["sites"]["example"]), 1)
        self.assertEqual(d["sites"]["example"][0]["state"], "signed-out")

    def test_mint_keeps_the_account_it_did_not_re_read(self):
        d = doc(("example", A, "a@site.example.com", "signed-in", "scan"))
        S.record(d, "example", A, None, "signed-in", "mint")
        row = d["sites"]["example"][0]
        self.assertEqual((row["account"], row["source"]), ("a@site.example.com", "mint"))

    def test_rows_for_marks_manual_and_adds_missing_pairs(self):
        d = doc(("example", A, "a@site.example.com", "signed-in", "scan"))
        rows = S.rows_for(d, {"example": A, "other": B})
        by = {(r["site"], r["profile"]): r for r in rows}
        self.assertEqual(by[("example", A)]["source"], "manual")
        self.assertEqual(by[("example", A)]["via"], "scan")
        self.assertEqual(by[("example", A)]["state"], "signed-in")
        self.assertEqual((by[("other", B)]["source"], by[("other", B)]["state"]), ("manual", "unknown"))

    def test_touch_profile_records_first_and_throttles(self):
        d = S.empty()
        self.assertTrue(S.touch_profile(d, A, "2026-12-01T10:00:00Z"))
        self.assertFalse(S.touch_profile(d, A, "2026-12-01T10:01:00Z"))
        self.assertTrue(S.touch_profile(d, A, "2026-12-01T10:10:00Z"))
        self.assertEqual(d["profiles"][A], {"firstSeen": "2026-12-01T10:00:00Z", "lastSeen": "2026-12-01T10:10:00Z"})
        self.assertFalse(S.touch_profile(d, "unknown", "2026-12-01T10:10:00Z"))

    def test_file_round_trip_and_atomic_write(self):
        home = fresh_home()
        kg.learn_site("example", A, "a@site.example.com", "signed-in", "mint")
        self.assertEqual(json.loads((home / "sites.json").read_text())["sites"]["example"][0]["profile"], A)
        self.assertEqual([p.name for p in home.iterdir() if p.name.endswith(".tmp")], [])
        (home / "sites.json").write_text("{not json")
        self.assertEqual(kg.sites_load()["sites"], {})   # a corrupt file never breaks a run


def worker(s, prof, reply, engine="5", seen=None):
    """A stub extension: poll once as `prof`, answer the job with `reply(job)`."""
    def run():
        code, job = s.call("GET", "/next", headers={"X-Keystand-Profile": prof, "X-Keystand-Engine": engine}, timeout=30)
        if code != 200:
            return
        if seen is not None:
            seen.append(job)
        s.call("POST", "/ack", {"id": job["id"]})
        s.call("POST", "/result", {"id": job["id"], **reply(job)})
    th = threading.Thread(target=run)
    th.start()
    return th


def live(*profs, engine=5):
    for p in profs:
        kg.workers[p], kg.engines[p] = time.time(), engine


class HelperRoutingTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        reset_state()
        install_user_recipe()
        self.env = str(self.home / ".env")

    def req(self, s, **extra):
        return s.call("POST", "/request", {"cmd": "get", "site": "example", "env": self.env, "new": True, "cwd": str(self.home), **extra},
                      timeout=30)

    def sign_in(self, *rows):
        d = kg.sites_load()
        for r in rows:
            S.record(d, "example", *r)
        kg.sites_save(d)

    def test_ambiguity_is_a_409_with_candidates(self):
        live(A, B)
        self.sign_in((A, "work@site.example.com", "signed-in", "scan"), (B, "home@site.example.com", "signed-in", "scan"))
        with Server() as s:
            code, body = self.req(s)
        self.assertEqual(code, 409)
        self.assertEqual(body["kind"], "ambiguous")
        self.assertEqual(body["profiles"], [{"profile": A, "account": "work@site.example.com"},
                                            {"profile": B, "account": "home@site.example.com"}])
        self.assertEqual(kg.jobs.items, [])

    def test_manual_mapping_routes_the_job(self):
        live(A, B)
        self.sign_in((A, None, "signed-in", "scan"), (B, None, "signed-in", "scan"))
        kg.save_site_profiles({"example": B})
        seen = []
        with Server() as s:
            th = worker(s, B, lambda j: {"error": "stop", "errorInfo": {"kind": "step-failed", "step": 0}}, seen=seen)
            code, _ = self.req(s)
            th.join(5)
        self.assertEqual(code, 502)
        self.assertEqual(seen[0]["profile"], B)
        self.assertEqual(json.loads((self.home / "profiles.json").read_text()), {"example": B})   # untouched

    def test_account_flag_picks_the_profile(self):
        live(A, B)
        self.sign_in((A, "work@site.example.com", "signed-in", "scan"), (B, "home@site.example.com", "signed-in", "scan"))
        seen = []
        with Server() as s:
            th = worker(s, A, lambda j: {"error": "stop", "errorInfo": {"kind": "step-failed", "step": 0}}, seen=seen)
            code, _ = self.req(s, account="work@site.example.com")
            th.join(5)
            code2, body2 = self.req(s, account="nobody@site.example.com")
        self.assertEqual(code, 502)
        self.assertEqual(seen[0]["profile"], A)
        self.assertEqual((code2, body2["kind"]), (409, "no-account"))

    def test_mint_records_profile_account_and_source(self):
        key = "ex_" + "k9" * 20
        with Server() as s:
            th = worker(s, A, lambda j: {"key": key, "account": "me@site.example.com", "profile": A}, engine="2")
            while A not in kg.workers:
                time.sleep(0.02)
            code, out = self.req(s)
            th.join(5)
        self.assertEqual(code, 200, out)
        row = kg.sites_load()["sites"]["example"][0]
        self.assertEqual((row["profile"], row["account"], row["state"], row["source"]), (A, "me@site.example.com", "signed-in", "mint"))
        self.assertNotIn(key, (self.home / "sites.json").read_text())

    def test_login_page_marks_the_profile_signed_out(self):
        self.sign_in((A, "me@site.example.com", "signed-in", "scan"))
        with Server() as s:
            th = worker(s, A, lambda j: {"error": "Timed out waiting for you to log in",
                                         "errorInfo": {"kind": "needs-login", "step": None, "action": None}}, engine="2")
            while A not in kg.workers:
                time.sleep(0.02)
            code, _ = self.req(s)
            th.join(5)
        self.assertEqual(code, 502)
        row = kg.sites_load()["sites"]["example"][0]
        self.assertEqual((row["state"], row["profile"]), ("signed-out", A))
        # ...so the next routing sees it: with a second profile signed in, that one wins
        self.sign_in((B, None, "signed-in", "scan"))
        self.assertEqual(kg.pick_profile(None, "example", live=[A, B]), (B, None))

    def test_first_poll_from_a_new_profile_is_recorded(self):
        with Server() as s:
            th =threading.Thread(target=lambda: s.call("GET", "/next", headers={"X-Keystand-Profile": C, "X-Keystand-Engine": "5"}, timeout=40))
            th.daemon = True
            th.start()
            end = time.time() + 5
            while C not in kg.sites_load()["profiles"] and time.time() < end:
                time.sleep(0.05)
            _, listed = s.call("GET", "/profiles")
        p = kg.sites_load()["profiles"][C]
        self.assertTrue(p["firstSeen"] and p["lastSeen"])
        self.assertEqual(listed[0]["firstSeen"], p["firstSeen"])
        kg.jobs.put({"id": "x", "cmd": "noop"})   # let the stub poll return so the thread ends

    def test_probe_records_scan_and_never_touches_manual(self):
        live(A, B)
        kg.save_site_profiles({"example": B})
        seen = []
        with Server() as s:
            th = worker(s, A, lambda j: {"data": {"state": "signed-in", "account": "me@site.example.com"}}, seen=seen)
            code, body = s.call("POST", "/request", {"cmd": "probe", "site": "example", "profile": A}, timeout=30)
            th.join(5)
        self.assertEqual(code, 200, body)
        self.assertEqual(body["data"], {"site": "example", "profile": A, "state": "signed-in", "account": "me@site.example.com", "why": None})
        job = seen[0]
        self.assertEqual((job["cmd"], job["profile"], job["minEngine"] >= 5), ("probe", A, True))
        self.assertEqual(job["args"]["recipe"]["site"], "example")
        row = kg.sites_load()["sites"]["example"][0]
        self.assertEqual((row["profile"], row["source"], row["state"]), (A, "scan", "signed-in"))
        self.assertEqual(json.loads((self.home / "profiles.json").read_text()), {"example": B})

    def test_probe_signed_out_drops_the_account(self):
        live(A)
        with Server() as s:
            th = worker(s, A, lambda j: {"data": {"state": "signed-out", "account": "stale@site.example.com"}})
            code, body = s.call("POST", "/request", {"cmd": "probe", "site": "example", "profile": A}, timeout=30)
            th.join(5)
        self.assertEqual((code, body["data"]["state"], body["data"]["account"]), (200, "signed-out", None))

    def test_probe_garbage_answer_is_unknown(self):
        live(A)
        with Server() as s:
            th = worker(s, A, lambda j: {"data": {"state": "banana", "account": 5}})
            code, body = s.call("POST", "/request", {"cmd": "probe", "site": "example", "profile": A}, timeout=30)
            th.join(5)
        self.assertEqual(body["data"]["state"], "unknown")

    def test_probe_needs_the_new_engine(self):
        live(A, engine=4)
        with Server() as s:
            code, body = s.call("POST", "/request", {"cmd": "probe", "site": "example", "profile": A})
        self.assertEqual((code, body["kind"]), (409, "engine"))
        self.assertEqual(kg.jobs.items, [])

    def test_canary_result_is_learned_too(self):
        live(A)
        with Server() as s:
            th = worker(s, A, lambda j: {"data": {"site": "example", "status": "needs-login", "steps": []}}, engine="2")
            code, _ = s.call("POST", "/request", {"cmd": "canary", "site": "example", "profile": A}, timeout=30)
            th.join(5)
        self.assertEqual(code, 200)
        self.assertEqual(kg.sites_load()["sites"]["example"][0]["state"], "signed-out")


def fake_helper(live_list, recipes=("example", "other"), probes=None, posted=None):
    def fake_call(method, path, body=None, timeout=400, raise_down=False):
        if path == "/profiles":
            if live_list is None:
                raise kg.HelperDown()
            return 200, live_list
        if path == "/recipes":
            return 200, [{"site": s} for s in recipes]
        if path == "/request":
            if posted is not None:
                posted.append(body)
            r = (probes or {}).get((body["profile"], body["site"]), {"state": "unknown"})
            if "error" in r:
                return 409, r
            kg.learn_site(body["site"], body["profile"], r.get("account"), r["state"], "scan")
            return 200, {"ok": True, "data": {"site": body["site"], "profile": body["profile"], **r}}
        raise AssertionError(path)
    return fake_call


class CliProfilesTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._call, self._profile = kg.call, kg.PROFILE
        kg.PROFILE = None

    def tearDown(self):
        kg.call, kg.PROFILE = self._call, self._profile

    def run_cmd(self, **kw):
        a = types.SimpleNamespace(**{"profiles_cmd": None, "json": False, "scan_json": False, **kw})
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = kg.cmd_profiles(a)
            except SystemExit as x:
                code = x.code
        return code, out.getvalue(), err.getvalue()

    def test_json_shape(self):
        kg.call = fake_helper([{"profile": A, "lastPoll": 3, "doing": None, "engine": 5}])
        d = kg.sites_load()
        S.touch_profile(d, A)
        S.touch_profile(d, B)   # seen before, not connected now
        S.record(d, "example", A, "me@site.example.com", "signed-in", "scan")
        S.record(d, "other", B, None, "signed-out", "mint")
        kg.sites_save(d)
        kg.save_site_profiles({"other": B})
        code, out, _ = self.run_cmd(json=True)
        rep = json.loads(out)
        self.assertEqual(code, 0)
        self.assertEqual(rep["schema"], "keystand.profiles/1")
        self.assertEqual(rep["helper"], "running")
        self.assertEqual([(p["profile"], p["connected"]) for p in rep["profiles"]], [(A, True), (B, False)])
        self.assertEqual(set(rep["profiles"][0]), {"profile", "connected", "lastPoll", "engine", "doing", "firstSeen", "lastSeen"})
        site_rows = {(r["site"], r["profile"]): r for r in rep["sites"]}
        self.assertEqual(set(site_rows[("example", A)]), {"site", "profile", "account", "state", "checkedAt", "source", "via", "ageSeconds"})
        self.assertEqual(site_rows[("example", A)]["account"], "me@site.example.com")
        self.assertEqual((site_rows[("other", B)]["source"], site_rows[("other", B)]["via"]), ("manual", "mint"))

    def test_table_and_helper_down(self):
        kg.call = fake_helper(None)
        kg.learn_site("example", A, "me@site.example.com", "signed-in", "mint")
        code, out, _ = self.run_cmd()
        self.assertEqual(code, 0)
        self.assertIn("helper isn't running", out)
        self.assertIn("SITE ACCOUNT", out)
        self.assertIn("me@site.example.com", out)
        self.assertIn("signed-in", out)

    def test_set_and_unset_manage_profiles_json_only(self):
        kg.call = fake_helper([{"profile": A, "lastPoll": 1, "doing": None, "engine": 5}, {"profile": B, "lastPoll": 1, "doing": None, "engine": 5}])
        code, out, _ = self.run_cmd(profiles_cmd="set", site="example", profile="bob")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads((self.home / "profiles.json").read_text()), {"example": B})
        self.assertFalse((self.home / "sites.json").exists())
        code, _, err = self.run_cmd(profiles_cmd="set", site="example", profile="example")   # matches both
        self.assertEqual(code and 1, 1)
        code, _, err = self.run_cmd(profiles_cmd="unset", site="example", profile="alice")
        self.assertNotEqual(code, 0)
        self.assertEqual(json.loads((self.home / "profiles.json").read_text()), {"example": B})
        code, _, _ = self.run_cmd(profiles_cmd="unset", site="example", profile=None)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads((self.home / "profiles.json").read_text()), {})

    def test_scan_is_sequential_per_profile_and_defaults_to_all_recipes(self):
        posted = []
        kg.call = fake_helper([{"profile": A, "lastPoll": 1, "doing": None, "engine": 5}, {"profile": B, "lastPoll": 1, "doing": None, "engine": 5}],
                              probes={(A, "example"): {"state": "signed-in", "account": "me@site.example.com"},
                                      (B, "example"): {"state": "signed-out"}}, posted=posted)
        code, out, _ = self.run_cmd(profiles_cmd="scan", sites=[], scan_json=True)
        res = json.loads(out)["results"]
        self.assertEqual(code, 0)
        self.assertEqual([(p["profile"], p["site"]) for p in posted], [(A, "example"), (A, "other"), (B, "example"), (B, "other")])
        self.assertTrue(all(p["cmd"] == "probe" for p in posted))
        self.assertEqual(res[0], {"profile": A, "site": "example", "state": "signed-in", "account": "me@site.example.com", "why": None})

    def test_scan_named_sites_and_old_extension_skipped(self):
        posted = []
        kg.call = fake_helper([{"profile": A, "lastPoll": 1, "doing": None, "engine": 4}, {"profile": B, "lastPoll": 1, "doing": None, "engine": 5}],
                              posted=posted)
        code, out, _ = self.run_cmd(profiles_cmd="scan", sites=["other"], scan_json=True)
        res = json.loads(out)["results"]
        self.assertEqual([p["profile"] for p in posted], [B])
        self.assertIn("engine 4", res[0]["error"])
        code, _, err = self.run_cmd(profiles_cmd="scan", sites=["nope"])
        self.assertIn("no recipe for nope", str(code))


class AmbiguousGetTest(unittest.TestCase):
    def test_get_exits_2_and_says_how_to_choose(self):
        fresh_home()
        msg = S.route(doc(("example", A, "w@site.example.com", "signed-in", "scan"), ("example", B, "h@site.example.com", "signed-in", "scan")),
                      {}, None, "example", None, [A, B])
        orig = kg.call
        kg.call = lambda *a, **k: (409, {"error": msg["error"], "kind": msg["kind"], "profiles": msg["candidates"]})
        try:
            res = kg.request_get(kg.config(), "example", env=".env", quiet=True)
        finally:
            kg.call = orig
        self.assertEqual((res["status"], res["exit"]), ("needs_human", 2))
        self.assertIn("--account", res["human"]["action"])
        self.assertEqual([p["profile"] for p in res["profiles"]], [A, B])


class ScanDoesNotTouchManualTest(unittest.TestCase):
    def test_profiles_json_is_byte_identical_after_learning(self):
        home = fresh_home()
        kg.save_site_profiles({"example": A})
        before = (home / "profiles.json").read_bytes()
        kg.learn_site("example", B, "me@site.example.com", "signed-in", "scan")
        kg.learn_site("example", A, None, "signed-out", "scan")
        self.assertEqual((home / "profiles.json").read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
