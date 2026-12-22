# Two-part keys

Some sites give a credential in two parts that only work together: Mux (token id + token secret), Twilio (account SID +
auth token), Cloudinary, Algolia. An app needs both, in two env vars. This page says how Keystand handles them.

A recipe with no `keyParts` is a one-value recipe. Nothing on this page runs for it.

## The recipe

```json
"envVar": "MUX_TOKEN_SECRET",
"keyParts": [
  { "name": "id", "envVar": "MUX_TOKEN_ID", "near": "Access Token ID", "match": "[0-9a-f-]+" },
  { "name": "secret", "envVar": "MUX_TOKEN_SECRET" }
],
"check": { "url": "https://api.mux.com/video/v1/assets", "value": "Basic {b64({part:id}:{key})}" }
```

- Exactly two parts, the `id` and then the `secret`.
- **The secret is the key.** The recipe's `envVar` names it, the `readKey` step reads it, and the ledger row, `check`,
  `revoke` and `rotate` are about it, as for any key.
- **The id rides beside it.** It is read from the same created-key dialog, by one CSS `selector` (the element's value,
  else its text) or by the label words `near` it (a field's label, aria-label, placeholder, name or id; else the token
  after those words in the page text). `match` is an optional regex the whole value must fit. One value or none: two
  different candidates are not guessed between. A value that was on the page before the create click (another key's id
  in the list) is never taken, unless the id part says `"shownBefore": true`: an id the account has had all along
  (Twilio's account SID).
- An id is 8 to 128 letters, digits, `.`, `-` and `_`. Nothing else, so it can't change a header it is put into.
- The id's `envVar` ends in `_ID`, `_SID`, `_KEY`, `_TOKEN` or `_SECRET` (`MUX_TOKEN_ID`, `TWILIO_ACCOUNT_SID`); the
  secret's is named as any key's is.
- `{part:id}` may sit only in `check.value` (inside `{b64(...)}` too). The secret is `{key}`, as always.
- The same top-level field in all three layouts (flat, `v2/`, `phases/`).
- Not with `oneKey`, `regenerate`, `kind: "api"`, `readKey.existing`, `readKey.from: "response"` or
  `readKey.reveal.scope: "row"`. Lint refuses those.

## What happens on a get

1. Before anything is made, the helper refuses if `keyParts` is malformed, if the browser is the Keystand extension
   (only the Playwright runner reads both parts), if a target store is not `.env` or the recovery store (Keychain,
   Credential Manager, Secret Service), or if the id's variable name already holds someone else's value.
2. The runner presses create once. In the `readKey` step it reads the id first, then the secret: the one new key-like
   string that is not the id. If the id never shows, the run fails after the create click and is never retried.
3. Both values come back on the runner's pipe (`key`, `parts.id`) and become `Secret`s in the helper.
4. For each store, the secret is written, then the id. If the id can't be written there, the secret copy that call just
   wrote is deleted again (ours only: by marker and id, or the `.env` line that still hashes to this key) and the store
   is reported as pending. A store never holds half a key.
5. If nothing readable took the pair, both go to the recovery store as temporary copies, as one value does today.

A secret that is base64 (Mux: `+` and `/` in it) is accepted for a two-part recipe only. The one-value key shape is
unchanged.

## What is stored where

| Place    | Secret                                        | Id                                                      |
| -------- | --------------------------------------------- | ------------------------------------------------------- |
| `.env`   | `MUX_TOKEN_SECRET=...`                        | `MUX_TOKEN_ID=...`                                      |
| Keychain | item `<site>:<key id>`, marker and id as ever | its own item `<site>_id:<part id>`, its own marker + id |
| Ledger   | the row, as for any key                       | `parts: 2` and `idPart: {var, id, sha256, pointers}`    |

The id's item id is the first 12 hex of its own hash, as a key's is. The site name `<site>_id` can't be a recipe's site
(no underscore there), so no reuse, adopt or search for the site's keys ever finds the id as if it were a key.

The ledger never holds the id's value. It holds the id's hash, as it holds the key's, so a `.env` line can be deleted
only while it still holds our value. The runner's report is cleaned of the id before the helper keeps any of it: row
text, row ids, a list URL, and the site key id if it is the same string.

## Check, revoke, rotate

- **Check.** The helper reads the secret and the id from the stores (each verified by its hash) and fills `check.value`.
  Nothing is sent when either is missing, or when the URL is off the recipe's domains as the ceiling caps them. A check
  that uses `{part:id}` never goes to the extension: its host must be one the helper may call (`CHECK_HOSTS`).
- **Revoke.** Unchanged on the site: one row, one press. Afterwards every stored copy of the secret goes, then every
  stored copy of the id, each by its own marker and id. An id two live keys share (one account id, two tokens) is kept
  until the last of them is revoked.
- **Rotate.** `keystand rotate` refuses a two-part key before anything is made (its own mint and delivery carry one
  value, and a new secret beside the old id is no key). `keystand get <site> --new`, then `keystand revoke <old id>`.
- **Reuse.** A row with both parts is delivered as a pair. A row with only a secret (pasted with `keystand add`,
  imported, or adopted from a vault) is not handed out as a two-part key.

## Not done yet

- Stores other than `.env` and the recovery store.
- The Keystand extension path.
- `keystand add` and finish-by-hand take one value: such a key has no id on record and can't be checked.
- `keystand rotate` in one step (refused today, see above).
- Twilio, Cloudinary and Algolia have no two-part recipe yet. Their id is the account's (`shownBefore`), and each needs
  its own recipe work and a real run.

## Shipping

`keyParts` needs engine 15 (`TWO_PART_ENGINE`). The shipped engine is 16 (since 1.0.51), so the feed publishes a
two-part recipe for engine 15 and later, and an installed copy older than engine 15 never takes one (it never runs it as
a one-value recipe). The Keystand extension path refuses a two-part recipe before queueing a job (Playwright only).

A new recipe's check host is added to `CHECK_HOSTS` when the recipe lands in the locked recipes commit, or one release
ahead of it through `CHECK_HOSTS_AHEAD` (src/permissions.ts) so the recipe can be proven on a published version.
