#!/bin/sh
# The dev loop's quick tier: every fast test file of the three suites (security rules included; see
# docs/testing.md), the extension syntax check, recipe lint, the brief schema and the PII check.
# Run the full tier (tools/test_full.sh, or CLAUDE.md's table) before a push.
#   tools/test_quick.sh                                   everything quick
#   tools/test_quick.sh tests/deno/rotate_test.ts tests/test_rotate.py   ... plus the slow files you touched
cd "$(dirname "$0")/.." || exit 1
. tools/_tmpguard.sh
deno_extra="" py_extra=""
for f in "$@"; do
  case "$f" in
    *.ts) deno_extra="$deno_extra $f" ;;
    *.py) py_extra="$py_extra $f" ;;
    *) echo "not a test file: $f" >&2; exit 1 ;;
  esac
done
log=$(mktemp -d "${TMPDIR:-/tmp}/keystand-quick-XXXXXX")
start=$(date +%s)
# The three suites share the CPUs: 6 Deno files, 4 Python files and node's own pool at a time.
# shellcheck disable=SC2086
deno run --no-prompt --allow-read --allow-write --allow-run tools/test.ts --quick --jobs 6 $deno_extra > "$log/deno.txt" 2>&1 &
deno_pid=$!
# shellcheck disable=SC2086
python3 tools/test_py.py --quick --jobs 4 $py_extra > "$log/python.txt" 2>&1 &
py_pid=$!
node --test tests/*.test.js > "$log/node.txt" 2>&1 &
node_pid=$!
fail=0
step() { # name, command...
  name=$1; shift
  if "$@" > "$log/$name.txt" 2>&1; then echo "ok     $name"; else echo "FAILED $name"; cat "$log/$name.txt"; fail=1; fi
}
step node-check node --check extension/*.js
step recipe-lint ./keystand-py recipe lint
step schema python3 tools/schema_check.py
step pii python3 tools/pii_check.py
step access python3 tools/access_check.py
for s in node:$node_pid python:$py_pid deno:$deno_pid; do
  name=${s%%:*} pid=${s#*:}
  if wait "$pid"; then
    echo "ok     $name: $(grep -E '^(# (pass|fail) |python |quick tier|selected files)' "$log/$name.txt" | tr '\n' ' ')"
  else
    echo "FAILED $name"; cat "$log/$name.txt"; fail=1
  fi
done
echo "quick tier: $(( $(date +%s) - start ))s, $( [ $fail = 0 ] && echo 'all passed' || echo 'FAILURES above')"
rm -rf "$log"
exit $fail
