"""Feed bundling, signing and verification tests (ephemeral keys only)."""
import base64
import json
import unittest

from _kg import FIXTURES, ROOT, VECTORS, fresh_home, kg

try:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
    HAVE_CRYPTO = True
except ImportError:  # CI installs it; locally it's optional
    HAVE_CRYPTO = False

VEC = json.loads((VECTORS / "ed25519.json").read_text())["vectors"]
L = 2 ** 252 + 27742317777372353535851937790883648493


def ephemeral(kid="test1"):
    sk = Ed25519PrivateKey.generate()
    pub = sk.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return sk, {kid: base64.b64encode(pub).decode()}


def sign(sk, data, kid="test1"):
    return json.dumps({"format": 1, "sigs": [{"keyId": kid, "alg": "Ed25519", "sig": base64.b64encode(sk.sign(data)).decode()}]})


class PureVerifyTest(unittest.TestCase):
    def test_three_rfc_vectors(self):
        self.assertEqual(len(VEC), 3)
        for v in VEC:
            with self.subTest(v=v["name"]):
                pub, msg, sig = (bytes.fromhex(v[k]) for k in ("publicKey", "message", "signature"))
                self.assertTrue(kg.ed25519_verify_pure(pub, msg, sig))
                self.assertTrue(kg.ed25519_verify(pub, msg, sig))
                bad = bytearray(sig); bad[5] ^= 1
                self.assertFalse(kg.ed25519_verify_pure(pub, msg, bytes(bad)))
                self.assertFalse(kg.ed25519_verify_pure(pub, msg + b"x", sig))

    def test_rejects_s_not_below_L(self):
        v = VEC[0]
        pub, msg, sig = (bytes.fromhex(v[k]) for k in ("publicKey", "message", "signature"))
        s = int.from_bytes(sig[32:], "little")
        malleable = sig[:32] + (s + L).to_bytes(32, "little")  # same point, non-canonical S
        self.assertFalse(kg.ed25519_verify_pure(pub, msg, malleable))

    def test_rejects_non_canonical_point(self):
        v = VEC[0]
        msg, sig = bytes.fromhex(v["message"]), bytes.fromhex(v["signature"])
        p = 2 ** 255 - 19
        non_canonical = (p + 1).to_bytes(32, "little")  # y >= p
        self.assertFalse(kg.ed25519_verify_pure(non_canonical, msg, sig))
        self.assertFalse(kg.ed25519_verify_pure(bytes.fromhex(v["publicKey"]), msg, non_canonical + sig[32:]))

    def test_wrong_lengths(self):
        self.assertFalse(kg.ed25519_verify_pure(b"\0" * 31, b"", b"\0" * 64))
        self.assertFalse(kg.ed25519_verify_pure(b"\0" * 32, b"", b"\0" * 63))

    @unittest.skipUnless(HAVE_CRYPTO, "cryptography not installed")
    def test_vectors_match_cryptography(self):
        for v in VEC:
            with self.subTest(v=v["name"]):
                sk = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(v["secretKey"]))
                self.assertEqual(sk.sign(bytes.fromhex(v["message"])).hex(), v["signature"])
                Ed25519PublicKey.from_public_bytes(bytes.fromhex(v["publicKey"])).verify(
                    bytes.fromhex(v["signature"]), bytes.fromhex(v["message"]))

    @unittest.skipUnless(HAVE_CRYPTO, "cryptography not installed")
    def test_cross_check_random_signatures(self):
        for i in range(20):
            sk, keys = ephemeral()
            pub = base64.b64decode(keys["test1"])
            msg = bytes(range(i * 7 % 256)) * (i + 1)
            self.assertTrue(kg.ed25519_verify_pure(pub, msg, sk.sign(msg)))


