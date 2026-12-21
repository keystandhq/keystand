# Choosing how Keystand drives Chrome: the Keystand extension or Playwright

Design, 2026-12-15; `get` wiring 2026-12-16. Built: the Playwright runner (docs/playwright.md) and `keystand get`
following the pairing (next section).

## Which browser a `get` uses (built)

- **The last pairing decides.** `keystand pair playwright` makes Playwright the browser (`--keep` pairs it without
  switching); `keystand pair <code>` (the Keystand extension) makes the Keystand extension the browser again. The choice
  is `backend` in `~/.keystand/browser.json`.
- **A project can choose between the two paired browsers** with `"browser": "keystand"` or `"playwright"` in its
  `.keystand.json`. It pairs nothing and never picks Playwright without a Playwright pairing.
- **How it runs:** the helper does everything it does for an extension mint (reuse, approval, ledger, stores, check);
  only the browser step differs. It starts `keystand-playwright` (`tools/pw_bin.ts`: the runner with playwright-core
  compiled in, shipped beside the helper on macOS and found on the helper's PATH) with the job on stdin and a cleared
  environment, and reads one JSON line back (`src/helper/pwjob.ts`). `keystand` and `keystand-helper` contain no
  playwright-core. For development, `keystand pair playwright --runner <checkout>` runs `tools/pw_job.ts` under deno
  from that checkout instead, for that pairing only; if the helper can't start that (the installed helper isn't allowed
  to run your deno, or the checkout moved), it uses `keystand-playwright`.
- **The job carries the recipe the helper resolved** (user or signed feed, domain ceiling, block list). The runner
  refuses a job without one and never reads a recipe file of its own.
- **Approvals without a popup.** With Playwright as the browser and no Keystand extension connected, whatever would be a
  click in the popup is a `yes` typed where `keystand get` or `keystand revoke` runs (the helper answers
  `needs-terminal`; never with `--json`). A connected extension keeps the popup. A terminal prompt is weaker than the
  popup: a program that allocates a pty can answer it.
- **Revoke follows the pairing too** (`pwRevoke` -> `tools/pw_job.ts` with `cmd: "revoke"` ->
  `src/playwright/revoke_row.ts` -> `src/playwright/revoke.ts`). The helper's gate, job arguments and cleanup are the
  extension's. The row is pinned by the ledger's identity with the extension's own checks (`engine.js` `listKeyRows`,
  `click.dry`); the press, the confirm and the proof on a fresh load are `runRevoke`'s, the same code
  `deno task pw-revoke` runs. `emailConfirm` (15) and the list-response proof run in both, the extension from engine 21.
  `goneStatus` and `openVia` (a link or a list) run in both, the extension from engine 17; `expire`, `inlineConfirm` and
  `overlayConfirm` from 18; `rowOpen` + `after`, `revoke.panel` and `method: "auto"` from 19, with the same checks
  (`src/core/revoke_page.ts`, `src/core/revoke_hops.ts`, `src/core/revoke_auto_pick.ts`;
  [extension-parity.md](extension-parity.md)). On the get side, a two-part key (`keyParts`), a regenerate-only rotation
  and `check.vars` run in both, the extension from engine 20 (the page reading is shared: `src/core/parts_page.ts`,
  `src/core/checkvars.ts`). An expiry is proved by the helper, which has the key: 2xx before the press, 401 twice in a
  row after it.
- **Not yet:** drive and learn through Playwright, Linux and Windows builds of the runner.

## The choice

