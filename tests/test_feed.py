"""Feed signing / verification tests."""
import json
import unittest

from _kg import VECTORS, kg  # noqa: F401  (kg is used by later tests)

try:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
    HAVE_CRYPTO = True
except ImportError:  # CI installs it; locally it's optional
    HAVE_CRYPTO = False

VEC = json.loads((VECTORS / "ed25519.json").read_text())["vectors"]


class VectorsTest(unittest.TestCase):
    def test_three_rfc_vectors(self):
        self.assertEqual(len(VEC), 3)

    @unittest.skipUnless(HAVE_CRYPTO, "cryptography not installed")
    def test_vectors_match_cryptography(self):
        for v in VEC:
            with self.subTest(v=v["name"]):
                sk = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(v["secretKey"]))
                self.assertEqual(sk.sign(bytes.fromhex(v["message"])).hex(), v["signature"])
                Ed25519PublicKey.from_public_bytes(bytes.fromhex(v["publicKey"])).verify(
                    bytes.fromhex(v["signature"]), bytes.fromhex(v["message"]))


if __name__ == "__main__":
    unittest.main()
