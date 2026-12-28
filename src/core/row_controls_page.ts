// In-page readers for `revoke.method: "auto"` (src/playwright/revoke_auto.ts and the Keystand extension, which runs them
// from replay.js; decided 2026-12-19 by the maintainer).
// Each function is serialised into the page by Playwright, so each is SELF-CONTAINED: no imports, no outer names.
// They read and tag; none of them clicks, types or navigates. What they return is words about controls (names, roles,
// icon classes, the start of an icon's path) and, for the runner's own decisions in memory, the text of the layer a press
// opened. Nothing here is written anywhere.

/** One pressable thing as the page describes it (src/core/revoke_auto_pick.ts `Ctl`). */
export interface PageCtl {
  i: number;
  tag: string;
  role: string;
  text: string;
  aria: string;
  title: string;
  svgTitle: string;
  alt: string;
  tip: string;
  testid: string;
  iconCls: string;
  paths: string[];
  dots: number;
  haspopup: boolean;
  disabled: boolean;
}

/** A keys list built from plain boxes has no row element. After the table rows and list items were tagged (readRows), this
 * finds where OUR key is drawn (any of `strings`: its name, the random part of the name, the site's id, the mask), climbs
 * from that text to the box that is its row, and tags it and the boxes beside it that are built the same way as rows too
 * (data-ks-row, numbered from `start`). The row is the smallest box around our text that holds a control; it grows only
 * while the bigger box is still one row: no heading, no second place where our key is drawn, not much taller. */
export function addBoxRows(
  a: { strings: string[]; start: number; needCtl?: boolean; like?: string | null; cells?: boolean },
): string[] {
  const sq = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const want = a.strings.map(sq).filter((s) => s.length >= 4);
  if (!document.body) return [];
  const vis = (e: Element) => (e as HTMLElement).getClientRects().length > 0;
  const CTL = "button, a[href], [role=button], [aria-haspopup], summary, input[type=button], input[type=submit]";
  const said = (e: Element) => {
    let t = sq((e as HTMLElement).innerText);
    for (const at of ["aria-label", "title", "data-id", "data-key-id", "id", "href"]) t += " " + sq(e.getAttribute(at));
    return t;
  };
  const has = (e: Element) => {
    const t = said(e);
    return want.some((w) => t.includes(w));
  };
  // not a row: a dialog, the page's furniture, and a message that merely names the key ("ks-… deleted", with an Undo)
  const skip = "[data-ks-row], [role=dialog], [role=alertdialog], dialog, nav, header, footer, aside, script, style, " +
    "[role=status], [role=alert], [aria-live=polite], [aria-live=assertive], [role=tooltip], [class*=toast i], " +
    "[class*=snackbar i], [class*=notification i], [data-ks-lay-root]";
  const all = !want.length
    ? []
    : Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter((e) =>
      vis(e) && !e.closest(skip) && !e.querySelector("[data-ks-row]") && has(e)
    );
  // the innermost elements that show it
  const leaves = all.filter((e) => !all.some((o) => o !== e && e.contains(o)));
  const out: Element[] = [];
  const holdsCtl = (box: Element, leaf: Element) =>
    Array.from(box.querySelectorAll(CTL)).some((c) => vis(c) && c !== leaf && !c.contains(leaf));
  for (const leaf of leaves.slice(0, 12)) {
    let el: Element = leaf;
    for (let up = 0; up < 8; up++) {
      const p = el.parentElement;
      if (!p || p === document.body || p.matches("main, [role=main], form, section, ul, ol, table, tbody")) break;
      if (p.closest(skip) || p.querySelector("[data-ks-row]")) break;
      // a second place where our key is drawn: the bigger box is the list (or two rows of ours: a tie, each its own box)
      // with `cells` (BOX_CELLS, on since 1.1.7; Fish Audio: our name and our mask are two cells of ONE row, so the climb
      // stopped at a box with no control): a second leaf counts only when it shows one of the SAME strings as this leaf
      // (our key drawn twice: two rows of ours, or the list); a leaf showing only another of our strings is this row's cell
      // since 1.1.8 (Tolgee: the name link and the Regenerate link both carry our site id in their href, so the climb
      // stopped at two boxes and the finder tied): with `cells`, the shared string must be in both leaves' visible TEXT
      const mine = (e: Element) => {
        const t = sq((e as HTMLElement).innerText);
        return want.filter((w) => t.includes(w));
      };
      if (
        leaves.some((l) => l !== leaf && p.contains(l) && (!a.cells || mine(l).some((w) => mine(leaf).includes(w))))
      ) {
        break;
      }
      const heading = Array.from(p.querySelectorAll("h1, h2, h3, [role=heading]")).some((h) =>
        vis(h) && !h.contains(leaf) && !leaf.contains(h)
      );
      if (heading) break;
      const twins = Array.from(p.children).filter((c) =>
        c !== el && vis(c) && c.tagName === el.tagName && c.className === el.className
      ).length;
      const r = el.getBoundingClientRect(), pr = p.getBoundingClientRect();
      if (holdsCtl(el, leaf)) {
        // it already is a row with a control: a box of twins around it is the list; a much taller box is more than a row
        if (twins > 0 || pr.height > r.height * 1.8 + 40) {
          break;
        }
      } else if (pr.height > 420) {
        break;
      }
      el = p;
    }
    // after a delete only a box that still holds a control is a row: a sentence that names the key is not
    if (a.needCtl && !holdsCtl(el, leaf)) continue;
    if (!out.includes(el) && !out.some((o) => o.contains(el) || el.contains(o))) out.push(el);
  }
  // the boxes beside ours that are built the same way are the other keys' rows
  for (const mine of [...out]) {
    const p = mine.parentElement;
    if (!p) continue;
    for (const c of Array.from(p.children)) {
      if (
        c !== mine && vis(c) && c.tagName === mine.tagName && c.className === mine.className && !out.includes(c) &&
        !c.closest(skip) && ((c as HTMLElement).innerText || "").trim()
      ) out.push(c);
    }
  }
  // `like`: how our row's box was built when it was found (tag|class). The boxes built that way are the list's rows
  // also once ours is gone, which is how the list is known again for the proof.
  if (a.like) {
    const [tag, cls] = a.like.split("|");
    for (const c of Array.from(document.body.getElementsByTagName(tag))) {
      if (
        (c.getAttribute("class") ?? "") === cls && vis(c) && !c.closest(skip) && !c.querySelector("[data-ks-row]") &&
        !out.some((o) => o === c || o.contains(c) || c.contains(o)) && ((c as HTMLElement).innerText || "").trim()
      ) out.push(c);
    }
  }
  return out.map((el, k) => {
    el.setAttribute("data-ks-row", String(a.start + k));
    el.setAttribute("data-ks-box-row", "");
    return ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").trim().slice(0, 300);
  });
}

