# Keystand stores: pluggable storage architecture (design only)

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Written 2026-12-04. Nothing here is implemented. Line references are to `keystand` at the time of writing.

## 0. What the code does today (the facts the design must respect)

- **Delivery** (`use_key`, ~L1012): `write_env(env, var, key)` + `ensure_gitignored`. The key is also put in Keychain by
  `record_key` (~L987), service `keystand`, account `<site>:<id>`, via `security -i` with the command on stdin.
  `keychain_put` refuses any key not matching `SAFE_RE` (`^[A-Za-z0-9_\-.:]+$`), which many real keys fail (e.g. keys
  with `+`, `/`, `=`).
- **Ledger** (`~/.keystand/ledger.json`, list of dicts): `id` (sha256[:12]), `site`, `status`
  (active/invalid/revoked/revoked-on-site), `label`, `account`, `profile`, `hint`, `sha256`, `createdAt`, `source`,
  optional `siteRecord`. Deliberately no secrets and no paths. `keystand-py where <id>` rediscovers .env uses by hashing
  values.
- **Reuse** (`reusable_key`, ~L1018): ledger entries for the site, newest first, active only; `keychain_get`; run the
  recipe's `check` endpoint (`check_key`); `False` (401/403) marks the entry `invalid` and continues; `None` (no check
  or network error) counts as usable. Then `use_key` re-delivers to the _requested_ .env. So Keychain is currently the
  only read-back store; the .env is write-only from Keystand's point of view.
- **Revoke** (~L1235-1262): website row-scoped click first, and only if `d.revoked` it marks the ledger `revoked` and
  runs `security delete-generic-password`. The .env copy is never touched.
- **Structure**: one file, stdlib only, `subprocess` imported lazily inside functions, `HOME`/`LEDGER` module globals
  that tests monkeypatch (`tests/_kg.py` loads the script via `SourceFileLoader`). Python is not pinned anywhere: CI
  uses 3.11, dev machine 3.11.7, shebang is `python3`. macOS system `/usr/bin/python3` is 3.9, which has no `tomllib`.
- **Tests**: `unittest`, `fresh_home()` swaps globals, stub HTTP, no browser. Nothing yet fakes external CLIs.

Observations that drive the design:

1. The secret already travels through exactly one function chain (`record_key` -> `use_key`). Stores slot in there.
2. "Where did I put this key" is currently implicit (Keychain by convention, .env by scan). Making it explicit
   (pointers) fixes `where`, revoke cleanup and reuse in one stroke.
3. Revoke leaves live copies of dead keys on disk. Fan-out delete fixes that.

## 1. Concepts

- **Store**: a destination Keystand can put a secret into, and (if capable) read back, find and delete.
- **Pointer**: a small, secret-free, path-free record in the ledger saying "a copy of key `<id>` lives in store `<name>`
  at locator `<loc>`". Enough for the store itself to find the item again, useless to an attacker without that store's
  own auth.
- **Store of record / recovery store**: one designated readable store (default `keychain` on macOS, `secret-tool` on
  Linux, else an encrypted local file, see 5.4) that always receives the key first, so a minted key is never lost.
- **Delivery target** vs **home**: stores split into _stores_ (secret managers: Keychain, 1Password, Vault, ...) and
  _consumers_ (places a program reads it: .env, `gh secret`, wrangler, Vercel). Both implement the same interface; flags
  differ (see 2.2).

## 2. The Store interface

### 2.1 Data types

```python
from __future__ import annotations
from dataclasses import dataclass, field
from typing import ClassVar, Optional, Protocol

@dataclass(frozen=True)
class KeyCtx:
    """Everything a store may use to name an item. Never contains the secret."""
    key_id: str            # ledger id (sha256[:12])
    site: str              # "virlo"
    var: str               # env var name, e.g. "VIRLO_API_KEY"
    label: str | None      # "keystand-myproj-2026-12-04"
    account: str | None    # site account (email), may be None
    project_id: str        # stable project hash, see 3.2
    project_name: str      # human name only, e.g. cwd basename; not a path
    project_root: Path | None   # live path, passed to the store at call time; NEVER persisted
    sha256: str            # for verifying a read-back matches

@dataclass(frozen=True)
class Pointer:
    """Persisted in the ledger. JSON-serialisable, no secrets, no filesystem paths."""
    store: str              # registered name, e.g. "op", "keychain", "env"
    loc: str               # store-specific opaque locator, e.g. "op://Private/Keystand virlo 1a2b3c" or "env:proj-9f3a:VIRLO_API_KEY"
    scope: dict = field(default_factory=dict)   # non-secret scope, e.g. {"vault": "Private"}, {"repo": "me/x"}, {"project": "proj-9f3a"}
    at: str = ""           # ISO time stored
    verified: str | None = None  # sha-confirmed read-back time, if the store could do it

@dataclass(frozen=True)
class StoreStatus:
    available: bool        # CLI present / reachable
    ready: bool            # authenticated + usable right now (no prompt needed)
    detail: str            # one line, safe to print: "op 2.30 signed in as a@example.com", "run `op signin`"
    fix: str | None = None # the exact command the user should run

class StoreError(Exception):
    """Message must already be safe to print (redacted)."""
    def __init__(self, msg, *, kind="error", retryable=False): ...
    # kind: "unavailable" | "locked" | "denied" | "not_found" | "conflict" | "timeout" | "error"

@dataclass(frozen=True)
class Caps:
    can_read: bool = True        # read() works (needed to be a recovery store / reuse source / fan-out source)
    can_find: bool = True        # find() works without a pointer (search by site/label/var)
    can_delete: bool = True
    write_only: bool = False     # gh secret, wrangler secret, Vercel sensitive env: store/delete only
    needs_helper: bool = False   # see section 9
    interactive: bool = False    # may prompt (biometric, master password) so never run from a daemon thread w/o a tty
    scoped_to_project: bool = False  # item is per-project (env, gh, vercel, wrangler, dotenvx); else per-key
    max_len: int | None = None   # e.g. gh secret 48 KB, Windows cred 2560
    safe_charset: str | None = None  # None = any bytes; else regex of allowed chars (Keychain legacy path)
```

`write_only` implies `can_read=False`, `can_find=False`; `find()` is replaced by `status_of()` returning
"present/absent/unknown" where the CLI offers a list (gh secret list, wrangler secret list, vercel env ls show names
only). Reuse never depends on those.

### 2.2 The interface

