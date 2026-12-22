// ENGINE 6: native replay of recipe format v2 (docs/keystand-v2-plan.md §2, Phase 2) and the hardened drive
// surface the TS helper (keystand, 127.0.0.1:8798) uses. Built to extension/replay.js (importScripts in
// background.js, require() in the node tests) by tools/build_extension.ts.
//
// Two kinds of functions live here:
//   - IN-PAGE (v2Locate, refTarget, keyOverlay, pageEvent): passed to chrome.scripting.executeScript, which
//     serialises them, so each is SELF-CONTAINED. v2Locate and refTarget run in the extension's ISOLATED world;
//     v2Locate uses the one global it needs, `snapshotPage` (extension/snapshot.js, injected into the same
//     world first), so `aria/` alternatives are matched against the accessible names and roles computed by the
//     very code that builds the agent's snapshot.
//   - PURE (stepOp, mintIndexV2, driveOpenProblem, tabState, fillProblem, ...): used by background.js; they may
//     share module code (the bundler inlines src/core/sensitive.ts and src/core/fillrules.ts).
//
// Replay of a v2 targeting step = v2Locate (ISOLATED: pick the element from the selector alternatives, in
// order, and mark it with data-keystand-t=<nonce>) + the v1 engine's doStep (MAIN: click / fill / select the
// marked element, with the same cookie-banner, native-confirm and key-baseline behaviour as v1).
// deno-lint-ignore-file no-explicit-any
import { hostOf, loginOnlyHost, sensitiveHost } from "../core/sensitive.ts";
import { fillProblem, renderFill } from "../core/fillrules.ts";
import { extrasOf, FORMAT_V2, isFormatV2, isStep, stepName } from "../core/recipe/names.ts";

import { CREATE_KEY_SOURCE, webmcpCall, webmcpScan, webmcpVet } from "./webmcp.ts";
import { mintGateMessage, mintLikeClick } from "../core/mintgate.ts";
// revoke.openVia (one link, or a list of up to 3 pressed in order): the same reading and the same refusal of destructive
// wording as the Playwright runner (src/playwright/open_via.ts)
import { openViaProblem, openViaSteps } from "../core/recipe/open_via.ts";
// a revoke's confirm layers (inlineConfirm, overlayConfirm, expire): the same in-page functions the Playwright runner runs
import {
  expirePage,
  inlineConfirmPage,
  markDialogsPage,
  OVERLAY_CONFIRM,
  overlayAllowed,
  overlayConfirmPage,
  pinInlinePage,
} from "../core/revoke_page.ts";
import { BULK_RE_SOURCE, revokesMany } from "../core/patterns.ts";
// a revoke through several pages or a panel (rowOpen + after, panel): the same reading, page checks and panel finder as
// the Playwright runner (src/playwright/revoke.ts revokeMultiPage)
import {
  findPanel,
  hopControlPage,
  judgeHopPage,
  markPanelBefore,
  multiPageOf,
  pageWordsPage,
} from "../core/revoke_hops.ts";
// revoke.method "auto": the same in-page readers and the same picks as the Playwright runner (src/playwright/revoke_auto.ts)
import { listControls, markBefore, openedLayer, pageLook } from "../core/row_controls_page.ts";
import {
  AUTO_SENTENCE,
  classify,
  isUnderstandBox,
  NAMED_METHOD_FIELDS,
  pickConfirm,
  pickMenuItem,
  pickRowControl,
  saysDelete,
  typedWord,
} from "../core/revoke_auto_pick.ts";
import { randPart } from "../core/rowfind.ts";

// GET-SIDE PARITY (engine 20, docs/extension-parity.md): the same page reading and decisions the Playwright runner runs
import {
  idPartPage,
  idTokensOf,
  idTokensPage,
  partsPairOk,
  pickIdPart,
  pickTwoPartSecret,
  wholeChunksPage,
  wholeSecretsOf,
} from "../core/parts_page.ts";
import { base64SecretOk, keyPartsOf } from "../core/recipe/parts.ts";
import { checkVarsFromRecipe, readCheckVars } from "../core/checkvars.ts";
import { cleanEmailConfirm, EMAIL_CONFIRM_SINCE_MIN, subjectOk } from "../core/recipe/email_confirm.ts";
import { emailCodePage, pageButtonPage, revokeLinkOk } from "../core/revoke_email_page.ts";
import { CAPTCHA_SEL, captchaOnPage } from "../core/captcha.ts";

// engine 21: revoke.emailConfirm (the spec's rules, the subject rule and the in-page halves)
export {
  CAPTCHA_SEL,
  captchaOnPage,
  cleanEmailConfirm,
  EMAIL_CONFIRM_SINCE_MIN,
  emailCodePage,
  pageButtonPage,
  revokeLinkOk,
  subjectOk,
};
// the Playwright runner's rehearsal after a mint (run.ts rehearse): is our new key's row on this page? Clicks nothing
import { findKeyRowInPage } from "../playwright/row_finder_page.ts";

export {
  base64SecretOk,
  checkVarsFromRecipe,
  findKeyRowInPage,
  idPartPage,
  idTokensOf,
  idTokensPage,
  keyPartsOf,
  partsPairOk,
  pickIdPart,
  pickTwoPartSecret,
  readCheckVars,
  wholeChunksPage,
  wholeSecretsOf,
};
export {
  AUTO_SENTENCE,
  BULK_RE_SOURCE,
  classify,
  CREATE_KEY_SOURCE,
  expirePage,
  fillProblem,
  findPanel,
  hopControlPage,
  hostOf,
  inlineConfirmPage,
  isUnderstandBox,
  judgeHopPage,
  listControls,
  loginOnlyHost,
  markBefore,
  markDialogsPage,
  markPanelBefore,
  mintGateMessage,
  mintLikeClick,
  multiPageOf,
  NAMED_METHOD_FIELDS,
  openedLayer,
  openViaProblem,
  openViaSteps,
  OVERLAY_CONFIRM,
  overlayAllowed,
  overlayConfirmPage,
  pageLook,
  pageWordsPage,
  pickConfirm,
  pickMenuItem,
  pickRowControl,
  pinInlinePage,
  randPart,
  renderFill,
  revokesMany,
  saysDelete,
  sensitiveHost,
  typedWord,
  webmcpCall,
  webmcpScan,
  webmcpVet,
};

/** Phase 3 heal: may a failed step of a replay become a heal request? Only steps up to and including the mint
 * (the run stops BEFORE that step; a step after the mint never heals, so nothing is ever clicked twice). */
export function healable(i: number, mintAt: number, op: { kind?: string }): boolean {
  return op.kind === "act" && mintAt >= 0 && i <= mintAt;
}

// format, step names and extras: keystand.* written, the old keyrack.* spelling still run (src/core/recipe/names.ts)
export { FORMAT_V2 };
export const isV2Recipe = (r: any): boolean => !!r && typeof r === "object" && isFormatV2(r.format);

// ---------------------------------------------------------------- pure: v2 steps -> engine operations
export interface Op {
  kind: "goto" | "act" | "readKey" | "wait" | "key" | "gmailCode" | "checkPerms" | "skip" | "refuse";
  action?: "click" | "fill" | "select" | "hover" | "doubleClick";
  url?: string;
  selectors?: (string | string[])[];
  value?: string;
  option?: unknown;
  pick?: unknown;
  textRe?: string;
  expect?: string;
  mints?: boolean;
  prefix?: string;
  selector?: string | null; // readKey: the first plain-CSS alternative
  from?: string;
  since?: number;
  u?: number;
  want?: string; // gmailCode: "code" (default) or "link"
  hosts?: string[]; // gmailCode+link: the only hosts an emailed link may be opened on
  scope?: string | null; // checkPerms: CSS of the permission list (null = the whole page)
  urlPrefix?: string;
  reveal?: Record<string, unknown>; // readKey: {text} | {selector} (+ scope "row"), pressed only after the mint
  capturePrompt?: boolean; // keystand.mint (engine 10): its copy-fallback window.prompt text on the recipe's domains is the key
  optional?: boolean; // engine 13: a first-time setup click/fill before the mint, skipped when its control isn't there
  existing?: boolean; // readKey (engine 10): the site's one existing key, read from one element / the captured prompt
  key?: string;
  type?: string;
  timeout?: number;
  label?: string; // what the step targets, for error messages (never page text)
}

