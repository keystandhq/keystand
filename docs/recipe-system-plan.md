# Keystand recipe system: implementation plan

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Written 2026-12-04 by a planning agent after reading the repo. Paths are relative to the repo root.

## A. Current state

### How recipes reach the extension today

- `getRecipe()` in `extension/background.js` fetches `GET http://127.0.0.1:8799/recipes/<site>` from the helper, and
  falls back to `chrome.storage.local.recipes` (popup-learned only).
- The helper's `find_recipe()` looks in `~/.keystand/recipes/`, then `recipes/` next to the script. The extension ships
  no recipes.
- The `canary` job puts the whole recipe in `args.recipe`; `get` does not, so the extension fetches it again.
- The helper itself reads `envVar`, `check`, `keysPage`/`revoke` and the `readKey` prefix, so **the helper needs the
  feed too**.

### Engine actions and fields (ENGINE 1)

- Actions: `click {text, selector, mints}`, `fill {selector, value}` (`{label}`, `{date}`), `goto {url}` (supported,
  unused), `readKey {prefix, selector}`. The recorder adds `via` and a click-step `url: location.href`, which the engine
  ignores and which leaks privacy when shared. `dryRun` is internal.
- Top level, engine: `site, startUrl, loginPatterns, steps, keysPage, account ({page} | {url, field})`. Helper:
  `envVar, check {url, header, value}, revoke {rowButton, nativeConfirm, confirm}`.
- **Bugs:** recipes use `revoke.confirmButton` (16 recipes) but the engine reads `confirm`, so the confirm click never
  happens. `revoke.menuItem` (elevenlabs, openrouter, tavily) is never clicked. `revoke.rowButtonSelector` is ignored.
  `{rowName}` (tavily) is never substituted. `check.method`/`body` (exa) are ignored; `check_key` always sends GET.
- Metadata only: `learnedBy, learnedAt, verified {level, at, notes}, docs, note`.
- 18 recipes: 56 click, 18 fill (all `{label}`), 18 readKey, 0 goto, one `mints` each. 12 `docs-only`, 5
  `browser-canary`. virlo has no `verified` block even though it is fully live-verified.

### Personal data (locations only)

- `recipes/deepseek.json` verified.notes and account.note; `recipes/openrouter.json` verified.notes; `CLAUDE.md`
  (Several Chrome profiles section).
- History: commits `a0ae8a8`, `354cb30` (including a commit message). Commits are authored with a personal gmail.
- Key-like strings: none in the tree or history.

### Security gaps to close

1. `check.url` receives the full key; a poisoned recipe could point it at another domain. Lint and runtime must require
   its host to be in the recipe's `domains`.
2. `envVar` such as `PATH`, `NODE_OPTIONS`, or another site's var would be clobbered by `write_env`. Require a
   `_KEY|_TOKEN|_SECRET` suffix, a denylist, and uniqueness.
3. `POST /recipes/<site>` accepts any JSON. Lint on write.
4. `retry.lastError` can carry page text into errors. Reports must use a fixed error kind.

## B. Decisions

1. **Signing:** Ed25519, detached signature over the exact bytes of `recipes.json`. CI signs with pyca `cryptography`.
   The extension verifies with WebCrypto Ed25519 (`minimum_chrome_version` 137 in the manifest). The helper verifies
   with `cryptography` if installed, else a small pure-Python verify-only RFC 8032 routine (reject S ≥ L and
   non-canonical points), tested against RFC 8032 vectors and against `cryptography` signatures.
2. **Both helper and extension fetch the feed** from the same URL. For helper-started jobs (`get`, `canary`, `revoke`,
   `match`) the helper puts the resolved recipe and its meta in the job, so the extension runs exactly what the helper
   resolved. The extension's own copy serves popup runs and the no-helper case.
3. **Resolution order (both sides):** user (`~/.keystand/recipes`, or chrome.storage) → dev (repo `recipes/`, only when
   `KEYSTAND_DEV=1`) → the newer of verified feed cache and verified bundled snapshot. User recipes win; when one fails
   and an official one exists, say so and offer `keystand-py recipe rm <site>` / "Use official". Never fall back mid-run
   (could mint twice).
4. **Only verified recipes ship:** bundle includes only `verified.level ∈ {canary, minted, lifecycle}`. Free-text
   `note`, `docs`, `verified.notes` stripped from the bundle.
5. **Rollback protection:** store last-good `version`; reject lower versions. No `expiresAt` for now (known
   freeze-attack gap, low impact).
