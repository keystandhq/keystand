"""Key facts (kgstores/facts.py, docs/multi-machine.md): the allowlist serialiser, the parser, and every store
writer, against fake CLIs and fake REST servers. No real vault, no real key."""
import datetime
import json
import unittest
import uuid

from _kg import Fakes, fresh_home, kg  # noqa: F401

import kgstores
from kgstores import facts as F
from kgstores.base import KeyCtx, Secret, StoreError
from test_store_contract import SPECS, FakeRest, infisical_handler, vault_handler

# fake keys only (placeholder shapes), never a real one
KEY = "kgf_" + uuid.uuid4().hex + uuid.uuid4().hex[:12] + "Zq9"
SHA = Secret(KEY).sha256()
KID = SHA[:12]
HINT = KEY[:12] + "…" + KEY[-4:]
NOW = datetime.datetime(2026, 12, 6, 10, 2, tzinfo=datetime.timezone.utc)


def full_entry(**over):
    """A ledger row with every field a row can carry, including everything that must never reach a vault."""
    e = {"id": KID, "site": "groq", "status": "active", "label": "keystand-recipe-bot", "account": "me@example.com",
         "profile": "me@example.com", "hint": HINT, "sha256": SHA, "fingerprint": "h1:" + "ab" * 16,
         "createdAt": "2026-12-06T10:00:00+00:00", "validUntil": "2027-03-06", "source": "extension", "v": 2,
         "var": "GROQ_API_KEY", "madeOn": "laptop", "via": "site", "notes": "page said: your key is " + KEY,
         "siteRecord": {"display": KEY[:8] + "...." + KEY[-4:], "siteKeyId": "key_01HZX", "rowText": f"bot {KEY[-6:]}",
                        "matchedBy": "diff-at-creation", "confidence": "certain", "rowBy": "siteKeyId"},
         "pointers": [{"store": "env", "loc": "env:p-0000abcd:GROQ_API_KEY", "scope": {}, "name": "GROQ_API_KEY"},
                      {"store": "op", "loc": "abcdefabcdefabcdefabcdefab", "scope": {"vault": "Keystand"}, "name": "GROQ_API_KEY"},
                      {"store": "gh-secret", "loc": "me/app:GROQ_API_KEY", "scope": {}, "name": "GROQ_API_KEY"}],
         "pending": [{"op": "store", "store": "vault", "message": "/Users/me/.keystand failed"}],
         "perms": ["chat:write"], "scope": {}, "permsSource": "recipe", "permsAt": "2026-12-06T10:00:00+00:00",
         "history": [{"at": "2026-12-06T10:00:00Z", "machine": "laptop", "event": "minted",
                      "detail": "from groq (account me@example.com) -> env, keychain, op"},
                     {"at": "2026-12-06T10:00:01Z", "machine": "laptop", "event": "minted", "detail": "leak " + KEY},
                     {"at": "2026-12-06T10:00:02Z", "machine": "laptop", "event": "minted", "detail": "/Users/me/app"}]}
    e.update(over)
    return e


def assert_clean(tc, obj):
    """The allowlist test: nothing that is or derives from the key, no hash, no hint/display, no path, no page text."""
    text = json.dumps(obj)
    for bad in (KEY, KEY[:12], KEY[-12:], KEY[4:24], SHA, SHA[:24], HINT, "h1:", "/Users/", "/home/", "/tmp/",
                "page said", "rowText", "display", "fingerprint", "sha256", "siteRecord", "hint"):
        tc.assertNotIn(bad, text)
    if isinstance(obj, dict):
        for k, v in obj.items():
            tc.assertIn(k, F.FIELDS)
            for x in (v if isinstance(v, list) else [v]):
                tc.assertFalse(F.keylike(x), (k, x))
                tc.assertFalse(F.pathlike(x), (k, x))