/** Every pressable thing inside row `n` (or, with `layer`, inside what the last press opened: see openedLayer), each tagged
 * `attr`=<i>. Buttons, links, menu openers, and an icon that is itself clickable. A control that only wraps another one
 * is not a second control. Hidden ones are not listed: hover the row first. */
export function listControls(a: { scope: string; attr: string; items?: boolean; keepDisabled?: boolean }): PageCtl[] {
  const clean = (s: unknown, max = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  document.querySelectorAll(`[${a.attr}]`).forEach((e) => e.removeAttribute(a.attr));
  const roots = Array.from(document.querySelectorAll(a.scope));
  if (!roots.length) return [];
  const vis = (e: Element) => {
    if ((e as HTMLElement).getClientRects().length === 0) return false;
    const cs = getComputedStyle(e);
    // keepDisabled (KEEP_DISABLED, asked for only by revoke method auto's confirm step): a disabled button drawn with `pointer-events: none` (shadcn's disabled style) is still
    // shown; it is listed, marked disabled, so a type-to-confirm dialog's Delete is seen before the word is typed (S5 loop 2, OpenStatus)
    const off = (e as HTMLButtonElement).disabled === true || e.getAttribute("aria-disabled") === "true";
    return cs.visibility !== "hidden" && (cs.pointerEvents !== "none" || (a.keepDisabled === true && off));
  };
  const CTL =
    "button, a[href], [role=button], [role=link], [role=menuitem], [role=menuitemradio], [aria-haspopup], summary, input[type=button], input[type=submit]" +
    (a.items ? ', [role=option], li, [tabindex]:not([tabindex="-1"]), [data-radix-collection-item]' : "");
  const ICON = "svg, i, img, [class*=icon i]";
  const found: Element[] = [];
  for (const root of roots) {
    const pool = [root, ...Array.from(root.querySelectorAll("*"))];
    for (const e of pool) {
      if (!vis(e) || found.includes(e)) continue;
      // another row inside this one (a nested list) is not ours
      const row = e.closest("[data-ks-row]");
      if (row && roots.every((r) => r !== row && !row.contains(r))) continue;
      if (e !== root && e.matches(CTL)) found.push(e);
      else if (e === root && a.items && e.matches(CTL)) found.push(e);
      else if (
        e !== root && e.matches(ICON) && !e.closest(CTL.split(", ").map((c) => `${a.scope} ${c}`).join(", ")) &&
        // a pointer the whole row has (a clickable row) says nothing about its icons
        ((getComputedStyle(e).cursor === "pointer" && getComputedStyle(root).cursor !== "pointer") ||
          e.hasAttribute("onclick") || e.hasAttribute("tabindex"))
      ) {
        // the clickable icon is the outermost pointer element that is still only the icon
        let top: Element = e;
        while (
          top.parentElement && !roots.includes(top.parentElement) &&
          getComputedStyle(top.parentElement).cursor === "pointer" &&
          !((top.parentElement as HTMLElement).innerText || "").trim() && !top.parentElement.matches("[data-ks-row]")
        ) top = top.parentElement;
        if (!found.includes(top)) found.push(top);
      }
    }
  }
  // a wrapper that holds another listed control is not one more control; generic items (li, [tabindex]) only when
  // nothing more specific is inside them
  const inner = found.filter((e) => !found.some((o) => o !== e && e.contains(o)));
  return inner.slice(0, 40).map((e, i) => {
    e.setAttribute(a.attr, String(i));
    const h = e as HTMLElement;
    const by = (e.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const svgs = e.matches("svg") ? [e] : Array.from(e.querySelectorAll("svg"));
    const icons = [
      e,
      ...Array.from(e.querySelectorAll("svg, i, img, use, [data-icon], [data-lucide], [class*=icon i]")),
    ];
    const iconCls = icons.map((x) => {
      const own = x === e &&
        !/icon|lucide|tabler|(^|\s)(fa|bi|ph|ri|mdi|ti)-|codicon|octicon/i.test(x.getAttribute("class") ?? "");
      return [
        own ? "" : x.getAttribute("class") ?? "",
        x.getAttribute("data-icon") ?? "",
        x.getAttribute("data-lucide") ?? "",
        x.tagName.toLowerCase() === "use" ? (x.getAttribute("href") ?? x.getAttribute("xlink:href") ?? "") : "",
      ].join(" ");
    }).join(" ");
    const circles = svgs.flatMap((s) => Array.from(s.querySelectorAll("circle")));
    const sameR = circles.length === 3 && new Set(circles.map((c) => c.getAttribute("r"))).size === 1;
    const disabled = (h as HTMLButtonElement).disabled === true || e.getAttribute("aria-disabled") === "true";
    const pop = (e.getAttribute("aria-haspopup") ?? "").toLowerCase();
    return {
      i,
      tag: e.tagName.toLowerCase(),
      role: e.getAttribute("role") ?? "",
      text: clean(h.innerText || (h as HTMLInputElement).value || ""),
      aria: clean(e.getAttribute("aria-label") || by),
      title: clean(e.getAttribute("title") || e.querySelector("[title]")?.getAttribute("title")),
      svgTitle: clean(svgs.map((s) => s.querySelector("title")?.textContent ?? "").join(" ")),
      alt: clean(e.getAttribute("alt") || e.querySelector("img[alt]")?.getAttribute("alt")),
      tip: clean(
        e.getAttribute("data-tooltip") || e.getAttribute("data-tip") || e.getAttribute("data-tooltip-content") ||
          e.getAttribute("data-original-title") || e.querySelector("[aria-label]")?.getAttribute("aria-label"),
      ),
      testid: clean(e.getAttribute("data-testid") || e.getAttribute("data-test-id") || e.getAttribute("data-test"), 60),
      iconCls: clean(iconCls, 200),
      paths: svgs.flatMap((s) => Array.from(s.querySelectorAll("path"))).slice(0, 6)
        .map((p) => (p.getAttribute("d") ?? "").slice(0, 60)),
      dots: sameR ? 3 : circles.length,
      haspopup: pop === "true" || pop === "menu",
      disabled,
    };
  });
}

/** The tooltip on the page now (the pointer is over a control with no name): its few words, or "". */
export function tooltipShown(): string {
  const vis = (e: Element) =>
    (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden" &&
    getComputedStyle(e).opacity !== "0";
  const tips = Array.from(
    document.querySelectorAll<HTMLElement>(
      "[role=tooltip], [class*=tooltip i], [class*=tippy i], [data-tooltip-shown]",
    ),
  ).filter((e) => vis(e) && !e.hasAttribute("data-ks-auto-shown"));
  const inner = tips.filter((e) => !tips.some((o) => o !== e && e.contains(o)));
  const t = inner.map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  return t.length === 1 && t[0].length <= 60 ? t[0] : "";
}

/** Before a press: everything drawn now is marked, so that only what the press opens is looked at afterwards; our row is
 * kept hold of (data-ks-auto-ours) with how it is built, to know a redrawn row of another key from a layer. */
export function markBefore(n: number): boolean {
  const A = "data-ks-auto-shown";
  document.querySelectorAll(`[${A}]`).forEach((e) => e.removeAttribute(A));
  document.querySelectorAll("[data-ks-auto-ours]").forEach((e) => e.removeAttribute("data-ks-auto-ours"));
  for (const e of Array.from(document.querySelectorAll("body *"))) {
    const drawn = (e as HTMLElement).getClientRects().length > 0 &&
      (e as HTMLElement).checkVisibility?.({ opacityProperty: true, visibilityProperty: true } as never) !== false;
    if (drawn) e.setAttribute(A, "");
  }
  const row = document.querySelector(`[data-ks-row="${n}"]`);
  row?.setAttribute("data-ks-auto-ours", `${row.tagName}|${row.getAttribute("class") ?? ""}`);
  return !!row;
}

export interface Layer {
  /** our row's element is no longer on the page */
  gone: boolean;
  /** something opened: there is at least one new element */
  open: boolean;
  /** it is a dialog (a role, aria-modal, a modal class) */
  dialog: boolean;
  /** it is a menu (a role, or menu items) */
  menu: boolean;
  /** every new control is inside our own row (an inline confirm) */
  inRow: boolean;
  /** the layer's own words: for the runner's decisions in memory only */
  text: string;
  emphasised: string[];
  fields: number;
  placeholder: string | null;
  boxes: Array<{ i: number; label: string; checked: boolean }>;
  /** the layer names another key that is on the list: "name" or "mask"; null: it does not */
  otherKey: string | null;
}

/** What the last press opened: the new elements (not marked by markBefore), without tooltips, toasts and rows of other
 * keys that merely drew themselves again. Tags the layer's roots (data-ks-lay-root), its one text field
 * (data-ks-lay-field) and its checkboxes (data-ks-lay-box=<i>). `ours`: strings that mean our key (name, mask). */
export function openedLayer(a: { ours: string[] }): Layer {
  const A = "data-ks-auto-shown";
  for (const t of ["data-ks-lay-root", "data-ks-lay-field", "data-ks-lay-box"]) {
    document.querySelectorAll(`[${t}]`).forEach((e) => e.removeAttribute(t));
  }
  const sq = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const ours = a.ours.map(sq).filter((s) => s.length >= 4);
  const vis = (e: Element) =>
    (e as HTMLElement).getClientRects().length > 0 &&
    (e as HTMLElement).checkVisibility?.({ opacityProperty: true, visibilityProperty: true } as never) !== false;
  const mine = document.querySelector<HTMLElement>("[data-ks-auto-ours]");
  const sig = mine?.getAttribute("data-ks-auto-ours") ?? "";
  const isOurs = (e: Element) => ours.some((w) => sq((e as HTMLElement).innerText).includes(w));
  const fresh = Array.from(document.querySelectorAll<HTMLElement>("body *")).filter((e) =>
    vis(e) && !e.hasAttribute(A)
  );
  // the top of each new piece: a new element whose parent is not new itself. (<body> is never marked and never new:
  // a portal appended straight to it, as Radix, MUI and Headless UI do, is a top like any other.)
  const isFresh = new Set<Element>(fresh);
  let roots = fresh.filter((e) => !e.parentElement || !isFresh.has(e.parentElement));
  const DIALOG = "[role=dialog], [role=alertdialog], dialog[open], mat-dialog-container, [aria-modal=true]";
  roots = roots.filter((e) => {
    if (
      e.matches("script, style, [role=tooltip], [role=status], [role=alert], [aria-live=polite], [aria-live=assertive]")
    ) {
      return false;
    }
    if (e.closest("[role=tooltip], [role=status], [role=alert], [aria-live=polite], [aria-live=assertive]")) {
      return false;
    }
    // a tooltip whose own box carries no role (Radix: the role sits on a hidden child): words, never a layer
    if (
      e.querySelector("[role=tooltip]") &&
      !e.querySelector("button, a[href], input, textarea, [role=menuitem], [role=button]")
    ) {
      return false;
    }
    // inside our own row: an inline confirm
    if (mine && mine.contains(e)) return true;
    // a row of the list that drew itself again: only ours counts
    const row = e.closest("tr, [role=row], [data-ks-row]") ??
      (e.matches("tr, [role=row]") || `${e.tagName}|${e.getAttribute("class") ?? ""}` === sig ? e : null);
    if (row && !row.closest(DIALOG) && !row.matches("[role=menu] *, [role=listbox] *")) {
      return row === mine || isOurs(row);
    }
    // a box that holds key rows is the list drawn again, not a layer
    if (e.querySelector("[data-ks-row], tbody > tr") && !e.matches(DIALOG) && !e.querySelector(DIALOG)) return false;
    return true;
  });
  roots.forEach((e) => e.setAttribute("data-ks-lay-root", ""));
  const within = (sel: string) =>
    roots.flatMap((r) => [...(r.matches(sel) ? [r] : []), ...Array.from(r.querySelectorAll<HTMLElement>(sel))]).filter(
      vis,
    );
  const dialog = roots.some((r) => r.matches(DIALOG) || !!r.querySelector(DIALOG) || !!r.closest(DIALOG)) ||
    roots.some((r) => /modal|dialog/i.test(r.getAttribute("class") ?? ""));
  const menu = within("[role=menu], [role=menuitem], [role=menuitemradio], [role=listbox]").length > 0;
  const text = roots.map((r) => r.innerText || "").join("\n").slice(0, 3000);
  const TEXT_IN =
    "textarea, input:not([type]), input[type=text], input[type=input], input[type=''], input[type=search]";
  const fields = within(TEXT_IN).filter((f) => !(f as HTMLInputElement).disabled && !(f as HTMLInputElement).readOnly);
  if (fields.length === 1) fields[0].setAttribute("data-ks-lay-field", "");
  const boxes = within("input[type=checkbox], [role=checkbox]").slice(0, 4).map((b, i) => {
    b.setAttribute("data-ks-lay-box", String(i));
    const id = b.getAttribute("id");
    const lab = b.closest("label") ?? (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null);
    const by = (b.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map((x) => document.getElementById(x)?.textContent ?? "").join(" ");
    const label = ((lab as HTMLElement | null)?.innerText || b.getAttribute("aria-label") || by ||
      (b.parentElement as HTMLElement | null)?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200);
    const checked = (b as HTMLInputElement).checked === true || b.getAttribute("aria-checked") === "true";
    return { i, label, checked };
  });
  const emphasised = within("code, kbd, strong, b, em, mark, [class*=mono i], [class*=code i]")
    .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()).filter((t) => t && t.length <= 60).slice(0, 8);
  // another key of the list named in the layer: its name whole, or a mask that is that row's and not ours
  let otherKey: string | null = null;
  if (mine && text.trim()) {
    const lines = (e: Element) =>
      ((e as HTMLElement).innerText || "").split(/[\n\t]+/).map((x) => x.trim()).filter(Boolean);
    const mineText = mine.innerText || "";
    const others = Array.from(document.querySelectorAll<HTMLElement>("[data-ks-row]")).filter((r) => {
      if (r === mine || r.contains(mine) || mine.contains(r) || roots.some((x) => x.contains(r))) return false;
      if (r.closest("nav, header, footer, aside, [role=menu], [role=navigation]")) return false;
      const link = r.querySelectorAll("a[href]");
      return !(r.tagName === "LI" && r.parentElement !== mine.parentElement && link.length === 1 &&
        !r.querySelector("button, [role=button], input") && lines(r).join(" ") === lines(link[0]).join(" "));
    });
    const whole = (name: string) =>
      new RegExp(`(^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w-]|$)`).test(text);
    for (const r of others) {
      const name = lines(r)[0] ?? "";
      if (name.length < 4 || mineText.includes(name)) continue;
      if (/^(api ?)?(keys?|tokens?|default|name|delete|revoke|remove|active|never|created)$/i.test(name)) continue;
      if (whole(name)) otherKey = "name";
    }
    const ends = (m: string) => {
      const [x, y] = m.split(/[•*…·.]{3,}/);
      return [(x ?? "").slice(0, 4), (y ?? "").slice(-4)].filter(Boolean);
    };
    for (const m of text.match(/[\w-]*(?:[•*…·]{3,}|\.{3,})[\w-]+/g) ?? []) {
      const e = ends(m);
      if (!e.length || e.every((f) => mineText.includes(f))) continue;
      // a mask in another format than our row's is still ours unless it is plainly another row's
      if (others.some((r) => e.every((f) => (r.innerText || "").includes(f)))) otherKey = otherKey ?? "mask";
    }
  }
  return {
    gone: !mine || !mine.isConnected || !vis(mine),
    open: roots.length > 0,
    dialog,
    menu,
    inRow: roots.length > 0 && !!mine &&
      roots.every((r) => mine.contains(r) || (r !== mine && isOurs(r) && !r.matches(DIALOG))),
    text,
    emphasised,
    fields: fields.length,
    placeholder: fields.length === 1 ? (fields[0].getAttribute("placeholder") ?? null) : null,
    boxes,
    otherKey,
  };
}

/** One look at the page for the proof: is anything still loading, does it say something went wrong, is a password
 * field shown, and is our key (any of `ours`) still drawn anywhere. The text is for the runner's memory only. */
export function pageLook(a: { ours: string[] }): {
  loading: boolean;
  error: boolean;
  password: boolean;
  drawn: boolean;
  text: string;
  shapeEmpty: boolean;
} {
  const sq = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const shown = (e: Element) => (e as HTMLElement).getClientRects().length > 0;
  const text = document.body?.innerText ?? "";
  const loading = /\bloading\b/i.test(text) ||
    Array.from(document.querySelectorAll(
      "[aria-busy=true], [role=progressbar], [class*=spinner i], [class*=skeleton i]:not(button):not(a[href]):not([role=button]), [class*=loading i]",
    )).some(shown);
  const root = document.querySelector("main, [role=main]") ?? document.body;
  const rootText = ((root as HTMLElement | null)?.innerText ?? "").toLowerCase();
  const error = /\b(error|failed|something went wrong|try again|unable to|couldn['’]t|could not)\b/.test(rootText);
  const all = sq(text);
  const drawn = a.ours.map(sq).filter((w) => w.length >= 4).some((w) => all.includes(w));
  // a list drawn and empty with no words: a table with headings and no data row, or no row at all beside a create control
  const out = (e: Element) => !!e.closest("nav, header, footer, aside, [role=navigation], [role=banner]");
  const inside = (sel: string) => root ? Array.from(root.querySelectorAll(sel)).filter((e) => shown(e) && !out(e)) : [];
  const tables = inside("table, [role=table], [role=grid]");
  let shapeEmpty = false;
  if (tables.length) {
    shapeEmpty = tables.every((t) => {
      const heads = t.querySelectorAll("th, [role=columnheader]").length;
      const data = Array.from(t.querySelectorAll("tr, [role=row]"))
        .filter((r) => !r.querySelector("th, [role=columnheader]") && !r.closest("thead"))
        .filter((r) => r.querySelectorAll("td, [role=cell], [role=gridcell]").length > 1);
      return heads >= 2 && data.length === 0;
    });
  } else if (!inside("[role=row], [role=listitem], li").length) {
    shapeEmpty = inside("button, a[href], [role=button]").some((b) =>
      /^\+?\s*(create|add|new|generate)\b/i.test(((b as HTMLElement).innerText ?? "").trim())
    );
  }
  return {
    loading,
    error,
    password: Array.from(document.querySelectorAll("input[type=password]")).some(shown),
    drawn,
    text: text.slice(0, 20000),
    shapeEmpty,
  };
}
