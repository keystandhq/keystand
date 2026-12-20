# Key lifecycle UX: states, flows and decision branches

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

> Written when the product was named Keyrack (renamed Keystand 2026-12-06). The dated decisions below keep the names of
> the time: `keyrack` was the Python build (removed 2026-12-08), `keyrack-next` is today's `keystand`, `~/.keyrack`
> today's `~/.keystand`, `keyrack-<project>-<date>` labels today's `keystand-<project>-<date>`.

Written 2026-12-05. Scope: what Keyrack does, asks or refuses at every step of a key's life (new, discover, find copies,
link, track, rotate, revoke, clean up), for humans in a terminal, agents on `--json`, and the unattended nightly run.
The data side (how each provider masks keys, and how match grades are computed with evidence) lives in
`docs/research/key-masks.md`; this file assumes its grades and owns the UX and the decision branches. Where this file
and the code disagree after something lands, the code and CLAUDE.md win and this file gets a dated note.

Stance, in one paragraph: **Keyrack may create and copy keys fairly freely, but it destroys only what it can prove is
the right key and is no longer needed.** Writing a new value into a place is recoverable (the old key still works during
the grace period). Revoking is not. So every branch below gets more conservative the closer it gets to a revoke click,
the weaker the evidence, and the less a human is present. When unsure, Keyrack refuses, lists what it saw, and says who
must act. It never guesses.

---

## 1. The key model

One ledger entry = one secret on one site, in one account. Every entry carries the flags below. They are independent
axes; section 1.8 lists the combinations that are allowed.

### 1.1 `origin`: how Keyrack first learned of the key (never changes)

| value        | meaning                                                                                                                                                    | how it happens today / later                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `created`    | Keyrack created it (browser recipe, finish-by-hand paste of a run Keyrack started, or a site API mint). Written `minted` elsewhere in this doc; same thing | `get`, `up`, `rotate` (source `extension`, `apiMinted`)                                                                                               |
| `imported`   | the user pointed Keyrack at the **value** (a file, a store, a paste)                                                                                       | `keyrack import`, `get` taking over a Keyrack item in a read store (`source: linked:<store>` today), `link --from` for a value with no discovered row |
| `discovered` | Keyrack first saw the **site row** (name, masked display, dates), not the value                                                                            | `keyrack discover <site>` (Phase 4)                                                                                                                   |
| `found`      | a scan spotted the value (a file, a store, shell or git history) with no other context. Keyrack doesn't know how it got there                              | `keyrack where` / scan findings, identified by the pattern catalog                                                                                    |

Origin answers "how did Keyrack first learn of this key". It is a fact and never changes. Only `created` keys can ever
reach `EXACT` without a site API that resolves a value to a key id (section 1.4).

### 1.1a `owner`: whose account the key belongs to (evidence-based; user decision 2026-12-05, "important")

| value      | when                                                                                                                                                                                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknown`  | the default for every key Keyrack didn't create (`imported`, `discovered` before a login match, `found`)                                                                                                                                                                                              |
| `yours`    | `created` by Keyrack in a signed-in profile; or matched (STRONG+) to a row on a keys page the user is signed in to; or the site's key-only "who am I" check (OpenRouter `/api/v1/key`, Cloudflare `/user/tokens/verify`, GitHub `/user`, Stripe account, …) names one of the user's known site logins |
| `team`     | "who am I" names an org/team the user belongs to, or the key is listed on a team page the user can see but didn't make                                                                                                                                                                                |
| `external` | "who am I" names an account that isn't the user's, or the **user** says so (`--owner "Acme (client)"`). Keyrack never concludes `external` from absence alone (a row missing from the user's page only lowers confidence and is shown as a hint)                                                      |

Owner fields (no values; local only): `owner` (enum), `ownerName` (free text the user typed, e.g. "Acme (client)"),
`ownerAccountId` (from "who am I", if returned), `ownerEvidence[]` (`whoami`, `row-match`, `created`, `user`),
`receivedFrom` / `receivedAt` / `purpose` / `note` (user-typed only; Keyrack never reads messages to fill these).

What owner allows:

- **Any owner:** identify, track, `where`, `check`, expiry/scope readout where the key-only check gives it, invalid-key
  alerts ("probably rotated or revoked by its owner", listing every place it's used), and
  **`keyrack replace <id> --from …`**: write a new value the owner sent to every confirmed place of the old one
  (rotation without minting).
- **`yours` / `team` only:** rotate (mint) and revoke on the site, under the gates in section 3. `unknown` and
  `external` are refused there with `next` = "establish the owner" (run the who-am-I check, `discover`, or `--owner`),
  or, for `external`, a drafted message to the owner that Keyrack never sends, or "create your own key and replace this
  one" when the user has their own account on that site.
- `management` (1.2) requires `owner` ∈ {yours, team}; `linked` additionally needs the row match.
- Cleanup findings for `external` or `unknown` keys in shell or git history are raised one level (leaking someone else's
  key is worse).

`list` shows both axes: `created · yours`, `found · unknown`, `imported · external (Acme)`.

### 1.2 `management`: what Keyrack may do to the key on the site

User decision (2026-12-05): **a key is `linked` only when it is mapped to its row on the website** (grade STRONG or
EXACT, owner yours or team). Keyrack never rotates or revokes a key it can't point to on the website. `managed` is the
same as `linked` for keys Keyrack created itself (the row was seen appearing). Everything else is `tracked`. The command
is `keyrack link` (was "adopt").

| value     | meaning                                                                                                                | may reuse/deliver                                                       | may rotate                              | may revoke                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `managed` | origin `minted`, value known, row grade `EXACT`                                                                        | yes                                                                     | yes                                     | yes (normal checks)                                                                            |
| `linked`  | value known and linked to exactly one site row at grade `STRONG` or better, by `link` or by a human confirming the row | yes                                                                     | yes, with a human approval for this key | yes, with a human approval naming this key                                                     |
| `tracked` | anything else: a discovered row with no value, or a value with no row (or a row at `PROBABLE` or worse)                | only if the value is known (it is the user's key; using it is harmless) | no (link first, or `--replace-only`)    | no, except a discovered row revoked by its own site id with a typed confirmation (section 3.4) |

`management` is derived and stored (so `list` is cheap), recomputed whenever `valueKnown`, `row.grade` or `status`
changes. It never goes up on its own: only `link`, `match --pick` (a human) or a site API that proves identity raises
it.

### 1.3 `valueKnown`

`true` when the recovery store (Keychain / secret-tool) holds the value **and** the entry has a fingerprint (`h1:` HMAC)
of it. `false` for discovered rows and for entries whose recovery copy was deleted or can't be read. A known value is
what lets Keyrack check the key, deliver it, and fingerprint other copies. A missing recovery item on an entry that had
one is a health finding ("Keyrack lost its copy"), never a silent flip.

### 1.4 `row`: the link from the entry to one row on the site

```json
"row": {"siteKeyId": "key_8f2…", "display": "sk-proj-abc…wxyz", "siteLabel": "prod-backend",
        "rowBy": "siteKeyId|display|rowText|none", "grade": "EXACT|STRONG|PROBABLE|AMBIGUOUS|NONE|CONFLICT",
        "evidence": ["creation-diff", "mask:head8+tail4", "site-id"], "candidates": ["key_8f2…", "key_91a…"],
        "createdOnSite": "2026-11-02", "lastUsed": {"at": "2026-12-05T07:10Z", "source": "page|api", "granularity": "day|minute", "seenAt": "…"},
        "firstSeenAt": "…", "lastSeenAt": "…"}
