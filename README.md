# Keystand (agent keychain prototype)


**Get your keys in one tap.**

**Is it safe?** Don't take our word for it: [AUDIT.md](AUDIT.md) tells you (or your AI agent) what to check, and
`deno task audit` prints the evidence.

> Formerly "Keysmith" (renamed 2026-12-03: name taken on npm/PyPI), then "KeyGal" (renamed 2026-12-05), then "Keyrack" (renamed to Keystand 2026-12-06, see below). Moved out of `personal/solo-ideas/five-k/agent-keychain`.
Started 2026-12-03.

> **One build.** Keystand is a Deno/TypeScript CLI and helper (`keystand`, `src/`) plus a Chrome extension. The
> original Python build (`keystand-py`, with `keyrack`/`keygal` symlinks) was removed on 2026-12-08; it lives only in
> the repository history. Everything it wrote (`~/.keystand`, `.keystand.json`, the ledger, the `keystand.*` JSON
> schemas) still reads. Agent skill: `skills/keystand/SKILL.md` (`keystand skill-md`); MCP:
> `claude mcp add keystand -- keystand mcp`.

### Renamed from Keyrack (2026-12-06)

Keyrack is now Keystand. An existing install keeps working, and every old name is still read:

- **Command:** `keystand`. The old `keystand-py`, `keyrack` and `keygal` commands went with the Python build (2026-12-08).
- **Data:** the first run moves `~/.keyrack` to `~/.keystand` (one rename, nothing copied) and leaves a symlink `~/.keyrack -> .keystand` (the `~/.keygal` chain keeps resolving). If both exist as real directories, `~/.keystand` is used and a warning is printed once. The SQLite ledger `keyrack.db` is renamed to `keystand.db` (with `-wal`/`-shm`) on open.
- **Project file:** `.keystand.json` is read first, then `.keyrack.json`, then `.keygal.json`; `init` writes `.keystand.json`.
- **Env vars:** `KEYSTAND_*` first, then `KEYRACK_*`, then `KEYGAL_*`.
- **Extension and helpers:** headers `X-Keystand*`, `X-Keyrack*` and `X-KeyGal*` are all accepted by the helpers; the CLIs and the extension send both new and old for one release, so the order you update in doesn't matter. The helper listens on 127.0.0.1:8798.
- **JSON:** schema names are `keystand.*` (e.g. `keystand.result/1`); `keyrack.*` and `keygal.*` names are still accepted wherever one is read. Recipe v2 step names and extras (`keystand.mint|fill|select|readKey|gmailCode`, field `keystand`) are accepted in both spellings; `recipe convert` writes the new ones.
- **Keychain / secret-tool:** new keys go under service `keystand`; reads, existence checks and deletes fall back to `keyrack`, then `keygal` (old items are never moved or written). The fingerprint salt item `keyrack-fingerprint` is read and copied to `keystand-fingerprint`.
- **Other stores** (1Password, Bitwarden, AWS, GCP, Azure, Vault, pass, Infisical): new items carry Keystand markers, tags and names; older items with `keyrack` or `keygal` markers are still found, adopted and deleted (an item is ours if it carries any of them plus the matching id).
- **1Password vault:** with no `stores.op.vault` set, new items go to a vault named `Keystand` if it exists, else to an existing `Keyrack` or `KeyGal` vault. `op` can't create vaults: with none of them, 1Password shows as not ready ("create a vault named Keystand, or set stores.op.vault"). Bitwarden creates its `Keystand` folder itself.
- **Restart running helpers after upgrading** (`keystand serve`): a helper started before the upgrade keeps its open SQLite handle on the old `keyrack.db` after the rename, and its old code writes the old names.
- **Feed:** `https://indraneelk.github.io/keystand-recipes/v1/recipes.json` (override `KEYSTAND_FEED_URL`; the maintainer has to create or rename the Pages repo; signing keys are unchanged). Issues go to `indraneelk/keystand`. Nightly canary: `com.keystand.canary`. Check requests send `User-Agent: keystand/0.2`.

### Renamed from KeyGal (2026-12-05)

Keyrack was called KeyGal, and "stores" were called "sinks". Those compatibility readers stay too:

- **Data:** `~/.keygal` -> `~/.keyrack` -> `~/.keystand` chain of symlinks resolves.
- **Env vars:** the old `KEYGAL_*` (`KEYGAL_PROFILE`, `KEYGAL_DEV`, `KEYGAL_FEED_URL`, `KEYGAL_LIVE`, ...) still work.
- **Keychain:** keys made under service `keygal` are still read and deleted there.
- **Other stores:** new items use Keystand markers, names (`keystand/<site>/<id>`) and the `Keystand` vault/folder; old ones with `keygal/<site>/<id>` names, `keygal` tags and fields, or in the old default `KeyGal` vault/folder, are still found.
- **Files:** an old `.keygal.json` is read; `config.json` `"stores"` / `"store_options"` (old `"sinks"` / `"sink_options"` are read); ledger pointers `store` (old `sink` fields are read forever).
- **JSON:** a `keygal.*` schema name is still accepted where Keystand reads one (sites.json). Result fields that named a sink (`sink`) now say `store`.

