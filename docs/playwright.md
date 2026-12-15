# Recipes as Playwright calls

Written 2026-12-15. An alternative to the Keystand extension: run a recipe through Playwright, in a browser Keystand
launches or in the user's own signed-in Chrome through the Playwright Extension.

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
  (`keystand recipe playwright <site>`). Pure, no browser. Steps the runner cannot do yet are listed in
  `plan.unsupported` (emailed codes, permission checkboxes, frame or shadow chains).
- `src/playwright/run.ts`: `runPlan(page, plan, opts)` runs a plan on any Playwright page and keeps the extension's
  rules: every action on the recipe's own https domains, a plain click on destructive wording refused, minting its own
  approved step, one new key or nothing, and the key handed over once through `result.takeKey()` (results carry only
  length and mask).
- `tools/pw_connect.ts`: `launchFresh(dir)` (a signed-out Chrome profile) and `connectExtension()` (the Playwright
  Extension, `extension://chrome/<profile>`, needs playwright-core 1.66 or later). The token that skips the extension's
  connect click is read from `KEYSTAND_PW_EXTENSION_TOKEN`; it lets a local program drive the signed-in Chrome, so it is
  a secret.
- `tools/pw_canary.ts`: replay-only canary over sites (`--fresh` or `--extension`, `--all`).

## Not done yet

Google sign-in, revoke (row matching, typed confirms), `check`, `readKey` from a network response, a pairing prompt that
keeps the extension token in Keychain, and wiring `runPlan` into `keystand get` through the helper's job protocol.
