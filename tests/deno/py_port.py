"""Run the Python CLI (`keystand-py`, or `keyrack` before the rename) with its helper port moved (the script hard-codes 8799; a live helper may be there).

  python3 tests/deno/py_port.py <port> <args...>

Loads ./keystand-py (else ./keyrack) as a module (like tests/_kg.py), sets PORT, then runs main() with <args>. The script itself is
untouched; only where `call()` connects changes. The differential suite points this at a dead port, so no command
it runs can reach a real helper (and through it a real browser or site).
"""
import importlib.machinery
import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
# The Python build: ./keystand-py after the Keystand rename, else ./keyrack (a checkout from before it).
PY_SCRIPT = ROOT / "keystand-py" if (ROOT / "keystand-py").is_file() else ROOT / "keyrack"
port = int(sys.argv[1])
sys.argv = [str(PY_SCRIPT)] + sys.argv[2:]
sys.path.insert(0, str(ROOT))
loader = importlib.machinery.SourceFileLoader("keyrack_port", str(PY_SCRIPT))
spec = importlib.util.spec_from_loader("keyrack_port", loader)
kg = importlib.util.module_from_spec(spec)
loader.exec_module(kg)
kg.PORT = port
sys.exit(kg.main())
