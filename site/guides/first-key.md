---
title: "Get your first key"
nav: "Your first key"
order: 1
desc: "From a fresh install to a working API key in your project, without copying it by hand. What Keystand does at each step, and what to do when it stops."
lede: "Pick a site you're already signed in to in Chrome. One command later, its key is in your project's `.env` (or your vault) and your code can read it. You never copy it, and neither does your agent."
---

## Before you start

You need the helper running and the Chrome extension paired. The [Quickstart](/docs/) covers both. Check with:

```
keystand doctor
```

Every line should say `ok`. Anything else comes with the one thing to do next.

## 1. Sign in to the site in Chrome

Keystand works in your real browser, where you are already signed in. Open the site (say [Groq](/keys/groq/)) in the
Chrome profile where the extension lives and make sure you're signed in. Keystand never types a password.

## 2. See what will happen

From your project folder:

```
keystand get groq --dry-run
```

This shows the recipe it would run, the Chrome profile it would use, the stores the key would go to and whether a key
could be reused. It changes nothing.

## 3. Get the key

```
keystand get groq
```

Keystand opens the site's keys page in a tab of its own, creates a key and reads it straight into your stores. The
terminal shows only the variable name (`GROQ_API_KEY`), a short hint and where the key went.

By default the key goes to the project's `.env` (created 0600 and kept out of git) plus a recovery copy in the macOS
Keychain or the Linux keyring. To send it somewhere else, add `--to` (see [Use a vault](/docs/guides/vaults/)).

## 4. Run it again

```
keystand get groq
```

This time nothing is created. Keystand finds the key it made, checks it still works and reuses it. That's the point: an
agent can call `get` whenever it needs a key, and you don't end up with a dozen keys on the site.

> To get a second key on purpose, add `--new` or give it a name with `--label`. Both create a real key on your account,
> so an agent should ask you first.

## When it stops

Keystand stops and says why rather than guessing. The exit code tells a script what happened:

| Exit | What it means                                 | What to do                                                                                                                                       |
| ---- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | The key is in place.                          | Run your code.                                                                                                                                   |
| 2    | A person is needed.                           | Do what the message says: sign in, unlock your vault, pick one of several keys, or finish by hand in the popup. Then run the same command again. |
| 3    | The key works, but some stores didn't get it. | `keystand sync` retries them.                                                                                                                    |
| 1    | Error.                                        | Read the message. If it includes a "Report broken" link, the site's page probably changed.                                                       |

**Finish by hand.** If a run fails after the create click, a key may already exist on the site, so Keystand never clicks
again. The Keystand popup shows a paste box instead: copy the key from the site's page into it. It goes straight to your
stores, never through the terminal or chat.

## See what Keystand knows

```
keystand list
keystand where <id>
keystand check
```

[`list`](cmd:list) shows every key with its id, label, site and where it lives. [`where`](cmd:where) shows every copy of
one key. [`check`](cmd:check) asks each site whether its keys still work. None of them ever prints a key.

## Next

- Keys for a whole repo at once: [`keystand init` and `keystand up`](cmd:init).
- Your agent runs `get` by itself: [Use Keystand from an agent](/docs/agents/).
- Replace or remove a key: [Rotate and revoke safely](/docs/guides/rotate-revoke/).
