// An emailed code through Playwright: open the profile's own Gmail search for the sender, read the newest message's subject and
// snippet, return a 4-8 digit code. Read-only: nothing is typed or clicked in Gmail, nothing but the code leaves this function.
// `rows` is the extension's own Gmail list reader (extension/signin.js signInGmailRows), run in the Gmail page.
import type { PwPage } from "../src/playwright/run.ts";
import { senderMatches } from "../src/extension/replay.ts";
import { urlOn } from "../src/core/pyurl.ts";
import { safeReason } from "./pw_signin.ts";
import { SENDER_OK } from "../src/playwright/run.ts";
import { subjectOk } from "../src/core/recipe/email_confirm.ts";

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

/** The code in the single newest row from `from`, sent no earlier than `after` (the run's start, epoch ms; Gmail's list dates
 *  are whole minutes, so the minute counts). `from` is matched against the sender's address (exact, or its domain or a
 *  subdomain), never the display name: anyone can call themselves anything. Mail from two different addresses that both
 *  match is ambiguous: no code, the person enters it. An older message's code is never taken when the newest has none:
 *  the caller looks again. A row with no date is not trusted. Pure. */
export function codeFromRows(
  rows: MailRow[],
  // subjectRe (a delete's emailed confirmation, revoke.emailConfirm): only rows whose subject matches it count
  q: { from?: string; since?: number; after?: number; domains?: string[]; subjectRe?: string },
  now = Date.now(),
): string | null {
  const own = (e: string) => {
    const d = e.toLowerCase().split("@").pop() ?? "";
    return !!d && !!q.domains?.length && q.domains.some((x) => base(x) === base(d));
  };
  const from = (q.from ?? "").toLowerCase();
  if (!from || !q.after || q.after <= 0) return null;
  const floor = Math.floor(q.after / 60_000) * 60_000;
  const since = Math.min(60, Math.max(1, q.since ?? 10));
  const senders = new Set<string>();
  const newest = [...rows]
    .filter((r) => r.at !== null && r.at >= floor && now - r.at <= since * 60_000)
    .filter((r) => subjectOk(q.subjectRe, r.subject))
    .filter((r) => {
      // every participant of the row (a thread) must be the recipe's sender: a reply from anyone else spoils it
      const ok = r.emails.length > 0 && r.emails.every((x) => senderMatches(x, from) && own(x));
      if (ok) { for (const e of r.emails) senders.add(e.toLowerCase()); }
      return ok;
    })
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  if (senders.size > 1 || !newest.length) return null;
  const r = newest[0];
  const m = `${r.subject} ${r.snippet}`.match(/\b(\d{6,8}|\d{4})\b/);
  return m ? m[1] : null;
}

function base(host: string): string {
  const p = host.toLowerCase().split(".");
  const n = p.length >= 3 && p[p.length - 1].length === 2 &&
      ["co", "com", "net", "org", "ac", "gov", "edu"].includes(p[p.length - 2])
    ? 3
    : 2;
  return p.slice(-n).join(".");
}

// In-page, self-contained. Only rows that are visible inside the visible main pane (Gmail keeps the inbox's rows in hidden
// containers while a search is shown): never a hidden row, never another view's.
const PANE = `
  const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const mains = Array.from(document.querySelectorAll("[role=main]")).filter(vis);
  const rowsOf = () => mains.flatMap((m) => Array.from(m.querySelectorAll("tr.zA"))).filter((r) => vis(r) && !!r.querySelector("span[email]"));
  const when = (el) => { const n = el ? Date.parse(String(el.getAttribute("title") || "").replace(/[\u202f\u00a0]/g, " ").replace(/ at /, " ")) : NaN; return Number.isFinite(n) ? n : null; };
  const body = String((document.body && document.body.textContent) || "");
  const signedIn = body.length > 0 && !/to continue to Gmail|sign in to continue/i.test(body.slice(0, 2000));`;
