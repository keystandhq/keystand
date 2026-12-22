// Keystand profile scan: pure decisions for "is this Chrome profile signed in to that site?".
// No browser calls here, so it is unit-tested (tests/probe.test.js). background.js does the
// tab and cookie work and calls these. Nothing here reads a cookie value or clicks anything.

// Hosts a scan must never open, whatever a recipe says: mail, calendars, banking.
const SENSITIVE_HOST = /(^|\.)(mail|calendar|bank|banking|webmail|outlook)\.|(^|\.)(gmail|paypal|chase|wellsfargo|bankofamerica)\./i;
function sensitiveHost(url) {
  try { return SENSITIVE_HOST.test(new URL(url).hostname); } catch (_) { return true; }
}

// Does this URL look like the site's login page? (recipe.loginPatterns, else the defaults)
function matchesLogin(url, patterns) {
  const u = String(url || "");
  return (patterns || []).some((p) => p && u.includes(p));
}

// The verdict. Inputs, all optional signals:
//   cookie     true/false/null  recipe.loginCookie present? (null = no such field, or no permission)
//   urlLogin   true/false/null  the tab ended on a login pattern (null = no tab was opened)
//   domLogin   true/false       the page looks like a login form
//   onSite     true/false       the tab stayed on the recipe's own domains
//   decisive   true/false       the page we opened is the keys page (a start page may be public)
//   blank      true/false       the page showed no text at all (an SPA that never rendered proves nothing)
// A login page beats a cookie (the cookie can be stale); a missing cookie is signed-out; with no
// cookie information a normal page on the keys page means signed-in, anything less is "unknown".
function classifyProbe({ cookie = null, urlLogin = null, domLogin = false, onSite = true, decisive = false, blank = false } = {}) {
  if (urlLogin || domLogin) return "signed-out";
  if (cookie === false) return "signed-out";
  if (cookie === true) return "signed-in";
  if (urlLogin === null) return "unknown";
  if (!onSite || !decisive || blank) return "unknown";
  return "signed-in";
}

if (typeof module !== "undefined" && module.exports) module.exports = { sensitiveHost, matchesLogin, classifyProbe };
