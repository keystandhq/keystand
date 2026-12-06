"""tools/pii_check.py: masks with and without a prefix, short heads, tail-only masks; placeholders and prose pass;
--staged reads the index, not the working tree. Every "real-looking" value below is built at runtime."""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("pii_check", ROOT / "tools" / "pii_check.py")
pii = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pii)

R4 = "Q" + "m7" + "k"     # a random-looking 4-character run, never written whole in this file
R5 = "9" + "fZ" + "c2"


class FragmentTest(unittest.TestCase):
    def test_masks_are_caught(self):
        for line in (f"sk-...{R4}", f"hf_…{R4}", f"cohere_O…{R4}", f"••••{R4}", f"*****{R4}", f"{R5}...{R4}",
                     f"or-v1-{R5}…{R4}", f'"display": "sk-proj-{R5}…{R4}"'):
            with self.subTest(line=line):
                self.assertIsNotNone(pii.fragment(line))

    def test_placeholders_and_prose_pass(self):
        for line in ("sk-...wxyz", "hf_abcd…wxyz", "••••1ab2", "sk-ant-api03-A1B...zzAA", "sk-or-v1-0a1...2b34",
                     "cohere_A…a12B", "rk_live_...Ab1c", "sk-...T3BlbkFJ", "wait... Then we go", "and so on...Next",
                     "abc...xyz", "{...rest, ...permsFields}", "return [...byKind]", "Checking status…",
                     "Loading...OK", "see §3...§4", "page 1...10"):
            with self.subTest(line=line):
                self.assertIsNone(pii.fragment(line))


class StagedTest(unittest.TestCase):
    def test_staged_checks_the_index_not_the_worktree(self):
        with tempfile.TemporaryDirectory() as d:
            env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
            git = lambda *a: subprocess.run(["git", "-C", d, *a], check=True, capture_output=True, env=env)  # noqa: E731
            git("init", "-q")
            (Path(d) / "tools").mkdir()
            (Path(d) / "tools" / "pii_check.py").write_text((ROOT / "tools" / "pii_check.py").read_text())
            f = Path(d) / "note.md"
            f.write_text(f"row shows sk-...{R4}\n")
            git("add", "note.md")
            f.write_text("row shows sk-...wxyz\n")   # the working tree is clean, the index is not
            run = lambda *a: subprocess.run([sys.executable, str(Path(d) / "tools" / "pii_check.py"), *a],  # noqa: E731
                                            capture_output=True, text=True, env=env)
            staged = run("--staged")
            self.assertEqual(staged.returncode, 1, staged.stdout)
            self.assertIn("note.md:1: key fragment", staged.stdout)
            self.assertNotIn(R4, staged.stdout)
            git("add", "note.md")
            self.assertEqual(run("--staged").returncode, 0)


if __name__ == "__main__":
    unittest.main()
