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
// - During a revoke the user asked for, `net-hook.js` reads the JSON answer of the site's own keys-list request, in
//   memory only, to see whether the deleted key is still listed; nothing of it is stored or sent (the list-response
//   proof, docs/revoke-simple.md). Only while the background has armed it for this tab (__ksNetTrace, with a random
//   nonce, our key's name and site id and the recipe's domains, for a few minutes): each 2xx answer from those domains
//   is summarised by src/core/listtrace.ts (copied below) into four facts (holds ours, entries, a keys call, paged) and
//   the body is dropped at once. The background reads the verdict ("ours" / "absent" / "unseen") with the nonce.
(function (root) {
  const KEY_SOURCE = "(?=[A-Za-z0-9_\\-.]*\\d)(?=[A-Za-z0-9_\\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8})){23,}";
  const MAX = 1 << 20;

  // the list-response summary, kept in its own scope so its names stay its own
  const LT = (() => {
  // ---- generated from src/core/listtrace.ts by deno task build (edit it there, not here) ----
  var TRACE_MAX_BODY = 1024 * 1024;
  var TRACE_MAX_SEEN = 40;
  var KEYS_CALL = /key|token|secret|credential|apikey/i;
  var PAGED_FIELD = /^(next|nextcursor|next_cursor|nextpage|next_page|nexttoken|next_token|cursor|after|endcursor|end_cursor)$/i;
  var MORE_FIELD = /^(hasmore|has_more|hasnextpage|has_next_page|more|truncated)$/i;
  var KEYISH_FIELD = /^(id|uuid|name|label|title|key|keys|token|prefix|key_?prefix|key_?id|token_?id|created(_?at)?|creat(ed|ion)_?date|last_?used(_?at)?|expires?(_?at)?|masked|hint|partial|scopes?)$/i;
  var PATH_OF = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i;
  var N = {
    apply: Reflect.apply,
    includes: String.prototype.includes,
    replace: String.prototype.replace,
    trim: String.prototype.trim,
    test: RegExp.prototype.test,
    exec: RegExp.prototype.exec,
    parse: JSON.parse,
    isArray: Array.isArray,
    keys: Object.keys,
    RegExp
  };
  var call = (f, self, ...args) => N.apply(f, self, args);
  var rtest = (re, s) => call(N.test, re, s);
  var esc = (s) => call(N.replace, s, /[.*+?^${}()|[\]\\]/g, "\\$&");
  var isObj = (v) => !!v && typeof v === "object" && !N.isArray(v);
  function shape(v) {
    let best = -1, paged = false, keyish = false;
    const walk = (x, depth) => {
      if (depth > 4) return;
      if (N.isArray(x)) {
        const arr = x;
        let all = true;
        for (let i = 0; i < arr.length; i++) {
          if (!isObj(arr[i])) {
            all = false;
            break;
          }
        }
        if (all && arr.length > best) {
          best = arr.length;
          keyish = arr.length > 0;
          for (let i = 0; i < arr.length && i < 50 && keyish; i++) {
            const ks = N.keys(arr[i]);
            let named = false;
            for (let k = 0; k < ks.length && !named; k++) if (rtest(KEYISH_FIELD, ks[k])) named = true;
            keyish = named;
          }
        }
        for (let i = 0; i < arr.length && i < 50; i++) walk(arr[i], depth + 1);
      } else if (isObj(x)) {
        const ks = N.keys(x);
        for (let i = 0; i < ks.length; i++) {
          const k = ks[i], val = x[k];
          if (rtest(PAGED_FIELD, k) && val != null && val !== "" && val !== false) paged = true;
          if (rtest(MORE_FIELD, k) && val === true) paged = true;
          if (isObj(val) || N.isArray(val)) walk(val, depth + 1);
        }
      }
    };
    walk(v, 0);
    return {
      entries: best > 0 ? best : 0,
      paged,
      found: best >= 0,
      keyish
    };
  }
  function summarize(url, text, known) {
    if (typeof text !== "string" || text.length > TRACE_MAX_BODY) return null;
    const label = call(N.trim, String(known.label ?? "")), id = call(N.trim, String(known.siteKeyId ?? ""));
    const ours = !!label && call(N.includes, text, label) || id.length >= 6 && rtest(new N.RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}($|[^A-Za-z0-9_-])`), text);
    let j;
    try {
      j = N.parse(text);
    } catch {
      return null;
    }
    const s = shape(j);
    if (!ours && !s.found) return null;
    const m = call(N.exec, PATH_OF, String(url));
    const path = m ? m[1] : "";
    const list = s.entries > 0 && s.keyish;
    return {
      ours,
      entries: s.entries,
      keysCall: list && rtest(KEYS_CALL, path),
      paged: s.paged
    };
  }
  function verdictOf(seen) {
    let absent = false;
    for (let i = 0; i < seen.length; i++) {
      if (seen[i].ours) return "ours";
      if (seen[i].keysCall && !seen[i].paged && seen[i].entries > 0) absent = true;
    }
    return absent ? "absent" : "unseen";
  }
  // ---- end of generated src/core/listtrace.ts ----
    return { summarize, verdictOf, TRACE_MAX_BODY, TRACE_MAX_SEEN };
  })();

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
    // The natives the list-response trace reads answers with, taken now (document_start, before any page script): a
    // page that later patches Promise.prototype.then, Response.prototype.text/clone/status, the XHR getters, URL or
    // Array.prototype.push can't hand the trace an answer the network didn't give (security review 2026-12-21 M2).
    // Called only through Reflect.apply, itself taken now.
    const apply = Reflect.apply;
    const getter = (C, k) => { try { const d = C && Object.getOwnPropertyDescriptor(C.prototype, k); return d && d.get; } catch (_) { return null; } };
    const N = {
      then: Promise.prototype.then,
      URL: win.URL,
      Rs: win.Response, clone: win.Response && win.Response.prototype.clone, text: win.Response && win.Response.prototype.text,
      rStatus: getter(win.Response, "status"),
      xStatus: getter(win.XMLHttpRequest, "status"), xText: getter(win.XMLHttpRequest, "responseText"),
      xType: getter(win.XMLHttpRequest, "responseType"), xResp: getter(win.XMLHttpRequest, "response"),
      stringify: JSON.stringify, toLower: String.prototype.toLowerCase, endsWith: String.prototype.endsWith,
    };
    const nat = (f, self, args) => apply(f, self, args || []);
    let arm = null, found = null, count = 0;
    const armed = (url) => !!arm && Date.now() < arm.until && typeof url === "string" && url.startsWith(arm.urlPrefix);
    const absolute = (u) => { try { return new URL(String(u), win.location.href).href; } catch (_) { return ""; } };
    const consider = (url, text) => {
      if (!armed(url) || typeof text !== "string" || text.length > MAX) return;
      const k = longestKey(text, arm.prefix);
      if (k && (!found || k.length > found.length)) found = k;
    };
    // the revoke's list-response trace: armed per document by the background, summaries only, never a body
    let trace = null;
    const traced = (url) => {
      if (!trace || Date.now() >= trace.until || typeof url !== "string") return false;
      try {
        const u = new N.URL(url);
        if (u.protocol !== "https:") return false;
        const h = nat(N.toLower, u.hostname);
        for (let i = 0; i < trace.hosts.length; i++) {
          const d = trace.hosts[i];
          if (h === d || nat(N.endsWith, h, ["." + d])) return true;
        }
        return false;
      } catch (_) { return false; }
    };
    const traceAnswer = (url, status, text) => {
      if (!traced(url) || !(status >= 200 && status < 300) || typeof text !== "string" || text.length > LT.TRACE_MAX_BODY) return;
      if (trace.seen.length >= LT.TRACE_MAX_SEEN) return;
      try {
        const s = LT.summarize(url, text, { label: trace.label, siteKeyId: trace.siteKeyId });
        if (s) trace.seen[trace.seen.length] = { ours: !!s.ours, entries: Number(s.entries) || 0, keysCall: !!s.keysCall, paged: !!s.paged };
      } catch (_) {}
    };

    const origFetch = win.fetch;
    if (typeof origFetch === "function") {
      win.fetch = function (input) {
        count++;
        const p = origFetch.apply(win, arguments);
        try {
          const url = absolute(typeof input === "string" ? input : (input && input.url) || input);
          if (armed(url) || traced(url)) {
            // the native then, clone, text and status (taken at install): a patched prototype can't feed this a forged answer
            // (a world with no Response at all, a test's stand-in, reads the answer the plain way)
            nat(N.then, p, [(res) => {
              try {
                const len = Number(res.headers && res.headers.get && res.headers.get("content-length")) || 0;
                if (len > MAX) return;
                if (N.clone && N.text && N.rStatus) {
                  const status = nat(N.rStatus, res);
                  nat(N.then, nat(N.text, nat(N.clone, res)), [(t) => { consider(url, t); traceAnswer(url, status, t); }, () => {}]);
                } else {
                  res.clone().text().then((t) => { consider(url, t); traceAnswer(url, res.status, t); }, () => {});
                }
              } catch (_) {}
            }, () => {}]);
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
          if (armed(url) || traced(url)) {
            this.addEventListener("load", () => {
              try {
                // the native getters (taken at install): an instance's own forged status or responseText is never read
                const g = N.xType && N.xText && N.xResp && N.xStatus;
                const rt = g ? nat(N.xType, this) : this.responseType;
                const body = rt === "json" ? (g ? nat(N.xResp, this) : this.response) : null;
                const t = rt === "" || rt === "text" ? (g ? nat(N.xText, this) : this.responseText) : rt === "json" ? nat(N.stringify, null, [body]) : null;
                consider(url, t);
                traceAnswer(url, g ? nat(N.xStatus, this) : this.status, t);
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
    // the revoke's list-response trace (see the top): arm with a nonce and what means "our key"; look returns the verdict
    // and how many answers were summarised (and, with reset, forgets them: a new look after our press); off ends it
    def("__ksNetTrace", (nonce, cfg) => {
      const c = cfg && typeof cfg === "object" ? cfg : {};
      const hosts = Array.isArray(c.hosts) ? c.hosts.filter((d) => typeof d === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)).map((d) => d.toLowerCase()) : [];
      if (typeof nonce !== "string" || nonce.length < 16 || !hosts.length) return false;
      const label = typeof c.label === "string" ? c.label : "", siteKeyId = typeof c.siteKeyId === "string" ? c.siteKeyId : "";
      if (!label && !siteKeyId) return false;
      trace = { nonce, hosts, label, siteKeyId, seen: [], until: Date.now() + Math.min(Number(c.ttl) || 300000, 600000) };
      return true;
    });
    def("__ksNetTraceLook", (nonce, reset) => {
      if (!trace || nonce !== trace.nonce) return null;
      const out = { verdict: LT.verdictOf(trace.seen), seen: trace.seen.length };
      if (reset) trace.seen = [];
      return out;
    });
    def("__ksNetTraceOff", (nonce) => {
      if (trace && nonce === trace.nonce) trace = null;
      return true;
    });
  }

  if (typeof process !== "undefined" && process.versions && process.versions.node && typeof module !== "undefined") {
    module.exports = { longestKey, install, LT };
  } else {
    install(root);
  }
})(typeof window !== "undefined" ? window : globalThis);