```

Grades (from key-masks.md; listed here with what each one _allows_):

| grade       | typical evidence                                                                                                                                                                     | allows                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `EXACT`     | creation diff (the one new row after our mint), or the site API maps the value to the key id (Cloudflare `/user/tokens/verify` returns the token id), or the site shows the full key | everything                                                           |
| `STRONG`    | the value fits exactly one row's mask with ≥ 6 random characters visible (head+tail), or a human picked the row in `match --pick`                                                    | rotate/revoke with human approval                                    |
| `PROBABLE`  | fits exactly one row but with fewer visible characters (prefix-only, last-4 only), or name + created date line up with one row                                                       | tracking, reuse, replace-only rotate. Never revoke                   |
| `AMBIGUOUS` | fits several rows                                                                                                                                                                    | tracking; every destructive action refuses with `candidates`         |
| `NONE`      | fits no row (or the site lists none)                                                                                                                                                 | tracking; "a key Keyrack can't place"                                |
| `CONFLICT`  | two pieces of evidence point at different answers (section 6.8)                                                                                                                      | nothing destructive on any entry involved, until a human resolves it |

Mapping from today's `siteRecord.confidence`: `certain` → `EXACT`, `strong` → `STRONG`, `weak` → `PROBABLE`, `ambiguous`
→ `AMBIGUOUS`; `gone` moves to `status`. The invariant "confidence is never upgraded" stays, with one named exception: a
human picking the row (`match --pick`) may lift `PROBABLE`/`AMBIGUOUS` to `STRONG` (evidence `human-pick`, with time).
Never to `EXACT`. (Open question Q1.)

### 1.5 Locations (places) and their certainty

A place is a copy somewhere: a store item, a deploy secret, a file line. `keyrack where` already reports `certainty` per
place. This model keeps those names and adds one:

| certainty     | meaning                                                                                                    | as a grade                     |
| ------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `fingerprint` | value read back, hash equals the entry's                                                                   | EXACT                          |
| `digest`      | the store's own digest equals ours (verified schemes: Supabase)                                            | EXACT                          |
| `delivery`    | Keyrack wrote it there and the store's updated time is not later than our write (+2 min)                   | STRONG                         |
| `name+date`   | the name exists and was updated within 10 min of the key's creation; no pointer                            | PROBABLE                       |
| `mask` (new)  | the value is readable, Keyrack doesn't know it, and it fits this entry's site row mask (tracked keys only) | the mask grade, at most STRONG |
| `none`        | unknown copy, or readably different                                                                        | NONE                           |

**A place's grade against a site row is the weaker of its two links**: place → value (table above) and value → row
(`row.grade`). A `.env` that fingerprint-matches an entry whose row is `PROBABLE` is a `PROBABLE` place for revoke
purposes, but an `EXACT` place for "write the new value here". Rotation writes use the first link; revokes use both.

"Confirmed place" = `fingerprint`, `digest` or `delivery` (unchanged from today).

### 1.6 `status`: where the key is in its life

| status     | meaning                                                                                                                                   | entered by                                             | reused/delivered?                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------- |
| `pending`  | a mint is in flight, or was interrupted after the mint click                                                                              | `get`/`rotate` before the click                        | no                                     |
| `active`   | believed live on the site                                                                                                                 | mint stored, import, discover, link                    | yes (if value known and not `invalid`) |
| `retiring` | replaced by a rotation; still live for the grace period                                                                                   | `rotate`                                               | no                                     |
| `revoked`  | Keyrack revoked it and verified the row gone (or API 404)                                                                                 | `revoke`, `rotate --finish`                            | no                                     |
| `expired`  | `validUntil` passed, or the site shows it expired                                                                                         | `check`, `discover`, `list`                            | no                                     |
| `gone`     | the site no longer lists it, and Keyrack didn't revoke it (deleted by hand, purged, rolled)                                               | `discover`/`match` on a complete, correct-account page | no                                     |
| `orphan`   | Keyrack minted it but couldn't finish (failed check during rotate and couldn't revoke it, or an interrupted mint later found on the site) | `rotate`, recovery from `pending`                      | no, ever                               |

`invalid` stops being a status: it moves to `verification.validity` (an `active` key that fails its check is a health
finding, not a lifecycle step; it may be a network blip or a key the site disabled). Old ledgers with `status: invalid`
read as `active` + `validity: invalid`.

### 1.7 `verification` and `perms`

```json
"verification": {"validity": "valid|invalid|unknown", "checkedAt": "…", "via": "check-endpoint|site-api|usage", "why": "…"},
"perms": ["r2:read"], "scope": {"bucket": "media"}, "permsSource": "recorded:recipe|recorded:user|recorded:import|verified:site", "permsAt": "…"
```

- `unknown` is never treated as `invalid`. A network error, a 5xx, a rate limit or a check endpoint that doesn't answer
  clearly gives `unknown` (today's code already does this).
- `invalid` needs a clear "not authorised" from the site's own endpoint, twice, at least 10 minutes apart, before
  anything acts on it (health turns red; `get` stops reusing it). One 401 only changes the display.
- `permsSource` keeps today's values (`recipe|user|import|site|cloudflare-api`) and groups them: `recorded:*` (what
  someone wrote down) vs `verified:*` (read back from the site). `list` and `perms` show which. `get --perm` matching
  treats both the same today; it should say "recorded, not verified" in `notes` when it reused on a recorded perm.

### 1.8 Allowed combinations

| origin     | valueKnown | row.grade          | → management     | example                                           |
| ---------- | ---------- | ------------------ | ---------------- | ------------------------------------------------- |
| minted     | true       | EXACT              | managed          | the normal case                                   |
| minted     | true       | STRONG/PROBABLE    | linked / tracked | old ledger rows matched by mask only              |
| minted     | false      | any                | tracked          | recovery copy lost                                |
| imported   | true       | ≥ STRONG           | linked           | `.env` key linked onto its row                    |
| imported   | true       | ≤ PROBABLE or none | tracked          | a key for a site whose keys page shows only names |
| discovered | false      | (the row itself)   | tracked          | `discover` output                                 |
| discovered | true       | ≥ STRONG           | linked           | a discovered row, later linked from a local copy  |

Forbidden: `managed` without `EXACT`; `linked` without a known value; any `retiring` entry that isn't the old half of a
rotation record.

### 1.9 State diagrams

Status:

```mermaid
stateDiagram-v2
    [*] --> pending: mint started
    pending --> active: key stored + checked
    pending --> orphan: interrupted after click; row later found, value never stored
    pending --> [*]: mint failed before click (row deleted)
    [*] --> active: import / discover / link
    active --> retiring: rotate (new key written to confirmed places)
    retiring --> active: rotate aborted (new key failed check / user cancels before finish)
    retiring --> revoked: rotate --finish (grace passed, not in use)
    active --> revoked: revoke
    active --> expired: validUntil passed / site says expired
    active --> gone: absent from a complete keys page (not our revoke)
    retiring --> gone: deleted by hand during grace
    expired --> revoked: revoke (cleanup)
    expired --> gone: absent from page
    orphan --> revoked: revoke (row pinned)
    orphan --> gone: absent from page
    gone --> CONFLICT_hold: reappears on the site (same siteKeyId)
    revoked --> [*]
```

`CONFLICT_hold` is not a status: the entry keeps `gone` and its row grade becomes `CONFLICT` until a human looks.
Nothing goes from `revoked` back to anything; a revoked key that still checks valid is a red health finding ("revoke
didn't take"), not a state change.

Management (raises only by evidence; lowers by loss of evidence):

```mermaid
stateDiagram-v2
    tracked --> linked: link (value fits exactly one row, ≥ STRONG) / match --pick by a human
    linked --> managed: never (only minted keys are managed)
    managed --> tracked: recovery copy lost (valueKnown=false) / row grade drops (CONFLICT)
    linked --> tracked: recovery copy lost / CONFLICT
    tracked --> tracked: forget (ledger row dropped; site untouched)
```

---

## 2. Flows

Conventions for every flow:

- Exit codes: `0` ok, `2` needs a human, `3` partial (something worked, something is owed), `1` error (nothing changed).
  When results combine, the worst wins in the order `ok < partial < needs_human < error` (as `rotate --finish` already
  does).
- Every `--json` result uses the envelope in section 4.1. Examples below show only the interesting fields.
- Every text message says **whether anything changed** ("Nothing was changed." / "The new key is in 3 of 4 places.").
- "Driver" = who runs it: **H** human in a terminal (TTY), **A** an agent with `--json` (no TTY prompts, ever), **N**
  unattended (`--unattended`, set by the launchd/cron job: no prompts, no agent, results go to the health digest).

### 2.1 New key: `get` / mint

Decisions, in order, before anything is clicked:

1. **Which account/profile.** Exactly one connected profile signed in to the site (or a saved default): use it. Several:
   exit 2 with `profiles[]` (today). `--account <login>` picks. The agent never picks between accounts on its own unless
   `.keyrack.json` names the account.
2. **Reuse or mint.** Reuse only `active` entries with `valueKnown`, `validity != invalid`, management
   `managed|linked|tracked-with-value`, matching `--label/--id/--perm/--scope`, same account. Exactly one → reuse.
   Several → exit 2 `ambiguous` + `candidates` (today). None → mint.
3. **Minting needs a yes.** First key ever for a site, or any `--new`: H gets a prompt; A must have asked the human
   first (skill rule) and passes `--new`/`--yes`; N never mints except as part of an opted-in `rotate --expiring`
   (section 3.2).
4. **Label.** Default `keyrack-<project>-<date>`; `--label NAME` must be unique among live keys for site+account in the
   ledger **and** not equal to any `siteLabel` Keyrack has seen on the site (discover data), else exit 2 `label_taken`.
   Reason: a duplicate site name degrades every later match (section 6.1).
5. **Perms.** Ask for the least; `notes` explain why no existing key fit.
6. **Stores ready?** Every target store must be ready (unlocked, signed in) before the click (the `up` readiness gate,
   also for `get`). A locked 1Password → exit 2 before minting. Nothing was minted.

Text (H):

```
$ keyrack get openai --label prod-backend --perm models:read
OpenAI, account acme (Chrome profile Work).
No key named prod-backend with models:read. Make a new one?
  It will go to: .env (OPENAI_API_KEY), Keychain.  [y/N] y
