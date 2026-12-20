#!/bin/sh
# The dev loop's quick tier: every fast test file of the Deno and Node suites (security rules included; see
# docs/testing.md), the extension syntax check, recipe lint, the schemas, the PII check and the access table.
# Also `deno task audit` (security/claims.json drift; AUDIT.md). Run the full tier (tools/test_full.sh) before a push.
#   tools/test_quick.sh                                   everything quick
#   tools/test_quick.sh tests/deno/rotate_test.ts         ... plus the slow files you touched
cd "$(dirname "$0")/.." || exit 1
. tools/_tmpguard.sh
# dev mode (the fetched recipes/ as the dev tier) is explicit: never inferred from a checkout (docs/recipes.md)
export KEYSTAND_DEV=1
# our own test runs never send anonymous telemetry (docs/telemetry.md): the documented off switches, inherited by
# every test process and every CLI they start (a CLI in a temp home is off by itself too)
export DO_NOT_TRACK=1 KEYSTAND_TELEMETRY=0
# the recipe library comes from keystand-recipes at the locked commit (tools/recipes.ts): fetch it if missing
deno task -q recipes || exit 1
deno_extra=""
for f in "$@"; do
  case "$f" in
    *.ts) deno_extra="$deno_extra $f" ;;
    *) echo "not a test file: $f" >&2; exit 1 ;;
  esac
done
log=$(mktemp -d "${TMPDIR:-/tmp}/keystand-quick-XXXXXX")
start=$(date +%s)
# The two suites share the CPUs: 8 Deno files and node's own pool at a time.
# shellcheck disable=SC2086
deno run --no-prompt --allow-read --allow-write --allow-run tools/test.ts --quick --jobs 8 $deno_extra > "$log/deno.txt" 2>&1 &
deno_pid=$!
node --test tests/*.test.js > "$log/node.txt" 2>&1 &
node_pid=$!
fail=0
step() { # name, command...
  name=$1; shift
  if "$@" > "$log/$name.txt" 2>&1; then echo "ok     $name"; else echo "FAILED $name"; cat "$log/$name.txt"; fail=1; fi
}
step node-check node --check extension/*.js
step recipe-lint deno task -q recipe-lint
step schema deno task -q schema
step pii deno task -q pii
step access deno task -q access
step audit deno task -q audit --summary
step legal deno task -q legal --check
for s in node:$node_pid deno:$deno_pid; do
  name=${s%%:*} pid=${s#*:}
  if wait "$pid"; then
    echo "ok     $name: $(grep -E '^(# (pass|fail) |quick tier|selected files)' "$log/$name.txt" | tr '\n' ' ')"
  else
    echo "FAILED $name"; cat "$log/$name.txt"; fail=1
  fi
done
echo "quick tier: $(( $(date +%s) - start ))s, $( [ $fail = 0 ] && echo 'all passed' || echo 'FAILURES above')"
rm -rf "$log"
exit $fail