```python
class Store(Protocol):
    name: ClassVar[str]            # "keychain", "op", "bw", "bws", "env", ...
    caps: ClassVar[Caps]
    # --- detection -------------------------------------------------------
    def status(self, cfg: dict, ctx: KeyCtx | None = None) -> StoreStatus: ...
        # cheap, never prompts, <=3 s; used by `keystand-py stores`, `keystand-py doctor`, and pre-flight before minting
    # --- write -----------------------------------------------------------
    def store(self, ctx: KeyCtx, secret: bytes, cfg: dict) -> Pointer: ...
        # idempotent: storing the same key_id twice updates in place. Returns the pointer to persist.
        # Must not leave a partial item on failure (best-effort cleanup).
    # --- read side -------------------------------------------------------
    def find(self, ctx_query: Query, cfg: dict) -> list[Pointer]: ...
        # pointer-less lookup for reuse: "do you hold a key for site X (var V) for this project/account?"
        # Returns pointers only; no secret. Only if caps.can_find.
    def read(self, ptr: Pointer, cfg: dict) -> bytes: ...
        # returns the secret. Only if caps.can_read. Raise StoreError(kind="not_found") if gone.
    # --- delete ----------------------------------------------------------
    def delete(self, ptr: Pointer, cfg: dict) -> DeleteResult: ...
        # DeleteResult: "deleted" | "absent" (already gone: counts as success) | raises StoreError
    # --- presentation ----------------------------------------------------
    def describe(self, ptr: Pointer) -> str: ...
        # human line with no secret, e.g. "1Password: Private / Keystand virlo 1a2b3c" or "Keychain: keystand/virlo:1a2b3c"
        # For env stores describes by project name, not path.

@dataclass(frozen=True)
class Query:
    site: str; var: str | None; label_prefix: str | None; account: str | None
    project_id: str | None; key_id: str | None
```

Rules every implementation follows:

- `secret` is `bytes`, never `str`, so accidental f-string interpolation does not happen silently and `repr` in a
  traceback shows `b'...'`; we still guard with the redaction layer (section 6).
- Methods never print and never log. They raise `StoreError` with a pre-redacted message.
- `store` for a _consumer_ store (env) takes its live location from `ctx.project_root` + `cfg`, e.g. `cfg["file"]`,
  resolved at call time. The pointer persists only `project_id`.
- `find` must match on the **item name Keystand gave it** (`Keystand <site> <key_id>` plus tags/fields `keystand_site`,
  `keystand_var`, `keystand_key_id`), never by secret value. Scanning values is how `where` works today for .env; that
  stays an explicit slow command.
- All stores stamp items with the same metadata where the backend allows (name `keystand/<site>/<key_id>`, tags
  `keystand`, `site:<site>`), so a user browsing 1Password or Vault can see what Keystand created, and `find` is a tag
  query.

### 2.3 Registry

```python
STORES: dict[str, type[Store]] = {}
def register(cls): STORES[cls.name] = cls; return cls

def load_store(name: str, cfg: dict) -> Store: ...     # builtin, or entry-point "keystand.stores" group (post-PyPI)
```

Third-party stores via `importlib.metadata.entry_points(group="keystand.stores")` once packaged; also a drop-in
`~/.keystand/stores/<name>.py` for single-file users (executed only if the user enables it by name in config; never
auto-loaded).

### 2.4 Per-store capability matrix and command mapping (the contract each adapter implements)

| Store                     | name          | read                           | find                    | delete            | notes / CLI                                                                                                                                                                       |
| ------------------------- | ------------- | ------------------------------ | ----------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| .env                      | `env`         | yes                            | by var in the live file | yes (remove line) | read only if file path known (live); `pointer.loc="env:<project_id>:<VAR>"`                                                                                                       |
| dotenvx                   | `dotenvx`     | yes                            | by var                  | yes               | `dotenvx set VAR -f .env` (encrypts; value via stdin is NOT supported, uses argv: see 6.3 caveat)                                                                                 |
| macOS Keychain            | `keychain`    | yes                            | yes                     | yes               | `security -i` stdin (existing); `find-generic-password -w`                                                                                                                        |
| Linux secret-tool         | `secret-tool` | yes                            | yes                     | yes               | `secret-tool store --label=... service keystand account X` reads secret from stdin; `lookup`, `clear`                                                                             |
| 1Password                 | `op`          | yes                            | yes                     | yes               | JSON template on stdin (`op item create -`); `op item list --tags keystand`; `op read op://...`; `op item delete`                                                                 |
| Bitwarden PM              | `bw`          | yes                            | yes                     | yes               | `bw create item <base64json>` via stdin (`bw encode`), needs BW_SESSION; `bw list items --search`; `bw delete item`                                                               |
| Bitwarden Secrets Manager | `bws`         | yes                            | yes                     | yes               | `bws secret create KEY VALUE PROJECT_ID` (value on argv: see 6.3 caveat); `bws secret list/get/delete`; needs BWS_ACCESS_TOKEN                                                    |
| authsome                  | `authsome`    | yes                            | yes                     | yes               | local MIT store; CLI per its docs; treat as keychain-like                                                                                                                         |
| OneCLI / TwoCLI           | `onecli`      | write + read                   | yes                     | yes               | gateway; may be write-only depending on version, flag via probe                                                                                                                   |
| Doppler                   | `doppler`     | yes                            | yes                     | yes               | `doppler secrets set VAR` (stdin `--raw`/ `doppler secrets set VAR < file`); `secrets get --plain`; `secrets delete`                                                              |
| Infisical                 | `infisical`   | yes                            | yes                     | yes               | `infisical secrets set`, `get --plain`, `delete`; value is argv: caveat                                                                                                           |
| HashiCorp Vault           | `vault`       | yes                            | yes                     | yes               | `vault kv put -mount=secret keystand/<site>/<id> value=-` (stdin `-` supported); `kv get -field=value`; `kv metadata delete` for full delete                                      |
| AWS Secrets Manager       | `aws-sm`      | yes                            | yes                     | yes               | `aws secretsmanager create-secret --secret-string file:///dev/stdin`; `get-secret-value`; `delete-secret --force-delete-without-recovery` (policy option, default 7-day recovery) |
| GCP Secret Manager        | `gcp-sm`      | yes                            | yes                     | yes               | `gcloud secrets create ... --data-file=-` ; `versions access latest`; `secrets delete`                                                                                            |
| Azure Key Vault           | `azure-kv`    | yes                            | yes                     | yes               | `az keyvault secret set --file /dev/stdin --encoding utf-8`; `show`; `delete` (soft delete + purge option)                                                                        |
| pass                      | `pass`        | yes                            | yes (path prefix)       | yes               | `pass insert -m -f keystand/<site>/<id>` stdin; `pass show`; `pass rm -f`                                                                                                         |
| KeePassXC                 | `keepassxc`   | yes                            | yes                     | yes               | `keepassxc-cli add -p` / `edit`; password prompt on stdin: needs DB password via config/env or interactive. Flag `interactive=True`                                               |
| gh secret                 | `gh-secret`   | no                             | no (list names only)    | yes               | `gh secret set NAME --repo R --body -`? use stdin (`gh secret set NAME < value`); `gh secret delete`                                                                              |
| wrangler                  | `wrangler`    | no                             | no                      | yes               | `wrangler secret put NAME` reads stdin; `secret delete NAME`                                                                                                                      |
| Vercel env                | `vercel`      | no (sensitive vars unreadable) | list names              | yes               | `vercel env add NAME production` reads stdin; `vercel env rm NAME production -y`                                                                                                  |

