"""Cloudflare API tokens (kgstores/cloudflare.py) against a fake Cloudflare API: alias mapping, unknown
perms, policy building, mint -> ledger, read-back, verify/check, revoke, R2 S3 derivation, the creator
token, and refusing tokens with no expiry unless asked. No network, no browser; fake CLIs, temp homes."""
import datetime
import hashlib
import json
import re
import subprocess
import unittest
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from _kg import Fakes, fresh_home, kg  # noqa: F401  (sets HOME/PATH fakes first)

from kgstores import cloudflare as CF
from kgstores import config as C
from kgstores import flow as F
from kgstores.base import Secret

ACCT = "0123456789abcdef0123456789abcdef"
ACCT2 = "fedcba9876543210fedcba9876543210"
ZONE = "aaaabbbbccccddddeeeeffff00001111"


def gid(n):
    return hashlib.md5(n.encode()).hexdigest()


def G(name, scope):
    return {"id": gid(name), "name": name, "description": "", "scopes": [scope]}


A, Z, B, U = ("com.cloudflare.api.account", "com.cloudflare.api.account.zone", "com.cloudflare.edge.r2.bucket",
              "com.cloudflare.api.user")
GROUPS = [G("Workers R2 Storage Read", A), G("Workers R2 Storage Write", A),
          G("Workers R2 Storage Bucket Item Read", B), G("Workers R2 Storage Bucket Item Write", B),
          G("DNS Read", Z), G("DNS Write", Z), G("Zone Read", Z), G("Workers Scripts Write", A),
          G("Email Routing Rules Write", Z), G("API Tokens Write", U), G("Logs Read", A), G("Logs Read", Z)]


class FakeCloudflare:
    """Just enough of api.cloudflare.com/client/v4 for Keystand. Tokens are random strings."""

    def __init__(self, accounts=((ACCT, "Main"),), drop_on_create=()):
        self.creator = "cfc_" + uuid.uuid4().hex + "Zz9"
        self.tokens = {}          # value -> record
        self.calls = []
        self.accounts = [{"id": i, "name": n} for i, n in accounts]
        self.drop = set(drop_on_create)
        self.fail_with_token_in_message = False

    def _auth(self, headers):
        m = re.fullmatch(r"Bearer (.+)", headers.get("Authorization", ""))
        return m.group(1) if m else None

    def __call__(self, method, url, headers, body, timeout):
        assert url.startswith("https://api.cloudflare.com/client/v4/"), url
        assert timeout and timeout <= 60
        tok = self._auth(headers)
        u = urlparse(url)
        path = u.path[len("/client/v4"):]
        self.calls.append((method, path, "creator" if tok == self.creator else "token" if tok in self.tokens else "?"))
        data = json.loads(body) if body else None

        def ok(result, status=200):
            return status, json.dumps({"success": True, "errors": [], "result": result}).encode()

        def err(status, msg):
            return status, json.dumps({"success": False, "errors": [{"code": 1000, "message": msg}]}).encode()
        if path == "/user/tokens/verify":
            rec = self.tokens.get(tok)
            if tok == self.creator:
                return ok({"id": "c" * 32, "status": "active"})
            if not rec or rec["status"] != "active":
                return err(401, "Invalid API Token")
            return ok({"id": rec["id"], "status": "active", "expires_on": rec.get("expires_on")})
        if tok != self.creator:
            return err(403, "Unauthorized to access requested resource")
        if self.fail_with_token_in_message:
            return err(400, f"bad request for token {tok}")
        if path == "/user/tokens/permission_groups":
            return ok(GROUPS)
        if path == "/accounts":
            return ok(self.accounts)
        if path == "/zones":
            q = parse_qs(u.query)
            return ok([{"id": ZONE, "name": "example.com"}] if q.get("name") == ["example.com"] else [])
        if path == "/user/tokens" and method == "POST":
            tid = uuid.uuid4().hex
            value = "cft" + uuid.uuid4().hex + uuid.uuid4().hex[:9]
            pols = []
            for p in data["policies"]:
                gs = [g for g in p["permission_groups"] if g["name"] not in self.drop]
                pols.append({**p, "id": uuid.uuid4().hex, "permission_groups": gs})
            rec = {"id": tid, "name": data["name"], "status": "active", "policies": pols,
                   "expires_on": data.get("expires_on"), "condition": data.get("condition"), "body": data}
            self.tokens[value] = rec
            return ok({**{k: v for k, v in rec.items() if k != "body"}, "value": value})
        m = re.fullmatch(r"/user/tokens/([0-9a-f]{32})", path)
        if m:
            rec = next((r for r in self.tokens.values() if r["id"] == m.group(1)), None)
            if not rec:
                return err(404, "not found")
            if method == "DELETE":
                rec["status"] = "deleted"
                return ok({"id": rec["id"]})
            return ok({k: v for k, v in rec.items() if k != "body"})
        return err(404, "no route")

    def created(self):
        return [r for r in self.tokens.values()]


