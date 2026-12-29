// GENERATED from src/extension/replay.ts by tools/build_extension.ts (deno task build). Do not edit by hand.
var KR6 = (() => {
  // src/core/sensitive.ts
  var SENSITIVE_DOMAINS = [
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
    // identity: only ever a sign-in redirect (keystand signin or the human acts there), never a place the agent opens
    "accounts.google.com",
    "myaccount.google.com",
    "login.microsoftonline.com",
    "account.live.com",
    "appleid.apple.com",
    "id.apple.com"
  ];
  var SENSITIVE_LABEL = /(^|\.)(mail|webmail|calendar|bank|banking|ebanking|netbanking|outlook|vault|passwords?)\./i;
  var LOGIN_ONLY_HOSTS = [
    "accounts.google.com",
    "login.microsoftonline.com",
    "account.live.com",
    "appleid.apple.com",
    "id.apple.com"
  ];
  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  var under = (h, d) => h === d || h.endsWith("." + d);
  function sensitiveHost(url) {
    const h = hostOf(url);
    if (!h) return true;
    if (SENSITIVE_LABEL.test(h)) return true;
    return SENSITIVE_DOMAINS.some((d) => under(h, d));
  }
  function loginOnlyHost(url) {
    const h = hostOf(url);
    return !!h && LOGIN_ONLY_HOSTS.some((d) => under(h, d));
  }

  // src/core/patterns.ts
  var W = "[\\p{L}\\p{N}_]";
  var B_START = `(?<!${W})`;
  var B_END = `(?!${W})`;
  var KEY_SOURCE = "(?=[A-Za-z0-9_\\-.]*\\d)(?=[A-Za-z0-9_\\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8})){23,}";
  var KEY_RE = new RegExp(KEY_SOURCE);
  var EMAIL_RE = new RegExp(`[\\p{L}\\p{N}_.+-]+@[\\p{L}\\p{N}_-]+(?:\\.[\\p{L}\\p{N}_-]+)+`, "u");
  var DESTRUCTIVE_RE = new RegExp(`${B_START}(?:delete|revok|remov|destroy|deactivat|disabl|eras|wipe|purg|terminat|invalidat|regenerat|rotat|reset|unsubscrib|downgrad|transfer)`, "iu");
  var BULK_VERB = "(?:revoke|delete|remove|reset|invalidate|expire|clear|regenerate|roll|rotate|disable|deactivate)";
  var BULK_RE = new RegExp(`^${BULK_VERB}\\b(?:.{0,30}\\b(?:all|every|everything)\\b|(?:\\s+(?:my|the|your|these|selected|access|api|personal|secret|service|auth|authentication|developer|project|account|live|test|active|\\d+))*\\s+(?:keys|tokens|secrets|credentials|sessions)\\b)`, "iu");
  var BULK_RE_SOURCE = BULK_RE.source;
  function revokesMany(label) {
    return BULK_RE.test((label ?? "").normalize("NFKC").replace(/\s+/g, " ").trim());
  }
  var NO_EXPIRY_RE = new RegExp(`${B_START}(?:no expir${W}*|never(?: expires?)?|non-expiring|no limit|unlimited)${B_END}`, "iu");

  // src/core/fillrules.ts
  var PLACEHOLDER = /\{([^{}]*)\}/g;
  var DOMAINISH = /(^|[^a-z0-9-])[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|net|org|io|ai|dev|app|co|xyz|me|us|uk|de|fr|in|info|biz|cloud|site|online|tech|sh|so|gg|tv|ly|to)(?![a-z0-9-])/i;
  var MAX_FILL = 64;
  function fillProblem(raw) {
    if (typeof raw !== "string") return "value must be a string";
    if ([
      ...raw
    ].length > 200) return "value too long";
    for (const m of raw.matchAll(PLACEHOLDER)) {
      const p = m[1];
      if (p === "label" || p === "date" || p === "code") continue;
      const d = p.match(/^date\+(\d{1,4})$/);
      if (d && Number(d[1]) >= 1 && Number(d[1]) <= 3650) continue;
      return `unsupported placeholder {${p}} (use {label}, {code}, {date} or {date+N})`;
    }
    const lit = raw.replace(PLACEHOLDER, "");
    if ([
      ...lit
    ].length > MAX_FILL) return `literal text over ${MAX_FILL} characters`;
    if (lit.includes("@")) return "no @ (emails) in typed values";
    if (/:\/\//.test(lit) || /\bwww\./i.test(lit)) return "no URLs in typed values";
    if (DOMAINISH.test(lit)) return "no domain names in typed values";
    if (KEY_RE.test(lit)) return "no key-like text in typed values";
    if (/\d{8,}/.test(lit)) return "no long digit runs in typed values";
    if ([
      ...lit
    ].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) {
      return "no control characters in typed values";
    }
    return null;
  }
  function renderFill(raw, label, now = Date.now()) {
    return raw.replace(/\{label\}/g, label).replace(/\{date(?:\+(\d{1,4}))?\}/g, (_, n) => new Date(now + (n ? Number(n) : 0) * 864e5).toISOString().slice(0, 10));
  }

  // src/core/recipe/names.ts
  var FORMAT_V2 = "keystand.recipe/2";
  var OLD_FORMATS_V2 = [
    "keyrack.recipe/2"
  ];
  var STEP_NS = "keystand";
  var OLD_STEP_NS = "keyrack";
  var EXTRAS = "keystand";
  var OLD_EXTRAS = "keyrack";
  var isFormatV2 = (f) => f === FORMAT_V2 || OLD_FORMATS_V2.includes(f);
  function stepName(name) {
    return typeof name === "string" && name.startsWith(OLD_STEP_NS + ".") ? STEP_NS + name.slice(OLD_STEP_NS.length) : name;
  }
  function isStep(s, short) {
    return !!s && typeof s === "object" && s.type === "customStep" && stepName(s.name) === `${STEP_NS}.${short}`;
  }
  function extrasOf(s) {
    if (!s || typeof s !== "object") return void 0;
    return EXTRAS in s ? s[EXTRAS] : s[OLD_EXTRAS];
  }

  // src/extension/webmcp.ts
  var CREATE_KEY_SOURCE = "(create|new|generate|mint|issue).*(api[ _-]?key|token|secret)";
  var CREATE_KEY_RE = new RegExp(CREATE_KEY_SOURCE, "i");
  async function webmcpScan() {
    const g = globalThis;
    const doc = g.document;
    const KEY = /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    const CREATE = /(create|new|generate|mint|issue).*(api[ _-]?key|token|secret)/i;
    const clean = (s, n) => {
      const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim().replace(KEY, (k) => `[KEY-LIKE ${k.length} chars]`);
      return t.length > n ? t.slice(0, n - 1) + "\u2026" : t;
    };
    const out = [];
    const mc = doc && doc.modelContext || g.navigator && g.navigator.modelContext || null;
    let imperative = false;
    if (mc && typeof mc.getTools === "function") {
      imperative = true;
      try {
        const tools = await Promise.race([
          mc.getTools(),
          new Promise((r) => setTimeout(() => r([]), 2e3))
        ]);
        for (const t of Array.isArray(tools) ? tools.slice(0, 50) : []) {
          const name = clean(t && t.name, 128), description = clean(t && t.description, 1e3);
          const schema = t && (t.inputSchema || t.parameters);
          const props = schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object" ? Object.keys(schema.properties) : [];
          out.push({
            name,
            description,
            source: "imperative",
            createKey: CREATE.test(name + " " + description),
            params: props.slice(0, 30).map((p) => clean(p, 64)),
            // the check (webmcpVet) sees only what is here: a longer description or more parameters is refused
            truncated: String(t && t.description || "").replace(/\s+/g, " ").trim().length > 1e3 || props.length > 30
          });
        }
      } catch (_) {
      }
    }
    for (const f of doc ? [
      ...doc.querySelectorAll("form[toolname]")
    ].slice(0, 50) : []) {
      const name = clean(f.getAttribute("toolname"), 128), description = clean(f.getAttribute("tooldescription"), 1e3);
      out.push({
        name,
        description,
        source: "declarative",
        createKey: CREATE.test(name + " " + description)
      });
    }
    return {
      available: !!mc,
      imperative,
      tools: out,
      createKey: out.filter((t) => t.createKey).map((t) => t.name)
    };
  }
  async function webmcpCall(a) {
    const g = globalThis;
    const mc = g.document && g.document.modelContext || g.navigator && g.navigator.modelContext || null;
    if (!mc || typeof mc.getTools !== "function" || typeof mc.executeTool !== "function") {
      return {
        ok: false,
        why: "this page has no WebMCP tools"
      };
    }
    const CREATE = /(create|new|generate|mint|issue).*(api[ _-]?key|token|secret)/i;
    const tools = await mc.getTools();
    const tool = (Array.isArray(tools) ? tools : []).find((t) => t && t.name === a.tool);
    if (!tool) return {
      ok: false,
      why: "no such tool on this page"
    };
    if (!CREATE.test(String(tool.name) + " " + String(tool.description || ""))) {
      return {
        ok: false,
        why: "Keystand only calls a site's create-key tool"
      };
    }
    if (a.expect) {
      const KEYX = /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
      const cl = (s, n) => {
        const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim().replace(KEYX, (k) => `[KEY-LIKE ${k.length} chars]`);
        return t.length > n ? t.slice(0, n - 1) + "\u2026" : t;
      };
      const schema = tool.inputSchema || tool.parameters;
      const props = schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object" ? Object.keys(schema.properties).slice(0, 30).map((p) => cl(p, 64)) : [];
      const want = Array.isArray(a.expect.params) ? a.expect.params.map(String) : [];
      if (cl(tool.description, 1e3) !== String(a.expect.description || "") || props.join("\0") !== want.join("\0")) {
        return {
          ok: false,
          why: "the tool changed after Keystand checked it"
        };
      }
    }
    let res;
    try {
      res = await mc.executeTool(tool, {
        name: String(a.label || "keystand")
      });
    } catch (e) {
      return {
        ok: false,
        why: "the tool failed: " + String(e && e.name || "error")
      };
    }
    const texts = [];
    const walk = (x, d) => {
      if (d > 6 || x == null) return;
      if (typeof x === "string") texts.push(x);
      else if (Array.isArray(x)) x.forEach((y) => walk(y, d + 1));
      else if (typeof x === "object") Object.values(x).forEach((y) => walk(y, d + 1));
    };
    walk(res, 0);
    const KEY = /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    let best = "";
    for (const t of texts) {
      for (const m of t.match(KEY) || []) {
        if (a.prefix && !m.startsWith(a.prefix)) continue;
        if (m.length > best.length) best = m;
      }
    }
    return best ? {
      ok: true,
      key: best
    } : {
      ok: false,
      why: "the tool's answer held no key"
    };
  }
  function webmcpVet(scan, host, check) {
    if (!scan || typeof scan !== "object") return scan;
    const tools = (Array.isArray(scan.tools) ? scan.tools : []).map((t) => {
      const params = Array.isArray(t && t.params) ? t.params.map(String) : [];
      const v = check({
        name: t && t.name,
        description: t && t.description,
        inputSchema: {
          type: "object",
          properties: Object.fromEntries(params.map((p) => [
            p,
            {}
          ]))
        }
      }, host);
      const why = !v.allow ? v.why : t.source !== "imperative" ? "declarative tools are never submitted by Keystand" : t.truncated ? "the tool's description or parameter list is too long to check" : null;
      return {
        ...why ? {} : {
          name: String(t.name)
        },
        source: t && t.source === "declarative" ? "declarative" : "imperative",
        allow: !why,
        why,
        notes: v.notes,
        shown: v.shown
      };
    });
    return {
      available: !!scan.available,
      imperative: !!scan.imperative,
      tools,
      createKey: tools.filter((t) => t.allow).map((t) => t.name)
    };
  }

  // src/core/mintgate.ts
  var MINT_VERB_RE = /(^|[\s+])(create|new|generate|add|issue|mint|make)\b/i;
  var MINT_NOUN_RE = /\b(api[\s_-]?keys?|keys?|access[\s_-]?keys?|secret[\s_-]?keys?|tokens?|secrets?|credentials?|pats?)\b/i;
  var BARE_CREATE_RE = /^\+?\s*(create|new|generate|add|issue|submit)(\s+(new|one|it|now))?\s*\+?$|^\+$/i;
  function mintLikeClick(t) {
    if (!t) return null;
    const tag = String(t.tag ?? "").toLowerCase();
    const role = String(t.role ?? "").toLowerCase();
    if (t.opener) return null;
    const href = typeof t.href === "string" ? t.href.trim() : "";
    if ((tag === "a" || !tag && role === "link") && href && !/^(#|javascript:)/i.test(href)) return null;
    if (!tag && role === "link") return null;
    const labels = [
      t.name,
      t.text,
      t.ariaLabel
    ].filter((x) => typeof x === "string").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (const l of labels) {
      if (l.length <= 60 && MINT_VERB_RE.test(l) && MINT_NOUN_RE.test(l)) {
        return `'${l.slice(0, 40)}' looks like a create-key control`;
      }
    }
    if (t.keysPage || t.keyDialog) {
      for (const l of labels) {
        if (BARE_CREATE_RE.test(l)) {
          return `'${l.slice(0, 40)}' on a ${t.keyDialog ? "key dialog" : "keys page"} looks like a create-key control`;
        }
      }
    }
    return null;
  }
  function mintGateMessage(ref, why, learning) {
    return `click ${ref} refused: ${why}, and it may create a key on the first click. ` + (learning ? `While learning, the create click is \`keystand learn mint ${ref}\` (a human approves it).` : `Use \`keystand click ${ref} --mint\` (a human approves it; then keystand readkey).`);
  }

  // src/core/recipe/open_via.ts
  var OPEN_VIA_MAX = 3;
  var OPEN_VIA_LEN = 60;
  var REPLACE_RE = /\broll\b|\bexpir|\brenew/i;
  function openViaSteps(v) {
    if (v === void 0 || v === null) return [];
    const ok = (s) => typeof s === "string" && s.length > 0 && s.length <= OPEN_VIA_LEN;
    if (typeof v === "string") return ok(v) ? [
      v
    ] : null;
    if (Array.isArray(v) && v.length >= 1 && v.length <= OPEN_VIA_MAX && v.every(ok)) return [
      ...v
    ];
    return null;
  }
  function openViaDangerous(w) {
    return DESTRUCTIVE_RE.test(w) || revokesMany(w) || REPLACE_RE.test(w);
  }
  function openViaProblem(v) {
    const steps = openViaSteps(v);
    if (steps === null) {
      return `revoke.openVia: the text of the link that opens the key list (max ${OPEN_VIA_LEN}), or a list of up to ${OPEN_VIA_MAX} such links pressed in order, or leave it out`;
    }
    const bad = steps.find(openViaDangerous);
    if (bad !== void 0) return `revoke.openVia: '${bad}' is destructive wording; openVia only opens the key list`;
    return null;
  }

  // src/core/revoke_page.ts
  var OVERLAY_CONFIRM = {
    site: "deepgram",
    domain: "deepgram.com",
    sentence: "Delete this API key? This will remove access for all apps and integrations that use this key.",
    button: "Delete key"
  };
  function overlayAllowed(site, domains, rv) {
    return site === OVERLAY_CONFIRM.site && rv.overlayConfirm === OVERLAY_CONFIRM.sentence && rv.confirmButton === OVERLAY_CONFIRM.button && domains.length > 0 && domains.every((d) => d === OVERLAY_CONFIRM.domain || d.endsWith(`.${OVERLAY_CONFIRM.domain}`));
  }
  function pinInlinePage(rowSel) {
    document.querySelectorAll("[data-ks-pin]").forEach((e) => e.removeAttribute("data-ks-pin"));
    document.querySelectorAll("button, [role=button], input[type=submit]").forEach((e) => e.setAttribute("data-ks-before", ""));
    const row = document.querySelector(rowSel);
    row?.setAttribute("data-ks-pin", "");
    return !!row;
  }
  function inlineConfirmPage([names, label, display]) {
    document.querySelectorAll("[data-ks-inline]").forEach((e) => e.removeAttribute("data-ks-inline"));
    const sq = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
    const row = document.querySelector("[data-ks-pin]");
    const text = row ? sq(row.innerText) : "";
    const ours = !!row && (!!label && text.includes(label) || !!display && text.includes(sq(display)));
    const want = names.map((x) => sq(x).toLowerCase());
    const fresh = Array.from(document.querySelectorAll("button, [role=button], input[type=submit]")).filter((b) => !b.hasAttribute("data-ks-before") && b.getClientRects().length > 0 && !b.disabled && b.getAttribute("aria-disabled") !== "true" && want.includes(sq(b.innerText || b.getAttribute("aria-label") || b.value || "").toLowerCase()));
    const mine = ours ? fresh.filter((b) => row.contains(b)) : [];
    if (mine.length === 1) mine[0].setAttribute("data-ks-inline", "");
    return {
      ours,
      inRow: mine.length,
      outside: fresh.length - mine.length
    };
  }
  function overlayConfirmPage([sentence, button, label]) {
    document.querySelectorAll("[data-ks-overlay]").forEach((e) => e.removeAttribute("data-ks-overlay"));
    const sq = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
    const no = (why, open = true) => ({
      open,
      ok: false,
      why
    });
    if (!sq(document.body.innerText).includes(sentence)) return no("the confirm's sentence is not on the page", false);
    const shown = (e) => e.getClientRects().length > 0;
    const all = Array.from(document.querySelectorAll("button, [role=button], input[type=submit]")).filter((b2) => shown(b2) && sq(b2.innerText || b2.getAttribute("aria-label") || b2.value || "") === button);
    if (all.length !== 1) return no(`${all.length} ${button} buttons are on the page, not one`);
    const b = all[0];
    if (b.hasAttribute("data-ks-before") || b.disabled) return no(`the ${button} button was there before our press`);
    let box = b.parentElement;
    while (box && getComputedStyle(box).position !== "fixed") box = box.parentElement;
    if (!box || !sq(box.innerText).includes(sentence)) {
      return no(`the ${button} button is not in an overlay with that sentence`);
    }
    if (box.closest("[role=dialog], [role=alertdialog], [aria-modal=true], dialog") || box.querySelector("[data-ks-pin], tr")) {
      return no("the overlay is not the plain box the recipe describes");
    }
    const row = document.querySelector("[data-ks-pin]");
    if (!row || !sq(row.innerText).includes(label)) return no("our key's row is no longer the row we pressed");
    b.setAttribute("data-ks-overlay", "");
    return {
      open: true,
      ok: true,
      why: ""
    };
  }
  function markDialogsPage(attr) {
    for (const d of document.querySelectorAll("[role=dialog], [role=alertdialog], dialog[open], mat-dialog-container, [class*=modal i]")) {
      const r = d.getBoundingClientRect();
      if (r.width && r.height) d.setAttribute(attr, "");
    }
  }
  function expirePage([old, label, option, step]) {
    const shown = (e) => e.getClientRects().length > 0;
    const sel = [
      "[role=dialog]",
      "[role=alertdialog]",
      "dialog[open]",
      "mat-dialog-container"
    ].map((d) => `${d}:not([${old}])`).join(",");
    const dlgs = Array.from(document.querySelectorAll(sel)).filter(shown);
    if (dlgs.length !== 1) return {
      ok: false,
      wait: dlgs.length === 0,
      why: `${dlgs.length} new dialogs, not one`
    };
    const dlg = dlgs[0];
    const esc3 = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`(^|[^\\w-])${esc3}([^\\w-]|$)`).test(dlg.innerText || "")) {
      return {
        ok: false,
        why: "the expiry dialog does not name our key"
      };
    }
    if (step === "open") {
      const boxes = Array.from(dlg.querySelectorAll("[role=combobox]"));
      if (boxes.length !== 1) return {
        ok: false,
        why: "the expiry dialog has no single dropdown"
      };
      boxes[0].click();
      return {
        ok: true,
        why: ""
      };
    }
    const sq = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
    const opts = Array.from(document.querySelectorAll("[role=option]")).filter((o) => shown(o) && sq(o.innerText || o.getAttribute("aria-label") || "") === option);
    if (opts.length !== 1) {
      return {
        ok: false,
        wait: opts.length === 0,
        why: `${opts.length} '${option}' options, not one`
      };
    }
    opts[0].click();
    return {
      ok: true,
      why: ""
    };
  }

  // src/core/rows.ts
  var MASK = "(?:[\u2022*\xB7\u25CF]+|\\.{3,}|\u2026)";
  var MASK_SPLIT = new RegExp(`(${MASK})`);
  var MASK_FULL = new RegExp(`^${MASK}$`);
  var MASK_G = new RegExp(MASK, "g");
  var W2 = "[\\p{L}\\p{N}_-]";
  var SITE_ID_NOISE = new RegExp(`^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|checked|highlighted|active|open|statsig${W2}*|testid|test-id|test|cy|qa|e2e${W2}*|component|source${W2}*|element|sentry${W2}*|part|scope|tracking${W2}*|analytics${W2}*|radix${W2}*|slot|index|${W2}*tooltip${W2}*)|aria-${W2}+|class|style|role|type|tabindex)=`, "iu");
  var squash = (t) => String(t ?? "").replace(/\s+/g, "");

  // src/core/revoke_hops.ts
  var MASK_RE = /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}(?:\.{3}|…)?[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;
  var COLUMNS_RE = /^(?:(?:name|key|token|secret|api key|created(?: at| by| on)?|expires(?: at| on)?|expiration|last used(?: at)?|status|scopes?|permissions?|actions?|description|type|owner|id)(?:\s+|$))+$/i;
  function hopOf(v) {
    if (typeof v === "string" && v.trim()) return {
      text: v
    };
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const ks = Object.keys(v);
    const o = v;
    return ks.length === 1 && [
      "text",
      "textRe",
      "selector",
      "name"
    ].includes(ks[0]) && typeof o[ks[0]] === "string" && o[ks[0]] ? {
      [ks[0]]: o[ks[0]]
    } : null;
  }
  function safeRe(src) {
    try {
      return new RegExp(src, "i");
    } catch {
      return null;
    }
  }
  var ONE_PAGE = [
    "rowButtonSelector",
    "menuItem",
    "confirmButton",
    "confirmType",
    "mode",
    "inlineConfirm",
    "overlayConfirm",
    "expire",
    "goneStatus"
  ];
  function multiPageOf(rv) {
    const names = [
      rv.rowButton ?? []
    ].flat();
    const ro = rv.rowOpen ? hopOf(rv.rowOpen) : null;
    const after = Array.isArray(rv.after) ? rv.after : rv.after ? [
      rv.after
    ] : [];
    const hops = after.map((a) => hopOf(a?.click));
    const out = (problem) => ({
      ro,
      hops: hops.filter((h) => !!h),
      panel: rv.panel === true,
      problem
    });
    if (rv.rowOpen || rv.after) {
      const bad = !ro || !hops.length || hops.length > 4 || hops.some((h) => !h) || !Array.isArray(rv.after) || [
        names[0],
        ...ONE_PAGE.map((k) => rv[k])
      ].some(Boolean);
      if (bad) return out("the recipe's multi-page revoke is not well formed; nothing was pressed");
    }
    if (rv.panel != null && rv.panel !== false && (rv.panel !== true || !ro)) {
      return out("the recipe's revoke.panel goes only with rowOpen and after; nothing was pressed");
    }
    if (ro?.textRe && !safeRe(ro.textRe)) return out("revoke.rowOpen.textRe is not a pattern; nothing was pressed");
    if (hops.some((h) => h?.textRe && !safeRe(h.textRe))) {
      return out("a revoke.after textRe is not a pattern; nothing was pressed");
    }
    return out(null);
  }
  function showsName(text, label) {
    return squash(text).toLowerCase().includes(squash(label).toLowerCase());
  }
  function aboutOurKey(w, row, rows, o) {
    const masks = w.body.match(MASK_RE) ?? [];
    const ids = row.text.split(/\s+/).filter((x) => /^[\w.-]{16,}$/.test(x) && !/^\d{4}-\d{2}-\d{2}/.test(x) && !rows.some((r) => r.n !== row.n && r.text.includes(x)));
    const ours = !!o.label && showsName(w.body, o.label) || !!row.display && masks.includes(row.display) || ids.some((x) => w.body.split(/\s+/).includes(x));
    if (!ours) return "the page does not show our key's name or id";
    const said = new Set((w.dialog.trim() ? w.dialog : w.body).split(/\s+/).filter((x) => x.length >= 6));
    const saidMasks = (w.dialog.trim() ? w.dialog : w.body).match(MASK_RE) ?? [];
    const mine = new Set(row.text.split(/\s+/).filter((x) => x.length >= 6));
    for (const r of rows) {
      if (r.n === row.n || COLUMNS_RE.test(r.text.trim())) continue;
      if (r.display && r.display !== row.display && saidMasks.includes(r.display) || r.text.split(/\s+/).some((x) => x.length >= 6 && !mine.has(x) && said.has(x))) return "the page shows another key's name or mask";
    }
    return null;
  }
  var HOP_DIALOGS = "[role=dialog], [role=alertdialog], dialog[open]";
  var HOP_PANEL = "[data-ks-panel]";
  function pageWordsPage(dlg) {
    const shown = Array.from(document.querySelectorAll(dlg)).filter((d) => d.getClientRects().length > 0);
    return {
      body: document.body?.innerText ?? "",
      dialog: shown.map((d) => d.innerText || "").join("\n")
    };
  }
  function hopControlPage(a) {
    document.querySelectorAll(`[${a.tag}]`).forEach((e) => e.removeAttribute(a.tag));
    const sq = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
    const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const scopes = Array.from(document.querySelectorAll(a.scope));
    const ROLE = "button, a[href], [role=button], [role=link], [role=menuitem], input[type=submit], input[type=button]" + (a.tabs ? ", [role=tab]" : "");
    const nameOf = (e) => sq(e.getAttribute("aria-label") || e.innerText || e.value || e.getAttribute("title") || "");
    let cands = [];
    for (const s of scopes) {
      let found = [];
      try {
        found = Array.from(s.querySelectorAll(a.h.selector ? a.h.selector : ROLE));
      } catch {
        return {
          n: 0,
          label: ""
        };
      }
      for (const e of found) if (!cands.includes(e)) cands.push(e);
    }
    if (!a.h.selector) {
      let re = null;
      if (a.h.textRe) {
        try {
          re = new RegExp(a.h.textRe, "i");
        } catch {
          return {
            n: 0,
            label: ""
          };
        }
      }
      const want = sq(a.h.text).toLowerCase();
      cands = cands.filter((e) => {
        const nm = nameOf(e);
        if (re) return re.test(nm);
        return a.loose ? nm.toLowerCase().includes(want) : nm === sq(a.h.text);
      });
    }
    cands = cands.filter((e) => shown(e) && !e.disabled);
    cands = cands.filter((e) => !cands.some((x) => x !== e && e.contains(x)));
    const vis = cands.slice(0, 8);
    if (vis.length === 1) vis[0].setAttribute(a.tag, "");
    return {
      n: vis.length,
      label: vis.length === 1 ? nameOf(vis[0]).slice(0, 80) : ""
    };
  }
  function markPanelBefore(n) {
    const B = "data-ks-pb";
    const CTL = "button, a[href], [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button]";
    document.querySelectorAll(`[${B}]`).forEach((e) => e.removeAttribute(B));
    document.querySelectorAll(`[${B}-ctls]`).forEach((e) => e.removeAttribute(`${B}-ctls`));
    for (const e of Array.from(document.querySelectorAll("body *"))) {
      if (e.getClientRects().length > 0) e.setAttribute(B, "");
    }
    const mine = document.querySelector(`[data-ks-row="${n}"]`);
    if (!mine) return false;
    const ctls = Array.from(mine.querySelectorAll(CTL)).filter((c) => c.getClientRects().length > 0);
    mine.setAttribute(`${B}-ctls`, String(ctls.length));
    return true;
  }
  function findPanel(a) {
    const B = "data-ks-pb";
    const P = "data-ks-panel";
    document.querySelectorAll(`[${P}]`).forEach((e) => e.removeAttribute(P));
    const sq = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const ours = a.ours.map(sq).filter((s) => s.length >= 4);
    const vis = (e) => e.getClientRects().length > 0;
    const CTL = "button, a[href], [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button]";
    const holdsCtl = (e) => Array.from(e.querySelectorAll(CTL)).some(vis);
    const FURNITURE = "nav, header, footer, [role=navigation], [role=tooltip], [role=status], [role=alert], [aria-live]";
    const furniture = (e) => !!e.closest(FURNITURE) || (() => {
      for (let x = e; x; x = x.parentElement) {
        if (/toast|snackbar|tooltip|notification/i.test(x.getAttribute("class") ?? "")) return true;
      }
      return false;
    })();
    const mine = document.querySelector(`[data-ks-row="${a.n}"]`);
    const DIALOG = "[role=dialog], [role=alertdialog], dialog";
    const inDialog = (e) => {
      const d = e.closest(DIALOG);
      return !!d && !(mine && d.contains(mine));
    };
    const rows = Array.from(document.querySelectorAll("[data-ks-row]"));
    const others = rows.filter((r) => r !== mine && !(mine && (r.contains(mine) || mine.contains(r))));
    const tangled = (e) => others.some((r) => r.contains(e) || e.contains(r)) || !!mine && e !== mine && e.contains(mine);
    const names = (e) => {
      const t = sq(e.innerText);
      return ours.some((w) => t.includes(w));
    };
    const text = (e) => (e.innerText || "").slice(0, 5e3);
    const done = (found, how) => {
      if (found.length === 1) found[0].setAttribute(P, "");
      return {
        count: found.length,
        how,
        text: found.length === 1 ? text(found[0]) : ""
      };
    };
    if (mine && vis(mine) && mine.hasAttribute(`${B}-ctls`)) {
      const fresh2 = Array.from(mine.querySelectorAll("*")).filter((e) => vis(e) && !e.hasAttribute(B));
      const now = Array.from(mine.querySelectorAll(CTL)).filter(vis).length;
      if (fresh2.some((e) => e.matches(CTL) || holdsCtl(e)) && now > Number(mine.getAttribute(`${B}-ctls`))) {
        return done([
          mine
        ], "row");
      }
    }
    const fresh = Array.from(document.querySelectorAll("body *")).filter((e) => vis(e) && !e.hasAttribute(B));
    const isFresh = new Set(fresh);
    const roots = fresh.filter((e) => !(e.parentElement && isFresh.has(e.parentElement)) && !furniture(e) && !inDialog(e) && !tangled(e) && !e.querySelector("[data-ks-row]") && holdsCtl(e));
    if (mine) {
      const prev = (e) => {
        const p = e.parentElement;
        if (!p) return null;
        const kids = Array.from(p.children);
        const i = kids.indexOf(e);
        return i > 0 ? kids[i - 1] : null;
      };
      const next = roots.filter((r) => {
        let x = r;
        for (let up = 0; x && up < 3; up++) {
          const before = prev(x);
          if (before && (before === mine || before.contains(mine) && !others.some((o) => before.contains(o)))) {
            return true;
          }
          x = x.parentElement;
          if (!x || others.some((o) => x.contains(o))) break;
        }
        return false;
      });
      if (next.length) return done(next, "next");
    }
    const named = Array.from(document.querySelectorAll("body *")).filter((e) => vis(e) && !furniture(e) && !inDialog(e) && !tangled(e) && !(mine && mine.contains(e)) && !e.querySelector("[data-ks-row]") && names(e));
    const leaves = named.filter((e) => !named.some((o) => o !== e && e.contains(o)));
    const boxes = [];
    for (const leaf of leaves.slice(0, 12)) {
      let el = leaf;
      for (let up = 0; up < 12; up++) {
        const p = el.parentElement;
        if (!p || p.tagName === "BODY" || p.tagName === "HTML") break;
        if (p.querySelector("[data-ks-row]") || tangled(p) || furniture(p) || inDialog(p)) break;
        el = p;
      }
      if (!holdsCtl(el)) continue;
      if (!boxes.some((b) => b === el || b.contains(el))) {
        for (let i = boxes.length - 1; i >= 0; i--) if (el.contains(boxes[i])) boxes.splice(i, 1);
        boxes.push(el);
      }
    }
    return done(boxes, boxes.length ? "named" : null);
  }
  function judgeHopPage(w, panel, row, rows, label) {
    const o = {
      label
    };
    if (!panel) return {
      why: aboutOurKey(w, row, rows, o),
      scope: w.dialog.trim() ? HOP_DIALOGS : "body"
    };
    const words = panel.count === 1 ? panel.how === "next" ? `${row.text}
  ${panel.text}` : panel.text : "";
    if (w.dialog.trim()) {
      return {
        why: aboutOurKey({
          body: `${words}
  ${w.dialog}`,
          dialog: w.dialog
        }, row, rows, o),
        scope: HOP_DIALOGS
      };
    }
    if (panel.count > 1) return {
      why: `${panel.count} panels could be our key's, not one`,
      scope: HOP_PANEL
    };
    if (panel.count === 0) return {
      why: "no panel for our key opened",
      scope: HOP_PANEL
    };
    return {
      why: aboutOurKey({
        body: words,
        dialog: ""
      }, row, rows, o),
      scope: HOP_PANEL
    };
  }

  // src/core/row_controls_page.ts
  function listControls(a) {
    const clean = (s, max = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
    document.querySelectorAll(`[${a.attr}]`).forEach((e) => e.removeAttribute(a.attr));
    const roots = Array.from(document.querySelectorAll(a.scope));
    if (!roots.length) return [];
    const vis = (e) => {
      if (e.getClientRects().length === 0) return false;
      const cs = getComputedStyle(e);
      const off = e.disabled === true || e.getAttribute("aria-disabled") === "true";
      return cs.visibility !== "hidden" && (cs.pointerEvents !== "none" || a.keepDisabled === true && off);
    };
    const CTL = "button, a[href], [role=button], [role=link], [role=menuitem], [role=menuitemradio], [aria-haspopup], summary, input[type=button], input[type=submit]" + (a.items ? ', [role=option], li, [tabindex]:not([tabindex="-1"]), [data-radix-collection-item]' : "");
    const ICON = "svg, i, img, [class*=icon i]";
    const found = [];
    for (const root of roots) {
      const pool = [
        root,
        ...Array.from(root.querySelectorAll("*"))
      ];
      for (const e of pool) {
        if (!vis(e) || found.includes(e)) continue;
        const row = e.closest("[data-ks-row]");
        if (row && roots.every((r) => r !== row && !row.contains(r))) continue;
        if (e !== root && e.matches(CTL)) found.push(e);
        else if (e === root && a.items && e.matches(CTL)) found.push(e);
        else if (e !== root && e.matches(ICON) && !e.closest(CTL.split(", ").map((c) => `${a.scope} ${c}`).join(", ")) && // a pointer the whole row has (a clickable row) says nothing about its icons
        (getComputedStyle(e).cursor === "pointer" && getComputedStyle(root).cursor !== "pointer" || e.hasAttribute("onclick") || e.hasAttribute("tabindex"))) {
          let top = e;
          while (top.parentElement && !roots.includes(top.parentElement) && getComputedStyle(top.parentElement).cursor === "pointer" && !(top.parentElement.innerText || "").trim() && !top.parentElement.matches("[data-ks-row]")) top = top.parentElement;
          if (!found.includes(top)) found.push(top);
        }
      }
    }
    const inner = found.filter((e) => !found.some((o) => o !== e && e.contains(o)));
    return inner.slice(0, 40).map((e, i) => {
      e.setAttribute(a.attr, String(i));
      const h = e;
      const by = (e.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
      const svgs = e.matches("svg") ? [
        e
      ] : Array.from(e.querySelectorAll("svg"));
      const icons = [
        e,
        ...Array.from(e.querySelectorAll("svg, i, img, use, [data-icon], [data-lucide], [class*=icon i]"))
      ];
      const iconCls = icons.map((x) => {
        const own = x === e && !/icon|lucide|tabler|(^|\s)(fa|bi|ph|ri|mdi|ti)-|codicon|octicon/i.test(x.getAttribute("class") ?? "");
        return [
          own ? "" : x.getAttribute("class") ?? "",
          x.getAttribute("data-icon") ?? "",
          x.getAttribute("data-lucide") ?? "",
          x.tagName.toLowerCase() === "use" ? x.getAttribute("href") ?? x.getAttribute("xlink:href") ?? "" : ""
        ].join(" ");
      }).join(" ");
      const circles = svgs.flatMap((s) => Array.from(s.querySelectorAll("circle")));
      const sameR = circles.length === 3 && new Set(circles.map((c) => c.getAttribute("r"))).size === 1;
      const disabled = h.disabled === true || e.getAttribute("aria-disabled") === "true";
      const pop = (e.getAttribute("aria-haspopup") ?? "").toLowerCase();
      return {
        i,
        tag: e.tagName.toLowerCase(),
        role: e.getAttribute("role") ?? "",
        text: clean(h.innerText || h.value || ""),
        aria: clean(e.getAttribute("aria-label") || by),
        title: clean(e.getAttribute("title") || e.querySelector("[title]")?.getAttribute("title")),
        svgTitle: clean(svgs.map((s) => s.querySelector("title")?.textContent ?? "").join(" ")),
        alt: clean(e.getAttribute("alt") || e.querySelector("img[alt]")?.getAttribute("alt")),
        tip: clean(e.getAttribute("data-tooltip") || e.getAttribute("data-tip") || e.getAttribute("data-tooltip-content") || e.getAttribute("data-original-title") || e.querySelector("[aria-label]")?.getAttribute("aria-label")),
        testid: clean(e.getAttribute("data-testid") || e.getAttribute("data-test-id") || e.getAttribute("data-test"), 60),
        iconCls: clean(iconCls, 200),
        paths: svgs.flatMap((s) => Array.from(s.querySelectorAll("path"))).slice(0, 6).map((p) => (p.getAttribute("d") ?? "").slice(0, 60)),
        dots: sameR ? 3 : circles.length,
        haspopup: pop === "true" || pop === "menu",
        disabled
      };
    });
  }
  function markBefore(n) {
    const A = "data-ks-auto-shown";
    document.querySelectorAll(`[${A}]`).forEach((e) => e.removeAttribute(A));
    document.querySelectorAll("[data-ks-auto-ours]").forEach((e) => e.removeAttribute("data-ks-auto-ours"));
    for (const e of Array.from(document.querySelectorAll("body *"))) {
      const drawn = e.getClientRects().length > 0 && e.checkVisibility?.({
        opacityProperty: true,
        visibilityProperty: true
      }) !== false;
      if (drawn) e.setAttribute(A, "");
    }
    const row = document.querySelector(`[data-ks-row="${n}"]`);
    row?.setAttribute("data-ks-auto-ours", `${row.tagName}|${row.getAttribute("class") ?? ""}`);
    return !!row;
  }
  function openedLayer(a) {
    const A = "data-ks-auto-shown";
    for (const t of [
      "data-ks-lay-root",
      "data-ks-lay-field",
      "data-ks-lay-box"
    ]) {
      document.querySelectorAll(`[${t}]`).forEach((e) => e.removeAttribute(t));
    }
    const sq = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const ours = a.ours.map(sq).filter((s) => s.length >= 4);
    const vis = (e) => e.getClientRects().length > 0 && e.checkVisibility?.({
      opacityProperty: true,
      visibilityProperty: true
    }) !== false;
    const mine = document.querySelector("[data-ks-auto-ours]");
    const sig = mine?.getAttribute("data-ks-auto-ours") ?? "";
    const isOurs = (e) => ours.some((w) => sq(e.innerText).includes(w));
    const fresh = Array.from(document.querySelectorAll("body *")).filter((e) => vis(e) && !e.hasAttribute(A));
    const isFresh = new Set(fresh);
    let roots = fresh.filter((e) => !e.parentElement || !isFresh.has(e.parentElement));
    const DIALOG = "[role=dialog], [role=alertdialog], dialog[open], mat-dialog-container, [aria-modal=true]";
    roots = roots.filter((e) => {
      if (e.matches("script, style, [role=tooltip], [role=status], [role=alert], [aria-live=polite], [aria-live=assertive]")) {
        return false;
      }
      if (e.closest("[role=tooltip], [role=status], [role=alert], [aria-live=polite], [aria-live=assertive]")) {
        return false;
      }
      if (e.querySelector("[role=tooltip]") && !e.querySelector("button, a[href], input, textarea, [role=menuitem], [role=button]")) {
        return false;
      }
      if (mine && mine.contains(e)) return true;
      const row = e.closest("tr, [role=row], [data-ks-row]") ?? (e.matches("tr, [role=row]") || `${e.tagName}|${e.getAttribute("class") ?? ""}` === sig ? e : null);
      if (row && !row.closest(DIALOG) && !row.matches("[role=menu] *, [role=listbox] *")) {
        return row === mine || isOurs(row);
      }
      if (e.querySelector("[data-ks-row], tbody > tr") && !e.matches(DIALOG) && !e.querySelector(DIALOG)) return false;
      return true;
    });
    roots.forEach((e) => e.setAttribute("data-ks-lay-root", ""));
    const within = (sel) => roots.flatMap((r) => [
      ...r.matches(sel) ? [
        r
      ] : [],
      ...Array.from(r.querySelectorAll(sel))
    ]).filter(vis);
    const dialog = roots.some((r) => r.matches(DIALOG) || !!r.querySelector(DIALOG) || !!r.closest(DIALOG)) || roots.some((r) => /modal|dialog/i.test(r.getAttribute("class") ?? ""));
    const menu = within("[role=menu], [role=menuitem], [role=menuitemradio], [role=listbox]").length > 0;
    const text = roots.map((r) => r.innerText || "").join("\n").slice(0, 3e3);
    const TEXT_IN = "textarea, input:not([type]), input[type=text], input[type=input], input[type=''], input[type=search]";
    const fields = within(TEXT_IN).filter((f) => !f.disabled && !f.readOnly);
    if (fields.length === 1) fields[0].setAttribute("data-ks-lay-field", "");
    const boxes = within("input[type=checkbox], [role=checkbox]").slice(0, 4).map((b, i) => {
      b.setAttribute("data-ks-lay-box", String(i));
      const id = b.getAttribute("id");
      const lab = b.closest("label") ?? (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null);
      const by = (b.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((x) => document.getElementById(x)?.textContent ?? "").join(" ");
      const label = (lab?.innerText || b.getAttribute("aria-label") || by || b.parentElement?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200);
      const checked = b.checked === true || b.getAttribute("aria-checked") === "true";
      return {
        i,
        label,
        checked
      };
    });
    const emphasised = within("code, kbd, strong, b, em, mark, [class*=mono i], [class*=code i]").map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()).filter((t) => t && t.length <= 60).slice(0, 8);
    let otherKey = null;
    if (mine && text.trim()) {
      const lines = (e) => (e.innerText || "").split(/[\n\t]+/).map((x) => x.trim()).filter(Boolean);
      const mineText = mine.innerText || "";
      const others = Array.from(document.querySelectorAll("[data-ks-row]")).filter((r) => {
        if (r === mine || r.contains(mine) || mine.contains(r) || roots.some((x) => x.contains(r))) return false;
        if (r.closest("nav, header, footer, aside, [role=menu], [role=navigation]")) return false;
        const link = r.querySelectorAll("a[href]");
        return !(r.tagName === "LI" && r.parentElement !== mine.parentElement && link.length === 1 && !r.querySelector("button, [role=button], input") && lines(r).join(" ") === lines(link[0]).join(" "));
      });
      const whole = (name) => new RegExp(`(^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w-]|$)`).test(text);
      for (const r of others) {
        const name = lines(r)[0] ?? "";
        if (name.length < 4 || mineText.includes(name)) continue;
        if (/^(api ?)?(keys?|tokens?|default|name|delete|revoke|remove|active|never|created)$/i.test(name)) continue;
        if (whole(name)) otherKey = "name";
      }
      const ends = (m) => {
        const [x, y] = m.split(/[•*…·.]{3,}/);
        return [
          (x ?? "").slice(0, 4),
          (y ?? "").slice(-4)
        ].filter(Boolean);
      };
      for (const m of text.match(/[\w-]*(?:[•*…·]{3,}|\.{3,})[\w-]+/g) ?? []) {
        const e = ends(m);
        if (!e.length || e.every((f) => mineText.includes(f))) continue;
        if (others.some((r) => e.every((f) => (r.innerText || "").includes(f)))) otherKey = otherKey ?? "mask";
      }
    }
    return {
      gone: !mine || !mine.isConnected || !vis(mine),
      open: roots.length > 0,
      dialog,
      menu,
      inRow: roots.length > 0 && !!mine && roots.every((r) => mine.contains(r) || r !== mine && isOurs(r) && !r.matches(DIALOG)),
      text,
      emphasised,
      fields: fields.length,
      placeholder: fields.length === 1 ? fields[0].getAttribute("placeholder") ?? null : null,
      boxes,
      otherKey
    };
  }
  function pageLook(a) {
    const sq = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const shown = (e) => e.getClientRects().length > 0;
    const text = document.body?.innerText ?? "";
    const loading = /\bloading\b/i.test(text) || Array.from(document.querySelectorAll("[aria-busy=true], [role=progressbar], [class*=spinner i], [class*=skeleton i]:not(button):not(a[href]):not([role=button]), [class*=loading i]")).some(shown);
    const root = document.querySelector("main, [role=main]") ?? document.body;
    const rootText = (root?.innerText ?? "").toLowerCase();
    const error = /\b(error|failed|something went wrong|try again|unable to|couldn['’]t|could not)\b/.test(rootText);
    const all = sq(text);
    const drawn = a.ours.map(sq).filter((w) => w.length >= 4).some((w) => all.includes(w));
    const out = (e) => !!e.closest("nav, header, footer, aside, [role=navigation], [role=banner]");
    const inside = (sel) => root ? Array.from(root.querySelectorAll(sel)).filter((e) => shown(e) && !out(e)) : [];
    const tables = inside("table, [role=table], [role=grid]");
    let shapeEmpty = false;
    if (tables.length) {
      shapeEmpty = tables.every((t) => {
        const heads = t.querySelectorAll("th, [role=columnheader]").length;
        const data = Array.from(t.querySelectorAll("tr, [role=row]")).filter((r) => !r.querySelector("th, [role=columnheader]") && !r.closest("thead")).filter((r) => r.querySelectorAll("td, [role=cell], [role=gridcell]").length > 1);
        return heads >= 2 && data.length === 0;
      });
    } else if (!inside("[role=row], [role=listitem], li").length) {
      shapeEmpty = inside("button, a[href], [role=button]").some((b) => /^\+?\s*(create|add|new|generate)\b/i.test((b.innerText ?? "").trim()));
    }
    return {
      loading,
      error,
      password: Array.from(document.querySelectorAll("input[type=password]")).some(shown),
      drawn,
      text: text.slice(0, 2e4),
      shapeEmpty
    };
  }

  // src/core/icon_shapes.ts
  var CLASS_WORDS = [
    [
      /\b(trash|bin|delete|remove|revoke|rubbish|garbage)\b/,
      "delete"
    ],
    [
      /\b(more|ellipsis|dots|kebab|meatball|three dots?|dots three|overflow|menu|ellipsis [vh]|more (vertical|horizontal|vert|horiz))\b/,
      "menu"
    ],
    [
      /\b(copy|clipboard|duplicate|eye|eye off|eye slash|show|hide|visibility|pencil|pen|edit|rename|external link|link|open|download|info|help|question|refresh|rotate|sync|regenerate|reload|reset|chevron|caret|arrow|check|star|lock|unlock|settings|cog|gear|sort|filter|search|plus|add)\b/,
      "other"
    ]
  ];
  var PATH_STARTS = [
    // lucide trash / trash-2
    [
      "m36h18",
      "delete"
    ],
    [
      "m196v14",
      "delete"
    ],
    [
      "m86v4",
      "delete"
    ],
    [
      "m1011v6",
      "delete"
    ],
    // heroicons trash (24 outline, 20 and 16 solid)
    [
      "m14.749-.3469m-4.7880l9.269",
      "delete"
    ],
    [
      "m8.752a2.752.75000-2.752.75v.443",
      "delete"
    ],
    [
      "m53.25v4h2.75a.75.750010",
      "delete"
    ],
    // material delete, delete_outline
    [
      "m619c01.1.92",
      "delete"
    ],
    [
      "m619c01.1.9222h8",
      "delete"
    ],
    [
      "m169v10h8v9",
      "delete"
    ],
    // radix TrashIcon
    [
      "m5.51c5.2238615",
      "delete"
    ],
    // tabler trash
    [
      "m47l160",
      "delete"
    ],
    [
      "m47h16",
      "delete"
    ],
    // font awesome trash / trash-can (viewBox 448)
    [
      "m135.217.7l12832",
      "delete"
    ],
    [
      "m135.217.7c140.86.7",
      "delete"
    ],
    // material more_vert, more_horiz
    [
      "m128c1.102-.92-2",
      "menu"
    ],
    [
      "m610c-1.10-2.9-22",
      "menu"
    ],
    // heroicons ellipsis-vertical / horizontal
    [
      "m126.75a.75.7501",
      "menu"
    ],
    [
      "m6.7512a.75.7501",
      "menu"
    ],
    // radix DotsHorizontal / DotsVertical
    [
      "m3.6257.5c3.6258.12132",
      "menu"
    ],
    [
      "m8.6252.5c8.6253.12132",
      "menu"
    ],
    // material content_copy; lucide copy
    [
      "m161h4c-1.10-2.9-22",
      "other"
    ],
    [
      "m416c-1.10-2-.9-2-2",
      "other"
    ]
  ];
  var squeeze = (d) => String(d ?? "").toLowerCase().replace(/[\s,]+/g, "");
  var wordsOf = (s) => String(s ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function iconByClass(cls) {
    const w = wordsOf(cls);
    if (!w) return null;
    for (const [re, kind] of CLASS_WORDS) if (re.test(w)) return kind;
    return null;
  }
  function iconByShape(shape) {
    if (!shape) return null;
    if (shape.dots === 3) return "menu";
    for (const d of shape.paths ?? []) {
      const s = squeeze(d);
      if (!s) continue;
      for (const [start, kind] of PATH_STARTS) if (s.startsWith(start)) return kind;
    }
    return null;
  }

  // src/core/rowfind.ts
  function norm(s) {
    return String(s ?? "").normalize("NFKC").replace(/[\p{Cf}]/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
  }
  function randPart(name) {
    const m = /^ks([-_])([a-z0-9]{4})(?:[-_]|$)/.exec(norm(name));
    return m && /[a-z]/.test(m[2]) && /\d/.test(m[2]) ? `ks${m[1]}${m[2]}` : null;
  }

  // src/core/revoke_auto_pick.ts
  var DELETE = /(?<![\p{L}\p{N}])(delete|deletes|revoke|revokes|remove|removes|trash|bin|destroy|erase)(?![\p{L}\p{N}])/u;
  var NOT_DELETE = /(?<![\p{L}\p{N}])(regenerate|rotate|roll|reset|renew|refresh|restore|recover|undo|undelete)(?![\p{L}\p{N}])/u;
  var NOT_A_KEY = /(?<![\p{L}\p{N}])(account|profile|project|organi[sz]ation|workspace|team|member|user|webhook|app|application|database|service|environment)(?![\p{L}\p{N}])/u;
  var MANY = /(?<![\p{L}\p{N}])(all|selected|selection|every|everything|bulk|multiple|checked)(?![\p{L}\p{N}])/u;
  var MENU = /(?<![\p{L}\p{N}])(more|actions?|options?|menu|ellipsis|kebab|meatballs?|dots?|three ?dots?|overflow)(?![\p{L}\p{N}])/u;
  var CANCEL = /^(cancel|close|back|go back|no|nope|keep|dismiss|never ?mind|not now|abort|don['’]?t)(?![\p{L}\p{N}])/u;
  var CONFIRM = /^(confirm|yes|ok|okay|continue|proceed|i understand|understood|got it|sure|i['’]?m sure|submit)(?![\p{L}\p{N}])/u;
  var KNOWN_OTHER = /(?<![\p{L}\p{N}])(copy|copied|clipboard|show|hide|reveal|view|edit|rename|open|details?|duplicate|download|expand|collapse|select)(?![\p{L}\p{N}])/u;
  var NOT_MENU = /(?<![\p{L}\p{N}])(copy|clipboard|show|hide|reveal|edit|rename|duplicate|download)(?![\p{L}\p{N}])/u;
  var esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  var plain = (s) => norm(String(s ?? "").replace(/([a-z])([A-Z])/g, "$1 $2")).replace(/[^\p{L}\p{N}'’]+/gu, " ").trim();
  function withoutOurs(name, label) {
    let t = norm(name);
    const l = norm(label ?? "");
    if (l) t = t.split(l).join(" ");
    const rand = label ? randPart(label) : null;
    if (rand) t = t.replace(new RegExp(`${esc(rand)}[\\p{L}\\p{N}_-]*`, "gu"), " ");
    return t.replace(/[\p{L}\p{N}_-]*(?:[•*·●]{2,}|…|\.{3,})[\p{L}\p{N}_-]*/gu, " ").replace(/[a-z0-9_-]{24,}/g, " ");
  }
  function wordKind(said, o) {
    const t = plain(said);
    if (!t) return null;
    if (CANCEL.test(t)) return "cancel";
    const own = (o.words ?? []).map(plain).filter(Boolean);
    const del = DELETE.test(t) || own.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, "u").test(t));
    if (del && !NOT_DELETE.test(t)) {
      if (revokesMany(said) || revokesMany(t) || MANY.test(t)) return "bulk";
      if (NOT_A_KEY.test(t)) return "other";
      return "delete";
    }
    if (NOT_DELETE.test(t)) return "other";
    if (CONFIRM.test(t)) return "confirm";
    if (MENU.test(t) && !NOT_MENU.test(t)) return "menu";
    return null;
  }
  function classify(c, o = {}) {
    const said = [
      c.text,
      c.aria,
      c.title,
      c.svgTitle,
      c.alt,
      c.tip
    ].map((s) => String(s ?? "").trim()).find(Boolean) ?? "";
    if (said) {
      const sources = [
        c.text,
        c.aria,
        c.title,
        c.svgTitle,
        c.alt,
        c.tip
      ].map((s) => withoutOurs(String(s ?? ""), o.label)).filter((s) => plain(s));
      if (!sources.length) return {
        kind: "other",
        name: "(the key)"
      };
      const name = plain(sources[0]).slice(0, 40);
      for (const s of sources) {
        const k = wordKind(s, o);
        if (k) return {
          kind: k,
          name
        };
      }
      return {
        kind: c.haspopup && !NOT_MENU.test(plain(sources[0])) ? "menu" : "other",
        name
      };
    }
    const id = wordKind(String(c.testid ?? ""), o);
    if (id) return {
      kind: id,
      name: `(test id) ${plain(c.testid).slice(0, 30)}`
    };
    if (KNOWN_OTHER.test(plain(c.testid))) return {
      kind: "other",
      name: `(test id) ${plain(c.testid).slice(0, 30)}`
    };
    const byClass = iconByClass(c.iconCls ?? "");
    if (byClass) return {
      kind: byClass,
      name: `(icon) ${byClass}`
    };
    const byShape = iconByShape({
      paths: c.paths,
      dots: c.dots
    });
    if (byShape) return {
      kind: byShape,
      name: `(icon shape) ${byShape}`
    };
    if (c.haspopup) return {
      kind: "menu",
      name: "(opens a menu)"
    };
    return {
      kind: "none",
      name: "(no name)"
    };
  }
  function pickRowControl(ctls, o = {}) {
    const read = ctls.filter((c) => !c.disabled).map((c) => ({
      c,
      ...classify(c, o)
    }));
    const names = read.map((r) => r.name);
    const of2 = (k) => read.filter((r) => r.kind === k);
    for (const [kind, tier] of [
      [
        "delete",
        "delete"
      ],
      [
        "menu",
        "menu"
      ],
      [
        "none",
        "opener"
      ]
    ]) {
      const hit = of2(kind);
      if (hit.length === 1) return {
        pick: hit[0].c.i,
        tier,
        names
      };
      if (hit.length > 1) return {
        stop: "two-controls",
        names
      };
    }
    return {
      stop: "opener-not-found",
      names
    };
  }
  var PLAIN_DELETE = /^delete(?: (?:this )?(?:token|key|api key|access token|personal access token))?$/;
  var PLAIN_REVOKE = /^revoke(?: (?:this )?(?:token|key|api key|access token|personal access token))?$/;
  function oneDeleteOverRevoke(read, o) {
    const del = read.filter((r) => r.kind === "delete");
    if (del.length < 2) return -1;
    if (read.some((r) => r.kind === "bulk" || NOT_DELETE.test(plain(r.name)))) return -1;
    const said = del.map((r) => plain(withoutOurs(r.name, o.label)));
    const plainDel = said.flatMap((t, i) => PLAIN_DELETE.test(t) ? [
      i
    ] : []);
    if (plainDel.length !== 1) return -1;
    return said.every((t, i) => i === plainDel[0] || PLAIN_REVOKE.test(t)) ? plainDel[0] : -1;
  }
  function pickMenuItem(items, o = {}) {
    const read = items.filter((c) => !c.disabled).map((c) => ({
      c,
      ...classify(c, o)
    }));
    const names = read.map((r) => r.name);
    const del = read.filter((r) => r.kind === "delete");
    if (del.length === 1) return {
      pick: del[0].c.i,
      names
    };
    const odr = oneDeleteOverRevoke(read, o);
    if (odr >= 0) return {
      pick: del[odr].c.i,
      names
    };
    return {
      stop: del.length ? "two-controls" : "menu-item-not-found",
      names
    };
  }
  function pickConfirm(btns, o) {
    const read = btns.map((c) => ({
      c,
      ...classify(c, o)
    }));
    const names = read.map((r) => r.name);
    const del = read.filter((r) => r.kind === "delete");
    if (del.length === 1) return {
      pick: del[0].c.i,
      disabled: !!del[0].c.disabled,
      names
    };
    if (del.length > 1) return {
      stop: "two-confirms",
      names
    };
    const yes = read.filter((r) => r.kind === "confirm");
    if (yes.length === 1 && o.aboutDelete) return {
      pick: yes[0].c.i,
      disabled: !!yes[0].c.disabled,
      names
    };
    return {
      stop: yes.length > 1 ? "two-confirms" : "confirm-not-found",
      names
    };
  }
  function saysDelete(text, o = {}) {
    const t = plain(text);
    if (DELETE.test(t)) return true;
    return (o.words ?? []).map(plain).filter(Boolean).some((w) => t.includes(w));
  }
  var LETTERS = /^(?=.{1,40}$)[A-Za-z]+(?: [A-Za-z]+){0,5}$/;
  function typedWord(layer, label, recipeWord) {
    if (recipeWord) return recipeWord;
    const name = String(label ?? "").trim();
    const text = String(layer.text ?? "").replace(/\s+/g, " ");
    const found = [];
    const ask = /\b(?:type|typing|enter|entering|write|input)\b/i;
    for (const m of text.matchAll(/\b(?:type|typing|enter|entering|write|input)\s+(?:in\s+)?(?:the\s+(?:word|phrase|text|following)\s*:?\s*)?["“'‘`]([^"”'’`]{1,60})["”'’`]/gi)) found.push(m[1].trim());
    for (const m of text.matchAll(/\b(?:[Tt]ype|[Tt]yping|[Ee]nter|[Ww]rite)\s+(?:the\s+word\s+)?([A-Z]{3,20})\b/g)) {
      found.push(m[1]);
    }
    if (ask.test(text)) {
      for (const e of layer.emphasised ?? []) found.push(String(e ?? "").trim());
    }
    if (layer.placeholder) found.push(String(layer.placeholder).trim());
    const tid = text.match(/\b(?:type|enter)\s+([A-Za-z0-9]{6,40})\s+(?:to|below|in|here)\b/i)?.[1];
    if (tid && /[A-Za-z]/.test(tid) && !/^(delete|confirm|remove|revoke)$/i.test(tid) && norm(tid) !== norm(name) && (layer.emphasised ?? []).some((e) => String(e ?? "").trim() === tid)) return tid;
    if (name && found.some((f) => norm(f) === norm(name))) return name;
    const word = found.find((f) => LETTERS.test(f) && !/^(name|key name|api key|key|token|here)$/i.test(f));
    if (word) return word;
    return name || null;
  }
  function isUnderstandBox(labelText) {
    const t = plain(labelText);
    return /\b(understand|understood|acknowledge|aware|confirm|sure|cannot be undone|can't be undone|irreversible|permanent(ly)?)\b/.test(t) && !/\b(all|other|every|any other) ((api|access) )?(keys|tokens|secrets)\b/.test(t);
  }
  var NAMED_METHOD_FIELDS = [
    "rowButton",
    "rowButtonSelector",
    "menuItem",
    "confirmButton",
    "confirm",
    "rowOpen",
    "after",
    "panel",
    "mode",
    "confirmPageText",
    "inlineConfirm",
    "overlayConfirm",
    "expire",
    "goneStatus",
    "listSelector"
  ];
  var AUTO_SENTENCE = {
    "list-not-loaded": "the key list did not load",
    "row-not-seen": "the key is on the site's list but its row did not draw",
    "opener-not-found": "our key's row has no control that deletes it",
    "two-controls": "two controls in our key's row could be the delete, not one",
    "menu-item-not-found": "the row's menu holds no single delete item",
    "confirm-not-found": "no confirm could be pressed in what opened",
    "two-confirms": "two buttons in what opened could be the confirm, not one",
    "another-keys-row": "the confirm names another key that is on the list",
    "still-there": "the row is still on the keys list after the confirm",
    "native-prompt": "a native prompt that is not a delete question was cancelled",
    "row-not-pinned": "the key's row changed before the click",
    "off-domain": "the page left the recipe's domains",
    refused: "the recipe is not well formed for method auto",
    other: "the revoke did not finish"
  };

  // src/core/recipe/parts.ts
  var PART_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{7,127}$/;
  var str = (v) => typeof v === "string" && v.length > 0;
  function hasKeyParts(recipe) {
    const r = recipe;
    return !!r && typeof r === "object" && r.keyParts !== void 0 && r.keyParts !== null;
  }
  function keyPartsOf(recipe) {
    if (!hasKeyParts(recipe) || keyPartsShapeProblem(recipe)) return null;
    const [id, secret] = recipe.keyParts;
    return {
      id: {
        envVar: id.envVar,
        ...str(id.selector) ? {
          selector: id.selector
        } : {},
        ...str(id.near) ? {
          near: id.near
        } : {},
        ...str(id.match) ? {
          match: id.match
        } : {},
        ...id.shownBefore === true ? {
          shownBefore: true
        } : {}
      },
      secret: {
        envVar: secret.envVar
      }
    };
  }
  function keyPartsShapeProblem(recipe) {
    const r = recipe;
    const kp = r?.keyParts;
    if (!Array.isArray(kp) || kp.length !== 2 || !kp.every((p) => p && typeof p === "object" && !Array.isArray(p))) {
      return "keyParts: exactly two parts, the id and then the secret";
    }
    const [id, secret] = kp;
    if (id.name !== "id" || secret.name !== "secret") {
      return 'keyParts: the parts are named "id" and "secret", in that order';
    }
    if (!str(id.envVar) || !str(secret.envVar)) return "keyParts: each part names its envVar";
    if (id.envVar === secret.envVar) return "keyParts: the two parts need different envVar names";
    if (secret.envVar !== r.envVar) return "keyParts: the secret part's envVar is the recipe's envVar";
    if (str(id.selector) === str(id.near)) {
      return "keyParts: the id part is found by `selector` or by `near` (one of them)";
    }
    if (id.match !== void 0 && !str(id.match)) return "keyParts: match is a regex";
    return null;
  }
  var BASE64_SECRET_RE = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[+/=])[A-Za-z0-9][A-Za-z0-9+/_.-]{22,1022}={0,2}$/;
  var base64SecretOk = (v) => typeof v === "string" && BASE64_SECRET_RE.test(v);
  function partValueOk(v, match) {
    if (typeof v !== "string" || !PART_VALUE_RE.test(v)) return false;
    if (!match) return true;
    try {
      return new RegExp(`^(?:${match})$`).test(v);
    } catch {
      return false;
    }
  }

  // src/core/parts_page.ts
  function idPartPage(a) {
    const shown = (e) => typeof e.checkVisibility === "function" ? e.checkVisibility() : e.getClientRects().length > 0;
    const valueOf = (e) => String(e.value ?? "").trim() || String(e.innerText ?? "").trim();
    const values = [];
    if (a.selector) {
      let els = [];
      try {
        els = Array.from(document.querySelectorAll(a.selector));
      } catch (_) {
        return {
          values,
          text: ""
        };
      }
      for (const el of els) if (shown(el) && valueOf(el)) values.push(valueOf(el));
      return {
        values,
        text: ""
      };
    }
    const want = a.near.toLowerCase().replace(/\s+/g, " ").trim();
    const fields = Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=password]), textarea"));
    for (const el of fields) {
      if (!shown(el)) continue;
      const f = el;
      const by = (f.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "");
      const words = [
        f.getAttribute("aria-label"),
        f.getAttribute("placeholder"),
        f.getAttribute("name"),
        f.id,
        ...Array.from(f.labels ?? []).map((l) => l.textContent),
        ...by
      ].map((w) => String(w ?? "")).join(" ").toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
      if (words.includes(want) && f.value.trim()) values.push(f.value.trim());
    }
    return {
      values,
      text: values.length ? "" : document.body?.innerText ?? ""
    };
  }
  function pickIdPart(got, part, not) {
    const before = not instanceof Set ? not : new Set(Array.isArray(not) ? not : []);
    const fresh = (v) => !before.has(v);
    const values = Array.isArray(got?.values) ? got.values : [];
    const found = new Set(values.filter((v) => partValueOk(v, part.match) && fresh(v)));
    const text = typeof got?.text === "string" ? got.text : "";
    if (!found.size && part.near && text) {
      const esc3 = part.near.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      const re = new RegExp(`${esc3}[\\s:=\\-]{0,12}([A-Za-z0-9][A-Za-z0-9_.-]{7,127})(?![A-Za-z0-9_.-])`, "gi");
      for (const m of text.matchAll(re)) if (partValueOk(m[1], part.match) && fresh(m[1])) found.add(m[1]);
    }
    return found.size === 1 ? [
      ...found
    ][0] : null;
  }
  function idTokensPage() {
    const out = [
      document.body?.innerText ?? ""
    ];
    for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=password]),textarea"))) {
      out.push(el.value || "");
    }
    return out.join("\n");
  }
  function idTokensOf(text) {
    return [
      ...new Set(String(text ?? "").match(/[A-Za-z0-9][A-Za-z0-9_.-]{7,127}/g) ?? [])
    ];
  }
  function wholeChunksPage() {
    const out = [];
    for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]),textarea"))) {
      out.push((el.value || "").trim());
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement?.closest("script, style, noscript, template")) continue;
      out.push((n.nodeValue || "").trim());
    }
    return out.filter((s) => s.length >= 24 && s.length <= 1100 && !/\s/.test(s));
  }
  var KEYISH = /[A-Za-z0-9][A-Za-z0-9_\-.]{19,}/g;
  function wholeSecretsOf(chunks, before) {
    const b = before instanceof Set ? before : new Set(before);
    return [
      ...new Set(Array.isArray(chunks) ? chunks : [])
    ].filter((c) => base64SecretOk(c) && !c.includes("...") && !(c.match(KEYISH) ?? []).some((piece) => b.has(piece)));
  }
  function pickTwoPartSecret(candidates, idPart) {
    const all = [
      ...new Set(candidates.filter((k) => typeof k === "string" && !!k))
    ].filter((k) => k !== idPart);
    const uniq = all.filter((k) => !all.some((o) => o !== k && o.includes(k)));
    return uniq.length === 1 ? uniq[0] : null;
  }
  function partsPairOk(key, idPart) {
    return !!key && !!idPart && idPart !== key && !key.includes(idPart);
  }

  // src/core/checkvars.ts
  var SAFE = /^[A-Za-z0-9_-]{4,64}$/;
  var esc2 = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function readNear(text, near, match) {
    let all;
    try {
      all = [
        ...text.matchAll(new RegExp(`${esc2(near)}[\\s:=\\-]{0,12}([A-Za-z0-9][A-Za-z0-9_-]{3,63})(?![A-Za-z0-9_-])`, "gi"))
      ];
    } catch {
      return null;
    }
    for (const m of all) {
      const v = m[1] ?? null;
      if (!v || !SAFE.test(v)) continue;
      if (match) {
        try {
          if (new RegExp(`^(?:${match})$`).test(v)) return v;
        } catch {
          return null;
        }
      } else if (/\d/.test(v)) return v;
    }
    return null;
  }
  function readFromUrl(url, match) {
    try {
      const v = new RegExp(match).exec(url)?.[1] ?? null;
      return v && SAFE.test(v) ? v : null;
    } catch {
      return null;
    }
  }
  function readCheckVars(text, vars, url = "") {
    const out = {};
    for (const [n, d] of Object.entries(vars)) {
      const v = d.from === "url" ? readFromUrl(url, d.match ?? "") : readNear(text, d.near ?? "", d.match);
      if (v) out[n] = v;
    }
    return Object.keys(out).length ? out : null;
  }
  function checkVarsFromRecipe(v) {
    if (!v || typeof v !== "object") return null;
    const out = {};
    for (const [n, d] of Object.entries(v)) {
      const match = typeof d?.match === "string" && d.match ? d.match : void 0;
      if (d?.from === "page" && typeof d.near === "string" && d.near) {
        out[n] = {
          from: "page",
          near: d.near,
          ...match ? {
            match
          } : {}
        };
      } else if (d?.from === "url" && match) out[n] = {
        from: "url",
        match
      };
    }
    return Object.keys(out).length ? out : null;
  }

  // src/core/pyurl.ts
  function baseDomain(host) {
    const parts = host.toLowerCase().split(".");
    const n = parts.length >= 3 && parts[parts.length - 1].length === 2 && [
      "co",
      "com",
      "net",
      "org",
      "ac",
      "gov",
      "edu"
    ].includes(parts[parts.length - 2]) ? 3 : 2;
    return parts.slice(-n).join(".");
  }

  // src/core/facts.ts
  var EVENTS = [
    "minted",
    "discovered",
    "imported",
    "pasted",
    "adopted",
    "delivered",
    "state changed",
    "expiring",
    "row confirmed",
    "rotated",
    "revoked",
    "revoke proof",
    "label renamed",
    // agent sign-in (src/core/signin.ts)
    "signin",
    "account",
    "terms accepted",
    "consent accepted",
    // approvals a setting gave instead of a person (docs/settings.md)
    "mint approved by setting",
    "revoke approved by setting",
    // the yes that stood in for the popup with no extension to ask in (docs/invariants.md "Human in the loop"): typed at
    // the CLI's terminal, or --yes with no terminal (the user, or the agent the user is driving; never called a person)
    "mint approved at the terminal",
    "mint approved by --yes",
    "revoke approved at the terminal",
    "revoke approved by --yes",
    // the similarity rule (docs/invariants.md "Revoke", 2026-12-18): a score and signal names, never a key
    "revoke row chosen",
    "revoke row not chosen",
    "match scored by similarity"
  ];
  var EVENTS_LONGEST = EVENTS.map((k, i) => [
    k,
    i
  ]).sort((a, b) => b[0].length - a[0].length || a[1] - b[1]).map(([k]) => k);

  // src/core/signin.ts
  var SENDER_DOMAIN_RE = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

  // src/core/recipe/email_confirm.ts
  var EMAIL_CONFIRM_KEYS = /* @__PURE__ */ new Set([
    "from",
    "kind",
    "subjectRe",
    "since",
    "button",
    "note"
  ]);
  var EMAIL_CONFIRM_SINCE_MIN = 10;
  var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  var isStr = (v) => typeof v === "string";
  function subjectPattern(src) {
    if (!isStr(src) || src.length < 2 || src.length > 100 || !src.startsWith("^")) return null;
    if (/\(\?(?!:)/.test(src) || /\\[1-9]|\\k</.test(src) || /(?<!\\)[{}]/.test(src)) return null;
    try {
      return new RegExp(src, "i");
    } catch {
      return null;
    }
  }
  function subjectOk(subjectRe, subject) {
    if (subjectRe === void 0 || subjectRe === null) return true;
    const re = subjectPattern(subjectRe);
    return !!re && isStr(subject) && re.test(subject.slice(0, 300));
  }
  function emailConfirmProblems(v, r) {
    const E = [];
    const p = "revoke.emailConfirm";
    if (!isObj(v)) return [
      `${p}: must be an object ({from, kind})`
    ];
    for (const k of Object.keys(v).filter((k2) => !EMAIL_CONFIRM_KEYS.has(k2)).sort()) E.push(`${p}: unknown field '${k}'`);
    const domains = Array.isArray(r?.domains) ? r.domains.filter(isStr) : [];
    if (!isStr(v.from) || !SENDER_DOMAIN_RE.test(v.from)) {
      E.push(`${p}.from: the sender's domain (lowercase, like example.com; never an address)`);
    } else if (!domains.some((d) => baseDomain(d) === baseDomain(v.from))) {
      E.push(`${p}.from: must be on the recipe's own domains (mail from anywhere else is never read)`);
    }
    if (v.kind !== "link" && v.kind !== "code") E.push(`${p}.kind: "link" or "code"`);
    if (v.subjectRe !== void 0 && v.subjectRe !== null && !subjectPattern(v.subjectRe)) {
      E.push(`${p}.subjectRe: a pattern of 2-100 characters anchored with ^ (only (?:...) groups, no {} quantifiers)`);
    }
    if (v.since !== void 0 && v.since !== "press") E.push(`${p}.since: only "press" (or leave it out)`);
    if (v.button !== void 0 && v.button !== null) {
      if (!isStr(v.button) || !v.button.trim() || v.button.length > 80) {
        E.push(`${p}.button: one button's label (max 80)`);
      } else if (revokesMany(v.button)) {
        E.push(`${p}.button: '${v.button}' revokes or deletes more than one key; a revoke is one key's own row`);
      }
    } else if (v.kind === "code") {
      E.push(`${p}.button: required with kind code (the button pressed once after the code is typed)`);
    }
    if (v.note !== void 0 && !isStr(v.note)) E.push(`${p}.note: a string`);
    const rv = isObj(r?.revoke) ? r.revoke : {};
    if (rv.expire !== void 0 && rv.expire !== null) E.push(`${p}: not with revoke.expire`);
    return E;
  }
  function cleanEmailConfirm(v, domains) {
    if (!isObj(v) || emailConfirmProblems(v, {
      domains
    }).length) return null;
    return {
      from: v.from,
      kind: v.kind,
      ...isStr(v.subjectRe) ? {
        subjectRe: v.subjectRe
      } : {},
      ...isStr(v.button) ? {
        button: v.button
      } : {}
    };
  }

  // src/core/revoke_email_page.ts
  function emailCodePage([old, button, code, step]) {
    const shown = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
    };
    const sel = [
      "[role=dialog]",
      "[role=alertdialog]",
      "dialog[open]",
      "mat-dialog-container"
    ].map((d) => `${d}:not([${old}])`).join(",");
    const dialogs = Array.from(document.querySelectorAll(sel)).filter(shown);
    const NOT_TEXT = /* @__PURE__ */ new Set([
      "button",
      "checkbox",
      "color",
      "date",
      "datetime-local",
      "email",
      "file",
      "hidden",
      "image",
      "month",
      "number",
      "password",
      "radio",
      "range",
      "reset",
      "search",
      "submit",
      "tel",
      "time",
      "url",
      "week"
    ]);
    const fields = [];
    const buttons = [];
    const want = String(button || "").replace(/\s+/g, " ").trim().toLowerCase();
    for (const d of dialogs) {
      for (const i of Array.from(d.querySelectorAll("input"))) {
        const t = String(i.getAttribute("type") || "").toLowerCase();
        if (!NOT_TEXT.has(t) && !i.disabled && shown(i) && !fields.includes(i)) fields.push(i);
      }
      if (!want) continue;
      for (const b of Array.from(d.querySelectorAll("button, [role=button], input[type=submit]"))) {
        const name = String(b.getAttribute("aria-label") || (b.tagName === "INPUT" ? b.value : b.textContent)).replace(/\s+/g, " ").trim().toLowerCase();
        if (name && name.includes(want) && shown(b) && !buttons.includes(b)) buttons.push(b);
      }
    }
    const out = {
      fields: fields.length,
      buttons: buttons.length
    };
    if (step !== "fill") return out;
    if (fields.length !== 1 || buttons.length !== 1 || !/^[A-Za-z0-9]{4,10}$/.test(String(code || ""))) {
      return {
        ...out,
        ok: false
      };
    }
    const f = fields[0];
    try {
      if (typeof f.focus === "function") f.focus();
      const proto = typeof HTMLInputElement !== "undefined" && f instanceof HTMLInputElement ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") : null;
      if (proto && proto.set) proto.set.call(f, code);
      else f.value = code;
      f.dispatchEvent(new Event("input", {
        bubbles: true
      }));
      f.dispatchEvent(new Event("change", {
        bubbles: true
      }));
      buttons[0].click();
    } catch {
      return {
        ...out,
        ok: false
      };
    }
    return {
      ...out,
      ok: true
    };
  }
  function pageButtonPage([button, step]) {
    const want = String(button || "").replace(/\s+/g, " ").trim().toLowerCase();
    const shown = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
    };
    const list = want ? Array.from(document.querySelectorAll("button, [role=button], input[type=submit]")).filter((b) => {
      const name = String(b.getAttribute("aria-label") || (b.tagName === "INPUT" ? b.value : b.textContent)).replace(/\s+/g, " ").trim().toLowerCase();
      return !!name && name.includes(want) && shown(b);
    }) : [];
    if (step !== "press") return {
      buttons: list.length
    };
    if (list.length !== 1) return {
      buttons: list.length,
      ok: false
    };
    list[0].click();
    return {
      buttons: 1,
      ok: true
    };
  }
  function revokeLinkOk(url, domains) {
    try {
      const u = new URL(String(url));
      if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
      const h = u.hostname.toLowerCase();
      return (domains || []).some((d) => {
        const x = String(d).toLowerCase();
        return h === x || h.endsWith("." + x);
      });
    } catch {
      return false;
    }
  }

  // src/core/captcha.ts
  var CAPTCHA_SEL = [
    "iframe[src*=captcha i]",
    "iframe[src*=recaptcha i]",
    "iframe[src*=hcaptcha i]",
    "iframe[src*=turnstile i]",
    'iframe[src*="challenges.cloudflare.com"]',
    "iframe[src*=arkoselabs i]",
    "iframe[src*=funcaptcha i]",
    "iframe[src*=geetest i]",
    'iframe[src*="captcha.qq.com"]',
    'iframe[src*="captcha.qcloud.com"]',
    "iframe[src*=tcaptcha i]",
    'iframe[src*="dun.163"]',
    'iframe[src*="captcha.aliyuncs.com"]',
    "iframe[src*=aliyuncaptcha i]",
    "iframe[title*=captcha i]",
    "iframe[title*=challenge i]",
    ".g-recaptcha",
    ".h-captcha",
    ".cf-turnstile",
    "[data-sitekey]",
    "[id*=arkose i]",
    "[id*=funcaptcha i]",
    "[class*=geetest_]",
    "[id*=geetest i]",
    "[id*=aliyunCaptcha i]",
    "[class*=aliyunCaptcha i]",
    "[id^=nc_][id*=wrapper]",
    ".nc-container",
    ".nc_wrapper",
    "[id*=tcaptcha i]",
    "[class*=tcaptcha i]",
    "[class*=yidun_]",
    ".yidun"
  ].join(", ");
  function captchaOnPage(o) {
    const ANY = "[id*=captcha i], [class*=captcha i]";
    const PARTS = "iframe, canvas, img, [role=slider], [class*=slider i], [class*=puzzle i]";
    const TEXT = /\b(i'?m not a robot|verify (that )?you are (a )?human|are you a robot|drag the (slider|puzzle|piece)|slide (the slider )?to (verify|complete|unlock)|complete the (security|human) (check|verification|challenge)|please complete the captcha)\b|安全验证|拖动滑块|向右滑动|请完成验证|请按住滑块|滑动验证|人机验证/;
    const QUIET = '.grecaptcha-badge, [data-size="invisible"]';
    const lower = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const all = (sel, root) => {
      try {
        return Array.from(root.querySelectorAll(sel));
      } catch (_) {
        return [];
      }
    };
    const deepAll = (sel) => {
      const out = [];
      const visit = (r, depth) => {
        out.push(...all(sel, r));
        if (depth > 6) return;
        for (const x of all("*", r)) if (x.shadowRoot) visit(x.shadowRoot, depth + 1);
      };
      visit(document, 0);
      return out;
    };
    const shown = (el) => {
      try {
        const h = el;
        if (!(h.offsetWidth || h.offsetHeight || el.getClientRects().length)) return false;
        if (typeof getComputedStyle === "function") {
          for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
            if (cs.opacity !== "" && cs.opacity != null && parseFloat(cs.opacity) === 0) return false;
          }
        }
        if (typeof el.getBoundingClientRect === "function") {
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 20) return false;
          const sx = globalThis.scrollX || 0, sy = globalThis.scrollY || 0;
          if (r.bottom + sy <= 0 || r.right + sx <= 0) return false;
        }
      } catch (_) {
        return true;
      }
      return true;
    };
    const invisibleFrame = (el) => /[?&]size=invisible\b/i.test(el.getAttribute("src") || "");
    const notChallenge = (el) => /^(INPUT|TEXTAREA|SELECT|BUTTON|A|LABEL|SCRIPT|STYLE|LINK|META|NOSCRIPT)$/i.test(String(el.tagName || "")) || el.getAttribute("role") === "button";
    const quiet = (el) => {
      if (el.closest(QUIET) || invisibleFrame(el)) return true;
      const frames = all("iframe", el);
      return frames.length > 0 && frames.every((f) => invisibleFrame(f) || !!f.closest(QUIET)) && all("canvas, img, [role=slider]", el).length === 0;
    };
    if (deepAll(o.sel).some((el) => !notChallenge(el) && !quiet(el) && shown(el))) return true;
    const generic = (el) => {
      if (notChallenge(el) || quiet(el)) return false;
      const t = lower(el.innerText);
      if (/protected by (re|h)?captcha/.test(t)) return false;
      const parts = all(PARTS, el).filter((p) => !quiet(p));
      return (parts.length > 0 || TEXT.test(t)) && shown(el);
    };
    if (deepAll(ANY).some(generic)) return true;
    return !!o.words && TEXT.test(lower(document.body ? document.body.innerText : ""));
  }

  // src/playwright/row_finder_page.ts
  function findKeyRowInPage([label, opts]) {
    opts = opts || {};
    const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const txt = (e) => (e.innerText || "").replace(/\s+/g, " ").trim();
    const esc3 = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const whole = (t) => (t.match(new RegExp(`(?:^|[^\\w-])${esc3}(?=[^\\w-]|$)`, "g")) || []).length;
    const MASK2 = /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[\w-]{3,8}|[\w-]{2,}(?:[•*·●]{3,}(?:(?:\.{3,}|…)?[\w-]{0,8})|(?:\.{3,}|…)[\w-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[\w-]{3,8}/g;
    const masks = (t) => [
      ...new Set((t.match(MASK2) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, "")))
    ];
    const BAD = "dialog, [role=dialog], [role=alertdialog], nav, [role=navigation], select, [role=listbox], [role=option], pre, code, [role=status], [role=alert], [aria-live]";
    const name = (b) => (b.getAttribute("aria-label") || b.title || txt(b) || "").replace(/\s+/g, " ").trim();
    const DEL = /\b(delete|revoke|remove|trash)\b/i, MENU2 = /\b(more|actions?|options|menu)\b|^[.…⋯⋮]+$/i;
    const HARMLESS = /\b(copy|reveal|show|hide|view|eye|sort|filter|close|dismiss|expand|collapse)\b/i;
    const controls = (e) => [
      ...e.querySelectorAll("button, [role=button], a[href], [aria-haspopup]")
    ].filter((b) => vis(b) && !b.disabled && !(b.parentElement && b.parentElement.closest("button, [role=button]") && e.contains(b.parentElement.closest("button, [role=button]"))));
    const generic = (n) => !n.replace(label, " ").toLowerCase().replace(/\b(delete|revoke|remove|trash|more|actions?|options|menu|for|api|access|keys?|tokens?|this|permanently|the|row)\b|[^\p{L}\p{N}]+/gu, "") && !/\ball\b/i.test(n);
    const kindOf = (b) => {
      const n = name(b);
      if ((DEL.test(n) || MENU2.test(n)) && !generic(n)) return "other";
      if (n.includes(label)) {
        const rest = n.replace(label, "");
        if (DEL.test(rest)) return "delete";
        if (MENU2.test(rest)) return "menu";
        return "other";
      }
      if (b.tagName === "A") return "other";
      if (DEL.test(n)) return "delete";
      if (HARMLESS.test(n)) return "other";
      if (MENU2.test(n) || b.getAttribute("aria-haspopup") === "menu") return "menu";
      if (!n) return "icon";
      return "other";
    };
    const describe = (b) => kindOf(b) + ":" + (name(b).replace(label, "{label}").slice(0, 40) || "(no name)");
    const longer = (t) => {
      for (let i = t.indexOf(label); i >= 0; i = t.indexOf(label, i + 1)) {
        const b = t[i - 1] || "", rest = t.slice(i + label.length);
        if (/[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]/u.test(b) || /^(?:[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]|[.:/@+~]+[\p{L}\p{N}]|…|\.\.)/u.test(rest)) {
          return true;
        }
      }
      return false;
    };
    const own = (e) => [
      ...e.childNodes
    ].some((n) => n.nodeType === 3 && n.textContent.trim() === label);
    let at = [
      ...document.body.querySelectorAll("*")
    ].filter((e) => vis(e) && (own(e) || txt(e) === label && ![
      ...e.children
    ].some((c) => vis(c) && txt(c) === label) || e.getAttribute("title") === label));
    const drawn = at.length;
    at = at.filter((e) => !e.closest(BAD) && !e.closest("h1, h2, h3, h4, h5, h6"));
    if (!at.length) {
      return {
        ok: false,
        why: drawn ? "our name is only in a dialog, menu, nav or code" : "our name is not on the page"
      };
    }
    const rows = /* @__PURE__ */ new Map(), no = [];
    for (const leaf of at) {
      let row2 = leaf.closest("tr, [role=row]");
      if (!row2) {
        row2 = leaf;
        while (row2 && row2 !== document.body && !controls(row2).some((b) => [
          "delete",
          "menu",
          "icon"
        ].includes(kindOf(b)))) row2 = row2.parentElement;
      }
      if (!row2 || row2 === document.body) {
        no.push("no box with a control");
        continue;
      }
      if (!txt(row2).replace(/^\S /, "").startsWith(label)) {
        no.push("our name is not the row's first text");
        continue;
      }
      if (longer(txt(row2))) {
        no.push("the row shows a longer name than ours");
        continue;
      }
      if (row2.querySelector("nav, h1, h2, table, form") || row2.closest("body") === null) {
        no.push("the box is wider than a row");
        continue;
      }
      if (whole(txt(row2)) > 1 && !row2.matches("tr, [role=row]")) {
        no.push("our name twice in the box");
        continue;
      }
      const ml = [
        ...row2.querySelectorAll("*")
      ].filter((e) => vis(e) && masks(txt(e)).length && (/[•*·●]{3}|ending in/i.test(txt(e)) || !!e.closest("code") || !/\s/.test(txt(e))) && ![
        ...e.children
      ].some((c) => vis(c) && masks(txt(c)).length));
      const ms = ml.length === 1 ? masks(txt(ml[0])) : [];
      if (ml.length > 1) {
        no.push("the box shows two masked keys");
        continue;
      }
      if (opts.mask && ms.length && !ms.includes(opts.mask)) {
        no.push("the row shows another masked key");
        continue;
      }
      const cs = controls(row2), del = cs.filter((b) => kindOf(b) === "delete"), menu = cs.filter((b) => kindOf(b) === "menu"), icon = cs.filter((b) => kindOf(b) === "icon");
      const pick = del.length === 1 ? del[0] : del.length ? null : menu.length === 1 ? menu[0] : menu.length ? null : icon.length === 1 ? icon[0] : null;
      if (!pick) {
        no.push(`controls: ${cs.map(describe).join(", ") || "none"}`);
        continue;
      }
      if (!row2.matches("tr, [role=row]")) {
        const a = leaf.getBoundingClientRect(), b = pick.getBoundingClientRect();
        const named = name(pick).includes(label);
        const sameLine = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= Math.min(a.height, b.height) / 2;
        const card = ml.length === 1 && row2.getBoundingClientRect().height < 260 && txt(row2).length < 400;
        if (!named && !sameLine && !card) {
          no.push("the only control is not drawn with our name");
          continue;
        }
        const dates = (txt(row2).match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b/g) || []).length;
        if (!named && dates > 3) {
          no.push("the box looks like several rows");
          continue;
        }
      }
      rows.set(row2, {
        pick,
        tag: row2.tagName.toLowerCase(),
        mask: ms.length ? "shown" : "none"
      });
    }
    if (rows.size !== 1) {
      return {
        ok: false,
        why: rows.size ? `${rows.size} rows carry our name and a control` : [
          ...new Set(no)
        ].join("; "),
        places: at.length
      };
    }
    const [[row, r]] = rows;
    for (const a of [
      "data-ks-found-row",
      "data-ks-found-ctl"
    ]) {
      document.querySelectorAll(`[${a}]`).forEach((e) => e.removeAttribute(a));
    }
    row.setAttribute("data-ks-found-row", "");
    r.pick.setAttribute("data-ks-found-ctl", "");
    const k = kindOf(r.pick);
    return {
      ok: true,
      kind: k,
      row: r.tag,
      mask: r.mask,
      control: describe(r.pick),
      needs: k === "delete" ? "confirm" : "open the menu; it must offer exactly one Delete/Revoke",
      places: at.length,
      rowControls: controls(row).map(describe)
    };
  }

  // src/extension/replay.ts
  function healable(i, mintAt, op) {
    return op.kind === "act" && mintAt >= 0 && i <= mintAt;
  }
  var isV2Recipe = (r) => !!r && typeof r === "object" && isFormatV2(r.format);
  var firstCss = (sels) => {
    if (!Array.isArray(sels)) return null;
    for (const a of sels) {
      const parts = Array.isArray(a) ? a : [
        a
      ];
      const s = String(parts[parts.length - 1] ?? "");
      if (parts.length === 1 && s && !/^(aria|text|xpath|pierce)\//.test(s)) return s;
    }
    return null;
  };
  var describeSels = (sels) => {
    if (!Array.isArray(sels) || !sels.length) return "?";
    const a = sels[0];
    const s = String((Array.isArray(a) ? a[a.length - 1] : a) ?? "");
    return s.replace(/^(aria|text|xpath|pierce)\//, "").replace(/\[role="[a-z]+"\]$/, "").slice(0, 60);
  };
  function stepOp(step) {
    if (!step || typeof step !== "object") return {
      kind: "refuse",
      type: "?"
    };
    const ex = extrasOf(step);
    const k = ex && typeof ex === "object" ? ex : {};
    const sels = step.selectors;
    switch (step.type) {
      case "navigate":
        return {
          kind: "goto",
          url: step.url,
          type: "navigate"
        };
      case "click":
      case "doubleClick":
        return {
          kind: "act",
          action: "click",
          selectors: sels,
          textRe: k.textRe,
          pick: k.pick,
          expect: k.expect,
          mints: false,
          ...k.optional === true ? {
            optional: true
          } : {},
          type: step.type,
          label: describeSels(sels)
        };
      case "hover":
        return {
          kind: "act",
          action: "hover",
          selectors: sels,
          type: "hover",
          label: describeSels(sels)
        };
      case "change":
        return {
          kind: "act",
          action: "fill",
          selectors: sels,
          value: step.value,
          ...k.optional === true ? {
            optional: true
          } : {},
          type: "change",
          label: describeSels(sels)
        };
      case "waitForElement":
        return {
          kind: "wait",
          selectors: sels,
          timeout: Number(step.timeout) || 1e4,
          type: "waitForElement"
        };
      case "keyDown":
      case "keyUp":
        return {
          kind: "key",
          key: String(step.key || ""),
          type: step.type
        };
      case "scroll":
      case "setViewport":
        return {
          kind: "skip",
          type: step.type
        };
      case "customStep": {
        const p = step.parameters && typeof step.parameters === "object" ? step.parameters : {};
        switch (stepName(step.name)) {
          case "keystand.mint":
            return {
              kind: "act",
              action: "click",
              selectors: p.selectors,
              textRe: p.textRe,
              pick: p.pick,
              expect: p.expect,
              mints: true,
              ...p.capturePrompt === true ? {
                capturePrompt: true
              } : {},
              type: "keystand.mint",
              label: describeSels(p.selectors)
            };
          case "keystand.fill":
            return {
              kind: "act",
              action: "fill",
              selectors: p.selectors,
              value: p.value,
              ...p.optional === true ? {
                optional: true
              } : {},
              type: "keystand.fill",
              label: describeSels(p.selectors)
            };
          case "keystand.select":
            return {
              kind: "act",
              action: "select",
              selectors: p.selectors,
              option: p.option,
              pick: p.pick,
              type: "keystand.select",
              label: describeSels(p.selectors)
            };
          case "keystand.readKey":
            return {
              kind: "readKey",
              prefix: typeof p.prefix === "string" ? p.prefix : "",
              selector: firstCss(p.selectors),
              from: p.from || "dom",
              urlPrefix: p.urlPrefix,
              // engine 7: a show/copy control pressed after the mint, in the mint's dialog or (scope "row") the new row
              ...p.reveal && typeof p.reveal === "object" && !Array.isArray(p.reveal) ? {
                reveal: p.reveal
              } : {},
              ...p.existing === true ? {
                existing: true
              } : {},
              type: "keystand.readKey"
            };
          case "keystand.checkPerms":
            return {
              kind: "checkPerms",
              scope: typeof p.scope === "string" && p.scope ? p.scope : null,
              type: "keystand.checkPerms"
            };
          case "keystand.gmailCode":
            return {
              kind: "gmailCode",
              from: typeof p.from === "string" ? p.from : "",
              since: numInRange(p.since, 1, 120, 15),
              u: numInRange(p.u, 0, 9, 0),
              want: p.want === "link" ? "link" : "code",
              hosts: Array.isArray(p.hosts) ? p.hosts.filter((h) => typeof h === "string" && /^[\w.-]+$/.test(h)).slice(0, 8) : [],
              timeout: numInRange(p.timeout, 5e3, 6e4, 25e3),
              type: "keystand.gmailCode"
            };
        }
        return {
          kind: "refuse",
          type: `customStep ${String(step.name)}`
        };
      }
    }
    return {
      kind: "refuse",
      type: String(step.type)
    };
  }
  function permsToTick(recipe, requested) {
    const pa = recipe && Array.isArray(recipe.permsAllowed) ? recipe.permsAllowed : [];
    const allowed = pa.filter((p) => typeof p === "string" && p && !p.includes("*"));
    if (!allowed.length || allowed.length !== pa.length) {
      return {
        ok: false,
        why: "the recipe has no valid permsAllowed"
      };
    }
    const req = Array.isArray(requested) && requested.length ? requested : recipe.perms;
    if (!Array.isArray(req) || !req.length) return {
      ok: false,
      why: "no permissions asked for and no default perms"
    };
    if (req.length > 32 || !req.every((p) => typeof p === "string")) return {
      ok: false,
      why: "bad permission list"
    };
    const out = req.filter((p) => !allowed.includes(p)).length;
    if (out) return {
      ok: false,
      why: `${out} requested permission(s) aren't in the recipe's permsAllowed`
    };
    return {
      ok: true,
      perms: [
        ...new Set(req)
      ]
    };
  }
  function mintIndexV2(recipe) {
    const steps = recipe && Array.isArray(recipe.steps) ? recipe.steps : [];
    return steps.findIndex((s) => isStep(s, "mint"));
  }
  var numInRange = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
  };
  function gmailSearchUrl(o) {
    const epoch = Math.floor(Date.now() / 1e3) - numInRange(o.sinceMinutes, 1, 120, 15) * 60;
    const q = [
      "in:inbox",
      "-in:spam",
      "-in:trash",
      `after:${epoch}`
    ];
    const from = String(o.from ?? "").trim();
    if (from) {
      const labels = from.replace(/^@/, "").split(".");
      const term = labels.length > 2 ? labels[labels.length - 2] : from;
      q.push(term);
    }
    const enc = encodeURIComponent(q.join(" ")).replace(/%20/g, "+").replace(/%3A/gi, ":");
    return `https://mail.google.com/mail/u/${numInRange(o.u, 0, 9, 0)}/#search/${enc}`;
  }
  var CODEY = /code|otp|passcode|\bpin\b|verif/i;
  var LINKY = /verif|confirm|activate|magic|sign-?in|log-?in|invite|email/i;
  var BADLINK = /unsub|preferences|privacy|terms|blog|help|calendar\.google|accounts\.google|mail\.google/i;
  function pickGmailLink(hrefs, hosts) {
    const list = (Array.isArray(hrefs) ? hrefs : []).filter((h) => /^https:\/\//i.test(h) && !BADLINK.test(h));
    const onHost = (u) => {
      try {
        const h = new URL(u).hostname.toLowerCase();
        return !!hosts && hosts.some((d) => h === d.toLowerCase() || h.endsWith("." + String(d).toLowerCase()));
      } catch {
        return false;
      }
    };
    if (hosts && hosts.length) {
      return list.find((u) => onHost(u) && LINKY.test(u)) || list.find((u) => onHost(u)) || null;
    }
    return list.find((u) => LINKY.test(u)) || list[0] || null;
  }
  function extractGmailCode(text) {
    const t = String(text ?? "");
    const words = Array.from(t.matchAll(new RegExp(CODEY.source, "gi"))).map((m) => {
      const s = m.index ?? 0;
      return [
        s,
        s + m[0].length
      ];
    });
    if (!words.length) return null;
    const gapOf = (s, e) => {
      let best = Infinity;
      for (const [ws, we] of words) {
        if (we <= s && s - we <= 60) best = Math.min(best, s - we);
        else if (ws >= e && ws - e <= 40) best = Math.min(best, ws - e);
      }
      return best;
    };
    let pick = null, pickGap = Infinity;
    for (const m of t.matchAll(/(?<![\dA-Za-z])(\d[\d -]{2,10}\d)(?![\dA-Za-z])/g)) {
      const groups = m[1].split(/[\s-]+/);
      const ragged = groups.length > 1 && groups[0].length >= 4 && groups.some((x) => x.length !== groups[0].length);
      const digits = ragged ? groups[0] : groups.join("");
      if (digits.length < 4 || digits.length > 8) continue;
      const at = m.index ?? 0;
      const g = gapOf(at, at + (ragged ? groups[0].length : m[1].length));
      if (g < pickGap) [pick, pickGap] = [
        digits,
        g
      ];
    }
    for (const m of t.matchAll(/\bcode\b(?:\s+is)?\s*[:-]?\s*([A-Za-z0-9]{5,10})(?![A-Za-z0-9])/gi)) {
      const c = m[1];
      if (!/\d/.test(c) || !/[A-Z]/.test(c) || /[a-z]/.test(c)) continue;
      const g = m[0].length - c.length - 4;
      if (g < pickGap) [pick, pickGap] = [
        c,
        g
      ];
    }
    return pick;
  }
  function senderMatches(email, from) {
    const e = String(email ?? "").trim().toLowerCase(), f = String(from ?? "").trim().toLowerCase().replace(/^@/, "");
    if (!e || !f || !/^[^@\s]+@[^@\s]+$/.test(e)) return false;
    if (f.includes("@")) return e === f;
    const host = e.split("@")[1];
    if (!f.includes(".")) return host.split(".").slice(-2)[0] === f && host.includes(".");
    return host === f || host.endsWith("." + f);
  }
  function pickGmailRow(rows, o) {
    const list = Array.isArray(rows) ? rows : [];
    const from = String(o.from ?? "").trim().toLowerCase();
    if (!from) return -1;
    const now = typeof o.now === "number" ? o.now : Date.now();
    const since = numInRange(o.sinceMinutes, 1, 120, 15);
    const floor = typeof o.after === "number" && o.after > 0 ? Math.floor(o.after / 6e4) * 6e4 : -Infinity;
    const who = (r) => Array.isArray(r?.emails) && r.emails.length ? r.emails : r?.email ? [
      r.email
    ] : [];
    const senders = /* @__PURE__ */ new Set();
    let best = -1;
    list.forEach((r, i) => {
      const at = r?.at;
      if (typeof at !== "number" || !Number.isFinite(at)) return;
      if (at < floor || now - at > since * 6e4 || at > now + 5 * 6e4) return;
      const es = who(r);
      if (!es.length || !es.every((e) => senderMatches(e, from))) return;
      for (const e of es) senders.add(String(e).toLowerCase());
      if (best < 0 || at > list[best].at) best = i;
    });
    return senders.size > 1 ? -1 : best;
  }
  function substituteCode(value, code) {
    return String(value).replace(/\{code\}/g, code);
  }
  function gmailSearchRows(_arg) {
    const rows = [];
    for (const tr of Array.from(document.querySelectorAll("tr.zA"))) {
      const em = tr.querySelector(".yW span[email]") || tr.querySelector("span[email]");
      const all = Array.from(tr.querySelectorAll(".yW span[email]")).map((x) => String(x.getAttribute("email") || "")).filter(Boolean);
      const parts = [];
      const walk = (n, depth) => {
        if (depth > 30 || parts.length > 400) return;
        if (n.nodeType === 3) parts.push(String(n.textContent || ""));
        else if (n.nodeType === 1) {
          for (const c of Array.from(n.childNodes)) walk(c, depth + 1);
        }
      };
      walk(tr, 0);
      const text = parts.join(" ").replace(/\s+/g, " ").trim();
      const dt = tr.querySelector("td.xW span[title]") || tr.querySelector(".xW span[title]");
      let at = null;
      if (dt) {
        const n = Date.parse(String(dt.getAttribute("title") || "").replace(/[  ]/g, " ").replace(/ at /, " "));
        if (Number.isFinite(n)) at = n;
      }
      const sj = tr.querySelector(".bog");
      const subject = sj ? String(sj.textContent || "").replace(/\s+/g, " ").trim().slice(0, 300) : "";
      const th = tr.querySelector("[data-legacy-thread-id]");
      const tid = th ? String(th.getAttribute("data-legacy-thread-id") || "") : "";
      if (text) {
        rows.push({
          email: em && em.getAttribute ? String(em.getAttribute("email") || "") : "",
          emails: all,
          text,
          at,
          thread: /^[0-9a-f]{8,24}$/i.test(tid) ? tid : "",
          subject
        });
      }
    }
    const body = String(document.body && document.body.textContent || "");
    const signedIn = body.length > 0 && !/to continue to Gmail|sign in to continue/i.test(body.slice(0, 2e3));
    let probe;
    if (!rows.length) {
      const cand = [
        "tr.zA",
        "[gh=tl] tr",
        "div[role=listitem]",
        "tr"
      ].map((s) => `${s}:${document.querySelectorAll(s).length}`).join(" ");
      probe = `${String(document && document.title || "").slice(0, 60)} | ${cand}`;
    }
    return {
      rows,
      signedIn,
      probe
    };
  }
  function gmailOpenRow(q) {
    const all = Array.from(document.querySelectorAll("tr.zA, div[role=link]")).filter((r) => r.querySelector("span[email]"));
    const id = String(q && q.thread || ""), email = String(q && q.email || "").toLowerCase();
    const tr = id ? all.find((r) => {
      const t2 = r.querySelector("[data-legacy-thread-id]");
      return !!t2 && t2.getAttribute("data-legacy-thread-id") === id;
    }) : all.find((r) => !!email && String(r.querySelector("span[email]").getAttribute("email")).toLowerCase() === email);
    if (!tr) return false;
    const t = tr.querySelector("div[role=link], .xS") || tr;
    t.click();
    return true;
  }
  function gmailOpenedSender(_arg) {
    const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) => !!e.querySelector(".a3s, .kv, .kQ, .adn"));
    const last = items.length ? items[items.length - 1] : null;
    const who = last ? last.querySelector("span.gD[email]") : null;
    return who ? String(who.getAttribute("email") || "") || null : null;
  }
  function gmailOpenedMessage(_arg) {
    const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) => !!e.querySelector(".a3s, .kv, .kQ, .adn"));
    const last = items.length ? items[items.length - 1] : null;
    if (!last) return null;
    const bodies = Array.from(last.querySelectorAll("div.a3s")).filter((e) => !(e.parentElement && e.parentElement.closest("div.a3s")));
    if (!bodies.length) return null;
    const who = last.querySelector("span.gD[email]");
    const dt = last.querySelector("span.g3[title], .g3[title]");
    const n = dt ? Date.parse(String(dt.getAttribute("title") || "").replace(/[\u202f\u00a0]/g, " ").replace(/ at /, " ")) : NaN;
    const links = [];
    for (const a of Array.from(bodies[bodies.length - 1].querySelectorAll("a[href]")).slice(0, 200)) {
      if (a.closest(".gmail_quote, .im")) continue;
      links.push({
        href: String(a.href || a.getAttribute("href") || ""),
        text: String(a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200)
      });
    }
    return {
      who: who ? String(who.getAttribute("email") || "") : "",
      at: Number.isFinite(n) ? n : null,
      links
    };
  }
  function gmailAccount(_arg) {
    for (const a of Array.from(document.querySelectorAll("a[aria-label*='Google Account']")).slice(0, 5)) {
      const m = String(a.getAttribute("aria-label") || "").match(/\(([^()\s]+@[^()\s]+)\)\s*$/);
      if (m) return m[1].toLowerCase();
    }
    return null;
  }
  function gmailOpenThread(id) {
    const t = String(id || "");
    if (!/^[0-9a-f]{8,24}$/i.test(t)) return false;
    const h = String(location.hash || "");
    if (!/^#search\/[^/]+$/.test(h)) return false;
    location.hash = `${h}/${t}`;
    return true;
  }
  function gmailExpandNewest(_arg) {
    const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) => !!e.querySelector(".a3s, .kv, .kQ, .adn"));
    const last = items.length ? items[items.length - 1] : null;
    if (!last || last.querySelector(".a3s")) return false;
    const head = last.querySelector(".kv, .kQ");
    if (!head) return false;
    head.click();
    return true;
  }
  function gmailBodyText(_arg) {
    const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) => !!e.querySelector(".a3s, .kv, .kQ, .adn"));
    const last = items.length ? items[items.length - 1] : null;
    const scope = last || document;
    const bodies = Array.from(scope.querySelectorAll("div.a3s")).filter((e) => !(e.parentElement && e.parentElement.closest("div.a3s")));
    const body = bodies[bodies.length - 1];
    if (!body) return null;
    const parts = [];
    const walk = (n, depth) => {
      if (depth > 60 || parts.length > 5e3) return;
      if (n.nodeType === 3) {
        const v = String(n.textContent || "").trim();
        if (v) parts.push(v);
        return;
      }
      if (n.nodeType !== 1) return;
      const tag = String(n.tagName || "").toUpperCase();
      if (tag === "STYLE" || tag === "SCRIPT") return;
      for (const c of Array.from(n.childNodes)) walk(c, depth + 1);
    };
    walk(body, 0);
    const t = parts.join(" ").replace(/\s+/g, " ").trim();
    return t || null;
  }
  function gmailLinks(_arg) {
    const out = [];
    const items = Array.from(document.querySelectorAll("[role=listitem]")).filter((e) => !!e.querySelector(".a3s, .kv, .kQ, .adn"));
    const scope = items.length ? items[items.length - 1] : document;
    for (const a of Array.from(scope.querySelectorAll("div.a3s a[href], div.ii a[href]"))) {
      const h = String(a.href || "");
      if (/^https:\/\//i.test(h)) out.push(h);
    }
    return out;
  }
  function readOpV2(recipe) {
    const steps = recipe && Array.isArray(recipe.steps) ? recipe.steps : [];
    const s = steps.find((x) => isStep(x, "readKey"));
    return s ? stepOp(s) : {};
  }
  var hasLabelAlt = (sels) => Array.isArray(sels) && sels.some((a) => {
    const parts = Array.isArray(a) ? a : [
      a
    ];
    return /^(aria|text)\//.test(String(parts[parts.length - 1] ?? ""));
  });
  function locateArgs(op, mark) {
    const sel = op.action === "select";
    return {
      selectors: op.selectors,
      textRe: sel ? void 0 : op.textRe,
      pick: sel ? void 0 : op.pick,
      mark,
      labelled: op.action === "click" && (!!op.textRe || hasLabelAlt(op.selectors))
    };
  }
  function doStepFor(op, mark, label, extra = {}) {
    const selector = `[data-keystand-t="${mark}"]`;
    if (op.action === "fill") {
      const v = String(op.value ?? "");
      return {
        action: "fill",
        selector,
        value: label != null ? v.replace("{label}", label) : v,
        ...extra
      };
    }
    if (op.action === "select") {
      return {
        action: "select",
        selector,
        option: op.option,
        ...op.pick != null ? {
          pick: op.pick
        } : {},
        ...extra
      };
    }
    return {
      action: "click",
      selector,
      ...op.mints ? {
        mints: true
      } : {},
      ...extra
    };
  }
  var SHARED_ROOTS = [
    "atlassian.net",
    "fal.run",
    "railway.app",
    "weaviate.cloud",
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
    "workers.dev"
  ];
  function onDomains(url, domains) {
    try {
      const u = new URL(String(url));
      const h = u.hostname.toLowerCase();
      return u.protocol === "https:" && !u.username && !u.password && !u.port && Array.isArray(domains) && domains.some((d) => typeof d === "string" && (h === d || h.endsWith("." + d) && !SHARED_ROOTS.some((m) => d === m || d.endsWith("." + m))));
    } catch {
      return false;
    }
  }
  function driveOpenProblem(url, s) {
    if (!s || !Array.isArray(s.domains) || !s.domains.length) {
      return "no drive session (keystand session start <site>)";
    }
    let u;
    try {
      u = new URL(String(url));
    } catch {
      return "not a URL";
    }
    if (u.protocol !== "https:") return "https only";
    if (u.username || u.password || u.port) return "no user info or port in the URL";
    if (loginOnlyHost(u.href)) {
      return `${u.hostname} is a provider sign-in page: never an open target (reached as the site's redirect; then keystand signin)`;
    }
    if (sensitiveHost(u.href)) return `${u.hostname} is a sensitive site (mail, calendar, banking, passwords): refused`;
    if (!onDomains(u.href, s.domains)) return `${u.hostname} is not one of ${s.site}'s domains (${s.domains.join(", ")})`;
    return null;
  }
  var DEFAULT_LOGIN = [
    "/login",
    "/signin",
    "/sign-in",
    "/signup",
    "/sign-up",
    "/auth",
    "accounts.google.com"
  ];
  function tabState(url, s, loginHit = false) {
    const u = String(url || "");
    if (onDomains(u, s.domains)) return "ok";
    if (sensitiveHost(u) && !loginOnlyHost(u)) return "off";
    const pats = Array.isArray(s.loginPatterns) && s.loginPatterns.length ? s.loginPatterns : DEFAULT_LOGIN;
    if (loginHit || loginOnlyHost(u) || pats.some((p) => p && u.includes(p))) return "login";
    return "off";
  }
  function v2Locate(a) {
    const g = globalThis;
    const doc = g.document;
    const visible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects && el.getClientRects().length));
    const norm2 = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const textOf = (el) => norm2(el.innerText || el.value || el.getAttribute && el.getAttribute("aria-label") || el.title);
    try {
      for (const old of [
        ...doc.querySelectorAll("[data-keystand-t]")
      ]) old.removeAttribute("data-keystand-t");
    } catch (_) {
    }
    if (typeof g.snapshotPage !== "function") return {
      ok: false,
      why: "snapshot code missing"
    };
    const snap = g.snapshotPage({
      storeAs: "__keystandLocate",
      maxNodes: 8e3
    });
    const els = g.__keystandLocate && g.__keystandLocate.els || /* @__PURE__ */ new Map();
    const refs = snap.refs || {};
    const CONSENT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
    const dialogOf = (el) => {
      const d = el && el.closest && el.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]');
      if (!d) return null;
      const t = String(d.innerText || "");
      return CONSENT.test(t) && t.length < 4e3 ? null : d;
    };
    const CLICKABLE = "button, a, [role=button], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=switch], [role=radio], input[type=submit], input[type=button], label";
    const CONTAINERS = [
      "dialog",
      "alertdialog",
      "row",
      "listbox"
    ];
    let re = null;
    try {
      re = a.textRe ? new RegExp(`^(?:${a.textRe})$`, "i") : null;
    } catch (_) {
      return {
        ok: false,
        why: "bad textRe"
      };
    }
    const shadowAll = (root, sel) => {
      const out = [];
      const walk = (r) => {
        try {
          out.push(...r.querySelectorAll(sel));
        } catch (_) {
        }
        for (const el of r.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
      };
      walk(root);
      return out;
    };
    const rootFor = (parts) => {
      let root = doc;
      for (const p of parts) {
        let el = null;
        try {
          el = root.querySelector(p.replace(/^pierce\//, ""));
        } catch (_) {
          return null;
        }
        if (!el) return null;
        root = el.shadowRoot || el.contentDocument || el;
      }
      return root;
    };
    const clickables = (root) => {
      try {
        return [
          ...root.querySelectorAll(CLICKABLE)
        ].filter(visible);
      } catch (_) {
        return [];
      }
    };
    const candidates = (alt) => {
      const parts = (Array.isArray(alt) ? alt : [
        alt
      ]).map(String);
      const last = parts[parts.length - 1] || "";
      const root = parts.length > 1 ? rootFor(parts.slice(0, -1)) : doc;
      if (!root) return [
        "chain",
        []
      ];
      if (last.startsWith("aria/")) {
        const m = last.slice(5).match(/^([\s\S]*)\[role="([a-z]+)"\]$/);
        const name = norm2(m ? m[1] : last.slice(5)), role = m ? m[2] : null;
        const hit = Object.keys(refs).filter((id) => norm2(refs[id].name) === name && (role ? refs[id].role === role : !CONTAINERS.includes(refs[id].role))).map((id) => els.get(id)).filter((el) => el && visible(el) && (root === doc || root.contains(el)));
        if (hit.length) return [
          "aria",
          hit
        ];
        return [
          "aria",
          clickables(root).filter((el) => textOf(el) === name)
        ];
      }
      if (last.startsWith("text/")) {
        const t = norm2(last.slice(5));
        if (!t) return [
          "text",
          []
        ];
        const c = clickables(root).filter((el) => textOf(el).includes(t));
        if (c.length) return [
          "text",
          c
        ];
        const all = [
          ...root.querySelectorAll("*")
        ].filter((el) => visible(el) && norm2(el.innerText).includes(t));
        return [
          "text",
          all.filter((el) => ![
            ...el.children
          ].some((k) => all.includes(k)))
        ];
      }
      if (last.startsWith("xpath/")) {
        if (typeof doc.evaluate !== "function") return [
          "xpath",
          []
        ];
        try {
          const r = doc.evaluate(last.slice(6), root, null, 7, null);
          const out = [];
          for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i));
          return [
            "xpath",
            out.filter(visible)
          ];
        } catch (_) {
          return [
            "xpath",
            []
          ];
        }
      }
      if (last.startsWith("pierce/")) return [
        "pierce",
        shadowAll(root, last.slice(7)).filter(visible)
      ];
      try {
        return [
          "css",
          [
            ...root.querySelectorAll(last)
          ].filter(visible)
        ];
      } catch (_) {
        return [
          "css",
          []
        ];
      }
    };
    const sels = Array.isArray(a.selectors) ? a.selectors : [];
    const tiers = [];
    let reDone = !re;
    const reTier = () => ({
      alt: -1,
      kind: "textRe",
      cands: clickables(doc).filter((el) => re.test(textOf(el)))
    });
    sels.forEach((alt, i) => {
      const [kind, cands] = candidates(alt);
      if (!reDone && kind !== "aria") {
        tiers.push(reTier());
        reDone = true;
      }
      tiers.push({
        alt: i,
        kind,
        cands
      });
    });
    if (!reDone) tiers.push(reTier());
    const choose = (list) => {
      if (!list.length) return null;
      const p = a.pick == null ? "first" : a.pick;
      if (p === "last") return list[list.length - 1];
      if (typeof p === "number" && Number.isInteger(p)) return list[p] || null;
      return list[0];
    };
    const passes = a.labelled ? [
      (el) => !!dialogOf(el),
      () => true
    ] : [
      () => true
    ];
    for (const keep of passes) {
      for (const t of tiers) {
        const list = t.cands.filter(keep);
        if (!list.length) continue;
        const el = choose(list);
        if (!el) return {
          ok: false,
          why: "pick out of range",
          alt: t.alt
        };
        el.setAttribute("data-keystand-t", String(a.mark));
        const tag = String(el.tagName || "").toLowerCase();
        return {
          ok: true,
          alt: t.alt,
          kind: t.kind,
          matches: list.length,
          tag
        };
      }
    }
    return {
      ok: false,
      why: "not found",
      tried: tiers.length
    };
  }
  function refTarget(a) {
    const g = globalThis;
    const doc = g.document;
    const s = g.__keystandSnap;
    if (!s || !s.els) return {
      ok: false,
      why: "stale-ref"
    };
    if (a.epoch && a.epoch !== s.epoch) return {
      ok: false,
      why: "stale-ref"
    };
    const el = s.els.get(String(a.ref));
    if (!el) return {
      ok: false,
      why: "unknown-ref"
    };
    const up = (x) => {
      if (x.parentElement) return x.parentElement;
      const rn = x.getRootNode ? x.getRootNode() : null;
      if (rn && rn.host) return rn.host;
      try {
        const od = x.ownerDocument;
        if (od && od !== doc && od.defaultView && od.defaultView.frameElement) return od.defaultView.frameElement;
      } catch (_) {
      }
      return null;
    };
    let n = el;
    while (n && n !== doc.documentElement) n = up(n);
    if (!n) return {
      ok: false,
      why: "stale-ref"
    };
    if (!(el.offsetWidth || el.offsetHeight || el.getClientRects && el.getClientRects().length)) {
      return {
        ok: false,
        why: "not visible"
      };
    }
    const tag = String(el.tagName || "").toLowerCase();
    const type = String(el.getAttribute && el.getAttribute("type") || "").toLowerCase();
    if (a.fill) {
      const editable = tag === "textarea" || tag === "select" || tag === "input" && ![
        "button",
        "submit",
        "reset",
        "checkbox",
        "radio",
        "file",
        "image",
        "hidden"
      ].includes(type);
      if (!editable) return {
        ok: false,
        why: "not a text field"
      };
      if (type === "password") return {
        ok: false,
        why: "password fields are never filled by an agent"
      };
    }
    try {
      for (const old of [
        ...doc.querySelectorAll("[data-keystand-t]")
      ]) old.removeAttribute("data-keystand-t");
    } catch (_) {
    }
    el.setAttribute("data-keystand-t", String(a.mark));
    const at = (n2) => {
      const v = el.getAttribute ? el.getAttribute(n2) : null;
      return v == null ? null : String(v).slice(0, 120);
    };
    let hiddenReason = null;
    const px = (v) => {
      const m = String(v || "").match(/^(-?\d+(?:\.\d+)?)(px)?$/);
      return m ? Number(m[1]) : NaN;
    };
    let modal = false;
    try {
      modal = [
        ...doc.querySelectorAll('[aria-modal="true"], dialog[open]')
      ].some((d) => {
        let m = d.getAttribute("aria-modal") === "true";
        if (!m) {
          try {
            m = d.matches(":modal");
          } catch (_) {
          }
        }
        return m && (d.offsetWidth || d.offsetHeight || d.getClientRects && d.getClientRects().length) && !d.contains(el);
      });
    } catch (_) {
    }
    for (let p = el, i = 0; p && p !== doc.documentElement && i < 40 && !hiddenReason; p = up(p), i++) {
      if (p.nodeType !== 1) continue;
      const st = {};
      for (const part of String(p.getAttribute && p.getAttribute("style") || "").split(";")) {
        const k = part.indexOf(":");
        if (k > 0) st[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim().toLowerCase();
      }
      const view = p.ownerDocument && p.ownerDocument.defaultView;
      if (view && typeof view.getComputedStyle === "function") {
        try {
          const cs = view.getComputedStyle(p);
          for (const k of [
            "visibility",
            "opacity",
            "clip",
            "clip-path",
            "position",
            "left",
            "top",
            "transform"
          ]) {
            const v = cs.getPropertyValue ? cs.getPropertyValue(k) : cs[k];
            if (v) st[k] = String(v).toLowerCase();
          }
        } catch (_) {
        }
      }
      if (p.hasAttribute && (p.hasAttribute("hidden") || p.hasAttribute("inert"))) {
        hiddenReason = p.hasAttribute("inert") ? "inert" : "hidden attribute";
      } else if (modal && p.getAttribute && p.getAttribute("aria-hidden") === "true") hiddenReason = "aria-hidden";
      else if (st.visibility === "hidden" || st.visibility === "collapse") hiddenReason = "visibility:hidden";
      else if (st.opacity !== void 0 && !Number.isNaN(Number(st.opacity)) && Number(st.opacity) <= 0.05) {
        hiddenReason = "opacity:0";
      } else if (/rect\(\s*0(px)?[, ]\s*0(px)?[, ]\s*0(px)?[, ]\s*0(px)?\s*\)|rect\(\s*1px[, ]\s*1px[, ]\s*1px[, ]\s*1px\s*\)/.test(st.clip || "")) hiddenReason = "clip rect";
      else if (/inset\(\s*(?:50|100)%\s*\)|circle\(\s*0/.test(st["clip-path"] || "")) hiddenReason = "clip-path";
      else if ((st.position === "absolute" || st.position === "fixed") && (px(st.left) <= -1e3 || px(st.top) <= -1e3)) hiddenReason = "off-screen";
      else {
        const tr = (st.transform || "").match(/translate(?:x|3d)?\(\s*(-?\d+(?:\.\d+)?)px/);
        if (tr && Number(tr[1]) <= -1e3) hiddenReason = "off-screen";
      }
    }
    if (!hiddenReason && typeof el.getBoundingClientRect === "function") {
      try {
        const r = el.getBoundingClientRect();
        const sx = Number(g.scrollX) || 0, sy = Number(g.scrollY) || 0;
        if (r && (r.right + sx <= 0 || r.bottom + sy <= 0)) hiddenReason = "off-screen";
        else if (r && r.width > 0 && r.height > 0 && r.width <= 1 && r.height <= 1) hiddenReason = "zero-size";
      } catch (_) {
      }
    }
    const text = String(el.innerText != null ? el.innerText : el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const KEYWORD = /\b(api[\s_-]?keys?|keys|access keys?|secret keys?|tokens?|credentials?)\b/i;
    const pop = at("aria-haspopup");
    const href = tag === "a" ? at("href") : null;
    let keysPage = false, keyDialog = false;
    try {
      const path = String(g.location && g.location.pathname || "");
      keysPage = /(^|\/)(api[-_]?keys?|keys|tokens?|secrets?|credentials|access[-_]?keys?)(\/|$)/i.test(path) || [
        ...doc.querySelectorAll("h1, h2")
      ].slice(0, 6).some((h) => (h.offsetWidth || h.offsetHeight) && KEYWORD.test(String(h.innerText || "").slice(0, 80)));
      const dlg = el.closest && el.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]');
      keyDialog = !!dlg && KEYWORD.test(String(dlg.innerText || "").slice(0, 2e3)) && !/cookie|consent|tracking technologies/i.test(String(dlg.innerText || "").slice(0, 2e3));
    } catch (_) {
    }
    return {
      ok: true,
      ariaLabel: at("aria-label"),
      opener: pop != null && pop !== "false" || at("aria-expanded") != null,
      href,
      keysPage,
      keyDialog,
      tag,
      type: tag === "select" ? "select" : type || tag,
      epoch: s.epoch,
      inputType: tag === "input" ? type || "text" : null,
      placeholder: at("placeholder"),
      name: at("name"),
      id: at("id"),
      autocomplete: at("autocomplete"),
      disabled: !!el.disabled || at("aria-disabled") === "true",
      visible: !hiddenReason,
      hiddenReason,
      text
    };
  }
  function createFormOpen() {
    const g = globalThis;
    const doc = g.document;
    const shown = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects && el.getClientRects().length));
    const dialogs = [
      ...doc.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]')
    ].filter((d) => shown(d) && !/cookie|consent|tracking technologies/i.test(String(d.innerText || "").slice(0, 3e3)));
    return dialogs.some((d) => [
      ...d.querySelectorAll("input, textarea")
    ].some((f) => {
      const type = String(f.getAttribute("type") || "text").toLowerCase();
      return shown(f) && [
        "text",
        "search",
        ""
      ].includes(type) && !f.readOnly && !f.disabled && !String(f.value || "");
    }));
  }
  function mintAftermath(a) {
    const g = globalThis;
    const doc = g.document;
    const KEY_RE2 = /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    const base = new Set(Array.isArray(a && a.baseline) ? a.baseline.map(String) : []);
    const shown = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects && el.getClientRects().length));
    const els = [];
    const walk = (r) => {
      let all = [];
      try {
        all = [
          ...r.querySelectorAll("*")
        ];
      } catch (_) {
        return;
      }
      for (const el of all) {
        els.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(doc);
    let newKeyLike = 0;
    const scan = (s) => {
      for (const m of String(s == null ? "" : s).match(KEY_RE2) || []) if (!base.has(m)) newKeyLike++;
    };
    scan(doc.body ? doc.body.innerText : "");
    for (const el of els) {
      if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) scan(el.value);
    }
    const preEls = g.__ksPreEls, preHidden = g.__ksPreHidden;
    const fresh = (el) => !preEls || !preEls.has(el) || !!(preHidden && preHidden.has(el));
    const CONSENT = /cookie|consent|tracking technologies/i;
    const KEY_MADE = /\b(created|generated|copy|won'?t be (shown|able)|only (be )?shown once|save (it|this|your)|make sure to copy|keep it (safe|secret))\b/i;
    const editable = (f) => {
      const tag = String(f.tagName || "");
      const type = String(f.getAttribute && f.getAttribute("type") || "text").toLowerCase();
      if (tag === "TEXTAREA") return shown(f) && !f.readOnly && !f.disabled;
      return tag === "INPUT" && [
        "text",
        "",
        "email",
        "url",
        "number"
      ].includes(type) && shown(f) && !f.readOnly && !f.disabled && !(f.closest && f.closest("[role=search]"));
    };
    const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], form';
    const boxes = els.filter((d) => {
      try {
        return d.matches(DLG) && shown(d);
      } catch (_) {
        return false;
      }
    });
    const formOpened = boxes.some((d) => {
      const t = String(d.innerText || "").slice(0, 3e3);
      if (CONSENT.test(t) || KEY_MADE.test(t)) return false;
      const fields = [
        ...d.querySelectorAll("input, textarea")
      ].filter(editable);
      if (!fields.length) return false;
      if (!fresh(d) && !fields.some(fresh)) return false;
      return [
        ...d.querySelectorAll("button, [role=button], input[type=submit]")
      ].some(shown);
    });
    return {
      newKeyLike,
      formOpened
    };
  }
  function markMasked() {
    const g = globalThis;
    const doc = g.document;
    const MASK2 = /[•*·●]{4,}/;
    const out = [];
    const walk = (r) => {
      let all = [];
      try {
        all = [
          ...r.querySelectorAll("*")
        ];
      } catch (_) {
        return;
      }
      for (const el of all) {
        if (el.shadowRoot) walk(el.shadowRoot);
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
          const type = String(el.getAttribute("type") || "").toLowerCase();
          if (type === "password" && String(el.value || "") || MASK2.test(String(el.value || ""))) out.push(el);
          continue;
        }
        let own = "";
        for (const n of el.childNodes || []) if (n.nodeType === 3) own += n.textContent;
        if (MASK2.test(own)) out.push(el);
      }
    };
    walk(doc);
    g.__ksMaskedEls = out.slice(0, 50);
    return g.__ksMaskedEls.length;
  }
  async function settleTarget(a) {
    const g = globalThis;
    const doc = g.document;
    const el = doc.querySelector(`[data-keystand-t="${String(a && a.mark).replace(/["\\]/g, "")}"]`);
    if (!el) return {
      ok: false,
      why: "not found"
    };
    const max = Math.min(Number(a && a.max) || 2e3, 3e3);
    const frame = () => new Promise((r) => {
      const t = setTimeout(r, 250);
      try {
        g.requestAnimationFrame(() => {
          clearTimeout(t);
          r(null);
        });
      } catch (_) {
      }
    });
    await frame();
    await frame();
    const running = [];
    for (let p = el, i = 0; p && p !== doc.documentElement && i < 40; p = p.parentElement, i++) {
      let list = [];
      try {
        list = typeof p.getAnimations === "function" ? p.getAnimations() : [];
      } catch (_) {
      }
      for (const an of list) {
        try {
          if (an.playState !== "running" && !an.pending) continue;
          const ct = an.effect && an.effect.getComputedTiming ? an.effect.getComputedTiming() : null;
          const end = ct ? Number(ct.endTime) : Infinity;
          if (!Number.isFinite(end)) continue;
          const left = end - Number(an.currentTime || 0);
          if (left <= max) running.push(an.finished);
        } catch (_) {
        }
      }
    }
    if (running.length) {
      await Promise.race([
        Promise.allSettled(running),
        new Promise((r) => setTimeout(r, max))
      ]);
      await frame();
    }
    return {
      ok: true,
      animations: running.length
    };
  }
  async function hoverReveal(a) {
    const g = globalThis;
    const doc = g.document;
    const el = doc.querySelector(`[data-keystand-t="${String(a && a.mark).replace(/["\\]/g, "")}"]`);
    if (!el) return {
      ok: false,
      why: "not found"
    };
    const chain = [];
    for (let p = el, i = 0; p && p !== doc.body && p !== doc.documentElement && i < 8; p = p.parentElement, i++) {
      chain.push(p);
    }
    let at = {};
    try {
      const r = el.getBoundingClientRect();
      at = {
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2)
      };
    } catch (_) {
    }
    const base = {
      cancelable: true,
      composed: true,
      view: g,
      ...at
    };
    for (const p of [
      ...chain
    ].reverse()) {
      try {
        if (typeof g.PointerEvent === "function") {
          p.dispatchEvent(new g.PointerEvent("pointerover", {
            ...base,
            bubbles: true,
            pointerType: "mouse"
          }));
          p.dispatchEvent(new g.PointerEvent("pointerenter", {
            ...base,
            bubbles: false,
            pointerType: "mouse"
          }));
        }
        p.dispatchEvent(new g.MouseEvent("mouseover", {
          ...base,
          bubbles: true
        }));
        p.dispatchEvent(new g.MouseEvent("mouseenter", {
          ...base,
          bubbles: false
        }));
        p.dispatchEvent(new g.MouseEvent("mousemove", {
          ...base,
          bubbles: true
        }));
      } catch (_) {
      }
    }
    try {
      if (typeof el.focus === "function") el.focus({
        preventScroll: true
      });
    } catch (_) {
    }
    const secs = (v) => String(v || "").split(",").map((s) => {
      const m = s.trim().match(/^(-?\d*\.?\d+)(ms|s)$/);
      return m ? Number(m[1]) * (m[2] === "s" ? 1e3 : 1) : 0;
    });
    let wait = 0;
    for (const p of chain) {
      try {
        const cs = g.getComputedStyle(p);
        const d = secs(cs.transitionDuration), dl = secs(cs.transitionDelay);
        d.forEach((x, i) => wait = Math.max(wait, x + (dl[i] ?? dl[0] ?? 0)));
        const ad = secs(cs.animationDuration), adl = secs(cs.animationDelay);
        ad.forEach((x, i) => wait = Math.max(wait, x + (adl[i] ?? adl[0] ?? 0)));
      } catch (_) {
      }
    }
    const waited = Math.min(1500, Math.max(150, wait + 100));
    await new Promise((r) => setTimeout(r, waited));
    return {
      ok: true,
      waited
    };
  }
  function hoverRuleReveals(a) {
    const g = globalThis;
    const doc = g.document;
    const el = doc.querySelector(`[data-keystand-t="${String(a && a.mark).replace(/["\\]/g, "")}"]`);
    if (!el) return {
      ok: false,
      why: "not found"
    };
    const hidden = [];
    for (let p = el; p && p !== doc.documentElement; p = p.parentElement) {
      try {
        const cs = g.getComputedStyle(p);
        if (parseFloat(cs.opacity) <= 0.05) hidden.push([
          p,
          "opacity"
        ]);
        else if (cs.visibility === "hidden") hidden.push([
          p,
          "visibility"
        ]);
      } catch (_) {
      }
    }
    if (!hidden.length) return {
      ok: true,
      hidden: 0
    };
    if (hidden.length > 3) return {
      ok: false,
      why: "hidden too deep"
    };
    const HOVER = /:(hover|focus-within|focus-visible|focus)(?![\w-])/;
    const rules = [];
    const compose = (parent, sel) => !parent ? sel : sel.split(",").map((s) => s.includes("&") ? s.split("&").join(`:is(${parent})`) : `:is(${parent}) ${s}`).join(",");
    const walk = (list, parent, depth) => {
      if (!list || depth > 6) return;
      for (const r of [
        ...list
      ].slice(0, 2e4)) {
        try {
          if (typeof r.selectorText === "string") {
            const sel = compose(parent, r.selectorText);
            if (r.style && r.style.length) rules.push([
              sel,
              r.style
            ]);
            walk(r.cssRules, sel, depth + 1);
          } else if (r.style && parent) {
            rules.push([
              parent,
              r.style
            ]);
          } else if (r.cssRules) walk(r.cssRules, parent, depth + 1);
        } catch (_) {
        }
      }
    };
    for (const sh of [
      ...doc.styleSheets || []
    ]) {
      let rs = null;
      try {
        rs = sh.cssRules;
      } catch (_) {
        continue;
      }
      walk(rs, null, 0);
    }
    const shows = (st, kind) => {
      if (kind === "opacity") {
        const v2 = String(st.getPropertyValue ? st.getPropertyValue("opacity") : st.opacity || "").trim();
        return v2 !== "" && parseFloat(v2) > 0.05;
      }
      const v = String(st.getPropertyValue ? st.getPropertyValue("visibility") : st.visibility || "").trim();
      return v === "visible";
    };
    const matches = (p, sel) => {
      for (const part of sel.split(/,(?![^(]*\))/)) {
        if (!HOVER.test(part)) continue;
        const plain2 = part.replace(/:(hover|focus-within|focus-visible|focus)(?![\w-])/g, ":is(*)");
        try {
          if (p.matches(plain2)) return true;
        } catch (_) {
        }
      }
      return false;
    };
    const revealed = (p, kind) => rules.some(([sel, st]) => HOVER.test(sel) && shows(st, kind) && matches(p, sel));
    return {
      ok: hidden.every(([p, kind]) => revealed(p, kind)),
      hidden: hidden.length
    };
  }
  async function declineConsent(a) {
    const g = globalThis;
    const doc = g.document;
    const o = a || {};
    const norm2 = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const CONSENT = /\b(cookies?|consent|tracking technologies|privacy (preferences|choices|settings))\b/i;
    const REJECT = /^(reject all( cookies)?|reject( cookies)?|reject (all )?(non-essential|optional|additional)( cookies)?|decline( all)?( optional| non-essential)?( cookies)?|deny( all)?|refuse( all)?|(use )?(only|strictly)? ?necessary( cookies)?( only)?|only (essential|necessary|required)( cookies)?|(essential|required) (cookies )?only|necessary only|continue without accepting|disagree|i (do not|don't) agree|do not (sell|share)( my (personal )?(info|information))?)$/i;
    const CLOSE = /^(close|dismiss|close (banner|cookie banner|notice|dialog|this)|×|✕|✖|x)$/i;
    const ACCEPTISH = /\b(accept|agree|allow|ok|okay|got it|consent|save|confirm|enable)\b/i;
    const KNOWN = "#onetrust-banner-sdk, #onetrust-consent-sdk, #CybotCookiebotDialog, .cky-consent-container, #usercentrics-root, .fc-consent-root, #didomi-host, #truste-consent-track, .cc-window, #cookie-law-info-bar, #qc-cmp2-container, [id^=sp_message_container], #cmpbox, .osano-cm-window, #iubenda-cs-banner";
    const KNOWN_REJECT = "#onetrust-reject-all-handler, #CybotCookiebotDialogBodyButtonDecline, .cky-btn-reject, [data-cookiefirst-action=reject], .fc-cta-do-not-consent, [data-testid=uc-deny-all-button], .didomi-continue-without-agreeing";
    const shown = (el) => {
      if (!el || !(el.offsetWidth || el.offsetHeight || el.getClientRects && el.getClientRects().length)) return false;
      try {
        for (let n = el; n && n.nodeType === 1; n = n.parentElement || n.getRootNode && n.getRootNode().host) {
          const cs = g.getComputedStyle(n);
          if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return false;
        }
      } catch (_) {
      }
      return true;
    };
    const roots = [
      doc
    ];
    const addRoots = (r, depth) => {
      if (depth > 4) return;
      let all = [];
      try {
        all = [
          ...r.querySelectorAll("*")
        ];
      } catch (_) {
      }
      for (const el of all.slice(0, 2e4)) {
        if (el.shadowRoot) {
          roots.push(el.shadowRoot);
          addRoots(el.shadowRoot, depth + 1);
        }
      }
    };
    addRoots(doc, 0);
    const q = (sel) => roots.flatMap((r) => {
      try {
        return [
          ...r.querySelectorAll(sel)
        ];
      } catch (_) {
        return [];
      }
    });
    const textOf = (el) => norm2(el.innerText || el.shadowRoot && el.shadowRoot.textContent || el.textContent);
    const label = (b) => norm2(b.getAttribute("aria-label") || b.innerText || b.value || b.getAttribute("title") || "");
    const up = (n) => n.parentElement || n.getRootNode && n.getRootNode().host || null;
    const within = (box, el) => {
      for (let n = el, i = 0; n && i < 60; n = up(n), i++) if (n === box) return true;
      return false;
    };
    const pinned = (el) => {
      for (let n = el, i = 0; n && n.nodeType === 1 && i < 8; n = up(n), i++) {
        try {
          const pos = g.getComputedStyle(n).position;
          if (pos === "fixed" || pos === "sticky") return true;
        } catch (_) {
        }
      }
      return false;
    };
    const boxes = [];
    const add = (b) => {
      if (b && shown(b) && !boxes.some((x) => within(x, b))) {
        for (let i = boxes.length - 1; i >= 0; i--) if (within(b, boxes[i])) boxes.splice(i, 1);
        boxes.push(b);
      }
    };
    for (const b of q(KNOWN)) add(b);
    const inFrame = g.top !== g;
    if (inFrame && doc.body && CONSENT.test(textOf(doc.body).slice(0, 3e3)) && textOf(doc.body).length < 4e3) {
      add(doc.body);
    }
    const hosts = roots.slice(1).map((r) => r.host).filter(Boolean);
    const cands = [
      ...hosts,
      ...q("div, section, aside, footer, form, dialog, [role=dialog], [role=alertdialog], [role=region]")
    ];
    for (const el of cands.slice(0, 2e4)) {
      if (boxes.length > 5) break;
      const dialogish = el.matches("dialog, [role=dialog], [role=alertdialog], [aria-modal=true]");
      if (!dialogish && !pinned(el)) continue;
      const t = textOf(el);
      if (!t || t.length > 2e3 || !CONSENT.test(t)) continue;
      const inside = (sel) => [
        el,
        ...el.shadowRoot ? [
          el.shadowRoot
        ] : []
      ].flatMap((r) => [
        ...r.querySelectorAll(sel)
      ]);
      if (inside("input[type=password], input[type=email]").length) continue;
      const ctls = inside("button, a, [role=button]");
      if (ctls.length > 12) continue;
      if (!ctls.some((b) => REJECT.test(label(b)) || /^(accept|allow|agree|ok|got it)\b/i.test(label(b)))) continue;
      add(el);
    }
    const controlsIn = (box) => {
      const out = [];
      const walk = (r) => {
        try {
          out.push(...r.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]"));
          for (const e of r.querySelectorAll("*")) if (e.shadowRoot) walk(e.shadowRoot);
        } catch (_) {
        }
      };
      walk(box.shadowRoot || box);
      if (box.shadowRoot) walk(box);
      return out.filter(shown);
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let pressed = 0, gone = 0, hidden = 0;
    for (const box of boxes) {
      const ctl = controlsIn(box);
      const known2 = q(KNOWN_REJECT).filter((b) => shown(b) && (box.contains(b) || b.getRootNode && box.contains(b.getRootNode().host)));
      const rejects = [
        ...known2,
        ...ctl.filter((b) => !known2.includes(b) && REJECT.test(label(b)))
      ];
      const closes = ctl.filter((b) => CLOSE.test(label(b)) && !ACCEPTISH.test(norm2(b.innerText || "")));
      let away = false;
      for (const b of [
        ...rejects,
        ...closes
      ].slice(0, 6)) {
        if (b.tagName === "A" && b.hasAttribute("href") && !/^(#|javascript:)/i.test(b.getAttribute("href") || "")) {
          continue;
        }
        try {
          b.click();
          pressed++;
        } catch (_) {
        }
        await sleep(500);
        if (!shown(box) || !box.isConnected) {
          away = true;
          break;
        }
      }
      if (away) gone++;
      else if (o.hide) {
        try {
          box.style.setProperty("display", "none", "important");
          hidden++;
        } catch (_) {
        }
      }
    }
    if (o.hide && !inFrame) {
      for (const f of q("iframe")) {
        const id = `${f.getAttribute("id") || ""} ${f.getAttribute("title") || ""} ${f.getAttribute("src") || ""}`;
        let pos = "";
        try {
          pos = g.getComputedStyle(f).position;
        } catch (_) {
        }
        if (/cookie|consent|\bcmp\b|privacy-?manager|sp_message/i.test(id) && (pos === "fixed" || pos === "sticky") && shown(f)) {
          f.style.setProperty("display", "none", "important");
          hidden++;
        }
      }
    }
    return {
      found: boxes.length,
      gone,
      pressed,
      hidden
    };
  }
  function clearMark(mark) {
    const doc = globalThis.document;
    try {
      for (const el of [
        ...doc.querySelectorAll("[data-keystand-t]")
      ]) {
        if (!mark || el.getAttribute("data-keystand-t") === String(mark)) el.removeAttribute("data-keystand-t");
      }
    } catch (_) {
    }
    return true;
  }
  function pageEvent(a) {
    const g = globalThis;
    const doc = g.document;
    if (a.kind === "hover") {
      const el = doc.querySelector(`[data-keystand-t="${String(a.mark).replace(/"/g, "")}"]`);
      if (!el) return {
        ok: false,
        why: "not found"
      };
      for (const t of [
        "pointerover",
        "mouseover",
        "mouseenter",
        "pointermove",
        "mousemove"
      ]) {
        el.dispatchEvent(new g.MouseEvent(t, {
          bubbles: t !== "mouseenter"
        }));
      }
      return {
        ok: true
      };
    }
    if (a.kind === "key") {
      const el = doc.activeElement || doc.body;
      el.dispatchEvent(new g.KeyboardEvent(a.type === "keyUp" ? "keyup" : "keydown", {
        key: a.key,
        bubbles: true
      }));
      return {
        ok: true
      };
    }
    return {
      ok: false,
      why: "unknown event"
    };
  }
  function keyOverlay(a) {
    const g = globalThis;
    const doc = g.document;
    if (a && a.remove) {
      for (const el of [
        ...doc.querySelectorAll("[data-keystand-mask]")
      ]) el.remove();
      return {
        ok: true,
        removed: true
      };
    }
    const KEY_RE2 = /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/;
    const own = (el) => [
      ...el.childNodes || []
    ].filter((n2) => n2.nodeType === 3).map((n2) => n2.data || n2.textContent || "").join(" ");
    const hits = [];
    for (const el of [
      ...doc.querySelectorAll("body *")
    ]) {
      if (el.hasAttribute && el.hasAttribute("data-keystand-mask")) continue;
      const tag = String(el.tagName || "").toLowerCase();
      const v = tag === "input" || tag === "textarea" ? String(el.value || "") : own(el);
      if (KEY_RE2.test(v)) hits.push(el);
    }
    let n = 0;
    for (const el of hits) {
      if (typeof el.getBoundingClientRect !== "function" || typeof doc.createElement !== "function") {
        el.setAttribute("data-keystand-masked", "1");
        n++;
        continue;
      }
      const r = el.getBoundingClientRect();
      const box = doc.createElement("div");
      box.setAttribute("data-keystand-mask", "1");
      box.style.cssText = `position:fixed;left:${r.left - 2}px;top:${r.top - 2}px;width:${r.width + 4}px;height:${r.height + 4}px;background:#000;z-index:2147483647;pointer-events:none`;
      doc.documentElement.appendChild(box);
      n++;
    }
    return {
      ok: true,
      masked: n
    };
  }
  return { FORMAT_V2, isV2Recipe, stepOp, mintIndexV2, readOpV2, locateArgs, doStepFor, onDomains, driveOpenProblem, tabState, fillProblem, renderFill, sensitiveHost, loginOnlyHost, hostOf, v2Locate, refTarget, clearMark, pageEvent, keyOverlay, healable, webmcpScan, webmcpCall, webmcpVet, CREATE_KEY_SOURCE, gmailSearchUrl, gmailSearchRows, gmailOpenRow, gmailLinks, gmailBodyText, gmailOpenThread, gmailExpandNewest, senderMatches, gmailOpenedSender, gmailOpenedMessage, gmailAccount, pickGmailRow, pickGmailLink, extractGmailCode, substituteCode, permsToTick, mintLikeClick, mintGateMessage, hoverReveal, hoverRuleReveals, settleTarget, declineConsent, createFormOpen, mintAftermath, markMasked, openViaSteps, openViaProblem, pinInlinePage, inlineConfirmPage, overlayConfirmPage, markDialogsPage, expirePage, OVERLAY_CONFIRM, overlayAllowed, revokesMany, BULK_RE_SOURCE, multiPageOf, judgeHopPage, pageWordsPage, hopControlPage, markPanelBefore, findPanel, AUTO_SENTENCE, NAMED_METHOD_FIELDS, classify, isUnderstandBox, pickConfirm, pickMenuItem, pickRowControl, saysDelete, typedWord, randPart, listControls, markBefore, openedLayer, pageLook, base64SecretOk, checkVarsFromRecipe, CAPTCHA_SEL, captchaOnPage, cleanEmailConfirm, EMAIL_CONFIRM_SINCE_MIN, emailCodePage, pageButtonPage, revokeLinkOk, subjectOk, readCheckVars, findKeyRowInPage, idPartPage, idTokensOf, idTokensPage, keyPartsOf, partsPairOk, pickIdPart, pickTwoPartSecret, wholeChunksPage, wholeSecretsOf };
})();

if (typeof module !== "undefined") {
  module.exports = KR6;
}
