// The default Chrome profile (`keystand settings set default_profile <email>`; docs/settings.md#default_profile): which
// connected profile runs a command that names none, when more than one is connected (or paired, for Playwright).
// It lives in the global ~/.keystand/config.json as "default_profile" (a profile's account email, or its folder name),
// never in a project file and never from an env var. It only chooses among profiles that are already connected and
// paired; it grants nothing (every approval setting is still per profile). An explicit --profile always wins, and a
// default that isn't connected is said, never replaced by another profile.
import * as fs from "./fs.ts";
import { join } from "./path.ts";

/** An email, or a Chrome profile folder ("Default", "Profile 2"). */
export const DEFAULT_PROFILE_RE = /^(?:[^\s@]{1,100}@[^\s@]{1,99}|[A-Za-z0-9][A-Za-z0-9 ._-]{0,63})$/;

/** The configured default profile, or null (none, or an unreadable/invalid value: then nothing is chosen for you). */
export async function readDefaultProfile(home: string): Promise<string | null> {
  try {
    const d = JSON.parse(await fs.readText(join(home, "config.json")));
    const v = d?.default_profile;
    return typeof v === "string" && DEFAULT_PROFILE_RE.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Why the default can't be used, in the words a person or agent needs. */
export const defaultNotConnected = (dflt: string, live: string[]) =>
  `the default Chrome profile (${dflt}) is not connected (connected: ${live.join(", ") || "none"}). ` +
  `Open Chrome in that profile with the Keystand extension, or pass --profile <email>, ` +
  `or choose another: keystand settings set default_profile <email> (or unset default_profile)`;
