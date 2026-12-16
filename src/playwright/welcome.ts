// A new account often lands on welcome questions before the product ("What brings you to X?", "Small project or commercial?").
// The Keystand rule is the Muse one: skip them where the page lets you, else pick the most neutral answer, never type anything,
// and stop (leave it to the person) at anything about plans, cards, invitations or a team. Pure choice logic: no page, no browser.

/** Answers that commit to nothing, best first. */
const NEUTRAL: RegExp[] = [
  /\b(not sure|unsure|don'?t know|just (exploring|looking|browsing)|exploring|browsing)\b/i,
  /\b(prefer not|rather not|decline)\b/i,
  /\b(other|something else|none of (these|the above)|none)\b/i,
  /\b(personal|individual|just me|myself|solo|hobby|side projects?|small or personal|learning|student|testing|trying)\b/i,
];

/** Buttons that move past a question without answering. */
const SKIP =
  /^(skip|skip for now|skip this|skip tour|skip intro|skip anyway|not now|maybe later|later|do this later|i'?ll do this later|no thanks|no, thanks|dismiss|close|got it|ok|okay|×|✕|x|reject all|reject|decline|decline all|necessary only|only necessary|essential only|use necessary only)$/i;
const ADVANCE =
  /^(continue|next|done|finish|get started( for free)?|let'?s go|submit|save|start (for )?free|start building|go to (the )?dashboard|continue to (the )?dashboard)$/i;
/** Never pressed, whatever else matches: money, plans, people. */
const BLOCK =
  /\b(pay|payment|upgrade|subscribe|subscription|card|billing|buy|purchase|trial|plan|pricing|price|checkout|invite|teammate|team|add (a )?member)\b/i;

export type Move = { kind: "skip" | "option" | "advance"; text: string };

/** The next thing to press on a welcome screen, or null (nothing safe: hand it to a person). */
/** afterOption: an answer was just chosen, so only a way forward (skip, continue) is wanted, not another answer. */
export function nextMove(o: { options: string[]; buttons: string[]; afterOption?: boolean }): Move | null {
  const clean = (
    xs: string[],
  ) => [...new Set(xs.map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x && x.length <= 120 && !BLOCK.test(x)))];
  const options = clean(o.options), buttons = clean(o.buttons);
  const skip = buttons.find((b) => SKIP.test(b));
  if (skip) return { kind: "skip", text: skip };
  if (options.length) {
    for (const re of NEUTRAL) {
      const hit = options.find((x) => re.test(x));
      if (hit) return { kind: "option", text: hit };
    }
    return null; // questions, none of them neutral: a person picks
  }
  // answers drawn as buttons (no radios): a neutral one, else nothing
  if (!o.afterOption) {
    for (const re of NEUTRAL) {
      const hit = buttons.find((x) => re.test(x) && !ADVANCE.test(x));
      if (hit) return { kind: "option", text: hit };
    }
  }
  const adv = buttons.find((b) => ADVANCE.test(b));
  return adv ? { kind: "advance", text: adv } : null;
}

/** A waitlist or an application for access (Baseten's "We need more information to approve your account"). It is sent to
 * people who decide on it, in the user's name: nothing on it is answered or pressed. */
export function isApplication(url: string, text: string): boolean {
  return /wait(ing)?[_ -]?(list|room)|request (early )?access|to approve your|apply for (early )?access/i.test(
    `${url} ${text}`,
  );
}

export { ADVANCE, BLOCK, NEUTRAL, SKIP };
