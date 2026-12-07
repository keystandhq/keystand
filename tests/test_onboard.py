"""Repo/folder onboarding (docs/onboarding-init.md): detection per project type, the recommendation rules, the
run-script wiring diffs, coverage, `init --store/--wiring/--apply-wiring`, and `copy` / `copy --migrate` through the
fake store CLIs. No browser, no real vault, no real key (placeholders only), never the real ~/.keystand."""
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path

from _kg import FIXTURES, Fakes, fresh_home, kg

from kgstores import config as C
from kgstores import onboard as O
from kgstores import project as P
from kgstores.base import Secret

REPOS = FIXTURES / "repos"
A = "exampleplaceholder" + "A1" * 12   # fake values only
B = "exampleplaceholder" + "B2" * 12
DOPPLER = {"default": ["env", "doppler"], "stores": {"doppler": {"project": "p", "config": "dev"},
                                                    "op": {"vault": "Keystand"}}}


def run(fn, **kw):
    out, err = io.StringIO(), io.StringIO()
    old = sys.stdin
    sys.stdin = io.StringIO("")   # not a TTY
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = fn(types.SimpleNamespace(**kw))
    finally:
        sys.stdin = old
    return code, out.getvalue(), err.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()
        self._rec = C.platform_recovery
        C.platform_recovery = lambda: "keychain"
        self.tmp = Path(tempfile.mkdtemp(prefix="keystand-onboard-", dir=self.home))
        self.cwd = os.getcwd()

    def tearDown(self):
        C.platform_recovery = self._rec
        os.chdir(self.cwd)

    def gcfg(self, data):
        (Path(self.home) / "config.json").write_text(json.dumps({"version": 1, "install_salt": "ab" * 16, **data}))

    def repo(self, name):
        d = self.tmp / name
        shutil.copytree(REPOS / name, d)
        subprocess.run(["git", "init", "-q", str(d)], check=True)
        return d.resolve()

    def det(self, root):
        return O.detect(root, P.scan(root))

    def init(self, root, **kw):
        a = dict(path=str(root), yes=False, json=True, store=None, wiring=None, apply_wiring=False)
        a.update(kw)
        code, out, err = run(kg.cmd_init, **a)
        return code, (json.loads(out) if a["json"] and out.strip().startswith("{") else out), err


class DetectTest(Base):
    def test_next(self):
        d = self.det(self.repo("nodeapp"))
        self.assertEqual(d["kinds"], ["node", "next"])
        self.assertEqual([r["kind"] for r in d["readers"]], ["next", "process.env", "import.meta.env"])
        self.assertEqual([m["kind"] for m in d["mechanisms"]], ["doppler"])
        self.assertIn("OPENAI_API_KEY", d["names"]["code"])
        self.assertIn("GROQ_API_KEY", d["names"]["templates"])
        self.assertEqual(d["names"]["env"], [])

    def test_vite(self):
        d = self.det(self.repo("viteapp"))
        self.assertEqual(d["kinds"], ["node", "vite"])
        self.assertEqual([r["kind"] for r in d["readers"]], ["vite", "import.meta.env"])
        self.assertEqual(d["names"]["code"], ["VITE_API_URL", "VITE_MAPBOX_TOKEN"])

    def test_node_dotenv(self):
        root = self.repo("dotenvapp")
        (root / ".env").write_text(f"OPENAI_API_KEY={A}\n")
        d = self.det(root)
        self.assertEqual([r["kind"] for r in d["readers"]], ["dotenv", "process.env"])
        self.assertEqual(d["mechanisms"], [{"kind": "env-file", "why": ".env"}])
        self.assertEqual(d["names"]["env"], ["OPENAI_API_KEY"])
        self.assertEqual(d["scripts"]["Makefile"], [".PHONY", "dev", "test"])
        self.assertNotIn(A, json.dumps(d))

    def test_python(self):
        d = self.det(self.repo("pyapp"))
        self.assertIn("python", d["kinds"])
        self.assertEqual([r["kind"] for r in d["readers"]], ["python-dotenv", "os.environ"])
        self.assertIn("gh-secret", [m["kind"] for m in d["mechanisms"]])

    def test_flutter(self):
        d = self.det(self.repo("flutterapp"))
        self.assertEqual(d["kinds"], ["flutter"])
        self.assertTrue(d["client"])
        self.assertEqual([r["kind"] for r in d["readers"]], ["flutter_dotenv", "dart-define"])
        self.assertEqual(d["names"]["code"], ["MAPS_API_KEY", "SENTRY_DSN"])

    def test_monorepo(self):
        root = self.repo("monorepo")
        d = self.det(root)
        self.assertEqual(d["apps"], ["apps/api", "apps/web"])
        # init with no path, inside an app: that app; a .keystand.json there makes it the project for every command
        self.assertEqual(O.init_root(root / "apps" / "web" / "src"), root / "apps" / "web")
        self.assertEqual(C.project_root(root / "apps" / "web" / "src"), root)
        (root / "apps" / "web" / ".keystand.json").write_text("{}")
        self.assertEqual(C.project_root(root / "apps" / "web" / "src"), root / "apps" / "web")
        self.assertEqual(C.project_root(root / "apps" / "api"), root)
        self.assertEqual(O.init_root(root), root)

    def test_other_mechanisms(self):
        root = self.repo("dotenvapp")
        (root / "docker-compose.yml").write_text("services:\n  web:\n    env_file:\n      - .env\n")
        (root / "fly.toml").write_text('app = "dotenvapp"\n')
        (root / "lib.js").write_text("const c = new SecretsManagerClient({});\n")
        kinds = [m["kind"] for m in self.det(root)["mechanisms"]]
        self.assertEqual(kinds, ["aws-sm", "fly", "docker-compose"])


