"""Permissions / scope per key: validation, ledger migration, matching, get reuse-vs-mint, the
`keystand-py perms` command, list/where output, .keystand.json + `keystand-py up`, adoption from store metadata.
No browser, no network; fake CLIs and temp homes only."""
import json
import subprocess
import unittest
import uuid
from pathlib import Path

from _kg import Fakes, fresh_home, kg

from kgstores import config as C
from kgstores import flow as F
from kgstores import perms as P
from kgstores.ledger import Ledger
from test_init_up import Base as CliBase, FakeHelper, ok, run

KEY_A = "ex_" + uuid.uuid4().hex + "Aa" * 12
KEY_B = "ex_" + uuid.uuid4().hex + "Bb" * 12
KEY_C = "ex_" + uuid.uuid4().hex + "Cc" * 12


class ValidationTest(unittest.TestCase):
    def test_perm_allowlist(self):
        for good in ("r2:read", "zone:dns:edit", "workers:deploy", "admin", "*", "r2:*", "storage.objects_get-1"):
            self.assertEqual(P.check_perm(good), good)
        for bad in ("R2:read", "r2 read", "r2:", ":read", "r2::read", "-r2", "", "a" * 65, "me@example.com",
                    "sk-" + "a1b2c3d4" * 4, "x" * 10 + "\n", 3, None, "r2:read;rm"):
            with self.assertRaises(P.PermsError, msg=bad):
                P.check_perm(bad)
        with self.assertRaises(P.PermsError):
            P.check_perms([f"p{i}" for i in range(P.MAX_PERMS + 1)])
        self.assertEqual(P.check_perms(["b", "a", "b"]), ["a", "b"])   # sorted, unique

    def test_scope_allowlist(self):
        self.assertEqual(P.check_scope({"zone": "example.com", "bucket": "media"}),
                         {"bucket": "media", "zone": "example.com"})
        for bad in ({"Bucket": "media"}, {"bucket": "Media"}, {"bucket": "a b"}, {"b": "x@example.com"},
                    {"account": "0123456789abcdef0123456789abcdef"}, {"k": 1}, {"": "x"},
                    {f"k{i}": "v" for i in range(P.MAX_SCOPE + 1)}):
            with self.assertRaises(P.PermsError, msg=bad):
                P.check_scope(bad)
        with self.assertRaises(P.PermsError):
            P.check_scope(["bucket=media"])

    def test_parse_cli_values(self):
        self.assertEqual(P.parse_perms(["r2:write,r2:read", "admin"]), ["admin", "r2:read", "r2:write"])
        self.assertEqual(P.parse_scope(["bucket=media", "account=main,zone=example.com"]),
                         {"account": "main", "bucket": "media", "zone": "example.com"})
        with self.assertRaises(P.PermsError):
            P.parse_scope(["bucket"])

    def test_encode_decode(self):
        perms, scope = ["r2:*", "zone:dns:edit"], {"bucket": "media"}
        for enc in (P.encode(perms, scope), P.encode_b32(perms, scope)):
            self.assertEqual(P.decode(enc), (perms, scope))
        b = P.encode_b32(perms, scope)
        self.assertRegex(b, r"^[a-z0-9_-]+$")            # GCP label / AWS tag safe
        self.assertEqual(P.decode(P.encode([], {})), ([], {}))
        for junk in (None, "", "no-separator", "R2:READ;", "b32-!!!", "a;bucket", "x" * 2000):
            self.assertIsNone(P.decode(junk))


