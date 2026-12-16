// An emailed code through Playwright: open the profile's own Gmail search for the sender, read the newest message's subject and
// snippet, return a 4-8 digit code. Read-only: nothing is typed or clicked in Gmail, nothing but the code leaves this function.
// `rows` is the extension's own Gmail list reader (extension/signin.js signInGmailRows), run in the Gmail page.
import type { PwPage } from "../src/playwright/run.ts";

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

/** The newest row from `from` (address, domain or name part) within `sinceMin` minutes that carries a code. Pure. */
export function codeFromRows(rows: MailRow[], q: { from?: string; since?: number }, now = Date.now()): string | null {
  const from = (q.from ?? "").toLowerCase();
  const newest = [...rows]
    .filter((r) => !from || r.name.toLowerCase().includes(from) || r.emails.some((e) => e.toLowerCase().includes(from)))
    .filter((r) => r.at === null || now - r.at <= (q.since ?? 10) * 60_000)
    .sort((a, b) => (b.at ?? now) - (a.at ?? now));
  for (const r of newest) {
    const m = `${r.subject} ${r.snippet}`.match(/\b(\d{6,8}|\d{4})\b/);
    if (m) return m[1];
  }
  return null;
}

export function emailCodeReader(
  openPage: () => Promise<GmailPage>,
  readRows: string, // the source of signInGmailRows
  u = 0,
) {
  return async (q: { from?: string; since?: number }): Promise<string | null> => {
    const sender = (q.from ?? "").replace(/[^A-Za-z0-9.@_-]/g, "");
    if (!sender) return null; // never search the whole inbox: with no sender named, the person enters the code
    const page = await openPage();
    try {
      const search = `from:${sender} newer_than:${Math.max(1, Math.ceil((q.since ?? 10) / 1))}m in:anywhere`;
      await page.goto(`https://mail.google.com/mail/u/${u}/#search/${encodeURIComponent(search)}`, {
        waitUntil: "domcontentloaded",
      });
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(1500);
        // deno-lint-ignore no-explicit-any
        const r: any = await (page as any).evaluate(`(${readRows})()`).catch(() => null);
        if (r && !r.signedIn) return null;
        const code = r ? codeFromRows(r.rows, q) : null;
        if (code) return code;
      }
      return null;
    } finally {
      await page.close().catch(() => {});
    }
  };
}
