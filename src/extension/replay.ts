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

export {
  CREATE_KEY_SOURCE,
  fillProblem,
  hostOf,
  loginOnlyHost,
  renderFill,
  sensitiveHost,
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
            type: "keystand.mint",
            label: describeSels(p.selectors),
          };
        case "keystand.fill":
          return {
            kind: "act",
            action: "fill",
            selectors: p.selectors,
            value: p.value,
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
// keystand.gmailCode recipe step and the `gmail-code` command: open Gmail in the profile's own signed-in
// session (no credentials, no OAuth, nothing Keystand stores), read the newest matching message, and return
// ONLY the extracted code. Never the body, never typed anywhere by itself; multi-account = one Chrome
// profile per Gmail, or the account index u/0..9 within a profile.

/** The Gmail search URL for recent messages (newest first). Spam too: first-time senders of verification
 *  mail often land there. `after:` takes epoch seconds — newer_than: has no minutes unit, and an invalid
 *  value matches nothing. Pure. */
export function gmailSearchUrl(o: { from?: string; sinceMinutes?: number; u?: number }): string {
  const epoch = Math.floor(Date.now() / 1000) - numInRange(o.sinceMinutes, 1, 120, 15) * 60;
  const q = ["in:anywhere", "-in:trash", `after:${epoch}`];
  const from = String(o.from ?? "").trim();
  if (from) q.push(`from:${from}`);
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

/** The search row to read: the first (newest) row from `from`, if it is within the last `sinceMinutes`
 *  (a row with no readable date passes: Gmail's after: search already bounded it). -1 when there is none:
 *  never an older message from the sender, never a message from anyone else. Pure. */
export function pickGmailRow(
  rows: { email?: string; text?: string; at?: number | null }[],
  o: { from?: string; sinceMinutes?: number; now?: number },
): number {
  const list = Array.isArray(rows) ? rows : [];
  const from = String(o.from ?? "").trim().toLowerCase();
  const i = from
    ? list.findIndex((r) =>
      String(r?.email || "").toLowerCase().includes(from) || String(r?.text || "").toLowerCase().includes(from)
    )
    : (list.length ? 0 : -1);
  if (i < 0) return -1;
  const at = list[i].at;
  const now = typeof o.now === "number" ? o.now : Date.now();
  const since = numInRange(o.sinceMinutes, 1, 120, 15);
  // the list shows minutes only: one minute of slack on the old side
  if (typeof at === "number" && Number.isFinite(at) && (at < now - (since + 1) * 60000 || at > now + 5 * 60000)) {
    return -1;
  }
  return i;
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
  rows: { email: string; text: string; at: number | null; thread: string }[];
  signedIn: boolean;
  probe?: string;
} {
  const rows: { email: string; text: string; at: number | null; thread: string }[] = [];
  for (const tr of Array.from(document.querySelectorAll("tr.zA")) as HTMLElement[]) {
    const em = tr.querySelector(".yW span[email]") || tr.querySelector("span[email]");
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
    const th = tr.querySelector("[data-legacy-thread-id]");
    const tid = th ? String(th.getAttribute("data-legacy-thread-id") || "") : "";
    if (text) {
      rows.push({
        email: em && em.getAttribute ? String(em.getAttribute("email") || "") : "",
        text,
        at,
        thread: /^[0-9a-f]{8,24}$/i.test(tid) ? tid : "",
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

/** IN-PAGE (Gmail tab): open the n-th search row (the conversation) and say so. Self-contained. */
export function gmailOpenRow(n: number | null): boolean {
  const rows = Array.from(document.querySelectorAll("tr.zA")) as HTMLElement[];
  const tr = rows[Math.max(0, Math.min(rows.length - 1, Number(n) || 0))];
  if (!tr) return false;
  const t = (tr.querySelector("div[role=link], .xS") || tr) as HTMLElement;
  t.click();
  return true;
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
  for (const a of Array.from(document.querySelectorAll("div.a3s a[href], div.ii a[href]")) as HTMLAnchorElement[]) {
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
export function onDomains(url: unknown, domains: unknown): boolean {
  try {
    const u = new URL(String(url));
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      Array.isArray(domains) && domains.some((d: any) => typeof d === "string" && (h === d || h.endsWith("." + d)));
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
  let n = el;
  while (n && n !== doc.documentElement) n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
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
  for (let p = el, i = 0; p && p !== doc.documentElement && i < 40 && !hiddenReason; p = p.parentElement, i++) {
    const st: Record<string, string> = {};
    for (const part of String((p.getAttribute && p.getAttribute("style")) || "").split(";")) {
      const k = part.indexOf(":");
      if (k > 0) st[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim().toLowerCase();
    }
    if (typeof g.getComputedStyle === "function" && p.ownerDocument === doc) {
      try {
        const cs = g.getComputedStyle(p);
        for (const k of ["visibility", "opacity", "clip", "clip-path", "position", "left", "top", "transform"]) {
          const v = cs.getPropertyValue ? cs.getPropertyValue(k) : cs[k];
          if (v) st[k] = String(v).toLowerCase();
        }
      } catch (_) { /* not rendered */ }
    }
    if (p.hasAttribute && (p.hasAttribute("hidden") || p.hasAttribute("inert"))) {
      hiddenReason = p.hasAttribute("inert") ? "inert" : "hidden attribute";
    } else if (p.getAttribute && p.getAttribute("aria-hidden") === "true") hiddenReason = "aria-hidden";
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
  return {
    ok: true,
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
    /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/;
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
