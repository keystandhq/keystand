// Terminal formatting for people: width, wrapping, a few symbols and colors. Used only when a stream is a real
// terminal (`detect`); pipes, --json and TERM=dumb get the plain text, byte for byte. Everything here returns lines
// that fit the terminal: prose wraps at words, a command that doesn't fit continues with `\` (still pasteable), and a
// longer single word (an id, a URL, a path) is broken, never cut off.
import { env } from "../core/compat.ts";

export interface Ui {
  width: number;
  color: boolean;
}

/** Wider than this is harder to read, so lines stop here. */
export const MAX_WIDTH = 100;

export interface Term {
  tty: boolean;
  columns: number | null;
  term: string | undefined;
  noColor: boolean;
}

export function uiFor(t: Term): Ui | null {
  if (!t.tty || t.term === "dumb") return null;
  return { width: Math.max(20, Math.min(t.columns || 80, MAX_WIDTH)), color: !t.noColor };
}

/** How to draw on `stream`, or null: not a terminal (a pipe, a file, an agent) or TERM=dumb. */
export function detect(stream: "stdout" | "stderr"): Ui | null {
  try {
    const tty = Deno[stream].isTerminal();
    if (!tty) return null;
    let columns: number | null = null;
    try {
      columns = Deno.consoleSize().columns;
    } catch { /* unknown size: 80 */ }
    let term: string | undefined;
    try {
      term = Deno.env.get("TERM");
    } catch { /* not allowed */ }
    // NO_COLOR: any non-empty value (no-color.org); env() covers KEYSTAND_NO_COLOR too
    return uiFor({ tty, columns, term, noColor: Deno.noColor || !!env("NO_COLOR") });
  } catch {
    return null;
  }
}

export type Style = "bold" | "dim" | "red" | "green" | "yellow" | "blue" | "cyan";
const CODE: Record<Style, number> = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, blue: 34, cyan: 36 };

export const paint = (ui: Ui, s: string, ...styles: Style[]) =>
  ui.color && s && styles.length ? `\x1b[${styles.map((x) => CODE[x]).join(";")}m${s}\x1b[0m` : s;

/** Text from a ledger, a site or the helper can't move the cursor or recolor the screen. */
export const clean = (s: unknown) =>
  // deno-lint-ignore no-control-regex
  String(s ?? "").replace(/\t/g, " ").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

// East Asian wide and emoji take two columns; combining marks and joiners take none.
const WIDE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u;
const ZERO = /[\p{Mn}\p{Me}​-‏⁠︀-️]/u;
const charWidth = (ch: string) => ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;

/** Columns a string takes on screen (color codes take none). */
export function cols(s: string): number {
  let n = 0;
  // deno-lint-ignore no-control-regex
  for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) n += charWidth(ch);
  return n;
}

export const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - cols(s)));

function chop(word: string, width: number): string[] {
  const out: string[] = [];
  let cur = "", n = 0;
  for (const ch of word) {
    const w = charWidth(ch);
    if (n + w > width && cur) {
      out.push(cur);
      cur = "";
      n = 0;
    }
    cur += ch;
    n += w;
  }
  if (cur) out.push(cur);
  return out;
}

/** Words of one line of prose; a `backticked command` stays together (the backticks aren't shown). */
function words(line: string, width: number): string[] {
  const tokens = line.match(/(?:`[^`]*`|[^\s`])+|`/g) ?? [];
  return tokens.flatMap((t) => {
    const shown = t.replace(/`([^`]*)`/g, "$1");
    if (cols(shown) <= width) return [shown];
    return shown.split(/\s+/).filter(Boolean).flatMap((w) => chop(w, width));
  });
}

export interface Block {
  /** before the first line (may hold color codes) */
  first?: string;
  /** before the following lines; default: as many spaces as `first` takes */
  rest?: string;
  style?: Style[];
}

/** `text` wrapped to the terminal, with a hanging indent. */
export function wrap(ui: Ui, text: unknown, b: Block = {}): string[] {
  const first = b.first ?? "";
  const rest = b.rest ?? " ".repeat(cols(first));
  const out: string[] = [];
  const room = () => Math.max(8, ui.width - cols(out.length ? rest : first));
  const push = (s: string) => out.push((out.length ? rest : first) + paint(ui, s, ...(b.style ?? [])));
  for (const para of clean(text).split("\n")) {
    let line = "";
    for (const w of words(para, Math.max(8, ui.width - Math.max(cols(first), cols(rest))))) {
      if (line && cols(line) + 1 + cols(w) > room()) {
        push(line);
        line = "";
      }
      line += (line ? " " : "") + w;
    }
    if (line) push(line);
  }
  if (!out.length && first) out.push(first.trimEnd());
  return out;
}

/** A command to type: on its own line(s); too long for the width, it continues with a trailing backslash. */
export function command(ui: Ui, cmd: string, indent = 4): string[] {
  const text = clean(cmd);
  const whole = " ".repeat(indent) + paint(ui, text, "bold");
  if (cols(whole) <= ui.width) return [whole];
  const lines = wrap({ ...ui, width: ui.width - 2 }, text, {
    first: " ".repeat(indent),
    rest: " ".repeat(indent + 2),
    style: ["bold"],
  });
  return lines.map((l, i) => i < lines.length - 1 ? `${l} \\` : l);
}

/** Two aligned columns, stacked (key, then the text indented below) when the terminal is too narrow for both. */
export function pairs(ui: Ui, rows: [string, string][], indent = 2, keyStyle: Style[] = []): string[] {
  if (!rows.length) return [];
  const pre = " ".repeat(indent);
  const w = Math.max(...rows.map(([k]) => cols(k)));
  const stack = ui.width - indent - w - 2 < 24;
  return rows.flatMap(([k, v]) => {
    const key = paint(ui, clean(k), ...keyStyle);
    if (!stack) return wrap(ui, v, { first: pre + pad(key, w) + "  " });
    return [...wrap(ui, k, { first: pre, style: keyStyle }), ...(v ? wrap(ui, v, { first: pre + "    " }) : [])];
  });
}

/** A table with a header row; when it doesn't fit, one block per row with `HEAD value` pairs. */
export function table(ui: Ui, heads: string[], rows: string[][], indent = 0): string[] {
  const pre = " ".repeat(indent);
  const data = rows.map((r) => r.map(clean));
  const w = heads.map((h, i) => Math.max(cols(h), ...data.map((r) => cols(r[i] ?? ""))));
  const total = indent + w.reduce((a, b) => a + b, 0) + 2 * (w.length - 1);
  if (total <= ui.width) {
    const line = (r: string[]) => r.map((x, i) => pad(x, w[i])).join("  ").trimEnd();
    return [pre + paint(ui, line(heads), "dim"), ...data.map((r) => pre + line(r))];
  }
  const hw = Math.max(...heads.slice(1).map(cols));
  return data.flatMap((r) => [
    ...wrap(ui, r[0], { first: pre, style: ["bold"] }),
    ...heads.slice(1).flatMap((h, i) => wrap(ui, r[i + 1], { first: `${pre}  ${paint(ui, pad(h, hw), "dim")}  ` })),
  ]);
}