class Base(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        self.proj = Path(self.home) / "proj"
        self.proj.mkdir()
        subprocess.run(["git", "init", "-q", str(self.proj)], check=True)
        self.env = self.proj / ".env"
        self.api = FakeCloudflare()
        self.clock = lambda: datetime.datetime(2026, 12, 5, tzinfo=datetime.timezone.utc)

    def tearDown(self):
        C.platform_recovery = self._rec

    def flow(self):
        return F.Flow(self.home, Path(self.home) / "ledger.json", env={})

    def cf(self):
        return CF.Cloudflare(self.flow(), transport=self.api, clock=self.clock)

    def setup_creator(self):
        r = self.cf().import_creator(Secret(self.api.creator))
        self.assertEqual(r["status"], "ok", r)
        return r

    def project(self):
        fl = self.flow()
        return F.Project.at(fl.cfg, start=self.proj)

    def ledger(self):
        return json.loads((Path(self.home) / "ledger.json").read_text())

    def envvars(self):
        out = {}
        for l in self.env.read_text().splitlines():
            if "=" in l and not l.startswith("#"):
                k, _, v = l.partition("=")
                out[k] = v.strip().strip("'\"")
        return out


class VocabularyTest(unittest.TestCase):
    def names(self, raw, bucket=False):
        return [(p, sorted({g["name"] for g in gs})) for p, gs in CF.resolve_perms(raw, GROUPS, bucket=bucket)]

    def test_aliases_write_synonym_and_exact_names(self):
        self.assertEqual(self.names(["r2:read"]), [("r2:read", ["Workers R2 Storage Read"])])
        self.assertEqual(self.names(["r2:write"]), self.names(["r2:edit"]))
        self.assertEqual(self.names(["Workers R2 Storage Write"]), [("r2:edit", ["Workers R2 Storage Write"])])
        self.assertEqual(self.names(["dns:edit", "zone:read"]), [("dns:edit", ["DNS Write"]), ("zone:read", ["Zone Read"])])
        # no alias: canonical cf:<slug>, accepted back in that form too
        self.assertEqual(self.names(["Email Routing Rules Write"]),
                         [("cf:email-routing-rules-write", ["Email Routing Rules Write"])])
        self.assertEqual(self.names(["cf:email-routing-rules-write"]), self.names(["email routing rules write"]))
        # the same name at two levels: both groups
        self.assertEqual(len(CF.resolve_perms(["Logs Read"], GROUPS)[0][1]), 2)

    def test_bucket_scope_maps_r2_to_object_groups(self):
        self.assertEqual(self.names(["r2:edit"], bucket=True),
                         [("r2-objects:edit", ["Workers R2 Storage Bucket Item Write"])])

    def test_unknown_suggests_and_user_level_refused(self):
        with self.assertRaises(CF.CFError) as x:
            CF.resolve_perms(["Workers R2 Storage Wrte"], GROUPS)
        self.assertIn("did you mean", str(x.exception))
        self.assertIn("Workers R2 Storage Write", str(x.exception))
        with self.assertRaises(CF.CFError) as x:
            CF.resolve_perms(["r2:delete"], GROUPS)
        self.assertIn("unknown Cloudflare permission", str(x.exception))
        with self.assertRaises(CF.CFError) as x:
            CF.resolve_perms(["API Tokens Write"], GROUPS)
        self.assertIn("user-level", str(x.exception))
        with self.assertRaises(CF.CFError) as x:     # alias whose group this account lacks
            CF.resolve_perms(["d1:edit"], GROUPS)
        self.assertIn("D1 Write", str(x.exception))

    def test_policies(self):
        res = CF.resolve_perms(["r2:read", "dns:edit"], GROUPS)
        pols = CF.build_policies(res, ACCT)
        self.assertEqual(pols[0]["resources"], {f"com.cloudflare.api.account.{ACCT}": "*"})
        self.assertEqual(pols[0]["permission_groups"], [{"id": gid("Workers R2 Storage Read"), "name": "Workers R2 Storage Read"}])
        self.assertEqual(pols[1]["resources"], {f"com.cloudflare.api.account.{ACCT}": {"com.cloudflare.api.account.zone.*": "*"}})
        pols = CF.build_policies(res, ACCT, zone_id=ZONE)
        self.assertEqual(pols[1]["resources"], {f"com.cloudflare.api.account.zone.{ZONE}": "*"})
        b = CF.resolve_perms(["r2:edit"], GROUPS, bucket=True)
        self.assertEqual(CF.build_policies(b, ACCT, bucket="media")[0]["resources"],
                         {f"com.cloudflare.edge.r2.bucket.{ACCT}_default_media": "*"})
        self.assertEqual(CF.build_policies(b, ACCT, bucket="media", jurisdiction="eu")[0]["resources"],
                         {f"com.cloudflare.edge.r2.bucket.{ACCT}_eu_media": "*"})
        self.assertEqual(CF.build_policies(b, ACCT)[0]["resources"],
                         {f"com.cloudflare.api.account.{ACCT}": {"com.cloudflare.edge.r2.bucket.*": "*"}})
        with self.assertRaises(CF.CFError):
            CF.build_policies(CF.resolve_perms(["r2:read"], GROUPS), ACCT, bucket="media")
        with self.assertRaises(CF.CFError):
            CF.build_policies(CF.resolve_perms(["r2:read"], GROUPS), ACCT, zone_id=ZONE)

    def test_scope_and_ttl_parsing(self):
        sc = CF.parse_scope(["bucket=media,ttl=30d", "ip=192.0.2.1", "ip=198.51.100.0/24"])
        self.assertEqual((sc["bucket"], sc["ttl"], sc["ip"]), ("media", "30d", ["192.0.2.1/32", "198.51.100.0/24"]))
        for bad in (["colour=red"], ["bucket"], ["ip=nope"]):
            with self.assertRaises(CF.CFError, msg=bad):
                CF.parse_scope(bad)
        self.assertEqual(CF.parse_ttl(None), datetime.timedelta(days=90))
        self.assertEqual(CF.parse_ttl("12h"), datetime.timedelta(hours=12))
        self.assertIsNone(CF.parse_ttl("none"))
        for bad in ("0d", "forever", "90", "-1d"):
            with self.assertRaises(CF.CFError, msg=bad):
                CF.parse_ttl(bad)

    def test_s3_secret_known_vector(self):
        # sha256("hello") — R2's Secret Access Key is the SHA-256 hex of the token value
        self.assertEqual(CF.s3_secret(Secret("hello")).reveal_str(),
                         "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824")

    def test_routing(self):
        self.assertTrue(CF.routes_to_api("cloudflare"))
        self.assertTrue(CF.routes_to_api("cloudflare", label="media"))
        self.assertFalse(CF.routes_to_api("cloudflare", label=CF.CREATOR_LABEL))   # the browser recipe mints that
        self.assertFalse(CF.routes_to_api("openai"))
        self.assertTrue(CF.routes_to_api("cf-alt", recipe={"apiMint": "cloudflare"}))


class ClientTest(unittest.TestCase):
    def test_https_only_and_redacted_errors(self):
        with self.assertRaises(CF.CFError):
            CF.urllib_transport("GET", "http://api.cloudflare.com/client/v4/x", {}, None, 5)
        with self.assertRaises(CF.CFError):
            CF.urllib_transport("GET", "https://evil.example/client/v4/x", {}, None, 5)
        api = FakeCloudflare()
        api.fail_with_token_in_message = True
        c = CF.Client(Secret(api.creator), api)
        with self.assertRaises(CF.CFError) as x:
            c.call("GET", "/user/tokens/permission_groups")
        self.assertNotIn(api.creator, str(x.exception))
        self.assertIn("<redacted>", str(x.exception))
        with self.assertRaises(TypeError):
            CF.Client(api.creator)              # a plain string is refused
        with self.assertRaises(CF.CFError):
            c.call("GET", "https://elsewhere/x")


class CreatorTest(Base):
    def test_no_creator_is_needs_human(self):
        r = self.cf().get(["r2:read"], [], env_file=self.env)
        self.assertEqual((r["status"], r["human"]["then"]), ("needs_human", "keystand-py cloudflare setup"))
        self.assertEqual(self.api.created(), [])

    def test_import_creator_verifies_and_records(self):
        self.setup_creator()
        e = self.ledger()[0]
        self.assertEqual((e["site"], e["label"], e["perms"], e["status"]),
                         ("cloudflare", CF.CREATOR_LABEL, ["api_tokens:edit"], "active"))
        self.assertNotIn(self.api.creator, json.dumps(self.ledger()))
        self.assertIn(self.api.creator, json.dumps(Fakes.store("security")) + "".join(
            bytes.fromhex(x).decode(errors="ignore") for x in re.findall(r"[0-9a-f]{40,}", json.dumps(Fakes.store("security")))))
        cache = json.loads((Path(self.home) / "cloudflare.json").read_text())
        self.assertEqual(len(cache["groups"]), len(GROUPS))
        self.assertEqual(cache["accounts"], [{"id": ACCT, "name": "Main"}])
        self.assertNotIn(self.api.creator, json.dumps(cache))

    def test_bad_creator_refused(self):
        with self.assertRaises(CF.CFError):
            self.cf().import_creator(Secret("cfx_" + uuid.uuid4().hex))
        self.assertFalse((Path(self.home) / "ledger.json").exists() and self.ledger())

    def test_ordinary_get_never_hands_out_the_creator(self):
        self.setup_creator()
        cid = self.ledger()[0]["id"]
        r = self.cf().get(["r2:read"], [], env_file=self.env)
        self.assertEqual(r["action"], "minted")
        self.assertNotEqual(r["key_id"], cid)
        self.assertNotEqual(self.envvars()["CLOUDFLARE_API_TOKEN"], self.api.creator)
        for ask in (["API Tokens Write"], []):
            r = self.cf().get(ask, [], env_file=self.env)
            self.assertEqual(r["status"], "error", ask)
        r = self.cf().get(["r2:read"], [], env_file=self.env, label=CF.CREATOR_LABEL)
        self.assertEqual(r["status"], "error")


class MintTest(Base):
    def test_mint_records_what_cloudflare_granted_then_reuses(self):
        self.setup_creator()
        r = self.cf().get(["r2:write"], ["bucket=media"], env_file=self.env, label="media-up")
        self.assertEqual(r["status"], "ok", r)
        self.assertEqual(r["action"], "minted")
        tok = self.api.created()[0]
        self.assertEqual(tok["name"], "media-up")
        self.assertEqual(tok["body"]["expires_on"], "2027-03-05T00:00:00Z")      # 90 days by default
        self.assertEqual(tok["body"]["policies"][0]["resources"],
                         {f"com.cloudflare.edge.r2.bucket.{ACCT}_default_media": "*"})
        e = next(x for x in self.ledger() if x["id"] == r["key_id"])
        self.assertEqual((e["perms"], e["scope"], e["permsSource"], e["label"]),
                         (["r2-objects:edit"], {"account": ACCT[:8], "bucket": "media"}, "cloudflare-api", "media-up"))
        self.assertEqual((e["cloudflare"]["tokenId"], e["validUntil"]), (tok["id"], "2027-03-05"))
        self.assertEqual(e["cloudflare"]["policies"][0]["groups"], ["Workers R2 Storage Bucket Item Write"])
        self.assertIn(("GET", f"/user/tokens/{tok['id']}", "creator"), self.api.calls)    # read back
        self.assertEqual(self.envvars()["CLOUDFLARE_API_TOKEN"], next(iter(self.api.tokens)))
        self.assertNotIn(next(iter(self.api.tokens)), json.dumps(self.ledger()))
        # the same request reuses (after a verify with the token itself), no second POST
        n = len(self.api.created())
        r2 = self.cf().get(["r2:edit"], ["bucket=media"], env_file=self.env)
        self.assertEqual((r2["action"], r2["key_id"]), ("reused", r["key_id"]))
        self.assertEqual(len(self.api.created()), n)
        self.assertIn(("GET", "/user/tokens/verify", "token"), self.api.calls)
        # another bucket: another token
        r3 = self.cf().get(["r2:edit"], ["bucket=logs"], env_file=self.env)
        self.assertEqual(r3["action"], "minted")

    def test_zone_account_ip_and_ttl(self):
        self.setup_creator()
        r = self.cf().get(["dns:edit"], ["zone=example.com", "account=Main", "ip=192.0.2.1", "ttl=7d"], env_file=self.env)
        self.assertEqual(r["status"], "ok", r)
        body = self.api.created()[0]["body"]
        self.assertEqual(body["policies"][0]["resources"], {f"com.cloudflare.api.account.zone.{ZONE}": "*"})
        self.assertEqual(body["condition"], {"request.ip": {"in": ["192.0.2.1/32"]}})
        self.assertEqual(body["expires_on"], "2026-12-12T00:00:00Z")
        self.assertEqual(r["scope"], {"account": ACCT[:8], "zone": "example.com"})

    def test_no_expiry_only_when_explicit(self):
        self.setup_creator()
        self.cf().get(["r2:read"], [], env_file=self.env)
        self.assertIn("expires_on", self.api.created()[0]["body"])
        self.cf().get(["dns:read"], ["ttl=none"], env_file=self.env)
        self.assertNotIn("expires_on", self.api.created()[1]["body"])
        r = self.cf().get(["zone:read"], ["ttl=0d"], env_file=self.env)
        self.assertEqual(r["status"], "error")
        self.assertEqual(len(self.api.created()), 2)

    def test_readback_records_less_when_cloudflare_grants_less(self):
        self.api.drop = {"DNS Write"}
        self.setup_creator()
        r = self.cf().get(["r2:read", "dns:edit"], [], env_file=self.env)
        self.assertEqual(r["perms"], ["r2:read"])
        self.assertTrue(any("granted less" in n and "dns:edit" in n for n in r["notes"]), r["notes"])

    def test_several_accounts_refuse_to_guess(self):
        self.api.accounts.append({"id": ACCT2, "name": "Work"})
        self.setup_creator()
        r = self.cf().get(["r2:read"], [], env_file=self.env)
        self.assertEqual(r["status"], "error")
        self.assertIn("several Cloudflare accounts", r["error"])
        r = self.cf().get(["r2:read"], ["account=work"], env_file=self.env)
        self.assertEqual((r["status"], r["scope"]["account"]), ("ok", ACCT2[:8]))

    def test_unknown_perm_mints_nothing(self):
        self.setup_creator()
        r = self.cf().get(["r2:reed"], [], env_file=self.env)
        self.assertEqual(r["status"], "error")
        self.assertIn("did you mean", r["error"])
        self.assertEqual(self.api.created(), [])

    def test_create_failure_leaves_no_pending_row(self):
        self.setup_creator()
        self.api.fail_with_token_in_message = True
        cf = self.cf()
        self.api.fail_with_token_in_message = False
        cf.groups()   # cache warm
        self.api.fail_with_token_in_message = True
        with self.assertRaises(F.MintFailed) as x:
            cf.get(["r2:read"], ["account=" + ACCT], env_file=self.env)
        self.assertNotIn(self.api.creator, str(x.exception.body))
        self.assertEqual([e for e in self.ledger() if e["status"] == "pending"], [])


class LifecycleTest(Base):
    def test_check_refresh_revoke(self):
        self.setup_creator()
        r = self.cf().get(["r2:read"], [], env_file=self.env)
        e = next(x for x in self.ledger() if x["id"] == r["key_id"])
        self.assertEqual(self.cf().check_entry(e), (True, None))
        e2 = self.cf().refresh(e)
        self.assertEqual(e2["perms"], ["r2:read"])
        res = self.cf().revoke(e, self.project())
        self.assertEqual((res["status"], res["action"]), ("ok", "revoked"), res)
        tok = self.api.created()[0]
        self.assertEqual(tok["status"], "deleted")
        self.assertIn(("DELETE", f"/user/tokens/{tok['id']}", "creator"), self.api.calls)
        e = next(x for x in self.ledger() if x["id"] == r["key_id"])
        self.assertEqual((e["status"], e["pointers"]), ("revoked", []))
        self.assertEqual(self.cf().check_entry(e)[0], False)
        # the creator itself isn't revoked this way
        c = next(x for x in self.ledger() if x.get("label") == CF.CREATOR_LABEL)
        self.assertEqual(self.cf().revoke(c)["status"], "error")


class TwoLogins:
    """Two Cloudflare users (one Cloudflare login each), each with its own creator and accounts: a request goes to
    the user whose token it carries."""

    def __init__(self):
        self.main, self.work = FakeCloudflare(), FakeCloudflare(accounts=((ACCT2, "Work"),))

    def __call__(self, method, url, headers, body, timeout):
        tok = re.fullmatch(r"Bearer (.+)", headers.get("Authorization", ""))
        tok = tok.group(1) if tok else None
        api = self.work if tok == self.work.creator or tok in self.work.tokens else self.main
        return api(method, url, headers, body, timeout)


class MultiCreatorTest(Base):
    """One token creator per Cloudflare login, chosen by --account (or --scope account=, the Chrome profile); never
    "the newest creator wins"."""

    def setUp(self):
        super().setUp()
        self.two = TwoLogins()

    def cf(self, **kw):
        return CF.Cloudflare(self.flow(), transport=self.two, clock=self.clock, **kw)

    def get(self, perms, scope, **kw):
        return self.cf(**kw).get(perms, scope, env_file=self.env, start=self.proj)

    def test_two_creators_side_by_side_and_chosen_by_account(self):
        self.assertEqual(self.cf().import_creator(Secret(self.two.main.creator))["status"], "ok")
        self.assertEqual(self.cf().import_creator(Secret(self.two.work.creator))["status"], "ok")
        live = [e for e in self.ledger() if e.get("status") == "active" and e["label"] == CF.CREATOR_LABEL]
        self.assertEqual(len(live), 2)                       # the second login didn't replace the first
        self.assertEqual(sorted(e["account"] for e in live), sorted([ACCT, ACCT2]))
        # nothing chooses: ask, mint nothing
        r = self.get(["r2:read"], [])
        self.assertEqual(r["status"], "needs_human", r)
        self.assertIn("several Cloudflare token creators", r["human"]["action"])
        self.assertEqual(self.two.main.created() + self.two.work.created(), [])
        # --account picks the creator by its Cloudflare account (name or id)
        r = self.get(["r2:read"], [], account="work")
        self.assertEqual((r["status"], r["action"]), ("ok", "minted"), r)
        self.assertEqual(len(self.two.work.created()), 1)
        self.assertEqual(self.two.main.created(), [])
        work_creator = next(e for e in live if e["account"] == ACCT2)
        minted = next(e for e in self.ledger() if e["id"] == r["key_id"])
        self.assertEqual(minted["cloudflare"]["creatorId"], work_creator["id"])
        # --scope account= names it too (a soft choice)
        r2 = self.get(["dns:read"], ["account=Main", "zone=example.com"])
        self.assertEqual(r2["status"], "ok", r2)
        self.assertEqual(len(self.two.main.created()), 1)
        # an unknown login: needs setup for it, nothing minted
        r3 = self.get(["r2:read"], [], account="nobody@example.com")
        self.assertEqual(r3["status"], "needs_human")
        self.assertIn("cloudflare setup --account nobody@example.com", r3["human"]["then"])
        # check and revoke use the creator that made the token, with no --account
        self.assertEqual(self.cf().check_entry(minted)[0], True)
        res = self.cf().revoke(minted, self.project())
        self.assertEqual(res["status"], "ok", res)
        self.assertEqual(self.two.work.created()[0]["status"], "deleted")

    def test_a_new_creator_replaces_only_its_own_login(self):
        self.cf().import_creator(Secret(self.two.main.creator))
        self.cf().import_creator(Secret(self.two.work.creator))
        old_main = next(e for e in self.ledger() if e.get("account") == ACCT)
        self.two.main.creator = "cfc_" + uuid.uuid4().hex + "Yy8"   # the Main user makes a new creator
        self.assertEqual(self.cf().import_creator(Secret(self.two.main.creator))["status"], "ok")
        by_id = {e["id"]: e for e in self.ledger()}
        self.assertEqual(by_id[old_main["id"]]["status"], "replaced")
        live = [e for e in self.ledger() if e.get("status") == "active"]
        self.assertEqual(sorted(e["account"] for e in live), sorted([ACCT, ACCT2]))

    def test_setup_picks_by_account_and_asks_when_several(self):
        self.cf().import_creator(Secret(self.two.main.creator))
        self.cf().import_creator(Secret(self.two.work.creator))

        def no(*_a):
            self.fail("should not be called")
        r = CF.cli_setup(self.cf(), browser=no, read_token=no, say=lambda m: None)
        self.assertEqual(r["status"], "needs_human")
        r = CF.cli_setup(self.cf(), browser=no, read_token=no, account=ACCT2, say=lambda m: None)
        work = next(e for e in self.ledger() if e.get("account") == ACCT2)
        self.assertEqual((r["status"], r["action"], r["key_id"]), ("ok", "ready", work["id"]))

    def test_one_creator_from_before_is_still_used(self):
        # a creator recorded before accounts were (no cloudflare.accounts, no account): still the only one
        self.cf().import_creator(Secret(self.two.main.creator))
        eid = self.ledger()[0]["id"]
        self.flow().ledger.update(eid, lambda x: (x["cloudflare"].pop("accounts", None), x.pop("account", None)))
        r = self.get(["r2:read"], [])
        self.assertEqual(r["status"], "ok", r)


class S3Test(Base):
    def test_s3_delivers_two_linked_values(self):
        self.setup_creator()
        r = self.cf().get(["r2:edit"], ["bucket=media"], env_file=self.env, fmt="s3")
        self.assertEqual(r["status"], "ok", r)
        tok_value, rec = next(iter(self.api.tokens.items()))
        v = self.envvars()
        self.assertEqual(v["R2_ACCESS_KEY_ID"], rec["id"])
        self.assertEqual(v["R2_SECRET_ACCESS_KEY"], hashlib.sha256(tok_value.encode()).hexdigest())
        self.assertNotIn("CLOUDFLARE_API_TOKEN", v)
        self.assertNotIn("CLOUDFLARE_R2_TOKEN", v)           # the raw token stays in the recovery store
        derived = [e for e in self.ledger() if e.get("derivedFrom") == r["key_id"]]
        self.assertEqual(sorted(e["derived"] for e in derived), ["s3-access-key-id", "s3-secret-access-key"])
        self.assertTrue(all("perms" not in e for e in derived))
        # a plain token request reuses the token, never a derived value
        r2 = self.cf().get(["r2:edit"], ["bucket=media"], env_file=self.env)
        self.assertEqual((r2["action"], r2["key_id"]), ("reused", r["key_id"]))
        self.assertEqual(self.envvars()["CLOUDFLARE_API_TOKEN"], tok_value)
        # custom names, and again reuse
        r3 = self.cf().get(["r2:edit"], ["bucket=media", "s3=true"], env_file=self.env, var="AWS_KEY_ID,AWS_SECRET")
        self.assertEqual(r3["status"], "ok", r3)
        self.assertEqual(self.envvars()["AWS_SECRET"], v["R2_SECRET_ACCESS_KEY"])
        self.assertEqual(len(self.api.created()), 1)
        # revoking the token removes the derived copies too
        e = next(x for x in self.ledger() if x["id"] == r["key_id"])
        self.assertEqual(self.cf().revoke(e, self.project())["status"], "ok")
        self.assertTrue(all(x["status"] == "revoked" for x in self.ledger() if x.get("derivedFrom") == r["key_id"]))
        self.assertNotIn("R2_SECRET_ACCESS_KEY", self.envvars())


class KnownTest(Base):
    def test_known_lists_aliases_and_live_groups(self):
        k = self.cf().known()
        self.assertEqual(k["source"], "none")
        self.assertIsNone(k["aliases"][0]["available"])
        self.setup_creator()
        k = self.cf().known()
        self.assertEqual(k["source"], "cloudflare")
        al = {a["perm"]: a for a in k["aliases"]}
        self.assertTrue(al["r2:read"]["available"])
        self.assertFalse(al["d1:edit"]["available"])
        names = {g["name"]: g for g in k["groups"]}
        self.assertEqual(names["Email Routing Rules Write"]["perm"], "cf:email-routing-rules-write")
        self.assertNotIn("API Tokens Write", names)          # user-level: not offered


class CliTest(Base):
    """The `keystand-py` glue: get routing, setup (paste and browser), perms --known/--verify, check, revoke, lint."""

    def setUp(self):
        super().setUp()
        from test_init_up import run
        self.run = run
        self._t, self._port, self._call = CF.urllib_transport, kg.PORT, kg.call
        CF.urllib_transport = self.api          # every Client in the CLI path talks to the fake
        kg.PORT = 1                             # never the real helper

    def tearDown(self):
        CF.urllib_transport, kg.PORT, kg.call = self._t, self._port, self._call
        super().tearDown()

    def get(self, **kw):
        a = dict(site="cloudflare", env=str(self.env), var=None, new=False, to=None, json=True, perm=None,
                 scope=None, label=None, id=None, format=None)
        a.update(kw)
        code, out, err = self.run(kg.cmd_get, **a)
        return code, json.loads(out), err

    def test_setup_paste_then_get_with_exact_names(self):
        code, out, err = self.run(kg.cmd_cloudflare, stdin=self.api.creator + "\n", paste=True, account=None, json=True)
        self.assertEqual(code, 0, err)
        self.assertIn("Create Additional Tokens", err)
        self.assertNotIn(self.api.creator, out + err)
        code, r, err = self.get(perm=["Workers R2 Storage Read,dns:edit"], scope=["ttl=30d,zone=example.com"],
                                label="ci-r2")
        self.assertEqual((code, r["status"], r["action"]), (0, "ok", "minted"), err)
        self.assertEqual(r["perms"], ["dns:edit", "r2:read"])
        self.assertEqual(r["label"], "ci-r2")
        self.assertNotIn(next(iter(self.api.tokens)), json.dumps(r) + err)
        # an agent's list, then a refusal with suggestions
        code, out, _ = self.run(kg.cmd_perms, target=None, known="cloudflare", verify=False, json=True,
                                set=None, add=None, rm=None, scope=None, unscope=None)
        self.assertIn("r2:edit", [a["perm"] for a in json.loads(out)["aliases"]])
        code, r, _ = self.get(perm=["r2:writ"])
        self.assertEqual((code, r["status"]), (1, "error"))
        # perms --verify and check use Cloudflare
        kid = next(e["id"] for e in self.ledger() if e.get("label") == "ci-r2")
        code, out, err = self.run(kg.cmd_perms, target=kid, known=None, verify=True, json=True, set=None, add=None,
                                  rm=None, scope=None, unscope=None)
        self.assertEqual((code, json.loads(out)["permsSource"]), (0, "cloudflare-api"), err)
        rows = kg.check_entries(kg.load_ledger(), only=kid)
        self.assertEqual(rows[0]["validity"], "valid")
        # revoke goes to Cloudflare's API, not the browser
        import os
        import sys
        old, cwd = sys.argv, os.getcwd()
        sys.argv = ["keyrack", "revoke", kid, "--yes"]
        os.chdir(self.proj)                     # inside the project, so its .env copy is removed too
        try:
            with self.assertRaises(SystemExit) as x:
                self.run(lambda _a: kg.main())
        finally:
            sys.argv = old
            os.chdir(cwd)
        self.assertEqual(x.exception.code, 0)
        self.assertEqual(next(e for e in self.ledger() if e["id"] == kid)["status"], "revoked")
        self.assertEqual(self.api.created()[0]["status"], "deleted")

    def test_setup_browser_path_labels_the_creator(self):
        fl = self.flow()

        def browser():   # stands in for `keystand-py get cloudflare --label keyrack-token-creator` (browser recipe)
            return fl.import_key("cloudflare", Secret(self.api.creator), var="CLOUDFLARE_TOKEN_CREATOR")
        r = CF.cli_setup(CF.Cloudflare(fl, transport=self.api), browser=browser, read_token=lambda: self.fail("pasted"),
                         say=lambda m: None)
        self.assertEqual(r["status"], "ok", r)
        e = self.ledger()[0]
        self.assertEqual((e["label"], e["perms"]), (CF.CREATOR_LABEL, ["api_tokens:edit"]))
        # again: already set up, nothing new
        r = CF.cli_setup(CF.Cloudflare(fl, transport=self.api), browser=lambda: self.fail("browser"),
                         read_token=lambda: self.fail("pasted"), say=lambda m: None)
        self.assertEqual(r["action"], "ready")

    def test_setup_falls_back_to_paste_when_the_browser_fails(self):
        fl = self.flow()
        r = CF.cli_setup(CF.Cloudflare(fl, transport=self.api), browser=lambda: F.result("error", error="no recipe"),
                         read_token=lambda: Secret(self.api.creator), say=lambda m: None)
        self.assertEqual(r["status"], "ok", r)
        self.assertEqual(self.ledger()[0]["label"], CF.CREATOR_LABEL)

    def test_creator_label_goes_to_the_browser_path(self):
        seen = []

        def fake_call(method, path, body=None, **kw):
            seen.append(body)
            return 404, {"error": "no recipe for cloudflare"}
        kg.call = fake_call
        code, r, _ = self.get(label=CF.CREATOR_LABEL, perm=None)
        self.assertEqual(seen[0]["label"], CF.CREATOR_LABEL)
        self.assertEqual(r["status"], "error")

    def test_lint_api_mint(self):
        rec = json.loads((kg.RECIPES / "groq.json").read_text())
        self.assertEqual(kg.lint_recipe({**rec, "apiMint": "cloudflare"}, "groq")[0], [])
        self.assertIn('apiMint: must be "cloudflare"', kg.lint_recipe({**rec, "apiMint": "aws"}, "groq")[0])


if __name__ == "__main__":
    unittest.main()