Flag the weak spots once, in `docs`: `bws secret create`, `infisical secrets set`, `dotenvx set` take the value as an
**argv argument**, visible in `ps` to the same user for the command's lifetime. Policy: these stores declare
`argv_secret=True` in caps and are **off unless the user opts in** (`allow_argv_secrets = true` in config), with a
warning in `keystand-py stores`. Where the CLI offers a file/stdin mode, always use that instead (section 6).

## 3. Pointers in the ledger

### 3.1 Ledger entry v2

```json
{
  "id": "1a2b3c4d5e6f",
  "site": "virlo",
  "status": "active",
  "label": "...",
  "account": "...",
  "profile": "...",
  "hint": "virlo_tkn_ab…wxyz",
  "sha256": "...",
  "createdAt": "...",
  "source": "extension",
  "siteRecord": {},
  "v": 2,
  "pointers": [
    {
      "store": "keychain",
      "loc": "virlo:1a2b3c4d5e6f",
      "scope": {},
      "at": "2026-12-04T10:00:00+00:00",
      "verified": "2026-12-04T10:00:01+00:00"
    },
    {
      "store": "env",
      "loc": "env:p-9f3a1c2b:VIRLO_API_KEY",
      "scope": { "project": "p-9f3a1c2b", "name": "myproj" },
      "at": "..."
    },
    { "store": "op", "loc": "op://Private/keystand virlo 1a2b3c4d5e6f", "scope": { "vault": "Private" }, "at": "..." }
  ],
  "pending": [{ "store": "vault", "op": "store", "error": "locked", "at": "..." }]
}
```

`pending` records fan-out failures that need retry (6.3). It holds store names and a safe error kind only.

The ledger file stays chmod 600 and secret-free. Locators contain item _names_, never values; stores that return opaque
IDs (1Password item uuid, Bitwarden id, AWS ARN) store the id in `loc`. An id is not a secret on its own but is a stable
handle: acceptable, same class as the existing Keychain account string, and `keystand-py list` does not print locators
unless `--pointers`.

### 3.2 Referring to a project .env without a path

`project_id = "p-" + sha256(salt + realpath(project_root)).hexdigest()[:8]`, where `salt` is a random 16 bytes created
once in `~/.keystand/config` (`install_salt`). Properties:

- Stable for a given directory on this machine; not reversible to a path from the ledger alone (the salt prevents a
  dictionary of common paths being checked offline against the ledger).
- Not stable if the directory moves. Mitigations: (a) `git rev-parse --show-toplevel` is the root, plus
  `git remote get-url origin` hash as an alias (`p_alias`) so a clone elsewhere re-links; (b) `keystand-py where` falls
  back to hash-scan (existing `find_uses`); (c) `keystand relink <id>` re-adopts after a move.
- `project_name` (basename) is stored in `scope.name` purely for display. Basename leaks little, but add config
  `redact_project_names = true` to drop it.
- Resolution of live path: the _caller_ always supplies it (`keystand-py get --env .env` runs in a cwd). The `env` store
  can only act on a pointer if the current invocation's `project_id` equals `ptr.scope.project`, or the user passes
  `--project <path>`, or `keystand-py where` finds it. Otherwise it reports "not reachable from here" and leaves the
  pointer in place (`delete` returns `skipped: unreachable`, not success: see 6.4).
- Same idea for other scoped stores: `gh-secret` scope `{"repo": "owner/name"}` (a repo name is not a path), `vercel`
  scope `{"project": "<projectId>", "target": "production"}`, `wrangler` `{"worker": "name"}`.

### 3.3 Migration of existing entries

On first load of a ledger entry without `v`:

1. Set `v = 2`, `pointers = []`.
2. If a Keychain item exists for `<site>:<id>` (check with `security find-generic-password` without `-w`), add
   `{"store":"keychain","loc":"<site>:<id>"}`. This keeps the current account naming so existing items are adopted, not
   copied.
3. Do **not** invent env pointers (no paths known). They appear lazily: `keystand-py where <id>` (hash scan) offers to
   adopt hits as `env` pointers (`--adopt`), computing `project_id` from the file's git root.
4. Write back atomically (`save_ledger` already does tmp + replace), keeping a one-time backup `ledger.json.v1.bak`
   (chmod 600).
5. Reads of v1 remain valid (additive fields only), so an old Keystand binary still works on a migrated ledger except it
   will not know about pointers; document "do not downgrade after pointers exist".

## 4. Configuration

### 4.1 Format: JSON, optional TOML later

`tomllib` is stdlib only from 3.11. Nothing in the repo pins Python (CI 3.11, README says stdlib only) and macOS ships
3.9, so a TOML requirement would silently break on stock macOS. Recommendation: **JSON** (`~/.keystand/config.json`,
per-project `.keystand.json`) as the canonical format, parsed with `json` (works everywhere, same loader as
ledger/profiles). Allow `//` is not valid JSON, so provide `keystand config set/get/edit/validate` plus a documented
schema with comments in the docs instead. If/when a minimum of 3.11 is declared in `pyproject.toml`, add TOML read
support (`config.toml` preferred when `tomllib` imports) behind the same loader function; the in-memory dict is
identical. Never write TOML (no stdlib writer).

### 4.2 Shape

Global `~/.keystand/config.json` (chmod 600, because store settings can name vaults/accounts):

