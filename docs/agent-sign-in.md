# Agent sign-in

Status: built in the extension (2026-12-07); live test pending. Code: `extension/signin.js` (`signInPage`, run in the
page's ISOLATED world) and `trySignIn` in `extension/background.js`; settings in `kgstores/policy.py` /
`src/core/policy.ts`. Unit tests (`tests/signin.test.js`, `tests/test_policy.py`, `tests/deno/policy_test.ts`) don't
prove browser behaviour: see the live-test plan at the end.

## Decision

Signing in, and signing up when there's no account yet, are the agent's job when they're needed for a key the
human asked for (sign-up added the same day). The agent never sees a password: Keystand only uses routes that need
none.

| Route | What Keystand does |
|---|---|
| "Sign in with Google / GitHub / Microsoft" | Clicks the provider button; in the provider's account chooser, picks the account this Chrome profile is signed in to (the profile email Keystand already reads). A consent screen is accepted only for basic identity (see below). |
| Email code | The `gmailCode` mechanics read the newest code from the profile's own Gmail search page, from the recipe's `signIn.emailCode.from` sender only; the profile's email is typed into the site's email field to get it sent. (Magic links: not built; a link is only ever opened by a recipe's own `gmailCode` step, on the recipe's `domains`.) |
| Password already filled by Chrome | If Chrome's password manager has filled the form on its own, click the sign-in button. Keystand never types, reads or stores a password (extensions can't read saved passwords, by design). |
| Anything else | Wait for the human, as today: passkeys, authenticator-app 2FA codes, CAPTCHAs, SMS codes, unknown forms. |

## Allowed during sign-up

- "Sign up with Google / GitHub" and the provider's consent for **basic identity only** (name, email, profile).
- Accepting the site's terms of service. Each acceptance is recorded in the key's history (`terms accepted: <site>
  <date>`, with the terms URL, never page text), so the human can see what was agreed.
- Creating the account itself with the profile's email and an emailed verification code (`gmailCode`).

## Stop lines (the human's, always)

- CAPTCHAs of any kind: never solved, never bypassed, never interacted with. A challenge actually shown (a visible
  challenge iframe, the reCAPTCHA checkbox, an hCaptcha, Turnstile or Arkose widget) stops the run; an invisible
  reCAPTCHA alone (the corner badge, its script, a `data-size="invisible"` widget) is not a challenge and doesn't.
