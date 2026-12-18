# Several machines: the key and its facts travel together in the vault

Status: built (2026-12-06), all seven build steps, with tests. Agreed 2026-12-06 after a two-sided review
(vault-as-record vs ledger-as-authority); this is the hybrid both sides converged on. How it is built: "As built" below.

## The problem

Keystand runs where Chrome is. Other machines (a second computer, a VM, a dev container, a cloud agent) get the key
through a vault (`op run`, `doppler run`, …), but only the value arrives: which site and account it belongs to, its name
on the site, when it expires, where else it went and how to rotate it stay in one machine's ledger.

## The flow

1. **Moving secrets between machines is the vault's job.** Keystand builds no transport, relay or remote delivery of key
   values, ever.
2. **Each machine's ledger is authoritative for its own actions.** Nothing read from a vault ever authorises a revoke on
   its own.
3. **The vault carries the key's facts and history** next to the value, rewritten on every change, so every machine can
   list, check and reuse the key, and a new machine starts with full knowledge.
4. **A `minting` marker** goes into the vault before a mint, so two machines never create the same key at once.
5. **Any machine with Chrome can rotate or revoke**, after one human tap confirming the row on the site (a fresh
   `match`, helped by the site key id from the vault). Every in-page revoke check still runs. There is no "home machine"
   to manage; the last machine that verified the row is recorded in the history.
6. **No vault (`.env` only):** machines don't know about each other. `keystand facts export` / `import` copies the
   history (facts only, never values) by hand.

## What goes in the vault item

| Field                                  | Example                                                  | Notes                                                    |
| -------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------- |
| `keystand_id`                          | `ks_…`                                                   | the ledger id; already written today as the marker       |
| `keystand_site`, `keystand_account`    | `groq`, `Personal`                                       | reuse only matches the same account                      |
| `keystand_label`                       | `keystand-recipe-bot`                                    | the name on the site                                     |
| `keystand_site_key_id`                 | the site's own id for the key, if it has one             | **a hint for `match`, never consent to revoke**          |
| `keystand_created`, `keystand_expires` | `2026-12-06`, `2027-03-06`                               |                                                          |
| `keystand_state`                       | `live` / `expiring` / `invalid` / `rotating` / `revoked` |                                                          |
| `keystand_perms`                       | `read-only`                                              | as recorded, never verified                              |
| `keystand_source`                      | `site` / `discovered` / `imported` / `pasted`            | how the key first entered Keystand                       |
| `keystand_made_on`                     | `laptop`                                                 | machine label the user chose                             |
| `keystand_delivered`                   | `env:recipe-bot, gh-secret:indraneelk/recipe-bot`        | store kinds and names only, never paths                  |
| `keystand_minting`                     | `laptop 2026-12-06T10:02Z`                               | set before a mint, cleared after; stale after 10 minutes |
| `keystand_history`                     | last 10 events, one line each                            | see below                                                |
| `keystand_updated`                     | ISO time                                                 | older writes are ignored (anti-rollback)                 |

**Never in the vault:** the masked display or hint (cloud secret managers copy metadata into audit logs, and it is part
of a real key), the sha256 or fingerprint, the full row identity (`siteRecord`), file paths, page text. The masked
display stays in the local ledger only, as CLAUDE.md requires.

## Where each copy came from

- `keystand_source` (shared): how the key first entered Keystand.
- `via` (local ledger field, per machine): how _this_ machine got its copy: `site` (its own Chrome ran the mint or
  discover), `vault:<store>` (adopted from a vault item, with the machine that wrote it), `env` / `keychain` (found
  locally), `import` / `paste` (handed over by the user).

`list` shows both: `groq · made on laptop from the site · this copy from 1Password`.

**History**, one line per event (the vault keeps the last 10, the ledger all):

```
2026-12-06  laptop   minted from console.groq.com (account Personal) → .env, Keychain, op
2026-12-08  desktop  adopted from op
2027-02-27  laptop   expiring in 7 days
2027-03-01  desktop  row confirmed on the site; rotated → ks_…; old key revoked on the site
2027-03-01  laptop   updated from op (new key)
```

Events: minted, discovered, imported, pasted, adopted, delivered, state changed, expiring, row confirmed, rotated,
revoked, label renamed. No values, hints, hashes, paths or page text.

