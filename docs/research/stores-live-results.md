# Stores: live results (2026-12-04)

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Until now only `keychain` and `gh-secret` had run against real tools; every other store was tested against fake CLIs
written from the docs. This round ran each store's real lifecycle against the real tool, with a fake key
(`kgtest_FAKE_` + random hex), through Keystand's own code paths (`Flow`, the same calls `keystand-py get --to <store>`
and `revoke` make). No real cloud accounts, sign-ins or keys.

## How to rerun

```
tools/live_stores.sh                      # every store whose tool is available
tools/live_stores.sh vault bw secret-tool # just these
```

The script starts throwaway local services on random localhost ports, exports their env, runs
`tests/live/test_live_stores.py` (gated behind `KEYSTAND_LIVE=1`; `tests/live/` has no `__init__.py`, so default CI
never collects it) and removes every container, dev server and temp dir on exit. HOME points at a 0700 scratch dir for
the run, so the real `~/.keystand`, `~/.aws`, Bitwarden config, GnuPG and Keychain are never touched.

What each run checks (`tests/live/lifecycle.py`), read-capable stores: status ready → `plan(--to store)` → `record_new`
(what `get` does after a mint; the store under test is the recovery store, never the Keychain) → `find` → read back,
compared in-process → `get` on an empty ledger (adopt via find + read) → `get` again (reuse via the ledger pointer) →
`cleanup` (what `revoke` does) → find/read show it gone → a second delete is `absent`. Write-only stores: status →
deliver (`Flow._deliver`) → cleanup. Throughout: every CLI call's argv and env are audited in-process (an audited
wrapper around `kgstores.runner.run_cli`), a thread polls `ps -axww` for the value and its hex/base64/url forms, the
child's stdout/stderr are checked by the parent (which generated the value), and the Keystand home (config, both
ledgers, `run/`) is scanned for the value.

## Results

| store                                                                 | tool / server (version)                                                                                 | result                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault`                                                               | HashiCorp Vault 2.2.2, `server -dev`                                                                    | pass                                                                                                                                                                                                                                                    |
| `vault` (OpenBao)                                                     | OpenBao 2.7.3, `server -dev`, `BAO_ADDR`/`BAO_TOKEN`                                                    | pass                                                                                                                                                                                                                                                    |
| `pass`                                                                | pass 1.7.4, GnuPG 2.2.40 (Debian bookworm) and 2.4 (trixie), in a Linux container                       | pass                                                                                                                                                                                                                                                    |
| `secret-tool`                                                         | libsecret-tools 0.20.5 + gnome-keyring 42.1 (bookworm); 0.21.7 + 48.0 (trixie)                          | pass                                                                                                                                                                                                                                                    |
| `aws-sm`                                                              | aws-cli 2.43.2 + LocalStack 4.14 (community)                                                            | **fixed, then pass** (recovery window 0 and 7 days)                                                                                                                                                                                                     |
| `bw`                                                                  | Bitwarden CLI 2026.11.1 + Vaultwarden 1.37.5 over TLS                                                   | **fixed, then pass** (trash and `permanent`)                                                                                                                                                                                                            |
| `infisical`                                                           | self-hosted Infisical v0.167.22 (postgres 16, redis 7)                                                  | **fixed, then pass** (root path and a sub-folder)                                                                                                                                                                                                       |
| `latchkey`                                                            | latchkey 3.30.1 (opt-in argv store)                                                                     | **fixed, then pass** (store verified with `auth list`; the value _is_ visible in `ps`, as documented)                                                                                                                                                   |
| `gcp-sm`                                                              | gcloud, real Google Cloud project (run by the main session with the user's approval, not by the script) | pass: status ready; store (create with labels, value via `--data-file=-` on stdin) ok; find by labels ok; read matched; delete ok; second delete `absent`; find afterwards empty; the project's secret list identical before and after. No code changes |
| `wrangler`                                                            | wrangler 4.33.1, `--help` and logged-out `whoami` only (no account)                                     | **fixed** (status); store/delete not run                                                                                                                                                                                                                |
| `op`, `doppler`, `azure-kv`, `vercel`, `fly`, `gh-secret`, `keychain` | —                                                                                                       | not run here: `op`/`doppler`/`azure-kv`/`vercel`/`fly` need real accounts (not signed in, per the rules); `keychain`/`gh-secret` were already exercised live earlier                                                                                    |

In every passing run: 0 CLI calls with the value in argv or env (except `latchkey`, by design), 0 `ps` samples with the
value, nothing in the child's output, nothing in the ledgers or config.

## What was fixed

- **aws-sm**: no way to point it at anything but AWS. Added `stores.aws-sm.endpoint` (global config only, `https://`, or
  `http://` for localhost; checked like Vault's `addr`), passed as `--endpoint-url`.
- **bw**: a default (non-permanent) delete moves the item to the trash, but `bw get item` still returns it, so the key
  stayed readable after revoke and a second delete re-trashed it. Items with `deletedDate` are now `not_found`. bw
  2026.11 also refuses any non-https server, so a self-hosted server on a private CA needs `NODE_EXTRA_CA_CERTS`; it's
  now in the store's auth-env allowlist.
- **infisical**: a pointer records `path: "/"`, `Flow.store` feeds it back as the `path` option, and `"/"` failed the
  `item` check, so find/read/delete through any stored pointer raised `InvalidIdent`. The path is normalised first.
  Folders under a `secretPath` must already exist (status got a bare 404); status now names the folder and the fix.
- **latchkey**: `auth set` only accepts built-in services (`latchkey services list`) or ones added with
  `latchkey services register`; anything else exits 1 "Unknown service". Now kind `unsupported` with that fix. The
  store's encryption key lives in the system keychain unless `LATCHKEY_ENCRYPTION_KEY` is set, so
  `LATCHKEY_DIRECTORY`/`LATCHKEY_ENCRYPTION_KEY` are forwarded when set. `auth clear <service>` exists, but a Latchkey
  credential has no Keystand marker or id, so revoke still leaves it and now names the exact command.
- **wrangler**: `whoami --json` fails ("Unknown argument: json") and plain `whoami` exits 0 even when logged out, so
  status always said "not logged in". Status now reads the `whoami` text.

Each fix has a regression test against the fake CLIs (`tests/test_store_contract.py` `LiveFindingsTest`,
`tests/test_latchkey_store.py`), and the fakes now behave like the real tools (bw trash, wrangler `whoami`, latchkey
unknown services).

## Setup notes and what was skipped

- Homebrew on this Mac refused every install ("Command Line Tools are too outdated"; updating them needs sudo), so:
  Vault and OpenBao are the official release binaries (SHA-256 checked) and the AWS CLI is the signed official pkg
  installed for the current user, all under `~/.local`; `bw` and `latchkey` came from npm; `pass` runs in the Linux
  container (Debian's package) instead of on macOS.
- LocalStack `latest` (2026.11) exits without a LocalStack account token, so the script pins the last community image,
  `localstack/localstack:4.14`.
- Vaultwarden: bw can't register accounts, so `tests/live/vw_register.py` does Bitwarden's client-side key derivation
  and calls the register API (test-only; needs `cryptography`). The generated email and password live only in the
  scratch dir. Vaultwarden runs with a throwaway CA's certificate because bw refuses http.
- Infisical: `POST /api/v1/admin/bootstrap` creates the admin, org and a machine identity token without the web UI
  (`tests/live/infisical_bootstrap.py`), then `POST /api/v1/projects`.
- Not run (need real accounts, not signed in): 1Password, Doppler, Azure Key Vault, Vercel, Fly. Cloudflare only had its
  flags checked via `--help`.