const gmailRowsSrc = `function(){${PANE}
  const txt = (el) => (el ? String(el.textContent || "").replace(/\\s+/g, " ").trim() : "");
  const rows = rowsOf().slice(0, 50).map((tr) => {
    const ems = Array.from(tr.querySelectorAll("span[email]"));
    return {
      emails: ems.map((e) => String(e.getAttribute("email") || "")).filter(Boolean),
      name: "",
      subject: txt(tr.querySelector(".bog")).slice(0, 300),
      snippet: txt(tr.querySelector(".y2")).replace(/^[-\u2013\u2014\\s]+/, "").slice(0, 300),
      at: when(tr.querySelector("td.xW span[title]") || tr.querySelector(".xW span[title]")),
    };
  });
  return { signedIn, rows };
}`;
const gmailNewestSrc = `function(){${PANE}
  const rows = rowsOf();
  if (!rows.length) return { signedIn, rows: 0 };
  const tr = rows[0];
  const em = tr.querySelector(".yW span[email]") || tr.querySelector("span[email]");
  const th = tr.querySelector("[data-legacy-thread-id]");
  const sj = tr.querySelector(".bog");
  return { signedIn, rows: rows.length, email: em ? String(em.getAttribute("email") || "") : "",
    subject: sj ? String(sj.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 300) : "",
    emails: Array.from(tr.querySelectorAll("span[email]")).map((e) => String(e.getAttribute("email") || "")),
    thread: th ? String(th.getAttribute("data-legacy-thread-id") || "") : "",
    at: when(tr.querySelector("td.xW span[title]") || tr.querySelector(".xW span[title]")) };
}`;
// the signed-in Gmail account this slot shows: the address in the account button's label, "Google Account: Name (address)".
// Never the page title (it can carry a search term, such as the sender's address).
const gmailAccountSrc = `function(){
  for (const a of Array.from(document.querySelectorAll("a[aria-label*='Google Account']")).slice(0, 5)) {
    const m = String(a.getAttribute("aria-label") || "").match(/\\(([^()\\s]+@[^()\\s]+)\\)\\s*$/);
    if (m) return m[1].toLowerCase();
  }
  return null;
}`;
// open the one row: by thread id, else that sender's first visible row; the title cell (.xS) is clicked, never a chip
const gmailOpenRowSrc = `function(q){${PANE}
  const all = rowsOf();
  const id = String(q && q.thread || ""), email = String(q && q.email || "").toLowerCase();
  const tr = id ? all.find((r) => { const t2 = r.querySelector("[data-legacy-thread-id]"); return !!t2 && t2.getAttribute("data-legacy-thread-id") === id; })
    : all.find((r) => !!email && String(r.querySelector("span[email]").getAttribute("email")).toLowerCase() === email);
  if (!tr) return false;
  const cell = tr.querySelector(".xS");
  if (!cell) return false;
  cell.click();
  return true;
}`;
// the newest open message only (the last expanded [role=listitem]): its sender, its own date and its links
const gmailOpenedSrc = `function(){${PANE}
  const items = mains.flatMap((m) => Array.from(m.querySelectorAll("[role=listitem]"))).filter(vis);
  const last = items.length ? items[items.length - 1] : null;
  if (!last) return null;
  const bodies = Array.from(last.querySelectorAll("div.a3s")).filter(vis);
  if (!bodies.length) return null; // the newest is not open yet: never the one before it
  const who = last.querySelector("span.gD[email]");
  const dt = last.querySelector("span.g3[title], .g3[title]");
  const n = dt ? Date.parse(String(dt.getAttribute("title") || "").replace(/[\\u202f\\u00a0]/g, " ").replace(/ at /, " ")) : NaN;
  const links = [];
  for (const a of Array.from(bodies[bodies.length - 1].querySelectorAll("a[href]")).slice(0, 200)) {
    if (a.closest(".gmail_quote, .im")) continue; // quoted text is an older message's
    links.push({ href: String(a.href || a.getAttribute("href") || ""), text: String(a.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200) });
  }
  return { who: who ? String(who.getAttribute("email") || "") : "", at: Number.isFinite(n) ? n : null, links };
}`;

/** Find the Gmail account slot the profile is signed in with (never blindly /u/0): each slot's inbox is opened (no search, no
 *  message) and its account button read; only then is anything searched. The slot number, or null (nothing is searched). */
