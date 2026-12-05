// Python difflib.unified_diff (SequenceMatcher with no junk heuristics: files here are small, so autojunk never
// applies below 200 lines; that is the one place a very long input could differ). Pure; used by `init`'s diff.

type Block = [number, number, number];

function longestMatch(a: string[], b2j: Map<string, number[]>, alo: number, ahi: number, blo: number, bhi: number) {
  let besti = alo, bestj = blo, bestsize = 0;
  let j2len = new Map<number, number>();
  for (let i = alo; i < ahi; i++) {
    const nj = new Map<number, number>();
    for (const j of b2j.get(a[i]) ?? []) {
      if (j < blo) continue;
      if (j >= bhi) break;
      const k = (j2len.get(j - 1) ?? 0) + 1;
      nj.set(j, k);
      if (k > bestsize) {
        besti = i - k + 1;
        bestj = j - k + 1;
        bestsize = k;
      }
    }
    j2len = nj;
  }
  return [besti, bestj, bestsize] as Block;
}

function matchingBlocks(a: string[], b: string[]): Block[] {
  const b2j = new Map<string, number[]>();
  b.forEach((x, i) => {
    const l = b2j.get(x);
    if (l) l.push(i);
    else b2j.set(x, [i]);
  });
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  const blocks: Block[] = [];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const m = longestMatch(a, b2j, alo, ahi, blo, bhi);
    const [i, j, k] = m;
    if (k) {
      blocks.push(m);
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const merged: Block[] = [];
  let [i1, j1, k1] = [0, 0, 0];
  for (const [i2, j2, k2] of blocks) {
    if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2;
    else {
      if (k1) merged.push([i1, j1, k1]);
      [i1, j1, k1] = [i2, j2, k2];
    }
  }
  if (k1) merged.push([i1, j1, k1]);
  merged.push([a.length, b.length, 0]);
  return merged;
}

type Op = [string, number, number, number, number];

function opcodes(a: string[], b: string[]): Op[] {
  let i = 0, j = 0;
  const out: Op[] = [];
  for (const [ai, bj, size] of matchingBlocks(a, b)) {
    let tag = "";
    if (i < ai && j < bj) tag = "replace";
    else if (i < ai) tag = "delete";
    else if (j < bj) tag = "insert";
    if (tag) out.push([tag, i, ai, j, bj]);
    i = ai + size;
    j = bj + size;
    if (size) out.push(["equal", ai, i, bj, j]);
  }
  return out;
}

function grouped(a: string[], b: string[], n = 3): Op[][] {
  const codes = opcodes(a, b);
  if (!codes.length) codes.push(["equal", 0, 1, 0, 1]);
  if (codes[0][0] === "equal") {
    const [t, i1, i2, j1, j2] = codes[0];
    codes[0] = [t, Math.max(i1, i2 - n), i2, Math.max(j1, j2 - n), j2];
  }
  const last = codes.length - 1;
  if (codes[last][0] === "equal") {
    const [t, i1, i2, j1, j2] = codes[last];
    codes[last] = [t, i1, Math.min(i2, i1 + n), j1, Math.min(j2, j1 + n)];
  }
  const nn = n + n;
  const groups: Op[][] = [];
  let group: Op[] = [];
  for (const [tag, i1a, i2, j1a, j2] of codes) {
    let i1 = i1a, j1 = j1a;
    if (tag === "equal" && i2 - i1 > nn) {
      group.push([tag, i1, Math.min(i2, i1 + n), j1, Math.min(j2, j1 + n)]);
      groups.push(group);
      group = [];
      i1 = Math.max(i1, i2 - n);
      j1 = Math.max(j1, j2 - n);
    }
    group.push([tag, i1, i2, j1, j2]);
  }
  if (group.length && !(group.length === 1 && group[0][0] === "equal")) groups.push(group);
  return groups;
}

function range(start: number, stop: number): string {
  let beginning = start + 1;
  const length = stop - start;
  if (length === 1) return String(beginning);
  if (!length) beginning -= 1;
  return `${beginning},${length}`;
}

/** Python's splitlines(keepends=True) for the \n-only text JSON dumps produce. */
export function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+/g) ?? [];
}

export function unifiedDiff(aText: string, bText: string, fromfile: string, tofile: string): string {
  const a = lines(aText), b = lines(bText);
  let out = "";
  let started = false;
  for (const group of grouped(a, b)) {
    if (!started) {
      started = true;
      out += `--- ${fromfile}\n+++ ${tofile}\n`;
    }
    const first = group[0], last = group[group.length - 1];
    out += `@@ -${range(first[1], last[2])} +${range(first[3], last[4])} @@\n`;
    for (const [tag, i1, i2, j1, j2] of group) {
      if (tag === "equal") {
        for (const l of a.slice(i1, i2)) out += " " + l;
        continue;
      }
      if (tag === "replace" || tag === "delete") { for (const l of a.slice(i1, i2)) out += "-" + l; }
      if (tag === "replace" || tag === "insert") { for (const l of b.slice(j1, j2)) out += "+" + l; }
    }
  }
  return out;
}