class RecommendTest(Base):
    def test_only_env_doppler_first(self):
        root = self.repo("dotenvapp")
        (root / ".env").write_text(f"OPENAI_API_KEY={A}\n")
        d = self.det(root)
        r = O.recommend(d, {"op": {"ready": False}})
        self.assertEqual((r["store"], r["wiring"]), ("doppler", "runner"))
        self.assertEqual([x["store"] for x in r["alternatives"]], ["infisical"])
        r = O.recommend(d, {"op": {"ready": True}})
        self.assertEqual([x["store"] for x in r["alternatives"]], ["op", "infisical"])

    def test_flutter_keeps_env_and_warns(self):
        r = O.recommend(self.det(self.repo("flutterapp")), {})
        self.assertEqual((r["store"], r["wiring"]), ("env", "env"))
        self.assertIn("public", r["warnings"][0])
        self.assertEqual(r["alternatives"][0]["store"], "doppler")

    def test_vault_in_use_is_kept(self):
        r = O.recommend(self.det(self.repo("nodeapp")), {})
        self.assertEqual((r["store"], r["wiring"]), ("doppler", "runner"))
        root = self.repo("oprepo")
        self.assertEqual(O.recommend(self.det(root), {})["store"], "op")

    def test_runtime_vault_and_hosting(self):
        root = self.repo("viteapp")
        (root / "vercel.json").write_text('{"name": "viteapp"}')
        (root / "src" / "aws.ts").write_text("new SecretsManagerClient({})\n")
        r = O.recommend(self.det(root), {})
        self.assertEqual((r["store"], r["wiring"]), ("aws-sm", "none"))
        self.assertEqual([x["store"] for x in r["deploy"]], ["vercel"])
        self.assertTrue(any("VITE_MAPBOX_TOKEN" in w for w in r["warnings"]))   # bundled into the browser build


