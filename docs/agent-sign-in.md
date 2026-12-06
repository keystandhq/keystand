# Agent sign-in

Status: decided 2026-12-06, not built. Build it in the Deno engine after the switch to Deno (`docs/deno-build.md`).
Until then the site and onboarding copy ("Signed out of a site? Your agent can sign you in, or Keystand waits for
you") is slightly ahead of the product: the extension still detects login pages and waits.

## Decision

Signing in, and signing up when there's no account yet, are the agent's job when they're needed for a key the
human asked for (sign-up added the same day). The agent never sees a password: Keystand only uses routes that need
none.

| Route | What Keystand does |
|---|---|
| "Sign in with Google / GitHub / Microsoft" | Clicks the provider button; in the provider's account chooser, picks the account this Chrome profile is signed in to (the profile email Keystand already reads). A consent screen is accepted only for basic identity (see below). |
| Email code or magic link | The existing `gmailCode` step reads the newest code from the profile's own Gmail search page; a magic link is opened only if it points at the recipe's `domains`. |
| Password already filled by Chrome | If Chrome's password manager has filled the form on its own, click the sign-in button. Keystand never types, reads or stores a password (extensions can't read saved passwords, by design). |
| Anything else | Wait for the human, as today: passkeys, authenticator-app 2FA codes, CAPTCHAs, SMS codes, unknown forms. |

## Allowed during sign-up

- "Sign up with Google / GitHub" and the provider's consent for **basic identity only** (name, email, profile).
- Accepting the site's terms of service. Each acceptance is recorded in the key's history (`terms accepted: <site>
  <date>`, with the terms URL, never page text), so the human can see what was agreed.
- Creating the account itself with the profile's email and an emailed verification code (`gmailCode`).

## Stop lines (the human's, always)

- CAPTCHAs of any kind: never solved, never bypassed.
- Phone or SMS verification, passkeys, authenticator-app codes.
- Payment details, plan upgrades, billing pages.
- A consent screen asking for more than basic identity (mail, drive, calendar, repository or org access, "act on your
  behalf").
- An account chooser where the profile's account isn't listed, or several accounts match: never guess.
- Any page off the recipe's `domains` other than the provider's own sign-in and consent pages.

## Recipe and engine

- Recipe field `signIn` (optional): `{ "sso": ["google", "github"], "emailCode": { "from": "…" } }`. Without it, the
  engine tries the generic routes above in that order and stops at the first unknown.
- The login detector stays as it is (CLAUDE.md "Login detection"); a detected login page now tries `signIn` first,
  then waits.
- Provider pages (accounts.google.com, github.com/login, login.microsoftonline.com) are exempt from the domain guard
  only for the chooser click; nothing else is clicked there.
- Every sign-in attempt is logged in the run as `signin: <route> ok|stopped (<reason>)`, never with page text.

## Tests

Fixture pages for: a provider chooser with the profile account (click), with two accounts (stop), a basic-identity
consent (accept, recorded), a broad-scope consent (stop), a terms checkbox (accept, recorded), a CAPTCHA (stop), a Chrome-filled password form (click), an empty password form (wait), a magic link off-domain
(refuse).
