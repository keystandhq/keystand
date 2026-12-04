---
name: keygal
description: Get, reuse, check and revoke API keys for websites through the user's own logged-in Chrome (KeyGal), without ever seeing the key. Use when a task needs an API key for a service (OpenAI, OpenRouter, Groq, Hugging Face, ...) or when keys need checking or revoking.
---

# KeyGal: API keys without seeing them

KeyGal creates API keys on websites in the user's own logged-in Chrome, remembers every key it made,
and puts each key straight into the user's stores (a project `.env`, the macOS Keychain, 1Password,
Doppler, ...). **You never see a key and must never ask for one.**

## Rules
- Never print, read, copy or paste a key. Don't `cat .env`, don't echo `$VAR`, don't ask the user to
  paste a key into the chat. Run your program with the variable already in its environment.
- Creating a key uses the user's account. Ask before `--new` or `revoke`, and before the first key for a site.
- When KeyGal says a human is needed, tell the user that step in plain words and stop. Don't work around it.

## Commands
```
keygal get <site> [--env .env] [--var NAME] [--to env,op:vault=Work] [--json]   # reuse a working key, else make one
keygal get <site> --dry-run           # what would happen (recipe, Chrome profile, stores, reuse); acts on nothing
keygal list [--check] [--json]        # keys KeyGal made: site, hint, where stored, expiry, last check
keygal check [<id>] [--json]          # is each key still valid? (the site's free check endpoint)
keygal where <id> [--json]            # where copies of a key live (names, never values)
keygal revoke <id> --yes [--dry-run]  # revoke on the website, then delete every stored copy (ask first)
keygal recipe list                    # sites KeyGal knows
keygal doctor                         # helper, extension, stores
```
Run `keygal serve` once in a terminal if the helper isn't running (`keygal doctor` says).

## Results (`--json`, schema `keygal.result/1`)
`{status, action, site, key_id, hint, var, delivered[], pending[], human, error, exit}`. Never contains the key.

| exit | status | what to do |
|---|---|---|
| 0 | ok | The key is in `var` (e.g. in `.env`). Use it through the environment. |
| 2 | needs_human | Tell the user `human.action` (log in to the site in Chrome, unlock a password manager, or **finish by hand in the KeyGal popup**: they paste the key there, not to you). Then run `human.then`. |
| 3 | partial | The key works but some stores are pending; tell the user, `keygal sync` retries. |
| 1 | error | Report `error`; if a `report` link is present, offer it to the user. |

## Typical flow
1. `keygal get openrouter --json` in the project folder.
2. If exit 0: run your code (`python app.py` with `.env` loaded by the app, or `dotenv run -- ...`).
3. If exit 2: relay `human.action` to the user, wait for them, then re-run the same command.