Made prod-backend (sk-proj-AbCd…wxyz). Saved to .env and Keychain. Checked: works.
```

JSON (A):
`{"status":"ok","action":"minted","key_id":"6c1e…","label":"prod-backend","hint":"sk-proj-AbCd…wxyz",
"var":"OPENAI_API_KEY","delivered":["env","keychain"],"key":{"origin":"minted","management":"managed",
"grade":"EXACT"},"next":[]}`

Agent view: `status ok` → run the program with the variable in its environment. `needs_human` → relay `next[who=human]`
and stop.

### 2.2 Discover existing keys on a site: `keyrack discover <site>`

Read-only. Opens the keys page in the signed-in profile (or the site's list API), reads every row, upserts `discovered`
entries (matched by `siteKeyId`, else display + name + created), links rows to existing ledger entries where the
evidence allows, and marks vanished rows `gone`.

Rules:

- **Correct account first.** The page's account (as the profile scan reads it) must equal the entry's account. Mismatch
  → exit 2 ("Chrome profile Work is signed in to OpenAI as bob@, not acme"). No rows written.
- **Complete page or no `gone`.** `gone` is set only if the page loaded, the account matched, pagination was followed to
  the end (or the site has none), and the list wasn't empty-with-error. Otherwise rows absent this time are `notSeen`
  (counter), never `gone`.
- Nothing is clicked except navigation and pagination listed in the recipe/brief. Discover never opens a "reveal" or
  "edit" dialog.

Text (H):

```
$ keyrack discover openai
OpenAI, account acme: 7 keys on the site.
  3 are Keyrack's (exact)        prod-backend, ci-tests, keyrack-myapp-1203
  1 matches a key you imported   staging (strong: sk-proj-ab…wxyz)
  3 Keyrack has never seen       "Old laptop" (last used 142 days ago), "zapier", "test"
  1 Keyrack key is gone          keyrack-old-1101 (not on the site any more; nothing to revoke)
Nothing on the site was changed. Next: keyrack where --site openai   (find local copies of the 3 new ones)
```

JSON:
`{"schema":"keyrack.discover/1","status":"ok","site":"openai","account":"acme","complete":true,
"rows":[{"key_id":"d-7e91…","siteKeyId":"key_…","siteLabel":"Old laptop","display":"sk-…a1b2",
"createdOnSite":"2025-03-02","lastUsed":{"at":"2026-07-16","granularity":"day"},"origin":"discovered",
"management":"tracked","linked":null}],"gone":["2f0d…"],"next":[{"who":"agent","command":"keyrack where --site openai --json"}]}`

Exit: 0; 2 when signed out, wrong account, or the site needs a re-auth; 1 when the page didn't parse (no rows written).

### 2.3 Find local copies and match them to site rows: `keyrack where`

Today `where <id>` finds copies of **ledger values** (hint, then fingerprint) and `where --repo` maps names. Two
additions:

- `where --site <site>`: scans the same fixed places for **key-shaped values of that site** (the recipe's
  `prefix`/`keyPattern`), including ones not in the ledger; each value is read in memory, fingerprinted, and matched:
  against ledger fingerprints (→ `fingerprint`), else against discovered rows' masks (→ `mask` with the key-masks
  grade), else `none` ("a key Keyrack can't place").
- `where <id>` on an tracked discovered entry: lists places by `mask` certainty, with the grade.

Text (H):

```
$ keyrack where --site openai
.env (myapp)              OPENAI_API_KEY      prod-backend        exact (fingerprint)
GitHub secret acme/myapp  OPENAI_API_KEY      prod-backend        confirmed (Keyrack wrote it)
Vercel myapp              OPENAI_API_KEY      prod-backend?       unconfirmed (same name, updated 4 min after it was made)
~/work/old/.env           OPENAI_KEY          "Old laptop"        strong (sk-…a1b2 fits only that key)
~/scratch/test.py:12      OPENAI_API_KEY      ?                   2 keys fit: "test", "zapier"
~/.zsh_history:8812       -                   prod-backend        key in shell history: rotate it, then delete line 8812
Couldn't read: ~/Library/Mobile Documents (grant Full Disk Access to your terminal, or skip)
No values were shown or stored.
```

JSON (`keyrack.where/3`): each place
`{store|path, name|line, var, key_id|null, certainty, grade, evidence[],
candidates[]}`, plus `unreadable[]` and
`findings[]` (as today). Paths are output only, never stored.

Agent view: never open the paths to look. To act on an unplaced key, the next step is `identify`/`link` (2.4/2.9), not
reading the file.

### 2.4 Link: `keyrack link <id> --from <path:VAR | store:name>`

Links a local value to one site row and takes over its lifecycle. Reads the value in memory, fingerprints it, puts a
recovery copy in the Keychain, adds a pointer for the place it came from, sets `valueKnown`, links the row with grade
and evidence. Never touches the site.

| value fits…                                      | H                                                                                                                                         | A                                                                   | N                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------- |
| exactly one row, ≥ STRONG                        | show row (name, display, created, last used), `[y/N]` → linked, exit 0                                                                    | `--yes` allowed (link is local and undoable with `forget`) → exit 0 | never (not a nightly action) |
| one row, PROBABLE                                | "This probably is X (only the last 4 characters are visible). Is it? Open OpenAI to compare: [link]" → `y` makes it STRONG (`human-pick`) | exit 2, `candidates:[1]`, `next: human`                             | —                            |
| several rows (AMBIGUOUS)                         | numbered pick list, or "none of these"                                                                                                    | exit 2 + `candidates`                                               | —                            |
| no row (NONE)                                    | "OpenAI shows no key that fits. Import it as an unplaced key? (Keyrack can use it but won't rotate or revoke it)"                         | exit 2 `next: [import, discover again]`                             | —                            |
| a row that is already another entry's (CONFLICT) | refuse; show both                                                                                                                         | exit 2                                                              | —                            |
| the value already in the ledger                  | "Already known as prod-backend." exit 0, `already: true`                                                                                  | same                                                                | —                            |

Before linking, `link` runs the site's check on the value: `invalid` → refuse ("this key no longer works on OpenAI;
nothing to link; delete the copy"). `unknown` → allowed, with a note.

`keyrack identify <path:VAR | store:name>` is the read-only half (which site, which ledger key or site row, grade,
evidence). `link --from` without an id runs identify and links only if the answer is a single row at `STRONG` or better.

### 2.5 Track: `list`, expiry, unused

`list` covers all entries, with a filter for the noisy ones (`--all` shows `revoked`/`gone`). Columns in section 5.2.
Tracking findings, computed at `list`/`health` time from the ledger (no site call unless `--check`/`--refresh`):

- **expiring**: `validUntil` ≤ 14 days (today), or the site shows an expiry.
- **expired but still in places**: an `expired` key with live pointers or scan hits.
- **unused**: `lastUsed` older than 90 days, or `never` and created more than 30 days ago. Only from the site's own
  last-used (page or API); Keyrack never infers use. If the site doesn't show it, the column says `n/a`, not "unused".
- **tracked**: discovered keys with no local copy found ("nobody on this machine uses it"; could be a server).
- **stale check**: `checkedAt` older than 30 days on a managed key.

Agent use: `keyrack list --json --site openai` to choose keys (by label/perms/account), `keyrack health --json` for
findings. Agents don't act on findings without the human (except running `check`, `discover` and `where`, which are
read-only).

### 2.6 Rotate

Steps (today's state machine, plus a preflight and approvals):

1. **Gate**: the entry's management/grade and the driver (table 3.1).
2. **Plan** (= `where <id>`): places, each with certainty × writability (table 3.2). `--dry-run` stops here.
3. **Preflight**: every confirmed place's store is ready **now** (unlocked, signed in, CLI present, project linked); the
   site is reachable and signed in as the entry's account. Anything not ready → exit 2 before minting, nothing changed.
   (`--allow-partial` lets H continue anyway; the unready places become `todo`.)
4. **Mint** with the same site, account, label, perms, scope, profile. **Check** it. Failure → revoke the new key (EXACT
   by creation diff), else `orphan`; old key stays `active`; exit 1.
5. **Write** each confirmed place, verify it (read-back for `fingerprint` stores, digest for `digest`, updated time for
   write-only), record per place. Failures → exit 3, `rotate --resume`.
6. **Retire** the old key: `retiring`, `graceUntil`, `writtenAt`. Print what each place needs next (restart, redeploy
   with the exact command).
7. **Finish** later (table 3.3).

Text (H, mixed places):

```
$ keyrack rotate prod-backend
prod-backend on OpenAI (acme), made by Keyrack. It is in 5 places:
  will update   .env (myapp)                OPENAI_API_KEY   exact
  will update   Keychain                    keyrack          exact
  will update   GitHub secret acme/myapp    OPENAI_API_KEY   confirmed
  ask           Vercel myapp                OPENAI_API_KEY   same name, can't confirm it is this key
  by hand       ~/.zsh_history line 8812    (rotate fixes the leak; delete the line after)
