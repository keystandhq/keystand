"""Naming keys and picking one: `get --label/--id`, refusing ambiguous reuse, `keystand-py label`,
uniqueness, `list --label`, .keystand.json label/id with `keystand-py up`. No browser, fake CLIs, temp homes."""
import json
import os
import subprocess
import unittest
import uuid

from _kg import kg

from kgstores import config as C
from kgstores import flow as F
from kgstores import labels as L
from test_init_up import Base as CliBase, FakeHelper, ok, run
from test_perms import FlowBase

KEY_A = "ex_" + uuid.uuid4().hex + "Aa" * 12
KEY_B = "ex_" + uuid.uuid4().hex + "Bb" * 12
KEY_C = "ex_" + uuid.uuid4().hex + "Cc" * 12
KEY_D = "ex_" + uuid.uuid4().hex + "Dd" * 12
KEYS = (KEY_A, KEY_B, KEY_C, KEY_D)


class LabelRulesTest(unittest.TestCase):
    def test_check(self):
        for good in ("prod", "ci-runner", "dev.local", "A1_b", "x" * 128):
            self.assertEqual(L.check(good), good)
        for bad in ("", "-x", "has space", "x" * 129, "me@example.com", "sk-" + "a1b2c3d4" * 4,
                    "ex_" + "Ab12" * 8, None, 3, "a/b", "prod\n"):
            with self.assertRaises(L.LabelError, msg=bad):
                L.check(bad)

    def test_resolve_id(self):
        es = [{"id": "abc111111111"}, {"id": "abc222222222"}, {"id": "def333333333"}]
        self.assertEqual(L.resolve_id(es, "def3")[0]["id"], "def333333333")
        self.assertEqual(L.resolve_id(es, "abc111111111")[0]["id"], "abc111111111")
        e, prob, hits = L.resolve_id(es, "abc1")
        self.assertEqual(e["id"], "abc111111111")
        e, prob, hits = L.resolve_id(es, "abcd")
        self.assertIsNone(e)
        self.assertIn("no key", prob)
        e, prob, hits = L.resolve_id(es, "abc2"[:3] + "")   # 3 chars: too short to be an id ref
        self.assertIsNone(e)
        e, prob, hits = L.resolve_id(es + [{"id": "abc1aaaaaaaa"}], "abc1")
        self.assertIsNone(e)
        self.assertEqual(len(hits), 2)
        self.assertIsNone(L.resolve_id(es, "ABC1")[0])

    def test_uniqueness_scope(self):
        es = [{"id": "a" * 12, "site": "x", "status": "active", "label": "prod", "account": "one"},
              {"id": "b" * 12, "site": "x", "status": "revoked", "label": "old", "account": "one"}]
        self.assertTrue(L.taken_by(es, "x", "prod", "one"))
        self.assertTrue(L.taken_by(es, "x", "prod", None))          # unknown account: assume the same
        self.assertFalse(L.taken_by(es, "x", "prod", "two"))
        self.assertFalse(L.taken_by(es, "y", "prod", "one"))
        self.assertFalse(L.taken_by(es, "x", "old", "one"))         # revoked keys don't hold names
        self.assertFalse(L.taken_by(es, "x", "prod", "one", exclude="a" * 12))


