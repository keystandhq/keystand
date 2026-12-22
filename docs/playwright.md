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

Full page: [engine-loop.md](engine-loop.md).

- `src/playwright/snapshot.ts` gives one compact, named view of a page: Playwright's aria snapshot (`ariaSnapshotJSON`,
  mode `ai`) when the core and the bridge answer, else the DOM walk with `nameOf`. Words only: a typed value is never
  kept, key-like text and emails are masked.
- `src/playwright/screen.ts` names the screen as one of 21 fixed kinds, with a confidence. No language model.
- `src/playwright/reach.ts` is the bounded loop: one reversible move per round from a fixed policy table, 12 moves at
  most, never a create, delete, pay or accept press, nothing typed, and it stops for a person on a CAPTCHA, a phone, a
  card, a passkey, a password or the person's own details.
- The global `engine_loop` setting (`off`, `shadow`, `on`; default `shadow`; a hand edit of `~/.keystand/config.json`,
  no command sets it, a bad value reads as `off`). `shadow`: where `~/.keystand/devlog.jsonl` exists, `runPlan`
  classifies the page at each recipe step boundary and one record per boundary says what the loop would have done and
  what the recipe did (`action: engine-shadow`, fixed words and counts, never page text); and, dev log or not, the loop
  acts as a bounded recovery when a step before the create click cannot find or press its control, or the create button
  is covered before it is pressed (a narrow table: decline, close or skip by a plain word, a required terms box). `on`:
  the recovery has the whole table, and the loop also runs before the first step of a recipe with no first-run steps of
  its own. Never once the create click was tried. no command sets it, a bad value reads as `off`). `shadow`: `runPlan`
  classifies the page at each recipe step boundary without clicking anything, waiting more than 300 ms, or changing the
  run, and where `~/.keystand/devlog.jsonl` exists one record per boundary says what the loop would have done and what
  the recipe did (`action: engine-shadow`, fixed words and counts, never page text). `on`: the loop also acts, before
  the first step of a recipe with no first-run steps of its own and once to recover a click that was not found or was
  covered, and as the finisher of a sign-up the sign-in routine has no route for (a terms box over a Continue, "Complete
  sign up"; `signup_reach.ts`); never at or after the create click. `tools/pw_get.ts --engine-loop on` sets it for one
  dev run.
- `src/playwright/loop.ts` holds the first classifier (15 kinds). It still runs in the shadow line, beside the new one,
  so the two can be compared on the same pages.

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
- **Several new values** (`src/playwright/pick_key.ts`, added 2026-12-19 after Astra, whose create dialog shows a client
  id, a client secret and the token made of them). A key the site joins with colons under a short word of its own
  (`Word:id:secret`) is read as one value when it is the whole of a field or text node; its pieces stop counting. When
  more than one new key-like string is still left and the create response does not decide, the page's own marks do:
  values inside an open dialog beat values outside it, then exactly one value whose label says token or key (and not id
  or name), else exactly one whose label says secret. Anything else stops as before ("N new key-like strings; not
  guessing"). Not used for a named `readKey` element or a two-part key. The helper accepts a worded colon key only when
  the site's own format (`patterns/<site>.json`) describes it and matches all of it.
- **Capsule** (`src/core/capsule.ts`). When a run stops at a recipe step (any result but minted, ran or canary-ok) and
  only where the dev log is on (`~/.keystand/devlog.jsonl` exists), one JSON file is written to
  `~/.keystand/devlog-capsules/` (0600): site domain, step number, goal, a guess at the screen kind, where the run ended
  up, counts, input kinds, and control names (`nameOf`, without hrefs). The scrubber drops key-like text, emails, digit
  runs over 3, URLs, paths and queries. Never in a result, telemetry, the ledger or an error. Tests:
  `tests/deno/capsule_test.ts` (a stopped run becomes an offline test case).
