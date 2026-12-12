# Keystand Privacy Policy

Version: 2026-12-08 (draft: to be reviewed by a lawyer before public launch)

This policy covers Keystand: the command-line tool and helper, the Chrome extension, the signed recipe feed and the
website at keystand.dev (together, "Keystand"). "We" means Keystand's authors and contributors. "You" means the person
using Keystand, and anything you let act for you, including AI agents.

## The short version

- Keystand runs on your own computer. There is no Keystand account.
- **Your API keys never reach us.** Keystand puts them only where you tell it to (your vault, your Keychain, a `.env`
  file) and never shows them to your AI agent.
- The `keystand` command-line tool sends anonymous usage events (which command ran, for which site in Keystand's
  public library, how it ended, what kinds of page it went through and roughly how long it took; no keys, accounts,
  URLs, page text, IP address or any id), at most once a day. It is on by default; turn it off with
  `keystand settings set anonymous_telemetry off`, `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1`. See section 4.
- The Chrome extension and the helper send us no analytics or telemetry. The website (keystand.dev) uses Cloudflare
  Web Analytics, which counts page views without cookies or any id stored in your browser. Keystand sets no cookies.
- We don't sell, share or rent any data.

## 1. What stays on your computer

**API keys.** When Keystand creates or reads a key, it hands the key to the stores you configured: for example 1Password,
Bitwarden, Doppler, a cloud secrets manager, your operating system's keychain or a `.env` file in your project. Keystand
keeps no other copy. If every store you chose fails, the key is held temporarily in your operating system's keychain
until it reaches the right place, so a key a site shows only once is never lost.

**The ledger.** Keystand remembers the keys it made in `~/.keystand` on your computer: the site, the account, the key's
label, a short masked hint, a one-way hash of the key, how to find the key's row on the site, and which of your stores
hold it. The ledger never holds a key or a file path. It exists so Keystand can reuse, rotate and revoke your keys.

**Settings.** Your settings (for example whether Keystand may sign in or sign up for you) are stored in
`~/.keystand/config.json` and in your project's `.keystand.json`.

**The extension.** The Chrome extension stores its pairing with the local helper and its own settings in your browser's
extension storage. It talks only to the Keystand helper on your own computer (`127.0.0.1`): it fetches no recipes, feed,
code or anything else from the internet. Recipes ship inside the extension, and newer ones come only from your helper.

## 2. What the extension reads in your browser

