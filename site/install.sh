#!/bin/sh
# Keystand installer, served at https://keystand.dev/install.sh (copied there by site/build.ts).
#
#   curl -fsSL https://keystand.dev/install.sh | sh
#
# Downloads the archive for this OS and CPU from the latest GitHub release of indraneelk/keystand (or the one
# KEYSTAND_VERSION names), checks its SHA-256 against the release's SHA256SUMS (no match, no install), and puts
# keystand and keystand-helper into ~/.local/bin. It never uses sudo and never writes outside that folder.
#
#   KEYSTAND_VERSION=2.0.0      install that release instead of the latest (the only setting that changes what
#                               is downloaded; the host is always https://github.com)
#   KEYSTAND_INSTALL_DIR=DIR    install into DIR instead of ~/.local/bin
#
# Windows: use `npm install -g keystand`, or the windows-x64 zip on the release page.
set -eu

REPO="indraneelk/keystand"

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
  if [ "${KEYSTAND_INSTALL_TEST:-}" = 1 ] && [ -n "${KEYSTAND_INSTALL_TEST_BASE:-}" ]; then
    case "$KEYSTAND_INSTALL_TEST_BASE" in
      file:///*) base=$KEYSTAND_INSTALL_TEST_BASE proto="=file" ;;
      *) die "KEYSTAND_INSTALL_TEST_BASE must be a file:// URL" ;;
    esac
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
  say "Installed $dir/keystand and $dir/keystand-helper"
  "$dir/keystand" --version || die "$dir/keystand does not run on this machine"

  case ":${PATH:-}:" in
    *":$dir:"*) cmd=keystand helper=keystand-helper ;;
    *)
      cmd="$dir/keystand" helper="$dir/keystand-helper"
      say ""
      say "$dir is not on your PATH. Add it, e.g. in ~/.profile or ~/.zshrc:"
      say "  export PATH=\"$dir:\$PATH\""
      ;;
  esac
  say ""
  say "Next:"
  say "  1. $cmd setup   (once: pair the extension, approvals, your coding agent)"
  say "     $cmd doctor"
  say "  2. Install the Keystand Chrome extension: https://keystand.dev/docs/#install"
  say "  3. Start the helper from your home folder: cd ~ && $helper serve"
  say "  4. Pair it with the code the extension shows: $cmd pair <code>"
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
    MINGW* | MSYS* | CYGWIN*) die "on Windows use 'npm install -g keystand' or the windows-x64 zip from https://github.com/$REPO/releases" ;;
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
