# Releasing Keystand

Written 2026-12-07. The goal: launch is "push a tag". Everything below is built and dry-run tested; **nothing has been
published** (no tag, no GitHub release, no npm package, no tap, no store listing).

What ships is the Deno build: `keystand` (the CLI) and `keystand-helper` (the helper, `serve` on 127.0.0.1:8798), plus
the Chrome extension.

## What a release contains

| File                                                                                                   | Made by                                                                       | Used by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keystand-<v>-<target>.tar.gz` (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`)              | `tools/release.ts build`                                                      | install.sh, Homebrew, npm staging, manual download. Each archive (the Windows zip too) also holds `extension/`, the same files as the extension zip, until the Web Store listing is live: install.sh puts it in `~/.local/share/keystand/extension`, install.ps1 in `%LOCALAPPDATA%\Keystand\extension`, Homebrew in `$(brew --prefix)/share/keystand/extension`, and each prints that folder with the three clicks (chrome://extensions, Developer mode, Load unpacked). It is covered by `SHA256SUMS` and the signature like the rest of the archive. Once the store listing is live, drop it (`copyExtension` in `build`) and point step 1 at the store |
| `keystand-<v>-windows-x64.zip`                                                                         | same                                                                          | `site/install.ps1`, npm (`@keystand/win32-x64`), manual download. **Untested at run time** until the manual plan in [windows.md](windows.md#manual-test-plan) has been run on a real machine                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `keystand-extension-<v>.zip`                                                                           | same (extension/ minus dotfiles, `.ts`, `.md`, maps)                          | the Chrome Web Store upload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `SHA256SUMS` (`sha256sum` format, every archive and the extension zip)                                 | `tools/release.ts sums`                                                       | install.sh (fail closed), Homebrew formula, npm staging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SHA256SUMS.sig` (OpenSSH SSHSIG, namespace `keystand-release`) and `SHA256SUMS.ed25519` (raw Ed25519) | `tools/release.ts sign`, **by the maintainer, offline** (below)               | install.sh (fail closed: no valid signature by the pinned key, no install), `release formula`/`npm`, people verifying by hand (SECURITY.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Build provenance attestations (every archive, the extension zip, `SHA256SUMS`)                         | `actions/attest-build-provenance` in `release.yml` `package`, tag pushes only | `gh attestation verify <file> --repo keystandhq/keystand`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `keystand.rb`                                                                                          | `tools/release.ts formula` from `packaging/homebrew/keystand.rb`              | copy into the tap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| npm packages (staged in `dist/release/npm/`, not attached)                                             | `tools/release.ts npm`                                                        | `npm publish` by a human                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The macOS archives also hold `keystand-playwright` (`tools/pw_bin.ts`, ~85 MB: the Playwright runner). It is signed and
notarized with the other two, and the installer, the formula, the npm platform packages and `keystand update` install it
when it is there.

Each archive holds one folder `keystand-<v>-<target>/` with `keystand`, `keystand-helper`, `LICENSE`,
`THIRD_PARTY_NOTICES`, `README.txt`. Both binaries are `deno compile --target <triple>` with exactly the profile flags
of `src/permissions.ts` (`phase4-cli`, `phase4-helper`), the same as `deno task compile`.

**Version:** one source of truth, `deno.json` `"version"`. `tools/compile.ts` reads it into
`src/generated/build_info.ts` (what `keystand --version` prints); the release workflow refuses a tag that isn't
`v<version>`.

## Build and dry-run locally

```sh
deno task release build                       # every target -> dist/release/ (about 5 x 2 binaries, ~3 min)
deno task release build --targets darwin-arm64,linux-x64
deno task release formula                     # dist/release/keystand.rb
deno task release npm                         # dist/release/npm/{keystand,darwin-arm64,...}
for d in dist/release/npm/*/; do (cd "$d" && npm pack --dry-run); done
deno test -A tests/deno/install_test.ts       # install.sh against a fake file:// release
```

Cross-compiling needs network once per target (Deno downloads its `denort` runtime for that target).

## The workflows

- **`.github/workflows/release.yml`**: on a pushed tag `v*`: `test` (checks out the keystand-recipes commit
  `recipes.lock.json` pins into `recipes/` with `KEYSTAND_RECIPES_TOKEN`, then the full tier, `tools/test_full.sh`, plus
  `deno task compile` for the binary tests) → `build` (every target on Linux) → `macos` (sign and notarize when the
  `APPLE_*` secrets exist, otherwise pass the archives through) → `package` (SHA256SUMS after signing, formula, npm
  staging, `npm pack --dry-run` of every package, install.sh installing the real linux-x64 archive) → `smoke` (the
  native binaries run on Linux x64/arm64, macOS arm64 and Windows) → `release` (a **draft** GitHub release with
  `--generate-notes`; a version with `-` is marked prerelease). On a tag push `package` also makes a **build provenance
  attestation** (`actions/attest-build-provenance`, pinned by commit) for every archive, the extension zip and
  `SHA256SUMS`: a Sigstore-signed statement that the file was built by `release.yml` at that tag and commit. The
  install.sh check in `package` signs the real SHA256SUMS with a throwaway key made in that step and checks that the
  unsigned release is refused. **Run workflow** (workflow_dispatch) is the dry run: everything except the attestations
  and `release`; download the `release` artifact from the run. Attestations need a public repo (or GitHub Enterprise
  Cloud for a private one).
- **`.github/workflows/site.yml`**: builds `site/dist` (site and install tests first) and deploys it with
  `wrangler pages deploy` to the Cloudflare Pages project `keystand-site`, branch `main`, on pushes to main that touch
  site inputs, after every successful "publish recipes" run, or by hand. Without the two secrets it builds but doesn't
  deploy. `/install.sh` is part of every deploy (`site/build.ts` copies `site/install.sh`).
- **www to the apex (a Cloudflare dashboard rule, not in the repo).** `www.keystand.dev` serves the same pages as
  `keystand.dev` (canonicals point at the apex, but nothing redirects). `_redirects` can't match a hostname (the
  Cloudflare docs list "domain-level redirects" as unsupported), and a `_worker.js` in `site/dist` would run in front of
  every request (advanced mode ignores `functions/`, and the docs say `_redirects` and `_headers` don't apply to
  responses a Function makes), which risks `_redirects`, `_headers`, `install.sh` and `llms.txt` for a cosmetic win. A
  zone rule runs in front of Pages and touches only the one host. Create it once: Cloudflare dashboard, keystand.dev
  zone, Rules > Redirect Rules > Create rule (a single redirect; the free plan allows it):
  - Name: `www to apex`
  - When incoming requests match, custom filter expression: `(http.host eq "www.keystand.dev")`
  - Then: type Dynamic, expression `concat("https://keystand.dev", http.request.uri.path)`, status code 301, and tick
    **Preserve query string**.
  - Or run `tools/www_redirect.sh` with `CLOUDFLARE_API_TOKEN` set (Zone > Single Redirect: Edit on keystand.dev; it
    refuses to touch a zone that has other redirect rules).
  - Check: `curl -sI "https://www.keystand.dev/get/openai/?x=1"` shows `301` and
    `location: https://keystand.dev/get/openai/?x=1`; `curl -sI https://keystand.dev/get/openai/` is still 200. The
    `www` DNS record must stay proxied (orange cloud) for the rule to see the request. Docs:
    https://developers.cloudflare.com/pages/configuration/redirects/ and
    https://developers.cloudflare.com/pages/functions/advanced-mode/.
- **`.github/workflows/ci.yml`** (added): `npm pack --dry-run` of the wrapper, and a `workflows` job running actionlint
  and shellcheck on `site/install.sh`. `tests/deno/install_test.ts` runs in every Deno test run.
- **Recipes** are not in this repo: they live in `keystandhq/keystand-recipes` and `recipes.lock.json` pins the commit
  ([recipes.md](recipes.md#where-recipes-live)). Only the `test` job and `site.yml` need them; `build` and the binaries
  don't read `recipes/` (the binaries get official recipes from the signed feed and the extension zip's verified
  snapshot), so a release build never depends on a developer's sibling clone, and GitHub's source tarball (which has no
  `recipes/`) builds the same binaries; running its tests needs `deno task recipes` (network, or a local
  keystand-recipes clone; a tarball has no `.git`, so the cache is `~/.cache/keystand-dev/`). The old `publish.yml`
  (sign and push the feed) was removed; where feed publishing lives now is open (recipes.md, "The feed").

## Secrets, accounts and money (the human's part)

| What                                                                                                                                                                     | Where                                                                    | Needed for                                                                                                                                                          | Cost                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Make the GitHub repo public, **or** publish releases from a public repo                                                                                                  | GitHub                                                                   | install.sh, Homebrew and manual downloads: release assets of a private repo need auth                                                                               | free                   |
| Apple Developer Program membership, a "Developer ID Application" certificate                                                                                             | developer.apple.com                                                      | signed + notarized macOS binaries (optional: unsigned binaries work from curl/brew/npm, which don't set quarantine; a browser download gets the Gatekeeper warning) | USD 99/year            |
| `APPLE_CERTIFICATE_P12` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD` (app-specific password) | repo secrets                                                             | `release.yml` `macos` job                                                                                                                                           |                        |
| npm account with 2FA; the `keystand` name and the `@keystand` org (check both are free first)                                                                            | npmjs.com                                                                | `npm publish`                                                                                                                                                       | free (public packages) |
| `NPM_TOKEN` (granular, publish-only, `@keystand/*` + `keystand`)                                                                                                         | only when publishing from CI is added later; first publishes are by hand |                                                                                                                                                                     |                        |
| Chrome Web Store developer account                                                                                                                                       | chrome.google.com/webstore/devconsole                                    | the extension listing                                                                                                                                               | USD 5 once             |
| Privacy policy URL, permission justifications (`debugger`, `<all_urls>`, `identity.email`, `scripting`)                                                                  | CWS listing form                                                         | CWS review                                                                                                                                                          |                        |
| `keystandhq/homebrew-tap` (public repo)                                                                                                                                  | GitHub                                                                   | `brew install keystandhq/tap/keystand`                                                                                                                              | free                   |
| `CLOUDFLARE_API_TOKEN` (only "Account > Cloudflare Pages > Edit"), `CLOUDFLARE_ACCOUNT_ID`                                                                               | repo secrets (or the `site` environment)                                 | `site.yml`                                                                                                                                                          | free                   |
| Repository variable `KEYSTAND_SERVE_FEED=true` (optional)                                                                                                                | repo variables                                                           | the feed mirror below                                                                                                                                               |                        |
| `KEYSTAND_RECIPES_TOKEN` (fine-grained, read-only Contents on `keystandhq/keystand-recipes`)                                                                             | repo secrets (and the `site` environment's, or repo-level)               | `release.yml` `test`, `site.yml`: fetching the locked recipes while keystand-recipes is private                                                                     | free                   |
| `KEYSTAND_REPO_TOKEN` (fine-grained, read-only Contents on `keystandhq/keystand`)                                                                                        | keystand-recipes repo secrets                                            | its `check.yml` (this repo's linter) while this repo is private; skipped without it                                                                                 | free                   |
| Later: `KEYSTAND_FEED_SIGNING_KEY` and a push credential for the feed                                                                                                    | wherever feed publishing ends up                                         | recipe feed                                                                                                                                                         |                        |

## First release, in order

1. **Decide where releases live.** `keystandhq/keystand` is private today. Either make it public (then nothing changes),
   or create a public `keystandhq/keystand-releases` and change `REPO` in `site/install.sh`, the URLs in
   `packaging/homebrew/keystand.rb`, the npm `repository` fields, and the `release` job (`GH_REPO` plus a token with
   `contents: write` on that repo).
2. **Pick the version** in `deno.json` (e.g. `2.0.0` or `0.9.0`). Avoid a `-suffix` for the launch: GitHub's "latest
   release" skips prereleases, so `install.sh` without `KEYSTAND_VERSION` would find nothing, and npm needs `--tag next`
   for a prerelease. Then `deno task compile` (regenerates `build_info.ts`) and update `tests/deno/binary_test.ts`'s
   version regex if it no longer matches.
3. **Set the Cloudflare secrets** and run `site.yml` by hand once; check that keystand.dev still looks right and that
   `https://keystand.dev/install.sh` serves the script. Check the Pages project's production branch is `main` (else
   change `--branch`).
4. **Dry run:** Actions → release → Run workflow. Download the `release` artifact; on a Mac run
   `shasum -a 256 -c SHA256SUMS`, unpack darwin-arm64, run `keystand --version` and `keystand doctor`.
5. (Optional) **Apple signing:** add the six `APPLE_*` secrets, dry-run again, check the `macos` job notarized both
   darwin archives (`spctl -a -vv -t install` on the binary prints `Notarized Developer ID`).
6. **Tag:** `git tag v<version> && git push origin v<version>`. Wait for the draft release.
7. **Sign the draft, offline** (the release key never goes to GitHub):
   ```sh
   rm -rf dist/release && gh release download v<version> --dir dist/release
   for f in dist/release/*.tar.gz dist/release/*.zip dist/release/SHA256SUMS; do
     gh attestation verify "$f" --repo keystandhq/keystand --source-ref refs/tags/v<version> \
       --signer-workflow keystandhq/keystand/.github/workflows/release.yml || break
   done
   deno task release sign      # ~/.keystand/release-signing.private.json -> SHA256SUMS.sig + SHA256SUMS.ed25519
   deno task release verify    # both signatures under the pinned key, every checksum
   gh release upload v<version> dist/release/SHA256SUMS.sig dist/release/SHA256SUMS.ed25519
   ```
   You sign what you checked: the attestations show the files came from `release.yml` at this tag, `sign` signs that
   SHA256SUMS. Never sign a SHA256SUMS you rebuilt or edited by hand.
8. **Review the draft** (assets: 5 archives, extension zip, `SHA256SUMS`, `SHA256SUMS.sig`, `SHA256SUMS.ed25519`,
   `keystand.rb`; notes), then **Publish release**. From now `curl -fsSL https://keystand.dev/install.sh | sh` works
   (without the two signature files it refuses to install).
9. **Homebrew:** create `keystandhq/homebrew-tap`; in the signed `dist/release/` of step 7 run
   `deno task release formula` (it checks the signature first; the draft's `keystand.rb` was staged unchecked), copy
   `dist/release/keystand.rb` to `Formula/keystand.rb`, push, then
   `brew install keystandhq/tap/keystand && brew test keystand`.
10. **npm** (by hand, 2FA): in the signed `dist/release/` of step 7 run `deno task release npm` (signature, then every
    checksum), and publish the **platform packages first**, the wrapper last:
    `for p in darwin-arm64 darwin-x64 linux-x64 linux-arm64 win32-x64; do (cd dist/release/npm/$p && npm publish --access public); done`
    then `(cd dist/release/npm/keystand && npm publish)`. Check `npx keystand --version` on a clean machine.
11. **Chrome Web Store:** upload `keystand-extension-<v>.zip`. Before: rename "Keystand (prototype)" in
    `extension/manifest.json`, set its `version` (CWS needs 1-4 dot-separated integers; it is 0.2.0 today and is not
    tied to the binary version), fill the listing and permission justifications. Review can take days; ship the CLI
    first with "Load unpacked" instructions if needed.
12. **Point people at it:** the docs quickstart install step and the homepage hero (`site/docs.ts`, `site/build.ts`)
    still say `git clone` + `deno task compile`; switch them to `curl -fsSL https://keystand.dev/install.sh | sh` (and
    brew/npm) once step 8 is done, and the "Add to Chrome" button to the store link once step 11 is done.

13. **Announce it to installed copies** (only after step 8, and after step 11 for a new extension version):
    `deno task release latest` writes `release/latest.json`
    (`{"cli": "<deno.json version>", "extension": "<manifest
    version>"}`; `--cli`, `--extension`, `--min-cli`,
    `--min-extension` override; a `-suffix` version is refused). Commit it, then build, sign and publish the recipe feed
    as usual (`deno task feed`, copy into `keystand-recipes`). The feed carries it as its signed `release` block; within
    an hour every helper has it, `keystand update` and `keystand doctor` show the new CLI, and the extension's popup
    shows the update card (toolbar badge `UPD`). Raise `minCli` / `minExtension` only when older copies really stop
    working with the current recipes: below them the popup says "Update needed" (badge `OLD`). Never write a version
    that isn't downloadable yet: people would be told to run a command that installs nothing new.

**Later releases:** bump `deno.json`, `deno task compile`, commit, tag, sign the draft (step 7), review, publish;
regenerate the tap formula and stage npm from the signed folder (steps 9 and 10); then step 13.

## How installed copies learn about an update

- **CLI:** `keystand update` (and one `keystand doctor` warning) compares this binary's version with the signed feed's
  `release.cli` and prints one fixed command for how it was installed, picked from the executable's path: Homebrew
  (`/Cellar/`, `/homebrew/`, linuxbrew) `brew upgrade keystand`; npm (`/node_modules/`) `npm install -g keystand`;
  `<checkout>/dist/keystand` `git pull && deno task compile`; `deno run` from a checkout `git pull`; anything else (the
  install script) `keystand update` itself, which downloads that release from GitHub, verifies it exactly like
  install.sh (src/core/self_update.ts, the pinned key in src/core/release_verify.ts), swaps in both binaries and the
  unpacked extension, restarts the helper when it runs at login and reloads the extension. Otherwise: restart the
  running helper (it keeps the old code until restarted).
- **Extension:** the helper answers the paired extension's `GET /ext/version` (its own version and engine, the feed's
  latest versions, the CLI command); Chrome's `runtime.onUpdateAvailable` reports a store copy it already downloaded.
  The popup's "Update now" calls `runtime.requestUpdateCheck()` and restarts the extension (`runtime.reload()`) only
  when no run, helper job, approval or learn session is going. A developer copy (no `update_url` in the manifest) is
  told `git pull`, then `keystand reload`. No new permission and no new host: these are `chrome.runtime` calls, and the
  extension still fetches nothing but the helper.
- Nothing ever downloads or runs an update by itself: the human runs the shown command (`keystand update` only when they
  type it).

## Emergency block

The signed block list ([recipes.md](recipes.md#the-block-list)) switches off a site, one recipe or a domain on every
installed copy without a binary release or a Chrome Web Store review. It is signed with the feed key, inside the feed.

1. **Write it down where every later build sees it.** Add the entry to `release/blocklist.json` (a JSON array; create it
   with `[]` the first time and keep it tracked forever):
   `{"site": "groq", "reason": "unsafe-recipe", "since": "2026-12-14"}`. One recipe only: add `"recipe": "sha256:…"`
   (its `hash` in the current feed). A domain across sites: `{"site": "*", "domain":
   "evil.example", …}`. Reasons are
   fixed words (`unsafe-recipe`, `broken-recipe`, `compromised`, `site-request`, `legal`, `other`); there is no free
   text. For a one-off build, `deno task feed --block groq:unsafe-recipe` (repeatable; reason default `other`, since =
   today UTC) adds to the file's list, but the next build without the flag and without the file entry ships no field,
   which keeps the block on installed copies yet never reaches a fresh install: commit the file entry.
2. **Build, sign, publish** as usual (`deno task feed --commit <keystand-recipes sha>`, copy `dist/v1/recipes.json` +
   `.sig` to the feed host). The build leaves the blocked recipe out of the bundle (`skipped: … (blocked)`), prints the
   block list it signed, and refuses a bundle that would ship a recipe its own list blocks.
3. **How fast:** every running helper pulls the feed hourly (and after a failed job at most every 5 minutes), so within
   about an hour of the files being served; `keystand feed pull` now. From then on the helper refuses that site's `get`,
   its jobs and its key checks (kind `blocked`), and `keystand feed blocklist` shows the entry. Older CLIs and
   extensions are covered because the helper enforces it; a helper older than this feature ignores the field, but still
   loses the recipe because the new bundle leaves it out (unless its extension's bundled snapshot or a dev checkout
   still has it). A machine whose helper isn't running gets it on the next start.
4. **Lifting it:** remove the entry (an empty list is `[]`, never a deleted file: a bundle without the field keeps the
   old list in force), rebuild, republish. There is no local override for users.

The feed key signs this, as it signs recipes: whoever holds it can block and unblock. A separate offline key for blocks
(as the release key is for binaries) was considered and not done; see SECURITY.md.

## The release key

One Ed25519 key, `keystand-release-1`, separate from the feed key, signs every release's `SHA256SUMS`. Its public half
is pinned in `tools/release_sign.ts` (`RELEASE_KEYS`) and, in the two forms the stock tools read, in `site/install.sh`
(`RELEASE_SSH_KEY`, `RELEASE_SPKI`) and `site/install.ps1` (`$ReleaseSshKey`); `deno task release pins` prints every
form and `tests/deno/release_sign_test.ts` fails if the three places or SECURITY.md disagree.

- **Where the private half lives:** `~/.keystand/release-signing.private.json` (0600) on the maintainer's machine, made
  2026-12-09 by `deno task release keygen` (the seed is never printed). Copy that file into the password manager, keep
  it out of every repo, and **do not** make it a GitHub secret: a key GitHub can use is a key a compromised GitHub
  account can use, which is exactly the attack the signature is for. `release sign` also takes `--key-file F` or
  `KEYSTAND_RELEASE_SIGNING_KEY="keyId:<base64 seed>"`.
- **Why two signature files:** `SHA256SUMS.sig` is an OpenSSH signature (`ssh-keygen -Y verify`, OpenSSH 8.1+: every
  macOS since 10.15, Ubuntu 20.04+, Debian 11+, RHEL 9+). macOS's `openssl` is LibreSSL 3.3, which has no Ed25519
  (checked: "unsupported algorithm"), so `openssl` alone can't be the answer on a Mac. `SHA256SUMS.ed25519` is the plain
  signature for `openssl pkeyutl -verify -rawin` (OpenSSL 1.1.1+), for Linux machines without OpenSSH. install.sh tries
  ssh-keygen, then openssl, and refuses to install unless one of them accepts. Running the downloaded binary to verify
  itself would prove nothing, so it never does.
- **Rotation:** `deno task release keygen --key-id keystand-release-2`, add it to `RELEASE_KEYS`, put its pins in
  install.sh (`deno task release pins`), update SECURITY.md, ship install.sh, sign the next release with the new key;
  drop the old id once no release needs it. A lost or leaked key: rotate the same way and say so in an advisory; copies
  of the old install.sh saved by users then refuse new releases, which is the safe failure.

## Where the feed is served

`https://recipes.keystand.dev/v1/recipes.json(.sig)` (switched 2026-12-15, before the first release). It is GitHub Pages
of the keystand-recipes repo under our own name: a `CNAME` record `recipes` in the keystand.dev zone (not proxied)
points at the Pages host, so the repo can move to another owner by changing that record and the repo's Pages custom
domain, with no release. Trust comes from the Ed25519 signature under the pinned `TRUSTED_KEYS` and the `version`
anti-rollback, not from the host.

## Risks and open points

- **Private repo** (step 1): until releases are public, install.sh, the formula and manual downloads 404.
- **Signatures (built 2026-12-09).** `SHA256SUMS` alone came from the same release as the archives, so it caught corrupt
  downloads but not a compromised GitHub account. Now install.sh also needs a valid Ed25519 signature over it by the
  release key pinned in the script, and that key never touches GitHub (see "The release key" above). Homebrew pins the
  sha256 in the tap (the formula is generated only from a signed SHA256SUMS) and npm has its own integrity; neither
  re-checks the release signature on the user's machine. A later step: `npm publish
  --provenance` from CI once npm
  publishing moves there.
- **The key is on one laptop.** Whoever holds `release-signing.private.json` can sign a release that install.sh accepts,
  and losing it means re-pinning (a new install.sh; old saved copies of the script then refuse new releases). Keep a
  copy offline (password manager), never in a repo or a GitHub secret.
- **Windows** is cross-compiled and smoke-tested only for `--version`/`permissions` in CI. The code now handles Windows
  paths, ACLs, the Credential Manager recovery store, `site/install.ps1` (`irm https://keystand.dev/install.ps1 | iex`)
  and `keystand autostart`, but none of it has run on Windows: [windows.md](windows.md) lists what is unverified and a
  numbered test plan for a human on real hardware. Until it passes, consider leaving `@keystand/win32-x64` and the zip
  out of the launch. The Windows binaries are also not Authenticode-signed (SmartScreen may warn).
- **macOS signing** needs the JIT entitlements in `packaging/macos/entitlements.plist`: a hardened-runtime signature
  without them makes V8 die at start ("Failed to reserve virtual memory for CodeRange"; checked locally with an ad-hoc
  signature). Notarization itself is untested until the Apple account exists.
- **Size:** each binary is 69-110 MB (two per platform, nearly identical: same code, different baked permissions);
  archives are 60-72 MB, npm platform packages 62-73 MB compressed.
- **Linux musl** (Alpine) is unsupported; install.sh says so.
- **Names:** `keystand` on npm, the `@keystand` scope and the tap name are unchecked.
- **Chrome Web Store review**: `debugger` and `<all_urls>` will get a close look; the listing must explain both.

## Deploying the site from this machine: `deno task deploy:site`

GitHub Actions is off on keystandhq/keystand, so `site.yml` doesn't run; the site is deployed from the maintainer's
machine. `deno task deploy:site` fetches origin, builds `origin/main` (or `--ref REF`) in a temporary clean worktree
(never the working folder, so uncommitted or unpushed work can't go live), runs the site and install tests, runs
`deno task site`, deploys with `wrangler pages deploy` (wrangler's own login) to `keystand-site`, branch `main`, then
checks that keystand.dev serves that build. `--dry-run` stops before the deploy. **IndexNow:** once keystand.dev serves
the build, the deploy tells Bing and the other IndexNow engines which pages changed: it reads the built `sitemap.xml`,
takes the URLs whose `lastmod` is today or yesterday (at most 10,000), and POSTs them with host `keystand.dev` to
`https://api.indexnow.org/indexnow` (`tools/indexnow.ts`). The key is public by design: `site/static/<key>.txt` is
served at `keystand.dev/<key>.txt` so the engine can check we own the host (`INDEXNOW_KEY` in `tools/indexnow.ts` must
match the file name; a test checks it). A failed ping only prints a warning; the deploy still succeeds. Never sent on
`--dry-run`. Cloudflare access: the Keystand account's `keystand-wrangler` token in Doppler,
`doppler run -p keystand -c dev --only-secrets
CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID -- deno task deploy:site`
(this machine's `wrangler login` is another account). The whole release, step by step:
`.claude/skills/keystand-release/SKILL.md`.

## Is everything lined up? `deno task ship`

Read-only. It checks the version in every file, git (clean and pushed), the GitHub release (every archive and the signed
checksums, and that it is the latest), the live website (`/install.sh`, `/skill.md`, `/setup/` match the repo), npm (the
`keystand` package and the four `@keystand/*` ones), and the recipe feed against `recipes.lock.json`. It prints each
line as done or behind, with the command that fixes it, and lists what only a person can check (Chrome Web Store,
Context7, the Homebrew tap). Run it after each step of a release. It publishes nothing and needs no keys.

## Publishing the recipe feed

`deno task deploy:feed [--dry-run]` builds the signed feed from the tip of the `main` branch of
keystandhq/keystand-recipes (never a side branch), with this repo's origin/main as the tooling, in a temp folder. It
refuses any recipe that fails lint, self-verifies the signature and every hash, lists what was added, removed and
changed against the live feed, pushes `v1/` to the `gh-pages` branch, then checks recipes.keystand.dev serves the same
bytes. The signing key is read from `~/.keystand/feed-signing.private.json`. Run it from this machine, by a person or an
agent, after the maintainer says yes.

## Publishing to npm

`deno task publish:npm [--dry-run] [--no-wait]` publishes the release's five npm packages from this machine, with no
token. It works in a temporary clean worktree of origin/main: it downloads the signed GitHub release `v<version>`,
verifies the signature and every checksum, stages the packages (`deno task release npm`), skips any already on npm, and
publishes the rest (platform packages first, `keystand` last). The account has two-factor on writes, so npm answers each
publish with a login link; npm only follows that in a terminal, so the command runs `npm publish` in a pseudo-terminal
(`script`) and presses ENTER for it. npm opens the link in your default browser (it prints it too) and waits while you
tap your passkey, then continues. Expect one tap per package. New packages can take up to about 20 minutes to show on
the registry; the command waits for each (`--no-wait` to leave). It needs one `npm login` on the machine (a session,
never a token). Do not use bypass-2FA tokens for this: npm is retiring them (January 2027).
