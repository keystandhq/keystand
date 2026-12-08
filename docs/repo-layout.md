# Repo layout

What each file and folder holds. CLAUDE.md has the short map.

- `keystand-py`: the helper server plus CLI, one Python file with the standard library only at runtime (`cryptography` is used for Ed25519 verify if installed; otherwise a small pure-Python verify-only routine). It inserts its own directory into `sys.path` and imports `kgstores/`, so `./keystand-py` works from a checkout (and through a symlink).
  - The server owns the ledger and runs the stores at mint time, resolves recipes, and pulls the signed feed.
  - The CLI talks to the server over localhost. `recipe lint|list|show|rm|submit|bundle|pull` work without it.
- `extension/` (Chrome MV3):
  - `background.js`: job loop (long-poll, ack, requeue), recipe replay, drive commands, login/re-auth waits, finish-by-hand slots.
  - `engine.js`: the in-page functions (`doStep`, `readKey`, `listKeyRows` (masked-key rows, else plain `tbody tr`/`[role=row]` rows with display null), `openDialogs`, `describePage`, `looksLikeLogin`, `pageFingerprint`, `hasSelector`, `reauthHit`) plus `validateKey` and `clickUntil`. Loaded with `importScripts`; Node-testable (`tests/engine.test.js`).
  - `net-hook.js`: page world, `document_start`. Wraps fetch/XHR; reads response bodies only while armed by a run (nonce, URL prefix on the recipe's domains, 3-minute expiry), keeps only the longest key match in a closure (never logged/posted), counts requests (mint safety).
  - `recorder.js`: human-demo learn mode.
  - `clipboard-hook.js`: runs in the page's world. Captures keys copied via "Copy" buttons, and intercepts native `confirm()`/`alert()`, answering only when Keystand expects a specific message.
  - `popup.*`: the toolbar UI: the current state, its one next action, the read-only autonomy line (`GET /ext/settings`), Stop while a run goes, approvals, the Finish by hand paste box; under More: Learn, Get key, Share, Report broken, Request a site, "Use session cookies for login checks".
  - `welcome.*`: the setup page (install the CLI, the one consent to automation, pair); `icons/`: the toolbar state icons (`icon-off|attn|error-*.png` from `tools/make_icons.mjs`; `TOOLBAR` in `background.js`).
  - `bundled.js`: pinned `TRUSTED_KEYS`, WebCrypto verify of the recipe snapshot shipped in the package, official-recipe pick. No network: the helper pulls the feed. Loaded with `importScripts`; Node-testable.
  - `scrub.js`: the share scrubber and prefilled issue links (popup). Same rules and fixtures as `scrub_recipe()` in `keystand-py`.
  - `replay.js` (generated from `src/extension/replay.ts`, global `KR6`): ENGINE 6 v2 replay (`v2Locate` in the isolated world + v1 `doStep` on a one-time mark), ref targeting, the key overlay for the human-only debug screenshot, and the drive-surface checks (`driveOpenProblem`, `tabState`, `fillProblem`, `sensitiveHost`).
  - `signin.js`: agent sign-in and sign-up (docs/agent-sign-in.md): `signInPage` (in-page, run in the ISOLATED world: the stop lines, the provider chooser and basic-identity consent, SSO, emailed code, Chrome-filled password, sign-up terms), the provider-page and domain checks, the job policy (`signInPolicy`: no policy = deny) and fixed-kind run events. `background.js` loops over pages in `trySignIn`. Node-testable (`tests/signin.test.js`).
  - `trace.js`: a run's trace for the CLI's anonymous usage event (docs/telemetry.md): page kinds from a fixed list (`TRACE_PAGES` = `PAGE_KINDS` in `src/core/telemetry_schema.ts`), the sign-in route, the stop reason, milliseconds waiting for mail and for the person, step and repeat counts; `signInPageHints` (in-page: sign-up page? code boxes? two booleans). Only for jobs from the paired 8798 helper (get, revoke, signin), sent to it with the job's answer. Node-testable (`tests/trace.test.js`).
  - `probe.js`: pure decisions for the profile scan (`classifyProbe`, `matchesLogin`, `sensitiveHost`); `background.js` does the tab/cookie work in `probeSite`. Engine 5.
  - `recipes.json(.sig)` (optional, not committed yet): a verified feed snapshot for releases (`keystand recipe pull --snapshot extension/`). Missing is fine.
- `kgstores/` (stdlib only, Python 3.9+): `base.py` (Secret, identifier allowlists, Store base), `runner.py` (the only subprocess path), `config.py`, `ledger.py`, `labels.py` (key names, picking by label/id), `flow.py` (get/revoke/sync), `project.py` (`keystand init` scan + plan), `onboard.py` (init: how a folder stores/reads secrets, the recommendation, run-script wiring, coverage; Deno: `src/helper/onboard.ts`), `transfer.py` (`keystand copy` / `--migrate`; Deno: `src/helper/transfer.ts`, `src/cli/copy.ts`), `registry.py` (the fixed list) and one module per store. See "Stores" below. Stores (where keys live; see "Stores, where, rotate"): `stores.py` (detection table engine, certainty matching), `where.py` (`keystand where`), `scan.py` (the local scanner), `fingerprint.py` (HMAC fingerprints, salt in the Keychain), `rotate.py` (the rotation state machine). `policy.py` (sign-in settings, `keystand-py settings`; Deno: `src/core/policy.ts`, `src/cli/settings.ts`, `src/helper/policy.ts`), `signin.py` (a run's sign-in events -> the key's ledger history; Deno: `src/core/signin.ts`).
- `recipes/*.json`: the first-party library (CC-BY-4.0, `recipes/LICENSE`). Format in [recipes.md](recipes.md); `schema/recipe.schema.json` is a reference, `keystand recipe lint` is authoritative.
- `docs/store-listing.md`: the Chrome Web Store listing: single purpose, a justification per manifest permission (tested against the manifest), data-use answers, reviewer test instructions.
- `tools/`: `sign_bundle.py` (keygen/sign/verify/pubkey), `verify_bundle.js` (WebCrypto verify), `schema_check.py`, `pii_check.py`, `access_check.py` (validates `sites/access.json`; [access.md](access.md)), `canary.sh` + `com.keystand.canary.plist` (nightly canary, not installed), `make_icons.mjs` (one-off: the toolbar state icons, rendered with the click lab's Chromium), `compile.ts` (the host binaries) and `release.ts` (cross-compiled release archives, SHA256SUMS, extension zip, Homebrew formula, npm staging; [release.md](release.md)).
- `tests/`: `python3 -m unittest discover tests` and `node --test tests/` (no browser; stub HTTP clients and threads; ephemeral keys only). `tests/fakes/fakecli.py` fakes every store CLI; `_kg.py` puts the fakes first on PATH for every test. `tests/minidom.js` + `tests/recordings/*.json` replay sanitized pages/responses through the engine (keys are `@@FAKEKEY(prefix,len)@@` placeholders, never key strings).
- `skills/keystand/SKILL.md`: the agent skill; `keystand skill-md` (and `keystand-py skill-md`) print it.
- `docs/stores-plan.md`: stores, `where`, `rotate` (the plan they were built from, with the capability table).
- `.github/`: `publish.yml` (recipe feed), `release.yml` (tag -> draft release), `site.yml` (Cloudflare Pages deploy), issue forms (recipe-submission, broken-recipe, request-site), PR template.
- `docs/recipe-system-plan.md`: the plan this recipe system was built from.
- `docs/tabs.md`: tab management for drive and learn: one work tab per session, the tab sensors (the `tab` block, `keystand session status`, the `tab-*` error kinds), the focus policy and the settled visibility check. Click lab: `tests/e2e/scenarios/tabs.lab.js` (a browser that backgrounds hidden tabs).

- `keyrack`, `keygal`: symlinks to `keystand-py` (old names, same behaviour).
- `site/install.sh` (served as keystand.dev/install.sh), `packages/npm/keystand/` (the npm launcher; platform packages are staged by `tools/release.ts npm`), `packaging/homebrew/keystand.rb` (formula template), `packaging/macos/entitlements.plist` (hardened-runtime signing). See [release.md](release.md).
- `src/` (Deno/TypeScript, the `keystand` build): `core/` (shared logic: patterns, Python-exact JSON, fs guard, compat,
  perms, labels, ledger, config, feed, resolve, rows, masks, catalog, `recipe/` lint v1/v2 + convert), `helper/` (the
  8798 helper, stores, flow, rotate, where, scan, Cloudflare API mints), `cli/`, `mcp/`, `learn/`, `extension/` (TS
  built into `extension/snapshot.js` and `extension/replay.js`). See [deno-build.md](deno-build.md).
- `briefs/*.json`: per-site docs facts (key types, perms, expiry, env vars, check, revoke); `schema/brief.v1.schema.json`.
- `patterns/*.json`: the key pattern catalog (prefixes, lengths, regexes per key type); seed copy in
  `tests/fixtures/masks/patterns.seed.json`.
- `sites/registry.json`: the domain registry (site -> domains, docs hosts, evidence). `sites/access.json`: per site, what a human must do before Keystand can get a key end to end (routes, blockers, humanSteps, who checked); `schema/access.v1.schema.json`. Both are baked into the binary (`src/generated/sites.ts`, by `deno task compile`) for `keystand plan` (`src/cli/plan.ts`, `src/core/access.ts`; output `schema/plan.v1.schema.json`).
- `sites/registry.json`: the domain registry (site -> domains, docs hosts, evidence).
- `sites/access.json`: per site, whether Keystand can sign in, mint, check and revoke with no human, and what the human must do first ([access.md](access.md)).
- `recipes/v2/`: generated v2 copies (`recipe convert`); v1 files in `recipes/` are the source of truth.
- `site/`: the public website generator: `build.ts`, `data/`,
  `drafts/`, `swarm/`, `STYLE.md`.
- `kggmail.py`: the Python-only Gmail API connection (`keystand-py gmail`).