class WiringTest(Base):
    def test_package_dev_wrapped_start_left(self):
        text = '{\n  "scripts": {\n    "dev": "next dev",\n    "start": "next start"\n  }\n}\n'
        new, ch, sk = O.wire_package(text, O.RUNNERS["doppler"], "npm")
        self.assertEqual(json.loads(new)["scripts"], {"dev": "doppler run -- next dev", "start": "next start"})
        self.assertEqual(ch, [{"file": "package.json", "what": "scripts.dev"}])
        self.assertEqual(O.wire_package(new, O.RUNNERS["doppler"], "npm")[0], new)   # idempotent

    def test_package_start_local(self):
        text = '{\n  "scripts": {\n    "start": "node index.js"\n  }\n}\n'
        new, ch, _ = O.wire_package(text, O.RUNNERS["op"], "pnpm")
        self.assertEqual(json.loads(new)["scripts"]["start:local"], "op run --env-file=.env.tpl -- pnpm start")
        self.assertEqual(json.loads(new)["scripts"]["start"], "node index.js")
        self.assertEqual(ch[0]["what"], "scripts.start:local")

    def test_inline_values_skipped(self):
        text = json.dumps({"scripts": {"dev": f"OPENAI_API_KEY={A} next dev"}})
        new, ch, sk = O.wire_package(text, O.RUNNERS["doppler"], "npm")
        self.assertEqual((new, ch), (text, []))
        self.assertEqual(sk[0]["what"], "scripts.dev")
        self.assertNotIn(A, json.dumps(sk))

    def test_makefile_and_procfile(self):
        mk = ".PHONY: dev\n\ndev:\n\t@node index.js\n\t$(MAKE) other\n\nbuild:\n\tnode build.js\n"
        new, ch, _ = O.wire_makefile(mk, O.RUNNERS["infisical"])
        self.assertIn("\t@infisical run -- node index.js\n\t$(MAKE) other\n", new)
        self.assertIn("\tnode build.js", new)
        self.assertEqual(ch, [{"file": "Makefile", "what": "dev"}])
        new, ch, _ = O.wire_procfile("web: node index.js\nworker: node w.js\n", O.RUNNERS["doppler"])
        self.assertEqual(new, "web: doppler run -- node index.js\nworker: doppler run -- node w.js\n")

    def test_env_tpl_references_only(self):
        entries = [{"id": "a" * 12, "status": "active", "var": "OPENAI_API_KEY", "createdAt": "2026-12-01",
                    "pointers": [{"store": "op", "loc": "abc123", "scope": {"vault": "Keystand"}, "name": "OPENAI_API_KEY"}]}]
        new, added = O.env_tpl("", ["GROQ_API_KEY", "OPENAI_API_KEY"], entries)
        self.assertIn("OPENAI_API_KEY=op://Keystand/abc123/credential", new)
        self.assertIn("# GROQ_API_KEY=  (not in 1Password yet: keystand copy GROQ_API_KEY --from env --to op)", new)
        again, more = O.env_tpl(new, ["GROQ_API_KEY", "OPENAI_API_KEY"], entries)
        self.assertEqual((again, more), (new, []))   # existing lines kept, nothing added twice

    def test_coverage(self):
        root = self.repo("dotenvapp")
        (root / ".env").write_text(f"OPENAI_API_KEY={A}\nGROQ_API_KEY={B}\n")
        d = self.det(root)
        entries = [{"id": "a" * 12, "status": "active", "var": "OPENAI_API_KEY",
                    "pointers": [{"store": "doppler", "loc": "doppler:p/dev/OPENAI_API_KEY", "name": "OPENAI_API_KEY"}]}]
        cov = O.coverage(d, "doppler", "runner", entries)
        self.assertEqual(cov["provided"], {"OPENAI_API_KEY": "doppler", "GROQ_API_KEY": "env"})
        self.assertEqual((cov["copy"], cov["gaps"]), (["GROQ_API_KEY"], ["DATABASE_URL"]))
        cov = O.coverage(d, "env", "env", entries)
        self.assertEqual(cov["gaps"], ["DATABASE_URL"])


