"""keystand-py init (scan -> plan -> .keystand.json) and keystand-py up (reuse, readiness gate, mint) against
fixture repos, fake store CLIs and a fake helper on a random port. No browser, no real vaults, no
real ~/.keystand, nothing on 8799."""
import contextlib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from _kg import FIXTURES, Fakes, fresh_home, kg

from kgstores import config as C
from kgstores import flow as F
from kgstores import project as P

REPOS = FIXTURES / "repos"
VALUE = "kgtest" + "Q9" * 15   # a value planted in a .env: must never be printed


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def run(fn, stdin="", **kw):
    out, err = io.StringIO(), io.StringIO()
    old = sys.stdin
    sys.stdin = io.StringIO(stdin)   # not a TTY
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = fn(types.SimpleNamespace(**kw))
    finally:
        sys.stdin = old
    return code, out.getvalue(), err.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec, self._call, self._port = C.platform_recovery, kg.call, kg.PORT
        C.platform_recovery = lambda: "keychain"
        kg.PORT = free_port()   # never the real helper on 8799
        self.tmp = Path(tempfile.mkdtemp(prefix="keystand-init-", dir=self.home))
        self.cwd = os.getcwd()

    def tearDown(self):
        C.platform_recovery, kg.call, kg.PORT = self._rec, self._call, self._port
        os.chdir(self.cwd)

    def gcfg(self, data):
        (Path(self.home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16, **data}))

    def repo(self, name, remote=None):
        d = self.tmp / name
        shutil.copytree(REPOS / name, d)
        subprocess.run(["git", "init", "-q", str(d)], check=True)
        if remote:
            subprocess.run(["git", "-C", str(d), "remote", "add", "origin", remote], check=True)
        return d

    def init(self, root, yes=False, as_json=True, stdin=""):
        code, out, err = run(kg.cmd_init, stdin=stdin, path=str(root), yes=yes, json=as_json)
        return code, (json.loads(out) if as_json else out), err


class ScanTest(Base):
    def test_node_detection(self):
        root = self.repo("nodeapp")
        sc = P.scan(root)
        self.assertEqual(sorted(sc["vars"]), ["DATABASE_URL", "EXA_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY", "PORT",
                                              "STRIPE_SECRET_KEY"])
        self.assertIn("src/app.js", sc["vars"]["EXA_API_KEY"])       # import.meta.env
        self.assertEqual(sc["markers"]["doppler"]["opts"], {"project": "nodeapp", "config": "dev"})
        self.assertEqual(sc["start"]["cmd"], "npm run dev")
        self.assertEqual(sc["start"]["loads_env"], "next")

    def test_python_detection_skips_vendored(self):
        root = self.repo("pyapp", remote="https://github.com/example-owner/pyapp.git")
        sc = P.scan(root)
        self.assertIn("ANTHROPIC_API_KEY", sc["vars"])
        self.assertIn("HUGGINGFACE_API_KEY", sc["vars"])               # os.getenv
        self.assertIn("LOG_LEVEL", sc["vars"])                         # os.environ.get
        self.assertNotIn("GROQ_API_KEY", sc["vars"])                   # node_modules skipped
        self.assertEqual(sorted(sc["workflow_vars"]), ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "TAVILY_API_KEY"])
        self.assertEqual(sc["markers"]["gh-secret"]["opts"], {"repo": "example-owner/pyapp"})
        self.assertEqual(sc["start"], {"cmd": "gunicorn app:app", "from": "Procfile", "loads_env": "python-dotenv"})

    def test_op_and_other_languages(self):
        root = self.repo("oprepo")
        sc = P.scan(root)
        self.assertEqual(sorted(sc["vars"]), ["MISTRAL_API_KEY", "OPENAI_API_KEY"])
        self.assertEqual(sc["markers"]["op"]["env_file"], ".env.tpl")
        self.assertIn("main.go", sc["vars"]["MISTRAL_API_KEY"])
        self.assertIn("src/main.rs", sc["vars"]["OPENAI_API_KEY"])

    def test_remote_validation(self):
        root = self.repo("unknownrepo", remote="https://gitlab.example.com/a/b.git")
        self.assertIsNone(P.github_repo(root))
        subprocess.run(["git", "-C", str(root), "remote", "set-url", "origin", "git@github.com:own-er/re.po.git"], check=True)
        self.assertEqual(P.github_repo(root), "own-er/re.po")
        subprocess.run(["git", "-C", str(root), "remote", "set-url", "origin", "https://github.com/-bad/x"], check=True)
        self.assertIsNone(P.github_repo(root))

    def test_values_never_kept(self):
        names, op = P.env_file_names(f"A_KEY={VALUE}\nexport B_TOKEN='op://v/i/f'\n# C=1\n")
        self.assertEqual((names, op), (["A_KEY", "B_TOKEN"], True))