- Phone or SMS verification, passkeys, authenticator-app codes.
- Payment details, plan upgrades, billing pages.
- A consent screen asking for more than basic identity (mail, drive, calendar, repository or org access, "act on your
  behalf").
- An account chooser where the profile's account isn't listed, or several accounts match: never guess.
- Any page off the recipe's `domains` other than the provider's own sign-in and consent pages.

## Settings

The global `~/.keystand/config.json` holds them under `"policy"`; `keystand settings` / `keystand-py settings` show
the effective values and where each came from, `settings set <name> on|off` changes one
([cli.md](cli.md#sign-in-settings)).

| Setting | Default | Allows |
|---|---|---|
| `sign_in` | on | the SSO click for a provider the recipe's `signIn.sso` lists, the chooser click (provider in `sso_providers`), the Chrome-filled password click |
| `sign_up` | off | any sign-up step: SSO or the email route on a sign-up page, terms; **generic SSO** (a provider the recipe doesn't list: on an account made with a password it can create a second account); needed (with `accept_terms`) for consent |
| `accept_terms` | off | ticking a terms/privacy checkbox and accepting a basic-identity consent, only in a sign-up (needs `sign_up`) |
| `email_codes` | on | typing the profile's email and an emailed code (still only with the recipe's `signIn.emailCode.from`) |
| `sso_providers` | google, github, microsoft | which providers' buttons and choosers may be clicked |

Rules (enforced and tested in both builds):

- **Loosening** (off -> on, adding a provider) needs a human at a real terminal: refused when stdin or stdout isn't a
  TTY, or with `--json`; the prompt says what the setting allows and only a typed `yes` applies it. No flag bypasses
  it. **Tightening** works anywhere, so agents may tighten.
- A project's `.keystand.json` `policy` may only tighten (a `false`, a narrower provider list); a loosening value is
  ignored and shown as such. No `KEYSTAND_*` env var is read for the policy.
- The helper sends the effective policy with every get job (`args.policy`). The extension enforces it, and a job
  without one (an older helper; a popup run) gets **no** sign-in and no sign-up: it waits for the human as before.
  A broken policy (bad JSON, unknown names, wrong types) fails closed: everything off.
- A blocked route logs `signin: <route> stopped (policy)`.

## Recipe and engine

- Recipe field `signIn` (optional, strict lint in both builds): `{ "sso": ["google", "github"], "emailCode": {
  "from": "…", "since": 10 } }`. `sso` lists providers to try in order (default all three, narrowed by the policy);
  the email route runs only when `emailCode.from` names the sender (a code from an unknown sender could be another
  service's code). No ENGINE bump: an older extension ignores the field and waits, as before.
- The login detector stays as it is (CLAUDE.md "Login detection"); the run's first detected login page now tries
  sign-in, then waits. A login page *mid-flow* still stops the run (`needs-login`), as before.
- Order on the site's own pages: stop lines first (CAPTCHA, payment, passkey, phone, authenticator), then a
  Chrome-filled password (the account uses a password, so it beats SSO), then SSO, then the emailed code (code field;
  or the profile email into a lone email field), then an empty password or password sign-up form stops, then
  sign-up terms. Order on provider pages: a password field stops; a consent screen is checked; otherwise the chooser.
- Provider pages (accounts.google.com, github.com/login and /login/oauth/authorize, login.microsoftonline.com,
  login.live.com) are exempt from the domain guard only for the chooser click and the basic-identity consent click.
- Consent parsing is conservative: any broad word anywhere in the page's main content (mail, drive, calendar,
  contacts, repo, org, write, manage, offline, "on behalf", …) stops; then every listed permission must be a known
  basic-identity line (name, email address, profile picture, language preference, "verify your identity", Google's
  "see your personal info…"/"associate you…", Microsoft's "sign you in and read your profile", GitHub's
  "email addresses (read-only)"); nothing listed or an unknown line stops. Google's first-sign-up chooser ("Google
  will share your name, email address, …") is treated as consent too.
- Chrome-filled password: detected with `:autofill` / `:-webkit-autofill`, the value is never read. Chrome may withhold
  an autofilled password until a real user gesture; trusted (CDP) input stays revoke-only, so if the plain click
  leaves the form there the run logs `signin: autofill stopped (needs-gesture)` and waits.
- Terms: only a checkbox whose label names terms/privacy and nothing marketing (newsletter, updates, offers, partners,
  share, …), outside cookie banners, in a sign-up this run started (SSO or the email route), with no other required
  field empty and exactly one submit button. Cookie banners are still declined, never accepted.
- Every attempt is logged in the run as `signin: <route> ok|stopped (<reason>)` with fixed route and reason kinds
  (`SIGNIN_ROUTES`, `SIGNIN_REASONS`), never page text, plus `terms accepted: <site> [terms URL on the recipe's
  domains, origin + path]` and `consent accepted (basic identity): <site> <provider>`. The get result carries them
  (`signin`); keystand-py re-validates them (`kgstores/signin.py`) and appends them to the new key's ledger history.
  The Deno helper doesn't record them yet (tests/deno/DIFFERENCES.md, pending port).

## Tests

`tests/signin.test.js` (fixture pages in `tests/minidom.js`): a Google chooser with the profile account (click), the
profile account twice (stop), two other accounts (stop), no profile email (stop); a basic-identity consent (accept,
recorded), a broad-scope consent (stop), an unknown permission line (stop), no list (stop); the share-sentence
chooser; a provider password page (stop); SSO order and policy, generic SSO needing sign_up, a filled password before SSO; an invisible reCAPTCHA (no stop); visible CAPTCHAs (reCAPTCHA, hCaptcha, Turnstile, Arkose:
stop); phone, passkey, authenticator, payment (stop); a Chrome-filled password (click, value never read), the same
page after our click (needs-gesture), an empty password (wait), a password sign-up form (stop); a terms checkbox
(accept, recorded with the terms URL), a newsletter checkbox and terms bundled with marketing (never), terms outside a
sign-up we started or without `accept_terms` (stop), other required fields (stop), a cookie banner (never); the email
code route; an off-domain page that isn't a provider (refuse); a job with no policy (deny). Lint: `tests/test_lint.py`
`SignInLintTest`, `tests/deno/lint_test.ts`, the differential corpus in `tests/deno/diff_test.ts`. Settings:
`tests/test_policy.py`, `tests/deno/policy_test.ts`, the job's `policy` in `tests/test_server.py` and
`tests/deno/manual_test.ts`.

## Live-test plan (human-approved; not run yet)

Run with `./keystand-py serve` (or `deno task serve`) and the extension reloaded, in the human's main Chrome
profile, one site at a time, signed out of the site first. Watch the tab, then check the result independently.

1. **SSO sign-in, existing account** (default settings): a site with "Continue with Google" where the human already
   has an account (e.g. OpenRouter or Groq), signed out. `keystand-py get <site> --new` (a real key: ask first; or
   `recipe test <site>` to stop before the mint). Observe: the Google button is clicked, the chooser picks exactly
   the profile's account, the site lands signed in, the run continues. Check the ledger row's history has
   `signin sso ok`, and nothing else was clicked on accounts.google.com.
2. **Two Google accounts in the chooser** (add a second account to Chrome): the profile's account is picked, never
   the other; with the profile's account signed out of Google, the run stops at the password page and waits.
3. **Policy**: `keystand-py settings set sign_in off` (works without a TTY), repeat 1: the run waits at once
   (`signin: none stopped (policy)`). Try `keystand-py settings set sign_in on` from an agent (no TTY): refused.
4. **Consent**: a site never used with this Google account, `sign_up` and `accept_terms` turned on by the human at a
   terminal. Observe Google's consent text; it is accepted only if it lists name/email/profile picture/language. Note
   any boilerplate line or word that made it stop (`consent-unknown` / `consent-not-basic`) and widen the lists only
   for real basic-identity wording.
5. **GitHub and Microsoft**: a site offering "Sign in with GitHub" (GitHub's authorize page, expected to stop as
   `consent-unknown` until its permission markup is confirmed) and one with Microsoft (expected to stop on
   "maintain access", the offline scope).
6. **Chrome-filled password**: a site with a saved password and no SSO. Observe whether the synthetic click submits
   (signed in) or Chrome withholds the value (`signin: autofill stopped (needs-gesture)`, then the human).
7. **Email code**: a recipe with `signIn.emailCode.from` set; observe the profile email typed, the code fetched from
   Gmail in a background tab, typed, and the site signed in.
8. **Stop lines**: a login page with a visible reCAPTCHA checkbox or Turnstile stops (`captcha`) with nothing
   clicked in it; one with only the invisible reCAPTCHA badge carries on.
9. After each run: `rows`, the ledger file (history lines), the Keychain (`security find-generic-password -s
   keystand`), and that no password, code or page text appears in the helper log or the result JSON.
