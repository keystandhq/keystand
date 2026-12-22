// A run's error on its way to the person or agent. Run errors come back from the extension or the Playwright runner and
// can carry page text, so they go through agentText. A few of Keystand's own fixed ones name a `keystand` command,
// which classifyText rightly treats as strong in page text, so agentText would replace the whole error.
import { AGENT_TEXT_REMOVED, agentText } from "../core/injection.ts";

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

/** How the Playwright runner starts what it says about a run that threw (tools/pw_job.ts). */
export const RUNNER_PREFIXES = [
  "the Playwright run failed: ",
  "the Playwright revoke failed: ",
  "the Playwright rows read failed: ",
];

/** tools/pw_connect.ts's own sentences, whitespace collapsed as the runner sends them: whole and exact, like the above. */
export const OWN_CONNECT_ERRORS: ReadonlySet<string> = new Set([
  "Keystand couldn't connect to your Chrome a few minutes ago, so it isn't opening more tabs for now. Try again in 10 " +
  "minutes, or run keystand pair playwright",
  "Keystand couldn't connect to your Chrome. Try again. If it keeps happening, run keystand pair playwright",
  "Keystand has no token for this Chrome's Playwright Extension: run keystand pair playwright",
]);

/** The fixed words a failed step's error starts with (src/playwright/run.ts), and Playwright's own timeout line. Only
 * what one of these matches is kept from an error that was filtered; everything after it is dropped. */
const OWN_STEP_WORDS = [
  "click target not found",
  "hover target not found",
  "fill target not found",
  "select target not found",
  "element never appeared",
  "the create button was not found",
  "no new key appeared after the create click",
  "the control was there but could not be pressed",
  "the link was pressed and its page never opened; nothing more was pressed",
  "the site wants you to sign in again before it makes a key",
  "no emailed code found",
  "refused, destructive wording",
  "goto leaves the recipe's domains",
  "minting was not approved",
];
const PW_TIMEOUT =
  /^(?:locator|page|frame)\.(?:click|fill|goto|hover|check|uncheck|press|selectOption|waitFor): Timeout \d{1,7}ms exceeded\.?/;

/** An error agentText removed, said again from Keystand's own parts: the runner's prefix, the step number, its fixed
 * words and the error's kind and action. The page part stays removed. */
function ownParts(e: string, info: unknown): string {
  let rest = e.replace(/\s+/g, " ").trim();
  const prefix = RUNNER_PREFIXES.find((p) => rest.startsWith(p)) ?? "";
  rest = rest.slice(prefix.length);
  // only the Playwright runner's own errors are said again: a drive or extension error stays wholly removed
  if (!prefix && !/^step \d{1,3}: /.test(rest)) return AGENT_TEXT_REMOVED;
  if (prefix && OWN_CONNECT_ERRORS.has(rest)) return prefix + rest;
  let kept = prefix;
  const step = rest.match(/^step \d{1,3}: /)?.[0] ?? "";
  kept += step;
  rest = rest.slice(step.length);
  const words = OWN_STEP_WORDS.find((w) => rest.startsWith(w)) ?? rest.match(PW_TIMEOUT)?.[0] ?? "";
  kept += words;
  if (words) kept += " ";
  kept += AGENT_TEXT_REMOVED;
  const i = info && typeof info === "object" ? info as Record<string, unknown> : {};
  const facts: string[] = [];
  if (typeof i.kind === "string" && /^[a-z]{1,16}(-[a-z]{1,16}){0,3}$/.test(i.kind)) facts.push(i.kind);
  if (!step && Number.isInteger(i.step)) facts.push(`step ${i.step}`);
  if (typeof i.action === "string" && /^[A-Za-z][A-Za-z.]{0,24}$/.test(i.action)) facts.push(i.action);
  return facts.length ? `${kept} (${facts.join(", ")})` : kept;
}

/** `info` is the run error's errorInfo (kind, step, action), when the caller has it. */
export function runErrorText(e: unknown, info: unknown = null, max = 400): string {
  if (typeof e !== "string") return agentText(e, max);
  if (OWN_RUN_ERRORS.has(e)) return e;
  const t = agentText(e, max);
  return t === AGENT_TEXT_REMOVED ? ownParts(e, info) : t;
}
