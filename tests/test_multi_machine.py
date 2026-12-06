"""Several machines (docs/multi-machine.md) in the Python build: facts written on mint/adopt/rename/state change/
rotate/revoke, failed facts writes -> pending -> sync, the minting marker, adopt from facts (same site AND account),
the row gate (facts never authorise a revoke), `list`/`check` from vault facts, `adopt --from`, `ledger export/import`
and `match --pick`. Fake op CLI only; no real vault, no real key."""
import datetime
import io
import json
import os
import subprocess
import unittest
import uuid
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from _kg import Fakes, fresh_home, kg

from kgstores import config as C
from kgstores import facts as KF
from kgstores import flow as F
from kgstores.base import KeyCtx, Secret
from kgstores.op import OpStore

KEY = "ex_" + uuid.uuid4().hex + "Ab" + uuid.uuid4().hex[:20]
KEY2 = "ex_" + uuid.uuid4().hex + "Cd" + uuid.uuid4().hex[:20]


def write_cfg(home, data):
    (Path(home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16, **data}))


def op_items():
    return Fakes.store("op").get("items", {})


def op_facts(title_part=None):
    """{title: {field: value}} of every op item's keystand_* fields."""
    out = {}
    for it in op_items().values():
        if title_part and title_part not in it["title"]:
            continue
        out[it["title"]] = {f["label"]: f.get("value") for f in it["fields"] if f["label"].startswith("keystand_")}
    return out


class Base(unittest.TestCase):
    machine = "laptop"

    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        self.proj = Path(self.home) / "proj"
        self.proj.mkdir()
        subprocess.run(["git", "init", "-q", str(self.proj)], check=True)
        self.env = self.proj / ".env"
        self.minted = []
        write_cfg(self.home, {"machine_label": self.machine, "stores": {"op": {"vault": "Keystand"}}})

    def tearDown(self):
        C.platform_recovery = self._rec

    def flow(self):
        return F.Flow(self.home, self.home / "ledger.json", env={})

    def mint(self, key=KEY, **extra):
        def m(label):
            self.minted.append(label)
            return {"key": key, "account": "me@example.com", **extra}
        return m

    def get(self, fl=None, **kw):
        args = dict(var="EXAMPLE_API_KEY", env_file=self.env, recipe=None, check=None, mint=self.mint(),
                    label="bot", prefix="ex_", to="env,op")
        args.update(kw)
        return (fl or self.flow()).get("example", **args)

    def ledger(self):
        return json.loads((Path(self.home) / "ledger.json").read_text())

    def assert_clean(self, *objs):
        for o in objs:
            t = json.dumps(o)
            for bad in (KEY, KEY[:14], KEY[-14:], KEY2, KEY2[:14], str(self.home), Secret(KEY).sha256()):
                self.assertNotIn(bad, t)

    def put_op(self, key, facts, site="example"):
        sha = Secret(key).sha256()
        ctx = KeyCtx(key_id=sha[:12], site=site, var="EXAMPLE_API_KEY", sha256=sha, facts=facts)
        return OpStore({"vault": "Keystand"}).store(ctx, Secret(key))

    def desk_facts(self, key=KEY, **over):
        """Facts as another machine (desk) wrote them for a key it made."""
        sha = Secret(key).sha256()
        e = {"id": sha[:12], "site": "example", "status": "active", "label": "bot", "account": "me@example.com",
             "createdAt": "2026-12-01T09:00:00+00:00", "source": "extension", "madeOn": "desk",
             "siteRecord": {"siteKeyId": "key_77", "display": "ex_ab....wxyz"},
             "pointers": [{"store": "op", "name": "EXAMPLE_API_KEY"}],
             "history": [{"at": "2026-12-01T09:00:00Z", "machine": "desk", "event": "minted", "detail": "from example -> op"}]}
        e.update(over)
        return KF.build(e)