```json
{
  "version": 1,
  "install_salt": "b64...",
  "recovery": "keychain",
  "defaults": { "stores": ["env", "keychain"], "reuse_from": ["keychain", "op"] },
  "stores": {
    "env": { "file": ".env", "mode": "0600", "gitignore": true },
    "keychain": { "service": "keystand" },
    "op": { "vault": "Private", "account": "my.1password.com", "category": "API Credential" },
    "vault": { "addr_env": "VAULT_ADDR", "mount": "secret", "prefix": "keystand" },
    "aws-sm": { "region": "us-east-1", "prefix": "keystand/", "recovery_window_days": 7 }
  },
  "sites": {
    "openai": { "stores": ["env", "op"] },
    "virlo": { "stores": ["env"], "var": "VIRLO_API_KEY" }
  },
  "policy": { "allow_argv_secrets": false, "delete_on_revoke": "all", "fanout": "best_effort" }
}
```

Per-project `.keystand.json` in the repo (safe to commit: contains no secrets or paths; names only):

```json
{
  "stores": ["env", "gh-secret"],
  "sites": { "openai": { "var": "OPENAI_API_KEY" } },
  "store_config": { "gh-secret": { "repo": "me/myproj" }, "env": { "file": ".env.local" } }
}
```

Rule: a project file may _select and parameterise_ stores that the **global config already enables** (`stores` keys in
global are the allow-list). It cannot define new stores or enable argv secrets. Reason: a cloned repo must not be able
to make Keystand ship your keys to an attacker's Vault address or exec a script. Project file values for
`addr`/`url`/`command`-like fields are rejected unless global config sets `allow_project_endpoints`.

### 4.3 Resolution order (highest wins)

1. CLI `--to a,b` (and `--also c`, `--only-reuse-from x`; `--to -` or `--no-store` is refused: a key must land
   somewhere).
2. Env var `KEYSTAND_STORES=a,b`.
3. Per-project `.keystand.json` `sites.<site>.stores`, then `.stores`.
4. Global `sites.<site>.stores`.
5. Global `defaults.stores`.
6. Built-in default: `["env", "<recovery>"]` where `recovery` is `keychain` on macOS, `secret-tool` if present on Linux,
   else `file` (see 5.4). This is exactly today's behaviour.

`--to a,b` semantics: the list is the **delivery set**. The recovery store is added implicitly if not listed (disable
with `--no-recovery`, which is allowed only if at least one listed store has `can_read` and is `ready`). Per-store
config merges shallowly: CLI `--to op:vault=Work` syntax (`store[:k=v[,k=v]]`) overrides single settings.

Pre-flight: before opening the browser flow (minutes of user attention!), `get` runs `status()` on every selected store
and the recovery store. Hard-fail early if the recovery store is unavailable; for other stores, ask/warn (`--strict`
makes any not-ready store fatal, default is warn and continue with the rest, queuing the failed one as pending).

## 5. Flow changes

### 5.1 `get`: lookup order

```
resolve target stores T (4.3), recovery store R, reuse sources S = defaults.reuse_from ∪ T(can_read) ∪ {R}
1. LEDGER   candidates = active entries for site (newest first); skip if --new.
            for each: for ptr in entry.pointers ordered [stores in T first, then R, then others]:
                  store=load(ptr.store); if status().ready and caps.can_read: secret = read(ptr) ; break
            if secret: check_key (recipe check)  -> False: mark invalid, next entry ; True/None: accept
2. STORE FIND  if no ledger hit: for store in S where caps.can_find: ptrs = store.find(Query(site, var, project_id...))
            read first usable one, check_key. On accept, adopt: create ledger entry (source="adopted:<store>") with that pointer.
            This is how a key created on another machine (1Password/Vault shared) or by hand gets reused.
3. MINT     browser flow (unchanged) -> secret bytes.
After 1 or 2 (reuse): fan_out(secret, T minus stores that already hold a pointer) ; for already-held stores just verify.
After 3: record_key (below) then fan_out.
```

Notes:

- Reuse must **also deliver to every target store**, not only .env. Today it re-writes only the requested .env; same
  here, via fan-out of the secret we just read. That makes `get --to op` on a key previously only in Keychain a one-step
  "promote".
- `write_only` stores are never read sources. If the only copy of a key sits in a write-only store, it is unrecoverable
  by design; the recovery store prevents that situation.
- Project scoping: step 1 prefers a key whose pointers include a store scoped to _this_ `project_id`, but any active key
  for the site is still reusable (current behaviour), unless `reuse = "per-project"` in config (one key per project,
  which makes revoke blast radius small; label already embeds project name).
- `check_key` semantics unchanged. Failures from stores in step 1/2 (locked vault) are non-fatal: log
  `store op unavailable: run op signin`, continue down the list; mint only after all candidate sources were tried or
  declared unavailable. If a **ledger entry exists but every source was unavailable** (not "not found"), do NOT silently
  mint a duplicate: stop with a message naming the unavailable stores unless `--new` is passed. This avoids burning a
  second key on a site because 1Password was locked.

### 5.2 Recording and fan-out

```python
@dataclass
class StoreResult:
    store: str; ok: bool; pointer: Pointer | None; error_kind: str | None; message: str | None

def fan_out(entry_ctx: KeyCtx, secret: bytes, targets: list[Store], recovery: Store, cfgs: dict,
            *, timeout: float = 30.0) -> list[StoreResult]: ...
```

Ordering and failure handling for a **freshly minted key** (the dangerous case: the secret exists only in memory):

