#!/usr/bin/env python3
"""Validate recipes against the reference JSON schema (needs `pip install jsonschema`).
The authoritative rules are `keyrack recipe lint`; this keeps schema/ honest."""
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
sys.exit(1 if bad else 0)
