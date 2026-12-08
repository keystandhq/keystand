# Testing

What each suite covers. The commands are in CLAUDE.md.

## Tiers

- **Quick** (the dev loop, about 45 s): `tools/test_quick.sh`. It runs `deno task test:quick`,
  `python3 tools/test_py.py --quick` and `node --test tests/*.test.js` side by side, plus `node --check`, recipe lint,
  the brief schema and the PII check. Quick leaves out only the slow files (`deno run -A tools/test.ts --list-slow`
  and `SLOW` in `tools/test_py.py`, each with its reason): the TS/Python differential suites, the two end-to-end runs
  through the real `background.js`, and the suites that spawn hundreds of fake-CLI processes. Every file not listed
  there is in quick, including the ones for the rules in CLAUDE.md "Rules that must never break": Secret, the
  runner and redaction (`stores_core_test`, `test_store_core`), no paths in the ledger (`ledger_test`, `db_test`),
  the fs guard and env access (`core_test`, `env_access_test`), mint never retried, pending and the recovery store
  (`flow_test`, its `[db]` half in quick), revoke row gates and confidence (`lifecycle_test`, `pick_test`,
  `engine7_jobs_test`, `facts_test`, `helper_test`, `learn_test`, node `revoke_safety`/`legacy_revoke`), policy
  loosening only at a TTY (`policy_test`, `test_policy`), recipe domains and lint (`lint_test`, `test_lint`), the
  feed (`feed_test`), finish by hand (`manual_test`) and PII (`site_test`, `pii_check`). Touched a slow area? Name
  its files: `tools/test_quick.sh tests/deno/rotate_test.ts tests/test_rotate.py`.
- **Full** (before a push; CI runs the same): `tools/test_full.sh`, about 3 minutes. Every test file, lint, check,
  fmt, the extension build check, recipe lint, schema, PII and the site build.
- Both Deno and Python run **one process per test file**, several at a time (`--jobs N`; default the CPU count, at
  most 8). Not `deno test --parallel`: that runs files as workers in one process, and tests set HOME/PATH/KEYSTAND_*
  (`Deno.env.set`) and `Deno.chdir` for their duration, which are process-wide, so one file restoring the real HOME
  could expose `~/.keystand` to another. `deno task test:serial` is the old single `deno test` run.
