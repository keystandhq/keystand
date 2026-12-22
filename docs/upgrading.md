# Upgrading from Keyrack and KeyGal

Keystand was called Keysmith (renamed 2026-12-03: the name was taken on npm/PyPI), then KeyGal (renamed 2026-12-05),
then Keyrack (renamed to Keystand 2026-12-06). Every old name is still read; the code is `src/core/compat.ts`, the short
table is in [invariants.md](invariants.md) "Renamed (compat)". Moved here from the README on 2026-12-12.

## Renamed from Keyrack (2026-12-06)

Keyrack is now Keystand. An existing install keeps working, and every old name is still read:

- **Command:** `keystand`. The old `keystand-py`, `keyrack` and `keygal` commands went with the Python build
  (2026-12-08).
- **Data:** the first run moves `~/.keyrack` to `~/.keystand` (one rename, nothing copied) and leaves a symlink
  `~/.keyrack -> .keystand` (the `~/.keygal` chain keeps resolving). If both exist as real directories, `~/.keystand` is
  used and a warning is printed once. The SQLite ledger `keyrack.db` is renamed to `keystand.db` (with `-wal`/`-shm`) on
  open.
- **Project file:** `.keystand.json` is read first, then `.keyrack.json`, then `.keygal.json`; `init` writes
  `.keystand.json`.
- **Env vars:** `KEYSTAND_*` first, then `KEYRACK_*`, then `KEYGAL_*`.
- **Extension and helpers:** headers `X-Keystand*`, `X-Keyrack*` and `X-KeyGal*` are all accepted by the helpers; the
  CLIs and the extension send both new and old for one release, so the order you update in doesn't matter. The helper
  listens on 127.0.0.1:8798.
- **JSON:** schema names are `keystand.*` (e.g. `keystand.result/1`); `keyrack.*` and `keygal.*` names are still
  accepted wherever one is read. Recipe v2 step names and extras (`keystand.mint|fill|select|readKey|gmailCode`, field
  `keystand`) are accepted in both spellings; `recipe convert` writes the new ones.
- **Keychain / secret-tool:** new keys go under service `keystand`; reads, existence checks and deletes fall back to
  `keyrack`, then `keygal` (old items are never moved or written). The fingerprint salt item `keyrack-fingerprint` is
  read and copied to `keystand-fingerprint`.
- **Other stores** (1Password, Bitwarden, AWS, GCP, Azure, Vault, pass, Infisical): new items carry Keystand markers,
  tags and names; older items with `keyrack` or `keygal` markers are still found, adopted and deleted (an item is ours
  if it carries any of them plus the matching id).
- **1Password vault:** with no `stores.op.vault` set, new items go to a vault named `Keystand` if it exists, else to an
  existing `Keyrack` or `KeyGal` vault. `op` can't create vaults: with none of them, 1Password shows as not ready
  ("create a vault named Keystand, or set stores.op.vault"). Bitwarden creates its `Keystand` folder itself.
- **Restart running helpers after upgrading** (`keystand serve`): a helper started before the upgrade keeps its open
  SQLite handle on the old `keyrack.db` after the rename, and its old code writes the old names.
- **Feed:** `https://recipes.keystand.dev/v1/recipes.json` (override `KEYSTAND_FEED_URL`; the maintainer has to create
  or rename the Pages repo; signing keys are unchanged). Issues go to `keystandhq/keystand`. Nightly canary:
  `com.keystand.canary`. Check requests send `User-Agent: keystand/0.2`.

## Renamed from KeyGal (2026-12-05)

Keyrack was called KeyGal, and "stores" were called "sinks". Those compatibility readers stay too:

- **Data:** `~/.keygal` -> `~/.keyrack` -> `~/.keystand` chain of symlinks resolves.
- **Env vars:** the old `KEYGAL_*` (`KEYGAL_PROFILE`, `KEYGAL_DEV`, `KEYGAL_FEED_URL`, `KEYGAL_LIVE`, ...) still work.
- **Keychain:** keys made under service `keygal` are still read and deleted there.
- **Other stores:** new items use Keystand markers, names (`keystand/<site>/<id>`) and the `Keystand` vault/folder; old
  ones with `keygal/<site>/<id>` names, `keygal` tags and fields, or in the old default `KeyGal` vault/folder, are still
  found.
- **Files:** an old `.keygal.json` is read; `config.json` `"stores"` / `"store_options"` (old `"sinks"` /
  `"sink_options"` are read); ledger pointers `store` (old `sink` fields are read forever).
- **JSON:** a `keygal.*` schema name is still accepted where Keystand reads one (sites.json). Result fields that named a
  sink (`sink`) now say `store`.