class BuildTest(unittest.TestCase):
    def test_allowlist_only(self):
        f = F.build(full_entry(), now=NOW, today=datetime.date(2026, 12, 6))
        assert_clean(self, f)
        self.assertEqual(f["keystand_id"], KID)
        self.assertEqual(f["keystand_site"], "groq")
        self.assertEqual(f["keystand_account"], "me@example.com")
        self.assertEqual(f["keystand_label"], "keystand-recipe-bot")
        self.assertEqual(f["keystand_site_key_id"], "key_01HZX")
        self.assertEqual((f["keystand_created"], f["keystand_expires"]), ("2026-12-06", "2027-03-06"))
        self.assertEqual(f["keystand_state"], "live")
        self.assertEqual(f["keystand_perms"], "chat:write;")
        self.assertEqual(f["keystand_source"], "site")
        self.assertEqual(f["keystand_made_on"], "laptop")
        self.assertEqual(f["keystand_delivered"], "env:GROQ_API_KEY, op:GROQ_API_KEY, gh-secret:GROQ_API_KEY")
        self.assertEqual(f["keystand_history"], ["2026-12-06  laptop  minted from groq (account me@example.com) -> env, keychain, op",
                                                 "2026-12-06  laptop  minted", "2026-12-06  laptop  minted"])
        self.assertEqual(f["keystand_updated"], "2026-12-06T10:02:00Z")
        self.assertNotIn("keystand_minting", f)

    def test_keylike_values_are_dropped(self):
        f = F.build(full_entry(label=KEY[:40].replace("_", "x"), account=KEY[4:30],
                               siteRecord={"siteKeyId": KEY}, siteKeyIdHint=KEY), now=NOW)
        assert_clean(self, f)
        for k in ("keystand_label", "keystand_account", "keystand_site_key_id"):
            self.assertNotIn(k, f)

    def test_states(self):
        today = datetime.date(2026, 12, 6)
        self.assertEqual(F.state_of({"status": "active"}, today), "live")
        self.assertEqual(F.state_of({"status": "active", "validUntil": "2026-12-10"}, today), "expiring")
        self.assertEqual(F.state_of({"status": "active", "validity": "invalid"}, today), "invalid")
        self.assertEqual(F.state_of({"status": "invalid"}, today), "invalid")
        self.assertEqual(F.state_of({"status": "retiring"}, today), "rotating")
        self.assertEqual(F.state_of({"status": "revoked"}, today), "revoked")
        self.assertEqual(F.state_of({"status": "revoked-on-site"}, today), "revoked")
        self.assertIsNone(F.state_of({"status": "pending"}, today))
        self.assertIsNone(F.state_of({"status": "orphan"}, today))

    def test_vault_keeps_last_ten_events(self):
        e = full_entry(history=[{"at": f"2026-12-{d:02d}T00:00:00Z", "machine": "laptop", "event": "state changed",
                                 "detail": f"n{d}"} for d in range(1, 16)])
        f = F.build(e, now=NOW)
        self.assertEqual(len(f["keystand_history"]), 10)
        self.assertTrue(f["keystand_history"][0].endswith("n6"))

    def test_machine_label(self):
        self.assertEqual(F.machine_label({"machine_label": "laptop"}, hostname="x"), "laptop")
        self.assertEqual(F.machine_label({}, hostname="Neels-MacBook-Pro.local"), "Neels-MacBook-Pro")
        self.assertEqual(F.machine_label({"machine_label": "bad label!"}, hostname="desk"), "desk")
        self.assertEqual(F.machine_label({}, hostname="$$$"), "machine")

    def test_config_machine_label_global_only(self):
        from kgstores import config as C
        home = fresh_home()
        (home / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16, "machine_label": "desk"}))
        self.assertEqual(C.Config(home).machine_label(), "desk")
        (home / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16, "machine_label": "a b"}))
        with self.assertRaises(C.ConfigError):
            C.Config(home)
        self.assertNotIn("machine_label", C.PROJECT_KEYS)


