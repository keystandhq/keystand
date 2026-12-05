// keyrack-next Phase 3 in the helper (docs/keyrack-v2-plan.md §4, §5): learning by recording, self-healing, popup
// approvals, revoke behind an approval, and WebMCP (behind KEYRACK_WEBMCP=1). Routes are dispatched from
// src/helper/server.ts; each function returns [HTTP status, body].
//
// Approvals (lifecycle decision 2, docs/key-lifecycle-ux.md §8): a risky action parks an `approve` job for the
// paired extension, which shows an Approve / Deny card in the Keyrack popup; only a click there approves (an agent's
// flag can't). No answer within the timeout = denied. Nothing in this file ever returns a key value: minted keys stay
// in the extension (held in memory for the live test) and WebMCP tool output is read like readKey (masked).
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { keyRe, pyMatch, SITE_RE } from "../core/patterns.ts";
import { resolveRecipe } from "../core/resolve.ts";
import { lintBrief } from "../core/brief.ts";
import { isV2 } from "../core/recipe/types.ts";
import { v1ToV2 } from "../core/recipe/convert.ts";
import { lintV2 } from "../core/recipe/lint_v2.ts";
import { prettyRecipe } from "../core/pyjson.ts";
import { Ledger } from "../core/ledger.ts";
import * as labels from "../core/labels.ts";
import { human, result } from "../core/result.ts";
import { renderScope, scopeMissingError } from "../core/scope.ts";
import { hooks, sanitizePage } from "../learn/hooks.ts";
import {
  buildRecipe,
  healRecipe,
  type LearnState,
  mintStep,
  newState,
  priorsFromBrief,
  readKeyStep,
  type RefInfo,
  selectorsOf,
  stepFor,
} from "../learn/learn.ts";
import type { Helper, Session } from "./server.ts";

type Obj = Record<string, any>;
type Res = [number, Obj];

export const WEBMCP = () => (Deno.env.get("KEYRACK_WEBMCP") ?? "") === "1";
const now = () => Date.now();

/** Mask anything key-like in a string (the last guard before text reaches an agent). */
export const maskKeys = (s: string) =>
  s.replace(keyRe("g"), (k) => `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`);

/** Deep copy with every string key-masked: no tool output can carry a key value. */
export function noKeys<T>(x: T): T {
  if (typeof x === "string") return maskKeys(x) as T;
  if (Array.isArray(x)) return x.map(noKeys) as T;
  if (x && typeof x === "object") {
    const o: Obj = {};
    for (const [k, v] of Object.entries(x as Obj)) o[k] = noKeys(v);
    return o as T;
  }
  return x;
}

// ---------------------------------------------------------------- approvals
export interface Approval {
  kind: "learn-mint" | "revoke" | "webmcp-mint" | "learn-test";
  site: string | null;
  title: string; // what the human approves, in a sentence (helper-written; page text only inside quotes)
  detail?: string;
}

export async function approve(
  h: Helper,
  a: Approval,
  profile: string | null = null,
): Promise<{ ok: boolean; why: string }> {
  const rt = await h.route(profile, a.site);
  if (rt.error) return { ok: false, why: rt.error };
  if (!rt.target && !h.connected().length) return { ok: false, why: "no paired Keyrack extension is connected" };
  const seconds = h.o.approvalSeconds ?? 120;
  const id = crypto.randomUUID();
  h.log(`waiting up to ${seconds}s for a click on Approve in the Keyrack popup: ${a.title}`);
  const r = await h.dispatch("approve", { id, ...a, seconds }, {
    profile: rt.target,
    site: a.site ?? undefined,
    seconds: seconds + 5,
  });
  if (r.error) return { ok: false, why: r.timeout ? "no answer in the Keyrack popup" : String(r.error) };
  if (r.data?.approved === true) return { ok: true, why: "approved in the Keyrack popup" };
  return {
    ok: false,
    why: r.data?.why === "timeout" ? "no answer in the Keyrack popup (timed out)" : "denied in the Keyrack popup",
  };
}

// ---------------------------------------------------------------- learn
async function loadBrief(h: Helper, site: string): Promise<Obj | null> {
  for (const dir of [join(h.o.home, "briefs"), ...(h.o.repo ? [join(h.o.repo, "briefs")] : [])]) {
    const f = join(dir, `${site}.json`);
    try {
      if (!(await fs.exists(f))) continue;
      const b = JSON.parse(await fs.readText(f));
      if (lintBrief(b, site, { registry: h.o.registry })[0].length) continue;
      return b;
    } catch { /* unreadable brief: no priors */ }
  }
  return null;
}

