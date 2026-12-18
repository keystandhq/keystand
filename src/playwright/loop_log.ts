// The shadow loop's one line per step boundary, into the maintainers' dev log (src/core/devlog.ts), only where
// ~/.keystand/devlog.jsonl exists. Fixed words and counts only: no control name, address, account or page text. Written the way
// the classifier shadow log is (tools/pw_get.ts logShadow): a plain append to a file that must already be there, errors
// swallowed, so it can never change a run.
import { clean } from "../core/devlog.ts";
import { VERSION } from "../generated/build_info.ts";
import { shadowDetail, type ShadowLine } from "./loop.ts";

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

export async function logEngineShadow(site: string, lines: ShadowLine[] | undefined, home?: string): Promise<void> {
  if (!lines?.length) return;
  try {
    const dir = home ?? Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    const f = `${dir}/devlog.jsonl`;
    const st = await Deno.lstat(f);
    if (!st.isFile || st.isSymlink) return;
    const at = new Date();
    const text = lines.map((l) => shadowRecord(site, l, at)).filter((r) => r).map((r) => JSON.stringify(r) + "\n").join(
      "",
    );
    if (text) await Deno.writeTextFile(f, text, { append: true });
  } catch { /* the log is off, or full: nothing to say */ }
}
