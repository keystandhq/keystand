// The shadow loop's one line per step boundary, into the maintainers' dev log (src/core/devlog.ts), only where
// ~/.keystand/devlog.jsonl exists. Fixed words and counts only: no control name, address, account or page text. Written the way
// the classifier shadow log is (tools/pw_get.ts logShadow): an append (through src/core/devlog.ts and src/core/fs.ts) to a file that must already be there, errors
// swallowed, so it can never change a run.
import { allow } from "../core/fs.ts";
import { append, clean } from "../core/devlog.ts";
import { VERSION } from "../generated/build_info.ts";
import { shadowDetail, type ShadowLine, summaryDetail } from "./loop.ts";

/** The dev log record for one line (the record is run through devlog's own allowlists), or null. */
export function shadowRecord(site: string, l: ShadowLine, at = new Date(), version = VERSION) {
  return clean({
    at: at.toISOString(),
    source: "cli",
    subject: "site",
    target: site,
    action: "engine-shadow",
    outcome: "skipped", // a report, not a result of anything
    ms: l.ms,
    version,
    detail: shadowDetail(l),
  });
}

/** One more record for a run: `engine-shadow-run` (how often the loop and the recipe agreed over the run's steps) or
 * `engine-reach` (one time the reach loop ran in `on` mode: where, how many moves, how it ended). Fixed words and counts. */
export function loopRecord(
  site: string,
  action: "engine-shadow-run" | "engine-reach" | "press-why" | "signin-steps",
  detail: string,
  at = new Date(),
  version = VERSION,
) {
  return clean({
    at: at.toISOString(),
    source: "cli",
    subject: "site",
    target: site,
    action,
    outcome: "skipped", // a report, not a result of anything
    version,
    detail,
  });
}

/** A stopped sign-in's steps as fixed words for the dev log: `where:route.outcome.reason`, repeats counted (`x28`),
 * the last 200 characters' worth. A step that carries an address ("signed in at ...", "landed ...") is left out, and so
 * is anything that is not the routine's own `where -> route/outcome (reason)` shape. */
export function signinDetail(steps: string[]): string | null {
  const words: string[] = [];
  for (const st of steps) {
    const m = /^(site|mail|provider(?::[a-z]+)?) -> ([a-z-]+)\/([a-z-]+)(?: \(([a-z0-9 -]+)\))?$/.exec(st);
    if (!m) continue;
    words.push(`${m[1]}:${m[2]}.${m[3]}${m[4] ? "." + m[4].replaceAll(" ", "-") : ""}`);
  }
  const runs: string[] = [];
  for (let i = 0; i < words.length;) {
    let j = i;
    while (j < words.length && words[j] === words[i]) j++;
    runs.push(j - i > 1 ? `${words[i]} x${j - i}` : words[i]);
    i = j;
  }
  while (runs.length > 1 && runs.join(",").length > 200) runs.shift();
  const out = runs.join(",").slice(0, 200);
  return out || null;
}

/** One `signin-steps` record for a sign-in that stopped: which screens it went through, in order (fixed words). */
export async function logSigninSteps(site: string, steps: string[] | undefined, home?: string): Promise<void> {
  try {
    const detail = signinDetail(steps ?? []);
    if (!detail) return;
    const dir = home ?? Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    allow(dir);
    const rec = loopRecord(site, "signin-steps", detail);
    if (rec) await append(dir, { ...rec });
  } catch { /* the log is off, or full: nothing to say */ }
}

export async function logEngineShadow(
  site: string,
  lines: ShadowLine[] | undefined,
  home?: string,
  reach?: string[],
  press?: string[],
): Promise<void> {
  if (!lines?.length && !reach?.length && !press?.length) return;
  try {
    const dir = home ?? Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    allow(dir); // Keystand's own data folder (or the one the caller names), so the guarded append may reach the log
    const at = new Date();
    for (const l of lines ?? []) {
      const rec = shadowRecord(site, l, at);
      if (rec) await append(dir, { ...rec }); // the log is off (no file), full or refused: append says false, nothing to say
    }
    if (lines?.some((l) => l.agree)) {
      const rec = loopRecord(site, "engine-shadow-run", summaryDetail(lines), at);
      if (rec) await append(dir, { ...rec });
    }
    for (const d of reach ?? []) {
      const rec = loopRecord(site, "engine-reach", d, at);
      if (rec) await append(dir, { ...rec });
    }
    for (const d of press ?? []) {
      const rec = loopRecord(site, "press-why", d, at);
      if (rec) await append(dir, { ...rec });
    }
  } catch { /* the log is off, or full: nothing to say */ }
}