class MatchTest(unittest.TestCase):
    def e(self, perms=None, scope=None):
        x = {}
        if perms is not None:
            x["perms"] = perms
        if scope is not None:
            x["scope"] = scope
        return x

    def test_subset(self):
        e = self.e(["r2:read", "r2:write", "workers:deploy"])
        self.assertTrue(P.matches(e, ["r2:read"]))
        self.assertTrue(P.matches(e, ["r2:read", "workers:deploy"]))
        self.assertFalse(P.matches(e, ["r2:read", "zone:dns:edit"]))
        self.assertEqual(P.missing(e, ["r2:read", "zone:dns:edit"]), ["zone:dns:edit"])
        self.assertTrue(P.matches(e))                       # nothing requested: any key

    def test_wildcard_segments_only(self):
        e = self.e(["r2:*"])
        self.assertTrue(P.matches(e, ["r2:read"]))
        self.assertTrue(P.matches(e, ["r2:write"]))
        self.assertFalse(P.matches(e, ["r2:bucket:read"]))  # same segment count only
        self.assertFalse(P.matches(e, ["kv:read"]))
        self.assertTrue(P.matches(self.e(["zone:*:edit"]), ["zone:dns:edit"]))
        self.assertFalse(P.matches(self.e(["r2:read"]), ["r2:*"]))   # asking for a wildcard needs the wildcard

    def test_no_implicit_hierarchy(self):
        self.assertFalse(P.matches(self.e(["*"]), ["r2:read"]))
        self.assertFalse(P.matches(self.e(["admin"]), ["r2:read"]))
        self.assertFalse(P.matches(self.e(["*"]), ["admin"]))
        self.assertTrue(P.matches(self.e(["*"]), ["*"]))
        self.assertTrue(P.matches(self.e(["admin"]), ["admin"]))
        self.assertFalse(P.matches(self.e(["r2:read"]), ["admin"]))

    def test_scope(self):
        e = self.e(["r2:read"], {"bucket": "media", "account": "main"})
        self.assertTrue(P.matches(e, [], {"bucket": "media"}))
        self.assertTrue(P.matches(e, ["r2:read"], {"bucket": "media", "account": "main"}))
        self.assertFalse(P.matches(e, [], {"bucket": "logs"}))
        self.assertFalse(P.matches(e, [], {"zone": "example.com"}))
        self.assertEqual(P.missing(e, ["r2:write"], {"bucket": "logs"}), ["r2:write", "bucket=logs"])
        self.assertTrue(P.matches(self.e([], {"bucket": "*"}), [], {"bucket": "anything"}))

    def test_unknown_never_matches_a_request(self):
        self.assertFalse(P.known({}))
        self.assertTrue(P.matches({}, [], {}))
        self.assertFalse(P.matches({}, ["r2:read"]))
        self.assertEqual(P.describe({}), "perms ?")
        self.assertEqual(P.describe({"perms": [], "scope": {}}), "(none)")
        self.assertEqual(P.describe({"perms": ["r2:read"], "scope": {"bucket": "media"}}), "r2:read bucket=media")

    def test_why_none(self):
        es = [{"perms": ["r2:read"]}, {}]
        self.assertEqual(P.why_none("cloudflare", es, ["r2:write"], {"bucket": "media"}),
                         "2 cloudflare keys exist but none has r2:write on bucket=media "
                         "(1 with no perms recorded: `keystand-py perms <id> --set ...`)")
        self.assertEqual(P.why_none("cloudflare", [], ["r2:write"]), "")


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self.l = Ledger(self.home / "ledger.json")

    def test_old_entries_load_unchanged_and_read_as_unknown(self):
        old = [{"id": "a" * 12, "site": "example", "status": "active", "v": 2, "pointers": [], "pending": []}]
        self.l.path.write_text(json.dumps(old))
        e = self.l.load()[0]
        self.assertFalse(P.known(e))
        self.assertEqual(P.of(e), ([], {}))
        self.assertFalse(self.l.needs_migration())
        with self.l.edit() as entries:   # saving an old entry needs no new fields
            entries[0]["label"] = "x"
        self.assertNotIn("perms", self.l.load()[0])

    def test_v1_migration_leaves_perms_unknown(self):
        self.l.path.write_text(json.dumps([{"id": "b" * 12, "site": "example", "status": "active"}]))
        self.assertEqual(self.l.migrate(), 1)
        self.assertFalse(P.known(self.l.load()[0]))

    def test_save_refuses_invalid_perms_or_scope(self):
        for bad in ({"perms": ["R2"]}, {"scope": {"bucket": "me@example.com"}}, {"perms": "r2:read"},
                    {"permsSource": "agent"}):
            with self.assertRaises(ValueError, msg=bad):
                self.l.save([{"id": "c" * 12, "site": "example", **bad}])
        self.l.save([{"id": "c" * 12, "site": "example", "perms": ["r2:read"], "scope": {"bucket": "media"},
                      "permsSource": "user", "permsAt": "2026-12-04T00:00:00+00:00"}])