class PickTest(FlowBase):
    def setUp(self):
        super().setUp()
        self.labels_minted = []

    def mint_next(self):
        def m(label):
            key = KEYS[len(self.minted)]
            self.minted.append(key)
            self.labels_minted.append(label)
            return {"key": key}
        return m

    def get(self, key=None, fl=None, **kw):
        kw.setdefault("mint", self.mint_next())
        return super().get(KEY_A, fl=fl, **kw)

    def two_named(self):
        a = self.get(pick_label="prod")
        b = self.get(pick_label="dev")
        self.assertEqual((a["action"], b["action"]), ("minted", "minted"))
        return a, b

    def test_label_pick_and_mint_with_label(self):
        a, b = self.two_named()
        self.assertEqual(self.labels_minted, ["prod", "dev"])          # the site gets that name too
        self.assertEqual({e["label"] for e in self.ledger()}, {"prod", "dev"})
        self.assertEqual((a["label"], b["label"]), ("prod", "dev"))
        r = self.get(pick_label="prod")
        self.assertEqual((r["action"], r["key_id"], r["label"]), ("reused", a["key_id"], "prod"))
        r = self.get(pick_label="dev")
        self.assertEqual((r["action"], r["key_id"]), ("reused", b["key_id"]))
        self.assertEqual(len(self.minted), 2)

    def test_ambiguity_refused_with_candidates(self):
        a, b = self.two_named()
        r = self.get()
        self.assertEqual((r["status"], r["action"], r["exit"]), ("needs_human", "ambiguous", 2))
        self.assertEqual({c["key_id"] for c in r["candidates"]}, {a["key_id"], b["key_id"]})
        self.assertEqual({c["label"] for c in r["candidates"]}, {"prod", "dev"})
        for c in r["candidates"]:
            self.assertEqual(set(c), {"key_id", "label", "site", "account", "status", "hint", "createdAt",
                                      "perms", "scope"})
        self.assertIn("--id", r["human"]["action"])
        self.assertIn("--label", r["human"]["action"])
        blob = json.dumps(r)
        for k in KEYS:
            self.assertNotIn(k, blob)
        self.assertEqual(len(self.minted), 2)                       # nothing new minted
        r = self.get(reuse_only=True)                               # `up` phase 1 refuses the same way
        self.assertEqual(r["action"], "ambiguous")

    def test_exactly_one_match_keeps_old_behaviour(self):
        self.get(perms=["r2:read"])
        self.get(perms=["r2:write"])
        r = self.get(perms=["r2:write"])
        self.assertEqual(r["action"], "reused")
        self.assertEqual(self.get(perms=["r2:read"])["action"], "reused")
        self.assertEqual(self.get()["action"], "ambiguous")      # no filter: both match
        self.assertEqual(len(self.minted), 2)

    def test_id_pick(self):
        a, b = self.two_named()
        r = self.get(pick_id=b["key_id"][:6])
        self.assertEqual((r["action"], r["key_id"]), ("reused", b["key_id"]))
        r = self.get(pick_id=a["key_id"])
        self.assertEqual((r["action"], r["key_id"]), ("reused", a["key_id"]))
        r = self.get(pick_id="ffffffff")
        self.assertEqual((r["status"], r["action"], r["exit"]), ("needs_human", "not_found", 2))
        self.assertIn("no key ffffffff", r["human"]["action"])
        r = self.get(pick_id=a["key_id"], perms=["admin"])
        self.assertEqual(r["exit"], 2)
        self.assertIn("admin", r["human"]["action"])
        self.flow().ledger.update(a["key_id"], lambda x: x.__setitem__("status", "revoked"))
        r = self.get(pick_id=a["key_id"])
        self.assertEqual((r["exit"], r["action"]), (2, "not_found"))
        self.assertIn("revoked", r["human"]["action"])
        r = self.get(pick_id=a["key_id"], mint=None)
        self.assertEqual(r["exit"], 2)
        self.assertEqual(len(self.minted), 2)                       # --id never mints
        self.assertEqual(self.get(pick_id=a["key_id"], new=True)["status"], "error")
        self.assertEqual(self.get(pick_id=a["key_id"], pick_label="x")["status"], "error")

    def test_id_of_another_site_and_failed_check_never_mint(self):
        a = self.get(pick_label="prod")
        r = self.flow().get("other", var="OTHER_API_KEY", env_file=self.env, mint=self.mint_next(), pick_id=a["key_id"])
        self.assertEqual(r["exit"], 2)
        self.assertIn("is a example key", r["human"]["action"])
        r = self.get(pick_id=a["key_id"], check=lambda recipe, key: False)
        self.assertEqual(r["exit"], 2)
        self.assertIn("marked invalid", r["human"]["action"])
        self.assertEqual(len(self.minted), 1)

    def test_label_reused_by_revoked_or_other_site_key_just_mints(self):
        a = self.get(pick_label="prod")
        self.flow().ledger.update(a["key_id"], lambda x: x.__setitem__("status", "revoked"))
        r = self.get(pick_label="prod")
        self.assertEqual((r["action"], r["label"]), ("minted", "prod"))
        r2 = self.flow().get("other", var="OTHER_API_KEY", env_file=self.env, mint=self.mint_next(), pick_label="prod")
        self.assertEqual((r2["action"], r2["label"]), ("minted", "prod"))
        self.assertEqual(len(self.minted), 3)

    def test_label_taken_by_live_key_that_lacks_perms_or_with_new(self):
        a = self.get(pick_label="prod", perms=["r2:read"])
        r = self.get(pick_label="prod", perms=["r2:write"])
        self.assertEqual((r["action"], r["exit"]), ("label_taken", 2))
        self.assertIn("r2:write", r["human"]["action"])
        self.assertEqual(r["candidates"][0]["key_id"], a["key_id"])
        r = self.get(pick_label="prod", new=True)
        self.assertEqual(r["action"], "label_taken")
        self.assertEqual(len(self.minted), 1)

    def test_new_label_must_not_look_like_a_key_or_email(self):
        for bad in ("me@example.com", "ex_" + "Ab12" * 8):
            r = self.get(pick_label=bad)
            self.assertEqual(r["status"], "error", bad)
        self.assertEqual(self.minted, [])

    def test_label_with_reuse_only_asks_to_mint(self):
        r = self.get(pick_label="prod", reuse_only=True)
        self.assertEqual(r["action"], "mint_needed")

    def test_import_label_unique(self):
        fl = self.flow()
        self.assertEqual(fl.import_key("example", F.Secret(KEY_A), var="EXAMPLE_API_KEY", label="prod")["status"], "ok")
        r = fl.import_key("example", F.Secret(KEY_B), var="EXAMPLE_API_KEY", label="prod")
        self.assertEqual(r["status"], "error")
        self.assertIn("already used", r["error"])
        r = fl.import_key("example", F.Secret(KEY_A), var="EXAMPLE_API_KEY", label="prod")   # same key again
        self.assertEqual(r["status"], "ok")
        r = fl.import_key("example", F.Secret(KEY_B), var="EXAMPLE_API_KEY", label="me@example.com")
        self.assertEqual(r["status"], "error")


