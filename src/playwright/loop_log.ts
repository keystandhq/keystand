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
  action: "engine-shadow-run" | "engine-reach" | "press-why",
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

/** A sign-in routine's steps as fixed words for the dev log: where it looked (site or the provider's name), the route,
 * what it did and the routine's own reason. Never an address (a "signed in at <host/path>" step is just `signed-in`),
 * never a welcome answer's words (just `welcome`), never anything a page said. Repeats are counted ("x3"); the newest
 * steps are kept when the line would be too long. */
export function signinDetail(steps: readonly string[], end: string): string {
  const word = (x: string): string => {
    const t = x.toLowerCase().trim();
    if (t.startsWith("signed in at")) return "signed-in";
    if (t.startsWith("setup at")) return "setup";
    if (t.startsWith("welcome:")) return "welcome";
    const m =
      /^(site|mail|reach|provider(?::([a-z]{1,12}))?)\s*->\s*([a-z-]{1,24})(?:\/([a-z-]{1,24}))?(?:\s+([a-z-]{1,30}))?(?:\s*\(([a-z-]{1,40})\))?/
        .exec(t);
    if (!m) return "other";
    const who = m[2] ?? (m[1].startsWith("provider") ? "provider" : m[1]);
    return [who, m[3], m[4], m[5], m[6] && /^[a-z-]+$/.test(m[6]) ? m[6] : null].filter(Boolean).join(".");
  };
  const runs: Array<[string, number]> = [];
  for (const w of steps.map(word)) {
    const last = runs.at(-1);
    if (last && last[0] === w) last[1]++;
    else runs.push([w, 1]);
  }
  const said = runs.map(([w, n]) => (n > 1 ? `${w} x${n}` : w));
  const head = `end=${/^[a-z0-9-]{1,40}$/.test(end) ? end : "other"} n=${steps.length} steps=`;
  while (said.length > 1 && head.length + said.join(",").length > 200) said.shift();
  return (head + said.join(",")).slice(0, 200);
}

/** One `signin-steps` record for a run whose sign-in routine ran: what it did, in fixed words (signinDetail). The same
 * guarded append as the loop's lines: only where the dev log exists, errors swallowed, never a change to the run. */
export async function logSignin(site: string, steps: readonly string[] | null | undefined, end: string, home?: string) {
  if (!steps?.length) return;
  try {
    const dir = home ?? Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    allow(dir);
    const rec = clean({
      at: new Date().toISOString(),
      source: "cli",
      subject: "site",
      target: site,
      action: "signin-steps",
      outcome: "skipped", // a report, not a result of anything
      version: VERSION,
      detail: signinDetail(steps, end),
    });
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
