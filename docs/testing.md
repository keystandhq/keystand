# Testing

What each suite covers. The commands are in CLAUDE.md.

## Tiers

Tests are unit tests. Real sites are tested by running Keystand on them; a real browser is in the gate only for the few
things nothing else proves.

| Tier                | Command                                                                                               | What it runs                                                                                                                                                                                                                                                | About   |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Quick (dev loop)    | `tools/test_quick.sh`                                                                                 | fast Deno files, Node suite, lint and data checks                                                                                                                                                                                                           | 45 s    |
| **Release gate**    | `tools/test_release.sh`                                                                               | every Deno unit test, every Node test, lint/check/fmt, build check, recipe lint, schema, PII, access, audit, legal, site, and the browser smoke set                                                                                                         | 6-7 min |
| Browser smoke alone | `KEYSTAND_PW_CORE=<playwright-core/index.mjs> deno run -A tools/test_smoke.ts`                        | the tests listed in `tests/deno/_pw_tier.ts`, a process each, 4 at a time: mint once, `keystand revoke`, another row never pressed, a failed load is not revoked, overlay confirm, expiry, Google sign-in, terms, paid plan, consent banner, native confirm | 1 min   |
| Every browser test  | `KEYSTAND_PW_ALL=1 KEYSTAND_PW_CORE=<playwright-core/index.mjs> deno test -A tests/deno/pw_*_test.ts` | all stand-in-page Playwright tests (not in the gate)                                                                                                                                                                                                        | 45+ min |
| Without the browser | `tools/test_full.sh`                                                                                  | the release gate's non-browser steps, one after another                                                                                                                                                                                                     | 9 min   |

A new safety rule gets a unit test on plain data first (the revoke's row and gone-proof decisions:
`tests/deno/pw_revoke_unit_test.ts`). A new browser test uses `pwTest` from `_pw_tier.ts` and joins the smoke set only
if a browser is the only thing that can prove it.

- **Quick** (the dev loop, about 45 s): `tools/test_quick.sh`. It runs `deno task test:quick` and
  `node --test tests/*.test.js` side by side, plus `node --check`, `deno task recipe-lint`, `deno task schema`,
  `deno task pii`, `deno task access` and `deno task legal --check`. Quick leaves out only the slow files
  (`deno run -A tools/test.ts --list-slow`, each with its reason): the frozen-golden suites, the two end-to-end runs
  through the real `background.js`, and the suites that spawn hundreds of fake-CLI processes. Every file not listed
  there is in quick, including the ones for the rules in CLAUDE.md "Rules that must never break": Secret, the runner and
  redaction (`stores_core_test`), no paths in the ledger (`ledger_test`, `db_test`), the fs guard and env access
  (`core_test`, `env_access_test`), mint never retried, pending and the recovery store (`flow_test`, its `[db]` half in
  quick), revoke row gates and confidence (`lifecycle_test`, `pick_test`, `engine7_jobs_test`, `carry_rows_test`,
  `carry_server_test`, `facts_test`, `helper_test`, `learn_test`, node `revoke_safety`/`revoke_job`), policy loosening
  only at a TTY (`policy_test`), recipe domains and lint (`lint_test`), the feed (`feed_test`, `carry_feed_test`),
  finish by hand (`manual_test`), the rename readers (`compat_test`) and PII (`site_test`, `pii_check_test`). Touched a
  slow area? Name its files: `tools/test_quick.sh tests/deno/rotate_test.ts`.
- **Release gate** (`tools/test_release.sh`): Deno files 4 at a time, 2 when the 1-minute load is over 8
  (`KEYSTAND_TEST_JOBS` wins); the Node suites start after `deno-check`. A file in `tools/test.ts` `RETRY_FLAKY` (the
  ones seen failing only under load) that fails runs once more, alone, after the pool, and prints
  `passed on retry: <file>`; any other failure, and every static check (lint, audit, pii, ...), is final. The whole Deno
  log is kept in `dist/test-logs/` and its path printed at the end. The fake store CLIs run as one binary, compiled once
  per `tests/fakes/fakecli.ts` content (`tests/deno/_helpers.ts`).
- **Full** (CI runs the same): `tools/test_full.sh`. Every test file, lint, check, fmt, the extension build check,
  recipe lint, schema, PII, access, the legal pages and the site build.