class ParseTest(unittest.TestCase):
    def test_round_trip(self):
        f = F.build(full_entry(), now=NOW)
        self.assertEqual(F.parse(F.flat(f)), {k: v for k, v in f.items()})

    def test_drops_bad_and_unknown(self):
        raw = {"keystand_id": KID, "keystand_site": "groq", "keystand_state": "pwned", "keystand_source": "magic",
               "keystand_created": "2026-13-45", "keystand_expires": 20270306, "keystand_label": KEY,
               "keystand_account": "/Users/me", "keystand_value": KEY, "keystand_hint": HINT, "credential": KEY,
               "keystand_delivered": "env:/Users/me/.env", "keystand_minting": "laptop yesterday",
               "keystand_history": "2026-12-06  laptop  minted\nnot a line\n2026-12-06  laptop  sold the key " + KEY,
               "keystand_updated": "soon", "keystand_site_key_id": "x" * 300}
        p = F.parse(raw)
        self.assertEqual(p, {"keystand_id": KID, "keystand_site": "groq", "keystand_history": ["2026-12-06  laptop  minted"]})
        assert_clean(self, p)

    def test_needs_id_and_site(self):
        self.assertIsNone(F.parse({"keystand_site": "groq"}))
        self.assertIsNone(F.parse({"keystand_id": "nothex", "keystand_site": "groq"}))
        self.assertIsNone(F.parse(None))
        self.assertIsNone(F.parse(["keystand_id"]))

    def test_minting_marker(self):
        fresh = {"keystand_minting": "desk " + F.iso(NOW - datetime.timedelta(minutes=3))}
        self.assertEqual(F.minting_of(fresh, "laptop", NOW)[0], "desk")
        self.assertIsNone(F.minting_of(fresh, "desk", NOW))   # our own marker
        stale = {"keystand_minting": "desk " + F.iso(NOW - datetime.timedelta(minutes=11))}
        self.assertIsNone(F.minting_of(stale, "laptop", NOW))
        future = {"keystand_minting": "desk " + F.iso(NOW + datetime.timedelta(minutes=5))}
        self.assertIsNone(F.minting_of(future, "laptop", NOW))
        self.assertIsNone(F.minting_of({"keystand_minting": "desk not-a-time"}, "laptop", NOW))

    def test_row_gate(self):
        self.assertFalse(F.needs_row_confirm(full_entry()))
        adopted = full_entry(via="vault:op", siteRecord=None)
        self.assertTrue(F.needs_row_confirm(adopted))
        auto = full_entry(via="vault:op", siteRecord={"matchedBy": "mask-fits-one-row", "confidence": "strong",
                                                      "rowBy": "display"})
        self.assertTrue(F.needs_row_confirm(auto))   # an automatic match isn't the human tap
        picked = full_entry(via="vault:op", siteRecord={"matchedBy": "human-pick", "confidence": "strong",
                                                        "rowBy": "siteKeyId", "siteKeyId": "key_01HZX"})
        self.assertFalse(F.needs_row_confirm(picked))
        self.assertTrue(F.needs_row_confirm({"status": "elsewhere", "siteKeyIdHint": "key_01HZX"}))

    def test_row_from_facts_has_no_row_identity(self):
        f = F.parse(F.flat(F.build(full_entry(), now=NOW)))
        e = F.row_from_facts(f, via="vault:op", machine="desk")
        self.assertNotIn("siteRecord", e)
        self.assertNotIn("sha256", e)
        self.assertNotIn("hint", e)
        self.assertEqual(e["siteKeyIdHint"], "key_01HZX")
        self.assertEqual((e["sharedSource"], e["madeOn"], e["via"]), ("site", "laptop", "vault:op"))
        self.assertEqual(e["history"][0]["event"], "minted")
        self.assertTrue(F.needs_row_confirm(e))


# ---------------- every store that carries facts ----------------
FACT_STORES = ("op", "bw", "pass", "vault", "infisical", "aws-sm", "gcp-sm", "doppler")


