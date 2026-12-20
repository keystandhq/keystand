# Stores, ledger, where and rotate

Where keys go after a mint (stores), what the ledger records, labels, permissions, Cloudflare API tokens, `init`/`up`,
`where` and `rotate`. The security rules here are enforced by tests; the short list in CLAUDE.md is the summary. Where
`docs/research/{architecture,security,stores-landscape,ux}.md` or `docs/stores-plan.md` disagree with this file, this
file wins.

## Model

- A **store** stores a key and, if it can, reads it back, finds Keystand items without a pointer, and deletes them.
  Built-in adapters only: **no webhook/http/exec/script store and no plugin loading, ever.**
- The ledger's **hint** (the only place a masked hint lives) is at most the key's first 8 and last 4 characters,
  whatever its prefix (`sk_live_…wxyz`: a long prefix leaves no random characters at the front), or `(N chars)` for a
  key under 20 characters; every path that writes one (mint, import, the popup's manual paste, adopt, discover) uses
  `key_hint` / `keyHint`.
- A **pointer** in the ledger says where a copy lives: `{store, loc, scope, at}` with no secret and no file path. A
  project `.env` is `env:<project id>:<VAR>`, project id = `p-` + sha256(install_salt + git root or folder)[:8]; the
  salt is random in the config.
- The **Keychain** (the recovery store: Keychain on macOS, `secret-tool` on Linux, the Credential Manager (`wincred`) on
  Windows, or `"recovery"` in config) is one of every project's stores by default, first in the delivery order. Turn it
  off with `"keychain": false` in `~/.keystand/config.json` (every project) or in a project's `.keystand.json` (that
  project; `true` there turns it back on). Listing it by hand (`--to env,keychain`, `stores`) keeps it either way.
- **Safety net:** a key the site shows only once must never be lost. If, after a mint, no chosen store that can read the
  key back got it (every chosen delivery failed, or only write-only stores were chosen and one failed), the key goes to
  the Keychain **temporarily**: a pointer with `"temp": true`, the failed deliveries stay in `entry.pending` (exit 3),
  and `keystand sync` delivers them from that copy and then deletes it (only an item with the Keystand marker and the
  matching id) once nothing is pending and a chosen readable store holds the key. If the safety-net copy becomes a
  chosen store later (a `get` that lists it), it stops being temporary. No plaintext-file fallback: with no Keychain and
  no chosen store that can read a key back, Keystand refuses to mint and says what to install, unlock or choose.
- **`import`** (a key the user already has) goes to the Keychain + ledger, as before. With the Keychain off (global or
  the project's `.keystand.json`) it goes to the chosen stores that can read it back instead (`.env` only with `--env`),
  with no safety net: an imported value isn't shown once. None of those: exit 2, nothing stored. A Cloudflare token
  creator given with `get cloudflare --creator --paste` is imported by these same rules (changed by the maintainer
  2026-12-20; it used to be the recovery store only).
- `get`: ledger pointers (value re-hashed against the ledger, recipe `check`) → `find` in read-capable stores
  (Keystand-tagged items for the site; id must equal sha256(value)[:12]; adopted into the ledger) → mint. Before
  minting, every target store must be `ready` (and, when none of them can read a key back, the Keychain as the safety
  net), else exit 2 with the human action. A `pending` ledger row is written before the mint; after it: ledger → every
  chosen store independently (the Keychain first when it is one) → the safety net if needed. Failures go into
  `entry.pending`, exit 3, and `keystand sync` retries them. **The mint is never retried automatically.** If a key
  exists but its stores are locked, Keystand refuses to mint a duplicate (use `--new`).
- **Never overwrite someone else's value** (name-addressed stores: Doppler, Infisical and `.env`, where the secret is
  named after the env var). Before the mint (`Flow.preflightBlock` → `Store.nameTaken`) Keystand asks for names only
  (`doppler secrets --only-names`; Infisical's secret with `viewSecretValue=false`; the `.env` line). A write is allowed
  only when (a) the name is absent (or, in `.env`, empty or an obvious placeholder), (b) the ledger has a pointer for
  exactly that store, scope and variable and the value there hashes to that entry's `sha256` (the same test `delete`
  uses; the value is read into a `Secret` only then), or (c) for Infisical, its metadata carries our marker and that
  entry's id. Anything else: exit 2, `action: "name_taken"`, `where`, nothing minted; the human chooses another `--var`,
  deletes it there, or runs `keystand import`. Rotate's in-place overwrite passes by (b)/(c). There is no overwrite
  flag. Each adapter's `store()` checks again just before writing (the preflight check leaves a short window) and
  refuses a foreign value (`refused` → pending), and Infisical's POST→PATCH fallback patches only our own secret.
- **Store not ready** before a mint: exit 2 with `action: "store_not_ready"`, `store`, `reason` (a fixed code:
  `not_installed`, `signed_out`, `locked`, `not_configured`, `denied`, `timeout`, `unreachable`, `no_safety_net`,
  `not_ready`; `STATUS_REASONS` in `src/helper/stores/base.ts`), `human.then` (the command to rerun), `nothing_created`
  and `safe_to_rerun` (both true at every preflight: nothing is minted before it). When a key already exists but its
  store is locked, the same fields come with `key_exists: true`. A `timeout` (the store is there but answered too
  slowly, e.g. Windows Credential Manager compiling its wrapper) says "<store> didn't answer within N s; nothing was
  made, so try again (if it keeps happening: keystand doctor)", never the store's sign-in or unlock hint.
