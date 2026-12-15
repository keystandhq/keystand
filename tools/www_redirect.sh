#!/usr/bin/env bash
# Creates the www -> apex redirect for keystand.dev as a Cloudflare Single Redirect rule (docs/release.md).
# Needs CLOUDFLARE_API_TOKEN with "Zone > Single Redirect: Edit" (or "Zone Rulesets: Edit") on keystand.dev.
# Safe to re-run: it refuses to touch a zone that already has other redirect rules, and does nothing if ours exists.
# The www DNS record must exist and be proxied (orange cloud), or the rule never sees the request.
set -euo pipefail
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN (never pass it on the command line)}"
API=https://api.cloudflare.com/client/v4
auth=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" -H "Content-Type: application/json")
call() { curl -fsS "${auth[@]}" "$@"; }

zone=$(call "$API/zones?name=keystand.dev" | python3 -c 'import sys,json;r=json.load(sys.stdin)["result"];print(r[0]["id"] if r else "")')
[ -n "$zone" ] || { echo "zone keystand.dev not found for this token" >&2; exit 1; }

phase="$API/zones/$zone/rulesets/phases/http_request_dynamic_redirect/entrypoint"
existing=$(curl -sS "${auth[@]}" "$phase" || true)
state=$(printf '%s' "$existing" | python3 -c '
import sys,json
try: d=json.load(sys.stdin)
except Exception: print("none"); raise SystemExit
rules=(d.get("result") or {}).get("rules") or []
ours=[r for r in rules if r.get("description")=="www to apex"]
print("ours" if ours and len(rules)==len(ours) else ("other" if rules else "none"))')
case "$state" in
  ours) echo "rule already present; nothing to do" ;;
  other) echo "this zone already has other redirect rules; add ours in the dashboard instead" >&2; exit 1 ;;
  none)
    call -X PUT "$phase" --data '{"rules":[{"description":"www to apex","enabled":true,"expression":"(http.host eq \"www.keystand.dev\")","action":"redirect","action_parameters":{"from_value":{"status_code":301,"preserve_query_string":true,"target_url":{"expression":"concat(\"https://keystand.dev\", http.request.uri.path)"}}}}]}' >/dev/null
    echo "rule created" ;;
esac
echo "check:"
curl -sI "https://www.keystand.dev/get/openai/?x=1" | grep -i -E "^(HTTP|location)" || true
