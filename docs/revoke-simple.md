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
   aria-label, title, data attribute, value and link in it. Tools, tried in order; the first that points at exactly one row
   wins (`src/core/rowfind.ts`):
   - the site's own key id from the ledger;
   - our name anywhere in the row: whole, cut off with an ellipsis, or glued to a badge, prefix or suffix; case and
     zero-width characters are ignored;
   - the masked display;
   - the only new row since the mint;
   - the only row on the page.

   When several rows share the winning tool, the row with the most tools agreeing wins (a name that is whole beats a longer
   name that merely contains ours). If they still tie, nothing is pressed and the candidates are listed for
   `keystand match <id> --pick`.
2. **Ask.** A match is *clear* if the site's id, our name (whole or cut) or the mask agreed. A clear match deletes with no
   question. A low-probability best row (ours only inside a longer name, or only "the only row", or "the only new row")
   asks once: "are you sure", answered by a person's typed yes at a terminal, by `--sure`, or skipped by `revoke_approval`
   `trusted_own`/`trusted`. No nonce, no terminal-only gate, no bands.
3. **Delete.** Press the delete control inside that row (or its menu), once. Press the confirm in the dialog that opened
   from our press; it need not name the key. One check stays, because it costs nothing: a dialog that visibly shows a
   clearly different key's name than ours stops. Native confirms: OK on the recipe's text. Never a bulk control. Never
   retried.
4. **Verify.** Reload the list. Gone = our row is not on it (a longer name is not our row) and the list is drawn (other
   rows, an empty list, "No API keys", a loaded table without ours). If the list never loads, the answer is "could not
   verify", not a failed delete; `keystand check` settles it.
5. **Already gone.** The list loaded (twice, a beat apart) and no row looks like our key, or the list is empty: the ledger
   row becomes revoked with the note "not found on the site, assumed already deleted", then the stored copies are cleared by
   the usual marker-and-id rule. A page that merely failed to load is never taken for this: a row must carry the recipe's
   control, or the list must say it is empty.
6. **Report.** Every result carries `matchedBy` (tool names and score), `score` and `confirmed` (`none`, `person`, `flag`,
   `setting`).

## Kept

Never a key in a log, the ledger or a command line; stores only through the runner, deleting only what carries our marker
and id; a key Keystand never held that was used in the last 30 days (or undated) needs that person's explicit yes; a pending
ledger row first for mints; one row, one press per revoke.

## Removed

Pinned-row confidence gates, the name-whole and drawn-whole veto, fingerprint uniqueness, the mask-mismatch cap, the TTY and
nonce yes, ask bands, `revokeGate`'s grade, owner, conflict and vault-facts refusals, and the strict proof (`goneLook`'s
before-press bookkeeping) for the Playwright path.

## Engines

Playwright runs the simple finder. The Chrome extension keeps its earlier similarity rule (`extension/engine.js`); a revoke
through it says so in the result's `notes`. It is never silently stricter or looser than it says.

## Tests

`tests/deno/revoke_simple_test.ts`: the finder on plain data, and fake pages in a real Chromium for a single "Actions for
<name>" row, a name with badge and suffix text, a cut name, two similar rows, two identical rows, an empty list, a list that
never loads, a dialog naming another key, a low-probability match that asks once, and our row without a button (no other
row's button is ever pressed).