class FlowBase(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        self.proj = Path(self.home) / "proj"
        self.proj.mkdir()
        subprocess.run(["git", "init", "-q", str(self.proj)], check=True)
        self.env = self.proj / ".env"
        self.minted = []

    def tearDown(self):
        C.platform_recovery = self._rec

    def flow(self, home=None):
        home = home or self.home
        return F.Flow(home, Path(home) / "ledger.json", env={})

    def mint(self, key):
        def m(label):
            self.minted.append(key)
            return {"key": key}
        return m

    def get(self, key=KEY_A, fl=None, **kw):
        args = dict(var="EXAMPLE_API_KEY", env_file=self.env, recipe=None, check=None, mint=self.mint(key),
                    label="keyrack-proj", prefix="ex_")
        args.update(kw)
        return (fl or self.flow()).get("example", **args)

    def ledger(self, home=None):
        return json.loads((Path(home or self.home) / "ledger.json").read_text())


class GetWithPermsTest(FlowBase):
    def test_without_perms_behaviour_unchanged(self):
        r = self.get()
        self.assertEqual(r["action"], "minted")
        self.assertIsNone(r["perms"])
        self.assertNotIn("perms", self.ledger()[0])
        self.assertEqual(self.get(KEY_B)["action"], "reused")
        self.assertEqual(self.minted, [KEY_A])

    def test_mint_records_requested_perms_then_reuse_and_mint_by_match(self):
        r = self.get(KEY_A, perms=["r2:read"], scope={"bucket": "media"})
        self.assertEqual((r["action"], r["perms"], r["scope"]), ("minted", ["r2:read"], {"bucket": "media"}))
        e = self.ledger()[0]
        self.assertEqual((e["perms"], e["scope"], e["permsSource"]), (["r2:read"], {"bucket": "media"}, "user"))
        self.assertTrue(e["permsAt"])
        # same request (or a subset of it) reuses
        r = self.get(KEY_B, perms=["r2:read"])
        self.assertEqual((r["action"], r["key_id"]), ("reused", e["id"]))
        r = self.get(KEY_B, scope={"bucket": "media"})
        self.assertEqual(r["action"], "reused")
        # a perm the key lacks: mint another, and say why
        r = self.get(KEY_B, perms=["r2:write"], scope={"bucket": "media"})
        self.assertEqual(r["action"], "minted")
        self.assertIn("1 example key exists but none has r2:write on bucket=media", r["notes"][0])
        self.assertEqual(self.minted, [KEY_A, KEY_B])
        # different scope: another key
        r = self.get(KEY_C, perms=["r2:read"], scope={"bucket": "logs"})
        self.assertEqual(r["action"], "minted")
        self.assertIn("2 example keys exist but none has r2:read on bucket=logs", r["notes"][0])
        # each request now finds its own key
        ids = {x["scope"]["bucket"] + ":" + ",".join(x["perms"]): x["id"] for x in self.ledger()}
        self.assertEqual(self.get(KEY_C, perms=["r2:write"])["key_id"], ids["media:r2:write"])
        self.assertEqual(self.get(KEY_C, scope={"bucket": "logs"})["key_id"], ids["logs:r2:read"])
        self.assertEqual(len(self.minted), 3)

    def test_unknown_perms_never_satisfy_a_request(self):
        self.get(KEY_A)                       # recorded without perms
        r = self.get(KEY_B, perms=["r2:read"])
        self.assertEqual(r["action"], "minted")
        self.assertIn("no perms recorded", r["notes"][0])

    def test_reuse_only_and_no_browser_are_needs_human_with_reason(self):
        self.get(KEY_A, perms=["r2:read"])
        r = self.get(KEY_B, perms=["r2:write"], reuse_only=True)
        self.assertEqual((r["status"], r["action"]), ("needs_human", "mint_needed"))
        self.assertIn("none has r2:write", r["human"]["action"])
        r = self.get(KEY_B, perms=["r2:write"], mint=None)
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("none has r2:write", r["human"]["action"])
        self.assertEqual(self.minted, [KEY_A])

    def test_mint_failure_carries_the_reason_as_a_hint(self):
        self.get(KEY_A, perms=["r2:read"])

        def boom(label):
            raise F.MintFailed(504, {"error": "The extension didn't answer."}, maybe_minted=False)
        with self.assertRaises(F.MintFailed) as c:
            self.get(perms=["r2:write"], mint=boom)
        self.assertIn("none has r2:write", c.exception.body["hints"][0])

    def test_recipe_perms_recorded_and_insufficient_recipe_refuses_to_mint(self):
        recipe = {"site": "example", "perms": ["r2:read", "r2:write"]}
        r = self.get(KEY_A, recipe=recipe)
        e = self.ledger()[0]
        self.assertEqual((e["perms"], e["scope"], e["permsSource"]), (["r2:read", "r2:write"], {}, "recipe"))
        self.assertEqual(r["perms"], ["r2:read", "r2:write"])
        r = self.get(KEY_B, recipe=recipe, perms=["admin"])
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("can't make one with admin", r["human"]["action"])
        self.assertIn("keystand-py import example --var EXAMPLE_API_KEY --perm admin", r["human"]["action"])
        self.assertEqual(self.minted, [KEY_A])
        r = self.get(KEY_B, recipe=recipe, perms=["r2:write"], scope={"bucket": "media"}, new=True)
        self.assertEqual(r["action"], "minted")
        self.assertEqual(self.ledger()[-1]["permsSource"], "user")   # the user named the scope

    def test_invalid_request_is_an_error_not_a_mint(self):
        r = self.get(perms=["R2:READ"])
        self.assertEqual(r["status"], "error")
        self.assertEqual(self.minted, [])

    def test_import_records_perms(self):
        fl = self.flow()
        r = fl.import_key("example", F.Secret(KEY_A), var="EXAMPLE_API_KEY", perms=["admin"], scope={"account": "main"})
        self.assertEqual(r["status"], "ok")
        e = self.ledger()[0]
        self.assertEqual((e["perms"], e["scope"], e["permsSource"]), (["admin"], {"account": "main"}, "import"))
        self.assertEqual(self.get(KEY_B, perms=["admin"], scope={"account": "main"})["action"], "reused")
        r = fl.import_key("example", F.Secret(KEY_B), var="EXAMPLE_API_KEY", perms=["x@example.com"])
        self.assertEqual(r["status"], "error")


class AdoptionTest(FlowBase):
    """A key stored with perms on one machine is adopted with them on another (fresh ledger)."""

    def roundtrip(self, store, opts):
        cfg = {"version": 1, "install_salt": "ab" * 16, "default": ["env", store], "stores": {store: opts}}
        (Path(self.home) / "config.json").write_text(json.dumps(cfg))
        self.get(KEY_A, perms=["r2:*", "zone:dns:edit"], scope={"bucket": "media"})
        self.get(KEY_B)   # unknown perms; also stored there
        home2 = Path(self.home) / "machine2"
        home2.mkdir()
        (home2 / "config.json").write_text(json.dumps({**cfg, "reuse_from": [store]}))
        (Fakes.state / "security.json").unlink(missing_ok=True)   # the Keychain is per machine
        fl2 = self.flow(home2)
        r = self.get(KEY_C, fl=fl2, perms=["r2:read"], scope={"bucket": "media"})
        self.assertEqual((r["action"], r["key_id"]), ("adopted", kg.key_sha(KEY_A)[:12]), r)
        e = self.ledger(home2)[0]
        self.assertEqual((e["perms"], e["scope"], e["permsSource"]), (["r2:*", "zone:dns:edit"], {"bucket": "media"}, "import"))
        self.assertEqual(e["source"], f"adopted:{store}")
        # a request the stored perms can't meet isn't adopted from that item
        r = self.get(KEY_C, fl=fl2, perms=["kv:write"], mint=None)
        self.assertEqual(r["status"], "needs_human")

    def test_op(self):
        self.roundtrip("op", {"vault": "Keystand"})

    def test_bw(self):
        self.roundtrip("bw", {})

    def test_gcp_sm(self):
        self.roundtrip("gcp-sm", {"project": "proj"})

    def test_aws_sm(self):
        self.roundtrip("aws-sm", {"region": "us-east-1"})

    def test_no_metadata_store_adopts_as_unknown(self):
        from kgstores.base import KeyCtx, Query
        from kgstores.pass_ import PassStore
        sha = kg.key_sha(KEY_A)
        (Path(self.home) / "pass").mkdir()
        (Path(self.home) / "pass" / ".gpg-id").write_text("fake\n")
        env = {"PASSWORD_STORE_DIR": str(Path(self.home) / "pass")}
        s = PassStore({}, env=env, home=self.home)
        s.store(KeyCtx(key_id=sha[:12], site="example", var="EXAMPLE_API_KEY", sha256=sha,
                       meta=P.encode(["r2:read"], {})), F.Secret(KEY_A))
        found = s.find(Query("example"))
        self.assertIsNone(s.meta(found[0]))


class CliTest(CliBase):
    def seed(self):
        ents = [
            {"id": "aaaaaaaaaaaa", "site": "cloudflare", "status": "active", "hint": "cf_aaaa…aaaa", "v": 2,
             "pointers": [{"store": "keychain", "loc": "cloudflare:aaaaaaaaaaaa", "scope": {}, "at": ""}], "pending": [],
             "perms": ["r2:read"], "scope": {"bucket": "media"}, "permsSource": "user", "permsAt": "2026-12-04T00:00:00+00:00",
             "createdAt": "2026-12-01"},
            {"id": "bbbbbbbbbbbb", "site": "cloudflare", "status": "active", "hint": "cf_bbbb…bbbb", "v": 2,
             "pointers": [], "pending": [], "perms": ["admin"], "scope": {}, "permsSource": "import",
             "createdAt": "2026-12-02"},
            {"id": "cccccccccccc", "site": "openai", "status": "active", "hint": "sk-cccc…cccc", "v": 2,
             "pointers": [], "pending": [], "createdAt": "2026-12-03"},
        ]
        kg.LEDGER.write_text(json.dumps(ents))

    def ns(self, **kw):
        base = dict(set=None, add=None, rm=None, scope=None, unscope=None, json=False)
        base.update(kw)
        return base

    def test_perms_show_edit_and_ambiguity(self):
        self.seed()
        code, out, err = run(kg.cmd_perms, **self.ns(target="cloudflare"))
        self.assertEqual(code, 2)
        self.assertIn("2 keys match 'cloudflare'", err)
        self.assertIn("aaaaaaaaaaaa", err)
        self.assertIn("bbbbbbbbbbbb", err)
        code, out, _ = run(kg.cmd_perms, **self.ns(target="cloudflare", json=True))
        self.assertEqual(json.loads(out)["status"], "ambiguous")
        code, out, _ = run(kg.cmd_perms, **self.ns(target="openai"))
        self.assertEqual(code, 0)
        self.assertIn("perms: unknown", out)
        code, out, _ = run(kg.cmd_perms, **self.ns(target="aaaa"))
        self.assertIn("perms: r2:read", out)
        self.assertIn("scope: bucket=media", out)
        self.assertIn("not checked with the site", out)
        code, out, _ = run(kg.cmd_perms, **self.ns(target="aaaa", add=["r2:write,workers:deploy"], rm=["r2:read"],
                                                   scope=["account=main"], unscope=["bucket"], json=True))
        d = json.loads(out)
        self.assertEqual((code, d["perms"], d["scope"], d["permsSource"]),
                         (0, ["r2:write", "workers:deploy"], {"account": "main"}, "user"))
        code, out, _ = run(kg.cmd_perms, **self.ns(target="openai", set="zone:dns:edit", json=True))
        self.assertEqual(json.loads(out)["perms"], ["zone:dns:edit"])
        code, out, _ = run(kg.cmd_perms, **self.ns(target="cccc", set="", json=True))
        self.assertEqual(json.loads(out)["perms"], [])
        code, _, err = run(kg.cmd_perms, **self.ns(target="cccc", add=["Bad Perm"]))
        self.assertEqual(code, 1)
        code, _, err = run(kg.cmd_perms, **self.ns(target="cccc", scope=["k=me@example.com"]))
        self.assertEqual(code, 1)
        code, _, err = run(kg.cmd_perms, **self.ns(target="nosuch"))
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(kg.LEDGER.read_text())[2]["perms"], [])

    def test_list_shows_and_filters(self):
        self.seed()
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=False, perm=None, scope=None)
        self.assertIn("[r2:read bucket=media]", out)
        self.assertIn("[admin]", out)
        self.assertIn("[perms ?]", out)
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=True, perm=["r2:read"], scope=["bucket=media"])
        keys = json.loads(out)["keys"]
        self.assertEqual([k["id"] for k in keys], ["aaaaaaaaaaaa"])
        self.assertEqual((keys[0]["perms"], keys[0]["scope"], keys[0]["permsSource"]),
                         (["r2:read"], {"bucket": "media"}, "user"))
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=True, perm=None, scope=None)
        self.assertIsNone(json.loads(out)["keys"][2]["perms"])
        code, out, _ = run(kg.cmd_ledger_list, check=False, json=False, perm=["kv:write"], scope=None)
        self.assertIn("(no keys match)", out)
        code, _, err = run(kg.cmd_ledger_list, check=False, json=False, perm=["BAD"], scope=None)
        self.assertEqual(code, 1)

    def test_where_includes_perms(self):
        self.seed()
        code, out, _ = run(kg.cmd_where, id="aaaa", json=True, scan=False, roots=None, roots_given=False)
        d = json.loads(out)
        self.assertEqual((d["perms"], d["scope"]), (["r2:read"], {"bucket": "media"}))
        code, out, _ = run(kg.cmd_where, id="aaaa", json=False, scan=False, roots=None, roots_given=False)
        self.assertIn("[r2:read bucket=media]", out)

    def test_get_sends_perms_and_json_has_them(self):
        self.gcfg({})
        res = F.result("ok", action="reused", site="supabase", var="SUPABASE_ACCESS_TOKEN",
                       entry={"id": "a" * 12, "hint": "h", "perms": ["r2:read"], "scope": {"bucket": "media"}})
        with FakeHelper({"supabase": {"reuse": res, "mint": (200, res)}}) as h:
            kg.PORT = h.port
            code, out, _ = run(kg.cmd_get, site="supabase", env=str(self.tmp / ".env"), var=None, new=False, to=None,
                               json=True, perm=["r2:read"], scope=["bucket=media"])
        self.assertEqual(code, 0)
        self.assertEqual((h.reqs[0]["perms"], h.reqs[0]["scope"]), (["r2:read"], {"bucket": "media"}))
        d = json.loads(out)
        self.assertEqual((d["schema"], d["perms"], d["scope"]), ("keystand.result/1", ["r2:read"], {"bucket": "media"}))
        code, out, _ = run(kg.cmd_get, site="supabase", env=str(self.tmp / ".env"), var=None, new=False, to=None,
                           json=True, perm=["NOPE"], scope=None)
        self.assertEqual((code, json.loads(out)["status"]), (1, "error"))

    def test_project_file_perms_validated(self):
        C.check_project({"sites": {"cloudflare": {"perms": ["r2:read"], "scope": {"bucket": "media"}}}})
        for bad in ({"perms": "r2:read"}, {"perms": ["R2"]}, {"scope": {"bucket": "x@example.com"}}, {"scope": ["a"]}):
            with self.assertRaises(C.ConfigError, msg=bad):
                C.check_project({"sites": {"cloudflare": bad}})

    def test_up_passes_perms_from_keystand_json(self):
        root = self.tmp / "app"
        root.mkdir()
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / ".keystand.json").write_text(json.dumps({"stores": ["env"], "sites": {
            "openai": {"perms": ["r2:read"], "scope": {"bucket": "media"}}, "groq": {}}}))
        import os
        os.chdir(root)
        script = {"openai": {"mint": (200, ok("minted", "openai", "OPENAI_API_KEY"))},
                  "groq": {"reuse": ok("reused", "groq", "GROQ_API_KEY")}}
        with FakeHelper(script) as h:
            kg.PORT = h.port
            code, out, _ = run(kg.cmd_up, dry_run=False, json=True, new=False)
        self.assertEqual(code, 0, out)
        got = [(r["site"], r.get("perms"), r.get("scope"), bool(r.get("reuse_only"))) for r in h.reqs]
        self.assertEqual(got, [("openai", ["r2:read"], {"bucket": "media"}, True), ("groq", None, None, True),
                               ("openai", ["r2:read"], {"bucket": "media"}, False)])

    def test_up_dry_run_reports_skipped_keys(self):
        self.seed()
        root = self.tmp / "app2"
        root.mkdir()
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / ".keystand.json").write_text(json.dumps({"stores": ["env"], "sites": {"openai": {"perms": ["r2:write"]}}}))
        import os
        os.chdir(root)

        def boom(*a, **k):
            raise AssertionError("dry run contacted the helper")
        kg.call = boom
        code, out, _ = run(kg.cmd_up, dry_run=True, json=True, new=False)
        rep = json.loads(out)["sites"][0]
        self.assertEqual(rep["want"], {"perms": ["r2:write"], "scope": {}})
        self.assertEqual(rep["ledger"], [])
        self.assertIn("none has r2:write", rep["skipped"])
        self.assertEqual(rep["wouldDo"], "mint a new key")


