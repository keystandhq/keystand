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