const firstCss = (sels: unknown): string | null => {
  if (!Array.isArray(sels)) return null;
  for (const a of sels) {
    const parts = Array.isArray(a) ? a : [a];
    const s = String(parts[parts.length - 1] ?? "");
    if (parts.length === 1 && s && !/^(aria|text|xpath|pierce)\//.test(s)) return s;
  }
  return null;
};

const describeSels = (sels: unknown): string => {
  if (!Array.isArray(sels) || !sels.length) return "?";
  const a = sels[0];
  const s = String((Array.isArray(a) ? a[a.length - 1] : a) ?? "");
  return s.replace(/^(aria|text|xpath|pierce)\//, "").replace(/\[role="[a-z]+"\]$/, "").slice(0, 60);
};

/** What the engine does for one v2 step. Unknown or refused steps come back as {kind: "refuse"}. */
export function stepOp(step: any): Op {
  if (!step || typeof step !== "object") return { kind: "refuse", type: "?" };
  const ex = extrasOf(step);
  const k = ex && typeof ex === "object" ? ex : {};
  const sels = step.selectors;
  switch (step.type) {
    case "navigate":
      return { kind: "goto", url: step.url, type: "navigate" };
    case "click":
    case "doubleClick":
      return {
        kind: "act",
        action: "click",
        selectors: sels,
        textRe: k.textRe,
        pick: k.pick,
        expect: k.expect,
        mints: false,
        ...(k.optional === true ? { optional: true } : {}),
        type: step.type,
        label: describeSels(sels),
      };
    case "hover":
      return { kind: "act", action: "hover", selectors: sels, type: "hover", label: describeSels(sels) };
    case "change":
      return {
        kind: "act",
        action: "fill",
        selectors: sels,
        value: step.value,
        ...(k.optional === true ? { optional: true } : {}),
        type: "change",
        label: describeSels(sels),
      };
    case "waitForElement":
      return { kind: "wait", selectors: sels, timeout: Number(step.timeout) || 10000, type: "waitForElement" };
    case "keyDown":
    case "keyUp":
      return { kind: "key", key: String(step.key || ""), type: step.type };
    case "scroll":
    case "setViewport":
      return { kind: "skip", type: step.type };
    case "customStep": {
      const p = step.parameters && typeof step.parameters === "object" ? step.parameters : {};
      switch (stepName(step.name)) {
        case "keystand.mint":
          return {
            kind: "act",
            action: "click",
            selectors: p.selectors,
            textRe: p.textRe,
            pick: p.pick,
            expect: p.expect,
            mints: true,
            ...(p.capturePrompt === true ? { capturePrompt: true } : {}),
            type: "keystand.mint",
            label: describeSels(p.selectors),
          };
        case "keystand.fill":
          return {
            kind: "act",
            action: "fill",
            selectors: p.selectors,
            value: p.value,
            ...(p.optional === true ? { optional: true } : {}),
            type: "keystand.fill",
            label: describeSels(p.selectors),
          };
        case "keystand.select":
          return {
            kind: "act",
            action: "select",
            selectors: p.selectors,
            option: p.option,
            pick: p.pick,
            type: "keystand.select",
            label: describeSels(p.selectors),
          };
        case "keystand.readKey":
          return {
            kind: "readKey",
            prefix: typeof p.prefix === "string" ? p.prefix : "",
            selector: firstCss(p.selectors),
            from: p.from || "dom",
            urlPrefix: p.urlPrefix,
            // engine 7: a show/copy control pressed after the mint, in the mint's dialog or (scope "row") the new row
            ...(p.reveal && typeof p.reveal === "object" && !Array.isArray(p.reveal) ? { reveal: p.reveal } : {}),
            ...(p.existing === true ? { existing: true } : {}),
            type: "keystand.readKey",
          };
        case "keystand.checkPerms":
          return {
            kind: "checkPerms",
            scope: typeof p.scope === "string" && p.scope ? p.scope : null,
            type: "keystand.checkPerms",
          };
        case "keystand.gmailCode":
          return {
            kind: "gmailCode",
            from: typeof p.from === "string" ? p.from : "",
            since: numInRange(p.since, 1, 120, 15),
            u: numInRange(p.u, 0, 9, 0),
            want: p.want === "link" ? "link" : "code",
            hosts: Array.isArray(p.hosts)
              ? p.hosts.filter((h: unknown) => typeof h === "string" && /^[\w.-]+$/.test(h)).slice(0, 8)
              : [],
            timeout: numInRange(p.timeout, 5000, 60000, 25000),
            type: "keystand.gmailCode",
          };
      }
      return { kind: "refuse", type: `customStep ${String(step.name)}` };
    }
  }
  return { kind: "refuse", type: String(step.type) }; // close, unknown types
}

/** Engine 8: the permission labels a checkPerms step ticks: the job's requested perms, else the recipe's default
 * `perms`. Every one must be in the recipe's `permsAllowed`, so a job can't make the engine tick arbitrary text.
 * The reason never echoes a requested string (only counts). Pure. */
export function permsToTick(
  recipe: any,
  requested: unknown,
): { ok: true; perms: string[] } | { ok: false; why: string } {
  const pa = recipe && Array.isArray(recipe.permsAllowed) ? recipe.permsAllowed : [];
  const allowed: string[] = pa.filter((p: unknown) => typeof p === "string" && p && !p.includes("*"));
  if (!allowed.length || allowed.length !== pa.length) {
    return { ok: false, why: "the recipe has no valid permsAllowed" };
  }
  const req: unknown = Array.isArray(requested) && requested.length ? requested : recipe.perms;
  if (!Array.isArray(req) || !req.length) return { ok: false, why: "no permissions asked for and no default perms" };
  if (req.length > 32 || !req.every((p) => typeof p === "string")) return { ok: false, why: "bad permission list" };
  const out = req.filter((p) => !allowed.includes(p as string)).length;
  if (out) return { ok: false, why: `${out} requested permission(s) aren't in the recipe's permsAllowed` };
  return { ok: true, perms: [...new Set(req as string[])] };
}

/** Index of the step that creates the key (keystand.mint, or the old keyrack.mint), or -1. */
export function mintIndexV2(recipe: any): number {
  const steps = recipe && Array.isArray(recipe.steps) ? recipe.steps : [];
  return steps.findIndex((s: any) => isStep(s, "mint"));
}

const numInRange = (v: unknown, lo: number, hi: number, dflt: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
};

// ---------------------------------------------------------------- keystand.gmailCode (email verification codes)
// A site that gates key creation behind an emailed code needs the inbox — and the session drive surface stays
// out of mail on purpose (sensitiveHost). So this is its own narrow path instead, used only by the
// keystand.gmailCode recipe step and `keystand signin`: open Gmail in the profile's own signed-in
// session (no credentials, no OAuth, nothing Keystand stores), read the newest matching message, and return
// ONLY the extracted code. Never the body, never typed anywhere by itself; multi-account = one Chrome
// profile per Gmail, or the account index u/0..9 within a profile.

/** The Gmail search URL for recent messages (newest first). Inbox only, never Spam or Trash: a spam folder is
 *  where anyone can drop a message that names the site. `after:` takes epoch seconds — newer_than: has no
 *  minutes unit, and an invalid value matches nothing. Pure. */
export function gmailSearchUrl(o: { from?: string; sinceMinutes?: number; u?: number }): string {
  const epoch = Math.floor(Date.now() / 1000) - numInRange(o.sinceMinutes, 1, 120, 15) * 60;
  const q = ["in:inbox", "-in:spam", "-in:trash", `after:${epoch}`];
  const from = String(o.from ?? "").trim();
  if (from) {
    // Gmail's from: matches the exact @domain, so subdomain senders (authorization.betterstack.com)
    // never match the apex (from:betterstack.com). Search the site's own term (the root label)
    // across from/subject/body instead. That is only a narrowing: pickGmailRow then requires the row's
    // sender address to be exactly the recipe's address or that domain (or a subdomain), never a substring,
    // and the link must be on the recipe's domains, so the anti-phishing gate holds.
    const labels = from.replace(/^@/, "").split(".");
    const term = labels.length > 2 ? labels[labels.length - 2] : from;
    q.push(term);
  }
  // Gmail's own hashes carry literal `from:`/`after:`; only spaces become '+', the rest is ASCII-safe
  const enc = encodeURIComponent(q.join(" ")).replace(/%20/g, "+").replace(/%3A/gi, ":");
  return `https://mail.google.com/mail/u/${numInRange(o.u, 0, 9, 0)}/#search/${enc}`;
}

const CODEY = /code|otp|passcode|\bpin\b|verif/i;
const LINKY = /verif|confirm|activate|magic|sign-?in|log-?in|invite|email/i;
const BADLINK = /unsub|preferences|privacy|terms|blog|help|calendar\.google|accounts\.google|mail\.google/i;

/** The link in a confirmation email: https only, on one of `hosts` (required when hosts given). Pure. */
export function pickGmailLink(hrefs: string[], hosts: string[] | null): string | null {
  const list = (Array.isArray(hrefs) ? hrefs : []).filter((h) => /^https:\/\//i.test(h) && !BADLINK.test(h));
  const onHost = (u: string): boolean => {
    try {
      const h = new URL(u).hostname.toLowerCase();
      return !!hosts && hosts.some((d) => h === d.toLowerCase() || h.endsWith("." + String(d).toLowerCase()));
    } catch {
      return false;
    }
  };
  if (hosts && hosts.length) {
    return list.find((u) => onHost(u) && LINKY.test(u)) || list.find((u) => onHost(u)) || null;
  }
  return list.find((u) => LINKY.test(u)) || list[0] || null;
}

/** The verification code in an email text: 4-8 digits (spaces/dashes allowed) near a code-ish word, or a short
 *  upper-case letters-and-digits code right after the word "code". Several candidates: the one nearest a
 *  code-ish word wins (ties: the first). Pure. */
export function extractGmailCode(text: string): string | null {
  const t = String(text ?? "");
  const words = Array.from(t.matchAll(new RegExp(CODEY.source, "gi"))).map((m) => {
    const s = m.index ?? 0;
    return [s, s + m[0].length];
  });
  if (!words.length) return null;
  // the gap to the nearest code-ish word: within 60 characters before the candidate or 40 after it
  const gapOf = (s: number, e: number): number => {
    let best = Infinity;
    for (const [ws, we] of words) {
      if (we <= s && s - we <= 60) best = Math.min(best, s - we);
      else if (ws >= e && ws - e <= 40) best = Math.min(best, ws - e);
    }
    return best;
  };
  let pick: string | null = null, pickGap = Infinity;
  for (const m of t.matchAll(/(?<![\dA-Za-z])(\d[\d -]{2,10}\d)(?![\dA-Za-z])/g)) {
    // "482 913" and "48-29 13" are one code; "482913 11" (a code, then a time) is the first group alone
    const groups = m[1].split(/[\s-]+/);
    const ragged = groups.length > 1 && groups[0].length >= 4 && groups.some((x) => x.length !== groups[0].length);
    const digits = ragged ? groups[0] : groups.join("");
    if (digits.length < 4 || digits.length > 8) continue;
    const at = m.index ?? 0;
    const g = gapOf(at, at + (ragged ? groups[0].length : m[1].length));
    if (g < pickGap) [pick, pickGap] = [digits, g];
  }
  // "code: AB12CD", "code is X7K9QP": upper-case letters and digits (both), 5-10 characters
  for (const m of t.matchAll(/\bcode\b(?:\s+is)?\s*[:-]?\s*([A-Za-z0-9]{5,10})(?![A-Za-z0-9])/gi)) {
    const c = m[1];
    if (!/\d/.test(c) || !/[A-Z]/.test(c) || /[a-z]/.test(c)) continue;
    const g = m[0].length - c.length - 4; // the distance from the end of "code"
    if (g < pickGap) [pick, pickGap] = [c, g];
  }
  return pick;
}

/** Is the row's sender address the recipe's? `from` is an address (exact) or a domain (that domain or a subdomain of
 *  it, never a substring: "evil-site.com" and "site.com.evil.io" are not "site.com"). The row's text never counts. */
export function senderMatches(email: unknown, from: unknown): boolean {
  const e = String(email ?? "").trim().toLowerCase(), f = String(from ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!e || !f || !/^[^@\s]+@[^@\s]+$/.test(e)) return false;
  if (f.includes("@")) return e === f;
  const host = e.split("@")[1];
  // a bare site word ("clerk", as older recipes name it) is the sender domain's registrable label: clerk.com,
  // accounts.clerk.dev; never evil-clerk.com or clerk.evil.io
  if (!f.includes(".")) return host.split(".").slice(-2)[0] === f && host.includes(".");
  return host === f || host.endsWith("." + f);
}

/** The search row to read, as strictly as the Playwright runner's reader (tools/pw_gmail.ts codeFromRows; the drift test
 *  is tests/deno/mail_drift_test.ts): only rows with a readable date inside the last `sinceMinutes`, not older than
 *  `after` (the request's own time, epoch ms; Gmail's dates are whole minutes, so that minute counts) when given, and
 *  whose EVERY participant (a thread's replies too) is the sender. Two different matching sender addresses are
 *  ambiguous: none. The newest such row, else -1: never an older message, never anyone else's. Pure. */
export function pickGmailRow(
  rows: { email?: string; emails?: string[]; text?: string; at?: number | null }[],
  o: { from?: string; sinceMinutes?: number; now?: number; after?: number | null },
): number {
  const list = Array.isArray(rows) ? rows : [];
  const from = String(o.from ?? "").trim().toLowerCase();
  if (!from) return -1; // a recipe names its sender; without one nothing is read
  const now = typeof o.now === "number" ? o.now : Date.now();
  const since = numInRange(o.sinceMinutes, 1, 120, 15);
  const floor = typeof o.after === "number" && o.after > 0 ? Math.floor(o.after / 60_000) * 60_000 : -Infinity;
  const who = (r: { email?: string; emails?: string[] }) =>
    Array.isArray(r?.emails) && r.emails.length ? r.emails : r?.email ? [r.email] : [];
  const senders = new Set<string>();
  let best = -1;
  list.forEach((r, i) => {
    const at = r?.at;
    if (typeof at !== "number" || !Number.isFinite(at)) return; // an undated row is not trusted
    if (at < floor || now - at > since * 60_000 || at > now + 5 * 60_000) return;
    const es = who(r);
    if (!es.length || !es.every((e) => senderMatches(e, from))) return;
    for (const e of es) senders.add(String(e).toLowerCase());
    if (best < 0 || at > (list[best].at as number)) best = i;
  });
  return senders.size > 1 ? -1 : best;
}

/** {code} -> the fetched code (the fill value in the recipe). Pure. */
export function substituteCode(value: string, code: string): string {
  return String(value).replace(/\{code\}/g, code);
}

/** IN-PAGE (Gmail tab, MAIN world): the search result rows. Self-contained. `probe` is a small
 *  structure fingerprint (counts and title, never message content) for diagnosing an empty search.
 *  Uses textContent, not innerText: a background tab may never be painted, and layout-dependent
 *  innerText comes back empty while the DOM is fully populated. */
export function gmailSearchRows(_arg: null): {
  rows: { email: string; emails: string[]; text: string; at: number | null; thread: string; subject: string }[];
  signedIn: boolean;
  probe?: string;
} {
  const rows: { email: string; emails: string[]; text: string; at: number | null; thread: string; subject: string }[] =
    [];
  for (const tr of Array.from(document.querySelectorAll("tr.zA")) as HTMLElement[]) {
    const em = tr.querySelector(".yW span[email]") || tr.querySelector("span[email]");
    // every participant of the row (a thread's replies too): pickGmailRow reads a row only when all are the sender
    const all = Array.from(tr.querySelectorAll(".yW span[email]")).map((x) => String(x.getAttribute("email") || ""))
      .filter(Boolean);
    // text nodes joined with spaces: the snippet's code isn't glued to the time in the next cell
    const parts: string[] = [];
    const walk = (n: Node, depth: number): void => {
      if (depth > 30 || parts.length > 400) return;
      if (n.nodeType === 3) parts.push(String(n.textContent || ""));
      else if (n.nodeType === 1) { for (const c of Array.from(n.childNodes)) walk(c, depth + 1); }
    };
    walk(tr, 0);
    const text = parts.join(" ").replace(/\s+/g, " ").trim();
    // the row's date from its title ("Mon, Dec 7, 2026, 11:58 AM"); null when it doesn't parse
    const dt = tr.querySelector("td.xW span[title]") || tr.querySelector(".xW span[title]");
    let at: number | null = null;
    if (dt) {
      const n = Date.parse(String(dt.getAttribute("title") || "").replace(/[  ]/g, " ").replace(/ at /, " "));
      if (Number.isFinite(n)) at = n;
    }
    // the subject alone (a delete's emailed confirmation may name one: revoke.emailConfirm.subjectRe, as tools/pw_gmail.ts)
    const sj = tr.querySelector(".bog");
    const subject = sj ? String(sj.textContent || "").replace(/\s+/g, " ").trim().slice(0, 300) : "";
    const th = tr.querySelector("[data-legacy-thread-id]");
    const tid = th ? String(th.getAttribute("data-legacy-thread-id") || "") : "";
    if (text) {
      rows.push({
        email: em && em.getAttribute ? String(em.getAttribute("email") || "") : "",
        emails: all,
        text,
        at,
        thread: /^[0-9a-f]{8,24}$/i.test(tid) ? tid : "",
        subject,
      });
    }
  }
  const body = String((document.body && document.body.textContent) || "");
  const signedIn = body.length > 0 && !/to continue to Gmail|sign in to continue/i.test(body.slice(0, 2000));
  let probe: string | undefined;
  if (!rows.length) {
    const cand = ["tr.zA", "[gh=tl] tr", "div[role=listitem]", "tr"].map((s) =>
      `${s}:${document.querySelectorAll(s).length}`
    ).join(" ");
    probe = `${String((document && document.title) || "").slice(0, 60)} | ${cand}`;
  }
  return { rows, signedIn, probe };
}

/** IN-PAGE (Gmail tab): open the search row that was picked, found again by its thread id (by its sender's address
 *  when the row had no id), never by position: the list can change between the read and the click. Self-contained. */
export function gmailOpenRow(q: { thread?: string; email?: string } | null): boolean {
  // classic Gmail rows are tr.zA; the refreshed UI renders div[role=link] rows - both carry the
  // sender chip (span[email]), which filters out random role=link controls.
  const all = (Array.from(document.querySelectorAll("tr.zA, div[role=link]")) as HTMLElement[]).filter((r) =>
    r.querySelector("span[email]")
  );
  const id = String((q && q.thread) || ""), email = String((q && q.email) || "").toLowerCase();
  const tr = id
    ? all.find((r) => {
      const t = r.querySelector("[data-legacy-thread-id]");
      return !!t && t.getAttribute("data-legacy-thread-id") === id;
    })
    : all.find((r) => !!email && String(r.querySelector("span[email]")!.getAttribute("email")).toLowerCase() === email);
  if (!tr) return false;
  const t = (tr.querySelector("div[role=link], .xS") || tr) as HTMLElement;
  t.click();
  return true;
}

/** IN-PAGE (Gmail tab, a conversation open): the address the NEWEST message says it is from, or null. Self-contained. */
export function gmailOpenedSender(_arg: null): string | null {
  const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) =>
    !!e.querySelector(".a3s, .kv, .kQ, .adn")
  );
  const last = items.length ? items[items.length - 1] : null;
  const who = last ? last.querySelector("span.gD[email]") : null;
  return who ? String(who.getAttribute("email") || "") || null : null;
}

/** IN-PAGE (Gmail tab, a conversation open, ISOLATED world): the NEWEST message only (the thread's last expanded
 *  message), as tools/pw_gmail.ts gmailOpenedSrc: its sender address ("" when unread: the caller fails closed), its own
 *  date (null when unread) and the links of its body, never those in quoted text (.gmail_quote, .im: an older
 *  message's). null while the newest body isn't drawn: never the message before it. Self-contained. */
export function gmailOpenedMessage(
  _arg: null,
): { who: string; at: number | null; links: { href: string; text: string }[] } | null {
  const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) =>
    !!e.querySelector(".a3s, .kv, .kQ, .adn")
  );
  const last = items.length ? items[items.length - 1] : null;
  if (!last) return null;
  const bodies = Array.from(last.querySelectorAll("div.a3s")).filter((e) =>
    !(e.parentElement && e.parentElement.closest("div.a3s"))
  );
  if (!bodies.length) return null;
  const who = last.querySelector("span.gD[email]");
  const dt = last.querySelector("span.g3[title], .g3[title]");
  const n = dt
    ? Date.parse(String(dt.getAttribute("title") || "").replace(/[\u202f\u00a0]/g, " ").replace(/ at /, " "))
    : NaN;
  const links: { href: string; text: string }[] = [];
  for (
    const a of Array.from(bodies[bodies.length - 1].querySelectorAll("a[href]")).slice(0, 200) as HTMLAnchorElement[]
  ) {
    if (a.closest(".gmail_quote, .im")) continue;
    links.push({
      href: String(a.href || a.getAttribute("href") || ""),
      text: String(a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200),
    });
  }
  return { who: who ? String(who.getAttribute("email") || "") : "", at: Number.isFinite(n) ? n : null, links };
}

