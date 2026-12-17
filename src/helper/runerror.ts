// A run's error on its way to the person or agent. Run errors come back from the extension or the Playwright runner and
// can carry page text, so they go through agentText. A few of Keystand's own fixed ones name a `keystand` command,
// which classifyText rightly treats as strong in page text, so agentText would replace the whole error.
import { agentText } from "../core/injection.ts";

/** Keystand's own run errors that agentText would remove: complete sentences with nothing interpolated, matched whole
 * and exactly. Page text can't use this to say anything: all that passes is one of these sentences and nothing else.
 * Never add a prefix, a pattern or a message with a variable part. */
export const OWN_RUN_ERRORS: ReadonlySet<string> = new Set([
  // extension/background.js
  "The session's tab was closed: keystand open <url> starts a new one",
  "The session has no tab yet: keystand open <url> starts one",
  "Chrome discarded the session's tab to save memory: keystand open <url> again",
  "Drive commands need a session (keystand session start <site>)",
  // src/extension/replay.ts
  "no drive session (keystand session start <site>)",
  // src/helper/pwjob.ts
  "that Chrome profile is not paired (keystand pair list)",
  "the browser is Playwright but keystand-playwright was not found: run `keystand pair playwright` in your terminal " +
  "and it will offer to add it",
  // tools/pw_connect.ts
  "Keystand couldn't connect to your Chrome a few minutes ago, so it isn't opening more tabs for now. Try again in 10 minutes, or run  keystand pair playwright",
  "Keystand couldn't connect to your Chrome. Try again. If it keeps happening, run  keystand pair playwright",
  "Keystand has no token for this Chrome's Playwright Extension: run  keystand pair playwright",
]);

export function runErrorText(e: unknown, max = 400): string {
  return typeof e === "string" && OWN_RUN_ERRORS.has(e) ? e : agentText(e, max);
}
