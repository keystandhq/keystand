"""Secret wrapper, identifier validation, the CLI runner and the Keychain command builder."""
import base64
import copy
import json
import os
import random
import re
import shlex
import subprocess
import time
import unittest
import uuid
from pathlib import Path

from _kg import FAKEBIN, Fakes, ROOT, fresh_home, kg  # noqa: F401  (sets up the fake PATH)

from kgstores import base, runner
from kgstores.base import Secret, StoreError, validate, valid
from kgstores.keychain import KeychainStore

CANARY = "kgc_" + uuid.uuid4().hex + "+/=$\"\\!&;|<>()`#%^*~ [ ]{}?" + "Z" * 230


class SecretTest(unittest.TestCase):
    def test_redacted_everywhere(self):
        s = Secret(CANARY)
        for text in (repr(s), str(s), f"{s}", "%s" % s, "{}".format(s), json.dumps({"k": str(s)}), repr([s])):
            self.assertNotIn(CANARY[:20], text)
        self.assertEqual(s.reveal_str(), CANARY)

    def test_not_serialisable(self):
        with self.assertRaises(TypeError):
            copy.deepcopy(Secret(CANARY))
        with self.assertRaises(TypeError):
            copy.copy(Secret(CANARY))

    def test_immutable_and_sha(self):
        s = Secret("abc12345")
        with self.assertRaises(AttributeError):
            s.x = 1
        self.assertEqual(s.sha256(), kg.key_sha("abc12345"))
        self.assertEqual(Secret("x1234"), Secret(b"x1234"))


class ValidateTest(unittest.TestCase):
    def test_kinds(self):
        self.assertEqual(validate("site", "virlo"), "virlo")
        self.assertEqual(validate("var", "VIRLO_API_KEY"), "VIRLO_API_KEY")
        self.assertTrue(valid("vault", "Work Stuff"))
        self.assertTrue(valid("repo", "me/app.js"))
        self.assertTrue(valid("account", "user+tag@example.com"))
        for kind, bad in (("site", "-rm"), ("site", "a b"), ("var", "PATH"), ("var", "LD_PRELOAD"), ("var", "KEYSTAND_X"), ("var", "KEYRACK_X"),
                          ("var", "lower"), ("vault", " lead"), ("vault", "trail "), ("repo", "../x"), ("item", "a/../b"),
                          ("name", "a;b"), ("account", "a\nb"), ("label", "x'y"), ("key_id", "ABCDEF123456")):
            self.assertFalse(valid(kind, bad), (kind, bad))

    def test_fuzz_rejects_shell_and_control(self):
        rnd = random.Random(7)
        nasty = "\"'`$;|&<>\n\r\x00\\ (){}*?!#"
        for _ in range(3000):
            s = "".join(rnd.choice("abcXYZ019_.-:/@ " + nasty) for _ in range(rnd.randint(1, 20)))
            for kind in ("site", "var", "label", "name", "item", "repo", "key_id", "file"):
                if valid(kind, s):
                    self.assertFalse(any(c in s for c in nasty), (kind, s))
                    self.assertFalse(s.startswith("-"))


