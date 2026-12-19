// Why a revoke stopped: one code from a closed list, for both delete methods (the recipe's named controls and
// `revoke.method: "auto"`; decided 2026-12-19 by the maintainer). Logging only: no code changes what a revoke does.
// It rides on the runner's answer as `why`, and the maintainers' dev test log keeps it (`detail`: "why=<code>").
// Pure: fixed words in, a fixed word out. Never page text, a name or a key.

export const REVOKE_WHY = [
  "list-not-loaded", // the keys list never drew
  "row-not-seen", // the site's own list answer holds our key, its row did not draw
  "row-not-found", // the list drew and no row looks like our key (before a press: the key is already gone)
  "two-rows", // several rows match equally well
  "approval-needed", // the best row is a low-probability match and nobody said yes
  "opener-not-found", // our row has no control that deletes (or what its one opener opened is not a delete)
  "two-controls", // two controls in our row could be the delete, or the recipe's control matched several
  "menu-item-not-found", // the row's menu opened and holds no single delete item
  "confirm-not-found", // a confirm was expected and none could be pressed (no button, no single field to type into)
  "two-confirms", // two buttons in what opened could be the confirm
  "another-keys-row", // the confirm names another key that is on the list
  "still-there", // pressed and confirmed, and our row is still on the list
  "proof-unclear", // pressed and confirmed, and nothing proved the key gone
  "native-prompt", // a browser prompt that is not a delete question was cancelled
  "row-not-pinned", // the list drew itself again between the look and the press
  "signed-out",
  "off-domain",
  "refused", // a guard said no before anything was pressed (a bulk control, a recipe that is not well formed)
  "wrong-key", // the delete request named another key
  "email-confirm-pending", // pressed and confirmed, and the site says it sent an email that has to be answered first
  "not-approved", // a person or a setting said no, or nobody answered
  "unsupported", // the recipe says the site cannot delete its keys (or only regenerates them)
  "needs-playwright", // this recipe's delete runs only on the Playwright browser
  "other",
] as const;
export type RevokeWhy = typeof REVOKE_WHY[number];

export const isRevokeWhy = (v: unknown): v is RevokeWhy =>
  typeof v === "string" && (REVOKE_WHY as readonly string[]).includes(v);

/** The code for a revoke the helper itself stopped, before or after the runner (its own fixed `reason` words). */
export function whyOfHelper(reason: string | null | undefined): RevokeWhy | null {
  const r = String(reason ?? "");
  if (r === "revoke_unsupported" || r === "no_delete_regenerate_only") return "unsupported";
  if (r === "needs_playwright") return "needs-playwright";
  if (r === "signed_out") return "signed-out";
  if (r === "native_prompt") return "native-prompt";
  if (r === "wrong_key") return "wrong-key";
  if (r === "no_row_identity") return "row-not-pinned";
  if (/approv|denied|declined|consent/.test(r)) return "not-approved";
  if (r === "email_confirm_pending") return "email-confirm-pending";
  if (/unverified|pending/.test(r)) return "proof-unclear";
  return null;
}

/** The code for one of runRevoke's fixed sentences (src/playwright/revoke.ts) and the runner status it came with. The
 * sentences are matched by their fixed words; one that matches nothing is "other". */
export function whyOfReason(status: string, reason: string | null | undefined, verdict?: string | null): RevokeWhy {
  const r = String(reason ?? "");
  if (status === "needs-login") return "signed-out";
  if (status === "wrong-key") return "wrong-key";
  if (status === "unverified") return r.startsWith("email-confirm-pending") ? "email-confirm-pending" : "proof-unclear";
  if (status === "already-gone") return "row-not-found";
  if (verdict === "tie") return "two-rows";
  if (verdict === "ask") return "approval-needed";
  if (/is on the site's list but/.test(r)) return "row-not-seen";
  if (/did not load|still loading|words were masked/.test(r)) return "list-not-loaded";
  if (verdict === "none" || /cannot pin the key/.test(r)) return "row-not-found";
  if (/off the recipe's domains|left the recipe's domains|not on the recipe's own domains/.test(r)) return "off-domain";
  if (/row changed before the click/.test(r)) return "row-not-pinned";
  if (/confirm dialog shows|shows another (row|key)|does not name our key|does not show our key/.test(r)) {
    return "another-keys-row";
  }
  if (/native prompt/.test(r)) return "native-prompt";
  if (/menu item .* did not appear/.test(r)) return "menu-item-not-found";
  if (/confirm buttons? (appeared|on the confirm page)|could not be told apart/.test(r)) return "two-confirms";
  if (
    /^no .* button \(the row control|no confirm button|no single text field|no single dropdown|confirm answered nothing|no control for step/
      .test(r)
  ) return "confirm-not-found";
  if (/still on the (page|keys list)/.test(r)) return "still-there";
  if (/not proven (gone|revoked)|could not be loaded again/.test(r)) return "proof-unclear";
  if (/not one$|, not one|matched \d+ elements|controls match|names several row buttons/.test(r)) {
    return /^0 |matched 0 /.test(r) ? "opener-not-found" : "two-controls";
  }
  if (/names no row button|does not carry the recipe's row button|not a link to a confirm page/.test(r)) {
    return "opener-not-found";
  }
  if (status === "refused") return "refused";
  return "other";
}
