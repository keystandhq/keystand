// In-page readers for `revoke.panel` (engine 16, Playwright only; docs/recipes.md "A delete inside a panel"). A
// multi-page revoke (revoke.rowOpen + after) whose rowOpen does not open a page of its own but a PANEL for our key: inside
// the list, in or under our row (Instatus: "Details for <name>" opens Edit / Rotate / Copy key ID / Revoke in place), or
// beside the list (GoldRush: the key's Details tab holds "Delete key"). Without the field the runner judges the whole page,
// where the other keys' rows are always drawn, and refuses. With it, the runner judges, and looks for each `after` click,
// only inside the one panel our press opened.
//
// Each function is serialised into the page by Playwright, so each is SELF-CONTAINED: no imports, no outer names. They
// read and tag; none of them clicks, types or navigates. The selectors stay inside what tests/minidom.js understands.

/** Before the rowOpen press: everything drawn now is marked (data-ks-pb), so a panel the press draws is known as new, and
 * our row (data-ks-row=n) keeps how many controls it showed (data-ks-pb-ctls): a panel drawn inside it adds controls, a
 * control merely drawn again in its place does not. */
export function markPanelBefore(n: number): boolean {
  const B = "data-ks-pb";
  const CTL = "button, a[href], [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button]";
  document.querySelectorAll(`[${B}]`).forEach((e) => e.removeAttribute(B));
  document.querySelectorAll(`[${B}-ctls]`).forEach((e) => e.removeAttribute(`${B}-ctls`));
  for (const e of Array.from(document.querySelectorAll("body *"))) {
    if ((e as HTMLElement).getClientRects().length > 0) e.setAttribute(B, "");
  }
  const mine = document.querySelector(`[data-ks-row="${n}"]`);
  if (!mine) return false;
  const ctls = Array.from(mine.querySelectorAll(CTL)).filter((c) => (c as HTMLElement).getClientRects().length > 0);
  mine.setAttribute(`${B}-ctls`, String(ctls.length));
  return true;
}

export interface PanelLook {
  /** how many panels qualify by the first rule that found any: exactly 1 is a panel, 0 none, 2+ a refusal */
  count: number;
  /** which rule found it: "row" (drawn inside our row), "next" (drawn straight after our row), "named" (names our key) */
  how: "row" | "next" | "named" | null;
  /** the panel's own words (for the runner's decisions in memory only; never written anywhere) */
  text: string;
}

/** The panel our rowOpen press opened for row `n`, tagged data-ks-panel when there is exactly one. `ours`: strings that
 * mean our key (its name, its mask). In order, the first rule that finds anything decides:
 *   1. row: our row's element is still drawn and now holds a control that was not drawn before the press, and more
 *      controls than it held then: the panel is inside our row, and the row itself is the scope.
 *   2. next: a new box, drawn by the press, that holds a control, sits straight after our row (or after the box that holds
 *      only our row), holds no key row, and is inside no other key's row.
 *   3. named: a box (new or redrawn) outside every key row, holding no key row, that names our key and holds a control;
 *      the largest such box that still holds no key row (a panel beside the list, its column).
 * A rule that finds two or more stops there: never a pick between two panels. Dialogs are the runner's own business
 * (it looks in an open dialog first); a toast, a tooltip, the page's nav, header and footer are never a panel. */
