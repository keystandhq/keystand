// What Keystand keeps of a search (docs/telemetry.md "What people search for"), for `keystand search` and for the search
// on keystand.dev. People paste keys into search boxes, so a term that could hold a key, an email address or a URL is
// dropped whole and sent as `[redacted]`. The same function runs before the term leaves the client and again in the
// Worker before it is stored.
import { KEY_TYPES } from "../generated/sites.ts";

export const REDACTED = "[redacted]";
export const TERM_MAX = 80;

/** The key shapes of the patterns/ catalog, as full-match sources. */
export const keyShapes = (): string[] => [...new Set(Object.values(KEY_TYPES).flat().map((t) => t.regex))];

/** The term to keep for `raw`: lowercased, trimmed, at most 80 characters, `[redacted]` when it could be a secret or
 * personal, null when there is nothing. Self-contained: the website's script is built from its source text. */
export function cleanTerm(raw: unknown, shapes: string[]): string | null {
  if (typeof raw !== "string") return null;
  const full = raw.normalize("NFKC").replace(/[\s​-‍⁠﻿]+/g, " ").trim();
  if (!full) return null;
  const R = "[redacted]";
  if (/@/.test(full) || /:\/\/|\bwww\.|[a-z0-9-]\.[a-z]{2,}(:\d+)?[/?#]\S/i.test(full)) return R;
  // a key prefix with something after it, however short the rest
  const prefix =
    /(^|[^a-z0-9])(sk|pk|rk|sk_live|sk_test|ghp|gho|ghs|github_pat|glpat|hf|gsk|xox[a-z]|xapp|akia|aiza|eyj|npm|re|fc|fw|r8|tvly|pcsk|nfp|ntn|phx|phc|sbp|sb_secret|lin_api|cfut|vcp|sntryu|sntrys|bearer)[-_ :=]+\S*[0-9]\S*/i;
  if (prefix.test(full) && /[a-z0-9_-]{10,}/i.test(full)) return R;
  for (const t of full.split(/[\s"'`,;:=()[\]{}<>|]+/)) {
    if (t.length >= 16 && /\d/.test(t) && /[a-z]/i.test(t)) return R; // a long mixed token
    if (t.length >= 28) return R; // a long run of anything
    if (t.length >= 12 && /^[0-9a-f]+$/i.test(t) && /\d/.test(t)) return R; // hex
    for (const s of shapes) if (t.length >= 16 && new RegExp("^(?:" + s + ")$", "i").test(t)) return R;
  }
  // a key pasted with spaces or dashes in it
  const joined = full.replace(/[\s._-]+/g, "");
  if ((joined.match(/\d/g) || []).length >= 8 && joined.length >= 20) return R;
  return full.toLowerCase().slice(0, 80).trim();
}

export const termFor = (raw: unknown): string | null => cleanTerm(raw, keyShapes());
