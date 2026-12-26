// The snapshot: one compact, named view of any page, for the screen classifier (screen.ts) and the reach loop (reach.ts).
//
// Two sources, one shape:
//   aria  Playwright's own aria snapshot (`page.ariaSnapshotJSON({ mode: "ai" })`, playwright-core 1.66): roles, accessible
//         names, states, dialog/menu/iframe containment and a ref per node. Used when the page object has it and it answers
//         inside the budget.
//   dom   the DOM walk with nameOf() (name_of.ts): what the loop used before, kept as the fallback for a core or a bridge
//         that does not answer.
// Either way the result is WORDS ONLY. A text field's typed value is never kept (the aria tree carries it, a password's
// too: it is dropped while the tree is read, and only "empty" / "filled" stays). Every name and text is scrubbed: key-like
// strings and emails are masked, long digit runs dropped. Nothing here clicks; the DOM walk may tag the controls it lists
// (data-ks-snap) so a later press can find exactly the node it looked at.
//
// The text form is one line per control: `[n] role "name" state (container)`, e.g.
//   heading "API keys"
//   [3] checkbox "I agree to the Terms" unticked required
//   [7] button "Create key" disabled (dialog "Create API Key")
// `toLines` writes it, `parseLines` reads it back (the fixtures in tests/fixtures/screens are written in it).
import { maskKeyLike } from "../core/patterns.ts";
import { nameOf } from "./name_of.ts";
import { CAPTCHA_SEL, captchaOnPage } from "../core/captcha.ts";
import { navFlag } from "./nav_flags.ts";

export const SNAP_ROLES = [
  "button",
  "link",
  "checkbox",
  "radio",
  "textbox",
  "combobox",
  "option",
  "menuitem",
  "tab",
  "switch",
  "slider",
] as const;
export type SnapRole = typeof SNAP_ROLES[number];
export type Container = "page" | "dialog" | "menu" | "iframe" | "banner";
/** An input's kind, when the page says it (never its value). */
export type FieldType = "password" | "email" | "tel" | "otp" | "card" | "number" | "search" | "url" | "text";

export interface SnapNode {
  /** the number in the listing, from 1 */
  n: number;
  role: SnapRole;
  /** the control's name in words (scrubbed) */
  name: string;
  /** a checkbox, radio, switch, option or pressed button: ticked or not (absent: the control has no such state) */
  ticked?: boolean;
  disabled?: boolean;
  required?: boolean;
  expanded?: boolean;
  /** a text field: nothing typed in it (true) or something (false). A flag, never the value. */
  empty?: boolean;
  type?: FieldType;
  /** which question group the control belongs to (radios of one question share a number) */
  group?: number;
  in: Container;
  /** the dialog's own name, when it has one */
  inName?: string;
  /** how a press finds this node again: an aria ref or the walk's tag. Never printed. */
  ref?: string;
}

export interface SnapSigns {
  /** a CAPTCHA the person can see is on the page (src/core/captcha.ts: invisible badges and hidden widgets don't count) */
  captcha: boolean;
  /** a card field drawn by a payment provider's frame (Stripe, Braintree, PayPal) is shown: no field of the page's own */
  card?: boolean;
  /** a modal layer covers the page (an open modal dialog or a full-page overlay) */
  cover: boolean;
}

export interface Snap {
  host: string;
  path: string;
  source: "aria" | "dom" | "lines";
  headings: Array<{ text: string; in: Container }>;
  /** short lines of page text (alerts, status lines, short paragraphs), scrubbed */
  texts: string[];
  nodes: SnapNode[];
  /** each list or table row, as scrubbed words: what "a new row" is judged by */
  rows: string[];
  signs: SnapSigns;
  /** the page held more than the caps: the rest was dropped */
  truncated: boolean;
}

/** The page's own address in URL form, for the recipe-domain check and the wording rules. Nothing is fetched. */
export const addressOf = (snap: { host: string; path: string }): string => `https://${snap.host}${snap.path}`;

export const CAPS = { nodes: 120, headings: 10, texts: 14, rows: 40, name: 80, text: 140, chars: 6000 } as const;

// ---------- scrubbing ----------
const EMAIL = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/gi;

/** Words as a snapshot keeps them: whitespace folded, key-like strings and emails masked, digit runs over 6 dropped, cut. */
export function words(s: unknown, max: number = CAPS.name): string {
  let t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  t = maskKeyLike(t).replace(/\[KEY-LIKE[^\]]*\]/g, "<masked>");
  t = t.replace(EMAIL, "<email>");
  // a long unbroken token of key characters that the 24-character rule missed (a short key, a hash, an id)
  t = t.replace(/(?<![A-Za-z0-9_\-])(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{16,}/g, "<masked>");
  t = t.replace(/\d{7,}/g, "<digits>");
  return t.slice(0, max).trim();
}