/** IN-PAGE (Gmail tab): the address of the account this Gmail slot shows, from the account button's label ("Google
 *  Account: Name (address)"), as tools/pw_gmail.ts gmailAccountSrc; never the page title. null when none. */
export function gmailAccount(_arg: null): string | null {
  for (const a of Array.from(document.querySelectorAll("a[aria-label*='Google Account']")).slice(0, 5)) {
    const m = String(a.getAttribute("aria-label") || "").match(/\(([^()\s]+@[^()\s]+)\)\s*$/);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/** IN-PAGE (Gmail tab, the search open): open one conversation by its thread id without a click: the
 *  search URL plus "/<id>", the way Gmail links a conversation opened from a search. Self-contained. */
export function gmailOpenThread(id: string | null): boolean {
  const t = String(id || "");
  if (!/^[0-9a-f]{8,24}$/i.test(t)) return false;
  const h = String(location.hash || "");
  if (!/^#search\/[^/]+$/.test(h)) return false;
  location.hash = `${h}/${t}`;
  return true;
}

/** IN-PAGE (Gmail tab, a conversation open): if the thread's newest message (the last one: Gmail lists
 *  them oldest first) is collapsed, click its collapsed header once to expand it. Nothing else is clicked:
 *  no reply, no labels, no other message. Self-contained. */
export function gmailExpandNewest(_arg: null): boolean {
  const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) =>
    !!e.querySelector(".a3s, .kv, .kQ, .adn")
  );
  const last = items.length ? items[items.length - 1] : null;
  if (!last || last.querySelector(".a3s")) return false;
  const head = last.querySelector(".kv, .kQ") as HTMLElement | null;
  if (!head) return false;
  head.click();
  return true;
}

/** IN-PAGE (Gmail tab, a conversation open): the text of the NEWEST message's body only (the thread's last
 *  message, never an older one). Text nodes are joined with spaces, so a code in its own table cell isn't
 *  glued to the words around it; style and script text is skipped. textContent, not innerText, for the
 *  same unpainted-background-tab reason as gmailSearchRows. Self-contained. */
export function gmailBodyText(_arg: null): string | null {
  const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) =>
    !!e.querySelector(".a3s, .kv, .kQ, .adn")
  );
  const last = items.length ? items[items.length - 1] : null;
  const scope: Element | Document = last || document;
  const bodies = Array.from(scope.querySelectorAll("div.a3s")).filter((e) =>
    !(e.parentElement && e.parentElement.closest("div.a3s"))
  );
  const body = bodies[bodies.length - 1];
  if (!body) return null;
  const parts: string[] = [];
  const walk = (n: Node, depth: number): void => {
    if (depth > 60 || parts.length > 5000) return;
    if (n.nodeType === 3) {
      const v = String(n.textContent || "").trim();
      if (v) parts.push(v);
      return;
    }
    if (n.nodeType !== 1) return;
    const tag = String((n as Element).tagName || "").toUpperCase();
    if (tag === "STYLE" || tag === "SCRIPT") return;
    for (const c of Array.from(n.childNodes)) walk(c, depth + 1);
  };
  walk(body, 0);
  const t = parts.join(" ").replace(/\s+/g, " ").trim();
  return t || null;
}

