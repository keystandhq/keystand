// Chrome DevTools Recorder JSON -> recipe v2 (docs/keystand-v2-plan.md §2). The first navigate becomes
// startUrl, setViewport and recorder-only fields (assertedEvents with page titles/URLs, target, offsets)
// are dropped, selectors are reordered aria -> text -> CSS, the chosen click becomes keystand.mint with a
// keystand.readKey after it, and personal-looking literals become {label}. Pure: bundled into the extension.
import { FORMAT_V2 } from "./types.ts";
import { parseAlt } from "./selectors.ts";
import { isObj, isStr, type Obj, safeLiteral } from "./lint_v1.ts";
import { STEP_KEYS_V2 } from "./lint_v2.ts";
import type { Registry } from "./lint_v2.ts";
import { baseDomain, urlsplit } from "../pyurl.ts";

export interface ImportOpts {
  site: string;
  mint: number; // index in the recording's steps of the click that creates the key
  readPrefix?: string;
  envVar?: string;
  registry?: Registry | null;
  today?: string;
}

export interface ImportResult {
  recipe: Obj;
  dropped: string[]; // what was left out, for the user to read
}

const RANK: Record<string, number> = { aria: 0, text: 1 };
const KEEP = new Set(["type", "selectors", "url", "value", "key", "x", "y", "operator", "count", "visible"]);

function reorder(alts: unknown[]): unknown[] {
  return alts.map((a, i) => ({ a, i, r: RANK[parseAlt(a as string).kind] ?? 2 }))
    .sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.a);
}

export function importChrome(rec: unknown, o: ImportOpts): ImportResult {
  if (!isObj(rec) || !Array.isArray(rec.steps)) throw new Error("not a Chrome Recorder recording (no steps)");
  const dropped: string[] = [];
  let startUrl: string | null = null;
  const steps: Obj[] = [];
  rec.steps.forEach((s: unknown, i: number) => {
    if (!isObj(s) || !isStr(s.type)) {
      dropped.push(`step ${i}: not a step`);
      return;
    }
    if (s.type === "setViewport") {
      dropped.push(`step ${i}: setViewport`);
      return;
    }
    if (s.type === "navigate" && startUrl === null) {
      startUrl = s.url;
      return;
    }
    if (!Object.hasOwn(STEP_KEYS_V2, s.type) || s.type === "customStep") {
      dropped.push(`step ${i}: ${s.type} (not supported)`);
      return;
    }
    const t: Obj = Object.fromEntries(Object.entries(s).filter(([k]) => KEEP.has(k)));
    if (Array.isArray(t.selectors)) t.selectors = reorder(t.selectors);
    if (i === o.mint) {
      if (s.type !== "click") throw new Error(`step ${i} is a ${s.type}, not a click: it can't be the mint step`);
      steps.push({ type: "customStep", name: "keystand.mint", parameters: { selectors: t.selectors } });
      steps.push({
        type: "customStep",
        name: "keystand.readKey",
        parameters: o.readPrefix ? { prefix: o.readPrefix } : {},
      });
      return;
    }
    if (s.type === "change" && !(isStr(s.value) && safeLiteral(s.value))) {
      steps.push({
        type: "customStep",
        name: "keystand.fill",
        parameters: { selectors: t.selectors, value: "{label}" },
      });
      return;
    }
    steps.push(t);
  });
  if (o.mint < 0 || o.mint >= rec.steps.length) {
    throw new Error(`--mint ${o.mint}: the recording has ${rec.steps.length} steps`);
  }
  if (!startUrl) throw new Error("the recording has no navigate step to start from");
  const host = urlsplit(startUrl).hostname ?? "";
  const reg = o.registry?.sites?.[o.site];
  const domains = reg ? reg.domains : [baseDomain(host)];
  if (!reg) {
    dropped.push(`domains: ${o.site} is not in sites/registry.json; guessed ${domains.join(", ")} (local recipe only)`);
  }
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  const recipe: Obj = {
    format: FORMAT_V2,
    ...(isStr(rec.title) ? { title: rec.title.slice(0, 200) } : {}),
    site: o.site,
    domains,
    envVar: o.envVar ?? `${o.site.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`,
    startUrl,
    steps,
    learnedBy: "human",
    learnedAt: today,
    verified: { level: "docs-only", at: today, notes: "imported from a Chrome Recorder recording; not replayed yet" },
  };
  return { recipe, dropped };
}
