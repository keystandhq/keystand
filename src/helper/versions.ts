// This install's versions against the latest released ones (src/core/update.ts), for the helper's /version and
// /ext/version and for `keystand update` when no helper runs. Reads only the verified recipe bundles (the feed cache
// and the bundled snapshot, through resolve.ts officialBundles: signature and every hash checked) and this
// executable's path. No network, no subprocess, never a write.
import { VERSION } from "../generated/build_info.ts";
import { ENGINE, officialBundles, type Places } from "../core/resolve.ts";
import { type Channel, installChannel, releaseFrom, type VersionReport, versionReport } from "../core/update.ts";

/** How this binary was installed (src/core/update.ts installChannel), from Deno.execPath() and its real path. */
export function thisChannel(): Channel {
  let exe = "";
  try {
    exe = Deno.execPath();
  } catch {
    return "curl";
  }
  let real: string | null = null;
  try {
    real = Deno.realPathSync(exe);
  } catch { /* unreadable: the path as given */ }
  return installChannel(exe, real);
}

/** The report for this install; `extension` is the paired extension asking (its own manifest version and engine). */
export async function localVersionReport(
  places: Places,
  extension: { version: string | null; engine: number | null } | null = null,
  o: { version?: string; channel?: Channel; trusted?: Record<string, string> } = {},
): Promise<VersionReport> {
  let rel: ReturnType<typeof releaseFrom> = null;
  try {
    rel = releaseFrom(await officialBundles(places, o.trusted));
  } catch { /* no verified bundle: latest unknown */ }
  return versionReport({
    cli: o.version ?? VERSION,
    engine: ENGINE,
    release: rel?.release ?? null,
    feedVersion: rel?.version ?? null,
    channel: o.channel ?? thisChannel(),
    extension,
  });
}
