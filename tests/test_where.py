"""keystand-py where: the fingerprint salt, the local scanner (fixture trees with fake keys), backfill, and the
CLI. The rule checked everywhere: no key value (or a long piece of one) in stdout, stderr or JSON."""
import io
import json
import os
import subprocess
import sys
import types
import unittest
import uuid
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from _kg import Fakes, fresh_home, kg

from kgstores import fingerprint as FP
from kgstores import flow as F
from kgstores import scan as S
from kgstores import where as W
from kgstores.base import Secret

KEY = "kgw_" + uuid.uuid4().hex + "Q7" + uuid.uuid4().hex[:10]
KEY2 = "kgw_" + uuid.uuid4().hex + "R8" + uuid.uuid4().hex[:10]


def pieces(k):
    """The value and long chunks of it: none may appear in output."""
    return [k, k[4:-4], k[10:30], k[-16:]]


def assert_clean(tc, *texts):
    for t in texts:
        for p in pieces(KEY) + pieces(KEY2):
            tc.assertNotIn(p, t)


def run(fn, **kw):
    o, e = io.StringIO(), io.StringIO()
    with redirect_stdout(o), redirect_stderr(e):
        code = fn(types.SimpleNamespace(**kw))
    return code, o.getvalue(), e.getvalue()


def git(d, *a):
    subprocess.run(["git", "-C", str(d)] + list(a), capture_output=True, check=True,
                   env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
                        "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"})


class SaltTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def test_keychain_salt_created_once_and_reused(self):
        a = FP.SaltStore(self.home, backend="keychain")
        s1 = a.get()
        self.assertEqual(len(s1), 32)
        b = FP.SaltStore(self.home, backend="keychain")
        self.assertEqual(b.get(), s1)
        item = Fakes.store("security")["items"]["keystand-fingerprint|salt:install"]
        self.assertEqual(bytes.fromhex(item["value"]), s1)
        for c in Fakes.calls("security"):
            self.assertNotIn(s1.hex(), " ".join(c["argv"]))   # the salt goes over stdin only

    def test_keychain_locked_raises_and_try_returns_none(self):
        Fakes.scenario({"security": {"mode": "locked"}})
        with self.assertRaises(Exception):
            FP.SaltStore(self.home, backend="keychain").get()
        FP._cache.pop(str(self.home), None)
        old = FP.DEFAULT_BACKEND
        FP.DEFAULT_BACKEND = "keychain"
        try:
            self.assertIsNone(FP.try_fingerprint(self.home, KEY))
        finally:
            FP.DEFAULT_BACKEND = old
            FP._cache.pop(str(self.home), None)

    def test_secret_tool_and_file_backends(self):
        s = FP.SaltStore(self.home, backend="secret-tool").get()
        self.assertEqual(FP.SaltStore(self.home, backend="secret-tool").get(), s)
        f = FP.SaltStore(self.home, backend="file")
        f.get()
        self.assertEqual(os.stat(Path(self.home) / "fp_salt").st_mode & 0o777, 0o600)

    def test_fingerprint_is_keyed(self):
        a, b = os.urandom(32), os.urandom(32)
        self.assertEqual(FP.compute(a, KEY), FP.compute(a, f"'{KEY}'\n"))   # normalised like sha256
        self.assertNotEqual(FP.compute(a, KEY), FP.compute(b, KEY))
        fp = FP.compute(a, KEY)
        self.assertTrue(fp.startswith("h1:") and len(fp) == 35)
        self.assertNotIn(KEY[:8], fp)

    def test_record_new_stores_fingerprint_and_backfill(self):
        fl = F.Flow(kg.HOME, kg.LEDGER, env={})
        r = fl.import_key("example", Secret(KEY), var="EXAMPLE_API_KEY")
        e = fl.ledger.get(r["key_id"])
        self.assertEqual(e["fingerprint"], FP.store_for(kg.HOME).fingerprint(KEY))
        fl.ledger.update(e["id"], lambda x: x.pop("fingerprint"))
        out = W.backfill(fl)
        self.assertEqual(out["done"], 1)
        self.assertEqual(fl.ledger.get(e["id"])["fingerprint"], FP.store_for(kg.HOME).fingerprint(KEY))
        self.assertNotIn(KEY, kg.LEDGER.read_text())


class ScannerTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(fresh_home())
        self.fakehome = self.home / "h"
        (self.fakehome / ".config" / "tool").mkdir(parents=True)
        self.repo = self.home / "repo"
        self.repo.mkdir()
        self.salt = os.urandom(32)
        self.e = {"id": Secret(KEY).sha256()[:12], "sha256": Secret(KEY).sha256(), "hint": F.key_hint(KEY, "kgw_"),
                  "fingerprint": FP.compute(self.salt, KEY)}

    def scanner(self, entries=None, **kw):
        return S.Scanner([S.Target(e, self.salt) for e in (entries or [self.e])], home=self.fakehome, **kw)

    def test_finds_confirms_and_reports_only_locations(self):
        (self.repo / ".env").write_text(f"OTHER=1\nexport EXAMPLE_API_KEY='{KEY}'\n")
        (self.repo / "config").mkdir()
        (self.repo / "config" / "settings.json").write_text(json.dumps({"api": {"apiKey": KEY}}, indent=1))
        (self.repo / "decoy.py").write_text(f"X = '{KEY[:-1]}{'1' if KEY.endswith('0') else '0'}'\nY = '{KEY[:20]}'\n")   # hint-like, wrong hash
        (self.repo / "node_modules").mkdir()
        (self.repo / "node_modules" / "x.js").write_text(f"k='{KEY}'")                 # skipped dir
        (self.fakehome / ".zsh_history").write_text(f": 1700000000:0;export EXAMPLE_API_KEY={KEY}\n: 1:0;ls\n")
        (self.fakehome / ".config" / "tool" / "cfg.yaml").write_text(f"token: {KEY}\n")
        sc = self.scanner()
        sc.scan_repo(self.repo)
        sc.scan_home()
        rep = sc.report()
        got = sorted((Path(h["path"]).name, h["line"], h["var"], h["kind"]) for h in rep["hits"])
        self.assertEqual(got, sorted([(".env", 2, "EXAMPLE_API_KEY", "repo"), ("settings.json", 3, "apiKey", "repo"),
                                      (".zsh_history", 1, "EXAMPLE_API_KEY", "shell-history"),
                                      ("cfg.yaml", 1, "token", "config")]))
        self.assertTrue(all(h["key_id"] == self.e["id"] for h in rep["hits"]))
        self.assertEqual([f["finding"] for f in rep["findings"]], ["key in shell history"])
        assert_clean(self, json.dumps(rep))

    def test_unreadable_is_reported_not_silent(self):
        f = self.repo / ".env.local"
        f.write_text(f"EXAMPLE_API_KEY={KEY}\n")
        f.chmod(0)
        try:
            if os.access(f, os.R_OK):
                self.skipTest("running as root")
            sc = self.scanner()
            sc.scan_repo(self.repo)
            rep = sc.report()
            self.assertEqual(rep["hits"], [])
            self.assertEqual(Path(rep["unreadable"][0]["path"]).resolve(), f.resolve())
            self.assertEqual(rep["unreadable"][0]["error"], S.UNREADABLE)
        finally:
            f.chmod(0o600)

    def test_denied_places_never_scanned(self):
        mail = self.fakehome / "Library" / "Mail"
        mail.mkdir(parents=True)
        (mail / "m.txt").write_text(KEY)
        old = os.environ["HOME"]
        os.environ["HOME"] = str(self.fakehome)
        try:
            sc = self.scanner(extra_paths=[str(mail)])
            sc.scan_home()
            self.assertEqual(sc.report()["hits"], [])
            self.assertTrue(S.denied(mail / "m.txt"))
        finally:
            os.environ["HOME"] = old

    def test_git_history(self):
        git(self.repo, "init", "-q")
        (self.repo / "settings.py").write_text(f"API_KEY = \"{KEY}\"\n")
        git(self.repo, "add", ".")
        git(self.repo, "commit", "-q", "-m", "add")
        (self.repo / "settings.py").write_text("API_KEY = os.environ['API_KEY']\n")
        git(self.repo, "commit", "-q", "-am", "remove")
        sc = self.scanner()
        sc.scan_git_history(self.repo)
        rep = sc.report()
        self.assertEqual(len(rep["hits"]), 1)
        h = rep["hits"][0]
        self.assertTrue(h["path"].startswith("git:") and h["path"].endswith(":settings.py"))
        self.assertEqual((h["line"], h["var"], h["kind"]), (1, "API_KEY", "git-history"))
        self.assertEqual(rep["findings"][0]["finding"], "key in git history")
        assert_clean(self, json.dumps(rep))

    def test_sha256_fallback_and_short_keys(self):
        short = "abc123XYZ"
        e = {"id": Secret(short).sha256()[:12], "sha256": Secret(short).sha256(), "hint": F.key_hint(short)}
        (self.repo / "a.env").write_text(f"SHORT_TOKEN={short}\nNOPE=abc123XYQ\n")
        sc = S.Scanner([S.Target(e, None)], home=self.fakehome)
        sc.scan_repo(self.repo)
        self.assertEqual([(h["line"], h["var"]) for h in sc.report()["hits"]], [(1, "SHORT_TOKEN")])


class WhereCliTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(fresh_home())
        self.proj = self.home / "proj"
        self.proj.mkdir()
        self.fl = F.Flow(kg.HOME, kg.LEDGER, env={})
        self.r = self.fl.get("example", var="EXAMPLE_API_KEY", env_file=self.proj / ".env", to="env,gh-secret:repo=me/app",
                             mint=lambda l: {"key": KEY}, label="svc-a")
        self.assertEqual(self.r["status"], "ok", self.r)
        self.cwd = os.getcwd()
        os.chdir(self.proj)   # .env pointers are checked from inside their project
        self.addCleanup(os.chdir, self.cwd)

    def args(self, **kw):
        d = dict(id=None, repo=None, json=True, scan=True, no_git=True, roots=[str(self.proj)], backfill=False)
        d.update(kw)
        return d

    def test_where_key_json_and_text(self):
        code, out, err = run(kg.cmd_where, **self.args(id="svc-a"))
        self.assertEqual(code, 0, err)
        d = json.loads(out)
        self.assertEqual(d["schema"], "keystand.where/2")
        by = {p["store"]: p for p in d["places"]}
        self.assertEqual(by["env"]["certainty"], "fingerprint")   # read back live and hashed
        self.assertEqual(by["gh-secret"]["certainty"], "delivery")
        self.assertEqual(by["keychain"]["certainty"], "fingerprint")
        hits = [h for h in d["scan"]["hits"] if Path(h["path"]).name == ".env"]
        self.assertEqual(hits[0]["var"], "EXAMPLE_API_KEY")
        self.assertTrue(d["fingerprint"])
        assert_clean(self, out, err)
        code, out, err = run(kg.cmd_where, **self.args(id=self.r["key_id"][:6], json=False))
        self.assertIn("[fingerprint]", out)
        self.assertIn("found", out)
        assert_clean(self, out, err)

    def test_where_detects_a_changed_copy(self):
        (self.proj / ".env").write_text(f"EXAMPLE_API_KEY={KEY2}\n")
        code, out, _ = run(kg.cmd_where, **self.args(id="svc-a", scan=False))
        by = {p["store"]: p for p in json.loads(out)["places"]}
        self.assertEqual(by["env"]["certainty"], "none")
        self.assertEqual(by["env"]["note"], "holds a different value now")
        assert_clean(self, out)

    def test_where_unknown_and_ambiguous(self):
        code, _, err = run(kg.cmd_where, **self.args(id="nope-label", json=False))
        self.assertEqual(code, 1)
        self.fl.import_key("example", Secret(KEY2), var="EXAMPLE_API_KEY")
        self.fl.ledger.update(Secret(KEY2).sha256()[:12], lambda x: x.__setitem__("label", "svc-a"))
        code, out, _ = run(kg.cmd_where, **self.args(id="svc-a"))
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out)["status"], "ambiguous")

    def test_where_repo(self):
        (self.proj / "main.py").write_text("import os\nos.environ['EXAMPLE_API_KEY']\n")
        code, out, err = run(kg.cmd_where, **self.args(repo=str(self.proj)))
        self.assertEqual(code, 0, err)
        d = json.loads(out)
        items = d["names"]["EXAMPLE_API_KEY"]
        self.assertTrue(any(i.get("key_id") == self.r["key_id"] and i["certainty"] == "fingerprint" for i in items))
        assert_clean(self, out, err)
        code, out, err = run(kg.cmd_where, **self.args(repo=str(self.proj), json=False))
        self.assertIn("EXAMPLE_API_KEY", out)
        assert_clean(self, out, err)

    def test_backfill_command(self):
        self.fl.ledger.update(self.r["key_id"], lambda x: x.pop("fingerprint", None))
        code, out, _ = run(kg.cmd_where, **self.args(backfill=True))
        self.assertEqual(json.loads(out)["done"], 1)
        self.assertTrue(self.fl.ledger.get(self.r["key_id"])["fingerprint"].startswith("h1:"))

    def test_ledger_has_no_paths_after_where(self):
        run(kg.cmd_where, **self.args(id="svc-a"))
        text = kg.LEDGER.read_text()
        self.assertNotIn(str(self.proj), text)
        self.assertNotIn(KEY, text)


class ConfigTest(unittest.TestCase):
    def test_where_paths_validated(self):
        from kgstores import config as C
        home = fresh_home()
        for bad in ({"paths": ["relative/x"]}, {"paths": ["/"]}, {"paths": ["~"]}, {"nope": []}, {"paths": "x"}):
            with self.assertRaises(C.ConfigError):
                C.Config(home, {"version": 1, "install_salt": "x" * 32, "where": bad})
        C.Config(home, {"version": 1, "install_salt": "x" * 32, "where": {"paths": ["~/work/notes"], "exclude": ["/tmp/x"]}})


if __name__ == "__main__":
    unittest.main()