/** How a saved recipe is named to the agent: ~/.keyrack/recipes/<site>.json (no absolute paths in tool output). */
const shown = (h: Helper, site: string) => `~/${h.o.home.split("/").filter(Boolean).pop()}/recipes/${site}.json`;

const learnFile = (h: Helper, site: string) => join(h.o.home, "learn", `${site}.json`);

async function saveLearn(h: Helper, st: LearnState) {
  await fs.mkdirp(join(h.o.home, "learn"), 0o700);
  await fs.writeAtomic0600(learnFile(h, st.site), JSON.stringify(st, null, 2) + "\n");
}

export function learnView(s: Session) {
  const L = s.learn!;
  return {
    session: s.id,
    site: s.site,
    domains: s.domains,
    label: s.label,
    priors: L.priors,
    steps: L.steps.map((x, i) => ({ i, ...describeStep(x) })),
    minted: L.minted,
    keySeen: L.keySeen,
  };
}

function describeStep(st: Obj) {
  const sels = selectorsOf(st) ?? [];
  const first = sels[0];
  const target = Array.isArray(first) ? String(first[first.length - 1]) : first ? String(first) : null;
  const kind = st.type === "customStep" ? st.name : st.type;
  return { type: kind, ...(st.url ? { url: st.url } : {}), ...(target ? { target } : {}) };
}

export async function learnStart(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "site must look like groq or my-site" }];
  const s = await h.startSession(site, typeof b.label === "string" ? b.label : undefined);
  if (typeof s === "string") return [400, { error: s }];
  const brief = await loadBrief(h, site);
  const priors = priorsFromBrief(brief, s.domains);
  let startUrl: string | null = typeof b.startUrl === "string" && b.startUrl ? b.startUrl : null;
  const L = newState(site, s.domains, priors, startUrl);
  s.learn = L;
  await saveLearn(h, L);
  const open = startUrl ?? priors.keysPage;
  let opened: Obj | null = null;
  if (open) {
    const [st, r] = await h.driveRoute("open", { session: s.id, url: open, profile: b.profile });
    opened = st === 200 ? r : { error: r.error };
    if (st === 200 && r.status === "ok") {
      startUrl = open;
      L.startUrl = open;
    }
  }
  await saveLearn(h, L);
  return [200, {
    ...learnView(s),
    opened,
    briefUsed: !!brief,
    next: [
      { who: "agent", do: "keyrack-next snapshot", why: "see the page; act with click <ref> / fill <ref> <value>" },
      {
        who: "agent",
        do: "keyrack-next learn mint <ref>",
        why: "the click that creates the key (a human approves it)",
      },
      { who: "agent", do: "keyrack-next learn finish", why: "build, lint and save the recipe (never written by hand)" },
    ],
  }];
}

/** Called by the drive surface after a successful action in a learning session: record the step. */
export function recordAction(s: Session, cmd: string, b: Obj, data: Obj): Obj | null {
  const L = s.learn;
  if (!L) return null;
  let rec;
  if (cmd === "open") rec = stepFor("navigate", null, { url: String(b.url), label: s.label });
  else {
    const ref: RefInfo | undefined = s.snap?.refs?.[String(b.ref)];
    if (!ref || (typeof b.epoch === "string" && s.snap?.epoch && b.epoch !== s.snap.epoch)) {
      return { recorded: false, why: "that ref isn't from the last snapshot of this session (snapshot, then act)" };
    }
    const kind = cmd === "click" ? "click" : data.field === "select" ? "select" : "fill";
    rec = stepFor(kind, ref, { value: String(b.value ?? ""), label: s.label });
  }
  if ("error" in rec) return { recorded: false, why: rec.error };
  const why = hooks.checkStep(rec.step, { site: s.site, index: L.steps.length, domains: s.domains, phase: "learn" });
  if (why) return { recorded: false, why };
  L.steps.push(rec.step);
  return { recorded: true, step: L.steps.length - 1, ...describeStep(rec.step) };
}

