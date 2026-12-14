#!/bin/bash
# Smoke gate before every keystand reload: the suites that boot the real background.js in a VM
# catch ReferenceErrors that node --check cannot (crash-loop probation is why we're here).
set -e
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/node/bin:$HOME/.deno/bin:$PATH"
node --check extension/background.js
node --test tests/background.test.js tests/signin.test.js 2>&1 | grep -E "^# (pass|fail)" | tail -1
FAIL=$(node --test tests/background.test.js tests/signin.test.js 2>&1 | grep -c "^not ok")
if [ "$FAIL" -gt 0 ]; then echo "GATE FAILED: $FAIL test(s) - reload aborted"; exit 1; fi
echo "GATE OK - reloading"
keystand reload
