"""Oracle for tests/deno/masks_test.ts and catalog_test.ts: runs tests/fixtures/masks/reference.py (the research
reference implementation) on a JSON request from stdin and prints JSON. All values involved are obviously fake
(expanded selfTest / vector specs).  python3 -I tests/deno/masks_oracle.py < request.json

Request keys (all optional):
  vectors: true            -> per vector in vectors.json: parse dict, expanded display, fit/misfit values and verdicts
  selfTests: true          -> {keyTypeId: [expanded values]}
  grades: [{n, m, fit, bits, hardConflict?, softConflict?, exact?}]  -> [grade]
  parses: [{display, keyType, override?}]                             -> [parse dict]
  fits: [{display, keyType, override?, value}]                        -> [bool | null (reference raises)]
  identify: [{value, envVar?}]                                        -> [{certainty, ids} | null]  (§7.3 as written)
"""
import importlib.util, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, "..", "fixtures", "masks")
spec = importlib.util.spec_from_file_location("reference", os.path.join(FIX, "reference.py"))
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)

cat = {k["id"]: k for k in json.load(open(os.path.join(FIX, "patterns.seed.json")))["keyTypes"]}


def kt_with(tid, override):
    kt = dict(cat[tid])
    if override:
        kt["display"] = {**kt.get("display", {}), **override}
    return kt


def identify(value, env_var=None):
    P = [k for k in cat.values() if k.get("prefixes") and re.fullmatch(k["regex"], value)]
    if len(P) == 1:
        return {"certainty": "certain", "ids": [P[0]["id"]]}
    if len(P) > 1:
        return {"certainty": "ambiguous", "ids": sorted(k["id"] for k in P)}
    Q = [k for k in cat.values() if not k.get("prefixes") and re.fullmatch(k["regex"], value)]
    if env_var:
        Q = [k for k in Q if env_var in k.get("envVars", [])]
    if len(Q) == 1 and env_var:
        return {"certainty": "by-env-var", "ids": [Q[0]["id"]]}
    return {"certainty": "unknown", "ids": sorted(k["id"] for k in Q)} if Q else None


def main():
    req = json.load(sys.stdin)
    out = {}
    if req.get("vectors"):
        vec = json.load(open(os.path.join(FIX, "vectors.json")))
        res = []
        for t in vec["vectors"]:
            kt = kt_with(t["keyType"], t.get("displayOverride"))
            disp = t["display"] if "display" in t else ref.expand(t["displaySpec"], kt)
            pr = ref.parse(disp, kt)
            fv = [ref.expand(s, kt) for s in t.get("fits", [])]
            mv = [ref.expand(s, cat.get(s.get("keyType", t["keyType"]))) for s in t.get("misfits", [])]
            res.append({"id": t["id"], "display": disp, "parse": pr, "fitValues": fv, "misfitValues": mv,
                        "fits": [ref.fits(v, pr, kt) for v in fv], "misfits": [ref.fits(v, pr, kt) for v in mv]})
        out["vectors"] = res
    if req.get("selfTests"):
        out["selfTests"] = {tid: [ref.expand(s, k) for s in k.get("selfTest", {}).get("matches", [])] for tid, k in cat.items()}
    if "grades" in req:
        out["grades"] = [ref.grade(g["n"], g["m"], g["fit"], g["bits"], g.get("hardConflict", False),
                                   g.get("softConflict", False), g.get("exact", False)) for g in req["grades"]]
    if "parses" in req:
        out["parses"] = [ref.parse(p["display"], kt_with(p["keyType"], p.get("override"))) for p in req["parses"]]
    if "fits" in req:
        res = []
        for f in req["fits"]:
            kt = kt_with(f["keyType"], f.get("override"))
            try:
                res.append(bool(ref.fits(f["value"], ref.parse(f["display"], kt), kt)))
            except Exception:
                res.append(None)
        out["fits"] = res
    if "identify" in req:
        out["identify"] = [identify(i["value"], i.get("envVar")) for i in req["identify"]]
    json.dump(out, sys.stdout)


main()
