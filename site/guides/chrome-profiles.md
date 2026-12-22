---
title: "Several Chrome profiles"
nav: "Several Chrome profiles"
order: 3
desc: "Run Keystand in a work and a personal Chrome profile: pair each one, see which profile is signed in where, choose when two are, and give each profile its own sign-in settings."
lede: "Many people keep work and personal accounts in separate Chrome profiles. Keystand can run in each one, sends every job to the profile signed in to that site, and asks you when it can't tell."
---

## 1. Pair each profile

Load the extension in each Chrome profile you want Keystand to use, then pair each copy with the helper. Each popup
shows its own 6-digit code:

```
keystand pair 123456
keystand pair 654321
keystand pair list
```

[`pair list`](cmd:pair) shows every paired profile and any waiting for a code. `keystand pair revoke PROFILE_EMAIL`
removes one.

## 2. See who is signed in where

```
keystand profiles
```

[`profiles`](cmd:profiles) lists the profiles Keystand has seen and, per site, which profile is signed in and as which
site login. Keystand learns this from every run. To check now:

```
keystand profiles scan
keystand profiles scan openai groq
```

A scan opens background tabs on each site's keys page, one profile and one site at a time. It creates nothing and clicks
nothing.

> The site login can differ from the Chrome profile: a work profile can be signed in to OpenRouter with a personal
> account. Keystand records the site login.

## 3. How a job picks a profile

Keystand never guesses. In order:

1. `--profile PROFILE_EMAIL` on the command (or the `KEYSTAND_PROFILE` variable).
2. `--account LOGIN` (on `get`, `up`, `rotate`): the one connected profile signed in to the site as that login.
3. A default you pinned with `keystand profiles set <site> <profile>`.
4. The one connected profile signed in to the site.
5. Only one profile connected: that one.

Two profiles signed in and nothing above to choose: `get` exits 2 and lists them as "profile (as site login)". Choose
and run again:

```
keystand get openai --account LOGIN
keystand profiles set openai PROFILE_EMAIL
```

`profiles set` is your call: it pins that profile for the site until you `profiles unset openai`. Drive commands
(`open`, `click`…) have no site to route by, so pass `--profile` when more than one profile is connected. `revoke`
prefers the profile that made the key.

## 4. Different sign-in settings per profile

The [sign-in settings](/docs/guides/agent-sign-in/) can differ by profile. Say the work profile should never sign up for
anything, while the personal one may open magic links:

```
keystand settings set sign_up off --profile WORK_EMAIL
keystand settings set magic_links on --profile PERSONAL_EMAIL
keystand settings --profile WORK_EMAIL
```

Tightening works anywhere. Loosening (the second line) asks for a typed `yes` at a terminal; your own agent may type it when you asked for the
change, after it explains what it allows. To make a
profile follow the global value again:

```
keystand settings unset sign_up --profile WORK_EMAIL
keystand settings unset sign_up --all-profiles
```

The profile must be one Keystand has seen (`keystand profiles`). `KEYSTAND_PROFILE` never chooses which profile's
settings change; only `--profile` does.

## Related

- The full routing rules: [Chrome profiles and accounts](/docs/concepts/profiles/).
- Every flag: [`keystand profiles`](cmd:profiles), [`keystand settings`](cmd:settings), [`keystand pair`](cmd:pair).
