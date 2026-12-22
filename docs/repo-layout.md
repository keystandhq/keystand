# Repo layout

What each file and folder holds. CLAUDE.md has the short map.

- `src/` (Deno/TypeScript, zero dependencies): the `keystand` CLI and its helper.
  - `core/`: shared logic (patterns, Python-compatible JSON/repr/urlsplit for the on-disk formats and hashes, fs guard,
    compat (old names), perms, labels, ledger + SQLite `db.ts`, config + `stores_table.json` (the built-in store table),
    feed, resolve, rows, masks, catalog, policy, scrub, `recipe/` lint v1/v2 + convert).
  - `helper/`: the 127.0.0.1:8798 helper (`server.ts`: JobBox, pairing,
    `/next /ack /result /health /recipes
    /profiles`, feed pull, routing), stores (`stores/`, one adapter each;
    `runner.ts` is the only subprocess path), flow, rotate, where, scan, fingerprint, multi-machine facts, onboarding,
    Cloudflare API mints (`apimint/`).
  - `cli/`: `main.ts` (dispatch and usage), one file per command family; `ui.ts` (width, wrapping, colors) and
    `screens.ts` (what a person sees at a terminal; pipes, `--json` and agents get the plain text). `mcp/`: the stdio
    MCP server. `learn/`: learning by recording. `extension/`: TS built into `extension/snapshot.js` and
    `extension/replay.js`.
  - The helper owns the ledger and runs the stores at mint time, resolves recipes, and pulls the signed feed; local
    commands (`list`, `where`, `perms`, `recipe lint|list|show|rm|submit|bundle|pull`, …) run in the CLI process.
- `extension/` (Chrome MV3):
  - `background.js`: job loop (long-poll, ack, requeue), recipe replay, drive commands, login/re-auth waits,
    finish-by-hand slots.
  - `engine.js`: the in-page functions (`doStep`, `readKey`, `listKeyRows` (masked-key rows, else plain
    `tbody tr`/`[role=row]` rows with display null), `openDialogs`, `describePage`, `looksLikeLogin`, `pageFingerprint`,
    `hasSelector`, `reauthHit`) plus `validateKey` and `clickUntil`. Loaded with `importScripts`; Node-testable
    (`tests/engine.test.js`).
  - `net-hook.js`: page world, `document_start`. Wraps fetch/XHR; reads response bodies only while armed by a run
    (nonce, URL prefix on the recipe's domains, 3-minute expiry), keeps only the longest key match in a closure (never
    logged/posted), counts requests (mint safety).
  - `recorder.js`: human-demo learn mode.
  - `clipboard-hook.js`: runs in the page's world. Captures keys copied via "Copy" buttons into `window.__keystandClip`
    (the engine reads it there; nothing is posted, except in learn mode the copied key's prefix only, to the page's own
    origin, for `recorder.js`), and intercepts native `confirm()`/`alert()`, answering only when Keystand expects a
    specific message.
  - `popup.*`: the toolbar UI: the current state, its one next action, the read-only autonomy line
    (`GET /ext/settings`), Stop while a run goes, approvals, the Finish by hand paste box; under More: Learn, Get key,
    Share, Report broken, Request a site, "Use session cookies for login checks".
  - `welcome.*`: the setup page (install the CLI, the one consent to automation, pair); `icons/`: the toolbar state
    icons (`icon-off|attn|error-*.png` from `tools/make_icons.mjs`; `TOOLBAR` in `background.js`).
  - `bundled.js`: pinned `TRUSTED_KEYS`, WebCrypto verify of the recipe snapshot shipped in the package, official-recipe
    pick. No network: the helper pulls the feed. Loaded with `importScripts`; Node-testable.
  - `update.js`: the popup's update card and the toolbar's `update`/`incompatible` fact, as pure functions over the
    helper's `GET /ext/version` answer and Chrome's downloaded-update record; shows only the fixed CLI update commands.
    Loaded by `popup.html` and `importScripts`; Node-testable (`tests/update.test.js`). The Deno side:
    `src/core/update.ts` (feed `release` block, versions, install channel), `src/helper/versions.ts`,
    `src/cli/update.ts` (`keystand update`).
  - `scrub.js`: the share scrubber and prefilled issue links (popup). Same rules and fixtures as `scrubRecipe()` in
    `src/core/scrub.ts`.
  - `replay.js` (generated from `src/extension/replay.ts`, global `KR6`): ENGINE 6 v2 replay (`v2Locate` in the isolated
    world + v1 `doStep` on a one-time mark), ref targeting, the key overlay for the human-only debug screenshot, and the
    drive-surface checks (`driveOpenProblem`, `tabState`, `fillProblem`, `sensitiveHost`).
  - `signin.js`: agent sign-in and sign-up (docs/agent-sign-in.md): `signInPage` (in-page, run in the ISOLATED world:
    the stop lines, the provider chooser and basic-identity consent, SSO, emailed code, Chrome-filled password, sign-up
    terms), the provider-page and domain checks, the job policy (`signInPolicy`: no policy = deny) and fixed-kind run
    events. `background.js` loops over pages in `trySignIn`. Node-testable (`tests/signin.test.js`).
  - `trace.js`: a run's trace for the CLI's anonymous usage event (docs/telemetry.md): page kinds from a fixed list
    (`TRACE_PAGES` = `PAGE_KINDS` in `src/core/telemetry_schema.ts`), the sign-in route, the stop reason, milliseconds
    waiting for mail and for the person, step and repeat counts; `signInPageHints` (in-page: sign-up page? code boxes?
    two booleans). Only for jobs from the paired 8798 helper (get, revoke, signin), sent to it with the job's answer.
    Node-testable (`tests/trace.test.js`).
  - `probe.js`: pure decisions for the profile scan (`classifyProbe`, `matchesLogin`, `sensitiveHost`); `background.js`
    does the tab/cookie work in `probeSite`. Engine 5.
  - `recipes.json(.sig)` (optional, not committed yet): a verified feed snapshot for releases
    (`keystand recipe pull --snapshot extension/`). Missing is fine.