A new key "prod-backend" will be made on OpenAI. The old one keeps working for 3 days.
Go ahead? [y/N] y
Update Vercel myapp OPENAI_API_KEY too? It may hold a different key. [y/N] n
Made the new key and checked it. Updated .env, Keychain, GitHub secret.
Left alone: Vercel myapp (you said no).  By hand: delete line 8812 in ~/.zsh_history.
Next: restart your app (myapp). GitHub picks it up on the next run.
The old key will be revoked after 2026-12-08 if OpenAI shows nobody used it since now: keyrack rotate --finish
```

JSON (A): `keyrack.rotate/2`: today's fields (`new_key_id`, `written[]`, `failed[]`, `after[]`, `plan.unconfirmed[]`,
`plan.manual[]`) plus `approval` (who approved what, if needed), `graceUntil`, `finish`
(`{"when": "2026-12-08", "usageSignal": "site|none"}`), and `next[]`. Exit 2 when unconfirmed/manual places are left (as
today); the new key is live and written, so the agent should continue the task and relay the human items.

### 2.7 Revoke (outside a rotation)

1. Resolve the id (**unique** id prefix or label; several → exit 2 with candidates).
2. Gate (table 3.4): grade, origin, usage, places, driver.
3. Show the **blast radius**: every place `where` finds, split into "Keyrack will delete" (confirmed stores) and "will
   break, Keyrack can't fix" (unconfirmed, write-only stores Keyrack didn't write, files, other machines), plus last
   used.
4. Revoke on the site (row-scoped checks, unchanged), verify gone, then delete confirmed copies. Site failure → nothing
   deleted locally, exit 1 (or 2 if a human step is needed, e.g. re-auth). Deletion failures → `revoked` with `pending`
   deletes, exit 3, `keyrack sync`.

Text (H, linked key used recently):

```
$ keyrack revoke staging
staging on OpenAI (acme). Keyrack did not make this key; you linked it on 2026-12-01.
OpenAI says it was last used today.
Revoking it breaks whatever uses it:
  Keyrack will delete   .env (myapp-staging), Keychain
  will break            Vercel myapp-staging (same name; Keyrack can't confirm it holds this key)
This can't be undone. Type the key's name on OpenAI to revoke it: staging
Revoked on OpenAI (row gone). Deleted from .env and Keychain. Nothing else was changed.
```

JSON (A) when it needs the human:
`{"status":"needs_human","action":"revoke","reason":"in_use",
"key":{"key_id":"…","origin":"imported","management":"linked","grade":"STRONG"},
"lastUsed":{"at":"2026-12-05","granularity":"day"},"blast":{"deletes":["env","keychain"],"breaks":["vercel:myapp-staging"]},
"next":[{"who":"human","do":"Approve revoking 'staging' (OpenAI) in the Keyrack popup, or run`keyrack
revoke
staging`in a terminal","blocking":true},
{"who":"agent","after":"approved","command":"keyrack revoke staging --yes --approval ap_93c1 --json"}],"exit":2}`

### 2.8 Cleanup findings (key in shell history, git history, stray files)

These are findings from `where`, not states. The fix for a leaked value is always **rotate** (the value is out; deleting
the line doesn't un-leak it). Flow:

1. `keyrack health` / `where` lists the finding with the key and the exact place.
2. Managed/linked key → suggested `keyrack rotate <id>` (needs a yes). Tracked key in history → link first (the history
   line is itself a readable copy, so `link --from ~/.zsh_history:8812` is allowed; it only reads), then rotate.
3. After rotation the old value is revoked at finish; the finding then shows "leaked value is revoked; delete line 8812
   when convenient" (yellow, not red).
4. Keyrack **never edits** shell history or rewrites git history. It prints the command (`sed`/editor line for history;
   for git: "the value is in commit abc123 on branch main; rewriting history is your call, and the key is already
   revoked, so it's not urgent unless the repo is public").
5. Public repo + live key = the only red-alert case: text says it first, `health` exits 2, and the suggested order is
   "rotate now with `--grace 0`" (human only; section 3.3).

JSON: `findings[]` entries gain `key_id`, `keyStatus`, `fix: {"who":"human","command":"keyrack rotate …"}`,
`severity: red|yellow`, `public: true|false|unknown` (from the git remote's visibility via `gh` if available).

### 2.9 A key in a repo that isn't in Keyrack at all

Found by `where --repo` (name with `key_id: null`) or `where --site` (value fits no ledger key).

```
$ keyrack where --repo
OPENAI_API_KEY   .env              not a Keyrack key
  OpenAI (from the sk-proj- prefix). Keyrack hasn't looked at your OpenAI keys yet.
  Next: keyrack discover openai   then   keyrack link --from .env:OPENAI_API_KEY
```

Decision chain (each step read-only until link):

1. **Which site?** By recipe prefix/pattern. No recipe matches → "unknown key type"; nothing more (Keyrack can't manage
   sites it has no recipe or brief for; `import --site X` is the manual route).
2. **Has the site been discovered for the right account?** No → `next: agent: keyrack discover <site>` (A may run it:
   read-only), or H is asked.
3. **Identify** → grade → link per the 2.4 table.
4. **Does it work?** `check` first; an invalid key is reported as "dead copy, delete it", never linked.

---

## 3. Decision branches

Axes used in the tables:

- **grade**: the entry's `row.grade` (EXACT / STRONG / PROBABLE / AMBIGUOUS / NONE / CONFLICT), plus "row only" for a
  discovered entry with no value.
- **place certainty**: fingerprint / digest / delivery / name+date / mask / none.
- **usage signal**: the site shows last used (`minute`, `day`) or doesn't (`n/a`).
- **writability**: `rw` (write and read back), `wo` (write only: gh-secret, vercel, wrangler, fly, netlify, latchkey),
  `locked` (1Password locked, CLI signed out, offline).
- **driver**: H (TTY), A (`--json`, no TTY), N (`--unattended`).

### 3.1 Rotate: may it start?

| entry                                      | H                                                                                                                       | A                                                                                       | N                                                                                                                                                                             | exit if refused            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| managed (minted, EXACT)                    | show plan, `[y/N]`                                                                                                      | runs with `--yes` (the agent asked the human in chat); without it: exit 2 with the plan | only `rotate --expiring` when config `nightly.rotateExpiring: true`, every confirmed place is `rw`/`wo` and ready, and there are no unconfirmed places; else queued to health | 2                          |
| linked (STRONG)                            | plan + "Keyrack didn't make this key" + type its site name                                                              | exit 2 → **popup approval** for this key; re-run with `--approval <id>`                 | never                                                                                                                                                                         | 2                          |
| tracked, value known, PROBABLE             | refuse; offer `keyrack match <id> --pick` (human confirms the row → STRONG) or `--replace-only`                         | exit 2, `candidates` = the one row with evidence                                        | never                                                                                                                                                                         | 2                          |
| AMBIGUOUS                                  | refuse; numbered candidates; pick → STRONG                                                                              | exit 2 + `candidates`                                                                   | never                                                                                                                                                                         | 2                          |
| NONE (value known, no row)                 | refuse by default; `--replace-only` (mint + write; old key is not revoked by Keyrack: "delete it on the site yourself") | exit 2; `--replace-only` needs popup approval                                           | never                                                                                                                                                                         | 2                          |
| row only (discovered, no value)            | refuse: "link it first"; if `where` found exactly one STRONG copy, offer to link now                                    | exit 2, `next: agent: keyrack link … --yes` when the copy is STRONG and unique          | never                                                                                                                                                                         | 2                          |
| CONFLICT                                   | refuse; show the evidence; `keyrack resolve <id>`                                                                       | exit 2                                                                                  | never; health red                                                                                                                                                             | 2                          |
| status ≠ active (retiring, orphan, …)      | retiring → "a rotation is in progress" → `--resume`/`--finish`; others refuse                                           | same                                                                                    | `--finish`/`--resume` only                                                                                                                                                    | 0 for no-op resume, else 2 |
| `keyrack-token-creator`, derived (S3) rows | refuse (today)                                                                                                          | same                                                                                    | same                                                                                                                                                                          | 1                          |

`--replace-only` is also the right tool for sites that hide keys entirely (section 6.4).

### 3.2 Rotate: what happens at each place

| place certainty ↓ / writability →          | rw                                                                                                                                                  | wo                                       | argv                                                             | locked / unreachable                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| fingerprint / digest                       | write, read back, `done` (all drivers)                                                                                                              | — (can't be fingerprint)                 | —                                                                | preflight refuses before minting (exit 2: "Unlock 1Password, then run it again. Nothing was changed.") |
| delivery                                   | write, read back if readable, `done`                                                                                                                | write, verify updated time moved, `done` | `manual` (listed with the exact by-hand step); exit 2 at the end | preflight refuses (exit 2), unless H `--allow-partial` → `todo`, exit 3                                |
| name+date                                  | H: per-place `[y/N]`, default N. A: only with popup approval listing that place (`--include-unconfirmed` alone is refused under `--json`). N: never | same                                     | `manual`                                                         | skipped, listed                                                                                        |
| mask                                       | never written (the entry isn't linked, so rotate didn't start; see 3.1)                                                                             |                                          |                                                                  |                                                                                                        |
| none / CONFLICT                            | never written; listed "unknown copy: may hold another key"                                                                                          |                                          |                                                                  |                                                                                                        |
| local file / shell history / other machine | `manual` (listed); git history → cleanup finding                                                                                                    |                                          |                                                                  |                                                                                                        |

A place that turns out to hold a **different** value at write time (read-back before write differs from the old key's
fingerprint) is skipped and becomes `CONFLICT` for that place: someone changed it since `where` ran.

Exit after the write phase: all confirmed places `done` and nothing manual/unconfirmed → 0; some manual/unconfirmed left
→ 2 (new key live everywhere confirmed; relay the list); some confirmed writes failed → 3 (`--resume`); new key failed
its check → 1 (old key untouched).

### 3.3 Rotate `--finish`: may the old key be revoked?

Preconditions for every row below: `rotation.state == retiring`, `now ≥ graceUntil`, the entry's grade is EXACT or
STRONG (approval captured at rotate start covers the finish), no CONFLICT, the site is reachable and signed in as the
right account. Otherwise: hold, exit 2 with the reason (or 0 "waiting" if only the grace isn't over).

| usage signal                    | all known places of the old value replaced or deleted                                                                                                                                        | some places left (unconfirmed, manual, unknown copies)                                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| shown, no use after `writtenAt` | **revoke** (H, A, N). `granularity: day` → requires the last-used date to be **before** the rotation date; a same-day "last used" waits for the next day boundary                            | **revoke** (H, A; N for managed only): the site says nothing used it since, so the leftovers are dead copies. They're listed as "stale copies to delete"                               |
| shown, used after `writtenAt`   | **hold**: exit 2 `still_in_use`, "something still uses the old key; find it: keyrack where <id>". Re-checked each run; after 14 days of holds, health turns red. Never revoked automatically | **hold**, same, and the leftover places are named as the likely users                                                                                                                  |
| not shown (`n/a`)               | **revoke** after a longer grace (default 7 days for sites with no usage signal). H, A, N (N for managed only)                                                                                | **hold**: exit 2 "Keyrack can't tell if <places> still use the old key". Only H can override, interactively: `--finish <id> --accept-unknown-usage` (typed confirmation). Never A or N |

Overrides:

- `--grace 0` (revoke at finish immediately): H only. A gets it refused under `--json` without a popup approval. Use
  case: a leaked key in a public repo.
- `--force-in-use`: does not exist. If the site says the key is in use, the human revokes it on the site by hand or
  waits; Keyrack will not click revoke on a key it knows is being used.

### 3.4 Revoke (outside a rotation)

| entry                                                         | usage                                                                          | H                                                                                                     | A                                              | N                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------- |
| managed (EXACT)                                               | not used in 7 days / never / n/a, and every place is a confirmed Keyrack store | `--yes` or `[y/N]` → revoke → 0 (3 if deletions pend)                                                 | `--yes` → same                                 | never (revoke is not nightly work; only `rotate --finish` is) |
| managed (EXACT)                                               | used in the last 7 days, **or** places Keyrack can't delete exist              | warning with blast radius, type `revoke` to confirm                                                   | exit 2 `in_use`/`would_break` → popup approval | never                                                         |
| linked (STRONG)                                               | any                                                                            | blast radius + type the site name of the key                                                          | exit 2 → popup approval naming the key         | never                                                         |
| row only (discovered, tracked), pinned by its own `siteKeyId` | last used > 30 days ago or never                                               | "Keyrack has never seen this key's value; anything using it will break" + type the site name → revoke | exit 2 always (popup approval only)            | never                                                         |
| row only                                                      | used in the last 30 days, or n/a                                               | refuse: "revoke it on the site yourself if you're sure" + the row's name and display                  | exit 2                                         | never                                                         |
| PROBABLE / AMBIGUOUS / NONE                                   | any                                                                            | refuse; `match --pick` (H) to pin the row first; AMBIGUOUS lists candidates                           | exit 2 + candidates/evidence                   | never                                                         |
| CONFLICT                                                      | any                                                                            | refuse; `keyrack resolve <id>`                                                                        | exit 2                                         | never                                                         |
| expired, still listed on the site                             | any                                                                            | `[y/N]` (low risk: it no longer works)                                                                | `--yes`                                        | never                                                         |
| revoked / gone                                                | —                                                                              | "Already revoked." exit 0                                                                             | `already: true`, exit 0                        | —                                                             |
| orphan (minted, never delivered)                              | —                                                                              | `[y/N]`                                                                                               | `--yes`                                        | `rotate --finish` cleans orphans pinned EXACT                 |

### 3.5 The never-revoke-blind rule

Keyrack clicks a revoke button only when **all** hold:

1. **The row is pinned**: by `siteKeyId`, or by a masked display exactly one row shows (and the value fits only that
   row), or by the recipe's `rowText` with our label and suffix. Never by position, never by name alone. Re-read
   immediately before the click; the clicked row's display must equal the ledger's (today's checks).
2. **The entry is the row**: grade `EXACT` or `STRONG` (or the target is a discovered row itself, pinned by its own
   `siteKeyId`). Never `PROBABLE`, `AMBIGUOUS`, `NONE`.
3. **No conflict** touches the entry, its row, or any place of it.
4. **Usage was considered**: the site's last-used says it is quiet, or every known copy has been replaced or deleted, or
   a human explicitly accepted unknown usage in a terminal.
5. **A human approved this key by name** for anything Keyrack didn't mint (typed name in a terminal, or a popup
   approval). Agents cannot supply this approval.
6. **The page is the right account**, and the dialog text matches the recipe (`confirm-unhandled` stops).
7. **Afterwards the row is verified gone** (or the API returns 404). Only then are local copies deleted.

### 3.6 Grace periods

| situation                                 | default grace                                   |
| ----------------------------------------- | ----------------------------------------------- |
| site shows last used (minute granularity) | 3 days (today's default)                        |
| site shows last used per day              | 3 days + the next day boundary                  |
| site shows no usage                       | 7 days                                          |
| key has an expiry sooner than the grace   | until 24 hours before expiry (never past it)    |
| human `--grace N`                         | as given; `0` only H (or A with popup approval) |

### 3.7 Partial failure and resume

- State lives on the old entry's `rotation` with per-place states `todo → written → verified` or `failed`, `manual`,
  `skipped`, `conflict`. Re-running `keyrack rotate <id>` while a rotation is open **is** `--resume`; it never mints a
  second key.
- Interrupted in `minting` with no `newId`: a key may exist. Never re-mint. Exit 2: "OpenAI may have a new key named
  prod-backend made at 10:42. Run `keyrack discover openai`." Discover then shows rows created after `startedAt` with
  that label: one row → linked as `orphan` (PROBABLE: name + time; Keyrack never had the value) → revoke needs a human
  `[y/N]`; zero rows → rotation aborted cleanly, old key `active`.
- Interrupted in `writing`: resume continues with `todo`/`failed` places; `verified` ones aren't rewritten.
- Revoke: site succeeded, deletions failed → `revoked` + `pending` deletes, exit 3, `keyrack sync`. Site failed → local
  copies untouched, exit 1 (or 2 for re-auth).
- `rotate --abort <id>` (new, H or A with `--yes`): before finish, puts the old key back to `active`, keeps the new key
  `active` too (both live; the user decides), and tells the user both exist. Never revokes either.

### 3.8 Unattended (nightly) whitelist

N may run only: `check`, `discover` (signed-in sites only; never re-auth), `where` (no git by default),
`rotate --finish` (managed or approved keys, rules in 3.3), `rotate --expiring` (opt-in, rules in 3.1), `sync`.
Everything else it would want becomes a health item. N never prompts, never opens a login page in the foreground, and
writes one summary to `~/.keyrack/health.json` (no paths, no values) plus an optional notification ("Keyrack: 2 things
need you").

---

## 4. Agent ergonomics

### 4.1 One JSON envelope for every lifecycle command

```json
{
  "schema": "keyrack.<command>/<n>",
  "status": "ok | needs_human | partial | error",
  "exit": 0,
  "action": "minted | reused | discovered | linked | rotated | finished | revoked | identified | ambiguous | refused | none",
  "reason": "in_use | would_break | ambiguous | conflict | not_linked | locked_store | signed_out | wrong_account | needs_approval | label_taken | …",
  "key": {
    "key_id": "…",
    "site": "openai",
    "account": "acme",
    "label": "prod-backend",
    "hint": "sk-proj-AbCd…wxyz",
    "origin": "minted",
    "management": "managed",
    "status": "active",
    "grade": "EXACT",
    "evidence": ["creation-diff"],
    "validity": "valid",
    "checkedAt": "…",
    "lastUsed": { "at": "…", "granularity": "day" }
  },
  "candidates": [
    {
      "key_id": "…|null",
      "siteKeyId": "…",
      "label": "…",
      "siteLabel": "…",
      "display": "sk-…a1b2",
      "account": "acme",
      "createdOnSite": "…",
      "lastUsed": "…",
      "grade": "PROBABLE",
      "evidence": ["mask:tail4"],
      "choose": "keyrack link --from .env:OPENAI_API_KEY --row key_8f2 --json"
    }
  ],
  "done": [],
  "failed": [],
  "pending": [],
  "next": [
    { "who": "human", "do": "Unlock 1Password, then tell the agent.", "blocking": true },
    { "who": "agent", "command": "keyrack rotate prod-backend --json", "after": "human" }
  ],
  "notes": [],
  "human": { "action": "…", "then": "…" }
}
```

- `human` stays for compatibility with `keyrack.result/1`; it equals the first blocking `next[who=human]`.
- `candidates[].choose` is the exact command that picks that candidate. Agents copy it; they don't build ids.
- `next[]` is ordered. `who: agent` items are safe for the agent to run without asking (read-only, or exactly what the
  human already approved). `who: human` items are relayed verbatim.
- Never a value, never a path in the ledger (paths appear only in `where`/`identify` output, as today).

### 4.2 How an agent decides

1. `ok` → continue the task.
2. `partial` → continue if the place the task needs is in `done`; tell the user what's pending; run `next` agent items
   (`keyrack sync`).
3. `needs_human` with `candidates` → filter candidates by what **the task** specifies (exact label, account, perms,
   scope, project). Exactly one left → run its `choose`. Otherwise ask the user, listing each candidate as
   `siteLabel (display), account, created, last used`. **Never choose by position, recency, "looks like prod", or by
   trying each.**
4. `needs_human` without candidates → relay the `who: human` items in plain words and stop. When the user says done, run
   the `after: human` item.
5. `error` → report `error` (and `report` link if present). Don't retry a mint.
6. Flags an agent must never add on its own initiative: `--new` on a site with live keys, `--include-unconfirmed`,
   `--replace-only`, `--grace 0`, `--accept-unknown-usage`, `--yes` on revoke/rotate. Keyrack enforces the dangerous
   ones: under `--json` without a TTY, `--include-unconfirmed`, `--replace-only`, `--grace 0` and any revoke/rotate of a
   non-minted key need `--approval <id>` from a popup approval; `--accept-unknown-usage` is TTY-only.

### 4.3 Popup approvals (out-of-band human consent)

When a command needs a human yes and has no TTY, Keyrack posts an approval request to the extension popup (badge "1"):
the exact action ("Revoke 'staging' on OpenAI (acme). Last used today. Will break: Vercel myapp-staging."), Approve /
Decline. Approve creates `approval: {id, action, keyId, scope, expiresAt (15 min), by: "popup"}` in helper memory. The
agent's re-run passes `--approval <id>`; the helper checks the action and key match exactly and the approval is unused.
Approving needs a click in the user's Chrome (since 2026-12-20 the user's own agent may answer for the user:
[invariants.md](invariants.md#what-the-approvals-are-for)). Same mechanism for MCP (`keyrack_revoke` keeps its `confirm`
const, plus `approval`).

### 4.4 Idempotency

| command                  | re-run behaviour                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `get`                    | reuses the key it just made (exit 0, `action: reused`)                                |
| `discover`               | upserts; unchanged rows unchanged; `gone` only on a complete page                     |
| `link`                   | same value + same row → `already: true`, exit 0; same value, different row → CONFLICT |
| `rotate <id>` while open | = `--resume`; never a second mint                                                     |
| `rotate --finish`        | revokes what's due, reports the rest; safe every hour                                 |
| `revoke` on revoked/gone | exit 0, `already: true`                                                               |
| `sync`                   | retries pending, no-op when empty                                                     |

### 4.5 Safe defaults

- Read-only commands never need a yes: `list`, `check`, `where`, `identify`, `discover`, `health`, `match` (without
  `--pick`), any `--dry-run`.
- Local, undoable writes need a yes from H, or `--yes` from A: `link`, `forget`, `label`, `import`.
- Site-changing writes need a yes per section 3; destructive ones follow 3.5.
- Nothing ever falls through to "the first match" (see gap G13: today's revoke resolves an id prefix to the first ledger
  row that starts with it).

---

## 5. Human ergonomics

### 5.1 Wording rules

- Short sentences; name the site, the account and the key's name on the site; say whether anything changed.
- Say what Keyrack knows and how sure it is in words, not grades: "exact", "matches only this key", "probably (only the
  last 4 characters are visible)", "several keys fit", "can't place".
- Before anything irreversible: what breaks, what Keyrack will clean up, what it can't. Then one confirmation.
- Typed confirmations only for keys Keyrack didn't make, and for "in use" / "would break" cases. `[y/N]` for the rest.
  Default is always No.
- Errors are instructions: what happened, who does what, then the command to run again.

| situation              | message                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ambiguous              | `OpenAI shows 3 keys named "prod". Keyrack can't tell which one is in .env. Nothing was changed. Pick one:` (numbered: name, sk-…a1b2, created, last used)                                              |
| probable               | `This is probably "Old laptop" (sk-…a1b2): only the last 4 characters are visible. Check on OpenAI before saying yes.`                                                                                  |
| in use                 | `OpenAI says this key was used 2 hours ago. Revoking it now breaks whatever uses it.`                                                                                                                   |
| not ours               | `Keyrack didn't make this key. Type its name on OpenAI to revoke it:`                                                                                                                                   |
| locked store           | `1Password is locked. Unlock it, then run the same command again. Nothing was changed.`                                                                                                                 |
| wrong account          | `Chrome (profile Work) is signed in to OpenAI as bob@example.com, not acme. Switch accounts there, then run it again.`                                                                                  |
| site down              | `OpenAI didn't load (timeout). Keyrack didn't change anything and didn't mark any key as gone.`                                                                                                         |
| conflict               | `Two things disagree about prod-backend: .env holds it (exact), but its masked text now fits a different key on OpenAI. Keyrack won't rotate or revoke it until you look: keyrack resolve prod-backend` |
| still in use at finish | `The old prod-backend was used today, after the rotation. Something still has it. Keyrack will check again tomorrow. Find it: keyrack where prod-backend`                                               |
| key in history         | `prod-backend is in ~/.zsh_history (line 8812). Rotate it (keyrack rotate prod-backend), then delete that line.`                                                                                        |

### 5.2 `keyrack list`

Default view: live keys (`active`, `retiring`, `pending`, `orphan`, plus `expired` still in places), one line each,
grouped by site and account:

```
openai · acme
  NAME              KIND      MATCH     STATE      CHECK        USED       EXPIRES   PLACES
  prod-backend      keyrack   exact     active     ok 2d        3h ago     -         .env, keychain, gh  (+1 unconfirmed)
  staging           linked   strong    active     ok 1d        today      -         .env, keychain
  Old laptop        found     -         active     -            142d ago   -         ~/work/old/.env (strong)
  test, zapier      found     -         active     -            n/a        -         ~/scratch/test.py (2 fit)
  prod-backend(old) keyrack   exact     retiring   -            -          -         revoke after Dec 8
cloudflare · user@
  r2-media          keyrack   exact     active     ok 5d        never      Mar 1     .env, gh
```

- KIND = origin × management in one word: `keyrack` (minted, managed), `linked`, `imported` (value, no row), `found`
  (discovered, value unknown).
- MATCH = row grade in words (`exact`, `strong`, `probably`, `several`, `no row`, `conflict`).
- USED = the site's last used; `n/a` when the site doesn't say; never inferred.
- `--long` adds id, hint, perms (+ "recorded"/"verified"), created, Chrome profile. `--all` adds revoked and gone.
- `--json` (`keyrack.list/2`) adds every flag from section 1 per key.

### 5.3 `keyrack health` (and a section in `keyrack doctor`)

One screen across all sites, worst first; each line ends with the command that fixes it. Reads the ledger (+ `--refresh`
runs `check` and `discover` on signed-in sites first).

```
$ keyrack health
Act now
  ✗ prod-backend (OpenAI) is in git history of acme/myapp, which is public. Rotate it now: keyrack rotate prod-backend --grace 0
  ✗ old prod-backend (OpenAI) is still used 6 days after rotation. Find it: keyrack where 2f0d
  ✗ staging (OpenAI): conflicting evidence. keyrack resolve staging
Soon
  ! r2-media (Cloudflare) expires Mar 1 (in 12 days): keyrack rotate r2-media
  ! 1Password is locked: 2 deliveries waiting (keyrack sync after unlocking)
Tidy
  · 3 OpenAI keys Keyrack has never seen; 1 unused for 142 days ("Old laptop"): keyrack where --site openai
  · test.py holds a key that fits 2 OpenAI keys: keyrack identify ~/scratch/test.py:12
  · Groq not checked for 41 days: keyrack check --site groq
OK: 14 keys on 6 sites look healthy. Last discover: openai 2h ago, cloudflare 1d ago, groq never.
```

Exit: 0 nothing red or yellow, 3 yellow only, 2 anything red. `--json`: `keyrack.health/1` with
`items[{severity, kind, key_id, site, account, text, fix: {who, command}}]` and per-site
`{site, account,
keys, managed, linked, found, lastDiscover, lastCheck}`. `doctor` prints the "Act now" count and points
at `health`.

---

## 6. Edge cases

### 6.1 Same name on many keys

Names never identify a key. Discover keeps duplicates as separate rows (by `siteKeyId`, else by display + created).
Matching uses the mask; if masks can't tell them apart → AMBIGUOUS with all of them as candidates (`choose` per
candidate, showing display, created, last used). Keyrack refuses to _create_ a duplicate name (`label_taken` against
`siteLabel`s it has seen), so its own keys stay distinguishable, and the default label ends in four random characters.

### 6.2 Several accounts or orgs on one site

Identity is (site, account, org/workspace/project). Discover runs per account and never compares rows across accounts. A
local value that fits rows in two accounts → AMBIGUOUS; candidates carry `account`. A value whose prefix fits a site but
whose check says "valid for org X" (where the site's check returns org, e.g. OpenAI's `/v1/me`-style answers in a brief)
uses that as evidence. Rotation mints in the entry's account only; if the profile is now signed in as someone else →
exit 2 `wrong_account`, nothing minted.

### 6.3 Key regenerated with the same name

- **New row, same name, old row gone** (deleted and re-created by hand): the old entry → `gone`; the new row → `found`.
  Never linked by name. If `.env` still fingerprint-matches the old entry, health: "your .env holds a key OpenAI no
  longer has; the site has a newer key with the same name (made Dec 2). Link it from wherever you put it, or delete this
  copy."
- **Same `siteKeyId`, different display** ("roll"/"regenerate" that keeps the id, e.g. Stripe-style rolling): CONFLICT
  on the entry until `check` answers: old value `invalid` (twice) → entry `gone` (reason `rolled`), row re-discovered as
  a new `found` entry keeping the `siteKeyId`; old value still `valid` → the site is in its own overlap period; keep
  CONFLICT and tell the human.

### 6.4 A site that hides keys

| what the site shows                                | best possible grade for non-minted keys | revoke by Keyrack                                                                                                                                                                                                 |
| -------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| prefix + head + tail                               | STRONG                                  | minted and linked                                                                                                                                                                                                 |
| tail only / prefix only                            | PROBABLE (STRONG after a human pick)    | minted (pinned by creation diff/siteKeyId); linked only after pick                                                                                                                                                |
| name + dates only                                  | PROBABLE                                | minted keys whose unique label is the `rowText`; never others                                                                                                                                                     |
| no list at all (key shown once, nothing to manage) | NONE                                    | never; `revocable: false`. Rotate = `--replace-only`; the human deletes the old key by hand; Keyrack marks it `revoked` only when the human says so (`keyrack forget --revoked-by-hand`) and `check` says invalid |

### 6.5 One key in five places with mixed grades

Worked example (prod-backend): `.env` fingerprint, Keychain fingerprint, GitHub secret delivery, Vercel name+date, shell
history finding.

- `where`: five lines as in 2.3.
- `rotate`: writes .env, Keychain, GitHub (confirmed), asks about Vercel (H) or lists it (A: exit 2 with `next: human`
  "approve Vercel in the popup or update it by hand"), lists the history line as manual.
- `--finish`: OpenAI shows last used. If Vercel really held the old key and the deployment uses it, last used keeps
  moving → hold, and health names Vercel as the likely user. If quiet → revoke; Vercel is listed as a stale copy.
- `revoke` (no rotation): blast radius lists Vercel under "will break".

### 6.6 Locked store (1Password locked, CLI signed out)

- `where`: the place shows `couldn't check (1Password locked)`, never "not there".
- `get`/`rotate`: preflight exit 2 before minting. Nothing changed.
- During `--resume`: that place stays `todo`; exit 3; `next: human: unlock`, `agent: keyrack rotate --resume`.
- `revoke`: site revoke goes ahead only if the user accepts that the 1Password copy will be deleted later (H prompt; A:
  exit 2). The pending delete is retried by `sync`.

### 6.7 Offline site, signed out, or re-auth wall

`discover`/`check` → `unknown`, never `gone`/`invalid`. `rotate` refuses to start (preflight). `--finish` holds (exit 2
for H/A, health yellow for N; after 3 days of holds, red). `revoke` exit 2 "sign in to OpenAI in Chrome". N never opens
a visible login page; it records "signed out of OpenAI" in health.

### 6.8 Conflicting evidence

Examples that set CONFLICT:

- a place fingerprint-matches entry A, but its mask fits the row linked to entry B;
- a delivery pointer exists but the store's updated time is later than our write and the store is readable and holds a
  different value (someone else wrote it);
- `check` says invalid twice while discover still lists the row as active (disabled key? rolled?);
- the same `siteKeyId` reappears after `gone`;
- two entries claim the same row.

Effect: every entry involved is frozen for rotate/revoke/link (reads still work; `get` keeps reusing a key whose value
checks valid). `keyrack resolve <id>` (H only, interactive) shows each piece of evidence with its source and time and
offers the only safe outcomes: pick which entry owns the row (→ STRONG, `human-pick`), mark a place "holds another key",
or `forget` an entry. A/N: exit 2 / health red.

### 6.9 Two machines

The ledger is per machine. A key minted on the laptop is `found` on the desktop after `discover`. Usage from the other
machine shows up only as last-used, which is exactly why "used after rotation" holds the finish. (Multi-machine ledgers
are out of scope; noted as Q5.)

---

## 7. Gaps against the code today, and where each belongs

Phases from `docs/keyrack-v2-plan.md` §9. Python is frozen as the working product except for safety fixes; new behaviour
lands in the Deno build. "Python fix" items are small and worth doing now because they are safety bugs or cheap.

| #   | gap                                                                                                             | today (read in the code)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | belongs in                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| G1  | `origin` / `management` / `valueKnown` flags                                                                    | only `source` (`extension`, `import`, `adopted:<store>`); no management concept                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ledger types: Phase 2 (`src/core/ledger.ts` reads old rows into the new shape); written by Phase 4             |
| G2  | grades EXACT…CONFLICT with `evidence[]`                                                                         | `siteRecord.confidence` certain/strong/weak/ambiguous; no PROBABLE/NONE/CONFLICT, no evidence list                                                                                                                                                                                                                                                                                                                                                                                                                                     | Phase 4 (with discover/link), using key-masks.md                                                               |
| G3  | `expired`, `gone` statuses; `invalid` → verification                                                            | statuses: pending, active, invalid, retiring, revoked, orphan; expiry only a `list` warning                                                                                                                                                                                                                                                                                                                                                                                                                                            | Phase 4; read-compat in Phase 2                                                                                |
| G4  | `lastUsed` stored on the entry, shown in `list`                                                                 | only Cloudflare `last_used_on`, fetched inside `rotate --finish`, not stored                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Phase 4; per-site last-used visibility as a site-brief field (Phase 2 brief schema: `keysPage.lastUsed: minute |
| G5  | `permsSource` grouped recorded/verified                                                                         | values recipe/user/import/site/cloudflare-api exist                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Phase 4 (display only)                                                                                         |
| G6  | `discover`                                                                                                      | not built (`rows` job, `mask_fits`, Cloudflare token API exist)                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Phase 4 (planned)                                                                                              |
| G7  | `where --site`, `mask` certainty, unknown values                                                                | scanner finds **ledger** values only (hint then hash); unknown keys appear only as names in `where --repo` (`key_id: null`)                                                                                                                                                                                                                                                                                                                                                                                                            | Phase 4                                                                                                        |
| G8  | `identify`, `link`, `forget`, `match --pick`, `resolve`                                                         | `import` (env file only), `match` (no pick)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Phase 4                                                                                                        |
| G9  | rotate preflight (stores ready, site signed in) before minting                                                  | **Python done (2026-12-05); TS port pending.** `Rotator.preflight` probes every write target's store plus the recovery store (`status()`, deduped) before the old row is touched; any not ready → `needs_human`, exit 2, `reason: locked_store`, `notReady[]`, nothing changed, no mint (`--dry-run` reports the same). Not done: site signed-in check (the mint still fails cleanly and restores), `.env` in another project (still `failed` → `--resume`), `--allow-partial`                                                         | Phase 4 for the rest                                                                                           |
| G10 | per-place approval for unconfirmed places; `--include-unconfirmed` refused under `--json` without approval      | global flag, accepted from anyone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Phase 4 (+ popup approvals G15)                                                                                |
| G11 | usage-aware finish: day granularity, 7-day grace without signal, hold when places are left and no signal        | **Python done (2026-12-05); TS port pending.** The rotation records `manual[]` (kind + var, no paths), `unwritable[]` and `graceSet`. `--finish` with no usage signal: places left (unconfirmed / by hand / unwritable) → `result: held`, `reason: unknown_usage`, `left[]`, exit 2, never revoked; none left → waits 7 days after `writtenAt` unless the user gave `--grace`. With a quiet signal, leftovers are listed as `stale[]`. Not done: day granularity, `--accept-unknown-usage` (the escape is `keyrack revoke <id> --yes`) | Phase 4 for the rest                                                                                           |
| G12 | revoke gates: blast radius, in-use check, typed name for non-minted, row-only revoke rules                      | revoke needs `--yes` + row confidence certain/strong; no usage or places check. **`revoke --json` Python done (2026-12-05); TS port pending:** `cmd_revoke` prints `keyrack.result/1` + `reason` (`ambiguous`, `not_found`, `needs_confirmation`, `helper_down`, `site_failed`, `not_confirmed`, …), `candidates`, `already: true` for a revoked key (exit 0), `display`; never values. Without `--yes` under `--json`: exit 2 `needs_confirmation`                                                                                    | Phase 4 (gates); blast radius in `--dry-run` still open                                                        |
| G13 | unique id resolution for revoke                                                                                 | **Python done; TS port pending.** Revoke/match (helper) use `kglabels.resolve_id`. 2026-12-05: the CLI `revoke` sends the resolved full id and also takes a unique label; `check <id>`, `rotate --finish/--resume <id>` (among retiring / open rotations, so a label finds the old key), `sync <id>` and `perms --verify` resolve one key via `kgwhere.resolve` (exit 2 + candidates when several fit); `Rotator.finish` and `Flow.sync` take an exact id only                                                                         | done                                                                                                           |
| G14 | JSON envelope with `next[]`, `who`, `candidates[].choose`, `reason`                                             | `human{action,then}`, `candidates` on get/up/label                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Phase 2 for `get`/`check` (parity read side), Phase 4 for the rest; MCP tool outputs in Phase 3                |
| G15 | popup approvals (`--approval <id>`)                                                                             | none; agents can pass `--yes` and every flag                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Phase 4 (helper + popup), on the pairing-token auth from Phase 2 item 5                                        |
| G16 | `--unattended` mode and its whitelist; `health.json`                                                            | `rotate --finish` is "nightly-friendly"; no mode, no digest                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | logic Phase 4; launchd/systemd job Phase 6                                                                     |
| G17 | `keyrack health` and the `doctor` key section                                                                   | `doctor` counts pending deliveries and interrupted mints only                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Phase 4                                                                                                        |
| G18 | `list` columns KIND/MATCH/USED, grouping, `--long`/`--all`                                                      | one line per key: id, label, site, status, hint, account, stores, perms, expiry, check                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Phase 4 (`list --json` keys stay a superset for differential tests)                                            |
| G19 | interrupted mint recovery via discover                                                                          | `pending` row + "check the site's keys page" note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Phase 4                                                                                                        |
| G20 | `rotate --replace-only`, `--abort`, re-run = resume                                                             | `--resume` exists; re-running `rotate <id>` on a retiring row refuses                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Phase 4                                                                                                        |
| G21 | cleanup findings with severity, public-repo check, fix command                                                  | findings "key in shell history" / "key in git history" with advice                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Phase 4                                                                                                        |
| G22 | `label_taken` against site names seen by discover                                                               | uniqueness only among ledger labels                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Phase 4 (needs G6)                                                                                             |
| G23 | `invalid` needs two clear answers 10 min apart before acting                                                    | **Python done (2026-12-05), same fields as `keyrack-next check`:** the first clear "unauthorised" sets `checkFailedAt` and reads `validity: unknown` ("the site said unauthorised once; checking again later"); a second ≥ 10 minutes later sets `invalid` (status `invalid`) and drops `checkFailedAt`; a valid answer drops it. `tests/deno/DIFFERENCES.md` D17 no longer applies (Deno side to remove)                                                                                                                              | Phase 4 (rest: `get` reuse rules)                                                                              |
| G25 | `{scope:NAME}` in recipe click text (pick the user's org/project from `--scope NAME=value`)                     | **Python done (main session, 2026-12-05); TS port pending:** `render_scope` in the helper's get path turns it into an anchored case-insensitive `textRe` (words joined by space/`-`/`_`); a missing scope → 400 "pass --scope NAME=<name>". Python lint accepts it (no warning). Used by `recipes/supabase.json`                                                                                                                                                                                                                       | Deno: render in the job path and accept it in the TS lint                                                      |
| G24 | MCP tools `keyrack_discover`, `keyrack_identify`, `keyrack_link`, `keyrack_health`; `approval` on revoke/rotate | MCP table lists get/where/rotate/list/check/revoke                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Phase 3 (schemas), wired in Phase 4                                                                            |

---

## 8. Open questions for the user

- **Q1. Human pick raises the grade.** May a human's `match --pick` lift PROBABLE/AMBIGUOUS to STRONG (allowing
  rotate/revoke with approval)? It bends "confidence is never upgraded". Recommended: yes, recorded as `human-pick`
  evidence with time, never EXACT.
- **Q2. Popup approvals for agents.** Should risky actions from agents (revoke of non-minted keys, unconfirmed places,
  `--grace 0`) require a click in the Keyrack popup instead of trusting `--yes`? Recommended: yes; it is the only
  consent an agent can't fake.
- **Q3. Grace without a usage signal.** 7 days instead of 3 for sites that don't show last used? And should `--finish`
  hold (not revoke) when places were left unconfirmed and there's no signal? Recommended: yes to both.
- **Q4. Nightly minting.** Should the unattended run ever mint (`rotate --expiring`), or only finish and check?
  Recommended: off by default; opt-in per config, managed keys only, no unconfirmed places.
- **Q5. Revoking discovered keys Keyrack never held.** Allow it at all (typed name, unused 30+ days), or only ever print
  "revoke it on the site yourself"? Recommended: allow for H only, under those conditions.
- **Q6. `invalid` from one answer.** Require two clear "unauthorised" answers 10 minutes apart before a key is treated
  as dead? Recommended: yes.
- **Q7. Multi-machine.** Out of scope for now (a key from another machine is just `found`)?

## 8. Decisions taken (2026-12-05)

Settled with the recommended defaults. The maintainer asked for these to be decided, not asked.

1. **A human's `match --pick` can raise a grade to STRONG.** An agent's pick never does.
2. **Risky agent actions need a click in the Keyrack popup.** `--yes` from an agent isn't enough for rotate or revoke of
   `linked` keys, or for anything with an unconfirmed place.
3. **Sites with no usage signal:** finishing a rotation waits 7 days and holds if any place is unconfirmed.
4. **The nightly job never creates keys.** It only checks, warns, and finishes rotations that meet the rules.
5. **Discovered keys whose value Keyrack never held** can be revoked only by a human, pinned by the site's own id, and
   only if unused for 30+ days.
6. **A key is `invalid` only after two clear "unauthorised" answers** at least 10 minutes apart. One failure is "check
   failed, will retry".
7. **Backup copy:** none by default; Keyrack reads from where the key already lives. The user's primary vault is the
   backup when there is one. Keychain is a last resort, used only when a key lives only in write-only stores, and
   Keyrack says when it does that. **Superseded 2026-12-06** (both builds): the Keychain is on by default for every
   project and can be turned off (`"keychain": false`, global or per project); it is always the safety net that holds a
   new key temporarily when every chosen delivery fails ([stores.md](stores.md#model)).
8. **`keyrack init`** shows the summary and waits for one Enter. It never links or changes anything silently.
9. **`.keyrack.json`** is committed by default (names and needs only). Personal choices go in a gitignored
   `.keyrack.local.json`.
10. **Teammates** each get their own keys from their own accounts by default. A shared team vault is supported when the
    repo declares one (Doppler/1Password/Infisical).