class RecipeLintTest(unittest.TestCase):
    def test_recipe_perms_field(self):
        r = json.loads((Path(__file__).resolve().parent.parent / "recipes" / "openai.json").read_text())
        self.assertEqual(kg.lint_recipe(dict(r, perms=["model:read", "*"]), "openai")[0], [])
        for bad in (["Bad"], [], "r2:read", ["a", "a"], ["me@example.com"]):
            errs = kg.lint_recipe(dict(r, perms=bad), "openai")[0]
            self.assertTrue(any(e.startswith("perms:") for e in errs), (bad, errs))



import test_server  # noqa: E402  (module import, so its tests aren't collected twice)


class HelperPermsTest(test_server.GetThroughHelperTest):
    """The helper's /request passes perms/scope through to the flow (stub extension, no browser)."""

    def test_get_mints_with_perms_recorded(self):
        key = "ex_" + "k8" * 20
        code, out = self.run_get(key, {"perms": ["r2:read"], "scope": {"bucket": "media"}})
        self.assertEqual(code, 200, out)
        self.assertEqual((out["result"]["perms"], out["result"]["scope"]), (["r2:read"], {"bucket": "media"}))
        e = json.loads(kg.LEDGER.read_text())[0]
        self.assertEqual((e["perms"], e["scope"], e["permsSource"]), (["r2:read"], {"bucket": "media"}, "user"))
        self.assertNotIn(key, json.dumps(out))

    # the inherited tests already run in test_server
    test_get_mints_and_never_returns_the_key = None
    test_mint_records_valid_until_from_recipe_expiry = None
    test_unknown_store_in_to_is_an_error_not_a_mint = None


if __name__ == "__main__":
    unittest.main()