**Problem:** every service an agent uses (Virlo, Mobbin, …) means: sign up → find developer settings → create key → copy → paste into the agent's `.env`. This doesn't scale, and nothing on the market creates keys for you (see "Landscape" below).

**Idea:** a browser extension that uses your already-logged-in browser to create the key, then a local helper puts it where the agent needs it. Each site's flow is **learned once** (you demonstrate it), saved as a recipe, and can then be replayed by any agent and **shared** with other people.

```
agent ──`keystand get virlo`──▶ helper (127.0.0.1:8798) ◀──long-poll── Chrome extension
                                   │                                   replays recipe in your session
                                   ▼                                   (pauses for you if it hits a login page)
                         writes VIRLO_API_KEY to .env (chmod 600, key never printed)
```

## Privacy and safety

- **Keys go safely into your chosen vault**, through the helper on your computer, and to the issuing site's own API
  to check the key works. Your agent gets the variable name, never the value. `.env`: supported, but any agent that
  can read files can read it. Prefer the Keychain or a vault.
- **Telemetry is anonymous and never touches a key.** It reports what broke and where it failed, so it can be fixed
  quickly: the command, an official site's name, how it ended, Keystand's fixed error code, the kinds of page a run
  went through, how it signed in and why that stopped, step and retry counts, rough timings, whether it was your first
  key, plus the Keystand version, OS, browser kind, store type and a rough install age. No keys, accounts, URLs,
  page text, IP address or any id. Only the `keystand` CLI sends it, at most once a day; the extension and the helper
  send nothing. See it: `keystand telemetry show`. Off: `keystand settings set anonymous_telemetry off`,
  `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1`. Details: [docs/telemetry.md](docs/telemetry.md).
- **You gate the browser.** The extension does nothing until you click **I agree** on its setup page, and then only
  what the `keystand` CLI's settings allow ([docs/settings.md](docs/settings.md)). Defaults for a new install:

  | The extension may... | Setting | Default |
  |---|---|---|
  | sign in on a site's login page | `sign_in` | on |
  | use these "Sign in with ..." buttons | `sso_providers` | Google, GitHub, Microsoft |
  | create an account on a site | `sign_up` | off |
  | accept a site's terms or a consent screen | `accept_terms`, `consent` | off; basic identity only |
  | read a sign-in code from your own Gmail | `email_codes` | on |
  | open an emailed sign-in link | `magic_links` | off |
  | let a site open its sign-in pop-up, for one press | `sso_popups` | off |
  | use real (trusted) mouse clicks | `trusted_clicks` | only a revoke's delete click |
  | create a key / revoke a key | `mint_approval` / `revoke_approval` | asks you in the popup |
  | click a delete button in drive mode / save a flagged recipe | `delete_click_approval` / `recipe_review` | asks you in the popup |

  Loosening any of these needs you at a real terminal typing `yes`; agents, flags, env vars and project files can only
  tighten. (They live in `~/.keystand/config.json`: a program running as you that edits it directly is inside that
  trust, as it is for everything on your account.) Never settings: CAPTCHAs, passwords, payments, phone or passkey
  codes, and showing a key to the agent.

## Set up (5 min)

1. Install `keystand` ([docs/release.md](docs/release.md): the curl installer, npm or Homebrew), or from a checkout
   `deno task compile` (binaries in `dist/`) or `deno run -A src/cli/main.ts <command>`.
2. Chrome 137 or newer → `chrome://extensions` → Developer mode → **Load unpacked** → pick `extension/`. (After
   pulling changes, `keystand reload`; an older loaded copy is refused with "update the Keystand extension".)
3. `keystand setup` once per machine: starts the helper (`keystand serve`, 127.0.0.1:8798), pairs the extension,
   asks for your approval settings and lets Claude Code run `keystand` without asking ([docs/setup.md](docs/setup.md)).
