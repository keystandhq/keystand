// navmodel-engine (dev branch only, never merged): switches for the navigator's engine experiments. The runner's env is cleared
// (HOME included), so a switch is a marker file beside this checkout: <keystand-runs>/navmodel/s5/run/NAV_<NAME>. No file = off,
// which is the product's behaviour.
const DIR = new URL("../../../navmodel/s5/run", import.meta.url).pathname;
export function navFlag(
  name: "KEEP_DISABLED" | "REPIN" | "SETTINGS_HUB" | "OPENVIA" | "BOX_UP" | "FIELD_NAME",
): boolean {
  try {
    Deno.statSync(`${DIR}/NAV_${name}`);
    return true;
  } catch {
    return false;
  }
}
