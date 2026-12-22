# Onboarding a repo or folder: `init`, `copy`, code wiring

Status: built in both builds (`src/helper/onboard.ts` + `src/helper/transfer.ts`; `src/helper/onboard.ts` +
`src/cli/copy.ts`). `init` and `copy` keep parity; the differential tests in `tests/deno/init_up_test.ts` and
`tests/deno/copy_test.ts` compare the two.

First time on a machine: `keystand setup` ([setup.md](setup.md)); `init` (text) reminds you until it has run.

The human's goal: `init` works on a repo or any folder, looks at **how** secrets are stored and read (never at a value),
suggests something better with reasons, moves keys between systems without exposing them, and changes how the code gets
its keys without breaking it.

## 1. Where `init` looks (scope)

- `keystand init [path]`: the folder given, else the current folder's **project root**: the nearest folder (up to the
  git top level) holding a `.keystand.json`, else the nearest folder holding an app manifest (`package.json`,
  `pubspec.yaml`, `pyproject.toml`, `requirements.txt`, `go.mod`, `Cargo.toml`, `deno.json(c)`), else the git top level.
  So `init` inside `apps/web` of a monorepo scopes to `apps/web`.
- Monorepos: one `.keystand.json` per app folder. Every command finds its project the same way (the nearest
  `.keystand.json` below the git top level wins), so `get`/`up`/`sync` in `apps/web` use `apps/web/.keystand.json` and
  its own project id. A repo with only a top-level `.keystand.json` (everyone today) is unchanged.
- At a root with app folders below it, `init` lists them (`onboard.apps`) and says `keystand init <folder>` for each.

## 2. What `init` detects (names and files only)

Nothing reads a value: `.env` files give variable names (and only whether a value is an `op://` reference).

|                            | how                                                                                                                                                                                                                                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stores in use              | `.env*` files (not templates), `doppler.yaml`, `.infisical.json`, `op://` references / `.env.tpl`, HashiCorp Vault (`VAULT_ADDR`, `hvac`, `node-vault`), AWS / GCP secret managers (SDK dependency or client in code), GitHub Actions `${{ secrets.* }}`, Vercel / Netlify / Fly / Cloudflare config, docker-compose `env_file:` |
| project kind               | `package.json` (+ `next`, `vite`, `react-native`/`expo`), `pubspec.yaml` (Flutter), Python, Go, Rust, Deno                                                                                                                                                                                                                       |
| how the code reads secrets | dotenv, Next.js `.env*.local`, Vite `import.meta.env`, `process.env`, python-dotenv, `os.environ`, flutter_dotenv, `String.fromEnvironment` + `--dart-define(-from-file)`, `os.Getenv` (+ godotenv), `std::env::var` (+ dotenvy), `Deno.env.get`                                                                                 |
| names                      | code references, `.env.example`-style templates, `.env` files, workflow secrets                                                                                                                                                                                                                                                  |

## 3. Recommendations (a suggestion, never applied by itself)

1. **Flutter / React Native (client builds)**: keep `.env` / `--dart-define-from-file` for build-time config, and say
   plainly: anything compiled into an app binary is public; server keys belong on a server or backend function. Doppler
   is offered for keeping the master copy (`keystand copy --from doppler --to env` refreshes the file).
2. **A vault is already in use** (Doppler, Infisical, 1Password references, Vault, AWS/GCP): keep it.
3. **Only `.env` (or nothing)**: **Doppler** (free Developer plan, `doppler run -- <cmd>` injects env vars so the code
   is unchanged). Alternatives: **1Password** when `op` is installed and signed in here, **Infisical** (free, open
   source).
4. **Hosting detected** (Vercel, Netlify, Fly, Cloudflare): deploy secrets through those store adapters, plus the vault
   for local dev.

