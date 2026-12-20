// `revoke.emailConfirm` in the Keystand extension (engine 21; decided 2026-12-19 by the maintainer, docs/invariants.md
// "Revoke: emailed confirmation"): the in-page halves of what src/playwright/revoke_email.ts asks its EmailConfirmUi.
// Each is self-contained (serialised into the page by chrome.scripting) and presses at most one control per call.
//   emailCodePage   the dialog OUR press opened (every dialog shown before it carries `old`, markDialogsPage): its visible
//                   text fields and its buttons named `button`; "fill" types the code into the ONE field and presses the
//                   ONE button, once, and only when there is exactly one of each
//   pageButtonPage  the buttons named `button` on the page an emailed link opened; "press" presses the one, once
// The code is an argument in memory: it is never returned, logged or kept by these functions.

/** In the page: the dialog our press opened, its one code field and its one `button`. Self-contained. */
export function emailCodePage(
  [old, button, code, step]: [string, string, string, "look" | "fill"],
): { fields: number; buttons: number; ok?: boolean } {
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
  };
  const sel = ["[role=dialog]", "[role=alertdialog]", "dialog[open]", "mat-dialog-container"]
    .map((d) => `${d}:not([${old}])`).join(",");
  const dialogs = Array.from(document.querySelectorAll(sel)).filter(shown);
  // the same text-field rule as the Playwright runner (revoke.ts TEXT_INPUT): an input of no other kind, or a textarea
  const NOT_TEXT = new Set([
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
    "week",
  ]);
  const fields: HTMLInputElement[] = [];
  const buttons: HTMLElement[] = [];
  const want = String(button || "").replace(/\s+/g, " ").trim().toLowerCase();
  for (const d of dialogs) {
    for (const i of Array.from(d.querySelectorAll("input")) as HTMLInputElement[]) {
      const t = String(i.getAttribute("type") || "").toLowerCase();
      if (!NOT_TEXT.has(t) && !i.disabled && shown(i) && !fields.includes(i)) fields.push(i);
    }
    if (!want) continue;
    for (const b of Array.from(d.querySelectorAll("button, [role=button], input[type=submit]")) as HTMLElement[]) {
      const name = String(
        b.getAttribute("aria-label") || (b.tagName === "INPUT" ? (b as HTMLInputElement).value : b.textContent),
      ).replace(/\s+/g, " ").trim().toLowerCase();
      if (name && name.includes(want) && shown(b) && !buttons.includes(b)) buttons.push(b);
    }
  }
  const out = { fields: fields.length, buttons: buttons.length };
  if (step !== "fill") return out;
  if (fields.length !== 1 || buttons.length !== 1 || !/^[A-Za-z0-9]{4,10}$/.test(String(code || ""))) {
    return { ...out, ok: false };
  }
  const f = fields[0];
  try {
    if (typeof f.focus === "function") f.focus();
    const proto = typeof HTMLInputElement !== "undefined" && f instanceof HTMLInputElement
      ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      : null;
    if (proto && proto.set) proto.set.call(f, code);
    else f.value = code;
    f.dispatchEvent(new Event("input", { bubbles: true }));
    f.dispatchEvent(new Event("change", { bubbles: true }));
    buttons[0].click(); // once
  } catch {
    return { ...out, ok: false };
  }
  return { ...out, ok: true };
}

/** In the page an emailed link opened: the buttons named `button`; "press" presses the one, once. Self-contained. */
export function pageButtonPage([button, step]: [string, "look" | "press"]): { buttons: number; ok?: boolean } {
  const want = String(button || "").replace(/\s+/g, " ").trim().toLowerCase();
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
  };
  const list = want
    ? (Array.from(document.querySelectorAll("button, [role=button], input[type=submit]")) as HTMLElement[]).filter(
      (b) => {
        const name = String(
          b.getAttribute("aria-label") || (b.tagName === "INPUT" ? (b as HTMLInputElement).value : b.textContent),
        ).replace(/\s+/g, " ").trim().toLowerCase();
        return !!name && name.includes(want) && shown(b);
      },
    )
    : [];
  if (step !== "press") return { buttons: list.length };
  if (list.length !== 1) return { buttons: list.length, ok: false };
  list[0].click(); // once
  return { buttons: 1, ok: true };
}

/** The emailed link a revoke may open: exactly the one the sign-in link reader picked, and only when it is https, has
 * no user info or port, and is on the recipe's own domains (a tracked link off them is not followed here). Pure. */
export function revokeLinkOk(url: unknown, domains: string[]): boolean {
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
