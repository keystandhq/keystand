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
