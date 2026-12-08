#!/bin/sh
# Nightly canary (tools/canary.ts): replay every recipe up to (not including) the mint click and keep one GitHub issue
# per broken site. Needs `keystand serve` running (paired with Chrome's Keystand), `gh auth login` and deno on PATH.
# Env: see tools/canary.ts (KEYSTAND_CANARY_REPO, KEYSTAND_CANARY_DRY=1, KEYSTAND_CANARY_JSON, KEYSTAND_BIN).
# Schedule: tools/com.keystand.canary.plist (03:00 daily).
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if ! command -v deno >/dev/null 2>&1; then
  echo "canary: deno is not on PATH (install it: https://deno.com, or add ~/.deno/bin to PATH)" >&2
  exit 1
fi
exec deno run --no-prompt --allow-read --allow-run --allow-env "$ROOT/tools/canary.ts"
