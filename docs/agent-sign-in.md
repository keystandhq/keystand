# Agent sign-in

Status: decided 2026-12-06, not built. Build it in the Deno engine after the switch to Deno (`docs/deno-build.md`).
Until then the site and onboarding copy ("Signed out of a site? Your agent can sign you in, or Keystand waits for
you") is slightly ahead of the product: the extension still detects login pages and waits.

## Decision

Signing in to an existing account is the agent's job. The agent never sees a password: Keystand only uses sign-in
routes that need none.

| Route | What Keystand does |
|---|---|
| "Sign in with Google / GitHub / Microsoft" | Clicks the provider button; in the provider's account chooser, picks the account this Chrome profile is signed in to (the profile email Keystand already reads). Proceeds only if the provider returns to the site without a new consent screen. |
| Email code or magic link | The existing `gmailCode` step reads the newest code from the profile's own Gmail search page; a magic link is opened only if it points at the recipe's `domains`. |
| Password already filled by Chrome | If Chrome's password manager has filled the form on its own, click the sign-in button. Keystand never types, reads or stores a password (extensions can't read saved passwords, by design). |
| Anything else | Wait for the human, as today: passkeys, authenticator-app 2FA codes, CAPTCHAs, SMS codes, unknown forms. |

## Stop lines (the human's, always)

- A **new** OAuth consent screen ("Allow X to access your Google account", scopes listed): that's signing up or
  connecting, not signing in. Stop. (CLAUDE.md: ask before approving an OAuth connection.)
- Terms acceptance, account creation, plan or billing pages.
- An account chooser where the profile's account isn't listed, or several accounts match: never guess.
- Any page off the recipe's `domains` other than the provider's own sign-in pages.

## Recipe and engine

- Recipe field `signIn` (optional): `{ "sso": ["google", "github"], "emailCode": { "from": "…" } }`. Without it, the
  engine tries the generic routes above in that order and stops at the first unknown.
- The login detector stays as it is (CLAUDE.md "Login detection"); a detected login page now tries `signIn` first,
  then waits.
- Provider pages (accounts.google.com, github.com/login, login.microsoftonline.com) are exempt from the domain guard
  only for the chooser click; nothing else is clicked there.
- Every sign-in attempt is logged in the run as `signin: <route> ok|stopped (<reason>)`, never with page text.

## Tests

Fixture pages for: a provider chooser with the profile account (click), with two accounts (stop), a new-consent
screen (stop), a Chrome-filled password form (click), an empty password form (wait), a magic link off-domain
(refuse).