- `recipes/` (not tracked, gitignored): the first-party library, a clone of
  [keystandhq/keystand-recipes](https://github.com/keystandhq/keystand-recipes) at the commit `recipes.lock.json` pins,
  made by `deno task recipes` (`tools/recipes.ts`; [recipes.md](recipes.md#where-recipes-live)). `recipes/*.json`
  (CC-BY-4.0, `recipes/LICENSE`). Format in [recipes.md](recipes.md); `schema/recipe.schema.json` is a reference,
  `keystand recipe lint` is authoritative.
- `README.md`: the short front page for people. `docs/guide.md` (using Keystand day to day), `docs/upgrading.md` (the
  Keyrack/KeyGal renames) and `docs/history.md` (the 2026-12-03 notes) hold what the README used to.
- `docs/store-listing.md`: the Chrome Web Store listing: single purpose, a justification per manifest permission (tested
  against the manifest), data-use answers, reviewer test instructions.
- `tools/` (Deno scripts unless noted; each has a `deno task`): `recipes.ts` (`recipes`; puts the locked
  keystand-recipes commit in `recipes/`, `update` moves the lock), `pii_check.ts` (`pii`; the pre-commit hook; also
  checks the `recipes/` clone), `schema_check.ts` + `jsonschema.ts` (`schema`; a zero-dependency JSON Schema validator),
  `access_check.ts` (`access`; validates `sites/access.json`, [access.md](access.md)), `build_legal.ts` (`legal`;
  `legal/*.md` -> `extension/privacy.html`, `terms.html`), `feed_publish.ts` (`feed`; bundle + sign in one step) and
  `sign_bundle.ts` (`sign-bundle keygen|sign|verify|pubkey`), `verify_bundle.js` (Node, WebCrypto verify),
  `prepublic_check.ts` (`prepublic`; scans all history), `canary.ts` + `canary.sh` + `com.keystand.canary.plist`
  (`canary`; nightly canary, not installed), `test.ts` (the Deno test runner), `test_quick.sh` / `test_full.sh` (the
  tiers), `live_stores.sh` (opt-in live store tests), `make_icons.mjs` (one-off: the toolbar state icons, rendered with
  the click lab's Chromium), `compile.ts` (the host binaries) and `release.ts` (cross-compiled release archives,
  SHA256SUMS, extension zip, Homebrew formula, npm staging; [release.md](release.md)), `audit.ts` (`audit`; read-only
  evidence for `security/claims.json`, fails on drift), `trust_eval.ts` + `trust_canaries.ts` (`trust-eval`; AI auditors
  on a clean tree and planted backdoors, [trust-eval.md](trust-eval.md)).
- `AUDIT.md`, `security/claims.json` (`schema/claims.v1.schema.json`), `schema/audit-report.v1.schema.json`: how an
  agent or a person checks that Keystand is safe, the claims to verify, and the answer format. `trust/results/`: trust
  eval results. The site publishes `llms-audit.txt` and `security/claims.json`.
- `tests/`: `tests/deno/` (`deno task test`) and `node --test tests/*.test.js` (no browser; ephemeral keys only).
  `tests/fakes/fakecli.ts` fakes every store CLI (first on PATH for every test). `tests/fixtures/golden/`: the frozen
  answers of the removed Python build ([testing.md](testing.md)). `tests/minidom.js` + `tests/recordings/*.json` replay
  sanitized pages/responses through the engine (keys are `@@FAKEKEY(prefix,len)@@` placeholders, never key strings).
  `tests/live/`: opt-in live store tests. `tests/e2e/`: the click lab (dev-only Playwright).
- `skills/keystand/SKILL.md`: the agent skill; `keystand skill-md` prints it (embedded as `src/generated/skill.ts` by
  `deno task compile`).
- `docs/stores-plan.md`: stores, `where`, `rotate` (the plan they were built from, with the capability table).
- `.github/`: `release.yml` (tag -> draft release), `site.yml` (Cloudflare Pages deploy; both check out the locked
  keystand-recipes commit into `recipes/`), issue forms (recipe-submission, broken-recipe, request-site), PR template.
- `docs/recipe-system-plan.md`: the plan this recipe system was built from.
- `docs/tabs.md`: tab management for drive and learn: one work tab per session, the tab sensors (the `tab` block,
  `keystand session status`, the `tab-*` error kinds), the focus policy and the settled visibility check. Click lab:
  `tests/e2e/scenarios/tabs.lab.js` (a browser that backgrounds hidden tabs).

- `site/install.ps1` (served as keystand.dev/install.ps1: the Windows installer; static test in
  `tests/deno/install_test.ts`), `src/core/platform.ts` (the one place that knows the OS: home folder, path-like rules,
  PATHEXT, icacls and taskkill arguments, System32 tools), `src/helper/stores/wincred.ts` (the Windows recovery store),
  `src/cli/autostart.ts` (`keystand autostart`), `tests/deno/{windows,wincred,autostart}_test.ts`, and
  [windows.md](windows.md).
- `site/install.sh` (served as keystand.dev/install.sh), `packages/npm/keystand/` (the npm launcher; platform packages
  are staged by `tools/release.ts npm`), `packaging/homebrew/keystand.rb` (formula template),
  `packaging/macos/entitlements.plist` (hardened-runtime signing). See [release.md](release.md).
- `briefs/*.json`: per-site docs facts (key types, perms, expiry, env vars, check, revoke);
  `schema/brief.v1.schema.json`.
- `patterns/*.json`: the key pattern catalog (prefixes, lengths, regexes per key type); seed copy in
  `tests/fixtures/masks/patterns.seed.json`.
- `sites/registry.json`: the domain registry (site -> domains, docs hosts, evidence). `sites/access.json`: per site,
  what a human must do before Keystand can get a key end to end (routes, blockers, humanSteps, who checked);
  `schema/access.v1.schema.json`. Both are baked into the binary (`src/generated/sites.ts`, by `deno task compile`) for
  `keystand plan` (`src/cli/plan.ts`, `src/core/access.ts`; output `schema/plan.v1.schema.json`).
- `sites/registry.json`: the domain registry (site -> domains, docs hosts, evidence).
- `sites/access.json`: per site, whether Keystand can sign in, mint, check and revoke with no human, and what the human
  must do first ([access.md](access.md)).
- `recipes/v2/` (in the same clone): generated v2 copies (`recipe convert`); v1 files in `recipes/` are the source of
  truth.
- `site/`: the public website generator: `build.ts`, `data/`, `drafts/`, `swarm/`, `STYLE.md`.

## Rules for `src/`

- `deno.json`: no imports, `lock: false`, **zero dependencies** (not even `@std`).
- Only `src/core/fs.ts` may touch the disk (test-enforced). Baked permissions can't name `~/.keystand` (Deno doesn't
  expand `~`/`$HOME`); see [keystand-v2-plan.md](keystand-v2-plan.md) §0. Permissions live in `src/permissions.ts`.
- Two binaries: `dist/keystand` (CLI, net only 8798) and `dist/keystand-helper` (serve; start in `$HOME`).
- Env: `compat.env()` in `src/core/compat.ts` is the only reader (`KEYSTAND_*`, then `KEYRACK_*`, then `KEYGAL_*`).
- The on-disk formats the Python build defined stay byte-compatible: `ledger.json` (mirrored from the SQLite
  `keystand.db`; `KEYSTAND_LEDGER=json` turns the database off), `config.json`, `.keystand.json`, recipe hashes
  (canonical JSON in `src/core/pyjson.ts`), the feed bundle.
- MCP: `claude mcp add keystand -- keystand mcp` (server `keystand`, tools `keystand_*`).

## Keeping it green

- After changing `src/extension/*.ts`: `deno task build`. After `THIRD_PARTY_NOTICES`, `src/permissions.ts` or
  `skills/keystand/SKILL.md`: `deno task compile`. After changing a v1 recipe:
  `deno run -A src/cli/main.ts recipe
  convert`. After `legal/*.md`: `deno task legal`.
- A change to `patterns/*.json` must be mirrored in `tests/fixtures/masks/patterns.seed.json` (alphabets must be ones
  `tests/fixtures/masks/reference.ts`/`masks.ts` know, e.g. `base62`; the catalog test counts the key types).
- `engine.listKeyRows` is async, so tests `await` it; `tests/replay_harness.js` skips `gmailCode` steps (no inbox) and
  types `{code}` as `123456`.
- Phase history (how the Deno build was built next to the Python one, 2026-12-05 to 12-08):
  [keystand-v2-plan.md](keystand-v2-plan.md) §9.
