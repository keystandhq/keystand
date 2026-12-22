// The `engine_loop` setting (docs/playwright.md "The engine loop, in shadow"): whether a Playwright run also classifies
// each page it meets with the look -> classify -> act -> verify loop (src/playwright/loop.ts).
//   off     the loop is not looked at
//   shadow  (the default) at each recipe step boundary the loop classifies the page and says what it WOULD do: one line of
//           fixed words and counts to the dev log, and only where ~/.keystand/devlog.jsonl exists. Since 1.0.38 it also
//           ACTS as a bounded recovery, with or without a dev log: when a step before the create click could not target
//           or press its control, or the create button is seen to be covered before anything is pressed on it, the reach
//           loop (src/playwright/reach.ts) makes a few moves from the recovery's table (decline a banner, close or skip by a
//           plain word, tick a required terms box and say 18+ as the settings and the consent allow, one generic answer
//           to an onboarding question, that screen's own Continue), then the recipe's step runs. Never once the
//           create click was tried.
//   on      the recovery may also go to the recipe's keys page, a person's screen ends the run by name, and the loop also runs
//           before the first step of a recipe that has no steps of its own for first-run screens. docs/engine-loop.md
// It is read from the global ~/.keystand/config.json (a hand edit; no command sets it). Anything but those three words,
// or an unreadable file, reads as `off`: a broken setting is the strictest one. The setting approves nothing.
const home = () => Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE")}/.keystand`;

export type EngineLoop = "off" | "shadow" | "on";

export function engineLoop(dir: string = home()): EngineLoop {
  let d: unknown;
  try {
    d = JSON.parse(Deno.readTextFileSync(`${dir}/config.json`));
  } catch (e) {
    return e instanceof Deno.errors.NotFound ? "shadow" : "off";
  }
  const v = d && typeof d === "object" ? (d as Record<string, unknown>).engine_loop : undefined;
  if (v === undefined) return "shadow";
  return v === "off" || v === "shadow" || v === "on" ? v : "off";
}

/** What a Playwright run is told (RunOpts.engineLoop), or null when the loop is `off`. `report`: the dev log exists, so
 * the shadow lines are worth taking; without it the loop still recovers a stuck step and looks at nothing else. */
export function loopMode(dir?: string): { mode: "shadow" | "on"; report: boolean } | null {
  dir ??= home();
  const v = engineLoop(dir);
  if (v === "off") return null;
  const report = shadowOn(dir);
  if (v === "on") return { mode: "on", report };
  return { mode: "shadow", report };
}

/** True when this machine keeps the dev test log (the file exists) and the loop is not off: a run then also looks. */
export function shadowOn(dir?: string): boolean {
  try {
    dir ??= home();
    if (engineLoop(dir) === "off") return false;
    const st = Deno.lstatSync(`${dir}/devlog.jsonl`);
    return st.isFile && !st.isSymlink;
  } catch {
    return false;
  }
}
