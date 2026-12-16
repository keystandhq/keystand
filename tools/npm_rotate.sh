#!/bin/bash
# Rotate the npm publish token when it has 3 days or less left: Keystand makes a new 7-day bypass-2FA token in the
# signed-in Chrome profile and writes it to Doppler keystand/dev (NPM_ACCESS_TOKEN). Run daily by the LaunchAgent
# dev.keystand.npm-rotate (tools/npm_rotate.sh install). Rotates only the npm key, never other sites'.
# Needs: Keystand running (keystand start), Chrome open with the extension, signed in to npmjs.com in that profile.
set -euo pipefail
KS="${KEYSTAND_BIN:-$HOME/.local/bin/keystand}"
PROFILE="${NPM_CHROME_PROFILE:-<your Chrome profile email>}"
if [ "${1:-}" = "install" ]; then
  P="$HOME/Library/LaunchAgents/dev.keystand.npm-rotate.plist"
  cat > "$P" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>dev.keystand.npm-rotate</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$(cd "$(dirname "$0")" && pwd)/npm_rotate.sh</string></array>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$HOME/.local/bin</string></dict>
<key>StandardOutPath</key><string>$HOME/.keystand/npm-rotate.log</string>
<key>StandardErrorPath</key><string>$HOME/.keystand/npm-rotate.log</string>
</dict></plist>
PL
  launchctl bootout "gui/$(id -u)" "$P" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$P"
  echo "installed: runs daily at 10:00; log: ~/.keystand/npm-rotate.log"; exit 0
fi
ID=$("$KS" list --json | python3 -c '
import sys,json,datetime
d=json.load(sys.stdin); L=d if isinstance(d,list) else d.get("keys",[])
live=[x for x in L if x.get("site")=="npm" and x.get("status")=="active"]
live.sort(key=lambda x:x.get("createdAt") or "")
print(live[-1]["id"] if live else "")')
[ -n "$ID" ] || { echo "$(date): no live npm key; run: keystand get npm --to doppler --profile $PROFILE"; exit 1; }
LEFT=$("$KS" list --json | python3 -c '
import sys,json,datetime
d=json.load(sys.stdin); L=d if isinstance(d,list) else d.get("keys",[])
x=[k for k in L if k.get("id")=="'"$ID"'"][0]; v=x.get("validUntil") or ""
print((datetime.date.fromisoformat(v[:10])-datetime.date.today()).days if v else -1)')
echo "$(date): npm key $ID has $LEFT day(s) left"
if [ "$LEFT" -ge 0 ] && [ "$LEFT" -gt 3 ]; then exit 0; fi
"$KS" rotate "$ID" ${ROTATE_ARGS:-}
