# Keystand Privacy Policy

Version: 2026-12-17

This policy covers Keystand: the command-line tool and helper (including its Playwright runner), the Keystand Chrome
extension, the signed recipe feed, the anonymous usage receiver and the website at keystand.dev (together, "Keystand").
Keystand is made by an individual maintainer (indraneelk on GitHub) and its contributors; "we" means them. "You" means
the person using Keystand, and anything you let act for you, including AI agents.

## The short version

- Keystand runs on your own computer. There is no Keystand account, and most of what it handles never reaches us.
- **Your API keys don't reach us.** Keystand puts them only where you tell it to (your vault, your operating system's
  credential store, a `.env` file), and it is built so that your AI agent gets the variable name and where the key went,
  not the key.
- The `keystand` command-line tool sends anonymous usage events (which command ran, for which site in Keystand's public
  library, how it ended, what kinds of page it went through and roughly how long it took; no keys, accounts, URLs, IP
  address or any id), when a command finishes. It is on by default; turn it off with
  `keystand settings set anonymous_telemetry off`, `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1`. See section 4.
- **We count which recipes are requested, even with telemetry off.** When you run `keystand get`, `keystand tour` or
  `keystand search` for a site in Keystand's public library, the command asks our server whether that site's recipe has
  changed, and we add one to that day's count for the command and the site. No IP address or id is kept with it.
- **We keep what you search for**, on keystand.dev and with `keystand search`: the search words and the result they led
  to, without your IP address or any id. Words that look like a key, an email address or a web address are dropped
  before they are sent. See section 4.
- The Keystand extension, the helper and the Playwright runner send us no analytics or telemetry.
- **Website analytics: the website only, no cookies.** keystand.dev counts page views with Cloudflare Web Analytics,
  which sets no cookies, stores nothing in your browser and doesn't follow you across sites. It runs only on the
  website: the command-line tool, the helper and the Chrome extension carry none of it. The website itself sets no
  cookies, and its fonts are served from keystand.dev itself.
- We don't sell or rent data, and we don't use it for advertising.

## 1. What stays on your computer

**API keys.** When Keystand creates or reads a key, it hands the key to the stores you configured: for example
1Password, Bitwarden, Doppler, a cloud secrets manager, a deploy platform's secrets or a `.env` file in your project. By
default it also keeps a copy in your operating system's credential store (the Keychain on macOS, the Secret Service on
Linux, the Credential Manager on Windows), unless you turn that off (`"keychain": false` in your config). If delivery to
every store you chose fails, the key is kept there temporarily until `keystand sync` moves it, so a key a site shows
only once isn't lost. Some stores also get a label, a Keystand marker and a short history next to the key. On Windows,
anyone signed in as you can see Credential Manager entries.

**The ledger.** Keystand remembers the keys it made in `~/.keystand` on your computer: the site, the account, the key's
label, a short masked hint, a one-way hash of the key, how to find the key's row on the site (such as the site's own key
id, its masked display and the address of the keys page), which of your stores hold it, and a history of what happened
(for example a site's terms Keystand accepted for you, with that page's address). The ledger is designed not to hold a
key or a file path, and Keystand refuses to save a store pointer that looks like a path. It exists so Keystand can
reuse, rotate and revoke your keys.

**Other local files.** Your settings (`~/.keystand/config.json` and your project's `.keystand.json`); a note of when you
agreed to automation (`~/.keystand/consents.json`: the consent and terms versions, the times, and your Chrome profile's
email); the record of your browser pairing (`~/.keystand/browser.json`: which Chrome profile, never the token); queued
usage events (`~/.keystand/telemetry.json`); the verified recipe feed and the recipes you taught; and, if you let the
helper start at sign-in, its log (`~/.keystand/helper.log`). Temporary files that carry a key on its way to a store are
readable only by you and deleted right after use.

**The extension.** The extension keeps your consent, its pairing with the local helper, recipes you taught in that
browser and unfinished "finish by hand" items (the site and a token, never a key) in your browser's extension storage.

All of this stays until you delete it. We don't have it, so we can't read, correct or delete it for you.

## 2. What Keystand reads in your browser

Keystand reaches your browser in one of two ways.

**Through Microsoft's Playwright Extension.** You first agree to automation and to the terms in a terminal
(`keystand consent`, or step 2 of `keystand setup`), then connect with that extension's token
(`keystand pair playwright`). While pairing on a Mac, Keystand opens the extension's token page and checks your
clipboard for up to two minutes, until it holds the token that page's Copy button copies. Nothing else on the clipboard
is kept. Once Keystand has the token it clears the clipboard, unless you have copied something else since.

Keystand keeps the token in your operating system's credential store (the Keychain on macOS, the Secret Service on
Linux), or reads it from an environment variable or your Doppler project if you put it there. It uses the token to
connect to that extension in your own Chrome. The token gives access to tabs in that Chrome profile generally; Keystand
is built to open and read only:

- pages on the domains of the site you asked about, and that site's sign-in pages, including Google, GitHub or Microsoft
  when you sign in with them, as far as your settings allow;
- the Gmail of the first Google account signed in to that Chrome profile, only while your settings allow emailed codes
  and only for a recipe that names the sender of the code: it searches for recent messages from that sender and takes
  the code from the subject or preview.

To pick your own account on a sign-in page, it reads the Chrome profile's Google account email from Chrome's own
settings file; this stays on your computer. Every action on this path (opening pages, clicks, typing an email address or
code) goes through Chrome's debugger, and Microsoft's extension shows its own notice while it is connected. Keystand
doesn't read or type passwords or fill in payment details. Microsoft's extension is Microsoft's software, under its own
terms and privacy statement.

**Through the Keystand extension.** When you first install it, the extension asks you to agree to automation (signing
in, signing up and reading emailed codes to sign up); until you do, it takes no job. To get, check or revoke a key, the
extension opens and reads pages in your signed-in browser, but only:

- pages on the domains of the site you asked about, as listed in that site's recipe;
- that site's sign-in pages, and the sign-in and consent pages of Google, GitHub and Microsoft when you sign in with
  them;
- your own Gmail, only after you agreed to automation **and** while your settings allow emailed codes or sign-in links
  (`keystand settings set email_codes off` turns it off). It looks for the newest code or link from that site's sender.
  When the recipe names no sender, it reads only the list of messages that arrived after it pressed the site's "send
  code" button (sender, subject, preview) and takes a code only from exactly one message that names the site; otherwise
  it stops.

It also reads your Chrome profile's email address, so the helper can send each job to the right Chrome profile and the
extension can pick your own account in a sign-in chooser, and it reads which account is signed in to the site, so the
ledger can note which account a key belongs to. These stay on your computer.

If you turn on "Use session cookies for login checks" in the popup, the extension checks whether a recipe's named
sign-in cookie exists on that site, to tell whether you are signed in. It doesn't read the cookie's value.

It reads what it needs to finish the task (the buttons, fields and rows on those pages, a verification code, the new
key) and passes it to the helper on your computer. It doesn't read or type passwords. Verification codes and sign-in
links are used once and not stored.

**What your AI agent sees.** When your agent drives the browser through Keystand, it gets masked page snapshots
(key-like strings hidden) and command results. Your agent may send these to the company that runs it; that is between
you and that company.