function learning(h: Helper, b: Obj): Session | Res {
  const s = h.session(b.session);
  if (!s) return [409, { error: "no session: run keyrack-next learn start <site>" }];
  if (!s.learn) return [409, { error: `session ${s.id} isn't learning (keyrack-next learn start ${s.site})` }];
  return s;
}

export async function learnMint(h: Helper, b: Obj): Promise<Res> {
  const s = learning(h, b);
  if (Array.isArray(s)) return s;
  const L = s.learn!;
  if (L.minted) return [409, { error: "this learn session already clicked its mint button; run learn finish" }];
  if (typeof b.ref !== "string" || !/^e\d{1,5}$/.test(b.ref)) return [400, { error: "ref must look like e12" }];
  const ref: RefInfo | undefined = s.snap?.refs?.[b.ref];
  if (!ref) return [409, { error: "that ref isn't from the last snapshot of this session (snapshot first)" }];
  const step = mintStep(ref);
  if ("error" in step) return [400, { error: step.error }];
  const refuse = hooks.checkStep(step.step, {
    site: s.site,
    index: L.steps.length,
    domains: s.domains,
    phase: "learn",
  });
  if (refuse) return [403, { error: refuse }];
  const prefix: string | null = typeof b.prefix === "string" && b.prefix ? b.prefix : L.priors.prefix;
  if (prefix && (prefix.length > 32 || keyRe("").test(prefix) || !/^[A-Za-z0-9_.\-]+$/.test(prefix))) {
    return [400, { error: "prefix: the few fixed characters keys start with (like gsk_)" }];
  }
  const ok = await approve(h, {
    kind: "learn-mint",
    site: s.site,
    title: `Create a ${s.site} key: click "${String(ref.name ?? "?").slice(0, 80)}" on ${s.domains[0]}`,
    detail: "Keyrack is learning this site. The key stays in the extension for the live test; the agent never sees it.",
  }, typeof b.profile === "string" ? b.profile : null);
  if (!ok.ok) return [403, { error: `mint not approved: ${ok.why}`, approved: false }];
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, s.site);
  h.inflightMint++;
  let r: Obj;
  try {
    r = await h.dispatch("learn-mint", {
      session: { site: s.site, domains: s.domains, loginPatterns: s.loginPatterns },
      ref: b.ref,
      ...(s.snap?.epoch ? { epoch: s.snap.epoch } : {}),
      prefix,
    }, { profile: rt.target, site: s.site, seconds: 60 });
  } finally {
    h.inflightMint--;
  }
  if (r.error) return [r.timeout ? 504 : 502, { error: r.error, kind: r.errorInfo?.kind ?? null }];
  const d = r.data ?? {};
  if (d.status !== "ok") return [200, noKeys(sanitizePage(d, "mint"))];
  L.minted = true;
  L.keySeen = !!d.keyFound;
  const guard = hooks.readKeyGuard({ site: s.site, prefix, foundIn: d.foundIn ?? null });
  L.steps.push(step.step);
  if (!guard) L.steps.push(readKeyStep(prefix));
  await saveLearn(h, L);
  return [
    200,
    noKeys({
      status: "ok",
      keyFound: !!d.keyFound,
      keyLength: d.keyLength ?? null,
      prefixOk: d.prefixOk ?? null,
      newRows: Array.isArray(d.newRows) ? d.newRows.slice(0, 5) : [],
      recorded: L.steps.length,
      ...(guard ? { readKey: `not recorded: ${guard}` } : {}),
      note: d.keyFound
        ? "the key is held by the extension for the live test (learn test); it is never shown to the agent"
        : "no key appeared after the click: snapshot to see the page (a dialog may need a 'Show' or 'Copy' click)",
    }),
  ];
}