class InitTest(Base):
    def test_node_doppler_not_enabled_is_refused(self):
        root = self.repo("nodeapp")
        code, plan, _ = self.init(root)
        self.assertEqual(code, 2)                                       # non-TTY, no --yes
        self.assertFalse((root / ".keystand.json").exists())
        self.assertEqual(plan["config"]["stores"], ["env"])
        self.assertNotIn("store_options", plan["config"])
        self.assertEqual(sorted(plan["config"]["sites"]), ["exa", "groq", "openai"])
        self.assertEqual([u["var"] for u in plan["unknown"]], ["STRIPE_SECRET_KEY"])
        d = next(x for x in plan["detected"] if x["store"] == "doppler")
        self.assertEqual(d["state"], "suggested")                     # fake doppler is ready
        self.assertIn("~/.keystand/config.json", d["next"])
        self.assertEqual(plan["run"]["command"], "npm run dev")

    def test_node_doppler_enabled(self):
        self.gcfg({"stores": {"doppler": {}}})
        root = self.repo("nodeapp")
        code, plan, _ = self.init(root, yes=True)
        self.assertEqual(code, 0)
        self.assertEqual(plan["config"]["stores"], ["doppler"])
        self.assertEqual(plan["config"]["store_options"], {"doppler": {"project": "nodeapp", "config": "dev"}})
        self.assertEqual(plan["run"]["command"], "doppler run -- npm run dev")
        self.assertTrue(plan["write"]["written"])
        loaded = C.load_project(root)                                   # the real loader + planner accept it
        cfg = C.Config(self.home)
        self.assertEqual(C.plan(cfg, "openai", project=loaded).names(), ["keychain", "doppler"])
        self.assertEqual(plan["write"]["gitignore"], "n/a")             # no env store, nothing to ignore

    def test_python_workflows_gh_secret(self):
        self.gcfg({"stores": {"gh-secret": {}}})
        root = self.repo("pyapp", remote="https://github.com/example-owner/pyapp.git")
        code, plan, _ = self.init(root, yes=True)
        self.assertEqual(code, 0)
        conf = json.loads((root / ".keystand.json").read_text())
        self.assertEqual(conf["sites"]["anthropic"], {"stores": ["env", "gh-secret"]})
        self.assertEqual(conf["sites"]["tavily"], {"stores": ["env", "gh-secret"]})   # workflow-only
        self.assertEqual(conf["sites"]["huggingface"], {"var": "HUGGINGFACE_API_KEY"})  # recipe alias
        self.assertEqual(conf["store_options"], {"gh-secret": {"repo": "example-owner/pyapp"}})
        self.assertEqual(plan["unknown"], [])                           # GITHUB_TOKEN, LOG_LEVEL ignored
        self.assertIn(".env", (root / ".gitignore").read_text().split())  # appended as part of the write
        self.assertEqual(plan["run"]["how"], "python-dotenv loads .env for you")

    def test_python_gh_not_enabled(self):
        root = self.repo("pyapp", remote="https://github.com/example-owner/pyapp.git")
        _, plan, _ = self.init(root)
        self.assertTrue(all("stores" not in e for e in plan["config"]["sites"].values()))
        self.assertEqual(next(x for x in plan["detected"] if x["store"] == "gh-secret")["state"], "suggested")

    def test_op_repo(self):
        self.gcfg({"default": ["env", "op"]})
        root = self.repo("oprepo")
        _, plan, _ = self.init(root)
        self.assertEqual(plan["config"]["stores"], ["op"])
        self.assertEqual(plan["run"]["command"], "op run --env-file .env.tpl -- <your start command>")
        self.assertEqual(sorted(plan["config"]["sites"]), ["mistral", "openai"])

    def test_op_locked_still_chosen_but_flagged(self):
        self.gcfg({"default": ["env", "op"]})
        Fakes.scenario({"op": {"mode": "locked"}})
        root = self.repo("oprepo")
        _, plan, _ = self.init(root)
        d = next(x for x in plan["detected"] if x["store"] == "op")
        self.assertEqual((d["state"], d["ready"]), ("use", False))

    def test_unknown_only_defaults_to_env(self):
        root = self.repo("unknownrepo")
        _, plan, _ = self.init(root)
        self.assertEqual(plan["config"], {"version": 1, "stores": ["env"], "sites": {}})
        self.assertEqual([u["var"] for u in plan["unknown"]], ["ACME_API_KEY", "WIDGET_TOKEN"])
        self.assertEqual(plan["vault"]["store"], "env")
        self.assertEqual(plan["detected"], [])

    def test_text_output_and_no_values(self):
        root = self.repo("nodeapp")
        (root / ".env").write_text(f"OPENAI_API_KEY={VALUE}\n")
        code, out, err = self.init(root, as_json=False)
        self.assertEqual(code, 2)
        self.assertNotIn(VALUE, out + err)
        self.assertIn("OPENAI_API_KEY", out)
        self.assertIn("No recipe yet", out)
        self.assertIn("Run your app: npm run dev", out)
        self.assertIn("--yes", err)
        self.assertFalse((root / ".keystand.json").exists())
        code, plan, _ = self.init(root)
        self.assertNotIn(VALUE, json.dumps(plan))

    def test_tty_prompt(self):
        root = self.repo("unknownrepo")
        orig = sys.stdin

        class TTY(io.StringIO):
            def isatty(self):
                return True
        for answer, want_code, written in (("n\n", 1, False), ("y\n", 0, True)):
            out, err = io.StringIO(), io.StringIO()
            sys.stdin = TTY(answer)
            try:
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    code = kg.cmd_init(types.SimpleNamespace(path=str(root), yes=False, json=False))
            finally:
                sys.stdin = orig
            self.assertEqual(code, want_code)
            self.assertEqual((root / ".keystand.json").exists(), written)

    def test_existing_file_additive_merge(self):
        self.gcfg({"default": ["env", "op"]})
        root = self.repo("nodeapp")
        old = {"version": 1, "stores": ["env", "op"], "sites": {"openai": {}}, "strict": True}
        (root / ".keystand.json").write_text(json.dumps(old))
        code, plan, _ = self.init(root)          # non-TTY: shows the diff, doesn't write
        self.assertEqual(code, 2)
        self.assertIn("+    \"groq\"", plan["write"]["diff"])
        self.assertEqual(json.loads((root / ".keystand.json").read_text()), old)
        code, plan, _ = self.init(root, yes=True)
        self.assertEqual(code, 0)
        now = json.loads((root / ".keystand.json").read_text())
        self.assertEqual(now["stores"], ["env", "op"])                   # kept, not replaced
        self.assertTrue(now["strict"])
        self.assertEqual(sorted(now["sites"]), ["exa", "groq", "openai"])
        self.assertEqual(plan["write"]["kept"], [{"path": "stores", "yours": ["env", "op"], "init": ["env"]}])
        code, plan, _ = self.init(root, yes=True)
        self.assertEqual((code, plan["write"]["changes"]), (0, False))  # idempotent

    def test_existing_choice_reported_as_kept(self):
        self.gcfg({"stores": {"doppler": {}}})
        root = self.repo("nodeapp")
        (root / ".keystand.json").write_text(json.dumps({"stores": ["env"]}))
        _, plan, _ = self.init(root, yes=True)
        self.assertEqual(plan["write"]["kept"], [{"path": "stores", "yours": ["env"], "init": ["doppler"]}])
        self.assertEqual(json.loads((root / ".keystand.json").read_text())["stores"], ["env"])

    def test_invalid_existing_project_file_refused(self):
        root = self.repo("nodeapp")
        (root / ".keystand.json").write_text(json.dumps({"stores": ["op"]}))   # op isn't enabled globally
        code, _, err = run(kg.cmd_init, path=str(root), yes=True, json=False)
        self.assertEqual(code, 1)
        self.assertIn("doesn't enable", err)
        self.assertEqual(json.loads((root / ".keystand.json").read_text()), {"stores": ["op"]})


