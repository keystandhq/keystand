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
keygal get <site> --perm r2:read --scope bucket=media   # only a key recorded with these perms/scope, else a new one
keygal get <site> --label NAME        # the key with this name; none -> a new key with that name
keygal get <site> --id ID             # exactly this key (id or unique prefix); never makes a new one
keygal get <site> --account LOGIN     # use the Chrome profile signed in to the site as LOGIN (when several are)
keygal profiles [--json]              # Chrome profiles, and which site each is signed in to (and as whom)
keygal profiles scan [site...]        # re-check logins in every connected profile (creates nothing)
keygal get <site> --dry-run           # what would happen (recipe, Chrome profile, stores, reuse); acts on nothing
keygal init [path] [--yes] [--json]   # scan the repo: keys it needs, vault, run command; writes .keygal.json
keygal up [--dry-run] [--json] [--new]  # every key .keygal.json lists: reuse first, mint only what's missing
keygal list [--check] [--json] [--perm p] [--scope k=v] [--label 'glob']   # keys: id, label, site, stores, perms
keygal label <id> NEW                 # rename a key (ledger only; ask the user first)
keygal perms <key_id|site> [--json]   # what a key may do and is limited to (as recorded)
keygal check [<id>] [--json]          # is each key still valid? (the site's free check endpoint)
keygal where <id|label> [--json]      # everywhere a key is: stores, deploy secrets, local files (never values)
keygal where --repo [path] [--json]   # every key name a repo needs/has -> holder -> ledger key (certainty)
keygal rotate <id|label> --dry-run    # plan a rotation (show the user before rotating)
keygal rotate <id|label> [--json]     # new key everywhere the old one was; old one retires (ask first)
keygal rotate --finish [--json]       # revoke retired keys whose grace passed and that aren't used any more
keygal revoke <id> --yes [--dry-run]  # revoke on the website, then delete every stored copy (ask first)
keygal recipe list                    # sites KeyGal knows
keygal doctor                         # helper, extension, stores
```
Run `keygal serve` once in a terminal if the helper isn't running (`keygal doctor` says).

## Results (`--json`, schema `keygal.result/1`)
`{status, action, site, key_id, label, hint, var, delivered[], pending[], human, error, exit, perms, scope}`, plus
`candidates[]` when the request was ambiguous. Never contains the key.

| exit | status | what to do |
|---|---|---|
| 0 | ok | The key is in `var` (e.g. in `.env`). Use it through the environment. |
| 2 | needs_human | Tell the user `human.action` (log in to the site in Chrome, unlock a password manager, or **finish by hand in the KeyGal popup**: they paste the key there, not to you). Then run `human.then`. |
| 3 | partial | The key works but some stores are pending; tell the user, `keygal sync` retries. |
| 1 | error | Report `error`; if a `report` link is present, offer it to the user. |

## Choosing a key (several keys for one site)
1. `keygal list --json` (or `keygal list --label 'ci-*' --json`): each key's `id`, `label`, `site`, `account`, `perms`, `scope`.
2. Pick it: `keygal get <site> --label <label> --json` or `keygal get <site> --id <id> --json`.
3. Or describe it: `keygal get <site> --perm ... --scope ... --json`.
- If more than one live key matches, `get`/`up` exit 2 with `action: "ambiguous"` and `candidates`
  (`key_id`, `label`, `account`, `perms`, `scope`, `hint`). Choose with `--id` or `--label`, or narrow with
  `--perm`/`--scope`. If you can't tell which one the task needs, ask the user; never guess.
- `--id` never makes a key: missing/revoked/other site → exit 2; tell the user.
- `--label NAME` with no such key makes a new one named NAME (ask first, as for any new key). If a live key
  already has that name but doesn't fit `--perm`/`--scope`, it's exit 2 `label_taken`: ask the user.
- Labels: letters, digits, `.` `_` `-`; never a key or an email. `.keygal.json` sites may carry `"label"` or `"id"`.

## Which Chrome profile (several profiles, several site accounts)
KeyGal knows which Chrome profile is signed in to which site, and as which site login (`keygal profiles`).
- It picks the profile by itself when only one is signed in to the site (or the user saved a default). Don't pass `--profile` unless asked.
- If several profiles are signed in, `get`/`up` exit 2 (`needs_human`) and list them as `profile (as site login)`,
  also in `result.profiles[]`. Choose with `--account <site login>` (the login the *task* needs, e.g. the user's
  work account on that site) or `--profile <email>`. If you can't tell which one the task needs, ask the user; never guess.
- `keygal profiles --json` (`keygal.profiles/1`): `profiles[]` (`connected`, `firstSeen`) and `sites[]` (`site`, `profile`,
  `account`, `state`, `checkedAt`, `source`). Read it to pick an `--account`; it holds no keys or cookies.
- `keygal profiles scan [site...]` re-checks logins in every connected profile (opens background tabs, creates and clicks
  nothing, takes a while; ask first if there are many sites). Run it when the table is stale or a site is `unknown`.
- `keygal profiles set <site> <profile>` / `unset <site>` pin a default: the user's call, not yours.
- Nobody signed in: exit 2 asking the human to sign in to the site in Chrome. Relay it and stop.

## Keys with specific permissions (Cloudflare, Supabase, ... many keys per account)
- Ask for what the task needs: `keygal get cloudflare --perm r2:read --scope bucket=media --json`. Perms are short
  lowercase strings (`r2:read`, `zone:dns:edit`, `workers:deploy`, `admin`), comma-separated or repeated; scope is
  `name=value` (`bucket=media`, `project=acme`, `zone=example.com`). Ask for the least you need.
- KeyGal reuses only a key **recorded** with every requested perm (`r2:*` covers `r2:read`; `admin` and `*` cover
  only themselves) and every requested scope pair. Otherwise it makes a new key (ask the user first, as always) and
  `notes` say why ("2 cloudflare keys exist but none has r2:write on bucket=media").
- **Perms are what the user, the recipe or an import recorded. KeyGal does not verify them with the site.** If a
  call fails with a permission error, tell the user; don't assume the record is right, and don't edit perms to
  make a request match. Recording perms (`keygal perms <id> --set ...`) is the user's call.
- `keygal perms <site>` with several keys exits 2 and lists them: ask the user which key id they mean.
- In a repo, `.keygal.json` sites may list `"perms"` and `"scope"`; `keygal up` asks for them.

## Cloudflare tokens (real permissions, through Cloudflare's API)
1. `keygal perms --known cloudflare --json`: pick the least you need from `aliases[].perm` (e.g. `r2:read`,
   `dns:edit`, `workers:edit`) or `groups[].name` (exact Cloudflare names). Don't guess names.
2. `keygal get cloudflare --perm r2:edit --scope bucket=media --label <short-name> --json`. Scope:
   `account=<name|id>`, `zone=<domain>`, `bucket=<name>`, `ttl=90d` (default; `ttl=none` only if the user asks),
   `ip=<cidr>`. R2 via S3 SDKs: add `--format s3` (gives `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`).
3. Cloudflare's own grant is read back and recorded (`permsSource: "cloudflare-api"`), so `perms` in the result
   is what the token really has. If `notes` say it got less than asked, tell the user.
- `needs_human` with `then: keygal cloudflare setup`: KeyGal has no token creator yet; ask the user to run it
  (it uses their logged-in browser or asks them to paste a token into a hidden prompt, never into the chat).
- Never ask for `--label keygal-token-creator`: that is KeyGal's own token for making tokens.
- `keygal revoke <id> --yes` deletes the token at Cloudflare (ask first); `keygal perms <id> --verify` re-reads it.

## A whole repo (`keygal init`, `keygal up`)
- `keygal init --json` scans `.env.example`/`.env.sample`/`.env.template`/`.env.tpl`, `.env*` names (never
  values), code (`process.env.X`, `os.environ[...]`, `os.getenv`, `ENV[...]`, `std::env::var`, `os.Getenv`)
  and `${{ secrets.X }}` in workflows; maps names to recipes; picks a vault only if the user's global config
  enables it. Without a terminal it prints the plan and exits 2: show the user the summary and ask before
  re-running with `--yes` (which only adds to an existing `.keygal.json`).
- `keygal up --json` prints a list of `keygal.result/1` (one per site). Exit 0 all ok, 3 partial, 2 needs a
  human (relay each `human.action`), 1 error. Nothing is minted if any store isn't ready.
- Vaults deliver keys to the app, not KeyGal: start the app with the printed run command
  (`doppler run -- …`, `op run --env-file .env.tpl -- …`, or the framework's own `.env` loading).

## Where a key is, and rotating it
- `keygal where <id|label> --json` (`keygal.where/2`): `places[]` (`holder`, `name`, `where`, `certainty`:
  `fingerprint` | `digest` | `delivery` | `name+date` | `none`, `note`), `scan.hits[]` (`path`, `line`, `var`,
  `key_id`), `scan.unreadable[]`, `scan.findings[]`. Never values. Don't open the files it names to look at the
  key; tell the user where it is.
- `unreadable` with `couldn't read: grant access` means macOS privacy blocked the read: say so, don't report "no
  copies". `findings` "key in shell history" / "key in git history": relay the advice; the fix is rotating the key.
