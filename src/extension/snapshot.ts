// The agent's view of a page (docs/keystand-v2-plan.md §4): a Playwright-MCP-style accessibility snapshot,
//   - heading "API keys" [level=1]
//   - button "Create new secret key" [ref=e3]
//   - textbox "Name" [ref=e4]
// with every key-like string masked, plus refs -> {role, name, selectors} (aria -> text -> CSS alternatives,
// the v2 recipe selector format, so learning can record them). The element map is kept in the page under
// a random per-document epoch; refs from another epoch (after a navigation) are stale.
//
// SELF-CONTAINED: snapshotPage is passed to chrome.scripting.executeScript, which serialises the function,
// so it may not use anything from outside its own body. Built to extension/snapshot.js by
// tools/build_extension.ts (no dependencies). Works on any DOM-like tree: tests use hand-built objects.

// deno-lint-ignore-file no-explicit-any
export interface SnapshotOpts {
  root?: any; // default: document.body
  store?: boolean; // keep the element map in the page (default true when running in a page)
  epoch?: string; // fixed epoch (tests)
  maxNodes?: number; // default 3000
  maxText?: number; // per text line, default 300
  showValues?: string[]; // input values Keystand typed from a template this session; all others are [hidden]
  storeAs?: string; // global name for the element map (default __keystandSnap; replay's locator uses its own)
  host?: string; // the page's host (default location.hostname; tests)
}

export interface SnapshotRef {
  role: string;
  name: string;
  selectors: string[][];
}

export interface Snapshot {
  url: string;
  title: string;
  epoch: string;
  text: string;
  refs: Record<string, SnapshotRef>;
  truncated: boolean;
}