class InitOnboardTest(Base):
    def test_json_shape_and_suggestion_only(self):
        root = self.repo("dotenvapp")
        before = (root / "package.json").read_text()
        code, plan, _ = self.init(root)
        self.assertEqual(code, 2)   # .keystand.json not confirmed
        ob = plan["onboard"]
        self.assertEqual(set(ob), {"detected", "recommendation", "chosen", "wiring", "coverage", "steps"})
        self.assertEqual(ob["recommendation"]["store"], "doppler")
        self.assertEqual(ob["wiring"]["applied"], False)
        self.assertIn("+    \"start:local\": \"doppler run -- npm start\",", ob["wiring"]["diff"])
        self.assertTrue(all(set(s) == {"do", "command"} for s in ob["steps"]))
        self.assertEqual((root / "package.json").read_text(), before)   # a suggestion: nothing changed

    def test_store_must_be_enabled(self):
        root = self.repo("dotenvapp")
        code, res, _ = self.init(root, store="doppler")
        self.assertEqual((code, res["status"]), (2, "needs_human"))
        self.assertFalse((root / ".keystand.json").exists())

    def test_apply_wiring_needs_ready_store(self):
        self.gcfg({"default": ["env", "doppler"]})   # enabled, but no project/config: not ready
        root = self.repo("dotenvapp")
        before = (root / "package.json").read_text()
        code, plan, _ = self.init(root, store="doppler", apply_wiring=True, yes=True)
        self.assertEqual(code, 2)
        self.assertFalse(plan["onboard"]["wiring"]["applied"])
        self.assertEqual((root / "package.json").read_text(), before)

    def test_apply_wiring(self):
        self.gcfg(DOPPLER)
        root = self.repo("dotenvapp")
        code, plan, _ = self.init(root, store="doppler", apply_wiring=True, yes=True)
        self.assertEqual(code, 0)
        self.assertEqual(plan["onboard"]["wiring"]["written"], ["package.json", "Makefile", "README.md"])
        self.assertEqual(json.loads((root / ".keystand.json").read_text())["stores"], ["doppler"])
        self.assertIn("doppler run -- node index.js", (root / "Makefile").read_text())
        self.assertIn("## Secrets", (root / "README.md").read_text())
        self.assertEqual((root / "index.js").read_text(), (REPOS / "dotenvapp" / "index.js").read_text())
        code, plan, _ = self.init(root, store="doppler", apply_wiring=True, yes=True)   # idempotent
        self.assertEqual((code, plan["onboard"]["wiring"]["changes"]), (0, []))

    def test_env_wiring_keeps_env(self):
        self.gcfg(DOPPLER)
        root = self.repo("dotenvapp")
        code, plan, _ = self.init(root, store="doppler", wiring="env", yes=True)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads((root / ".keystand.json").read_text())["stores"], ["doppler", "env"])
        self.assertEqual(plan["onboard"]["wiring"]["changes"], [])

    def test_op_env_tpl(self):
        self.gcfg(DOPPLER)
        root = self.repo("dotenvapp")
        code, plan, _ = self.init(root, store="op", apply_wiring=True, yes=True)
        self.assertEqual(code, 0)
        tpl = (root / ".env.tpl").read_text()
        self.assertIn("# OPENAI_API_KEY=  (not in 1Password yet", tpl)
        self.assertIn("op run --env-file=.env.tpl -- npm start", (root / "package.json").read_text())


