// keystand finish by hand (the Python helper's `manual_slots` + `POST /manual`, ported). A `get` run that failed
// at or after the mint click may have made a key on the site, so it is never retried; the helper keeps a single-use
// slot (memory only, 30 minutes, with the delivery context) and the extension's popup shows a paste box. The pasted
// key travels popup -> background -> this route's localhost body only; it is validated (prefix, key pattern, the
// recipe's `check`) and delivered through Flow.recordNew, which replaces the pending ledger row. Nothing here ever
// returns, logs or stores the key. Extension origin + paired token only (server.ts enforces both).
// deno-lint-ignore-file no-explicit-any
import { isAbsolute } from "../core/path.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { InvalidIdent, valid } from "../core/idents.ts";
import * as labels from "../core/labels.ts";
import { resolveRecipe } from "../core/resolve.ts";
import { human, result } from "../core/result.ts";
import { isStep } from "../core/recipe/names.ts";
import { ConfigError } from "../core/config.ts";
import { Flow, Project } from "./flow.ts";
import { Secret, StoreError } from "./stores/base.ts";
import { checkWith, closeFlow, flowFor, keyRegexFor, recipePrefixRaw } from "./phase4.ts";
import { isCreatorRequest } from "./apimint/cloudflare.ts";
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
  /** the site's key regex the job ran with (phase4 keyRegexFor): a strict one lets a short key through validateKey */
  keyRegex?: string | null;
  rowId: string | null;
  perms: ReturnType<typeof Flow.newKeyPerms>;
  /** `keystand add --browser`: the site account the human named, and origin "manual" (a key the human brought) */
  account?: string | null;
  origin?: "manual" | null;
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

// `keystand add --browser` waits for the paste: token -> the CLI's resolver (memory only; the outcome, never the key)
const waitersOf = new WeakMap<object, Map<string, (r: Obj) => void>>();
function waiters(h: Helper): Map<string, (r: Obj) => void> {
  let m = waitersOf.get(h);
  if (!m) waitersOf.set(h, m = new Map());
  return m;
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
  // a paste always belongs to a job this helper issued (a popup run has no token: the popup points to `keystand add`)
  if (typeof token !== "string" || !token) {
    return [400, { error: "no token: this paste box belongs to the other Keystand helper" }];
  }
  const slot = manualSlot(h, token);
  if (!slot || slot.site !== site) return [410, { error: "This paste box has expired. Run `keystand get` again." }];
  const recipe = slot.recipe;
  const [key, why] = validateKey(b.key, recipePrefix(recipe), slot.keyRegex ?? null);
  if (!key) return [400, { error: `That doesn't look right: ${why}.` }];
  if ((await checkWith(h, recipe, key, site)) === false) {
    return [400, { error: `${site} says this key doesn't work. Copy it again (or make a new one).` }];
  }
  const secret = new Secret(key);
  let fl: Flow | null = null;
  let res: Obj;
  try {
    if (!manualSlot(h, token, true)) return [410, { error: "Already used." }];
    fl = await flowFor(h.o.home, { forwarded: slot.fwd, fetchFn: h.o.fetchFn, places: h.o.places });
    const proj = await Project.at(fl.cfg, { start: slot.cwd, envFile: slot.env || null });
    const pl = await fl.plan(site, slot.to as any, proj);
    res = await fl.recordNew(site, secret, pl, proj, slot.varName, {
      rowId: slot.rowId,
      label: slot.label,
      prefix: recipePrefix(recipe),
      account: slot.account ?? null,
      source: "manual",
      perms: slot.perms,
      ...(slot.origin === "manual" ? { origin: "manual" as const } : {}),
    });
    const vu = recipeValidUntil(recipe);
    if (res.key_id && vu) await fl.ledger.update(res.key_id, (e) => void (e.validUntil = vu)).catch(() => {});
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
  const w = waiters(h).get(token);
  if (w) {
    waiters(h).delete(token);
    w(res);
  }
  return [200, { ok: ["ok", "partial"].includes(res.status), summary, result: res }];
}

/** `keystand add <site> --browser` (CLI only): put a paste box for this site in the paired extension's popup (a
 * `manual` job with a single-use token, like finish by hand), then wait until the human pastes there. The key goes
 * popup -> background -> POST /manual and is delivered like a mint; this route only ever returns the outcome. */
export async function manualOpenRoute(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  const env = typeof b.env === "string" && isAbsolute(b.env) ? b.env : "";
  if (!env) return [400, { error: "--env is required" }];
  const account = b.account ?? null;
  if (account !== null && !(typeof account === "string" && valid("account", account))) {
    return [400, { error: "bad --account" }];
  }
  const label = b.label ?? null;
  if (label !== null && !(typeof label === "string" && labels.shapeOk(label))) {
    return [400, { error: "bad label (letters, digits, . _ -; max 128 chars)" }];
  }
  if (isCreatorRequest(site, label)) {
    return [400, {
      error:
        "the Cloudflare token creator is added with `keystand get cloudflare --label keystand-token-creator` (a person at a terminal can add --paste)",
    }];
  }
  // the paste box goes to the chosen (or only) paired profile; --account is what the ledger records, not a routing hint
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, site);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
  const [recipe] = await resolveRecipe(site, { ...h.o.places, warn: (m) => h.log(m) });
  const rvar = recipe?.envVar;
  const varName = b.var || (rvar && valid("var", rvar) ? rvar : null) ||
    `${site.toUpperCase().replaceAll("-", "_")}_API_KEY`;
  if (!valid("var", varName)) return [400, { error: `variable name ${varName} isn't allowed; pass --var NAME` }];
  const fwd: Obj = {};
  for (const [k, v] of Object.entries(b.fwd_env ?? {})) if (typeof v === "string") fwd[k] = v;
  const cwd = typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null;
  const wait = Number.isInteger(b.wait) && b.wait >= 1 && b.wait <= MANUAL_SECONDS ? b.wait : 600;
  const token = newToken();
  const keyRegex = await keyRegexFor(h, site, recipe);
  saveSlot(h, token, {
    site,
    varName,
    env,
    to: b.to || null,
    cwd,
    fwd,
    label,
    recipe,
    keyRegex,
    rowId: null,
    perms: null,
    account,
    origin: "manual",
  });
  const done = new Promise<Obj>((res) => waiters(h).set(token, res));
  const r = await h.dispatch("manual", {
    site,
    recipe,
    keyRegex,
    manual: { token, url: recipe?.keysPage || recipe?.startUrl || null, prefix: recipePrefixRaw(recipe) },
  }, { profile: rt.target, site, seconds: 30 });
  if (r.error) {
    manualSlot(h, token, true);
    waiters(h).delete(token);
    return [r.timeout ? 504 : 502, { error: r.error, errorInfo: r.errorInfo ?? null }];
  }
  const opened = !!r.data?.opened;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const out = await Promise.race([
    done,
    new Promise<null>((res) => timer = setTimeout(() => res(null), wait * 1000)),
  ]);
  clearTimeout(timer);
  if (out) return [200, { ok: true, opened, result: out }];
  waiters(h).delete(token); // the box stays in the popup until it expires; a later paste is still saved
  return [200, {
    ok: false,
    opened,
    result: result("needs_human", {
      action: "manual",
      site,
      variable: varName,
      human: human(
        `Paste the ${site} key into the Keystand popup (Chrome toolbar, "Add your ${site} key"). The box stays ` +
          `open for ${MANUAL_SECONDS / 60} minutes; nothing was saved yet`,
        "keystand list (it shows the key once it is saved)",
      ),
    }),
  }];
}