async function findAccount(
  page: GmailPage,
  ev: (f: unknown, a?: unknown) => Promise<any>, // deno-lint-ignore no-explicit-any
  profileEmail: string | undefined,
): Promise<number | null> {
  const want = (profileEmail ?? "").trim().toLowerCase();
  if (!want) return null;
  for (let u = 0; u < 4; u++) {
    await page.goto(`https://mail.google.com/mail/u/${u}/#inbox`, { waitUntil: "domcontentloaded" });
    let seen: string | null = null;
    for (let i = 0; i < 10 && !seen; i++) {
      await page.waitForTimeout(700);
      seen = await ev(gmailAccountSrc);
    }
    if (seen === want) return u;
    if (!seen) return null; // no account named on the page (signed out, or not Gmail's own page)
  }
  return null;
}

/** Show the search again (it is run afresh): the slot's search address; a reload when the tab is already there. */
async function showSearch(page: GmailPage, u: number, search: string): Promise<void> {
  const url = `https://mail.google.com/mail/u/${u}/#search/${encodeURIComponent(search)}`;
  if (page.url() === url) await (page as any).reload({ waitUntil: "domcontentloaded" }).catch(() => {}); // deno-lint-ignore no-explicit-any
  else await page.goto(url, { waitUntil: "domcontentloaded" });
}

const searchFor = (sender: string, since: number, afterMs: number) => {
  const after = Math.max(Math.floor(Date.now() / 1000) - since * 60, Math.floor(afterMs / 1000));
  // inbox only, never Spam or Trash; after: takes epoch seconds (newer_than:10m would mean ten months)
  return `from:${sender} in:inbox -in:spam -in:trash after:${after}`;
};

export function emailCodeReader(
  openPage: () => Promise<GmailPage>,
  domains?: string[],
  profileEmail?: string,
) {
  return async (q: { from?: string; since?: number; after?: number; subjectRe?: string }): Promise<string | null> => {
    const sender = (q.from ?? "").trim();
    if (!SENDER_OK.test(sender)) return null; // never search the whole inbox: with no sender named, the person enters the code
    if (!q.after || q.after <= 0) return null; // no run start: nothing from before it may be read
    const since = Math.min(60, Math.max(1, Math.ceil(q.since ?? 10)));
    const page = await openPage();
    // deno-lint-ignore no-explicit-any
    const ev = (f: unknown, a?: unknown): Promise<any> =>
      (page as any).evaluate(`(${f})(${JSON.stringify(a ?? null)})`).catch(() => null);
    try {
      const search = searchFor(sender, since, q.after);
      const slot = await findAccount(page, ev, profileEmail);
      if (slot === null) return null;
      for (let i = 0; i < 12; i++) {
        await showSearch(page, slot, search);
        await page.waitForTimeout(1500);
        // deno-lint-ignore no-explicit-any
        const r: any = await ev(gmailRowsSrc);
        if (r && !r.signedIn) return null;
        const code = r
          ? codeFromRows(r.rows, { from: sender, since, after: q.after, domains, subjectRe: q.subjectRe })
          : null;
        if (code) return code;
      }
      return null;
    } finally {
      await page.close().catch(() => {});
    }
  };
}

/** The extension's pure functions a sign-in link needs (extension/signin.js). */
export interface MagicFns {
  signInMagicMessage: (top: unknown, cfg: { from?: string; since?: number; now?: number }) => string | null;
  signInMagicPick: (links: unknown, domains: string[], opts?: { selfFirst?: boolean }) => { url?: string; reason?: string };
  signInSenderMatches: (email: string, from: string) => boolean;
}

/** The one sign-in link of the single newest message from the recipe's sender, read the way the extension reads it
 *  (extension/background.js signInMagicLinkFetch): the profile's own Gmail account, a search tab (inbox only, never Spam or
 *  Trash, after this run's start), the newest visible row's sender and date checked, that one row opened by its title cell,
 *  the newest message's sender (fail closed when it can't be read), its own time (not before the run) and its links
 *  picked by the extension's rules (https, the recipe's domains, exactly one). The search is run again while waiting.
 *  The link is returned to the caller to open in the run's tab and is never logged. {reason} (fixed words) when none. */