export function snapshotPage(opts?: SnapshotOpts): Snapshot {
  const o: SnapshotOpts = opts || {};
  const g: any = globalThis as any;
  const doc: any = g.document;
  const root: any = o.root || (doc && doc.body);
  const MAX = o.maxNodes || 3000, MAXT = o.maxText || 300;
  const show = new Set((o.showValues || []).map((v) => String(v).replace(/\s+/g, " ").trim()));
  const KEY_RE =
    /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  // A Cloudflare account id is public (src/core/patterns.ts publicCfAccountId): kept right after
  // dash.cloudflare.com/, and on dash.cloudflare.com when labelled "Account ID" (same text or the text just before).
  const host = o.host !== undefined ? o.host : g.location ? String(g.location.hostname || "") : "";
  const cfDash = host === "dash.cloudflare.com";
  const HEX32 = /^[0-9a-f]{32}$/;
  const LABEL_BEFORE = /account id[^\w\n]{0,4}$/i;
  let labelled = false; // the text emitted just before was an "Account ID" label
  const mask = (s: string) => {
    const t = String(s || "");
    return t.replace(KEY_RE, (k: string, off: number) => {
      const keep = HEX32.test(k) &&
        (t.slice(Math.max(0, off - 20), off) === "dash.cloudflare.com/" ||
          (cfDash && (LABEL_BEFORE.test(t.slice(Math.max(0, off - 40), off)) || (labelled && off === 0))));
      return keep ? k : `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`;
    });
  };
  const squash = (s: string) => String(s || "").replace(/\s+/g, " ").trim();
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const isEl = (n: any) => n && n.nodeType === 1;
  const isText = (n: any) => n && n.nodeType === 3;
  const tag = (el: any) => String(el.tagName || "").toLowerCase();
  const attr = (el: any, a: string) => (el.getAttribute ? el.getAttribute(a) : null);
  const kids = (n: any): any[] => [...(n.childNodes || n.children || [])];
  const textOf = (n: any): string => (isText(n) ? String(n.data != null ? n.data : n.textContent || "") : "");

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "title"]);
  const hidden = (el: any): boolean => {
    if (SKIP.has(tag(el))) return true;
    if (el.hasAttribute && (el.hasAttribute("hidden") || el.hasAttribute("inert"))) return true;
    if (attr(el, "aria-hidden") === "true") return true;
    if (tag(el) === "input" && String(attr(el, "type") || "").toLowerCase() === "hidden") return true;
    const st = String(attr(el, "style") || "").replace(/\s+/g, "").toLowerCase();
    if (st.includes("display:none") || st.includes("visibility:hidden")) return true;
    if (typeof g.getComputedStyle === "function" && g.document && el.ownerDocument === g.document) {
      try {
        const cs = g.getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return true;
      } catch (_) { /* not a real element */ }
    }
    return false;
  };

  // id -> element, for aria-labelledby and <label for>
  const byId = new Map<string, any>();
  const labelsFor = new Map<string, any[]>();
  (function index(n: any) {
    if (!isEl(n)) return;
    const id = attr(n, "id");
    if (id && !byId.has(id)) byId.set(id, n);
    if (tag(n) === "label" && attr(n, "for")) {
      const f = attr(n, "for");
      labelsFor.set(f, [...(labelsFor.get(f) || []), n]);
    }
    for (const k of kids(n)) index(k);
  })(root);

  const visibleText = (n: any): string => {
    if (isText(n)) return textOf(n);
    if (!isEl(n) || hidden(n)) return "";
    return kids(n).map(visibleText).join(" ");
  };

  const inputType = (el: any) => String(attr(el, "type") || "text").toLowerCase();
  const implicitRole = (el: any): string | null => {
    const t = tag(el);
    if (/^h[1-6]$/.test(t)) return "heading";
    switch (t) {
      case "a":
      case "area":
        return attr(el, "href") != null ? "link" : null;
      case "button":
        return "button";
      case "summary":
        return "button";
      case "select":
        return el.hasAttribute && (el.hasAttribute("multiple") || Number(attr(el, "size")) > 1)
          ? "listbox"
          : "combobox";
      case "option":
        return "option";
      case "textarea":
        return "textbox";
      case "input": {
        const ty = inputType(el);
        if (["button", "submit", "reset", "image", "file"].includes(ty)) return "button";
        if (ty === "checkbox") return "checkbox";
        if (ty === "radio") return "radio";
        if (ty === "range") return "slider";
        if (ty === "number") return "spinbutton";
        if (ty === "search") return "searchbox";
        return "textbox";
      }
      case "img":
        return attr(el, "alt") === "" ? null : "img";
      case "ul":
      case "ol":
      case "menu":
        return "list";
      case "li":
        return "listitem";
      case "table":
        return "table";
      case "tr":
        return "row";
      case "td":
        return "cell";
      case "th":
        return "columnheader";
      case "nav":
        return "navigation";
      case "main":
        return "main";
      case "header":
        return "banner";
      case "footer":
        return "contentinfo";
      case "aside":
        return "complementary";
      case "form":
        return "form";
      case "dialog":
        return "dialog";
      case "article":
        return "article";
      case "p":
        return "paragraph";
      case "details":
      case "fieldset":
        return "group";
      case "hr":
        return "separator";
      case "progress":
        return "progressbar";
      case "section":
        return attr(el, "aria-label") || attr(el, "aria-labelledby") ? "region" : null;
    }
    return null;
  };
  const roleOf = (el: any): string | null => {
    const r = squash(attr(el, "role") || "").split(" ")[0];
    if (r === "none" || r === "presentation") return null;
    return r || implicitRole(el);
  };

  const FROM_CONTENT = new Set([
    "button",
    "link",
    "heading",
    "cell",
    "columnheader",
    "rowheader",
    "row",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "checkbox",
    "radio",
    "switch",
    "treeitem",
    "tooltip",
  ]);
  const INTERACTIVE = new Set([
    "button",
    "link",
    "textbox",
    "searchbox",
    "checkbox",
    "radio",
    "combobox",
    "listbox",
    "option",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "tab",
    "switch",
    "slider",
    "spinbutton",
    "treeitem",
    "row",
    "dialog",
    "alertdialog",
  ]);
  const FORM = new Set([
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "spinbutton",
    "slider",
    "checkbox",
    "radio",
    "switch",
  ]);

  const nameOf = (el: any, role: string): string => {
    const al = squash(attr(el, "aria-label") || "");
    if (al) return al;
    const lb = squash(attr(el, "aria-labelledby") || "");
    if (lb) {
      const t = squash(lb.split(" ").map((id) => (byId.has(id) ? visibleText(byId.get(id)) : "")).join(" "));
      if (t) return t;
    }
    const t = tag(el);
    if (t === "input" && ["button", "submit", "reset"].includes(inputType(el))) {
      return squash(
        attr(el, "value") || (inputType(el) === "submit" ? "Submit" : inputType(el) === "reset" ? "Reset" : ""),
      );
    }
    if (FORM.has(role) || t === "input" || t === "select" || t === "textarea") {
      const id = attr(el, "id");
      const ls = (id && labelsFor.get(id)) || [];
      let l = squash(ls.map(visibleText).join(" "));
      if (!l) {
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (tag(p) === "label") {
            l = squash(visibleText(p));
            break;
          }
        }
      }
      if (l) return l;
      const ph = squash(attr(el, "placeholder") || "");
      if (ph) return ph;
    }
    if (t === "img" || role === "img") {
      const alt = squash(attr(el, "alt") || "");
      if (alt) return alt;
    }
    if (FROM_CONTENT.has(role)) {
      const c = squash(visibleText(el));
      if (c) return c;
    }
    return squash(attr(el, "title") || "");
  };

  // ---- CSS selector alternatives (stable attributes only; never per-account values) ----
  const LONG_DIGITS = /\d{3,}|:r[0-9a-z]+:/i;
  const stableVal = (v: string | null) =>
    !!v && v.length <= 40 && !LONG_DIGITS.test(v) && !new RegExp(KEY_RE.source).test(v) && !v.includes("@");
  const q = (v: string) => '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const simpleId = (v: string) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(v);
  const nth = (el: any) => {
    const p = el.parentElement;
    if (!p) return "";
    const same = kids(p).filter((k: any) => isEl(k) && tag(k) === tag(el));
    return same.length > 1 ? `:nth-of-type(${same.indexOf(el) + 1})` : "";
  };
  const cssFor = (el: any): string | null => {
    const id = attr(el, "id");
    if (id && stableVal(id)) return simpleId(id) ? `#${id}` : `[id=${q(id)}]`;
    for (const a of ["data-testid", "data-test", "data-qa", "name"]) {
      const v = attr(el, a);
      if (v && stableVal(v)) return `${tag(el)}[${a}=${q(v)}]`;
    }
    const parts: string[] = [];
    let cur = el;
    for (let depth = 0; cur && isEl(cur) && depth < 4; depth++) {
      const cid = depth > 0 ? attr(cur, "id") : null;
      if (cid && stableVal(cid) && simpleId(cid)) {
        parts.unshift(`#${cid}`);
        break;
      }
      if (tag(cur) === "body") break;
      parts.unshift(tag(cur) + nth(cur));
      cur = cur.parentElement;
    }
    return parts.length ? parts.join(" > ") : null;
  };

  // ---- walk ----
  type Node = { role: string; name: string; attrs: string[]; ref?: string; value?: string; children: Item[] };
  type Item = Node | { text: string };
  const refs: Record<string, SnapshotRef> = {};
  const els = new Map<string, any>();
  let nRef = 0, count = 0, truncated = false;

  const walk = (n: any): Item[] => {
    if (count >= MAX) {
      truncated = true;
      return [];
    }
    if (isText(n)) {
      const t = squash(textOf(n));
      return t ? [{ text: t }] : [];
    }
    if (!isEl(n) || hidden(n)) return [];
    count++;
    const role = roleOf(n);
    const childItems = (): Item[] => {
      const out: Item[] = [];
      for (const k of kids(n)) {
        for (const it of walk(k)) {
          const last = out[out.length - 1];
          if ("text" in it && last && "text" in last) last.text = squash(last.text + " " + it.text);
          else out.push(it);
        }
      }
      return out;
    };
    if (!role) return childItems(); // generic: flatten
    const name = clip(mask(nameOf(n, role)), 100);
    const attrs: string[] = [];
    const t = tag(n);
    const hm = t.match(/^h([1-6])$/);
    if (role === "heading") attrs.push(`level=${attr(n, "aria-level") || (hm ? hm[1] : "2")}`);
    if (role === "checkbox" || role === "radio" || role === "switch") {
      const c = attr(n, "aria-checked") ??
        (n.checked || (n.hasAttribute && n.hasAttribute("checked")) ? "true" : "false");
      if (c === "true") attrs.push("checked");
    }
    if (attr(n, "aria-expanded") === "true") attrs.push("expanded");
    if (attr(n, "aria-selected") === "true") attrs.push("selected");
    if ((n.hasAttribute && n.hasAttribute("disabled")) || attr(n, "aria-disabled") === "true") attrs.push("disabled");
    const node: Node = { role, name, attrs, children: [] };
    if (FORM.has(role) && role !== "checkbox" && role !== "radio" && role !== "switch") {
      const isPw = t === "input" && inputType(n) === "password";
      const v = n.value != null ? String(n.value) : attr(n, "value") || (t === "textarea" ? visibleText(n) : "");
      // Values are hidden unless Keystand typed them from a template in this session (showValues).
      if (v) node.value = !isPw && show.has(squash(v)) ? clip(mask(squash(v)), MAXT) : "[hidden]";
    }
    if (INTERACTIVE.has(role)) {
      node.ref = "e" + ++nRef;
      const sels: string[][] = [];
      if (name) sels.push([`aria/${name}[role="${role}"]`]);
      const txt = FROM_CONTENT.has(role) ? clip(mask(squash(visibleText(n))), 100) : "";
      if (txt) sels.push([`text/${txt}`]);
      const css = cssFor(n);
      if (css) sels.push([css]);
      // opener: it says it opens a menu or dialog (the helper's mint gate lets a plain click through)
      const pop = attr(n, "aria-haspopup");
      const opener = (pop != null && pop !== "false") || attr(n, "aria-expanded") != null;
      refs[node.ref] = { role, name, selectors: sels, ...(opener ? { opener: true } : {}) };
      els.set(node.ref, n);
    }
    const kidsOut = role === "textbox" || role === "searchbox" ? [] : childItems();
    // a name taken from content already says what the text children say
    const nameFromContent = FROM_CONTENT.has(role) && !attr(n, "aria-label");
    node.children = nameFromContent ? kidsOut.filter((k) => !("text" in k)) : kidsOut;
    return [node];
  };

  const items = root ? walk(root) : [];
  const yq = (s: string) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const lines: string[] = [];
  const emit = (it: Item, depth: number) => {
    const pad = "  ".repeat(depth);
    if ("text" in it) {
      lines.push(`${pad}- text: ${yq(clip(mask(it.text), MAXT))}`);
      labelled = /^account id:?$/i.test(squash(it.text));
      return;
    }
    if (it.name || it.ref) labelled = /^account id:?$/i.test(squash(it.name || "")); // unnamed containers keep it
    let line = `${pad}- ${it.role}`;
    if (it.name) line += ` ${yq(it.name)}`;
    for (const a of it.attrs) line += ` [${a}]`;
    if (it.ref) line += ` [ref=${it.ref}]`;
    if (it.children.length) line += ":";
    else if (it.value !== undefined) line += `: ${yq(it.value)}`;
    lines.push(line);
    for (const c of it.children) emit(c, depth + 1);
  };
  for (const it of items) emit(it, 0);

  const epoch = o.epoch || Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const store = o.store !== undefined ? o.store : !!(doc && !o.root);
  if (store) g[o.storeAs || "__keystandSnap"] = { epoch, url: g.location ? String(g.location.href) : "", els };
  return {
    url: g.location && !o.root ? String(g.location.href) : "",
    title: doc && !o.root ? mask(String(doc.title || "")) : "",
    epoch,
    text: lines.join("\n"),
    refs,
    truncated,
  };
}
