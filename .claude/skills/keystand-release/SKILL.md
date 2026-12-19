---
name: keystand-release
description: Use when shipping a Keystand release or a major update, or when asked to sync or deploy Keystand everywhere (GitHub release, keystand.dev, npm, the recipe feed, Homebrew, Chrome Web Store), or when `deno task ship` shows lines behind. Not for routine commits.
---

# Releasing Keystand

## Overview

A release puts one version everywhere: git, the GitHub release, keystand.dev, npm, the recipe feed, then the
places only a person can reach. `deno task ship` is the read-only scoreboard: it checks each place and prints the
command that fixes each red line. The job is to turn every line green, in order, and to publish nothing without the
maintainer saying yes to that step. GitHub Actions is off on keystandhq/keystand: everything runs from this machine.

**Every publish step below is outward-facing and hard to undo. Before each one, say what it will publish and where,
and wait for a yes. A yes to one step is not a yes to the next.**

## Before you start

- Run `deno task ship` and show the maintainer the result.
- Other Claude sessions often have uncommitted work in this checkout. Never stash, reset, commit or discard files you
  didn't change; commit only your own paths. Builds that go out (site, release) come from pushed commits.
- Full tests: `tools/test_full.sh`. Note failures that already exist on main rather than "fixing" them mid-release.

## The order

| # | Step | Command | Who |
|---|---|---|---|
| 1 | Pick the version: bump `deno.json` `version` **and** `extension/manifest.json` `version`, then `deno task compile` (regenerates `build_info.ts`) | edit, compile | you, after a yes on the number |
| 2 | Commit only the release files, push main | `git push origin main` | you, after a yes |
| 3 | Build every target | `deno task release build` (~3 min) | you |
| 4 | Sign and verify (key: `~/.keystand/release-signing.private.json`, never on GitHub) | `deno task release sign && deno task release verify` | you |
| 5 | GitHub release, tag `v<version>` | `gh release create v<version> dist/release/* --generate-notes` | you, after a yes |
| 6 | Website | `doppler run -p keystand -c dev --only-secrets CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID -- deno task deploy:site` (`--dry-run` first) | you, after a yes |
| 7 | npm: platform packages first, `keystand` last | `deno task publish:npm --dry-run`, then `deno task publish:npm` (downloads and verifies the signed release, publishes what is missing; npm opens a page for a **passkey tap per package**) | you run it, **the maintainer taps** |
| 8 | Recipe feed | `deno task deploy:feed --dry-run`, then `deno task deploy:feed` (signs keystand-recipes **main**, pushes gh-pages, checks the live feed) | you, after a yes |
| 9 | Tell installed copies | `deno task release latest`, commit, then the feed again | you, after a yes, only once the GitHub release (5), the website (6) and npm (7) are all live |
| 10 | Homebrew tap | `deno task release formula` in the signed `dist/release`, copy `keystand.rb` (drop its 3 comment lines) to `Formula/keystand.rb` in `keystandhq/homebrew-tap`, push; `deno task ship` checks it | you |
| 10b | Context7 (once per 10 days) | `doppler run -p keystand -c dev --only-secrets CONTEXT7_API_KEY -- deno task refresh:context7` | you |
| 10c | Chrome Web Store | dashboard | **the maintainer** |
| 11 | Check | `deno task ship` until no ✗ | you |

Step 9 never goes before the GitHub release, the website and npm are all live: it tells every installed copy to
update, and the update command must install something new.

Website-only change (no version bump): just step 6, then `ship`.

## Common mistakes

- Running `deno task site` + wrangler by hand in the working folder: it builds other sessions' uncommitted files into
  the live site. Use `deno task deploy:site`; it builds a clean worktree of origin/main.
- `git pull --autostash` or `git stash` in a shared checkout: it sweeps up other sessions' work and can conflict. Pull
  with `git pull --rebase` only when your own files are committed; if others' files block it, ask.
- Signing a `SHA256SUMS` you edited or rebuilt by hand. Sign only what `release build` (or `release sums`) wrote.
- A `-suffix` version: GitHub's "latest" skips prereleases, so `install.sh` finds nothing.
- Treating `ship`'s `?` lines as done: those need a person to look.
- Deploying with this machine's plain `wrangler login`: it may be another of the maintainer's Cloudflare accounts,
  which doesn't own keystand-site. The Keystand account's token is in Doppler (`keystand/dev`, the step 6 command). Never print it.

Details, the key, and the first-launch steps: docs/release.md.