**The debugger bar (Keystand extension).** To revoke a key you asked to revoke, when the site ignores a normal click on
its Delete button, the extension sends one real click through Chrome's debugger (and, only if you set
`trusted_clicks chooser`, one click on your own account or Continue in a Google, GitHub or Microsoft sign-in page).
While it gets or revokes a key in its own tab, it also stays attached to that one tab so a pop-up box from the page (an
alert, "Are you sure?", "Leave site?", a file picker or the browser's own sign-in box) can't freeze it: an alert is
closed; anything else is answered Cancel and the run stops for you to look, except a revoke's confirmation whose wording
the recipe names. Chrome shows "Keystand started debugging this browser" while it is attached, and it detaches when the
run ends. It is not used to create keys, type text or handle passwords.

**Pop-ups (Keystand extension).** Some sites open "Continue with Google" (or GitHub, Microsoft) in a pop-up window,
which Chrome blocks when a script clicks the button. Only if you set `sso_popups on`, the extension allows pop-ups for
that one site's own address for the one sign-in click, then puts your own pop-up setting back. It changes no other
browser setting.

## 3. What leaves your computer, and where it goes

These are the network requests Keystand makes. `deno task audit` lists every address named in its code, if you want to
check.

| Request                                                                                                                                            | Goes to                                                                                                                                                    | What they can see                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The sites you ask for keys                                                                                                                         | That site (for example OpenAI), in your browser                                                                                                            | The same as when you use the site yourself                                                                                                                                                                                                                                                         |
| Checking that a key works                                                                                                                          | That key's own service, at an address on its own domains (sent by the helper, the Playwright runner or the Keystand extension)                             | The key, sent only to the service that issued it                                                                                                                                                                                                                                                   |
| Your stores                                                                                                                                        | Your vault, secrets provider or deploy platform, through its own command-line tool or its HTTPS API (for example Cloudflare, Netlify, Render or Infisical) | The key, its label and Keystand's marker, as with any write to that store                                                                                                                                                                                                                          |
| Cloudflare tokens (only if you use `keystand cloudflare`)                                                                                          | Cloudflare's API                                                                                                                                           | Your Cloudflare token and the token requests, as with any use of that API                                                                                                                                                                                                                          |
| The recipe feed (about hourly, by the helper only; the extension never fetches it)                                                                 | GitHub Pages, where the signed recipes are hosted                                                                                                          | Your IP address and a `keystand` user agent, as for any download. The feed also tells `keystand update` and the extension's update card which version is newest; nothing else is fetched for that                                                                                                  |
| Installing and updating                                                                                                                            | Whichever you use: keystand.dev, GitHub Releases, npm, Homebrew, the Chrome Web Store                                                                      | Your IP address and the usual download details, under that service's own policy                                                                                                                                                                                                                    |
| The website only                                                                                                                                   | Cloudflare, which hosts keystand.dev                                                                                                                       | Your IP address and browser details, in Cloudflare's security and delivery logs; a daily count of how many times each installer script was downloaded (only the number); page-view counts in Cloudflare Web Analytics (no cookies, nothing stored in your browser)                                 |
| Searches and the status page on keystand.dev                                                                                                       | Our receiver at telemetry.keystand.dev, run on Cloudflare                                                                                                  | For a search: what you searched for and the Keystand page it led to, or that it found nothing (section 4). Nothing at all with Do Not Track or Global Privacy Control on. The status page downloads public totals. Cloudflare sees your IP address; our receiver doesn't read or store it          |
| Asking whether a recipe has changed (the `keystand` CLI, on `get`, `tour` and `search`, for sites in the public library, with telemetry on or off) | Our receiver at telemetry.keystand.dev, run on Cloudflare                                                                                                  | The command's name, the site's name and, for a search, the search words (section 4), plus your IP address (our receiver doesn't read or store it). The answer is the newest feed version number; recipes still come only from the signed feed. Nothing is sent for your own recipes or other sites |
| Anonymous usage events (the `keystand` CLI only, as each command finishes, unless you turned them off)                                             | Our receiver at telemetry.keystand.dev, run on Cloudflare                                                                                                  | The events in section 4, your IP address (used by Cloudflare to deliver and rate-limit the request; our receiver doesn't read or store it) and a `keystand` user agent                                                                                                                             |
| Your AI agent                                                                                                                                      | The company that runs your agent, if it runs in the cloud                                                                                                  | Masked snapshots and command results (section 2); never sent by Keystand itself                                                                                                                                                                                                                    |

The recipe feed contains only instructions for finding a site's key page. Nothing about you is sent when it is fetched
(hourly, or right away when the question above says there is a newer one). Each of these companies handles what it sees
under its own privacy policy.

## 4. What we count and keep

### Recipe requests

At the start of a `get`, a `tour` or a `search`, the `keystand` command-line tool asks telemetry.keystand.dev whether
the recipe for that site has changed, so you get a fixed recipe without waiting for the hourly check. We add one to a
daily count of that command and site. That is all we keep: no IP address, user agent or id, and no record of the request
itself. It is sent only for sites in Keystand's public library; a recipe you taught Keystand yourself, or any other
site, sends nothing. This is not part of the usage events below and `anonymous_telemetry off` doesn't stop it. Counts
are deleted after 180 days.

### Searches

We keep what you search for, on keystand.dev and with `keystand search`: the search words in lower case, at most 80
characters, and what they led to (a Keystand page, a site in the public library, or nothing), as a daily count. On the
website that is the search as it stands when you open a result or leave the box, not each keystroke. Before the words
leave your computer, Keystand replaces them whole with `[redacted]` if they contain anything that looks like an API key,
an email address or a web address, and our server checks again before storing them. We keep no IP address or id with
them, and delete them after 180 days. Don't type personal information into a search box.

### Anonymous usage events (CLI only)

The `keystand` command-line tool records one event per command it runs (for example `get`, `revoke`, `sync`; not
`serve`, `mcp`, `telemetry` or the drive commands such as `open` and `click`) with only these fields: the day it ran
(UTC), the command name, the stage it reached (for example reuse, mint or revoke), how it ended (ok, needs a human,
partial, error), Keystand's fixed error code, the site's name when it is one of the sites in Keystand's public library
(any other site, such as one you taught Keystand yourself for an internal tool, is sent as `other`), the type of store a
key went to (for example `keychain` or `op`), a duration bucket, the Keystand release number (without any pre-release or
build tag), the operating system, the browser family, how long ago Keystand was first used on the computer (as a bucket:
the first day, up to a week, up to a month, longer), whether this was the first key ever delivered on it, and whether
the computer is one of the maintainers' own (it has Keystand's developer test log turned on), so our tests can be left
out of the numbers. A get, revoke or rotate on a site in the public library also has the day that site's recipe was last
tested and whether this is the first time that site failed on your computer today. When a get, revoke or rotate didn't
go through, the event also has the number of the recipe step it stopped at (0 to 40) if there was one.

When the command ran a job in your browser (getting, revoking or signing in), the event also has these run details, each
taken only from a fixed list:

- the kinds of page the job went through, in order, at most 20 (words such as `login`, `signup`, `provider-chooser`,
  `email-code-form`, `captcha`, `terms`, `cookie-banner`, `keys-page`, `create-dialog`, `key-revealed`, `revoke-dialog`,
  `popup-blocked`, `signed-in`; the full list is in docs/telemetry.md);
- how it signed in (`sso-google`, `sso-github`, `sso-microsoft`, `sso-other`, `email-code`, `magic-link`, `autofill` or
  `none`);
- why the sign-in stopped, if it did, as Keystand's fixed reason (for example `captcha`, `passkey` or `no-code`);
- time buckets (under 1 second, 1-3 s, 3-10 s, 10-30 s, 30-120 s, over 120 s) for the whole command, the time until you
  were signed in, the time spent waiting for an email, and the time spent waiting for you;
- the number of steps the job took (0 to 40) and of repeated clicks (0 to 10);
- for a get or a sign-in, whether it signed up for the site, signed in, or was already signed in, when the job could
  tell (`signed_up`, `signed_in`, `already_in`).

The Keystand extension or the Playwright runner works out these words and numbers while it does the job and gives them
only to the helper on your computer; the `keystand` command-line tool sends them with the event. The events don't
include keys or any part of one, accounts, email addresses, URLs or web addresses other than the site's name, file
paths, page text or titles, key labels, Chrome profiles, command arguments, environment variable names, times finer than
the day, your IP address, or any install, user, machine or per-command identifier. Each field is checked against its
fixed list before it is queued, before it is sent and again by the receiver.

Each event is sent when its command finishes, in one request to telemetry.keystand.dev, including when the command fails
or you stop it. The first command prints a notice before anything is sent, with the command that turns this off.
`keystand telemetry show` prints exactly what was last sent. It is on by default (opt-out): turn it off with
`keystand settings set anonymous_telemetry off`, or set `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1`; off means no usage
event is recorded or sent (recipe requests and searches, above, are separate). Only you, at a terminal, can turn it back
on.

The receiver runs on Cloudflare, which processes the request (including your IP address) to deliver it and to limit
abuse, as it does for any site it hosts. Our receiver's code doesn't read or store your IP address, your country or
network, or your user agent, and writes no logs. It keeps each event with the day it arrived (for a get, revoke or
rotate also the hour, erased after two days), plus one row per install per day (the day, version, operating system and
install-age bucket, and whether it is one of our own test machines) so we can count active installs, with no id that
links one event to another. Everything is deleted after **180 days**. We use the events to see which sites and steps
fail, to show which sites are working at keystand.dev/status/ (totals only) and to improve Keystand. The receiver's
source code is public: see docs/telemetry.md.

## 5. When you choose to send us something

Some actions send information to us, but only when you take them:

- **Report broken** and **Share a recipe** open a GitHub issue in your browser, filled in with the site's name, the step
  that failed, and the recipe with personal details removed. You see it before you submit, and it is public on GitHub
  once submitted.
- **GitHub issues and vulnerability reports** you send us contain what you write in them. GitHub's own privacy policy
  applies to them.

We use these only to fix and improve Keystand.

## 6. Chrome Web Store: Limited Use

The Keystand extension's use of information received from your browser, including Google APIs and Google pages such as
Gmail, adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including its Limited Use requirements. The extension uses the data it reads only to do what you asked (get, deliver,
check, rotate or revoke an API key, and sign you in to do so). It passes that data only to the Keystand helper on your
own computer, and, as masked snapshots, to the AI agent you run. It does not transfer it to us, doesn't use it for
advertising, and doesn't sell it. No human at Keystand reads it. The only thing derived from it that reaches us is the
run details in section 4 (fixed words for the kinds of page a job went through, and time buckets), through the
command-line tool's anonymous usage events, used only to make Keystand work better, and off with one command.

## 7. Our role

- **Most data never reaches us.** Your keys, ledger, settings and the pages Keystand reads stay on your computer, or go
  straight from your computer to the sites, stores and AI agent you chose. We are not a processor or a holder of your
  keys or your accounts; those sites, stores and agent providers handle what they receive under their own terms.
- **What we do receive** is the anonymous usage events (section 4) and whatever you send us on GitHub (section 5). We
  use them only to keep Keystand working and to improve it. The usage events are designed so that we can't tell who sent
  them. Where the law treats any of this as personal data, we rely on our legitimate interest in keeping a free tool
  working, and you can object at any time by turning the events off.

## 8. Your choices and rights

- You choose which stores get your keys, and whether Keystand may sign in, sign up, read emailed codes or create and
  revoke keys without asking (`keystand settings`).
- You can turn off the CLI's anonymous usage events at any time (`keystand settings set anonymous_telemetry off`). That
  doesn't turn off recipe request counts or search terms (section 4).
- You can delete Keystand's local data at any time: remove `~/.keystand`, the `keystand` items in your operating
  system's credential store, and the Keystand extension. If you connected the Playwright Extension, reset its token or
  remove it.
- Keys stay in your stores and on the sites until you revoke them. `keystand revoke` removes a key from the site and
  from every store Keystand put it in.
- Depending on where you live, you may have rights to access, correct, delete or object to the use of your personal
  data, and to complain to your data protection authority. Because the usage events carry no id, we usually can't find
  the ones that came from you. To ask about anything else we hold, contact us (section 12).

## 9. How long we keep things

Anonymous usage events: 180 days. GitHub issues: on GitHub until they are deleted. Cloudflare keeps its own logs under
its own policies. Everything on your computer: until you delete it.

## 10. Children

Keystand is a developer tool and isn't directed at children under 16. We don't knowingly collect data from them.

## 11. Changes

If this policy changes, we'll update the version date above and note the change in the release notes. When a change
affects what the extension reads or sends, we intend to have the extension ask you to agree again.

## 12. Contact

Questions about privacy: open an issue at github.com/keystandhq/keystand. For a request you'd rather not make in public:
email neel @ keystand dot dev.
