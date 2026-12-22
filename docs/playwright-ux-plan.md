# Playwright instead of the Keystand extension: every place the extension shows up

Written 2026-12-16. Companion to [browser-backend.md](browser-backend.md) (the choice and the job path) and
[playwright.md](playwright.md) (the runner). Those cover how a run reaches Chrome. This file covers everything a person
sees or does around it: install, setup, approvals, consent, updates, the popup, docs, the site and the store listing.

## What already exists

Built and tested on stand-in pages: the recipe-to-Playwright plan and runner (`src/playwright/`), sign-in using the
extension's own routine, revoke, emailed codes, `keystand pair playwright` (token kept in the OS vault by default, or
the environment, Doppler, or ~/.keystand/playwright.json where there is no vault), and the `tools/pw_*.ts` scripts. Not
built: the `browser` setting wired into `get`/`revoke`, `keystand-pw` as a job-loop program, the helper's runner
pairing, `setup` step 1, and a run on a real site through the user's own Chrome.

## What the extension gives a person today, and what replaces it

| Where                                                                                        | The extension today                                                                          | With Playwright                                                                                                                                                                                   | Gap or decision                                                                                                                                           |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Install**                                                                                  | Chrome Web Store, or "Load unpacked" from `~/.local/share/keystand/extension` (`install.sh`) | The Playwright Extension from the store (id `mmlmfjhmonkocbjadbfplnigmagldckm`)                                                                                                                   | `install.sh` and the site's `/setup/` need a second path. No unpacked folder is needed on this path                                                       |
| **Pairing**                                                                                  | A 6-digit code shown by the popup, confirmed with `keystand pair <code>`                     | The extension's token, pasted once with `keystand pair playwright`                                                                                                                                | Per Chrome profile. One token each, so five profiles means five pastes                                                                                    |
| **One consent**                                                                              | The welcome page's "I agree" (version `automation-2`), recorded by the app when paired       | `keystand consent` (also `keystand setup` step 2): the same text plus the token line, version `terminal-2` (`terminal-1` rows stay valid, without the age statement), recorded in `consents.json` | **Built 2026-12-16.** `pair playwright` and a Playwright `get` refuse without it                                                                          |
| **Approvals** (`mint_approval`, `revoke_approval`, `delete_click_approval`, `recipe_review`) | The popup's Approve / Deny card                                                              | No popup                                                                                                                                                                                          | `popup` has no meaning here. Map it to `terminal` (a prompt in the CLI that started the command) and refuse to run unattended when the setting is `popup` |
| **Sign-in waits**                                                                            | Badge, window pulled to the front, run waits for you                                         | Run in a background tab, or bring the tab forward                                                                                                                                                 | The Playwright Extension has a background mode, but Chrome slows background tabs. Sign-in needs the tab forward                                           |
| **Finish by hand**                                                                           | A paste box in the popup after a failed mint                                                 | None                                                                                                                                                                                              | `keystand add <site> --browser` already exists. Make the terminal prompt the default on this path                                                         |
| **Update card** (`UPD` / `OLD` badge)                                                        | The popup                                                                                    | None                                                                                                                                                                                              | `keystand doctor` and `keystand update` already say it. Add the Playwright Extension's version to `doctor`                                                |
| **Tabs**                                                                                     | Work tabs in their own group, hidden-page guard, tab made active before a click              | The Playwright Extension owns its tabs in its own group                                                                                                                                           | Reuse theirs. The visibility rule (nothing clicked while hidden) must be enforced by the runner                                                           |
| **Native prompts** (`alert`, `confirm`, file picker, HTTP auth)                              | Chrome debugger guard, answered Cancel                                                       | `page.on("dialog")` and the runner                                                                                                                                                                | Equal or easier. Port the rules and the `native-prompt` result kind                                                                                       |
| **Reading the key**                                                                          | `net-hook.js`, armed per run                                                                 | `page.on("response")` with the same URL-prefix rule                                                                                                                                               | Already in `run.ts`                                                                                                                                       |
| **Trusted clicks**                                                                           | CDP clicks for revoke and one sign-in click                                                  | Every Playwright click is trusted                                                                                                                                                                 | No work. Keep the same limits                                                                                                                             |
| **Sign-in popups** (`sso_popups`)                                                            | A temporary `contentSettings` rule                                                           | Playwright handles pop-up pages natively                                                                                                                                                          | The setting becomes a no-op here. Say so in `settings`                                                                                                    |
| **Learn / record**                                                                           | `recorder.js` injected into the learn tab, `learn mint`                                      | `page.addInitScript` with the same recorder                                                                                                                                                       | Needs a spike                                                                                                                                             |
| **Multiple profiles**                                                                        | The helper routes by profile                                                                 | One Playwright token and connection per profile                                                                                                                                                   | `profiles` and `pair list` must show both kinds                                                                                                           |
| **Telemetry "browser kind"**                                                                 | extension                                                                                    | playwright                                                                                                                                                                                        | One new value                                                                                                                                             |
| **Chrome Web Store listing** (`store-listing.md`)                                            | Permissions and privacy for our extension                                                    | None (not ours)                                                                                                                                                                                   | Our listing is unchanged. The Playwright path never needs it                                                                                              |
| **Bundled `terms.html` / `privacy.html`**                                                    | Inside the extension zip                                                                     | None                                                                                                                                                                                              | The consent text must come from `legal/` in the CLI                                                                                                       |

