// Hosts an agent-driven tab must never be sent to (docs/keystand-v2-plan.md Phase 2, drive-surface hardening 1):
// mail, calendars, banking/brokerage/payments, password managers, and Google's account pages (those only as a
// login page the human handles, never as a target). One list for the helper and the extension (bundled into
// extension/replay.js). extension/probe.js keeps its older, smaller list for the profile scan; a test checks
// that everything it refuses is refused here too. Pure.

/** Exact hosts or parent domains (a subdomain of a listed name is refused too). */
export const SENSITIVE_DOMAINS: readonly string[] = [
  // mail and calendars
  "gmail.com",
  "mail.google.com",
  "calendar.google.com",
  "outlook.com",
  "outlook.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "live.com",
  "hotmail.com",
  "mail.yahoo.com",
  "proton.me",
  "protonmail.com",
  "fastmail.com",
  "icloud.com",
  "zoho.com",
  "hey.com",
  "superhuman.com",
  // password managers
  "1password.com",
  "1password.eu",
  "1password.ca",
  "bitwarden.com",
  "bitwarden.eu",
  "lastpass.com",
  "dashlane.com",
  "keepersecurity.com",
  "nordpass.com",
  // payments, banks, brokerages
  "paypal.com",
  "stripe.com",
  "wise.com",
  "revolut.com",
  "chase.com",
  "wellsfargo.com",
  "bankofamerica.com",
  "citi.com",
  "capitalone.com",
  "americanexpress.com",
  "hsbc.com",
  "barclays.co.uk",
  "schwab.com",
  "fidelity.com",
  "vanguard.com",
  "robinhood.com",
  "etrade.com",
  "interactivebrokers.com",
  "coinbase.com",
  "binance.com",
  "kraken.com",
  "groww.in",
  "zerodha.com",
  "kite.zerodha.com",
  "icicibank.com",
  "hdfcbank.com",
  "sbi.co.in",
  "dbs.com.sg",
  "ocbc.com",
  "uob.com.sg",
  // identity: only ever a login redirect the human handles, never a place the agent opens
  "accounts.google.com",
  "myaccount.google.com",
  "login.microsoftonline.com",
  "account.live.com",
  "appleid.apple.com",
  "id.apple.com",
];

/** Any host whose first label says what it is (mail.example.com, banking.example.com, ...). */
const SENSITIVE_LABEL = /(^|\.)(mail|webmail|calendar|bank|banking|ebanking|netbanking|outlook|vault|passwords?)\./i;

/** Hosts that may appear only while the human signs in (a login redirect), never as an `open` target. */
export const LOGIN_ONLY_HOSTS: readonly string[] = [
  "accounts.google.com",
  "login.microsoftonline.com",
  "account.live.com",
  "appleid.apple.com",
  "id.apple.com",
  "github.com",
];

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const under = (h: string, d: string) => h === d || h.endsWith("." + d);

/** True when the URL's host is one an agent may never drive (unparseable URLs count as sensitive). */
export function sensitiveHost(url: string): boolean {
  const h = hostOf(url);
  if (!h) return true;
  if (SENSITIVE_LABEL.test(h)) return true;
  return SENSITIVE_DOMAINS.some((d) => under(h, d));
}

/** True when the host is an identity provider page: fine to pass through while the human logs in. */
export function loginOnlyHost(url: string): boolean {
  const h = hostOf(url);
  return !!h && LOGIN_ONLY_HOSTS.some((d) => under(h, d));
}