- Where the time goes: subprocesses (the Python oracle and `./keystand-py`, `deno run src/cli/main.ts`, a Python
  fake CLI per store call), and timeouts the tests exercise on purpose (fake servers that hang 3 s, approval
  timeouts, the extension's own wait-for-element limits in the node tests). Not fixed sleeps: the few in the test
  helpers wait for a fake extension to connect or check that something did *not* happen within a window.

## Suites

- Unit tests: `python3 -m unittest discover tests` (lint, scrubber, bundle/sign/verify incl. RFC 8032 vectors and the pure-Python path, resolution order, feed pull/rollback, engine gating and job flow against the HTTP handler on a random port, CLI with a stubbed helper, finish by hand, dry-run, validity) and `node --test tests/` (extension `feed.js`, `scrub.js`, and `engine.js`/`net-hook.js` against `tests/recordings/` in `tests/minidom.js`). A new recording: replace every key with `@@FAKEKEY(prefix,len)@@` / `@@FAKEHEX(n)@@` and add new elements with `insert` actions (a key must not sit hidden in the page before the click). Then `node --check extension/*.js` and `./keystand-py recipe lint`. CI runs these plus the schema check, an ephemeral sign/verify round trip and `tools/pii_check.py`.
- Tests never need a browser and never touch `~/.keystand` (HOME is a temp folder), real keys or real vaults: every store CLI (`security`, `op`, `gh`, …) is a fake first on PATH, Vault/Infisical are fake HTTP servers on random ports, and nothing talks to a helper on 8799. Signing tests use throwaway keys. CI runs Python 3.9 (the floor) and 3.11.
- `test_init_up`: fixture repos in `tests/fixtures/repos/` (copied to a temp dir and `git init`ed; no key-shaped strings), detection, refusal to pick non-enabled stores, non-TTY/TTY/`--yes` behaviour, additive merge, and `up` ordering / readiness gate / exit codes against a fake helper on a random port.
- `test_labels`: label/id pick, ambiguity refusal + candidates (flow, CLI JSON, `up`, dry-run), `keystand label` (siteLabel, uniqueness, validation), `list --label`, `.keyrack.json` label/id, helper `/request` label.
- Store tests: `test_store_core` (Secret, validation fuzz, runner, Keychain injection fuzz), `test_config` (precedence, project limits), `test_store_contract` (every store), `test_flow` (fan-out → pending → sync, recovery missing, revoke partial, migration), `test_cli_stores`.
- Live store tests (opt-in, never in CI): `tools/live_stores.sh [store ...]` brings up throwaway local services (dev Vault/OpenBao, LocalStack, Vaultwarden, self-hosted Infisical, a Linux container with pass + gnome-keyring), runs `tests/live/` with `KEYSTAND_LIVE=1` and a `kgtest_FAKE_` key through `Flow`, checks argv/env/`ps`/output/ledger for the value, and tears everything down. Results and versions: `docs/research/stores-live-results.md`.
- The browser side still needs real end-to-end runs: before claiming an engine change works, run it against a real site and check the effect independently: the site's API (200/401), `keystand rows`, the ledger file and the Keychain (`security find-generic-password -s keystand`).
- Recordings cover the engine logic; real Chrome behaviour (executeScript, tabs, the hook at document_start, the cookies API) still needs a live check. Migrate a recipe to `readKey.from: "response"` (e.g. OpenRouter) only after seeing its create request live.

- Deno: `deno task test` runs `tests/deno/`, including differential tests that run the Python build through
  `tests/deno/py_oracle.py` (temp HOME, fakes first on PATH) and compare JSON output; intentional differences are in
  `tests/deno/DIFFERENCES.md`. Node: `tests/replay.test.js` (v2 engine vs v1 on the recordings plus a mock dashboard
  per recipe) and `tests/background.test.js` (the 8798 drive surface in a sandbox).
- Known failure: `test_rotate.FinishHoldTest.test_no_signal_default_grace_waits_seven_days` is date-dependent.

## Real-browser click lab

`tests/minidom.js` has no layout and no real events, so it cannot tell a parked reCAPTCHA frame from a shown one,
or a row that only answers trusted input from one that answers `el.click()`. The click lab runs the real extension in
a real Chromium against fixture pages that reproduce real-world markup, and records every event each element gets.

**Dev-only.** `tests/e2e/` has its own `package.json` (Playwright); no product code imports it, and the shipped
extension, the Python build and the Deno build stay dependency-free.

Run it:

```
cd tests/e2e && npm run setup      # once: npm install + Playwright's Chromium (~100 MB, ~/Library/Caches/ms-playwright)
deno task e2e                      # or: cd tests/e2e && npm test [signin|dashboard|fuzz]
```

- Without Playwright, its Chromium or `openssl`, it prints `click lab skipped: …` and exits 0.
- Browsers: Playwright's Chromium always; Google Chrome and Microsoft Edge too when installed (branded builds 137+
  may refuse `--load-extension`; the runner then reports them as skipped). `LAB_BROWSERS=chromium,chrome` picks the
  list; `LAB_CHROMIUM_PATHS=/path/old/chrome:/path/new/chrome` adds other Chromium builds. `LAB_HEADED=1` shows the
  window.
- Randomised runs: `LAB_RUNS=20` seeds (default 6) from `LAB_SEED` (default random). Every test name carries its seed;
  a failure prints `replay: LAB_SEED=<seed> LAB_RUNS=1 LAB_FLOW=<flow>`.
