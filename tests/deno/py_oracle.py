#!/usr/bin/env python3
"""The Python side of the differential tests (tests/deno/diff_test.ts). Loads the Python build (`keystand-py`, or
`keyrack` in a checkout from before the rename) the way tests/_kg.py does (HOME is a fresh temp folder first,
KEYSTAND_/KEYRACK_/KEYGAL_ env dropped), runs one function over JSON input and prints JSON. It never touches the
real ~/.keystand or ~/.keyrack.

  py_oracle.py lint FILE...          {path: [errors, warnings]}   (lint_files)
  py_oracle.py lintobj               stdin [[site|null, recipe], ...] -> [[errors, warnings], ...]
  py_oracle.py scrub                 stdin [recipe, ...] -> [scrubbed, ...]
  py_oracle.py hash                  stdin [obj, ...] -> ["sha256:...", ...]
  py_oracle.py minengine             stdin [recipe, ...] -> [n, ...]
  py_oracle.py route                 stdin [{doc, manual, want, site, account, live}, ...] -> [route, ...]
  py_oracle.py perms                 stdin [{fn, args}, ...] -> [{ok, value | error}, ...]
  py_oracle.py ledger                stdin [[entry, ...], ...] -> [{text, loaded} | {error}]   (Ledger.save then load)
  py_oracle.py config                stdin [{config, site, to, project}, ...] -> [{targets, recovery, source, strict} | {error}]
  py_oracle.py rows                  stdin [{fn: mask_fits|visible_random|site_id|match_rows|gone, args}] -> [result, ...]
  py_oracle.py dryrun                stdin {port, cwd, cases: [{site, var, env, to, new, perms, scope, label, key_id}]}
                                     -> [keyrack.dryrun/1 report, ...]   (dry_get_report; the helper port is a dead one)
  py_oracle.py check2                stdin {entries, steps: [{answer: true|false|null, minutes}]} -> per step
                                     {checks, entry}   (check_entries with a fake store, check and clock: two strikes)
  py_oracle.py resolve               stdin [{entries, ref}, ...] -> [[id|null, problem|null, [hit ids]], ...]
  py_oracle.py scope                 stdin [{recipe, scope}, ...] -> [[rendered, missing], ...]   (render_scope)
  py_oracle.py revokeargs            stdin [{entry, recipe, key}, ...] -> [[args, minEngine, problem], ...]
                                     (revoke_job_args: the revoke job the helper queues, without recipeMeta)
  py_oracle.py siterecord            stdin [{row, by, conf, rows, key, rowMatch}, ...] -> [site_record minus checkedAt]
  py_oracle.py getjob                stdin [{site, recipe}, ...] -> [{keyRegex, prefix, url, minEngine}, ...]
                                     (what the helper's get job carries besides the recipe: key_regex_for, manual)
  py_oracle.py keyhint               stdin [[key, prefix], ...] -> [hint, ...]
"""
import importlib.machinery
import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
# The Python build: ./keystand-py after the Keystand rename, else ./keyrack (a checkout from before it).
PY_SCRIPT = ROOT / "keystand-py" if (ROOT / "keystand-py").is_file() else ROOT / "keyrack"
# KEYSTAND_ORACLE_HOME: a temp HOME the TS side shares (dryrun); never the real one (the caller makes it)
os.environ["HOME"] = os.environ.pop("KEYSTAND_ORACLE_HOME", None) or tempfile.mkdtemp(prefix="keystand-oracle-home-")
for v in [k for k in os.environ if k.startswith(("KEYSTAND_", "KEYRACK_", "KEYGAL_"))]:
    os.environ.pop(v)
sys.path.insert(0, str(ROOT))
loader = importlib.machinery.SourceFileLoader("keyrack_oracle", str(PY_SCRIPT))
spec = importlib.util.spec_from_loader("keyrack_oracle", loader)
kg = importlib.util.module_from_spec(spec)
loader.exec_module(kg)
from kgstores import perms as P, siteprofiles as S, config as C  # noqa: E402


