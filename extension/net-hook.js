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
  var esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  function shape(v) {
    let best = -1, paged = false;
    const walk = (x, depth) => {
      if (depth > 4) return;
      if (Array.isArray(x)) {
        if (x.every((e) => isObj(e)) && x.length > best) best = x.length;
        for (const e of x.slice(0, 50)) walk(e, depth + 1);
      } else if (isObj(x)) {
        for (const [k, val] of Object.entries(x)) {
          if (PAGED_FIELD.test(k) && val != null && val !== "" && val !== false) paged = true;
          if (MORE_FIELD.test(k) && val === true) paged = true;
          if (isObj(val) || Array.isArray(val)) walk(val, depth + 1);
        }
      }
    };
    walk(v, 0);
    return {
      entries: Math.max(best, 0),
      paged,
      found: best >= 0
    };
  }
  function summarize(url, text, known) {
    if (text.length > TRACE_MAX_BODY) return null;
    const label = (known.label ?? "").trim(), id = (known.siteKeyId ?? "").trim();
    const ours = !!label && text.includes(label) || id.length >= 6 && new RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}($|[^A-Za-z0-9_-])`).test(text);
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      return null;
    }
    const s = shape(j);
    if (!ours && !s.found) return null;
    let path = url;
    try {
      path = new URL(url).pathname + new URL(url).search;
    } catch {
    }
    return {
      ours,
      entries: s.entries,
      keysCall: KEYS_CALL.test(path),
      paged: s.paged
    };
  }
  function verdictOf(seen) {
    if (seen.some((s) => s.ours)) return "ours";
    if (seen.some((s) => s.keysCall && !s.paged)) return "absent";
    return "unseen";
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
        const u = new URL(url);
        const h = u.hostname.toLowerCase();
        return u.protocol === "https:" && trace.hosts.some((d) => h === d || h.endsWith("." + d));
      } catch (_) { return false; }
    };
    const traceAnswer = (url, status, text) => {
      if (!traced(url) || !(status >= 200 && status < 300) || typeof text !== "string" || text.length > LT.TRACE_MAX_BODY) return;
      if (trace.seen.length >= LT.TRACE_MAX_SEEN) return;
      try {
        const s = LT.summarize(url, text, { label: trace.label, siteKeyId: trace.siteKeyId });
        if (s) trace.seen.push({ ours: !!s.ours, entries: Number(s.entries) || 0, keysCall: !!s.keysCall, paged: !!s.paged });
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
            p.then((res) => {
              try {
                const len = Number(res.headers && res.headers.get && res.headers.get("content-length")) || 0;
                if (len > MAX) return;
                res.clone().text().then((t) => { consider(url, t); traceAnswer(url, res.status, t); }, () => {});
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
          if (armed(url) || traced(url)) {
            this.addEventListener("load", () => {
              try {
                const rt = this.responseType;
                const t = rt === "" || rt === "text" ? this.responseText : rt === "json" ? JSON.stringify(this.response) : null;
                consider(url, t);
                traceAnswer(url, this.status, t);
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
