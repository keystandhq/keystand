// @ts-nocheck: one self-contained function that Playwright serialises into the page; it uses nothing from this module.
// deno-lint-ignore-file
// The row finder's page side (row_finder.ts). Finds the row of the key named `label` and the one control that would
// start its deletion. It clicks nothing, and fails closed: two candidates, or anything it can't tell, is not found.
export function findKeyRowInPage([label, opts]) {
  opts = opts || {};
  const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const txt = (e) => (e.innerText || "").replace(/\s+/g, " ").trim();
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = (t) => (t.match(new RegExp(`(?:^|[^\\w-])${esc}(?=[^\\w-]|$)`, "g")) || []).length;
  const MASK =
    /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[\w-]{3,8}|[\w-]{2,}(?:[•*·●]{3,}(?:(?:\.{3,}|…)?[\w-]{0,8})|(?:\.{3,}|…)[\w-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[\w-]{3,8}/g;
  const masks = (t) => [...new Set((t.match(MASK) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, "")))];
  const BAD =
    "dialog, [role=dialog], [role=alertdialog], nav, [role=navigation], select, [role=listbox], [role=option], pre, code, [role=status], [role=alert], [aria-live]";
  const name = (b) => (b.getAttribute("aria-label") || b.title || txt(b) || "").replace(/\s+/g, " ").trim();
  const DEL = /\b(delete|revoke|remove|trash)\b/i, MENU = /\b(more|actions?|options|menu)\b|^[.…⋯⋮]+$/i;
  const HARMLESS = /\b(copy|reveal|show|hide|view|eye|sort|filter|close|dismiss|expand|collapse)\b/i;
  const controls = (e) =>
    [...e.querySelectorAll("button, [role=button], a[href], [aria-haspopup]")].filter((b) =>
      vis(b) && !b.disabled &&
      !(b.parentElement && b.parentElement.closest("button, [role=button]") &&
        e.contains(b.parentElement.closest("button, [role=button]")))
    );
  // a control's name may say only what it does and to what kind of thing, or name our key; never another object
  const generic = (n) =>
    !n.replace(label, " ").toLowerCase().replace(
      /\b(delete|revoke|remove|trash|more|actions?|options|menu|for|api|access|keys?|tokens?|this|permanently|the|row)\b|[^\p{L}\p{N}]+/gu,
      "",
    ) && !/\ball\b/i.test(n);
  const kindOf = (b) => {
    const n = name(b);
    if ((DEL.test(n) || MENU.test(n)) && !generic(n)) return "other";
    if (n.includes(label)) {
      const rest = n.replace(label, "");
      if (DEL.test(rest)) return "delete";
      if (MENU.test(rest)) return "menu";
      return "other";
    }
    if (b.tagName === "A") return "other";
    if (DEL.test(n)) return "delete";
    if (HARMLESS.test(n)) return "other";
    if (MENU.test(n) || b.getAttribute("aria-haspopup") === "menu") return "menu";
    if (!n) return "icon";
    return "other";
  };
  const describe = (b) => kindOf(b) + ":" + (name(b).replace(label, "{label}").slice(0, 40) || "(no name)");
  // 1. where our name is drawn, whole
  // by text node, for a name beside an icon or an avatar; the row must still show it whole (below)
  const longer = (t) => {
    for (let i = t.indexOf(label); i >= 0; i = t.indexOf(label, i + 1)) {
      const b = t[i - 1] || "", rest = t.slice(i + label.length);
      if (
        /[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]/u.test(b) ||
        /^(?:[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]|[.:/@+~]+[\p{L}\p{N}]|…|\.\.)/u.test(rest)
      ) {
        return true;
      }
    }
    return false;
  };
  const own = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === label);
  let at = [...document.body.querySelectorAll("*")].filter((e) =>
    vis(e) &&
    (own(e) || (txt(e) === label && ![...e.children].some((c) => vis(c) && txt(c) === label)) ||
      e.getAttribute("title") === label)
  );
  const drawn = at.length;
  at = at.filter((e) => !e.closest(BAD) && !e.closest("h1, h2, h3, h4, h5, h6"));
  if (!at.length) {
    return {
      ok: false,
      why: drawn ? "our name is only in a dialog, menu, nav or code" : "our name is not on the page",
    };
  }
  // 2. each place -> its row: the nearest tr/role=row, else the nearest box that holds a delete/menu control
  const rows = new Map(), no = [];
  for (const leaf of at) {
    let row = leaf.closest("tr, [role=row]");
    if (!row) {
      row = leaf;
      while (
        row && row !== document.body && !controls(row).some((b) => ["delete", "menu", "icon"].includes(kindOf(b)))
      ) row = row.parentElement;
    }
    if (!row || row === document.body) {
      no.push("no box with a control");
      continue;
    }
    // our name is the row's name: the first text the row shows (a note or "created by" cell that says it is not)
    if (!txt(row).replace(/^\S /, "").startsWith(label)) {
      no.push("our name is not the row's first text");
      continue;
    }
    if (longer(txt(row))) {
      no.push("the row shows a longer name than ours");
      continue;
    }
    if (row.querySelector("nav, h1, h2, table, form") || row.closest("body") === null) {
      no.push("the box is wider than a row");
      continue;
    }
    if (whole(txt(row)) > 1 && !row.matches("tr, [role=row]")) {
      no.push("our name twice in the box");
      continue;
    }
    const ml = [...row.querySelectorAll("*")].filter((e) =>
      vis(e) && masks(txt(e)).length &&
      (/[•*·●]{3}|ending in/i.test(txt(e)) || !!e.closest("code") || !/\s/.test(txt(e))) && ![...e.children].some((c) =>
        vis(c) && masks(txt(c)).length
      )
    );
    const ms = ml.length === 1 ? masks(txt(ml[0])) : [];
    if (ml.length > 1) {
      no.push("the box shows two masked keys");
      continue;
    }
    if (opts.mask && ms.length && !ms.includes(opts.mask)) {
      no.push("the row shows another masked key");
      continue;
    }
    const cs = controls(row),
      del = cs.filter((b) => kindOf(b) === "delete"),
      menu = cs.filter((b) => kindOf(b) === "menu"),
      icon = cs.filter((b) => kindOf(b) === "icon");
    const pick = del.length === 1
      ? del[0]
      : del.length
      ? null
      : menu.length === 1
      ? menu[0]
      : menu.length
      ? null
      : icon.length === 1
      ? icon[0]
      : null;
    if (!pick) {
      no.push(`controls: ${cs.map(describe).join(", ") || "none"}`);
      continue;
    }
    if (!row.matches("tr, [role=row]")) {
      // a div box was reached by climbing: the control must be drawn with our name, not be a neighbour's
      const a = leaf.getBoundingClientRect(), b = pick.getBoundingClientRect();
      const named = name(pick).includes(label);
      const sameLine = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= Math.min(a.height, b.height) / 2;
      // a taller card counts only when it shows one masked key of its own (and, when we know it, ours)
      const card = ml.length === 1 && row.getBoundingClientRect().height < 260 && txt(row).length < 400;
      if (!named && !sameLine && !card) {
        no.push("the only control is not drawn with our name");
        continue;
      }
      const dates = (txt(row).match(
        /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b/g,
      ) || []).length;
      if (!named && dates > 3) {
        no.push("the box looks like several rows");
        continue;
      }
    }
    rows.set(row, { pick, tag: row.tagName.toLowerCase(), mask: ms.length ? "shown" : "none" });
  }
  if (rows.size !== 1) {
    return {
      ok: false,
      why: rows.size ? `${rows.size} rows carry our name and a control` : [...new Set(no)].join("; "),
      places: at.length,
    };
  }
  const [[row, r]] = rows;
  for (const a of ["data-ks-found-row", "data-ks-found-ctl"]) {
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
    rowControls: controls(row).map(describe),
  };
}
