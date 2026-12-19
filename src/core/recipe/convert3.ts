// The mechanical converter, recipe v2 -> v3 (docs/recipes.md "Recipe format 3"). Pure.
//   revoke.rowButton / menuItem / confirmButton   -> delete.path [row control, menu item, confirm]
//   revoke.rowOpen + after (text hops)            -> delete.path [rowOpen, ...after]
//   revoke.rowButtonSelector                      -> a word only when the selector names the control (aria-label,
//                                                    data-testid, title); a structural selector is reported, not guessed
//   revoke.confirmType / nativeConfirm            -> delete.typeConfirm / delete.nativeConfirm
//   revoke.rowText                                -> dropped (the ledger pins the row; v3 has no row text)
//   revoke.openVia                                -> nav
//   signIn.sso / emailCode                        -> signIn.route / from
//   the mint click's aria/text words              -> create.press; a fill's [aria-label|placeholder] -> create.name
//   optional clicks that are reversible words     -> when [{see: W, press: W}]
// The v2 recipe is kept verbatim as `legacy`. Whatever has no v3 form is listed in `unmapped` with a reason, and the
// v3 field is left out, never guessed. The output always lints; a piece that would not is moved to `unmapped`.
// Converting a v3 recipe returns it as it is, so converting twice is stable.
import { isObj, isStr, type Obj } from "./lint_v1.ts";
import { FORMAT_V3, isV3, lintV3, PATH_MAX } from "./v3.ts";
import { extrasOf, isStep } from "./names.ts";
import { parseAlt } from "./selectors.ts";

export interface Converted {
  recipe: Obj;
  /** v3 fields that were made, in order */
  mapped: string[];
  /** what has no v3 form, each with the reason; the legacy block still has it */
  unmapped: string[];
  /** what was dropped or narrowed on purpose */
  notes: string[];
}

const alts = (v: unknown): string[] => Array.isArray(v) ? v.filter(isStr) : isStr(v) && v ? [v] : [];

/** The control's name from a selector that names it (aria-label, title, data-testid, name), else null. */
export function selectorWord(sel: string): { word: string; icon: boolean } | null {
  const m = sel.match(
    /\[\s*(aria-label|title|data-testid)\s*(\^=|\*=|=)\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*(?:i\s*)?\]/,
  );
  if (!m) return null;
  const v = (m[3] ?? m[4] ?? m[5] ?? "").trim();
  if (!v) return null;
  if (m[1] === "data-testid") {
    const w = v.toLowerCase().replace(/[-_]+/g, " ").replace(/[^a-z0-9 ]/g, "").trim();
    return /^[a-z][a-z0-9]*(?: [a-z0-9]+){0,2}$/.test(w) ? { word: `icon:${w}`, icon: true } : null;
  }
  return { word: v, icon: false };
}