1. **Recovery store first, synchronously.** `recovery.store()`. If it fails: try the next recovery candidate (`keychain`
   -> `secret-tool` -> `localfile`); the final fallback is the encrypted/0600 local file `~/.keystand/recovery/<id>.key`
   (5.4). If _all_ fail, print an emergency one-time message to **stderr** only when stderr is a TTY ("could not store
   the key anywhere; it is at <path of 0600 temp file>") and write it to a 0600 tempfile in `~/.keystand/rescue/`; exit
   non-zero with code 75. The key is never dropped. (Today `record_key` raising after the site minted the key would lose
   it; this closes that hole.)
2. Write the **ledger entry** (with the recovery pointer) before touching other stores, so the key is tracked even if
   the process dies mid fan-out. Mark entry `status="active"`.
3. Remaining targets run **independently** (sequentially by default for deterministic output and because some prompt;
   `parallel = true` for non-interactive stores using a small `ThreadPoolExecutor`, each with a per-call timeout). Each
   success appends its pointer immediately (ledger write per store, under `ledger_lock`).
4. Failures never abort other stores and never delete anything already stored. Each failure is appended to
   `entry.pending` with `error_kind`, and the response carries it.
5. Exit/report: the HTTP response and CLI print a table `store / result / next step`. Exit code 0 only if all
   _requested_ stores succeeded; **3** if the key was minted and safe in the recovery store but at least one requested
   store failed (agents can distinguish "retry delivery" from "failed"); non-zero other values for total failure.
6. `keystand-py sync [<id>|--all]` retries `pending` (reads from recovery/any readable pointer, stores to the failed
   stores). `get` runs the same retry opportunistically when it reuses a key and `pending` is non-empty for a store in
   T.
7. Mismatch protection: after `store`, stores with `can_read` are verified with `read()` hashed against `ctx.sha256`
   where cheap (keychain, pass, vault, op); sets `Pointer.verified`. Skipped for stores with slow or interactive reads.

Never-lose invariant (testable): _after `get` returns or crashes at any point after the site minted the key, `keystand`
can produce the key from at least one readable store_. Crash between mint and recovery store is the only window: it is
minimised by doing the recovery store as the first action after `r["key"]` is received and by writing the rescue file as
a fallback.

Rollback policy: on partial failure we do **not** roll back successful stores (they are valid, the key is valid, the
user asked for them). For a failed `store` where the backend might have created a half item, the adapter's `store`
attempts its own cleanup and reports `kind="conflict"` if it cannot.

### 5.3 Revoke

Order: website first, then stores (matches current code, and avoids deleting a key you then cannot revoke because the
row-match needs it: `match` reads the key from Keychain).

```
1. needs the secret only for `match` (row identification). Read it from the first readable pointer (R preferred). If none readable:
   fall back to siteRecord.siteKeyId (already stored) as today.
2. website revoke (extension job). If d.revoked is False/failed -> STOP. Leave all pointers; status unchanged.
   (Optional --force-local: skip the site, delete pointers, mark "revoked-local": only with --yes and a loud warning.)
3. mark entry status="revoked" + revokedAt  (persisted before deletion; if we crash we know deletion is owed)
4. for ptr in entry.pointers (any order; recovery store LAST):
       res = store.delete(ptr)  ; deleted/absent -> remove pointer ; error/unreachable -> keep pointer, add to entry.cleanup
   Recovery store last so the secret stays readable during retries of the others.
5. report per store. `keystand-py sync --cleanup` retries remaining deletions. Entry stays in the ledger (metadata, no secret) as the audit record, like today.
```

Notes:

- Write-only stores (`gh-secret`, `wrangler`, `vercel`) delete by name; `absent` is success. Their `delete` is the whole
  point of fan-out revoke: dead key out of CI.
- `env` store: removes only the exact `VAR=` line whose value hashes to `ctx.sha256` (so we never delete a line the user
  has since changed), only when `project_id` matches and the file is reachable; otherwise pointer stays with
  `unreachable` and `keystand-py where --adopt` / a later run from that project completes it.
  `delete_on_revoke = "all" | "stores" | "none"` in policy; default `all`.
- Cloud secret managers with soft delete: default to scheduling deletion with the provider's recovery window (config),
  never `--force` unless configured. Report "scheduled".
- A dry run (`revoke --plan`) prints the site step and each pointer description from `describe()`.
- `--yes` still required for the website step (existing). Deleting local copies of an already dead key does not need
  extra confirmation.

### 5.4 Recovery store and the no-Keychain case

`recovery` defaults: macOS `keychain`; Linux `secret-tool` if a Secret Service is reachable; else `localfile`.
`localfile` store: `~/.keystand/recovery/<id>` chmod 600, directory 700, plain (documented as equivalent to a 0600 .env)
with an optional `age`/`gpg` wrapper if the user configures a recipient. It exists so Windows/headless/CI users are
never blocked and the invariant always holds. Keychain's `SAFE_RE` limitation is fixed by passing the secret as
hex/base64 (`-X` hex option exists on `add-generic-password`) rather than refusing; store a `keystand-enc: b64` marker
in the comment field so `read` decodes correctly and legacy raw items still read.

### 5.5 Rotate

`keystand-py rotate <id-or-site> [--to ...] [--keep-old-for 24h]`:

1. `get --new` equivalent: mint the new key (new ledger entry, `rotatedFrom: <old id>`), fan-out to the **same store set
   the old key had** (derived from old pointers, overridable), verify each pointer's read-back or status.
2. Only if the new key is stored in the recovery store and every non-pending store succeeded (and `check_key(new)` is
   not False): revoke the old key (5.3) after the grace period (`--keep-old-for`, default 0; a pending timer is just a
   ledger field `revokeAfter` processed by `keystand-py sync` or the helper's loop).
3. On partial delivery failure: keep the old key active, report, do not revoke. Rotation is the one flow where "old
   still works" is the safe state. `rotate` replaces values in place in stores that support versioned items (Vault kv
   v2, AWS, GCP, op) only via the new pointer (new item); old items are deleted by the old-key revoke. This keeps
   pointer semantics one-key-one-item.

## 6. Secret handling in-process

### 6.1 Rules

- The secret is `bytes` (`bytearray` where we want to zero afterwards) from the moment it leaves the extension result
  (`r["key"]` -> `secret = r["key"].strip().encode()`), never logged, never put in exception text, never in argv, never
  in env vars of child processes (except stores whose own auth token is env-based, e.g. `BWS_ACCESS_TOKEN`, which is
  _auth_, not the secret).
- The key must not appear in the HTTP response to the CLI or the job result persisted anywhere (already true: only
  `hint`).
- Python cannot reliably zero immutable `bytes`; accept that, keep lifetime short, use `bytearray` for the working
  buffer and `del`. Don't over-engineer: the real exposure is argv, files and logs.
- `repr` guard: wrap in a tiny class so accidental `print`/f-string/log can't leak:

```python
class Secret:
    __slots__ = ("_b",)
    def __init__(self, b: bytes): self._b = b
    def reveal(self) -> bytes: return self._b
    def __repr__(self): return "Secret(<redacted>)"
    __str__ = __repr__
    def __format__(self, spec): return "<redacted>"
    def __reduce__(self): raise TypeError("Secret is not serialisable")
```

`Store.store(ctx, secret: Secret, cfg)` takes `Secret` instead of raw bytes; adapters call `.reveal()` only when handing
to the runner. Decide in implementation; the doc keeps `bytes` in section 2 for brevity but `Secret` is the recommended
spelling (cheap, high value).

### 6.2 Subprocess runner

One helper, used by every CLI store. No shell, explicit timeout, stdin carries secrets, outputs captured and scrubbed.

```python
@dataclass
class Run:
    rc: int; out: bytes; err: bytes; timed_out: bool

def run_cli(argv: list[str], *, stdin: bytes | None = None, env: dict[str, str] | None = None,
            timeout: float = 20.0, secrets: tuple[bytes, ...] = (), cwd: Path | None = None,
            check: bool = False, extra_path: list[str] | None = None) -> Run:
    """
    - subprocess.run(argv, input=stdin, capture_output=True, shell=False, timeout=timeout, cwd=cwd,
                     env=_clean_env(env), stdin=DEVNULL if stdin is None, close_fds=True)
    - argv[0] resolved with shutil.which on a controlled PATH (the user's PATH + extra_path like /opt/homebrew/bin);
      an absolute path from config is allowed only from global config.
    - TimeoutExpired -> kill process group (start_new_session=True; os.killpg), return timed_out=True.
    - Every returned/raised string passes redact(…, secrets).
    - never invoked with a TTY unless caps.interactive, in which case stdin/tty inheritance is explicit (`tty=True`).
    - check=True raises StoreError(kind mapped from rc/stderr patterns: "locked", "denied", "not_found") with redacted stderr (truncated to 500 chars).
    """
def redact(text: str | bytes, secrets: tuple[bytes, ...]) -> str: ...
    # replaces each secret, its base64, hex, URL-encoded and shell-quoted forms, plus any token matching KEY_RE
    # that is at least 20 chars, with "<redacted>". Applied to stderr, exception messages, and anything logged.
def _clean_env(extra) -> dict: ...
    # start from os.environ, drop KEYSTAND_*; add extra; never add the secret.
```

### 6.3 Passing secrets: preference order per CLI

1. **stdin** (`vault kv put ... value=-`, `secret-tool store`, `pass insert -m`, `gh secret set`, `wrangler secret put`,
   `vercel env add`, `security -i`, `op item create -` with a JSON template, `gcloud --data-file=-`, `bw` via encoded
   JSON on stdin).
2. **Process substitution/temp file** 0600 in a 0700 dir on tmpfs where available, unlinked immediately, only if the CLI
   cannot read stdin (`az --file /dev/stdin` works on Linux/macOS; `aws file:///dev/stdin` likewise).
3. **argv**: last resort, gated by `allow_argv_secrets` (`bws`, `infisical`, `dotenvx`). Documented exposure to
   same-user `ps`.

JSON templates built for stdin (1Password, Bitwarden) contain the secret; they are bytes built in memory and passed to
stdin, never written to disk.

### 6.4 Errors and logging

- A single `log = logging.getLogger("keystand")` with a `RedactFilter` that scrubs known secrets registered for the
  duration of an operation (`with secrets_in_scope(secret): ...`).
- Debug mode `KEYSTAND_DEBUG=1` prints commands as `argv` with the secret positions replaced and never prints stdin.
- Test enforced: a canary secret string is passed through every store contract test with debug on, and the test asserts
  it appears in no captured stdout/stderr/log.

## 7. Single file vs package

Constraints: README/CLAUDE.md promise "one Python file, standard library only", dev-checkout ergonomics
(`./keystand-py serve`), tests load by path, extension and helper share nothing in code. Plan: PyPI publish is coming.

Recommendation: **move to a package now in a layout that still allows `./keystand-py` from a checkout, and ship the
single-file as a build artifact.** 20 stores in one 1700-line file will be unreviewable; the file is already ~1650
lines.

```
keystand/                        # repo root
  pyproject.toml               # name="keystand", requires-python=">=3.9", [project.scripts] keystand="keystand.cli:main"
  keystand                       # tiny launcher (checkout use): inserts ./src on sys.path, calls keystand.cli.main
  src/keystand/
    __init__.py                # __version__
    cli.py                     # argparse + commands (from main())
    server.py                  # Handler, JobBox, jobs/results (HTTP + profiles)
    ledger.py                  # load/save/migrate, entries, pointers
    recipes.py                 # lint, scrub, resolve (current ~L147-520, 786-835)
    feed.py                    # bundle, verify, ed25519 pure, pull
    flow.py                    # get/revoke/rotate orchestration, fan_out, reuse (NEW, calls stores)
    config.py                  # load/merge config, project_id
    secrets.py                 # Secret, redact, run_cli
    stores/
      __init__.py              # Store protocol, Caps, Pointer, registry, contract helpers
      env.py keychain.py secret_tool.py localfile.py          # always-bundled, no external CLI deps
      op.py bitwarden.py bws.py doppler.py infisical.py vault.py
      aws_sm.py gcp_sm.py azure_kv.py pass_.py keepassxc.py
      gh_secret.py wrangler.py vercel.py dotenvx.py authsome.py onecli.py
  tests/ ...
  tools/build_zipapp.py        # python -m zipapp -> dist/keystand (single executable file, stdlib-only, shebang)
```

- Python floor: the code uses `list[...]`/`X | None` in annotations; with `from __future__ import annotations` they work
  on 3.9 as long as not evaluated at runtime (dataclass fields are fine; avoid `match` and runtime `X | Y` in
  isinstance). Declare `>=3.9`, test 3.9 and 3.12 in CI. Declaring >=3.11 would allow `tomllib` but cuts off stock macOS
  python; the single-file promise targets exactly those users, so keep 3.9 unless that stance changes.
- Single-file continuity: `tools/build_zipapp.py` (or a simple concatenating build for `server/ledger/...` is fragile)
  produces `dist/keystand` via `zipapp` with the shebang `#!/usr/bin/env python3`. Release assets keep "download one
  file, chmod +x". `curl | sh` is not needed.
- `keystand` launcher in the repo root preserves `./keystand-py ...` in all docs/CI/canary scripts (`tools/canary.sh`),
  `ci.yml`'s `ast.parse(open('keystand'))` must change to compileall over `src/`.
- Test loader: `tests/_kg.py` currently loads the script by path and monkeypatches module globals (`HOME`, `LEDGER`).
  With modules, replace by `keystand.paths.home()` reading an env var `KEYSTAND_HOME` (default `~/.keystand`) per call;
  `fresh_home()` then just sets `KEYSTAND_HOME`. This is the one structural change that makes store tests clean (no
  globals to patch across 10 modules). Do this refactor first, behaviour-preserving.
- Sequencing to limit risk: (1) extract modules mechanically with tests green, (2) add `stores/` with `env` and
  `keychain` as the first two adapters reproducing today's behaviour exactly (golden tests from existing ones), (3)
  ledger v2 + migration, (4) config, (5) add stores one at a time against the contract suite.
- Third-party stores: entry point group `keystand.stores`; keep the built-ins in-tree. Optional extras in `pyproject`
  are unnecessary: stores shell out to CLIs, there are no Python dependencies. `cryptography` stays optional as today.

## 8. Testing strategy

### 8.1 Fake CLIs on PATH

Each CLI store is tested against a **fake executable** placed first on `PATH` in a temp dir. One generic fake script,
symlinked/copied under each CLI name, records what it received and emulates a tiny store:

```sh
#!/bin/sh
# tests/fakes/fakecli : behaves as $0's basename. State dir: $FAKE_STATE
name=$(basename "$0"); d="$FAKE_STATE/$name"; mkdir -p "$d"
n=$(ls "$d"/call.* 2>/dev/null | wc -l | tr -d ' ')
printf '%s\n' "$@" > "$d/call.$n.argv"           # argv recorded (tests assert the secret is NOT here)
cat > "$d/call.$n.stdin" 2>/dev/null || true       # stdin recorded (tests assert the secret IS here)
env | grep -v '^_=' > "$d/call.$n.env"
[ -f "$d/script" ] && . "$d/script"                # per-test behaviour: exit codes, canned stdout, state
exit "${FAKE_RC:-0}"
```

Better: a Python fake (`tests/fakes/fake_cli.py`, `#!/usr/bin/env python3`) driven by a JSON "scenario" file:
`{"on": ["secret","set"], "stdout": "...", "rc": 0, "sleep": 0, "stateful": {...}}`, so each store test declares the
exact argv shapes it expects and canned `list/get` JSON output, e.g. `op item list --format json`. A per-store **dialect
file** in `tests/fakes/<store>.json` encodes the real CLI's output formats (captured once from the real tool, secrets
replaced). Real-CLI smoke tests (`KEYSTAND_LIVE_TESTS=1`, opt-in, never CI default) run the same contract suite against
actual tools in a throwaway vault/namespace.