export async function learnFinish(h: Helper, b: Obj): Promise<Res> {
  const s = learning(h, b);
  if (Array.isArray(s)) return s;
  const L = s.learn!;
  if (!L.steps.some((x) => x.type === "customStep" && x.name === "keyrack.mint")) {
    return [409, { error: "no mint step yet: keyrack-next learn mint <ref> records the click that creates the key" }];
  }
  const envVar = typeof b.envVar === "string" ? b.envVar : null;
  const recipe = buildRecipe(L, { envVar });
  const [errors, warnings] = lintV2(recipe, s.site, { registry: h.o.registry });
  const risk = hooks.scoreRecipe(recipe);
  if (errors.length) {
    return [422, { error: "the recorded recipe fails lint; nothing saved", lint: { errors, warnings }, risk }];
  }
  const dir = h.o.places.userRecipes;
  await fs.mkdirp(dir, 0o700);
  const path = join(dir, `${s.site}.json`);
  await fs.writeAtomic0600(path, prettyRecipe(recipe));
  const test = b.test !== false;
  const site = s.site;
  return [200, {
    saved: shown(h, site),
    tier: "local",
    site: s.site,
    format: "v2",
    steps: recipe.steps.length,
    verified: recipe.verified.level,
    lint: { errors, warnings },
    risk,
    next: test
      ? [{
        who: "agent",
        do: `keyrack-next learn test ${s.site}`,
        why: "live test: replay to the mint (not clicked), check the key the learn run made, then revoke it " +
          "(the human confirms the revoke)",
      }]
      : [],
    note: "saved to your own recipes only (user tier); `keyrack recipe submit` shares it later",
  }];
}

export async function learnUndo(h: Helper, b: Obj): Promise<Res> {
  const s = learning(h, b);
  if (Array.isArray(s)) return s;
  const L = s.learn!;
  const last = L.steps[L.steps.length - 1];
  if (!last) return [409, { error: "nothing recorded" }];
  if (last.type === "customStep" && (last.name === "keyrack.readKey" || last.name === "keyrack.mint")) {
    return [409, { error: "the mint is recorded and can't be undone (a key was made); start a new learn session" }];
  }
  L.steps.pop();
  await saveLearn(h, L);
  return [200, learnView(s)];
}

/** Live test of a learned recipe: replay up to the mint (located, not clicked), check the held key, revoke it. */
export async function learnTest(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  let [recipe, meta] = await resolveRecipe(site, { ...h.o.places, warn: (m) => h.log(m) });
  if (!recipe) return [404, { error: `no recipe for ${site}` }];
  if (!isV2(recipe)) recipe = v1ToV2(recipe);
  const profile = typeof b.profile === "string" ? b.profile : null;
  const rt = await h.route(profile, site);
  if (rt.error) return [409, { error: rt.error }];
  const replay = await h.dispatch("canary", { site, recipe, recipeMeta: meta, timeout: 30000 }, {
    profile: rt.target,
    site,
    seconds: 240,
  });
  const out: Obj = {
    schema: "keyrack.learntest/1",
    site,
    replay: replay.error ? { status: "error", error: replay.error } : sanitizePage(replay.data ?? {}, "replay"),
  };
  const chk = await h.dispatch("learn-check", { site, recipe }, { profile: rt.target, site, seconds: 40 });
  out.check = chk.error
    ? { valid: null, why: chk.error }
    : { valid: chk.data?.valid ?? null, why: chk.data?.why ?? null };
  if (chk.data?.held) {
    const keysPage = recipe.keysPage ?? recipe.startUrl;
    out.revoke = {
      status: "needs_human",
      human: human(
        `Revoke the test key Keyrack made while learning ${site}: open ${keysPage} and delete the row ` +
          `${(chk.data.rows ?? []).join(" / ") || "made just now (newest)"}`,
        `keyrack-next learn test ${site} --done`,
      ),
      why: "keyrack-next can't revoke on the site until Phase 4 (row-scoped revoke with the stores)",
    };
    if (b.done === true) {
      await h.dispatch("learn-drop", { site }, { profile: rt.target, site, seconds: 20 });
      out.revoke = { status: "done-by-human", note: "the held test key was dropped from the extension" };
    }
  } else {out.revoke = {
      status: "nothing-held",
      note: "no test key is held (the extension restarted, or it was dropped)",
    };}
  const ok = out.replay.status === "ok" && out.check.valid !== false;
  out.status = ok ? (out.revoke.status === "needs_human" ? "needs_human" : "ok") : "error";
  return [200, noKeys(out)];
}

// ---------------------------------------------------------------- heal
export interface PendingHeal {
  site: string;
  step: number;
  source: string;
  recipe: Obj; // the v2 recipe that was replayed (scope not rendered)
  refs: Record<string, RefInfo>;
  epoch: string | null;
  at: number;
}

const HEAL_SECONDS = 30 * 60;

