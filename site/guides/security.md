---
title: "Security and trust"
nav: "Security and trust"
order: 12
desc: "What Keystand can and can't do with your keys and your browser, how recipes and releases are signed, and how to report a problem."
lede: "Keystand works in your logged-in browser and handles API keys, so the limits matter more than the features. Here they are in plain words."
---

## What it never does

- **It never shows an agent a key.** The key goes into the stores you chose. The agent gets the variable name, a short
  hint and where the key went. No command prints the value.
- **It never types, reads or stores a password.** Phone and text codes, passkeys, authenticator codes, CAPTCHAs and
  payment details always stay with you.
- **It never works outside a site's own addresses.** A recipe may act only on the domains it declares, and those must be
  on Keystand's reviewed list for that site.
- **It never creates a key twice by accident.** After the create click, a failed run is not retried. It asks you to
  finish by hand instead.
- **It never runs code from the internet.** Recipes are plain data that the extension reads. The extension talks only to
  Keystand on your own computer.

## What an independent review found

An independent review of Keystand's source code recommended it, with conditions. The one that matters most if you run
an AI agent: run that agent sandboxed. Keystand keeps key values out of the agent's view and out of its output, and its
approvals stop a web page, a recipe, an email or another account on the machine from saying yes for you. They are not a
wall between you and your own agent: an agent running as you can answer an approval as you, and can read a `.env` file
you can read. That is by design, and the
[invariants](https://github.com/keystandhq/keystand/blob/main/docs/invariants.md#what-the-approvals-are-for) say so in
full. So give the agent only the folders and commands it needs, and keep keys you want hidden from it in a vault rather
than the project's `.env`.

## What you control

Every approval is a setting: signing in, signing up, accepting terms, reading emailed sign-in codes, creating keys and
revoking them. The defaults are the careful ones, and only you can loosen them, at a terminal. If you ask your own agent
to set Keystand up, it explains each step first (what the yes turns on, what Keystand never does) and then answers for
you: its yes counts as yours, so only ask it to when you mean it. A setting changes who
agrees, not what is checked: the row, domain and one-create checks always run. See [settings](/docs/concepts/settings/).

## How recipes are trusted

Only recipes we verified and signed ship in the feed. A recipe someone shares is a lead: we re-run it in our own account
and sign it ourselves, never as submitted. Your copy checks the signature on every recipe update, and refuses an update
that is older than what it already has. We can also block a site remotely if it becomes unsafe.

## How releases are trusted

Each release carries a signed list of checksums. The signing key is kept offline and is never on GitHub. The install
script checks the signature before it reads the list, then the checksum, and installs nothing if either fails. Homebrew
pins each archive's checksum in the formula. The step-by-step check you can run by hand is in the
[security policy](https://github.com/keystandhq/keystand/blob/main/SECURITY.md#verifying-keystand).

## What leaves your computer

Keys go to your chosen stores and to the issuing site, to check that the key works. Anonymous usage data (what failed
and where, never a key, account or page text) can be seen with `keystand telemetry show` and turned off with
`keystand settings set anonymous_telemetry off`. Separately, we count which recipes are requested, even with telemetry
off, and we keep what you search for (no IP or id with either): [details](/docs/telemetry/).

## Report a problem

Please report security problems privately. See [Contact and support](/docs/guides/contact/).
