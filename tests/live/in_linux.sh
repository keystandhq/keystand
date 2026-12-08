#!/bin/sh
# Runs inside the throwaway Linux container (tools/live_stores.sh) as an unprivileged user:
# - a private D-Bus session with gnome-keyring's Secret Service, unlocked with a throwaway password
#   (for the secret-tool store);
# - a throwaway GNUPGHOME with a passphrase-less test key and a throwaway PASSWORD_STORE_DIR
#   initialised for it (for the pass store);
# then `deno run -A "$@"` (stdin passes through; DENO_DIR is throwaway too), and everything temporary is removed after.
set -eu
T="$(mktemp -d)"
trap 'gpgconf --homedir "$T/gnupg" --kill all >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
mkdir -m 700 "$T/gnupg"
export GNUPGHOME="$T/gnupg" PASSWORD_STORE_DIR="$T/store" DENO_DIR="$T/deno"
gpg --batch --quiet --pinentry-mode loopback --passphrase '' \
    --quick-gen-key "Keystand live test <kgtest@example.com>" ed25519 sign,encrypt never >/dev/null 2>&1 \
  || gpg --batch --quiet --pinentry-mode loopback --passphrase '' \
       --quick-gen-key "Keystand live test <kgtest@example.com>" default default never >/dev/null 2>&1
pass init "kgtest@example.com" >/dev/null
dbus-run-session -- sh -c '
  printf "%s" "kgtest-throwaway-keyring" | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
  deno run -A --quiet "$@"' sh "$@"