/** Replay a recipe up to the mint with healing on; a step whose every selector fails comes back as a heal request. */
export async function healRun(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  const [recipe0, meta] = await resolveRecipe(site, { ...h.o.places, warn: (m) => h.log(m) });
  if (!recipe0) return [404, { error: `no recipe for ${site}` }];
  const recipe = isV2(recipe0) ? recipe0 : v1ToV2(recipe0);
  const [run, missing] = renderScope(recipe, b.scope && typeof b.scope === "object" ? b.scope : {});
  if (missing.length) return [400, { error: scopeMissingError(site, missing) }];
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, site);
  if (rt.error) return [409, { error: rt.error }];
  const r = await h.dispatch("canary", { site, recipe: run, recipeMeta: meta, timeout: 30000, heal: true }, {
    profile: rt.target,
    site,
    seconds: 240,
  });
  if (r.error) return [r.timeout ? 504 : 502, { error: r.error }];
  const d = r.data ?? {};
  if (d.status !== "heal") return [200, noKeys(sanitizePage({ ...d, source: meta?.source ?? null }, "replay"))];
  const snap = d.snapshot ?? {};
  h.heals.set(site, {
    site,
    step: Number(d.step),
    source: meta?.source ?? "?",
    recipe,
    refs: snap.refs ?? {},
    epoch: snap.epoch ?? null,
    at: now(),
  });
  // the heal request (plan §4): stop BEFORE the step; what it wanted; a fresh masked snapshot
  const want = recipe.steps[Number(d.step)];
  return [
    200,
    noKeys(sanitizePage({
      status: "heal",
      site,
      step: Number(d.step),
      action: d.action ?? null,
      mint: !!d.mint,
      failedSelectors: selectorsOf(want) ?? [],
      url: snap.url ?? null,
      title: snap.title ?? null,
      epoch: snap.epoch ?? null,
      text: snap.text ?? "",
      refs: Object.fromEntries(
        Object.entries(snap.refs ?? {}).map(([k, v]: [string, any]) => [k, { role: v.role, name: v.name }]),
      ),
      next: [{
        who: "agent",
        do: `keyrack-next heal apply <ref>`,
        why: `choose the element step ${d.step} should act on; it is recorded in your own copy of the recipe only`,
      }],
    }, "heal")),
  ];
}

/** Record the agent's chosen ref as the new selectors of the failed step, in the user's local copy only. */
export async function healApply(h: Helper, b: Obj): Promise<Res> {
  if (typeof b.ref !== "string" || !/^e\d{1,5}$/.test(b.ref)) return [400, { error: "ref must look like e12" }];
  const site = typeof b.site === "string" && b.site ? b.site : h.heals.size === 1 ? [...h.heals.keys()][0] : "";
  const p = h.heals.get(site);
  if (!p || now() - p.at > HEAL_SECONDS * 1000) {
    return [409, { error: "no heal request pending (keyrack-next heal <site> replays and asks)" }];
  }
  if (typeof b.epoch === "string" && p.epoch && b.epoch !== p.epoch) return [409, { error: "stale-ref: heal again" }];
  const ref = p.refs[b.ref];
  if (!ref) return [409, { error: `${b.ref} isn't in the heal snapshot` }];
  let healed: Obj;
  try {
    healed = healRecipe(p.recipe, p.step, ref.selectors);
  } catch (e) {
    return [400, { error: (e as Error).message }];
  }
  const why = hooks.checkStep(healed.steps[p.step], {
    site,
    index: p.step,
    domains: Array.isArray(p.recipe.domains) ? p.recipe.domains : [],
    phase: "heal",
  });
  if (why) return [403, { error: why }];
  const [errors, warnings] = lintV2(healed, site, { registry: h.o.registry });
  if (errors.length) return [422, { error: "the healed recipe fails lint; nothing saved", lint: { errors, warnings } }];
  const dir = h.o.places.userRecipes;
  await fs.mkdirp(dir, 0o700);
  const path = join(dir, `${site}.json`);
  await fs.writeAtomic0600(path, prettyRecipe(healed));
  h.heals.delete(site);
  return [200, {
    status: "ok",
    site,
    step: p.step,
    saved: shown(h, site),
    from: p.source,
    note: p.source === "user"
      ? "your own recipe was updated (new selectors first, the old ones kept after them)"
      : `the ${p.source} recipe is untouched; your own copy now shadows it (keyrack recipe rm ${site} goes back)`,
    selectors: selectorsOf(healed.steps[p.step]),
    verified: healed.verified.level,
    risk: hooks.scoreRecipe(healed),
    next: [{ who: "agent", do: `keyrack-next heal ${site}`, why: "replay again: it should pass this step now" }],
  }];
}

