#!/usr/bin/env python3
"""Print the built-in store table (kgstores/registry.py) as JSON for the Deno port
(src/core/stores_table.json). Metadata only: names, caps, options, auth env names.
`deno task test` re-runs this and fails if the committed table drifted."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from kgstores import registry  # noqa: E402

out = {}
for name in registry.ORDER:
    c = registry.STORES[name]
    out[name] = {
        "title": c.title,
        "caps": c.caps.as_dict(),
        "experimental": bool(getattr(c, "experimental", False)),
        "options": {k: [v[0], sorted(v[1])] for k, v in (c.options or {}).items()},
        "auth_env": list(c.auth_env or []),
        "binary": getattr(c, "binary", None),
        "consumes": getattr(c, "consumes", None) or "",
    }
print(json.dumps({"format": 1, "order": registry.ORDER, "stores": out}, indent=1, sort_keys=False))
