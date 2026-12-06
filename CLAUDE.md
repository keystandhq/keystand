# Keyrack: instructions for AI assistants

## Vision

**"Get your keys in one tap."**

(The idea behind it: stay logged in, and your agents get their own API keys.)

Every agent setup hits the same chore for every service: sign up, find developer settings, create a key, copy it, paste it into the agent's config, then lose track of it forever. Keyrack removes the human from that loop.

- The human's only job is to **stay logged in** to the websites they use, and to approve anything sensitive.
- When an agent needs a key, Keyrack uses the human's **already-logged-in browser** to go to the site's dashboard, create the key and deliver it, without the agent ever seeing it.
- Keyrack **learns each site's flow once** (an agent explores it, or a human demonstrates it) and saves it as a recipe. Recipes contain no secrets, so they can be **shared**. Every user who teaches a site extends coverage for everyone.
- Keyrack **remembers every key it made**: which site, which account, and which row on the site's key page. It can **reuse** working keys instead of minting new ones, and **revoke** them on the site itself.

### What Keyrack is (and isn't)

- **It is the key *getter* and *lifecycle tracker* for dashboard-only sites.** Nobody else does this.
  - AgentKeys makes *new* agent accounts with hand-written scripts.
  - authsome, 1Password, Doppler and OneCLI/TwoCLI only store keys you already have.
  - See `research.md`.
- **It is not a password manager or a gateway.** Storage and injection belong to whatever the user already uses: `.env`, macOS Keychain, authsome (MIT, local) or TwoCLI (multi-agent gateway). Keyrack *delivers into* them.
- **OAuth/sign-in-only sites (e.g. Mobbin) are not Keyrack's core.** Existing tools (authsome, mcp-remote) already handle OAuth refresh. Keyrack may track those connections and disconnect them, but it shouldn't rebuild token refresh.

### The moat

1. **Breadth:** a recipe library for long-tail sites that vendors and big players won't cover.
   - **Decision (2026-12-03, updated 2026-12-04): first-party signed recipes; contributions arrive as issues/leads; the maintainer re-verifies and signs; nothing submitted is signed as-is.** A shared recipe runs inside strangers' logged-in browsers, so poisoning would be a serious risk. Only recipes the maintainer (or our own agent swarm) has verified in their own account are bundled, signed and pulled one-way by every Keyrack.
   - Users teach sites for their own private use. They may **Share** one (popup, or `keyrack recipe submit`): it is scrubbed, reviewed by the user, and opens a prefilled GitHub issue. That is a lead, never merged or signed as-is.
   - Implications:
     - The maintainer/swarm needs its own accounts on every site (some paid), which is the real cost of breadth.
     - Freshness comes from our own nightly canary (stops before create), plus "Report broken" issues from users (identifiers only).
     - Sites needing approval, region, enterprise or phone verification stay out of reach; users' private recipes cover those.
2. **Recipes that stay current:** self-healing. When a step fails, the agent re-explores, finishes the job and saves a new recipe version, with canary checks that stop before the final create. This is the same skill as the sibling idea `api-breakage-fixer` (in `personal/solo-ideas`).

### Known threats (keep in mind when choosing what to build)

- Vendors shipping OAuth MCP or agent self-signup shrinks the gap.
- Claude in Chrome + 1Password could make "go get a key" a prompt. The clicking is commoditised; the recipes, the ledger and safe revoke are not.
- Vendors may add re-authentication before key creation (cf. the Alice.io PoC).
- **Logins, not learning, are the bottleneck:** many sites have a separate developer-console login (Virlo, LTX).

## How it works

```
agent ──`keyrack get virlo`──▶ helper (127.0.0.1:8799) ◀──long-poll── Chrome extension (user's logged-in browser)
            │                     │   job carries the resolved recipe   replays it / drive commands
            │                     ├─ ~/.keyrack/ledger.json   (metadata only: no secrets, no file paths)
            │                     ├─ ~/.keyrack/recipes/       (user's own recipes; always win)
            │                     ├─ ~/.keyrack/feed/          (verified copy of the signed feed + state.json)
            │                     ├─ ~/.keyrack/config.json    (which stores; global only may define them)
            │                     └─ recovery store: macOS Keychain (service "keyrack", account "<site>:<id>") / Linux secret-tool
            ▼
   stores (kgstores/): .env (0600, gitignored) by default, plus 1Password, Bitwarden, Doppler, Vault, Infisical,
   AWS/GCP/Azure secret managers, pass, GitHub/Vercel/Cloudflare/Fly secrets — chosen by config or --to.
   The key is never printed.

recipes/ ──CI: lint → bundle → sign (Ed25519)──▶ indraneelk.github.io/keyrack-recipes/v1/recipes.json(.sig)
                                                  ▲ pulled hourly and verified by both the helper and the extension
```

### Files

- `keyrack`: the helper server plus CLI, one Python file with the standard library only at runtime (`cryptography` is used for Ed25519 verify if installed; otherwise a small pure-Python verify-only routine). It inserts its own directory into `sys.path` and imports `kgstores/`, so `./keyrack` works from a checkout (and through a symlink).
  - The server owns the ledger and runs the stores at mint time, resolves recipes, and pulls the signed feed.
  - The CLI talks to the server over localhost. `recipe lint|list|show|rm|submit|bundle|pull` work without it.
