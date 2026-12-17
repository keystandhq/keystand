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
  return async (q: { from?: string; since?: number }): Promise<string | null> => {
    const sender = (q.from ?? "").replace(/[^A-Za-z0-9.@_-]/g, "");
    if (!sender) return null; // never search the whole inbox: with no sender named, the person enters the code
    const page = await openPage();
    try {
      // inbox only, never Spam or Trash; after: takes epoch seconds (newer_than:10m would mean ten months)
      const after = Math.floor(Date.now() / 1000) - Math.max(1, Math.ceil(q.since ?? 10)) * 60;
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
