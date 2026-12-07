# Releasing Keystand

Written 2026-12-07. The goal: launch is "push a tag". Everything below is built and dry-run tested; **nothing has
been published** (no tag, no GitHub release, no npm package, no tap, no store listing).

What ships is the Deno build: `keystand` (the CLI) and `keystand-helper` (the helper, `serve` on 127.0.0.1:8798),
plus the Chrome extension. The Python `keystand-py` is legacy and is not distributed.

## What a release contains

| File | Made by | Used by |
|---|---|---|
| `keystand-<v>-<target>.tar.gz` (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`) | `tools/release.ts build` | install.sh, Homebrew, npm staging, manual download |
| `keystand-<v>-windows-x64.zip` | same | npm (`@keystand/win32-x64`), manual download. **Untested at run time** (see Risks) |
| `keystand-extension-<v>.zip` | same (extension/ minus dotfiles, `.ts`, `.md`, maps) | the Chrome Web Store upload |
| `SHA256SUMS` (`sha256sum` format, every archive and the extension zip) | `tools/release.ts sums` | install.sh (fail closed), Homebrew formula, npm staging |
| `keystand.rb` | `tools/release.ts formula` from `packaging/homebrew/keystand.rb` | copy into the tap |
| npm packages (staged in `dist/release/npm/`, not attached) | `tools/release.ts npm` | `npm publish` by a human |

Each archive holds one folder `keystand-<v>-<target>/` with `keystand`, `keystand-helper`, `LICENSE`,
`THIRD_PARTY_NOTICES`, `README.txt`. Both binaries are `deno compile --target <triple>` with exactly the profile
flags of `src/permissions.ts` (`phase4-cli`, `phase4-helper`), the same as `deno task compile`.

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

- **`.github/workflows/release.yml`**: on a pushed tag `v*`: `test` (the full tier, `tools/test_full.sh`, plus
  `deno task compile` for the binary tests) → `build` (every target on Linux) → `macos` (sign and notarize when the
  `APPLE_*` secrets exist, otherwise pass the archives through) → `package` (SHA256SUMS after signing, formula, npm
  staging, `npm pack --dry-run` of every package, install.sh installing the real linux-x64 archive) → `smoke` (the
  native binaries run on Linux x64/arm64, macOS arm64 and Windows) → `release` (a **draft** GitHub release with
  `--generate-notes`; a version with `-` is marked prerelease). **Run workflow** (workflow_dispatch) is the dry run:
  everything except `release`; download the `release` artifact from the run.
- **`.github/workflows/site.yml`**: builds `site/dist` (site and install tests first) and deploys it with
  `wrangler pages deploy` to the Cloudflare Pages project `keystand-site`, branch `main`, on pushes to main that touch
  site inputs, after every successful "publish recipes" run, or by hand. Without the two secrets it builds but
  doesn't deploy. `/install.sh` is part of every deploy (`site/build.ts` copies `site/install.sh`).
- **`.github/workflows/ci.yml`** (added): `npm pack --dry-run` of the wrapper, and a `workflows` job running
  actionlint and shellcheck on `site/install.sh`. `tests/deno/install_test.ts` runs in every Deno test run.
- **`.github/workflows/publish.yml`** (unchanged): signs and pushes the recipe feed to GitHub Pages.

## Secrets, accounts and money (the human's part)

| What | Where | Needed for | Cost |
|---|---|---|---|
| Make the GitHub repo public, **or** publish releases from a public repo | GitHub | install.sh, Homebrew and manual downloads: release assets of a private repo need auth | free |
| Apple Developer Program membership, a "Developer ID Application" certificate | developer.apple.com | signed + notarized macOS binaries (optional: unsigned binaries work from curl/brew/npm, which don't set quarantine; a browser download gets the Gatekeeper warning) | USD 99/year |
| `APPLE_CERTIFICATE_P12` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD` (app-specific password) | repo secrets | `release.yml` `macos` job | |
| npm account with 2FA; the `keystand` name and the `@keystand` org (check both are free first) | npmjs.com | `npm publish` | free (public packages) |
| `NPM_TOKEN` (granular, publish-only, `@keystand/*` + `keystand`) | only when publishing from CI is added later; first publishes are by hand | | |
| Chrome Web Store developer account | chrome.google.com/webstore/devconsole | the extension listing | USD 5 once |
| Privacy policy URL, permission justifications (`debugger`, `<all_urls>`, `identity.email`, `scripting`) | CWS listing form | CWS review | |
| `indraneelk/homebrew-tap` (public repo) | GitHub | `brew install indraneelk/tap/keystand` | free |
| `CLOUDFLARE_API_TOKEN` (only "Account > Cloudflare Pages > Edit"), `CLOUDFLARE_ACCOUNT_ID` | repo secrets (or the `site` environment) | `site.yml` | free |
| Repository variable `KEYSTAND_SERVE_FEED=true` (optional) | repo variables | the feed mirror below | |
| Existing: `KEYSTAND_FEED_SIGNING_KEY`, `KEYSTAND_RECIPES_DEPLOY_KEY` (`publish` environment) | | recipe feed | |

## First release, in order

1. **Decide where releases live.** `indraneelk/keystand` is private today. Either make it public (then nothing
   changes), or create a public `indraneelk/keystand-releases` and change `REPO` in `site/install.sh`, the URLs in
   `packaging/homebrew/keystand.rb`, the npm `repository` fields, and the `release` job (`GH_REPO` plus a token
   with `contents: write` on that repo).
2. **Pick the version** in `deno.json` (e.g. `2.0.0` or `0.9.0`). Avoid a `-suffix` for the launch: GitHub's
   "latest release" skips prereleases, so `install.sh` without `KEYSTAND_VERSION` would find nothing, and npm needs
   `--tag next` for a prerelease. Then `deno task compile` (regenerates `build_info.ts`) and update
   `tests/deno/binary_test.ts`'s version regex if it no longer matches.
3. **Set the Cloudflare secrets** and run `site.yml` by hand once; check that keystand.dev still looks right and that
   `https://keystand.dev/install.sh` serves the script. Check the Pages project's production branch is `main` (else
   change `--branch`).
