// Why a revoke stopped: one code from a closed list, for both delete methods (the recipe's named controls and
// `revoke.method: "auto"`; decided 2026-12-19 by the maintainer). Logging only: no code changes what a revoke does.
// It rides on the runner's answer as `why`, and the maintainers' dev test log keeps it (`detail`: "why=<code>").
// Pure: fixed words in, a fixed word out. Never page text, a name or a key.

export const REVOKE_WHY = [
  "list_not_loaded", // the keys list never drew
  "row_not_drawn", // the site's own list answer holds our key, its row did not draw
  "no_row", // the list drew and no row looks like our key (before a press: the key is already gone)
  "tie", // several rows match equally well
  "ask", // the best row is a low-probability match and nobody said yes
  "no_delete_control", // our row has no control that deletes (or what its one opener opened is not a delete)
  "two_controls", // two controls in our row could be the delete, or the recipe's control matched several
  "menu_no_delete", // the row's menu opened and holds no single delete item
  "no_confirm", // a confirm was expected and none could be pressed (no button, no single field to type into)
  "two_confirms", // two buttons in what opened could be the confirm
  "dialog_other_key", // the confirm names another key that is on the list
  "still_there", // pressed and confirmed, and our row is still on the list
  "unverified", // pressed and confirmed, and nothing proved the key gone
  "native_prompt", // a browser prompt that is not a delete question was cancelled
  "row_changed", // the list drew itself again between the look and the press
  "signed_out",
  "off_domain",
  "refused", // a guard said no before anything was pressed (a bulk control, a recipe that is not well formed)
  "wrong_key", // the delete request named another key
  "other",
] as const;
export type RevokeWhy = typeof REVOKE_WHY[number];

export const isRevokeWhy = (v: unknown): v is RevokeWhy =>
  typeof v === "string" && (REVOKE_WHY as readonly string[]).includes(v);

/** The code for one of runRevoke's fixed sentences (src/playwright/revoke.ts) and the runner status it came with. The
 * sentences are matched by their fixed words; one that matches nothing is "other". */
export function whyOfReason(status: string, reason: string | null | undefined, verdict?: string | null): RevokeWhy {
  const r = String(reason ?? "");
  if (status === "needs-login") return "signed_out";
  if (status === "wrong-key") return "wrong_key";
  if (status === "unverified") return "unverified";
  if (status === "already-gone") return "no_row";
  if (verdict === "tie") return "tie";
  if (verdict === "ask") return "ask";
  if (/is on the site's list but/.test(r)) return "row_not_drawn";
  if (/did not load|still loading|words were masked/.test(r)) return "list_not_loaded";
  if (verdict === "none" || /cannot pin the key/.test(r)) return "no_row";
  if (/off the recipe's domains|left the recipe's domains|not on the recipe's own domains/.test(r)) return "off_domain";
  if (/row changed before the click/.test(r)) return "row_changed";
  if (/confirm dialog shows|shows another (row|key)|does not name our key|does not show our key/.test(r)) {
    return "dialog_other_key";
  }
  if (/native prompt/.test(r)) return "native_prompt";
  if (/menu item .* did not appear/.test(r)) return "menu_no_delete";
  if (/confirm buttons? (appeared|on the confirm page)|could not be told apart/.test(r)) return "two_confirms";
  if (
    /^no .* button \(the row control|no confirm button|no single text field|no single dropdown|confirm answered nothing|no control for step/
      .test(r)
  ) return "no_confirm";
  if (/still on the (page|keys list)/.test(r)) return "still_there";
  if (/not proven (gone|revoked)|could not be loaded again/.test(r)) return "unverified";
  if (/not one$|, not one|matched \d+ elements|controls match|names several row buttons/.test(r)) {
    return /^0 |matched 0 /.test(r) ? "no_delete_control" : "two_controls";
  }
  if (/names no row button|does not carry the recipe's row button|not a link to a confirm page/.test(r)) {
    return "no_delete_control";
  }
  if (status === "refused") return "refused";
  return "other";
}
