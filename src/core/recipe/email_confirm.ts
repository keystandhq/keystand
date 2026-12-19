// `revoke.emailConfirm`: a delete the site finishes only after an emailed confirmation (a link to open, or a code to type).
// Decided 2026-12-19 by the maintainer: a delete may finish with an emailed confirmation, read as narrowly as a sign-in
// code (docs/invariants.md "Revoke: emailed confirmation"). This file is the field's shape and its rules, pure: the lint
// (lint_v1.ts) and the Playwright runner (src/playwright/revoke_email.ts) read the same answer. No I/O, no page, no mail.
//
//   "emailConfirm": { "from": "example.com", "kind": "link" }
//   "emailConfirm": { "from": "example.com", "kind": "code", "button": "Confirm", "subjectRe": "^Confirm (the )?deletion" }
//
// from       the sender's domain (never an address, never a bare word), on the recipe's own domains
// kind       "link": the message's one https link on the recipe's domains is opened in the revoke's tab
//            "code": the code is typed into the one text field of the dialog our press opened
// subjectRe  optional, anchored (^): the message's subject must match it
// since      optional, only "press": mail older than our delete press is never read (that is always so; the field says it)
// button     the one button pressed once afterwards: required for "code" (in that dialog), optional for "link" (on the
//            page the link opened)
import { revokesMany } from "../patterns.ts";
import { baseDomain } from "../pyurl.ts";
import { SENDER_DOMAIN_RE } from "../signin.ts";

export interface EmailConfirmSpec {
  from: string;
  kind: "link" | "code";
  subjectRe?: string;
  button?: string;
}

export const EMAIL_CONFIRM_KEYS = new Set(["from", "kind", "subjectRe", "since", "button", "note"]);

/** The reason a delete that was pressed is not yet proven, when it waits on the emailed confirmation (a fixed word). */
export const EMAIL_CONFIRM_PENDING = "email-confirm-pending";

/** How many minutes back a confirmation may be dated (the reader's window; the press time is the real floor). */
export const EMAIL_CONFIRM_SINCE_MIN = 10;

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

/** The subject pattern, or null when it is not one we run: anchored at the start, short, no groups but (?:), no
 * backreferences, no {} quantifiers (the lint's regex rules; checked again here because the runner trusts no recipe). */
export function subjectPattern(src: unknown): RegExp | null {
  if (!isStr(src) || src.length < 2 || src.length > 100 || !src.startsWith("^")) return null;
  if (/\(\?(?!:)/.test(src) || /\\[1-9]|\\k</.test(src) || /(?<!\\)[{}]/.test(src)) return null;
  try {
    return new RegExp(src, "i");
  } catch {
    return null;
  }
}

/** Does this subject pass the recipe's pattern? No pattern = every subject passes; a pattern that is not one = none. */
export function subjectOk(subjectRe: string | null | undefined, subject: unknown): boolean {
  if (subjectRe === undefined || subjectRe === null) return true;
  const re = subjectPattern(subjectRe);
  return !!re && isStr(subject) && re.test(subject.slice(0, 300));
}

/** What is wrong with a recipe's `revoke.emailConfirm` (lint). `r` is the whole recipe: the sender must be on its domains. */
export function emailConfirmProblems(v: unknown, r: Obj): string[] {
  const E: string[] = [];
  const p = "revoke.emailConfirm";
  if (!isObj(v)) return [`${p}: must be an object ({from, kind})`];
  for (const k of Object.keys(v).filter((k) => !EMAIL_CONFIRM_KEYS.has(k)).sort()) E.push(`${p}: unknown field '${k}'`);
  const domains: string[] = Array.isArray(r?.domains) ? r.domains.filter(isStr) : [];
  if (!isStr(v.from) || !SENDER_DOMAIN_RE.test(v.from)) {
    E.push(`${p}.from: the sender's domain (lowercase, like example.com; never an address)`);
  } else if (!domains.some((d) => baseDomain(d) === baseDomain(v.from))) {
    E.push(`${p}.from: must be on the recipe's own domains (mail from anywhere else is never read)`);
  }
  if (v.kind !== "link" && v.kind !== "code") E.push(`${p}.kind: "link" or "code"`);
  if (v.subjectRe !== undefined && v.subjectRe !== null && !subjectPattern(v.subjectRe)) {
    E.push(`${p}.subjectRe: a pattern of 2-100 characters anchored with ^ (only (?:...) groups, no {} quantifiers)`);
  }
  if (v.since !== undefined && v.since !== "press") E.push(`${p}.since: only "press" (or leave it out)`);
  if (v.button !== undefined && v.button !== null) {
    if (!isStr(v.button) || !v.button.trim() || v.button.length > 80) {
      E.push(`${p}.button: one button's label (max 80)`);
    } else if (revokesMany(v.button)) {
      E.push(`${p}.button: '${v.button}' revokes or deletes more than one key; a revoke is one key's own row`);
    }
  } else if (v.kind === "code") {
    E.push(`${p}.button: required with kind code (the button pressed once after the code is typed)`);
  }
  if (v.note !== undefined && !isStr(v.note)) E.push(`${p}.note: a string`);
  const rv = isObj(r?.revoke) ? r.revoke : {};
  // an expiry is proved by the key alone and leaves its row listed: there is no delete for a mail to finish
  if (rv.expire !== undefined && rv.expire !== null) E.push(`${p}: not with revoke.expire`);
  return E;
}

/** The spec the runner acts on, or null: checked again at run time, before anything is pressed. */
export function cleanEmailConfirm(v: unknown, domains: string[]): EmailConfirmSpec | null {
  if (!isObj(v) || emailConfirmProblems(v, { domains }).length) return null;
  return {
    from: v.from,
    kind: v.kind,
    ...(isStr(v.subjectRe) ? { subjectRe: v.subjectRe } : {}),
    ...(isStr(v.button) ? { button: v.button } : {}),
  };
}
