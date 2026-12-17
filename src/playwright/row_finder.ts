// Finds the row of the key named `label` and the one control that would start its deletion, on any keys list: a table, a
// div list or cards. It clicks nothing. It is a LOCATOR only: a revoke uses it when the recipe's row button or row reader
// finds nothing, and every identity check of the revoke still decides whether that row may be touched; after a mint it
// runs as a rehearsal (report only). It fails closed: two candidates, or anything it can't tell, is "not found".
import type { PwPage } from "./run.ts";

export interface FoundRow {
  ok: boolean;
  why?: string;
  /** delete: the control itself deletes; menu / icon: it must open a menu that offers the delete */
  kind?: "delete" | "menu" | "icon";
  control?: string;
  row?: string;
}

import { findKeyRowInPage } from "./row_finder_page.ts";

/** Runs the finder on the page. On ok the row carries data-ks-found-row and the control data-ks-found-ctl. */
export async function findKeyRow(page: unknown, label: string, mask?: string | null): Promise<FoundRow> {
  if (!label) return { ok: false, why: "no name to look for" };
  const p = page as { evaluate(f: unknown, a: unknown): Promise<FoundRow> };
  try {
    return await p.evaluate(
      findKeyRowInPage,
      [label, mask ? { mask } : {}],
    );
  } catch {
    return { ok: false, why: "the page could not be read" };
  }
}

/** Is `label` drawn anywhere on the page as a text of its own? The proof after a delete that used the finder. */
export async function nameDrawn(page: PwPage, label: string): Promise<boolean> {
  const p = page as unknown as { evaluate(f: (l: string) => boolean, l: string): Promise<boolean> };
  return await p.evaluate((l: string) => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if ((n.textContent ?? "").trim() === l && (n.parentElement?.getClientRects().length ?? 0) > 0) return true;
    }
    return false;
  }, label).catch(() => true);
}