- `keygal where --repo --json`: `names{NAME: [{holder, key_id|null, certainty}]}`; `key_id: null` is an unknown
  copy (not a ledger key, or can't tell). `holders[]` says which holders were detected, listed or not set up.
- Rotating creates a key on the user's account and changes deploy secrets: **ask first**, and show the
  `--dry-run` plan. Then `keygal rotate <id> --json` (`keygal.rotate/1`): `new_key_id`, `written[]`, `failed[]`,
  `after[]` (what makes each place pick up the new value: `restart`, or `redeploy` with the exact `command`;
  relay those, don't run deploys yourself unless asked), `plan.unconfirmed[]` (left alone; only the user decides
  on `--include-unconfirmed`), `plan.manual[]` (copies to update by hand).
- Exit 0 ok; 2 needs a human (unconfirmed places, local copies, or at `--finish` the old key is still in use:
  relay it and point at `keygal where <id>`); 3 partial (`keygal rotate --resume`); 1 error (nothing changed).
- The old key keeps working for the grace period (default 3 days). `keygal rotate --finish` revokes it later.
  Never rotate `keygal-token-creator`.

## Typical flow
1. `keygal get openrouter --json` in the project folder.
2. If exit 0: run your code (`python app.py` with `.env` loaded by the app, or `dotenv run -- ...`).
3. If exit 2: relay `human.action` to the user, wait for them, then re-run the same command.
