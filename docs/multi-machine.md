# Several machines: the key and its facts travel together in the vault

Status: design, not built (2026-12-06).

## The problem

Keystand runs where Chrome is (your laptop). Other machines (a second computer, a VM, a dev container, a cloud agent)
get the key through a vault (`op run`, `doppler run`, …), but only the value arrives. Which site and account it
belongs to, its name on the site, when it expires, where else it was delivered and who can rotate it all stay in the
laptop's ledger. On the VM, `OPENAI_API_KEY` is just a string.

## The decision

**Moving secrets between machines is the vault's job, not Keystand's.** Keystand never builds its own transport
(no relay, no remote delivery of key values). Instead:

1. **The facts travel with the key.** Every time Keystand writes a key to a vault, it writes the key's ledger facts
   into the same vault item. The ledger holds no secrets by design, so this adds nothing sensitive that the vault
   isn't already protecting.
2. **Every change updates the vault.** Rotate, revoke, expiry, a rename (`keystand label`), a failed check: whatever
   changes the ledger row also rewrites the facts in every vault item that holds that key.
3. **Any machine can read them.** On a machine without a browser, `keystand list` and `keystand check` work from the
   vault, read-only. Minting, rotating and revoking still need the machine with Chrome, because they act on the site.

## What goes in the vault item

The same fields on every store that can hold them, under a `keystand` namespace:

| Field | Example | Source |
|---|---|---|
| `keystand_id` | `ks_…` | ledger id (already written today as the marker) |
| `keystand_site`, `keystand_account` | `groq`, `Personal` | ledger |
| `keystand_label` | `keystand-recipe-bot` | the name on the site |
| `keystand_created`, `keystand_expires` | `2026-12-06`, `2027-03-06` | ledger |
| `keystand_state` | `live` / `expiring` / `invalid` / `revoked` | ledger |
| `keystand_perms` | `read-only` | ledger (as recorded, never verified) |
| `keystand_origin` | `minted` / `discovered` / `imported` | ledger |
| `keystand_delivered` | `env:recipe-bot, gh-secret:indraneelk/recipe-bot` | store kinds and names only, **never file paths** |
| `keystand_home` | `laptop (Chrome: Work)` | a label the user chose, so other machines know where to rotate |
| `keystand_source` | `site` / `discovered` / `imported` / `pasted` | how the key first entered Keystand (see below) |
| `keystand_made_on` | `laptop` | the machine that first got it, by its label |
| `keystand_history` | `2026-12-06 minted on laptop from console.groq.com; 2026-12-08 adopted on desktop from op; …` | the last 10 events, one line each (see below) |
| `keystand_updated` | ISO time | last write by Keystand |

Never written: the masked hint, the sha256, the fingerprint, the site row identity (`siteRecord`), file paths. The
row identity stays only in the home ledger: it is what makes a revoke safe, and only the machine with the browser
revokes.

## Where each key, and each copy, came from

Two questions, kept apart:

1. **Where the key came from** (`keystand_source`, the same on every machine):
   - `site`: Keystand created it on the site, through the browser (a mint);
   - `discovered`: it already existed on the site and Keystand found it (`discover`); a key the user made;
   - `imported`: the user gave Keystand an existing value (`import`);
   - `pasted`: a "finish by hand" paste after a run that stopped at or after the create click.
2. **How this machine got its copy** (a new ledger field `via`, per machine, local only):
   - `site`: this machine ran the mint or discover itself, in its own Chrome;
   - `vault:<store>`: adopted from a vault item another machine wrote (e.g. `vault:op`), with that machine's label;
   - `env` / `keychain`: adopted from a local file or store already on this machine;
   - `import` / `paste`: the user handed it over on this machine.

`list` shows both, for example `groq · made on laptop from the site · this copy from 1Password`. A copy that arrived
through a vault can be listed, checked and used, but only the home machine (`via: site`) can revoke it, because only
the home ledger knows the site row. Making another machine the home is explicit: `keystand home set <id>` on a
machine with Chrome, after `match` pins the row on the site.