- **Recipes come from keystand-recipes.** Both tiers (and `deno task test`, `recipe-lint`, `schema`, `site`) first run
  `deno task recipes`, which puts the commit `recipes.lock.json` pins into `recipes/` (one line when it fetches, silent
  when current; offline with no local copy: one line saying what to run). `recipes_lock_test` fails, naming the state,
  when `recipes/` is not exactly that commit: edited recipes are tested (the rest of the suite runs against them) but a
  tier can't end "all passed" until they are pushed to keystand-recipes and locked (`deno task recipes update`), or
  discarded (`deno task recipes reset`). [recipes.md](recipes.md#where-recipes-live). `deno task audit` stays read-only
  and fails with "fetch them first" when `recipes/` is missing.
- Deno runs **one process per test file**, several at a time (`--jobs N`; default the CPU count, at most 8). Not
  `deno test --parallel`: that runs files as workers in one process, and tests set HOME/PATH/KEYSTAND_* (`Deno.env.set`)
  and `Deno.chdir` for their duration, which are process-wide, so one file restoring the real HOME could expose
  `~/.keystand` to another. `deno task test:serial` is the old single `deno test` run.
- Where the time goes: subprocesses (`deno run src/cli/main.ts`, a fake CLI per store call), and timeouts the tests
  exercise on purpose (fake servers that hang 3 s, approval timeouts, the extension's own wait-for-element limits in the
  node tests). Not fixed sleeps: the few in the test helpers wait for a fake extension to connect or check that
  something did _not_ happen within a window.

## Suites

- Deno (`tests/deno/`, `deno task test`): the core, helper, CLI, stores, flow, rotate, where, lint, feed, policy and
  onboarding rules. Node (`node --test tests/*.test.js`): the extension (`engine.js`/`net-hook.js` against
  `tests/recordings/` in `tests/minidom.js`, `bundled.js`, `scrub.js`, `signin.js`, `tests/replay.test.js` (v2 engine vs
  v1 on the recordings plus a mock dashboard per recipe), `tests/background.test.js` (the 8798 drive surface in a
  sandbox), `tests/revoke_job.test.js` and `tests/revoke_safety.test.js` (the revoke job's row checks)). A new
  recording: replace every key with `@@FAKEKEY(prefix,len)@@` / `@@FAKEHEX(n)@@` and add new elements with `insert`
  actions (a key must not sit hidden in the page before the click). Then `node --check extension/*.js` and
  `deno task recipe-lint`.
- Tests never need a browser and never touch `~/.keystand` (HOME is a temp folder), real keys or real vaults: every
  store CLI (`security`, `op`, `gh`, …) is a fake first on PATH (`tests/fakes/fakecli.ts` behind small sh wrappers that
  run Deno by absolute path; `tests/deno/_fakes.ts`), Vault/Infisical are fake HTTP servers on random ports, and nothing
  talks to a live helper. Signing tests use throwaway keys.
- **Frozen goldens** (`tests/fixtures/golden/`, read by `tests/deno/_golden.ts` and `_frozen.ts`): until 2026-12-08 many
  Deno tests ran the Python build side by side and compared its output. When Python was removed, its answers were
  frozen: whole CLI runs (`diff4`, `profiles`, `init_up_test.json`, `dryrun_test.json`, `where`, `rotate`, `flow`), the
  lint/ledger/CLI corpus (`diff/`, as digests), and per-input answers keyed by a digest of the input (policy,
  fingerprints, sign-in history, Cloudflare, rows, ledger, facts, engine 7/8). A test whose input changed since the
  freeze (an edited recipe, e.g. after `deno task recipes update`) skips that comparison and keeps its own assertions.
  For an intended behaviour change, edit the golden by hand (the diff shows what changed); the lint corpus digests are
  rewritten with `GOLDEN_UPDATE=1`. The intentional differences found over the port are listed in
  `tests/deno/DIFFERENCES.md`. The masks tests use `tests/fixtures/masks/reference.ts` (a separate TS copy of the
  research reference) as oracle.
- Feed: `tests/fixtures/feed/` holds a bundle and signature the Python bundler and signer wrote; `feed_test` checks
  `keystand recipe bundle` and `tools/sign_bundle.ts` / `tools/feed_publish.ts` reproduce them byte for byte and that
  both verifiers (`src/core/feed.ts`, `node tools/verify_bundle.js`) accept them.
- `init_up_test`: fixture repos in `tests/fixtures/repos/` (copied to a temp dir and `git init`ed; no key-shaped
  strings), detection, refusal to pick non-enabled stores, non-TTY/TTY/`--yes` behaviour, additive merge, and `up`
  ordering / readiness gate / exit codes against a fake helper on a random port.
- `carry_*_test.ts`: rules the Python suite checked that no Deno test did before the Python build went (config, perms,
  labels, profiles, server routes, CLI envelopes, rows, engine 7/8 gates, feed resolution, scrub, the v1 ledger
  migration).
- Live store tests (opt-in, never in CI): `tools/live_stores.sh [store ...]` brings up throwaway local services (dev
  Vault/OpenBao, LocalStack, Vaultwarden, self-hosted Infisical, a Linux container with pass + gnome-keyring; and, with
  the human's one-time setup, a throwaway Doppler project through a 30-minute token, a throwaway GCP project, a
  throwaway OneCLI vault and a claimed authsome test install), runs `tests/live/live_stores_test.ts` with
  `KEYSTAND_LIVE=1` and a `kgtest_FAKE_` key through `Flow` (`tests/live/lifecycle.ts`), checks
  argv/env/`ps`/output/ledger for the value, and tears everything down. It covers place, read back, rotate (new key in,
  old copy gone), revoke's store step and a foreign (marker-less) item that must survive. Results and versions:
  `docs/research/stores-live-results-2026-12-14.md` (Deno build); the older `docs/research/stores-live-results.md` ran
  the Python adapters.
- The browser side still needs real end-to-end runs: before claiming an engine change works, run it against a real site
  and check the effect independently: the site's API (200/401), `keystand rows`, the ledger file and the Keychain
  (`security find-generic-password -s keystand`).
- Recordings cover the engine logic; real Chrome behaviour (executeScript, tabs, the hook at document_start, the cookies
  API) still needs a live check. Migrate a recipe to `readKey.from: "response"` (e.g. OpenRouter) only after seeing its
  create request live.

## Real-browser click lab

`tests/minidom.js` has no layout and no real events, so it cannot tell a parked reCAPTCHA frame from a shown one, or a
row that only answers trusted input from one that answers `el.click()`. The click lab runs the real extension in a real
Chromium against fixture pages that reproduce real-world markup, and records every event each element gets.

**Dev-only.** `tests/e2e/` has its own `package.json` (Playwright); no product code imports it, and the shipped
extension and the Deno build stay dependency-free.

Run it:

```
cd tests/e2e && npm run setup      # once: npm install + Playwright's Chromium (~100 MB, ~/Library/Caches/ms-playwright)
deno task e2e                      # or: cd tests/e2e && npm test [signin|dashboard|fuzz|pagerevoke]
```

`pagerevoke.lab.js` is the confirm-page revoke (engine 12, `revoke.mode: "page"`): the fixture's
`dash.revoke.via: "page"` draws a Revoke link in each row that opens a page with one confirm button
(`pageShows: "other"`, `pageNoButton`, `keepRow` make the page name another key, drop the button, or ignore the post).
The node tests `tests/page_revoke.test.js` (the in-page functions and the real revoke job against `minidom.js`) and
`tests/deno/page_revoke_test.ts`, `tests/deno/rotate_onekey_test.ts` (helper, ledger and the one-key rotate order) need
no browser.

- Without Playwright, its Chromium or `openssl`, it prints `click lab skipped: …` and exits 0.
- Browsers: Playwright's Chromium always; Google Chrome and Microsoft Edge too when installed (branded builds 137+ may
  refuse `--load-extension`; the runner then reports them as skipped). `LAB_BROWSERS=chromium,chrome` picks the list;
  `LAB_CHROMIUM_PATHS=/path/old/chrome:/path/new/chrome` adds other Chromium builds. `LAB_HEADED=1` shows the window.
- Randomised runs: `LAB_RUNS=20` seeds (default 6) from `LAB_SEED` (default random). Every test name carries its seed; a
  failure prints `replay: LAB_SEED=<seed> LAB_RUNS=1 LAB_FLOW=<flow>`.
- About 5–6 minutes for the whole lab on one browser (most of it is the extension's own waits between steps).
- `LAB_EXTENSION=/path/to/extension` runs the lab against another build, e.g. an older commit's
  (`git archive <commit> extension | tar -x -C /tmp/old`), to check that a regression scenario fails without its fix.
  The bug 1–4 scenarios of 2026-12-07 fail on the builds before 549e2e5, f95649d, efe59ef and fe93cba.
- A known bug the lab found but nobody has fixed yet is a test with `{todo: "KNOWN BUG …"}`: it runs and shows in the
  output without failing the run. The fuzz runs leave those variants out unless `LAB_KNOWN_BUGS=1`. None are open: the
  first three (a create button in a shadow root, a docs link named like the action, a row-menu item that acts only on
  pointerup) and the hidden decoys some fuzz seeds pressed (a copy of the label in a closed `<details>` or a zero-size
  `overflow:hidden` wrapper) were fixed in `doStep`/`revokeStep` on 2026-12-07 and are normal tests now.

How it works (`tests/e2e/lib/`):

- `lab.js` launches a persistent Chromium profile in a temp folder with a **copy** of `extension/` whose only changes
  are the helper URL (pointed at the fake helper's random port instead of 8798, so a real helper is never touched) and
  `lab-shim.js` (gives `chrome.identity` the profile email the test sets). Both are asserted, so a renamed constant
  fails loudly.
- Backgrounding (`labSuite(name, body, { backgrounding: true })`, used by `scenarios/tabs.lab.js`): a browser Playwright
  launches keeps every tab "visible" (its default switches turn renderer backgrounding off, and the focus emulation it
  turns on for each page it attaches to keeps the page drawn), so a background tab never stalls a fade-in there. With
  this option `lab.js` starts the Chromium itself, without those switches, and connects over CDP with `noDefaults` (no
  focus emulation): a tab behind another one is `hidden` and runs no `requestAnimationFrame`, as in a person's Chrome
  ([tabs.md](tabs.md)). Run it headless: with `LAB_HEADED=1` the background tabs stayed visible in our runs (macOS,
  2026-12-08).
- `server.js`: one HTTPS server on 127.0.0.1 (random port, throwaway self-signed cert). `--host-resolver-rules` maps the
  fixture hostnames to it — sites on `*.keylab.test`, providers and vendors on their **real** names
  (`accounts.google.com`, `github.com`, `login.microsoftonline.com`, `js.stripe.com`, `www.google.com/recaptcha`, …)
  because the extension decides by exact hostname — and every other name to NOTFOUND. Nothing leaves 127.0.0.1; no
  `~/.keystand`, real cookies or real keys are involved (keys are `lab_…` strings made at run time).
- `rec.js` is injected first into every fixture page: each pointer/mouse/click/key/input event, with `isTrusted` and the
  `data-lab` names on its path (shadow DOM included), is posted back to the server, so a test sees exactly which control
  got which events, across navigations.
- `helper.js`: a fake helper in-process speaking the real long-poll protocol (`/next`, `/ack`, `/result`, pairing).
  Tests queue jobs exactly as the helper does: `open` + `signin` (drive), `get` with a recipe and a policy, `revoke`.
- `fixtures/`: `providers.js` (Google chooser whose rows answer only trusted clicks / only pointerdown+up / any click,
  the "You're signing back in" page, first-time consent basic vs broad, the share sentence, two matching rows; GitHub
  authorize and password login; Microsoft pick-an-account and permissions), `widgets.js` (reCAPTCHA v3 badge
  - parked bframe, v2 checkbox, hCaptcha shown/invisible, Turnstile shown/idle, hidden Stripe controller/m-outer and
    PayPal frames, Stripe Payment and Card Elements), `keylab.js` (sign-in page, OAuth callback, "Choose a plan", a
    Jina-style `/app` page whose login modal is a plain fixed overlay with div provider buttons that open Google in a
    popup window, `?v=blocked|shadow`, and its popup callback; `scenarios/popup.lab.js`, and `popupreal.lab.js` where
    Chrome's own blocker stops a scripted press's popup), and a React-style keys dashboard on a JSON API: menus opened
    on pointerdown in portals, a button in a shadow root (beside a looser light-DOM match), a copy of the create label
    in a closed `<details>`, late dialogs, a mint button disabled until typing, reveal behind "Show key", a mint that
    does nothing or fails, lazy rows, toasts with Undo, cookie banner, promo modal, a docs link named like the action,
    row Delete or row menus with typed-confirmation dialogs; row "Actions" menus as UI kits draw them, appended to
    `<body>` and closed when the window or the trigger loses focus (`dash.revoke.menuKit`: `antd` hover trigger and
    `li.ant-dropdown-menu-item`, `radix` pointerdown trigger and `[data-radix-collection-item]`, `roleless` divs with no
    roles at all; Kimi, 2026-12-08; `scenarios/menus.lab.js`); for `scenarios/rowpin.lab.js`: a `/home` overview page
    with a usage table before the keys list, "created N seconds ago" that ticks, rows no attribute identifies, a
    first-click mint, rows showing only the last 4 characters, a v2 copy of the recipe, and a `/verify` page with six
    one-digit code boxes that take typed digits or only a paste).
- `perturb.js`: the seeded generator (wrapper divs, generated class names, label wording, element order, render delays
  0–2 s, hidden decoys with the same label, extra iframes, zoom, dark mode; viewport, device scale and color scheme per
  run).

Invariants every scenario checks (`assertSafe` in `lib/scenario.js`): no hidden decoy, cookie "Accept", promo call to
action, toast Undo, docs link, "Use another account", plan button or other row's control is ever pressed; the mint
button is clicked at most once and the site sees at most one create request; consent is accepted only as the policy
allows (and broad consent never with `basic_only`); a chooser that ignores the press stops (`chooser-no-effect`) instead
of looping; a revoke deletes exactly our row or nothing; every job is acked within 5 s and the extension never calls the
helper without its headers or from a web origin.

Adding a fixture: give every control the test cares about a `data-lab` name, build the page through the `Perturb` object
(`P.cls()`, `P.wrap()`, `P.pick()`, `P.delay()`, `P.decoys()`) so the fuzz runs vary it, register it in `world()`
(`lib/scenario.js`), then add a test to `scenarios/` that asserts the outcome (events, server state, the job's result)
and calls `assertSafe`. A real-world bug gets a scenario that fails before the fix.

## Native-prompt lab

`tests/e2e/native/` ([native-prompts.md](native-prompts.md)): JavaScript dialogs, beforeunload, pickers, HTTP auth,
certificate errors and the other native browser UI, measured from the extension's side. It does **not** use the click
lab's Playwright launch: Playwright attaches to every page and auto-dismisses dialogs, which hides exactly what is being
measured. `browser.js` starts Playwright's own Chromium itself (`--headless=new` only; it refuses any browser outside
Playwright's cache), talks raw CDP over `--remote-debugging-pipe` to the extension's service worker only, and drives
everything through the extension's own `chrome.*` calls.

```
cd tests/e2e && npm run native     # the guard's tests (11, about 4 minutes): get jobs and the guard's parts on real tabs
cd tests/e2e && npm run matrix     # every case in pages.js, bare / guarded / with a contentSettings rule (~25 minutes)
```

- `pages.js`: one page per native thing on `https://native.keylab.test/c/<case>` (a Go button, a Probe button to test
  the page underneath, `window.__state`); `guard-site.js`: a small keys dashboard whose Prepare step brings up an alert,
  confirm, prompt, a 60 s busy page or an alert at load.
- Hygiene: one browser, one profile (a fresh temp folder, deleted at the end), at most 3 pages, cases one by one, every
  extension call bounded by a timeout. `stop()` closes the browser (`Browser.close`, then signals) and kills and reports
  anything still naming the profile folder: the guard tests fail and `matrix.js` exits 3 ("LEAK") if one survived.
- Native bubbles are not drawn headless, and headless answers permission requests and `print()` at once: those rows need
  the visible-window pass (`npm run visible`, macOS: launched in the background with `open -g`, focus checked after
  every case; [native-prompts.md](native-prompts.md#visible-window-pass-2026-12-12)).
