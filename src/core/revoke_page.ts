// In-page functions of a revoke's confirm layers, shared by the Playwright runner (page.evaluate) and the Keystand
// extension (chrome.scripting.executeScript, bundled into extension/replay.js by tools/build_extension.ts). Each one is
// SELF-CONTAINED: it is serialised into the page, so it may use nothing outside its own body and its one argument.
// docs/extension-parity.md. Only the decisions live here; the presses stay with each runner (one press, never retried).
// deno-lint-ignore-file no-explicit-any

/** The one confirm that may be pressed outside a dialog and outside the row (decided by the user 2026-12-17). */
export const OVERLAY_CONFIRM = {
  site: "deepgram",
  domain: "deepgram.com",
  sentence: "Delete this API key? This will remove access for all apps and integrations that use this key.",
  button: "Delete key",
};

/** revoke.overlayConfirm is Deepgram's alone: its own site, sentence, button and domains. */
export function overlayAllowed(site: string, domains: string[], rv: { [k: string]: unknown }): boolean {
  return site === OVERLAY_CONFIRM.site && rv.overlayConfirm === OVERLAY_CONFIRM.sentence &&
    rv.confirmButton === OVERLAY_CONFIRM.button && domains.length > 0 &&
    domains.every((d) => d === OVERLAY_CONFIRM.domain || d.endsWith(`.${OVERLAY_CONFIRM.domain}`));
}

/** Before the row control is pressed: keep hold of our row's element (`rowSel`: the runner's mark for it), and note
 * every control already on the page. */
export function pinInlinePage(rowSel: string): boolean {
  document.querySelectorAll("[data-ks-pin]").forEach((e) => e.removeAttribute("data-ks-pin"));
  document.querySelectorAll("button, [role=button], input[type=submit]").forEach((e) =>
    e.setAttribute("data-ks-before", "")
  );
  const row = document.querySelector(rowSel);
  row?.setAttribute("data-ks-pin", "");
  return !!row;
}

/** After the press: the shown, enabled buttons named exactly like the recipe's confirm that were not there before. `ours`
 * is false unless the pinned element is still in the page and still shows our key's name or masked display. The one
 * button in our row is tagged data-ks-inline; with any other count nothing is tagged. */
export function inlineConfirmPage(
  [names, label, display]: [string[], string, string],
): { ours: boolean; inRow: number; outside: number } {
  document.querySelectorAll("[data-ks-inline]").forEach((e) => e.removeAttribute("data-ks-inline"));
  const sq = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();
  const row = document.querySelector<HTMLElement>("[data-ks-pin]");
  const text = row ? sq(row.innerText) : "";
  const ours = !!row && ((!!label && text.includes(label)) || (!!display && text.includes(sq(display))));
  const want = names.map((x) => sq(x).toLowerCase());
  const fresh = Array.from(document.querySelectorAll<HTMLButtonElement>("button, [role=button], input[type=submit]"))
    .filter((b) =>
      !b.hasAttribute("data-ks-before") && b.getClientRects().length > 0 && !b.disabled &&
      b.getAttribute("aria-disabled") !== "true" &&
      want.includes(sq(b.innerText || b.getAttribute("aria-label") || b.value || "").toLowerCase())
    );
  const mine = ours ? fresh.filter((b) => row!.contains(b)) : [];
  if (mine.length === 1) mine[0].setAttribute("data-ks-inline", "");
  return { ours, inRow: mine.length, outside: fresh.length - mine.length };
}

/** Is Deepgram's confirm on the page, and may its button be pressed? `open`: the sentence is shown at all. `ok`: it is
 * in one fixed box with no dialog role and no row in it, our pinned row still shows our name, and there is exactly one
 * "Delete key" button on the page, inside that box, that was not there before our press (tagged data-ks-overlay). */
