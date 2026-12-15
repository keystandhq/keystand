// 1Password `op://<vault>/<item>/<field>` references in a project's env files (`init` writes them into .env.tpl with
// the item id; docs/stores.md "1Password references"). Rotate makes a new 1Password item for the new key and later
// deletes the old one, so a reference to the old item id goes stale. Here: find those references in ONE project root
// (the ledger holds no paths, so other folders are never searched), rewrite them in .env.tpl, and say where they can't
// be rewritten. Only the `op://` part of a line is looked at; values are never kept, returned or printed: what comes
// back is a file name, a line number, the variable name and the vault/item ids.
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { valid } from "../core/idents.ts";
import { OP_REF as REF, readSmall } from "./projectscan.ts";
import { applyWiring } from "./onboard.ts";

export const TPL = ".env.tpl";
const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,63})\s*=/;

export interface OpRef {
  file: string;
  line: number;
  var: string | null;
  vault: string;
  item: string;
}

/** The env files at the top of a project that may hold op:// references (.env.tpl first). */
async function envFiles(root: string): Promise<string[]> {
  const ents = (await fs.readDir(root)) ?? [];
  const names = ents.filter((e) => e.isFile && !e.isSymlink && (e.name.startsWith(".env") || e.name.endsWith(".env")))
    .map((e) => e.name).sort();
  return [...names.filter((n) => n === TPL), ...names.filter((n) => n !== TPL)];
}

/** Every op:// reference to one of `items` in the env files at `root` (names, line numbers and ids only). */
export async function findRefs(root: string, items: string[]): Promise<OpRef[]> {
  const want = new Set(items.filter((i) => valid("opaque", i)));
  const out: OpRef[] = [];
  if (!want.size) return out;
  for (const file of await envFiles(root)) {
    const text = await readSmall(join(root, file));
    if (text === null) continue;
    text.split("\n").forEach((l, i) => {
      for (const m of l.matchAll(REF)) {
        if (!want.has(m[2])) continue;
        const v = l.match(LINE)?.[1] ?? null;
        out.push({ file, line: i + 1, var: v && valid("var", v) ? v : null, vault: m[1], item: m[2] });
      }
    });
  }
  return out;
}

/** An old 1Password item -> the item that replaced it (null: none yet, a dry run or no 1Password copy). */
export interface Move {
  from: { item: string; vault: string | null };
  to: { item: string; vault: string | null } | null;
}

/** The old key's 1Password items paired with the new key's (by vault; one new item stands for every old one). */
export function moves(old: any, nw: any | null): Move[] {
  const ops = (e: any) =>
    (e?.pointers ?? []).filter((p: any) => p?.store === "op" && typeof p.loc === "string" && valid("opaque", p.loc))
      .map((p: any) => ({ item: p.loc as string, vault: typeof p.scope?.vault === "string" ? p.scope.vault : null }));
  const news = nw ? ops(nw) : [];
  return ops(old).map((f: any) => ({
    from: f,
    to: news.find((n: any) => n.vault === f.vault) ?? (news.length === 1 ? news[0] : null),
  }));
}

/** The vault segment a rewritten reference gets: the line's own when the vault didn't change (it may be an id). */
function vaultSeg(seg: string, m: Move): string | null {
  const to = m.to!;
  if (!to.vault || to.vault === m.from.vault || to.vault === seg) return seg;
  return /^[A-Za-z0-9_.-]+$/.test(to.vault) ? to.vault : null; // a name with a space would need quoting: say so
}

/** Point .env.tpl's references to an old item at its new item (apply), or say what would change (plan). References
 * that can't be rewritten (another file, no new item, a vault name that needs quoting) come back in `after`, worded
 * for a human. Returns `rewired` rows {file, line, var, from, to, state} and `after` rows. */
export async function rewire(
  root: string | null,
  ms: Move[],
  o: { apply: boolean; cmd?: string; gone?: string },
): Promise<{ rewired: any[]; after: any[] }> {
  const rewired: any[] = [], after: any[] = [];
  if (!root || !ms.length) return { rewired, after };
  const refs = await findRefs(root, ms.map((m) => m.from.item));
  if (!refs.length) return { rewired, after };
  const cmd = o.cmd ?? "keystand";
  const by = new Map(ms.map((m) => [m.from.item, m]));
  const fix: OpRef[] = [];
  for (const r of refs) {
    const m = by.get(r.item)!;
    if (r.file === TPL && (m.to || !o.apply) && (!m.to || vaultSeg(r.vault, m) !== null)) fix.push(r);
    else {
      after.push({
        store: "op",
        name: r.var,
        kind: "edit",
        file: r.file,
        line: r.line,
        note: `${r.file} in ${root} still points at the old 1Password item ${r.item}` + (o.gone ? ` (${o.gone})` : "") +
          `; run \`${cmd} init --apply-wiring\` or edit line ${r.line}`,
      });
    }
  }
  if (!fix.length) return { rewired, after };
  if (!o.apply) {
    for (const r of fix) {
      rewired.push({
        file: r.file,
        line: r.line,
        var: r.var,
        from: r.item,
        to: by.get(r.item)!.to?.item ?? null,
        state: "planned",
      });
    }
    return { rewired, after };
  }
  const text = await readSmall(join(root, TPL)); // read again just before the write
  if (text === null) return { rewired, after };
  const lines = text.split("\n");
  const done = new Set<number>();
  for (const r of fix) {
    const m = by.get(r.item)!;
    const l = lines[r.line - 1];
    if (l === undefined) continue;
    const neu = l.replace(REF, (all, seg, item) => {
      if (item !== r.item) return all;
      return `op://${vaultSeg(seg, m)}/${m.to!.item}/`;
    });
    if (neu !== l) {
      lines[r.line - 1] = neu;
      done.add(r.line);
    }
  }
  if (done.size) await applyWiring(root, { [TPL]: lines.join("\n") }); // atomic, mode kept, never a link
  for (const r of fix) {
    if (!done.has(r.line)) continue;
    rewired.push({
      file: r.file,
      line: r.line,
      var: r.var,
      from: r.item,
      to: by.get(r.item)!.to!.item,
      state: "rewritten",
    });
  }
  return { rewired, after };
}

/** One line per rewired row, for text output. */
export function describeRewired(x: any): string {
  return x.state === "planned"
    ? `${x.file} line ${x.line}` + (x.var ? ` (${x.var})` : "") + `: would point at the new 1Password item` +
      ` instead of ${x.from}`
    : `${x.file} line ${x.line}` + (x.var ? ` (${x.var})` : "") + `: now points at 1Password item ${x.to}`;
}
