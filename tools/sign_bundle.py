#!/usr/bin/env python3
"""Sign (and check) the Keystand recipe feed. Needs `pip install cryptography` for keygen/sign.

  tools/sign_bundle.py keygen --key-id k2026a [--out k2026a.seed]
      Make a signing key OFFLINE. Writes "keyId:<base64 seed>" to --out (chmod 600) and prints
      the public key to paste into TRUSTED_KEYS (keystand-py and extension/bundled.js). Store the seed
      file's content in a password manager and in the KEYSTAND_FEED_SIGNING_KEY secret
      (GitHub Environment `publish`), then delete the file.

  KEYSTAND_FEED_SIGNING_KEY="k2026a:<seed>[,k2027a:<seed>]" tools/sign_bundle.py sign dist/recipes.json
      Writes dist/recipes.json.sig, one signature per key (rotation: sign with old and new).

  tools/sign_bundle.py verify dist/recipes.json [--pub k2026a:<base64 pub>]... [--pure]
      Verify with keystand-py's verify_bundle against --pub keys (default: keystand-py's TRUSTED_KEYS).

  tools/sign_bundle.py pubkey      # public key(s) for the seed(s) in KEYSTAND_FEED_SIGNING_KEY (else KEYRACK_/KEYGAL_)
"""
import argparse
import base64
import importlib.machinery
import importlib.util
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def keystand():
    loader = importlib.machinery.SourceFileLoader("keystand_script", str(ROOT / "keystand-py"))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def seeds():
    raw = (os.environ.get("KEYSTAND_FEED_SIGNING_KEY") or os.environ.get("KEYRACK_FEED_SIGNING_KEY")   # KEYRACK_/KEYGAL_:
           or os.environ.get("KEYGAL_FEED_SIGNING_KEY") or "").strip()                                 # pre-rename names
    out = []
    for part in filter(None, (p.strip() for p in raw.replace("\n", ",").split(","))):
        kid, _, b64 = part.partition(":")
        seed = base64.b64decode(b64)
        if not kid or len(seed) != 32:
            sys.exit("sign_bundle: KEYSTAND_FEED_SIGNING_KEY must be keyId:<base64 32-byte seed>[,…]")
        out.append((kid, seed))
    return out


def private(seed):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    return Ed25519PrivateKey.from_private_bytes(seed)


def pub_b64(sk):
    from cryptography.hazmat.primitives import serialization as S
    return base64.b64encode(sk.public_key().public_bytes(S.Encoding.Raw, S.PublicFormat.Raw)).decode()


def main():
    ap = argparse.ArgumentParser(prog="sign_bundle.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    k = sub.add_parser("keygen")
    k.add_argument("--key-id", required=True)
    k.add_argument("--out")
    s = sub.add_parser("sign")
    s.add_argument("bundle")
    s.add_argument("--out")
    v = sub.add_parser("verify")
    v.add_argument("bundle")
    v.add_argument("--sig")
    v.add_argument("--pub", action="append", default=[], help="keyId:<base64 public key>")
    v.add_argument("--pure", action="store_true", help="use the pure-Python verifier")
    sub.add_parser("pubkey")
    a = ap.parse_args()

    if a.cmd == "keygen":
        import secrets
        out = Path(a.out or f"{a.key_id}.seed")
        if out.exists():
            sys.exit(f"sign_bundle: {out} exists; refusing to overwrite")
        seed = secrets.token_bytes(32)
        fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(f"{a.key_id}:{base64.b64encode(seed).decode()}\n")
        print(f"private seed written to {out} (chmod 600). Move it to your password manager and the")
        print("KEYSTAND_FEED_SIGNING_KEY secret, then delete the file. Public key for TRUSTED_KEYS:")
        print(json.dumps({a.key_id: pub_b64(private(seed))}))
    elif a.cmd == "pubkey":
        print(json.dumps({kid: pub_b64(private(seed)) for kid, seed in seeds()}))
    elif a.cmd == "sign":
        keys = seeds()
        if not keys:
            sys.exit("sign_bundle: KEYSTAND_FEED_SIGNING_KEY is not set")
        data = Path(a.bundle).read_bytes()
        sig = {"format": 1, "sigs": [{"keyId": kid, "alg": "Ed25519", "sig": base64.b64encode(private(seed).sign(data)).decode()}
                                     for kid, seed in keys]}
        out = Path(a.out or a.bundle + ".sig")
        out.write_text(json.dumps(sig, indent=1) + "\n")
        print(f"signed {a.bundle} with {', '.join(k for k, _ in keys)} -> {out}")
    elif a.cmd == "verify":
        kg = keystand()
        trusted = dict(p.split(":", 1) for p in a.pub) if a.pub else None
        data = Path(a.bundle).read_bytes()
        sig = Path(a.sig or a.bundle + ".sig").read_text()
        try:
            b = kg.verify_bundle(data, sig, trusted, verify=kg.ed25519_verify_pure if a.pure else None)
        except kg.FeedError as e:
            sys.exit(f"sign_bundle: verify FAILED: {e}")
        print(f"verified version {b['version']} ({len(b['recipes'])} recipes){' [pure]' if a.pure else ''}")


if __name__ == "__main__":
    main()