4. **Dry run:** Actions → release → Run workflow. Download the `release` artifact; on a Mac run
   `shasum -a 256 -c SHA256SUMS`, unpack darwin-arm64, run `keystand --version` and `keystand doctor`.
5. (Optional) **Apple signing:** add the six `APPLE_*` secrets, dry-run again, check the `macos` job notarized
   both darwin archives (`spctl -a -vv -t install` on the binary prints `Notarized Developer ID`).
6. **Tag:** `git tag v<version> && git push origin v<version>`. Wait for the draft release.
7. **Review the draft** (assets: 5 archives, extension zip, `SHA256SUMS`, `keystand.rb`; notes), then **Publish
   release**. From now `curl -fsSL https://keystand.dev/install.sh | sh` works.
8. **Homebrew:** create `indraneelk/homebrew-tap`, copy the release's `keystand.rb` to `Formula/keystand.rb`, push,
   then `brew install indraneelk/tap/keystand && brew test keystand`.
9. **npm** (by hand, 2FA): download the release archives into `dist/release/` (or rebuild from the tag), then
   `deno task release npm`, and publish the **platform packages first**, the wrapper last:
   `for p in darwin-arm64 darwin-x64 linux-x64 linux-arm64 win32-x64; do (cd dist/release/npm/$p && npm publish --access public); done`
   then `(cd dist/release/npm/keystand && npm publish)`. Check `npx keystand --version` on a clean machine.
10. **Chrome Web Store:** upload `keystand-extension-<v>.zip`. Before: rename "Keystand (prototype)" in
    `extension/manifest.json`, set its `version` (CWS needs 1-4 dot-separated integers; it is 0.2.0 today and is not
    tied to the binary version), fill the listing and permission justifications. Review can take days; ship the CLI
    first with "Load unpacked" instructions if needed.
