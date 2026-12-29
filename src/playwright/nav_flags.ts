// The navigator's engine features (navmodel S5), ON in the product since 1.1.5. Each keeps its own safety rule where it is
// used (docs/invariants.md, "Navigator engine features"):
//   KEEP_DISABLED  revoke method auto: a type-to-confirm dialog's greyed confirm is listed only when nothing else could be
//                  the confirm and the dialog holds one field; it is pressed only once enabled, after our name was typed.
//   REPIN          revoke method auto: the list drew itself again before any press: looked at again until still and pinned
//                  again by the same rules, once only, never after a press.
//   SETTINGS_HUB   lint: a step label that is EXACTLY "Settings & Members" / "Settings and Members" is no risky area.
//   OPENVIA        revoke: the recipe's openVia words found by role when the exact text does not draw (ONE control whose own
//                  text is exactly the words); with no link pressed the list is never read as "already gone".
//   BOX_UP         revoke method auto: the one unticked, labelless "I understand" box of the dialog our press opened is read
//                  by its nearest ancestor's sentence (no other control inside).
//   FIELD_NAME     sign-in snapshot: a nameless aria text field takes the DOM field's words at the same place.
//   BOX_CELLS      (since 1.1.7) revoke method auto, plain-box lists: our name and our mask in two cells of one box are one
//                  row; only our key drawn twice (the same string in two places) stops the climb.
//   DELETE_OVER_REVOKE (since 1.1.7) revoke method auto: OUR row's one control opened a menu (even one drawn as a dialog,
//                  with no field, box or cancel); its one plain "Delete" beside items that only say "Revoke" is pressed
//                  once. Never with a bulk ("Revoke all") or regenerate-like item in that menu.
//   B64_WHOLE      (since 1.1.8) key read, ONE-value keys with the recipe's own prefix only: a value that starts with
//                  that prefix and runs on through base64's + / = is read and accepted whole (Teable), never cut at
//                  the first + / =. No prefix, no change.
//   BOX_CELLS also (since 1.1.8): the shared string must be in both leaves' visible TEXT (Tolgee: the name link and
//                  the Regenerate link both carry our id in their href; they are one row's cells, not two rows).
//   CHAT_NOTES     (since 1.1.9) revoke: before each press, Intercom's notification frames (iframe name starting
//                  "intercom-notification") are hidden in our tab (style only); nothing in them is pressed or read
//                  (Kong Konnect: a new account's welcome message lay over the row menu's Delete).
//   TYPE_ID        (since 1.1.10, src/core/revoke_auto_pick.ts typedWord, no flag) method auto's typed confirm: the
//                  dialog's "type <id> to" names one short letters+digits id drawn emphasised: that id is typed (Mixlayer).
//   ERROR_SHORT    (since 1.1.11, src/playwright/screen.ts, no flag) the error-text rule needs a line of at most 100
//                  characters (Morph's long "Notice to AI agents" paragraph held "not authorized").
// There is no marker file, env var or setting that turns one on or off for a user. Tests switch one off in-process
// (navFlagsOff) to prove the old stop still holds without it.
export type NavFlag =
  | "KEEP_DISABLED"
  | "REPIN"
  | "SETTINGS_HUB"
  | "OPENVIA"
  | "BOX_UP"
  | "FIELD_NAME"
  | "BOX_CELLS"
  | "DELETE_OVER_REVOKE"
  | "B64_WHOLE"
  | "CHAT_NOTES";

/** Test seam only: names put here are off in this process. Nothing in src/ writes to it. */
export const navFlagsOff = new Set<NavFlag>();

export function navFlag(name: NavFlag): boolean {
  return !navFlagsOff.has(name);
}