class CliLabelTest(CliBase):
    def seed(self):
        ents = [
            {"id": "aaaaaaaaaaaa", "site": "openrouter", "status": "active", "hint": "or_aaaa…aaaa", "v": 2,
             "label": "keyrack-app-2026-12-01", "account": "one", "pointers": [], "pending": [], "createdAt": "2026-12-01",
             "siteRecord": {"confidence": "strong", "rowBy": "rowText", "rowMatch": "keyrack-app-2026-12-01(xyz)"}},
            {"id": "aaaabbbbbbbb", "site": "openrouter", "status": "active", "hint": "or_bbbb…bbbb", "v": 2,
             "label": "prod", "account": "one", "pointers": [], "pending": [], "createdAt": "2026-12-02",
             "perms": ["admin"], "scope": {}},
            {"id": "cccccccccccc", "site": "openai", "status": "active", "hint": "sk-cccc…cccc", "v": 2,
             "label": "ci-runner", "pointers": [], "pending": [], "createdAt": "2026-12-03"},
            {"id": "dddddddddddd", "site": "openrouter", "status": "revoked", "hint": "or_dddd…dddd", "v": 2,
             "label": "ci-old", "account": "one", "pointers": [], "pending": [], "createdAt": "2026-11-01"},
        ]
        kg.LEDGER.write_text(json.dumps(ents))

    def ledger(self):
        return {e["id"]: e for e in json.loads(kg.LEDGER.read_text())}

    def test_rename(self):
        self.seed()
        code, out, err = run(kg.cmd_label, target="aaaaaaaa", new_label="staging", json=False)
        self.assertEqual(code, 0, err)
        self.assertIn("renamed keyrack-app-2026-12-01 -> staging", out)
        self.assertIn("ledger only", out)
        e = self.ledger()["aaaaaaaaaaaa"]
        self.assertEqual((e["label"], e["siteLabel"]), ("staging", "keyrack-app-2026-12-01"))
        self.assertTrue(e["labelAt"])
        # a second rename keeps the website's name, and revoke still finds the row by it
        code, out, _ = run(kg.cmd_label, target="aaaaaaaaaaaa", new_label="stage2", json=True)
        d = json.loads(out)
        self.assertEqual((code, d["schema"], d["label"], d["previous"], d["siteLabel"]),
                         (0, "keystand.label/1", "stage2", "staging", "keyrack-app-2026-12-01"))
        e = self.ledger()["aaaaaaaaaaaa"]
        recipe = {"revoke": {"rowText": "{label}({last3})"}}
        ident, prob = kg.revoke_identity(e, recipe, key="or_" + "q" * 30 + "xyz")
        self.assertIsNone(prob)
        self.assertEqual(ident, {"rowText": "keyrack-app-2026-12-01(xyz)"})

    def test_rename_uniqueness_and_validation(self):
        self.seed()
        code, _, err = run(kg.cmd_label, target="aaaaaaaa", new_label="prod", json=False)
        self.assertEqual(code, 2)
        self.assertIn("already the name of live openrouter key aaaabbbbbbbb", err)
        code, out, _ = run(kg.cmd_label, target="aaaaaaaa", new_label="ci-runner", json=True)   # other site: fine
        self.assertEqual((code, json.loads(out)["status"]), (0, "ok"))
        code, _, _ = run(kg.cmd_label, target="aaaabbbb", new_label="ci-old", json=False)       # revoked: fine
        self.assertEqual(code, 0)
        for bad in ("me@example.com", "or_" + "Ab12" * 8, "two words", ""):
            code, _, err = run(kg.cmd_label, target="cccc", new_label=bad, json=False)
            self.assertEqual(code, 1, bad)
        code, out, _ = run(kg.cmd_label, target="aaaa", new_label="x1", json=True)               # ambiguous prefix
        d = json.loads(out)
        self.assertEqual((code, d["status"], len(d["candidates"])), (2, "ambiguous", 2))
        code, _, _ = run(kg.cmd_label, target="eeee", new_label="x1", json=False)
        self.assertEqual(code, 1)
        self.assertEqual(self.ledger()["cccccccccccc"]["label"], "ci-runner")

    def test_list_label_prominent_and_glob(self):
        self.seed()
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=False, perm=None, scope=None, label=None)
        line = next(l for l in out.splitlines() if l.startswith("cccccccccccc"))
        self.assertTrue(line.split()[1] == "ci-runner", line)   # right after the id
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=True, perm=None, scope=None, label="ci-*")
        self.assertEqual([k["id"] for k in json.loads(out)["keys"]], ["cccccccccccc", "dddddddddddd"])
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=False, perm=None, scope=None, label="nomatch*")
        self.assertIn("(no keys match)", out)
        run(kg.cmd_label, target="aaaaaaaa", new_label="staging", json=False)
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=False, perm=None, scope=None, label="stag*")
        self.assertIn("staging (on site: keyrack-app-2026-12-01)", out)

    def ambiguous(self):
        es = [json.loads(json.dumps(e)) for e in json.loads(kg.LEDGER.read_text())[:2]]
        return F.result("needs_human", action="ambiguous", site="openrouter", var="OPENROUTER_API_KEY",
                        candidates=[L.candidate(e) for e in es], human=F.human("2 live openrouter keys match"))

    def test_get_json_candidates_and_flags_sent(self):
        self.seed()
        self.gcfg({})
        amb = self.ambiguous()
        with FakeHelper({"openrouter": {"mint": (200, amb)}}) as h:
            kg.PORT = h.port
            base = dict(site="openrouter", env=str(self.tmp / ".env"), var=None, new=False, to=None, perm=None, scope=None)
            code, out, _ = run(kg.cmd_get, json=True, label=None, id=None, **base)
            d = json.loads(out)
            self.assertEqual((code, d["action"]), (2, "ambiguous"))
            self.assertEqual([c["key_id"] for c in d["candidates"]], ["aaaaaaaaaaaa", "aaaabbbbbbbb"])
            self.assertEqual(d["candidates"][1]["perms"], ["admin"])
            code, _, err = run(kg.cmd_get, json=False, label=None, id=None, **base)
            self.assertEqual(code, 2)
            self.assertIn("aaaabbbbbbbb  prod", err)
            run(kg.cmd_get, json=True, label="prod", id=None, **base)
            run(kg.cmd_get, json=True, label=None, id="aaaab", **base)
        self.assertNotIn("label", h.reqs[0])
        self.assertEqual(h.reqs[2]["label"], "prod")
        self.assertEqual(h.reqs[3]["key_id"], "aaaab")
        code, out, _ = run(kg.cmd_get, json=True, label="prod", id="aaaab", **base)
        self.assertEqual((code, json.loads(out)["status"]), (1, "error"))
        code, out, _ = run(kg.cmd_get, json=True, label=None, id="zz", **base)
        self.assertEqual(code, 1)

    def test_dry_run_reports_ambiguity(self):
        self.seed()
        self.gcfg({})
        kg.call = lambda *a, **k: (_ for _ in ()).throw(AssertionError("dry run contacted the helper"))
        rep = kg.dry_get_report("openrouter", env=str(self.tmp / ".env"), contact=False)
        self.assertEqual((rep["status"], len(rep["candidates"])), ("needs_human", 2))
        rep = kg.dry_get_report("openrouter", env=str(self.tmp / ".env"), contact=False, label="prod")
        self.assertEqual(rep["wouldDo"].split()[0], "reuse")
        rep = kg.dry_get_report("openrouter", env=str(self.tmp / ".env"), contact=False, label="fresh")
        self.assertEqual(rep["wouldDo"], "mint a new key named fresh")
        rep = kg.dry_get_report("openrouter", env=str(self.tmp / ".env"), contact=False, key_id="dddd")
        self.assertEqual(rep["status"], "needs_human")

    def test_project_file_label_and_id(self):
        C.check_project({"sites": {"openai": {"label": "ci-runner"}, "groq": {"id": "abcd1234"}}})
        for bad in ({"label": "two words"}, {"label": 3}, {"id": "xyz"}, {"id": "abcd", "label": "x"}):
            with self.assertRaises(C.ConfigError, msg=bad):
                C.check_project({"sites": {"openai": bad}})

    def up_project(self, sites):
        root = self.tmp / "app"
        root.mkdir()
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / ".keystand.json").write_text(json.dumps({"stores": ["env"], "sites": sites}))
        os.chdir(root)

    def test_up_with_label_and_id(self):
        self.up_project({"openai": {"label": "ci-runner"}, "groq": {"id": "abcd1234"}})
        script = {"openai": {"mint": (200, ok("minted", "openai", "OPENAI_API_KEY"))},
                  "groq": {"reuse": ok("reused", "groq", "GROQ_API_KEY")}}
        with FakeHelper(script) as h:
            kg.PORT = h.port
            code, out, _ = run(kg.cmd_up, dry_run=False, json=True, new=False)
        self.assertEqual(code, 0, out)
        got = [(r["site"], r.get("label"), r.get("key_id"), bool(r.get("reuse_only"))) for r in h.reqs]
        self.assertEqual(got, [("openai", "ci-runner", None, True), ("groq", None, "abcd1234", True),
                               ("openai", "ci-runner", None, False)])

    def test_up_ambiguous_is_not_minted(self):
        self.seed()
        self.up_project({"openrouter": {}})
        with FakeHelper({"openrouter": {"reuse": self.ambiguous(), "mint": (200, ok("minted", "openrouter", "X_KEY"))}}) as h:
            kg.PORT = h.port
            code, out, _ = run(kg.cmd_up, dry_run=False, json=False, new=False)
        self.assertEqual(code, 2)
        self.assertEqual(len(h.reqs), 1)                       # phase 1 only; no mint
        self.assertIn("needs a human", out)
        self.assertIn("aaaabbbbbbbb", out)


import test_server  # noqa: E402


class HelperLabelTest(test_server.GetThroughHelperTest):
    """/request passes label through: the new key gets that name in the ledger and on the site."""

    def test_get_mints_with_label(self):
        key = "ex_" + "k7" * 20
        code, out = self.run_get(key, {"label": "ci-runner"})
        self.assertEqual(code, 200, out)
        self.assertEqual(out["result"]["label"], "ci-runner")
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual(e["label"], "ci-runner")
        self.assertNotIn(key, json.dumps(out))

    def test_bad_label_or_id_is_400(self):
        with test_server.Server() as s:
            body = {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "cwd": str(self.home)}
            code, out = s.call("POST", "/request", {**body, "label": "two words"})
            self.assertEqual(code, 400)
            code, out = s.call("POST", "/request", {**body, "key_id": "nothex"})
            self.assertEqual(code, 400)

    test_get_mints_and_never_returns_the_key = None
    test_mint_records_valid_until_from_recipe_expiry = None
    test_unknown_store_in_to_is_an_error_not_a_mint = None


if __name__ == "__main__":
    unittest.main()