- `extension/` (Chrome MV3):
  - `background.js`: job loop (long-poll, ack, requeue), recipe replay, drive commands, login/re-auth waits, finish-by-hand slots.
  - `engine.js`: the in-page functions (`doStep`, `readKey`, `listKeyRows` (masked-key rows, else plain `tbody tr`/`[role=row]` rows with display null), `openDialogs`, `describePage`, `looksLikeLogin`, `pageFingerprint`, `hasSelector`, `reauthHit`) plus `validateKey` and `clickUntil`. Loaded with `importScripts`; Node-testable (`tests/engine.test.js`).
  - `net-hook.js`: page world, `document_start`. Wraps fetch/XHR; reads response bodies only while armed by a run (nonce, URL prefix on the recipe's domains, 3-minute expiry), keeps only the longest key match in a closure (never logged/posted), counts requests (mint safety).
  - `recorder.js`: human-demo learn mode.
  - `clipboard-hook.js`: runs in the page's world. Captures keys copied via "Copy" buttons, and intercepts native `confirm()`/`alert()`, answering only when Keyrack expects a specific message.
  - `popup.*`: the toolbar UI (Learn, Get key, Share, Report broken, Request a site, Retry with updated recipe, Finish by hand paste box, "Use session cookies for login checks").
  - `feed.js`: feed URL, pinned `TRUSTED_KEYS`, WebCrypto verify, refresh, bundled snapshot, official-recipe pick. Loaded with `importScripts`; Node-testable.
  - `scrub.js`: the share scrubber and prefilled issue links (popup). Same rules and fixtures as `scrub_recipe()` in `keyrack`.
  - `replay.js` (generated from `src/extension/replay.ts`, global `KR6`): ENGINE 6 v2 replay (`v2Locate` in the isolated world + v1 `doStep` on a one-time mark), ref targeting, the key overlay for the human-only debug screenshot, and the drive-surface checks (`driveOpenProblem`, `tabState`, `fillProblem`, `sensitiveHost`).
  - `probe.js`: pure decisions for the profile scan (`classifyProbe`, `matchesLogin`, `sensitiveHost`); `background.js` does the tab/cookie work in `probeSite`. Engine 5.
  - `recipes.json(.sig)` (optional, not committed yet): a verified feed snapshot for releases (`keyrack recipe pull --snapshot extension/`). Missing is fine.
- `kgstores/` (stdlib only, Python 3.9+): `base.py` (Secret, identifier allowlists, Store base), `runner.py` (the only subprocess path), `config.py`, `ledger.py`, `labels.py` (key names, picking by label/id), `flow.py` (get/revoke/sync), `project.py` (`keyrack init` scan + plan), `registry.py` (the fixed list) and one module per store. See "Stores" below. Stores (where keys live; see "Stores, where, rotate"): `stores.py` (detection table engine, certainty matching), `where.py` (`keyrack where`), `scan.py` (the local scanner), `fingerprint.py` (HMAC fingerprints, salt in the Keychain), `rotate.py` (the rotation state machine).
- `recipes/*.json`: the first-party library (CC-BY-4.0, `recipes/LICENSE`). Format below; `schema/recipe.schema.json` is a reference, `keyrack recipe lint` is authoritative.
- `tools/`: `sign_bundle.py` (keygen/sign/verify/pubkey), `verify_bundle.js` (WebCrypto verify), `schema_check.py`, `pii_check.py`, `canary.sh` + `com.keyrack.canary.plist` (nightly canary, not installed).
- `tests/`: `python3 -m unittest discover tests` and `node --test tests/` (no browser; stub HTTP clients and threads; ephemeral keys only). `tests/fakes/fakecli.py` fakes every store CLI; `_kg.py` puts the fakes first on PATH for every test. `tests/minidom.js` + `tests/recordings/*.json` replay sanitized pages/responses through the engine (keys are `@@FAKEKEY(prefix,len)@@` placeholders, never key strings).
- `skills/keyrack/SKILL.md`: the agent skill; `keyrack skill-md` prints it.
- `docs/latchkey-adoption-plan.md`: which Latchkey ideas were adopted (engine 3) and why. `docs/stores-plan.md`: stores, `where`, `rotate` (the plan they were built from, with the capability table).
- `.github/`: `ci.yml`, `publish.yml`, issue forms (recipe-submission, broken-recipe, request-site), PR template.
- `research.md`: competitors, threats, demand and naming. `docs/recipe-system-plan.md`: the plan this recipe system was built from.

### Commands

```
keyrack serve                         # run the helper (keep running)
keyrack get <site> [--new] [--env .env] [--var NAME] [--to env,op:vault=Work] [--json] [--perm p1,p2] [--scope k=v]
                                     # reuse (ledger pointers) -> adopt (Keyrack items in read-capable stores) -> mint
                                     # --perm/--scope: only keys recorded with them (kgstores/perms.py)
keyrack get <site> --label NAME | --id ID   # pick a key by name (none -> mint with that name) / by id (never mints)
keyrack label <id|prefix> NEW [--json]  # rename in the ledger (keyrack.label/1); unique per site+account among live keys
keyrack perms <key_id|site> [--set p1,p2] [--add p] [--rm p] [--scope k=v] [--unscope k] [--json]
                                     # show/record a key's perms and scope (not checked with the site)
keyrack init [path] [--yes] [--json]  # scan a repo -> keys needed, vault, run command; writes .keyrack.json on y/--yes
keyrack up [--dry-run] [--json] [--new]   # get every site in .keyrack.json: reuse pass, one readiness gate, then mints
keyrack stores [--json]                # every store: installed / ready / mode, one next action per line
keyrack doctor [--json]               # helper, extension, config, recovery store, stores, pending work
keyrack sync [<id>] [--json]          # retry failed deliveries/deletions (run inside the project for .env)
keyrack where <id|label> [--json] [--no-scan] [--no-git] [--repo [path]] [--in PATH...]
                                     # deliveries checked live + store listings + local scan (path/line/var/id only)
keyrack where --repo [path] [--json]  # every key name the repo needs/has -> store -> ledger key + certainty
keyrack where --backfill              # fingerprints for older ledger rows (values read in memory)
keyrack rotate <id|label> [--dry-run] [--grace 3d] [--include-unconfirmed] [--redeploy] [--repo P] [--json]
keyrack rotate --expiring 14d | --finish | --resume [id]   # keyrack.rotate/1; exit 0/2/3/1 (id: unique id/prefix/label)
keyrack list [--check] [--json] [--perm p] [--scope k=v] [--label glob] | import [--label] [--perm] [--scope]
                                     # ledger (destinations, pending, expiry, last check, perms); import = recovery store + ledger
keyrack check [<id>] [--json]         # validity via the recipe's check endpoint -> ledger validity/checkedAt
                                     # (invalid only after two "unauthorised" answers 10+ min apart: checkFailedAt)
keyrack get|revoke … --dry-run        # keyrack.dryrun/1: recipe, profile routing, stores, ledger; no job, nothing done
keyrack skill-md                      # print skills/keyrack/SKILL.md
keyrack match <id>                    # find this key's row on the site (mask fit / site key ID / rowText)
keyrack revoke <id> --yes [--json]    # row-scoped revoke on the site; only at certain/strong confidence; keyrack.result/1
# recipes (lint/list/show/rm/submit/bundle/pull don't need the helper):
keyrack recipe lint [files] [--user]  # the rules every shared recipe passes (exit 1 on errors)
keyrack recipe list [--json]          # every usable recipe: source, feed version, level, what it shadows
keyrack recipe show <site>            # the exact recipe `get` would run, with its meta
keyrack recipe test [<site>|--all] [--json [--with-account]] [--dry-run]   # canary; alias `sites test`
keyrack recipe rm <site>              # delete your own recipe so the official one takes over
keyrack recipe submit <site>          # scrubbed JSON + prefilled issue link (a lead for the maintainer)
keyrack recipe pull [--snapshot extension/]   # fetch + verify the feed now (snapshot for releases)
keyrack recipe bundle [--out dist/] [--include-drafts] [--version N]   # build recipes.json (CI)
keyrack recipes                       # alias: site names only
# drive mode (an agent learns a site):
keyrack info | open <url> [--fresh] | look | rows [url] | click "<text>" | fill <sel> <val>   [--session ID: own work tab]
keyrack readkey --prefix … --site … | save <site> | rowclick <siteKeyId> "<text>" [--confirm text] | screenshot <png> | reload
```

## Recipes, the engine and the signed feed

### Recipe format (lint-enforced)

- Required: `site` (= file name), `domains` (hostnames; every URL must be `https://` on one of them or a subdomain), `envVar` (`*_KEY|_TOKEN|_SECRET`, not reserved like `GITHUB_TOKEN`, unique in the library), `startUrl`, `steps`, `learnedBy` (`agent|human|maintainer`), `verified {level, at, notes}`.
- `verified.level`: `docs-only` (never replayed; never ships), `canary` (replayed up to the mint), `minted` (a real key was made), `lifecycle` (made, reused, revoked).
- Steps: `click {text, textRe?, selector, pick?, expect?, mints}`, `fill {selector, value}` (`{label}`, `{date}`, `{date+N}` or a short literal), `select {selector, option?, pick?}`, `goto {url}`, `readKey {prefix, selector, from?, urlPrefix?, reveal?}`.
  - `readKey.reveal: {text} | {selector}` (engine 7; readKey only): after the mint, clicked inside the dialog the mint opened and nowhere else ("Show API key", an eye icon; a Copy button only when the clipboard hook is installed, the key is then read from the copied text). Lint refuses destructive/risky words.
  - readKey only takes a key that appeared after the mint (background keeps a "before" list from just before the mint click, so a reload can't lose it), with the recipe's prefix (required, not preferred) and, for `get`, the pattern catalog's regex (`patterns/<site>.json`, secret types at docs confidence). A mint click that changes nothing (same URL, nodes, text, dialogs, request count) stops with `mint-no-effect`. Exactly one click has `mints: true`; one `readKey` follows it; only clicks run after it.
  - `text` (and `revoke.rowButton|menuItem|confirmButton`, `select.option`) may be a list of up to 8 alternatives. `textRe`: ≤ 100 chars, anchored and case-insensitive by the engine; lint refuses lookarounds/named groups, backreferences, `{}` and quantified groups containing quantifiers. Matching: exact alternative → regex → substring; dialog buttons first.
  - `pick: "first"|"last"|0-50` chooses among the best matches by position (lint warns without a `note` saying what it picks).
  - `expect: "<selector>"`: re-click (bounded backoff) until it appears. A `mints` click is re-clicked only if the page fingerprint (URL, node count, text length, open dialogs) **and** the request counter are unchanged; otherwise `expect-missing` → finish by hand.
  - `readKey.from: "response"` needs `urlPrefix` (https, with a path, on `domains`); falls back to the DOM read.
- Optional: `perms` (list of permission strings the keys this recipe creates get, e.g. `["r2:read"]`; recorded on minted keys with `permsSource: "recipe"`; a hint, never verified; `get --perm` refuses to mint when they don't cover the request), `envAliases` (≤ 8 other names apps use for this key, e.g. `COHERE_API_KEY`; `keyrack init` maps them; unique across the library like `envVar`), `keysPage`, `loginPatterns`, `loginCookie` (name; presence only), `reauthPatterns` (≤ 10 URL parts or page text), `expiry {days}`, `check {url, header, value, method?, body?}` (a free validity endpoint, on `domains`), `revoke {rowButton, rowButtonSelector?, rowText?, menuItem?, confirmButton?, nativeConfirm?}` (`rowButtonSelector`: a ≤ 100-char CSS selector run inside the matched row only, for icon-only delete controls; it must match exactly one element; then `rowButton` is optional. `rowText`: how a row shows our key when the page has no masked display, `{label}` plus one `{lastN}` (N 3-8), e.g. OpenRouter's `"{label}({last3})"`; the helper fills it), `account ({page} | {url, field})`, and free text `note`/`docs` (stripped from the feed). `revoke.confirmType` (engine 7): `"{label}"`, `"{siteLabel}"` or one word of letters (≤ 20), typed into the confirm dialog's one text field before `confirmButton` (needs one); the helper fills it and sends `confirmValue`.
- Lint also rejects unknown fields/actions, recorder leftovers (`url`, `via`), delete/revoke-style wording outside `revoke` (every alternative and every `textRe`), and emails, keys, UUIDs or 8+ digit runs anywhere (UUIDs are fine in `docs` URLs). It warns on "no expiration" / "no limit" choices.
- Key pattern (engine, recorder, scrubbers, lint): 24+ of `[A-Za-z0-9_-]` with a letter and a digit; a `.` may sit inside when 8+ key characters follow it (z.ai `{32hex}.{secret}`).
- `POST /recipes/<site>` (popup Learn, drive `save`) tidies then lints and **rejects** failures; your own recipes in `~/.keyrack/recipes` that fail lint are **refused** too (stderr says why once per file version).

### Resolution order (helper and extension)

1. **user**: `~/.keyrack/recipes/<site>.json` (the extension: recipes learned in the popup). Always wins. If it fails and an official one exists, the CLI says so: `keyrack recipe rm <site>`.
2. **dev**: the repo's `recipes/`, only in dev mode. `KEYRACK_DEV=1`/`0` forces it; **unset, dev mode is on when `keyrack` runs from a git checkout**, so `./keyrack serve` here keeps serving the repo's recipes as before.
3. **official**: the newer of the verified feed cache (`~/.keyrack/feed/`) and the verified bundled snapshot (`extension/recipes.json`). Recipes needing a newer engine are skipped for a compatible copy.

Helper-started jobs (`get`, `canary`, `revoke`) carry the resolved recipe and `recipeMeta {source, version, hash, level, shadows}`, so the extension runs exactly what the helper chose. The extension's own resolution (user → helper → its feed/bundled) only serves popup runs. **Never fall back to another recipe mid-run** (it could mint twice).

### ENGINE

- An integer in both `keyrack` and `extension/background.js`: both at **7**, and so is `ENGINE` in `src/core/resolve.ts` (keyrack-next serves engine-7 recipes; its jobs mirror the Python payloads, `tests/deno/engine7_jobs_test.ts`). 7: `revoke.confirmType`, `readKey.reveal`, and revokes scoped to what the row button opened (`revokeStep`). 5: the `probe` job. 6: recipe format v2 replayed natively (`extension/replay.js`), snapshot refs, and the paired keyrack-next helper on 8798 (see "Keyrack v2" below). 2: domain guard, `revoke.menuItem`/`confirmButton`, `check.method`/`body`. 3: `readKey.from: "response"`, label lists/`textRe`, `pick`, `expect`, `select`, `{date+N}`. 4: `revoke.rowButtonSelector`, `revoke.rowText`, and revoke jobs that find the row by masked display or rowText (no site key ID). `loginCookie`, `reauthPatterns` and `expiry` are ignored by older engines without harm, so they aren't gated. Bump all three when the engine learns a new action or field that an older engine would get wrong, and add a row to `ENGINE_FEATURES` in `keyrack` and `src/core/feed.ts`.
- The bundler stamps each recipe's `minEngine`. The extension sends `X-Keyrack-Engine` on `/next`; the helper refuses (409, "update the Keyrack extension") jobs needing a newer engine, and `JobBox` filters by engine on top of the profile routing.

### The feed

- `https://indraneelk.github.io/keyrack-recipes/v1/recipes.json` + `.sig` (override `KEYRACK_FEED_URL`). Format: `{format: 1, version: YYYYMMDDHHMM, generatedAt, commit, minEngine, recipes: {site: {hash, minEngine, verified, recipe}}}`; the hash is sha256 of canonical JSON (Python side). The signature file lists `{keyId, alg: "Ed25519", sig}`; any one verifying under a pinned key passes.
- Only `canary|minted|lifecycle` recipes ship, with `note`, `docs`, `verified.notes` stripped. `keyrack recipe bundle` is deterministic per commit (version = HEAD commit time).
- **Pinned keys:** `TRUSTED_KEYS` in `keyrack` and `extension/feed.js`. They hold the placeholder `{"UNSET": ""}` until the maintainer generates the real key; with the placeholder the feed (and any snapshot) is **disabled** and only user/dev recipes run. Rotation: add the new key, release, CI signs with both, later drop the old. Compromise: release without that key.
- Anti-rollback: the last good `version` is stored (`~/.keyrack/feed/state.json`, `chrome.storage` `feedLastVersion`) and lower versions are refused. No expiry yet (known freeze-attack gap).
- The helper pulls hourly (and after a failed job, at most every 5 minutes); the extension refreshes hourly via `chrome.alarms` and at startup. A failed official recipe in the popup offers "Retry with updated recipe" only if the feed changed and the run stopped before the mint.
- CI (`publish.yml`, environment `publish`) lints, bundles, signs with `KEYRACK_FEED_SIGNING_KEY`, verifies against the pinned keys in Python, pure Python and WebCrypto, refuses an older version, and pushes to `keyrack-recipes` with `KEYRACK_RECIPES_DEPLOY_KEY`. Without the secrets it skips.

### Contributions (no backend)

- **Share** (popup) / `keyrack recipe submit`: scrubbed JSON (known fields only, masked emails/keys/ids) → user reviews → prefilled `recipe-submission.yml` issue (clipboard fallback above ~7 KB).
- **Report broken** (popup after a failed official run) / the link a failed `keyrack get` prints: `broken-recipe.yml` with site, hash, version, source, step, action, error kind, extension version, ENGINE, Chrome major. Never page URLs, buttons, emails or keys.
- **Request a site**: `request-site.yml`. Issues go to `ISSUES_REPO` (`indraneelk/keyrack`, in `keyrack` and `extension/scrub.js`); it must be public for other users.
- Nightly canary (`tools/canary.sh`, launchd 03:00) files/closes `[canary] <site>` issues with `gh` and notifies on needs-login.


## Stores (where keys go)

Built 2026-12-04 from `docs/research/{architecture,security,stores-landscape,ux}.md`. Where those docs disagree with what's below, this wins.

### Model

- A **store** stores a key and, if it can, reads it back, finds Keyrack items without a pointer, and deletes them. Built-in adapters only: **no webhook/http/exec/script store and no plugin loading, ever.**
- A **pointer** in the ledger says where a copy lives: `{store, loc, scope, at}` with no secret and no file path. A project `.env` is `env:<project id>:<VAR>`, project id = `p-` + sha256(install_salt + git root or folder)[:8]; the salt is random in the config.
- The **recovery store** (Keychain on macOS, `secret-tool` on Linux, or `"recovery"` in config) always gets a minted key first. No plaintext-file fallback: with no recovery store Keyrack refuses to mint and says what to install/unlock.
- `get`: ledger pointers (value re-hashed against the ledger, recipe `check`) → `find` in read-capable stores (Keyrack-tagged items for the site; id must equal sha256(value)[:12]; adopted into the ledger) → mint. Before minting, every target store and the recovery store must be `ready`, else exit 2 with the human action. A `pending` ledger row is written before the mint; after it: recovery store → ledger → every other store independently. Failures go into `entry.pending`, exit 3, and `keyrack sync` retries them. **The mint is never retried automatically.** If a key exists but its stores are locked, Keyrack refuses to mint a duplicate (use `--new`).
- `revoke`: the website first (unchanged, stop if it fails), then delete every pointer, recovery store last. Only items carrying the Keyrack marker and the matching ledger id are deleted; a `.env` line only if its value still hashes to the ledger's sha256; a write-only deploy secret only if no newer Keyrack key took the name (and, for GitHub, `updatedAt` isn't after Keyrack's write). Failures → `pending` for `sync`.
- Stores run in the helper at mint/revoke time (env = the helper's own, plus values the CLI forwards for variables listed in the **global** `forward_env`), and in the CLI process for `sync`/`stores`/`doctor`.

### The stores

| store | tool | mode | verified docs | notes |
|---|---|---|---|---|
| `env` | file | read-write | yes | atomic, 0600 at creation, other lines kept, no symlinks, gitignored (verified) before writing; tracked `.env` refused |
| `keychain` | `security -i` | read-write, recovery | yes | value passed as hex (`-X`) on stdin; any key works now |
| `secret-tool` | libsecret | read-write, recovery | yes | attributes carry marker + id |
| `op` | 1Password CLI | read-write | yes | JSON template on stdin; tag `keyrack`; service accounts via `OP_SERVICE_ACCOUNT_TOKEN` (set `vault`) |
| `bw` | Bitwarden CLI | read-write | yes | base64 JSON on stdin; folder `Keyrack` + custom fields; needs `BW_SESSION` (forward it); trashed items count as gone; private-CA servers need `NODE_EXTRA_CA_CERTS` (bw refuses http) |
| `pass` | pass | read-write | yes | `insert -m -f --` on stdin; metadata lines 2+ |
| `doppler` | Doppler CLI | read-write | yes | `secrets set --silent --no-interactive` on stdin; named after the env var; delete only if the value hash matches |
| `vault` | REST (KV v2) | read-write | yes | token `VAULT_TOKEN`; address from global `addr` or `VAULT_ADDR`, recorded in the pointer; no redirects |
| `infisical` | REST v4 | read-write | yes | `secretMetadata` marker; token `INFISICAL_TOKEN` |
| `aws-sm` | aws CLI | read-write | yes | value via 0600 temp file (`file://`); tags; scheduled deletion (7 days default); global-only `endpoint` → `--endpoint-url` |
| `gcp-sm` | gcloud | read-write | yes | `--data-file=-` on stdin; labels |
| `azure-kv` | az | read-write | no → **experimental** | 0600 temp file; JSON shapes not in the docs |
| `gh-secret` | gh | write-only | yes | stdin; `repo` required |
| `vercel` | vercel ≥ 64.6 | write-only | yes | stdin, `--sensitive --force`; `project` required |
| `wrangler` | wrangler | write-only | yes | stdin; each put deploys a Worker version |
| `fly` | flyctl | write-only | yes | `NAME=-` on stdin, `--stage` by default |
| `supabase` | supabase CLI | write-only (digest) | yes | Edge Function secrets: one `NAME='value'` line in a 0600 `--env-file`, `--yes`, `--project-ref`; list digest = sha256(value) (verified live) |
| `firebase` | firebase-tools | read-write | yes | Functions secrets: `functions:secrets:set NAME --data-file -` (stdin); `access` reads back; `destroy --force` |
| `railway` | railway | read-write | no → **experimental** | `variable set NAME --stdin --skip-deploys`; `variable list --json` has values |
| `render` | REST | read-write | no → **experimental** | `PUT /v1/services/{id}/env-vars/{key}` (body); token `RENDER_API_KEY` |
| `netlify` | netlify-cli | write-only, **argv**, opt-in | no → **experimental** | `env:set KEY VALUE` takes argv only; refused unless `allow_argv_secrets`; `env:list --json` for matching |
| `latchkey` | latchkey | write-only, **argv**, opt-in | no → **experimental** | `auth set <service> -H "Authorization: Bearer <key>"`; refused unless global `allow_argv_secrets: true` and listed; otherwise shown as detect-only. Service must be built in or `latchkey services register`ed. Revoke leaves the dead key (no marker to check) and names `latchkey auth clear <service>` |
| `authsome`, `onecli` | — | detect only | yes | `keyrack stores` explains how they get keys (authsome: `.env` + `authsome onboard`; OneCLI: its dashboard or `onecli vaults items add`) |

Experimental stores only work when listed in the global config. Write-only stores can't be reuse sources.

### Config

`~/.keyrack/config.json` (0600; created with `install_salt` on first use). The **only** place that may define stores, endpoints, binaries or env forwarding:

```json
{
  "version": 1,
  "install_salt": "…",
  "recovery": "keychain",
  "default": ["env", "op"],
  "reuse_from": ["op"],
  "sites": {"openai": {"stores": ["env", "op", "gh-secret"]}},
  "stores": {
    "op": {"vault": "Keyrack", "forward_env": ["OP_SERVICE_ACCOUNT_TOKEN"]},
    "vault": {"addr": "https://vault.example.com", "mount": "secret"},
    "aws-sm": {"region": "us-east-1", "endpoint": "https://secretsmanager.us-east-1.amazonaws.com"},
    "gh-secret": {"repo": "me/app"},
    "azure-kv": {"vault": "my-kv"}
  },
  "allow_argv_secrets": false
}
```

Per-project `.keyrack.json` (safe to commit): `{"stores": [...], "sites": {"<site>": {"stores": [...]}}, "store_options": {"op": {"vault": "Dev"}}, "strict": true, "env_file": ".env.local"}`. It may only choose stores the global config enables (listed anywhere in it, or the built-in default) and set options marked project-safe; it can never define stores, endpoints, binaries, env forwarding or argv secrets. `strict` makes not-ready stores fatal even on reuse. **No `KEYRACK_*` env var selects or redirects a store.**

Project `sites.<site>` entries may hold only `stores`, `var` (the name the app reads, when it isn't the recipe's `envVar`), `perms`/`scope` (what `keyrack up` asks for; same allowlist as the ledger) and `label` or `id` (which key; see "Labels and choosing a key"); `kgstores.config.check_project` enforces the shape.

### Permissions and scope (kgstores/perms.py)

- Ledger entries may carry `perms` (sorted list), `scope` (dict), `permsSource` (`recipe|user|import|site`) and `permsAt`. Missing = unknown (old ledgers need no migration). `Ledger.save` refuses invalid values: perms/scope values are `[a-z0-9:._*-]` ≤ 64 chars (scope names `[a-z][a-z0-9_.-]` ≤ 32), ≤ 32 perms / ≤ 12 scope pairs, and nothing that looks like a key (KEY_RE shape) or contains `@`.
- **They record what the user/recipe/import said. Keyrack never verifies them with the site.** Docs and output say so.
- Match (`perms.matches`): every requested perm granted (equal, or a `*` segment in a granted perm with the same segment count ≥ 2; bare `*`/`admin` only grant themselves) and every requested scope pair equal (key value `*` = any). Unknown never satisfies a request.
- `Flow.get(perms=, scope=)`: `_reuse` and `_adopt` consider only matching keys; no match → mint (recorded via `Flow.new_key_perms`: recipe `perms` if declared, else the requested; requested scope) with `perms.why_none()` in `notes` (and in the MintFailed hints, the `reuse_only` human action, and the no-mint needs_human). A recipe whose declared `perms` don't cover the request → needs_human (import it instead), no mint. No request = old behaviour.
- `keyrack.result/1` gained `perms`/`scope` (null = unknown); `list --json`, `where --json`, `perms --json` (`keyrack.perms/1`) carry them plus `permsSource`/`permsAt`. `keyrack perms <site>` with several keys → exit 2 and a list (ask for the key id).
- Portability: `KeyCtx.meta` = `perms.encode()` text (`"p1,p2;k=v"`); `op` (field), `bw` (custom field), `vault` (`custom_metadata`, ≤ 512 bytes), `infisical` (`secretMetadata`), `aws-sm` (tag, `b32-` base32, ≤ 256) and `gcp-sm` (labels `keyrack_perms_0..7`, base32 split into 63-char pieces) write it on create; `Store.meta(ptr)` reads it back and `_adopt` records it (`permsSource: "import"`). Keychain/secret-tool are local-only (no portability to gain), others can't: adoption leaves perms unknown. `keyrack perms` edits only the ledger, not stored metadata.

### Labels and choosing a key (kgstores/labels.py)

- Reuse never picks silently: `Flow._reuse` with more than one live (status `active`) matching key returns `needs_human` (exit 2), `action: "ambiguous"`, `candidates` (`labels.candidate`: key_id, label, site, account, status, hint, createdAt, perms, scope; never values). Exactly one → reused as before. `reuse_only` (`up` phase 1) refuses the same way, so `up` mints nothing for that site. Adoption is unchanged (it only runs when no ledger key matches).
- `Flow.get(pick_label=)`: reuse only live keys of that site with that label (perms/scope still filter); none → skip adoption and mint with that label (the site gets it too, via the recipe's `{label}`). A label held only by revoked/other-site keys doesn't block. A live same-site key with it that doesn't match (or `--new`) → `label_taken`, exit 2, no mint. `pick_id=`: exact id or unique prefix; missing/ambiguous prefix/other site/not active/lacking perms/failing check → `not_found`, exit 2; never mints or adopts. The helper takes `label`/`key_id` in the `/request` body (400 on bad shape).
- Text rules: lookups need the `label` identifier allowlist; a *new* label (mint, rename, `import --label`) must also pass the perms secret check (no KEY_RE shape, no `@`). The helper's automatic `keyrack-<project>-<date>` labels can look key-shaped, so they can be picked but not given. Unique per site + account among live keys (unknown account = same as any).
- `keyrack label` edits only the ledger: no store stores the label (stores carry id, site and perms metadata). The first rename keeps the old name as `siteLabel`; `revoke_identity`/`match` use `labels.site_label(e)` so row-text matching (`{label}({last3})`) still finds the row. `list` shows the label right after the id (and "on site: …" when it differs); `list --label` is an `fnmatchcase` glob.

### Cloudflare API tokens (kgstores/cloudflare.py)

- `get cloudflare` (except `--label keyrack-token-creator`, which runs the browser recipe) is routed in the CLI process (`cmd_get`, and `request_get` for `up`) to `kgcf.run_get`: perms/scope → permission groups (live list via the creator, cached in `~/.keyrack/cloudflare.json`) → policies → `POST /user/tokens` as the `mint` callable of `Flow.get` → read back `GET /user/tokens/{id}` → ledger `perms` (canonical aliases or `cf:<slug>`), `scope` (`account=<id[:8]>`, `zone`, `bucket`), `permsSource: "cloudflare-api"`, `apiMinted: "cloudflare"`, `cloudflare: {tokenId, accountId, zoneId, policies, ip, expiresOn}`, `validUntil`. Recipe field `apiMint: "cloudflare"` (lint: only that value) routes another site here.
- The token creator: ledger label `keyrack-token-creator`, perms `api_tokens:edit`, value in the recovery store; `keyrack cloudflare setup [--paste] [--account]`. Never minted or handed out by an ordinary request (user-level groups are refused, `--perm` is required).
- `check` uses `/user/tokens/verify`; `perms <id> --verify` re-reads; `revoke` uses `DELETE /user/tokens/{id}` then `Flow.cleanup` (also the `derivedFrom` S3 entries). `--format s3`: token to the recovery store only, `R2_ACCESS_KEY_ID` (token id) + `R2_SECRET_ACCESS_KEY` (sha256 hex) as two linked entries without perms.
- HTTPS to api.cloudflare.com/client/v4 only, no redirects or env proxies, timeouts, redacted errors. Tests: `tests/test_cloudflare.py` (fake API transport). No expiry only with `--scope ttl=none`.

### `keyrack init` / `keyrack up` (kgstores/project.py + `cmd_init`/`cmd_up` in `keyrack`)

- `init` scans (skips node_modules/.git/vendor/venv/dist/build; ≤ 5000 files, ≤ 512 KB each), maps names to recipes, and builds `.keyrack.json`. Vault/deploy detection is a **hint**: a store is written only if the global config enables it (project files can't enable stores; init never edits the global config). Detected + ready but not enabled → "suggested" with the global change; otherwise "detected but not set up: <next step>". `.env` values are never kept: only names and whether a value is an `op://` reference.
- An existing `.keyrack.json` is only ever **added to** (`merge_additive`; your values win and are reported as kept), shown as a diff, and confirmed (y/N on a TTY; `--yes`; no TTY → exit 2, nothing written). The result is validated with `check_project` + `plan()` before writing and loaded back after.
- `up`: helper `/health` → reuse-only `get` per site (`reuse_only` → `Flow.get` returns `needs_human`/`mint_needed` instead of minting) → `Flow.not_ready()` over the union of every site's targets (any → exit 2, no mint) → normal `get` per remaining site. `--dry-run` = `dry_get_report(contact=False)` per site + the readiness list; it contacts nothing.
- Keyrack only places keys; vaults deliver them (`doppler run`, `op run --env-file`, framework `.env` loading, GitHub secrets). Both commands print the run command (`kgstores.project.run_command`).

Precedence for the delivery set: `--to` > project (site, then default) > global `sites.<site>.stores` > global `default` > built-in `["env", <recovery>]` (today's behaviour). The recovery store is always added. `--to a,b:k=v,k2=v2` may name any non-experimental built-in store; inline options are limited to each store's `inline` list (vault/folder/project/repo/app names; never endpoints).

### Security rules (enforced; see tests)

- Secrets travel as `Secret` (redacted repr/str/format; refuses copy/serialisation). `.reveal()` only where the value goes to stdin, a request body or a 0600 temp file.
- `kgstores/runner.py` is the only subprocess path for stores (env_file uses plain `git` for ignore checks): `shell=False`, binary resolved to an absolute path at call time (or pinned with global `stores.<name>.bin`), env built from scratch (`PATH HOME USER LOGNAME LANG LC_ALL TMPDIR` + that store's allowlisted auth vars), stdin supplied or `/dev/null`, own session (no TTY), timeout kills the process group, output captured and redacted (raw/base64/hex/urlencoded/JSON forms). It refuses a secret in argv or env. Temp files: `~/.keyrack/run/` (0700), 0600, deleted in `finally`.
- Stores that can only take a value in argv are refused unless global `allow_argv_secrets: true`. Only `latchkey` and `netlify` do (the registry test's opt-in list). The runner's argv check is lifted per call only via `Store.cli(argv_secret_ok=True)`, which requires `caps.argv_secret` and the `_allow_argv` flag that `Flow.store` sets solely from the global config.
- Every identifier is allowlist-validated at the helper/CLI boundary and again in the adapter (`kgstores.base.validate`). Pointers from the ledger are re-parsed strictly before use.
- The ledger holds metadata and pointers only; `Ledger.save` refuses a pointer that looks like a path.
- Never print a key anywhere; there is no agent-facing reveal/read command. Tool output reaches the user only as a redacted one-line reason.
- `get --json` / agent output: `keyrack.result/1` = `{schema, status: ok|partial|needs_human|error, action, site, key_id, hint, var, delivered[], pending[], human: {who, action, then?}, error, notes, exit}`; exit 0 ok, 2 needs human, 3 partial delivery, 1 error.

### Adding a store

1. Check the tool's real flags in its official docs; set `verified_docs` (False ⇒ `experimental = True`).
2. Subclass `Store` in `kgstores/<name>.py`: `caps`, `binary`, `auth_env`, `options` (with where each may be set), `status/store/read/find/delete/describe`. Secret only via stdin/body/`secret_file`. Mark items (tag/field/metadata `managed_by=keyrack`, `keyrack_id`) and check the marker + id before deleting.
3. Add it to `registry.py`, an emulator to `tests/fakes/fakecli.py` (or a fake REST handler) and a `SPECS` row in `tests/test_store_contract.py`. The registry test fails until you do.
4. Make it a full store (below): `detect_rules`, `list_by` + `list_held` (+ `held_secret` / `digest`), `after` + `after_command`, and tests in `tests/test_stores.py`.

## Stores, where, rotate (kgstores/stores.py, where.py, scan.py, fingerprint.py, rotate.py)

Built 2026-12-05 from `docs/stores-plan.md`. Recipes say where a key comes **from**; stores say where it
**lives**. Every `Store` class in `kgstores/` is one store. Stores stay reviewed Python here, never downloadable JSON.

- **Store interface** (class attributes on `Store`): `detect_rules` (a table: `{file|dir, why, opts: {opt: (file,
  "re"|"json"|"text", pattern)}}`, read by `stores.detect_table`, which `project.markers` also uses), `list_by`
  (`None` | `value` | `digest` | `date` | `name`), `list_held()` (names, updated, digest; never values),
  `held_secret(row)` (value stores; in memory only), `digest(secret)` + `digest_verified`, `after`
  (`none|restart|redeploy|reload`) + `after_command(ptr)`, `redeploy(ptr)` (only `fly`). Custom detectors:
  `detect_github` (repo, `environment:` and Dependabot secrets → gh-secret `env`/`app` options), `detect_misc`
  (docker-compose `env_file`, AWS SSM/Secrets Manager references as hints).
- **Certainty** (`stores.certainty`): `fingerprint` (read back, hash equal) > `digest` (verified schemes only:
  Supabase = sha256(value), checked live with a known value; Fly's digest is keyed server-side and never
  used) > `delivery` (a ledger pointer, not updated after our write + 2 min) > `name+date` (no pointer, updated
  within 10 min of the key's creation) > `none`. Confirmed = the first three.
- **Fingerprints:** `fingerprint` = `h1:` + HMAC-SHA256(salt, value)[:32 hex]; 32-byte salt in the Keychain
  (service `keyrack-fingerprint`, account `salt:install`, via `security -i` stdin), secret-tool on Linux, else
  `~/.keyrack/fp_salt` (0600). `record_new` writes it; `where --backfill` / `where` / `rotate` backfill rows whose
  value is readable. Tests use the file backend (`fingerprint.DEFAULT_BACKEND = "file"` in `_kg.py`) so the fake
  Keychain holds only store items. Pointers now carry `name` (the key's name in that store).
- **`where`** (`keyrack.where/2`): `where <id|label>` = pointers checked live (`verify_pointer`; `.env` pointers only
  inside their project) + the local scan; `--repo` adds store listings. `where --repo` = `stores.where_repo`
  (key-like names the code needs + names each detected store has → ledger key + certainty, or `key_id: null`
  "unknown copy"). The scanner (`scan.py`) reads a fixed list of places (repo files, git history via `git log -S<hint
  head>` capped at 200 commits/64 MB/60 s, shell history, rc/dotfiles, `~/.config` depth 3, global
  `"where": {"paths", "exclude"}`), never `scan.DENY` (browser, mail, messages, photos, key stores), narrows by hint
  and confirms by fingerprint (or sha256). It outputs path, line, var, key id; `couldn't read: grant access` for
  PermissionError (TCC); findings for shell/git history. Paths are never stored.
- **`rotate`** (`keyrack.rotate/1`): state on the old row's `rotation` (`minting → writing → retiring → finished`,
  or `aborted`), targets without paths. The old row is `retiring` while minting (frees its label for the new key;
  `_reuse` only takes `active`). Mint: browser recipe via the helper (`get --new --to <recovery> --label`), or
  `kgcf.run_get` for API-minted Cloudflare tokens (same perms, account/zone/bucket/ip). Check: recipe `check` /
  Cloudflare verify; `False` → revoke the new key (else `orphan`, label `orphan-<id>`), old back to `active`.
  Preflight: every write target's store and the recovery store must be ready (`status()`) before the old row is
  touched; otherwise exit 2 `locked_store`, nothing changed.
  Writes go through `Flow._deliver` (pending → `keyrack sync`), per-target state for `--resume`. `--finish`:
  only `retiring` rows past `graceUntil`, skipped while `last_used` (Cloudflare `last_used_on`; `NEVER` = checked,
  never used) is after the rotation. No usage signal: `held` (exit 2) if unconfirmed/by-hand/unwritable places were
  left, else wait 7 days after the writes unless the user set `--grace`. Revoke: Cloudflare API, or the helper (which now accepts `retiring`/`orphan`;
  an older running helper gets a one-call status flip). The old key's places that the new key took are kept by
  `_superseded`. Never rotates `keyrack-token-creator` or derived (S3) rows.

## How to build

### Dev loop

1. `./keyrack serve` (run it in the background). After editing `keyrack`, restart it: `pkill -f "keyrack serve"`, then serve again.
2. After editing `extension/*`, run `./keyrack reload`. The extension reloads itself, with no trip to `chrome://extensions`.
   - Pages already open keep the old content scripts until they navigate.
   - The first load (or a moved folder) needs "Load unpacked" by the human.
3. Check syntax before reloading: `node --check extension/*.js` and `python3 -c "import ast;ast.parse(open('keyrack').read())"`.
4. To see what the extension sees, use `keyrack look` (keys masked) or `keyrack screenshot /tmp/x.png`, then view the image. Don't guess at UI behaviour.
5. Use `bash -c` for shell loops over word lists. zsh doesn't word-split `$VAR`.

### Teaching a new site (drive mode)

1. Run `keyrack open <site> --fresh`, then `look` to find Settings → API keys. Use `click` by visible text.
2. `rows <keysPage>` checks that masked key rows are detected and shows which internal IDs exist.
3. **Stop before the final "create" click unless the human has approved creating a key on that account.**
4. With approval: click create, `readkey --prefix … --site …`, close the "shown once" dialog, then `save <site>`.
5. Add `keysPage`, `check` and `revoke` to the recipe by hand. Learn the revoke flow by probing with `rowclick … --confirm "§decline§"`, which declines any popup.
6. Verify with `keyrack get <site> --new` (a replay) and `keyrack revoke <id> --yes`. Then hit the site's API with the dead key and expect a 401/403.
7. To publish it: copy `~/.keyrack/recipes/<site>.json` into `recipes/`, add `domains`, set `learnedBy: "maintainer"` and `verified.level` to what you actually saw (`canary`, `minted` or `lifecycle`), remove anything personal, and run `./keyrack recipe lint`. Pushing to master publishes it (once the signing secrets exist).

### Several Chrome profiles

- Keyrack can be loaded in more than one Chrome profile. Each copy sends its profile email (`X-Keyrack-Profile`) when it polls, and the helper only hands it jobs for that profile.
- `keyrack profiles [--json]` (`keyrack.profiles/1`) lists the profiles (connected or just seen before, with firstSeen/lastSeen) and the per-site table: site, profile, site account, state (signed-in / signed-out / unknown), when it was checked, source (scan / mint / manual). A first `/next` poll from an unknown profile records it in `sites.json`.
- Two files in `~/.keyrack/`. `profiles.json` (`{site: profile}`) is hand-written or set with `keyrack profiles set|unset <site> [profile]`: **manual, authoritative, never written by a scan or a run**. `sites.json` (`keyrack.sites/1`, `kgstores/siteprofiles.py`) is learned: `{profiles: {email: {firstSeen, lastSeen}}, sites: {site: [{profile, account, state, checkedAt, source}]}}`, one row per (site, profile); a bare `{site: [rows]}` or `{site: "profile"}` file is migrated on load. No cookie values, keys or page URLs.
- Routing (`kgsites.route`, via `pick_profile`; never guesses): `--profile` (or `KEYRACK_PROFILE`); with `--account <site login>` (on `get`/`up`/`rotate`) the one connected profile recorded signed-in as that login; else the manual `profiles.json` entry if that profile is connected; else the one connected profile recorded signed-in; several signed in -> 409 `kind: ambiguous` listing profile + site account and how to choose (`get` exits 2 `needs_human`; `res.profiles` has the candidates); none signed in with several connected -> 409 telling the human to sign in, then `profiles scan`; a single connected profile is used as before. Drive commands (`open`, `click`, `look`…) have no site, so pass `--profile` when more than one copy is connected. `revoke` prefers the profile the ledger says made the key.
- `keyrack profiles scan [site...]` (default: every recipe) sends a **`probe` job** (engine 5) to each connected profile, one profile and one site at a time. `probeSite` in `background.js` never creates or clicks anything: recipe `loginCookie` presence first (no tab); else one background tab on `keysPage` (or `startUrl`), closed afterwards, checked against `loginPatterns` and `looksLikeLogin`; the site account is read when the recipe has `account` info. 30 s per site. A start page that is not the keys page can only prove signed-out (else `unknown`). The pure decision is `classifyProbe` in `extension/probe.js` (tests: `tests/probe.test.js`); mail/calendar/banking hosts are refused (`sensitiveHost`). An extension older than engine 5 is skipped with a message.
- Learning: every successful mint and revoke records `{site, profile, account, source: mint}`; a canary (`sites test`) records scan results; a run that ends at a login page (`needs-login`) records signed-out for that profile, so the next routing sees it. `sites test` no longer writes `profiles.json`.

### Which account is logged in

- `pageAccount` tries, in order: the recipe's `account: {url, field}` (the site's own whoami endpoint, called with the session); Clerk's in-page user; an email on the page or in avatar attributes; Firebase's IndexedDB user.
- The site account can differ from the Chrome profile (e.g. OpenRouter opened in a work Chrome profile can be signed in with a personal account). The ledger stores the site account.

### Cookie banners

- `doStep` declines consent banners ("Reject all", "Decline", "Only necessary"…, plus OneTrust/Cookiebot/CookieYes IDs) or closes them with their own close control, and never accepts. Consent dialogs are excluded from the "click inside the open dialog first" rule.
- Promo/onboarding modals (no form fields, an explicit close control, promo wording, not holding the step's exact target) are closed with that control before acting; nothing else inside them is ever clicked.
- Next: embed DuckDuckGo `@duckduckgo/autoconsent` (MPL-2.0, maintained, `autoAction: 'optOut'`) for wide coverage; keep the text fallback.

### Invariants (don't break these)

- **The agent never sees a key.**
  - `look` and `rows` mask key-like strings.
  - `readkey`/`get` write only to the configured stores, and print the env var name, a hint and where it went.
  - Never echo, log or commit a key, and never put one on a command line or in a child's env (see "Stores: security rules"; the one exception is the opt-in `latchkey` store).
  - A pasted key (finish by hand) goes popup → background → localhost HTTP body only.
  - `net-hook.js` reads bodies only while armed by a run; it keeps one string and never logs or posts it.
- **The ledger holds no file paths and no secrets.** It records identity and origin (`site`, `account`, `label`, `hint`, `sha256`, `siteRecord`) plus pointers (`store`, `loc`, `scope`; `.env` by project id). The user decided this: the ledger must not be a map to secrets.
- **Keep the site's masked display verbatim** (`siteRecord.display`). Don't add a second hash.
- **Confidence is never upgraded.** `certain` comes from the before/after diff at creation; `strong` means the mask fits exactly one row with at least 6 random characters visible. An internal-ID match only pins the row.
- **Revoke is row-scoped, with every check passing:**
  - confidence is certain or strong;
  - the row identity is known (`siteRecord.rowBy`): the site key ID; or, when the page has no non-key-like ID, a masked display that exactly one row shows (and, with the key, exactly one display fits); or the recipe's `rowText` filled with our label and key suffix, found in exactly one row. Never a row position or a name alone;
  - exactly one row matches;
  - the clicked row's display equals the ledger's;
  - a native confirm is answered OK only when its text matches;
  - every other identity the ledger has (`expectDisplay`, `expectRowText`, the key's name) is checked in the page **before** the row is clicked; structural attributes (`data-component`, `data-source-file`, test ids, CamelCase component names) and an id shared by several rows are never a site key ID (Cohere 2026-12-05: `data-component=ApiKeyName` pinned the other key's row once ours was gone);
  - the row button must be the only match in that row; the menu item must be in the menu that button controls; the confirm button is looked for only in the one dialog that opened after the click, never on the page behind it; a dialog that shows a key name or a (masked) key must show ours and no other row's, else `revoke-refused`;
  - a revoke is never retried: refusals are final, an unacknowledged revoke job is failed instead of requeued, a timed-out one is withdrawn, and only one revoke runs at a time, in its own tab;
  - the row is verified gone afterwards (empty-state rows like "No tokens yet" are not rows);
  - a dialog that opens when the recipe has no `confirmButton` stops the run (`kind: confirm-unhandled`), never counted as success.
- **Jobs must be acked** within 5 seconds or the helper requeues them, so extension reloads don't lose jobs.
- **Recipes are declarative data; no remote code**, ever. The feed only adds data the existing engine interprets (`textRe` is data too: lint-limited, anchored, compiled by the engine).
- **Never click a `mints` step twice** unless nothing at all happened after the first click (`clickUntil`).
- **A recipe acts only on its own `domains`:** the extension refuses goto/click/fill elsewhere (login/SSO pages exempt), and the helper never sends a key to a `check.url` off those domains.
- **Run errors carry a fixed `kind`, step index and action**, never page text, so they can go into reports as they are.
- **Helper security:** bind to localhost only and require the `X-Keyrack` header. Reject web origins (only `chrome-extension://` or no Origin). `/request` is CLI-only.
- **Clicks prefer elements inside an open dialog.** Links with `target` open in the same tab.
- **Drive tabs:** `--session ID` (or `KEYRACK_SESSION`) gives each agent its own work tab and recording; without it, the one shared tab. get/revoke jobs run in their own tabs, which a drive session never adopts. A drive `click` on a delete/revoke-like label must match exactly one element (use `rowclick`), and drive clicks also match `data-identifier`/`data-email`/aria-labels (account choosers).
- **Login detection:** a password field alone isn't a login page (settings pages have change-password forms): it takes a login-like URL, or a password field with a sign-in button, no change-password fields and no app navigation.
- **Check requests** send `User-Agent: keyrack/0.2`; a 403 with an HTML/Cloudflare challenge body is `unknown`, not unauthorised.

### Human-in-the-loop rules

- **Ask the human before any of these:** creating a real key (it uses the account's key cap, e.g. Virlo allows 10 per team); approving an OAuth connection; accepting terms; signing in or up; revoking anything that isn't a Keyrack-made test key.
- Logins, 2FA, CAPTCHAs and paid-plan gates are the human's job. The extension detects login pages (`loginPatterns`, the login wall heuristics, and `loginCookie` when the optional `cookies` permission is granted) and waits. `reauthPatterns` screens get the same treatment (badge AUTH, window focused).
- **Finish by hand:** a run that fails at or after the mint step may have made a key, so it is never retried. Helper jobs carry a single-use token (helper memory, 30 minutes, with the delivery context); `get` answers `needs_human` (exit 2) "finish by hand in the Keyrack popup"; the popup shows the keys page and a password-type paste box; `POST /manual` (extension origin only) validates (prefix, key pattern, recipe `check`) and delivers through `record_new`, replacing the pending ledger row. Popup runs without a token store the paste like `keyrack import`.
- Never drive sensitive tabs (mail, banking or brokerage such as Groww, calendar) beyond what a task needs.
- The extension lives in the human's **main** Chrome profile. The Claude in Chrome tool may be connected to *different* profiles, so don't assume they're the same browser.

### Testing

- Unit tests: `python3 -m unittest discover tests` (lint, scrubber, bundle/sign/verify incl. RFC 8032 vectors and the pure-Python path, resolution order, feed pull/rollback, engine gating and job flow against the HTTP handler on a random port, CLI with a stubbed helper, finish by hand, dry-run, validity) and `node --test tests/` (extension `feed.js`, `scrub.js`, and `engine.js`/`net-hook.js` against `tests/recordings/` in `tests/minidom.js`). A new recording: replace every key with `@@FAKEKEY(prefix,len)@@` / `@@FAKEHEX(n)@@` and add new elements with `insert` actions (a key must not sit hidden in the page before the click). Then `node --check extension/*.js` and `./keyrack recipe lint`. CI runs these plus the schema check, an ephemeral sign/verify round trip and `tools/pii_check.py`.
- Tests never need a browser and never touch `~/.keyrack` (HOME is a temp folder), real keys or real vaults: every store CLI (`security`, `op`, `gh`, …) is a fake first on PATH, Vault/Infisical are fake HTTP servers on random ports, and nothing talks to a helper on 8799. Signing tests use throwaway keys. CI runs Python 3.9 (the floor) and 3.11.
- `test_init_up`: fixture repos in `tests/fixtures/repos/` (copied to a temp dir and `git init`ed; no key-shaped strings), detection, refusal to pick non-enabled stores, non-TTY/TTY/`--yes` behaviour, additive merge, and `up` ordering / readiness gate / exit codes against a fake helper on a random port.
- `test_labels`: label/id pick, ambiguity refusal + candidates (flow, CLI JSON, `up`, dry-run), `keyrack label` (siteLabel, uniqueness, validation), `list --label`, `.keyrack.json` label/id, helper `/request` label.
- Store tests: `test_store_core` (Secret, validation fuzz, runner, Keychain injection fuzz), `test_config` (precedence, project limits), `test_store_contract` (every store), `test_flow` (fan-out → pending → sync, recovery missing, revoke partial, migration), `test_cli_stores`.
- Live store tests (opt-in, never in CI): `tools/live_stores.sh [store ...]` brings up throwaway local services (dev Vault/OpenBao, LocalStack, Vaultwarden, self-hosted Infisical, a Linux container with pass + gnome-keyring), runs `tests/live/` with `KEYRACK_LIVE=1` and a `kgtest_FAKE_` key through `Flow`, checks argv/env/`ps`/output/ledger for the value, and tears everything down. Results and versions: `docs/research/stores-live-results.md`.
- The browser side still needs real end-to-end runs: before claiming an engine change works, run it against a real site and check the effect independently: the site's API (200/401), `keyrack rows`, the ledger file and the Keychain (`security find-generic-password -s keyrack`).
- Recordings cover the engine logic; real Chrome behaviour (executeScript, tabs, the hook at document_start, the cookies API) still needs a live check. Migrate a recipe to `readKey.from: "response"` (e.g. OpenRouter) only after seeing its create request live.

## Roadmap

1. **Fix the known detector issues:**
   - key-like false positives without a prefix (model names);
   - mask false positives ("users...");
   - over-expanded rows when only one key exists;
   - account detection should handle usernames, not only emails.
2. **More sites:** finish Hugging Face, then OpenRouter, Groq and others once the human is logged in. Add a one-time "log in to these consoles" checklist.
3. **Self-healing:** on a step failure, fall back to drive-style exploration, finish the job and save a new recipe version. Add canary runs that stop before create.
4. **Delivery targets.** Built 2026-12-04 as stores (see "Stores"); authsome/OneCLI are detect-only. Original notes (2026-12-03), kept for context: **both ways**, as a choice.
   - `keyrack get <site> --to authsome`: the key goes into authsome, and the agent runs `authsome run -- cmd`. The agent never sees the key, so this is the preferred mode.
   - `keyrack get <site> --to env`: `.env` (chmod 600, gitignored). The agent can read it; Keyrack says so.
   - Set the default once in `~/.keyrack/config` (`deliver = authsome|env`) and override with `--to`.
   - A recipe can say `deliver: env` for sites whose SDKs don't work through authsome's proxy (test per site; how authsome injects into HTTPS is still unverified).
   - Without authsome installed, fall back to `.env` with a one-time notice.
   - Don't deliver to both by default, since a key in `.env` defeats the hiding. Allow it only behind an explicit flag.
   - The ledger is identical in every mode.
   - Later targets: TwoCLI (`create-secret` + `grant`) for multi-agent servers.
   - **Separately:** reusing a key can be automatic, but *creating* a new key on a site needs the human's one-tap approval the first time per site.
5. **Watcher:** when the human opens a known keys page, diff the rows against the last visit and log keys created, revoked or renamed by hand. Offer to save a hand-made key.
6. **Docs-first learning:** use `llms.txt` or the auth docs to draft a recipe, then confirm it in the browser.
7. **Before anyone else uses it:**
   - per-site host permissions instead of `<all_urls>`;
   - a per-site "allow agent" approval;
   - Chrome Web Store review;
   - ~~a signed first-party recipe feed~~ built (2026-12-04); still needs the real signing key, the `keyrack-recipes` Pages repo and the secrets (see `docs/recipe-system-plan.md` E).

## Conventions

- Python is standard library only at runtime (no pip install needed; `cryptography` is optional). CI may pip install test tools. The extension is plain JS with no build step.
- Keep both sides small and readable. In-page functions (`doStep`, `readKey`, `listKeyRows`, `describePage`, `pageAccount`) must be self-contained, because they're serialised into the page.
- Commit with descriptive messages and push to `origin` (private: github.com/indraneelk/keyrack).
- Paths are relative to the script (`Path(__file__).resolve().parent`), never a hardcoded checkout folder, so the repo can live anywhere.

## Keystand (the Deno build, was keyrack-next)

Plan: `docs/keyrack-v2-plan.md` (phases, permissions, recipe v2, MCP, trust pipeline, distribution). The Python
`keyrack` stays the product until the Deno build reaches parity (Phase 4); never change its behaviour for the port.

**Renamed 2026-12-06: keyrack-next -> Keystand (command `keystand`).** The Python build stays `keyrack` and the two
run side by side for a week sharing data, so only the product name changed in the Deno build; every shared
interface kept its `keyrack` spelling. Older text below that says `keyrack-next` means `keystand`.
- **Renamed:** binaries `dist/keystand` and `dist/keystand-helper` (`tools/compile.ts`), CLI program name, usage/help
  and user-facing messages/hints, `claude mcp add keystand -- keystand mcp`, MCP server name `keystand` and tools
  `keystand_*` (was `keyrack_*`), `/health` `helper: "keystand"`, extension user-visible name (manifest, popup title)
  and the popup's pairing hint (`keystand pair <code>`), `skills/keystand/SKILL.md` (for this CLI; `keystand skill-md`
  prints it, embedded as `src/generated/skill.ts` by `tools/compile.ts`; `skills/keyrack/` stays for Python).
- **Env vars:** `compat.env()` (`src/core/compat.ts`, the only reader) takes `KEYSTAND_<NAME>`, then `KEYRACK_<NAME>`,
  then `KEYGAL_<NAME>` (test: `tests/deno/core_test.ts`). `KEYSTAND_*` is also in the baked `--allow-env` and in the
  env deny prefixes. Python reads only `KEYRACK_*`/`KEYGAL_*`.
- **Hints that stay `keyrack`:** anything that tells the user to run a Python-only command (`keyrack cloudflare
  setup`, `keyrack reload`, `keyrack recipe rm|submit`, `keyrack list --check`, `keyrack gmail`, the Python `keyrack
  list` ledger migration, `keyrack get` fallbacks for MCP tools not ported).
- **Kept as `keyrack` until Python retires, then renamed (each one is shared with the Python build or the
  extension):** data dir `~/.keyrack` and `~/.keyrack/next/`, `keyrack.db`, `ledger.json`, `config.json`, project
  file `.keyrack.json`; port 8798, `X-Keyrack*` headers, pairing tokens; the feed URL, the `keyrack-recipes` repo,
  `TRUSTED_KEYS`; the JSON schema names (`keyrack.result/1`, `keyrack.list/1`, `keyrack.dryrun/1`, ... Python and
  agents parse them; Keystand keeps emitting them); v2 recipe step names `keyrack.mint|fill|select|readKey|gmailCode`
  and the `keyrack` extras field; Keychain service names, store markers and item names (KeyGal spelling, see "Renamed
  from KeyGal"); the extension's internal identifiers (`data-keyrack-*`, `__keyrackSnap`, message names); the
  `tools/canary.sh` launchd label. Listed as intentional difference D29 in `tests/deno/DIFFERENCES.md`.

- Phase 1 (done 2026-12-05): `deno.json` (no imports, `lock: false`, **zero dependencies**, not even `@std`),
  `src/core/` (patterns, Python-exact JSON/repr/urlsplit, fs guard, compat, perms, labels, ledger, config +
  `stores_table.json` exported by `tools/export_store_table.py`, siteprofiles, scrub, feed, resolve),
  `src/core/recipe/` (types, lint_v1 = exact port of `lint_recipe`, lint_v2 + registry/risky-page rules,
  convert v1<->v2, Chrome Recorder import), `src/extension/snapshot.ts` (built to `extension/snapshot.js`,
  job type `snapshot`; no ENGINE bump), `src/cli/main.ts`, `sites/registry.json`, `recipes/v2/` (generated by
  `keyrack-next recipe convert`; v1 files stay the source of truth until Phase 2), `schema/recipe.v2.schema.json`.
- Tasks: `deno task test` (tests/deno/, incl. differential tests against the Python build via
  `tests/deno/py_oracle.py`), `deno task build` (extension JS from TS; `--check` in CI), `deno task compile`
  (`dist/keyrack-next`, permissions from `src/permissions.ts`), `deno task check|lint|fmt`.
- Only `src/core/fs.ts` may touch the disk (test-enforced); baked permissions can't name `~/.keyrack` (Deno
  doesn't expand `~`/`$HOME`), see plan §0. Intentional Python/TS differences: `tests/deno/DIFFERENCES.md`.
- Phase 2 (done 2026-12-05): `keyrack-next serve` on **127.0.0.1:8798** next to the Python helper on 8799
  (`src/helper/`: JobBox, `/next /ack /result /health /recipes /profiles`, feed pull, routing, `check`, canary/probe
  jobs; **no minting**); pairing (`keyrack-next pair <code>`; tokens in `~/.keyrack/next/`); session-bound drive
  (`session start <site>`, `open/snapshot/look/click/fill/rows/info`, no agent screenshot, `debug screenshot` is
  human-only); `get --dry-run` (= Python's report, `tests/deno/dryrun_test.ts`); `recipe test <site> [--v2]`; site
  briefs (`briefs/*.json`, `schema/brief.v1.schema.json`, `brief lint|show`, `info <site>`; registry `docs` hosts).
  Extension ENGINE 6 polls both helpers; 8798 jobs reach only `handleNextJob`. Two binaries: `dist/keyrack-next`
  (CLI, net only 8798) and `dist/keyrack-next-helper` (serve; start in `$HOME`). Dev: `deno task serve`.
  Node tests: `tests/replay.test.js` (v2 engine vs v1 on the recordings + a mock dashboard per recipe),
  `tests/background.test.js` (the 8798 drive surface in a sandbox). Storage plan: §8.2 of the plan.
  `src/core/rows.ts` = the Python row-identity rules (site_id noise filter, two-proof "gone", mask+label strong;
  differential `tests/deno/rows_test.ts`). `keyrack-next check` uses two strikes before `invalid` (lifecycle
  decisions, `docs/key-lifecycle-ux.md` §8, recorded in the plan's Phase 4).
- Phase 3 (done 2026-12-05): `learn start|mint|finish|test|undo|show` (recorded v2 steps from snapshot refs, brief
  priors, finish builds + lints + saves to `~/.keyrack/recipes`; the learn-mint key stays in the extension's memory for
  the live test), `heal <site>` / `heal apply <ref>` (stop before a step whose selectors all fail, never past a mint;
  user copy only), `keyrack-next mcp` (hand-written stdio MCP, `src/mcp/`; `claude mcp add keyrack -- keyrack-next
  mcp`; `keyrack_get` is a dry run until Phase 4), popup Approve/Deny cards for mints and revoke, WebMCP behind
  `KEYRACK_WEBMCP=1` (`document.modelContext`), injection seams in `src/learn/hooks.ts`. Plan §9 Phase 3 status.
- Phase 4 (2026-12-05): keyrack-next really gets keys. Stores (`src/helper/stores/`), flow/rotate/where/scan
  (`src/helper/`), Cloudflare API mints (`src/helper/apimint/`), `get` (mint through the extension: 8798 `get` job),
  `revoke` behind the lifecycle decision table + popup approvals (`src/helper/sitekeys.ts`), `discover`/`identify`/
  `link`/`track`/`replace` (`src/cli/lifecycle.ts`), the key pattern catalog (`patterns/`, `src/core/catalog.ts`,
  `src/core/masks.ts`), SQLite ledger `~/.keyrack/keyrack.db` mirrored to `ledger.json` for the Python build (rules:
  plan §8.2 "As built"; `KEYRACK_LEDGER=json` turns the database off). Local commands run in the CLI process like
  the Python build; browser jobs go to the helper (`src/helper/phase4.ts`, routes `/p4/*`). Plan §9 Phase 4 status.
  `keyrack-next init` / `up` (`src/cli/init.ts`; plan + merge in `src/helper/projectplan.ts`, repo reader
  `projectscan.ts`, `src/core/difflib.ts` = Python `unified_diff`): same JSON, text, files and exit codes as Python
  (`tests/deno/init_up_test.ts` runs both side by side); `up` reuses, gates on store readiness, then mints through the
  8798 helper.
- Phase 4 also ported `doctor` and `profiles` (list/scan/set/unset) (`src/cli/profiles.ts`; same schemas, differential
  `tests/deno/profiles_test.ts`); keyrack-next's helper learns `sites.json` (poll, probe, canary, mint, revoke) while
  `profiles.json` stays manual (`profiles set|unset` only). `health` is not built: the lifecycle doc's screen needs
  findings that don't exist yet (`track` covers the tracking ones).
- Phase 4 lifecycle decisions (`src/cli/pick.ts`, `src/helper/manual.ts`): `match <id> --pick` (human TTY only; the one
  upgrade to STRONG, evidence `human-pick`, never EXACT), `resolve <id>` (human only), `forget <id>` (ledger row only,
  site untouched; human y/N or agent `--yes`). Finish by hand works on 8798: `get` jobs carry `args.manual.token`, the
  extension pastes to `POST /manual` on the helper that issued it. `.env` stays written by the helper (plan §9 Phase 4).
- Keeping the Deno tests green: a change to `patterns/*.json` must be mirrored in `tests/fixtures/masks/patterns.seed.json` (alphabets
  must be ones `reference.py`/`masks.ts` know, e.g. `base62`; the catalog test counts the key types); `engine.listKeyRows` is async,
  so tests `await` it; `tests/replay_harness.js` skips `gmailCode` steps (no inbox) and types `{code}` as `123456`.
- After changing `src/extension/*.ts` run `deno task build`; after `THIRD_PARTY_NOTICES` or `src/permissions.ts`,
  `deno task compile`. After changing a v1 recipe, `deno run -A src/cli/main.ts recipe convert`.

## Renamed from KeyGal (2026-12-05)

The product was KeyGal and stores were "sinks". Everything the old names still reach is in `kgstores/compat.py` (data dir move + symlink, `env()` for `KEYRACK_*` then `KEYGAL_*`, `.keyrack.json` then `.keygal.json`, `schema_is()` for `keygal.*` schema names), plus: the `keygal` symlink to `keyrack`; the hidden `sinks` command (`LEGACY_COMMANDS`); the helper accepting `X-KeyGal*` headers (`_hdr`, `_ok_caller`) and the CLI sending both; `config.normalize()` (`sinks`/`sink_options`); `ledger.upgrade_entry()` (pointer/pending `sink` → `store`, on every load, forever); Keychain `OLD_SERVICE = "keygal"` (read/exists/delete fallback, never written; keys are not moved) and fingerprint `OLD_SERVICE = "keygal-fingerprint"` (read, then copied to the new name); Cloudflare `CREATOR_LABELS`; the `kgsinks/` shim package (same module objects, old class names). Names written into other stores (`base.STORED_NAME`, `MARKER`, `FIELD_*`, `DEFAULT_FOLDER`) deliberately keep the KeyGal spelling. Tests: `tests/test_rename_compat.py`. Drop the one-release shims (symlink, `sinks`, `kgsinks/`, env/header fallbacks) in a later release; keep the data readers.