def main():
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "lint":
        out = {str(f): list(v) for f, v in kg.lint_files([Path(a) for a in args]).items()}
        print(json.dumps(out))
        return
    data = json.load(sys.stdin)
    if cmd == "lintobj":
        def one(s, r):
            try:
                return list(kg.lint_recipe(r, s))
            except Exception as e:   # the Python lint crashes on some malformed input (DIFFERENCES.md D1)
                return {"crash": e.__class__.__name__}
        print(json.dumps([one(s, r) for s, r in data]))
    elif cmd == "scrub":
        print(json.dumps([kg.scrub_recipe(r) for r in data]))
    elif cmd == "hash":
        print(json.dumps([kg.recipe_hash(r) for r in data]))
    elif cmd == "minengine":
        print(json.dumps([kg.recipe_min_engine(r) for r in data]))
    elif cmd == "route":
        print(json.dumps([S.route(S.normalize(c["doc"]), c["manual"], c["want"], c["site"], c["account"], c["live"]) for c in data]))
    elif cmd == "perms":
        res = []
        for c in data:
            try:
                v = getattr(P, c["fn"])(*c["args"])
                res.append({"ok": True, "value": list(v) if isinstance(v, tuple) else v})
            except P.PermsError as e:
                res.append({"ok": False, "error": str(e)})
        print(json.dumps(res))
    elif cmd == "ledger":
        from kgstores.ledger import Ledger
        res = []
        for entries in data:
            f = Path(os.environ["HOME"]) / "ledger-out.json"
            try:
                Ledger(f).save(entries)
                res.append({"text": f.read_text(), "loaded": Ledger(f).load()})
            except (ValueError, P.PermsError) as e:
                res.append({"error": str(e)})
        print(json.dumps(res))
    elif cmd == "config":
        res = []
        for c in data:
            try:
                cfg = C.Config(os.environ["HOME"], data=c["config"])
                pl = C.plan(cfg, c["site"], to=c.get("to"), project=C.check_project(c["project"]) if c.get("project") is not None else None)
                res.append({"targets": [[n, o] for n, o in pl.targets], "recovery": pl.recovery, "source": pl.source, "strict": pl.strict})
            except (C.ConfigError, ValueError) as e:
                res.append({"error": str(e)})
        print(json.dumps(res))
    elif cmd == "rows":
        res = []
        for c in data:
            a = c["args"]
            if c["fn"] == "gone":   # the helper's /match rule, as written there
                rows, known, disp, key = a
                row = next((x for x in rows if kg.site_id(x) == known), None)
                proof = not row and not (not rows or (disp and any(x.get("display") == disp for x in rows))
                                         or any(x.get("display") and kg.mask_fits(x["display"], key) for x in rows))
                res.append(bool(proof))
            elif c["fn"] == "match_rows":
                row, how = kg.match_rows(*a)
                res.append([row, list(how)])
            else:
                res.append(getattr(kg, c["fn"])(*a))
        print(json.dumps(res))
    elif cmd == "dryrun":
        kg.PORT = data["port"]          # nothing listens there: "helper not running", never the live 8799
        os.chdir(data["cwd"])
        res = []
        for c in data["cases"]:
            res.append(kg.dry_get_report(c["site"], var=c.get("var"), env=c.get("env", ".env"), to=c.get("to"),
                                         new=c.get("new", False), perms=c.get("perms") or [], scope=c.get("scope") or {},
                                         label=c.get("label"), key_id=c.get("key_id")))
        print(json.dumps(res))
    elif cmd == "check2":
        import datetime
        from kgstores import where as W  # noqa: F401  (imported by keyrack too)

        class _Secret:
            def reveal_str(self):
                return "gsk_" + "fake0" * 10

        class _Fl:
            def read_key(self, _id):
                return _Secret()
        kg.ledger().save(data["entries"])
        t0 = datetime.datetime(2026, 12, 5, 2, 0, 0, tzinfo=datetime.timezone.utc)
        res = []
        for st in data["steps"]:
            now = t0 + datetime.timedelta(minutes=st["minutes"])
            rows = kg.check_entries(kg.load_ledger(), fl=_Fl(), check=lambda _r, _k, a=st["answer"]: a,
                                    clock=lambda now=now: now)
            res.append({"checks": rows, "entry": kg.load_ledger()[0]})
        print(json.dumps(res))
    elif cmd == "resolve":
        from kgstores import where as W
        out = []
        for c in data:
            e, prob, hits = W.resolve(c["entries"], c["ref"])
            out.append([e["id"] if e else None, prob, [h.get("id") for h in hits]])
        print(json.dumps(out))
    elif cmd == "scope":
        print(json.dumps([list(kg.render_scope(c["recipe"], c["scope"])) for c in data]))
    elif cmd == "revokeargs":
        print(json.dumps([list(kg.revoke_job_args(c["entry"], c["recipe"], c.get("key"))) for c in data]))
    elif cmd == "siterecord":
        out = []
        for c in data:
            rec = kg.site_record(c["row"], c["by"], c["conf"], rows=c.get("rows"), key=c.get("key"),
                                 row_match=c.get("rowMatch"))
            rec.pop("checkedAt", None)
            out.append(rec)
        print(json.dumps(out))
    elif cmd == "getjob":
        out = []
        for c in data:
            r = c["recipe"]
            out.append({"keyRegex": kg.key_regex_for(c["site"], r), "prefix": kg.recipe_prefix(r),
                        "url": (r or {}).get("keysPage") or (r or {}).get("startUrl"),
                        "minEngine": kg.recipe_min_engine(r)})
        print(json.dumps(out))
    elif cmd == "keyhint":
        print(json.dumps([kg.key_hint(k, p) for k, p in data]))
    else:
        sys.exit(f"unknown command {cmd}")


main()