export function magicLinkReader(
  openPage: () => Promise<GmailPage>,
  fns: MagicFns,
  domains: string[] = [],
  profileEmail?: string,
) {
  return async (
    q: { from?: string; since?: number; after?: number; subjectRe?: string },
  ): Promise<{ url?: string; reason?: string }> => {
    const sender = (q.from ?? "").trim();
    if (!SENDER_OK.test(sender)) return { reason: "no-sender" }; // never search the whole inbox
    if (!q.after || q.after <= 0) return { reason: "no-start" };
    const since = Math.min(60, Math.max(1, Math.round(q.since ?? 10)));
    const floor = Math.floor(q.after / 60_000) * 60_000; // Gmail dates are whole minutes
    const page = await openPage();
    // deno-lint-ignore no-explicit-any
    const ev = (f: unknown, a?: unknown): Promise<any> =>
      (page as any).evaluate(`(${f})(${JSON.stringify(a ?? null)})`).catch(() => null);
    // a site's own domain for the sender (the recipe's sender must be on its own domains)
    const own = (e: string) => {
      const d = e.toLowerCase().split("@").pop() ?? "";
      return !!d && domains.some((x) => base(x) === base(d));
    };
    try {
      const search = searchFor(sender, since, q.after);
      const slot = await findAccount(page, ev, profileEmail);
      if (slot === null) return { reason: "wrong-account" };
      let last = "no-email";
      const looked = new Set<string>();
      for (let i = 0; i < 16; i++) {
        await showSearch(page, slot, search); // the search itself, not the thread a click left open
        await page.waitForTimeout(1500);
        // deno-lint-ignore no-explicit-any
        const top: any = await ev(gmailNewestSrc);
        if (top && top.signedIn === false) return { reason: "gmail-signed-out" };
        if (top?.rows) {
          const why = typeof top.at === "number" && top.at < floor
            ? "message-stale"
            : typeof top.at !== "number"
            ? "message-stale" // a row with no date can't be shown to be this run's
            : fns.signInMagicMessage(top, { from: sender, since });
          if (why) last = safeReason(why);
          // a named subject (revoke.emailConfirm.subjectRe): the newest message must carry it, or it is not opened
          else if (!subjectOk(q.subjectRe, top.subject)) last = "no-email";
          else if (
            !Array.isArray(top.emails) || !top.emails.length ||
            !top.emails.every((x: unknown) => own(String(x)) && fns.signInSenderMatches(String(x), sender))
          ) last = "wrong-sender"; // every participant of the thread, before it is opened
          else {
            const key = `${top.thread}|${top.at}`;
            if (!looked.has(key)) {
              const opened = await ev(gmailOpenRowSrc, { thread: top.thread || "", email: top.email });
              if (opened !== true) {
                last = "no-email";
              } else {
                // deno-lint-ignore no-explicit-any
                let msg: any = null;
                for (let k = 0; k < 6 && !(msg && Array.isArray(msg.links) && msg.links.length); k++) {
                  await page.waitForTimeout(900);
                  msg = await ev(gmailOpenedSrc);
                }
                const res = judge(msg);
                if (res.url) return res;
                last = res.reason ?? "no-link";
                if (last === "no-link") looked.add(key); // this message has no link: wait for a newer one
              }
            }
          }
        }
      }
      return { reason: safeReason(last) };
    } finally {
      await page.close().catch(() => {});
    }

    // the opened newest message: its sender (fail closed), its own time, then its one link
    function judge(
      // deno-lint-ignore no-explicit-any
      msg: any,
    ): { url?: string; reason?: string } {
      if (!msg) return { reason: "no-link" };
      const who = typeof msg.who === "string" ? msg.who : "";
      if (!who || !own(who) || !fns.signInSenderMatches(who, sender)) return { reason: "wrong-sender" };
      if (typeof msg.at !== "number" || msg.at < floor) return { reason: "message-stale" };
      if (!Array.isArray(msg.links) || !msg.links.length) return { reason: "no-link" };
      const pick = fns.signInMagicPick(msg.links, domains, { selfFirst: Deno.env.get("KEYSTAND_NAV_MAGIC_SELF") === "1" }) as { url?: string; reason?: string; tracked?: boolean };
      // the extension also follows one opaque click-tracker and judges where it lands; here a link is opened only when its
      // own address is on the recipe's domains (a tracker's wrapped destination is unwrapped by the pick and counts)
      if (pick.url && pick.tracked) return { reason: "link-off-domain" };
      if (!pick.url) return { reason: safeReason(pick.reason) };
      try {
        const u = new URL(pick.url);
        if (u.protocol !== "https:" || u.username || u.password || !urlOn(u.href, domains)) {
          return { reason: "link-off-domain" };
        }
      } catch {
        return { reason: "link-off-domain" };
      }
      return { url: pick.url };
    }
  };
}