export function findPanel(a: { n: number; ours: string[] }): PanelLook {
  const B = "data-ks-pb";
  const P = "data-ks-panel";
  document.querySelectorAll(`[${P}]`).forEach((e) => e.removeAttribute(P));
  const sq = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const ours = a.ours.map(sq).filter((s) => s.length >= 4);
  const vis = (e: Element) => (e as HTMLElement).getClientRects().length > 0;
  const CTL = "button, a[href], [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button]";
  const holdsCtl = (e: Element) => Array.from(e.querySelectorAll(CTL)).some(vis);
  const FURNITURE = "nav, header, footer, [role=navigation], [role=tooltip], [role=status], [role=alert], [aria-live]";
  const furniture = (e: Element) =>
    !!e.closest(FURNITURE) ||
    (() => {
      for (let x: Element | null = e; x; x = x.parentElement) {
        if (/toast|snackbar|tooltip|notification/i.test(x.getAttribute("class") ?? "")) return true;
      }
      return false;
    })();
  const mine = document.querySelector(`[data-ks-row="${a.n}"]`);
  // a dialog is the runner's own business, unless the key list itself is in it (a settings view drawn as a dialog)
  const DIALOG = "[role=dialog], [role=alertdialog], dialog";
  const inDialog = (e: Element) => {
    const d = e.closest(DIALOG);
    return !!d && !(mine && d.contains(mine));
  };
  const rows = Array.from(document.querySelectorAll("[data-ks-row]"));
  const others = rows.filter((r) => r !== mine && !(mine && (r.contains(mine) || mine.contains(r))));
  /** inside another key's row, or holding one (or ours): never a panel */
  const tangled = (e: Element) =>
    others.some((r) => r.contains(e) || e.contains(r)) || (!!mine && e !== mine && e.contains(mine));
  const names = (e: Element) => {
    const t = sq((e as HTMLElement).innerText);
    return ours.some((w) => t.includes(w));
  };
  const text = (e: Element) => ((e as HTMLElement).innerText || "").slice(0, 5000);
  const done = (found: Element[], how: PanelLook["how"]): PanelLook => {
    if (found.length === 1) found[0].setAttribute(P, "");
    return { count: found.length, how, text: found.length === 1 ? text(found[0]) : "" };
  };

  // 1. inside our row: a new control there, and more controls than before the press (not one control drawn again)
  if (mine && vis(mine) && mine.hasAttribute(`${B}-ctls`)) {
    const fresh = Array.from(mine.querySelectorAll("*")).filter((e) => vis(e) && !e.hasAttribute(B));
    const now = Array.from(mine.querySelectorAll(CTL)).filter(vis).length;
    if (fresh.some((e) => e.matches(CTL) || holdsCtl(e)) && now > Number(mine.getAttribute(`${B}-ctls`))) {
      return done([mine], "row");
    }
  }

  // the new boxes the press drew: each new element whose parent was drawn before
  const fresh = Array.from(document.querySelectorAll("body *")).filter((e) => vis(e) && !e.hasAttribute(B));
  const isFresh = new Set<Element>(fresh);
  const roots = fresh.filter((e) =>
    !(e.parentElement && isFresh.has(e.parentElement)) && !furniture(e) && !inDialog(e) && !tangled(e) &&
    !e.querySelector("[data-ks-row]") && holdsCtl(e)
  );

  // 2. straight after our row (or after the box that holds only our row)
  if (mine) {
    const prev = (e: Element): Element | null => {
      const p = e.parentElement;
      if (!p) return null;
      const kids = Array.from(p.children);
      const i = kids.indexOf(e);
      return i > 0 ? kids[i - 1] : null;
    };
    const next = roots.filter((r) => {
      let x: Element | null = r;
      for (let up = 0; x && up < 3; up++) {
        const before = prev(x);
        if (before && (before === mine || (before.contains(mine) && !others.some((o) => before.contains(o))))) {
          return true;
        }
        x = x.parentElement;
        if (!x || others.some((o) => x!.contains(o))) break;
      }
      return false;
    });
    if (next.length) return done(next, "next");
  }

  // 3. a box that names our key, outside every key row (new, or a panel beside the list drawn again for our key)
  const named = Array.from(document.querySelectorAll("body *")).filter((e) =>
    vis(e) && !furniture(e) && !inDialog(e) && !tangled(e) && !(mine && mine.contains(e)) &&
    !e.querySelector("[data-ks-row]") &&
    names(e)
  );
  // the innermost boxes that name it, each grown to the largest box that still holds no key row
  const leaves = named.filter((e) => !named.some((o) => o !== e && e.contains(o)));
  const boxes: Element[] = [];
  for (const leaf of leaves.slice(0, 12)) {
    let el: Element = leaf;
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
