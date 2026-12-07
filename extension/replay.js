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
    "id.apple.com",
    "github.com"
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
    const KEY = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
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
      const KEYX = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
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
    const KEY = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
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
              type: "keystand.mint",
              label: describeSels(p.selectors)
            };
          case "keystand.fill":
            return {
              kind: "act",
              action: "fill",
              selectors: p.selectors,
              value: p.value,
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
      "in:anywhere",
      "-in:trash",
      `after:${epoch}`
    ];
    const from = String(o.from ?? "").trim();
    if (from) q.push(`from:${from}`);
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
  function pickGmailRow(rows, o) {
    const list = Array.isArray(rows) ? rows : [];
    const from = String(o.from ?? "").trim().toLowerCase();
    const i = from ? list.findIndex((r) => String(r?.email || "").toLowerCase().includes(from) || String(r?.text || "").toLowerCase().includes(from)) : list.length ? 0 : -1;
    if (i < 0) return -1;
    const at = list[i].at;
    const now = typeof o.now === "number" ? o.now : Date.now();
    const since = numInRange(o.sinceMinutes, 1, 120, 15);
    if (typeof at === "number" && Number.isFinite(at) && (at < now - (since + 1) * 6e4 || at > now + 5 * 6e4)) {
      return -1;
    }
    return i;
  }
  function substituteCode(value, code) {
    return String(value).replace(/\{code\}/g, code);
  }
  function gmailSearchRows(_arg) {
    const rows = [];
    for (const tr of Array.from(document.querySelectorAll("tr.zA"))) {
      const em = tr.querySelector(".yW span[email]") || tr.querySelector("span[email]");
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
      const th = tr.querySelector("[data-legacy-thread-id]");
      const tid = th ? String(th.getAttribute("data-legacy-thread-id") || "") : "";
      if (text) {
        rows.push({
          email: em && em.getAttribute ? String(em.getAttribute("email") || "") : "",
          text,
          at,
          thread: /^[0-9a-f]{8,24}$/i.test(tid) ? tid : ""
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
  function gmailOpenRow(n) {
    const rows = Array.from(document.querySelectorAll("tr.zA"));
    const tr = rows[Math.max(0, Math.min(rows.length - 1, Number(n) || 0))];
    if (!tr) return false;
    const t = tr.querySelector("div[role=link], .xS") || tr;
    t.click();
    return true;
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
    for (const a of Array.from(document.querySelectorAll("div.a3s a[href], div.ii a[href]"))) {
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
  function onDomains(url, domains) {
    try {
      const u = new URL(String(url));
      const h = u.hostname.toLowerCase();
      return u.protocol === "https:" && !u.username && !u.password && !u.port && Array.isArray(domains) && domains.some((d) => typeof d === "string" && (h === d || h.endsWith("." + d)));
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
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const textOf = (el) => norm(el.innerText || el.value || el.getAttribute && el.getAttribute("aria-label") || el.title);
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
        const name = norm(m ? m[1] : last.slice(5)), role = m ? m[2] : null;
        const hit = Object.keys(refs).filter((id) => norm(refs[id].name) === name && (role ? refs[id].role === role : !CONTAINERS.includes(refs[id].role))).map((id) => els.get(id)).filter((el) => el && visible(el) && (root === doc || root.contains(el)));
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
        const t = norm(last.slice(5));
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
        ].filter((el) => visible(el) && norm(el.innerText).includes(t));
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
    let n = el;
    while (n && n !== doc.documentElement) n = n.parentElement || n.getRootNode && n.getRootNode().host || null;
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
    for (let p = el, i = 0; p && p !== doc.documentElement && i < 40 && !hiddenReason; p = p.parentElement, i++) {
      const st = {};
      for (const part of String(p.getAttribute && p.getAttribute("style") || "").split(";")) {
        const k = part.indexOf(":");
        if (k > 0) st[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim().toLowerCase();
      }
      if (typeof g.getComputedStyle === "function" && p.ownerDocument === doc) {
        try {
          const cs = g.getComputedStyle(p);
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
      } else if (p.getAttribute && p.getAttribute("aria-hidden") === "true") hiddenReason = "aria-hidden";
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
    return {
      ok: true,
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
    const KEY_RE2 = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/;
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
  return { FORMAT_V2, isV2Recipe, stepOp, mintIndexV2, readOpV2, locateArgs, doStepFor, onDomains, driveOpenProblem, tabState, fillProblem, renderFill, sensitiveHost, loginOnlyHost, hostOf, v2Locate, refTarget, clearMark, pageEvent, keyOverlay, healable, webmcpScan, webmcpCall, webmcpVet, CREATE_KEY_SOURCE, gmailSearchUrl, gmailSearchRows, gmailOpenRow, gmailLinks, gmailBodyText, gmailOpenThread, gmailExpandNewest, pickGmailRow, pickGmailLink, extractGmailCode, substituteCode, permsToTick };
})();

if (typeof module !== "undefined") {
  module.exports = KR6;
}