// ---------- the text form ----------
const q = (s: string) => `"${s.replace(/"/g, "'")}"`;
const where = (c: Container, name?: string) => c === "page" ? "" : ` (${c}${name ? ` ${q(name)}` : ""})`;

export function nodeLine(n: SnapNode): string {
  const st: string[] = [];
  if (n.type) st.push(`type=${n.type}`);
  if (n.ticked !== undefined) st.push(n.ticked ? "ticked" : "unticked");
  if (n.empty !== undefined) st.push(n.empty ? "empty" : "filled");
  if (n.required) st.push("required");
  if (n.disabled) st.push("disabled");
  if (n.expanded) st.push("expanded");
  if (n.group !== undefined) st.push(`group=${n.group}`);
  return `[${n.n}] ${n.role} ${q(n.name)}${st.length ? " " + st.join(" ") : ""}${where(n.in, n.inName)}`;
}

/** The whole snapshot as lines, capped at `maxChars` (controls come last and are the ones cut). */
export function toLines(snap: Snap, maxChars: number = CAPS.chars): string[] {
  const out: string[] = [];
  if (snap.signs.captcha) out.push("sign captcha");
  if (snap.signs.card) out.push("sign card-frame");
  if (snap.signs.cover) out.push("sign cover");
  for (const h of snap.headings) out.push(`heading ${q(h.text)}${where(h.in)}`);
  for (const t of snap.texts) out.push(`text ${q(t)}`);
  for (const r of snap.rows) out.push(`row ${q(r)}`);
  let used = out.reduce((a, l) => a + l.length + 1, 0);
  for (const n of snap.nodes) {
    const l = nodeLine(n);
    if (used + l.length + 1 > maxChars) {
      out.push("...");
      break;
    }
    out.push(l);
    used += l.length + 1;
  }
  return out;
}

const NODE_LINE = /^\[(\d+)\]\s+([a-z]+)\s+"([^"]*)"(.*)$/;
const TAIL = /\s*\((page|dialog|menu|iframe|banner)(?:\s+"([^"]*)")?\)\s*$/;