export function overlayConfirmPage([sentence, button, label]: string[]): { open: boolean; ok: boolean; why: string } {
  document.querySelectorAll("[data-ks-overlay]").forEach((e) => e.removeAttribute("data-ks-overlay"));
  const sq = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();
  const no = (why: string, open = true) => ({ open, ok: false, why });
  if (!sq(document.body.innerText).includes(sentence)) return no("the confirm's sentence is not on the page", false);
  const shown = (e: Element) => e.getClientRects().length > 0;
  const all = Array.from(document.querySelectorAll<HTMLButtonElement>("button, [role=button], input[type=submit]"))
    .filter((b) => shown(b) && sq(b.innerText || b.getAttribute("aria-label") || b.value || "") === button);
  if (all.length !== 1) return no(`${all.length} ${button} buttons are on the page, not one`);
  const b = all[0];
  if (b.hasAttribute("data-ks-before") || b.disabled) return no(`the ${button} button was there before our press`);
  let box: HTMLElement | null = b.parentElement;
  while (box && getComputedStyle(box).position !== "fixed") box = box.parentElement;
  if (!box || !sq(box.innerText).includes(sentence)) {
    return no(`the ${button} button is not in an overlay with that sentence`);
  }
  if (
    box.closest("[role=dialog], [role=alertdialog], [aria-modal=true], dialog") ||
    box.querySelector("[data-ks-pin], tr")
  ) {
    return no("the overlay is not the plain box the recipe describes");
  }
  const row = document.querySelector<HTMLElement>("[data-ks-pin]");
  if (!row || !sq(row.innerText).includes(label)) return no("our key's row is no longer the row we pressed");
  b.setAttribute("data-ks-overlay", "");
  return { open: true, ok: true, why: "" };
}

/** Before the row control is pressed: mark every dialog already drawn (`attr`), so only what the press opens counts. */
export function markDialogsPage(attr: string): void {
  for (
    const d of document.querySelectorAll(
      "[role=dialog], [role=alertdialog], dialog[open], mat-dialog-container, [class*=modal i]",
    )
  ) {
    const r = d.getBoundingClientRect();
    if (r.width && r.height) d.setAttribute(attr, "");
  }
}

/** revoke.expire, the extension's presses (the Playwright runner does the same with its locators, revoke.ts): in the ONE
 * dialog our press opened (not marked by markDialogsPage), which names our key whole, open its single dropdown
 * (`step` "open") and then press the option named exactly `option` (`step` "pick"). Each call presses at most one
 * control; the caller calls each step once. Self-contained. */
export function expirePage(
  [old, label, option, step]: [string, string, string, string],
): { ok: boolean; why: string; wait?: boolean } {
  const shown = (e: Element) => e.getClientRects().length > 0;
  const sel = ["[role=dialog]", "[role=alertdialog]", "dialog[open]", "mat-dialog-container"].map((d) =>
    `${d}:not([${old}])`
  ).join(",");
  const dlgs = Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(shown);
  if (dlgs.length !== 1) return { ok: false, wait: dlgs.length === 0, why: `${dlgs.length} new dialogs, not one` };
  const dlg = dlgs[0];
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`(^|[^\\w-])${esc}([^\\w-]|$)`).test(dlg.innerText || "")) {
    return { ok: false, why: "the expiry dialog does not name our key" };
  }
  if (step === "open") {
    const boxes = Array.from(dlg.querySelectorAll<HTMLElement>("[role=combobox]"));
    if (boxes.length !== 1) return { ok: false, why: "the expiry dialog has no single dropdown" };
    boxes[0].click();
    return { ok: true, why: "" };
  }
  const sq = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();
  const opts = Array.from(document.querySelectorAll<HTMLElement>("[role=option]")).filter((o) =>
    shown(o) && sq(o.innerText || o.getAttribute("aria-label") || "") === option
  );
  if (opts.length !== 1) {
    return { ok: false, wait: opts.length === 0, why: `${opts.length} '${option}' options, not one` };
  }
  opts[0].click();
  return { ok: true, why: "" };
}