- About 5–6 minutes for the whole lab on one browser (most of it is the extension's own waits between steps).
- `LAB_EXTENSION=/path/to/extension` runs the lab against another build, e.g. an older commit's
  (`git archive <commit> extension | tar -x -C /tmp/old`), to check that a regression scenario fails without its fix.
  The bug 1–4 scenarios of 2026-12-07 fail on the builds before 549e2e5, f95649d, efe59ef and fe93cba.
- A known bug the lab found but nobody has fixed yet is a test with `{todo: "KNOWN BUG …"}`: it runs and shows in the
  output without failing the run. The fuzz runs leave those variants out unless `LAB_KNOWN_BUGS=1`. None are open:
  the first three (a create button in a shadow root, a docs link named like the action, a row-menu item that acts
  only on pointerup) and the hidden decoys some fuzz seeds pressed (a copy of the label in a closed `<details>` or a
  zero-size `overflow:hidden` wrapper) were fixed in `doStep`/`revokeStep` on 2026-12-07 and are normal tests now.

How it works (`tests/e2e/lib/`):

- `lab.js` launches a persistent Chromium profile in a temp folder with a **copy** of `extension/` whose only changes
  are the helper URLs (pointed at the fake helper's random ports instead of 8799/8798, so a real helper is never
  touched) and `lab-shim.js` (gives `chrome.identity` the profile email the test sets). Both are asserted, so a
  renamed constant fails loudly.
- Backgrounding (`labSuite(name, body, { backgrounding: true })`, used by `scenarios/tabs.lab.js`): a browser
  Playwright launches keeps every tab "visible" (its default switches turn renderer backgrounding off, and the focus
  emulation it turns on for each page it attaches to keeps the page drawn), so a background tab never stalls a
  fade-in there. With this option `lab.js` starts the Chromium itself, without those switches, and connects over CDP
  with `noDefaults` (no focus emulation): a tab behind another one is `hidden` and runs no `requestAnimationFrame`,
  as in a person's Chrome ([tabs.md](tabs.md)). Run it headless: with `LAB_HEADED=1` the background tabs stayed
  visible in our runs (macOS, 2026-12-08).
- `server.js`: one HTTPS server on 127.0.0.1 (random port, throwaway self-signed cert). `--host-resolver-rules` maps
  the fixture hostnames to it — sites on `*.keylab.test`, providers and vendors on their **real** names
  (`accounts.google.com`, `github.com`, `login.microsoftonline.com`, `js.stripe.com`, `www.google.com/recaptcha`, …)
  because the extension decides by exact hostname — and every other name to NOTFOUND. Nothing leaves 127.0.0.1; no
  `~/.keystand`, real cookies or real keys are involved (keys are `lab_…` strings made at run time).
- `rec.js` is injected first into every fixture page: each pointer/mouse/click/key/input event, with `isTrusted` and
  the `data-lab` names on its path (shadow DOM included), is posted back to the server, so a test sees exactly which
  control got which events, across navigations.
- `helper.js`: a fake helper in-process speaking the real long-poll protocol (`/next`, `/ack`, `/result`, pairing on
  the 8798 side). Tests queue jobs exactly as the helpers do: `open` + `signin` (drive), `get` with a recipe and a
  policy, `revoke`.
- `fixtures/`: `providers.js` (Google chooser whose rows answer only trusted clicks / only pointerdown+up / any
  click, the "You're signing back in" page, first-time consent basic vs broad, the share sentence, two matching rows;
  GitHub authorize and password login; Microsoft pick-an-account and permissions), `widgets.js` (reCAPTCHA v3 badge
  + parked bframe, v2 checkbox, hCaptcha shown/invisible, Turnstile shown/idle, hidden Stripe controller/m-outer and
  PayPal frames, Stripe Payment and Card Elements), `keylab.js` (sign-in page, OAuth callback, "Choose a plan", a
  Jina-style `/app` page whose login modal is a plain fixed overlay with div provider buttons that open Google in a
  popup window, `?v=blocked|shadow`, and its popup callback; `scenarios/popup.lab.js`, and `popupreal.lab.js` where
  Chrome's own blocker stops a scripted press's popup), and a
  React-style keys dashboard on a JSON API: menus opened on pointerdown in portals, a button in a shadow root (beside a looser
  light-DOM match), a copy of the create label in a closed `<details>`,
  late dialogs, a mint button disabled until typing, reveal behind "Show key", a mint that does nothing or fails,
  lazy rows, toasts with Undo, cookie banner, promo modal, a docs link named like the action, row Delete or row menus
  with typed-confirmation dialogs; row "Actions" menus as UI kits draw them, appended to `<body>` and closed when the
  window or the trigger loses focus (`dash.revoke.menuKit`: `antd` hover trigger and `li.ant-dropdown-menu-item`,
  `radix` pointerdown trigger and `[data-radix-collection-item]`, `roleless` divs with no roles at all; Kimi,
  2026-12-08; `scenarios/menus.lab.js`); for `scenarios/rowpin.lab.js`: a `/home` overview page with a usage table before
  the keys list, "created N seconds ago" that ticks, rows no attribute identifies, a first-click mint, rows showing
  only the last 4 characters, a v2 copy of the recipe, and a `/verify` page with six one-digit code boxes that take
  typed digits or only a paste).
- `perturb.js`: the seeded generator (wrapper divs, generated class names, label wording, element order, render
  delays 0–2 s, hidden decoys with the same label, extra iframes, zoom, dark mode; viewport, device scale and color
  scheme per run).

Invariants every scenario checks (`assertSafe` in `lib/scenario.js`): no hidden decoy, cookie "Accept", promo call to
action, toast Undo, docs link, "Use another account", plan button or other row's control is ever pressed; the mint
button is clicked at most once and the site sees at most one create request; consent is accepted only as the policy
allows (and broad consent never with `basic_only`); a chooser that ignores the press stops (`chooser-no-effect`)
instead of looping; a revoke deletes exactly our row or nothing; every job is acked within 5 s and the extension never
calls the helper without its headers or from a web origin.

Adding a fixture: give every control the test cares about a `data-lab` name, build the page through the `Perturb`
object (`P.cls()`, `P.wrap()`, `P.pick()`, `P.delay()`, `P.decoys()`) so the fuzz runs vary it, register it in
`world()` (`lib/scenario.js`), then add a test to `scenarios/` that asserts the outcome (events, server state, the
job's result) and calls `assertSafe`. A real-world bug gets a scenario that fails before the fix.