Built 2026-12-21 (`src/cli/setup.ts`; the wording is `chromeWays` in `src/cli/chromes.ts`): while nothing is paired,
`keystand setup` asks once, on macOS and Windows, "Which way should Keystand drive your Chrome?" (Enter = 1, the
Keystand extension; 2 = the Playwright Extension), keeps the answer as `browser` in `~/.keystand/setup.json` and ends
with that way's pair command. It pairs nothing: the last pairing still decides. Linux has only the extension, so no
question. With no terminal, `--json` (`chromeWays`), `doctor` and `pair list` with nothing paired, both ways are listed
with how to get each and its pair command; `setup --yes` (the user's agent) takes the Keystand extension unless
`--browser playwright` says otherwise. The Keystand extension's Chrome Web Store address is
https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid (`KEYSTAND_STORE_URL`). The design it
came from:

|                            | Keystand extension (default)                                   | Playwright Extension                                                                                              |
| -------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| What runs the recipe       | Keystand's own extension (`extension/`)                        | Keystand's Playwright runner, through the Playwright Extension in your own Chrome                                 |
| What you install           | Keystand extension (Chrome Web Store; unpacked for developers) | The Playwright Extension (Chrome Web Store), which other tools already use                                        |
| What the connection can do | Only act on a recipe's own domains; no page access otherwise   | Whatever the Playwright token allows: the whole signed-in Chrome. Keystand's runner keeps the recipe rules itself |
| Pairing                    | the 6-digit code in the Keystand extension's popup             | the extension's token, by the person's Copy click in Chrome (`keystand pair playwright`)                          |

The first stays the default: it is narrower, so choosing the second is a **loosening** and, like every loosening, needs
a typed yes at a terminal (yours, or your agent's after it explains what it allows).

## `keystand setup`, the Chrome question, and switching (built)

`keystand setup` asks "Which way should Keystand drive your Chrome?" with two answers (Enter or `1` the Keystand
extension, `2` the Playwright Extension); there is no "Both" answer and no `browser` setting in `keystand settings`. The
answer pairs nothing ([setup.md](setup.md)); the user's agent records it with
`keystand setup --yes --browser
extension|playwright`. The pairing then decides, as above:

```
keystand pair <code>               the Keystand extension (the 6-digit code in the Keystand extension's popup)
keystand pair playwright           pair the Playwright Extension and make it the browser (--keep: pair it, keep the extension)
keystand pair list                 every pairing of both kinds, each labelled, and which one keystand get uses
keystand pair revoke playwright    forget the Playwright token; the Keystand extension (if paired) is the browser again
```

With both kinds paired, `pair list` and `doctor` say which one `keystand get` uses and how to switch: to the Keystand
extension `keystand pair revoke playwright`, to the Playwright Extension `keystand pair playwright`; for one project
only, `"browser": "keystand"` or `"playwright"` in its `.keystand.json`.

## How a Playwright run reaches the rest of Keystand

The least risky design keeps everything that decides and records inside the helper, and swaps only who executes a job:

1. `keystand get <site>` asks the helper for a job as today (recipe, approvals, settings, engine gating, ledger row).
2. With `browser = playwright` the helper hands the job to **`keystand-pw`**, a separate program with its own, wider
   permissions (it starts Chrome or connects to it and loads playwright-core). The compiled `keystand` keeps its narrow
   permissions and never imports Playwright.
3. `keystand-pw` pairs with the helper once (`keystand pair playwright` also creates the runner's own token, stored in
   the Keychain) and then polls `/next` and posts `/result` exactly as the extension does, so a mint is recorded as a
   mint, the key goes to the stores through the helper, and mint and revoke approvals, `consent`, `sign_in`/`sign_up`
   settings and the telemetry rules all apply unchanged.
4. The runner enforces the recipe rules itself (domain guard, destructive clicks refused, one new key, the key never
   printed). The Playwright token is read by `keystand-pw` only, from the saved place (a file by default;
   `--to keychain` and Doppler still work, and tokens kept in the Keychain before still read).

Helper changes this needs: a runner pairing kind (a bearer token instead of the extension's origin check), the runner
shown in `profiles` and `pair list`, and `connected()`/`dispatch()` treating a paired runner like an extension. Those
touch the helper's authentication, so they need their own review.

## Security notes

- The Playwright token is as strong as a logged-in browser. It is taken from the person's Copy click (or a prompt that
  shows nothing) and kept by default in a 0600 file, `~/.keystand/playwright.json` (one user-level file, Chrome profile
  to token, its folder 0700); `--to keychain`, `--to doppler:...` or `--to file:PATH` choose another place, and tokens
  kept in the Keychain before still read. Never on a command line, in `.env`, in a log or in an agent's view.
  `pair revoke playwright` and regenerating it in the extension both cut it off.
- Only one client can hold the Playwright Extension at a time. `keystand-pw` waits or fails with a clear line when
  another tool (a Playwright MCP session) has it.
- Choosing the Playwright side never weakens the recipe rules: the runner refuses what the extension refuses, and the
  helper still decides approvals.

## Order of work

1. `keystand pair playwright` and the `browser` setting (CLI only: token to Keychain, a connection test by
   `keystand-pw doctor`).
2. `keystand-pw` as a program: `doctor`, `canary <site>`, then `run` (the job loop).
3. The helper's runner pairing and dispatch (reviewed separately).
4. `keystand setup` step 1 and `doctor`, with tests for each branch (no terminal, skip, token wrong, extension missing).

## Several Chrome profiles

If the profile doesn't have the Playwright Extension yet, `pair playwright` at a terminal (macOS, Windows) opens its
Chrome Web Store page in that profile, waits up to 3 minutes for you to click "Add to Chrome", and goes on by itself.
With `--json`, `--stdin` or no terminal nothing is opened; it says the extension is missing and gives the link.

Each Chrome profile has its own Playwright Extension and its own token. Pair each one, by the email signed in to it or
by its folder:

```sh
keystand pair playwright --profile jane@example.com
keystand pair playwright --profile jane@work.example      # added beside the first
keystand pair list
keystand get resend --profile jane@work.example           # this get runs in the work Chrome
keystand pair playwright --profile jane@work.example --use  # or make it the default
keystand pair revoke playwright --profile jane@work.example
```

The first pairing is the default, used when no profile is named. A key remembers the profile that made it, so its revoke
and `match` run in that Chrome; if that profile isn't paired any more they stop rather than use another one. A token
from the environment or Doppler has no profile on it, so it is only used for the profile it was paired with.

## Tabs

A Playwright run ends with its own tabs closed: the one it connected in, pop-ups, and any tab those opened, whether it
finished, failed or timed out. Only a run that leaves the person something to do in the page (a sign-in, a native
prompt, a failure or timeout at or after the create click, where the key may be showing) keeps one tab, the one it
stopped on. Each run's tab group has its own title (`keystand: <site> <id>`: the extension hands a left-behind group
over only when exactly one has the title asked for) and is noted in `~/.keystand/playwright-tabs/`, so the next run for
that site in the same Chrome profile closes a kept tab, or everything a killed runner left, before it starts (with a
paired token). Tabs the run didn't open are never shown to it. `tests/deno/pw_tabs_real_test.ts` runs this against the
real extension.
