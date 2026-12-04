"""Load the single-file `keygal` script as a module for tests.

HOME is pointed at a throwaway folder first, so nothing a test does can touch
the real ~/.keygal (ledger, recipes, feed cache) or the Keychain paths.
"""
import importlib.machinery
import importlib.util
import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TESTS = ROOT / "tests"
FIXTURES = TESTS / "fixtures"
VECTORS = TESTS / "vectors"

_HOME = tempfile.mkdtemp(prefix="keygal-test-home-")
os.environ["HOME"] = _HOME
os.environ.pop("KEYGAL_PROFILE", None)


def load():
    loader = importlib.machinery.SourceFileLoader("keygal_under_test", str(ROOT / "keygal"))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


kg = load()


def fresh_home():
    """A new empty ~/.keygal for one test; returns its path."""
    home = Path(tempfile.mkdtemp(prefix="keygal-test-", dir=_HOME))
    for name, sub in (("HOME", ""), ("USER_RECIPES", "recipes"), ("LEDGER", "ledger.json")):
        if hasattr(kg, name):
            setattr(kg, name, home / sub if sub else home)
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
        h = {"X-KeyGal": "1", "Content-Type": "application/json", **(headers or {})}
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=h,
                                     data=_json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, _json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, _json.loads(e.read() or b"null")