- `revoke`: the website first (unchanged, stop if it fails), then delete every pointer, recovery store last. Only items
  carrying the Keystand marker and the matching ledger id are deleted; a `.env` line only if its value still hashes to
  the ledger's sha256; a write-only deploy secret only if no newer Keystand key took the name (and, for GitHub,
  `updatedAt` isn't after Keystand's write). Failures → `pending` for `sync`. Each copy in the result's `delivered` has
  a `result`: `deleted`; `absent` (nothing there any more); `superseded` (a newer Keystand key took the name); or
  `left_alone` (the name now holds another value, e.g. a teammate's: nothing is deleted, the ledger forgets the pointer,
  `why` says so, and it is never counted as deleted; Doppler, Infisical, `.env`, Firebase, Netlify, Render, Railway,
  GitHub and Supabase secrets). A marked vault item with another id stays a `refused` pending. A deleted copy may carry
  a `note` (AWS: the recovery window, 7 days at least).
- **Per-key readiness** (`Store.readyFor(site, var)`, before a mint, after every store's `status`): OneCLI needs the
  site's API host from its recipe; authsome a provider that reads the env var. Not ready → `store_not_ready` with reason
  `not_configured`; nothing minted.
- Stores run in the helper at mint/revoke time (env = the helper's own, plus values the CLI forwards for variables
  listed in the **global** `forward_env`), and in the CLI process for `sync`/`stores`/`doctor`.

## The stores

**.env: supported, but any agent that can read files can read it. Prefer a vault.** A `.env` is a plaintext file in the
project, so "the agent never sees a key" holds only for the other stores. `keystand stores` and `keystand init` print
this line (`ENV_WARNING` in `src/helper/stores/env_file.ts`; JSON `warning`).

| store         | tool                                        | mode                 | label    | verified docs          | notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | ------------------------------------------- | -------------------- | -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env`         | file                                        | read-write           | verified | yes                    | atomic, 0600 at creation, other lines kept, no symlinks, gitignored (verified) before writing; tracked `.env` refused. **.env: supported, but any agent that can read files can read it. Prefer a vault.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `keychain`    | `security -i`                               | read-write, recovery | verified | yes                    | value passed as hex (`-X`) on stdin; any key works now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `secret-tool` | libsecret                                   | read-write, recovery | verified | yes                    | attributes carry marker + id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `wincred`     | Windows PowerShell 5.1 (Credential Manager) | read-write, recovery | verified | yes                    | Windows only. Target `keystand/<site>:<id>`, comment `keystand:<id>` (marker + id, checked before any delete); the value goes to PowerShell on stdin only, the script is fixed text with validated names (`-EncodedCommand`); at most 2560 bytes. [windows.md](windows.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `op`          | 1Password CLI                               | read-write           | beta     | yes                    | JSON template on stdin; tag `keystand`; service accounts via `OP_SERVICE_ACCOUNT_TOKEN` (set `vault`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `bw`          | Bitwarden CLI                               | read-write           | verified | yes                    | base64 JSON on stdin; folder `Keystand` + custom fields in your **personal** vault (the Password Manager, not shared); needs `BW_SESSION` in the terminal the agent runs in (`export BW_SESSION=$(bw unlock --raw)`, listed in `stores.bw.forward_env`; another terminal's unlock doesn't reach it); trashed items count as gone; private-CA servers need `NODE_EXTRA_CA_CERTS` (bw refuses http)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pass`        | pass                                        | read-write           | verified | yes                    | `insert -m -f --` on stdin; metadata lines 2+                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `doppler`     | Doppler CLI                                 | read-write           | verified | yes                    | `secrets set --silent --no-interactive` on stdin; named after the env var; delete only if the value hash matches (else `left_alone`). Needs write access: `doppler login` or a personal token; a `DOPPLER_TOKEN` service token (`dp.st.`, read-only unless made with write access, which Keystand can't check) gets a warning, not a block: a failed write leaves the key `pending` in the recovery store for `keystand sync`. `status` and the result name the project/config and warn (never block) on a root config (`dev`, shared by the environment) or a production/staging one; a branch config (`dev_yourname`) is personal                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `vault`       | REST (KV v2)                                | read-write           | verified | yes                    | token `VAULT_TOKEN` (a 403 on the token's own lookup, or Vault naming the token invalid, says expired/revoked: `vault login`; a 403 elsewhere names the policy and the paths it must allow); address from global `addr` or `VAULT_ADDR`, recorded in the pointer; no redirects. `status` checks the mount is KV **v2** (`sys/internal/ui/mounts/<mount>`; a v1 mount is not ready and a write there is taken back); a mount with `cas_required` works (the write names the version it replaces); `delete` removes every version (metadata delete)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `infisical`   | REST v4                                     | read-write           | verified | yes                    | `secretMetadata` marker; token `INFISICAL_TOKEN` of a machine identity with write access on the environment (a plain `infisical login` is not used); `init` reads the project from `.infisical.yaml`/`.yml` (`secrets-management.project-id`) or the legacy `.infisical.json` (`workspaceId`); Infisical Cloud US (`https://app.infisical.com`) by default, `stores.infisical.domain` for EU (`https://eu.infisical.com`) or self-hosted (self-hosted needs a local build: the compiled network allowlist has the two cloud hosts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `aws-sm`      | aws CLI                                     | read-write           | beta     | yes                    | value via 0600 temp file (`file://`); tags; scheduled deletion (7 days default; the value can't be read meanwhile, `aws secretsmanager restore-secret` undoes it); global-only `endpoint` → `--endpoint-url`. `status` names the profile and region and, with no credentials, `aws sso login --profile <profile>`; revoke's output states the recovery window. `status` asks Secrets Manager for a secret that is never there, so a missing region (`NoRegion`), wrong profile or missing IAM permission shows before a mint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `gcp-sm`      | gcloud                                      | read-write           | verified | yes                    | `--data-file=-` on stdin; labels; uses gcloud's own login (`gcloud auth login`), not Application Default Credentials (`gcloud auth application-default login`, what an app's client libraries read); a denial lists the permissions to grant (a custom role; `roles/secretmanager.admin` is the one predefined role with all of them); `delete` destroys the secret and every version. `status` probes a secret that is never there, so a project with Secret Manager off says `gcloud services enable secretmanager.googleapis.com`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `azure-kv`    | az                                          | read-write           | beta     | no → **experimental**  | 0600 temp file; JSON shapes not in the docs; `delete` is a soft delete (the vault keeps the value recoverable until it is purged: `stores.azure-kv.purge`); `status` probes a secret that is never there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `gh-secret`   | gh                                          | write-only           | verified | yes                    | stdin; `repo` required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `vercel`      | vercel ≥ 64.6                               | write-only           | verified | yes                    | stdin, `--sensitive --force`; `project` required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `wrangler`    | wrangler                                    | write-only           | verified | yes                    | stdin; each put deploys a Worker version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `fly`         | flyctl                                      | write-only           | beta     | yes                    | `NAME=-` on stdin, `--stage` by default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `supabase`    | supabase CLI                                | write-only (digest)  | verified | yes                    | Edge Function secrets: one `NAME='value'` line in a 0600 `--env-file`, `--yes`, `--project-ref`; list digest = sha256(value) (verified live)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `firebase`    | firebase-tools                              | read-write           | beta     | yes                    | Functions secrets: `functions:secrets:set NAME --data-file -` (stdin); `access` reads back; `destroy --force`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `railway`     | railway                                     | read-write           | beta     | no → **experimental**  | `variable set NAME --stdin --skip-deploys`; `variable list --json` has values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `render`      | REST                                        | read-write           | beta     | no → **experimental**  | `PUT /v1/services/{id}/env-vars/{key}` (body); token `RENDER_API_KEY`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `netlify`     | netlify-cli (+ REST with `context`)         | write-only           | beta     | no → **experimental**  | `env:set` takes the value only as an argument, so it isn't used: `env:import <file>` reads one `NAME='value'` line from a 0600 temp file under `~/.keystand/run` (every context and scope, as `env:set` without `--context`). With a `context` option the value goes in the HTTPS body of Netlify's API (`PATCH`/`POST /api/v1/accounts/{account}/env?site_id=`, token `NETLIFY_AUTH_TOKEN` in `forward_env`, site `NETLIFY_SITE_ID` or `netlify status --json`). `env:list --json` for matching; `env:unset` only when the value still hashes to the ledger's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `latchkey`    | latchkey (npm) + node                       | write-only           | verified | no → **experimental**  | Its CLI's `auth set <service> -H ...` takes the key only as an argument, so it isn't used: Keystand runs `node` with a fixed script that finds the latchkey package beside its binary and calls its exported `runCli(["auth", "set", service, "-H", header])` with the header read from stdin (needs a Latchkey that exports `runCli`; 3.30 does). Service must be built in or `latchkey services register`ed. Revoke leaves the dead key (no marker to check) and names `latchkey auth clear <service>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `onecli`      | onecli (Go CLI)                             | write-only           | verified | yes → **experimental** | `vaults services add --vault V --name keystand-<site>-<id> --host H [--header X]`, the key on stdin only. The host and header come from the site's recipe: its key check's URL host (on the recipe's domains) and how the check sends the key (`Bearer` → OneCLI's default; the key as it is in one header → `--header`); a site with no check, a tenant host or another format (`Token <key>`, Basic) is not ready for OneCLI (needs_human `not_configured`, nothing minted). A service someone else added for that host blocks the mint (`name_taken`: the gateway would refuse calls two services could serve). Delete only the service named for that ledger key (restorable from the vault page for 30 days). Agents run `onecli exec --vault V -- <cmd>`; the gateway adds the key to calls to that host                                                                                                                                                                                                                                                                                                   |
| `authsome`    | authsome (Python CLI)                       | write-only           | verified | yes → **experimental** | No add-one-key command, so a fresh 0700 folder under `~/.keystand/run` gets one 0600 `.env` with `VAR='<key>'`, `authsome onboard` runs there (env from scratch, nothing in argv or env) and the folder is deleted in a `finally`. Every write runs `onboard --scan-only` first: a var no provider reads is not ready (`not_configured`); a provider already holding another key is `name_taken` and refused in store (a plain onboard would overwrite it), unless it is exactly a key the ledger put there: each ledger copy at that provider is read from Keystand's own readable store and handed to the scan, which says match or different without showing a value. A pointer alone is not enough (the user may have swapped in their own key since), and an owner with no copy left counts as not ours. Delete gets the key from the ledger's own readable copy (the Keychain is deleted last), scans, and runs `authsome logout <provider>` only when authsome holds exactly that value (`left_alone` otherwise; no copy left: nothing deleted, the command is named). Agents run `authsome run -- <cmd>` |

**label**: `verified` means the store's real lifecycle (place, find, delete, a foreign item left alone, no key in argv,
env or output) passed `tools/live_stores.sh` against the real tool or server (the live results are in `docs/research`);
everything else is `beta`, as is any store with no such run. `aws-sm` is beta because only LocalStack ran, not a real
AWS account; `op` has unit tests only. The label lives in one place, `src/helper/stores/verified.ts` (with the
evidence), and shows in `keystand doctor` and `keystand stores`. It is separate from `experimental` (flags not checked
against the tool's docs).

Experimental stores only work when listed in the global config. Write-only stores can't be reuse sources.

## Config

`~/.keystand/config.json` (0600; created with `install_salt` on first use). The **only** place that may define stores,
endpoints, binaries or env forwarding:

```json
{
  "version": 1,
  "install_salt": "…",
  "recovery": "keychain",
  "default": ["env", "op"],
  "reuse_from": ["op"],
  "sites": { "openai": { "stores": ["env", "op", "gh-secret"] } },
  "stores": {
    "op": { "vault": "Keystand", "forward_env": ["OP_SERVICE_ACCOUNT_TOKEN"] },
    "vault": { "addr": "https://vault.example.com", "mount": "secret" },
    "aws-sm": { "region": "us-east-1", "endpoint": "https://secretsmanager.us-east-1.amazonaws.com" },
    "gh-secret": { "repo": "me/app" },
    "azure-kv": { "vault": "my-kv" }
  }
}
```

Per-project `.keystand.json` (safe to commit):
`{"stores": [...], "sites": {"<site>": {"stores": [...]}}, "store_options": {"op": {"vault": "Dev"}}, "strict": true, "env_file": ".env.local"}`.
It may only choose stores the global config enables (listed anywhere in it, or the built-in default) and set options
marked project-safe; it can never define stores, endpoints, binaries, env forwarding or argv secrets. `strict` makes
not-ready stores fatal even on reuse. **No `KEYSTAND_*` env var selects or redirects a store.**

A folder linked to a store by that store's own CLI keeps its link: for Doppler, the project and config `doppler setup`
recorded for the project folder (or a folder above it) are used over `stores.doppler` in `~/.keystand/config.json`, so a
key made in a folder lands where that folder's `doppler run` reads it. Order, strongest first: `--to`, `.keystand.json`
`store_options`, the folder's link, the global config. When the link overrides a different global choice, the result
carries a note saying so; with no link (or with `DOPPLER_TOKEN` set, when the folder's link is not read) the note says
the global project/config was used, unless `.keystand.json` or `--to` chose both (`Store.folderScope`,
`Flow.folderScoped` in `src/helper/flow.ts`).

Project `sites.<site>` entries may hold only `stores`, `var` (the name the app reads, when it isn't the recipe's
`envVar`), `perms`/`scope` (what `keystand up` asks for; same allowlist as the ledger) and `label` or `id` (which key;
see "Labels and choosing a key"); `checkProject` in `src/core/config.ts` enforces the shape.

## Permissions and scope (src/core/perms.ts)

- Ledger entries may carry `perms` (sorted list), `scope` (dict), `permsSource` (`recipe|user|import|site`) and
  `permsAt`. Missing = unknown (old ledgers need no migration). `Ledger.save` refuses invalid values: perms/scope values
  are `[a-z0-9:._*-]` ≤ 64 chars (scope names `[a-z][a-z0-9_.-]` ≤ 32), ≤ 1024 perms / ≤ 12 scope pairs, and nothing
  that looks like a key (KEY_RE shape) or contains `@`.
- **They record what the user/recipe/import said. Keystand never verifies them with the site.** Docs and output say so.
- Match (`perms.matches`): every requested perm granted (equal, or a `*` segment in a granted perm with the same segment
  count ≥ 2; bare `*`/`admin` only grant themselves) and every requested scope pair equal (key value `*` = any). Unknown
  never satisfies a request.
- `Flow.get(perms=, scope=)`: `_reuse` and `_adopt` consider only matching keys; no match → mint (recorded via
  `Flow.new_key_perms`: recipe `perms` if declared, else the requested; requested scope) with `perms.why_none()` in
  `notes` (and in the MintFailed hints, the `reuse_only` human action, and the no-mint needs_human). A recipe whose
  declared `perms` don't cover the request → needs_human (import it instead), no mint. No request = old behaviour.
- `keystand.result/1` gained `perms`/`scope` (null = unknown); `list --json`, `where --json`, `perms --json`
  (`keystand.perms/1`) carry them plus `permsSource`/`permsAt`. `keystand perms <site>` with several keys → exit 2 and a
  list (ask for the key id).
- Portability: `KeyCtx.meta` = `perms.encode()` text (`"p1,p2;k=v"`); `op` (field), `bw` (custom field), `vault`
  (`custom_metadata`, ≤ 512 bytes), `infisical` (`secretMetadata`), `aws-sm` (tag, `b32-` base32, ≤ 256) and `gcp-sm`
  (labels `keystand_perms_0..7`, base32 split into 63-char pieces) write it on create; `Store.meta(ptr)` reads it back
  and `_adopt` records it (`permsSource: "import"`). Keychain/secret-tool are local-only (no portability to gain),
  others can't: adoption leaves perms unknown. `keystand perms` edits only the ledger, not stored metadata.

## Labels and choosing a key (src/core/labels.ts)

- Reuse never picks silently: `Flow._reuse` with more than one live (status `active`) matching key returns `needs_human`
  (exit 2), `action: "ambiguous"`, `candidates` (`labels.candidate`: key_id, label, site, account, status, hint,
  createdAt, perms, scope; never values). Exactly one → reused as before. `reuse_only` (`up` phase 1) refuses the same
  way, so `up` mints nothing for that site. Adoption is unchanged (it only runs when no ledger key matches).
- `Flow.get(pick_label=)`: reuse only live keys of that site with that label (perms/scope still filter); none → skip
  adoption and mint with that label (the site gets it too, via the recipe's `{label}`). A label held only by
  revoked/other-site keys doesn't block. A live same-site key with it that doesn't match (or `--new`) → `label_taken`,
  exit 2, no mint. `pick_id=`: exact id or unique prefix; missing/ambiguous prefix/other site/not active/lacking
  perms/failing check → `not_found`, exit 2; never mints or adopts. The helper takes `label`/`key_id` in the `/request`
  body (400 on bad shape).
- Text rules: lookups need the `label` identifier allowlist; a _new_ label (mint, rename, `import --label`) must also
  pass the perms secret check (no KEY_RE shape, no `@`). The helper's automatic `keystand-<project>-<date>` labels
  (older keys: `keyrack-…`, `keygal-…`) can look key-shaped, so they can be picked but not given. Unique per site +
  account among live keys (unknown account = same as any).
- `keystand label` edits the ledger (and rewrites `keystand_label` in the key facts of vault items, below; the site's
  name for the key doesn't change). The first rename keeps the old name as `siteLabel`; `revoke_identity`/`match` use
  `labels.site_label(e)` so row-text matching (`{label}({last3})`) still finds the row. `list` shows the label right
  after the id (and "on site: …" when it differs); `list --label` is an `fnmatchcase` glob.

## Key facts: several machines (src/core/facts.ts, src/helper/multi.ts)

Both builds (Deno: `src/core/facts.ts`, `src/helper/multi.ts`, each adapter in `src/helper/stores/`); the design is
[multi-machine.md](multi-machine.md). Facts are the `keystand_*` fields built from an allowlist (`facts.build`) and
validated on the way back (`facts.parse`); never a value, hint, masked display, hash, `siteRecord`, path or page text.
`Store.write_facts(ptr, ctx, facts)` rewrites an item only if it carries the Keystand marker, `ctx.key_id` and still
holds the value with `ctx.sha256` (else `refused`, never retried); `read_facts(ptr)` returns raw fields; `find_all()`
lists every Keystand item (for `list`/`adopt --from`).

| store                                                          | where                                                                                                                          | written                                                                                                                                           | limits                                                                                                                                                           |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `op`                                                           | fields in a "Keystand" section (`keystand_id/site/perms` stay where create put them)                                           | in the create template; rewrites `op item edit <id> --vault V --format json` with the edited item JSON on stdin (`--reveal` read, value redacted) | none                                                                                                                                                             |
| `bw`                                                           | custom fields (type text) next to `managed_by`                                                                                 | in `create item`; rewrites `bw edit item <id>` (base64 JSON on stdin)                                                                             | none                                                                                                                                                             |
| `pass`                                                         | metadata lines `keystand_<field>: value`, one `keystand_history:` line per event                                               | in `insert -m -f`; rewrite = the same insert with the value read back                                                                             | none                                                                                                                                                             |
| `vault`                                                        | `custom_metadata` (the POST replaces the map, so marker and id are sent again)                                                 | in the create's metadata POST                                                                                                                     | 512 bytes per value: oldest history lines dropped                                                                                                                |
| `infisical`                                                    | `secretMetadata`                                                                                                               | in the create; rewrites PATCH without `secretValue`                                                                                               | none                                                                                                                                                             |
| `aws-sm`                                                       | tags, `tag-resource --tags <JSON>` / `untag-resource --tag-keys`                                                               | after the create                                                                                                                                  | 256 chars of letters, digits, spaces, `_ . : / = + - @`; no history; `delivered` space-separated                                                                 |
| `gcp-sm`                                                       | labels, `secrets update --update-labels / --remove-labels`                                                                     | after the create                                                                                                                                  | ids, dates, states only (`site_key_id`, `created`, `expires`, `state`, `source`, `minting`, `updated`), lowercase `[a-z0-9_-]` ≤ 63, times as `20261206t100200z` |
| `doppler`                                                      | none (Doppler has no tags and Keystand writes nothing but the value: the ledger is the only record of where the key came from) |                                                                                                                                                   |                                                                                                                                                                  |
| `env`, `keychain`, `secret-tool`, `wincred`, write-only stores | none (local to one machine / can't be read back)                                                                               |                                                                                                                                                   |                                                                                                                                                                  |

Facts go only to the stores the user chose for that key (its pointers). The minting marker is a per-site item
`keystand/<site>/000000000000` (op, bw, pass, vault, aws-sm, gcp-sm), invisible to `find`/adopt (its value doesn't hash
to its id). A failed facts write -> `pending` `{"op": "facts", "store", "loc"}`; `sync` retries it.

## Cloudflare API tokens (src/helper/apimint/cloudflare.ts)

- **Keys minted through a site's API from a master key** (recipe `apiMint`): always two explicit steps (decided
  2026-12-20 by the maintainer: "for a normal key, you first get the token of tokens via get command then run a second
  get command. Important to standardize."). Step 1, `get <site> --creator`, makes or checks the master key (the browser
  recipe, or `--paste` by a person at a terminal); step 2, `get <site> ...`, mints through the API and never opens a
  browser: with no master key it answers `needs_human`, `reason: "<site>_creator_needed"`, `human.then` the exact step-1
  command, nothing minted. The CLI dispatches `--creator` through `API_MINT_GETS` (`src/cli/phase4.ts`); a site without
  an entry answers an error. Only `cloudflare` has one today.
- **The master key's store** (changed by the maintainer 2026-12-20: "Keep in project vault right now"; it used to be the
  recovery store only): the project's stores like any key (the chosen stores, the default delivery order and the
  Keychain safety net), under its own variable. It is never handed out (no request returns it; no value in the ledger or
  output); step 2 reads it back from its stores by ledger pointer, in memory only. Mint once, no automatic retry.
- Cloudflare (`cliGet` in `src/helper/apimint/cloudflare.ts`). Step 1: `get cloudflare --creator` (alias
  `--label ks-cf-1` or any creator label; `creatorStep`): a working creator for this login (`--account`, `--profile`:
  strict, never another login's) is kept; else the browser recipe, as `CLOUDFLARE_TOKEN_CREATOR` (never
  `CLOUDFLARE_API_TOKEN`, so an app never picks it up); its account ids are recorded. `--paste` without a terminal on
  stdin: `reason: "paste_needs_tty"`, nothing read. `keystand cloudflare
  setup` was removed (2026-12-20). Step 2
  (`runGet`): perms/scope → permission groups (live list via the creator, cached in `~/.keystand/cloudflare.json`) →
  policies → `POST /user/tokens` as the `mint` callable of `Flow.get` → read back `GET /user/tokens/{id}` → ledger
  `perms` (canonical aliases or `cf:<slug>`), `scope` (`account=<id[:8]>`, `zone`, `bucket`),
  `permsSource: "cloudflare-api"`, `apiMinted: "cloudflare"`,
  `cloudflare: {tokenId, accountId, zoneId, policies, ip, expiresOn}`, `validUntil`. Recipe field
  `apiMint: "cloudflare"` (lint: only that value) routes another site here.
- The token creator: one per Cloudflare login / Chrome profile. Ledger label (decided 2026-12-20 by the maintainer:
  "make smaller key names for cloudflare and add the index at the end. Don't waste letters."; decided before the create
  click, unique on the site) `ks-cf-N`: N the lowest free index (`ks-cf-1`, `ks-cf-2`, ...). Nothing personal in the
  name: which login a creator belongs to is the ledger's `profile` / `account`. Older creators stay recognised forever
  (`isCreatorLabel`, detection only; labels.check stays strict): 1.0.68's `keystand-creator` and
  `keystand-creator-<profile>`, and `keystand-token-creator` / `keyrack-token-creator` / `keygal-token-creator`. A
  retired creator is labelled `retired-creator`. `--profile` and `--account` select a creator strictly in both steps:
  another login's creator is never reused, used or retired (step 2 with none for that login is `needs_human` naming it).
  Perms `api_tokens:edit`. A request with that label (or `--creator`) never mints an API token. Any permission can be
  asked for in step 2, including user-level groups (API Tokens, memberships) and `--preset master` (every permission
  group on the account and the creator's user): how powerful the user's own token is, is the user's call (decided
  2026-12-09).
- `check` uses `/user/tokens/verify`; `perms <id> --verify` re-reads; `revoke` uses `DELETE /user/tokens/{id}` then
  `Flow.cleanup` (also the `derivedFrom` S3 entries). `--format s3`: token to the recovery store only,
  `R2_ACCESS_KEY_ID` (token id) + `R2_SECRET_ACCESS_KEY` (sha256 hex) as two linked entries without perms.
- HTTPS to api.cloudflare.com/client/v4 only, no redirects or env proxies, timeouts, redacted errors. Tests:
  `tests/deno/cloudflare_test.ts` (fake API transport). No expiry only with `--scope ttl=none`.

## `keystand init` / `keystand up` (src/helper/projectplan.ts, src/helper/projectscan.ts, src/cli/init.ts)

- `init` scans (skips node_modules/.git/vendor/venv/dist/build; ≤ 5000 files, ≤ 512 KB each), maps names to recipes, and
  builds `.keystand.json`. Vault/deploy detection is a **hint**: a store is written only if the global config enables it
  (project files can't enable stores; init never edits the global config). Detected + ready but not enabled →
  "suggested" with the global change; otherwise "detected but not set up: <next step>". `.env` values are never kept:
  only names and whether a value is an `op://` reference.
- **1Password vault from the repo**: the vaults `op://<vault>/…` references name (by name or id) are a proposal for
  `stores.op.vault` (project-safe, so it goes in `.keystand.json`), never picked silently: a key saved in a shared vault
  is shared with everyone who can open it. JSON `op_vault`: `found`, `current`, `proposed` (only with exactly one
  vault), `in_plan`, `pending`, `sentence` ("New keys will be saved in 1Password vault <name>; everyone with access to
  that vault can see them."), `choices` (`keystand init --op-vault <name> --yes`). It is written only with
  `--op-vault NAME` (plus `--yes` or the TTY confirm), or by the TTY confirm of a plan that shows it; plain `--yes`
  without a terminal leaves it out and exits 2 while the choice is pending. When 1Password isn't ready because no
  `Keystand` vault exists, the fix names the repo's vault.
- An existing `.keystand.json` is only ever **added to** (`merge_additive`; your values win and are reported as kept),
  shown as a diff, and confirmed (y/N on a TTY; `--yes`; no TTY → exit 2, nothing written). The result is validated with
  `check_project` + `plan()` before writing and loaded back after.
- `up`: helper `/health` → reuse-only `get` per site (`reuse_only` → `Flow.get` returns `needs_human`/`mint_needed`
  instead of minting) → `Flow.not_ready()` over the union of every site's targets (any → exit 2, no mint) → normal `get`
  per remaining site. `--dry-run` = `dry_get_report(contact=False)` per site + the readiness list; it contacts nothing.
- Keystand only places keys; vaults deliver them (`doppler run`, `op run --env-file`, framework `.env` loading, GitHub
  secrets). Both commands print the run command (`runCommand` in `src/helper/projectplan.ts`).
- **`read_with`** (`src/helper/readwith.ts`) on every `get` / `up` / `rotate` result that delivered a key, one row per
  store: `.env` → `{kind: "env_file", file, command, how}`; Doppler and Infisical →
  `{kind: "runner", command: "doppler run --project P --config C -- <cmd>"}` (Infisical: `--projectId`, `--env`,
  `--path`); 1Password → `runner` (`op run --env-file .env.tpl -- <cmd>`) only when a `.env.tpl` line in the project
  points at that very item id, else `none`; OneCLI → `runner` (`onecli exec --vault V -- <cmd>`: the gateway adds the
  key to the app's calls, the env var isn't set) and authsome → `runner` (`authsome run -- <cmd>`); hosting and CI
  stores → `{kind: "deploy"}` with the store's `after`; Bitwarden, Vault, AWS, GCP, Azure, pass and the Keychain →
  `{kind: "none", app_reads: false, note: "Keystand cannot make your app read this; …"}`. It never names a command that
  prints a value (`op read`, `bw get`, `vault kv get`, `aws secretsmanager get-secret-value`,
  `gcloud secrets versions access`). Exit codes don't change; the agent skill says to stop and tell the user when no row
  has `app_reads: true`. `init`'s coverage counts a ledger pointer as provided only in Doppler or Infisical (their
  runner hands it to the app), 1Password only through a `.env.tpl` line.
- **Onboarding** ([onboarding-init.md](onboarding-init.md); `src/helper/onboard.ts`, `src/helper/onboard.ts`): `init`
  also reports how the folder stores and reads secrets (names and files only), recommends a store with reasons (only
  `.env` -> Doppler, with 1Password when `op` is signed in and Infisical as alternatives; Flutter / React Native -> keep
  a build-time `.env` and a warning that anything in an app binary is public; a vault in use -> keep it; hosting ->
  deploy stores plus a vault), shows the run-script diff for the vault's own runner (`package.json` dev scripts, never
  `start`; `Makefile` dev/run/serve/start; `Procfile.dev`; a README section; an op `.env.tpl` with references only) and
  checks that every name the code reads is provided. `--store S` replaces the project's stores list (S must be enabled
  globally); `--wiring env` keeps a synced `.env` beside the vault; `--apply-wiring` writes the diff only when S is
  ready. Application code is never edited.
- **Project root**: the nearest folder up to the git top level holding a `.keystand.json` (monorepos: one per app
  folder), else the git top level. `init` without a path also stops at the nearest app manifest.
- **`copy`** (`src/helper/transfer.ts`, `src/helper/transfer.ts`): values move adapter to adapter as `Secret`s (env
  source: `held_secret`; vault source: its pointer, re-hashed against the ledger); target delivery through `Flow`
  (pointer, history `delivered`, facts). `--migrate` verifies the target (read back, or a verified digest) before
  deleting the source through its adapter (marker + id; `.env` line by sha256; Doppler by value); the recovery store is
  never a migrate source. Untracked `.env` keys need a TTY yes or `--include-untracked --yes`, get a site from a recipe
  or `--site`, and are recorded `imported` with an env pointer.

Precedence for the delivery set: `--to` > project (site, then default) > global `sites.<site>.stores` > global `default`

> built-in `["env"]`. The Keychain is added to every set unless `"keychain": false` (project file first, then the global
> config). `--to a,b:k=v,k2=v2` may name any non-experimental built-in store; inline options are limited to each store's
> `inline` list (vault/folder/project/repo/app names; never endpoints).

## Security rules (enforced; see tests)

- Secrets travel as `Secret` (redacted repr/str/format; refuses copy/serialisation). `.reveal()` only where the value
  goes to stdin, a request body or a 0600 temp file.
- `src/helper/stores/runner.ts` is the only subprocess path for stores (env_file uses plain `git` for ignore checks):
  `shell=False`, binary resolved to an absolute path at call time (or pinned with global `stores.<name>.bin`), env built
  from scratch (`PATH HOME USER LOGNAME LANG LC_ALL TMPDIR` + that store's allowlisted auth vars), stdin supplied or
  `/dev/null`, own session (no TTY), timeout kills the process group, output captured and redacted
  (raw/base64/hex/urlencoded/JSON forms). It refuses a secret in argv or env. Temp files: `~/.keystand/run/` (0700),
  0600, deleted in `finally`.
- No store puts a value in argv, with no opt-in: the runner's check has no override
  (`tests/deno/stores_contract_test.ts` "no store has a way to put a key on a command line"). The old global
  `allow_argv_secrets` (retired 2026-12-09, when netlify and latchkey stopped needing it) is still accepted in
  `config.json` and ignored.
- Every identifier is allowlist-validated at the helper/CLI boundary and again in the adapter (`validate` in
  `src/core/idents.ts`). Pointers from the ledger are re-parsed strictly before use.
- The ledger holds metadata and pointers only; `Ledger.save` refuses a pointer that looks like a path.
- Never print a key anywhere; there is no agent-facing reveal/read command. Tool output reaches the user only as a
  redacted one-line reason.
- `get --json` / agent output: `keystand.result/1` =
  `{schema, status: ok|partial|needs_human|error, action, site, key_id, hint, var, delivered[], pending[], human: {who, action, then?}, error, notes, exit}`,
  plus (additive) `read_with[]` on a delivery and `store`, `reason`, `nothing_created`, `safe_to_rerun` (and `where` for
  `name_taken`) on a preflight `needs_human`; exit 0 ok, 2 needs human, 3 partial delivery, 1 error.

## Two-part keys

A key that is an id and a secret ([two-part-keys.md](two-part-keys.md)) is stored as two items in each store: the secret
as any key, the id as an item of its own with its own marker and id, under the site name `<site>_id`. Only `.env` and
the recovery store take such a key for now; a get with any other target refuses before anything is made. A store never
keeps half: when the id can't be written, the secret copy that call wrote is deleted again (by marker and id) and the
store is pending. The ledger keeps where the id is and its hash, never its value.

## Adding a store

1. Check the tool's real flags in its official docs; set `verified_docs` (False ⇒ `experimental = True`).
2. Subclass `Store` in `src/helper/stores/<name>.ts` (`base.ts`): `caps`, `binary`, `authEnv`, `options` (with where
   each may be set), `status/store/read/find/delete/describe`. Secret only via stdin/body/`secret_file`. Mark items
   (tag/field/metadata `managed_by=keystand`, `keyrack_id`) and check the marker + id before deleting.
3. Add it to `src/helper/stores/registry.ts` and `src/core/stores_table.json`, an emulator to `tests/fakes/fakecli.ts`
   (or a fake REST handler) and a `SPECS` row in `tests/deno/stores_contract_test.ts`. The registry test fails until you
   do.
4. Make it a full store (below): `detectRules`, `listBy` + `listHeld` (+ `heldSecret` / `digest`), `after` +
   `afterCommand`, and tests in `tests/deno/stores_core_test.ts` / `stores_list_test.ts`.

## Stores, where, rotate (src/helper/storeview.ts, where.ts, scan.ts, fingerprint.ts, rotate.ts)

Recipes say where a key comes **from**; stores say where it **lives**. Every `Store` class in `src/helper/stores/` is
one store. Stores stay reviewed code here, never downloadable JSON.

- **Store interface** (class attributes on `Store`): `detect_rules` (a table:
  `{file|dir, why, opts: {opt: (file,
  "re"|"json"|"text", pattern)}}`, read by `stores.detect_table`, which
  `project.markers` also uses), `list_by` (`None` | `value` | `digest` | `date` | `name`), `list_held()` (names,
  updated, digest; never values), `held_secret(row)` (value stores; in memory only), `digest(secret)` +
  `digest_verified`, `after` (`none|restart|redeploy|reload`) + `after_command(ptr)`, `redeploy(ptr)` (only `fly`).
  Custom detectors: `detect_github` (repo, `environment:` and Dependabot secrets → gh-secret `env`/`app` options),
  `detect_misc` (docker-compose `env_file`, AWS SSM/Secrets Manager references as hints).
- **Certainty** (`stores.certainty`): `fingerprint` (read back, hash equal) > `digest` (verified schemes only: Supabase
  = sha256(value), checked live with a known value; Fly's digest is keyed server-side and never used) > `delivery` (a
  ledger pointer, not updated after our write + 2 min) > `name+date` (no pointer, updated within 10 min of the key's
  creation) > `none`. Confirmed = the first three.
- **Fingerprints:** `fingerprint` = `h1:` + HMAC-SHA256(salt, value)[:32 hex]; 32-byte salt in the Keychain (service
  `keystand-fingerprint`, account `salt:install`, via `security -i` stdin), secret-tool on Linux, else
  `~/.keystand/fp_salt` (0600). `record_new` writes it; `where --backfill` / `where` / `rotate` backfill rows whose
  value is readable. Tests use the file backend (the `"file"` backend in `src/helper/fingerprint.ts`) so the fake
  Keychain holds only store items. Pointers now carry `name` (the key's name in that store).
- **`where`** (`keystand.where/2`): `where <id|label>` = pointers checked live (`verify_pointer`; `.env` pointers only
  inside their project) + the local scan; `--repo` adds store listings. `where --repo` = `stores.where_repo` (key-like
  names the code needs + names each detected store has → ledger key + certainty, or `key_id: null` "unknown copy"). The
  scanner (`src/helper/scan.ts`) reads a fixed list of places (repo files, git history via `git log -S<hint
  head>`
  capped at 200 commits/64 MB/60 s, shell history, rc/dotfiles, `~/.config` depth 3, global
  `"where": {"paths", "exclude"}`), never `scan.DENY` (browser, mail, messages, photos, key stores), narrows by hint and
  confirms by fingerprint (or sha256). It outputs path, line, var, key id; `couldn't read: grant access` for
  PermissionError (TCC); findings for shell/git history. Paths are never stored.
- **`rotate`** (`keystand.rotate/1`): state on the old row's `rotation` (`minting → writing → retiring → finished`, or
  `aborted`), targets without paths. The old row is `retiring` while minting (frees its label for the new key; `_reuse`
  only takes `active`). Mint: browser recipe via the helper (`get --new --to <recovery> --label`), or `kgcf.run_get` for
  API-minted Cloudflare tokens (same perms, account/zone/bucket/ip). Check: recipe `check` / Cloudflare verify; `False`
  → revoke the new key (else `orphan`, label `orphan-<id>`), old back to `active`. Preflight: every write target's store
  and the recovery store must be ready (`status()`) before the old row is touched; otherwise exit 2 `locked_store`,
  nothing changed. Writes go through `Flow._deliver` (pending → `keystand sync`), per-target state for `--resume`.
  `--finish`: only `retiring` rows past `graceUntil`, skipped while `last_used` (Cloudflare `last_used_on`; `NEVER` =
  checked, never used) is after the rotation. No usage signal: `held` (exit 2) if unconfirmed/by-hand/unwritable places
  were left, else wait 7 days after the writes unless the user set `--grace`. Revoke: Cloudflare API, or the helper
  (which now accepts `retiring`/`orphan`; an older running helper gets a one-call status flip). The old key's places
  that the new key took are kept by `_superseded`. Never rotates the token creator or derived (S3) rows.
- **1Password references follow a rotation** (`src/helper/oprefs.ts`): a new key is a new 1Password item, and the old
  item is deleted at `--finish` (a one-key site: right after delivery), so an `op://<vault>/<old item id>/…` reference
  would go stale. In the project root of the folder rotate runs in (the ledger has no paths; no other folder is
  searched), the env files at the top are read for `op://` references only (values never kept or shown). `.env.tpl`
  lines naming the old item are rewritten to the new item once every 1Password copy is written (atomic, mode kept;
  `rotate --dry-run` shows them as `rewired[]` with `state: "planned"`, a rotation as `"rewritten"`). A reference that
  can't follow (another file such as `.env.local`, no new 1Password item, a new vault name that would need quoting) is
  an `after[]` row `{store: "op", kind: "edit", file, line, name, note}`: "<file> in <root> still points at the old
  1Password item …; run `keystand init --apply-wiring` or edit line N". `--finish` does the same check just before the
  old item is deleted (`keys[].rewired` / `keys[].after`), and `revoke` adds a note for a `.env.tpl` line naming the
  revoked key's item. `init`'s `.env.tpl` wiring points a line naming a rotated or revoked key's item at the newest
  key's item.
