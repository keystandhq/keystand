# Stores: live results on the Deno build (2026-12-14)

The first live run of the Deno adapters (`src/helper/stores/`) against real tools. The 2026-12-04 round
([stores-live-results.md](stores-live-results.md)) used the Python build, which is gone. Same rules: throwaway local
services, a fake key `kgtest_FAKE_<hex>`, no real account, `HOME` in a 0700 scratch dir (no `AWS_*`, `VAULT_*`, `BAO_*`,
`BW_*`, `INFISICAL_*`, `LATCHKEY_*`, `OP_*`, `PASSWORD_STORE_*`, `GNUPGHOME` var in the environment before the run; the
host's Doppler login and locked Bitwarden are outside the scratch `HOME`).

Rerun: `tools/live_stores.sh [store ...]` (`pass secret-tool vault openbao aws bw infisical latchkey doppler gcp`).

**2026-12-15: Doppler live.** Run against a real Doppler account: a throwaway project `keystand-live-test` (it holds
nothing real) and a 30-minute read/write service token for its `dev` config, which the harness makes with the human's
own `doppler login` before `HOME` moves and revokes on exit (the token goes to the 0700 scratch dir, never to output).
Doppler CLI v3.77.1. Every step passed: place, read back, reuse, rotate (in place, `superseded`), revoke's store step,
and with a teammate's own value at the same name: `foreign_name_taken` (the pre-mint guard sees it),
`foreign_store_refused` (a write never replaces it) and `foreign_item_left_alone` (revoke leaves it: `left_alone`). No
leak in argv, env, the home or output. Doppler has no `find`, so there are no find/adopt steps. A read/write service
token (`dp.st.`) wrote fine, which is why a service token is a warning, not a block. GCP Secret Manager is wired the
same way (`KEYSTAND_LIVE_GCP_PROJECT`, gcloud's own login).

**2026-12-15: GCP Secret Manager live.** A throwaway project made for it (`keystand-live-test-*`, billing on, the Secret
Manager API enabled), through gcloud's own login (Google Cloud SDK 594.0.0). Every step passed, find and adopt included;
the foreign item is a secret re-created with the same id and no labels, which delete leaves alone. About 2.5 minutes
(one gcloud process per call). Nothing is left in the project afterwards.

**2026-12-15: OneCLI live.** OneCLI 3.15.0 against the human's real account, in a throwaway vault (`keystand-live-test`,
never their own vault), signed in with their own `onecli login`. Every step passed: status, ready-for (host and header
from the recipe's check), store, find, store again, delete, gone, a foreign service for the same host that blocks the
name (`name_taken`, the store refuses) and that delete leaves alone, and no leak. The fake key only ever went to a
service for a host under the reserved `.example` TLD. 9 seconds; the vault has 0 services afterwards.

**2026-12-15: authsome live.** authsome 0.7.2 in a test install the human claimed once (`~/.keystand-live/authsome`,
daemon on port 7991; never `~/.authsome` or the 7998 daemon). Every step passed: status, ready-for, store (through the
temporary `.env` that `onboard` reads), find (the scan's `match`), store again, delete without the value (left alone),
delete, gone, delete again, a foreign key the user swapped in (name taken, store refused, left alone), and no leak. What
the run taught the adapter: every command waits until the install is claimed in a browser (`status` now says "authsome
isn't claimed yet" within 8 seconds instead of hanging); a stopped daemon is `not_ready` with `authsome daemon start`;
authsome checks a key's shape per provider (OpenAI keys must start with `sk-`, so the test's fakes carry that prefix).
And one trap for the setup: with no `master.key` file, authsome keeps its vault's master key in the login Keychain under
`authsome`, shared by every install; the test install keeps it in its own `server/master.key` so it works without the
Keychain. About 30 seconds.

**2026-12-15: GitHub Actions secrets live.** gh 2.x through the human's own login (the test gets only `gh auth token`),
in a throwaway private repo (`KEYSTAND_LIVE_GH_REPO`). Every step passed: store, find (`gh secret list`; GitHub never
returns a value), a secret someone else set later under the same name (Keystand's write backdated 10 minutes in the
ledger, then overwritten through gh) that revoke's store step leaves alone, store again, delete, gone, no leak. 36
seconds; the repo has no secrets afterwards.

**2026-12-15: Vercel and Cloudflare Worker secrets live.** Each in a throwaway: a Vercel project
(`KEYSTAND_LIVE_VERCEL_PROJECT`, through vercel's own login) and a Worker with no route (`KEYSTAND_LIVE_WORKER`, the
maintainer's Cloudflare token from Doppler). Both passed: store, delete, a second delete finds nothing, no leak;
Cloudflare also lists it before and not after. These targets carry no marker and no write time Keystand compares, so a
secret someone else set under the same name later would be deleted (only the ledger's "no newer Keystand key took the
name" guards it); GitHub compares `updatedAt` and leaves such a secret alone. Fly was not run: its trial needs a card
before it makes even an empty app. Supabase and Firebase were not run (a new project each; Firebase secrets need the
paid plan).

**2026-12-17: Keychain, .env and Windows Credential Manager live.** The three that only had unit tests. Keychain: fake
keys in the real login Keychain under their own service name; a look-alike item under another service survives. `.env`:
its own throwaway project, since the store is scoped to one; someone else's value under the same name is seen, not
replaced and not deleted. Credential Manager: the test compiled for Windows
(`deno compile --target x86_64-pc-windows-msvc tests/live/lifecycle.ts`), five runs in a row in a desktop session; a
credential at the same target without Keystand's marker is refused and keeps its value.

## Matrix

pass = ran and passed, n/a = the store can't do it, not run = see below.

| Store                  | Tool and version                                                                              | place | read back        | rotate          | revoke (store step)               | foreign-safe    | no-leak |
| ---------------------- | --------------------------------------------------------------------------------------------- | ----- | ---------------- | --------------- | --------------------------------- | --------------- | ------- |
| pass                   | pass 1.7.4 + gpg 2.4.7 (Debian container)                                                     | pass  | pass             | pass            | pass                              | pass            | pass    |
| secret-tool (Linux)    | libsecret-tools 0.21.7 + gnome-keyring (Debian container)                                     | pass  | pass             | pass            | pass                              | pass            | pass    |
| vault                  | Vault 2.2.2 `-dev`                                                                            | pass  | pass             | pass            | pass                              | pass            | pass    |
| openbao                | OpenBao 2.7.3 `-dev`                                                                          | pass  | pass             | pass            | pass                              | pass            | pass    |
| aws-sm                 | LocalStack 4.14 + aws-cli 2.43.2                                                              | pass  | pass             | pass            | pass                              | pass            | pass    |
| bw                     | Vaultwarden (latest, `4fe17f415f90`) over TLS + bw 2026.11.1 (trash and `permanent` both run) | pass  | pass             | pass            | pass                              | pass            | pass    |
| infisical              | self-hosted Infisical (`latest`, `373b80fd9fc3`) + postgres 16 + redis 7                      | pass  | pass             | pass (in place) | pass                              | pass            | pass    |
| latchkey               | latchkey 3.30.1, throwaway store dir and encryption key                                       | pass  | n/a (write-only) | not run         | pass (clears the test's own item) | n/a (no marker) | pass    |
| gcp-sm (2026-12-15)    | Google Cloud SDK 594.0.0, real account: throwaway project                                     | pass  | pass             | pass            | pass                              | pass            | pass    |
| doppler (2026-12-15)   | Doppler CLI 3.77.1, real account: throwaway project, 30-minute scoped token                   | pass  | pass             | pass (in place) | pass                              | pass            | pass    |
| vercel (2026-12-15)    | vercel CLI, real account: throwaway project                                                   | pass  | n/a (write-only) | not run         | pass                              | not run         | pass    |
| wrangler (2026-12-15)  | wrangler 4.33, real account: throwaway Worker with no route                                   | pass  | n/a (write-only) | not run         | pass                              | not run         | pass    |
| supabase (2026-12-15)  | supabase CLI 2.75.0, real account: one project, 24-hour token scoped to it                    | pass  | n/a (write-only) | not run         | pass                              | not run         | pass    |
| gh-secret (2026-12-15) | gh, real account: throwaway private repo                                                      | pass  | n/a (write-only) | not run         | pass                              | pass            | pass    |
| onecli (2026-12-15)    | OneCLI 3.15.0, real account: throwaway vault                                                  | pass  | n/a (write-only) | not run         | pass                              | pass            | pass    |
| authsome (2026-12-15)  | authsome 0.7.2, claimed test install on its own port                                          | pass  | n/a (write-only) | not run         | pass                              | pass            | pass    |
| keychain (2026-12-17)  | macOS login Keychain, under the service `keystand-live-test`                                  | pass  | pass             | pass            | pass                              | pass            | pass    |
| env (2026-12-17)       | a throwaway git repo on macOS (gitignored and 0600 checked too)                               | pass  | pass             | pass (in place) | pass                              | pass            | pass    |
| wincred (2026-12-17)   | Credential Manager on a Windows VM                                                            | pass  | pass             | pass            | pass                              | pass            | pass    |

Columns, exactly what the run checks (`tests/live/lifecycle.ts`, steps named in the output):

- place: `status` ready, `plan`, `store` (what `get` does after a mint), `find`, `get_adopt`, `get_reuse`.
- read back: `read` (the stored value equals the key, compared in-process).
- rotate: `rotate_old_placed`, `rotate_new_placed` (a second key delivered to the same store and variable, as rotate's
  write step does), `rotate_old_cleared` (cleanup of the old key: `deleted`, or `superseded` when the new key now owns
  the same place), `rotate_new_reads_back`, `rotate_old_value_gone` (the old value is not readable at the old pointer),
  `rotate_find_only_new`, `rotate_new_cleared`.
- revoke: `delete` (marker and ledger id matched), `gone_find`, `gone_read`, `delete_again` (second delete is `absent`).
- foreign-safe: `foreign_other_id_left_alone` (our item, delete asked for another ledger id: not deleted, value
  unchanged), then `foreign_planted` + `foreign_item_left_alone`: a user's own item with no Keystand marker, planted
  with the store's own tool in the place the pointer names (pass entry, KV secret, AWS secret, Bitwarden item, Infisical
  secret), is not deleted and keeps its value; secret-tool gets a look-alike item under another service, which also
  survives while ours is deleted, then `foreign_delete_again_absent`.
- no-leak: `argv_clean` (a `ps` sampler every 20 ms plus a record of every argv the runner saw), `env_clean` (every
  child env), `home_clean` (config, ledger and run dir hold no value), and the parent greps the child's stdout/stderr.
  All three fake keys of a run (the main one and the two rotation keys) are watched in raw, hex and base64 forms.

## How rotate looks per store

Every adapter names its item after the key id (`keystand/<site>/<id>`), so rotating to a new key is a new item and the
old one is deleted: pass, secret-tool, vault/openbao, aws-sm, bw. Infisical names the secret after the env var, so the
new key updates the same secret in place (PATCH): `rotate_old_cleared` reports `superseded` and nothing is deleted; the
old value is gone because the secret now holds the new one. Both paths pass `rotate_old_value_gone`.

Infisical's `delete` answers `absent` (not a refusal) when the name now holds an item without our marker or with another
id; the item is left alone either way (checked).

## Bugs found

None in the adapters: all eight runs passed on the first attempt, before and after the new scenarios were added. No
harness drift from the Python port was found. Notes:

- bw is slow: about 2 minutes for the whole lifecycle run twice (trash and `permanent`) plus the new scenarios, almost
  all of it `bw` CLI start-up (one process per call).
- LocalStack must stay on 4.14 (later images need an account token), as the script says.
- The harness reads a skipped test as a pass. A skip prints `skipped: ...` or `live: skip ...`; none appeared.

## Added to the harness

- `tests/live/lifecycle.ts`: `rotation` and `foreignSafety` scenarios (above), a per-store foreign-item planter, and two
  more fake keys in every leak check.
- `tests/live/live_stores_test.ts`: a run now fails if the rotation and foreign-item steps are missing for a
  read-capable store, and prints each run's step list.

## What could not run, and why

| Store                                   | Why                                                                                                | What a human would create |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------- |
| op (1Password)                          | no local emulator; the CLI needs a real account (the desktop-app integration or a service account) | below                     |
| doppler                                 | no emulator; needs a real workspace                                                                | below                     |
| bw against Bitwarden cloud              | Vaultwarden covers the CLI behaviour; cloud differs in rate limits and KDF cost only               | below                     |
| infisical cloud                         | self-hosted covers the API; cloud adds secret approval and path folders                            | below                     |
| aws-sm against real AWS                 | LocalStack covers the API; real IAM and KMS errors are not exercised                               | below                     |
| gcp-sm                                  | no emulator for Secret Manager                                                                     | below                     |
| azure-kv                                | no emulator (experimental store)                                                                   | below                     |
| fly, firebase, railway, render, netlify | deploy targets: need a real project and token                                                      | not in this task          |
| keychain, wincred                       | the real Keychain must not be touched; wincred needs Windows                                       | not in this task          |

## Dummy accounts a human would create

Use throwaway accounts and projects, a fake key `kgtest_FAKE_<hex>`, and delete them afterwards. Then run
`tests/live/lifecycle.ts` with the matching options and the credential in the environment, or point
`tools/live_stores.sh` at them in a copy. Config lines go in `~/.keystand/config.json` (the global config; a project's
`.keystand.json` may only choose among enabled stores). `keystand stores` NEXT column says the same.

1. 1Password (`op`). A new 1Password account (free trial) with a vault named `Keystand`, and a service account with
   read/write on that vault only. Export `OP_SERVICE_ACCOUNT_TOKEN`.
   `"stores": {"op": {"vault": "Keystand", "forward_env": ["OP_SERVICE_ACCOUNT_TOKEN"]}}`
2. Doppler: done on 2026-12-15 (above). Setup: `doppler projects create keystand-live-test` once, with `doppler login`
   done; `tools/live_stores.sh doppler` makes and revokes its own short-lived token (`KEYSTAND_LIVE_DOPPLER_PROJECT`
   names another throwaway project).
3. Bitwarden cloud. A new account used only for this, then `bw login`, `bw unlock --raw` and export `BW_SESSION`.
   Keystand makes the folder `Keystand` itself (or set `folder`).
   `"stores": {"bw": {"folder": "Keystand", "forward_env": ["BW_SESSION"]}}`; `"permanent": true` in the same block to
   skip the trash.
4. Infisical cloud. A project (note its id) with a `dev` environment and a folder, and a machine identity with
   read/write on that environment; export its access token as `INFISICAL_TOKEN`.
   `"stores": {"infisical": {"project_id": "<project id>", "environment": "dev", "path": "/keystand", "forward_env": ["INFISICAL_TOKEN"]}}`
   (`domain` is only for a self-hosted server.)
5. AWS Secrets Manager. A throwaway AWS account (or a sandbox account in an organisation), an IAM user or SSO profile
   limited to `secretsmanager:*` on `keystand/*` (plus `sts:GetCallerIdentity`), and a region.
   `"stores": {"aws-sm": {"region": "us-east-1", "profile": "keystand-test", "recovery_window_days": 0}}`
   (`recovery_window_days: 0` deletes at once; the default is 7).
6. GCP Secret Manager. A new GCP project with the Secret Manager API enabled, billing attached (free tier covers it),
   and `gcloud auth login` for an account with `roles/secretmanager.admin` on that project.
   `"stores": {"gcp-sm": {"project": "<project id>"}}`
7. Azure Key Vault (experimental). A subscription with a Key Vault (RBAC role Key Vault Secrets Officer), and
   `az login`. `"stores": {"azure-kv": {"vault": "<vault name>"}}` (`"purge": true` to purge after delete).

Each store should then pass the same steps as the matrix. The foreign-item planter in `tests/live/lifecycle.ts` needs a
case per new store (`plantForeign`); until one is added the run fails at `foreign_planted` with "no foreign-item
planter".

## Supabase (2026-12-15)

The store passed against one real project, using a 24-hour token scoped to that project that Keystand made itself
(`get supabase --scope preset=full-access --scope
expiry=24-hours`), kept in Doppler `keystand/dev` as
`SUPABASE_LIVE_TOKEN`, and revoked afterwards. The harness reads it from Doppler, moves `HOME` (so the CLI's own login
is never used) and sets only `SUPABASE_ACCESS_TOKEN` for the child. The project had no Edge Function secrets before or
after. Run it with `KEYSTAND_LIVE_SUPABASE_REF=<project ref> tools/live_stores.sh supabase`.

The same session exercised the Supabase _site_ lifecycle (get, check, match, revoke) three times, which found three
faults, all fixed: `match` read the wrong Chrome profile's keys page when several profiles were signed in to the site
(it now uses the profile that made the key, as revoke does); a get from a folder under Desktop or Documents waited
silently when macOS was asking whether the background helper may read it (now bounded, with a message); and the recipe
had no way to pick the token's preset or expiry (`--scope preset=` and `--scope expiry=`, with defaults).

Project keys (2026-12-15): `supabase-publishable` and `supabase-secret` run the whole lifecycle (get, match by the
site's key id, revoke with the typed-name confirm, store copy deleted) on a real project. Two things the walkthrough
taught: the delete dialog asks for the key's name typed in (`revoke.confirmType`), and a publishable row already shows
the key, so the two kinds are two recipes (`readKey.reveal` needs its button). The old `anon` and `service_role` JWT
pair is not covered yet.
