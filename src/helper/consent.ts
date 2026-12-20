// The extension's consent, recorded on this computer too (extension/welcome.html "I agree"). Once paired, the
// extension POSTs {version, at, termsVersion} to /consent; the helper takes the Chrome profile from the pairing (never
// from the body), validates every field against an allowlist and keeps one row per profile and consent version in
// ~/.keystand/consents.json (0600). Nothing else: no page content, no IP, no browser details. `keystand doctor`
// shows "Consent: agreed <date> (<profile>)". GET /ext/settings answers the popup's read-only autonomy line.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import * as P from "../core/policy.ts";

export const CONSENTS_SCHEMA = "keystand.consents/1";
export const CONSENTS_FILE = "consents.json";
const VERSION_RE = /^[a-z][a-z0-9-]{0,31}$/;
const TERMS_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MAX_ROWS = 50;

export interface ConsentRow {
  profile: string;
  version: string;
  termsVersion: string | null;
  agreedAt: string;
  recordedAt: string;
  /** "agent": `keystand consent --yes` (or `setup --yes`) with no terminal, given by the user's agent after it explained
   * the steps (decided 2026-12-20). Absent: typed at a terminal (or the extension's page). Never set from a request. */
  answeredBy?: "agent";
}

/** The body the extension sends -> a row, or the reason it is refused. The profile comes from the pairing. */
export function consentRow(profile: string, b: Record<string, unknown>, now = Date.now()): ConsentRow | string {
  if (typeof b.version !== "string" || !VERSION_RE.test(b.version)) return "bad version";
  if (typeof b.at !== "string" || !ISO_RE.test(b.at)) return "bad time";
  const at = Date.parse(b.at);
  if (!Number.isFinite(at) || at < Date.parse("2026-01-01T00:00:00Z") || at > now + 24 * 3600_000) return "bad time";
  const terms = b.termsVersion;
  if (terms !== undefined && terms !== null && (typeof terms !== "string" || !TERMS_RE.test(terms))) {
    return "bad terms version";
  }
  return {
    profile: profile.slice(0, 200),
    version: b.version,
    termsVersion: (terms as string | undefined) ?? null,
    agreedAt: new Date(at).toISOString(),
    recordedAt: new Date(now).toISOString(),
  };
}

/** Every recorded consent (newest last); [] when there is no file or it is broken. */
export async function readConsents(home: string): Promise<ConsentRow[]> {
  try {
    const d = JSON.parse(await fs.readText(join(home, CONSENTS_FILE)));
    const rows = Array.isArray(d?.consents) ? d.consents : [];
    return rows.filter((r: ConsentRow) =>
      r && typeof r.profile === "string" && typeof r.version === "string" && typeof r.agreedAt === "string"
    );
  } catch {
    return [];
  }
}

/** Keep one row per (profile, version): a newer agreement replaces the older one. */
export async function recordConsent(home: string, row: ConsentRow): Promise<ConsentRow[]> {
  const rows = (await readConsents(home)).filter((r) => !(r.profile === row.profile && r.version === row.version));
  rows.push(row);
  const keep = rows.slice(-MAX_ROWS);
  await fs.writeAtomic0600(
    join(home, CONSENTS_FILE),
    JSON.stringify({ schema: CONSENTS_SCHEMA, consents: keep }, null, 2) + "\n",
  );
  return keep;
}

/** The popup's one-word autonomy: "full" (every trusted-defaults value on), "ask" (new keys wait for a human), else
 * "custom". Read-only: the extension never changes a setting. */
export function autonomyOf(p: P.Policy): "full" | "ask" | "custom" {
  const preset = P.PRESETS["trusted-defaults"];
  const full = Object.entries(preset).every(([k, v]) => {
    const cur = (p as unknown as Record<string, unknown>)[k];
    if (typeof v === "boolean") return cur === true;
    if (P.isEnum(k)) {
      const order = P.ENUMS[k] as readonly string[];
      return order.indexOf(String(cur)) >= order.indexOf(String(v));
    }
    return cur === v;
  });
  if (full) return "full";
  return p.mint_approval === "trusted" ? "custom" : "ask";
}

/** The consent a person gives in a terminal (`keystand consent`, `keystand setup`): one row, profile "terminal", for the
 * version of the text printed there. It is the consent the Playwright way of driving Chrome needs (that way has no
 * setup page to click on). The extension's own page keeps its own rows. */
export const TERMINAL_PROFILE = "terminal";
export const TERMINAL_VERSION = "terminal-2";
/** Every terminal consent version that still counts as the consent. "terminal-1" (before 2026-12-17) allowed everything
 * the text then said; it does not carry the age statement. */