4. In each project: `keystand init`, then `keystand plan <sites>` and `keystand get <site>` (or `keystand up`).
5. Teach a new site: `keystand learn start <site>` ([docs/recipes.md](docs/recipes.md#teaching-a-new-site)).
6. Optional: `keystand stores` shows which secret stores (1Password, Bitwarden, Doppler, Vault, …) are ready;
   `keystand get virlo --to env,op` also files the key in 1Password. `keystand doctor` checks the whole setup.

Needs nothing else: the binaries carry Deno; from a checkout you need Deno 2.

## Files

- `extension/recorder.js`: learn mode. Records clicks and form fills, and spots the new key as it appears on the page or on the clipboard.
- `extension/clipboard-hook.js`: catches keys exposed only through a "Copy" button.
- `extension/background.js`: replays recipes, waits for a human at login and re-auth pages, and takes jobs from the helper.
- `extension/engine.js`: the functions that run in the page (click/fill/select, read the key, list key rows); Node-testable.
- `extension/net-hook.js`: reads a new key from the site's create response (OpenRouter-style sites that never show it whole), only while a run has armed it for that tab.
- `extension/bundled.js`: verifies the recipe snapshot shipped in the extension (it never fetches the feed; the helper does). `extension/scrub.js`: the share scrubber.
- `src/`: the `keystand` CLI and its 127.0.0.1:8798 helper (Deno/TypeScript, zero dependencies; compiled into `keystand` and `keystand-helper`).
- `recipes/*.json`: the first-party recipe library (CC-BY-4.0), published as a signed feed.
- `tools/`: signing, verification, schema/PII checks and the nightly canary. `tests/`: unit tests and `tests/recordings/` (sanitized page/response replays).
- `telemetry/worker/`: the receiver for the `keystand` CLI's anonymous usage events (command, site, outcome, kinds of page seen, timings; no keys, accounts, URLs, IP or ID; on by default, off with `keystand settings set anonymous_telemetry off` or `DO_NOT_TRACK=1`; the extension sends nothing): [docs/telemetry.md](docs/telemetry.md).
- `skills/keystand/SKILL.md`: the agent skill (`keystand skill-md` prints it; `npx skills add indraneelk/keystand` will find it).

## Where keys go (stores)

By default a key goes to the project's `.env` (0600, gitignored) and the **Keychain** (macOS; `secret-tool` on Linux).
**.env: supported, but any agent that can read files can read it. Prefer a vault.** `"keychain": false` in `~/.keystand/config.json` (or in one project's `.keystand.json`) turns the Keychain copy off; it then only holds a new key temporarily if every chosen delivery fails, until `sync` delivers it. You can add or swap destinations:

```
keystand stores                          # installed / ready / next step, per store
keystand get tavily --to env,op         # .env + 1Password (vault "Keystand"; op:vault=Work to pick another)
keystand get openai --to gh-secret:repo=me/app --json   # also a GitHub Actions secret; JSON result for agents
keystand sync                           # retry anything that failed (e.g. 1Password was locked)
keystand where <id>                     # where copies live (no values)
keystand doctor
```

| Read-write (can also be a reuse source) | Write-only (push targets) | Detect only |
|---|---|---|
| `env`, `keychain`, `secret-tool`, `op` (1Password), `bw` (Bitwarden), `pass`, `doppler`, `vault` (HashiCorp/OpenBao KV v2), `infisical`, `aws-sm`, `gcp-sm`, `azure-kv` (experimental), `firebase` (Functions secrets), `railway` and `render` (experimental) | `gh-secret` (repo, environment or Dependabot secrets), `vercel`, `wrangler` (Cloudflare Workers), `fly`, `supabase` (Edge Function secrets), `netlify` and `latchkey` (experimental) | `authsome`, `onecli` (`keystand stores` says how they pick keys up) |

- **Reuse first:** `get` reuses a working key from the ledger, or finds a Keystand-tagged one in a configured vault (`reuse_from`) and adopts it, before minting.
- **Before minting** it checks every destination is unlocked and that the key can land somewhere it can be read back (a chosen store, or the Keychain as the safety net); otherwise it stops and says what to do (exit 2). A failed destination is retried by `keystand sync` (exit 3). A mint is never retried by itself.
- **Revoke** deletes the key on the site first, then every copy Keystand made (only items it tagged, a `.env` line only if it still holds that key).
- **Config:** `~/.keystand/config.json` decides which stores exist and their settings (vaults, endpoints, which auth variables to forward). A project's `.keystand.json` can only pick among those and make things stricter, so a cloned repo can't redirect your keys. Format and rules: CLAUDE.md "Stores".

```json
{ "default": ["env", "op"],
  "stores": { "op": { "vault": "Keystand" }, "gh-secret": { "repo": "me/app" } },
  "sites": { "openai": { "stores": ["env", "op", "gh-secret"] } } }
```

Agents: `keystand get <site> --json` returns `{status, key_id, delivered, pending, human: {who, action}}` and never the key. Exit codes: 0 ok, 2 a human must act, 3 delivered partly (`keystand sync`), 1 error.

## A whole repo: `keystand init` and `keystand up`

```
keystand init            # scan this repo (git root): keys it needs, where they'd go, how the app gets them
keystand init --yes      # write .keystand.json without asking (only adds to an existing file)
keystand up              # get every key .keystand.json lists: reuse first, mint only what's missing
keystand up --dry-run    # what each get would do; contacts nothing
```

`init` reads env templates (`.env.example`, `.env.sample`, `.env.template`, `.env.tpl`), the *names* in any
`.env*` file (never the values), code references (`process.env.X`, `import.meta.env.X`, `os.environ[...]`,
`os.getenv`, `ENV[...]`, `std::env::var`, `os.Getenv`) and `${{ secrets.X }}` in `.github/workflows`, and
maps each name to a recipe (`envVar`, plus a recipe's `envAliases`). Names that look like keys but have no
recipe are listed, not written. Vault hints: `doppler.yaml` → doppler, `.infisical.json` → infisical, `op://`
references → 1Password, `fly.toml`, `wrangler.toml`/`.jsonc`, `.vercel/` → deploy targets, workflow secrets →
`gh-secret` (repo from the GitHub `origin`). A hinted store is written only if your **global** config enables it;
otherwise init says what to enable or set up. Nothing detected: `.env` + the Keychain, as before. It shows
a summary (or a diff of an existing `.keystand.json`), asks y/N (no terminal: prints and exits 2), offers to
add `.env` to `.gitignore`, and loads the result back through the normal config checks.

`up` runs `get` for each site in order: a reuse-only pass first (ledger, then vault find), then **one**
readiness check of every target store across all sites (anything locked → exit 2, nothing minted), then the
mints. A site whose mint needs the browser or a login is reported as needs-human and the rest carry on.
Exit 0 all ok, 3 partial, 2 needs a human, 1 error; `--json` is a list of `keystand.result/1`.

**Keystand only places keys. Your vault delivers them to the app:** `doppler run -- npm run dev`,
`op run --env-file .env.tpl -- <cmd>` (point the `op://` references at the Keystand items), `infisical run -- <cmd>`,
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

- Clicks match by selector first, then by visible text, so recipes survive small UI changes. Engine 3 (2026-12-04, ideas from Latchkey) adds:
  - `text` as a list of alternatives, `textRe` (anchored, case-insensitive, lint-checked), `pick: "first"|"last"|N`, a `select` step for native dropdowns, and `{date+N}` fills;
  - `expect: "<selector>"` on a click: re-click until it appears (a `mints` click only if *nothing* changed, not even a request);
  - `readKey {from: "response", urlPrefix, prefix}`: take the key from the create request's response instead of the page;
  - `loginCookie` (login = the session cookie exists; presence only, optional `cookies` permission), `reauthPatterns` ("confirm your password" screens wait for you like logins), `expiry {days}` (the ledger's `validUntil`).
  - Lint warns when a recipe picks "no expiration" or "no limit".
- A recipe only ever acts on its own `domains`, and the key check only goes to them.
- `keystand recipe lint` checks the rules (see CONTRIBUTING.md); `schema/recipe.schema.json` is a reference.

## Recipes: where they come from

1. **Your own** (taught in the popup or drive mode; `~/.keystand/recipes/`). Always used first. `keystand recipe rm <site>` drops yours.
2. **The repo's `recipes/`** when `keystand` runs from a git checkout (dev mode; `KEYSTAND_DEV=0/1` to force).
3. **The signed feed** (`https://indraneelk.github.io/keystand-recipes/v1/recipes.json`): only recipes the maintainer verified in their own account, signed with Ed25519 in CI, checked by the helper against pinned keys, refused if older than the last one seen. The extension never fetches it: a verified snapshot ships inside the extension, and helper jobs carry the recipe they resolved.

`keystand recipe list` shows which copy wins for each site; `keystand recipe show <site>` prints it.

**Status:** the feed code is built but switched off until the maintainer creates the signing key, the `keystand-recipes` Pages repo and the CI secrets. Until then Keystand uses your own and (in a checkout) the repo's recipes, exactly as before.

**Contributing:** share a recipe you taught (popup **Share** / `keystand recipe submit`), report a broken one (popup **Report broken** / the link a failed `get` prints) or request a site. All three are prefilled GitHub issues; shares are leads that the maintainer re-verifies, and nothing submitted is signed as-is. See CONTRIBUTING.md.

## Tests

```
tools/test_quick.sh                     # the dev loop: fast Deno + Node files, recipe lint, schema, PII, access
tools/test_full.sh                      # before a push: everything (deno task test, node --test, lint, fmt, site)
```

Details: [docs/testing.md](docs/testing.md).

## Permissions and scope (many keys per site)

Cloudflare, Supabase and friends hand out many keys per account: an "R2 read" token for one bucket, an
admin token, a key for project A and another for project B. Keystand records **what each key may do**
(`perms`) and **what it is limited to** (`scope`) in the ledger, and `get` can ask for exactly that:

```
keystand import cloudflare --var CLOUDFLARE_API_TOKEN --perm r2:read --scope bucket=media   # a key you made yourself
keystand perms 3f9c2a1b7d40                       # show what's recorded
keystand perms 3f9c --add r2:write --scope account=main     # edit (also --set p1,p2, --rm p, --unscope k)
keystand perms cloudflare                         # several keys? it lists them and asks for the key id
keystand get cloudflare --perm r2:read --scope bucket=media # reuse only a key recorded with that, else mint one
keystand list --perm r2:read                      # filter; `keystand list` shows perms on every row
```

```
$ keystand list
3f9c2a1b7d40  cloudflare active   cfut_abcd…0001  …  -> keychain,env  [r2:read,r2:write account=main,bucket=media]
8e01d4c2aa17  cloudflare active   cfut_abcd…0002  …  -> keychain,op   [admin]
c55b0e9f1234  openai     active   sk-proj-abcd…0003 …  -> keychain,env  [perms ?]
```

- **These are what you (or the recipe, or an import) recorded. Keystand does not check them with the site.**
  If you change a token's permissions on the site, change them here with `keystand perms`.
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
  If the recipe declares the `perms` its keys get and they don't cover the request, Keystand won't mint: it tells
  you to create the key on the site and `keystand import` it. Without `--perm`/`--scope`, `get` works as before.
- `.keystand.json` sites may carry them for `keystand up`: `"sites": {"cloudflare": {"perms": ["r2:read"], "scope": {"bucket": "media"}}}`.
- **Another machine:** 1Password, Bitwarden (custom field), Vault (`custom_metadata`), Infisical (`secretMetadata`),
  AWS Secrets Manager (tag) and Google Secret Manager (labels, base32-encoded) also store `keystand_perms`, so a key
  adopted from them (`reuse_from`) keeps its perms. Other stores (Keychain, secret-tool, pass, Doppler, Azure)
  don't, and an adopted key's perms are unknown until you set them. Stores keep what was recorded when the key
  was stored; `keystand perms` edits only the ledger.
- `--json` outputs (`get`: `keystand.result/1`, `list`, `where`, `perms`) carry `perms` and `scope` (`null` = never recorded).

## Cloudflare tokens with permissions

Cloudflare tokens are made through Cloudflare's own API, not the dashboard form, so they really have the
permissions you ask for (`src/helper/apimint/cloudflare.ts`).

```
keystand cloudflare setup [--paste] [--account <id>]   # once: Keystand's token creator (see below)
keystand perms --known cloudflare [--json]           # what you can ask for: aliases + every live permission group
keystand get cloudflare --perm r2:edit --scope bucket=media --label media-uploader [--json]
keystand get cloudflare --perm dns:edit --scope zone=example.com,ttl=30d,ip=203.0.113.7
keystand get cloudflare --perm "Workers R2 Storage Read" --format s3   # R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY
keystand perms <id> --verify                         # re-read what Cloudflare grants the token now
keystand check [<id>]                                # GET /user/tokens/verify with the token itself
keystand revoke <id> --yes                           # DELETE /user/tokens/{id}, then every stored copy
```

- **The token creator.** Creating tokens needs a token with User > API Tokens > Edit. `keystand cloudflare
  setup` first makes one in the browser (`recipes/cloudflare.json`: the dashboard's "Create additional
  tokens" template, i.e. `keystand get cloudflare --label keystand-token-creator`); if that fails, or with
  `--paste`, it prints the steps and reads the token from a hidden prompt (or stdin), verifies it with
  `/user/tokens/verify` and checks it can list permission groups. It is stored in the recovery store
  (Keychain) and tracked in the ledger as site `cloudflare`, label `keystand-token-creator`, perms
  `api_tokens:edit`. Every other `get cloudflare` goes to the API path, so the creator is only ever handed out
  by `--label keystand-token-creator` or `--id`. Recommended additions to it: Account Settings Read (so
  `account=<name>` works and a single account is found) and Zone Read (so `zone=<domain>` works); without them
  pass ids (`account=<id>`, `zone=<zone id>`; `wrangler whoami` shows the account id). `keystand` (Deno) needs
  no ids: when the creator can't list accounts, `cloudflare setup` and `get cloudflare` read the account id(s)
  from dash.cloudflare.com (URL path and account switcher) in the creator's Chrome profile, through the helper
  (never a snapshot), and record them on the creator (`cloudflare.accounts`), so later gets just work.
- **The default token: `--preset wrangler`** (`keystand`). `keystand get cloudflare` with no `--perm` asks for
  a broad token `wrangler` can fully use on the chosen account: Account Settings Read, User Details Read,
  Memberships Read, Workers Scripts, Workers Routes (all zones), Workers KV, R2, D1, Pages, Queues (Edit),
  Workers Tail Read, Zone, Zone Settings, DNS, SSL and Certificates, Email Routing Rules/Addresses (Edit, all
  zones in the account). Names are resolved against the live permission groups; any the account doesn't offer
  are skipped and named in `notes`. TTL stays 90 days. Next to `CLOUDFLARE_API_TOKEN` it writes
  `CLOUDFLARE_ACCOUNT_ID` (the account id: public, not a secret) into the `.env`, so `wrangler` works from it;
  other stores get a note with the id. Ask for narrow tokens with `--perm` as before.
- **Account ids aren't masked.** Snapshots and `look` mask key-like strings, but a 32-hex id right after
  `dash.cloudflare.com/` in a URL, and an id labelled "Account ID" on dash.cloudflare.com, are left as they are
  (public identifiers). Everything else key-like is masked as before.
- **Perms.** Aliases `<resource>:read|edit` (`:write` is the same as `:edit`): `account`, `analytics`,
  `cache:purge`, `d1`, `dns`, `kv`, `pages`, `queues`, `r2`, `r2-objects`, `ssl`, `workers`, `workers-routes`,
  `workers-ai`, `zone`, `zone-settings`, ... or the exact Cloudflare name (`"Workers R2 Storage Write"`), or
  `cf:<slug>`. The list is fetched live with the creator and cached in `~/.keystand/cloudflare.json` (names, ids
  and scopes only) for 7 days. Unknown names are an error with close matches. User-level groups are refused.
- **Scope.** `account=<name|id>` (default: the only account; several = refuse), `zone=<domain|id>` (else all
  zones in the account), `bucket=<name>` (+ `jurisdiction=eu|fedramp`; maps `r2:read/edit` to the
  bucket-item groups `r2-objects:read/edit`, as Cloudflare scopes only those per bucket:
  `com.cloudflare.edge.r2.bucket.<account>_<jurisdiction>_<bucket>`), `ttl=90d|12h|none` (default 90 days;
  a token that never expires only with `ttl=none`), `ip=<cidr>` (repeatable; `condition.request.ip.in`).
- **Recorded.** After creating, Keystand reads the token back (`GET /user/tokens/{id}`) and records what
  Cloudflare granted: canonical `perms`, `scope` (`account=<first 8 hex of the id>`, `zone=<domain>`,
  `bucket`), `permsSource: "cloudflare-api"`, `validUntil`, and `cloudflare: {tokenId, accountId, zoneId,
  policies (group names + resource keys), ip, expiresOn}`. No values. Less than asked → a note says what's
  missing. Reuse works as for any key: a live token recorded with every perm and scope pair is reused
  (after `/user/tokens/verify`); several matching → Keystand asks which (`--id`/`--label`).
- **R2 S3 credentials** (`--format s3` or `--scope s3=true`): Cloudflare documents Access Key ID = the token
  id and Secret Access Key = SHA-256 hex of the token value. The token goes only to the recovery store; the
  two values are delivered as `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` (`--var ID_VAR,SECRET_VAR` to rename)
  and recorded as two ledger entries linked by `derivedFrom` (no perms, so they're never reused as a token).
  Revoking the token removes them too.
- **Security.** HTTPS to `api.cloudflare.com/client/v4` only, no redirects, no env proxies, 20 s timeouts.
  The creator token is read from the recovery store into memory and only ever sent in the Authorization
  header; errors are redacted. Recipes may say `"apiMint": "cloudflare"` to route perm requests to this module.

## Chrome profiles

Load Keystand in each Chrome profile you use. Each copy tells the helper its Chrome profile (the Google account
it is signed in to), and Keystand tracks which profile is signed in to which **site**, and as which **site
account** (the login on the site, which can differ from the Chrome profile).

```
keystand profiles                      # profiles, and a table: site, profile, site account, state, checked, source
keystand profiles --json               # the same for agents (keystand.profiles/1; no keys, no cookies)
keystand profiles scan [site...]       # ask each connected profile which sites it is signed in to
keystand profiles set openai me@work.example.com   # always use this profile for a site (manual)
keystand profiles unset openai
keystand get openai --account me@home.example.com  # the profile signed in to openai as that login
```

- **Scan** is read-only: for each profile and site, one at a time, the extension checks the recipe's `loginCookie`
  (presence only, never the value) or opens the keys page in a background tab and sees whether it lands on a login
  page, reads the site account if the recipe says how, closes the tab, and moves on (30 s limit per site). It
  creates nothing and clicks nothing. Results go to `~/.keystand/sites.json`. Sites with neither a cookie nor a clear
  keys page can come back `unknown`.
- **Routing** never guesses. Order: `--profile`; `--account` (the one profile signed in as that login); the
  hand-written `~/.keystand/profiles.json` (`{site: profile}`, set with `profiles set`; scans never touch it); the
  one profile signed in to the site; a single connected profile. If several are signed in, `get`/`up` exit 2 and
  list them with their site accounts and the three ways to choose. If none is signed in you get the usual
  "sign in" step, naming the profiles.
- **Learning**: every mint and revoke records the profile and account; a run that ends at a login page marks that
  profile signed-out; a profile seen for the first time is listed with first/last seen.
- Needs extension engine 5 for `scan` (reload the extension; older ones still work for everything else).

## Choosing a key (names, ids, ambiguity)

Every key has an `id` (12 hex characters) and may have a `label` (its name). When several keys could serve a
request, Keystand never picks one silently.

```
keystand list                                  # id, then label, then site, status, hint, account, stores, perms
keystand list --label 'ci-*' --json            # glob on labels
keystand get openrouter --label ci-runner      # the live key named ci-runner; none -> make one with that name
keystand get openrouter --id 3f9c              # exactly that key (id or unique prefix); never makes a new one
keystand get cloudflare --perm r2:read --scope bucket=media   # or describe it; reused only if exactly one matches
keystand label 3f9c prod                       # rename a key (ledger only)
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
  account among live keys. Keys made without `--label` get `keystand-<project>-<date>`; you can still pick them by it.
- **Renaming is ledger only.** No store keeps the label (stores carry id, site and perms only), so nothing else
  changes. The key keeps its old name on the website; the ledger remembers it as `siteLabel` (`list` shows
  "on site: …") and `match`/`revoke` still find the row by that name.
- `.keystand.json` sites may carry `"label"` or `"id"` (not both) for `keystand up`:
  `"sites": {"openrouter": {"label": "ci-runner"}}`.

## Where are my keys?

```
keystand where <id|label> [--json]          # everywhere this key is
keystand where --repo [path] [--json]       # every key name this repo needs or has, per store
keystand where --backfill                   # add fingerprints to older ledger keys (values read in memory)
```

- **Deliveries, checked live.** Every place Keystand delivered the key (the ledger's pointers) is checked now:
  stores that can be read back (.env, Keychain, 1Password, Vault, Railway, Render, Firebase, ...) are read and
  hashed in memory (`fingerprint`); Supabase lists a digest Keystand can recompute (`digest`, sha256 of the value,
  verified live); write-only places (GitHub, Vercel, Fly, Workers) are listed by name and their updated time is
  compared with Keystand's write (`delivery`). A place that now holds another value, or is gone, says so.
- **Stores in the repo.** With `--repo`, Keystand detects what the repo uses (`.env*`, docker-compose `env_file`,
  fly.toml, wrangler.toml, .vercel, supabase/, firebase.json, railway.json, render.yaml, netlify.toml, GitHub
  workflow, environment and Dependabot secrets, doppler.yaml, .infisical.json, op:// references, AWS SSM / Secrets
  Manager references as hints), lists each, and maps each name to a ledger key with a certainty: `fingerprint`,
  `digest`, `delivery`, `name+date` (no record, but written when the key was made), or `unknown copy`.
- **Local scan.** A fixed list of places (never the whole disk): the repo's files and its git history (pickaxe on
  the key's hint), shell history, shell rc files, `~/.npmrc`, `~/.netrc`, `~/.aws/*`, `~/.config` (3 levels) and
  similar, plus your own `"where": {"paths": [...], "exclude": [...]}` in `~/.keystand/config.json`. Browser
  profiles, mail, messages, photos and key stores are never scanned. Candidates are narrowed by the hint, then
  **confirmed by hash**. The output is the path, line number, variable name and key id, never the matched text.
  A file macOS (or permissions) wouldn't let Keystand read is reported as `couldn't read: grant access`, not as
  "no copies". A key in shell or git history is flagged with what to do about it.
- **Fingerprints.** Each key now has `fingerprint` in the ledger: HMAC-SHA256 with a random per-install salt kept
  in the Keychain (`keystand-fingerprint`), so the fingerprint can't be used to test a guessed key without the salt.
  (Older rows also carry `sha256`, which still can; dropping it is a later migration.)
- Paths are output only. Nothing `where` finds is written to the ledger.

## Rotating keys

```
keystand rotate <id|label> [--dry-run] [--grace 3d] [--include-unconfirmed] [--redeploy] [--json]
keystand rotate --expiring 14d [--dry-run]  # every active key that expires within 14 days
keystand rotate --finish                    # revoke old keys whose grace passed (safe to run nightly)
keystand rotate --resume [id]               # continue an interrupted rotation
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
   if it hasn't been used since the rotation. If it has, it stays and you're told to look with `keystand where`.
   Where the site doesn't report use, it waits 7 days after the rotation (unless you set `--grace`), and it never
   revokes while places were left unconfirmed or for you to update by hand: it holds and tells you which.

Before anything is made, every store the rotation will write (and the Keychain) must be unlocked and signed in;
otherwise it stops with exit 2 and changes nothing.

If anything fails before the writes, nothing changes (the old key stays active; a new key that failed its check is
revoked, or kept as `orphan` and never reused). If a write fails, the result is `partial` (exit 3), the ledger
records which places have the new value, and `keystand rotate --resume` (or `keystand sync`) finishes. Exit codes: 0 ok,
2 needs a human (unconfirmed places or local copies left, or the old key is still in use), 3 partial, 1 error.

Verified end to end on 2026-12-05 with throwaway Cloudflare tokens: mint, rotate (`--grace 0`), `--finish`; both
tokens gone at Cloudflare (404), the token creator untouched.

Stores are reviewed TypeScript in `src/helper/stores/` (one adapter each: detect table, list, match, write, delete, what to do
after an update), never downloadable data, because they run commands with secrets. See `docs/stores-plan.md`.

## Ledger (memory)

- `~/.keystand/ledger.json` (folder `700`, file `600`) has one entry per key: `id`, `site`, `status`, `label`, `account`, `hint`, `sha256`, `createdAt`, `source`, plus `pointers` (which stores hold a copy) and `pending` (work `keystand sync` owes).
- **No file paths and no secrets.** The ledger must not be a map to keys. A project `.env` is recorded as a salted project id + variable name. `keystand where <id>` lists the copies (see "Where are my keys?").
- Existing ledgers are migrated once (backup `ledger.json.v1.bak`); each key's Keychain item is adopted as a pointer.
- The recovery copy lives in the macOS Keychain (service `keystand`, account `<site>:<id>`), written via `security -i` on stdin with the value hex-encoded, so it never appears in `ps` and any key format works.
- `keystand get <site>` reuses the active key if exactly one matches and the recipe's free `check` endpoint accepts it (several: exit 2 with the candidates; see "Choosing a key"). Otherwise it runs the recipe, which creates a key labelled `keystand-<project>-<date>`. A rejected key is marked `invalid`. `--new` forces a new key.
- It writes the `.env` (atomically, 0600) after making sure git ignores it; a `.env` tracked by git is refused.
- Each entry may carry `validUntil` (from the recipe's `expiry` or `{date+N}`) and `validity` (`valid|invalid|unknown`) + `checkedAt` from `keystand check` / `keystand list --check`. `keystand list` flags keys expiring within 14 days.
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

`keystand revoke <id> --yes` only proceeds if confidence is certain or strong and the row's identity is known: the site's internal ID, or (when that ID is itself key-like, as on z.ai) a masked display only one row shows, or the recipe's `rowText` (our label plus the key's last few characters, as on OpenRouter). It clicks the button **inside the one row with that identity** (by label, or by `rowButtonSelector` for icon-only buttons), and checks the clicked row's masked text equals the ledger's. A dialog the recipe has no `confirmButton` for stops the run (`confirm-unhandled`). A native `confirm()` popup is answered OK only if its message contains the recipe's expected text. It then confirms the row is gone, marks the ledger `revoked` and deletes the Keychain item.

Tested 2026-12-03: both test keys were revoked, and Virlo's API returns 401 for each. The other three team keys were untouched.

## Breadth test (2026-12-03, unattended, stopped before creating keys)

| Site | Result | Steps | Notes |
|---|---|---|---|
| Virlo | Full: learn, replay, reuse, revoke | 6 | Masks the prefix plus 8 characters; native `confirm()` on revoke |
| Hugging Face | Learned up to the form | 3 | Settings → Access Tokens → Create (name + Read/Write/Fine-grained). Masks `hf_...wXYz` (last 4). Account shows as a username, not an email |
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

- The helper binds to localhost only. It requires a custom `X-Keystand` header and rejects any web origin. A website can't trigger it because a cross-origin custom header needs a CORS preflight, which the helper never approves.
- Only the CLI (no Origin header) can request keys. The extension can't request them, it can only answer.
- Keys go to `.env` with `0600` permissions and never appear on stdout or in the agent's transcript. (.env: supported, but any agent that can read files can read it. Prefer a vault.)
- Response reading (`net-hook.js`) is off until a run arms it for one tab and one URL prefix on the recipe's domains; it keeps only the longest key match and never logs or sends bodies.
- Secret stores are reached through built-in adapters only (no webhook/exec stores). Values go over stdin, an HTTP body or a deleted 0600 temp file, never argv; each tool runs with a minimal environment, no TTY and a timeout, and its output is redacted.
- The extension never stores keys. It never records password fields, and it never records a key as a typed value.
- Shared recipes are signed data, verified on both sides; no remote code. Recipes can't send keys or act outside their own domains.
- **Not yet done:** per-site host permissions (currently `<all_urls>`), a confirmation prompt per agent request, ledger/config integrity tags, and a Unix-socket/native-messaging channel for the helper.

## Where a human is still needed

Login or signup, 2FA, CAPTCHAs, paid-plan gates, and email verification. The extension pauses (badge shows LOGIN, or AUTH on a "confirm your password" screen) and continues once you're through.

If a run fails at or after the "create" click, a key may already exist, so Keystand never retries by itself: `keystand get` exits 2 with "finish by hand in the Keystand popup", and the popup (badge KEY) shows the keys page link and a paste box. The pasted key is checked and stored exactly like an automated one.

**How do I add a key by hand without my AI agent seeing it?** Paste it in the Keystand popup (safest: `keystand add <site> --browser` opens the paste box; the key never passes through a terminal), or run `keystand add <site>` yourself in a separate terminal window: it asks with echo off and shows nothing. Never paste a key into the chat, and don't run it through Claude Code's `!`: the command and its output land in the conversation (and `keystand add` refuses without a real terminal).

## Landscape (checked 2026-12-03)

Nothing found that creates keys on arbitrary sites using your session.
- 1Password Agentic Autofill / Credential Broker: fills or stores keys you already have.
- Keyring: hands the agent your cookies instead of a key.
- BazaarLink, AnyAPI, AgentDoor: agent self-signup, but each vendor has to build it.
- Key wallet extensions: storage only.

## Virlo findings (from dev.virlo.ai/docs/authentication)

- Flow: sign up → **add funds** (keys need a balance) → API keys page → **Generate Key** → copy. The key is **shown only once**.
- Keys start with `virlo_tkn_`, which gives `readKey` a reliable prefix.
- **Cap of 10 active keys per team.** Making a new key on every request would hit this, so Keystand should reuse the key already in `.env` and revoke old ones.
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