6. **Engine gating:** integer `ENGINE` constant in `background.js` and `keystand`, now 2. The bundler computes each
   recipe's `minEngine` from a feature table. Extension sends `X-Keystand-Engine` on `/next`; the helper refuses jobs
   needing a newer engine ("update the Keystand extension"). Both sides skip too-new feed recipes and fall back to a
   compatible bundled copy.
7. **Contributions:** "first-party only" stays true. User shares arrive as issues (leads). The maintainer re-verifies in
   their own account, commits, CI signs. Nothing submitted is signed as-is.
8. **No backend:** static feed on GitHub Pages; submissions, broken reports and site requests are prefilled GitHub issue
   URLs; the canary runs under launchd and files issues with `gh`. No Supabase.

## C. Formats

`recipes.json`:

```
{ "format": 1,
  "version": 202612041530,            // UTC YYYYMMDDHHMM
  "generatedAt": "2026-12-04T15:30:00Z",
  "commit": "<git sha>",
  "minEngine": 2,
  "recipes": { "<site>": { "hash": "sha256:<hex of canonical JSON>", "minEngine": 2,
                           "verified": "canary|minted|lifecycle", "recipe": { ... } } } }
```

Canonical JSON for hash: `json.dumps(r, sort_keys=True, separators=(",",":"), ensure_ascii=False)` (Python only; JS
reads `hash`).

`recipes.json.sig`: `{"format":1,"sigs":[{"keyId":"k2026a","alg":"Ed25519","sig":"<base64>"}]}`

Hosting: `https://indraneelk.github.io/keystand-recipes/v1/recipes.json` and `.sig`.

Keys: extension and helper pin `TRUSTED_KEYS = {keyId: base64 raw public key}`; any listed signature verifying under a
pinned key passes. Rotation: add new key, release, CI signs with both, later drop old. Compromise: release without that
key. Private seed in `KEYSTAND_FEED_SIGNING_KEY` under a GitHub Environment `publish` with required reviewer; offline
copy in a password manager.

## D. Steps

0. **Scrub personal data** in deepseek.json, openrouter.json, CLAUDE.md. Add `verified` (level `lifecycle`) to
   virlo.json. Verify the email/key grep is empty over recipes/ and CLAUDE.md. (History rewrite is manual.)
1. **Test harness:** `tests/test_lint.py`, `tests/test_feed.py`, `tests/fixtures/{good,bad}/`, `tests/feed.test.js`
   (`node --test`), `tests/vectors/ed25519.json` (RFC 8032 tests 1–3). Load the script via
   `importlib.machinery.SourceFileLoader`.
2. **Schema + `keystand-py recipe lint`:** `schema/recipe.schema.json` (reference); Python lint in `keystand-py` is
   authoritative, stdlib only. Add required `domains`. Canonical
   `revoke {rowButton, menuItem?, confirmButton?, nativeConfirm?}`; `check {url, header, value, method?, body?}`;
   `verified.level` enum `docs-only|canary|minted|lifecycle` (rename `browser-canary`); `learnedBy` enum
   `agent|human|maintainer`. Rules: known keys only; allowed actions only; `site` matches filename; every URL `https:`
   on `domains` (incl. `check.url`); `fill.value` is `{label}`, `{date}` or a short literal with no `@`, `://`, KEY_RE;
   destructive-word deny regex on step text/selector outside `revoke`; exactly one `mints` and `readKey` after it; no
   email/key/UUID/8+ digit runs in any string (UUIDs allowed in `docs` URLs); `envVar` pattern + denylist + unique;
   `learnedBy`/`verified` present (warn on docs-only); warn on unsupported placeholders. Lint on `POST /recipes/<site>`
   (reject) and on loading user recipes (warn). Migrate all 18 recipes.
3. **Bundle/sign/verify:** `keystand-py recipe bundle [--out dist/] [--include-drafts]` (deterministic).
   `tools/sign_bundle.py keygen|sign`. `verify_bundle()` + `TRUSTED_KEYS` in `keystand`. Tests: sign/verify, flipped
   byte, wrong keyId, rollback, RFC vectors.
4. **Engine 2:** `ENGINE = 2` both sides. Domain guard in the extension before goto/click/fill (exempt on login pages;
   `kind:"off-domain"`). Revoke supports `menuItem` and `confirmButton` (`confirm` alias). `runRecipe` uses
   `opts.recipe` from the job. Errors carry `{kind, step, action}` without page text. `X-Keystand-Engine` on `/next`.
   Helper: `check_key` supports `method`/`body` and refuses off-domain `check.url`; jobs carry `args.recipe` +
   `args.recipeMeta {source, version, hash}`. Profile routing unchanged; engine gating is an extra filter.