class ProjectConfigTest(Base):
    def test_site_entries_checked(self):
        for bad in ({"sites": {"openai": {"to": "x"}}}, {"sites": {"openai": {"var": "path"}}},
                    {"sites": {"Bad Site": {}}}, {"sites": []}, {"env_file": "../x"}):
            with self.assertRaises(C.ConfigError, msg=bad):
                C.check_project(bad)
        C.check_project({"sites": {"openai": {"var": "OPENAI_KEY", "stores": ["env"]}, "groq": None}})


# ---------- up ----------
class FakeHelper:
    """Answers /health and /request like the helper would, from a script; records every request."""

    def __init__(self, script):
        self.script, self.reqs = script, []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, body):
                b = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_GET(self):
                self._send(200, {"ok": True})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                outer.reqs.append(body)
                site, s = body["site"], outer.script[body["site"]]
                if body.get("reuse_only"):
                    if s.get("reuse"):
                        return self._send(200, {"ok": True, "result": s["reuse"]})
                    return self._send(200, {"ok": False, "result": F.result(
                        "needs_human", action="mint_needed", site=site, var=body.get("var"))})
                code, res = s["mint"]
                return self._send(code, {"ok": code == 200, "result": res} if code == 200 else res)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *a):
        self.httpd.shutdown()
        self.httpd.server_close()


