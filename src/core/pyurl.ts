// urllib.parse.urlsplit as the Python build uses it for recipe URL checks (url_on). WHATWG `new URL()`
// normalises differently (backslashes, punycode, percent-decoding), so lint verdicts would drift.
// Mirrors CPython 3.11: tabs/newlines removed, leading C0/space stripped, lowercase scheme and host,
// port parsed (ValueError when not an integer in 0..65535).

const SCHEME_CHARS = /^[A-Za-z][A-Za-z0-9+\-.]*$/;

export interface Split {
  scheme: string;
  netloc: string;
  path: string;
  query: string;
  fragment: string;
  username: string | null;
  password: string | null;
  hostname: string | null;
  port: number | null; // throws via portError instead when invalid
  portError: boolean;
}

export function urlsplit(url: string): Split {
  // deno-lint-ignore no-control-regex
  url = url.replace(/^[\x00-\x20]+/, "").replace(/[\t\r\n]/g, "");
  let scheme = "", rest = url;
  const i = url.indexOf(":");
  if (i > 0 && SCHEME_CHARS.test(url.slice(0, i))) {
    scheme = url.slice(0, i).toLowerCase();
    rest = url.slice(i + 1);
  }
  let netloc = "";
  if (rest.startsWith("//")) {
    const r = rest.slice(2);
    const m = r.search(/[/?#]/);
    netloc = m < 0 ? r : r.slice(0, m);
    rest = m < 0 ? "" : r.slice(m);
  }
  const hashAt = rest.indexOf("#");
  const fragment = hashAt >= 0 ? rest.slice(hashAt + 1) : "";
  const beforeHash = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
  const qAt = beforeHash.indexOf("?");
  const query = qAt >= 0 ? beforeHash.slice(qAt + 1) : "";
  const path = qAt >= 0 ? beforeHash.slice(0, qAt) : beforeHash;
  let username: string | null = null, password: string | null = null;
  const at = netloc.lastIndexOf("@");
  const hostinfo = at >= 0 ? netloc.slice(at + 1) : netloc;
  if (at >= 0) {
    const userinfo = netloc.slice(0, at);
    const c = userinfo.indexOf(":");
    username = c >= 0 ? userinfo.slice(0, c) : userinfo;
    password = c >= 0 ? userinfo.slice(c + 1) : null;
  }
  let host: string, portStr: string | null = null;
  if (hostinfo.startsWith("[")) {
    const close = hostinfo.indexOf("]");
    host = close >= 0 ? hostinfo.slice(1, close) : hostinfo.slice(1);
    const after = close >= 0 ? hostinfo.slice(close + 1) : "";
    if (after.startsWith(":")) portStr = after.slice(1);
  } else {
    const c = hostinfo.indexOf(":");
    host = c >= 0 ? hostinfo.slice(0, c) : hostinfo;
    if (c >= 0) portStr = hostinfo.slice(c + 1);
  }
  let port: number | null = null, portError = false;
  if (portStr) {
    if (/^[0-9]+$/.test(portStr) && Number(portStr) <= 65535) port = Number(portStr);
    else portError = true;
  }
  return {
    scheme,
    netloc,
    path,
    query,
    fragment,
    username,
    password,
    hostname: host ? host.toLowerCase() : null,
    port,
    portError,
  };
}

/** https, no userinfo/port, host equal to or under one of the recipe's domains (keystand-py url_on). */
export function urlOn(url: unknown, domains: unknown): boolean {
  if (typeof url !== "string") return false;
  const u = urlsplit(url);
  if (u.portError) return false;
  if (u.scheme !== "https" || u.username || u.password || u.port) return false;
  const h = (u.hostname || "").toLowerCase();
  // the network calls and Chrome parse with WHATWG URL, which splits the host differently from urlsplit (a backslash ends it:
  // "https://evil.example\.groq.com/" is evil.example to fetch, but a host under groq.com to urlsplit). The URL is on
  // the domains only when both parsers see the same https host, with no user info or port.
  let w: URL;
  try {
    w = new URL(url);
  } catch {
    return false;
  }
  if (w.protocol !== "https:" || w.username || w.password || w.port || w.hostname.toLowerCase() !== h) return false;
  const ds = Array.isArray(domains) ? domains : [];
  return ds.some((d) => typeof d === "string" && hostUnder(h, d));
}

/** Roots where anyone can get a subdomain (customer sites, user-deployed apps, hosted clusters): a domain entry that
 * is one of these (or under one) matches only that exact host, never its subdomains. Kept in step with MULTI_TENANT
 * in extension/background.js (tests/deno/ceiling_test.ts compares them). */
export const MULTI_TENANT: readonly string[] = [
  "atlassian.net", // <customer>.atlassian.net
  "fal.run", // user-deployed apps
  "railway.app", // <app>.up.railway.app runs anyone's code
  "weaviate.cloud", // customer clusters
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

/** Is `d` a multi-tenant root, or a host under one? */
export function isMultiTenant(d: string): boolean {
  const x = d.toLowerCase();
  return MULTI_TENANT.some((m) => x === m || x.endsWith("." + m));
}

/** Host `h` is `d` itself, or under `d` when `d` isn't (under) a multi-tenant root. */
export function hostUnder(h: string, d: string): boolean {
  return h === d || (h.endsWith("." + d) && !isMultiTenant(d));
}

/** keystand-py base_domain: the registrable-ish domain (two labels, three for co.uk-style). */
export function baseDomain(host: string): string {
  const parts = host.toLowerCase().split(".");
  const n = parts.length >= 3 && parts[parts.length - 1].length === 2 &&
      ["co", "com", "net", "org", "ac", "gov", "edu"].includes(parts[parts.length - 2])
    ? 3
    : 2;
  return parts.slice(-n).join(".");
}