/** IN-PAGE (Gmail tab, a conversation open): the https links in the message. Self-contained. */
export function gmailLinks(_arg: null): string[] {
  const out: string[] = [];
  // the newest message only: an older message in the thread may be someone else's
  const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) =>
    !!e.querySelector(".a3s, .kv, .kQ, .adn")
  );
  const scope: Element | Document = items.length ? items[items.length - 1] : document;
  for (const a of Array.from(scope.querySelectorAll("div.a3s a[href], div.ii a[href]")) as HTMLAnchorElement[]) {
    const h = String(a.href || "");
    if (/^https:\/\//i.test(h)) out.push(h);
  }
  return out;
}

/** The readKey operation of a v2 recipe ({} when there is none). */
export function readOpV2(recipe: any): Op | Record<string, never> {
  const steps = recipe && Array.isArray(recipe.steps) ? recipe.steps : [];
  const s = steps.find((x: any) => isStep(x, "readKey"));
  return s ? stepOp(s) : {};
}

const hasLabelAlt = (sels: unknown) =>
  Array.isArray(sels) &&
  sels.some((a) => {
    const parts = Array.isArray(a) ? a : [a];
    return /^(aria|text)\//.test(String(parts[parts.length - 1] ?? ""));
  });

/** Arguments for v2Locate for an "act" operation (pick/textRe choose options for a select, not the element). */
export function locateArgs(op: Op, mark: string): Record<string, unknown> {
  const sel = op.action === "select";
  return {
    selectors: op.selectors,
    textRe: sel ? undefined : op.textRe,
    pick: sel ? undefined : op.pick,
    mark,
    labelled: op.action === "click" && (!!op.textRe || hasLabelAlt(op.selectors)),
  };
}

/** The v1 doStep that performs an "act" operation on the element v2Locate marked. {label} is filled here. */
export function doStepFor(op: Op, mark: string, label: string | null, extra: Record<string, unknown> = {}) {
  const selector = `[data-keystand-t="${mark}"]`;
  if (op.action === "fill") {
    const v = String(op.value ?? "");
    return { action: "fill", selector, value: label != null ? v.replace("{label}", label) : v, ...extra };
  }
  if (op.action === "select") {
    return { action: "select", selector, option: op.option, ...(op.pick != null ? { pick: op.pick } : {}), ...extra };
  }
  // mints: doStep remembers the box the create button sits in (readKey/revealKey look there)
  return { action: "click", selector, ...(op.mints ? { mints: true } : {}), ...extra };
}

// ---------------------------------------------------------------- pure: the session-bound drive surface
/** https, no userinfo or port, host equal to or under one of the domains (the recipe engine's rule). */
// Roots where anyone can get a subdomain (same list as extension/background.js): never "a subdomain of the site".
const SHARED_ROOTS = [
  "atlassian.net",
  "fal.run",
  "railway.app",
  "weaviate.cloud",
  "amazonaws.com",
  "appspot.com",
  "azurewebsites.net",
  "cloudfront.net",
  "deno.dev",
  "firebaseapp.com",
  "fly.dev",
  "herokuapp.com",
  "hf.space",
  "modal.run",
  "netlify.app",
  "ngrok-free.app",
  "ngrok.io",
  "onrender.com",
  "pages.dev",
  "repl.co",
  "replit.app",
  "supabase.co",
  "vercel.app",
  "web.app",
  "workers.dev",
];
export function onDomains(url: unknown, domains: unknown): boolean {
  try {
    const u = new URL(String(url));
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      Array.isArray(domains) && domains.some((d: any) =>
        typeof d === "string" && (h === d || (h.endsWith("." + d) && !SHARED_ROOTS.some((m) =>
          d === m || d.endsWith("." + m)
        )))
      );
  } catch {
    return false;
  }
}

export interface DriveSession {
  site: string;
  domains: string[];
  loginPatterns?: string[];
}

/** Why `open <url>` is refused in this session, or null. */
export function driveOpenProblem(url: unknown, s: DriveSession | null | undefined): string | null {
  if (!s || !Array.isArray(s.domains) || !s.domains.length) {
    return "no drive session (keystand session start <site>)";
  }
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    return "not a URL";
  }
  if (u.protocol !== "https:") return "https only";
  if (u.username || u.password || u.port) return "no user info or port in the URL";
  if (loginOnlyHost(u.href)) {
    return `${u.hostname} is a provider sign-in page: never an open target (reached as the site's redirect; then keystand signin)`;
  }
  if (sensitiveHost(u.href)) return `${u.hostname} is a sensitive site (mail, calendar, banking, passwords): refused`;
  if (!onDomains(u.href, s.domains)) return `${u.hostname} is not one of ${s.site}'s domains (${s.domains.join(", ")})`;
  return null;
}

const DEFAULT_LOGIN = ["/login", "/signin", "/sign-in", "/signup", "/sign-up", "/auth", "accounts.google.com"];

/**
 * Where the session's tab is: "ok" (on the site; background.js still checks for a sign-in page there), "login" (a
 * sign-in page off the site: a provider page, where only `keystand signin` acts, or another login page, the
 * human's), "off". docs/agent-sign-in.md "Driving sign-in pages".
 */
export function tabState(url: unknown, s: DriveSession, loginHit = false): "ok" | "login" | "off" {
  const u = String(url || "");
  if (onDomains(u, s.domains)) return "ok";
  if (sensitiveHost(u) && !loginOnlyHost(u)) return "off";
  const pats = Array.isArray(s.loginPatterns) && s.loginPatterns.length ? s.loginPatterns : DEFAULT_LOGIN;
  if (loginHit || loginOnlyHost(u) || pats.some((p) => p && u.includes(p))) return "login";
  return "off";
}

// ---------------------------------------------------------------- in-page (self-contained)
/**
 * ISOLATED world. Find the element a v2 step targets and mark it (data-keystand-t = a.mark).
 *   a = {selectors, textRe?, pick?, mark, labelled?: boolean (dialog-first rule), fill?: boolean}
 * Alternatives are tried in order; the first that yields a visible element wins:
 *   aria/<name>[role="r"]  computed accessible name (and role) from snapshotPage, compared case-insensitively
 *                          after squashing whitespace; without a role, containers (dialog, row, listbox) don't
 *                          count; if nothing has that name, a control whose visible text equals it does (v1)
 *   (textRe)               keystand.textRe, anchored, case-insensitive, slotted after the aria alternatives
 *   text/<t>               clickable elements whose text contains t, else the deepest element containing it
 *   css | xpath/ | pierce/ querySelectorAll / XPath / through open shadow roots; a chain walks shadow roots
 * Labelled clicks prefer elements inside an open (non-cookie) dialog, as v1 does. `pick` chooses among the
 * winning alternative's matches: "first" (default), "last" or an index.
 */
