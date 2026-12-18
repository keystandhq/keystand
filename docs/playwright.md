# Recipes as Playwright calls

Written 2026-12-15. An alternative to the Keystand extension: run a recipe through Playwright, in a browser Keystand
launches or in the user's own signed-in Chrome through the Playwright Extension.

This page is for working on it. To use it: [the guide](https://keystand.dev/docs/guides/playwright/)
(`site/guides/playwright.md`).

## The format

Recipes are in the Chrome DevTools Recorder format (the `@puppeteer/replay` step shapes: `click`, `change`, `navigate`,
`waitForElement`..., with selector alternatives `aria/<name>[role="x"]`, `text/<text>` and CSS) plus Keystand's own
custom steps (`keystand.fill`, `.mint`, `.readKey`, `.select`, `.gmailCode`, `.checkPerms`). Playwright has no step file
of its own, but each step is one Playwright call, so the mapping is direct:

| recipe                             | Playwright                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| `aria/Name[role="button"]`         | `page.getByRole("button", { name: "Name" })`                                                    |
| `aria/Name` (no role)              | a control whose `aria-label` or accessible name is Name                                         |
| `text/Some text`                   | `page.getByText("Some text")`                                                                   |
| CSS / `pierce/` / `xpath/`         | `page.locator(...)`                                                                             |
| `click`, `keystand.fill`, `change` | `.click()`, `.fill()` on the first alternative that shows a visible element                     |
| `keystand.mint`                    | the create click: located in canary mode, clicked only when approved                            |
| `keystand.readKey`                 | the one new key-like string (with the recipe's prefix) that was not on the page before the mint |

## The code

- `src/playwright/plan.ts`: `planRecipe(recipe)` is the typed plan; `toScript(plan)` prints it as a Playwright script
  (`keystand recipe playwright <site>`). Pure, no browser. Steps with no Playwright mapping are listed in
  `plan.unsupported` (frame or shadow chains only, today).
- `src/playwright/run.ts`: `runPlan(page, plan, opts)` runs a plan on any Playwright page and keeps the extension's
  rules: every action on the recipe's own https domains, a plain click on destructive wording refused, minting its own
  approved step, one new key or nothing, and the key handed over once through `result.takeKey()` (results carry only
  length and mask). Steps: click, fill, change, select, hover, key presses, scroll, waitFor, `keystand.mint`,
  `keystand.readKey` (page text, one element, a reveal button first, `existing`, or a network response by URL prefix),
  `keystand.checkPerms` (ticks what the caller asked for, unticks the rest, refuses anything outside `permsAllowed`),
  `keystand.gmailCode` (an `emailCode` reader you pass in, then `{code}` in a later fill).
- `src/playwright/revoke.ts`: `runRevoke(page, target, opts)`: pins the one row that is our key (masked display or the
  key's own name), needs approval, presses the row control, the menu item, types the name if asked, presses confirm
  once, and proves the row is gone.
- `tools/` (not in the compiled CLI: they load playwright-core and the extension's own sign-in routine):
  - `pw_connect.ts`: `launchFresh(dir)` (a signed-out Chrome profile) and `connectExtension()` (the Playwright
    Extension, `extension://chrome/<profile>`, playwright-core 1.66 or later). The token that skips the extension's
    connect click comes from the environment (`PLAYWRIGHT_MCP_EXTENSION_TOKEN`), the OS vault (the default),
    `~/.keystand/playwright.json` (no vault, or an older pairing) or the place saved at pairing (Doppler or a file from
    `--to`). It is paired with `keystand pair playwright`; it lets a local program drive the signed-in Chrome, so it is
    a secret.
  - `pw_signin.ts`: Google, GitHub or Microsoft sign-in with the extension's own `signInPage` (extension/signin.js)
    doing the looking and deciding: the profile's own account, basic-identity consent only, stops on a passkey, CAPTCHA,
    password or off-domain page.
  - `pw_gmail.ts`: an emailed code from the profile's Gmail search (read-only).
  - `pw_check.ts`: the recipe's check by fetch (valid / invalid / unknown), on the recipe's own domains.
  - `pw_get.ts`: one site end to end (sign in, replay, mint with `--yes`, check, hand the key to `keystand add --stdin`
    through a pipe). Without `--yes` it is a canary.
  - `pw_revoke.ts`: a revoke for recipes whose row text is just the key's name (`--yes` to act).
  - `pw_canary.ts`: replay-only canary over sites (`--fresh` or `--extension`, `--all`).

## The engine loop, in shadow

`src/playwright/loop.ts` is the recipe-engine rethink's look, classify, act, verify loop as a library: a `PageSnapshot`
(control names from `nameOf`, roles, input types, counts; never an input's value) goes in, one of 15 fixed screen kinds
and the one reversible move for it come out, as pure functions (`classify`, `decide`, `runLoop` over a fake page in
`tests/deno/engine_loop_test.ts`). Passwords, CAPTCHAs, phone and passkey steps, waitlists and work-email walls, and a
person's own details (role, company, birth date) are terminal and the human's; consent banners are declined, never
accepted; the sign_in, sign_up, accept_terms, email_codes and magic_links settings gate each move; no move ever presses
a create or delete control. Today it only runs as a SHADOW: the global `engine_loop` setting (`off`, `shadow`, `on`;
default `shadow`; `on` is not wired and behaves as shadow; a hand edit of `~/.keystand/config.json`, no command sets it,
a bad value reads as `off`) makes `runPlan` classify the page at each recipe step boundary without clicking anything,
wait more than 300 ms, or change the run. Where `~/.keystand/devlog.jsonl` exists, one line per boundary is appended to
it (`action: engine-shadow`, detail `step=3 recipe=click screen=cookie-banner
move=press n=7`: fixed words and counts,
never page text); anywhere else nothing is looked at or written.

## Tested

`tests/deno/pw_plan_test.ts` (all recipes map), `pw_run_test.ts`, `pw_signin_test.ts`, `pw_tools_test.ts`: stand-in
pages through real Chrome (set `KEYSTAND_PW_LIVE=1` (or `KEYSTAND_PW_CORE` naming a playwright-core 1.66 module);
otherwise the live ones are skipped).

## Not done yet

- Real-site runs through the user's own Chrome (needs the extension's connect page approved once, or the token).
- GitHub and Microsoft consent pages on real sites; sign-in popups beyond the simple case.
- The emailed-code and sign-in-link routes are built (tools/pw_gmail.ts, tools/pw_signin.ts) and tested on stand-in
  pages only: not yet on a real site. They read the person's own Gmail tab like the extension, only for the recipe's
  `signIn.emailCode.from` sender, only with `email_codes` / `magic_links` on, never Spam, one link into the run's own
  tab (an opaque click-tracker is refused). A code asked for after the create press is filled without a second create
  press; no code or a refused one is the person's (`needs_human`, "the create button was already pressed"). A recipe
  whose `signIn.sso` is `[]` signs in by email.
- A revoke by native confirm dialog; a revoke needing the key's tail (use `keystand revoke`).
- ~~Wiring `runPlan` into `keystand get`~~ done 2026-12-16
  ([browser-backend.md](browser-backend.md#which-browser-a-get-uses-built)): the helper runs `tools/pw_job.ts`; the
  ledger records a mint. Still open: pinning the new key's row on the site, a Playwright revoke through the helper, user
  recipes.

## Failure records (capsules), the fallback name and the fallback key read

Three additive helpers in the runner. None changes a recipe that works today; each acts only where the old rule found
nothing.

- **`nameOf()`** (`src/playwright/name_of.ts`) names a control from visible text, aria-label, `<img alt>`, svg
  `<title>`, an inner aria-label or title, the href's host and path words, `data-testid`, and last the class words. It
  is a last-resort tier: the sign-in provider button (an icon-only Google button) when no button matched, and a revoke's
  row button or menu when the recipe's own row control matched nothing. A match found by the old rules is never
  replaced.
- **Create-response read** (`src/playwright/capture.ts`). From just before the create click until the key is read, the
  runner holds (memory only) JSON responses from the recipe's domains that carry our generated label. Only when the
  normal read ends in "no new key appeared" or "not guessing", the one key-shaped field in the record that holds our
  label is the key (never a session, refresh or csrf token, never an id); zero or several is the same refusal as before.
  The record's id goes to the ledger's `siteKeyIdHint` (a hint; revoke confidence is not changed). Bodies are never
  written or logged.
- **Capsule** (`src/core/capsule.ts`). When a run stops at a recipe step (any result but minted, ran or canary-ok) and
  only where the dev log is on (`~/.keystand/devlog.jsonl` exists), one JSON file is written to
  `~/.keystand/devlog-capsules/` (0600): site domain, step number, goal, a guess at the screen kind, where the run ended
  up, counts, input kinds, and control names (`nameOf`, without hrefs). The scrubber drops key-like text, emails, digit
  runs over 3, URLs, paths and queries. Never in a result, telemetry, the ledger or an error. Tests:
  `tests/deno/capsule_test.ts` (a stopped run becomes an offline test case).
