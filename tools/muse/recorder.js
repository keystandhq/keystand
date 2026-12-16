// deno-lint-ignore-file no-var no-window no-inner-declarations no-unused-vars no-empty
// In-page recorder for a Muse learning run. Evaluated again on every poll: the first evaluation in a document installs the
// listeners, every evaluation returns (and clears) the events so far as JSON. The caller fills in the test key's name below.
// Never returns typed values or key values: names, row text and messages are masked.
(function () {
  var LABEL = __KS_LABEL__, K = "__ksMuse";
  var mask = function (s, max) {
    return String(s || "").replace(/\s+/g, " ").trim().split(LABEL).map(function (p) {
      // "Key ending in abcd" and "••••abcd" show real characters of a key: never kept
      // "re_AbC123..." shows a key's first characters: only the site's prefix is kept
      return p.replace(/\b([A-Za-z]{2,10}[_-])[A-Za-z0-9_\-]+(\.{2,}|…|[•*●·]{2,})/g, "$1…")
        .replace(/(ending (in|with)\s+)\S+/gi, "$1••••").replace(/([•*●·]{3,}|…|\.{3,})\s*[A-Za-z0-9_\-]+/g, "$1")
        .replace(/\S+@\S+/g, "[email]").replace(/[A-Za-z0-9_.\-]{20,}/g, "[masked]");
    }).join(LABEL).slice(0, max || 200);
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
  // ---- what the site asks and says, whether or not anybody clicks it -------------------------------------------
  var once = function (key, o) {
    var seen = get("seen", {}), k = location.host + location.pathname + "|" + key;
    if (seen[k]) return;
    seen[k] = 1;
    set("seen", seen);
    push(o);
  };
  var linksIn = function (el) {
    return [].slice.call(el.querySelectorAll("a[href]")).map(function (a) {
      try {
        var u = new URL(a.href);
        return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : null;
      } catch (e) {
        return null;
      }
    }).filter(Boolean).slice(0, 10);
  };
  var labelOf = function (el) {
    var l = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
    l = l || el.closest("label");
    if (l) {
      var c = l.cloneNode(true);
      [].slice.call(c.querySelectorAll("select,option,textarea")).forEach(function (x) {
        x.remove();
      });
      var t = mask(c.textContent, 400);
      if (t) return { text: t, el: l };
    }
    return { text: mask(el.getAttribute("aria-label") || el.placeholder || el.name || el.id || "", 400), el: el };
  };
  var questionOf = function (el) {
    if (el.type === "radio") {
      var g = el.closest("fieldset,[role=radiogroup]");
      var h = g && (g.querySelector("legend") || null);
      return mask(h ? h.textContent : (g && g.getAttribute("aria-label")) || el.name, 400);
    }
    return labelOf(el).text;
  };
  var isTicked = function (el) {
    return el.matches("input") ? el.checked : el.getAttribute("aria-checked") === "true";
  };
  var POPS = "dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],[role=alert],[role=status]," +
    "[aria-live=polite],[aria-live=assertive],[class*=toast i],[class*=snackbar i],[class*=banner i],[class*=cookie i]," +
    "[class*=consent i],[class*=modal i],[class*=popup i],[id*=cookie i],[id*=consent i]";
  var AGREE =
    /\b(by (clicking|continuing|signing|creating|using|registering|proceeding)|you agree|i agree|terms of (service|use)|privacy policy)\b/i;
  var scan = function () {
    all(POPS).forEach(function (el) {
      var t = mask(el.innerText, 800);
      if (t.length < 4 || t.length > 799) return;
      var what = /cookie/i.test(t) ? "cookies" : AGREE.test(t) ? "agreement" : "popup";
      once("seen:" + t, {
        kind: "seen",
        what: what,
        text: t,
        buttons: all("button,[role=button]", el).map(nameOf).filter(Boolean).slice(0, 12),
        links: linksIn(el),
      });
    });
    all("p,small,span,div,label").forEach(function (el) {
      if (el.children.length > 6) return;
      var t = mask(el.innerText, 800);
      if (t.length < 20 || t.length > 600 || !AGREE.test(t) || el.querySelector("input,p,div")) return;
      if (!/\b(agree|accept|consent)\b/i.test(t)) return;
      once("agree:" + t, { kind: "seen", what: "agreement", text: t, buttons: [], links: linksIn(el) });
    });
    var radios = {};
    all("select,textarea,input,[role=checkbox],[role=switch]").forEach(function (el) {
      var type = el.tagName === "SELECT"
        ? "select"
        : el.type === "radio"
        ? "radio"
        : el.type === "checkbox" || /^(checkbox|switch)$/.test(el.getAttribute("role") || "")
        ? "checkbox"
        : "text";
      if (/^(hidden|password|submit|button|image|reset)$/.test(el.type || "")) return;
      var q = questionOf(el);
      if (!q) return;
      // some search boxes type out their own placeholder: a placeholder is a question only once it has held still
      if (type === "text" && el.placeholder && q === mask(el.placeholder, 400)) {
        var ph = window.__ksMusePh || (window.__ksMusePh = new WeakMap()), was = ph.get(el);
        if (!was || was.text !== q) {
          ph.set(el, { text: q, since: Date.now(), changes: was ? was.changes + 1 : 0 });
          return;
        }
        if (was.changes > 2 || Date.now() - was.since < 1500) return;
      }
      if (type === "radio") {
        (radios[q] = radios[q] || []).push(labelOf(el).text);
        return;
      }
      var o = {
        kind: "question",
        type: type,
        question: q,
        required: !!el.required || el.getAttribute("aria-required") === "true",
      };
      if (type === "checkbox") {
        o.ticked = isTicked(el);
        o.links = linksIn(labelOf(el).el);
      }
      if (type === "select") {
        o.options = [].slice.call(el.options).map(function (x) {
          return mask(x.text);
        }).slice(0, 40);
      }
      once("q:" + type + ":" + q, o);
    });
    for (var q in radios) once("q:radio:" + q, { kind: "question", type: "radio", question: q, options: radios[q] });
  };
  if (!window.__ksMuseOn) {
    // a key that is never shown, only copied: held in this page's memory for the key check, never queued or stored
    try {
      var realCopy = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = function (t) {
        var v = String(t || "").trim();
        if (/^(?=.*\d)[A-Za-z0-9_.\-]{24,}$/.test(v) && (document.body.innerText || "").indexOf(LABEL) >= 0) {
          window.__ksMuseCopied = v;
        }
        return realCopy(t);
      };
    } catch (e) {}
    // a toast can live and die between two polls, so look on every change to the page as well
    var due = false;
    new MutationObserver(function () {
      if (due) return;
      due = true;
      setTimeout(function () {
        due = false;
        scan();
      }, 120);
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    document.addEventListener("change", function (e) {
      var el = e.target;
      if (!el || !el.matches) return;
      var ans = null;
      if (el.tagName === "SELECT") ans = mask(el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : "");
      else if (el.type === "radio") ans = labelOf(el).text;
      else if (el.type === "checkbox") ans = el.checked ? "ticked" : "unticked";
      if (ans !== null) push({ kind: "answer", question: questionOf(el), answer: ans });
    }, true);
    ["alert", "prompt"].forEach(function (name) {
      var real = window[name].bind(window);
      window[name] = function (m) {
        push({ kind: "popup", type: name, text: mask(m, 800), answered: "left to the browser" });
        return real.apply(null, arguments);
      };
    });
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
        // icon-only buttons have no name: which of the row's buttons it was is all that tells them apart
        var btns = all(BTN, r), bi = btns.indexOf(el);
        if (bi >= 0) row.button = { index: bi, of: btns.length };
      }
      var svg = el.querySelector && el.querySelector("svg"), icon = null;
      if (svg) {
        var t = svg.querySelector("title"), u = svg.querySelector("use");
        icon = mask(
          [
            svg.getAttribute("class"),
            svg.getAttribute("data-icon"),
            svg.getAttribute("aria-label"),
            t && t.textContent,
            u && (u.getAttribute("href") || "").split("#")[1],
          ].filter(Boolean).join(" "),
        ) || null;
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
        icon: icon,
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
  scan();
  var out = get("q", []);
  sessionStorage.removeItem(K + "q");
  return JSON.stringify(out);
})();
