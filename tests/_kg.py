"""Load the single-file `keystand-py` script as a module for tests.

HOME is pointed at a throwaway folder first, so nothing a test does can touch
the real ~/.keystand (or an old ~/.keyrack: ledger, recipes, feed cache) or the Keychain paths.
"""
import importlib.machinery
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ROOT / "tests"
FIXTURES = TESTS / "fixtures"
VECTORS = TESTS / "vectors"

_HOME = tempfile.mkdtemp(prefix="keystand-test-home-")
os.environ["HOME"] = _HOME
for _v in [k for k in os.environ if k.startswith(("KEYSTAND_", "KEYRACK_", "KEYGAL_")) and "_LIVE" not in k]:
    os.environ.pop(_v)   # the user's own settings (profile, dev mode, feed URL; KEYRACK_/KEYGAL_ = the old names)

# Every CLI a store can call is faked, first on PATH, for every test: nothing here can reach the
# real Keychain, 1Password, gh, ... even if they're installed. See tests/fakes/fakecli.py.
FAKE_TOOLS = ("security", "secret-tool", "op", "bw", "pass", "doppler", "aws", "gcloud", "az", "gh", "vercel",
              "wrangler", "fly", "flyctl", "authsome", "onecli", "latchkey", "supabase", "firebase", "railway",
              "netlify")
FAKEBIN = Path(_HOME) / "fakebin"
FAKESTATE = Path(_HOME) / "fakestate"
FAKEBIN.mkdir()
FAKESTATE.mkdir()
for _t in FAKE_TOOLS:
    _w = FAKEBIN / _t
    _w.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{TESTS / "fakes" / "fakecli.py"}" "{FAKESTATE}" "{_t}" "$@"\n')
    _w.chmod(0o755)
os.environ["PATH"] = str(FAKEBIN) + os.pathsep + os.environ.get("PATH", "")
for _v in [k for k in os.environ if k.startswith(("OP_", "BW_", "VAULT_", "AWS_", "DOPPLER_", "INFISICAL_",
                                                  "GH_", "VERCEL_", "CLOUDFLARE_", "FLY_", "PASSWORD_STORE",
                                                  "SUPABASE_", "FIREBASE_", "RAILWAY_", "NETLIFY_", "RENDER_"))]:
    os.environ.pop(_v)


class Fakes:
    """Control the fake CLIs: reset their stores, set a scenario, read recorded calls."""
    state = FAKESTATE

    @staticmethod
    def reset():
        import shutil
        for f in FAKESTATE.iterdir():
            shutil.rmtree(f) if f.is_dir() else f.unlink()

    @staticmethod
    def scenario(d):
        import json
        (FAKESTATE / "scenario.json").write_text(json.dumps(d))

    @staticmethod
    def calls(tool=None):
        import json
        f = FAKESTATE / "calls.jsonl"
        rows = [json.loads(l) for l in f.read_text().splitlines()] if f.exists() else []
        return [r for r in rows if tool is None or r["tool"] == tool]

    @staticmethod
    def store(tool):
        import json
        f = FAKESTATE / f"{tool}.json"
        return json.loads(f.read_text()) if f.exists() else {}


def load():
    loader = importlib.machinery.SourceFileLoader("keystand_under_test", str(ROOT / "keystand-py"))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


kg = load()

import kgstores.fingerprint as _fpmod  # noqa: E402
_fpmod.DEFAULT_BACKEND = "file"   # the salt in ~/.keystand/fp_salt (temp HOME); test_where covers the Keychain path


def fresh_home():
    """A new empty ~/.keystand for one test; returns its path."""
    home = Path(tempfile.mkdtemp(prefix="keystand-test-", dir=_HOME))
    for name, sub in (("HOME", ""), ("USER_RECIPES", "recipes"), ("LEDGER", "ledger.json"),
                      ("SITES_FILE", "sites.json"), ("SITE_PROFILES", "profiles.json")):
        if hasattr(kg, name):
            setattr(kg, name, home / sub if sub else home)
    Fakes.reset()
    return home


class Server:
    """The helper's HTTP handler on a random localhost port, in a thread."""
    def __enter__(self):
        import threading
        from http.server import ThreadingHTTPServer
        class Quiet(kg.Handler):
            def log_message(self, fmt, *args):
                pass
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()

    def call(self, method, path, body=None, headers=None, timeout=10):
        import json as _json
        import urllib.error
        import urllib.request
        h = {"X-Keystand": "1", "Content-Type": "application/json", **(headers or {})}
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=h,
                                     data=_json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, _json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            try:
                body = e.read()
            except ConnectionResetError:
                # A refusal (e.g. 403) answered before the request body was read: the server closes with our body
                # unread, and macOS may reset the socket before we read the reply's body. The status is what counts.
                body = b""
            return e.code, _json.loads(body or b"null")
