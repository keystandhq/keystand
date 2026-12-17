#!/bin/sh
# Keystand installer, served at https://keystand.dev/install.sh (copied there by site/build.ts).
#
#   curl -fsSL https://keystand.dev/install.sh | sh
#
# Downloads the archive for this OS and CPU from the latest GitHub release of keystandhq/keystand (or the one
# KEYSTAND_VERSION names), checks the release's SHA256SUMS against the Keystand release key pinned below (an Ed25519
# signature: `ssh-keygen -Y verify`, else `openssl pkeyutl -verify`; neither works, no install), checks the archive's
# SHA-256 against SHA256SUMS (no match, no install), and puts keystand and keystand-helper into ~/.local/bin and the
# unpacked Chrome extension into ~/.local/share/keystand/extension (for "Load unpacked" until the Chrome Web Store
# listing is live). Then it runs `keystand start`: the helper runs now and at every login (a LaunchAgent or a systemd
# user unit; `keystand stop` undoes it). It never uses sudo and writes nowhere else but ~/.keystand.
# Verifying by hand: SECURITY.md "Verifying Keystand".
#
#   KEYSTAND_VERSION=2.0.0      install that release instead of the latest (the only setting that changes what
#                               is downloaded; the host is always https://github.com)
#   KEYSTAND_INSTALL_DIR=DIR    install into DIR instead of ~/.local/bin
#   KEYSTAND_NO_START=1         install only: do not start the helper
#
# Windows: use PowerShell: irm https://keystand.dev/install.ps1 | iex  (site/install.ps1)
set -eu

REPO="keystandhq/keystand"
# The release signing key keystand-release-1 (tools/release_sign.ts RELEASE_KEYS; `deno task release pins` prints
# these two forms; tests/deno/release_sign_test.ts keeps them equal). Fingerprint
# sha256:651b:34ee:eabf:d6d6:3583:423b:c700:70e7, OpenSSH SHA256:DNPc+b9nSfBCeIa7uZ7KmQD3l4PQzfLK942FaAraLw0.
RELEASE_SSH_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN9031sJ4Uh/YFAnk6u4xsjV8Cs6RdpXoOHfuwUb+V0Y"
RELEASE_SPKI="MCowBQYDK2VwAyEA33TfWwnhSH9gUCeTq7jGyNXwKzpF2leg4d+7BRv5XRg="
HELP_VERIFY="https://github.com/$REPO/blob/main/SECURITY.md#verifying-keystand"

MIN_VERSION="1.0.11" # raised with each release

# older_than A B: is dotted version A lower than B?
older_than() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    split(a, x, "."); split(b, y, ".")
    for (i = 1; i <= 3; i++) { if (x[i] + 0 < y[i] + 0) exit 0; if (x[i] + 0 > y[i] + 0) exit 1 }
    exit 1
  }'
}

say() { printf '%s\n' "$*"; }
die() {
  printf 'keystand install: %s\n' "$*" >&2
  exit 1
}

