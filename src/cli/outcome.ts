// How `consent`, `setup` and `pair` end, for a person: one outcome line (✓ done, ✗ not done, … waiting for something)
// and one `Next:` line with the command to run. Colour only on a terminal without NO_COLOR (c.ui / c.uiErr, ui.ts).
import type { Ctx } from "./next.ts";
import { paint, type Style, type Ui } from "./ui.ts";

const MARK = { ok: ["✓", "green"], no: ["✗", "red"], wait: ["…", "yellow"] } as const;

export function outcomeLines(ui: Ui | null | undefined, kind: keyof typeof MARK, text: string, next: string): string[] {
  const [sign, colour] = MARK[kind];
  const head = `${sign} ${text}`;
  return ["", ui ? paint(ui, head, colour as Style, "bold") : head, `Next: ${next}`];
}

/** Done, or waiting: on stdout. */
export function done(c: Ctx, text: string, next: string, kind: "ok" | "wait" = "ok"): void {
  for (const l of outcomeLines(c.ui, kind, text, next)) c.out(l);
}

/** Not done: on stderr, like every other refusal. */
export function failed(c: Ctx, text: string, next: string): void {
  for (const l of outcomeLines(c.uiErr, "no", text, next)) c.err(l);
}