function deleteOf(rv: Obj, unmapped: string[], notes: string[]): Obj | null {
  const why = (s: string) => {
    unmapped.push(`delete: ${s}`);
    return null;
  };
  if (isStr(rv.unsupported)) {
    notes.push("revoke.unsupported: the site cannot delete its keys; a v3 recipe without `delete` says the same");
    return null;
  }
  for (
    const k of [
      "mode",
      "inlineConfirm",
      "overlayConfirm",
      "goneStatus",
      "expire",
      "listSelector",
      "confirmPageText",
      "emailConfirm",
    ]
  ) {
    if (rv[k] !== undefined && rv[k] !== null) return why(`revoke.${k} has no v3 field (its guard would be lost)`);
  }
  const path: string[] = [];
  const one = (where: string, v: unknown): boolean => {
    const a = alts(v);
    if (a.length !== 1) {
      if (a.length > 1) {
        notes.push(`${where}: alternatives (${a.length}) narrowed to the first, '${a[0]}'`);
        path.push(a[0]);
        return true;
      }
      return false;
    }
    path.push(a[0]);
    return true;
  };
  if (rv.rowOpen !== undefined || rv.after !== undefined) {
    const ro = isObj(rv.rowOpen) ? rv.rowOpen : {};
    if (!isStr(ro.text) || !Array.isArray(rv.after)) return why("revoke.rowOpen is a pattern or a selector, not words");
    path.push(ro.text);
    for (const a of rv.after) {
      const c = isObj(a) ? a.click : null;
      const t = isStr(c) ? c : isObj(c) && isStr(c.text) && Object.keys(c).length === 1 ? c.text : null;
      if (t === null) return why("revoke.after has a click by pattern or selector, not words");
      path.push(t);
    }
  } else {
    const names = alts(rv.rowButton);
    if (names.length > 1) return why("revoke.rowButton lists several controls (the engine needs exactly one)");
    if (names.length === 1) path.push(names[0]);
    else if (isStr(rv.rowButtonSelector)) {
      const w = selectorWord(rv.rowButtonSelector);
      if (!w) {
        return why(`the row control is found by structure (${JSON.stringify(rv.rowButtonSelector)}), not by a name`);
      }
      path.push(w.word);
      notes.push(
        `revoke.rowButtonSelector ${JSON.stringify(rv.rowButtonSelector)} read as the control's name '${w.word}'`,
      );
    } else return why("no row control (rowButton or rowButtonSelector)");
    if (rv.menuItem !== undefined && rv.menuItem !== null && !one("revoke.menuItem", rv.menuItem)) {
      return why("revoke.menuItem is empty");
    }
    if (rv.confirmButton !== undefined && rv.confirmButton !== null && !one("revoke.confirmButton", rv.confirmButton)) {
      return why("revoke.confirmButton is empty");
    }
  }
  if (path.length > PATH_MAX) return why(`${path.length} presses; v3 allows ${PATH_MAX}`);
  const d: Obj = { path };
  if (isStr(rv.confirmType)) d.typeConfirm = rv.confirmType;
  if (isStr(rv.nativeConfirm) && rv.nativeConfirm) d.nativeConfirm = rv.nativeConfirm;
  if (rv.rowText !== undefined) {
    notes.push("revoke.rowText dropped: the ledger's identity pins the row, v3 has no row text");
  }
  return d;
}

function words(sels: unknown): string[] {
  const out: string[] = [];
  for (const a of Array.isArray(sels) ? sels : []) {
    if (!isStr(a) && !Array.isArray(a)) continue;
    const p = parseAlt(a as string | string[]);
    if ((p.kind === "aria" || p.kind === "text") && !p.chain && !out.includes(p.value)) out.push(p.value);
  }
  return out;
}