When you first install it, the extension asks you to agree to automation (signing in, signing up and reading emailed
codes to sign up); until you do, it does nothing. Once paired, the helper keeps a local note of when you agreed
(`~/.keystand/consents.json`: the consent version, the time and your Chrome profile's email). To get a key, the extension opens and reads pages in your signed-in browser, but only:

- pages on the domains of the site you asked for a key from, as listed in that site's recipe;
- that site's sign-in pages, and the sign-in and consent pages of Google, GitHub and Microsoft when you sign in with
  them;
- your own Gmail, only after you agreed to automation **and** while your settings allow emailed codes or sign-in
  links (`keystand settings set email_codes off` turns it off), and only to find the newest code or link from that
  site's sender.

It also reads your Chrome profile's email address, so the helper can send each job to the right Chrome profile and
the extension can pick your own account in a sign-in chooser. It stays on your computer.

It reads what it needs to finish the task (the buttons, fields and rows on those pages, a verification code, the new
key) and passes it to the helper on your computer. It never reads or types a password. Page text that goes to your agent
is limited to masked snapshots: key-like strings are hidden. Verification codes and sign-in links are used once and
not stored.

To revoke a key you asked to revoke, when the site ignores a normal click on its Delete button, the extension sends one
real click through Chrome's debugger (and, only if you set `trusted_clicks chooser`, one click on your own account or
Continue in a Google, GitHub or Microsoft sign-in page), so Chrome shows "Keystand started debugging this browser"
until that job ends.
While it gets or revokes a key in its own tab, it also stays attached to that one tab (the same bar shows) so a pop-up
box from the page (an alert, "Are you sure?", "Leave site?", a file picker or the browser's own sign-in box) can't
freeze it: an alert is closed; anything else is answered Cancel and the run stops for you to look, except a revoke's
confirmation whose wording the recipe names. It detaches when the run ends.
It is never used to create keys, type anything or touch passwords.

Some sites open "Continue with Google" (or GitHub, Microsoft) in a pop-up window, which Chrome blocks when a script
clicks the button. Only if you set `sso_popups on`, the extension allows pop-ups for that one site's own address for
the one sign-in click, then puts your own pop-up setting back. It never changes any other browser setting.

## 3. What leaves your computer, and where it goes

Keystand makes these network requests, and no others:

| Request | Goes to | What they can see |
|---|---|---|
| The sites you ask for keys | That site (for example OpenAI) | The same as when you use the site yourself, in your browser |
| Checking that a key works | That key's own service, at its own API | The key, sent only to the service that issued it |
| Your stores | Your vault or secrets provider, through its own tool | The key and its label, as with any write to your vault |
| The recipe feed (about hourly, by the helper only; the extension never fetches it) | GitHub Pages, where the signed recipes are hosted | Your IP address and a `keystand` user agent, as for any download |
| The website | Cloudflare, which hosts keystand.dev | Your IP address and browser details, in Cloudflare's own security and delivery logs, and page-view counts in Cloudflare Web Analytics (no cookies, no cross-site tracking, no individual profiles) |
| Anonymous usage events (the `keystand` CLI only, at most once a day, unless you turned them off) | Our telemetry receiver at telemetry.keystand.dev, run on Cloudflare | The events in section 4, your IP address (used by Cloudflare to deliver the request and rate-limit it, never read or stored by us) and a `keystand` user agent |

The recipe feed contains only instructions for finding a site's key page. Nothing about you is sent when it is
fetched.

## 4. Anonymous usage events (CLI only)

The `keystand` command-line tool records one event per command (for example `get`, `revoke`, `sync`) with only these
fields: the day it ran (UTC), the command name, how it ended (ok, needs a human, partial, error), Keystand's fixed
error code, the site's name when it is one of the sites in Keystand's public library (any other site, such as one you
taught Keystand yourself for an internal tool, is sent as `other`), the type of store a key went to (for example
`keychain` or `op`), a duration bucket, the Keystand release number (without any pre-release or build tag), the
operating system, the browser family, how long ago Keystand was first used on the computer (as a bucket: the first
day, up to a week, up to a month, longer), and whether this was the first key ever delivered on it.

When the command ran a job in your browser (getting, revoking or signing in), the event also has these run details,
each taken only from a fixed list:

- the kinds of page the job went through, in order, at most 20 (words such as `login`, `signup`, `provider-chooser`,
  `email-code-form`, `captcha`, `terms`, `cookie-banner`, `keys-page`, `create-dialog`, `key-revealed`,
  `revoke-dialog`, `popup-blocked`, `signed-in`; the full list is in docs/telemetry.md);
- how it signed in (`sso-google`, `sso-github`, `sso-microsoft`, `sso-other`, `email-code`, `magic-link`, `autofill`
  or `none`);
- why the sign-in stopped, if it did, as Keystand's fixed reason (for example `captcha`, `passkey` or `no-code`);
- time buckets (under 1 second, 1-3 s, 3-10 s, 10-30 s, 30-120 s, over 120 s) for the whole command, the time until
  you were signed in, the time spent waiting for an email, and the time spent waiting for you;
- the number of steps the job took (0 to 40) and of repeated clicks (0 to 10).

The extension works out these words and numbers while it does the job and gives them only to the helper on your
computer; the `keystand` command-line tool sends them with the event. The events never include keys or any part of
one, accounts, email addresses, URLs or web addresses other than the site's name, file paths, page text or titles, key
labels, Chrome profiles, command arguments, environment variable names, times finer than the day, your IP address, or
any install, user, machine or per-command identifier.

Events wait in `~/.keystand/telemetry.json` on your computer, and go out at most once a day in one request to
telemetry.keystand.dev. `keystand telemetry show` prints exactly what would be sent. It is on by default (opt-out):
turn it off with `keystand settings set anonymous_telemetry off`, or set `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1`;
turning it off deletes anything still queued. Only you, at a terminal, can turn it back on.

The receiver runs on Cloudflare, which processes the request (including your IP address) to deliver it and to limit
abuse, as it does for any site it hosts. Our receiver doesn't read or store your IP address, your country or network,
or your user agent, writes no logs, keeps only the day each event arrived (no time of day, no id that links one day's
events to another's), and deletes the events after **180 days**. We use them only to see which sites and steps fail
and to improve Keystand. Its source code is public: see docs/telemetry.md.

## 5. When you choose to send us something

Some actions send information to us, but only when you take them:

- **Report broken** and **Share a recipe** open a GitHub issue in your browser, filled in with the site's name, the
  step that failed, and the recipe with personal details removed. You see it before you submit, and it is public on
  GitHub once submitted.
- **Email or GitHub issues** you send us contain what you write in them.

We use these only to fix and improve Keystand.

## 6. Chrome Web Store: Limited Use

Keystand's use of information received from Google APIs and from your browser follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including its Limited Use requirements. The extension uses the data it reads only to do what you asked (get, deliver,
rotate or revoke an API key, and sign you in to do so). It does not transfer that data to us or anyone else, does not
use it for advertising, and does not sell it. No human reads it. The only thing derived from it that reaches us is the
run details in section 4 (fixed words for the kinds of page a job went through, and time buckets), through the
command-line tool's anonymous usage events, used only to make Keystand work better, and off with one command.

## 7. Your choices

- You choose which stores get your keys, and whether Keystand may sign in, sign up, read emailed codes or create and
  revoke keys without asking (`keystand settings`).
- You can turn off the CLI's anonymous usage events at any time (`keystand settings set anonymous_telemetry off`).
- You can delete Keystand's local data at any time: remove `~/.keystand`, the `keystand` items in your keychain, and
  the extension.
- Keys stay in your stores and on the sites until you revoke them. `keystand revoke` removes a key from the site and
  from every store Keystand put it in.

## 8. Children

Keystand is a developer tool and isn't directed at children under 16.

## 9. Changes

If this policy changes, we'll update the version date above and note the change in the release notes. The extension
asks you to accept again before a change that affects what it reads or sends takes effect.

## 10. Contact

Questions about privacy: open an issue at github.com/indraneelk/keystand, or use the contact link on keystand.dev.
