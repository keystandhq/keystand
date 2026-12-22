---
title: "Let your agent sign in and sign up"
nav: "Agent sign-in"
order: 4
desc: "Which sign-in routes Keystand may use on its own (SSO, emailed codes, magic links), how to turn sign-up on, and the lines it never crosses."
lede: "When a key you asked for sits behind a sign-in page, Keystand can sign in for you, using only routes that need no password. CAPTCHAs, payments and phone checks always stay with you."
---

## What it can do by default

Out of the box Keystand may:

- click "Sign in with Google", "GitHub" or "Microsoft" when the site's recipe lists it, and pick the account this Chrome
  profile is signed in to in the provider's chooser;
- type the profile's email and an emailed verification code, read from the profile's own Gmail, from the sender the
  recipe names;
- click sign-in when Chrome's password manager has already filled the form by itself. Keystand never types, reads or
  stores a password.

Signing up for a new account, accepting terms and opening emailed magic links are off until you turn them on.

## See the settings

```
keystand settings
```

Each value is shown with where it came from: the default, your global config, a profile's own value, or the project.

{{include docs/agent-sign-in.md#Settings | table}}

## Setup turns them on

`keystand setup` asks once, and Enter (yes) turns sign-in, sign-up, accepting terms, emailed codes and magic links on
together: Keystand does the sign-up clicking for you, and stops only for passwords, CAPTCHAs, payment, phone codes,
passkeys and real personal data. Until you run it, none of that is on. If one was turned off later (or you want to put
one back), loosening a setting takes a typed `yes` at a terminal. The prompt says what it allows and for which profiles, and
only a typed `yes` applies it:

```
keystand settings set sign_up on
keystand settings set accept_terms on
keystand settings set magic_links on
```

`--json` and a script without a terminal are refused. If you ask your own agent to do it, it should first explain what
the setting allows, then type the `yes` for you: it is your hands, so its yes is yours. Tightening works anywhere, so an
agent may turn things off or narrow the providers:

```
keystand settings set sso_providers google
keystand settings set email_codes off
```

A project's `.keystand.json` can only tighten too: `{"policy": {"sign_up": false}}`.

## Per Chrome profile

Settings can differ by profile, so a work profile can stay strict while a personal one is looser:

```
keystand settings set sign_up off --profile WORK_EMAIL
keystand settings --profile WORK_EMAIL
keystand settings unset sign_up --profile WORK_EMAIL
```

See [Several Chrome profiles](/docs/guides/chrome-profiles/).

## The stop lines

Whatever the settings say, these stay with you. Keystand stops, focuses the window and waits:

{{include docs/agent-sign-in.md#Stop lines (the human's, always) | body}}

## What it leaves behind

Every attempt is recorded in the run as a fixed route and reason (`signin: sso ok`, `signin: magic-link stopped`), never
page text. Accepted terms and consents are added to the new key's history, so you can see what was agreed.

## Related

- The full design and the consent rules: [Settings: sign-in and approvals](/docs/concepts/settings/).
- Every flag: [`keystand settings`](cmd:settings).
