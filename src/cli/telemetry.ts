// `keystand telemetry show [--json]` (the queued events and the exact JSON the next batch sends) and
// `keystand telemetry status [--json]` (on or off, and why). docs/telemetry.md. Turning it off or on is
// `keystand settings set anonymous_telemetry off|on` (on needs a human at a terminal, like any loosening).
import { ConfigError, loadProject } from "../core/config.ts";
import { projectRoot } from "../helper/flow.ts";
import * as T from "../core/telemetry.ts";
import { ENDPOINT } from "../core/telemetry_schema.ts";
import type { Ctx } from "./next.ts";

export async function projectPolicy(cwd = Deno.cwd()): Promise<unknown> {
  try {
    return (await loadProject(await projectRoot(cwd))).policy;
  } catch (e) {
    if (e instanceof ConfigError) return "broken"; // not an object: the status fails closed
    throw e;
  }
}

export async function cmdTelemetry(c: Ctx, rest: string[], flags: Record<string, string | true>): Promise<number> {
  const asJson = !!flags["--json"];
  const sub = rest[0] ?? "status";
  if (rest.length > 1 || !["show", "status"].includes(sub)) {
    c.err("usage: keystand telemetry show [--json] | telemetry status [--json]");
    return 2;
  }
  const st = await T.status(c.home, await projectPolicy());
  if (sub === "status") {
    if (asJson) c.out(JSON.stringify({ schema: "keystand.telemetry-status/1", on: st.on, why: st.why }, null, 2));
    else {
      c.out(`anonymous telemetry: ${st.on ? "on" : "off"}: ${st.why}`);
      c.out(
        st.on
          ? "Turn off: keystand settings set anonymous_telemetry off (or KEYSTAND_TELEMETRY=0 / DO_NOT_TRACK=1)"
          : "Turn on (you, at a terminal): keystand settings set anonymous_telemetry on",
      );
    }
    return 0;
  }
  const p = await T.preview(c.home, Date.now(), await T.officialSites(c.places));
  if (asJson) {
    c.out(JSON.stringify(
      { schema: "keystand.telemetry-show/1", on: st.on, endpoint: ENDPOINT, queued: p.queued, next: p.next },
      null,
      2,
    ));
    return 0;
  }
  c.out(`anonymous telemetry: ${st.on ? "on" : "off"}: ${st.why}`);
  c.out(`queued events: ${p.queued.length} (kept in ~/.keystand/${T.FILE}; sent at most once a day)`);
  if (!p.next) {
    c.out("Nothing queued: the next batch is empty.");
    return 0;
  }
  c.out(
    st.on
      ? `The next batch goes to ${ENDPOINT} after ${new Date(p.due).toISOString()}, exactly this:`
      : "Nothing is sent while telemetry is off. The queued events, exactly as they would be sent:",
  );
  c.out(p.next);
  return 0;
}
