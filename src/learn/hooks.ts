// Seams for the prompt-injection defences (src/core/injection.ts, built separately): learning, healing and the MCP
// server send everything through these, so a sanitiser / risk scorer can be plugged in without touching the flows.
//
//   pageText(text, kind)   EVERY page-derived string on its way to the agent (snapshot text, titles, URLs, ref names,
//                          WebMCP tool descriptions, heal snapshots) passes here. Default: unchanged.
//   pageData(obj, kind)    the whole page-derived object (e.g. wrap it in an untrusted-data envelope). Default: as is.
//   checkStep(step, ctx)   ONE pre-record check per learned or healed step; a string refuses the step (the agent gets
//                          it as the error). Default: accept.
//   scoreRecipe(recipe)    risk of a finished/healed recipe, reported next to lint. Default: none.
//   readKeyGuard(info)     before a learned mint's readKey is recorded (prefix, where the key was seen). Default: ok.
//
// installHooks() replaces any of them (tests and src/core/injection.ts). Pure, no I/O.
// deno-lint-ignore-file no-explicit-any
export type Obj = Record<string, any>;

export interface StepCtx {
  site: string;
  index: number; // where the step goes in the recipe
  domains: string[];
  phase: "learn" | "heal";
}

export interface LearnHooks {
  pageText(text: string, kind: string): string;
  pageData<T>(data: T, kind: string): T;
  checkStep(step: Obj, ctx: StepCtx): string | null;
  scoreRecipe(recipe: Obj): { risk: string; reasons: string[] } | null;
  readKeyGuard(info: { site: string; prefix: string | null; foundIn: string | null }): string | null;
}

const DEFAULTS: LearnHooks = {
  pageText: (t) => t,
  pageData: (d) => d,
  checkStep: () => null,
  scoreRecipe: () => null,
  readKeyGuard: () => null,
};

export const hooks: LearnHooks = { ...DEFAULTS };

export function installHooks(h: Partial<LearnHooks>): void {
  Object.assign(hooks, h);
}

export function resetHooks(): void {
  Object.assign(hooks, DEFAULTS);
}

/** Apply pageText to the page-derived fields of a snapshot / page result, then pageData to the whole. */
export function sanitizePage<T extends Obj>(d: T, kind = "snapshot"): T {
  if (!d || typeof d !== "object") return d;
  const out: Obj = { ...d };
  for (const k of ["text", "title", "url", "message"]) {
    if (typeof out[k] === "string") out[k] = hooks.pageText(out[k], `${kind}.${k}`);
  }
  if (out.refs && typeof out.refs === "object") {
    const refs: Obj = {};
    for (const [id, r] of Object.entries(out.refs as Obj)) {
      refs[id] = r && typeof r === "object"
        ? { ...r, name: typeof r.name === "string" ? hooks.pageText(r.name, `${kind}.ref`) : r.name }
        : r;
    }
    out.refs = refs;
  }
  if (Array.isArray(out.webmcp?.tools)) {
    out.webmcp = {
      ...out.webmcp,
      tools: out.webmcp.tools.map((t: Obj) => ({
        ...t,
        name: hooks.pageText(String(t.name ?? ""), "webmcp.name"),
        description: hooks.pageText(String(t.description ?? ""), "webmcp.description"),
      })),
    };
  }
  return hooks.pageData(out as T, kind);
}
