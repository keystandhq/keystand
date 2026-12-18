// Fixed notices a finished `get` may carry (decided 2026-12-18): `notices: ["trial"]` in the result, one `notice` kind on
// the ledger row, one plain line in the CLI. Kinds are a closed list; page text never reaches any of it. A screen that
// asks for card or payment details is still a hard stop (never a notice): the engine decides that, not this module.
export const NOTICE_KINDS = ["trial"] as const;
export type NoticeKind = typeof NOTICE_KINDS[number];
export const isNotice = (k: unknown): k is NoticeKind => (NOTICE_KINDS as readonly unknown[]).includes(k);

/** The plain line the CLI prints once after the success lines. */
export const NOTICE_LINES: Record<NoticeKind, string> = {
  trial: "this site started a free trial of its paid plan (no card was entered). " +
    "Check the plan if you want to keep it free.",
};

const TRIAL =
  /\b(free[\s-]*trial|trial\s+(plan|period|account|of)|\d{1,3}[\s-]*day\s+(free\s+)?(trial|core|pro|plan)|start(ed)?\s+(your\s+)?trial)\b/i;
const PAYMENT =
  /\b(card\s*number|credit\s*card|debit\s*card|cvc|cvv|security\s*code|expir(y|ation)\s*date|billing\s*(details|address)|payment\s*(method|details)|add\s+(a\s+)?(card|payment))\b/i;

/** For the engine side (screen words of a plan/onboarding screen the run passed): true when the words carry a free-trial
 * signal and no card/payment wording. `words` is read here only and never stored or returned. */
export function trialSignal(words: string | string[]): boolean {
  const t = Array.isArray(words) ? words.join(" ") : words;
  return TRIAL.test(t) && !PAYMENT.test(t);
}

/** The result's notices: only known kinds, once each. */
export function noticesOf(...from: unknown[]): NoticeKind[] {
  return [...new Set(from.flat().filter(isNotice))];
}
