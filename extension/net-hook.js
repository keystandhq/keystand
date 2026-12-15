// Runs in the page's own JS world at document_start (before any page script).
// Some sites never put the full new key in the page (OpenRouter shows it masked): it only travels
// in the body of the request that creates it. This hook can read that body, but only when armed:
//
// - It does nothing with responses until the Keystand background arms it for this tab, right before
//   a recipe's mint click, with a random nonce, the recipe's URL prefix (on the recipe's own
//   domains) and the key prefix. Arming expires after a few minutes and is cleared once taken.
// - While armed, a response whose absolute URL starts with that prefix (text, at most 1 MB) is
//   scanned and only the longest key-like match is kept, in this closure. Bodies are never stored,
//   logged or posted anywhere.
// - readKey (executeScript, same world) takes the match with the nonce. Nothing is postMessage'd:
//   a post would reach every script on the page; this way nothing new is exposed (the page already
//   has its own response).
// - It also counts requests started (a number only), so a mint click that "did nothing" can be told
//   apart from one that sent something.
(function (root) {
  const KEY_SOURCE = "(?=[A-Za-z0-9_\\-.]*\\d)(?=[A-Za-z0-9_\\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8})){23,}";
  const MAX = 1 << 20;

  // The longest key in `text`: with a prefix, the longest "<prefix><key chars>" (16+ after the
  // prefix, so short previews like "sk-or-v1-abc" lose); without, the longest KEY_RE match.
  function longestKey(text, prefix) {
    if (typeof text !== "string" || !text) return null;
    let re;
    if (prefix) {
      const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      re = new RegExp(esc + "(?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8}))+", "g");
    } else {
      re = new RegExp(KEY_SOURCE, "g");
    }
    let best = null;
    for (const m of text.match(re) || []) if (!best || m.length > best.length) best = m;
    if (best && prefix && best.length < prefix.length + 16) return null;
    return best;
  }

  function install(win) {
    if (win.__ksNetInstalled) return;
    const def = (name, value) => Object.defineProperty(win, name, { value, writable: false, configurable: false, enumerable: false });
    def("__ksNetInstalled", true);
    let arm = null, found = null, count = 0;
    const armed = (url) => !!arm && Date.now() < arm.until && typeof url === "string" && url.startsWith(arm.urlPrefix);
    const absolute = (u) => { try { return new URL(String(u), win.location.href).href; } catch (_) { return ""; } };
    const consider = (url, text) => {
      if (!armed(url) || typeof text !== "string" || text.length > MAX) return;
      const k = longestKey(text, arm.prefix);
      if (k && (!found || k.length > found.length)) found = k;
    };

    const origFetch = win.fetch;
    if (typeof origFetch === "function") {
      win.fetch = function (input) {
        count++;
        const p = origFetch.apply(win, arguments);
        try {
          const url = absolute(typeof input === "string" ? input : (input && input.url) || input);
          if (armed(url)) {
            p.then((res) => {
              try {
                const len = Number(res.headers && res.headers.get && res.headers.get("content-length")) || 0;
                if (len > MAX) return;
                res.clone().text().then((t) => consider(url, t), () => {});
              } catch (_) {}
            }, () => {});
          }
        } catch (_) {}
        return p;
      };
    }

    const X = win.XMLHttpRequest;
    if (X && X.prototype) {
      const open = X.prototype.open, send = X.prototype.send;
      X.prototype.open = function (method, url) {
        try { this.__ksUrl = absolute(url); } catch (_) {}
        return open.apply(this, arguments);
      };
      X.prototype.send = function () {
        count++;
        try {
          const url = this.__ksUrl;
          if (armed(url)) {
            this.addEventListener("load", () => {
              try {
                const rt = this.responseType;
                const t = rt === "" || rt === "text" ? this.responseText : rt === "json" ? JSON.stringify(this.response) : null;
                consider(url, t);
              } catch (_) {}
            });
          }
        } catch (_) {}
        return send.apply(this, arguments);
      };
    }

    def("__ksNetArm", (nonce, urlPrefix, prefix, ttlMs) => {
      if (typeof nonce !== "string" || nonce.length < 16 || typeof urlPrefix !== "string" || !/^https:\/\/[^/]+\//.test(urlPrefix)) return false;
      arm = { nonce, urlPrefix, prefix: typeof prefix === "string" ? prefix : "", until: Date.now() + Math.min(Number(ttlMs) || 180000, 600000) };
      found = null;
      return true;
    });
    def("__ksNetTake", (nonce) => {
      if (!arm || nonce !== arm.nonce || !found) return null;
      const k = found;
      arm = null;
      found = null;
      return k;
    });
    def("__ksNetDisarm", (nonce) => {
      if (arm && nonce === arm.nonce) { arm = null; found = null; }
      return true;
    });
    def("__ksNetCount", () => count);
  }

  if (typeof process !== "undefined" && process.versions && process.versions.node && typeof module !== "undefined") {
    module.exports = { longestKey, install };
  } else {
    install(root);
  }
})(typeof window !== "undefined" ? window : globalThis);