/** A snapshot from its text form (fixtures, capsules). Unknown lines are ignored; nothing is invented. */
export function parseLines(lines: string[], at: { host?: string; path?: string } = {}): Snap {
  const snap: Snap = {
    host: at.host ?? "app.example.test",
    path: at.path ?? "/",
    source: "lines",
    headings: [],
    texts: [],
    nodes: [],
    rows: [],
    signs: { captcha: false, cover: false },
    truncated: false,
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "sign captcha") snap.signs.captcha = true;
    else if (line === "sign card-frame") snap.signs.card = true;
    else if (line === "sign cover") snap.signs.cover = true;
    else if (line === "...") snap.truncated = true;
    else if (/^heading "/.test(line)) {
      const tail = line.match(TAIL);
      const text = (tail ? line.slice(0, tail.index) : line).replace(/^heading "/, "").replace(/"\s*$/, "");
      snap.headings.push({ text, in: (tail?.[1] ?? "page") as Container });
    } else if (/^text "/.test(line)) snap.texts.push(line.replace(/^text "/, "").replace(/"\s*$/, ""));
    else if (/^row "/.test(line)) snap.rows.push(line.replace(/^row "/, "").replace(/"\s*$/, ""));
    else {
      const m = line.match(NODE_LINE);
      if (!m || !(SNAP_ROLES as readonly string[]).includes(m[2])) continue;
      let rest = m[4];
      const tail = rest.match(TAIL);
      if (tail) rest = rest.slice(0, tail.index);
      const tok = rest.trim().split(/\s+/).filter(Boolean);
      const node: SnapNode = { n: Number(m[1]), role: m[2] as SnapRole, name: m[3], in: "page" };
      for (const t of tok) {
        if (t === "ticked") node.ticked = true;
        else if (t === "unticked") node.ticked = false;
        else if (t === "empty") node.empty = true;
        else if (t === "filled") node.empty = false;
        else if (t === "required") node.required = true;
        else if (t === "disabled") node.disabled = true;
        else if (t === "expanded") node.expanded = true;
        else if (/^type=[a-z]+$/.test(t)) node.type = t.slice(5) as FieldType;
        else if (/^group=\d+$/.test(t)) node.group = Number(t.slice(6));
      }
      if (tail) {
        node.in = tail[1] as Container;
        if (tail[2]) node.inName = tail[2];
      }
      snap.nodes.push(node);
    }
  }
  return snap;
}

// ---------- the diff ----------
export interface SnapDiff {
  /** anything at all is different */
  changed: boolean;
  /** the address changed */
  moved: boolean;
  /** containers the second snapshot has and the first had not: what a press opened */
  opened: Array<{ in: Container; name?: string }>;
  closed: Array<{ in: Container; name?: string }>;
  /** controls that are new, and the ones that went (by role, name and container; duplicates counted) */
  added: SnapNode[];
  removed: SnapNode[];
  /** the same control with another state: ticked, disabled, expanded, empty */
  toggled: SnapNode[];
  newRows: string[];
  goneRows: string[];
  newHeadings: string[];
  newTexts: string[];
}

const nodeKey = (n: SnapNode) => `${n.role}|${n.name}|${n.in}|${n.inName ?? ""}`;
const stateKey = (n: SnapNode) =>
  [n.ticked === undefined ? "-" : n.ticked ? 1 : 0, n.disabled ? 1 : 0, n.expanded ? 1 : 0, n.empty ? 1 : 0].join("");
const boxKey = (c: { in: Container; name?: string }) => `${c.in}|${c.name ?? ""}`;

function boxes(s: Snap): Array<{ in: Container; name?: string }> {
  const seen = new Map<string, { in: Container; name?: string }>();
  for (const n of s.nodes) {
    if (n.in === "page") continue;
    const b = { in: n.in, ...(n.inName ? { name: n.inName } : {}) };
    seen.set(boxKey(b), b);
  }
  for (const h of s.headings) {
    if (h.in !== "page" && !seen.has(boxKey({ in: h.in }))) seen.set(`${h.in}|`, { in: h.in });
  }
  // a dialog known by its name and by a nameless heading is one dialog
  const named = new Set([...seen.values()].filter((b) => b.name).map((b) => b.in));
  return [...seen.values()].filter((b) => b.name || !named.has(b.in));
}

/** Left-over items of `b` once every item of `a` with the same key has been taken away (a multiset difference). */
function minus<T>(b: T[], a: T[], key: (x: T) => string): T[] {
  const have = new Map<string, number>();
  for (const x of a) have.set(key(x), (have.get(key(x)) ?? 0) + 1);
  const out: T[] = [];
  for (const x of b) {
    const k = key(x), n = have.get(k) ?? 0;
    if (n > 0) have.set(k, n - 1);
    else out.push(x);
  }
  return out;
}

/** What is different between two looks at the page: what a press opened or closed, and the rows a list gained. */
export function diffSnaps(a: Snap, b: Snap): SnapDiff {
  const ba = boxes(a), bb = boxes(b);
  const added = minus(b.nodes, a.nodes, nodeKey), removed = minus(a.nodes, b.nodes, nodeKey);
  const before = new Map<string, string[]>();
  for (const n of a.nodes) before.set(nodeKey(n), [...(before.get(nodeKey(n)) ?? []), stateKey(n)]);
  const toggled: SnapNode[] = [];
  for (const n of b.nodes) {
    const was = before.get(nodeKey(n));
    if (!was?.length) continue;
    const at = was.indexOf(stateKey(n));
    if (at >= 0) was.splice(at, 1);
    else {
      was.shift();
      toggled.push(n);
    }
  }
  const id = (x: string) => x;
  const d: SnapDiff = {
    changed: false,
    moved: a.host !== b.host || a.path !== b.path,
    opened: minus(bb, ba, boxKey),
    closed: minus(ba, bb, boxKey),
    added,
    removed,
    toggled,
    newRows: minus(b.rows, a.rows, id),
    goneRows: minus(a.rows, b.rows, id),
    newHeadings: minus(b.headings.map((h) => h.text), a.headings.map((h) => h.text), id),
    newTexts: minus(b.texts, a.texts, id),
  };
  d.changed = d.moved || a.signs.captcha !== b.signs.captcha || a.signs.cover !== b.signs.cover ||
    [d.opened, d.closed, d.added, d.removed, d.toggled, d.newRows, d.goneRows, d.newHeadings, d.newTexts]
      .some((x) => x.length > 0);
  return d;
}

/** The diff in the same words as the listing: `opened dialog "Create API Key"`, `new row "..."`, `+ [7] button "..."`. */
export function diffLines(d: SnapDiff, max = 40): string[] {
  const out: string[] = [];
  if (d.moved) out.push("moved");
  for (const b of d.opened) out.push(`opened ${b.in}${b.name ? ` ${q(b.name)}` : ""}`);
  for (const b of d.closed) out.push(`closed ${b.in}${b.name ? ` ${q(b.name)}` : ""}`);
  for (const r of d.newRows) out.push(`new row ${q(r)}`);
  for (const r of d.goneRows) out.push(`gone row ${q(r)}`);
  for (const h of d.newHeadings) out.push(`new heading ${q(h)}`);
  for (const t of d.newTexts) out.push(`new text ${q(t)}`);
  for (const n of d.added) out.push(`+ ${nodeLine(n)}`);
  for (const n of d.removed) out.push(`- ${nodeLine(n)}`);
  for (const n of d.toggled) out.push(`~ ${nodeLine(n)}`);
  return out.length > max ? [...out.slice(0, max), "..."] : out;
}

// ---------- from Playwright's aria snapshot ----------
/** A node of `ariaSnapshotJSON`: a string is a run of text. */
export type AriaNode = string | {
  role?: string;
  name?: string;
  text?: string;
  ref?: string;
  url?: string;
  checked?: boolean | "mixed";
  pressed?: boolean | "mixed";
  selected?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  required?: boolean;
  level?: number;
  children?: AriaNode[];
};

/** What the aria tree does not say, read from the DOM in one small look (names and kinds only, never a value). */
export interface DomSigns {
  captcha: boolean;
  /** a payment provider's card frame is shown */
  card?: boolean;
  cover: boolean;
  /** each visible input: its name words and what kind of field it is */
  fields: Array<{ name: string; type: string; autocomplete: string }>;
  /** names of the controls inside a cookie or consent banner */
  banner: string[];
  /** provider buttons drawn as an <a> with no href (no role, so not in the aria tree): their provider names */
  anchors?: string[];
}

const ARIA_ROLE: Record<string, SnapRole> = {
  button: "button",
  link: "link",
  checkbox: "checkbox",
  radio: "radio",
  textbox: "textbox",
  searchbox: "textbox",
  spinbutton: "textbox",
  combobox: "combobox",
  listbox: "combobox",
  option: "option",
  menuitem: "menuitem",
  menuitemcheckbox: "menuitem",
  menuitemradio: "menuitem",
  tab: "tab",
  switch: "switch",
  slider: "slider",
};
const COOKIE_WORDS = /\b(cookies?|consent|gdpr|tracking|privacy (preferences|settings|choices))\b/i;

/** An input's kind from its type and autocomplete words and, last, its own name. */
export function fieldType(type: string, autocomplete: string, name: string): FieldType | undefined {
  const t = type.toLowerCase(), ac = autocomplete.toLowerCase(), n = name.toLowerCase();
  if (t === "password" || /(current|new)-password/.test(ac)) return "password";
  if (
    ac === "one-time-code" ||
    /\b(verification|security|one[- ]time|6[- ]digit|otp) ?(code|password)?\b/.test(n) && /code|otp|password/.test(n)
  ) {
    return "otp";
  }
  if (/^cc-/.test(ac) || /\b(card number|credit card|cvc|cvv|expiry|expiration)\b/.test(n)) return "card";
  if (t === "tel" || /^tel/.test(ac)) return "tel";
  if (t === "email" || ac === "email") return "email";
  if (t === "number" || t === "search" || t === "url") return t;
  return undefined;
}

function textOf(n: AriaNode, depth = 0): string {
  if (typeof n === "string") return n;
  if (depth > 6) return "";
  return [n.name ?? "", ...(n.children ?? []).map((c) => textOf(c, depth + 1))].filter(Boolean).join(" ");
}

/** The snapshot from the aria tree and the DOM's extra signs. Values typed into fields are dropped here. */
export function fromAria(tree: AriaNode[] | AriaNode, at: { host: string; path: string }, dom?: DomSigns | null): Snap {
  const snap: Snap = {
    host: at.host,
    path: at.path,
    source: "aria",
    headings: [],
    texts: [],
    nodes: [],
    rows: [],
    signs: { captcha: !!dom?.captcha, cover: !!dom?.cover, ...(dom?.card ? { card: true } : {}) },
    truncated: false,
  };
  const banner = new Set((dom?.banner ?? []).map((x) => words(x).toLowerCase()).filter(Boolean));
  const fields = new Map<string, { type: string; autocomplete: string }>();
  for (const f of dom?.fields ?? []) {
    const k = words(f.name).toLowerCase();
    if (k && !fields.has(k)) fields.set(k, f);
  }
  let groups = 0;
  interface Ctx {
    in: Container;
    inName?: string;
    group?: number;
    depth: number;
  }
  const walk = (n: AriaNode, c: Ctx) => {
    if (c.depth > 60) return;
    if (typeof n === "string") {
      const t = words(n, CAPS.text);
      if (t.length >= 12 && snap.texts.length < CAPS.texts && !snap.texts.includes(t)) snap.texts.push(t);
      return;
    }
    const role = n.role ?? "";
    let next: Ctx = { ...c, depth: c.depth + 1 };
    if (role === "dialog" || role === "alertdialog") {
      const name = words(n.name);
      const cookie = COOKIE_WORDS.test(`${name} ${textOf(n).slice(0, 400)}`) && !/\bapi\b/i.test(name);
      next = { ...next, in: cookie ? "banner" : "dialog", inName: cookie ? undefined : name || undefined };
      if (!cookie) snap.signs.cover = true;
    } else if (role === "menu" || role === "menubar" && c.in !== "page") {
      next = { ...next, in: "menu", inName: undefined };
    } else if (role === "iframe") next = { ...next, in: c.in === "page" ? "iframe" : c.in };
    else if (role === "radiogroup" || role === "group" || role === "listbox") next = { ...next, group: ++groups };
    if (role === "heading") {
      const t = words(textOf(n), CAPS.text);
      if (t && snap.headings.length < CAPS.headings) snap.headings.push({ text: t, in: c.in });
      return;
    }
    if (role === "row" || role === "listitem" && c.in === "page") {
      const t = words(textOf(n), 100);
      if (t && role === "row" && snap.rows.length < CAPS.rows) snap.rows.push(t);
    }
    if ((role === "alert" || role === "status" || role === "paragraph") && (n.text || n.children?.length)) {
      const t = words(n.text ?? textOf(n), CAPS.text);
      if (t.length >= 8 && snap.texts.length < CAPS.texts && !snap.texts.includes(t)) snap.texts.push(t);
    }
    const r = ARIA_ROLE[role];
    if (r) {
      // a control with no name of its own takes its picture's (an icon-only button), then its address's words
      const name = words(n.name) || words(textOf({ children: n.children })) ||
        words(nameOf({ getAttribute: (a: string) => a === "href" ? n.url ?? "" : "" }));
      if (snap.nodes.length >= CAPS.nodes) snap.truncated = true;
      else {
        const node: SnapNode = { n: snap.nodes.length + 1, role: r, name, in: next.in };
        if (next.inName) node.inName = next.inName;
        if (banner.has(name.toLowerCase()) && node.in === "page") node.in = "banner";
        if (r === "checkbox" || r === "radio" || r === "switch") node.ticked = n.checked === true;
        else if (n.selected === true || n.pressed === true || n.checked === true) node.ticked = true;
        if (n.disabled) node.disabled = true;
        if (n.required) node.required = true;
        if (n.expanded) node.expanded = true;
        if (r === "textbox" || r === "combobox") {
          // the typed value (n.text) is looked at for one thing only: is there one
          node.empty = !(typeof n.text === "string" && n.text.trim());
          const f = fields.get(name.toLowerCase());
          const t = fieldType(f?.type ?? "", f?.autocomplete ?? "", name);
          if (t) node.type = t;
        }
        if (c.group !== undefined && (r === "radio" || r === "checkbox" || r === "option")) node.group = c.group;
        if (n.ref) node.ref = n.ref;
        snap.nodes.push(node);
      }
      // what is inside a control is its name, already read; an option list inside a combobox is still walked
      if (r !== "combobox") return;
    }
    for (const ch of n.children ?? []) {
      // a text field's or a cell's own text is a value or a table's content: not page words
      if (typeof ch === "string" && (role === "cell" || role === "gridcell" || role === "code")) continue;
      walk(ch, next);
    }
  };
  for (const n of Array.isArray(tree) ? tree : [tree]) walk(n, { in: "page", depth: 0 });
  // navmodel-engine (dev only, marker NAV_FIELD_NAME; S5 loop 6, InstantDB): an email box inside an empty <label> with only a
  // placeholder has no aria name, so the aria tree gave "" and no type. When the aria text fields and the DOM walk's text fields
  // are the same count, a nameless aria field takes the DOM field's words (label, else placeholder) and type at the same place.
  if (navFlag("FIELD_NAME")) {
    const ariaFields = snap.nodes.filter((x) => x.role === "textbox" || x.role === "combobox");
    const domFields = dom?.fields ?? [];
    if (ariaFields.length && ariaFields.length === domFields.length) {
      ariaFields.forEach((x, i) => {
        if (x.name) return;
        const f = domFields[i];
        const nm = words(f.name);
        if (!nm) return;
        x.name = nm;
        const t = fieldType(f.type ?? "", f.autocomplete ?? "", nm);
        if (t) x.type = t;
      });
    }
  }
  // a provider button the aria tree has no role for (an <a> with no href): a button by the DOM's look, so the page reads
  // as a sign-in page. No ref: it is never pressed from here (the sign-in routine presses provider buttons).
  for (const a of dom?.anchors ?? []) {
    const name = words(a);
    if (!name || snap.nodes.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
    if (snap.nodes.length >= CAPS.nodes) {
      snap.truncated = true;
      break;
    }
    snap.nodes.push({ n: snap.nodes.length + 1, role: "button", name, in: "page" });
  }
  return snap;
}

// ---------- the DOM walk (fallback) ----------
/** What the in-page walk returns: names and flags, never a value. */
export interface DomRaw extends DomSigns {
  host: string;
  path: string;
  headings: Array<{ text: string; in: Container }>;
  texts: string[];
  rows: string[];
  nodes: Array<Omit<SnapNode, "n" | "type"> & { type: string; autocomplete: string }>;
  truncated: boolean;
}

/** Runs in the page (self-contained; `nameOf` and the CAPTCHA decision are handed in as source). `mode`: "all" walks the
 * controls, "signs" reads only what the aria tree lacks. `tag`: mark each listed control with data-ks-snap so a press can
 * find it again. `captchaFn`: src/core/captcha.ts's captchaOnPage, bound to its selectors (walkExpr). */
// deno-lint-ignore no-explicit-any
export function collectDom(
  nameOfFn: (el: any, o?: { noHref?: boolean }) => string,
  mode: "all" | "signs",
  tag: boolean,
  captchaFn: () => boolean,
): DomRaw {
  const BANNER = [
    '[id*="cookie" i]',
    '[class*="cookie" i]',
    '[id*="consent" i]',
    '[class*="consent" i]',
    '[id*="gdpr" i]',
    '[aria-label*="cookie" i]',
    "#onetrust-banner-sdk",
    '[id*="cookiebot" i]',
    '[id*="didomi" i]',
  ].join(",");
  const DIALOG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const MENU = "[role=menu], [role=listbox]";
  const clip = (s: string | null | undefined, n = 120) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const boxOf = (el: Element): { in: Container; inName?: string } => {
    if (el.closest(BANNER) && !el.closest("form")) return { in: "banner" };
    const menu = el.closest(MENU);
    if (menu && menu !== el && el.getAttribute("role") !== "combobox") return { in: "menu" };
    const d = el.closest(DIALOG);
    if (d) {
      const by = d.getAttribute("aria-labelledby");
      const name = clip(
        d.getAttribute("aria-label") || (by ? document.getElementById(by)?.textContent : "") ||
          d.querySelector("h1, h2, h3, [role=heading]")?.textContent,
        80,
      );
      return name ? { in: "dialog", inName: name } : { in: "dialog" };
    }
    return { in: "page" };
  };
  // the words of a form field: its label, never its value
  const fieldName = (el: Element) => {
    const id = el.getAttribute("id");
    const by = el.getAttribute("aria-labelledby");
    const lab = (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null) ?? el.closest("label");
    let labText = "";
    if (lab) {
      // the label's words without any field's own text inside it (a <select>'s options, a <textarea>'s content)
      const copy = lab.cloneNode(true) as Element;
      copy.querySelectorAll("select, textarea, input").forEach((x) => x.remove());
      labText = copy.textContent ?? "";
    }
    return clip(
      el.getAttribute("aria-label") || (by ? document.getElementById(by)?.textContent : "") || labText ||
        el.getAttribute("placeholder") || el.getAttribute("title") ||
        (el.getAttribute("name") ?? "").replace(/[_\-\[\].]+/g, " "),
    );
  };
  // the one CAPTCHA decision (src/core/captcha.ts); a look that fails counts as one shown (stop, never press on)
  const captcha = (() => {
    try {
      return captchaFn() === true;
    } catch (_) {
      return true;
    }
  })();
  // a payment provider's card frame actually shown: Stripe.js, Braintree and PayPal keep hidden 1px helper frames on every
  // page of a site that uses them; a shown one is at least a text line tall (Stripe's one-line Card Element: 19px)
  const card = Array.from(
    document.querySelectorAll('iframe[src*="js.stripe.com"], iframe[src*="braintree" i], iframe[src*="paypal.com"]'),
  ).some((f) => {
    const r = f.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.bottom + scrollY <= 0 || r.right + scrollX <= 0) return false;
    for (let n: Element | null = f; n; n = n.parentElement) {
      const st = getComputedStyle(n);
      if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) return false;
    }
    return true;
  });
  const modal = Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open]')).filter(visible)
    .filter((d) => !(d.matches(BANNER) || d.closest(BANNER)));
  const out: DomRaw = {
    host: location.hostname,
    path: location.pathname,
    captcha,
    ...(card ? { card: true } : {}),
    cover: modal.length > 0,
    fields: [],
    banner: [],
    headings: [],
    texts: [],
    rows: [],
    nodes: [],
    truncated: false,
  };
  if (tag) document.querySelectorAll("[data-ks-snap]").forEach((e) => e.removeAttribute("data-ks-snap"));
  const sel =
    "button, a[href], input, select, textarea, [role=button], [role=checkbox], [role=radio], [role=option], [role=link], [role=combobox], [role=textbox], [role=menuitem], [role=tab], [role=switch]";
  const ROLES = ["button", "link", "checkbox", "radio", "textbox", "combobox", "option", "menuitem", "tab", "switch"];
  const groupIds = new Map<string | Element, number>();
  const groupOf = (el: Element): number | undefined => {
    const nm = el.tagName === "INPUT" ? el.getAttribute("name") : null;
    const k: string | Element | null = nm
      ? `name:${nm}`
      : el.closest("[role=radiogroup], [role=group], [role=listbox], fieldset");
    if (!k) return undefined;
    if (!groupIds.has(k)) groupIds.set(k, groupIds.size + 1);
    return groupIds.get(k);
  };
  // An <a> with no href has no role (a script's click handler makes it the button): neither list above nor the aria
  // tree has it. Listed as a button only when one of its names is a sign-in provider's whole ("Google", "Login with
  // Google", alt "Google logo"; io.net, 2026-12-20), so a sign-in page reads as one. Outside footer, nav and header.
  const PROV_A =
    /^((((continue|sign ?in|log ?in|login|sign ?up|signup|register) )?(with|using|via)|use) )?(google|github|gitlab|microsoft|apple)( account| logo| icon)?$/i;
  const provName = (el: Element): string => {
    const all = [
      (el as HTMLElement).innerText,
      el.getAttribute("aria-label"),
      el.getAttribute("title"),
      ...Array.from(el.querySelectorAll("img[alt]")).map((i) => i.getAttribute("alt")),
    ].map((s) => clip(s, 80));
    return all.find((s) => PROV_A.test(s)) ?? "";
  };
  const provAnchors = new Set(
    Array.from(document.querySelectorAll("a:not([href]):not([role])")).filter((el) =>
      (visible(el) || Array.from(el.children).some(visible)) &&
      !el.closest("footer, nav, header, [role=contentinfo], [role=navigation], [role=banner]") &&
      !el.querySelector(sel) && !!provName(el)
    ),
  );
  out.anchors = [...provAnchors].map(provName);
  for (const el of [...Array.from(document.querySelectorAll(sel)), ...provAnchors]) {
    if (!provAnchors.has(el) && !visible(el)) continue;
    const tagName = el.tagName.toLowerCase();
    const input = el as HTMLInputElement;
    const type = tagName === "input" ? (input.type || "text").toLowerCase() : "";
    if (type === "hidden") continue;
    const roleAttr = (el.getAttribute("role") ?? "").toLowerCase();
    const role = ROLES.includes(roleAttr)
      ? roleAttr
      : provAnchors.has(el)
      ? "button"
      : tagName === "a"
      ? "link"
      : tagName === "select"
      ? "combobox"
      : tagName === "textarea"
      ? "textbox"
      : tagName === "input"
      ? (type === "checkbox"
        ? "checkbox"
        : type === "radio"
        ? "radio"
        : ["submit", "button", "image", "reset"].includes(type)
        ? "button"
        : type === "range"
        ? "slider"
        : "textbox")
      : "button";
    const field = tagName === "input" || tagName === "select" || tagName === "textarea";
    const isText = role === "textbox" || role === "combobox";
    const name = field && !["submit", "button", "reset"].includes(type)
      ? fieldName(el)
      : field
      ? clip(input.value || el.getAttribute("aria-label")) // a submit button's caption is its value attribute
      : provAnchors.has(el)
      ? provName(el)
      : clip(nameOfFn(el));
    const box = boxOf(el);
    if (isText) out.fields.push({ name, type, autocomplete: (el.getAttribute("autocomplete") ?? "").toLowerCase() });
    if (box.in === "banner" && (role === "button" || role === "link")) out.banner.push(name);
    if (mode === "signs") continue;
    if (out.nodes.length >= 120) {
      out.truncated = true;
      continue;
    }
    const ac = el.getAttribute("aria-checked"), pressed = el.getAttribute("aria-pressed");
    const node: DomRaw["nodes"][number] = {
      role: role as SnapNode["role"],
      name,
      type,
      autocomplete: (el.getAttribute("autocomplete") ?? "").toLowerCase(),
      ...box,
    };
    if (role === "checkbox" || role === "radio" || role === "switch") {
      node.ticked = tagName === "input" ? input.checked === true : ac === "true";
    } else if (pressed === "true" || el.getAttribute("aria-selected") === "true" || ac === "true") node.ticked = true;
    if (input.disabled === true || el.getAttribute("aria-disabled") === "true") node.disabled = true;
    if (input.required === true || el.getAttribute("aria-required") === "true") node.required = true;
    if (el.getAttribute("aria-expanded") === "true") node.expanded = true;
    // a flag only: is anything typed or chosen. The value itself is never read out of the page.
    if (isText && field) node.empty = (input.value ?? "") === "";
    else if (isText) node.empty = ((el as HTMLElement).innerText ?? "").trim() === "";
    if (role === "radio" || role === "checkbox" || role === "option") {
      const g = groupOf(el);
      if (g !== undefined) node.group = g;
    }
    if (tag) {
      el.setAttribute("data-ks-snap", String(out.nodes.length + 1));
      node.ref = String(out.nodes.length + 1);
    }
    out.nodes.push(node);
  }
  if (mode === "signs") return out;
  for (const h of Array.from(document.querySelectorAll("h1, h2, h3, [role=heading]")).filter(visible).slice(0, 10)) {
    const t = clip((h as HTMLElement).innerText, 140);
    if (t) out.headings.push({ text: t, in: boxOf(h).in });
  }
  const said =
    '[role=alert], [role=status], [aria-live], legend, p, label:not(:has(input, select, textarea)), [class*="error" i], [class*="title" i], [class*="question" i]';
  for (const p of Array.from(document.querySelectorAll(said)).filter(visible)) {
    if (out.texts.length >= 14) break;
    if (p.closest("table, [role=row], code, pre")) continue; // a list's content is not page words
    const t = clip((p as HTMLElement).innerText, 140);
    if (t.length >= 8 && !out.texts.includes(t)) out.texts.push(t);
  }
  for (const r of Array.from(document.querySelectorAll("tbody tr, [role=row]")).filter(visible).slice(0, 40)) {
    // a row's words without any field's typed value
    const t = clip((r as HTMLElement).innerText, 100);
    if (t) out.rows.push(t);
  }
  return out;
}

