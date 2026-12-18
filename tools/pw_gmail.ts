// An emailed code through Playwright: open the profile's own Gmail search for the sender, read the newest message's subject and
// snippet, return a 4-8 digit code. Read-only: nothing is typed or clicked in Gmail, nothing but the code leaves this function.
// `rows` is the extension's own Gmail list reader (extension/signin.js signInGmailRows), run in the Gmail page.
import type { PwPage } from "../src/playwright/run.ts";
import { senderMatches } from "../src/extension/replay.ts";

interface GmailPage extends PwPage {
  close(): Promise<void>;
}
export interface MailRow {
  emails: string[];
  name: string;
  subject: string;
  snippet: string;
  at: number | null;
}

/** The code in the newest row from `from` within `sinceMin` minutes. `from` is matched against the sender's address
 *  (exact, or its domain or a subdomain), never the display name: anyone can call themselves anything. Mail from two
 *  different addresses that both match is ambiguous: no code, the person enters it. Pure. */
export function codeFromRows(
  rows: MailRow[],
  q: { from?: string; since?: number; domains?: string[] },
  now = Date.now(),
): string | null {
  // a recipe names its sender, but it may only take a code from one of its own domains
  const own = (e: string) => {
    const d = e.toLowerCase().split("@").pop() ?? "";
    return !q.domains || q.domains.some((x) => base(x) === base(d));
  };
  const from = (q.from ?? "").toLowerCase();
  if (!from) return null;
  const senders = new Set<string>();
  const newest = [...rows]
    .filter((r) => r.at === null || now - r.at <= (q.since ?? 10) * 60_000)
    .filter((r) => {
      const e = r.emails.find((x) => senderMatches(x, from) && own(x));
      if (e) senders.add(e.toLowerCase());
      return !!e;
    })
    .sort((a, b) => (b.at ?? now) - (a.at ?? now));
  if (senders.size > 1) return null;
  for (const r of newest) {
    const m = `${r.subject} ${r.snippet}`.match(/\b(\d{6,8}|\d{4})\b/);
    if (m) return m[1];
  }
  return null;
}

function base(host: string): string {
  const p = host.toLowerCase().split(".");
  const n = p.length >= 3 && p[p.length - 1].length === 2 &&
      ["co", "com", "net", "org", "ac", "gov", "edu"].includes(p[p.length - 2])
    ? 3
    : 2;
  return p.slice(-n).join(".");
}

export function emailCodeReader(
  openPage: () => Promise<GmailPage>,
  readRows: string, // the source of signInGmailRows
  u = 0,
  domains?: string[],
) {
  return async (q: { from?: string; since?: number; after?: number }): Promise<string | null> => {
    const sender = (q.from ?? "").replace(/[^A-Za-z0-9.@_-]/g, "");
    if (!sender) return null; // never search the whole inbox: with no sender named, the person enters the code
    const page = await openPage();
    try {
      // inbox only, never Spam or Trash; after: takes epoch seconds (newer_than:10m would mean ten months)
      const after = Math.max(
        Math.floor(Date.now() / 1000) - Math.max(1, Math.ceil(q.since ?? 10)) * 60,
        q.after ? Math.floor(q.after / 1000) - 5 : 0, // never a message from before this run asked for it
      );
      const search = `from:${sender} in:inbox -in:spam -in:trash after:${after}`;
      await page.goto(`https://mail.google.com/mail/u/${u}/#search/${encodeURIComponent(search)}`, {
        waitUntil: "domcontentloaded",
      });
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(1500);
        // deno-lint-ignore no-explicit-any
        const r: any = await (page as any).evaluate(`(${readRows})()`).catch(() => null);
        if (r && !r.signedIn) return null;
        const code = r ? codeFromRows(r.rows, { ...q, domains }) : null;
        if (code) return code;
      }
      return null;
    } finally {
      await page.close().catch(() => {});
    }
  };
}

/** The extension's in-page and pure functions a sign-in link needs (extension/signin.js). */
export interface MagicFns {
  signInGmailNewest: () => unknown;
  signInGmailLinks: () => unknown;
  signInMagicMessage: (top: unknown, cfg: { from?: string; since?: number; now?: number }) => string | null;
  signInMagicPick: (links: unknown, domains: string[]) => { url?: string; reason?: string };
  signInSenderMatches: (email: string, from: string) => boolean;
}

