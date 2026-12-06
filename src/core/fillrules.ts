// What an agent may type (docs/keystand-v2-plan.md Phase 2, drive-surface hardening 3): the recipe-lint fill rules,
// checked in the helper and again in the extension (bundled into extension/replay.js). Allowed: {label}, {date},
// {date+N} (1..3650), {code} (a gmailCode step's emailed verification code, only present inside that run) and
// short literals with no @, no URL or domain, no key-like text and no long digit runs.
// A prompt-injected agent can't type an attacker's email or URL into an invite or webhook form. Pure.
import { KEY_RE } from "./patterns.ts";

const PLACEHOLDER = /\{([^{}]*)\}/g;
const DOMAINISH =
  /(^|[^a-z0-9-])[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|net|org|io|ai|dev|app|co|xyz|me|us|uk|de|fr|in|info|biz|cloud|site|online|tech|sh|so|gg|tv|ly|to)(?![a-z0-9-])/i;
export const MAX_FILL = 64;

/** Why this fill value is refused, or null when it may be typed. `raw` is the template as the agent gave it. */
export function fillProblem(raw: unknown): string | null {
  if (typeof raw !== "string") return "value must be a string";
  if ([...raw].length > 200) return "value too long";
  for (const m of raw.matchAll(PLACEHOLDER)) {
    const p = m[1];
    if (p === "label" || p === "date" || p === "code") continue;
    const d = p.match(/^date\+(\d{1,4})$/);
    if (d && Number(d[1]) >= 1 && Number(d[1]) <= 3650) continue;
    return `unsupported placeholder {${p}} (use {label}, {code}, {date} or {date+N})`;
  }
  const lit = raw.replace(PLACEHOLDER, "");
  if ([...lit].length > MAX_FILL) return `literal text over ${MAX_FILL} characters`;
  if (lit.includes("@")) return "no @ (emails) in typed values";
  if (/:\/\//.test(lit) || /\bwww\./i.test(lit)) return "no URLs in typed values";
  if (DOMAINISH.test(lit)) return "no domain names in typed values";
  if (KEY_RE.test(lit)) return "no key-like text in typed values";
  if (/\d{8,}/.test(lit)) return "no long digit runs in typed values";
  if ([...lit].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) {
    return "no control characters in typed values";
  }
  return null;
}

/** {label} -> the session label, {date} / {date+N} -> ISO dates (the extension fills dates itself too). */
export function renderFill(raw: string, label: string, now: number = Date.now()): string {
  return raw.replace(/\{label\}/g, label).replace(
    /\{date(?:\+(\d{1,4}))?\}/g,
    (_, n) => new Date(now + (n ? Number(n) : 0) * 86400000).toISOString().slice(0, 10),
  );
}