## Two computers with Chrome

| Situation                                                  | What happens                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The laptop made the key; `get` on the desktop              | The desktop finds the item and its facts in the vault and reuses it (adopt). No second key on the site.                                                                                                                                         |
| Both run `get` at the same moment                          | The first writes `keystand_minting`; the second sees it and waits for that key (`needs_human` if it doesn't arrive).                                                                                                                            |
| Rotate or revoke on the desktop, for a key the laptop made | The desktop opens the keys page in its own Chrome, finds the row with the site key id and label, asks for one tap to confirm, then runs the normal checks and updates the vault. The laptop picks up the change from the vault on its next run. |
| Each computer signed in to a different account             | Facts include the account; each reuses only keys of its own account (`--account` to choose).                                                                                                                                                    |
| The laptop dies                                            | The desktop already has every fact; revoking needs the one-tap confirmation per key.                                                                                                                                                            |
| No shared vault                                            | Each computer mints its own key the first time (two Keystand keys on the site, each tracked locally). Labels can carry the machine name to tell rows apart.                                                                                     |

Each computer runs its own helper and its own `keystand setup` / Connect. Once the extension is on the Chrome Web Store,
Chrome sync installs it on every computer of that profile.

## Machines without a browser

- `keystand list` reads facts from the configured vaults and shows the same table as a Chrome machine, marked "read from
  1Password".
- `keystand check <site>` tests the key (the value is there) and writes a state change back.
- `rotate` / `revoke` explain they need a machine with Chrome. A later feature may let the machine ask one (approved in
  the browser, key delivered to the vault, never to the requester).

## Store by store

| Stores                                                     | Where the facts go                                                                                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `op`                                                       | item fields in a "Keystand" section, plus the existing tag                                                                                                             |
| `bw`                                                       | custom fields (already used for the marker)                                                                                                                            |
| `pass`                                                     | metadata lines 2+                                                                                                                                                      |
| `vault` (KV v2)                                            | `custom_metadata`                                                                                                                                                      |
| `infisical`                                                | `secretMetadata`                                                                                                                                                       |
| `aws-sm`                                                   | tags (`keystand:*`, values ≤ 256 chars)                                                                                                                                |
| `gcp-sm`                                                   | labels (lowercase, ≤ 63 chars: ids, dates and states only; no history)                                                                                                 |
| `doppler`                                                  | nothing; like the write-only stores, its pointers stay in the ledger of the machine that delivered                                                                     |
| `gh-secret`, `vercel`, `wrangler`, `fly`, other write-only | nothing; their pointers stay in the ledger of the machine that delivered, which updates them on rotate and revoke. `list` marks keys held only there as single-machine |
| `env`, `keychain`, `secret-tool`                           | unchanged; local to one machine                                                                                                                                        |

## Behaviour

- **Mint:** set `keystand_minting`, mint, write value and facts (one write where the store allows), clear the marker. A
  failed facts write goes to `pending` for `sync`, like a failed delivery.
- **Rotate:** the new key's value and facts replace the old in every pointer; the old key's facts read `rotating` until
  the site revoke succeeds, then `revoked`.
- **Revoke:** the site first (unchanged), then every pointer. Where an item stays (a write-only store), its facts say
  `revoked`.
- **Check / expiry / rename:** update `keystand_state`, `keystand_label` and the history everywhere.
- **A new laptop:** `keystand adopt --from op` rebuilds ledger rows from the facts, with no row identity; the first
  rotate or revoke of each key asks for the one-tap confirmation.

## Rules

- Facts never include a secret, hint, masked display, hash, row identity or path; an allowlist test enforces it.
- Only Keystand-marked items with a matching id are rewritten. Facts go only to stores the user chose for that key.
- Facts are data: they fill a list or start an adopt; `keystand_site_key_id` only helps find the row. A revoke always
  needs this machine's verified row identity, from its own mint or from a human-confirmed `match`.
- One revoke at a time per machine (unchanged). Across machines, the human tap and the in-page checks are the guard; a
  row already gone counts as revoked, never as an error to retry.

## Build order

1. Facts serialiser (both builds) with the allowlist test; writers for `op`, `bw`, `vault`, `infisical`.
2. Write facts on mint, adopt, rotate, revoke, rename and state change.
3. `list` and `check` from facts on machines without the key in their ledger.
4. `adopt --from <store>`.
5. The `keystand_minting` marker.
6. One-tap `match` from the vault hint, then rotate/revoke from any Chrome machine.
7. `facts export` / `import`; `aws-sm`, `gcp-sm` and Doppler companion writers.

Each step: built (2026-12-06).

## As built

`src/core/facts.ts` (pure: `tests/deno/facts_test.ts`), `src/helper/multi.ts`, `src/helper/flow.ts` and the adapters in
`src/helper/stores/` (`tests/deno/facts_stores_test.ts`, `tests/deno/multi_machine_test.ts`). The file commands are
`facts export|import <file>` (`ledger export|import` is the SQLite <-> ledger.json sync); the file's schema is
`keystand.facts-export/1`, and files written as `keystand.ledger-export/1` before the rename are still read. The default
machine label is the short hostname (the helper and CLI profiles allow `--allow-sys=hostname` for this); `machine_label`
overrides it.

- **Facts** (`src/core/facts.ts`): `build(entry)` computes each `keystand_*` field from one named ledger field and
  validates it (allowlist; key-like or path-like values are dropped); `parse(raw)` validates what a store gives back and
  drops the rest. `keystand_label` is the ledger label (a rename updates it). Tests: `tests/deno/facts_test.ts` (the
  allowlist test runs a row carrying a fake key in every field it could leak through).
- **Writers**: each adapter's `write_facts` rewrites only an item with the Keystand marker, the ledger id and the value
  hash (`refused` otherwise, never retried). op/bw/pass/vault/infisical write facts in the same create as the value;
  aws-sm/gcp-sm/doppler right after it. Details per store: [stores.md](stores.md#key-facts-several-machines).
- **When**: mint/import/paste (event minted/imported/pasted), adopt (adopted), a delivery to a new place (the
  `delivered` list), `label` (label renamed), `check` when the state changes (state changed / expiring), `rotate` (old
  key: rotated, state rotating), revoke (every item says revoked before the copies are deleted). A failed write is a
  pending `{"op": "facts"}` that `sync` retries.
- **Ledger**: `madeOn` (machine label: global config `machine_label`, else the short hostname), `via` (this copy:
  `site`, `vault:<store>`, `keychain`, `import`, `paste`), `history` (every event; vaults get the last 10),
  `sharedSource`, `siteKeyIdHint` (from a vault: pre-selects a row for `match --pick`, never a row identity).
- **Minting marker**: a per-site item `keystand/<site>/000000000000` (holds a placeholder, never a key) in each target
  vault that names items `keystand/<site>/<id>` (op, bw, pass, vault, aws-sm, gcp-sm; not infisical or doppler, which
  name secrets after the env var). Set before the mint, removed after (aws-sm: its field cleared, since a deleted name
  stays reserved). Another machine's marker younger than 10 minutes: `needs_human` (`action: "minting_elsewhere"`). Best
  effort: a vault that can't be written doesn't block the mint.
- **Reuse/adopt from a vault**: `get` adopts an item only when its facts don't say revoked/rotating/invalid and, with
  `--account`, only that account's. `adopt --from <store>` rebuilds rows without a `siteRecord`; `list` and `check`
  show/check keys known only from facts. Rows from a vault (or a facts import) need one `match <id> --pick` by a human
  at a terminal before rotate/revoke (`needs_human`, `reason: "confirm_row"`); the pick is strong at most.
- **Left out on purpose**: a vault-only `check` never writes `invalid` (two answers 10+ minutes apart need state this
  machine doesn't keep for an untracked key; adopt it). Doppler has no `find_all`, so `list`/`adopt --from` can't
  enumerate it. Infisical and Doppler carry no minting marker (see above).

Considered and not taken: storing the full row identity in the vault (makes whoever can edit the item part of revoke's
trust base, and puts a masked key fragment into cloud audit logs); signing a row pin with a per-user key (key management
for little gain while a human tap confirms every cross-machine revoke); version numbers with compare-and-swap writes
(unneeded once the vault never authorises an action).
