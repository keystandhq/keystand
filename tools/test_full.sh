#!/bin/sh
# The full tier (before a push; CI runs the same checks): every test file of the three suites, lint/check/fmt,
# the extension build check, recipe lint, the brief schema, the PII check and the site build.
cd "$(dirname "$0")/.." || exit 1
. tools/_tmpguard.sh
start=$(date +%s)
fail=0
failed=""
step() { # name, command...
  name=$1; shift
  echo "== $name"
  if ! "$@"; then echo "FAILED $name"; fail=1; failed="$failed $name"; fi
}
step deno-tests deno task test
step python-tests python3 tools/test_py.py
step node-tests node --test tests/*.test.js
step node-check node --check extension/*.js
step deno-check deno task check
step deno-lint deno lint
step deno-fmt deno fmt --check
step extension-build deno task build --check
step recipe-lint ./keystand-py recipe lint
step schema python3 tools/schema_check.py
step pii python3 tools/pii_check.py
step access python3 tools/access_check.py
step site deno task site
# (a log with FAILED lines and "all passed" is two runs writing one file: give each run its own log)
echo "full tier: $(( $(date +%s) - start ))s, $( [ $fail = 0 ] && echo 'all passed' || echo "FAILURES above:$failed")"
exit $fail