def ok(action, site, var, stores=("keychain", "env")):
    return F.result("ok", action=action, site=site, var=var, entry={"id": "a1" * 6, "hint": "(36 chars)"},
                    delivered=[{"store": s, "to": s} for s in stores])


class UpTest(Base):
    def project(self, conf, gcfg=None):
        if gcfg:
            self.gcfg(gcfg)
        root = self.tmp / "app"
        root.mkdir()
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / ".keystand.json").write_text(json.dumps(conf))
        os.chdir(root)
        return root

    def up(self, **kw):
        a = {"dry_run": False, "json": True, "new": False, **kw}
        code, out, err = run(kg.cmd_up, **a)
        return code, (json.loads(out) if a["json"] else out), err

    def test_missing_config(self):
        os.chdir(self.tmp)
        code, res, _ = self.up()
        self.assertEqual(code, 1)
        self.assertIn("keystand-py init", res[0]["error"])

    def test_order_reuse_then_mint_and_needs_human_continues(self):
        self.project({"stores": ["env"], "sites": {"openai": {}, "groq": {}, "exa": {}, "tavily": {}}})
        script = {"openai": {"reuse": ok("reused", "openai", "OPENAI_API_KEY")},
                  "groq": {"mint": (200, ok("minted", "groq", "GROQ_API_KEY"))},
                  "exa": {"mint": (504, {"error": "The extension didn't answer. Is Chrome open with Keystand installed?"})},
                  "tavily": {"mint": (200, ok("minted", "tavily", "TAVILY_API_KEY"))}}
        with FakeHelper(script) as h:
            kg.PORT = h.port
            code, res, _ = self.up()
        self.assertEqual(code, 2)
        self.assertEqual([r["site"] for r in res], ["openai", "groq", "exa", "tavily"])
        self.assertEqual([r["status"] for r in res], ["ok", "ok", "needs_human", "ok"])
        self.assertTrue(all(r["schema"] == "keystand.result/1" for r in res))
        seq = [(r["site"], bool(r.get("reuse_only"))) for r in h.reqs]
        self.assertEqual(seq, [("openai", True), ("groq", True), ("exa", True), ("tavily", True),
                               ("groq", False), ("exa", False), ("tavily", False)])
        self.assertTrue(all(r["env"].endswith("/app/.env") and r["cwd"].endswith("/app") for r in h.reqs))
        self.assertEqual(h.reqs[0]["var"], "OPENAI_API_KEY")

    def test_readiness_gate_blocks_every_mint(self):
        self.project({"stores": ["env"], "sites": {"openai": {}, "groq": {"stores": ["env", "op"]}}},
                     gcfg={"default": ["env", "op"]})
        Fakes.scenario({"op": {"mode": "locked"}})
        script = {"openai": {"mint": (200, ok("minted", "openai", "OPENAI_API_KEY"))},
                  "groq": {"mint": (200, ok("minted", "groq", "GROQ_API_KEY"))}}
        with FakeHelper(script) as h:
            kg.PORT = h.port
            code, res, _ = self.up()
        self.assertEqual(code, 2)
        self.assertFalse([r for r in h.reqs if not r.get("reuse_only")])   # nothing minted
        self.assertTrue(all("op" in r["human"]["action"] for r in res))

    def test_exit_codes(self):
        cases = ((ok("reused", "openai", "OPENAI_API_KEY"), 0),
                 (F.result("partial", action="reused", site="openai", var="OPENAI_API_KEY",
                           pending=[{"store": "op", "error": "locked", "message": "op: locked"}]), 3),
                 (F.result("error", site="openai", error="boom"), 1))
        root = self.project({"sites": {"openai": {}}})
        for res_, want in cases:
            with FakeHelper({"openai": {"reuse": res_}}) as h:
                kg.PORT = h.port
                code, res, _ = self.up()
            self.assertEqual((code, res[0]["status"]), (want, res_["status"]))
        self.assertTrue(root.exists())

    def test_new_skips_reuse(self):
        self.project({"sites": {"openai": {"var": "OPENAI_KEY"}}})
        with FakeHelper({"openai": {"mint": (200, ok("minted", "openai", "OPENAI_KEY"))}}) as h:
            kg.PORT = h.port
            code, _, _ = self.up(new=True)
        self.assertEqual(code, 0)
        self.assertEqual([(r.get("reuse_only"), r["new"], r["var"]) for r in h.reqs], [(None, True, "OPENAI_KEY")])

    def test_helper_down(self):
        self.project({"sites": {"openai": {}, "groq": {}}})
        code, res, _ = self.up()
        self.assertEqual(code, 2)
        self.assertTrue(all("keystand-py serve" in r["human"]["action"] for r in res))

    def test_text_output_and_run_command(self):
        root = self.project({"stores": ["env"], "sites": {"openai": {}}})
        (root / "package.json").write_text(json.dumps({"scripts": {"start": "node app.js"}}))
        with FakeHelper({"openai": {"reuse": ok("reused", "openai", "OPENAI_API_KEY")}}) as h:
            kg.PORT = h.port
            code, out, _ = self.up(json=False)
        self.assertEqual(code, 0)
        self.assertIn("openai", out)
        self.assertIn("reused", out)
        self.assertIn("Run your app: npm start", out)

    def test_dry_run_contacts_nothing(self):
        self.project({"stores": ["env"], "sites": {"openai": {}, "nosuchsite": {}}})
        def boom(*a, **k):
            raise AssertionError("dry run contacted the helper")
        kg.call = boom
        code, rep, _ = self.up(dry_run=True)
        self.assertEqual(rep["cmd"], "up")
        self.assertEqual([s["site"] for s in rep["sites"]], ["openai", "nosuchsite"])
        self.assertEqual(rep["sites"][0]["delivery"]["targets"][1]["store"], "env")
        self.assertEqual((code, rep["status"]), (1, "error"))                # no recipe for nosuchsite
        self.assertIn("command", rep["run"])


class FlowReuseOnlyTest(Base):
    def test_reuse_only_never_mints(self):
        proj = self.tmp / "p"
        proj.mkdir()
        subprocess.run(["git", "init", "-q", str(proj)], check=True)
        fl = F.Flow(self.home, Path(self.home) / "ledger.json", env={})
        called = []
        r = fl.get("example", var="EXAMPLE_API_KEY", env_file=proj / ".env", reuse_only=True,
                   mint=lambda label: called.append(1))
        self.assertEqual((r["status"], r["action"], called), ("needs_human", "mint_needed", []))
        key = "ex_" + "k7" * 20
        r = fl.get("example", var="EXAMPLE_API_KEY", env_file=proj / ".env", mint=lambda label: {"key": key})
        self.assertEqual(r["action"], "minted")
        r = fl.get("example", var="EXAMPLE_API_KEY", env_file=proj / ".env", reuse_only=True)
        self.assertEqual((r["status"], r["action"]), ("ok", "reused"))
        self.assertNotIn(key, json.dumps(r))


if __name__ == "__main__":
    unittest.main()
