// A tiny DOM for running the engine's in-page functions under Node (no jsdom, no browser).
// Supports what extension/engine.js uses: elements built from a JSON tree, attributes, text,
// visibility (the `hidden` attribute), value setters on the prototype (React-style fills),
// click handlers, events, and the selector subset: tag, #id, .class, [attr], [attr=v], [attr="v"],
// [attr^=v], [attr*=v], [attr$=v], [attr=v i], :not(<compound>), :first-child, :last-child, :autofill (attr "is:autofill"), descendant (space) and child (>) combinators, comma lists.
// Open shadow roots ({"shadow": [children...]} in the attrs, or el.attachShadow()) and checkVisibility() (false inside
// a closed <details>, like Chromium's content-visibility: hidden).
//
// Tree format: ["tag", {attrs..., "on:click": fn}, child, "text", ...]  (attrs object optional).

class Node_ {
  constructor() { this.parentElement = null; this.children = []; this.childNodes = []; }
}

class TextNode extends Node_ {
  constructor(t) { super(); this.data = String(t); this.nodeType = 3; }
  get textContent() { return this.data; }
  get nodeValue() { return this.data; }
}

class Element extends Node_ {
  constructor(tag, attrs = {}) {
    super();
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this._attrs = new Map();
    this._listeners = {};
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith("on:")) this.addEventListener(k.slice(3), v);
      else if (k === "is:autofill") this._autofilled = !!v; // Chrome's autofill state (matches :autofill)
      else if (k === "shadow") continue; // built by build()
      else this._attrs.set(k, String(v));
    }
  }
  // attributes
  getAttribute(n) { return this._attrs.has(n) ? this._attrs.get(n) : null; }
  setAttribute(n, v) { this._attrs.set(n, String(v)); }
  removeAttribute(n) { this._attrs.delete(n); }
  hasAttribute(n) { return this._attrs.has(n); }
  get attributes() { return [...this._attrs].map(([name, value]) => ({ name, value })); }
  get id() { return this.getAttribute("id") || ""; }
  get title() { return this.getAttribute("title") || ""; }
  get name() { return this.getAttribute("name") || ""; }
  get type() { return (this.getAttribute("type") || "").toLowerCase(); }
  get placeholder() { return this.getAttribute("placeholder") || ""; }
  get target() { return this.getAttribute("target") || ""; }
  get labels() { return []; }
  // tree
  append(...kids) {
    for (const k of kids) {
      const n = typeof k === "string" ? new TextNode(k) : k;
      n.parentElement = this;
      this.childNodes.push(n);
      if (n instanceof Element) this.children.push(n);
    }
  }
  remove() {
    const p = this.parentElement;
    if (!p) return;
    p.childNodes = p.childNodes.filter((n) => n !== this);
    p.children = p.children.filter((n) => n !== this);
    this.parentElement = null;
  }
  get previousElementSibling() { const s = this.parentElement ? this.parentElement.children : []; const i = s.indexOf(this); return i > 0 ? s[i - 1] : null; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(t) { this.childNodes = []; this.children = []; this.append(String(t)); }
  get hiddenHere() { return this.hasAttribute("hidden"); }
  get isVisible() { for (let n = this; n; n = n.parentElement || n._host) if (n.hiddenHere) return false; return true; }
  // The browser's checkVisibility(): no box, or skipped content (a closed <details> hides all but its <summary>).
  checkVisibility() {
    if (!this.isVisible) return false;
    for (let n = this; n.parentElement || n._host; n = n.parentElement || n._host) {
      const p = n.parentElement;
      if (p && p.tagName === "DETAILS" && !p.hasAttribute("open") && n.tagName !== "SUMMARY") return false;
    }
    return true;
  }
  attachShadow() { const r = new Element("#shadow-root"); r._host = this; r.host = this; this.shadowRoot = r; return r; }
  get innerText() {
    if (!this.isVisible) return "";
    const block = /^(DIV|P|LI|TR|H\d|DIALOG|SECTION|UL|OL|TABLE|TBODY)$/;
    return this.childNodes.map((n) => (n instanceof Element ? (n.hiddenHere ? "" : n.innerText + (block.test(n.tagName) ? "\n" : /^(TD|TH)$/.test(n.tagName) ? "\t" : "")) : n.textContent)).join("");
  }
  get offsetWidth() { return this.isVisible ? 10 : 0; }
  get offsetHeight() { return this.isVisible ? 10 : 0; }
  get offsetParent() { return this.isVisible ? (this.parentElement || null) : null; }
  getClientRects() { return this.isVisible ? [{}] : []; }
  scrollIntoView() {}
  get isConnected() { let n = this; while (n.parentElement || n._host) n = n.parentElement || n._host; return n.tagName === "HTML"; }
  contains(o) { for (let n = o; n; n = n.parentElement) if (n === this) return true; return false; }
  // events
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  dispatchEvent(ev) {
    for (let n = this; n; n = ev.bubbles ? n.parentElement : null) {
      for (const fn of (n._listeners[ev.type] || [])) fn.call(n, ev, n);
      if (!ev.bubbles) break;
    }
    return true;
  }
  click() { if (!this.hasAttribute("disabled")) this.dispatchEvent({ type: "click", bubbles: true, target: this }); }
  // selectors
  matches(sel) { return parseList(sel).some((complex) => matchComplex(this, complex)); }
  closest(sel) { for (let n = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) {
    const list = parseList(sel);
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (list.some((cx) => matchComplex(c, cx, this))) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getElementsByTagName(t) { return this.querySelectorAll(t); }
}

// Inputs keep `value` as an accessor on their own prototype, like the browser (doStep uses the setter).
class InputElement extends Element {
  constructor(tag, attrs) { super(tag, attrs); this._value = (attrs && attrs.value) || ""; }
  get value() { return this._value; }
  set value(v) { this._value = String(v); }
  get checked() { return this._checked ?? this.hasAttribute("checked"); }
  set checked(v) { this._checked = !!v; }
  click() {
    if (this.hasAttribute("disabled")) return;
    if (this.type === "checkbox" || this.type === "radio") this.checked = this.type === "radio" ? true : !this.checked;
    super.click();
  }
}
class SelectElement extends Element {
  get options() { return this.querySelectorAll("option").map((o) => ({ text: o.textContent, value: o.getAttribute("value") ?? o.textContent, disabled: o.hasAttribute("disabled") })); }
  get value() { return this._value ?? (this.options[0] || {}).value; }
  set value(v) { this._value = String(v); }
}

// ---- selector engine (small subset) ----
function scan(s, onChar) {
  let depth = 0, q = null;
  for (const c of s) {
    if (q) { if (c === q) q = null; onChar(c, false); continue; }
    if (c === '"' || c === "'") q = c;
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    onChar(c, depth === 0 && !q);
  }
}
function parseList(sel) {
  const complexes = [];
  let cur = "";
  scan(sel, (c, top) => { if (top && c === ",") { complexes.push(cur); cur = ""; } else cur += c; });
  complexes.push(cur);
  return complexes.map((x) => x.trim()).filter(Boolean).map((complex) => {
    const parts = [];
    let buf = "";
    const flush = () => { if (buf.trim()) parts.push(buf.trim()); buf = ""; };
    scan(complex, (c, top) => {
      if (top && (c === " " || c === ">")) { flush(); if (c === ">") parts.push(">"); } else buf += c;
    });
    flush();
    return parts;
  });
}
const COMPOUND_RE = /(\*|[a-zA-Z][a-zA-Z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([\^*$]?)=("[^"]*"|'[^']*'|[^\]\s]*)(?:\s+(i))?)?\]|:not\(([^)]*)\)|:(first|last)-child|:((?:-webkit-)?autofill)/g;
function matchCompound(el, comp) {
  let used = 0;
  for (const m of comp.matchAll(COMPOUND_RE)) {
    if (m.index !== used) return false;
    used = m.index + m[0].length;
    if (m[1] && m[1] !== "*" && el.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && el.getAttribute("id") !== m[2]) return false;
    if (m[3] && !(el.getAttribute("class") || "").split(/\s+/).includes(m[3])) return false;
    if (m[4]) {
      let v = el.getAttribute(m[4]);
      if (v === null) return false;
      if (m[6] !== undefined) {
        let want = m[6].replace(/^["']|["']$/g, "");
        if (m[7]) { v = v.toLowerCase(); want = want.toLowerCase(); }
        const op = m[5];
        if (op === "" && v !== want) return false;
        if (op === "^" && !v.startsWith(want)) return false;
        if (op === "*" && !v.includes(want)) return false;
        if (op === "$" && !v.endsWith(want)) return false;
      }
    }
    if (m[8] !== undefined && matchCompound(el, m[8].trim())) return false;
    if (m[10] && !el._autofilled) return false;
    if (m[9]) { const sib = el.parentElement ? el.parentElement.children : [el]; if (sib[m[9] === "first" ? 0 : sib.length - 1] !== el) return false; }
  }
  return used === comp.length;
}
function matchComplex(el, parts, scope) {
  let i = parts.length - 1;
  if (!matchCompound(el, parts[i])) return false;
  let n = el;
  for (i--; i >= 0; i--) {
    if (parts[i] === ">") {
      i--;
      n = n.parentElement;
      if (!n || n === scope || !matchCompound(n, parts[i])) return false;
    } else {
      do { n = n.parentElement; } while (n && n !== scope && !matchCompound(n, parts[i]));
      if (!n || n === scope) return false;
    }
  }
  return true;
}

// ---- building pages ----
function build(tree) {
  if (typeof tree === "string") return tree;
  const [tag, maybeAttrs, ...rest] = tree;
  const hasAttrs = maybeAttrs && typeof maybeAttrs === "object" && !Array.isArray(maybeAttrs);
  const attrs = hasAttrs ? maybeAttrs : {};
  const kids = hasAttrs ? rest : [maybeAttrs, ...rest].filter((x) => x !== undefined);
  const t = tag.toLowerCase();
  const el = t === "input" || t === "textarea" ? new InputElement(tag, attrs) : t === "select" ? new SelectElement(tag, attrs) : new Element(tag, attrs);
  for (const k of kids) el.append(build(k));
  if (Array.isArray(attrs.shadow)) { const r = el.attachShadow(); for (const k of attrs.shadow) r.append(build(k)); }
  return el;
}

// Text nodes and character boxes for the revoke's drawn-name check. A crude layout: a character is 5px wide, text in
// inline elements touches, a table cell starts 10px on, a block element starts a new line. Real layout: real Chromium.
function layout() {
  const place = (node) => {
    let root = node;
    while (root.parentElement || root._host) root = root.parentElement || root._host;
    let x = 0, y = 0, found = null;
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (found) return;
        if (c === node) { found = { x, y }; return; }
        if (c instanceof Element) {
          if (/^(TD|TH)$/.test(c.tagName)) x += 10;
          if (/^(DIV|P|LI|TR|H\d)$/.test(c.tagName)) { x = 0; y += 20; }
          walk(c);
        } else x += c.data.length * 5;
      }
    };
    walk(root);
    return found;
  };
  return {
    createTreeWalker(el) {
      const nodes = [];
      const walk = (n) => { for (const c of n.childNodes) if (c instanceof Element) walk(c); else nodes.push(c); };
      walk(el);
      let i = 0;
      return { nextNode: () => nodes[i++] || null };
    },
    createRange() {
      let node = null, at = 0;
      return {
        setStart(n, i) { node = n; at = i; },
        setEnd() {},
        getClientRects() {
          if (!node.parentElement || !node.parentElement.isVisible) return [];
          const p = place(node), left = p.x + at * 5;
          return [{ left, right: left + 5, top: p.y, bottom: p.y + 16, width: 5, height: 16 }];
        },
      };
    },
  };
}

// Install a page as the global document/window. Returns the document.
function install(tree, { url = "https://app.example.com/keys" } = {}) {
  const html = new Element("html");
  const body = build(tree[0] === "body" ? tree : ["body", tree]);
  html.append(body);
  const document = {
    documentElement: html, body,
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    getElementsByTagName: (t) => html.getElementsByTagName(t),
    getElementById: (id) => html.querySelectorAll("[id]").find((e) => e.getAttribute("id") === id) || null,
    title: "",
    ...layout(),
  };
  for (const k of Object.keys(globalThis).filter((k) => k.startsWith("__ks") || k.startsWith("__keystand") || k.startsWith("__keyrack"))) delete globalThis[k];
  globalThis.document = document;
  globalThis.window = globalThis;
  const u = (() => { try { return new URL(url); } catch (_) { return null; } })();
  globalThis.location = { href: url, ...(u ? { origin: u.origin, hostname: u.hostname, pathname: u.pathname } : {}) };
  // Event classes the engine constructs (node has Event but no MouseEvent/PointerEvent/KeyboardEvent)
  class MiniEvent { constructor(type, o = {}) { Object.assign(this, o); this.type = type; this.bubbles = !!o.bubbles; } }
  for (const k of ["MouseEvent", "PointerEvent", "KeyboardEvent"]) if (typeof globalThis[k] !== "function") globalThis[k] = MiniEvent;
  return document;
}

module.exports = { Element, InputElement, SelectElement, build, install };
