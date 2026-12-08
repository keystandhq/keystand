"""Engine 8: permission checkboxes from `get --perm` (recipe `permsAllowed` + the `checkPerms` step).
Lint, the engine gate, what a minted key is recorded with, refusal of perms outside the list, and the get job
carrying the perms to the extension. No browser (the in-page part: tests/checkperms.test.js)."""
import copy
import json
import threading
import time
import unittest
from pathlib import Path

from _kg import fresh_home, kg
from test_perms import FlowBase, KEY_A, KEY_B
from test_server import Server, install_user_recipe, reset_state

ROOT = Path(__file__).resolve().parent.parent
ALLOWED = ["domains.domain:read", "domains.domain:create", "domains.dns:update"]


def godaddy():
    return json.loads((ROOT / "recipes" / "godaddy.json").read_text())


def with_perms(r=None, allowed=ALLOWED, default=("domains.domain:read",), at=1, **step):
    """The fixture recipe with a checkPerms step inserted before step `at` (before the mint)."""
    r = copy.deepcopy(r or json.loads((ROOT / "tests" / "fixtures" / "good" / "full.json").read_text()))
    r["steps"].insert(at, {"action": "checkPerms", **step})
    if allowed is not None:
        r["permsAllowed"] = list(allowed)
    if default is not None:
        r["perms"] = list(default)
    return r


def errs(r, site="example"):
    return kg.lint_recipe(r, site)[0]


class LintTest(unittest.TestCase):
    def test_godaddy_and_the_fixture_pass(self):
        self.assertEqual(errs(godaddy(), "godaddy"), [])
        self.assertEqual(errs(with_perms()), [])
        self.assertEqual(errs(with_perms(scope="#scopes .perm-list", note="the scope list")), [])
        g = godaddy()
        self.assertEqual(len(g["permsAllowed"]), 11)
        self.assertEqual(g["perms"], ["domains.domain:read", "domains.dns:update"])
        self.assertEqual([s["action"] for s in g["steps"]].count("checkPerms"), 1)
        self.assertFalse(any(s.get("text") in g["permsAllowed"] for s in g["steps"]), "no hardcoded scope clicks left")

    def test_refusals(self):
        cases = [
            (with_perms(allowed=None), "checkPerms needs permsAllowed"),
            (with_perms(default=None), "needs default perms"),
            (with_perms(default=["domains.transfer:execute"]), "every default perm must be in permsAllowed"),
            (with_perms(allowed=["domains.*:read"], default=None), "permsAllowed: exact checkbox labels, no *"),
            (with_perms(allowed=["Bad Label"], default=None), "permsAllowed: invalid permission"),
            (with_perms(allowed=["a", "a"], default=None), "permsAllowed: must be a non-empty list without repeats"),
            (with_perms(allowed=[], default=None), "permsAllowed: must be a non-empty list without repeats"),
            (with_perms(allowed=[["a"]], default=None), "permsAllowed: must be a non-empty list without repeats"),
            (with_perms(at=4), "checkPerms must come before the mints step"),
            (with_perms(scope="x" * 201), "scope: a CSS selector of 1-200 characters"),
            (with_perms(scope="[data-account=\"someone@example.com\"]"), "scope: no emails"),
            (with_perms(label="x"), "unknown field 'label' for checkPerms"),
        ]
        two = with_perms()
        two["steps"].insert(1, {"action": "checkPerms"})
        cases.append((two, "at most one checkPerms step (found 2)"))
        no_step = json.loads((ROOT / "tests" / "fixtures" / "good" / "full.json").read_text())
        no_step["permsAllowed"] = ALLOWED
        cases.append((no_step, "permsAllowed: only with a checkPerms step"))
        for r, want in cases:
            with self.subTest(want=want):
                e = errs(r)
                self.assertTrue(any(want in x for x in e), e)

    def test_engine_gate(self):
        self.assertEqual(kg.ENGINE, 9)
        self.assertEqual(kg.recipe_min_engine(godaddy()), 8)
        self.assertEqual(kg.recipe_min_engine(with_perms()), 8)
        for f in sorted((ROOT / "recipes").glob("*.json")):
            r = json.loads(f.read_text())
            if "permsAllowed" not in r:
                # readKey.reveal recipes are engine 9 now; nothing else reaches 8
                self.assertTrue(kg.recipe_min_engine(r) < 8 or '"reveal"' in json.dumps(r), f.name)


