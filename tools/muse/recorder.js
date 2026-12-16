// deno-lint-ignore-file no-var no-window no-inner-declarations no-unused-vars no-empty
// In-page recorder for a Muse learning run. Evaluated again on every poll: the first evaluation in a document installs the
// listeners, every evaluation returns (and clears) the events so far as JSON. The caller fills in the test key's name below.
// Never returns typed values or key values: names, row text and messages are masked.
(function () {
  var LABEL = __KS_LABEL__, K = "__ksMuse";
  var mask = function (s) {
    return String(s || "").replace(/\s+/g, " ").trim().split(LABEL).map(function (p) {
      // "Key ending in abcd" and "••••abcd" show real characters of a key: never kept
      return p.replace(/(ending (in|with)\s+)\S+/gi, "$1••••").replace(/([•*●·]{3,}|…|\.{3,})\s*[A-Za-z0-9_\-]+/g, "$1")
        .replace(/\S+@\S+/g, "[email]").replace(/[A-Za-z0-9_.\-]{20,}/g, "[masked]");
    }).join(LABEL).slice(0, 200);
  };
  var vis = function (e) {
    return !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  };
  var all = function (sel, root) {
    return [].slice.call((root || document).querySelectorAll(sel)).filter(vis);
  };
  var isField = function (el) {
    return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/^(submit|button)$/.test(el.type);
  };
  var nameOf = function (el) {
    if (isField(el)) return mask(el.getAttribute("aria-label") || el.placeholder || el.name || el.id || el.type);
    return mask(
      el.getAttribute("aria-label") || (el.innerText || "").trim() || el.value || el.title ||
        (el.textContent || "").trim(),
    );
  };
  var BTN = "button,[role=button],input[type=submit],input[type=button],a";
  var ROW = "tbody tr,[role=row],li";
  var state = function () {
    return {
      path: location.pathname,
      headings: all("h1,h2,h3").slice(0, 12).map(function (h) {
        return mask(h.innerText);
      }),
      rows: all(ROW).slice(0, 80).map(function (r) {
        return mask(r.innerText);
      }),
      disabled: all("button,input[type=submit],input[type=button]").filter(function (b) {
        return b.disabled;
      }).map(nameOf),
      dialogs: all("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]").map(function (d) {
        var h = d.querySelector("h1,h2,h3");
        return mask(h ? h.innerText : "dialog");
      }),
    };
  };
  var minus = function (a, b) {
    var left = b.slice();
    return a.filter(function (x) {
      var i = left.indexOf(x);
      if (i < 0) return true;
      left.splice(i, 1);
      return false;
    });
  };
  var get = function (k, d) {
    try {
      return JSON.parse(sessionStorage.getItem(K + k)) || d;
    } catch (e) {
      return d;
    }
  };
  var set = function (k, v) {
    sessionStorage.setItem(K + k, JSON.stringify(v));
  };
  var push = function (o) {
    o.page = location.host + location.pathname;
    o.ts = Date.now();
    var q = get("q", []);
    q.push(o);
    set("q", q);
  };
  var settle = function (force) {
    var p = get("p", null);
    if (!p || (!force && Date.now() - p.ts < 1200)) return;
    var now = state(), b = p.before, c = {};
    if (now.path !== b.path) c.wentTo = now.path;
    else {
      var d = {
        rowsAdded: minus(now.rows, b.rows),
        rowsRemoved: minus(b.rows, now.rows),
        enabled: minus(b.disabled, now.disabled),
        disabled: minus(now.disabled, b.disabled),
        dialogOpened: minus(now.dialogs, b.dialogs),
        dialogClosed: minus(b.dialogs, now.dialogs),
        textAppeared: minus(now.headings, b.headings),
      };
      for (var k in d) if (d[k].length) c[k] = d[k].slice(0, 10);
    }
    push({ kind: "effect", of: p.text, changed: c });
    sessionStorage.removeItem(K + "p");
  };
  if (!window.__ksMuseOn) {
    window.__ksMuseOn = true;
    var onAct = function (e) {
      var path = e.composedPath ? e.composedPath() : [e.target], el = null;
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (
          n.matches &&
          n.matches(BTN + ",[role=menuitem],[role=option],[role=tab],[role=checkbox],input,select,label,summary")
        ) {
          el = n;
          break;
        }
      }
      el = el || e.target;
      settle(true);
      var r = el.closest && el.closest(ROW), row = null;
      if (r) {
        var sibs = all(ROW, r.parentElement);
        row = {
          text: mask(r.innerText),
          index: sibs.indexOf(r),
          of: sibs.length,
          isTestKey: (r.innerText || "").indexOf(LABEL) >= 0,
        };
      }
      var name = nameOf(el), a = el.closest && el.closest("a[href]"), to = null;
      try {
        if (a) to = new URL(a.href).pathname;
      } catch (x) {}
      set("last", { isTestKey: !!(row && row.isTestKey), ts: Date.now() });
      push({
        kind: "click",
        tag: el.tagName.toLowerCase(),
        text: name,
        id: el.id || null,
        to: to,
        row: row,
        sameName: all(BTN).filter(function (b) {
          return nameOf(b) === name;
        }).length,
      });
      set("p", { text: name, ts: Date.now(), before: state() });
    };
    document.addEventListener("click", onAct, true);
    var lastField = null;
    document.addEventListener("input", function (e) {
      var el = e.target;
      if (!el || el.type === "password" || el === lastField) return;
      lastField = el;
      push({ kind: "type", tag: el.tagName.toLowerCase(), text: nameOf(el), id: el.id || null });
    }, true);
    // A confirm() blocks an agent. Answer OK only for "delete this key?" straight after a click in the test key's own row.
    var native = window.confirm.bind(window);
    window.confirm = function (m) {
      var last = get("last", null), s = String(m || "");
      var ok = !!last && last.isTestKey && Date.now() - last.ts < 5000 &&
        /\b(delete|revoke|remove)\b/i.test(s) && /\b(key|token)\b/i.test(s) && !/\b(account|all|every)\b/i.test(s);
      push({ kind: "popup", text: mask(s), answered: ok ? "ok" : "left to the browser" });
      if (ok) {
        set("last", null);
        return true;
      }
      return native(m);
    };
  }
  settle(false);
  var out = get("q", []);
  sessionStorage.removeItem(K + "q");
  return JSON.stringify(out);
})();