// ---------------------------------------------------------------- revoke (approval; the site revoke is Phase 4)
export async function revokeRoute(h: Helper, b: Obj): Promise<Res> {
  const key = String(b.key ?? "");
  const entries = await new Ledger(join(h.o.home, "ledger.json")).load();
  const [e, prob, hits] = labels.resolve(entries, key);
  if (!e) {
    if (hits.length > 1) {
      return [200, {
        ...result("needs_human", {
          error: prob,
          candidates: hits.map(labels.candidate),
          human: human(
            "Say which key to revoke (by its full id)",
            'keyrack_revoke {key: <key_id>, confirm: "revoke <key_id>"}',
          ),
        }),
        reason: "ambiguous",
      }];
    }
    return [200, { ...result("error", { error: prob }), reason: "not_found" }];
  }
  const name = `${e.label || e.id} on ${e.site}` + (e.account ? ` (${e.account})` : "");
  if (e.status === "revoked") {
    return [200, {
      ...result("ok", { entry: e, site: e.site, action: "revoked", notes: [`${name} was already revoked`] }),
      reason: null,
      already: true,
    }];
  }
  if (b.confirm !== `revoke ${key}`) {
    return [200, {
      ...result("needs_human", {
        entry: e,
        site: e.site,
        error: `revoking can't be undone; confirm must be exactly "revoke ${key}"`,
        human: human(`Ask the user whether to revoke ${name} (${e.hint || "no hint"}); it can't be undone`),
      }),
      reason: "needs_confirmation",
    }];
  }
  const ok = await approve(h, {
    kind: "revoke",
    site: e.site,
    title: `Revoke ${name}${e.hint ? ` (${e.hint})` : ""}`,
    detail: "Anything still using this key will stop working.",
  });
  if (!ok.ok) {
    return [200, {
      ...result("needs_human", {
        entry: e,
        site: e.site,
        error: `not approved: ${ok.why}`,
        human: human(`Approve the revoke of ${name} in the Keyrack popup (it shows an Approve card)`),
      }),
      reason: ok.why.includes("no answer") ? "approval_timeout" : ok.why.includes("denied") ? "denied" : "no_extension",
    }];
  }
  // Approved. keyrack-next has no stores yet (Phase 4), so the site revoke + copy deletion stays with the Python build.
  return [200, {
    ...result("needs_human", {
      entry: e,
      site: e.site,
      error: "approved, but keyrack-next can't revoke on the site until Phase 4",
      human: human(`Run: keyrack revoke ${e.id} --yes`, "the Python build revokes the row and deletes every copy"),
      notes: ["approved in the Keyrack popup", "nothing was revoked or deleted by keyrack-next"],
    }),
    reason: "not_ported",
    approved: true,
  }];
}

// ---------------------------------------------------------------- WebMCP (behind KEYRACK_WEBMCP=1)
export async function webmcpMint(h: Helper, b: Obj): Promise<Res> {
  if (!WEBMCP()) return [404, { error: "WebMCP is off (KEYRACK_WEBMCP=1 turns it on)" }];
  const s = h.session(b.session);
  if (!s) return [409, { error: "WebMCP tools run only in a session (keyrack-next learn start / session start)" }];
  const tool = String(b.tool ?? "");
  if (!tool || tool.length > 128) return [400, { error: "tool: the WebMCP tool name from the snapshot" }];
  const ok = await approve(h, {
    kind: "webmcp-mint",
    site: s.site,
    title: `Create a ${s.site} key with the site's own WebMCP tool "${tool.slice(0, 64)}"`,
    detail: "The key stays in the extension; the agent never sees it.",
  });
  if (!ok.ok) return [403, { error: `not approved: ${ok.why}` }];
  const rt = await h.route(null, s.site);
  h.inflightMint++;
  try {
    const r = await h.dispatch("webmcp-mint", {
      session: { site: s.site, domains: s.domains, loginPatterns: s.loginPatterns },
      tool,
      label: s.label,
    }, { profile: rt.target, site: s.site, seconds: 60 });
    if (r.error) return [r.timeout ? 504 : 502, { error: r.error }];
    return [200, noKeys({ ...(r.data ?? {}), via: "webmcp" })];
  } finally {
    h.inflightMint--;
  }
}