export const TERMINAL_VERSIONS: readonly string[] = ["terminal-1", "terminal-2"];
/** The terminal versions whose text includes "You are 18 or older" (2026-12-17). */
export const TERMINAL_AGE_VERSIONS: readonly string[] = ["terminal-2"];
/** The extension's consent versions that still count, and the ones that carry the age statement. extension/background.js
 * `consented()` keeps the same list. "automation-4" (2026-12-21, decided by the maintainer) says plainly that Keystand
 * reads a sign-in code or link, or the one confirmation a site emails to finish a delete it pressed, from the Gmail tab,
 * used once in memory and never stored. Only the extension's own POST /consent of that version counts: an older row
 * ("automation-1" to "automation-3", "disclosure-1", whatever name the record was written under) is kept and read, and
 * says the consent needs renewing on the extension's setup page. */
export const EXT_VERSIONS: readonly string[] = ["automation-4"];
export const EXT_AGE_VERSIONS: readonly string[] = ["automation-4"];
export const EXT_CURRENT = "automation-4";

/** The Chrome profiles whose extension agreed only to an older text (no current row for that profile): each needs to
 * agree again on the Keystand extension's setup page. Terminal rows never count here. */
export function extRenewProfiles(rows: ConsentRow[]): string[] {
  const ext = rows.filter((r) => r.profile !== TERMINAL_PROFILE);
  const current = new Set(ext.filter((r) => EXT_VERSIONS.includes(r.version)).map((r) => r.profile));
  return [...new Set(ext.filter((r) => !current.has(r.profile)).map((r) => r.profile))];
}

/** No Keystand extension can take a job because the paired one agreed only to an older text: it takes no job until the
 * person agrees again on its setup page. null when an extension for the job is connected (`target`, else any), or no
 * paired profile's consent is older. The words are EXT_RENEW_TEXT; reason consent_renew. */
export async function consentRenewGap(
  home: string,
  paired: readonly string[],
  connected: readonly string[],
  target: string | null = null,
): Promise<{ error: string; reason: "consent_renew"; kind: "consent"; profiles: string[] } | null> {
  if (target ? connected.includes(target) : connected.length) return null;
  const old = extRenewProfiles(await readConsents(home)).filter((p) => paired.includes(p) && (!target || p === target));
  if (!old.length) return null;
  return {
    error: `${EXT_RENEW_TEXT} (Chrome profile ${old.join(", ")}); nothing was done`,
    reason: "consent_renew",
    kind: "consent",
    profiles: old,
  };
}

/** What to tell a person whose extension consent is older than the current text (doctor, `get`, the popup's words). */
export const EXT_RENEW_TEXT =
  "Keystand's agreement changed: it now says Keystand reads a sign-in code or link, or the " +
  "one confirmation a site emails to finish a delete it pressed, from your Gmail tab (used once, never stored). " +
  "Agree again: click the Keystand icon in Chrome, Open setup, Allow automation";

/** `pair playwright` and a Playwright `get` refuse without the terminal consent, and setup reports it as left to do.
 * Decided in code (on since 1.0.9). Never an env var. */
export const TERMINAL_CONSENT_REQUIRED = true;

export async function terminalConsent(home: string): Promise<ConsentRow | null> {
  const rows = (await readConsents(home)).filter((r) =>
    r.profile === TERMINAL_PROFILE && TERMINAL_VERSIONS.includes(r.version)
  );
  return rows[rows.length - 1] ?? null;
}

/** True only when a terminal consent whose text has the age statement is recorded (terminal-2 or later). */
export async function terminalAgeConfirmed(home: string): Promise<boolean> {
  return (await readConsents(home)).some((r) =>
    r.profile === TERMINAL_PROFILE && TERMINAL_AGE_VERSIONS.includes(r.version)
  );
}

/** True only when this Chrome profile's extension recorded a consent whose text has the age statement (automation-3).
 * The profile is the one from the pairing, never from a request body. */
export async function extensionAgeConfirmed(home: string, profile: string | null): Promise<boolean> {
  if (!profile) return false;
  return (await readConsents(home)).some((r) => r.profile === profile && EXT_AGE_VERSIONS.includes(r.version));
}

export async function recordTerminalConsent(
  home: string,
  termsVersion: string,
  now = Date.now(),
  by: "terminal" | "agent" = "terminal",
): Promise<ConsentRow> {
  const row = consentRow(TERMINAL_PROFILE, {
    version: TERMINAL_VERSION,
    at: new Date(now).toISOString(),
    termsVersion,
  }, now);
  if (typeof row === "string") throw new Error(`terminal consent: ${row}`);
  if (by === "agent") row.answeredBy = "agent"; // the CLI's own choice, never from a body (consentRow drops unknowns)
  await recordConsent(home, row);
  return row;
}

/** Take the terminal consent back. true when there was one. */
export async function withdrawTerminalConsent(home: string): Promise<boolean> {
  const all = await readConsents(home);
  const keep = all.filter((r) => !(r.profile === TERMINAL_PROFILE && TERMINAL_VERSIONS.includes(r.version)));
  if (keep.length === all.length) return false;
  await fs.writeAtomic0600(
    join(home, CONSENTS_FILE),
    JSON.stringify({ schema: CONSENTS_SCHEMA, consents: keep }, null, 2) + "\n",
  );
  return true;
}