5. **Feed in the helper:** `FEED_URL` (override `KEYSTAND_FEED_URL`), cache in `~/.keystand/feed/` (`state.json` has
   `lastVersion`, `fetchedAt` only). `pull_feed()` fetch → verify → anti-rollback → atomic write. `serve` pulls hourly
   and after any failed job. Bundled snapshot at `extension/recipes.json(.sig)`.
   `resolve_recipe(site) -> (recipe, meta)`. `GET /recipes` lists `{site, source, version, hash, level, shadows}`.
6. **Feed in the extension:** `extension/feed.js` (importScripts; Node-testable) with `TRUSTED_KEYS`, `verifyBundle`,
   `refreshFeed`, `loadBundled`. `chrome.alarms` hourly + startup/install. On failure, refresh; if the version changed
   and the failure was before the `mints` step, offer "Retry with updated recipe" (never auto-retry at/after mint).
   Manifest: `minimum_chrome_version`, alarms permission, `https://indraneelk.github.io/*`.
   `keystand-py recipe pull --snapshot extension/` for releases.
7. **CLI:** `keystand-py recipe lint|list|show|test|pull|rm|submit|bundle`. Keep `sites test` and `recipes` as aliases.
   `test --json` omits account unless `--with-account`. A failed `get` prints a prefilled "report" issue URL.
8. **Collection (no backend):** shared scrubber (Python + JS, same fixtures). Popup "Share" → review scrubbed JSON →
   prefilled `recipe-submission.yml` issue URL (clipboard fallback above ~7 KB). `keystand-py recipe submit`. "Report
   broken" → `broken-recipe.yml` with site, hash, version, source, step, action, error kind, ext version, ENGINE, Chrome
   major; never page URLs, buttons, emails or keys. "Request a site" → `request-site.yml`. Add issue templates, PR
   template, `CONTRIBUTING.md`, `LICENSE` (Apache-2.0), `recipes/LICENSE` (CC-BY-4.0).
9. **CI:** `ci.yml` (unit tests, node checks, lint, schema check, ephemeral sign/verify round trip, PII grep).
   `publish.yml` (push touching `recipes/**` or dispatch; `environment: publish`; bundle, sign, verify both ways, push
   to `keystand-recipes`; skip with notice if secrets missing).
10. **Nightly canary:** `tools/canary.sh` (`keystand-py recipe test --all --json`, open/comment/close `[canary] <site>`
    issues via `gh`; `needs-login` → macOS notification) + `tools/com.keystand.canary.plist` at 03:00.
11. **Docs:** CLAUDE.md and README.

## E. Manual maintainer steps

1. Create public `keystandhq/keystand-recipes` with Pages (manual; after the 2026-12-06 rename the feed URL points
   there: if a `keyrack-recipes` or `keygal-recipes` repo already exists, rename it. GitHub Pages does not redirect a
   renamed repo's Pages URL, so publish once after renaming).
2. `tools/sign_bundle.py keygen` offline; seed to password manager and `KEYSTAND_FEED_SIGNING_KEY` (env `publish`,
   required reviewer); paste public key into `TRUSTED_KEYS`.
3. Deploy key for `keystand-recipes` as a secret in `keystand` (`publish.yml` also accepts the pre-rename secret names
   `KEYRACK_FEED_SIGNING_KEY` / `KEYRACK_RECIPES_DEPLOY_KEY` and `KEYGAL_FEED_SIGNING_KEY` /
   `KEYGAL_RECIPES_DEPLOY_KEY`).
4. Before going public: rewrite/squash history (`a0ae8a8`, `354cb30`), decide author email.
5. Install the launchd job; authenticate `gh`.

## F. Risks

- Pure-Python Ed25519 verify (mitigated: verify-only, RFC vectors, cross-test, prefer `cryptography` when installed).
- Domain guard vs SSO redirects (exempt on login pages; check they return to an allowed domain).
- Scrubbed shares may not replay (fine: they are leads).
- Stale user recipes shadow fixes (messaging + `recipe rm`).
- Pages caches ~10 min; single point of failure covered by bundled snapshot + last-good cache.
- The revoke field mismatch is a live bug until Step 4.