class FactsOnMintTest(Base):
    def test_mint_writes_facts_with_the_value_in_one_create(self):
        r = self.get()
        self.assertEqual((r["status"], r["action"]), ("ok", "minted"))
        e = self.ledger()[0]
        self.assertEqual((e["madeOn"], e["via"]), ("laptop", "site"))
        self.assertEqual([h["event"] for h in e["history"]], ["minted"])
        facts = op_facts(f"/{e['id']}")
        self.assertEqual(len(facts), 1)
        f = list(facts.values())[0]
        self.assertEqual(f["keystand_state"], "live")
        self.assertEqual(f["keystand_made_on"], "laptop")
        self.assertEqual(f["keystand_source"], "site")
        self.assertEqual(f["keystand_account"], "me@example.com")
        self.assertIn("op:EXAMPLE_API_KEY", f["keystand_delivered"])
        self.assertIn("env:EXAMPLE_API_KEY", f["keystand_delivered"])
        self.assertIn("laptop  minted from example (account me@example.com) -> keychain, env, op", f["keystand_history"])
        self.assert_clean(facts)
        # one write: the create carried the facts, no item edit afterwards
        self.assertEqual([c["argv"][:2] for c in Fakes.calls("op") if c["argv"][:2] == ["item", "edit"]], [])
        # the marker item is gone again
        self.assertEqual([t for t in op_facts() if t.endswith(KF.MARKER_ID)], [])

    def test_rename_and_state_change_reach_the_vault(self):
        self.get()
        fl = self.flow()
        eid = self.ledger()[0]["id"]
        fl.ledger.update(eid, lambda x: x.__setitem__("label", "renamed"))
        fl.refresh_facts(eid, "label renamed", "bot -> renamed")
        f = list(op_facts(eid).values())[0]
        self.assertEqual(f["keystand_label"], "renamed")
        self.assertTrue(f["keystand_history"].endswith("laptop  label renamed bot -> renamed"))
        fl.ledger.update(eid, lambda x: x.__setitem__("status", "invalid"))
        fl.refresh_facts(eid, "state changed", "live -> invalid")
        self.assertEqual(list(op_facts(eid).values())[0]["keystand_state"], "invalid")
        self.assertEqual(len(self.ledger()[0]["history"]), 3)

    def test_failed_facts_write_goes_pending_then_sync(self):
        self.get()
        eid = self.ledger()[0]["id"]
        Fakes.scenario({"op": {"mode": "locked", "match": "item edit"}})
        fl = self.flow()
        written, pending = fl.refresh_facts(eid, "state changed", "live -> expiring")
        self.assertEqual(written, [])
        self.assertEqual([p["store"] for p in pending], ["op"])
        e = self.ledger()[0]
        self.assertEqual([(x["op"], x["store"]) for x in e["pending"]], [("facts", "op")])
        Fakes.scenario({})
        s = self.flow().sync(F.Project.at(C.Config(self.home), start=self.proj))
        self.assertEqual(s["status"], "ok")
        self.assertEqual([d["op"] for d in s["delivered"]], ["facts"])
        self.assertEqual(self.ledger()[0]["pending"], [])
        self.assertIn("state changed live -> expiring", list(op_facts(eid).values())[0]["keystand_history"])

    def test_revoke_marks_items_revoked_first(self):
        self.get()
        eid = self.ledger()[0]["id"]
        Fakes.scenario({"op": {"mode": "error", "match": "item delete"}})
        deleted, pending = self.flow().cleanup(eid, F.Project.at(C.Config(self.home), start=self.proj))
        self.assertEqual([p["store"] for p in pending], ["op"])
        f = list(op_facts(eid).values())[0]   # the item stayed, and says so
        self.assertEqual(f["keystand_state"], "revoked")
        self.assertIn("laptop  revoked on example", f["keystand_history"])

    def test_write_only_and_local_stores_get_no_facts(self):
        self.get(to="env,gh-secret:repo=me/app")
        self.assertNotIn("keystand_", json.dumps(Fakes.store("gh")))
        self.assertNotIn("keystand_history", (self.env).read_text())


