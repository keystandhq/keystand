// The failure record ("capsule"): when a browser run stops at a recipe step, ONE scrubbed JSON file is written, and only on a
// machine where the maintainers' dev log is on (~/.keystand/devlog.jsonl exists; src/core/devlog.ts). It is words only:
// the site's domain, the step number and goal, a guess at what kind of screen it was, where the run ended up, counts, and
// the control NAMES (nameOf). Never a value, an input's content, a URL path or query, an email, a long digit run, or
// anything key-like. It is never put in a result, telemetry, the ledger or an error. A stopped run becomes a test case.
import * as fs from "./fs.ts";
import { join } from "./path.ts";
import { settings as devlogSettings } from "./devlog.ts";

export const CAPSULE_DIR = "devlog-capsules";
export const SCHEMA = "keystand.capsule/1";

/** One name, scrubbed to plain words: no URL, no path, no email, no digit run over 3, nothing key-like. */
export function scrubWords(s: unknown, max = 40): string {
  let t = String(s ?? "");
  t = t.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s]*/gi, " "); // a URL: path, query and fragment go with it
  t = t.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, " "); // an email
  t = t.replace(/[^\s]*[/\\?#=&][^\s]*/g, " "); // a path, a query, a pair
  const words = t.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean).filter(
    (w) => {
      if (/\d{4,}/.test(w)) return false; // a digit run over 3
      if (/[a-z]/i.test(w) && /\d/.test(w) && w.length >= 10) return false; // letters and digits mixed, long: key-like
      if (w.length >= 20) return false; // any long unbroken word
      if (/^[A-Za-z0-9_\-.]{16,}$/.test(w) && /[_\-.]/.test(w)) return false;
      return !/[^\p{L}\p{N}'’_.-]/u.test(w);
    },
  );
  return words.join(" ").slice(0, max).trim();
}

export interface Snapshot {
  controls: unknown[];
  counts: Record<string, number>;
  /** kinds of input only (password, email, text...), never a value */
  inputKinds: unknown[];
  signs: Record<string, boolean>;
}

const COUNT_KEYS = ["buttons", "links", "inputs", "dialogs", "iframes", "forms"];
const INPUT_KINDS = [
  "text",
  "email",
  "password",
  "search",
  "tel",
  "number",
  "url",
  "checkbox",
  "radio",
  "select",
  "textarea",
  "other",
];

/** A guess at the kind of screen, from names and counts only. */
export function screenKind(snap: Snapshot): string {
  const names = snap.controls.map((c) => String(c).toLowerCase()).join(" | ");
  const k = snap.inputKinds.map(String);
  if (snap.signs.captcha) return "captcha";
  if (k.includes("password")) return "password-form";
  if (/\b(accept|agree|decline|reject)\b.*\bcookies?\b|\bcookies?\b.*\b(accept|reject|decline|manage)\b/.test(names)) {
    return "cookie-banner";
  }
  if (
    /\b(continue|sign ?in|log ?in|sign ?up)\b.*\b(google|github|microsoft)\b|\b(google|github|microsoft)\b/.test(names)
  ) {
    return snap.counts.dialogs ? "sign-in-chooser" : "provider-button";
  }
  if (/\b(verification|verify|code)\b/.test(names) && k.length) return "emailed-code";
  if (/\b(waitlist|join the waitlist|request access)\b/.test(names)) return "waitlist";
  if (/\b(skip|maybe later|not now|get started|welcome)\b/.test(names)) return "welcome";
  if (snap.counts.dialogs && /\b(create|generate|new)\b/.test(names)) return "create-dialog";
  if (/\b(create|generate|new)\b.*\b(key|token|secret)\b|\b(api )?keys?\b/.test(names)) return "keys-page";
  return "other";
}

export interface CapsuleIn {
  /** the recipe's first domain */
  domain: string;
  step: number | null;
  /** the failed step's op word (mint, readKey, click...) */
  goal: string | null;
  status: string;
  /** where the run ended up: login, keys, off-domain, other */
  where: string;
  /** the run's stop words (scrubbed again here) */
  stop: string | null;
  snap: Snapshot | null;
}

/** The scrubbed record. Every string passes scrubWords; counts are clamped; anything not in a list is dropped. */
export function buildCapsule(i: CapsuleIn): Record<string, unknown> {
  const snap = i.snap;
  const names = [...new Set((snap?.controls ?? []).map((c) => scrubWords(c)).filter(Boolean))].slice(0, 40);
  const counts: Record<string, number> = {};
  for (const k of COUNT_KEYS) {
    const n = Number(snap?.counts?.[k]);
    counts[k] = Number.isFinite(n) ? Math.max(0, Math.min(999, Math.round(n))) : 0;
  }
  const kinds: Record<string, number> = {};
  for (const x of snap?.inputKinds ?? []) {
    const k = INPUT_KINDS.includes(String(x)) ? String(x) : "other";
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  const dom = String(i.domain ?? "").toLowerCase();
  return {
    schema: SCHEMA,
    domain: /^[a-z0-9.-]{1,100}$/.test(dom) ? dom : "unknown",
    step: Number.isInteger(i.step) && i.step! >= 0 && i.step! < 1000 ? i.step : null,
    goal: i.goal && /^[a-zA-Z]{1,24}$/.test(i.goal) ? i.goal : null,
    status: /^[a-z-]{1,24}$/.test(i.status) ? i.status : "error",
    screen: snap ? screenKind(snap) : "unknown",
    after: {
      where: ["login", "keys", "off-domain", "other"].includes(i.where) ? i.where : "other",
      stop: scrubWords(i.stop, 120),
    },
    counts,
    inputs: kinds,
    controls: names,
  };
}

/** Write the capsule: only when the dev log is on, 0600, one file. Never throws. Returns whether a file was written. */
export async function writeCapsule(home: string, c: Record<string, unknown>): Promise<boolean> {
  try {
    if (!(await devlogSettings(home)).on) return false;
    fs.allow(home);
    const dir = join(home, CAPSULE_DIR);
    await fs.mkdirp(dir, 0o700);
    const id = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
    await fs.writeAtomic0600(
      join(dir, `${String(c.domain)}-${Date.now()}-${id}.json`),
      JSON.stringify(c, null, 1) + "\n",
    );
    return true;
  } catch {
    return false;
  }
}