class FlowTest(FlowBase):
    def recipe(self):
        return {"site": "example", "perms": ["domains.domain:read", "domains.dns:update"], "permsAllowed": ALLOWED}

    def test_new_key_perms(self):
        F = kg.storeflow.Flow
        r = self.recipe()
        self.assertEqual(F.new_key_perms(r), {"perms": ["domains.dns:update", "domains.domain:read"], "scope": {}, "source": "recipe"})
        self.assertEqual(F.new_key_perms(r, ["domains.dns:update"]), {"perms": ["domains.dns:update"], "scope": {}, "source": "recipe"})
        # without permsAllowed the recipe's declared perms still win (today's behaviour)
        r2 = {"site": "example", "perms": ["domains.domain:read"]}
        self.assertEqual(F.new_key_perms(r2, ["domains.dns:update"])["perms"], ["domains.domain:read"])

    def test_mint_records_the_requested_perms_and_reuse_covers(self):
        r = self.get(KEY_A, recipe=self.recipe(), perms=["domains.dns:update"])
        self.assertEqual((r["action"], r["perms"]), ("minted", ["domains.dns:update"]))
        e = self.ledger()[0]
        self.assertEqual((e["perms"], e["permsSource"]), (["domains.dns:update"], "recipe"))
        # covered by the live key: reused, nothing minted
        self.assertEqual(self.get(KEY_B, recipe=self.recipe(), perms=["domains.dns:update"])["action"], "reused")
        # not covered: a new key with exactly the asked-for perms
        r = self.get(KEY_B, recipe=self.recipe(), perms=["domains.domain:read", "domains.dns:update"])
        self.assertEqual(r["action"], "minted")
        self.assertEqual(self.ledger()[-1]["perms"], ["domains.dns:update", "domains.domain:read"])
        self.assertEqual(self.minted, [KEY_A, KEY_B])

    def test_perm_outside_permsAllowed_is_refused_before_any_mint(self):
        r = self.get(KEY_A, recipe=self.recipe(), perms=["domains.transfer:execute"])
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("can choose only these permissions", r["human"]["action"])
        self.assertIn("not domains.transfer:execute", r["human"]["action"])
        self.assertEqual(self.minted, [])
        self.assertEqual(self.ledger() if (Path(self.home) / "ledger.json").exists() else [], [])


class HelperJobTest(unittest.TestCase):
    """The get job hands the extension the perms to tick (and only for a recipe with permsAllowed)."""

    def setUp(self):
        from kgstores import config as C
        self.home = fresh_home()
        reset_state()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"

    def tearDown(self):
        from kgstores import config as C
        C.platform_recovery = self._rec

    def run_job(self, recipe, body_extra=None, args_extra=None):
        kg.USER_RECIPES.mkdir(parents=True, exist_ok=True)
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(recipe))
        prof, seen = "a@example.com", {}
        with Server() as s:
            def worker():
                code, job = s.call("GET", "/next", headers={"X-Keystand-Profile": prof, "X-Keystand-Engine": "8"}, timeout=30)
                seen["job"] = job
                s.call("POST", "/ack", {"id": job["id"]})
                s.call("POST", "/result", {"id": job["id"], "key": "ex_" + "k7" * 20, "account": "user@example.com"})
            th = threading.Thread(target=worker)
            th.start()
            while prof not in kg.workers:
                time.sleep(0.02)
            body = {"cmd": "get", "site": "example", "env": str(self.home / ".env"), "new": True, "cwd": str(self.home),
                    **({"args": args_extra} if args_extra else {})}
            code, out = s.call("POST", "/request", {**body, **(body_extra or {})}, timeout=30)
            th.join(5)
        return code, out, seen.get("job") or {}

    def test_requested_perms_reach_the_job_and_the_ledger(self):
        code, out, job = self.run_job(with_perms(), {"perms": ["domains.dns:update", "domains.domain:create"]})
        self.assertEqual(code, 200, out)
        self.assertEqual(job["minEngine"], 8)
        self.assertEqual(job["args"]["perms"], ["domains.dns:update", "domains.domain:create"])
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual((e["perms"], e["permsSource"]), (["domains.dns:update", "domains.domain:create"], "recipe"))

    def test_default_perms_without_perm(self):
        code, out, job = self.run_job(with_perms())
        self.assertEqual(code, 200, out)
        self.assertEqual(job["args"]["perms"], ["domains.domain:read"])

    def test_no_permsAllowed_no_perms_in_the_job_even_if_args_carry_some(self):
        r = install_user_recipe()
        code, out, job = self.run_job(r, args_extra={"perms": ["anything"]})
        self.assertEqual(code, 200, out)
        self.assertNotIn("perms", job["args"])


if __name__ == "__main__":
    unittest.main()