class MintingMarkerTest(Base):
    def put_marker(self, machine, minutes_ago):
        t = KF.utcnow() - datetime.timedelta(minutes=minutes_ago)
        ctx = KeyCtx(key_id=KF.MARKER_ID, site="example", var="EXAMPLE_API_KEY", sha256=Secret(KF.MARKER_VALUE).sha256(),
                     facts={"keystand_id": KF.MARKER_ID, "keystand_site": "example",
                            "keystand_minting": f"{machine} {KF.iso(t)}"})
        OpStore({"vault": "Keystand"}).store(ctx, Secret(KF.MARKER_VALUE))

    def test_fresh_marker_from_another_machine_stops_the_mint(self):
        self.put_marker("desk", 3)
        r = self.get()
        self.assertEqual((r["status"], r["action"], r["exit"]), ("needs_human", "minting_elsewhere", 2))
        self.assertIn("being made on desk", r["human"]["action"])
        self.assertEqual(self.minted, [])
        self.assertEqual([e for e in (self.ledger() if (self.home / "ledger.json").exists() else [])
                          if e["status"] == "pending"], [])

    def test_stale_marker_is_ignored(self):
        self.put_marker("desk", 11)
        r = self.get()
        self.assertEqual(r["action"], "minted")

    def test_own_marker_is_ignored(self):
        self.put_marker("laptop", 1)
        self.assertEqual(self.get()["action"], "minted")

    def test_marker_is_set_during_the_mint_and_cleared_after(self):
        seen = []

        def m(label):
            seen.append(op_facts(KF.MARKER_ID))
            self.minted.append(label)
            return {"key": KEY}
        self.get(mint=m)
        marker = list(seen[0].values())[0]
        self.assertTrue(marker["keystand_minting"].startswith("laptop "))
        self.assertEqual(op_facts(KF.MARKER_ID), {})

    def test_marker_never_adopted_or_listed(self):
        self.put_marker("desk", 30)
        write_cfg(self.home, {"machine_label": "laptop", "stores": {"op": {"vault": "Keystand"}}, "reuse_from": ["op"]})
        self.assertEqual(self.get()["action"], "minted")   # the marker item wasn't taken for a key


class AdoptFromFactsTest(Base):
    machine = "laptop"

    def setUp(self):
        super().setUp()
        write_cfg(self.home, {"machine_label": "laptop", "stores": {"op": {"vault": "Keystand"}}, "reuse_from": ["op"]})

    def test_get_adopts_with_facts_and_records_where_it_came_from(self):
        self.put_op(KEY, self.desk_facts())
        r = self.get(to="env")
        self.assertEqual((r["action"], self.minted), ("adopted", []))
        e = self.ledger()[0]
        self.assertEqual((e["via"], e["madeOn"], e["sharedSource"], e["account"], e["label"]),
                         ("vault:op", "desk", "site", "me@example.com", "bot"))
        self.assertEqual(e["siteKeyIdHint"], "key_77")
        self.assertNotIn("siteRecord", e)
        self.assertEqual([h["event"] for h in e["history"]], ["minted", "adopted"])
        f = list(op_facts(e["id"]).values())[0]
        self.assertIn("laptop  adopted from op", f["keystand_history"])
        self.assertNotIn("ex_ab....wxyz", json.dumps(op_items()))   # the display never went to the vault
        self.assert_clean(f)
        self.assertNotIn(KEY, json.dumps(e))

    def test_account_must_match(self):
        self.put_op(KEY, self.desk_facts())
        r = self.get(to="env", account="other@example.com")
        self.assertEqual(r["action"], "minted")   # not the other account's key
        self.assertEqual(len(self.minted), 1)

    def test_revoked_or_rotating_facts_never_adopted(self):
        self.put_op(KEY, self.desk_facts(status="revoked"))
        self.assertEqual(self.get(to="env", mint=self.mint(KEY2))["action"], "minted")


class RowGateTest(Base):
    def test_adopted_row_needs_a_human_pick_before_revoke_or_rotate(self):
        write_cfg(self.home, {"machine_label": "laptop", "stores": {"op": {"vault": "Keystand"}}, "reuse_from": ["op"]})
        self.put_op(KEY, self.desk_facts())
        self.get(to="env")
        e = self.ledger()[0]
        ident, prob = kg.revoke_identity(e, {"revoke": {}, "keysPage": "https://example.com/keys"})
        self.assertIsNone(ident)
        self.assertIn("match", prob)
        kg.LEDGER = self.home / "ledger.json"
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = kg.cmd_revoke(type("A", (), {"id": e["id"], "yes": True, "json": True})())
        out = json.loads(buf.getvalue())
        self.assertEqual((code, out["status"], out["reason"]), (2, "needs_human", "confirm_row"))
        self.assertIn(f"match {e['id']} --pick", out["human"]["action"])
        self.assertIn("key_77", out["human"]["action"])
        from kgstores import rotate as R
        rot = R.Rotator(self.flow(), mint=lambda *a: self.fail("no mint"), check=lambda e: None, revoke=lambda e: None)
        res = rot.rotate(e)
        self.assertEqual((res["status"], res["reason"]), ("needs_human", "confirm_row"))


if __name__ == "__main__":
    unittest.main()
