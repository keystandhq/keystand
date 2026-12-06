"""Opt-in live tests: each store's real lifecycle against the real tool, with a fake key.

Never run by default CI (this folder has no __init__.py, so `unittest discover tests` skips it, and
every test is gated behind KEYSTAND_LIVE=1 plus the tool/service being set up). Run them with
tools/live_stores.sh, which brings up throwaway local services (dev Vault/OpenBao, LocalStack,
Vaultwarden, a Linux keyring container), exports their env and tears everything down after:

    KEYSTAND_LIVE=1 tools/live_stores.sh            # all available
    KEYSTAND_LIVE=1 tools/live_stores.sh pass vault  # some

Each case runs tests/live/lifecycle.py in a child process with the fake key on stdin, then checks
the child passed every step and that the value never appears in its stdout/stderr.
"""
import json
import os
import secrets
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
def _env(name):
    """KEYSTAND_<name>, else the pre-rename KEYRACK_<name> / KEYGAL_<name>."""
    return next((os.environ[p + name] for p in ("KEYSTAND_", "KEYRACK_", "KEYGAL_") if p + name in os.environ), None)


LIVE = _env("LIVE") == "1"


def fake_value() -> bytes:
    return ("kgtest_FAKE_" + secrets.token_hex(20)).encode()


def run_lifecycle(testcase, store, opts=None, env=None, argv_prefix=None, allow_argv=False, script=None):
    value = fake_value()
    cmd = (argv_prefix or [sys.executable]) + [script or str(HERE / "lifecycle.py"), store, json.dumps(opts or {})]
    if allow_argv:
        cmd.append("--allow-argv")
    p = subprocess.run(cmd, input=value, capture_output=True, env=env or dict(os.environ), timeout=600)
    out, err = p.stdout.decode(errors="replace"), p.stderr.decode(errors="replace")
    testcase.assertNotIn(value.decode(), out + err, "the key value reached the child's output")
    steps = [json.loads(l) for l in out.splitlines() if l.startswith("{")]
    bad = [s for s in steps if not s["ok"]]
    testcase.assertTrue(steps, f"no steps; stderr: {err[-800:]}")
    testcase.assertEqual(bad, [], f"failed steps: {bad}\nstderr: {err[-800:]}")
    testcase.assertEqual(p.returncode, 0, err[-800:])
    names = {s["step"] for s in steps}
    testcase.assertTrue({"status", "store", "delete", "argv_clean", "home_clean"} <= names, names)
    return steps


def in_linux(ctr):
    """Run the lifecycle inside the Linux container (repo mounted read-only at /src): a private D-Bus
    session with an unlocked gnome-keyring, plus a throwaway GNUPGHOME + PASSWORD_STORE_DIR."""
    return {"argv_prefix": ["docker", "exec", "-i", ctr, "/src/tests/live/in_linux.sh"],
            "script": "/src/tests/live/lifecycle.py"}


def env_without(*prefixes):
    return {k: v for k, v in os.environ.items() if not k.startswith(prefixes)}


@unittest.skipUnless(LIVE, "live store tests need KEYSTAND_LIVE=1 (see tools/live_stores.sh)")
class LiveStores(unittest.TestCase):
    def test_pass(self):
        if shutil.which("pass") and os.environ.get("PASSWORD_STORE_DIR") and os.environ.get("GNUPGHOME"):
            run_lifecycle(self, "pass")
            return
        ctr = _env("LIVE_LINUX_CONTAINER")
        if not ctr:
            self.skipTest("no pass with a throwaway PASSWORD_STORE_DIR/GNUPGHOME, and no Linux container")
        run_lifecycle(self, "pass", **in_linux(ctr))

    def test_vault(self):
        if not (os.environ.get("VAULT_ADDR") and os.environ.get("VAULT_TOKEN")):
            self.skipTest("no dev Vault (VAULT_ADDR/VAULT_TOKEN)")
        run_lifecycle(self, "vault", env=env_without("BAO_"))

    def test_openbao(self):
        if not (os.environ.get("BAO_ADDR") and os.environ.get("BAO_TOKEN")):
            self.skipTest("no dev OpenBao (BAO_ADDR/BAO_TOKEN)")
        run_lifecycle(self, "vault", env=env_without("VAULT_"))

    def test_aws_sm(self):
        ep = _env("LIVE_AWS_ENDPOINT")
        if not (shutil.which("aws") and ep and os.environ.get("AWS_CONFIG_FILE")):
            self.skipTest("no LocalStack endpoint / temp AWS config")
        run_lifecycle(self, "aws-sm", {"endpoint": ep, "region": "us-east-1", "recovery_window_days": 0})

    def test_bw(self):
        if not (shutil.which("bw") and os.environ.get("BW_SESSION") and os.environ.get("BITWARDENCLI_APPDATA_DIR")):
            self.skipTest("no unlocked throwaway Bitwarden session (Vaultwarden)")
        run_lifecycle(self, "bw", {})                      # default: delete moves the item to the trash
        run_lifecycle(self, "bw", {"permanent": True})

    def test_infisical(self):
        dom, pid = _env("LIVE_INFISICAL_DOMAIN"), _env("LIVE_INFISICAL_PROJECT")
        if not (dom and pid and os.environ.get("INFISICAL_TOKEN")):
            self.skipTest("no self-hosted Infisical (domain/project/token)")
        run_lifecycle(self, "infisical", {"domain": dom, "project_id": pid, "environment": "dev"})

    def test_secret_tool_linux(self):
        ctr = _env("LIVE_LINUX_CONTAINER")
        if not ctr:
            self.skipTest("no Linux keyring container")
        run_lifecycle(self, "secret-tool", **in_linux(ctr))

    def test_latchkey(self):
        if not (shutil.which("latchkey") and os.environ.get("LATCHKEY_DIRECTORY")
                and os.environ.get("LATCHKEY_ENCRYPTION_KEY")):
            self.skipTest("latchkey + a throwaway LATCHKEY_DIRECTORY/LATCHKEY_ENCRYPTION_KEY not set up")
        run_lifecycle(self, "latchkey", {"service": "openrouter"}, allow_argv=True)   # must be a built-in service


if __name__ == "__main__":
    unittest.main()