11. **Point people at it:** the docs quickstart install step and the homepage hero (`site/docs.ts`, `site/build.ts`)
    still say `git clone` + `deno task compile`; switch them to `curl -fsSL https://keystand.dev/install.sh | sh`
    (and brew/npm) once step 7 is done, and the "Add to Chrome" button to the store link once step 10 is done.

**Later releases:** bump `deno.json`, `deno task compile`, commit, tag, review the draft, publish; update the tap
formula from the new `keystand.rb`; `npm publish` the staged packages.

## Serving the feed from Cloudflare (plan; not switched)

Today every client fetches `https://indraneelk.github.io/keystand-recipes/v1/recipes.json(.sig)`, pushed there by
`publish.yml`. Trust comes from the Ed25519 signature under the pinned `TRUSTED_KEYS` and the `version`
anti-rollback, not from the host, so a second host is transport only.

- **Step 1 (built, off by default):** set the repository variable `KEYSTAND_SERVE_FEED=true`. `site.yml` then
  copies the current feed from GitHub Pages into `site/dist/feed/v1/` after `node tools/verify_bundle.js` accepts it
  under the keys pinned in `extension/bundled.js`, adds a 5-minute `Cache-Control` for `/feed/*`, and deploys it to
  `https://keystand.dev/feed/v1/recipes.json`. It runs after every successful "publish recipes" run, so the mirror
  is at most one deploy behind. Nobody reads it yet; `KEYSTAND_FEED_URL=https://keystand.dev/feed/v1/recipes.json`
  tries it on one machine.
- **Better end state:** a separate Pages project (`keystand-feed`, on `feed.keystand.dev`) deployed by
  `publish.yml` itself from the bundle it just signed, so a broken site build can never hold back recipe fixes.
- **TODO (the switch, a reviewed change of its own):** it touches what the binaries and the extension are allowed
  to reach, so it ships in a release, never as a config flip:
  - `src/core/feed.ts` `FEED_URL`, `keystand-py` `FEED_URL` (the extension has none: it never fetches the feed);
  - `src/permissions.ts` `FEED_HOST` and the helper's baked `--allow-net` (and the `serve` task in `deno.json`),
    then `deno task compile`; `tests/deno/binary_test.ts` asserts the feed host in the helper's permissions;
  - `extension/manifest.json` `host_permissions` (add the new origin; keep `https://indraneelk.github.io/*` for one
    release so older helpers and extensions keep working);
  - `TRUSTED_KEYS` do **not** change (same signing key); keep GitHub Pages publishing for at least one release;
  - README, CLAUDE.md (diagram and "Renamed" table), docs/recipes.md.

## Risks and open points

- **Private repo** (step 1): until releases are public, install.sh, the formula and manual downloads 404.
- **Checksums, not signatures.** `SHA256SUMS` comes from the same release as the archives: it catches corrupt or
  truncated downloads, not a compromised GitHub account. The v2 plan (§8) wanted `SHA256SUMS.sig` (Ed25519, key
  pinned in install.sh); not built. Homebrew pins the sha256 in the tap and npm has its own integrity, which helps.
- **Windows** is cross-compiled and smoke-tested only for `--version`/`permissions` in CI. The fs guard, stores and
  helper have never run there; consider leaving `@keystand/win32-x64` and the zip out of the launch.
- **macOS signing** needs the JIT entitlements in `packaging/macos/entitlements.plist`: a hardened-runtime signature
  without them makes V8 die at start ("Failed to reserve virtual memory for CodeRange"; checked locally with an
  ad-hoc signature). Notarization itself is untested until the Apple account exists.
- **Size:** each binary is 69-110 MB (two per platform, nearly identical: same code, different baked permissions);
  archives are 60-72 MB, npm platform packages 62-73 MB compressed.
- **Linux musl** (Alpine) is unsupported; install.sh says so.
- **Names:** `keystand` on npm, the `@keystand` scope and the tap name are unchecked.
- **Chrome Web Store review**: `debugger` and `<all_urls>` will get a close look; the listing must explain both.