export function v2Locate(a: any): any {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const visible = (el: any) =>
    !!(el && (el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length)));
  const norm = (s: any) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const textOf = (el: any) =>
    norm(el.innerText || el.value || (el.getAttribute && el.getAttribute("aria-label")) || el.title);
  try {
    for (const old of [...doc.querySelectorAll("[data-keystand-t]")]) old.removeAttribute("data-keystand-t");
  } catch (_) { /* ignore */ }
  if (typeof g.snapshotPage !== "function") return { ok: false, why: "snapshot code missing" };
  const snap = g.snapshotPage({ storeAs: "__keystandLocate", maxNodes: 8000 });
  const els: Map<string, any> = (g.__keystandLocate && g.__keystandLocate.els) || new Map();
  const refs: Record<string, any> = snap.refs || {};
  const CONSENT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  const dialogOf = (el: any) => {
    const d = el && el.closest && el.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]');
    if (!d) return null;
    const t = String(d.innerText || "");
    return CONSENT.test(t) && t.length < 4000 ? null : d;
  };
  const CLICKABLE =
    "button, a, [role=button], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=switch], " +
    "[role=radio], input[type=submit], input[type=button], label";
  // Without an explicit [role=...], aria/<name> means the control, never a container titled the same
  // (a dialog called "Create API key" around the "Create API key" button).
  const CONTAINERS = ["dialog", "alertdialog", "row", "listbox"];
  let re: RegExp | null = null;
  try {
    re = a.textRe ? new RegExp(`^(?:${a.textRe})$`, "i") : null;
  } catch (_) {
    return { ok: false, why: "bad textRe" };
  }
  const shadowAll = (root: any, sel: string): any[] => {
    const out: any[] = [];
    const walk = (r: any) => {
      try {
        out.push(...r.querySelectorAll(sel));
      } catch (_) { /* bad selector */ }
      for (const el of r.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(root);
    return out;
  };
  const rootFor = (parts: string[]): any => {
    let root = doc;
    for (const p of parts) {
      let el = null;
      try {
        el = root.querySelector(p.replace(/^pierce\//, ""));
      } catch (_) {
        return null;
      }
      if (!el) return null;
      root = el.shadowRoot || el.contentDocument || el;
    }
    return root;
  };
  const clickables = (root: any) => {
    try {
      return [...root.querySelectorAll(CLICKABLE)].filter(visible);
    } catch (_) {
      return [];
    }
  };
  const candidates = (alt: any): [string, any[]] => {
    const parts: string[] = (Array.isArray(alt) ? alt : [alt]).map(String);
    const last = parts[parts.length - 1] || "";
    const root = parts.length > 1 ? rootFor(parts.slice(0, -1)) : doc;
    if (!root) return ["chain", []];
    if (last.startsWith("aria/")) {
      const m = last.slice(5).match(/^([\s\S]*)\[role="([a-z]+)"\]$/);
      const name = norm(m ? m[1] : last.slice(5)), role = m ? m[2] : null;
      const hit = Object.keys(refs)
        .filter((id) =>
          norm(refs[id].name) === name &&
          (role ? refs[id].role === role : !CONTAINERS.includes(refs[id].role))
        )
        .map((id) => els.get(id))
        .filter((el) => el && visible(el) && (root === doc || root.contains(el)));
      if (hit.length) return ["aria", hit];
      return ["aria", clickables(root).filter((el) => textOf(el) === name)];
    }
    if (last.startsWith("text/")) {
      const t = norm(last.slice(5));
      if (!t) return ["text", []];
      const c = clickables(root).filter((el) => textOf(el).includes(t));
      if (c.length) return ["text", c];
      const all = [...root.querySelectorAll("*")].filter((el: any) => visible(el) && norm(el.innerText).includes(t));
      return ["text", all.filter((el: any) => ![...el.children].some((k: any) => all.includes(k)))];
    }
    if (last.startsWith("xpath/")) {
      if (typeof doc.evaluate !== "function") return ["xpath", []];
      try {
        const r = doc.evaluate(last.slice(6), root, null, 7, null);
        const out = [];
        for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i));
        return ["xpath", out.filter(visible)];
      } catch (_) {
        return ["xpath", []];
      }
    }
    if (last.startsWith("pierce/")) return ["pierce", shadowAll(root, last.slice(7)).filter(visible)];
    try {
      return ["css", [...root.querySelectorAll(last)].filter(visible)];
    } catch (_) {
      return ["css", []];
    }
  };
  const sels = Array.isArray(a.selectors) ? a.selectors : [];
  const tiers: { alt: number; kind: string; cands: any[] }[] = [];
  let reDone = !re;
  const reTier = () => ({ alt: -1, kind: "textRe", cands: clickables(doc).filter((el) => re!.test(textOf(el))) });
  sels.forEach((alt: any, i: number) => {
    const [kind, cands] = candidates(alt);
    if (!reDone && kind !== "aria") {
      tiers.push(reTier());
      reDone = true;
    }
    tiers.push({ alt: i, kind, cands });
  });
  if (!reDone) tiers.push(reTier());
  const choose = (list: any[]) => {
    if (!list.length) return null;
    const p = a.pick == null ? "first" : a.pick;
    if (p === "last") return list[list.length - 1];
    if (typeof p === "number" && Number.isInteger(p)) return list[p] || null;
    return list[0];
  };
  const passes = a.labelled ? [(el: any) => !!dialogOf(el), () => true] : [() => true];
  for (const keep of passes) {
    for (const t of tiers) {
      const list = t.cands.filter(keep);
      if (!list.length) continue;
      const el = choose(list);
      if (!el) return { ok: false, why: "pick out of range", alt: t.alt };
      el.setAttribute("data-keystand-t", String(a.mark));
      const tag = String(el.tagName || "").toLowerCase();
      return { ok: true, alt: t.alt, kind: t.kind, matches: list.length, tag };
    }
  }
  return { ok: false, why: "not found", tried: tiers.length };
}

/**
 * ISOLATED world. Mark the element behind a snapshot ref (a = {ref, epoch?, mark, fill?}). Refs live in the
 * element map snapshotPage stored for this document; after a navigation (new document, new epoch) the ref is
 * stale and the agent must snapshot again. Fills never target password fields.
 */
export function refTarget(a: any): any {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const s = g.__keystandSnap;
  if (!s || !s.els) return { ok: false, why: "stale-ref" };
  if (a.epoch && a.epoch !== s.epoch) return { ok: false, why: "stale-ref" };
  const el = s.els.get(String(a.ref));
  if (!el) return { ok: false, why: "unknown-ref" };
  // up through shadow roots (their host) and same-origin frames (the frame element) to this document
  const up = (x: any): any => {
    if (x.parentElement) return x.parentElement;
    const rn = x.getRootNode ? x.getRootNode() : null;
    if (rn && rn.host) return rn.host;
    try {
      const od = x.ownerDocument;
      if (od && od !== doc && od.defaultView && od.defaultView.frameElement) return od.defaultView.frameElement;
    } catch (_) { /* another origin */ }
    return null;
  };
  let n = el;
  while (n && n !== doc.documentElement) n = up(n);
  if (!n) return { ok: false, why: "stale-ref" };
  if (!(el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length))) {
    return { ok: false, why: "not visible" };
  }
  const tag = String(el.tagName || "").toLowerCase();
  const type = String((el.getAttribute && el.getAttribute("type")) || "").toLowerCase();
  if (a.fill) {
    const editable = tag === "textarea" || tag === "select" ||
      (tag === "input" &&
        !["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden"].includes(type));
    if (!editable) return { ok: false, why: "not a text field" };
    if (type === "password") return { ok: false, why: "password fields are never filled by an agent" };
  }
  try {
    for (const old of [...doc.querySelectorAll("[data-keystand-t]")]) old.removeAttribute("data-keystand-t");
  } catch (_) { /* ignore */ }
  el.setAttribute("data-keystand-t", String(a.mark));
  // what the learn-time check (learnStepProblem, docs/research/prompt-injection.md §5.4) needs: attributes (never
  // the value), whether a human can see it (an ancestor chain without opacity 0 / visibility hidden / clipping /
  // off-screen placement) and the visible text
  const at = (n: string) => {
    const v = el.getAttribute ? el.getAttribute(n) : null;
    return v == null ? null : String(v).slice(0, 120);
  };
  let hiddenReason: string | null = null;
  const px = (v: any) => {
    const m = String(v || "").match(/^(-?\d+(?:\.\d+)?)(px)?$/);
    return m ? Number(m[1]) : NaN;
  };
  // aria-hidden hides something from a person only while a modal covers it; with no modal open it is a leftover (a
  // modal library that never cleaned up its app root) and the snapshot shows what it holds
  let modal = false;
  try {
    modal = [...doc.querySelectorAll('[aria-modal="true"], dialog[open]')].some((d: any) => {
      let m = d.getAttribute("aria-modal") === "true";
      if (!m) {
        try {
          m = d.matches(":modal");
        } catch (_) { /* old engine */ }
      }
      return m && (d.offsetWidth || d.offsetHeight || (d.getClientRects && d.getClientRects().length)) &&
        !d.contains(el);
    });
  } catch (_) { /* ignore */ }
  for (let p = el, i = 0; p && p !== doc.documentElement && i < 40 && !hiddenReason; p = up(p), i++) {
    if (p.nodeType !== 1) continue;
    const st: Record<string, string> = {};
    for (const part of String((p.getAttribute && p.getAttribute("style")) || "").split(";")) {
      const k = part.indexOf(":");
      if (k > 0) st[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim().toLowerCase();
    }
    const view = p.ownerDocument && p.ownerDocument.defaultView;
    if (view && typeof view.getComputedStyle === "function") {
      try {
        const cs = view.getComputedStyle(p);
        for (const k of ["visibility", "opacity", "clip", "clip-path", "position", "left", "top", "transform"]) {
          const v = cs.getPropertyValue ? cs.getPropertyValue(k) : cs[k];
          if (v) st[k] = String(v).toLowerCase();
        }
      } catch (_) { /* not rendered */ }
    }
    if (p.hasAttribute && (p.hasAttribute("hidden") || p.hasAttribute("inert"))) {
      hiddenReason = p.hasAttribute("inert") ? "inert" : "hidden attribute";
    } else if (modal && p.getAttribute && p.getAttribute("aria-hidden") === "true") hiddenReason = "aria-hidden";
    else if (st.visibility === "hidden" || st.visibility === "collapse") hiddenReason = "visibility:hidden";
    else if (st.opacity !== undefined && !Number.isNaN(Number(st.opacity)) && Number(st.opacity) <= 0.05) {
      hiddenReason = "opacity:0";
    } else if (
      /rect\(\s*0(px)?[, ]\s*0(px)?[, ]\s*0(px)?[, ]\s*0(px)?\s*\)|rect\(\s*1px[, ]\s*1px[, ]\s*1px[, ]\s*1px\s*\)/
        .test(st.clip || "")
    ) hiddenReason = "clip rect";
    else if (/inset\(\s*(?:50|100)%\s*\)|circle\(\s*0/.test(st["clip-path"] || "")) hiddenReason = "clip-path";
    else if (
      (st.position === "absolute" || st.position === "fixed") && (px(st.left) <= -1000 || px(st.top) <= -1000)
    ) hiddenReason = "off-screen";
    else {
      const tr = (st.transform || "").match(/translate(?:x|3d)?\(\s*(-?\d+(?:\.\d+)?)px/);
      if (tr && Number(tr[1]) <= -1000) hiddenReason = "off-screen";
    }
  }
  if (!hiddenReason && typeof el.getBoundingClientRect === "function") {
    try {
      const r = el.getBoundingClientRect();
      const sx = Number(g.scrollX) || 0, sy = Number(g.scrollY) || 0;
      if (r && (r.right + sx <= 0 || r.bottom + sy <= 0)) hiddenReason = "off-screen";
      else if (r && r.width > 0 && r.height > 0 && r.width <= 1 && r.height <= 1) hiddenReason = "zero-size";
    } catch (_) { /* ignore */ }
  }
  const text = String(el.innerText != null ? el.innerText : el.textContent || "").replace(/\s+/g, " ").trim()
    .slice(0, 120);
  // what mintLikeClick needs: does the control say it opens a menu/dialog, is it a real link, is the page a keys page
  // (its path or a visible top heading), is it inside an open dialog about keys
  const KEYWORD = /\b(api[\s_-]?keys?|keys|access keys?|secret keys?|tokens?|credentials?)\b/i;
  const pop = at("aria-haspopup");
  const href = tag === "a" ? at("href") : null;
  let keysPage = false, keyDialog = false;
  try {
    const path = String(g.location && g.location.pathname || "");
    keysPage = /(^|\/)(api[-_]?keys?|keys|tokens?|secrets?|credentials|access[-_]?keys?)(\/|$)/i.test(path) ||
      [...doc.querySelectorAll("h1, h2")].slice(0, 6).some((h: any) =>
        (h.offsetWidth || h.offsetHeight) && KEYWORD.test(String(h.innerText || "").slice(0, 80))
      );
    const dlg = el.closest && el.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]');
    keyDialog = !!dlg && KEYWORD.test(String(dlg.innerText || "").slice(0, 2000)) &&
      !/cookie|consent|tracking technologies/i.test(String(dlg.innerText || "").slice(0, 2000));
  } catch (_) { /* ignore */ }
  return {
    ok: true,
    ariaLabel: at("aria-label"),
    opener: (pop != null && pop !== "false") || at("aria-expanded") != null,
    href,
    keysPage,
    keyDialog,
    tag,
    type: tag === "select" ? "select" : type || tag,
    epoch: s.epoch,
    inputType: tag === "input" ? type || "text" : null,
    placeholder: at("placeholder"),
    name: at("name"),
    id: at("id"),
    autocomplete: at("autocomplete"),
    disabled: !!el.disabled || at("aria-disabled") === "true",
    visible: !hiddenReason,
    hiddenReason,
    text,
  };
}

/**
 * Any world. After a `learn mint` click that showed no key and added no row: did it only open the create form (an
 * open, non-consent dialog with an empty name-like text field to fill)? Then that click was the form's opener, not
 * the mint. Reads attributes and emptiness only, never a value.
 */
export function createFormOpen(): boolean {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const shown = (el: any) =>
    !!(el && (el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length)));
  const dialogs = [...doc.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]')]
    .filter((d: any) =>
      shown(d) && !/cookie|consent|tracking technologies/i.test(String(d.innerText || "").slice(0, 3000))
    );
  return dialogs.some((d: any) =>
    [...d.querySelectorAll("input, textarea")].some((f: any) => {
      const type = String(f.getAttribute("type") || "text").toLowerCase();
      return shown(f) && ["text", "search", ""].includes(type) && !f.readOnly && !f.disabled && !String(f.value || "");
    })
  );
}

/**
 * MAIN world (reads what markPreMint left: __ksPreEls, __ksPreHidden). After a `learn mint` click: did any key-like
 * string appear that wasn't on the page before the click (a = {baseline}: markPreMint's list), and did a create form
 * appear — a new (or newly shown) dialog or form holding an editable text field (empty or prefilled: Spider fills the
 * name in) and nothing that says a key was made. Counts and booleans only; never a value.
 */
export function mintAftermath(a: any): any {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const KEY_RE =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const base = new Set(Array.isArray(a && a.baseline) ? a.baseline.map(String) : []);
  const shown = (el: any) =>
    !!(el && (el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length)));
  const els: any[] = [];
  const walk = (r: any) => {
    let all: any[] = [];
    try {
      all = [...r.querySelectorAll("*")];
    } catch (_) {
      return;
    }
    for (const el of all) {
      els.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(doc);
  let newKeyLike = 0;
  const scan = (s: any) => {
    for (const m of String(s == null ? "" : s).match(KEY_RE) || []) if (!base.has(m)) newKeyLike++;
  };
  scan(doc.body ? doc.body.innerText : "");
  for (const el of els) {
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) scan(el.value);
  }
  const preEls = g.__ksPreEls, preHidden = g.__ksPreHidden;
  const fresh = (el: any) => !preEls || !preEls.has(el) || !!(preHidden && preHidden.has(el));
  const CONSENT = /cookie|consent|tracking technologies/i;
  const KEY_MADE =
    /\b(created|generated|copy|won'?t be (shown|able)|only (be )?shown once|save (it|this|your)|make sure to copy|keep it (safe|secret))\b/i;
  const editable = (f: any) => {
    const tag = String(f.tagName || "");
    const type = String((f.getAttribute && f.getAttribute("type")) || "text").toLowerCase();
    if (tag === "TEXTAREA") return shown(f) && !f.readOnly && !f.disabled;
    return tag === "INPUT" && ["text", "", "email", "url", "number"].includes(type) && shown(f) && !f.readOnly &&
      !f.disabled && !(f.closest && f.closest("[role=search]"));
  };
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], form';
  const boxes = els.filter((d: any) => {
    try {
      return d.matches(DLG) && shown(d);
    } catch (_) {
      return false;
    }
  });
  const formOpened = boxes.some((d: any) => {
    const t = String(d.innerText || "").slice(0, 3000);
    if (CONSENT.test(t) || KEY_MADE.test(t)) return false;
    const fields = [...d.querySelectorAll("input, textarea")].filter(editable);
    if (!fields.length) return false;
    // the box itself appeared (or was shown) after the click, or a field in it did
    if (!fresh(d) && !fields.some(fresh)) return false;
    return [...d.querySelectorAll("button, [role=button], input[type=submit]")].some(shown);
  });
  return { newKeyLike, formOpened };
}

/**
 * MAIN world. Before a drive click that follows an approved mint (an eye / "Show" button): remember the elements that
 * show a masked value right now (bullets or asterisks in their own text, or a filled password-type field). readKey
 * then also looks in exactly those elements: a key that appears there replaced the mask after the mint, which is a
 * key that appeared after the mint (Hyperbolic shows the new key masked in the dialog until its eye is pressed).
 * Returns how many; never a value.
 */
export function markMasked(): number {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const MASK = /[•*·●]{4,}/;
  const out: any[] = [];
  const walk = (r: any) => {
    let all: any[] = [];
    try {
      all = [...r.querySelectorAll("*")];
    } catch (_) {
      return;
    }
    for (const el of all) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
        const type = String(el.getAttribute("type") || "").toLowerCase();
        if ((type === "password" && String(el.value || "")) || MASK.test(String(el.value || ""))) out.push(el);
        continue;
      }
      let own = "";
      for (const n of el.childNodes || []) if (n.nodeType === 3) own += n.textContent;
      if (MASK.test(own)) out.push(el);
    }
  };
  walk(doc);
  g.__ksMaskedEls = out.slice(0, 50);
  return g.__ksMaskedEls.length;
}