/** The snapshot from the DOM walk's raw answer (scrubbed here). */
export function fromDom(raw: DomRaw): Snap {
  return {
    host: raw.host,
    path: raw.path,
    source: "dom",
    headings: raw.headings.map((h) => ({ text: words(h.text, CAPS.text), in: h.in })).filter((h) => h.text)
      .slice(0, CAPS.headings),
    texts: raw.texts.map((t) => words(t, CAPS.text)).filter(Boolean).slice(0, CAPS.texts),
    rows: raw.rows.map((t) => words(t, 100)).filter(Boolean).slice(0, CAPS.rows),
    signs: {
      captcha: raw.captcha,
      cover: raw.cover || raw.nodes.some((n) => n.in === "dialog"),
      ...(raw.card ? { card: true } : {}),
    },
    truncated: raw.truncated,
    nodes: raw.nodes.slice(0, CAPS.nodes).map((r, i) => {
      const name = words(r.name);
      const node: SnapNode = { n: i + 1, role: r.role, name, in: r.in };
      if (r.inName) node.inName = words(r.inName);
      if (r.ticked !== undefined) node.ticked = r.ticked;
      if (r.disabled) node.disabled = true;
      if (r.required) node.required = true;
      if (r.expanded) node.expanded = true;
      if (r.empty !== undefined) node.empty = r.empty;
      if (r.group !== undefined) node.group = r.group;
      if (r.role === "textbox" || r.role === "combobox") {
        const t = fieldType(r.type, r.autocomplete, name);
        if (t) node.type = t;
      }
      if (r.ref) node.ref = r.ref;
      return node;
    }),
  };
}

