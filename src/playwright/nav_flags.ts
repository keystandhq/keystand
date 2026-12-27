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
// There is no marker file, env var or setting that turns one on or off for a user. Tests switch one off in-process
// (navFlagsOff) to prove the old stop still holds without it.
export type NavFlag = "KEEP_DISABLED" | "REPIN" | "SETTINGS_HUB" | "OPENVIA" | "BOX_UP" | "FIELD_NAME";

/** Test seam only: names put here are off in this process. Nothing in src/ writes to it. */
export const navFlagsOff = new Set<NavFlag>();

export function navFlag(name: NavFlag): boolean {
  return !navFlagsOff.has(name);
}