// ---------------------------------------------------------------- in-page: settling fade-ins
/**
 * ISOLATED world, async. A control judged hidden (opacity 0 / visibility hidden) may only be fading in: wait two
 * animation frames, then for the running or pending finite animations (CSS transitions, CSS animations, Web
 * Animations) on the control and its ancestors, at most `max` ms. Changes nothing: no animation is finished early and
 * no style is touched, so a decoy that is simply invisible stays invisible (docs/tabs.md §4). Returns {ok, animations}.
 */
export async function settleTarget(a: any): Promise<any> {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const el = doc.querySelector(`[data-keystand-t="${String(a && a.mark).replace(/["\\]/g, "")}"]`);
  if (!el) return { ok: false, why: "not found" };
  const max = Math.min(Number(a && a.max) || 2000, 3000);
  const frame = () =>
    new Promise((r) => {
      const t = setTimeout(r, 250); // a hidden page never runs requestAnimationFrame
      try {
        g.requestAnimationFrame(() => {
          clearTimeout(t);
          r(null);
        });
      } catch (_) { /* no rAF */ }
    });
  await frame();
  await frame();
  const running: any[] = [];
  for (let p = el, i = 0; p && p !== doc.documentElement && i < 40; p = p.parentElement, i++) {
    let list: any[] = [];
    try {
      list = typeof p.getAnimations === "function" ? p.getAnimations() : [];
    } catch (_) { /* ignore */ }
    for (const an of list) {
      try {
        if (an.playState !== "running" && !an.pending) continue;
        const ct = an.effect && an.effect.getComputedTiming ? an.effect.getComputedTiming() : null;
        const end = ct ? Number(ct.endTime) : Infinity;
        if (!Number.isFinite(end)) continue; // an endless animation (a spinner) is never waited for
        const left = end - Number(an.currentTime || 0);
        if (left <= max) running.push(an.finished);
      } catch (_) { /* ignore */ }
    }
  }
  if (running.length) {
    await Promise.race([Promise.allSettled(running), new Promise((r) => setTimeout(r, max))]);
    await frame();
  }
  return { ok: true, animations: running.length };
}

