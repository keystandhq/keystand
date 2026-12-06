#!/bin/bash
# Nightly canary: replay every recipe up to (not including) the mint click, then keep one
# GitHub issue per broken site titled "[canary] <site>": open or comment while it's broken,
# close it when it passes again. "needs-login" sites raise a macOS notification instead
# (logging in is the human's job). Issues carry identifiers only: site, status, step index,
# action; never page URLs, accounts or keys (`recipe test --json` already omits them).
#
# Needs: `keystand-py serve` running, Chrome open with Keystand, `gh auth login`.
# Env: KEYSTAND_CANARY_REPO (default indraneelk/keystand), KEYSTAND_CANARY_DRY=1 (print gh calls only),
#      KEYSTAND_CANARY_JSON=<file> (use a saved `recipe test --all --json` result; for testing).
# Schedule: tools/com.keystand.canary.plist (03:00 daily).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# KEYRACK_CANARY_* / KEYGAL_CANARY_*: the names from before the renames, still honoured (in that order)
export KEYSTAND_CANARY_REPO="${KEYSTAND_CANARY_REPO:-${KEYRACK_CANARY_REPO:-${KEYGAL_CANARY_REPO:-indraneelk/keystand}}}"
export KEYSTAND_CANARY_DRY="${KEYSTAND_CANARY_DRY:-${KEYRACK_CANARY_DRY:-${KEYGAL_CANARY_DRY:-}}}"
export KEYSTAND_CANARY_JSON="${KEYSTAND_CANARY_JSON:-${KEYRACK_CANARY_JSON:-${KEYGAL_CANARY_JSON:-}}}"

notify() {
  [ "${KEYSTAND_CANARY_DRY:-}" = "1" ] && { echo "notify: $1: $2"; return; }
  command -v osascript >/dev/null && osascript -e "display notification \"$2\" with title \"$1\"" || true
}

OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT
if [ -n "${KEYSTAND_CANARY_JSON:-}" ]; then
  cp "$KEYSTAND_CANARY_JSON" "$OUT"
else
  "$ROOT/keystand-py" recipe test --all --json > "$OUT"  # exit code is the worst status; the JSON is what counts
fi
if ! python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$OUT" 2>/dev/null; then
  notify "Keystand canary" "Couldn't run. Is keystand-py serve running with Chrome open?"
  exit 1
fi

LOGIN="$(python3 - "$OUT" <<'PY'
import json, os, subprocess, sys, datetime

repo, dry = os.environ["KEYSTAND_CANARY_REPO"], os.environ.get("KEYSTAND_CANARY_DRY") == "1"
rows = json.load(open(sys.argv[1]))
rank = {"ok": 0, "needs-login": 1, "broken": 2, "error": 2}
by_site = {}
for r in rows:  # several Chrome profiles: the best result counts (ok anywhere = ok)
    cur = by_site.get(r["site"])
    if cur is None or rank.get(r["status"], 2) < rank.get(cur["status"], 2):
        by_site[r["site"]] = r

def gh(*args):
    if dry:
        print("gh " + " ".join(args), file=sys.stderr)
        return ""
    return subprocess.run(["gh", *args, "--repo", repo], capture_output=True, text=True).stdout

def open_issue(site):
    if dry:
        return None
    out = gh("issue", "list", "--state", "open", "--label", "canary", "--search", f"[canary] {site} in:title",
             "--json", "number,title", "--limit", "50")
    return next((i["number"] for i in json.loads(out or "[]") if i["title"] == f"[canary] {site}"), None)

def body(r):
    steps = "\n".join(f"- step {s.get('i')}: {s.get('action')} {'ok' if s.get('ok') else 'FAILED'}"
                      + (" (mint step, located only)" if s.get("mints") else "") for s in r.get("steps", []))
    return (f"Canary {datetime.date.today().isoformat()}: **{r['status']}**"
            + (f" at step {r['failedAt']}" if "failedAt" in r else "")
            + (f" ({r['reason']})" if r.get("reason") else "")
            + (f" ({r['error']})" if r.get("error") else "") + "\n\n" + steps
            + "\n\nRe-check: `keystand-py recipe test " + r["site"] + "`")

if not dry:
    gh("label", "create", "canary", "--color", "B60205", "--description", "nightly canary", "--force")
login = []
for site, r in sorted(by_site.items()):
    n = open_issue(site)
    if r["status"] in ("broken", "error"):
        if n:
            gh("issue", "comment", str(n), "--body", body(r))
        else:
            gh("issue", "create", "--title", f"[canary] {site}", "--label", "canary", "--body", body(r))
    elif r["status"] == "ok" and n:
        gh("issue", "close", str(n), "--comment", f"Canary {datetime.date.today().isoformat()}: passing again.")
    elif r["status"] == "needs-login":
        login.append(site)
print(", ".join(login))
PY
)"
[ -n "$LOGIN" ] && notify "Keystand canary" "Log in to: $LOGIN"
exit 0