// ---------- taking one ----------
/** The parts of a Playwright page a snapshot needs. `ariaSnapshotJSON` is optional: older cores and fakes lack it. */
export interface SnapPage {
  url(): string;
  evaluate<T>(expr: string): Promise<T>;
  ariaSnapshotJSON?(o: { mode: "ai" | "default"; timeout?: number }): Promise<AriaNode[] | AriaNode>;
}

export interface TakeOpts {
  /** give up after this long (default 1500 ms); a snapshot that is late is no snapshot */
  budgetMs?: number;
  /** "aria" (default): Playwright's aria snapshot first, the DOM walk when it fails. "dom": the walk only. */
  prefer?: "aria" | "dom";
  /** tag the listed controls so they can be pressed (the reach loop); a shadow look does not */
  tag?: boolean;
}

const captchaExpr = `() => (${captchaOnPage.toString()})(${JSON.stringify({ sel: CAPTCHA_SEL })})`;
const walkExpr = (mode: "all" | "signs", tag: boolean) =>
  `(${collectDom.toString()})(${nameOf.toString()}, ${JSON.stringify(mode)}, ${
    tag ? "true" : "false"
  }, ${captchaExpr})`;

/** One look at the page: a Snap, or null when neither source answered inside the budget. Reads only (the walk's tag is
 * an attribute on the controls it lists); never throws. */