class BundleTest(unittest.TestCase):
    def test_deterministic_and_filtered(self):
        a = kg.bundle_recipes(version=202612041530, commit="abc")
        b = kg.bundle_recipes(version=202612041530, commit="abc")
        self.assertEqual(a, b)
        bundle = json.loads(a)
        self.assertEqual(bundle["version"], 202612041530)
        self.assertEqual(bundle["generatedAt"], "2026-12-04T15:30:00Z")
        self.assertEqual(bundle["minEngine"], 2)
        self.assertIn("virlo", bundle["recipes"])
        drafts = [f.stem for f in sorted(kg.RECIPES.glob("*.json"))
                  if json.loads(f.read_text()).get("verified", {}).get("level") == "docs-only"]
        for site in drafts:   # docs-only never ships (whichever recipes are still drafts)
            self.assertNotIn(site, bundle["recipes"])
        for site, e in bundle["recipes"].items():
            self.assertIn(e["verified"], kg.SHIP_LEVELS)
            self.assertEqual(e["hash"], kg.recipe_hash(e["recipe"]))
            self.assertNotIn("docs", e["recipe"])
            self.assertNotIn("notes", e["recipe"]["verified"])
            self.assertNotIn('"note"', json.dumps(e["recipe"]))

    def test_include_drafts(self):
        bundle = json.loads(kg.bundle_recipes(include_drafts=True, version=202612041530, commit="abc"))
        self.assertEqual(len(bundle["recipes"]), len(list((ROOT / "recipes").glob("*.json"))))

    def test_min_engine_table(self):
        self.assertEqual(kg.recipe_min_engine({"steps": []}), 1)
        self.assertEqual(kg.recipe_min_engine({"revoke": {"rowButton": "x", "menuItem": "Delete"}}), 2)
        self.assertEqual(kg.recipe_min_engine({"check": {"url": "u", "method": "POST", "body": "{}"}}), 2)


