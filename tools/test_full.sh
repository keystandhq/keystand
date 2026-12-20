#!/bin/sh
# The full tier (before a push; CI runs the same checks): every test file of the Deno and Node suites, lint/check/fmt,
# the extension build check, recipe lint, the schemas, the PII check, the access table, the audit (AUDIT.md), the legal
# pages and the site.
cd "$(dirname "$0")/.." || exit 1
. tools/_tmpguard.sh
# dev mode (the fetched recipes/ as the dev tier) is explicit: never inferred from a checkout (docs/recipes.md)
export KEYSTAND_DEV=1
# our own test runs never send anonymous telemetry (docs/telemetry.md): the documented off switches, inherited by
# every test process and every CLI they start (a CLI in a temp home is off by itself too)
export DO_NOT_TRACK=1 KEYSTAND_TELEMETRY=0
# the recipe library comes from keystand-recipes at the locked commit (tools/recipes.ts): fetch it if missing
deno task -q recipes || exit 1
start=$(date +%s)
fail=0
failed=""
step() { # name, command...
  name=$1; shift
  echo "== $name"
  if ! "$@"; then echo "FAILED $name"; fail=1; failed="$failed $name"; fi
}
step deno-tests deno task test
step node-tests node --test tests/*.test.js
step node-check node --check extension/*.js
step deno-check deno task check
step deno-lint deno lint
step deno-fmt deno fmt --check
step extension-build deno task build --check
step recipe-lint deno task -q recipe-lint
step schema deno task -q schema
step pii deno task -q pii
step access deno task -q access
step audit deno task -q audit --summary
step legal deno task -q legal --check
step site deno task site
# (a log with FAILED lines and "all passed" is two runs writing one file: give each run its own log)
echo "full tier: $(( $(date +%s) - start ))s, $( [ $fail = 0 ] && echo 'all passed' || echo "FAILURES above:$failed")"
exit $fail
