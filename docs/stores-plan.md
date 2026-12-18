# Stores, `keyrack where` and `keyrack rotate`: plan

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

> Written when the product was named Keyrack (renamed Keystand 2026-12-06): `keyrack` below (and its line references) is
> the Python script now called `keystand-py`; `~/.keyrack` is today's `~/.keystand`.

Written 2026-12-05. Recipes say where a key comes **from**; stores say where a key **lives**. Until now a store could
write/delete (and some read). Rotation needs the rest: detect, list, match, after-update. Stores stay reviewed Python in
this repo (they run commands with secrets), never downloadable JSON. (The code followed: package `kgstores/`, classes
`Store`, command `stores`; older "sink" names are still read.)

## 1. Interface (src/helper/stores/base.ts `Store` + src/helper/storeview.ts)

Every store is one class in `src/helper/stores/` (the built-in registry; none takes a key on argv). Class attributes, so
a new store is a table row plus a few methods:

| attribute / method            | meaning                                                                                                                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `detect_rules`                | table: `{file, why, opts: {opt: (file, regex or json path)}}`, read by one engine (`stores.detect(root)`); folds in `project.markers()`                                            |
| `list_by`                     | `None` (can't list), `"value"` (listing yields readable values), `"digest"` (store digest), `"date"` (names + updated time), `"name"` (names only)                                 |
| `list_held()`                 | `[{name, updated?, digest?}]` for the store's target (app/project/repo). Never values in the rows; `held_secret(row)` returns a `Secret` for `"value"` stores, used in memory only |
| `digest(secret)`              | the store's own digest of a value, only where verified (`digest_verified = True`)                                                                                                  |
| `after` / `after_update(ptr)` | `none` / `restart` / `redeploy` / `reload` plus the exact command; `redeploy(ptr)` only where implemented and only with `--redeploy`                                               |
| `store` / `delete`            | the existing write code (stdin, a 0600 temp file or an HTTPS body; never argv)                                                                                                     |

`stores.match(store, row, entry, secret, pointer)` returns the certainty, best first:

- `fingerprint`: value readable and its hash equals the ledger's (HMAC fingerprint, else sha256);
- `digest`: the store's digest equals the digest we compute from our copy of the key (verified schemes only);
- `delivery`: the ledger has a pointer for this store + name, and the store's updated time (if shown) is not later than
  our write (+2 min);
- `name+date`: no pointer, but the name exists and was updated within 10 minutes of this key's creation;
- `none`: unknown copy (or the value is readably different).

Rotation writes only `fingerprint`, `digest`, `delivery`; the rest need `--include-unconfirmed`.

### Capability table (target)

| store                                                                                    | detect                                                                                             | list                                                                   | match                                                                | write                                                        | after update                                                   |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------- |
| env                                                                                      | `.env*` in repo, docker-compose `env_file`                                                         | yes (names)                                                            | fingerprint                                                          | yes                                                          | restart                                                        |
| keychain, secret-tool, op, bw, pass, doppler, vault, infisical, aws-sm, gcp-sm, azure-kv | config/markers (doppler.yaml, .infisical.json, op:// refs, serverless/SAM refs)                    | pointer read / find                                                    | fingerprint                                                          | yes                                                          | restart (none for keychain/secret-tool)                        |
| gh-secret                                                                                | workflows `secrets.*`; `environment:` → env secrets; `.github/dependabot.yml` → Dependabot secrets | `gh secret list --json name,updatedAt` (+ `--env`, `--app dependabot`) | delivery / name+date                                                 | yes (stdin)                                                  | none (next run)                                                |
| vercel                                                                                   | `.vercel/`, vercel.json                                                                            | no (table output only)                                                 | delivery                                                             | yes                                                          | redeploy: `vercel deploy --prod`                               |
| wrangler                                                                                 | wrangler.toml/json                                                                                 | `secret list --format json` (names)                                    | delivery                                                             | yes                                                          | none (each put deploys)                                        |
| fly                                                                                      | fly.toml                                                                                           | `secrets list --json` (name, digest, updated)                          | delivery / name+date (digest is keyed server-side: not reproducible) | yes (`NAME=-` stdin, `--stage`)                              | redeploy: `fly secrets deploy -a APP` (`--redeploy` supported) |
| supabase                                                                                 | `supabase/config.toml`, `supabase/functions/`, ref from `supabase/.temp/project-ref`               | `secrets list -o json` (name, value=digest, updated_at)                | digest only if verified live, else delivery / name+date              | yes (`--env-file` 0600 temp file, `--yes`)                   | none                                                           |
| firebase                                                                                 | firebase.json `functions`, `.firebaserc`, `defineSecret("X")`                                      | `functions:secrets:get` per candidate name                             | name+date / delivery                                                 | yes (`--data-file -` stdin)                                  | redeploy: `firebase deploy --only functions`                   |
| railway                                                                                  | railway.json/.toml                                                                                 | `variable list --json` (values)                                        | fingerprint                                                          | yes (`--stdin --skip-deploys`)                               | redeploy: `railway redeploy`                                   |
| netlify                                                                                  | netlify.toml, `.netlify/state.json` siteId                                                         | `env:list --json` (values unless secret)                               | fingerprint                                                          | `env:import` of a 0600 temp file (or the API with `context`) | redeploy: `netlify deploy --prod --build`                      |
| render                                                                                   | render.yaml                                                                                        | REST `GET /v1/services/{id}/env-vars` with `RENDER_API_KEY`            | fingerprint                                                          | REST per-key PUT (body)                                      | redeploy: `POST /v1/services/{id}/deploys` (printed)           |
| aws-ssm / secrets refs                                                                   | serverless.yml `${ssm:...}`, SAM `{{resolve:...}}`                                                 | detect only (shown as hints)                                           | -                                                                    | via aws-sm                                                   | redeploy (printed)                                             |

Digest research (2026-12-05, from source): Supabase's CLI prints the API's `value` as DIGEST (server-side; Studio labels
it SHA256; the CLI's auth-config path uses HMAC-SHA256 keyed by the project ref). Fly's digest is keyed and truncated
server-side by design, so it can't be recomputed. Supabase digest matching is enabled only after a live check with a
throwaway secret set and unset in the same test.

## 2. Fingerprints

`src/helper/fingerprint.ts`: `h1:` + HMAC-SHA256(salt, key)[:32 hex]; the 32-byte salt is random per install, in the
Keychain (service `keyrack-fingerprint`), secret-tool on Linux, else a 0600 file. Stored at mint and import
(`record_new`); `keyrack where --backfill` (and `rotate`) backfill rows whose value is recoverable from the recovery
store, in memory only. The `hint` stays. Pointers gain `name` (the name in the store). The old `sha256`/id remain
(separate migration).

## 3. `keyrack where`

- `where <id|label>`: ledger pointers (each verified live where readable) + live listing of the stores those pointers
  name + the local scan.
- `where --repo [path]`: names the repo needs (`project.scan`) and detected stores → per name, per store: ledger key +
  certainty, or `unknown copy`.
- Local scan (`src/helper/scan.ts`): fixed places (repo files, git history by pickaxe on the hint head, shell history,
  rc/dotfiles, `~/.config` depth 3, config `where.paths`); never browser/mail/photos/keystores. Narrow by hint, confirm
  by hash. Output path, line, var, key id only. Unreadable → `couldn't read: grant
  access`. Shell/git history hits are
  cleanup findings with advice.
- `--json` (`keyrack.where/2`). Paths are output only, never stored.

## 4. `keyrack rotate`

State lives on the old ledger row (`rotation`), no paths:

1. plan = `where` (confirmed targets, unconfirmed list, manual places); `--dry-run` prints it and stops.
2. old row → `status: retiring`, `rotation.state: minting` (frees the label for the new key).
3. mint: same site, label, perms, scope, profile (`get --new --to <recovery>` via the helper; Cloudflare API tokens
   through `src/helper/apimint/cloudflare.ts`). Failure → old row back to `active`, nothing else changed.
4. check the new key (recipe `check`). Fails → revoke it (or mark it `orphan`), old back to `active`.
5. `rotation.state: writing`; write each confirmed target (unconfirmed only with `--include-unconfirmed`), recording
   each as done; failures land in the new row's `pending` (so `keyrack sync` retries) and `rotate --resume` continues.
   Exit 3.
6. `rotation.state: retiring`, `graceUntil = now + --grace (3d)`; print after-update actions (`--redeploy` runs them
   where the store supports it).
7. `rotate --finish`: for retiring rows past grace: if the site shows last use (Cloudflare `last_used_on`) and it is
   after the rotation, keep it and say so (point at `where`); else revoke (site, then copies; places the new key took
   are kept by the existing `_superseded` rule).

`rotate --expiring 14d` selects active keys with `validUntil` within that window. Exit codes: 0 ok, 2 needs human, 3
partial, 1 error.

## 5. Safety rules

Never print/log/commit values; no paths in the ledger; secrets via stdin/0600 file/HTTP body only; no deploys without
`--redeploy`; never revoke before the new key is written and the grace has passed; JSON and text output are tested for
the absence of values.

## Status as built (2026-12-05)

| store                                                                          | detect                           | list         | match                                        | write                        | after update                                      | how verified                                                         |
| ------------------------------------------------------------------------------ | -------------------------------- | ------------ | -------------------------------------------- | ---------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| env                                                                            | yes                              | yes          | fingerprint                                  | yes                          | restart                                           | mocked + live (`where --repo` on this repo)                          |
| keychain                                                                       | -                                | pointer read | fingerprint                                  | yes                          | none                                              | live (`where 43bc989c5760`)                                          |
| op, bw, pass, doppler, vault, infisical, aws-sm, gcp-sm, azure-kv, secret-tool | markers (doppler, infisical, op) | pointer read | fingerprint                                  | yes                          | restart                                           | mocked (verified live earlier: docs/research/stores-live-results.md) |
| gh-secret (repo / env / dependabot)                                            | yes                              | yes          | delivery, name+date                          | yes                          | none                                              | mocked; listing live on this repo (0 secrets)                        |
| vercel                                                                         | yes                              | no           | delivery                                     | yes                          | redeploy (printed)                                | mocked                                                               |
| wrangler                                                                       | yes                              | names        | delivery                                     | yes                          | none                                              | mocked                                                               |
| fly                                                                            | yes                              | yes          | delivery, name+date (digest keyed: unusable) | yes                          | redeploy (`--redeploy` runs `fly secrets deploy`) | mocked; logged in live, no apps to list                              |
| supabase                                                                       | yes                              | yes          | **digest verified live**                     | yes (0600 env-file)          | none                                              | digest + listing live (read-only); writes mocked                     |
| firebase                                                                       | yes                              | per name     | fingerprint                                  | yes (stdin)                  | redeploy (printed)                                | mocked                                                               |
| railway                                                                        | yes                              | yes          | fingerprint                                  | yes (stdin), experimental    | redeploy (printed)                                | mocked (CLI not installed)                                           |
| render                                                                         | yes                              | REST         | fingerprint                                  | yes (body), experimental     | redeploy (printed)                                | mocked (fake REST)                                                   |
| netlify                                                                        | yes                              | yes          | fingerprint                                  | `env:import` file / API body | redeploy (printed)                                | mocked (CLI not installed)                                           |
| aws ssm/secretsmanager refs                                                    | hint                             | -            | -                                            | via aws-sm                   | -                                                 | mocked                                                               |

Rotate: verified end to end live with throwaway Cloudflare tokens (mint, rotate `--grace 0`, `--finish`, both tokens 404
at Cloudflare, creator untouched). Everything else in rotate is mocked (tests/test_rotate.py).

## 6. Tests and verification

Mocked (fake CLIs in `tests/fakes/fakecli.ts`, fake REST for render): every store's detect/list/match/
write/delete/after_update; scanner fixture trees with fake keys (assert no value in stdout/stderr/JSON, unreadable
reporting, shell/git findings); salt create/reuse; rotate state machine (success, failure at each step, resume, grace,
still in use); digest functions. Live (safe only): `where --repo` on this repo and a fixture, `where 43bc989c5760`,
names-only listing with logged-in CLIs, at most one throwaway Cloudflare rotate end to end.