/** The one sign-in link of the newest message from the recipe's sender, read the way the extension reads it
 *  (extension/background.js signInMagicLinkFetch): a Gmail search tab (inbox only, never Spam or Trash, after this
 *  run's own send press), the newest row's sender and date checked, that one row opened, its links picked by the
 *  extension's own rules (https, the recipe's domains, exactly one). Nothing else in Gmail is clicked or marked. The link is
 *  returned to the caller to open in the run's tab and is never logged. {reason} (fixed words) when there is none. */
export function magicLinkReader(
  openPage: () => Promise<GmailPage>,
  fns: MagicFns,
  u = 0,
  domains: string[] = [],
) {
  return async (q: { from?: string; since?: number; after?: number }): Promise<{ url?: string; reason?: string }> => {
    const sender = (q.from ?? "").replace(/[^A-Za-z0-9.@_-]/g, "");
    if (!sender) return { reason: "no-sender" }; // never search the whole inbox
    const since = Math.min(60, Math.max(1, Math.round(q.since ?? 10)));
    const page = await openPage();
    // deno-lint-ignore no-explicit-any
    const ev = (f: unknown, a?: unknown): Promise<any> =>
      (page as any).evaluate(`(${f})(${JSON.stringify(a ?? null)})`).catch(() => null);
    try {
      const after = Math.max(
        Math.floor(Date.now() / 1000) - since * 60,
        q.after ? Math.floor(q.after / 1000) - 5 : 0,
      );
      const search = `from:${sender} in:inbox -in:spam -in:trash after:${after}`;
      await page.goto(`https://mail.google.com/mail/u/${u}/#search/${encodeURIComponent(search)}`, {
        waitUntil: "domcontentloaded",
      });
      // deno-lint-ignore no-explicit-any
      let top: any = null;
      for (let i = 0; i < 16; i++) {
        await page.waitForTimeout(1500);
        top = await ev(fns.signInGmailNewest);
        if (top?.rows) break;
        if (top && top.signedIn === false) return { reason: "gmail-signed-out" };
      }
      if (!top?.rows) return { reason: "no-email" };
      const why = fns.signInMagicMessage(top, { from: sender, since });
      if (why) return { reason: why };
      // a sign-in link only from the site itself (the recipe's sender must be on its own domains)
      const own = (e: string) => {
        const d = e.toLowerCase().split("@").pop() ?? "";
        return !!d && domains.some((x) => base(x) === base(d));
      };
      if (!own(String(top.email ?? ""))) return { reason: "wrong-sender" };
      await ev(gmailOpenRowSrc, { thread: top.thread || "", email: top.email });
      // deno-lint-ignore no-explicit-any
      let links: any = null;
      for (let i = 0; i < 6 && !(Array.isArray(links) && links.length); i++) {
        await page.waitForTimeout(900);
        const who = await ev(gmailOpenedSenderSrc);
        if (typeof who === "string" && who && !fns.signInSenderMatches(who, sender)) return { reason: "wrong-sender" };
        links = await ev(fns.signInGmailLinks);
      }
      if (!Array.isArray(links) || !links.length) return { reason: "no-link" };
      const pick = fns.signInMagicPick(links, domains) as { url?: string; reason?: string; tracked?: boolean };
      // the extension also follows one opaque click-tracker and judges where it lands; here a link is opened only when its
      // own address is on the recipe's domains (a tracker's wrapped destination is unwrapped by the pick and counts)
      if (pick.url && pick.tracked) return { reason: "link-off-domain" };
      return pick;
    } finally {
      await page.close().catch(() => {});
    }
  };
}

// In-page, self-contained: open the one row (by thread id, else that sender's row); the sender of the open message.
const gmailOpenRowSrc = `function(q){
  const all = Array.from(document.querySelectorAll("tr.zA, div[role=link]")).filter((r) => r.querySelector("span[email]"));
  const id = String(q && q.thread || ""), email = String(q && q.email || "").toLowerCase();
  const tr = id ? all.find((r) => { const t2 = r.querySelector("[data-legacy-thread-id]"); return !!t2 && t2.getAttribute("data-legacy-thread-id") === id; })
    : all.find((r) => !!email && String(r.querySelector("span[email]").getAttribute("email")).toLowerCase() === email);
  if (!tr) return false;
  (tr.querySelector("div[role=link], .xS") || tr).click();
  return true;
}`;
const gmailOpenedSenderSrc = `function(){
  const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) => !!e.querySelector(".a3s, .kv, .kQ, .adn"));
  const last = items.length ? items[items.length - 1] : null;
  const who = last ? last.querySelector("span.gD[email]") : null;
  return who ? String(who.getAttribute("email") || "") || null : null;
}`;
