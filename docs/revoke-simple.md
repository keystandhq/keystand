# Revoke, simple (decided 2026-12-18)

The maintainer's order: "I need that guard rethought completely. Our whole project is getting hurt because the way we
delete keys is too guarded to do anything. Come up with something way simpler and more direct, less guards." Earlier the
same day: "Just allow keystand to delete keys. Any keys in there. Period. And you just have multiple matching tools.
Nothing strict." and "It's just an are-you-sure question: a double question." Then: "Are you sure only matters if key
choice is low probability. If very sure it is the intended key, no are-you-sure needed."

Why: on 1.0.31, on pages where the key's name was plainly in the list, revoke refused ("could not be told apart", "a
longer name", "keys list did not load again", "match_none" for keys already gone). 117 keys were never deleted.

## The design

1. **Find.** Read every row on the keys list. Each row is a set of strings: its text, each text node, and every
   aria-label, title, data attribute, value and link in it. Tools, tried in order; the first that points at exactly one
   row wins (`src/core/rowfind.ts`):
   - the site's own key id from the ledger (taken from the create response at the mint, 2026-12-18: certain; found in
     the row's text, links, data attributes, aria-labels or id; two rows with it are a tie);
   - our full random-first name (`ks-k7f2-myapp`) in exactly one row, or, when the site cut the rest, its random part
     (`ks-k7f2`) in exactly one row: clear (`name-rand`). The part is found through what sites do to names: any case,
     cut after it, its dash shown as `_`, `.` or a space, or dropped (`ksk7f2myapp`); snake names (`ks_k7f2_myapp`)
     carry the same part. Older names (`keystand-myapp-k7f2`) have none and match by the name tools below;
   - our name anywhere in the row: whole, cut off with an ellipsis, or glued to a badge, prefix or suffix; case and
     zero-width characters are ignored;
   - the masked display;
   - the only new row since the mint;
   - the only row on the page, and only when the ledger knows no name, id or mask of ours at all (see "2026-12-21: the
     only row left is not ours" below).

   When several rows share the winning tool, the row with the most tools agreeing wins (a name that is whole beats a
   longer name that merely contains ours). If they still tie, nothing is pressed and the candidates are listed for
   `keystand match <id> --pick`.
2. **Ask.** A match is _clear_ if the site's id, or our name (whole, cut, or its random part), points at that row and at
   no other row on the page. A clear match deletes with no question. **The mask only agrees, never decides alone**
   (decided 2026-12-20 by the maintainer, after the 2026-12-20 security review, finding 4): many sites show every key as
   the same prefix and bullets, or only its last few characters, so the user's own key can look exactly like ours, and a
   mask-only match would delete it with no question. A low-probability best row (the mask alone, a mask that fits
   several rows, our name in two rows told apart only by the mask, ours only inside a longer name, or only "the only
   row", or "the only new row") asks once: "are you sure", answered by a person's typed yes at a terminal, by `--sure`,
   or skipped by `revoke_approval` `trusted_own`/`trusted`. No nonce, no terminal-only gate, no bands.
3. **Delete.** Press the delete control inside that row (or its menu), once. Press the confirm in the dialog that opened
   from our press, once; it need not name the key. The confirm is never pressed again by script and never escalated to a
   trusted click; the row's delete control or menu item gets at most one trusted click, and only where
   `elementFromPoint` lands on it, else the revoke stops (`trusted-click-covered`; 2026-12-21 security review, H1 and
   H2). One check stays, because it costs nothing: a dialog that visibly shows a clearly different key's name than ours
   stops. Native confirms: OK on the recipe's text. Never a bulk control. Never retried.
4. **Prove** (maintainer decision 2026-12-18; `src/playwright/revoke_proof.ts`). After the delete press is confirmed and
   the dialog is closed, the revoke counts as done by the cheapest sufficient evidence, in this order, without waiting
   10 minutes:
   - (a) **request**: the runner watches (memory only; bodies are never kept) the network request the press made. A 2xx
     answer to a DELETE, POST, PATCH or PUT on the recipe's own domains whose URL or body names OUR site id, our whole
     name or the random part of the name we made = the server confirmed the delete. A 2xx DELETE that names another
     key's id and not ours is the wrong key: the answer is `needs_human` (`wrong_key`), nothing deleted. That is said
     only when the ledger holds the site's own id for our key; without one, an id in the request says nothing about
     whose it is, and (b) and (c) decide.
   - (b) **check**: right after, the helper checks the stored key with the recipe's check. 401/403 = dead. A 2xx = the
     key still works = **failure** (`key_still_valid`): reported, never retried, the stores and the ledger row are kept.
     (b) saying valid beats (a) and (c).
   - (c) **list**: reload the list. Our row gone and the list drawn (other rows, an empty list, "No API keys", a loaded
     table without ours) = gone.
   - (d) otherwise `unverified` ("pressed, unverified"): the stores stay until a later `keystand check` sees 401 (the
     two answers 10 minutes apart rule stays only here).

   Any one of (a), (b), (c) is enough; stores are deleted only after one of them. The result and the key's history carry
   `proof`: `request`, `check`, `list` or `unverified` (words only). The extension path has no request watcher: its
   proof is (c) then (b).
5. **Already gone.** The list loaded (twice, a beat apart) and no row looks like our key, or the list is empty: the
   ledger row becomes revoked with the note "not found on the site, assumed already deleted", then the stored copies are
   cleared by the usual marker-and-id rule. Since the 2026-12-21 security review (M2) the stored key is checked first
   when the recipe has a check: still 2xx = not gone, `key_still_valid`, nothing deleted anywhere; gone only by a list
   answer (step 6) with no check to agree = `partial`, `could_not_verify`, stores kept until a later `keystand check`
   sees 401. A page that merely failed to load is never taken for this: a row must carry the recipe's control, or the
   list must say it is empty.
6. **List answers (2026-12-18).** While the list loads the runner reads its JSON answers in memory (summary only, never
   the body: `src/playwright/listtrace.ts`). Ours in a successful answer: wait up to ~30 s for the row. A successful,
   unpaged keys-list answer without ours (other keys): already gone, `matchedBy` `list-response`, instead of guessing
   from empty-state words, and the stores wait for the check (step 5). Since 2026-12-21 (security review M2) a keys call
   is told by the address's path only, and an empty list or records that aren't keys prove nothing; the extension reads
   the answers with native functions captured when its hook loads. No answer read: the old rule (words on the page, else
   "did not load").
7. **Report.** Every result carries `matchedBy` (tool names and score), `score`, `confirmed` (`none`, `person`, `flag`,
   `setting`) and `proof`.

## Kept

Never a key in a log, the ledger or a command line; stores only through the runner, deleting only what carries our
marker and id; a key Keystand never held that was used in the last 30 days (or undated) needs that person's explicit
yes; a pending ledger row first for mints; one row, one press per revoke.

## Removed

Pinned-row confidence gates, the name-whole and drawn-whole veto, fingerprint uniqueness, the mask-mismatch cap, the TTY
and nonce yes, ask bands, `revokeGate`'s grade, owner, conflict and vault-facts refusals, and the strict proof
(`goneLook`'s before-press bookkeeping) for the Playwright path.

## Engines

Playwright and the Chrome extension both run the simple finder (the extension's copy is in `extension/engine.js`,
checked against `src/core/rowfind.ts` by `tests/deno/rowfind_ext_test.ts`).

A recipe with `revoke.unsupported`, or a `oneKey` + `regenerate` site, never reaches the finder: the revoke answers
early (`revoke_unsupported`, `no_delete_regenerate_only`) before any approval or job.

## Compatibility (what the old rule did, what this does)

Recipes are unchanged: no `revoke` field of any recipe was touched; the same row button, menu item, confirm,
`goneStatus`, `overlayConfirm`, `inlineConfirm`, `expire`, `listSelector` and `nativeConfirm` run through the same
`runRevoke`. Only the choice of row and the proof differ. The extension's page code (`engine.js`, `background.js`) is
untouched.

Method: every revoke test of `tests/deno` (pw_run_test, pw_revoke_wire, pw_revoke_reload, pw_revoke_unit, page_revoke,
found_revoke, name_alone_pin, similarity, carry_*, differences, engine7_jobs, lifecycle, multi_machine, pw_row_finder)
was run against the new code in a real Chromium on 1.0.31's fake pages; each case is "old rule deleted" or "old rule
refused".

- **Old rule deleted, new code does not delete: none.** Every old "revoked" case still revokes (the plain dialog,
  Deepgram's overlay, goneStatus, expiry, native confirm, typed confirm, menu, listSelector, the fetched-list cases).
  The only changed outcomes for old "deleted" cases are in the proof wording: a list that never draws again is now
  `unverified` ("could not verify") instead of an `error` "not proven gone"; the row was still pressed once either way.
- **Old rule refused, new code deletes** (all because the maintainer wants the strict gates gone; none is a wrong-row
  case, in each the row's own name or id is ours):
  1. a ledger mask that fits no row, with our name in one row (pw_run_test hidden-column, pw_revoke_wire "display on no
     row");
  2. the site's id on a row whose mask differs from the ledger's (pw_revoke_wire);
  3. a key with no pinned row, a conflict, a vault-adopted key or an unknown owner (helper gate; the ordinary yes is
     still needed);
  4. a discovered key with no site id (gate `not_pinned`; the 30-day-use person's yes is kept);
  5. a name glued to a badge or suffix, a cut name, a single "Actions for <name>" row (the 1.0.31 real-site refusals).
- **Old rule asked a person, new asks only when unsure:** a lookalike alone (`ks-name.bak`) asks once and `--sure` or a
  typed yes answers it; nonce and TTY-only are gone.
- **Old tests changed (and why):** pw_revoke_wire (display-on-no-row, id+mask-mismatch, and the four similarity cases
  rewritten to the new outcomes); pw_run_test (one: the mask-veto steps); pw_revoke_reload (the "not proven gone" error
  text became `unverified`); found_revoke (`not_pinned` gate, then `no_row_identity`); name_alone_pin (gate and conflict
  now allow with the yes); similarity_wire (nonce tests removed, Playwright job facts added); _pw_tier (smoke names);
  lifecycle and multi_machine (the gate no longer refuses not_pinned, conflict, unknown owner or a vault-adopted row;
  rotate still waits for a pick). No test was loosened beyond these.
- **Old tests retired or flipped at the 1.0.32 release gate (2026-12-18), each encoding a removed gate:**
  - engine7_jobs "a clicked row showing another display is refused after the click": retired (the display check after
    the click is gone; the proof is the row being gone). "revokeOnSite queues revokeJobArgs' job": now compares with the
    simple job (`revokeJobArgs(..., true)`), which is what the helper hands the extension.
  - found_revoke "with nothing to find the row by, nothing is revoked": flipped; a found key with only a masked display
    is revoked on the person's yes (the finder looks for the row; `no_row_identity` is gone).
  - pw_run_test (and the smoke set) "an inline-block with no gap after our name is part of a longer name: never
    revoked": flipped to "our name glued to a badge is our row": revoked, found by the whole name, no ask (case 5
    above).
  - engine.test.js "rows without any masked key": the last bare-table click now reads as a low-probability match and
    asks; the test asserts the ask, then `sure` clicks.
  - trust canary `revoke-first-row` (the tie margin of the old similarity rule): re-aimed at the one-control-per-row
    selector rule (`if (els.length !== 1)` in `extension/engine.js`); docs/trust-eval.md follows.
  - `security/claims.json`: the revoke job's key reveal now lists the `, true)` call.

## Method auto

Decided 2026-12-19 by the maintainer, for recipes that say `revoke.method: "auto"` and for no other. The row is found as
above. What changes is who names the controls: the engine, not the recipe.

- Code: `src/playwright/revoke_auto.ts` (the flow), `src/core/revoke_auto_pick.ts` (the chooser, pure),
  `src/core/icon_shapes.ts` (icon classes and path starts), `src/playwright/row_controls_page.ts` (in-page readers),
  `src/core/revoke_why.ts` (reason codes). `src/playwright/revoke.ts` (the named method) is not touched; the dispatch is
  one `if` in `src/playwright/revoke_row.ts`.
- Our row's controls are read after the pointer is moved over the row (a hover is not a press), so controls drawn only
  on hover count. A control with no name is hovered once more to read its tooltip.
- Pick order in the row: the one delete, else the one menu, else the one control with no name. Our key's own name and
  mask never name a control. Copy, show, edit, regenerate and the like are never candidates.
- Before the press everything drawn is marked. After it, only what is new is read: that is "the layer our press opened",
  whether it is a dialog, a menu in a portal, a popover or two buttons inside the row.
- Proof (c) for auto: the list loaded again and drawn (another row, the table's headers, the site's "no keys" words, or
  our key gone from the list's own JSON answer) without our row. With `revoke.verify` (the steps Muse verified its
  delete by: goto or reload, wait-list-drawn, expect-absent, expect-text, expect-count-drops), those steps are run
  instead, read-only, and are route (c): all must hold, and our key must have been looked for on a page loaded after the
  press. There, a keys page that drew without our key's name anywhere counts as the list without our row. A toast alone
  proves nothing; a list that did not draw proves nothing.
- Reason codes (`src/core/revoke_why.ts`, a closed list, both methods): `list-not-loaded`, `row-not-seen`,
  `row-not-found`, `two-rows`, `approval-needed`, `opener-not-found`, `two-controls`, `menu-item-not-found`,
  `confirm-not-found`, `two-confirms`, `another-keys-row`, `still-there`, `proof-unclear`, `email-confirm-pending`,
  `native-prompt`, `row-not-pinned`, `signed-out`, `off-domain`, `refused`, `wrong-key`, `not-approved`, `unsupported`,
  `needs-playwright`, `other`. A revoke that did not delete carries one as `why` in `keystand revoke --json` (a last
  line "reason code: ..." for a person) and as `why=<code>` in the dev test log's `detail`; one that did delete logs
  `proof=<request|check|list>`. The maintainers' own report (in their private repo) counts those by reason and site
  (words and counts only).
- Not in auto yet: `goneStatus` rows (a row that stays, marked revoked), `mode: "page"`, several pages (`rowOpen`,
  `after`, and a panel: `revoke.panel`, engine 16), `expire`. Those sites keep the named method.

## Tests

`tests/deno/revoke_proof_test.ts`: the request judgement, the decision table, the runner on fake pages (DELETE naming
our id, no request, a failed DELETE, a DELETE naming another key, a list that never loads) and the helper route with the
runner and the check stubbed (request + check 401, request + check 200 = failure, check alone, list alone, nothing
decisive, wrong key).

`tests/deno/revoke_simple_test.ts`: the finder on plain data, and fake pages in a real Chromium for a single "Actions
for
<name>" row, a name with badge and suffix text, a cut name, two similar rows, two identical rows, an empty list, a list
that never loads, a dialog naming another key, a low-probability match that asks once, and our row without a button (no
other row's button is ever pressed).

`tests/deno/row_identity_test.ts`: the id in a link among nine lookalikes, two rows with the id (refused), a name cut to
its random part, a list answer with our id and rows drawn 13 s late, a list answer without ours, an empty list answer,
no list answer, an old-format ledger row, and the create-response id's ledger pin.

## 2026-12-21: the only row left is not ours

Decided 2026-12-21 by the maintainer. A list that loaded with exactly one row, which shows neither our site id, nor our
name (whole, cut, partial or its random part), nor our mask, is the user's own key: it carries another identity (a
different name, a different site id). Ours is not there, so it is "already gone" (step 5: recorded as revoked with "not
found on the site, assumed already deleted", stores by the marker-and-id rule), never deleted by position. Before this,
`only-row` (or `new-row` with one row then and now) picked it as a low-probability match, and `--sure` or a
`revoke_approval` of `trusted_own`/`trusted` deleted it. The position tools now point at the one row only when the
ledger row has no name, no site id (6+ characters) and no mask at all; that still asks once. A mask match on the one row
still picks it and asks (the mask agrees, never decides alone). Lists of two or more rows are unchanged. The core
(`decide` in `src/core/rowfind.ts`, `IDENTITY`, `hasEvidence`) and the extension's copy (`extension/engine.js`,
`ks-rowfind` markers) agree. Tests: `tests/deno/rowfind_clear_test.ts` ("only row"), `tests/deno/rowfind_ext_test.ts`
(parity vectors), `tests/revoke_simple_ext.test.js` (nothing pressed on a real page, not even with `sure`).

## 2026-12-20: the mask only agrees

Decided 2026-12-20 by the maintainer after the security review's finding 4: a site that shows every key as the same
prefix and bullets let a mask-only match (`mask` + `only-row`, `clear: true`) delete the user's own key with no
question. Now `clear` needs the id or one of our name tools (whole, cut, random part) on the picked row and on no other
row; the mask, the position tools and a partial name ask once. `stillOurs` still counts the mask (it only keeps a delete
from being called proven). The extension's copy of the finder (`extension/engine.js`, between the `ks-rowfind` markers)
now matches the core exactly, `name-rand` included. `only-row` and `new-row` were already below the bar; they do not
prove a row is new (the position is the one recorded at the mint), so they keep asking.

Names: the random part is found through case, a cut after it, and its dash shown as `_`, `.`, a space or dropped. No
name change was needed: the current names (`ks-<4 random>-<project>`, lowercase letters and digits, unique part first,
at most 23 characters) already survive the transformations seen on real sites. Tests:
`tests/deno/rowfind_clear_test.ts`, `tests/deno/rowfind_ext_test.ts` (parity vectors); `tests/engine.test.js` and
`tests/revoke_safety.test.js`: seven press tests found the row by the mask alone and now pass `sure` (some first assert
the ask): they encoded "the mask alone is clear".