main() {
  base="https://github.com/$REPO/releases"
  proto="=https"
  # Test only (tests/deno/install_test.ts): a fake release in a local folder. Honoured only with
  # KEYSTAND_INSTALL_TEST=1 and a file:// URL, never an http(s) host.
  ssh_key=$RELEASE_SSH_KEY spki=$RELEASE_SPKI
  if [ "${KEYSTAND_INSTALL_TEST:-}" = 1 ] && [ -n "${KEYSTAND_INSTALL_TEST_BASE:-}" ]; then
    case "$KEYSTAND_INSTALL_TEST_BASE" in
      file:///*) base=$KEYSTAND_INSTALL_TEST_BASE proto="=file" ;;
      *) die "KEYSTAND_INSTALL_TEST_BASE must be a file:// URL" ;;
    esac
    # ... signed by a throwaway test key (only together with the file:// release above)
    ssh_key=${KEYSTAND_INSTALL_TEST_SSH_KEY:-$ssh_key}
    spki=${KEYSTAND_INSTALL_TEST_SPKI:-$spki}
  fi

  [ -n "${HOME:-}" ] || die "HOME is not set"
  dir=${KEYSTAND_INSTALL_DIR:-"$HOME/.local/bin"}

  target=$(detect_target)
  need tar
  need mktemp
  if ! command -v curl > /dev/null 2>&1 && ! command -v wget > /dev/null 2>&1; then
    die "needs curl or wget"
  fi

  tmp=$(mktemp -d 2> /dev/null || mktemp -d -t keystand)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM

  version=${KEYSTAND_VERSION:-}
  version=${version#v}
  if [ -z "$version" ]; then
    version=$(latest_version)
    # "latest" comes from an unsigned redirect: an old release is validly signed, so refuse to be sent back to one
    if [ -z "${KEYSTAND_INSTALL_TEST:-}" ]; then
      case "$version" in
        *[!0-9.]*) die "GitHub says the latest Keystand is $version, which isn't a normal release; not installing" ;;
      esac
    fi
    if [ -z "${KEYSTAND_INSTALL_TEST:-}" ] && older_than "$version" "$MIN_VERSION"; then
      die "GitHub says the latest Keystand is $version, but this installer expects $MIN_VERSION or newer; not installing"
    fi
  fi
  case "$version" in
    [0-9]*) ;;
    *) die "not a version: $version" ;;
  esac
  case "$version" in
    *[!0-9A-Za-z.-]*) die "not a version: $version" ;;
  esac

  name="keystand-$version-$target"
  archive="$name.tar.gz"
  url="$base/download/v$version"

  say "Installing Keystand $version ($target) into $dir"
  fetch "$url/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download SHA256SUMS for $version"
  # Two signatures over SHA256SUMS by the same key; a missing one just leaves that verifier nothing to accept.
  fetch "$url/SHA256SUMS.sig" "$tmp/SHA256SUMS.sig" 2> /dev/null || rm -f "$tmp/SHA256SUMS.sig"
  fetch "$url/SHA256SUMS.ed25519" "$tmp/SHA256SUMS.ed25519" 2> /dev/null || rm -f "$tmp/SHA256SUMS.ed25519"
  verify_sums "$tmp"
  fetch "$url/$archive" "$tmp/$archive" || die "could not download $archive"

  want=$(awk -v f="$archive" '{ n = $2; sub(/^\*/, "", n); if (n == f) print $1 }' "$tmp/SHA256SUMS")
  case "$want" in
    "" | *[!0-9a-f]*) die "SHA256SUMS has no valid line for $archive; not installing" ;;
  esac
  [ "${#want}" -eq 64 ] || die "SHA256SUMS has no valid line for $archive; not installing"
  got=$(sha256_of "$tmp/$archive")
  [ "$got" = "$want" ] || die "checksum mismatch for $archive (expected $want, got $got); not installing"
  say "Checksum OK ($archive)"

  mkdir "$tmp/x"
  tar -xzf "$tmp/$archive" -C "$tmp/x" || die "could not unpack $archive"
  for b in keystand keystand-helper; do
    [ -f "$tmp/x/$name/$b" ] || die "$archive has no $b"
  done

  mkdir -p "$dir" || die "could not create $dir"
  for b in keystand keystand-helper; do
    cp "$tmp/x/$name/$b" "$dir/.$b.new.$$" || die "could not write to $dir"
    chmod 755 "$dir/.$b.new.$$"
    mv -f "$dir/.$b.new.$$" "$dir/$b" || die "could not write $dir/$b"
  done
  # macOS archives also carry the Playwright runner (older ones don't)
  if [ -f "$tmp/x/$name/keystand-playwright" ]; then
    b=keystand-playwright
    cp "$tmp/x/$name/$b" "$dir/.$b.new.$$" || die "could not write to $dir"
    chmod 755 "$dir/.$b.new.$$"
    mv -f "$dir/.$b.new.$$" "$dir/$b" || die "could not write $dir/$b"
  fi
  say "Installed $dir/keystand and $dir/keystand-helper"
  "$dir/keystand" --version || die "$dir/keystand does not run on this machine"

  # The unpacked extension (the same files as the Web Store zip; releases before it was bundled have none).
  ext=
  if [ -f "$tmp/x/$name/extension/manifest.json" ]; then
    ext="$HOME/.local/share/keystand/extension"
    mkdir -p "$HOME/.local/share/keystand" || die "could not create $HOME/.local/share/keystand"
    rm -rf "$ext.new.$$"
    cp -R "$tmp/x/$name/extension" "$ext.new.$$" || die "could not write $ext"
    rm -rf "$ext"
    mv "$ext.new.$$" "$ext" || die "could not write $ext"
    say "Chrome extension (unpacked): $ext"
  fi

  case ":${PATH:-}:" in
    *":$dir:"*) cmd=keystand helper=keystand-helper ;;
    *)
      cmd="$dir/keystand" helper="$dir/keystand-helper"
      say ""
      say "$dir is not on your PATH. Add it, e.g. in ~/.profile or ~/.zshrc:"
      say "  export PATH=\"$dir:\$PATH\""
      ;;
  esac
  # Start it now and at every login, so nobody has to. KEYSTAND_NO_START=1 skips this. Without a login service
  # (some Linux systems) it is started in the background for this session.
  running=
  if [ -z "${KEYSTAND_INSTALL_TEST:-}" ] && [ -z "${KEYSTAND_NO_START:-}" ] && [ -n "${HOME:-}" ]; then
    mkdir -p "$HOME/.keystand" 2> /dev/null
    if (cd "$HOME" && "$dir/keystand" start > /dev/null 2>&1); then
      running=1
    else
      pgrep -f "keystand-helper serve" > /dev/null 2>&1 ||
        (cd "$HOME" && nohup "$dir/keystand-helper" serve < /dev/null > "$HOME/.keystand/helper.log" 2>&1 &)
      sleep 2
      pgrep -f "keystand-helper serve" > /dev/null 2>&1 && running=1
    fi
  fi
  say ""
  if [ -n "$running" ]; then
    say "Keystand is running, and starts again when you log in. Turn that off: $cmd stop"
  else
    say "Start it: $cmd start"
  fi
  say ""
  # macOS: the Playwright Extension is the way that needs nothing of ours in the Web Store, so it comes first.
  if [ -f "$tmp/x/$name/keystand-playwright" ]; then
    say "Next, with Microsoft's Playwright Extension:"
    say "  1. Add it to Chrome (link on https://keystand.dev/setup/)"
    say "  2. Allow Keystand to work in Chrome: $cmd setup"
    say "  3. Connect: $cmd pair playwright   (click Copy on the page that opens)"
    say "  4. Get a key: $cmd get groq   (type yes when it asks)"
    say ""
    say "The Keystand extension is coming soon to the Chrome Web Store."
    return 0
  else
    say "Next:"
  fi
  # The same four steps the setup page and README.txt show (tests/deno/install_test.ts keeps them in step).
  if [ -n "$ext" ]; then
    say "  1. Add the extension to Chrome: open chrome://extensions, turn on Developer mode (top right),"
    say "     click Load unpacked and pick this folder: $ext"
    case "$(uname -s)" in
      Darwin) say "     (in the folder picker, Cmd+Shift+G and paste that path)" ;;
      *) say "     (in the folder picker, Ctrl+L and paste that path)" ;;
    esac
  else
    say "  1. Add the Keystand extension to Chrome: https://keystand.dev/docs/#install"
  fi
  say "  2. On the Keystand setup page that opens, click Allow automation."
  say "  3. Pair: $cmd pair <code>   (the code is on the setup page)"
  say "  4. Your first key: $cmd tour"
  say "  Stuck? $cmd doctor"
  return 0
}

