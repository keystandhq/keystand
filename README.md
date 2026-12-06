# Keyrack (agent keychain prototype)


**Get your keys in one tap.**

> Formerly "Keysmith" (renamed 2026-12-03: name taken on npm/PyPI), then "KeyGal" (renamed 2026-12-05, see below). Moved out of `personal/solo-ideas/five-k/agent-keychain`.
Started 2026-12-03.

> **Keystand (2026-12-06):** the Deno/TypeScript build (formerly `keyrack-next`) is now called **Keystand**, command `keystand`. It runs next to this Python `keyrack` and shares its data (`~/.keyrack`, `.keyrack.json`, the ledger and the `keyrack.*` JSON schemas), so you can use either for a week. Env vars: `KEYSTAND_*` are read first, then `KEYRACK_*`. Agent skill: `skills/keystand/SKILL.md` (`keystand skill-md`); MCP: `claude mcp add keystand -- keystand mcp`.

### Renamed from KeyGal (2026-12-05)

Keyrack was called KeyGal, and "stores" were called "sinks". An existing install keeps working:

- **Command:** `keyrack`. `keygal` is a symlink to it and behaves identically; `keyrack sinks` still runs `keyrack stores`.
- **Data:** the first run moves `~/.keygal` to `~/.keyrack` (one rename, nothing copied) and leaves a symlink `~/.keygal -> .keyrack`.
- **Env vars:** `KEYRACK_*`; the old `KEYGAL_*` (`KEYGAL_PROFILE`, `KEYGAL_DEV`, `KEYGAL_FEED_URL`, `KEYGAL_LIVE`, …) still work.
- **Keychain:** new keys go under service `keyrack`. Keys made before stay under `keygal` and are still read and deleted there (they aren't moved). The fingerprint salt stays the same: the old `keygal-fingerprint` item is read and copied to `keyrack-fingerprint`.
- **Other stores** (1Password, Bitwarden, AWS, GCP, Azure, Vault, pass, secret-tool, Infisical): items keep their `keygal/<site>/<id>` names, `keygal` tags and fields and the default `KeyGal` vault/folder, so existing items are still found. Renaming those needs a migration in every store and isn't part of this change.
- **Files:** `.keyrack.json` (an old `.keygal.json` is read until `keyrack init` writes the new one); `config.json` `"stores"` / `"store_options"` (old `"sinks"` / `"sink_options"` are read); ledger pointers `store` (old `sink` fields are read forever).
- **Extension ↔ helper:** headers `X-Keyrack`, `X-Keyrack-Profile`, `X-Keyrack-Engine`; the helper also accepts the old `X-KeyGal*` ones, and the CLI sends both, so the order you restart/reload in doesn't matter. Same port (8799).
- **JSON:** schema names are `keyrack.*` (e.g. `keyrack.result/1`); a `keygal.*` name is still accepted where Keyrack reads one (sites.json). Result fields that named a sink (`sink`) now say `store`.
- **Feed:** `https://indraneelk.github.io/keyrack-recipes/` (the maintainer has to create or rename the `keygal-recipes` Pages repo; signing keys are unchanged).

**Problem:** every service an agent uses (Virlo, Mobbin, …) means: sign up → find developer settings → create key → copy → paste into the agent's `.env`. This doesn't scale, and nothing on the market creates keys for you (see "Landscape" below).

**Idea:** a browser extension that uses your already-logged-in browser to create the key, then a local helper puts it where the agent needs it. Each site's flow is **learned once** (you demonstrate it), saved as a recipe, and can then be replayed by any agent and **shared** with other people.

```
agent ──`keyrack get virlo`──▶ helper (127.0.0.1:8799) ◀──long-poll── Chrome extension
                                   │                                   replays recipe in your session
                                   ▼                                   (pauses for you if it hits a login page)
                         writes VIRLO_API_KEY to .env (chmod 600, key never printed)
```

## Set up (5 min)

1. `./keyrack serve` in a terminal and leave it running.
2. Chrome 137 or newer → `chrome://extensions` → Developer mode → **Load unpacked** → pick `extension/`. (After pulling changes, `./keyrack reload`; an older loaded copy is refused with "update the Keyrack extension".)
3. Teach a site: log in to it, open its dashboard, click the Keyrack icon → **Learn on this tab**, make an API key the normal way (click Copy if there is one), then **Save recipe**.
4. From any project: `/path/to/keyrack get virlo --env .env`.
5. Optional: `keyrack stores` shows which secret stores (1Password, Bitwarden, Doppler, Vault, …) are ready; `keyrack get virlo --to env,op` also files the key in 1Password. `keyrack doctor` checks the whole setup.

Needs Python 3.9+ (stock macOS `python3` works) and nothing else.

## Files

- `extension/recorder.js`: learn mode. Records clicks and form fills, and spots the new key as it appears on the page or on the clipboard.
- `extension/clipboard-hook.js`: catches keys exposed only through a "Copy" button.
- `extension/background.js`: replays recipes, waits for a human at login and re-auth pages, and takes jobs from the helper.
- `extension/engine.js`: the functions that run in the page (click/fill/select, read the key, list key rows); Node-testable.
- `extension/net-hook.js`: reads a new key from the site's create response (OpenRouter-style sites that never show it whole), only while a run has armed it for that tab.
- `extension/feed.js`: fetches and verifies the signed recipe feed. `extension/scrub.js`: the share scrubber.
- `keyrack`: local helper and CLI (Python standard library only; uses `cryptography` if installed).
- `recipes/*.json`: the first-party recipe library (CC-BY-4.0), published as a signed feed.
- `tools/`: signing, verification, schema/PII checks and the nightly canary. `tests/`: unit tests and `tests/recordings/` (sanitized page/response replays).
- `skills/keyrack/SKILL.md`: the agent skill (`keyrack skill-md` prints it; `npx skills add indraneelk/keyrack` will find it).

## Where keys go (stores)

By default a key goes to the project's `.env` (0600, gitignored) and the **recovery store** (macOS Keychain; `secret-tool` on Linux), exactly as before. You can add or swap destinations:

```
keyrack stores                          # installed / ready / next step, per store
keyrack get tavily --to env,op         # .env + 1Password (vault "Keyrack"; op:vault=Work to pick another)
keyrack get openai --to gh-secret:repo=me/app --json   # also a GitHub Actions secret; JSON result for agents
keyrack sync                           # retry anything that failed (e.g. 1Password was locked)
keyrack where <id>                     # where copies live (no values)
keyrack doctor
```

| Read-write (can also be a reuse source) | Write-only (push targets) | Detect only |
|---|---|---|
| `env`, `keychain`, `secret-tool`, `op` (1Password), `bw` (Bitwarden), `pass`, `doppler`, `vault` (HashiCorp/OpenBao KV v2), `infisical`, `aws-sm`, `gcp-sm`, `azure-kv` (experimental), `firebase` (Functions secrets), `railway` and `render` (experimental) | `gh-secret` (repo, environment or Dependabot secrets), `vercel`, `wrangler` (Cloudflare Workers), `fly`, `supabase` (Edge Function secrets), `netlify` and `latchkey` (experimental, opt-in: they take the key on their command line, so only with `"allow_argv_secrets": true`) | `authsome`, `onecli` (`keyrack stores` says how they pick keys up) |

- **Reuse first:** `get` reuses a working key from the ledger, or finds a Keyrack-tagged one in a configured vault (`reuse_from`) and adopts it, before minting.
- **Before minting** it checks every destination is unlocked and a recovery store exists; otherwise it stops and says what to do (exit 2). The key goes to the recovery store first, then everywhere else; a failed destination is retried by `keyrack sync` (exit 3). A mint is never retried by itself.
- **Revoke** deletes the key on the site first, then every copy Keyrack made (only items it tagged, a `.env` line only if it still holds that key).
- **Config:** `~/.keyrack/config.json` decides which stores exist and their settings (vaults, endpoints, which auth variables to forward). A project's `.keyrack.json` can only pick among those and make things stricter, so a cloned repo can't redirect your keys. Format and rules: CLAUDE.md "Stores".

```json
{ "default": ["env", "op"],
  "stores": { "op": { "vault": "Keyrack" }, "gh-secret": { "repo": "me/app" } },
  "sites": { "openai": { "stores": ["env", "op", "gh-secret"] } } }
```

Agents: `keyrack get <site> --json` returns `{status, key_id, delivered, pending, human: {who, action}}` and never the key. Exit codes: 0 ok, 2 a human must act, 3 delivered partly (`keyrack sync`), 1 error.

## A whole repo: `keyrack init` and `keyrack up`

```
keyrack init            # scan this repo (git root): keys it needs, where they'd go, how the app gets them
keyrack init --yes      # write .keyrack.json without asking (only adds to an existing file)
keyrack up              # get every key .keyrack.json lists: reuse first, mint only what's missing
keyrack up --dry-run    # what each get would do; contacts nothing
```

`init` reads env templates (`.env.example`, `.env.sample`, `.env.template`, `.env.tpl`), the *names* in any
`.env*` file (never the values), code references (`process.env.X`, `import.meta.env.X`, `os.environ[...]`,
`os.getenv`, `ENV[...]`, `std::env::var`, `os.Getenv`) and `${{ secrets.X }}` in `.github/workflows`, and
maps each name to a recipe (`envVar`, plus a recipe's `envAliases`). Names that look like keys but have no
recipe are listed, not written. Vault hints: `doppler.yaml` → doppler, `.infisical.json` → infisical, `op://`
references → 1Password, `fly.toml`, `wrangler.toml`/`.jsonc`, `.vercel/` → deploy targets, workflow secrets →
`gh-secret` (repo from the GitHub `origin`). A hinted store is written only if your **global** config enables it;
otherwise init says what to enable or set up. Nothing detected: `.env` + recovery store, as before. It shows
a summary (or a diff of an existing `.keyrack.json`), asks y/N (no terminal: prints and exits 2), offers to
add `.env` to `.gitignore`, and loads the result back through the normal config checks.

`up` runs `get` for each site in order: a reuse-only pass first (ledger, then vault find), then **one**
readiness check of every target store across all sites (anything locked → exit 2, nothing minted), then the
mints. A site whose mint needs the browser or a login is reported as needs-human and the rest carry on.
Exit 0 all ok, 3 partial, 2 needs a human, 1 error; `--json` is a list of `keyrack.result/1`.

**Keyrack only places keys. Your vault delivers them to the app:** `doppler run -- npm run dev`,
`op run --env-file .env.tpl -- <cmd>` (point the `op://` references at the Keyrack items), `infisical run -- <cmd>`,
your framework's own `.env` loading (Next, Vite, python-dotenv, …), or GitHub Actions reading
`${{ secrets.NAME }}`. `init` and `up` both print the run command they'd use.

## Recipe format

```json
{
  "site": "virlo",
  "domains": ["virlo.ai"],
  "envVar": "VIRLO_API_KEY",
  "startUrl": "https://dev.virlo.ai/dashboard",
  "keysPage": "https://dev.virlo.ai/dashboard/api-keys",
  "steps": [
    { "action": "click", "text": "API Keys" },
    { "action": "click", "text": "Generate Key" },
    { "action": "fill", "selector": "input[placeholder^=\"e.g. Production\"]", "value": "{label}" },
    { "action": "click", "text": "Generate Key", "mints": true },
    { "action": "readKey", "prefix": "virlo_tkn_" },
    { "action": "click", "text": "I've saved my key" }
  ],
  "check": { "url": "https://api.virlo.ai/v1/account/balance", "header": "Authorization", "value": "Bearer {key}" },
  "revoke": { "rowButton": "Revoke key", "nativeConfirm": "revoke this API key" },
  "learnedBy": "agent",
  "verified": { "level": "lifecycle", "at": "2026-12-03" }
}
```

- Clicks match by selector first, then by visible text, so recipes survive small UI changes. Engine 3 (2026-12-04, ideas from Latchkey; `docs/latchkey-adoption-plan.md`) adds:
  - `text` as a list of alternatives, `textRe` (anchored, case-insensitive, lint-checked), `pick: "first"|"last"|N`, a `select` step for native dropdowns, and `{date+N}` fills;
  - `expect: "<selector>"` on a click: re-click until it appears (a `mints` click only if *nothing* changed, not even a request);
  - `readKey {from: "response", urlPrefix, prefix}`: take the key from the create request's response instead of the page;
  - `loginCookie` (login = the session cookie exists; presence only, optional `cookies` permission), `reauthPatterns` ("confirm your password" screens wait for you like logins), `expiry {days}` (the ledger's `validUntil`).
  - Lint warns when a recipe picks "no expiration" or "no limit".
- A recipe only ever acts on its own `domains`, and the key check only goes to them.
- `./keyrack recipe lint` checks the rules (see CONTRIBUTING.md); `schema/recipe.schema.json` is a reference.

## Recipes: where they come from

1. **Your own** (taught in the popup or drive mode; `~/.keyrack/recipes/`). Always used first. `keyrack recipe rm <site>` drops yours.
2. **The repo's `recipes/`** when `keyrack` runs from a git checkout (dev mode; `KEYRACK_DEV=0/1` to force).
3. **The signed feed** (`https://indraneelk.github.io/keyrack-recipes/v1/recipes.json`): only recipes the maintainer verified in their own account, signed with Ed25519 in CI, checked by both the helper and the extension against pinned keys, refused if older than the last one seen. A verified snapshot can ship inside the extension.

`keyrack recipe list` shows which copy wins for each site; `keyrack recipe show <site>` prints it.

**Status:** the feed code is built but switched off until the maintainer creates the signing key, the `keyrack-recipes` Pages repo and the CI secrets. Until then Keyrack uses your own and (in a checkout) the repo's recipes, exactly as before.

**Contributing:** share a recipe you taught (popup **Share** / `keyrack recipe submit`), report a broken one (popup **Report broken** / the link a failed `get` prints) or request a site. All three are prefilled GitHub issues; shares are leads that the maintainer re-verifies, and nothing submitted is signed as-is. See CONTRIBUTING.md.

## Tests

```
python3 -m unittest discover tests     # helper, lint, feed, signing, stores (fake CLIs; never real vaults)
node --test tests/                      # extension feed.js, scrub.js, and the engine against tests/recordings (mini DOM)
node --check extension/*.js && ./keyrack recipe lint
```

## Permissions and scope (many keys per site)

Cloudflare, Supabase and friends hand out many keys per account: an "R2 read" token for one bucket, an
admin token, a key for project A and another for project B. Keyrack records **what each key may do**
(`perms`) and **what it is limited to** (`scope`) in the ledger, and `get` can ask for exactly that:

```
keyrack import cloudflare --var CLOUDFLARE_API_TOKEN --perm r2:read --scope bucket=media   # a key you made yourself
keyrack perms 3f9c2a1b7d40                       # show what's recorded
keyrack perms 3f9c --add r2:write --scope account=main     # edit (also --set p1,p2, --rm p, --unscope k)
keyrack perms cloudflare                         # several keys? it lists them and asks for the key id
keyrack get cloudflare --perm r2:read --scope bucket=media # reuse only a key recorded with that, else mint one
keyrack list --perm r2:read                      # filter; `keyrack list` shows perms on every row
```

```
$ keyrack list
3f9c2a1b7d40  cloudflare active   cfut_xxxx…xxxx  …  -> keychain,env  [r2:read,r2:write account=main,bucket=media]
8e01d4c2aa17  cloudflare active   cfut_xxxx…xxxx  …  -> keychain,op   [admin]
c55b0e9f1234  openai     active   sk-xxxx-xxxx…xxxx …  -> keychain,env  [perms ?]
```

- **These are what you (or the recipe, or an import) recorded. Keyrack does not check them with the site.**
  If you change a token's permissions on the site, change them here with `keyrack perms`.
- Perms are short lowercase strings (`a-z 0-9 : . _ * -`, ≤ 64 chars, ≤ 32 per key), e.g. `r2:read`,
  `zone:dns:edit`, `workers:deploy`, `admin`. Scope is `name=value` pairs (≤ 12), e.g. `bucket=media`,
  `project=myapp`, `zone=example.com`, `account=main`. Values must be names or short ids: anything that looks
  like a key, token or email is refused (use `account=main`, not a 32-character account id).
- Matching: a key qualifies when its perms grant **every** requested perm and its scope has **every** requested
  `name=value`. Equal strings match; a `*` segment matches one segment of the same shape (`r2:*` grants `r2:read`,
  not `r2:bucket:read`). `*` and `admin` grant only themselves: no implied hierarchy. A scope value `*` on the key
  matches any requested value. A key with nothing recorded (`perms ?`) never satisfies a request.
- No matching key → `get` mints a new one (recorded with what you asked for) and says why, e.g.
  `2 cloudflare keys exist but none has r2:write on bucket=media`; with no browser it's exit 2 with that reason.
  If the recipe declares the `perms` its keys get and they don't cover the request, Keyrack won't mint: it tells
  you to create the key on the site and `keyrack import` it. Without `--perm`/`--scope`, `get` works as before.
- `.keyrack.json` sites may carry them for `keyrack up`: `"sites": {"cloudflare": {"perms": ["r2:read"], "scope": {"bucket": "media"}}}`.
- **Another machine:** 1Password, Bitwarden (custom field), Vault (`custom_metadata`), Infisical (`secretMetadata`),
  AWS Secrets Manager (tag) and Google Secret Manager (labels, base32-encoded) also store `keyrack_perms`, so a key
  adopted from them (`reuse_from`) keeps its perms. Other stores (Keychain, secret-tool, pass, Doppler, Azure)
  don't, and an adopted key's perms are unknown until you set them. Stores keep what was recorded when the key
  was stored; `keyrack perms` edits only the ledger.
- `--json` outputs (`get`: `keyrack.result/1`, `list`, `where`, `perms`) carry `perms` and `scope` (`null` = never recorded).

## Cloudflare tokens with permissions

Cloudflare tokens are made through Cloudflare's own API, not the dashboard form, so they really have the
permissions you ask for (`kgstores/cloudflare.py`).

```
keyrack cloudflare setup [--paste] [--account <id>]   # once: Keyrack's token creator (see below)
keyrack perms --known cloudflare [--json]           # what you can ask for: aliases + every live permission group
keyrack get cloudflare --perm r2:edit --scope bucket=media --label media-uploader [--json]
keyrack get cloudflare --perm dns:edit --scope zone=example.com,ttl=30d,ip=203.0.113.7
keyrack get cloudflare --perm "Workers R2 Storage Read" --format s3   # R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY
keyrack perms <id> --verify                         # re-read what Cloudflare grants the token now
keyrack check [<id>]                                # GET /user/tokens/verify with the token itself
keyrack revoke <id> --yes                           # DELETE /user/tokens/{id}, then every stored copy
```

- **The token creator.** Creating tokens needs a token with User > API Tokens > Edit. `keyrack cloudflare
  setup` first makes one in the browser (`recipes/cloudflare.json`: the dashboard's "Create additional
  tokens" template, i.e. `keyrack get cloudflare --label keyrack-token-creator`); if that fails, or with
  `--paste`, it prints the steps and reads the token from a hidden prompt (or stdin), verifies it with
  `/user/tokens/verify` and checks it can list permission groups. It is stored in the recovery store
  (Keychain) and tracked in the ledger as site `cloudflare`, label `keyrack-token-creator`, perms
  `api_tokens:edit`. Every other `get cloudflare` goes to the API path, so the creator is only ever handed out
  by `--label keyrack-token-creator` or `--id`. Recommended additions to it: Account Settings Read (so
  `account=<name>` works and a single account is found) and Zone Read (so `zone=<domain>` works); without them
  pass ids (`account=<id>`, `zone=<zone id>`; `wrangler whoami` shows the account id).
- **Perms.** Aliases `<resource>:read|edit` (`:write` is the same as `:edit`): `account`, `analytics`,
  `cache:purge`, `d1`, `dns`, `kv`, `pages`, `queues`, `r2`, `r2-objects`, `ssl`, `workers`, `workers-routes`,
  `workers-ai`, `zone`, `zone-settings`, ... or the exact Cloudflare name (`"Workers R2 Storage Write"`), or
  `cf:<slug>`. The list is fetched live with the creator and cached in `~/.keyrack/cloudflare.json` (names, ids
  and scopes only) for 7 days. Unknown names are an error with close matches. User-level groups are refused.
- **Scope.** `account=<name|id>` (default: the only account; several = refuse), `zone=<domain|id>` (else all
  zones in the account), `bucket=<name>` (+ `jurisdiction=eu|fedramp`; maps `r2:read/edit` to the
  bucket-item groups `r2-objects:read/edit`, as Cloudflare scopes only those per bucket:
  `com.cloudflare.edge.r2.bucket.<account>_<jurisdiction>_<bucket>`), `ttl=90d|12h|none` (default 90 days;
  a token that never expires only with `ttl=none`), `ip=<cidr>` (repeatable; `condition.request.ip.in`).
- **Recorded.** After creating, Keyrack reads the token back (`GET /user/tokens/{id}`) and records what
  Cloudflare granted: canonical `perms`, `scope` (`account=<first 8 hex of the id>`, `zone=<domain>`,
  `bucket`), `permsSource: "cloudflare-api"`, `validUntil`, and `cloudflare: {tokenId, accountId, zoneId,
  policies (group names + resource keys), ip, expiresOn}`. No values. Less than asked → a note says what's
  missing. Reuse works as for any key: a live token recorded with every perm and scope pair is reused
  (after `/user/tokens/verify`); several matching → Keyrack asks which (`--id`/`--label`).
- **R2 S3 credentials** (`--format s3` or `--scope s3=true`): Cloudflare documents Access Key ID = the token
  id and Secret Access Key = SHA-256 hex of the token value. The token goes only to the recovery store; the
  two values are delivered as `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` (`--var ID_VAR,SECRET_VAR` to rename)
  and recorded as two ledger entries linked by `derivedFrom` (no perms, so they're never reused as a token).
  Revoking the token removes them too.
- **Security.** HTTPS to `api.cloudflare.com/client/v4` only, no redirects, no env proxies, 20 s timeouts.
  The creator token is read from the recovery store into memory and only ever sent in the Authorization
  header; errors are redacted. Recipes may say `"apiMint": "cloudflare"` to route perm requests to this module.

## Chrome profiles

Load Keyrack in each Chrome profile you use. Each copy tells the helper its Chrome profile (the Google account
it is signed in to), and Keyrack tracks which profile is signed in to which **site**, and as which **site
account** (the login on the site, which can differ from the Chrome profile).

```
keyrack profiles                      # profiles, and a table: site, profile, site account, state, checked, source
keyrack profiles --json               # the same for agents (keyrack.profiles/1; no keys, no cookies)
keyrack profiles scan [site...]       # ask each connected profile which sites it is signed in to
keyrack profiles set openai me@work.example.com   # always use this profile for a site (manual)
keyrack profiles unset openai
keyrack get openai --account me@home.example.com  # the profile signed in to openai as that login
```

- **Scan** is read-only: for each profile and site, one at a time, the extension checks the recipe's `loginCookie`
  (presence only, never the value) or opens the keys page in a background tab and sees whether it lands on a login
  page, reads the site account if the recipe says how, closes the tab, and moves on (30 s limit per site). It
  creates nothing and clicks nothing. Results go to `~/.keyrack/sites.json`. Sites with neither a cookie nor a clear
  keys page can come back `unknown`.
- **Routing** never guesses. Order: `--profile`; `--account` (the one profile signed in as that login); the
  hand-written `~/.keyrack/profiles.json` (`{site: profile}`, set with `profiles set`; scans never touch it); the
  one profile signed in to the site; a single connected profile. If several are signed in, `get`/`up` exit 2 and
  list them with their site accounts and the three ways to choose. If none is signed in you get the usual
  "sign in" step, naming the profiles.
- **Learning**: every mint and revoke records the profile and account; a run that ends at a login page marks that
  profile signed-out; a profile seen for the first time is listed with first/last seen.
- Needs extension engine 5 for `scan` (reload the extension; older ones still work for everything else).

## Choosing a key (names, ids, ambiguity)

Every key has an `id` (12 hex characters) and may have a `label` (its name). When several keys could serve a
request, Keyrack never picks one silently.

```
keyrack list                                  # id, then label, then site, status, hint, account, stores, perms
keyrack list --label 'ci-*' --json            # glob on labels
keyrack get openrouter --label ci-runner      # the live key named ci-runner; none -> make one with that name
keyrack get openrouter --id 3f9c              # exactly that key (id or unique prefix); never makes a new one
keyrack get cloudflare --perm r2:read --scope bucket=media   # or describe it; reused only if exactly one matches
keyrack label 3f9c prod                       # rename a key (ledger only)
```

- **Ambiguity:** if `get` (or `up`) would reuse a key and more than one live key matches the filters, it exits 2,
  lists the candidates (id, label, account, perms, scope, hint; never values) and says how to choose. With
  `--json` they are in `candidates` (`action: "ambiguous"`). Exactly one match: reused as before.
- **`--label NAME`:** reuses the live key with that label (perms/scope filters still apply). If there is none, a
  new key is made and gets that name on the site and in the ledger. A label held only by a revoked key or a key of
  another site doesn't count. If a live key of that site already has it but doesn't match your `--perm`/`--scope`
  (or you passed `--new`), `get` stops with exit 2 (`label_taken`) rather than make a second key with the same name.
- **`--id ID`:** the key with that id or unique prefix. Missing, revoked, invalid, another site's key, or lacking
  the requested perms: exit 2 with the reason. It never mints and never adopts.
- **Labels:** letters, digits, `.` `_` `-`, up to 128 characters, starting with a letter or digit. A new label
  (rename, `--label` that mints, `import --label`) must not look like a key or contain `@`. Unique per site and
  account among live keys. Keys made without `--label` get `keyrack-<project>-<date>`; you can still pick them by it.
- **Renaming is ledger only.** No store keeps the label (stores carry id, site and perms only), so nothing else
  changes. The key keeps its old name on the website; the ledger remembers it as `siteLabel` (`list` shows
  "on site: …") and `match`/`revoke` still find the row by that name.
- `.keyrack.json` sites may carry `"label"` or `"id"` (not both) for `keyrack up`:
  `"sites": {"openrouter": {"label": "ci-runner"}}`.

## Where are my keys?

```
keyrack where <id|label> [--json]          # everywhere this key is
keyrack where --repo [path] [--json]       # every key name this repo needs or has, per store
keyrack where --backfill                   # add fingerprints to older ledger keys (values read in memory)
```

- **Deliveries, checked live.** Every place Keyrack delivered the key (the ledger's pointers) is checked now:
  stores that can be read back (.env, Keychain, 1Password, Vault, Railway, Render, Firebase, ...) are read and
  hashed in memory (`fingerprint`); Supabase lists a digest Keyrack can recompute (`digest`, sha256 of the value,
  verified live); write-only places (GitHub, Vercel, Fly, Workers) are listed by name and their updated time is
  compared with Keyrack's write (`delivery`). A place that now holds another value, or is gone, says so.
- **Stores in the repo.** With `--repo`, Keyrack detects what the repo uses (`.env*`, docker-compose `env_file`,
  fly.toml, wrangler.toml, .vercel, supabase/, firebase.json, railway.json, render.yaml, netlify.toml, GitHub
  workflow, environment and Dependabot secrets, doppler.yaml, .infisical.json, op:// references, AWS SSM / Secrets
  Manager references as hints), lists each, and maps each name to a ledger key with a certainty: `fingerprint`,
  `digest`, `delivery`, `name+date` (no record, but written when the key was made), or `unknown copy`.
- **Local scan.** A fixed list of places (never the whole disk): the repo's files and its git history (pickaxe on
  the key's hint), shell history, shell rc files, `~/.npmrc`, `~/.netrc`, `~/.aws/*`, `~/.config` (3 levels) and
  similar, plus your own `"where": {"paths": [...], "exclude": [...]}` in `~/.keyrack/config.json`. Browser
  profiles, mail, messages, photos and key stores are never scanned. Candidates are narrowed by the hint, then
  **confirmed by hash**. The output is the path, line number, variable name and key id, never the matched text.
  A file macOS (or permissions) wouldn't let Keyrack read is reported as `couldn't read: grant access`, not as
  "no copies". A key in shell or git history is flagged with what to do about it.
- **Fingerprints.** Each key now has `fingerprint` in the ledger: HMAC-SHA256 with a random per-install salt kept
  in the Keychain (`keyrack-fingerprint`), so the fingerprint can't be used to test a guessed key without the salt.
  (Older rows also carry `sha256`, which still can; dropping it is a later migration.)
- Paths are output only. Nothing `where` finds is written to the ledger.

## Rotating keys

```
keyrack rotate <id|label> [--dry-run] [--grace 3d] [--include-unconfirmed] [--redeploy] [--json]
keyrack rotate --expiring 14d [--dry-run]  # every active key that expires within 14 days
keyrack rotate --finish                    # revoke old keys whose grace passed (safe to run nightly)
keyrack rotate --resume [id]               # continue an interrupted rotation
```

1. **Plan** with `where`: every place the key is, with its certainty. `--dry-run` prints it and stops.
2. **Mint** a new key with the same site, label, perms, scope and Chrome profile (Cloudflare tokens through
   Cloudflare's API with the same permissions and account/zone/bucket).
3. **Check** it with the site (the recipe's check endpoint; Cloudflare's verify).
4. **Write** it to every confirmed place (`fingerprint`, `digest`, `delivery`). `name+date` and unknown copies are
   listed and left alone unless you pass `--include-unconfirmed`. Copies in other files and shell history are
   listed for you to update by hand.
5. **Say what's next** for each place: nothing (Keychain, GitHub, Workers, Supabase), restart (`.env`, vaults), or a
   redeploy with the exact command (`fly secrets deploy -a APP`, `vercel deploy --prod`, `firebase deploy --only
   functions`, `railway redeploy`, Netlify, Render). Only `--redeploy` runs it, and only for Fly.
6. **Retire, don't revoke.** The old key is marked `retiring` for `--grace` (default 3 days). `rotate --finish`
   revokes it only after the grace period, and, where the site reports last use (Cloudflare `last_used_on`), only
   if it hasn't been used since the rotation. If it has, it stays and you're told to look with `keyrack where`.
   Where the site doesn't report use, it waits 7 days after the rotation (unless you set `--grace`), and it never
   revokes while places were left unconfirmed or for you to update by hand: it holds and tells you which.

Before anything is made, every store the rotation will write (and the Keychain) must be unlocked and signed in;
otherwise it stops with exit 2 and changes nothing.

If anything fails before the writes, nothing changes (the old key stays active; a new key that failed its check is
revoked, or kept as `orphan` and never reused). If a write fails, the result is `partial` (exit 3), the ledger
records which places have the new value, and `keyrack rotate --resume` (or `keyrack sync`) finishes. Exit codes: 0 ok,
2 needs a human (unconfirmed places or local copies left, or the old key is still in use), 3 partial, 1 error.

Verified end to end on 2026-12-05 with throwaway Cloudflare tokens: mint, rotate (`--grace 0`), `--finish`; both
tokens gone at Cloudflare (404), the token creator untouched.

Stores are reviewed Python in `kgstores/` (one class each: detect table, list, match, write, delete, what to do
after an update), never downloadable data, because they run commands with secrets. See `docs/stores-plan.md`.

## Ledger (memory)

- `~/.keyrack/ledger.json` (folder `700`, file `600`) has one entry per key: `id`, `site`, `status`, `label`, `account`, `hint`, `sha256`, `createdAt`, `source`, plus `pointers` (which stores hold a copy) and `pending` (work `keyrack sync` owes).
- **No file paths and no secrets.** The ledger must not be a map to keys. A project `.env` is recorded as a salted project id + variable name. `keyrack where <id>` lists the copies (see "Where are my keys?").
- Existing ledgers are migrated once (backup `ledger.json.v1.bak`); each key's Keychain item is adopted as a pointer.
- The recovery copy lives in the macOS Keychain (service `keyrack`, account `<site>:<id>`), written via `security -i` on stdin with the value hex-encoded, so it never appears in `ps` and any key format works.
- `keyrack get <site>` reuses the active key if exactly one matches and the recipe's free `check` endpoint accepts it (several: exit 2 with the candidates; see "Choosing a key"). Otherwise it runs the recipe, which creates a key labelled `keyrack-<project>-<date>`. A rejected key is marked `invalid`. `--new` forces a new key.
- It writes the `.env` (atomically, 0600) after making sure git ignores it; a `.env` tracked by git is refused.
- Each entry may carry `validUntil` (from the recipe's `expiry` or `{date+N}`) and `validity` (`valid|invalid|unknown`) + `checkedAt` from `keyrack check` / `keyrack list --check`. `keyrack list` flags keys expiring within 14 days.
- Optional `perms`, `scope`, `permsSource` (`recipe|user|import|site`) and `permsAt`: see "Permissions and scope" above. Older ledgers have none, which reads as unknown; nothing is migrated.
- Other commands: `list [--check] [--json] [--perm p] [--scope k=v] [--label glob]`, `label <id> NEW`, `check [<id>]`, `import [--label] [--perm] [--scope]`, `where`, `perms`. `get`, `revoke` and `recipe test` take `--dry-run` (diagnostic JSON, nothing done).

## Matching ledger keys to the site's rows (the site never shows the full key again)

- Each ledger entry gets a `siteRecord`: the site's masked text exactly as shown (`virlo_tkn_03uMJdsH••••`), the site's **internal key ID** if the page carries one (Virlo: a UUID React list key per row), the row text, `matchedBy` and `confidence`.
- **Certain:** a before/after diff at creation, where the one new row is ours.
- **Strong:** our full key fits only one row's mask, with at least 6 random characters visible.
- **Weak:** label only. **Ambiguous:** several rows fit. **Gone:** the ID has disappeared from the page.
- After the first match, the row is found by internal ID. Confidence never rises above how the key was first identified.
- "Last used" isn't relied on.

## Revoke

`keyrack revoke <id> --yes` only proceeds if confidence is certain or strong and the row's identity is known: the site's internal ID, or (when that ID is itself key-like, as on z.ai) a masked display only one row shows, or the recipe's `rowText` (our label plus the key's last few characters, as on OpenRouter). It clicks the button **inside the one row with that identity** (by label, or by `rowButtonSelector` for icon-only buttons), and checks the clicked row's masked text equals the ledger's. A dialog the recipe has no `confirmButton` for stops the run (`confirm-unhandled`). A native `confirm()` popup is answered OK only if its message contains the recipe's expected text. It then confirms the row is gone, marks the ledger `revoked` and deletes the Keychain item.

Tested 2026-12-03: both test keys were revoked, and Virlo's API returns 401 for each. The other three team keys were untouched.

## Breadth test (2026-12-03, unattended, stopped before creating keys)

| Site | Result | Steps | Notes |
|---|---|---|---|
| Virlo | Full: learn, replay, reuse, revoke | 6 | Masks the prefix plus 8 characters; native `confirm()` on revoke |
| Hugging Face | Learned up to the form | 3 | Settings → Access Tokens → Create (name + Read/Write/Fine-grained). Masks `hf_...xxxx` (last 4). Account shows as a username, not an email |
| Mobbin | No API keys exist | – | OAuth MCP only. The "connected apps" list is a lifecycle opportunity (track and disconnect) |
| LTX | Login wall | 1 | `console.ltx.io` has a separate login, and signing in accepts the API License Agreement. "Get API Key" opened a new tab (fixed: same-tab clicks) |
| OpenRouter | Not logged in | – | Login detected correctly |
| Groq | Not logged in | – | Login detected correctly |

Learnings to fix:
- The key detector flags model names as key-like (too broad without a prefix).
- The row detector treats "users..." as a mask, and over-expands the row when only one key exists.
- Account detection needs usernames, not only emails.
- Separate "app" and "console" logins are common (Virlo, LTX).

## Drive mode (an agent learns a site with no human demo)

`info`, `open <url> [--fresh]`, `look` (keys masked), `click "<text>"`, `fill <selector> <value>`, `readkey --prefix …`, `save <site>`, and `reload`. Learned this way, Virlo took six steps (see `recipes/virlo.json`).

## Security choices (prototype level)

- The helper binds to localhost only. It requires a custom `X-Keyrack` header and rejects any web origin. A website can't trigger it because a cross-origin custom header needs a CORS preflight, which the helper never approves.
- Only the CLI (no Origin header) can request keys. The extension can't request them, it can only answer.
- Keys go to `.env` with `0600` permissions and never appear on stdout or in the agent's transcript.
- Response reading (`net-hook.js`) is off until a run arms it for one tab and one URL prefix on the recipe's domains; it keeps only the longest key match and never logs or sends bodies.
- Secret stores are reached through built-in adapters only (no webhook/exec stores). Values go over stdin, an HTTP body or a deleted 0600 temp file, never argv; each tool runs with a minimal environment, no TTY and a timeout, and its output is redacted.
- The extension never stores keys. It never records password fields, and it never records a key as a typed value.
- Shared recipes are signed data, verified on both sides; no remote code. Recipes can't send keys or act outside their own domains.
- **Not yet done:** per-site host permissions (currently `<all_urls>`), a confirmation prompt per agent request, ledger/config integrity tags, and a Unix-socket/native-messaging channel for the helper.

## Where a human is still needed

Login or signup, 2FA, CAPTCHAs, paid-plan gates, and email verification. The extension pauses (badge shows LOGIN, or AUTH on a "confirm your password" screen) and continues once you're through.

If a run fails at or after the "create" click, a key may already exist, so Keyrack never retries by itself: `keyrack get` exits 2 with "finish by hand in the Keyrack popup", and the popup (badge KEY) shows the keys page link and a paste box. The pasted key is checked and stored exactly like an automated one.

## Landscape (checked 2026-12-03)

Nothing found that creates keys on arbitrary sites using your session.
- 1Password Agentic Autofill / Credential Broker: fills or stores keys you already have.
- Keyring: hands the agent your cookies instead of a key.
- BazaarLink, AnyAPI, AgentDoor: agent self-signup, but each vendor has to build it.
- Key wallet extensions: storage only.

## Virlo findings (from dev.virlo.ai/docs/authentication)

- Flow: sign up → **add funds** (keys need a balance) → API keys page → **Generate Key** → copy. The key is **shown only once**.
- Keys start with `virlo_tkn_`, which gives `readKey` a reliable prefix.
- **Cap of 10 active keys per team.** Making a new key on every request would hit this, so Keyrack should reuse the key already in `.env` and revoke old ones.
- Only team owners and admins can generate keys.
- Virlo also has an MCP server where Claude sign-in mints a team key automatically. That's the vendor-built OAuth path, exactly what long-tail sites lack.
- They publish `llms.txt` and `.md` versions of their docs for agents. **Learning lead:** read a site's `llms.txt` or auth docs to find the "get an API key" steps automatically, before any human demo.

## Next

- [ ] Learn Virlo for real (needs login), then Mobbin
- [ ] "Ask Claude to learn it": Claude in Chrome explores the site and writes the recipe, so no human demo is needed
- [ ] Self-healing: when a step fails, an LLM re-finds the button and updates the recipe (overlaps with api-breakage-fixer)
- [x] Signed recipe feed, "share", "report broken" and "request a site" (built 2026-12-04; needs the signing key and Pages repo to go live)
- [ ] Rotation and expiry detection
- [ ] Reuse the existing key when it's still valid, since a new key per call hits caps like Virlo's 10-key limit
- [ ] Docs-first learning: llms.txt → auth page → draft recipe