class RunnerTest(unittest.TestCase):
    def setUp(self):
        fresh_home()

    def test_secret_never_in_argv_or_env(self):
        s = Secret(CANARY)
        with self.assertRaises(StoreError) as c:
            runner.run_cli(["gh", "secret", "set", CANARY], stdin=s)
        self.assertEqual(c.exception.kind, "refused")
        with self.assertRaises(StoreError):
            runner.run_cli(["gh", "x"], stdin=s, env={"GH_TOKEN": CANARY})
        self.assertEqual(Fakes.calls(), [])

    def test_env_built_from_scratch_and_stdin_closed(self):
        os.environ["SOME_RANDOM_PARENT_VAR"] = "leak-me"
        os.environ["GH_TOKEN"] = "parent-token"
        try:
            r = runner.run_cli(["gh", "auth", "status"], env={"GH_TOKEN": "t0k"})
        finally:
            os.environ.pop("SOME_RANDOM_PARENT_VAR")
            os.environ.pop("GH_TOKEN")
        self.assertEqual(r.rc, 0)
        call = Fakes.calls("gh")[0]
        self.assertNotIn("SOME_RANDOM_PARENT_VAR", call["env"])
        self.assertEqual(call["env"]["GH_TOKEN"], "t0k")
        self.assertEqual(call["stdin"], "")
        # PWD/SHLVL/_ come from /bin/sh wrappers; __CF_USER_TEXT_ENCODING and LC_CTYPE are injected
        # by macOS's python3 shim into any child python, whatever env we pass (not a parent leak).
        self.assertTrue(set(call["env"]) <= set(runner.BASE_ENV) | {"GH_TOKEN", "PWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING", "LC_CTYPE"},
                        call["env"].keys())

    def test_absolute_binary_resolved_at_call_time(self):
        self.assertEqual(runner.resolve("gh"), str(FAKEBIN / "gh"))
        self.assertIsNone(runner.resolve("gh", "/nonexistent/gh"))
        with self.assertRaises(StoreError) as c:
            runner.run_cli(["gh", "auth", "status"], binary="/nonexistent/gh")
        self.assertEqual(c.exception.kind, "unavailable")

    def test_timeout_kills_process_group(self):
        marker = "m" + uuid.uuid4().hex
        Fakes.scenario({"gh": {"mode": "timeout"}})
        t = time.time()
        r = runner.run_cli(["gh", "auth", marker], timeout=1)
        self.assertTrue(r.timed_out)
        self.assertLess(time.time() - t, 10)
        time.sleep(0.2)
        left = subprocess.run(["pgrep", "-f", marker], capture_output=True)
        self.assertEqual(left.stdout, b"")

    def test_redact_all_forms(self):
        import binascii
        import urllib.parse
        raw = CANARY.encode()
        text = " ".join([CANARY, base64.b64encode(raw).decode(), base64.urlsafe_b64encode(raw).decode().rstrip("="),
                         binascii.hexlify(raw).decode(), urllib.parse.quote(CANARY, safe=""), json.dumps(CANARY)])
        out = runner.redact(text, (Secret(CANARY),))
        self.assertNotIn(CANARY[:24], out)
        self.assertNotIn(base64.b64encode(raw).decode()[:24], out)
        self.assertNotIn(binascii.hexlify(raw).decode()[:24], out)
        self.assertIn("<redacted>", out)

    def test_leaky_tool_output_is_redacted_in_errors(self):
        Fakes.scenario({"gh": {"mode": "leak"}})
        from kgstores.gh_secret import GhSecretStore
        from kgstores.base import KeyCtx
        ctx = KeyCtx(key_id="a" * 12, site="example", var="EXAMPLE_API_KEY", sha256="x")
        with self.assertRaises(StoreError) as c:
            GhSecretStore({"repo": "me/app"}).store(ctx, Secret(CANARY))
        self.assertNotIn(CANARY[:20], str(c.exception))
        self.assertIn("<redacted>", str(c.exception))

    def test_secret_file_is_0600_and_removed(self):
        home = fresh_home()
        with runner.secret_file(Secret(CANARY), home) as f:
            self.assertEqual(os.stat(f).st_mode & 0o777, 0o600)
            self.assertEqual(os.stat(os.path.dirname(f)).st_mode & 0o777, 0o700)
            self.assertEqual(Path(f).read_text(), CANARY)
        self.assertFalse(os.path.exists(f))

    def test_no_shell_true_anywhere(self):
        for f in list((ROOT / "kgstores").glob("*.py")) + [ROOT / "keystand-py"]:
            self.assertNotRegex(f.read_text(), r"shell\s*=\s*True", f.name)
        users = [f.name for f in (ROOT / "kgstores").glob("*.py") if re.search(r"subprocess\.(run|Popen|call|check_)", f.read_text())]
        # env_file and scan (keystand-py where): git only, argv lists, no secrets
        self.assertEqual(sorted(users), ["env_file.py", "runner.py", "scan.py"])


class KeychainCommandTest(unittest.TestCase):
    """`security -i` parses a mini shell from stdin: nothing but the hex value may vary freely."""

    def test_hex_value_and_strict_tokens(self):
        kc = KeychainStore()
        cmd = kc.store_cmd("example:" + "a" * 12, Secret(CANARY)).decode()
        tok = shlex.split(cmd)
        self.assertEqual(tok[0], "add-generic-password")
        self.assertEqual(len(tok), 12)
        self.assertNotIn(CANARY, cmd)
        self.assertEqual(bytes.fromhex(tok[-1]).decode(), CANARY)
        self.assertEqual(cmd.count("\n"), 1)

    def test_fuzz_injection_refused(self):
        rnd = random.Random(11)
        kc = KeychainStore()
        for _ in range(500):
            evil = "".join(rnd.choice("ab\"'\\\n; -$`") for _ in range(rnd.randint(1, 12)))
            for site, kid in ((evil, "a" * 12), ("example", evil)):
                try:
                    cmd = kc.store_cmd(f"{site}:{kid}", Secret("v"))
                except (StoreError, ValueError):
                    continue
                tok = shlex.split(cmd.decode())
                self.assertEqual(len(tok), 12, cmd)
                self.assertEqual(cmd.decode().count("\n"), 1)
        for svc in ('x" -A "', "a\nadd-generic-password", "-T"):
            with self.assertRaises((StoreError, ValueError)):
                KeychainStore({"service": svc}).store_cmd("example:" + "a" * 12, Secret("v"))


if __name__ == "__main__":
    unittest.main()
