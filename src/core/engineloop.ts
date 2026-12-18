// The `engine_loop` setting (docs/playwright.md "The engine loop, in shadow"): whether a Playwright run also classifies
// each page it meets with the look -> classify -> act -> verify loop (src/playwright/loop.ts).
//   off     the loop is not looked at
//   shadow  (the default) at each recipe step boundary the loop classifies the page and says what it WOULD do. It clicks
//           nothing and changes nothing about the run; one line of fixed words and counts goes to the dev log, and only
//           where ~/.keystand/devlog.jsonl exists
//   on      not wired yet: it behaves as shadow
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
