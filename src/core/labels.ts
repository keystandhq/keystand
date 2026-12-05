// Key names (kgstores/labels.py): the rules for new labels, and picking keys by label glob.
import { looksSecret } from "./perms.ts";
import { valid } from "./idents.ts";
import { pyRepr } from "./pyrepr.ts";

export const LIVE = ["active"];
export const ID_REF_RE = /^[0-9a-f]{4,12}$/;

export class LabelError extends Error {}

export function check(label: unknown): string {
  if (typeof label !== "string" || !valid("label", label)) {
    throw new LabelError(
      `invalid label ${
        pyRepr(label)
      }: letters, digits, . _ - (max 128 chars), starting with a letter or digit, like prod or ci-runner`,
    );
  }
  if (looksSecret(label)) {
    throw new LabelError("invalid label: it looks like a key or an email; use a short name like prod or ci-runner");
  }
  return label;
}

export const shapeOk = (label: unknown) => typeof label === "string" && valid("label", label);
export const isLive = (e: any) => !!e && typeof e === "object" && LIVE.includes(e.status);
export const siteLabel = (e: any) => e.siteLabel || e.label;

/** Python fnmatch.translate (3.11), case-sensitive (fnmatchcase). */
export function fnmatchRe(pat: string): RegExp {
  let res = "", i = 0;
  const n = pat.length;
  while (i < n) {
    const c = pat[i++];
    if (c === "*") {
      if (!res.endsWith(".*")) res += ".*";
    } else if (c === "?") res += ".";
    else if (c === "[") {
      let j = i;
      if (j < n && pat[j] === "!") j++;
      if (j < n && pat[j] === "]") j++;
      while (j < n && pat[j] !== "]") j++;
      if (j >= n) res += "\\[";
      else {
        let stuff = pat.slice(i, j).replace(/\\/g, "\\\\");
        i = j + 1;
        if (stuff[0] === "!") stuff = "^" + stuff.slice(1);
        else if (stuff[0] === "^") stuff = "\\" + stuff;
        res += "[" + stuff + "]";
      }
    } else res += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^(?:${res})$`, "su");
}

/** Entries whose label matches a shell glob (case-sensitive; '*' also matches unlabelled keys). */
export function glob<T extends { label?: string | null }>(entries: T[], pattern: string): T[] {
  const re = fnmatchRe(pattern);
  return entries.filter((e) => re.test(e.label || ""));
}