class StoreFactsBase:
    name = None

    def setUp(self):
        self.home = fresh_home()
        self.opts, self.env, self.tool, _ = SPECS[self.name]
        self.opts, self.env = dict(self.opts), dict(self.env)
        self.rest = None
        if self.name == "vault":
            self.rest = FakeRest(vault_handler)
            self.opts["addr"] = self.rest.url
        if self.name == "infisical":
            self.rest = FakeRest(infisical_handler)
            self.opts["domain"] = self.rest.url
        if self.name == "pass":
            (self.home / "pass").mkdir()
            (self.home / "pass" / ".gpg-id").write_text("fake\n")
            self.env["PASSWORD_STORE_DIR"] = str(self.home / "pass")

    def tearDown(self):
        if self.rest:
            self.rest.close()

    def store(self):
        return kgstores.make(self.name, self.opts, env=self.env, home=self.home)

    def ctx(self, facts=None, value=KEY):
        sha = Secret(value).sha256()
        return KeyCtx(key_id=sha[:12], site="groq", var="GROQ_API_KEY", sha256=sha, facts=facts)

    def put(self, facts):
        s = self.store()
        ctx = self.ctx(facts if s.facts_on_create else None)
        p = s.store(ctx, Secret(KEY))
        p = {k: v for k, v in p.items() if not k.startswith("_")}
        if not s.facts_on_create:
            s.write_facts(p, self.ctx(), facts)
        return s, p

    def expected(self, facts):
        """What each store keeps. perms travel in the create-time field (KeyCtx.meta), not in a facts rewrite."""
        import re
        if self.name == "gcp-sm":   # labels: ids, dates, states; lowercase only
            return {k: v for k, v in facts.items() if k in ("keystand_id", "keystand_site") + kgstores.STORES["gcp-sm"].LABEL_FACTS
                    and (k == "keystand_updated" or re.fullmatch(r"[a-z0-9_-]{1,63}", v))}
        if self.name == "aws-sm":
            return {k: v for k, v in facts.items() if k not in ("keystand_history", "keystand_perms")}
        if self.name in ("doppler", "pass"):   # JSON companion / metadata lines: every field
            return facts
        return {k: v for k, v in facts.items() if k != "keystand_perms"}

    def test_write_read_round_trip(self):
        facts = F.build(full_entry(id=KID, sha256=SHA), now=NOW)
        s, p = self.put(facts)
        got = F.parse(s.read_facts(p))
        self.assertEqual(got, self.expected(F.parse(F.flat(facts)) or {}))
        assert_clean(self, got)

    def test_rewrite_changes_state_and_keeps_value(self):
        facts = F.build(full_entry(id=KID, sha256=SHA), now=NOW)
        s, p = self.put(facts)
        later = F.build(full_entry(id=KID, sha256=SHA, status="revoked"), now=NOW + datetime.timedelta(hours=1))
        s.write_facts(p, self.ctx(), later)
        got = F.parse(s.read_facts(p))
        self.assertEqual(got["keystand_state"], "revoked")
        self.assertEqual(got["keystand_updated"], "2026-12-06T11:02:00Z")
        self.assertEqual(s.read(p).reveal_str(), KEY)
        if self.name != "doppler":
            self.assertEqual(s.find(kgstores.base.Query("groq"))[0]["key_id"], KID)

    def test_secret_never_in_argv_env_or_facts(self):
        facts = F.build(full_entry(id=KID, sha256=SHA), now=NOW)
        s, p = self.put(facts)
        s.write_facts(p, self.ctx(), facts)
        for c in Fakes.calls():
            self.assertNotIn(KEY, " ".join(c["argv"]))
            self.assertNotIn(KEY, json.dumps(c["env"]))
        assert_clean(self, F.parse(s.read_facts(p)))

    def test_refuses_an_item_that_isnt_this_key(self):
        facts = F.build(full_entry(id=KID, sha256=SHA), now=NOW)
        s, p = self.put(facts)
        other = "kgf_" + uuid.uuid4().hex * 2
        with self.assertRaises(StoreError) as cm:
            s.write_facts(p, self.ctx(value=other) if self.name in ("doppler",) else
                          KeyCtx(key_id=Secret(other).sha256()[:12], site="groq", var="GROQ_API_KEY",
                                 sha256=Secret(other).sha256()), facts)
        self.assertIn(cm.exception.kind, ("refused",))

    def test_find_all(self):
        if self.name == "doppler":
            self.skipTest("Doppler can't list Keystand items (named after the env var, no tags)")
        self.put(F.build(full_entry(id=KID, sha256=SHA), now=NOW))
        got = self.store().find_all()
        self.assertEqual([(p["key_id"], p["site"]) for p in got], [(KID, "groq")])


for _n in FACT_STORES:
    globals()[f"Facts_{_n.replace('-', '_')}"] = type(f"Facts_{_n.replace('-', '_')}", (StoreFactsBase, unittest.TestCase),
                                                      {"name": _n})


class NoFactsStoresTest(unittest.TestCase):
    def test_local_and_write_only_stores_carry_none(self):
        for name, cls in kgstores.STORES.items():
            if name in FACT_STORES:
                self.assertTrue(cls.carries_facts(), name)
            else:
                self.assertFalse(cls.carries_facts(), name)   # env, keychain, secret-tool, write-only stores


if __name__ == "__main__":
    unittest.main()
