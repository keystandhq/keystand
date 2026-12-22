# Site access (`sites/access.json`)

For each site, one row: can Keystand do the whole job (sign in or sign up, create the key, check it, revoke it) with no
human, and if not, what the human has to do first. `keystand plan` reads it. `tools/access_check.ts`
(`deno task access`) validates it (quick tier, full tier, CI).

```json
{
  "version": 1,
  "sites": {
    "serper": {
      "endToEnd": "after-setup",
      "signIn": ["password"],
      "signUp": ["password"],
      "blockers": ["password-only", "captcha"],
      "humanSteps": ["Create a Serper account with email and password, then stay signed in"],
      "checked": [
        { "by": "public-page", "date": "2026-12-08", "result": "login: email + password, no provider buttons" }
      ]
    }
  }
}
```

| Field        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endToEnd`   | `yes`: no human step. `after-setup`: works end to end once the human does `humanSteps` one time (usually: make the account, stay signed in; Keystand then reuses the session). `no`: Keystand can't do it today (sign-ups closed, a CAPTCHA on every create, a card before any key, the site is down).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `signIn`     | How an existing account can sign in: `google`, `github`, `microsoft`, `email-code` (a code by email), `magic-link` (a sign-in link by email), `password`, `sso-enterprise` (company SAML/OIDC).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `signUp`     | What a new account can use (same words). Empty when sign-ups are closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `blockers`   | Why it isn't `yes`: `password-only` (no provider or emailed-code route), `captcha` (on the sign-up or create path), `phone` (SMS verification), `payment` (a card before a key works), `paid-plan` (keys only on a paid plan), `signups-closed`, `account-link-password` (the provider route asks for a password to link accounts), `cluster-or-project` (a resource such as a cluster must exist before a key), `popup` (sign-in only through a provider popup Keystand can't drive), `invite-only`, `region`, `manual-review` (the vendor approves accounts by hand), `passkey` (the sign-in route asks for a passkey, Touch ID or a security key; Keystand stops there and the human finishes, see [agent-sign-in](agent-sign-in.md)). |
| `humanSteps` | Short imperative lines for the human, in order. Empty when `endToEnd` is `yes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `checked`    | The evidence: `public-page` (login and sign-up pages loaded in a fresh headless browser, no cookies, nothing submitted), `docs` (the vendor's own help pages), `live-run` (a Keystand run in a real signed-in profile), `second-check` (an independent re-check by a second agent that did not see the first conclusion). Each has a date and a one-line factual result.                                                                                                                                                                                                                                                                                                                                                                  |

Agents never type passwords and never solve CAPTCHAs (CLAUDE.md, hard limits), so a password-only site is always a human
step: the human creates the account (Chrome can save the password, and Keystand may use a Chrome-filled password at
sign-in per [agent-sign-in](agent-sign-in.md)).

## Evidence rules (enforced by the checker)

- `password-only` needs three checks that agree: `public-page`, `docs` and `second-check`. If they disagree the site is
  not marked password-only; the disagreement is recorded in `checked` and `humanSteps` says what is actually needed.
- `signups-closed` and `captcha` need a `public-page` or `live-run` check that saw it (where it was seen goes in the
  result line).
- `yes` has no blockers and no human steps; `after-setup` and `no` always say what the human must do or why not.
- Every site in `sites/registry.json` has a row.
- No personal data: no email addresses, account names or any part of a key.

A row records what was seen on a date. Sites change their login pages; re-check before relying on an old row.
