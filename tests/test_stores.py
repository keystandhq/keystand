"""Stores (kgstores/stores.py and the detect/list half of every store class): detection, listing against the fake
CLIs / fake REST, certainty matching, digests, after-update actions, and the argv opt-in for netlify."""
import datetime
import hashlib
import json
import uuid
from pathlib import Path

import unittest

from _kg import Fakes, fresh_home, kg  # noqa: F401

import kgstores
from kgstores import flow as F
from kgstores import stores as H
from kgstores import project as P
from kgstores.base import KeyCtx, Secret, StoreError

from test_store_contract import FakeRest, render_handler

KEY = "kgt_" + uuid.uuid4().hex + "Zq9" + uuid.uuid4().hex[:8]


def ctx(value=KEY, var="EXAMPLE_API_KEY"):
    sha = Secret(value).sha256()
    return KeyCtx(key_id=sha[:12], site="example", var=var, sha256=sha)


def entry(value=KEY, created=None, **kw):
    sha = Secret(value).sha256()
    return {"id": sha[:12], "site": "example", "status": "active", "sha256": sha, "var": "EXAMPLE_API_KEY",
            "createdAt": created or F.now(), "pointers": [], "pending": [], "v": 2, **kw}


def write(root: Path, rel, text):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)
    return p


class DetectTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(fresh_home())
        self.root = self.home / "repo"
        self.root.mkdir()

    def test_table_rules(self):
        r = self.root
        write(r, "supabase/config.toml", 'project_id = "local"\n')
        write(r, "supabase/.temp/project-ref", "abcdefghijklmnopqrst\n")
        write(r, "fly.toml", 'app = "my-app"\n')
        write(r, "firebase.json", '{"functions": {"source": "functions"}}')
        write(r, ".firebaserc", '{"projects": {"default": "fb-proj"}}')
        write(r, "railway.json", "{}")
        write(r, "render.yaml", "services:\n  - type: web\n    name: api\n")
        write(r, "netlify.toml", "[build]\n")
        write(r, "wrangler.jsonc", '// c\n{"name": "edge-worker"}\n')
        write(r, ".vercel/project.json", '{"projectName": "webapp"}')
        got = {d["store"]: d for d in H.detect_table(r)}
        self.assertEqual(got["supabase"]["opts"], {"project_ref": "abcdefghijklmnopqrst"})
        self.assertEqual(got["fly"]["opts"], {"app": "my-app"})
        self.assertEqual(got["firebase"]["opts"], {"project": "fb-proj"})
        self.assertEqual(got["wrangler"]["opts"], {"worker": "edge-worker"})
        self.assertEqual(got["vercel"]["opts"], {"project": "webapp"})
        for h in ("railway", "render", "netlify"):
            self.assertIn(h, got)

    def test_supabase_functions_dir_without_link(self):
        write(self.root, "supabase/functions/hello/index.ts", "Deno.env.get('X')\n")
        got = {d["store"]: d for d in H.detect_table(self.root)}
        self.assertEqual(got["supabase"]["opts"], {})   # not linked: no project ref

    def test_bad_option_values_are_dropped(self):
        write(self.root, "fly.toml", 'app = "../../etc"\n')
        write(self.root, "supabase/config.toml", "")
        write(self.root, "supabase/.temp/project-ref", "not a ref; rm -rf\n")
        got = {d["store"]: d for d in H.detect_table(self.root)}
        self.assertEqual(got["fly"]["opts"], {})
        self.assertEqual(got["supabase"]["opts"], {})

    def test_github_env_and_dependabot(self):
        write(self.root, ".github/workflows/ci.yml", "jobs:\n  deploy:\n    environment: production\n    steps:\n"
              "      - run: x\n        env:\n          K: ${{ secrets.EXAMPLE_API_KEY }}\n")
        write(self.root, ".github/dependabot.yml", "registries:\n  npm:\n    token: ${{secrets.NPM_REG_TOKEN}}\n")
        rows = H.detect_github(self.root, "me/app")
        opts = [r["opts"] for r in rows]
        self.assertIn({"repo": "me/app"}, opts)
        self.assertIn({"repo": "me/app", "env": "production"}, opts)
        self.assertIn({"repo": "me/app", "app": "dependabot"}, opts)
        dep = next(r for r in rows if r["opts"].get("app"))
        self.assertEqual(dep["names"], ["NPM_REG_TOKEN"])

    def test_compose_and_aws_hints(self):
        write(self.root, "docker-compose.yml", "services:\n  web:\n    env_file:\n      - .env.web\n")
        write(self.root, "serverless.yml", "provider:\n  environment:\n    K: ${ssm:/app/key}\n")
        rows = {r["store"]: r for r in H.detect_misc(self.root)}
        self.assertEqual(rows["env"]["files"], [".env.web"])
        self.assertTrue(rows["aws-sm"]["hint_only"])
        self.assertIn("ssm", rows["aws-sm"]["why"])

    def test_init_markers_include_new_holders(self):
        write(self.root, "supabase/config.toml", "")
        write(self.root, "firebase.json", "{}")
        sc = P.scan(self.root)
        self.assertIn("supabase", sc["markers"])
        self.assertIn("firebase", sc["markers"])

    def test_detect_merges_markers(self):
        write(self.root, "fly.toml", 'app = "a1"\n')
        write(self.root, ".env", "EXAMPLE_API_KEY=x\n")
        rows = H.detect(self.root, repo="me/app")
        names = [r["store"] for r in rows]
        self.assertEqual(names.count("fly"), 1)
        self.assertIn("env", names)


