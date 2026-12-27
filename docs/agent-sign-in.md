# Agent sign-in

Status: built in the extension (2026-12-07); live test pending. Code: `extension/signin.js` (`signInPage`, run in the
page's ISOLATED world) and `trySignIn` in `extension/background.js`; settings in `src/core/policy.ts` /
`src/core/policy.ts`. Unit tests (`tests/signin.test.js`, `tests/deno/policy_test.ts`) don't prove browser behaviour:
see the live-test plan at the end.

## Decision

Signing in, and signing up when there's no account yet, are the agent's job when they're needed for a key the human
asked for (sign-up added the same day). The agent never sees a password: Keystand only uses routes that need none.

| Route                                                         | What Keystand does                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "Sign in with Google / GitHub / Microsoft"                    | Clicks the provider button; in the provider's account chooser, picks the account this Chrome profile is signed in to (the profile email Keystand already reads). A consent screen is accepted only for basic identity (see below).                                                                                                                                                                           |
| Email code                                                    | The `gmailCode` mechanics read the newest code from the profile's own Gmail search page, from the recipe's `signIn.emailCode.from` sender; the profile's email is typed into the site's email field to get it sent. With no sender named (or none found from the named one), the run finds the sender itself among messages that arrived after its own send-code press ([below](#finding-the-codes-sender)). |
| Magic link (setting `magic_links`; the setup yes turns it on) | After the site says it emailed a sign-in link (or after the profile's email went into a lone email field), the `gmailCode` mechanics read the newest message from `signIn.emailCode.from`, received within `since` minutes (default 10). Exactly one https sign-in link on the recipe's `domains` (or a subdomain) in that one message is opened in the run's own tab; anything else stops (below).          |
| Password already filled by Chrome                             | If Chrome's password manager has filled the form on its own, click the sign-in button. Keystand never types, reads or stores a password (extensions can't read saved passwords, by design).                                                                                                                                                                                                                  |
| Anything else                                                 | Wait for the human, as today: passkeys, authenticator-app 2FA codes, CAPTCHAs, SMS codes, unknown forms.                                                                                                                                                                                                                                                                                                     |

## When signing in doesn't get in

Decided 2026-12-17: having an account is better than having none. With `sign_up` on (and `sign_in`), a run whose
provider sign-in doesn't get it in goes to the site's sign-up page and presses the provider button there, once per run.
That covers a site that says there is no account (on its login page with a sign-up link, or by sending the press back to
its own sign-up page), a login page that is only a password form, a page with no provider button, and a press that still
did nothing after the usual waits. The sign-up page is reached by the site's own link, on the recipe's domains. No
password is typed, and every stop line (CAPTCHA, phone, payment, passkey, broad consent) still stops. With `sign_up`
off, none of this happens.

A site whose "Sign Up" opens its own sign-up dialog on the login page (Healthchecks.io, 2026-12-27: the nav link is
`href="#"` with `data-target="#signup-modal"`; the login page also has a password form) counts as that sign-up page: the
control must name the dialog, the dialog must be on the page, hidden, with exactly one email box and no password field.
Once our press has opened it, only the dialog is read: its email box gets the profile's email, its one send-a-link or
send-a-code button is pressed once, and its "Please check your email!" beside "a magic log in link" is the link sent (the
recipe's `signIn.emailCode` sender, `magic_links` on). The password form behind it is never typed into. In the Playwright
runner a recipe whose `signIn` names only the `emailCode` sender (no `sso`) takes the email route, as the extension
already did.

What the run did about the account is kept, in fixed words: in the get's result, the printed summary and the key's
history (`account`). `signed up (new account)` needs evidence: a consent screen, the site saying there was no account,
or a new account's terms or welcome questions. `signed in (existing account)` is a provider press that came straight
back. `already signed in` is a session that was there. A sign-up page's provider button with none of that evidence is
`signed up or signed in (could not tell which)`.

## Allowed during sign-up

- "Sign up with Google / GitHub" and the provider's consent for **basic identity only** (name, email, profile).
- Accepting the site's terms of service. Also inside a first-time chat a web component draws (Typebot's `/onboarding`,
  2026-12-27): the one enabled "I agree" in an open shadow root that names the terms or the privacy policy, only when the
  page's Skip is greyed and nothing else moves the page on, the chat asks nothing to type and shows no password field;
  pressed once, then the Skip it wakes up. No chat answer is typed and closed shadow roots are never read. Each acceptance is recorded in the key's history
  (`terms accepted: <site>
  <date>`, with the terms URL, never page text), so the human can see what was agreed.
- Creating the account itself with the profile's email and an emailed verification code (`gmailCode`).

## Updated terms on an existing account

Decided 2026-12-07: with `sign_in` and `accept_terms` (no `sign_up`), recorded as `terms accepted` like a sign-up's.

- **The site's page:** a heading says the terms or privacy policy changed, there is exactly one Accept/Agree/Continue
  button and no sign-in form. Only terms checkboxes are ticked, never marketing ones; "agree to receive …", an empty
  required field or another required box stops. Without app navigation the page counts as a sign-in page, so a run
  handles it (or waits); a notice or modal on the dashboard is not handled.
- **The provider's page:** "Sign in to <app>" with "Review … Privacy Policy and Terms of Service", listing and sharing
  no access: Continue. Anything that asks for access is a consent screen (above).
- A provider's own account terms (e.g. Google's, for the Google account) are the human's.

## One page for logging in and signing up (2026-12-08)

Moonshot's page has the provider buttons and, in the same block, a terms checkbox the buttons need ticked (disabled
until then, or a press shows "please agree" and does nothing). A new account is made on first use, so ticking it is
accepting terms for a possible sign-up: `sign_up` and `accept_terms`. With both on, `keystand signin` (and a get job's
sign-in) ticks the terms box first (recorded as `terms accepted`), then presses the provider button on the next look; a
tick that doesn't hold twice stops (`needs-gesture`), another required box stops (`signup-form`). With either off it
stops (`terms`/`sso` `policy`) and touches nothing. Drive `click` on that terms box follows the same rule.

Kimi's page does the same for the emailed code: one email box, a "Send code" button that stays disabled until the "Agree
to Platform Terms" box in the same form is ticked, and no password field. A terms box that gates the email-code submit
that way makes it a combined page too: with `sign_up` and `accept_terms` on, the email route ticks the box first
(recorded as `terms accepted`), then types the profile's email and presses Send code on the next look; with either off
it stops (`terms` `policy`) with nothing ticked or typed. A box that gates nothing (the button is already enabled)
doesn't count, and neither does a marketing box.

## Stop lines (the human's, always)

- CAPTCHAs of any kind: never solved, never bypassed, never interacted with. A challenge actually shown (a visible
  challenge iframe, the reCAPTCHA checkbox, an hCaptcha, Turnstile or Arkose widget, a GeeTest, Aliyun, Tencent TCaptcha
  or NetEase Yidun slider/puzzle, any shown element whose id or class names a captcha and holds a frame, canvas, image,
  slider or puzzle, or a challenge's words: "drag the slider", "verify you are human", 安全验证, 拖动滑块, ...; in open
  shadow roots too) stops the run; an invisible reCAPTCHA alone (the corner badge, its script, a `data-size="invisible"`
  widget), a vendor's script, a hidden, parked or zero-size modal, an empty placeholder and a "protected by reCAPTCHA"
  notice are not a challenge and don't. See "A CAPTCHA after a press" below.
- Phone or SMS verification, passkeys, authenticator-app codes. A provider's passkey / WebAuthn / Touch ID page stops
  the run at once with the fixed reason `passkey` ("the human finishes with Touch ID / a passkey"): by its URL (Google
  `/v3/signin/challenge/pk` and `/sk`, GitHub `/sessions/two-factor/webauthn`, Microsoft `.../fido/...`), by a passkey
  heading, or, on a provider page with no password field and no account list, by its words ("use your fingerprint, face
  or screen lock", "security key", Touch ID, Windows Hello). Once a run has stopped for a passkey it never presses the
  chooser (or anything else) again in that run, also not in a popup adopted while the human signs in (Kimi, 2026-12-08:
  the run went chooser -> challenge/pk five times and ended `too-many-steps`).
- Payment details, plan upgrades, billing pages.
- A consent screen asking for more than basic identity (mail, drive, calendar, repository or org access, "act on your
  behalf" beyond the GitHub App header, offline access beyond Microsoft's basic sign-in; see the consent rules).
- A magic link that isn't exactly one https sign-in link on the recipe's domains in the newest message from the recipe's
  sender, or one that lands off those domains.
- An account chooser where the profile's account isn't listed, or several accounts match: never guess.
- Any page off the recipe's `domains` other than the provider's own sign-in and consent pages.

## Settings

The global `~/.keystand/config.json` holds them under `"policy"` (the default for every Chrome profile) and, per Chrome
profile, under `"profilePolicy": {"<profile email>": {<any subset>}}`; `keystand
settings` shows the effective values
and where each came from (default, global config, profile config, project),
`settings set <name> <value> [--profile EMAIL]` changes one, `settings unset <name> --profile EMAIL|--all-profiles`
removes a profile's own value ([cli.md](cli.md#per-chrome-profile)), `settings set --all trusted-defaults` turns on the
usual set with one yes. The same block holds every other human-approval gate (creating keys, revoking, delete clicks,
recipe review, consent breadth) and the hard limits that are never settings: [settings.md](settings.md).

| Setting                                                                      | Default                   | Allows                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sign_in`                                                                    | on                        | the SSO click for a provider the recipe's `signIn.sso` lists, the chooser click (provider in `sso_providers`), the Chrome-filled password click                                                                                                                                             |
| `sign_up`                                                                    | off                       | any sign-up step: SSO or the email route on a sign-up page, terms; **generic SSO** (a provider the recipe doesn't list: on an account made with a password it can create a second account); needed (with `accept_terms`) for consent                                                        |
| `accept_terms`                                                               | off                       | ticking a terms/privacy checkbox and accepting a basic-identity consent in a sign-up (needs `sign_up`); accepting updated terms on an existing account (needs `sign_in`)                                                                                                                    |
| `email_codes`                                                                | on                        | typing the profile's email and an emailed code (from the recipe's `signIn.emailCode.from`, or the one message from the site that arrived after the run's own send-code press: [Finding the code's sender](#finding-the-codes-sender))                                                       |
| `magic_links`                                                                | off                       | typing the profile's email and opening the one sign-in link the site emailed (only from the recipe's `signIn.emailCode.from`, only to the recipe's `domains`, in the run's tab)                                                                                                             |
| `sso_providers`                                                              | google, github, microsoft | which providers' buttons and choosers may be clicked                                                                                                                                                                                                                                        |
| `sso_popups`                                                                 | off                       | `on`: for the one provider press on a site that opens its sign-in in a pop-up window, Chrome allows pop-ups from that site's exact address, then the person's own setting comes back ("Popup sign-in" below)                                                                                |
| _(not a setting)_ `age_confirmed`                                            | false                     | the job carries it only when the person's consent has the age statement (extension `automation-3`, terminal `terminal-2`); an unambiguous "I am 18 or over" box or button in a sign-up is pressed only with it (and `sign_up` + `accept_terms`), else the run stops there (`age-statement`) |
| `consent`                                                                    | basic_only                | `any`: a sign-up may also accept a consent screen asking for more than basic identity (still needs `sign_up` and `accept_terms`; recorded as `consent accepted (broad, consent=any)`)                                                                                                       |
| `mint_approval`, `revoke_approval`, `delete_click_approval`, `recipe_review` | popup                     | who approves creating keys, revoking, delete clicks and flagged recipes: [settings.md](settings.md)                                                                                                                                                                                         |

Rules (enforced and tested in both builds):

- Effective policy for a job: defaults, then the global `policy`, then the routed profile's `profilePolicy` entry (may
  loosen or tighten; the email matches ignoring case), then the project's tightening. The helper computes it when a
  profile's extension pulls the job (`GET /next`), for that profile and the project the job was made for, so a job never
  carries a policy looser than the profile that runs it (a job queued before any profile connected included). A puller
  with no profile header gets the strictest effective policy across global and every profile. Only the global config may
  hold `profilePolicy`; a project file with it is refused.
- **Loosening** (off -> on, adding a provider) needs a human at a real terminal: refused when stdin or stdout isn't a
  TTY, or with `--json`; the prompt says what the setting allows and for which profiles, and only a typed `yes` applies
  it. No flag bypasses it. A change loosens when it makes the effective value looser for any profile or for an unrouted
  job: a global `set` that a profile without its own value inherits, a profile `set`, or an `unset` whose global value
  is looser than the profile's own. **Tightening** works anywhere, so agents may tighten.
- `--profile EMAIL` must name a profile Keystand knows (`sites.json`, `profiles.json`); an unknown one is refused with
  the list, and `--force-unknown-profile` is honoured only at a terminal. `KEYSTAND_PROFILE` never picks it.
- A project's `.keystand.json` `policy` may only tighten (a `false`, a narrower provider list); a loosening value is
  ignored and shown as such. No `KEYSTAND_*` env var is read for the policy.
- The helper sends the effective policy for the job's routed profile with every get job (`args.policy`). The extension
  enforces it, and a job without one (an older helper; a popup run) gets **no** sign-in and no sign-up: it waits for the
  human as before. A broken policy (bad JSON, unknown names, wrong types, in `policy` or any `profilePolicy` entry)
  fails closed: everything off.
- A blocked route logs `signin: <route> stopped (policy)`.

## Recipe and engine

- Recipe field `signIn` (optional, strict lint in both builds):
  `{ "sso": ["google", "github"], "emailCode": {
  "from": "…", "since": 10 } }`. `sso` lists providers to try in order
  (default all three, narrowed by the policy); `emailCode.from` names the code's sender; without it the email route
  still runs, with `email_codes` on, and takes a code only under the discovery rules below (a code from an unknown
  sender could be another service's code). No ENGINE bump: an older extension ignores the field and waits, as before.
  Magic links (added 2026-12-07) reuse `emailCode.from`/`since` and add no recipe field; the job's policy gains
  `magic_links`, which an older extension ignores (no magic links) and a job from an older helper lacks (off), so no
  ENGINE bump either.
- The login detector follows CLAUDE.md "Login detection"; the run's first detected login page tries sign-in, then waits.
  A login page _mid-flow_ still stops the run (`needs-login`), as before. Since 2026-12-07 it also knows an email-first
  sign-in a single-page app renders itself (NVIDIA): no login URL and no password field, one email field (not in a
  footer, search or navigation) with its own Continue / Next / Sign in button, and no app navigation. A sign-in dialog
  over an app page counts too (Jina): a role=dialog / aria-modal / open `<dialog>`, or (2026-12-08) a plain
  `position: fixed` overlay at least 200 x 120 that holds a provider or Continue control (never a header, nav or footer
  bar, never on a page with a visible Sign out), also inside an open shadow root. It must ask to sign in (a heading, its
  label, a short line of its own text, a sign-in button, or a provider button that itself says "Log in with ...") and
  offer a provider button ("Continue / Sign in / Log in / Login / Sign up with|using|via Google", ...) or one email
  field with its own Continue. A provider control may be a div / span / li a script made clickable (an onclick
  attribute, tabindex >= 0, or where a pointer cursor starts) with a short text; icon-font glyph names inside a control
  (Material / Quasar icons: "login", "arrow_forward") and `aria-hidden` parts are not part of its label, in the detector
  and in `signInPage` alike. Of nested matches (a clickable wrapper round a button with the same words) the innermost is
  pressed, once.
- Order on the site's own pages: stop lines first (CAPTCHA, payment, passkey, phone, authenticator), then a
  Chrome-filled password (the account uses a password, so it beats SSO), then SSO, then the emailed code (code field; or
  the profile email into a lone email field), then an empty password or password sign-up form stops, then sign-up terms.
  Order on provider pages: a password field stops; a consent screen is checked; otherwise the chooser. A "we sent you a
  sign-in link" page comes after the code field and before the email field.
- Provider pages (accounts.google.com, github.com/login and /login/oauth/authorize, login.microsoftonline.com,
  login.live.com) are exempt from the domain guard only for the chooser click and the basic-identity consent click.
- Consent parsing is conservative: any broad word anywhere in the page's main content (mail, drive, calendar, contacts,
  repo, org, write, manage, offline, "on behalf", …) stops; then every listed permission must be a known basic-identity
  line (name, email address, profile picture, language preference, "verify your identity", Google's "see your personal
  info…"/"associate you…", Microsoft's "sign you in and read your profile", GitHub's "email addresses (read-only)");
  nothing listed or an unknown line stops. Google's first-sign-up chooser ("Google will share your name, email address,
  …") is treated as consent too. The scan reads mixed-content text too (a line with a link inside it).
- Two narrow provider exceptions, parsed from the page's structure (the word list is not loosened):
  - **GitHub App** (github.com/login/oauth/authorize): the header lines "Verify your GitHub identity (<user>)", "Know
    which resources you can access" and "Act on your behalf" are set aside only when every line of the "Resources on
    your account" section, up to the page's buttons, is read-only email or profile ("Email addresses (read)"), or the
    section is absent. Any repository, organization, gist, workflow, followers, write or admin line stops
    (`consent-not-basic`). A GitHub OAuth app asking only for `user:email` ("Email addresses (read-only)") needs no
    exception. An app or owner name containing a broad word (e.g. "-org") still stops: conservative on purpose.
  - **Microsoft** (login.microsoftonline.com, login.live.com): "Maintain access to data you have given it access to"
    (offline_access) is set aside only when every other listed permission is "Sign you in and read your profile", "Sign
    you in", "View/Read your (basic) profile", "View your email address", openid, profile or email. Mail, files,
    calendars, contacts, Teams, "read and write", directory, or offline access alone stops. An admin "consent on behalf
    of your organization" checkbox trips the word scan and stops.
- <a id="finding-the-codes-sender"></a>**Finding the code's sender** (2026-12-08, Kimi: the real sender was neither of
  the obvious domains). When the recipe/`--email-from` names no sender, or the named sender's search shows no code, and
  this run itself pressed the site's send-code button (no press, no search: `no-code`), the profile's own Gmail search
  page opens in a background tab: `in:inbox -in:spam -in:trash after:<the press, epoch seconds, minus 5>` (Spam is never
  searched, no `from:`; a code that lands in Spam is not read, and the run stops with `no-code`), reloaded now and then
  for about a minute. Only the result rows are read (`signInGmailRows`: sender address and name, subject, list snippet,
  date); no message is opened and nothing in Gmail is clicked. A row counts when its date (Gmail's title, minutes only)
  is in the press's minute or later, at most 5 minutes after the press (an undated row never counts), and its sender
  name, sender address or subject names the site: the site's name or a domain's registrable label (`platform.kimi.ai`
  and `moonshot.cn` give `kimi` and `moonshot`; 3+ letters, not a generic word like `app`, `mail`, `google`). Exactly
  one such row, from one sender address on a non-free-mail domain, with exactly one 4-8 digit token in its subject and
  snippet, gives the code (typed into the site, as always) and the sender's **domain** (never the address). Two such
  rows, several senders in one row, or two codes stop with `code-sender-ambiguous`; none (or no code in the one row)
  with `no-code`. Never a guess. The rows stay inside `signInCodeDiscover` (`extension/background.js`): not logged,
  posted or returned. The run records the domain as a `code sender` event; `keystand signin` prints it as
  `sender: <domain>` (and `sender` in `--json`), keeps it for the session's later `{code}` fills, and in a learning
  session `learn finish` writes it into the recipe as `signIn.emailCode.from`. `email_codes` gates all of it; magic
  links still need a named sender.
- Magic links (`magic_links` on, recipe `signIn.emailCode.from` set): the site's page must say a link was sent ("we sent
  you a sign-in link", "check your email for a link"). The Gmail search (the `gmailCode` URL: `from:` the sender,
  `after:` now minus `since`) opens in a background tab; only the newest row is looked at: its sender address must be
  the recipe's (an address exactly, or a domain and its subdomains) and its date, when Gmail's markup gives one, within
  `since` minutes (else `wrong-sender` / `message-stale`, and the message is never opened). That one row is opened (the
  only click in Gmail: nothing is marked read/unread, labelled or changed by Keystand, though Gmail itself marks an
  opened message read, as with `gmailCode`), the links of the newest open message are read, and the tab is closed. A
  candidate is a link whose path or text looks like sign-in/verify/magic/confirm/auth (not
  unsubscribe/privacy/terms/help/reset/password); exactly one distinct https candidate on the recipe's domains (no port,
  no userinfo) is opened in the run's tab, never a new tab. Zero (`no-link`, `link-off-domain`, `link-not-https`) or
  several (`links-several`) stop. After the navigation the tab must settle on the recipe's domains or a provider page
  within 10 seconds, else `signin: magic-link stopped (off-domain)`. The same "link sent" page again after a link was
  opened is `link-rejected`. The link and the email's text are never stored, logged or returned: events are
  `signin: magic-link ok|stopped (<reason>)`.
- Chrome-filled password: detected with `:autofill` / `:-webkit-autofill`, the value is never read. Chrome may withhold
  an autofilled password until a real user gesture; trusted (CDP) input stays revoke-only, so if the plain click leaves
  the form there the run logs `signin: autofill stopped (needs-gesture)` and waits.
- Terms: only a checkbox whose label names terms/privacy and nothing marketing (newsletter, updates, offers, partners,
  share, …), outside cookie banners, in a sign-up this run started (SSO or the email route) or on a page whose URL says
  it is the sign-up (`/signup`, `/register`, a provider's `oauth_signup` step: Novita, 2026-12-07), with no other
  required field empty and exactly one submit button. Before each step on the site's pages a cookie banner is declined
  or closed (every decline control, then every close control, in shadow roots and frames too), never accepted; one whose
  buttons do nothing is hidden from view.
- After a press on a provider's chooser or consent page the routine waits up to 8 s for the page to navigate before it
  looks again, so a slow chooser is not judged `chooser-no-effect` on the first call.
- The Playwright runner (`tools/pw_signin.ts`) never presses an account row twice at one address: a chooser still there
  after its press is looked at for about 9 s more, then the run stops with `chooser-no-effect` (and after three chooser
  presses in one run). Before 2026-12-19 it pressed until the 30 steps ran out (GitBook: five minutes, then
  `too-many-steps`). The runner has no trusted chooser click; `trusted_clicks chooser` is the extension's.
- A sign-in that stops writes one `signin-steps` line to the maintainers' dev log: the routine's own route, outcome and
  reason words in order, repeats counted, no address or page text (`src/playwright/loop_log.ts` `signinDetail`).
- Every attempt is logged in the run as `signin: <route> ok|stopped (<reason>)` with fixed route and reason kinds
  (`SIGNIN_ROUTES`, `SIGNIN_REASONS`), never page text, plus
  `terms accepted: <site> [terms URL on the recipe's
  domains, origin + path]` and
  `consent accepted (basic identity): <site> <provider>`. The get result carries them (`signin`); both helpers
  re-validate them (`src/core/signin.ts`, `src/core/signin.ts`) and append them to the new key's ledger history.

## A CAPTCHA after a press (2026-12-08)

Kimi draws its slider CAPTCHA in a modal appended to the page only after "Send code" is pressed; the run didn't see it,
waited for mail that was never sent and reported `no-code` twice, pressing Send code again on the second run. Now:

- After every send press of the email route (an emailed code or a magic link) the run's tab is scanned for a shown
  CAPTCHA for about 3 s (every 500 ms, the same stop-line check as above); after a provider press that neither navigated
  nor opened a popup, briefly too; and once more right before any wait for mail (`need-code`, `need-link`). A CAPTCHA
  shown stops the run at once: `signin: <route> stopped (captcha)`, no Gmail tab, no second press. `keystand signin`
  tells the agent the human solves it and runs `keystand signin` again.
- The site is then **held** for 15 minutes (`extension/background.js` `captchaHolds`, mirrored to
  `chrome.storage.session`, never local storage): the next sign-in on that site never presses send again
  (`signin: send not pressed again (...)`, `held` in the drive answer). If the CAPTCHA is still shown it stops with
  `captcha` again, nothing pressed. If it is gone (the human solved it) the routine goes on from that press: it looks
  for the code the press asked for (mail after that press only). A successful sign-in or the 15 minutes end the hold; a
  human who wants a fresh code presses the site's own Send code.
- A `no-code` stop carries only facts (`wait`: whether this run pressed send, that no CAPTCHA was seen after the press,
  how many seconds the mail was watched, and whether no message naming the site arrived or one arrived without a usable
  code), and `keystand signin` prints them as `why`. Never a guessed reason.

## Popup sign-in (2026-12-08)

Some sites open the provider in a popup window (`window.open`; Jina's login modal): the run's tab stays on the site,
under its modal, and takes the sign-in when the popup closes. Code: `ssoAfterClick`, `popupSettled` and the popup branch
of `trySignIn` (`extension/background.js`), `signInPopupWatch` (`extension/signin.js`).

- Only around a provider press on the site's page: a `chrome.tabs.onCreated` listener notes a tab whose `openerTabId` is
  the run's tab, and `signInPopupWatch` (MAIN world) counts the page's `window.open` calls and how many came back null
  (Chrome's popup blocker); never the URL or any argument; the page's own `window.open` is put back afterwards.
- A popup within 5 s (or within 1.5 s of the page pushing a new URL) is adopted: the routine runs there exactly as on a
  provider page in the run's own tab (the profile's exact-email chooser row, Continue, basic-identity consent, the same
  policy, `sso_providers` and `trusted_clicks chooser` rules, the same stop lines: password, CAPTCHA, passkey, phone). A
  popup that lands off the recipe's domains and not on a provider page stops (`off-domain`); its first `about:blank` is
  waited out. Back on the site (the OAuth callback) the popup is given 10 s to close itself.
- When it closes, the run's tab gets 10 s to leave the sign-in page (the site reloads or closes its modal):
  `signin:
  sso ok`. Still a sign-in page: `signin: sso stopped (popup-closed)` (the site didn't take it, or the person
  closed the popup). A stop inside the popup leaves it open for the human.
- `window.open` answered null and no navigation follows within 1.5 s: `signin: sso stopped (popup-blocked)`, nothing
  else pressed. **In a person's Chrome this is the normal outcome with `sso_popups` off (the default):** Keystand's
  press is a page-level click without a user gesture, so Chrome's popup blocker stops the window (proved in the click
  lab's own-switches browser, `scenarios/popupreal.lab.js`). Trusted input stays off-limits for the site's buttons
  (CLAUDE.md). Two ways past it, both the human's choice:
  - **`sso_popups on`** (a human at a terminal: `keystand settings set sso_popups on [--profile EMAIL]`; in
    `trusted-defaults`). For the one step in which the routine may press a provider button on the site's page, the
    extension allows pop-ups for that page's exact origin (`chrome.contentSettings.popups`, pattern `https://<host>/*`,
    regular profile), and takes the rule away as soon as the press opened its popup, was blocked or did nothing, and at
    the latest in `trySignIn`'s `finally`. It reads Chrome's value first: an origin that already allows pop-ups is left
    alone (nothing set, nothing cleared). Only one rule exists at a time (a second run's press goes without), so
    restoring is `contentSettings.popups.clear()`, which removes exactly that rule and brings back the person's own
    setting or Chrome's default. The rule is recorded in `chrome.storage.local` (`popupRule`) before it is set and
    cleared when the worker starts again (`popupRuleBoot`), and a 20 s cap clears it if the routine hangs. Never for a
    provider host (Google, GitHub, Microsoft), a mail/calendar/bank host (`sensitiveHost`), a host off the recipe's
    domains, http, a port or credentials in the URL (`popupHost`). If Chrome still blocks the window, the run stops
    `popup-blocked` as before. Code: `allowSitePopups`, `restoreSitePopups`, `popupRuleBoot`.
  - **The human presses the provider button** (a real press, so Chrome opens the popup). A provider popup that is
    already open from the run's tab is adopted (`providerPopupOf`): `keystand signin` (or a get job's sign-in) takes it
    at the top of each step, and a get job waiting at a sign-in page for the human adopts the one their press opens
    (once per popup; only with a policy that has `sign_in` or `sign_up` and a provider in `sso_providers`; nothing on
    the site's own page is pressed in that mode). Adopted means only: a tab whose `openerTabId` is the run's tab and
    whose URL is a provider's own sign-in page (`signInProvider`); never a popup another tab opened, never another host.
    The routine then runs in it exactly as in a popup its own press opened (exact-email chooser row, Continue,
    basic-identity consent, the same policy, `trusted_clicks` and stop-line rules) and returns to the run's tab. The run
    tab's sensors record `popup-adopted`.
- The popup is never a drive target: drive commands resolve their tab by session id, and a provider page gets no raw
  drive action. The run tab's sensors (`tab.events`, docs/tabs.md) record `popup-opened`, `popup-adopted`,
  `popup-closed`, `popup-blocked`; `keystand signin` answers carry that tab block.

## Driving sign-in pages

Added 2026-12-07 for recipe collection (`keystand` drive sessions and `keystand learn`; code: `loginGate`,
`loginTargetProblem` and the `signin` job in `extension/background.js`, the `probe` mode of `signInPage`,
`src/helper/signindrive.ts`). A login page is no longer a categorical block for drive:

- Every drive job carries the effective policy for the profile that pulls it, computed at hand-out exactly as for a get
  job (`GET /next`; the CLI sends its folder so the project may tighten). A job without one is denied.
- `keystand signin [--route sso|email|autofill|auto] [--email-from SENDER]` runs `trySignIn` on the session's tab (the
  routes above, in the same order; `--route` keeps only that route, terms follow any). It returns fixed events only
  (`signin: <route> ok|stopped (<reason>)`, `terms accepted: …`, `consent accepted (basic identity): …`), which the
  helper re-validates. The email route takes its sender from the session recipe's `signIn.emailCode.from` or
  `--email-from`; with neither (or nothing found from it) it finds the sender itself after its own send-code press
  ([Finding the code's sender](#finding-the-codes-sender)) and prints `sender: <domain>`. Sign-up only with `sign_up`,
  terms and consent only with `accept_terms` as well.
- On the site's own sign-in pages (on its domains; the recipe's `loginPatterns` or the login detector),
  `snapshot`/`look` work when the policy has `sign_in` on (`sign_up` on a sign-up page); password values are never in a
  snapshot. `click` needs the same, and is refused on a password field, a CAPTCHA/challenge, phone, payment or passkey
  control, a terms checkbox without `sign_up` + `accept_terms` on a sign-up page, an SSO button for a provider not in
  `sso_providers`, and an SSO provider the recipe's `signIn.sso` doesn't list unless `sign_up` is on (generic SSO counts
  as a sign-up, as in get jobs). `fill` takes only `{email}` (this profile's email, into an email field, with
  `email_codes` or `magic_links`) or `{code}` (the code read from the profile's Gmail from the recipe's sender, into a
  code field, with `email_codes`); the value is typed by the extension and never returned. A password field is never
  filled or read. `click --mint` is refused on a sign-in page.
- A code split over one-character boxes (Zilliz, 2026-12-08: 4 to 8 visible text/tel/number inputs with maxlength 1,
  next to each other in one form) is one code field, in the sign-in routine and for drive `fill <ref> {code}` on any of
  its boxes: the code goes in as one paste into the first box (sites that spread it themselves), else one character per
  box with the key and input events typing makes; never the whole code in box 1. Its tel boxes are not a phone field.
  Two such groups, stray boxes, or a group beside another code field stay `code-field-unknown`.
- A page with a stop line (CAPTCHA, phone, passkey, authenticator, payment) refuses every drive action: the human's.
- Provider pages (accounts.google.com, github.com/login and /login/oauth/authorize, login.microsoftonline.com,
  login.live.com) and sign-in pages off the site's domains get no raw drive action (no snapshot, click or fill), and are
  never an `open` target. On a provider page only `keystand signin` acts: the chooser click for the profile's exact
  email and a basic-identity consent, as above. Off-site sign-in pages that aren't providers are the human's.
- A refusal answers `status: "login"` with a fixed message, the effective policy and the next step (`keystand signin`,
  or the setting the human would change, e.g. `keystand settings set sign_in on --profile EMAIL`).
- `keystand learn`: nothing done on a sign-in page (or by `signin`) is recorded; on a login page the answer tells the
  agent to run `keystand signin`, and recording continues on the site's pages.

## Tests

`tests/signin.test.js` (fixture pages in `tests/minidom.js`): a Google chooser with the profile account (click), the
profile account twice (stop), two other accounts (stop), no profile email (stop); a basic-identity consent (accept,
recorded), a broad-scope consent (stop), an unknown permission line (stop), no list (stop); the share-sentence chooser;
a provider password page (stop); SSO order and policy, generic SSO needing sign_up, a filled password before SSO; an
invisible reCAPTCHA (no stop); visible CAPTCHAs (reCAPTCHA, hCaptcha, Turnstile, Arkose: stop); phone, passkey,
authenticator, payment (stop); a Chrome-filled password (click, value never read), the same page after our click
(needs-gesture), an empty password (wait), a password sign-up form (stop); a terms checkbox (accept, recorded with the
terms URL), a newsletter checkbox and terms bundled with marketing (never), terms outside a sign-up we started or
without `accept_terms` (stop), other required fields (stop), a cookie banner (never); the email code route; an
off-domain page that isn't a provider (refuse); a job with no policy (deny). Consent exceptions: a GitHub App with
email-only resources or none (accept), with repository/organization/write/followers/gists resources (stop), the header
lines on a non-GitHub page (stop); a GitHub OAuth app with `user:email` (accept) and with repo scope (stop); Microsoft
profile + offline access (accept), with mail/files/calendars/contacts/read-and-write (stop), offline access alone or on
another provider's page (stop). Magic links: the "link sent" page with the setting off (stop, policy), on (need-link),
no sender (stop), after a link (link-rejected); the email entry with only `magic_links`; sender and staleness checks;
one valid link (navigate, in the run's tab, Gmail tab closed, nothing of the link in the events), the same link twice
(one), two valid links, off-domain, http, a port, reset/unsubscribe links (stop); the Gmail readers (newest row's sender
and date only, links of the last open message only); wrong sender (message never opened), stale message, a landing
redirect off-domain (stop). Lint: `tests/deno/lint_test.ts`, the frozen corpus in `tests/deno/diff_test.ts`. Settings:
`tests/deno/policy_test.ts`, the job's `policy` in `tests/deno/manual_test.ts`. Driving sign-in pages:
`tests/background.test.js` (policy off or missing -> refused with the setting to change; sign_in on -> snapshot, listed
SSO click; unlisted SSO needs sign_up; password, CAPTCHA, phone, payment, passkey controls refused; fill only
`{email}`/`{code}`; CAPTCHA page stops; sign-up page needs sign_up; provider pages: no raw action, `signin` runs the
routine with the job's policy, no policy denies), the probe and `--route` filter in `tests/signin.test.js`, and the
helper side (the profile's policy on every drive job, `signin` validation and fixed events, `{email}` not recorded while
learning) in `tests/deno/helper_test.ts`. Popup sign-in and the login modal: `tests/signin.test.js` (a plain fixed
overlay, a shadow-root dialog, div provider buttons with icon text, the wrapper/button press, the probe,
`signInPopupWatch`), `tests/deno/signin_popup_test.ts` (fixed reasons, the tab block's popup events, the popup-blocked
next step), and the click lab `scenarios/popup.lab.js` (the popup's chooser signs in, the modal in a shadow root,
trusted rows with `trusted_clicks chooser`, consent policy stop, blocked, closed by the person, policy off, the snapshot
behind the modal; all fail on the build before) and `popupreal.lab.js` (Chrome's own blocker: a scripted press blocked
with `sso_popups` off and Chrome's setting untouched; with `sso_popups on` the same press opens the popup, signs in and
Chrome's setting is `block` again; a human's real press opens it and `keystand signin` adopts it).
`tests/ssopopup.test.js` (fake `chrome.contentSettings`): the rule set only during the press and cleared before anything
in the popup is pressed, an origin that already allowed pop-ups left alone, setting off / no policy = no call, blocked
anyway, no press, a page error, the 20 s cap, `set()` failing, one rule at a time, the restore record cleared on a
worker start, never a provider/mail/bank/http/port/ off-domain host; an open provider popup adopted (nothing pressed on
the site), the same policy in it, never one another tab opened or a non-provider host or with `--route email`, adopted
while a get job waits, not without a policy. Settings: `sso_popups` in `tests/deno/policy_test.ts`.

## Live-test plan (human-approved; not run yet)

Run with `keystand serve` (or `deno task serve`) and the extension reloaded, in the human's main Chrome profile, one
site at a time, signed out of the site first. Watch the tab, then check the result independently.

1. **SSO sign-in, existing account** (default settings): a site with "Continue with Google" where the human already has
   an account (e.g. OpenRouter or Groq), signed out. `keystand get <site> --new` (a real key: ask first; or
   `recipe test <site>` to stop before the mint). Observe: the Google button is clicked, the chooser picks exactly the
   profile's account, the site lands signed in, the run continues. Check the ledger row's history has `signin sso ok`,
   and nothing else was clicked on accounts.google.com.
2. **Two Google accounts in the chooser** (add a second account to Chrome): the profile's account is picked, never the
   other; with the profile's account signed out of Google, the run stops at the password page and waits.
3. **Policy**: `keystand settings set sign_in off` (works without a TTY), repeat 1: the run waits at once
   (`signin: none stopped (policy)`). Try `keystand settings set sign_in on` from an agent (no TTY): refused.
4. **Consent**: a site never used with this Google account, `sign_up` and `accept_terms` turned on by the human at a
   terminal. Observe Google's consent text; it is accepted only if it lists name/email/profile picture/language. Note
   any boilerplate line or word that made it stop (`consent-unknown` / `consent-not-basic`) and widen the lists only for
   real basic-identity wording.
5. **GitHub and Microsoft**: a site offering "Sign in with GitHub" as a GitHub App (expect the header lines plus
   "Resources on your account: Email addresses (read)" to be accepted) and one as an OAuth app with `user:email`
   (accepted). Note whether GitHub renders the resources as list items or another structure, and whether an
   "Organization access" section appears for an OAuth app (it would stop on "organization": decide then). Then a site
   with Microsoft sign-in: "Sign you in and read your profile" + "Maintain access…" should be accepted; check that the
   descriptions under each permission stay collapsed (expanded text is read and may stop it).
6. **Chrome-filled password**: a site with a saved password and no SSO. Observe whether the synthetic click submits
   (signed in) or Chrome withholds the value (`signin: autofill stopped (needs-gesture)`, then the human).
7. **Email code**: a recipe with `signIn.emailCode.from` set; observe the profile email typed, the code fetched from
   Gmail in a background tab, typed, and the site signed in. 7a. **Magic link**: the human turns on `magic_links` at a
   terminal; a site that signs in by emailed link (with the recipe's `signIn.emailCode.from` set to its sender).
   Observe: the profile email typed, the "check your email" page recognised, Gmail opened in a background tab, only the
   newest row from that sender opened, the tab closed, the link opened in the run's tab (no new tab), the site signed
   in, `signin: magic-link ok` in the history. Also check that a mailer's click-tracking link (off the recipe's domains)
   stops as `link-off-domain`, that Gmail's row date parses (or note it doesn't and only the `after:` search bounded
   it), and that nothing in Gmail changed except the message being read. With `magic_links` off the run waits at the
   "check your email" page (`magic-link stopped (policy)`).
8. **Stop lines**: a login page with a visible reCAPTCHA checkbox or Turnstile stops (`captcha`) with nothing clicked in
   it; one with only the invisible reCAPTCHA badge carries on.
9. After each run: `rows`, the ledger file (history lines), the Keychain
   (`security find-generic-password -s
   keystand`), and that no password, code or page text appears in the helper log
   or the result JSON.

## Google AI Studio's first-time box

AI Studio asks a new account for one required box ("I acknowledge that I am at least 18 years old, and that I am a
developer using the service for professional or business purposes to build products for users 18+") and makes a free key
when Continue is pressed. By the maintainer's decision (2026-12-17) this is part of accepting terms on that one site:
the Playwright runner ticks the box only when its whole text is exactly that, only with `sign_up` and `accept_terms` on,
and never the marketing box. Continue is the run's create press (mint approval, once, never retried) and the acceptance
goes in the key's history. Any other wording stops the run with nothing ticked (`TERMS_MINTS`, `src/playwright/run.ts`).