`init --store <name>` chooses (written to `.keystand.json` only if the global config enables it; otherwise the one-line
global change is printed: `init` never edits `~/.keystand/config.json`). `--json` carries `onboard.recommendation`,
`alternatives`, `deploy`, `warnings`, `wiring`, `coverage` and `commands`, so an agent can relay the choice.

## 4. Copy and migrate (`keystand copy`)

`keystand copy <key id|label|VAR|--all> --from <store> --to <store> [--migrate] [--include-untracked] [--site S] [--yes]
[--json]`

- **Dry run by default**: prints the plan (names, stores, tracked or not; never values) and exits 2 when there is
  something to do. A TTY confirmation or `--yes` runs it.
- Tracked keys: the value is read from the source pointer through its adapter (checked against the ledger's sha256),
  delivered through `Flow` delivery (pointer added, key facts refreshed for multi-machine), history event `delivered`.
- Untracked keys (a `.env` line Keystand didn't make): copied only after the human confirms **at a TTY**, or with
  `--include-untracked --yes`. They need a site (from the recipe that names the variable, or `--site`), are recorded as
  `imported` (recovery store first, as `import` does), and get an `env` pointer for the line they came from.
- `--migrate`: after the copy, verify the target (read back and compare sha256, or the store's verified digest). Only
  then delete the source through its adapter, which deletes only an item with the Keystand marker and the matching id, a
  `.env` line only if its value still hashes to the ledger's sha256, a Doppler secret only if its value still matches.
  Anything else is left and reported. The recovery store is never a migrate source.
- Sources: `env` (the project's `.env` files) and any read-capable store holding a ledger pointer. Untracked items in
  vaults are never read.

## 5. Code wiring (the "don't break" part)

Keystand never injects keys into a child process itself. Two safe paths, chosen per project (`--wiring runner|env`;
default: `runner` when there is a dev script to wrap, else `env`):

- **runner**: the code keeps reading env vars; the dev scripts run under the vault's own runner (`doppler run --`,
  `infisical run --`, `op run --env-file=.env.tpl --`). Changed: `package.json` `dev` scripts (not `start`: it also runs
  in production, where the vault CLI may be missing, so a `start:local` script is added instead), `Makefile`
  `dev`/`run`/`serve`/`start` recipes, `Procfile.dev` (never `Procfile`), and a short "Secrets" section in `README.md`.
  For 1Password, a `.env.tpl` with `op://` references (item ids from the ledger; no values; a line naming a rotated or
  revoked key's item follows the newest key, and `rotate` itself rewrites those lines in the project it runs in). The
  vault the repo's references name is proposed, never picked: `keystand init --op-vault NAME --yes`
  ([stores](stores.md)). Scripts with an inline value are skipped, never printed.
- **env**: `.env` stays a local, gitignored, 0600 copy that Keystand refreshes from the vault
  (`keystand copy --all --from <vault> --to env --yes`; `rotate` updates every pointer). No script changes.

Changes are shown as a diff and applied only with `--apply-wiring` (or a yes at a TTY), and only when the chosen store
is ready here. Application source code is never edited.

**Coverage**: every name the code reads is checked against what the chosen path provides (ledger pointers in the vault,
names in `.env`, `.env.tpl` lines), names only; gaps are listed with the command that fills them.

## 6. Safety rules

- No value is printed, logged, put in argv or a child's env, or written outside a store adapter.
- `init` writes only `.keystand.json`, `.gitignore`, and (with confirmation) run scripts, `README.md`, `.env.tpl`.
- `copy --migrate` deletes only through adapters, after verification; the recovery store always keeps its copy.
- Exit codes: 0 done, 2 needs a human decision (plan not confirmed, store not ready), 3 partial, 1 error.

## 7. Out of scope

Editing application source (switching `dotenv` to an SDK), reading items Keystand didn't make in a vault, creating
Doppler projects or 1Password vaults, editing the global config, `sync --to env` as its own command (`copy --to env`
does the refresh), CI wiring beyond reporting `${{ secrets.* }}` names.
