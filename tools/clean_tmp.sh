#!/bin/sh
# Delete keyrack-*/keystand-*/keygal-* dirs older than 60 minutes in the user temp dir (leftovers of old test runs).
find "${TMPDIR:-/tmp}" -maxdepth 1 -type d \( -name 'keyrack-*' -o -name 'keystand-*' -o -name 'keygal-*' \) -mmin +60 -exec rm -rf {} + 2>/dev/null; true
