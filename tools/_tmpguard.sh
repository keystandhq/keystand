# Sourced by test_quick.sh / test_full.sh. Runs the whole tier with its own TMPDIR (deleted at the end, even on
# failure), so nothing a test creates reaches the user temp dir, and warns if keyrack-*/keystand-*/keygal-* dirs
# there grew during the run (a warning, not a failure: other runs may share the dir).
_real_tmp=${TMPDIR:-/tmp}
_real_tmp=${_real_tmp%/} # macOS's TMPDIR ends in a slash; tests compare paths exactly
_count_tmp() { find "$_real_tmp" -maxdepth 1 -type d \( -name 'keyrack-*' -o -name 'keystand-*' -o -name 'keygal-*' \) 2>/dev/null | wc -l | tr -d ' '; }
_tmp_before=$(_count_tmp)
_sandbox=$(mktemp -d "$_real_tmp/keystand-tier-XXXXXX")
export TMPDIR=$_sandbox
_tmp_report() {
  rm -rf "$_sandbox"
  _after=$(_count_tmp)
  echo "temp dirs (keyrack-*/keystand-*/keygal-*): $_tmp_before before, $_after after"
  if [ "$_after" -gt $((_tmp_before + 5)) ]; then
    echo "WARNING: this run left $((_after - _tmp_before)) temp dirs in $_real_tmp (tools/clean_tmp.sh removes old ones)" >&2
  fi
}
trap '_tmp_report' EXIT