class ListTest(unittest.TestCase):
    def setUp(self):
        self.home = fresh_home()

    def make(self, name, opts, env=None):
        return kgstores.make(name, opts, env=env or {}, home=self.home)

    def test_gh_env_and_dependabot_are_separate_places(self):
        s = self.make("gh-secret", {"repo": "me/app"})
        s.store(ctx(), Secret(KEY))
        e = self.make("gh-secret", {"repo": "me/app", "env": "production"})
        pe = e.store(ctx(), Secret(KEY))
        d = self.make("gh-secret", {"repo": "me/app", "app": "dependabot"})
        pd = d.store(ctx(), Secret(KEY))
        self.assertEqual(pe["scope"], {"repo": "me/app", "env": "production"})
        self.assertEqual(pd["scope"], {"repo": "me/app", "app": "dependabot"})
        self.assertNotEqual(pe["loc"], pd["loc"])
        self.assertEqual([r["name"] for r in e.list_held()], ["EXAMPLE_API_KEY"])
        self.assertTrue(e.list_held()[0]["updated"])
        self.assertIn(["--app", "dependabot"], [c["argv"][-2:] for c in Fakes.calls("gh")])
        with self.assertRaises(StoreError):
            self.make("gh-secret", {"repo": "me/app", "app": "pages"}).target()
        self.assertEqual(d.delete(pd, ctx()), "deleted")
        self.assertEqual([r["name"] for r in e.list_held()], ["EXAMPLE_API_KEY"])   # env-level one untouched

    def test_fly_list_and_redeploy(self):
        s = self.make("fly", {"app": "app1"})
        p = s.store(ctx(), Secret(KEY))
        rows = s.list_held()
        self.assertEqual(rows[0]["name"], "EXAMPLE_API_KEY")
        self.assertTrue(rows[0]["updated"])
        a = s.after_update(p)
        self.assertEqual((a["kind"], a["command"], a["can_redeploy"]), ("redeploy", "fly secrets deploy -a app1", True))
        self.assertEqual(s.redeploy(p), "deployed")
        self.assertEqual(Fakes.calls("fly")[-1]["argv"][:2], ["secrets", "deploy"])

    def test_supabase_env_file_not_argv_and_digest(self):
        s = self.make("supabase", {"project_ref": "abcdefghijklmnopqrst"})
        s.store(ctx(), Secret(KEY))
        for c in Fakes.calls("supabase"):
            self.assertNotIn(KEY, " ".join(c["argv"]))
            self.assertNotIn(KEY, c["stdin"])
        self.assertEqual(list((Path(self.home) / "run").iterdir()), [])   # temp file gone
        rows = s.list_held()
        self.assertEqual(rows[0]["name"], "EXAMPLE_API_KEY")
        self.assertEqual(s.digest(Secret(KEY)), hashlib.sha256(KEY.encode()).hexdigest())
        self.assertTrue(s.digest_verified)   # verified live with a known value (kgstores/supabase.py)
        e = entry()
        self.assertEqual(H.certainty(s, rows[0], e, None, lambda x: Secret(KEY)), "digest")
        self.assertEqual(H.certainty(s, rows[0], e, None, lambda x: Secret(KEY + "x")), "none")
        try:   # an unverified scheme never claims a digest match
            type(s).digest_verified = False
            self.assertNotEqual(H.certainty(s, rows[0], e, None, lambda x: Secret(KEY)), "digest")
        finally:
            type(s).digest_verified = True
        self.assertEqual(s.after_update()["kind"], "none")

    def test_supabase_refuses_quote_and_reserved_names(self):
        s = self.make("supabase", {"project_ref": "abcdefghijklmnopqrst"})
        with self.assertRaises(StoreError):
            s.store(ctx(), Secret("abc'def-123456789"))
        with self.assertRaises(StoreError):
            s.store(ctx(var="SUPABASE_URL"), Secret(KEY))

    def test_firebase_value_listing(self):
        s = self.make("firebase", {"project": "fbp"})
        s.store(ctx(), Secret(KEY))
        h = self.make("firebase", {"project": "fbp", "_names": ["EXAMPLE_API_KEY", "MISSING_KEY"]})
        rows = h.list_held()
        self.assertEqual([r["name"] for r in rows], ["EXAMPLE_API_KEY"])
        self.assertEqual(H.certainty(h, rows[0], entry()), "fingerprint")
        self.assertEqual(H.certainty(h, rows[0], entry("another-key-1234567890abcdef")), "none")
        self.assertEqual(h.after_update()["command"], "firebase deploy --only functions --project fbp")

    def test_railway_and_render_value_listing(self):
        r = self.make("railway", {"service": "web"})
        r.store(ctx(), Secret(KEY))
        rows = r.list_held()
        self.assertEqual(H.certainty(r, rows[0], entry()), "fingerprint")
        self.assertTrue(any("--skip-deploys" in c["argv"] for c in Fakes.calls("railway")))
        rest = FakeRest(render_handler)
        try:
            d = self.make("render", {"service_id": "srv-1", "api": rest.url}, env={"RENDER_API_KEY": "tok"})
            d.store(ctx(), Secret(KEY))
            rows = d.list_held()
            self.assertEqual(H.certainty(d, rows[0], entry()), "fingerprint")
            self.assertFalse(any(KEY in q["path"] for q in rest.requests))
        finally:
            rest.close()

    def test_netlify_needs_argv_opt_in(self):
        s = self.make("netlify", {})
        with self.assertRaises(StoreError) as c:
            s.store(ctx(), Secret(KEY))
        self.assertEqual(c.exception.kind, "refused")
        self.assertEqual(Fakes.calls("netlify"), [])
        ok = self.make("netlify", {"_allow_argv": True})
        ok.store(ctx(), Secret(KEY))
        rows = ok.list_held()
        self.assertEqual(H.certainty(ok, rows[0], entry()), "fingerprint")

    def test_wrangler_names_only(self):
        s = self.make("wrangler", {"worker": "w"})
        s.store(ctx(), Secret(KEY))
        self.assertEqual(s.list_held(), [{"name": "EXAMPLE_API_KEY"}])
        self.assertEqual(s.list_by, "name")

    def test_env_listing(self):
        proj = Path(self.home) / "p"
        proj.mkdir()
        (proj / ".env").write_text(f"EXAMPLE_API_KEY={KEY}\nOTHER=1\n")
        (proj / ".env.example").write_text("EXAMPLE_API_KEY=\n")
        s = self.make("env", {"_root": str(proj)})
        rows = s.list_held()
        self.assertEqual({(r["name"], r["file"]) for r in rows}, {("EXAMPLE_API_KEY", ".env"), ("OTHER", ".env")})
        row = next(r for r in rows if r["name"] == "EXAMPLE_API_KEY")
        self.assertEqual(H.certainty(s, row, entry()), "fingerprint")
        self.assertEqual(s.after_update()["kind"], "restart")

    def test_every_holder_declares_after(self):
        for n, cls in kgstores.STORES.items():
            self.assertIn(cls.after, ("none", "restart", "redeploy", "reload"), n)
            self.assertIn(cls.list_by, (None, "value", "digest", "date", "name"), n)


