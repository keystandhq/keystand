// keystand finish by hand (the Python helper's `manual_slots` + `POST /manual`, ported). A `get` run that failed
// at or after the mint click may have made a key on the site, so it is never retried; the helper keeps a single-use
// slot (memory only, 30 minutes, with the delivery context) and the extension's popup shows a paste box. The pasted
// key travels popup -> background -> this route's localhost body only; it is validated (prefix, key pattern, the
// recipe's `check`) and delivered through Flow.recordNew, which replaces the pending ledger row. Nothing here ever
// returns, logs or stores the key. Extension origin + paired token only (server.ts enforces both).
// deno-lint-ignore-file no-explicit-any
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { InvalidIdent } from "../core/idents.ts";
import { isStep } from "../core/recipe/names.ts";
import { ConfigError } from "../core/config.ts";
import { Flow, Project } from "./flow.ts";
import { Secret, StoreError } from "./stores/base.ts";
import { checkWith, closeFlow, flowFor } from "./phase4.ts";
import { recipePrefix, recipeValidUntil, validateKey } from "./sitekeys.ts";
import type { Helper } from "./server.ts";

type Obj = Record<string, any>;
type Res = [number, Obj];

export const MANUAL_SECONDS = 30 * 60;

export interface Slot {
  site: string;
  varName: string;
  env: string;
  to: unknown;
  cwd: string | null;
  fwd: Obj;
  label: string | null;
  recipe: any;
  rowId: string | null;
  perms: ReturnType<typeof Flow.newKeyPerms>;
  expires: number;
}

const slotsOf = new WeakMap<object, Map<string, Slot>>();
function slots(h: Helper): Map<string, Slot> {
  let m = slotsOf.get(h);
  if (!m) slotsOf.set(h, m = new Map());
  return m;
}

export function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The slot for a token (expired ones are dropped first); pop = single use. */
export function manualSlot(h: Helper, token: unknown, pop = false): Slot | null {
  const m = slots(h), t = Date.now() / 1000;
  for (const [k, v] of m) if (v.expires < t) m.delete(k);
  if (typeof token !== "string" || !token) return null;
  const s = m.get(token) ?? null;
  if (pop) m.delete(token);
  return s;
}

export function saveSlot(h: Helper, token: string, s: Omit<Slot, "expires">) {
  slots(h).set(token, { ...s, expires: Date.now() / 1000 + MANUAL_SECONDS });
}

/** Index of the mint step as the extension numbers it (v1: the click with `mints`; v2: the keystand.mint step, or
 * the old keyrack.mint). */
export function mintStepIndex(recipe: any): number {
  const steps = Array.isArray(recipe?.steps) ? recipe.steps : [];
  return steps.findIndex((s: any) => s && (s.mints === true || isStep(s, "mint")));
}

/** Store names for the popup summary. */
const where = (res: Obj) => (res.delivered ?? []).map((d: Obj) => d.to || d.store).join(", ") || "nowhere yet";

export async function manualRoute(h: Helper, b: Obj): Promise<Res> {
  const site = b.site, token = b.token;
  if (typeof site !== "string" || !pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  // 8798 has no popup runs: a paste always belongs to a job this helper issued (the Python helper keeps the rest)
  if (typeof token !== "string" || !token) {
    return [400, { error: "no token: this paste box belongs to the other Keystand helper" }];
  }
  const slot = manualSlot(h, token);
  if (!slot || slot.site !== site) return [410, { error: "This paste box has expired. Run `keystand get` again." }];
  const recipe = slot.recipe;
  const [key, why] = validateKey(b.key, recipePrefix(recipe));
  if (!key) return [400, { error: `That doesn't look right: ${why}.` }];
  if ((await checkWith(h, recipe, key, site)) === false) {
    return [400, { error: `${site} says this key doesn't work. Copy it again (or make a new one).` }];
  }
  const secret = new Secret(key);
  let fl: Flow | null = null;
  let res: Obj;
  try {
    if (!manualSlot(h, token, true)) return [410, { error: "Already used." }];
    fl = await flowFor(h.o.home, { forwarded: slot.fwd, fetchFn: h.o.fetchFn });
    const proj = await Project.at(fl.cfg, { start: slot.cwd, envFile: slot.env || null });
    const [pl] = fl.backupRule(await fl.plan(site, slot.to as any, proj));
    res = await fl.recordNew(site, secret, pl, proj, slot.varName, {
      rowId: slot.rowId,
      label: slot.label,
      prefix: recipePrefix(recipe),
      source: "manual",
      perms: slot.perms,
    });
    const vu = recipeValidUntil(recipe);
    if (res.key_id && vu) await fl.ledger.update(res.key_id, (e) => void (e.validUntil = vu));
  } catch (x) {
    if (x instanceof ConfigError || x instanceof InvalidIdent || x instanceof StoreError) {
      return [400, { error: (x as Error).message }];
    }
    throw x;
  } finally {
    if (fl) closeFlow(fl);
  }
  let summary = `saved as ${res.key_id} (${res.hint ?? res.entry?.hint ?? ""}) -> ${where(res)}`;
  if (res.pending?.length) {
    summary += `; pending: ${res.pending.map((p: Obj) => p.store).join(", ")} (run keystand sync)`;
  }
  if (res.human) summary += `. ${res.human.action}`;
  return [200, { ok: ["ok", "partial"].includes(res.status), summary, result: res }];
}
