"""Register a throwaway account on a LOCAL Vaultwarden (tools/live_stores.sh only).

    KG_BW_EMAIL=... KG_BW_PW=... python3 tests/live/vw_register.py http://127.0.0.1:<port>

The email and password come from the environment (the script that generated them keeps them in a
0700 scratch dir) and are never printed. Only 127.0.0.1 / localhost servers are accepted; the
throwaway test CA in NODE_EXTRA_CA_CERTS (the same one bw gets) is trusted for its TLS.
Does the client-side Bitwarden key derivation (PBKDF2-SHA256 600k, HKDF-expanded stretch key,
AES-256-CBC + HMAC-SHA256 type-2 EncStrings, RSA-2048 key pair) because the bw CLI can't register.
Needs the `cryptography` package (test-only; Keystand itself never imports it for this).
"""
import base64
import hashlib
import hmac
import json
import os
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

from cryptography.hazmat.primitives import hashes, padding, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

ITER = 600000


def b64(b):
    return base64.b64encode(b).decode()


def hkdf_expand(prk, info, length=32):
    out, t, i = b"", b"", 1
    while len(out) < length:
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest()
        out += t
        i += 1
    return out[:length]


def enc_string(data, enc_key, mac_key):
    iv = os.urandom(16)
    p = padding.PKCS7(128).padder()
    padded = p.update(data) + p.finalize()
    e = Cipher(algorithms.AES(enc_key), modes.CBC(iv)).encryptor()
    ct = e.update(padded) + e.finalize()
    mac = hmac.new(mac_key, iv + ct, hashlib.sha256).digest()
    return f"2.{b64(iv)}|{b64(ct)}|{b64(mac)}"


def post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        ctx = ssl.create_default_context(cafile=os.environ.get("NODE_EXTRA_CA_CERTS"))
        with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace")


def main():
    base = sys.argv[1].rstrip("/")
    if urllib.parse.urlsplit(base).hostname not in ("127.0.0.1", "localhost"):
        sys.exit("refusing: only a local Vaultwarden")
    email, pw = os.environ["KG_BW_EMAIL"].lower(), os.environ["KG_BW_PW"].encode()
    master = hashlib.pbkdf2_hmac("sha256", pw, email.encode(), ITER, 32)
    mp_hash = b64(hashlib.pbkdf2_hmac("sha256", master, pw, 1, 32))
    enc_k, mac_k = hkdf_expand(master, b"enc"), hkdf_expand(master, b"mac")
    user_key = os.urandom(64)
    protected = enc_string(user_key, enc_k, mac_k)
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub_der = priv.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    priv_der = priv.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    keys = {"publicKey": b64(pub_der), "encryptedPrivateKey": enc_string(priv_der, user_key[:32], user_key[32:])}
    body = {"email": email, "name": "Keystand live test", "masterPasswordHash": mp_hash, "masterPasswordHint": None,
            "key": protected, "kdf": 0, "kdfIterations": ITER, "keys": keys}
    code, text = post(f"{base}/identity/accounts/register", body)
    if code >= 300:   # newer flow: verification token (returned directly when mail is off), then finish
        c2, tok = post(f"{base}/identity/accounts/register/send-verification-email",
                       {"email": email, "name": "Keystand live test", "receiveMarketingEmails": False})
        if c2 >= 300:
            sys.exit(f"register failed: HTTP {code} / {c2}")
        body2 = {"email": email, "emailVerificationToken": json.loads(tok) if tok.startswith('"') else tok,
                 "masterPasswordHash": mp_hash, "masterPasswordHint": None, "userSymmetricKey": protected,
                 "userAsymmetricKeys": keys, "kdf": 0, "kdfIterations": ITER}
        code, text = post(f"{base}/identity/accounts/register/finish", body2)
        if code >= 300:
            sys.exit(f"register/finish failed: HTTP {code}")
    print("registered")


if __name__ == "__main__":
    main()
