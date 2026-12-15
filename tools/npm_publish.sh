#!/bin/sh
# Publish the staged npm packages (deno task release npm) with the token Keystand keeps in Doppler:
#   doppler run --project keystand --config dev -- tools/npm_publish.sh [dir]     (dir: default dist/release/npm)
# The token comes in as NPM_ACCESS_TOKEN (made by `keystand get npm`). It is never printed or put on a command line:
# the temporary npm config holds only the text ${NPM_ACCESS_TOKEN}, which npm fills in from the environment.
# Safe to rerun: a package already on npm at its version is skipped.
set -e
dir=$(cd "${1:-$(dirname "$0")/../dist/release/npm}" && pwd)
[ -n "$NPM_ACCESS_TOKEN" ] || { echo "NPM_ACCESS_TOKEN is not set: run this under 'doppler run ... --'"; exit 2; }
rc=$(mktemp); trap 'rm -f "$rc"' EXIT; chmod 600 "$rc"
printf '%s\n' '//registry.npmjs.org/:_authToken=${NPM_ACCESS_TOKEN}' > "$rc"
echo "npm account: $(npm whoami --userconfig "$rc")"
for p in darwin-arm64 darwin-x64 linux-x64 linux-arm64 win32-x64 keystand; do
  name=$(node -p "require('$dir/$p/package.json').name"); ver=$(node -p "require('$dir/$p/package.json').version")
  if npm view "$name@$ver" version > /dev/null 2>&1; then echo "skip $name@$ver (already published)"; continue; fi
  out=$(mktemp)
  if (cd "$dir/$p" && npm publish --access public --userconfig "$rc") > "$out" 2>&1; then cat "$out" | grep -v "^npm notice"
  elif grep -q "previously staged" "$out"; then echo "skip $name@$ver (npm has it staged; the registry shows it shortly)"
  else cat "$out"; rm -f "$out"; echo "stopped at $name"; exit 1; fi
  rm -f "$out"
done
echo done