export async function takeSnapshot(page: SnapPage, o: TakeOpts = {}): Promise<Snap | null> {
  const budget = o.budgetMs ?? 1500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const late = new Promise<null>((r) =>
    timer = setTimeout(() => {
      expired = true;
      r(null);
    }, budget)
  );
  const work = (async (): Promise<Snap | null> => {
    if ((o.prefer ?? "aria") === "aria" && typeof page.ariaSnapshotJSON === "function") {
      try {
        const [tree, dom] = await Promise.all([
          page.ariaSnapshotJSON({ mode: "ai", timeout: budget }),
          page.evaluate<DomRaw>(walkExpr("signs", false)).catch(() => null),
        ]);
        let at = { host: "", path: "/" };
        try {
          const u = new URL(page.url());
          at = { host: u.hostname, path: u.pathname };
        } catch { /* no address: the names still say what the page is */ }
        if (tree) return fromAria(tree, at, dom);
      } catch { /* the core or the bridge did not answer: the walk below */ }
    }
    if (expired) return null; // too late to be of use: the page is not asked again
    try {
      const raw = await page.evaluate<DomRaw>(walkExpr("all", o.tag === true));
      return raw ? fromDom(raw) : null;
    } catch {
      return null;
    }
  })().catch(() => null);
  try {
    return await Promise.race([work, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
