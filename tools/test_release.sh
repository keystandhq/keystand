#!/bin/sh
# The release gate, about 6 minutes: every Deno unit test and Node test, lint/check/fmt, the extension build check,
# recipe lint, the schemas, the PII check, the access table, the audit, the legal pages, the site, and then the browser
# smoke set (tests/deno/_pw_tier.ts; needs Chrome and playwright-core). Every other browser test: KEYSTAND_PW_ALL=1
# (docs/testing.md). Real sites are tested by running Keystand on them.
cd "$(dirname "$0")/.." || exit 1
. tools/_tmpguard.sh
export KEYSTAND_DEV=1
# our own test runs never send anonymous telemetry (docs/telemetry.md): the documented off switches, inherited by
# every test process and every CLI they start (a CLI in a temp home is off by itself too)
export DO_NOT_TRACK=1 KEYSTAND_TELEMETRY=0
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
# The Deno suite's whole log (every file's "ok <secs>" line, every failure's output) is kept here after the run.
keep="$(pwd)/dist/test-logs"
mkdir -p "$keep"
keep="$keep/release-$(date +%Y%m%d-%H%M%S)-deno.log"
# Jobs: KEYSTAND_TEST_JOBS when set; else from the 1-minute load average: 2 on a busy machine (over 8), else 4.
load1=$( (sysctl -n vm.loadavg 2>/dev/null || cat /proc/loadavg 2>/dev/null) | tr -d '{}' | awk '{print $1}')
if [ -n "${KEYSTAND_TEST_JOBS:-}" ]; then
  jobs=$KEYSTAND_TEST_JOBS
elif [ -n "$load1" ] && awk -v l="$load1" 'BEGIN { exit !(l > 8) }'; then
  jobs=2
else
  jobs=4
fi
echo "deno tests: $jobs at a time (1-min load ${load1:-unknown}${KEYSTAND_TEST_JOBS:+; KEYSTAND_TEST_JOBS set})"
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
node_suites() {
  step node-tests node_rest & n1=$!
  step node-revoke-slow node --test --test-name-pattern="$slow_revoke" tests/revoke_job.test.js & n2=$!
  step node-revoke-rest node --test --test-skip-pattern="$slow_revoke" tests/revoke_job.test.js & n3=$!
  wait $n1 $n2 $n3
}
statics() {
  step node-check node --check extension/*.js
  step deno-check deno task check
  # the Node suites start once deno-check is done, not alongside it (both are heavy at the start)
  node_suites & ns=$!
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
  wait $ns
}
# At once: the Deno unit suite (a process per file; a listed load-flaky file that fails is retried once, alone, after
# the pool: tools/test.ts RETRY_FLAKY) and the static checks one after another, the Node suite (three processes)
# starting after deno-check. No static check is ever retried.
step deno-tests deno run --no-prompt --allow-read --allow-write --allow-run tools/test.ts --jobs "$jobs" --retry-flaky & a=$!
statics & c=$!
wait $a $c
cp "$log/deno-tests.txt" "$keep" 2>/dev/null || keep=""
# The browser tests wait on real time, so they run once the CPU is free.
export KEYSTAND_PW_CORE="$core"
step browser-smoke deno run --no-prompt --allow-read --allow-write --allow-run --allow-env tools/test_smoke.ts
grep -E '^(ok|FAILED|browser smoke)' "$log/browser-smoke.txt" | sed 's/^/         /'
grep '^passed on retry: ' "$log/deno-tests.txt" | sed 's/^/         /'
secs=$(( $(date +%s) - start ))
[ -n "$keep" ] && echo "full deno log (per-file times): $keep"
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