class CopyTest(Base):
    def setUp(self):
        super().setUp()
        self.gcfg({**DOPPLER, "stores": {**DOPPLER["stores"], "gh-secret": {"repo": "example-owner/app"}}})
        self.root = self.repo("dotenvapp")
        (self.root / ".gitignore").write_text(".env\n")
        (self.root / ".env").write_text(f"OPENAI_API_KEY={A}\nGROQ_API_KEY={B}\nPORT=3000\n")
        os.chdir(self.root)
        r = kg.flow().import_key("openai", Secret(A), var="OPENAI_API_KEY", start=str(self.root),
                                 env_file=self.root / ".env")
        self.assertEqual(r["status"], "ok")

    def copy(self, ref=None, **kw):
        a = dict(ref=ref, all=False, source="env", to="doppler", migrate=False, include_untracked=False, site=None,
                 yes=False, json=True)
        a.update(kw)
        code, out, err = run(kg.cmd_copy, **a)
        for v in (A, B):
            self.assertNotIn(v, out + err)
        return code, json.loads(out) if a["json"] else out

    def ledger(self, site):
        return next(e for e in kg.load_ledger() if e["site"] == site)

    def test_plan_is_a_dry_run(self):
        code, res = self.copy(all=True)
        self.assertEqual((code, res["status"], res["dry_run"]), (2, "needs_human", True))
        self.assertEqual([(i["var"], i["tracked"], i["action"]) for i in res["items"]],
                         [("OPENAI_API_KEY", True, "copy"), ("GROQ_API_KEY", False, "import")])
        self.assertEqual(res["skipped"][0]["var"], "PORT")
        self.assertEqual(Fakes.store("doppler"), {})
        self.assertEqual(set(res), {"schema", "status", "from", "to", "migrate", "dry_run", "items", "skipped",
                                    "notes", "human", "exit"})
        self.assertNotIn("sha", json.dumps(res["items"]))

    def test_copy_tracked_untracked_needs_confirmation(self):
        code, res = self.copy(all=True, yes=True)
        self.assertEqual(code, 2)
        self.assertEqual([i["result"] for i in res["items"]], ["copied", "needs-confirm"])
        self.assertEqual(Fakes.store("doppler")["p/dev/OPENAI_API_KEY"], A)
        self.assertNotIn("p/dev/GROQ_API_KEY", Fakes.store("doppler"))
        e = self.ledger("openai")
        self.assertIn("doppler", [p["store"] for p in e["pointers"]])
        self.assertEqual(e["history"][-1]["event"], "delivered")
        self.assertIn("KEYSTAND_META__OPENAI_API_KEY", " ".join(Fakes.store("doppler")))   # vault facts

    def test_untracked_import_and_migrate(self):
        code, res = self.copy(all=True, yes=True, include_untracked=True, migrate=True)
        self.assertEqual(code, 0, res)
        self.assertEqual([(i["result"], i["verified"], i["removed"]) for i in res["items"]],
                         [("copied", "value", True), ("imported", "value", True)])
        self.assertEqual((self.root / ".env").read_text(), "PORT=3000\n")
        g = self.ledger("groq")
        self.assertEqual((g["source"], g["history"][0]["event"]), ("import", "imported"))
        self.assertEqual(sorted(p["store"] for p in g["pointers"]), ["doppler", "keychain"])

    def test_migrate_leaves_a_changed_env_line(self):
        code, res = self.copy("OPENAI_API_KEY", yes=True)
        self.assertEqual(code, 0)
        (self.root / ".env").write_text(f"OPENAI_API_KEY={B}\nPORT=3000\n")   # someone changed it since
        code, res = self.copy("OPENAI_API_KEY", yes=True, migrate=True)   # now an untracked value: needs a human
        self.assertEqual((code, res["items"][0]["result"]), (2, "needs-confirm"))
        self.assertEqual((self.root / ".env").read_text(), f"OPENAI_API_KEY={B}\nPORT=3000\n")
        self.assertEqual(Fakes.store("doppler")["p/dev/OPENAI_API_KEY"], A)   # the copy already made stays

    def test_write_only_target_source_left(self):
        code, res = self.copy("OPENAI_API_KEY", to="gh-secret", yes=True, migrate=True)
        self.assertEqual(res["items"][0]["removed"], False)
        self.assertIn(f"OPENAI_API_KEY={A}", (self.root / ".env").read_text())

    def test_doppler_to_op_migrate(self):
        self.copy("OPENAI_API_KEY", yes=True)
        code, res = self.copy("OPENAI_API_KEY", source="doppler", to="op", yes=True, migrate=True)
        self.assertEqual(code, 0, res)
        self.assertEqual((res["items"][0]["verified"], res["items"][0]["removed"]), ("value", True))
        self.assertEqual([k for k in Fakes.store("doppler") if "OPENAI" in k], [])
        items = list(Fakes.store("op")["items"].values())
        self.assertEqual(len(items), 1)
        self.assertIn("keystand", items[0]["tags"])
        self.assertEqual(sorted(p["store"] for p in self.ledger("openai")["pointers"]), ["keychain", "op"])

    def test_recovery_store_never_a_migrate_source(self):
        code, res = self.copy(all=True, source="keychain", migrate=True)
        self.assertEqual((code, res["status"]), (1, "error"))

    def test_untracked_without_site(self):
        (self.root / ".env").write_text(f"MYSTERY_TOKEN={B}\n")
        code, res = self.copy("MYSTERY_TOKEN", yes=True, include_untracked=True)
        self.assertEqual(res["items"], [])
        self.assertIn("--site", res["skipped"][0]["why"])
        code, res = self.copy("MYSTERY_TOKEN", yes=True, include_untracked=True, site="groq")
        self.assertEqual(res["items"][0]["result"], "imported")


if __name__ == "__main__":
    unittest.main()
