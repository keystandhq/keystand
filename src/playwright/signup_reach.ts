// The reach loop as the finisher of a sign-up (engine_loop on; docs/engine-loop.md "The setting", place 3).
//
// The sign-in routine (tools/pw_signin.ts, extension/signin.js) knows sign-in pages. What a site shows a NEW account
// between the provider's consent and the product is different on every site: "Almost there! Complete sign up" (Soniox),
// "Confirm Your Account Info" with one terms box (Roboflow), a survey, a welcome. The routine calls those `no-route` or
// `sso-no-effect` and the run used to end there, though the classifier (screen.ts) names each of them and the policy
// table (reach.ts) has the one safe move. This hands such a stop to the loop, once: the same fixed table, the same
// gates (a terms box or a sign-up's submit only with sign_up AND accept_terms), the same never-pressed words, nothing
// typed, the provider's page never touched (providerPress stays off), at most MAX_MOVES moves.
// Pure but for the io it is given: tests drive it with listed screens (tests/deno/signup_reach_test.ts).
import { HUMAN_STOPS, type ReachCtx, type ReachIO, type ReachResult, runReach } from "./reach.ts";

/** The sign-in routine's stops after which the page may be a new account's own next screen. Never a stop that is a
 * person's (captcha, passkey, phone, password, consent beyond basic) and never an off-domain page.
 * `terms-not-signup`: the routine saw a terms box but this run pressed no provider (an earlier run did, and the account
 * waits on its "Confirm Your Account Info"): the loop ticks it only with the person's sign_up AND accept_terms. */
export const SOFT_STOP = /^(no-route|sso-no-effect|signup-form|too-many-steps|no-submit|terms-not-signup)$/;

export interface FinishOut {
  /** at least one move was made: the recipe is worth running again */
  moved: boolean;
  /** fixed words for the run's sign-in steps; a terms tick or a sign-up submit reads as the routine's own terms step */
  steps: string[];
  /** where the loop ended (a fixed word) */
  stop: ReachResult["stop"];
  /** the loop ended on a screen that is a person's, and was sure of it */
  human?: string;
}

const TERMS_RULES = new Set(["terms-box", "terms-continue", "signup-submit"]);

export async function finishSignUp(io: ReachIO, ctx: ReachCtx, max?: number): Promise<FinishOut> {
  const r = await runReach(io, { ...ctx, providerPress: false }, max)
    .catch((): ReachResult => ({ stop: "press-failed", kind: "unread", moves: [], conf: 0 }));
  const steps: string[] = [];
  for (const m of r.moves) {
    // what accepts the site's terms is said in the words the terms record and the account outcome already read
    const line = TERMS_RULES.has(m.rule) ? "site -> terms/clicked" : `welcome: reach ${m.kind}/${m.act}`;
    if (line !== "site -> terms/clicked" || !steps.includes(line)) steps.push(line);
  }
  steps.push(`reach -> ended ${r.stop}`);
  return {
    moved: r.moves.length > 0,
    steps,
    stop: r.stop,
    ...(HUMAN_STOPS.has(r.stop) && r.conf >= 0.85 ? { human: r.stop } : {}),
  };
}