need() {
  command -v "$1" > /dev/null 2>&1 || die "needs $1"
}

detect_target() {
  os=$(uname -s)
  arch=$(uname -m)
  case "$os" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    MINGW* | MSYS* | CYGWIN*) die "on Windows use PowerShell: irm https://keystand.dev/install.ps1 | iex" ;;
    *) die "no Keystand build for $os" ;;
  esac
  case "$arch" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) die "no Keystand build for $os on $arch" ;;
  esac
  # An x64 shell under Rosetta on Apple silicon: install the native build.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2> /dev/null || echo 0)" = 1 ]; then
    arch=arm64
  fi
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    die "the Linux builds need glibc; musl (e.g. Alpine) is not supported"
  fi
  printf '%s-%s\n' "$os" "$arch"
}

fetch() { # url file
  if command -v curl > /dev/null 2>&1; then
    curl --proto "$proto" --proto-redir "$proto" --tlsv1.2 -fsSL --retry 2 -o "$2" "$1"
  elif [ "$proto" = "=https" ]; then
    wget --https-only -q -O "$2" "$1"
  else
    die "the test mode needs curl"
  fi
}

latest_version() {
  if [ "$proto" = "=file" ]; then
    fetch "$base/latest" "$tmp/latest" || die "no latest release"
    v=$(cat "$tmp/latest")
  elif command -v curl > /dev/null 2>&1; then
    # github.com/<repo>/releases/latest redirects to .../releases/tag/v<version>
    final=$(curl --proto "$proto" --proto-redir "$proto" --tlsv1.2 -fsSL -o /dev/null -w '%{url_effective}' "$base/latest") ||
      die "could not find the latest release (set KEYSTAND_VERSION)"
    v=${final##*/tag/}
    [ "$v" != "$final" ] || die "could not find the latest release (set KEYSTAND_VERSION)"
  else
    v=$(wget --https-only --max-redirect=0 -S -O /dev/null "$base/latest" 2>&1 |
      sed -n 's|^ *Location: .*/tag/\([^[:space:]]*\).*$|\1|p' | tail -n 1)
  fi
  [ -n "$v" ] || die "could not find the latest release (set KEYSTAND_VERSION)"
  printf '%s\n' "${v#v}"
}

# SHA256SUMS must carry a valid signature by the pinned release key, else nothing is installed (fail closed).
# Either verifier accepting is enough: both check the same key. ssh-keygen -Y verify (OpenSSH >= 8.1) is on every
# macOS since 10.15 and most Linux; openssl pkeyutl -rawin covers OpenSSL >= 1.1.1 (macOS's LibreSSL has no Ed25519).
verify_sums() { # dir holding SHA256SUMS(.sig, .ed25519)
  d=$1
  tried=""
  if [ -s "$d/SHA256SUMS.sig" ] && command -v ssh-keygen > /dev/null 2>&1; then
    tried="ssh-keygen"
    printf '%s namespaces="%s" %s\n' keystand-release keystand-release "$ssh_key" > "$d/allowed_signers"
    if ssh-keygen -Y verify -f "$d/allowed_signers" -I keystand-release -n keystand-release \
      -s "$d/SHA256SUMS.sig" < "$d/SHA256SUMS" > "$d/verify.log" 2>&1; then
      say "Signature OK (SHA256SUMS, Keystand release key, checked with ssh-keygen)"
      return 0
    fi
  fi
  if [ -s "$d/SHA256SUMS.ed25519" ] && command -v openssl > /dev/null 2>&1; then
    tried="${tried:+$tried and }openssl"
    printf '%s\n' "-----BEGIN PUBLIC KEY-----" "$spki" "-----END PUBLIC KEY-----" > "$d/release.pem"
    if openssl pkeyutl -verify -pubin -inkey "$d/release.pem" -rawin -in "$d/SHA256SUMS" \
      -sigfile "$d/SHA256SUMS.ed25519" > "$d/verify.log" 2>&1; then
      say "Signature OK (SHA256SUMS, Keystand release key, checked with openssl)"
      return 0
    fi
  fi
  if [ ! -s "$d/SHA256SUMS.sig" ] && [ ! -s "$d/SHA256SUMS.ed25519" ]; then
    die "release $version has no signature (SHA256SUMS.sig); not installing. See $HELP_VERIFY"
  fi
  if [ -z "$tried" ]; then
    die "needs ssh-keygen (OpenSSH 8.1 or later) or openssl (1.1.1 or later) to check the release signature; not installing. See $HELP_VERIFY"
  fi
  die "the signature on SHA256SUMS did not verify with the pinned Keystand release key (tried $tried); not installing.
  Either the download was changed, or this machine's ssh-keygen is older than OpenSSH 8.1 and its openssl has no
  Ed25519 (LibreSSL). Verify by hand: $HELP_VERIFY"
}

sha256_of() {
  if command -v sha256sum > /dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum > /dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  elif command -v openssl > /dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{ print $NF }'
  else
    die "needs sha256sum, shasum or openssl to check the download"
  fi
}

main "$@"
