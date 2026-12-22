// Why a control that IS there cannot be pressed. Playwright's click waits for the control to be visible, stable, enabled
// and to receive the pointer at its centre, and says only "Timeout exceeded" when one of those never holds. This looks at
// the control once and names the reason in one fixed word, so the run can do the one thing that fits it (wait for a greyed
// button, scroll, clear a cover, press the real control behind a decoration) and the dev log can count the reasons.
// Words only: nothing of the page's text is read or returned.

export const PRESS_WHYS = [
  "not-attached", // the element left the document (the page re-rendered it)
  "hidden", // no box, display none or visibility hidden
  "disabled", // disabled, aria-disabled, or inside a disabled fieldset: something else must be done first
  "unstable", // it moves or resizes (an animation)
  "pointer-events", // the page gave it pointer-events: none (a decoration over the real control, or a held state)
  "offscreen", // its centre is outside the window or clipped by a scrolling container
  "covered", // another element receives the pointer at its centre
  "none", // nothing stands in the way now
] as const;
export type PressWhy = (typeof PRESS_WHYS)[number];

/** In the page: the one reason, checked in the order Playwright checks. Self-contained. */
export function whyNotInPage(e: Element): Promise<string> {
  const rect = () => e.getBoundingClientRect();
  if (!e.isConnected) return Promise.resolve("not-attached");
  const cs = getComputedStyle(e);
  const a = rect();
  if (!a.width || !a.height || cs.visibility === "hidden" || cs.display === "none") return Promise.resolve("hidden");
  const off = (e as HTMLButtonElement).disabled === true ||
    !!e.closest('[aria-disabled="true"]') || !!e.closest("fieldset[disabled]");
  if (off) return Promise.resolve("disabled");
  return new Promise<string>((done) => {
    const after = () => {
      if (!e.isConnected) return done("not-attached");
      const b = rect();
      const moved = Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1 || Math.abs(a.width - b.width) > 1 ||
        Math.abs(a.height - b.height) > 1;
      if (moved) return done("unstable");
      if (getComputedStyle(e).pointerEvents === "none") return done("pointer-events");
      const x = b.left + b.width / 2, y = b.top + b.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return done("offscreen");
      for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (!/(auto|scroll|hidden|clip)/.test(`${o.overflowX} ${o.overflowY}`)) continue;
        const r = p.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return done("offscreen");
      }
      const t = document.elementFromPoint(x, y);
      if (!t) return done("offscreen");
      if (e.contains(t) || t.contains(e)) return done("none");
      const lab = t.closest("label") as HTMLLabelElement | null;
      if (lab && (lab.control === e || lab.contains(e))) return done("none");
      done("covered");
    };
    // two frames and a moment: an animation shows as a moved box
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(after, 120)));
    setTimeout(after, 600); // a tab that draws no frames
  });
}

/** What gave a control `pointer-events: none`, in one fixed word (the value is inherited, so the control's own style does
 * not say who set it):
 * - `self`: the control itself, or something inside the button, link or label it belongs to: a decoration; the real
 *   control it belongs to is pressed (markAssociated).
 * - `dialog`: a dialog is open that the control is not in (the page behind a modal): the dialog wants its answer first.
 *   Nothing is pressed through it and waiting does not help.
 * - `page`: a wrapper around it (the `inert` attribute counts): the page holds that part while it loads, saves or
 *   animates. It is waited for, up to a bound, and pressed only once the page lets go.
 * - `no`: it takes the pointer now. */
export const HELD_BY = ["self", "dialog", "page", "no"] as const;
export type HeldBy = (typeof HELD_BY)[number];

/** In the page: who holds the control (see HELD_BY). Reads styles and roles only, no text. Self-contained. */
export function heldByInPage(e: Element): string {
  if (!e.isConnected) return "no";
  const none = (x: Element) => getComputedStyle(x).pointerEvents === "none";
  const inert = e.closest("[inert]");
  if (!none(e) && !inert) return "no";
  const shown = (x: Element) => {
    const r = x.getBoundingClientRect(), c = getComputedStyle(x);
    return r.width > 1 && r.height > 1 && c.visibility !== "hidden" && c.display !== "none" && c.opacity !== "0";
  };
  for (
    const d of Array.from(
      document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog], [aria-modal="true"]'),
    )
  ) {
    if (!d.contains(e) && shown(d) && !none(d)) return "dialog";
  }
  if (inert) return "page";
  // the outermost element in the chain that has the value (its parent takes the pointer): who set it
  let top: Element = e;
  for (let p = e.parentElement; p && none(p); p = p.parentElement) top = p;
  if (top === e) return "self";
  const own = e.closest(
    "button, a[href], label, [role=button], [role=menuitem], [role=tab], [role=checkbox], [role=switch]",
  );
  return own && own !== e && (own === top || top.contains(own) === false) ? "self" : "page";
}

/** In the page: mark the real control behind a decoration that cannot take the pointer (a label's own input or button, the
 * button or link an inert icon or span sits in). Returns whether one was marked (`data-ks-press="1"`). Self-contained. */
export function markAssociated(e: Element): boolean {
  for (const old of Array.from(document.querySelectorAll("[data-ks-press]"))) old.removeAttribute("data-ks-press");
  const takes = (x: Element | null | undefined): x is Element =>
    !!x && x !== e && x.isConnected && getComputedStyle(x).pointerEvents !== "none" &&
    x.getBoundingClientRect().width > 0 && (x as HTMLButtonElement).disabled !== true;
  const lab = (e.closest("label") as HTMLLabelElement | null) ?? (e as HTMLInputElement).labels?.[0] ?? null;
  const cands: (Element | null | undefined)[] = [
    e.tagName === "LABEL" ? (e as HTMLLabelElement).control : null,
    lab && lab !== e ? lab : null,
    lab?.control,
    e.parentElement?.closest(
      "button, a[href], [role=button], [role=menuitem], [role=tab], [role=checkbox], [role=switch]",
    ),
    e.querySelector("button, a[href], input, [role=button]"),
    // a drawn face laid over the real, see-through control (a styled tick box or switch): what takes the pointer there
    ((r) => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))(e.getBoundingClientRect())
      ?.closest("button, a[href], input, [role=button], [role=checkbox], [role=switch], [role=menuitem]"),
  ];
  const hit = cands.find(takes);
  if (!hit) return false;
  hit.setAttribute("data-ks-press", "1");
  return true;
}

export const isPressWhy = (s: unknown): s is PressWhy => (PRESS_WHYS as readonly string[]).includes(s as string);

/** One look. Never throws: an element that cannot be asked is "not-attached". */
export async function whyNot(el: { evaluate(fn: (e: Element) => unknown): Promise<unknown> }): Promise<PressWhy> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((r) => timer = setTimeout(() => r("not-attached"), 3000));
  try {
    const w = await Promise.race([el.evaluate(whyNotInPage).catch(() => "not-attached"), late]);
    return isPressWhy(w) ? w : "not-attached";
  } finally {
    clearTimeout(timer);
  }
}

/** The dev log's words for one press that needed help: fixed words only. */
export function pressDetail(
  step: number,
  why: PressWhy,
  tried: string[],
  end: "pressed" | "unblocked" | "failed",
  mint: boolean,
): string {
  const t = tried.filter((x) => /^[a-z-]{1,20}$/.test(x)).slice(0, 8).join("+") || "none";
  return `step=${step} why=${why} tried=${t} end=${end}${mint ? " mint=1" : ""}`.slice(0, 200);
}