// ---------------------------------------------------------------- in-page: hover-revealed controls
/**
 * ISOLATED world, async. A control a human sees only on hover (opacity 0 until its row or card is hovered, or faded
 * in): hover it the way a pointer would (pointer/mouse over and enter on the control and its containers, which is
 * what React's onMouseEnter and hover-state scripts listen to) and focus it (:focus / :focus-within are real), then
 * wait for the opacity/visibility transition. Clicks nothing. Returns {ok, waited}.
 */
export async function hoverReveal(a: any): Promise<any> {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const el = doc.querySelector(`[data-keystand-t="${String(a && a.mark).replace(/["\\]/g, "")}"]`);
  if (!el) return { ok: false, why: "not found" };
  const chain: any[] = [];
  for (let p = el, i = 0; p && p !== doc.body && p !== doc.documentElement && i < 8; p = p.parentElement, i++) {
    chain.push(p);
  }
  let at: any = {};
  try {
    const r = el.getBoundingClientRect();
    at = { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
  } catch (_) { /* ignore */ }
  const base = { cancelable: true, composed: true, view: g, ...at };
  for (const p of [...chain].reverse()) { // outermost first, as a pointer arriving would
    try {
      if (typeof g.PointerEvent === "function") {
        p.dispatchEvent(new g.PointerEvent("pointerover", { ...base, bubbles: true, pointerType: "mouse" }));
        p.dispatchEvent(new g.PointerEvent("pointerenter", { ...base, bubbles: false, pointerType: "mouse" }));
      }
      p.dispatchEvent(new g.MouseEvent("mouseover", { ...base, bubbles: true }));
      p.dispatchEvent(new g.MouseEvent("mouseenter", { ...base, bubbles: false }));
      p.dispatchEvent(new g.MouseEvent("mousemove", { ...base, bubbles: true }));
    } catch (_) { /* ignore */ }
  }
  try {
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
  } catch (_) { /* ignore */ }
  // the longest opacity/visibility transition or animation on the chain (capped), plus a frame
  const secs = (v: any) =>
    String(v || "").split(",").map((s) => {
      const m = s.trim().match(/^(-?\d*\.?\d+)(ms|s)$/);
      return m ? Number(m[1]) * (m[2] === "s" ? 1000 : 1) : 0;
    });
  let wait = 0;
  for (const p of chain) {
    try {
      const cs = g.getComputedStyle(p);
      const d = secs(cs.transitionDuration), dl = secs(cs.transitionDelay);
      d.forEach((x, i) => (wait = Math.max(wait, x + (dl[i] ?? dl[0] ?? 0))));
      const ad = secs(cs.animationDuration), adl = secs(cs.animationDelay);
      ad.forEach((x, i) => (wait = Math.max(wait, x + (adl[i] ?? adl[0] ?? 0))));
    } catch (_) { /* ignore */ }
  }
  const waited = Math.min(1500, Math.max(150, wait + 100));
  await new Promise((r) => setTimeout(r, waited));
  return { ok: true, waited };
}

/**
 * ISOLATED world. The page's own CSS shows this control on hover: every element up the chain that is now opacity 0 /
 * visibility hidden has a :hover / :focus-within rule that matches it and makes it visible (Tailwind's
 * `opacity-0 group-hover:opacity-100`, plain `.row:hover .actions {opacity: 1}`, nested CSS). A synthetic event can't
 * set :hover, so the rule is read instead. A decoy hidden with no such rule stays hidden. {ok: true} = revealed on hover.
 */
export function hoverRuleReveals(a: any): any {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const el = doc.querySelector(`[data-keystand-t="${String(a && a.mark).replace(/["\\]/g, "")}"]`);
  if (!el) return { ok: false, why: "not found" };
  const hidden: [any, string][] = [];
  for (let p = el; p && p !== doc.documentElement; p = p.parentElement) {
    try {
      const cs = g.getComputedStyle(p);
      if (parseFloat(cs.opacity) <= 0.05) hidden.push([p, "opacity"]);
      else if (cs.visibility === "hidden") hidden.push([p, "visibility"]);
    } catch (_) { /* ignore */ }
  }
  if (!hidden.length) return { ok: true, hidden: 0 };
  if (hidden.length > 3) return { ok: false, why: "hidden too deep" };
  const HOVER = /:(hover|focus-within|focus-visible|focus)(?![\w-])/;
  const rules: [string, any][] = [];
  const compose = (parent: string | null, sel: string) =>
    !parent
      ? sel
      : sel.split(",").map((s) => s.includes("&") ? s.split("&").join(`:is(${parent})`) : `:is(${parent}) ${s}`)
        .join(",");
  const walk = (list: any, parent: string | null, depth: number) => {
    if (!list || depth > 6) return;
    for (const r of [...list].slice(0, 20000)) {
      try {
        if (typeof r.selectorText === "string") {
          const sel = compose(parent, r.selectorText);
          if (r.style && r.style.length) rules.push([sel, r.style]);
          walk(r.cssRules, sel, depth + 1);
        } else if (r.style && parent) { // nested declarations inside @media within a style rule
          rules.push([parent, r.style]);
        } else if (r.cssRules) walk(r.cssRules, parent, depth + 1);
      } catch (_) { /* ignore */ }
    }
  };
  for (const sh of [...(doc.styleSheets || [])]) {
    let rs = null;
    try {
      rs = sh.cssRules;
    } catch (_) {
      continue; // cross-origin sheet
    }
    walk(rs, null, 0);
  }
  const shows = (st: any, kind: string) => {
    if (kind === "opacity") {
      const v = String(st.getPropertyValue ? st.getPropertyValue("opacity") : st.opacity || "").trim();
      return v !== "" && parseFloat(v) > 0.05;
    }
    const v = String(st.getPropertyValue ? st.getPropertyValue("visibility") : st.visibility || "").trim();
    return v === "visible";
  };
  const matches = (p: any, sel: string) => {
    for (const part of sel.split(/,(?![^(]*\))/)) {
      if (!HOVER.test(part)) continue;
      const plain = part.replace(/:(hover|focus-within|focus-visible|focus)(?![\w-])/g, ":is(*)");
      try {
        if (p.matches(plain)) return true;
      } catch (_) { /* not a selector we can test */ }
    }
    return false;
  };
  const revealed = (p: any, kind: string) =>
    rules.some(([sel, st]) => HOVER.test(sel) && shows(st, kind) && matches(p, sel));
  return { ok: hidden.every(([p, kind]) => revealed(p, kind)), hidden: hidden.length };
}

// ---------------------------------------------------------------- in-page: cookie / consent banners
/**
 * Any world (ISOLATED), async; run in every frame. CLAUDE.md: consent banners are declined or closed, never accepted.
 * Finds visible consent banners (known consent-manager containers, or a fixed / sticky / dialog box whose short text
 * is about cookies or consent; in a consent manager's own frame, the whole document), in the light DOM and open
 * shadow roots. Presses each decline control in turn ("Reject all", "Reject optional", "Necessary only" ...), then
 * each close control (×, Close, Dismiss), checking after each press whether the banner went away; never a control
 * that accepts, agrees, allows or saves. A banner still on screen after every control (a "Reject" that does nothing)
 * is hidden from view (a.hide), which consents to nothing. Returns {found, gone, pressed, hidden}: counts only.
 */
export async function declineConsent(a: any): Promise<any> {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const o = a || {};
  const norm = (s: any) => String(s || "").replace(/\s+/g, " ").trim();
  const CONSENT = /\b(cookies?|consent|tracking technologies|privacy (preferences|choices|settings))\b/i;
  const REJECT =
    /^(reject all( cookies)?|reject( cookies)?|reject (all )?(non-essential|optional|additional)( cookies)?|decline( all)?( optional| non-essential)?( cookies)?|deny( all)?|refuse( all)?|(use )?(only|strictly)? ?necessary( cookies)?( only)?|only (essential|necessary|required)( cookies)?|(essential|required) (cookies )?only|necessary only|continue without accepting|disagree|i (do not|don't) agree|do not (sell|share)( my (personal )?(info|information))?)$/i;
  const CLOSE = /^(close|dismiss|close (banner|cookie banner|notice|dialog|this)|×|✕|✖|x)$/i;
  const ACCEPTISH = /\b(accept|agree|allow|ok|okay|got it|consent|save|confirm|enable)\b/i;
  const KNOWN = "#onetrust-banner-sdk, #onetrust-consent-sdk, #CybotCookiebotDialog, .cky-consent-container, " +
    "#usercentrics-root, .fc-consent-root, #didomi-host, #truste-consent-track, .cc-window, #cookie-law-info-bar, " +
    "#qc-cmp2-container, [id^=sp_message_container], #cmpbox, .osano-cm-window, #iubenda-cs-banner";
  const KNOWN_REJECT = "#onetrust-reject-all-handler, #CybotCookiebotDialogBodyButtonDecline, .cky-btn-reject, " +
    "[data-cookiefirst-action=reject], .fc-cta-do-not-consent, [data-testid=uc-deny-all-button], .didomi-continue-without-agreeing";
  const shown = (el: any) => {
    if (!el || !(el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length))) return false;
    try {
      for (let n = el; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode && n.getRootNode().host)) {
        const cs = g.getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return false;
      }
    } catch (_) { /* can't tell */ }
    return true;
  };
  const roots: any[] = [doc];
  const addRoots = (r: any, depth: number) => {
    if (depth > 4) return;
    let all: any[] = [];
    try {
      all = [...r.querySelectorAll("*")];
    } catch (_) { /* ignore */ }
    for (const el of all.slice(0, 20000)) {
      if (el.shadowRoot) {
        roots.push(el.shadowRoot);
        addRoots(el.shadowRoot, depth + 1);
      }
    }
  };
  addRoots(doc, 0);
  const q = (sel: string) =>
    roots.flatMap((r) => {
      try {
        return [...r.querySelectorAll(sel)];
      } catch (_) {
        return [];
      }
    });
  const textOf = (el: any) => norm(el.innerText || (el.shadowRoot && el.shadowRoot.textContent) || el.textContent);
  const label = (b: any) =>
    norm(b.getAttribute("aria-label") || b.innerText || b.value || b.getAttribute("title") || "");
  const up = (n: any) => n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
  const within = (box: any, el: any) => { // contains, across shadow roots
    for (let n = el, i = 0; n && i < 60; n = up(n), i++) if (n === box) return true;
    return false;
  };
  const pinned = (el: any) => { // fixed or sticky itself, or inside something that is (a banner's inner box)
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 8; n = up(n), i++) {
      try {
        const pos = g.getComputedStyle(n).position;
        if (pos === "fixed" || pos === "sticky") return true;
      } catch (_) { /* ignore */ }
    }
    return false;
  };
  const boxes: any[] = [];
  const add = (b: any) => {
    if (b && shown(b) && !boxes.some((x) => within(x, b))) {
      for (let i = boxes.length - 1; i >= 0; i--) if (within(b, boxes[i])) boxes.splice(i, 1);
      boxes.push(b);
    }
  };
  for (const b of q(KNOWN)) add(b);
  const inFrame = g.top !== g;
  if (inFrame && doc.body && CONSENT.test(textOf(doc.body).slice(0, 3000)) && textOf(doc.body).length < 4000) {
    add(doc.body);
  }
  const hosts = roots.slice(1).map((r) => r.host).filter(Boolean);
  const cands = [
    ...hosts,
    ...q("div, section, aside, footer, form, dialog, [role=dialog], [role=alertdialog], [role=region]"),
  ];
  for (const el of cands.slice(0, 20000)) {
    if (boxes.length > 5) break;
    const dialogish = el.matches("dialog, [role=dialog], [role=alertdialog], [aria-modal=true]");
    if (!dialogish && !pinned(el)) continue;
    const t = textOf(el);
    if (!t || t.length > 2000 || !CONSENT.test(t)) continue;
    const inside = (sel: string) =>
      [el, ...(el.shadowRoot ? [el.shadowRoot] : [])].flatMap((r: any) => [...r.querySelectorAll(sel)]);
    if (inside("input[type=password], input[type=email]").length) continue; // a sign-in form, not a banner
    const ctls = inside("button, a, [role=button]");
    if (ctls.length > 12) continue; // a page or a panel, not a banner
    // a consent banner asks: it has an accept or a decline control (a footer's "Cookie policy" link alone doesn't)
    if (!ctls.some((b: any) => REJECT.test(label(b)) || /^(accept|allow|agree|ok|got it)\b/i.test(label(b)))) continue;
    add(el);
  }
  const controlsIn = (box: any) => {
    const out: any[] = [];
    const walk = (r: any) => {
      try {
        out.push(...r.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]"));
        for (const e of r.querySelectorAll("*")) if (e.shadowRoot) walk(e.shadowRoot);
      } catch (_) { /* ignore */ }
    };
    walk(box.shadowRoot || box);
    if (box.shadowRoot) walk(box);
    return out.filter(shown);
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let pressed = 0, gone = 0, hidden = 0;
  for (const box of boxes) {
    const ctl = controlsIn(box);
    const known = q(KNOWN_REJECT).filter((b) =>
      shown(b) && (box.contains(b) || (b.getRootNode && box.contains(b.getRootNode().host)))
    );
    const rejects = [...known, ...ctl.filter((b) => !known.includes(b) && REJECT.test(label(b)))];
    const closes = ctl.filter((b) => CLOSE.test(label(b)) && !ACCEPTISH.test(norm(b.innerText || "")));
    let away = false;
    for (const b of [...rejects, ...closes].slice(0, 6)) {
      if (b.tagName === "A" && b.hasAttribute("href") && !/^(#|javascript:)/i.test(b.getAttribute("href") || "")) {
        continue;
      }
      try {
        b.click();
        pressed++;
      } catch (_) { /* ignore */ }
      await sleep(500);
      if (!shown(box) || !box.isConnected) {
        away = true;
        break;
      }
    }
    if (away) gone++;
    else if (o.hide) {
      try {
        box.style.setProperty("display", "none", "important");
        hidden++;
      } catch (_) { /* ignore */ }
    }
  }
  // a consent manager's cross-origin frame (its own document is reached by running this in every frame): when its
  // controls did nothing, hide the frame element itself from the top document
  if (o.hide && !inFrame) {
    for (const f of q("iframe")) {
      const id = `${f.getAttribute("id") || ""} ${f.getAttribute("title") || ""} ${f.getAttribute("src") || ""}`;
      let pos = "";
      try {
        pos = g.getComputedStyle(f).position;
      } catch (_) { /* ignore */ }
      if (
        /cookie|consent|\bcmp\b|privacy-?manager|sp_message/i.test(id) && (pos === "fixed" || pos === "sticky") &&
        shown(f)
      ) {
        f.style.setProperty("display", "none", "important");
        hidden++;
      }
    }
  }
  return { found: boxes.length, gone, pressed, hidden };
}

/** Any world. Remove the target mark (best effort, after an action). */
export function clearMark(mark: any): boolean {
  const doc: any = (globalThis as any).document;
  try {
    for (const el of [...doc.querySelectorAll("[data-keystand-t]")]) {
      if (!mark || el.getAttribute("data-keystand-t") === String(mark)) el.removeAttribute("data-keystand-t");
    }
  } catch (_) { /* ignore */ }
  return true;
}

/** MAIN world. hover / key events for the few standard steps doStep doesn't cover. */
export function pageEvent(a: any): any {
  const g: any = globalThis as any;
  const doc: any = g.document;
  if (a.kind === "hover") {
    const el = doc.querySelector(`[data-keystand-t="${String(a.mark).replace(/"/g, "")}"]`);
    if (!el) return { ok: false, why: "not found" };
    for (const t of ["pointerover", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
      el.dispatchEvent(new g.MouseEvent(t, { bubbles: t !== "mouseenter" }));
    }
    return { ok: true };
  }
  if (a.kind === "key") {
    const el = doc.activeElement || doc.body;
    el.dispatchEvent(new g.KeyboardEvent(a.type === "keyUp" ? "keyup" : "keydown", { key: a.key, bubbles: true }));
    return { ok: true };
  }
  return { ok: false, why: "unknown event" };
}

/**
 * Any world. Before a human-only debug screenshot: cover every element whose own text or value looks like a
 * key (the KEY_RE of engine.js) with an opaque box. a = {remove: true} takes the boxes away again.
 */
export function keyOverlay(a: any): any {
  const g: any = globalThis as any;
  const doc: any = g.document;
  if (a && a.remove) {
    for (const el of [...doc.querySelectorAll("[data-keystand-mask]")]) el.remove();
    return { ok: true, removed: true };
  }
  const KEY_RE =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/;
  const own = (el: any) =>
    [...(el.childNodes || [])].filter((n: any) => n.nodeType === 3).map((n: any) => n.data || n.textContent || "")
      .join(" ");
  const hits: any[] = [];
  for (const el of [...doc.querySelectorAll("body *")]) {
    if (el.hasAttribute && el.hasAttribute("data-keystand-mask")) continue;
    const tag = String(el.tagName || "").toLowerCase();
    const v = tag === "input" || tag === "textarea" ? String(el.value || "") : own(el);
    if (KEY_RE.test(v)) hits.push(el);
  }
  let n = 0;
  for (const el of hits) {
    if (typeof el.getBoundingClientRect !== "function" || typeof doc.createElement !== "function") {
      el.setAttribute("data-keystand-masked", "1");
      n++;
      continue;
    }
    const r = el.getBoundingClientRect();
    const box = doc.createElement("div");
    box.setAttribute("data-keystand-mask", "1");
    box.style.cssText = `position:fixed;left:${r.left - 2}px;top:${r.top - 2}px;width:${r.width + 4}px;` +
      `height:${r.height + 4}px;background:#000;z-index:2147483647;pointer-events:none`;
    doc.documentElement.appendChild(box);
    n++;
  }
  return { ok: true, masked: n };
}