class CertaintyTest(unittest.TestCase):
    class Fake:
        list_by = "date"
        digest_verified = False

    def test_delivery_name_date_none(self):
        t0 = datetime.datetime(2026, 12, 1, 12, 0, tzinfo=datetime.timezone.utc)
        e = entry(created=t0.isoformat())
        ptr = {"store": "gh-secret", "loc": "gh:me/app:EXAMPLE_API_KEY", "at": t0.isoformat()}
        row = {"name": "EXAMPLE_API_KEY", "updated": (t0 + datetime.timedelta(seconds=30)).isoformat()}
        h = self.Fake()
        self.assertEqual(H.certainty(h, row, e, ptr), "delivery")
        later = {**row, "updated": (t0 + datetime.timedelta(hours=1)).isoformat()}
        self.assertEqual(H.certainty(h, later, e, ptr), "none")       # someone changed it after us
        self.assertEqual(H.certainty(h, row, e, None), "name+date")    # no pointer, but written right then
        self.assertEqual(H.certainty(h, later, e, None), "none")
        self.assertEqual(H.certainty(h, {"name": "X"}, e, ptr), "delivery")   # store shows no date
        self.assertTrue(H.confirmed("delivery") and not H.confirmed("name+date"))


class WhereRepoTest(unittest.TestCase):
    def test_repo_map(self):
        home = fresh_home()
        root = Path(home) / "repo"
        root.mkdir()
        write(root, "app.js", "process.env.EXAMPLE_API_KEY; process.env.UNKNOWN_SERVICE_KEY\n")
        write(root, "fly.toml", 'app = "app1"\n')
        (root / ".env").write_text(f"EXAMPLE_API_KEY={KEY}\nUNKNOWN_SERVICE_KEY=zzzzzzzzzzzzzzzzzzzz1\n")
        fl = F.Flow(kg.HOME, kg.LEDGER, env={})
        r = fl.get("example", var="EXAMPLE_API_KEY", env_file=root / ".env", to="env,fly:app=app1",
                   mint=lambda l: {"key": KEY}, label="l")
        self.assertEqual(r["status"], "ok", r)
        cx = H.Ctx(fl, fl.ledger.load())
        out = H.where_repo(cx, root, recipes={"example": {"envVar": "EXAMPLE_API_KEY"}}, repo="")
        items = out["names"]["EXAMPLE_API_KEY"]
        by = {i["store"]: i for i in items}
        self.assertEqual(by["env"]["certainty"], "fingerprint")
        self.assertEqual(by["env"]["key_id"], r["key_id"])
        self.assertEqual(by["fly"]["certainty"], "delivery")
        unk = out["names"]["UNKNOWN_SERVICE_KEY"]
        self.assertEqual(unk[0]["certainty"], "none")
        self.assertIsNone(unk[0].get("key_id"))
        self.assertNotIn(KEY, json.dumps(out))


if __name__ == "__main__":
    unittest.main()