Fixture:

```python
class FakeCLIs:
    def __enter__(self): tmpdir with symlinks to fake_cli.py for each name; PATH = tmpdir + original; FAKE_STATE=tmp
    def calls(self, name) -> list[Call]       # .argv .stdin .env
    def script(self, name, scenarios)
```

### 8.2 Contract tests every store must pass (`tests/test_store_contract.py`, parametrised over `STORES`)

Given a store class, its fake dialect and a config, the suite asserts:

1. `status()` is fast, never raises, returns `available=False` with a `fix` when the CLI is missing (fake absent from
   PATH) and when it is locked (fake returns the locked message/rc).
2. `store()` returns a `Pointer` with `store == name`, JSON round-trips, **contains no secret and no filesystem path**
   (assert canary not in `json.dumps(asdict(ptr))` and no `/Users/`, tmp dir string).
3. The canary secret is **in stdin** of the CLI call and **not in argv or env** (unless caps.argv_secret and policy
   allows, then test asserts refusal by default).
4. `store()` twice is idempotent (one item, updated).
5. If `caps.can_read`: `read(ptr)` returns the exact bytes, including bytes with `+ / = " ' $ \` newline-less specials
   and a 300-char value (SAFE_RE regression).
6. If `caps.can_find`: `find()` locates the item with no pointer and returns an equal pointer; returns `[]` for an
   unknown site.
7. `delete(ptr)` then `read/find` -> not found; `delete` again returns `absent`, not an error.
8. Error mapping: locked / denied / not found / timeout (fake sleeps beyond `timeout`) produce the right
   `StoreError.kind`, and `timed_out` kills the child (assert no stray process).
9. Redaction: with debug logging on, the canary appears in no log record, exception string or stderr output.
10. `write_only` stores: `read`/`find` raise `NotSupported`; flags consistent with `Caps` (a consistency test over every
    registered store).
11. `describe(ptr)` contains no secret and no path.
12. Never invokes a shell (patch `subprocess.run` wrapper to assert `shell is False`; lint test greps `shell=True` in
    `src/keystand/stores/`).

### 8.3 Flow tests (using in-memory `FakeStore` classes, no CLIs)

- `get` reuse order: ledger pointer hit in target store; ledger hit only in recovery store; find-adopt from a store with
  no ledger entry; check_key False invalidates and falls through; all sources unavailable + ledger entry exists -> no
  mint unless `--new`.
- Fan-out partial failure: stores A ok, B raises locked, C ok -> key in recovery + A + C, `pending=[B]`, exit code 3, B
  retried by `sync`.
- Recovery failure chain: keychain fails -> localfile used; all fail -> rescue file written 0600, nonzero exit, key not
  printed.
- Crash simulation: raise after mint before store writes -> assert key obtainable (monkeypatch `fan_out` to raise
  `KeyboardInterrupt` after recovery).
- Revoke: site fails -> no deletions; site ok -> every pointer deleted, one failing store stays in `cleanup`; env store
  refuses to delete a line whose hash changed; unreachable project -> pointer retained.
- Rotate: new stored everywhere before old revoked; partial failure keeps old.
- Ledger migration: v1 fixture -> v2, keychain pointer adopted, backup written, idempotent on second run, no paths in
  output (`assert "/" not in loc` for env pointers).
- Config: precedence matrix (CLI > env > project > global site > global default > built-in); project file cannot enable
  un-allowed stores or endpoints; `--to` with inline overrides.
- Existing tests keep running unchanged through the `env`+`keychain` adapters (regression guard that default behaviour
  is byte-identical).
- Keychain tests use the fake `security` on PATH, never the real Keychain (today's tests avoid it implicitly via HOME
  isolation; the real `security` would still hit the login keychain).

## 9. Which stores need the helper / extension, and which are pure CLI

The extension (browser) is only for **minting and site-side revoke**. No store needs the extension. The question is
whether a store can run from the CLI process or must run in the long-lived helper.

Today the HTTP helper process does mint-result handling, so `record_key` + `use_key` run **inside the helper** (the key
comes back from the extension to the helper, never to the CLI). That has consequences:

- **Helper-side execution** (the helper is the process that receives the secret): all stores run in the helper's
  process. The helper is started by the user in a terminal (`keystand-py serve`), so it inherits that terminal's
  environment, cwd and tty, which is _not_ the agent's project environment.
  - Env-dependent auth: `op` (biometric/desktop app integration or `OP_SERVICE_ACCOUNT_TOKEN`), `bw` (`BW_SESSION`),
    `bws` (`BWS_ACCESS_TOKEN`), `vault` (`VAULT_ADDR`/token helper), `aws/gcloud/az` (profiles, SSO), `doppler`,
    `infisical`, `gh`, `wrangler`, `vercel` (all use login files under `$HOME`, fine). A store whose auth lives in the
    _agent's_ shell env will not work from the helper.
- **Therefore the architecture should let the CLI process, not the helper, run the stores:** the helper returns the
  secret to the CLI over the localhost connection **only when it will be delivered to stores** ... this breaks the
  invariant "the key is never returned to the caller". Alternatives:
  1. **Keep stores in the helper** (default; preserves the invariant). Per-store `env_passthrough`: the CLI sends the
     _names and values of non-secret auth env vars_ declared by the chosen stores (`VAULT_ADDR`, `AWS_PROFILE`,
     `OP_ACCOUNT`, `BW_SESSION`...) with the `get` request; the helper applies them to the store subprocess only.
     `BW_SESSION`, `BWS_ACCESS_TOKEN`, `OP_SERVICE_ACCOUNT_TOKEN`, `VAULT_TOKEN` are credentials; sending them over
     loopback to a helper that already holds all keys is acceptable but must be explicit:
     `stores.<name>.forward_env = ["BW_SESSION"]` in global config, never from project config.
  2. Cwd-dependent stores (`env`, `dotenvx`, `gh-secret` repo inference, `vercel`/`wrangler` project link) get
     `project_root` from the request (already how `--env` works: the CLI sends an absolute path); the helper runs the
     subprocess with `cwd=project_root`.
  3. A one-shot, same-user **unix-socket handoff** (CLI opens a pipe, helper writes the secret to the CLI's own store
     runner) is a later option if env forwarding proves too clunky: it would break "key never reaches the agent's
     process" because the CLI is the agent's child. Not recommended.
- **Interactive stores** (`keepassxc-cli` password prompt, `op`/`bw` unlock prompts, Keychain GUI prompts, `gcloud`
  reauth): cannot prompt from the daemon. `status()` marks them `ready=False` with a `fix` command; `get` pre-flight
  (run in the CLI process, safe to prompt there) can `unlock` and forward the resulting session token. For Keychain the
  helper already works because `security` uses the login keychain without a prompt for the creating app;
  third-party-created items may prompt.
- **Pure CLI, no helper needed** (work from the `keystand` command with no server): `where`, `list`, `stores`, `doctor`,
  `sync`, `rotate` planning, `stores status`, and `read`-based **reuse** when no minting is needed (`get` could skip the
  helper entirely if a working key is found in a readable store, running `check_key` itself; then the helper is only
  needed when we must mint). This is a worthwhile optimisation: reuse works even if Chrome/helper is down, and stores
  run in the caller's env (op, vault, aws just work). Delivery of a _reused_ key to stores still never prints the key.
  Only the _mint_ path needs the helper+extension.
  - Caveat: in this mode the secret is read in the agent's CLI process (its own child), not printed. Same trust boundary
    as `op read` by the user; the key still never enters stdout.
- **Stores that are inherently consumer-side and scoped** (`env`, `dotenvx`, `gh-secret`, `wrangler`, `vercel`) need
  `project_root`/repo context only, no helper beyond the mint path.
- **Not applicable / needs a different integration:** `authsome` and `onecli` may be daemon or gateway based; treat as
  CLI/HTTP adapters, verify they expose a stable non-interactive write API before committing. `keepassxc` needs the DB
  path and key file in config and a password source (`passwordCommand`), so ships last.

Recommendation: mint path in helper with `forward_env` for auth variables; reuse/list/sync/delete paths runnable in the
CLI process; both go through the same `flow.py` functions, which take an `Executor` abstraction so tests inject fakes.

## 10. Phasing

| Phase | Deliverable                                                                                                                                                                                                                      | Stores                                                                                  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 0     | Package split, `KEYSTAND_HOME`, test loader refactor; no behaviour change                                                                                                                                                        | n/a                                                                                     |
| 1     | Store interface, registry, `run_cli`, `Secret`/redact, ledger v2 + migration, `localfile`/`keychain`/`env` adapters (parity), `fan_out`, revoke deletes pointers, `keystand-py stores`/`sync`, contract suite + fake CLI harness | env, keychain, localfile                                                                |
| 2     | Config (global/project, `--to`), reuse lookup order incl. find/adopt, pass-through of `forward_env`, exit code 3 semantics                                                                                                       | + secret-tool, pass                                                                     |
| 3     | Popular managers                                                                                                                                                                                                                 | op, bw, bws, doppler, infisical, vault                                                  |
| 4     | CI/deploy consumers (write-only)                                                                                                                                                                                                 | gh-secret, wrangler, vercel, dotenvx                                                    |
| 5     | Cloud + niche                                                                                                                                                                                                                    | aws-sm, gcp-sm, azure-kv, keepassxc, authsome, onecli; entry-point plugin API; `rotate` |

## 11. Open questions for the maintainer

1. Python floor: 3.9 (stock macOS, JSON config) or 3.11 (tomllib, simpler typing)? This doc assumes 3.9.
2. Do we accept the helper receiving forwarded auth env vars (`forward_env`)? If not, 1Password/Vault/AWS only work via
   the reuse path in the CLI process, not at mint time. Alternative: mint stores only to recovery store, then the CLI
   process (not helper) runs `keystand-py sync` to push to other stores: key stays out of the CLI's memory until sync
   reads it from Keychain, which is equivalent to reuse.
3. Is `localfile` as final recovery acceptable (0600 plaintext)? Equivalent to today's .env, but a second plaintext
   copy.
4. Should revoke delete .env lines by default (`delete_on_revoke=all`)? It changes behaviour the README does not promise
   today.
5. One key per project (`reuse="per-project"`) as the default once stores like gh/vercel exist? Smaller blast radius,
   more keys on sites with key limits.
