# Intentional differences from the old Python build (historical)

Until 2026-12-08 Keystand had two builds: the Deno `keystand` (the product) and the Python `keystand-py` (the
reference). Differential tests ran both on the same inputs and required identical output except for the differences
listed here. The Python build is gone; what it answered is frozen as goldens in `tests/fixtures/golden/` (see
`tests/deno/_golden.ts`), and `tests/deno/differences_test.ts` asserts keystand's side of each difference below so it
stays as designed. The full table (with the Python column and the reasons) is in git history before the removal.

| #   | where (keystand's behaviour is the one kept)                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------- |
| D1  | lint on malformed input (a list/object as `action`, `pick`, `from`, ...): errors, never a crash               |
| D2  | a `textRe` the JS engine can't compile (e.g. possessive quantifiers `a*+`): refused by lint                   |
| D3  | canonical JSON of floats like `1.0` (hashed as `1`; none exist in recipes)                                    |
| D4  | an old `~/.keygal` data folder: read in place, never moved                                                    |
| D5  | a v1 (pre-pointer) ledger: read (keystand migrates it since the Python build went away)                       |
| D6  | `list --check`: checks through keystand's helper                                                              |
| D7  | a v2 recipe in `~/.keystand/recipes`: used                                                                    |
| D8  | dev mode (repo `recipes/`) with `KEYSTAND_DEV` unset                                                          |
| D9  | `recipe lint --json/--strict/--tier`, `recipe convert`, `recipe import`, `licenses`, `permissions`            |
| D10 | `get --dry-run` asks keystand's helper (8798) and says to start it                                            |
| D11 | `get --dry-run` probes env, keychain and secret-tool only                                                     |
| D12 | extension auth: pairing required                                                                              |
| D13 | drive surface: no screenshot, tabs or raw open for agents                                                     |
| D14 | `profiles.json` / `sites.json`: an unpaired caller teaches nothing                                            |
| D15 | minting and `check` run in keystand's helper                                                                  |
| D16 | `recipe test --v2`, `brief lint/show`, `info <site>`, `pair`, `session`, `serve` on 8798                      |
| D18 | `learn`, `heal`, `mcp`, `webmcp mint`, popup approvals, `{scope:NAME}` placement rules in lint v2             |
| D19 | lifecycle flags: `list --json --long`, the lifecycle fields on ledger entries keystand creates                |
| D20 | `keystand.db` (+ a one-time `ledger.json.v2.bak`) next to `ledger.json`                                       |
| D21 | `rotate` on a key not pinned to one row, not known to be yours, or (agents) not made by Keystand: refused     |
| D22 | `check` needs the helper                                                                                      |
| D23 | `ledger status/export/import`, `discover`, `link`, `track`, `replace`, `identify`, `match --json`             |
| D25 | `up`: keystand's helper does the browser part; `up --dry-run` store readiness                                 |
| D26 | `doctor`, `profiles`                                                                                          |
| D27 | emailed codes through the extension (`gmail-code`); no Gmail API client                                       |
| D28 | the `get` job's `keyRegex`: the pattern catalog first, else the brief's `keyFormat`                           |
| D29 | product name: binary `keystand`, MCP tools `keystand_*`, env `KEYSTAND_*`                                     |
| D30 | a row `discover` wrote is pinned by the site's key id; revoking it stays behind `revokeGate`                  |
| D31 | `recipe bundle` takes version and commit from flags (never runs git)                                          |
| D32 | drive `readkey`, `rowclick`, `openlink`, tab commands are session-bound                                       |
| D33 | `plan`                                                                                                        |
| D34 | `add <site>`; a failed `get` names both by-hand routes                                                        |
| D35 | a row pinned by the site's id shown as text (`siteRecord.rowBy: "textId"`)                                    |
| D36 | `setup`; `init`'s one-line setup hint                                                                         |
| D37 | the share scrubber drops `check.headers` (its allowlist, as extension/scrub.js; the Python one kept them)     |
| D38 | `stores` and `init` print the `.env` caution line (`ENV_WARNING`, JSON `warning`); the kits drop that line    |
| D39 | a URL with an explicit port, even `:0`, is not on a recipe's domains (Python's falsy `port == 0` let it pass) |
