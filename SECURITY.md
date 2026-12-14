# Security policy

Keystand drives a logged-in browser and handles API keys, so security reports are taken seriously.

## Reporting a vulnerability

Please report privately. Do not open a public issue or pull request for a security problem.

1. Use GitHub private vulnerability reporting: go to the **Security** tab of this repository and choose **Report a vulnerability** (https://github.com/indraneelk/keystand/security/advisories/new).
2. Include what you found, the steps to reproduce, the affected version or commit, and the impact you expect.
3. Never include real API keys, tokens or personal data in a report. If you captured one by accident, revoke it first.

You can expect an acknowledgement within 7 days and a status update within 30 days. Fixes are released first, then the advisory is published and credit given (if you want it).

## What is in scope

- The helper (`keystand serve`, loopback server on 127.0.0.1:8798), the CLI, the Chrome extension, and the key stores (`src/helper/stores/`).
- The signed recipe feed: signature verification, anti-rollback, the domain guard, and recipe lint. A recipe that could run outside its declared domains, leak a key, or clobber an environment variable is a vulnerability.
- Anything that lets a web page, another local user, or a malicious recipe read a key, or make Keystand mint or revoke keys without the user's approval.

## What is out of scope

- A site changing its dashboard so a recipe stops working (file a "broken recipe" issue instead).
- Keys the user already stored somewhere else, or weaknesses in third-party stores (1Password, Doppler and so on).
- Attacks that need an already-compromised machine or browser profile.

## Recipes and trust

Only recipes verified and signed by the maintainer are shipped in the feed. Recipe submissions are leads: they are re-verified and re-signed, never merged or signed as-is. If you believe a published recipe is malicious or unsafe, report it privately as above.

## Verifying Keystand

Keystand signs what it ships with two Ed25519 keys, pinned in this repository. They are different keys, so one leaking does not let anyone sign for the other.

| Key | Signs | Pinned in | Fingerprint |
|---|---|---|---|
| `keystand-release-1` | every release's `SHA256SUMS` (which lists the SHA-256 of every archive and the extension zip) | `tools/release_sign.ts` (`RELEASE_KEYS`), `site/install.sh` | `sha256:651b:34ee:eabf:d6d6:3583:423b:c700:70e7`, OpenSSH `SHA256:DNPc+b9nSfBCeIa7uZ7KmQD3l4PQzfLK942FaAraLw0` |
| `keystand-main-1` | the recipe feed (`recipes.json`) | `src/core/feed.ts` and `extension/bundled.js` (`TRUSTED_KEYS`) | `sha256:894a:62aa:370d:1ec3:a0c4:54cc:59eb:32f9`, OpenSSH `SHA256:cqLIIPzoNgl/t3V54400igeG/57RgIMSYXxaFxsN+HE` |

The public keys, base64 of the 32 raw bytes: release `33TfWwnhSH9gUCeTq7jGyNXwKzpF2leg4d+7BRv5XRg=`, feed `9C0uEoevqa6dHpbR2VmkhZmt/tQYGWPX73sMlzkJ8zk=`. The `sha256:` fingerprint is the first 16 bytes of SHA-256 over those raw bytes; the OpenSSH one is what `ssh-keygen` prints. `deno task release pins` prints every form from the pinned key. Compare them against this file in the repository, not against a copy served next to the download.

### What protects a download

- **Signature.** The release key signs `SHA256SUMS`. That key is never on GitHub: the maintainer signs each release offline after the build. A compromised GitHub account or workflow can replace archives and `SHA256SUMS`, but cannot make a signature that verifies under the pinned key.
- **Checksums.** `SHA256SUMS` then ties each archive to the signature.
- **Provenance.** GitHub attests that each archive (and `SHA256SUMS`) was built by `.github/workflows/release.yml` from the tagged commit. This is independent of the release key: it shows *where* a file was built, the signature shows the maintainer *approved* it.
- **The installer.** `curl -fsSL https://keystand.dev/install.sh | sh` checks the signature (with `ssh-keygen`, or `openssl` 1.1.1+ when OpenSSH is older than 8.1) before it reads `SHA256SUMS`, then the checksum, and installs nothing if either fails. It never runs the downloaded binary to check anything. On Windows, `irm https://keystand.dev/install.ps1 | iex` does the same with `ssh-keygen -Y verify` from Windows' OpenSSH Client (8.1 or later; there is no `openssl` fallback) against the same pinned key, and refuses to install when it can't verify; it needs no administrator rights and changes only your user PATH. The Windows binaries are not Authenticode-signed. Read the script before you pipe it to `sh`; it is short and its pinned key is the one above.
- **Limit:** a signature proves a release is one the maintainer signed, not that it is the newest. Someone controlling the download host could serve an older signed release as "latest". The archive name carries the version, so set `KEYSTAND_VERSION` to the release you expect when that matters.
- Homebrew pins each archive's SHA-256 in the formula, which is generated only from a signed `SHA256SUMS`. npm packages carry npm's own integrity hashes and are staged only from a signed release; npm does not re-check the release signature on your machine.

### Verify a download by hand

macOS or Linux, OpenSSH 8.1 or later (every macOS since 10.15). Set the version and your platform:

```sh
v=2.0.0 t=darwin-arm64     # darwin-x64, linux-x64, linux-arm64
base=https://github.com/indraneelk/keystand/releases/download/v$v
curl -fLO "$base/SHA256SUMS" -O "$base/SHA256SUMS.sig" -O "$base/keystand-$v-$t.tar.gz"
echo 'keystand-release namespaces="keystand-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN9031sJ4Uh/YFAnk6u4xsjV8Cs6RdpXoOHfuwUb+V0Y' > keystand_signers
ssh-keygen -Y verify -f keystand_signers -I keystand-release -n keystand-release -s SHA256SUMS.sig < SHA256SUMS
shasum -a 256 -c --ignore-missing SHA256SUMS    # Linux: sha256sum -c --ignore-missing SHA256SUMS
```

`ssh-keygen` must print `Good "keystand-release" signature ... SHA256:DNPc+b9nSfBCeIa7uZ7KmQD3l4PQzfLK942FaAraLw0`, and the checksum line must say `OK`. With OpenSSL 1.1.1 or later instead of OpenSSH (not macOS's built-in LibreSSL, which has no Ed25519):

```sh
curl -fLO "$base/SHA256SUMS.ed25519"
printf '%s\n' '-----BEGIN PUBLIC KEY-----' 'MCowBQYDK2VwAyEA33TfWwnhSH9gUCeTq7jGyNXwKzpF2leg4d+7BRv5XRg=' '-----END PUBLIC KEY-----' > keystand-release.pem
openssl pkeyutl -verify -pubin -inkey keystand-release.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.ed25519
```

### Verify build provenance

With the GitHub CLI (`gh`, logged in):

```sh
gh attestation verify "keystand-$v-$t.tar.gz" --repo indraneelk/keystand \
  --source-ref "refs/tags/v$v" --signer-workflow indraneelk/keystand/.github/workflows/release.yml
```

It checks a Sigstore-signed SLSA provenance statement: the file's SHA-256, the repository, the workflow and the tag it ran on. It works for every archive, the extension zip and `SHA256SUMS`. It proves which workflow built the file, not that the code is good; the signature above is the maintainer's approval of the release.

### The recipe feed

The helper (never the extension) pulls `recipes.json` and `recipes.json.sig` from `https://indraneelk.github.io/keystand-recipes/v1/` every hour (`src/helper/feedpull.ts`) and keeps it only if all of these hold (`verifyBundle` and `versionOk` in `src/core/feed.ts`):

- an Ed25519 signature over the exact bytes of `recipes.json`, by a key in the pinned `TRUSTED_KEYS` (a placeholder-only list disables the feed);
- every recipe matches the SHA-256 hash listed for it in the signed bundle;
- **anti-rollback:** the bundle's `version` is not older than the last one accepted on this machine (`~/.keystand/feed/state.json`), so an old, validly signed feed can't be replayed;
- recipes in the feed are data, not code: the engine interprets them, each acts only on its own declared domains, and the extension never fetches a recipe (it has a verified snapshot in its package and the recipe each helper job carries).

The feed can also carry a signed **block list** (`src/core/blocklist.ts`; [docs/recipes.md](docs/recipes.md#the-block-list)): entries naming a site, one recipe hash or a domain, with a fixed reason code. It shares the feed's signature and anti-rollback; the list in force is the one in the newest verified bundle that carries one, so a feed without the field never lifts a block. It is enforced by the helper (and by the CLI for the key checks it runs itself), never by the extension, which fetches nothing: a blocked site gets no job, no reuse check and no key sent to its check endpoint. It does not stop a popup run started with no helper running, or a recipe the user taught in that browser, and it deletes nothing. There is no expiry on the feed (re-signing is not automated), so a mirror can withhold a newer block list, just as it can withhold newer recipes. The block list is signed with the feed key, not an offline key: whoever holds the feed key can add or lift blocks. There is no local command to lift a block.

The host is only transport: a mirror (or an attacker in the middle) can withhold updates but not change one. The feed key is used by the `publish` workflow (a GitHub Actions secret in a protected environment), so unlike the release key, a compromised maintainer GitHub account could sign a feed. What bounds such a recipe is the helper, not the signature: it caps every recipe's domains (feed, bundled, dev or your own) by the site registry baked into the binary (a multi-tenant root such as `atlassian.net` matches only itself), and a key check sends a stored key only to those domains and reads only two non-secret env vars, so a recipe for a registry site can't send a stored key off that site's registered domains through a check. It can still act anywhere on those domains in your logged-in browser; a recipe for a site the registry doesn't list acts on the domains it declares (and gets no key check); and the extension's popup runs use its bundled snapshot, which this cap doesn't cover. Anti-rollback stops replays, not new signatures. To check a feed yourself from a checkout: `curl -fsSLO https://indraneelk.github.io/keystand-recipes/v1/recipes.json -O https://indraneelk.github.io/keystand-recipes/v1/recipes.json.sig`, then `deno task sign-bundle verify recipes.json` or `node tools/verify_bundle.js recipes.json`.

### Build from source and compare

```sh
git clone https://github.com/indraneelk/keystand && cd keystand && git checkout v$v
deno task release build --targets "$t"           # dist/release/, the same command release.yml runs
shasum -a 256 dist/release/keystand-$v-$t.tar.gz
```

Use the Deno version `release.yml` pins (`DENO_VERSION`, 2.9.8 today); a different Deno gives a different binary. Builds are reproducible, with limits stated plainly:

- `deno compile` records a modification time for every embedded source file, so two builds of the same commit used to differ. The release build now sets one fixed time on every embedded and archived file (`SOURCE_DATE_EPOCH`, else the commit time) and writes the archives itself (sorted, owner 0, fixed modes, no timestamps in the gzip header; zips with a sorted list, no extra fields, UTC). Tested 2026-12-09 on macOS: two full `deno task release build` runs, the second from a copy of the tree at another path with fresh file times, gave byte-identical `linux-x64`, `linux-arm64` and `windows-x64` archives and extension zip.
- **macOS archives are not byte-identical**, and the reason is narrow: when Deno cross-compiles for macOS it ad-hoc signs the binary with an identifier that contains the builder's process id (`sui_sign_<pid>-…`). Strip the signature from both copies and compare the rest, which was identical in the same test: `codesign --remove-signature keystand` on each (macOS), then `shasum -a 256`. When the release is signed and notarized with an Apple Developer ID, the same applies: compare after removing the signature.
- Not yet tested: a Linux build against the macOS one, and either against a CI-built release (no release has been made). The extension zip also includes the signed recipe snapshot the release workflow downloads at build time; take `extension/recipes.json(.sig)` from the released zip to compare.

If your build does not match a release, report it privately as above.