## What the person sees, step by step

**Install.** `brew install` / npm / `curl | sh`. The installer stops asking them to "Load unpacked" when they choose
Playwright. The Playwright path needs a second program, `keystand-pw`, because the compiled `keystand` keeps its narrow
permissions and never loads Playwright (see browser-backend.md).

**`keystand setup`, step 1.** Ask which way to drive Chrome (extension, Playwright, both), as in browser-backend.md. For
Playwright: install link, then the token prompt (nothing shows), then a connection test, then the one consent in the
terminal.

**Each command.** `keystand get <site>` is the same. With `browser = playwright` and `mint_approval = popup`, it asks in
the terminal and says so ("approve in this terminal").

**Doctor.** One extra row: `browser: playwright (profile Default), token ok, connected`. Add a clear line for "another
tool holds the Playwright Extension" (only one client at a time).

## Honest differences to tell the user

1. **The token is broader.** The extension can act only on a recipe's own sites. The Playwright token reaches a tab it
   owns, anywhere. The runner enforces the recipe's domains in our code, so a bug there is worse than a bug in the
   extension. Keep it behind the one terminal consent, and say so.
2. **Chrome must be running first.** The extension's background connect page opens only if the browser is already open.
   An unattended run cannot start Chrome for itself.
3. **A rotated or reset token breaks it.** Only a person can read the new one from the extension's page.
4. **One client at a time.** A Playwright MCP session held open elsewhere blocks Keystand.
5. **Windows is untested either way.**

## Order of work (small steps, each testable)

1. `browser` setting and `keystand pair playwright` end to end, with `doctor`'s row (CLI only).
2. A real-Chrome spike, one site, on a profile with a token: connect, restart Chrome, reconnect, a canary run. This
   answers the open questions in [playwright.md](playwright.md) (relay model, any remaining prompt, token across
   restarts).
3. Terminal consent and terminal approvals (the two things the popup does for a person).
4. `keystand-pw` job loop and the helper's runner pairing (reviewed on its own).
5. `setup` step 1, the installer, the site `/setup/` page and the FAQ.
6. Learn mode on Playwright, last.

## Where each doc or page changes

`README.md` and `docs/setup.md` (install), `docs/cli.md` (`pair`, `profiles`, `doctor`, `settings`), `docs/settings.md`
(the popup values), `docs/guide.md` and the site guides (`first-key`, `chrome-profiles`, `troubleshooting`), the site
`/setup/` page and home page, `site/install.sh`, `skills/keystand/SKILL.md`, the MCP tool text, `legal/privacy.md` (what
the Playwright token can reach), and `docs/native-prompts.md`, `docs/tabs.md` (how each rule is kept).