**History** (`keystand_history` in the vault, the full list in each machine's ledger): one line per event, with date,
machine label and what happened:

```
2026-12-06  laptop   minted from console.groq.com (account Personal) → .env, Keychain, op
2026-12-08  desktop  adopted from op
2026-12-20  laptop   check: still working
2027-02-27  laptop   expiring in 7 days
2027-03-01  laptop   rotated → new key ks_…; old key revoked on the site
2027-03-01  desktop  updated from op (new key)
```

Events: minted, discovered, imported, pasted, adopted (from where), delivered (store kinds), checked (state change
only), expiring, rotated (old → new id), revoked, home moved, label renamed. No values, hints, hashes, paths or page
text. The vault copy keeps the last 10 events; the ledger keeps all of them.

When the machine changes (a new laptop, or the home moves), nothing is lost: the new machine adopts from the vault,
gets the source, the original machine and the history, and adds its own `adopted` line.

## Store by store

| Stores | Where the facts go | Notes |
|---|---|---|
| `op` | item fields in a "Keystand" section, plus the existing tag | readable by `op item get` |
| `bw` | custom fields (already used for the marker) | |
| `pass` | metadata lines 2+ (already used) | |
| `vault` (KV v2) | `custom_metadata` | survives value versions |
| `infisical` | `secretMetadata` (already used for the marker) | |
| `aws-sm` | tags (`keystand:*`) | tag values ≤ 256 chars |
| `gcp-sm` | labels | lowercase, ≤ 63 chars: dates as `2026-12-06`, no free text |
| `doppler` | a companion secret `KEYSTAND_META__<VAR>` holding the JSON | Doppler secrets carry no metadata; the companion is plain facts, no value |
| `gh-secret`, `vercel`, `wrangler`, `fly`, other write-only | nothing | can't be read back; these machines see only the value. Pair them with a readable vault if the facts matter there |
| `env`, `keychain`, `secret-tool` | unchanged | local to one machine |

## Behaviour

- **Mint / adopt:** write the value and the facts in one store write where the store allows it; else value first,
  then facts (a missing facts write goes to `pending` for `sync`, like a failed delivery).
- **Rotate:** the new key's value and facts replace the old in every pointer; the old key's facts are rewritten as
  `revoked` (or `rotating` until the site revoke succeeds) in any item that still holds it.
- **Revoke:** the site first (unchanged), then every pointer is deleted as today. Where an item is kept, for
  example a write-only store Keystand can't delete from, its facts say `revoked`.
- **Check / expiry:** a state change (`expiring`, `invalid` after the two-strike rule) updates `keystand_state`
  everywhere.
- **Label rename:** updates `keystand_label` (the name the site shows stays the label at creation; recorded
  separately if renamed locally).
- **A second machine with Chrome:** before minting, `get` already adopts a Keystand-marked item in a readable store.
  With the facts there, it adopts the key **with its history** instead of minting a duplicate, and records the other
  machine as `keystand_home` unless the user moves it.
- **A new laptop:** `keystand adopt --from op` rebuilds the ledger rows from the vault facts (without the row
  identity, so those keys can't be revoked from the new laptop until `match` pins the row on the site again).

## On a machine without a browser

- `keystand list` reads the facts from the vaults configured on that machine and shows the same table as the home
  machine, marked "read from 1Password".
- `keystand check <site>` tests the key (the value is available there) and, if the state changed, writes it back.
- `keystand rotate` / `revoke` explain where to run them: "Rotate this on laptop (Chrome: Work)". A later, separate
  feature may let the machine *ask* the home machine (approved in the browser, key delivered to the vault, never to
  the requester); see `docs/open-questions.md`.

## Rules

- The facts never include a secret, a hint, a hash or a path (same rule as the ledger: it must not be a map to
  secrets).
- Only Keystand-marked items are rewritten, and only when the marker id matches the ledger id.
- Facts are written only to stores the user chose for that key; Keystand never creates a vault item just to hold
  facts.
- Facts read from a vault are data: they can fill in a list or start an adopt, but never authorise a revoke on
  their own (revoke still needs the home ledger's row identity, or a human `match`).

## Build order

1. A `facts(ledger_row)` serialiser shared by both builds, plus per-store writers (start with `op`, `bw`, `vault`,
   `infisical`; then `aws-sm`, `gcp-sm`, `doppler` companion).
2. Write facts on mint, adopt, rotate, revoke, label and state change; failures to `pending`.
3. `list` and `check` from vault facts on a machine with no ledger rows for that key.
4. `adopt --from <store>` to rebuild a ledger.
5. Tests: no secret, hint, hash or path ever appears in facts (allowlist test); facts never authorise a revoke;
   rotate updates every pointer's facts.
