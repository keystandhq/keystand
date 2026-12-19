#!/bin/sh
# The release gate, about 6 minutes: every Deno unit test and Node test, lint/check/fmt, the extension build check,
# recipe lint, the schemas, the PII check, the access table, the audit, the legal pages, the site, and then the browser
# smoke set (tests/deno/_pw_tier.ts; needs Chrome and playwright-core). Every other browser test: KEYSTAND_PW_ALL=1
# (docs/testing.md). Real sites are tested by running Keystand on them.
cd "$(dirname "$0")/.." || exit 1
. tools/_tmpguard.sh
export KEYSTAND_DEV=1
core=${KEYSTAND_PW_CORE:-$HOME/Library/Caches/deno/npm/registry.npmjs.org/playwright-core/1.66.0/index.mjs}
if [ ! -f "$core" ]; then
  echo "playwright-core not found: set KEYSTAND_PW_CORE=<path to playwright-core/index.mjs>" >&2
  exit 1
fi
# the unit suites run without a browser; only the smoke set gets these
unset KEYSTAND_PW_CORE KEYSTAND_PW_LIVE KEYSTAND_PW_ALL
deno task -q recipes || exit 1
log=$(mktemp -d "${TMPDIR:-/tmp}/keystand-release-tests-XXXXXX")
trap 'rm -rf "$log"' EXIT
start=$(date +%s)
step() { # name, command...; output only when it fails
  name=$1; shift
  t=$(date +%s)
  if "$@" > "$log/$name.txt" 2>&1; then
    echo "ok     $(( $(date +%s) - t ))s  $name"
  else
    echo "FAILED $(( $(date +%s) - t ))s  $name"
    echo "$name" >> "$log/failed"
  fi
}
# The Node suite waits on real time, nearly all of it in revoke_job.test.js, whose slowest test alone takes ~3 minutes:
# that test gets its own process and the rest of the file another. A renamed test falls into the second, never out.
slow_revoke='^confirm lost and the list re-renders empty or as a spinner'
node_rest() {
  files=""
  for f in tests/*.test.js; do [ "$f" = tests/revoke_job.test.js ] || files="$files $f"; done
  # shellcheck disable=SC2086
  node --test $files
}
statics() {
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
}
# At once: the Deno unit suite (a process per file), the Node suite (three processes), and the static checks one after another.
step deno-tests deno run --no-prompt --allow-read --allow-write --allow-run tools/test.ts --jobs "${KEYSTAND_TEST_JOBS:-8}" & a=$!
step node-tests node_rest & b=$!
step node-revoke-slow node --test --test-name-pattern="$slow_revoke" tests/revoke_job.test.js & d=$!
step node-revoke-rest node --test --test-skip-pattern="$slow_revoke" tests/revoke_job.test.js & e=$!
statics & c=$!
wait $a $b $c $d $e
# The browser tests wait on real time, so they run once the CPU is free.
export KEYSTAND_PW_CORE="$core"
step browser-smoke deno run --no-prompt --allow-read --allow-write --allow-run --allow-env tools/test_smoke.ts
grep -E '^(ok|FAILED|browser smoke)' "$log/browser-smoke.txt" | sed 's/^/         /'
secs=$(( $(date +%s) - start ))
if [ ! -s "$log/failed" ]; then
  echo "release tests: all passed (${secs}s)"
  exit 0
fi
for name in $(cat "$log/failed"); do
  printf '\n========== %s ==========\n' "$name"
  tail -n 80 "$log/$name.txt"
done
echo "release tests: FAILED (${secs}s): $(tr '\n' ' ' < "$log/failed")"
exit 1