@unittest.skipUnless(HAVE_CRYPTO, "cryptography not installed")
class SignVerifyTest(unittest.TestCase):
    def setUp(self):
        self.sk, self.keys = ephemeral()
        self.data = kg.bundle_recipes(version=202612041530, commit="abc")
        self.sig = sign(self.sk, self.data)

    def test_round_trip_both_verifiers(self):
        for verify in (None, kg.ed25519_verify_pure):
            b = kg.verify_bundle(self.data, self.sig, self.keys, verify=verify)
            self.assertEqual(b["version"], 202612041530)

    def test_flipped_byte_in_data(self):
        bad = bytearray(self.data); bad[len(bad) // 2] ^= 1
        with self.assertRaises(kg.FeedError):
            kg.verify_bundle(bytes(bad), self.sig, self.keys)

    def test_flipped_byte_in_signature(self):
        s = json.loads(self.sig)
        raw = bytearray(base64.b64decode(s["sigs"][0]["sig"])); raw[0] ^= 1
        s["sigs"][0]["sig"] = base64.b64encode(bytes(raw)).decode()
        with self.assertRaises(kg.FeedError):
            kg.verify_bundle(self.data, json.dumps(s), self.keys)

    def test_wrong_key_id(self):
        with self.assertRaises(kg.FeedError):
            kg.verify_bundle(self.data, sign(self.sk, self.data, kid="other"), self.keys)

    def test_untrusted_key(self):
        other, _ = ephemeral()
        with self.assertRaises(kg.FeedError):
            kg.verify_bundle(self.data, sign(other, self.data), self.keys)

    def test_any_listed_signature_may_verify(self):
        other, okeys = ephemeral("old")
        s = json.loads(sign(other, self.data, "old"))
        s["sigs"] += json.loads(self.sig)["sigs"]
        self.assertTrue(kg.verify_bundle(self.data, json.dumps(s), self.keys))

    def test_placeholder_trust_set_disables_feed(self):
        with self.assertRaises(kg.FeedError):
            kg.verify_bundle(self.data, self.sig, {"UNSET": ""})
        self.assertFalse(kg.feed_enabled())  # the shipped TRUSTED_KEYS is a placeholder

    def test_hash_mismatch_rejected_even_if_signed(self):
        b = json.loads(self.data)
        b["recipes"]["virlo"]["recipe"]["startUrl"] = "https://dev.virlo.ai/other"
        data = json.dumps(b).encode()
        with self.assertRaises(kg.FeedError):
            kg.verify_bundle(data, sign(self.sk, data), self.keys)

    def test_rollback(self):
        self.assertTrue(kg.version_ok(202612041530, None))
        self.assertTrue(kg.version_ok(202612041530, 202612041530))
        self.assertTrue(kg.version_ok(202612041531, 202612041530))
        self.assertFalse(kg.version_ok(202612041529, 202612041530))


def example(path="/keys"):
    r = json.loads((FIXTURES / "good" / "full.json").read_text())
    r["startUrl"] = "https://app.example.com" + path
    return r


@unittest.skipUnless(HAVE_CRYPTO, "cryptography not installed")
class ResolveAndPullTest(unittest.TestCase):
    def setUp(self):
        import os
        import tempfile
        self.home = fresh_home()
        self.tmp = kg.Path(tempfile.mkdtemp())
        self.sk, keys = ephemeral()
        self.saved = (kg.TRUSTED_KEYS, kg.BUNDLED, kg.RECIPES, os.environ.get("KEYSTAND_DEV"))
        kg.TRUSTED_KEYS = keys
        kg.BUNDLED = self.tmp / "ext" / "recipes.json"
        kg.RECIPES = self.tmp / "repo" / "recipes"
        kg.RECIPES.mkdir(parents=True)
        kg._verified_cache.clear()
        kg._last_pull[0] = 0.0
        os.environ["KEYSTAND_DEV"] = "1"

    def tearDown(self):
        import os
        kg.TRUSTED_KEYS, kg.BUNDLED, kg.RECIPES, dev = self.saved
        if dev is None:
            os.environ.pop("KEYSTAND_DEV", None)
        else:
            os.environ["KEYSTAND_DEV"] = dev

    def bundle(self, version, recipe, min_engine=None):
        src = self.tmp / f"src{version}"
        src.mkdir(exist_ok=True)
        (src / "example.json").write_text(json.dumps(recipe))
        data = kg.bundle_recipes(src=src, version=version, commit="abc")
        if min_engine:
            b = json.loads(data)
            b["recipes"]["example"]["minEngine"] = min_engine
            data = json.dumps(b).encode()
        return data, sign(self.sk, data).encode()

    def write(self, path, data, sig):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.with_name(path.name + ".sig").write_bytes(sig)

    def put_user(self, r):
        kg.USER_RECIPES.mkdir(parents=True, exist_ok=True)
        (kg.USER_RECIPES / "example.json").write_text(json.dumps(r))

    def test_order_user_dev_official(self):
        import os
        self.write(kg.BUNDLED, *self.bundle(202601010000, example("/bundled")))
        self.write(kg.feed_dir() / "recipes.json", *self.bundle(202602010000, example("/feed")))
        r, m = kg.resolve_recipe("example")
        self.assertEqual((m["source"], r["startUrl"], m["version"]), ("feed", "https://app.example.com/feed", 202602010000))
        self.assertEqual(m["shadows"], ["bundled"])
        (kg.RECIPES / "example.json").write_text(json.dumps(example("/dev")))
        self.assertEqual(kg.resolve_recipe("example")[1]["source"], "dev")
        os.environ["KEYSTAND_DEV"] = "0"
        self.assertEqual(kg.resolve_recipe("example")[1]["source"], "feed")
        os.environ["KEYSTAND_DEV"] = "1"
        self.put_user(example("/mine"))
        r, m = kg.resolve_recipe("example")
        self.assertEqual((m["source"], m["shadows"]), ("user", ["dev", "feed", "bundled"]))

    def test_newer_bundled_beats_older_feed(self):
        self.write(kg.BUNDLED, *self.bundle(202603010000, example("/bundled")))
        self.write(kg.feed_dir() / "recipes.json", *self.bundle(202602010000, example("/feed")))
        self.assertEqual(kg.resolve_recipe("example")[1]["source"], "bundled")

    def test_too_new_engine_falls_back_to_compatible_copy(self):
        self.write(kg.BUNDLED, *self.bundle(202601010000, example("/bundled")))
        self.write(kg.feed_dir() / "recipes.json", *self.bundle(202602010000, example("/feed"), min_engine=kg.ENGINE + 1))
        r, m = kg.resolve_recipe("example")
        self.assertEqual(m["source"], "bundled")

    def test_tampered_cache_ignored(self):
        data, sig = self.bundle(202602010000, example("/feed"))
        self.write(kg.feed_dir() / "recipes.json", data.replace(b"/feed", b"/evil"), sig)
        self.assertEqual(kg.resolve_recipe("example"), (None, None))

    def test_feed_disabled_with_placeholder_key(self):
        self.write(kg.BUNDLED, *self.bundle(202601010000, example("/bundled")))
        kg.TRUSTED_KEYS = {"UNSET": ""}
        self.assertEqual(kg.resolve_recipe("example"), (None, None))
        self.assertEqual(kg.pull_feed(lambda u: b"")["status"], "disabled")
        (kg.RECIPES / "example.json").write_text(json.dumps(example("/dev")))
        self.assertEqual(kg.resolve_recipe("example")[1]["source"], "dev")

    def test_pull_updates_then_refuses_rollback(self):
        served = {}
        fetch = lambda url: served[url]
        url = kg.feed_url()
        served[url], served[url + ".sig"] = self.bundle(202602010000, example("/v1"))
        st = kg.pull_feed(fetch)
        self.assertEqual((st["status"], st["version"]), ("updated", 202602010000))
        self.assertEqual(kg.feed_state()["lastVersion"], 202602010000)
        self.assertEqual(set(kg.feed_state()), {"lastVersion", "fetchedAt"})
        self.assertEqual(kg.pull_feed(fetch)["status"], "current")
        served[url], served[url + ".sig"] = self.bundle(202601010000, example("/old"))
        self.assertEqual(kg.pull_feed(fetch)["status"], "rollback")
        self.assertEqual(kg.resolve_recipe("example")[0]["startUrl"], "https://app.example.com/v1")

    def test_pull_rejects_bad_signature_and_keeps_last_good(self):
        url = kg.feed_url()
        good = dict(zip((url, url + ".sig"), self.bundle(202602010000, example("/good"))))
        kg.pull_feed(lambda u: good[u])
        data, sig = self.bundle(202603010000, example("/evil"))
        other, _ = ephemeral()
        bad = {url: data, url + ".sig": sign(other, data).encode()}
        self.assertEqual(kg.pull_feed(lambda u: bad[u])["status"], "invalid")
        self.assertEqual(kg.resolve_recipe("example")[0]["startUrl"], "https://app.example.com/good")

    def test_pull_network_failure(self):
        def boom(url):
            raise OSError("offline")
        self.assertEqual(kg.pull_feed(boom)["status"], "fetch-failed")

    def test_list_recipes(self):
        self.write(kg.BUNDLED, *self.bundle(202601010000, example("/bundled")))
        rows = kg.list_recipes()
        self.assertEqual(rows, [{"site": "example", "source": "bundled", "version": 202601010000,
                                 "hash": kg.recipe_hash(kg.strip_free_text(example("/bundled"))), "level": "minted", "shadows": []}])

    def test_failure_hints(self):
        self.write(kg.BUNDLED, *self.bundle(202601010000, example("/bundled")))
        self.put_user(example("/mine"))
        r, m = kg.resolve_recipe("example")
        kg._last_pull[0] = 9e18  # no pull
        hints = kg.failure_hints("example", m, {"kind": "step-failed", "step": 0}, r)
        self.assertTrue(any("keystand-py recipe rm example" in h for h in hints))


if __name__ == "__main__":
    unittest.main()