function fieldWord(sels: unknown): string | null {
  for (const a of Array.isArray(sels) ? sels : []) {
    const p = parseAlt(a as string | string[]);
    if (p.kind !== "css") continue;
    const m = p.value.match(/\[\s*(?:aria-label|placeholder)\s*=\s*(?:"([^"]+)"|'([^']+)'|([\w -]+))\s*\]/);
    const w = m && (m[1] ?? m[2] ?? m[3]);
    if (w) return w.trim();
  }
  return null;
}

/** Convert one v2 recipe. A v3 recipe comes back unchanged. */
export function convertV2ToV3(v2: Obj): Converted {
  if (isV3(v2)) return { recipe: structuredClone(v2), mapped: [], unmapped: [], notes: ["already v3"] };
  const unmapped: string[] = [], notes: string[] = [], mapped: string[] = [];
  const out: Obj = { format: FORMAT_V3, site: v2.site };
  for (const k of ["domains", "envVar"]) if (v2[k] !== undefined) out[k] = structuredClone(v2[k]);
  const kp = isStr(v2.keysPage) ? v2.keysPage : isStr(v2.startUrl) ? v2.startUrl : undefined;
  if (kp) out.keysPage = kp;
  for (
    const k of [
      "envAliases",
      "perms",
      "apiMint",
      "loginPatterns",
      "loginCookie",
      "reauthPatterns",
      "expiry",
      "oneKey",
      "regenerate",
      "labelFormat",
      "account",
    ]
  ) {
    if (v2[k] !== undefined) unmapped.push(`${k}: no v3 field (legacy keeps it)`);
  }

  const si = v2.signIn;
  if (isObj(si)) {
    const route = [...alts(si.sso)];
    if (isObj(si.emailCode)) route.push("email code");
    if (route.length) {
      out.signIn = { route };
      if (isObj(si.emailCode) && isStr(si.emailCode.from)) out.signIn.from = si.emailCode.from;
    }
  }

  const steps: Obj[] = Array.isArray(v2.steps) ? v2.steps.filter(isObj) : [];
  const mint = steps.find((s) => isStep(s, "mint"));
  if (mint && isObj(mint.parameters)) {
    const press = words(mint.parameters.selectors).slice(0, 4);
    if (press.length) {
      out.create = { press };
      const fill = steps.find((s) =>
        isStep(s, "fill") && isObj(s.parameters) && String(s.parameters.value).includes("{label}")
      );
      const nm = fill && isObj(fill.parameters) ? fieldWord(fill.parameters.selectors) : null;
      if (nm) out.create.name = [nm];
      else unmapped.push("create.name: the name field is found by selector only");
    } else unmapped.push("create.press: the create click is found by selector only");
  } else unmapped.push("create: no mint step");

  const when: { see: string; press: string }[] = [];
  for (const s of steps) {
    if (s.type !== "click") continue;
    const ex = extrasOf(s);
    if (!isObj(ex) || ex.optional !== true) continue;
    for (const w of words(s.selectors).slice(0, 1)) {
      if (!when.some((x) => x.press === w)) when.push({ see: w, press: w });
    }
  }
  if (when.length) out.when = when.slice(0, 12);

  if (isObj(v2.check)) out.check = structuredClone(v2.check);
  else unmapped.push("check: none");

  if (isObj(v2.revoke)) {
    const d = deleteOf(v2.revoke, unmapped, notes);
    if (d) out.delete = d;
    if (isStr(v2.revoke.openVia)) out.nav = [v2.revoke.openVia];
    else if (Array.isArray(v2.revoke.openVia) && v2.revoke.openVia.every(isStr)) out.nav = [...v2.revoke.openVia];
  } else notes.push("no revoke");

  out.legacy = structuredClone(v2);

  // the output must lint: a piece that does not goes to `unmapped`, not into the file
  for (let round = 0; round < 8; round++) {
    const errs = lintV3(out, v2.site)[0];
    if (!errs.length) break;
    let dropped = false;
    // one bad `when` entry goes alone, not the whole field
    const badWhen = [...new Set(errs.map((e) => e.match(/^when\[(\d+)\]/)?.[1]).filter((x) => x !== undefined))]
      .map(Number).sort((a, b) => b - a);
    if (badWhen.length && Array.isArray(out.when)) {
      for (const i of badWhen) {
        unmapped.push(`when: '${out.when[i]?.press}' is not a reversible press`);
        out.when.splice(i, 1);
      }
      if (!out.when.length) delete out.when;
      continue;
    }
    for (const e of errs) {
      const top = (e.match(/^(signIn|create|delete|when|nav|keysPage|check)\b/) ?? [])[1];
      if (top && top in out) {
        unmapped.push(`${top}: ${e}`);
        delete out[top];
        dropped = true;
      }
    }
    if (!dropped) {
      unmapped.push(...errs.map((e) => `lint: ${e}`));
      break;
    }
  }
  for (const k of ["signIn", "create", "delete", "when", "nav", "check"]) if (k in out) mapped.push(k);
  return { recipe: out, mapped, unmapped, notes };
}
