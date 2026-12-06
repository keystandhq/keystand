#!/usr/bin/env python3
"""Validate recipes against the reference JSON schema (needs `pip install jsonschema`).
The authoritative rules are `keystand-py recipe lint`; this keeps schema/ honest."""
import json
import sys
from pathlib import Path

import jsonschema

ROOT = Path(__file__).resolve().parent.parent
schema = json.loads((ROOT / "schema" / "recipe.schema.json").read_text())
jsonschema.Draft202012Validator.check_schema(schema)
v = jsonschema.Draft202012Validator(schema)
files = [Path(p) for p in sys.argv[1:]] or sorted((ROOT / "recipes").glob("*.json"))
bad = 0
for f in files:
    errs = list(v.iter_errors(json.loads(f.read_text())))
    for e in errs:
        print(f"{f.name}: {'/'.join(map(str, e.absolute_path)) or '(top)'}: {e.message[:160]}")
    bad += bool(errs)
print(f"schema: {len(files) - bad}/{len(files)} recipes valid")
# site briefs (keystand.brief/1; old keyrack.brief/1) against schema/brief.v1.schema.json (`keystand brief lint` is authoritative)
bschema = json.loads((ROOT / "schema" / "brief.v1.schema.json").read_text())
jsonschema.Draft202012Validator.check_schema(bschema)
bv = jsonschema.Draft202012Validator(bschema)
briefs = [] if sys.argv[1:] else sorted((ROOT / "briefs").glob("*.json"))
bbad = 0
for f in briefs:
    errs = list(bv.iter_errors(json.loads(f.read_text())))
    for e in errs:
        print(f"briefs/{f.name}: {'/'.join(map(str, e.absolute_path)) or '(top)'}: {e.message[:160]}")
    bbad += bool(errs)
if briefs:
    print(f"schema: {len(briefs) - bbad}/{len(briefs)} briefs valid")
sys.exit(1 if bad or bbad else 0)
