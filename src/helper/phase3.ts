// keystand Phase 3 in the helper (docs/keystand-v2-plan.md §4, §5): learning by recording, self-healing, popup
// approvals, revoke behind an approval, and WebMCP (behind KEYSTAND_WEBMCP=1). Routes are dispatched from
// src/helper/server.ts; each function returns [HTTP status, body].
//
// Approvals (lifecycle decision 2, docs/key-lifecycle-ux.md §8): a risky action parks an `approve` job for the
// paired extension, which shows an Approve / Deny card in the Keystand popup; only a click there approves (an agent's
// flag can't). No answer within the timeout = denied. Nothing in this file ever returns a key value: minted keys stay
// in the extension (held in memory for the live test) and WebMCP tool output is read like readKey (masked).
// deno-lint-ignore-file no-explicit-any
import { env } from "../core/compat.ts";
import * as fs from "../core/fs.ts";
import { isAbsolute, join } from "../core/path.ts";
import { keyRe, maskKeyLike, pyMatch, SITE_RE } from "../core/patterns.ts";
import { resolveRecipe, userRecipeProblem } from "../core/resolve.ts";
import { lintBrief } from "../core/brief.ts";
import { isV2 } from "../core/recipe/types.ts";
import { isStep } from "../core/recipe/names.ts";
import { v1ToV2 } from "../core/recipe/convert.ts";
import { lintV2 } from "../core/recipe/lint_v2.ts";
import { prettyRecipe } from "../core/pyjson.ts";
import { Ledger } from "../core/ledger.ts";
import * as labels from "../core/labels.ts";
import { human, result } from "../core/result.ts";
import { renderScope, scopeMissingError } from "../core/scope.ts";
import {
  cleanRecipe,
  hooks,
  hostileWhy,
  keyRegexOf,
  recipeRisk,
  type RiskSummary,
  sanitizePage,
  stepVerdict,
  withNotes,
  withoutNotes,
} from "../learn/hooks.ts";
import {
  buildRecipe,
  healMintProblem,
  healRecipe,
  keysPageFrom,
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
import { jobPolicy } from "./policy.ts";
import { probeCheck } from "./check.ts";
import { deny as denyPolicy, type EnumName, type Policy } from "../core/policy.ts";

type Obj = Record<string, any>;
type Res = [number, Obj];

export const WEBMCP = () => (env("WEBMCP") ?? "") === "1";
const now = () => Date.now();

/** Mask anything key-like in a string (the last guard before text reaches an agent). A Cloudflare account id shown
 * as one (dash.cloudflare.com/<id>, "Account ID" on that dashboard) is public and stays (core/patterns.ts). */
export const maskKeys = (s: string, cfDash?: boolean) => maskKeyLike(s, cfDash || s.includes("dash.cloudflare.com"));

const onCfDash = (u: unknown) => {
  try {
    return typeof u === "string" && new URL(u).hostname === "dash.cloudflare.com";
  } catch {
    return false;
  }
};

/** Deep copy with every string key-masked: no tool output can carry a key value. An object whose `url` is on
 * dash.cloudflare.com marks its strings as that dashboard's (for the "Account ID" exception). */
export function noKeys<T>(x: T, cfDash = false): T {
  if (typeof x === "string") return maskKeys(x, cfDash) as T;
  if (Array.isArray(x)) return x.map((v) => noKeys(v, cfDash)) as T;
  if (x && typeof x === "object") {
    const here = cfDash || onCfDash((x as Obj).url);
    const o: Obj = {};
    for (const [k, v] of Object.entries(x as Obj)) o[k] = noKeys(v, here);
    return o as T;
  }
  return x;
}

// ---------------------------------------------------------------- approvals
export interface Approval {
  kind:
    | "learn-mint"
    | "revoke"
    | "webmcp-mint"
    | "learn-test"
    | "learn-finish"
    | "recipe-save"
    | "drive-mint"
    | "drive-rowclick"
    | "api-mint"
    | "get-mint"
    | "new-site"
    | "drive-grant";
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
  if (!rt.target && !h.connected().length) return { ok: false, why: "no paired Keystand extension is connected" };
  const seconds = h.o.approvalSeconds ?? 120;
  const id = crypto.randomUUID();
  h.log(`waiting up to ${seconds}s for a click on Approve in the Keystand popup: ${a.title}`);
  const r = await h.dispatch("approve", { id, ...a, seconds }, {
    profile: rt.target,
    site: a.site ?? undefined,
    seconds: seconds + 5,
  });
  if (r.error) return { ok: false, why: r.timeout ? "no answer in the Keystand popup" : String(r.error) };
  if (r.data?.approved === true) return { ok: true, why: "approved in the Keystand popup" };
  return {
    ok: false,
    why: r.data?.why === "timeout" ? "no answer in the Keystand popup (timed out)" : "denied in the Keystand popup",
  };
}

// ---------------------------------------------------------------- approvals governed by settings
/** The settings that govern an approval, for the Chrome profile that would run it (docs/settings.md): computed now,
 * at hand-out, for the routed profile; an unknown or unroutable one gets the strictest (popup everywhere). */
export async function approvalPolicy(
  h: Helper,
  profile: string | null,
  site: string | null,
  cwd: string | null = null,
  pw = false,
): Promise<Policy> {
  // Playwright drives the paired Chrome itself: no extension profile is routed, so the settings in force (the global
  // policy and the project's) decide; there is no profile to look a per-profile override up by
  if (pw) return await jobPolicy(h.o.home, cwd, null, false);
  const rt = await h.route(profile, site);
  if (rt.error) return denyPolicy();
  return await jobPolicy(h.o.home, cwd, rt.target ?? null, true);
}

export interface Gated {
  ok: boolean;
  why: string;
  /** the setting's mode when a setting (not a person) approved it: "trusted" | "trusted_own" */
  by?: string;
  /** mint_approval terminal, and no one typed yes at a terminal */
  terminal?: boolean;
  /** who gave the yes that stood in for the popup: "terminal" (typed at the CLI's TTY) or "flag" (--yes with no
   * terminal: the user, or the agent the user is driving, decided 2026-12-20). Recorded as such, never as a person. */
  answer?: "terminal" | "flag";
}

/** How a request says who answered its approval (docs/invariants.md "Human in the loop"): the CLI sends
 * answered_by "flag" for a --yes given with no terminal; anything else with terminal_yes is the typed yes at a TTY
 * (what older CLIs only ever sent). The fields reach the helper only from the CLI token with no Origin (server.ts
 * isCli): never from a page, a content script, a recipe or the extension. */
export const answeredBy = (b: Obj): "terminal" | "flag" => (b?.answered_by === "flag" ? "flag" : "terminal");

/** An approval a setting governs: `setting`'s mode for the profile decides. `trusted(mode)` says whether the mode
 * approves this one without a person; "terminal" (mint_approval) needs `terminalYes` from the CLI, which asked a
 * person at a TTY; anything else asks in the popup (approve()). A session that saw hidden instructions to an AI agent
 * (`hostile`) always asks in the popup, whatever the settings say. */
export async function gatedApprove(
  h: Helper,
  a: Approval,
  o: {
    setting: EnumName;
    trusted: (mode: string) => boolean;
    profile?: string | null;
    cwd?: string | null;
    hostile?: boolean;
    terminalYes?: boolean;
    /** who gave terminalYes (answeredBy(b)); only changes what is recorded */
    answeredBy?: "terminal" | "flag";
    /** the browser is Playwright (no extension profile to route by) */
    pw?: boolean;
  },
): Promise<Gated> {
  const pol = await approvalPolicy(h, o.profile ?? null, a.site, o.cwd ?? null, o.pw === true);
  const mode = pol[o.setting];
  const what = o.setting.replace(/_approval$/, "").replaceAll("_", " ");
  if (!o.hostile && o.trusted(mode)) {
    h.log(`${what} approved by setting (${o.setting} ${mode}): ${a.title}`);
    return { ok: true, why: `${what} approved by setting (${mode})`, by: mode };
  }
  // Playwright with no Keystand extension connected: there is no popup to click, so the person says yes at the terminal
  const noPopup = o.pw === true && !h.connected().length;
  // A typed yes comes in as a field of the request, which any program holding the CLI token can set. With the extension
  // connected there is a popup, which it can't click, so terminal mode asks there.
  if (!o.hostile && (noPopup || (mode === "terminal" && !h.connected().length))) {
    if (o.terminalYes === true) {
      return o.answeredBy === "flag"
        ? { ok: true, why: `${what} approved by --yes (no terminal: the user or their agent for them)`, answer: "flag" }
        : { ok: true, why: `${what} approved at the terminal`, answer: "terminal" };
    }
    return {
      ok: false,
      why: noPopup && mode !== "terminal"
        ? "this needs your yes: there is no Keystand extension to ask in, so run the command yourself at a terminal"
        : `${o.setting} is terminal: a person types yes where the command runs (run it yourself at a terminal)`,
      terminal: true,
    };
  }
  return await approve(h, a, o.profile ?? null);
}

const cwdOf = (b: Obj): string | null => (typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null);

/** The Chrome profile a session's job runs in: the one the session started in (it never re-routes), else the
 * request's --profile. An approval's setting is computed for this profile, never for whichever one the routing would
 * pick for the site (docs/settings.md "computed at hand-out"). */
export const sessionProfile = (s: Session, b: Obj): string | null =>
  s.profile ?? (typeof b.profile === "string" ? b.profile : null);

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

/** How a saved recipe is named to the agent: ~/.keystand/recipes/<site>.json (no absolute paths in tool output). */
const shown = (h: Helper, site: string) => `~/${h.o.home.split("/").filter(Boolean).pop()}/recipes/${site}.json`;

const learnFile = (h: Helper, site: string) => join(h.o.home, "learn", `${site}.json`);

async function saveLearn(h: Helper, st: LearnState) {
  await fs.mkdirp(join(h.o.home, "learn"), 0o700);
  await fs.writeAtomic0600(learnFile(h, st.site), JSON.stringify(st, null, 2) + "\n");
}

/** `keystand signin` found the emailed code's sender (a domain): the session's later {code} fills use it, and a
 *  learning session writes it into the recipe (signIn.emailCode.from) on learn finish. */
export async function noteCodeSender(h: Helper, s: Session, domain: string) {
  s.signIn = { ...(s.signIn ?? {}), emailCode: { ...(s.signIn?.emailCode ?? {}), from: domain } };
  if (s.learn) {
    s.learn.emailFrom = domain;
    await saveLearn(h, s.learn);
  }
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
    ...(L.emailFrom ? { emailFrom: L.emailFrom } : {}),
    ...(s.hostile ? { hostile: s.hostile } : {}),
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
  const s = await h.startSession(
    site,
    typeof b.label === "string" ? b.label : undefined,
    // --session NAME: this agent's own named session (and tab), so later `--session NAME` drive commands, learn mint
    // and learn finish find it; without one, the learn session is the shared default
    typeof b.session === "string" && b.session ? b.session : undefined,
    b.domains === undefined ? undefined : b.domains,
    typeof b.profile === "string" ? b.profile : null, // the learn session runs in one Chrome profile, like any session
    typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null,
  );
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
      { who: "agent", do: "keystand snapshot", why: "see the page; act with click <ref> / fill <ref> <value>" },
      {
        who: "agent",
        do: "keystand learn mint <ref>",
        why: "the click that creates the key (a human approves it)",
      },
      { who: "agent", do: "keystand learn finish", why: "build, lint and save the recipe (never written by hand)" },
    ],
  }];
}

// ---------------------------------------------------------------- prompt-injection checks on the drive surface
const refused = (why: string): Res => [403, { error: why, kind: "learn-refused" }];

/**
 * Before a drive action in a learning session (docs/research/prompt-injection.md §5.4): `open` must pass the goto
 * check; `click` / `fill` are checked here on the snapshot ref (role, accessible name, value) and again in the
 * extension on the element itself (args.learn: visibility, type, placeholder, name, id, autocomplete, disabled), both
 * BEFORE acting. A refusal is 403 {kind: "learn-refused"}; nothing is clicked, typed or recorded.
 */
export function learnPrecheck(h: Helper, s: Session, cmd: string, b: Obj, args: Obj): Res | null {
  if (!s.learn) return drivePrecheck(h, s, cmd, b, args);
  const ctx = {
    site: s.site,
    index: s.learn.steps.length,
    domains: s.domains,
    phase: "learn" as const,
    registryDomains: registryDomains(h),
  };
  if (cmd === "open") {
    const v = stepVerdict({ type: "navigate", url: String(b.url ?? "") }, ctx);
    return v.block ? refused(`open refused: ${v.block}`) : null;
  }
  if (cmd !== "click" && cmd !== "fill") return null;
  const ref: RefInfo | undefined = s.snap?.refs?.[String(b.ref)];
  args.learn = { role: ref?.role ?? null, name: ref?.name ?? null };
  if (!ref) return null; // not recordable anyway (recordAction says so); the extension still checks the element
  const role = String(ref.role ?? "").toLowerCase();
  const step = cmd === "click"
    ? { type: "click" }
    : role === "combobox" || role === "listbox"
    ? { type: "customStep", name: "keystand.select", parameters: { option: String(b.value ?? "") } }
    : { type: "change", value: String(b.value ?? "") };
  const v = stepVerdict(step, { ...ctx, ref });
  return v.block ? refused(`${cmd} ${b.ref} refused: ${v.block}`) : null;
}

/** A delete/revoke-like control is clicked only through `rowclick`, which pins the key row and asks the human. */
export const ROWCLICK_HINT = "a delete/revoke button in a key row is clicked with `keystand rowclick <site key id> " +
  "<button text>` (exactly one row, and the human approves it)";

/**
 * The same step check outside learning (docs/research/prompt-injection.md §5.4, every drive action): `open` passes
 * the goto check (https, the session's domains, no sensitive host, no members/billing/webhooks... page), and `click`
 * (`--mint` too) / `fill` the check on the snapshot ref, BEFORE anything is clicked or a human is asked; the extension
 * checks the element itself again (args.refInfo). Destructive wording points to `rowclick`. Skipped on a sign-in page
 * (the last snapshot was one): the sign-in gate (loginTargetProblem) decides there. A refusal is 403
 * {kind: "drive-refused"}; nothing is clicked or typed.
 */
export function drivePrecheck(h: Helper, s: Session, cmd: string, b: Obj, args: Obj): Res | null {
  if (!["open", "click", "fill"].includes(cmd)) return null;
  const ctx = {
    site: s.site,
    index: 0,
    domains: s.domains,
    phase: "drive" as const,
    registryDomains: registryDomains(h),
  };
  const no = (why: string, destructive = false): Res => [403, {
    error: `${why}${destructive ? `; ${ROWCLICK_HINT}` : ""}`,
    kind: "drive-refused",
  }];
  if (cmd === "open") {
    const v = stepVerdict({ type: "navigate", url: String(b.url ?? "") }, ctx);
    return v.block ? no(`open refused: ${v.block}`) : null;
  }
  if (s.snap?.signin) return null;
  const ref: RefInfo | undefined = s.snap?.refs?.[String(b.ref)];
  args.refInfo = { role: ref?.role ?? null, name: ref?.name ?? null };
  if (!ref) return null; // the extension checks the element itself
  const role = String(ref.role ?? "").toLowerCase();
  const step = cmd === "click"
    ? (b.mint === true ? { type: "customStep", name: "keystand.mint", parameters: {} } : { type: "click" })
    : role === "combobox" || role === "listbox"
    ? { type: "customStep", name: "keystand.select", parameters: { option: String(b.value ?? "") } }
    : { type: "change", value: String(b.value ?? "") };
  const v = stepVerdict(step, { ...ctx, ref });
  return v.block ? no(`${cmd} ${b.ref} refused: ${v.block}`, /destructive/.test(v.block)) : null;
}

/** After a snapshot / look: a page whose hidden text addressed the agent makes the session hostile (sticky). */
export function notePage(s: Session, clean: Obj): void {
  const why = hostileWhy(clean);
  if (why && !s.hostile) s.hostile = why;
}

function registryDomains(h: Helper): string[] {
  const sites = (h.o.registry as any)?.sites ?? {};
  return Object.values(sites).flatMap((x: any) => (Array.isArray(x?.domains) ? x.domains : []));
}

/**
 * A recipe is about to be saved (learn finish, heal apply; Phase 4 routes too): its injection risk (scoreRecipe with
 * the brief and registry) and, when the session saw a hostile page or the score needsReview, a popup approval that
 * shows the summary and the high/medium reasons. ok=false: do not save.
 */
export async function reviewRecipeSave(
  h: Helper,
  site: string,
  recipe: Obj,
  o: { brief?: Obj | null; hostile?: string | null; profile?: string | null; what?: string; cwd?: string | null } = {},
): Promise<{ ok: boolean; why: string | null; risk: RiskSummary | null; approved: boolean; approval?: string }> {
  const risk = recipeRisk(recipe, { brief: o.brief ?? null, registry: (h.o.registry as any) ?? null, shared: false });
  if (!o.hostile && !risk?.needsReview) return { ok: true, why: null, risk, approved: false };
  const reasons = (risk?.reasons ?? []).filter((r) => !r.startsWith("low ")).slice(0, 4);
  const a = await gatedApprove(h, {
    kind: o.what === "learn" ? "learn-finish" : "recipe-save",
    site,
    title: `Save the ${site} recipe ${o.what === "learn" ? "an agent just learned" : "an agent changed"}? ` +
      (o.hostile ? "WARNING: a page in this session hid instructions to an AI agent." : "It needs a human review."),
    detail: [
      o.hostile ? `Hostile page: ${o.hostile}.` : "",
      risk?.needsReview ? `Risk: ${risk.summary}.` : "",
      ...reasons,
    ].filter(Boolean).join(" ").slice(0, 400),
  }, {
    setting: "recipe_review",
    trusted: (m) => m === "trusted",
    profile: o.profile ?? null,
    cwd: o.cwd ?? null,
    hostile: !!o.hostile, // a hostile session always asks in the popup
  });
  if (!a.ok) {
    return {
      ok: false,
      why: `recipe not saved: ${o.hostile ? "the session saw a hostile page" : "it needs a human review"} and ` +
        a.why.replace(/^denied/, "was denied").replace(/^no answer/, "got no answer"),
      risk,
      approved: false,
    };
  }
  return { ok: true, why: null, risk, approved: true, ...(a.by ? { approval: a.why } : {}) };
}

/** Called by the drive surface after a successful action in a learning session: record the step. */
export function recordAction(s: Session, cmd: string, b: Obj, data: Obj): Obj | null {
  const L = s.learn;
  if (!L) return null;
  let rec;
  let ref: RefInfo | undefined;
  if (cmd === "open") rec = stepFor("navigate", null, { url: String(b.url), label: s.label });
  else {
    ref = s.snap?.refs?.[String(b.ref)];
    if (!ref || (typeof b.epoch === "string" && s.snap?.epoch && b.epoch !== s.snap.epoch)) {
      return { recorded: false, why: "that ref isn't from the last snapshot of this session (snapshot, then act)" };
    }
    const kind = cmd === "click" ? "click" : data.field === "select" ? "select" : "fill";
    rec = stepFor(kind, ref, { value: String(b.value ?? ""), label: s.label });
  }
  if ("error" in rec) return { recorded: false, why: rec.error };
  const v = stepVerdict(rec.step, {
    site: s.site,
    index: L.steps.length,
    domains: s.domains,
    phase: "learn",
    ref: ref ? { role: ref.role ?? null, name: ref.name ?? null } : null,
    element: data.target && typeof data.target === "object" ? data.target : null,
    ...(cmd === "fill" ? { value: String(b.value ?? "") } : {}),
  });
  if (v.block) return { recorded: false, why: v.block };
  L.steps.push(withNotes(rec.step, v.notes));
  return {
    recorded: true,
    step: L.steps.length - 1,
    ...describeStep(rec.step),
    ...(v.notes.length ? { notes: v.notes } : {}),
  };
}

function learning(h: Helper, b: Obj): Session | Res {
  const s = h.session(b.session);
  if (!s) return [409, { error: "no session: run keystand learn start <site>" }];
  if (!s.learn) return [409, { error: `session ${s.id} isn't learning (keystand learn start ${s.site})` }];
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
  const mintUrl = s.snap?.url ?? null; // the page the mint button is on (before the click clears the snapshot)
  const step = mintStep(ref);
  if ("error" in step) return [400, { error: step.error }];
  const verdict = stepVerdict(step.step, {
    site: s.site,
    index: L.steps.length,
    domains: s.domains,
    phase: "learn",
    ref: { role: ref.role ?? null, name: ref.name ?? null },
  });
  if (verdict.block) return refused(`mint ${b.ref} refused: ${verdict.block}`);
  const prefix: string | null = typeof b.prefix === "string" && b.prefix ? b.prefix : L.priors.prefix;
  if (prefix && (prefix.length > 32 || keyRe("").test(prefix) || !/^[A-Za-z0-9_.\-]+$/.test(prefix))) {
    return [400, { error: "prefix: the few fixed characters keys start with (like gsk_)" }];
  }
  const ok = await gatedApprove(h, {
    kind: "learn-mint",
    site: s.site,
    title: (s.hostile ? "WARNING: a page in this session hid instructions to an AI agent. " : "") +
      `Create a ${s.site} key: click "${String(ref.name ?? "?").slice(0, 80)}" on ${s.domains[0]}`,
    detail:
      (s.hostile ? `Hostile page: ${s.hostile}. Approve only if this is the site's real create-key button. ` : "") +
      "Keystand is learning this site. The key stays in the extension for the live test; the agent never sees it.",
  }, {
    setting: "mint_approval",
    trusted: (m) => m === "trusted",
    profile: sessionProfile(s, b),
    cwd: cwdOf(b),
    hostile: !!s.hostile,
    terminalYes: b.terminal_yes === true,
  });
  if (!ok.ok) {
    return [403, {
      error: `mint not approved: ${ok.why}`,
      approved: false,
      ...(ok.terminal ? { kind: "needs-terminal" } : {}),
    }];
  }
  const rt = await h.route(sessionProfile(s, b), s.site);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind }];
  h.inflightMint++;
  let r: Obj;
  try {
    r = await h.dispatch("learn-mint", {
      session: h.sessionArg(s),
      ref: b.ref,
      ...(s.snap?.epoch ? { epoch: s.snap.epoch } : {}),
      prefix,
      target: { role: ref.role ?? null, name: ref.name ?? null }, // §5.4: the extension re-checks the element
      keyRegex: keyRegexOf(await loadBrief(h, s.site)), // §5.7: a decoy of the wrong format is not the key
    }, { profile: rt.target, site: s.site, seconds: 60 });
  } finally {
    h.inflightMint--;
  }
  if (r.error) {
    const kind = r.errorInfo?.kind ?? null;
    return [r.timeout ? 504 : kind === "learn-refused" ? 403 : 502, { error: r.error, kind }];
  }
  const d = r.data ?? {};
  if (d.status !== "ok") return [200, noKeys(sanitizePage(d, "mint"))];
  if (d.opened === true && !d.keyFound && !(Array.isArray(d.newRows) && d.newRows.length)) {
    // the create-labelled control only opened the create form (a dialog with an empty name field; no key, no new
    // row): a plain click step, and the session still has its one mint (the form's own create button)
    const rec = recordAction(s, "click", { ref: b.ref, ...(s.snap?.epoch ? { epoch: s.snap.epoch } : {}) }, {
      status: "ok",
    });
    s.snap = undefined;
    await saveLearn(h, L);
    return [200, {
      status: "ok",
      opened: true,
      minted: false,
      ...(ok.by ? { approval: ok.why } : {}),
      learn: rec,
      note: "that click opened the create form; no key was made. Fill it (keystand snapshot, fill <ref> {label}), " +
        "then keystand learn mint <the form's create button>",
    }];
  }
  L.minted = true;
  L.keySeen = !!d.keyFound;
  const page = keysPageFrom(mintUrl, s.domains); // the keys list behind the create dialog, for keysPage
  if (page) L.mintPage = page;
  L.mintEmpty = d.nothingMade === true && !d.keyFound && typeof d.keyRejected !== "string" &&
    !(Array.isArray(d.newRows) && d.newRows.length);
  const guard = hooks.readKeyGuard({ site: s.site, prefix, foundIn: d.foundIn ?? null });
  L.steps.push(withNotes(step.step, verdict.notes));
  if (!guard) L.steps.push(readKeyStep(prefix));
  await saveLearn(h, L);
  return [
    200,
    noKeys({
      status: "ok",
      ...(ok.by ? { approval: ok.why } : {}),
      keyFound: !!d.keyFound,
      keyLength: d.keyLength ?? null,
      prefixOk: d.prefixOk ?? null,
      newRows: Array.isArray(d.newRows) ? d.newRows.slice(0, 5) : [],
      ...(typeof d.keyRejected === "string" ? { keyRejected: d.keyRejected } : {}),
      recorded: L.steps.length,
      ...(guard ? { readKey: `not recorded: ${guard}` } : {}),
      // how a revoke can find the new row again (fixed words from the extension; never a value)
      ...(d.keyFound
        ? {
          revokeRow: typeof d.rowPin === "string" && Object.hasOwn(ROW_PIN, d.rowPin)
            ? ROW_PIN[d.rowPin]
            : ROW_PIN.none,
        }
        : {}),
      note: d.keyFound
        ? "the key is held by the extension for the live test (learn test); it is never shown to the agent"
        : "no key appeared after the click: snapshot to see the page (a dialog may need a 'Show' or 'Copy' click)",
    }),
  ];
}

const ROW_PIN: Record<string, string> = {
  "site-key-id": "pinnable: the new row carries the site's own key id",
  "display": "pinnable if its masked key is unique on the page",
  "text-id": "pinnable: the row shows the site's key id as text; a revoke also needs the key's name in that row",
  none: "not pinnable: the new row shows no key id or masked key (a name alone never pins a revoke); " +
    "a recipe revoke.rowText with {label} and a key suffix may, if the site shows one",
};

export async function learnFinish(h: Helper, b: Obj): Promise<Res> {
  const s = learning(h, b);
  if (Array.isArray(s)) return s;
  const L = s.learn!;
  const mints = L.steps.map((x, i) => [x, i] as const).filter(([x]) => isStep(x, "mint"));
  if (mints.length > 1) { // learn mint refuses a second one; a hand-edited learn file could still hold two
    return [409, {
      error: `${mints.length} steps are marked as the mint (steps ${
        mints.map(([, i]) => i).join(", ")
      }); a recipe has exactly one: learn undo back to one, then learn finish`,
    }];
  }
  if (!L.steps.some((x) => isStep(x, "mint"))) {
    return [409, { error: "no mint step yet: keystand learn mint <ref> records the click that creates the key" }];
  }
  const envVar = typeof b.envVar === "string" ? b.envVar : null;
  const built = buildRecipe(L, { envVar });
  // §5.5: invisible characters out of every string before lint; the injection notes go if lint refuses one of them
  let recipe = cleanRecipe(built).recipe;
  let [errors, warnings] = lintV2(recipe, s.site, { registry: h.o.registry });
  if (errors.some((e) => e.includes(".note"))) {
    recipe = withoutNotes(recipe);
    [errors, warnings] = lintV2(recipe, s.site, { registry: h.o.registry });
  }
  if (errors.length) {
    const risk = recipeRisk(built, { registry: (h.o.registry as any) ?? null });
    return [422, { error: "the recorded recipe fails lint; nothing saved", lint: { errors, warnings }, risk }];
  }
  // A check must reject a made-up key of the right shape before it is saved: one that answers 2xx to anyone would call
  // every dead key valid (Novita's public model list, 2026-12-08). Unclear (offline, 404) is saved with a warning.
  let checkProbe: string | null = null;
  if (recipe.check) {
    checkProbe = await probeCheck(recipe, L.priors.prefix, h.o.fetchFn ?? fetch);
    if (checkProbe === "public") {
      return [422, {
        error: "the recipe's check answers 2xx to a made-up key, so it can't tell a dead key from a live one; " +
          "nothing saved. Point check.url at an endpoint that needs the key (an account, balance or usage endpoint)",
        kind: "check-public",
      }];
    }
  }
  // §5.5 / §5.2: a risky recipe, or one learned in a session that saw a hostile page, is saved only after a popup Approve
  const review = await reviewRecipeSave(h, s.site, built, {
    brief: await loadBrief(h, s.site),
    hostile: s.hostile ?? null,
    profile: sessionProfile(s, b),
    what: "learn",
    cwd: cwdOf(b),
  });
  const risk = review.risk;
  if (!review.ok) return [403, { error: review.why, kind: "needs-approval", risk, approved: false }];
  const dir = h.o.places.userRecipes;
  await fs.mkdirp(dir, 0o700);
  const path = join(dir, `${s.site}.json`);
  await fs.writeAtomic0600(path, prettyRecipe(recipe));
  const test = b.test !== false;
  const site = s.site;
  // No live test to follow (--no-test) but the learn run made a key: track it now (ledger + recovery store), never
  // leave it only in the extension's memory, where it would be gone in 30 minutes and nothing would know it exists.
  let tracked: Obj | null = null;
  if (!test && L.keySeen) {
    const rt = await h.route(typeof b.profile === "string" ? b.profile : null, site);
    const { trackLearnKey } = await import("./phase4.ts");
    tracked = rt.error ? { status: "error", error: rt.error } : noKeys(await trackLearnKey(h, site, recipe, rt.target));
  }
  return [200, {
    saved: shown(h, site),
    tier: "local",
    site: s.site,
    format: "v2",
    steps: recipe.steps.length,
    verified: recipe.verified.level,
    lint: { errors, warnings },
    ...(checkProbe ? { checkProbe } : {}),
    risk,
    ...(review.approved ? { approved: true } : {}),
    ...(tracked ? { testKey: tracked } : {}),
    next: test
      ? [{
        who: "agent",
        do: `keystand learn test ${s.site}`,
        why: "live test: replay to the mint (not clicked), check the key the learn run made, then revoke it " +
          "(the human confirms the revoke); a test key it can't revoke goes to the ledger and the recovery store " +
          "(tracked, revocable later). Run it within 30 minutes: the extension holds the key that long",
      }]
      : tracked?.status === "tracked"
      ? [{
        who: "human",
        do:
          `delete the test key's row on ${site}'s keys page, then keystand forget ${tracked.key_id} --revoked-by-hand`,
        why: "the learn run's test key is tracked in the ledger; nothing revoked it on the site",
      }]
      : [],
    note: "saved to your own recipes only (user tier); `keystand recipe submit` shares it later",
  }];
}

export async function learnUndo(h: Helper, b: Obj): Promise<Res> {
  const s = learning(h, b);
  if (Array.isArray(s)) return s;
  const L = s.learn!;
  const last = L.steps[L.steps.length - 1];
  if (!last) return [409, { error: "nothing recorded" }];
  if (isStep(last, "readKey") || isStep(last, "mint")) {
    // A mint click that made nothing the extension could see (no key read, no key-like text, no new row) can be
    // undone: the mint and its readKey go, and the next learn mint asks for approval again like any mint.
    if (!L.mintEmpty || L.keySeen) {
      return [409, { error: "the mint is recorded and can't be undone (a key was made); start a new learn session" }];
    }
    if (isStep(last, "readKey")) L.steps.pop();
    const m = L.steps[L.steps.length - 1];
    if (m && isStep(m, "mint")) L.steps.pop();
    L.minted = false;
    L.keySeen = false;
    L.mintEmpty = false;
    await saveLearn(h, L);
    return [200, {
      ...learnView(s),
      note: "the mint click made no key (no key read, no new row), so it was dropped; if the site did make one after " +
        "all, it shows on the keys page: delete it there",
    }];
  }
  L.steps.pop();
  await saveLearn(h, L);
  return [200, learnView(s)];
}

/** Live test of a learned recipe: replay up to the mint (located, not clicked), check the held key, revoke it. */
export async function learnTest(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  const own = await userRecipeProblem(site, h.o.places);
  if (own) return [409, { error: own, kind: "recipe" }];
  let [recipe, meta] = await resolveRecipe(site, { ...h.o.places, warn: (m) => h.log(m) });
  if (!recipe) return [404, { error: `no recipe for ${site}` }];
  if (!isV2(recipe)) recipe = v1ToV2(recipe);
  const profile = typeof b.profile === "string" ? b.profile : null;
  const rt = await h.route(profile, site);
  if (rt.error) return [409, { error: rt.error }];
  if (b.full === true) {
    // Phase 4: the whole lifecycle with the learned recipe: create (a real mint), check, revoke on the site
    const { learnTestFull } = await import("./phase4.ts");
    return [200, noKeys(await learnTestFull(h, site, recipe, meta, rt.target))];
  }
  const replay = await h.dispatch("canary", { site, recipe, recipeMeta: meta, timeout: 30000 }, {
    profile: rt.target,
    site,
    seconds: 240,
  });
  const out: Obj = {
    schema: "keystand.learntest/1",
    site,
    replay: replay.error ? { status: "error", error: replay.error } : sanitizePage(replay.data ?? {}, "replay"),
  };
  const chk = await h.dispatch("learn-check", { site, recipe }, { profile: rt.target, site, seconds: 40 });
  out.check = chk.error
    ? { valid: null, why: chk.error }
    : { valid: chk.data?.valid ?? null, why: chk.data?.why ?? null };
  const heldRows: string[] = Array.isArray(chk.data?.rows)
    ? chk.data.rows.filter((x: any) => typeof x === "string")
    : [];
  let failedRevoke: Obj | null = null;
  if (chk.data?.held && heldRows.length === 1 && recipe.revoke && recipe.keysPage) {
    // Phase 4: the test key's row is pinned by the one new row learn mint saw: revoke it on the site
    const { revokeTestRow } = await import("./phase4.ts");
    out.revoke = await revokeTestRow(h, site, recipe, meta, rt.target, { display: heldRows[0] });
    if (out.revoke.status === "ok") await h.dispatch("learn-drop", { site }, { profile: rt.target, site, seconds: 20 });
    else failedRevoke = out.revoke;
  }
  if (chk.data?.held && (failedRevoke || !out.revoke)) {
    // The revoke isn't proven, so the key still exists on the site. It is never just dropped (that would leave a key
    // Keystand made that nothing tracks): it goes through the normal delivery into the recovery store and the ledger,
    // and the human deletes the row (or a later recipe revoke does). `--done` no longer drops it either: a human's
    // word is not proof the row is gone; `keystand forget <id> --revoked-by-hand` checks for one.
    const { trackLearnKey } = await import("./phase4.ts");
    const tracked = await trackLearnKey(h, site, recipe, rt.target);
    const keysPage = recipe.keysPage ?? recipe.startUrl;
    const row = `${(chk.data.rows ?? []).join(" / ") || "made just now (newest)"}`;
    const id = tracked.status === "tracked" ? tracked.key_id : null;
    out.revoke = {
      status: "needs_human",
      human: human(
        `Revoke the test key Keystand made while learning ${site}: open ${keysPage} and delete the row ${row}`,
        id ? `keystand forget ${id} --revoked-by-hand` : `keystand learn test ${site}`,
      ),
      why: failedRevoke
        ? `the recipe's revoke didn't finish (${String(failedRevoke.error ?? "error").slice(0, 160)})`
        : heldRows.length === 1
        ? "the recipe has no revoke steps"
        : "the test key's row can't be pinned (learn mint saw " + heldRows.length + " new rows)",
      tracked,
      ...(failedRevoke ? { revokeError: failedRevoke } : {}),
    };
  } else if (!out.revoke) {
    out.revoke = {
      status: "nothing-held",
      note: "no test key is held (the extension restarted, or it was dropped)",
    };
  }
  const ok = out.replay.status === "ok" && out.check.valid !== false && out.revoke.status !== "error";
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
  hostile?: string | null; // §5.2: the heal snapshot's hidden text addressed the agent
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
  // §5.2: the heal snapshot goes through the sanitizer (with the extension's hidden-text probe) before its refs are kept
  const snap = sanitizePage({ ...(d.snapshot ?? {}) }, "heal");
  h.heals.set(site, {
    site,
    step: Number(d.step),
    source: meta?.source ?? "?",
    recipe,
    refs: snap.refs ?? {},
    epoch: snap.epoch ?? null,
    at: now(),
    hostile: hostileWhy(snap),
  });
  // the heal request (plan §4): stop BEFORE the step; what it wanted; a fresh masked snapshot
  const want = recipe.steps[Number(d.step)];
  return [
    200,
    noKeys({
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
      notes: snap.notes ?? [],
      hostile: !!snap.hostile,
      next: [{
        who: "agent",
        do: `keystand heal apply <ref>`,
        why: `choose the element step ${d.step} should act on; it is recorded in your own copy of the recipe only`,
      }],
    }),
  ];
}

/** Record the agent's chosen ref as the new selectors of the failed step, in the user's local copy only. */
export async function healApply(h: Helper, b: Obj): Promise<Res> {
  if (typeof b.ref !== "string" || !/^e\d{1,5}$/.test(b.ref)) return [400, { error: "ref must look like e12" }];
  const site = typeof b.site === "string" && b.site ? b.site : h.heals.size === 1 ? [...h.heals.keys()][0] : "";
  const p = h.heals.get(site);
  if (!p || now() - p.at > HEAL_SECONDS * 1000) {
    return [409, { error: "no heal request pending (keystand heal <site> replays and asks)" }];
  }
  if (typeof b.epoch === "string" && p.epoch && b.epoch !== p.epoch) return [409, { error: "stale-ref: heal again" }];
  const ref = p.refs[b.ref];
  if (!ref) return [409, { error: `${b.ref} isn't in the heal snapshot` }];
  const gate = healMintProblem(p.recipe, p.step, ref as RefInfo & { opener?: boolean });
  if (gate) return refused(`heal ${b.ref} refused: ${gate}`);
  let healed: Obj;
  try {
    healed = healRecipe(p.recipe, p.step, ref.selectors);
  } catch (e) {
    return [400, { error: (e as Error).message }];
  }
  const v = stepVerdict(healed.steps[p.step], {
    site,
    index: p.step,
    domains: Array.isArray(p.recipe.domains) ? p.recipe.domains : [],
    phase: "heal",
    ref: { role: ref.role ?? null, name: ref.name ?? null },
  });
  if (v.block) return refused(`heal ${b.ref} refused: ${v.block}`);
  const raw = healed;
  healed = cleanRecipe(healed).recipe; // §5.5: no invisible characters in what is linted and saved
  const [errors, warnings] = lintV2(healed, site, { registry: h.o.registry });
  if (errors.length) return [422, { error: "the healed recipe fails lint; nothing saved", lint: { errors, warnings } }];
  const review = await reviewRecipeSave(h, site, raw, {
    brief: await loadBrief(h, site),
    hostile: p.hostile ?? null,
    cwd: cwdOf(b), // the project's .keystand.json may tighten recipe_review
  });
  if (!review.ok) return [403, { error: review.why, kind: "needs-approval", risk: review.risk, approved: false }];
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
      : `the ${p.source} recipe is untouched; your own copy now shadows it (keystand recipe rm ${site} goes back)`,
    selectors: selectorsOf(healed.steps[p.step]),
    verified: healed.verified.level,
    risk: review.risk,
    next: [{ who: "agent", do: `keystand heal ${site}`, why: "replay again: it should pass this step now" }],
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
            'keystand_revoke {key: <key_id>, confirm: "revoke <key_id>"}',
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
  const { revokeTrusted, isFoundKey, foundKeyCard } = await import("./sitekeys.ts");
  const { revokeProfile } = await import("./phase4.ts");
  const card = isFoundKey(e) ? foundKeyCard(e) : null; // a key Keystand didn't make: name, mask, last used, warning
  const ok = await gatedApprove(h, {
    kind: "revoke",
    site: e.site,
    title: card?.title ?? `Revoke ${name}${e.hint ? ` (${e.hint})` : ""}`,
    detail: card?.detail ?? "Anything still using this key will stop working.",
  }, {
    setting: "revoke_approval",
    trusted: (m) => revokeTrusted(e, m),
    profile: revokeProfile(h, e), // the profile the revoke job runs in
    cwd: cwdOf(b),
  });
  if (!ok.ok) {
    return [200, {
      ...result("needs_human", {
        entry: e,
        site: e.site,
        error: `not approved: ${ok.why}`,
        human: human(`Approve the revoke of ${name} in the Keystand popup (it shows an Approve card)`),
      }),
      reason: ok.why.includes("no answer") ? "approval_timeout" : ok.why.includes("denied") ? "denied" : "no_extension",
    }];
  }
  // Approved in the popup, or by revoke_approval (Phase 4): the real row-scoped revoke behind the lifecycle decision
  // table, as an agent whose consent is that click (or that setting; recorded in the key's history).
  const { revokeWith } = await import("./phase4.ts");
  const out = await revokeWith(h, { id: e.id, driver: "agent", approve: false, yes: true }, true, ok.by ?? null);
  if (out[1] && typeof out[1] === "object") delete (out[1] as Obj).trace; // the CLI's telemetry only; not for MCP
  return out;
}

// ---------------------------------------------------------------- WebMCP (behind KEYSTAND_WEBMCP=1)
export async function webmcpMint(h: Helper, b: Obj): Promise<Res> {
  if (!WEBMCP()) return [404, { error: "WebMCP is off (KEYSTAND_WEBMCP=1 turns it on)" }];
  const s = h.session(b.session);
  if (!s) return [409, { error: "WebMCP tools run only in a session (keystand learn start / session start)" }];
  const tool = String(b.tool ?? "");
  if (!tool || tool.length > 128) return [400, { error: "tool: the WebMCP tool name from the snapshot" }];
  const ok = await gatedApprove(h, {
    kind: "webmcp-mint",
    site: s.site,
    title: `Create a ${s.site} key with the site's own WebMCP tool "${tool.slice(0, 64)}"`,
    detail: "The key stays in the extension; the agent never sees it.",
  }, {
    setting: "mint_approval",
    trusted: (m) => m === "trusted",
    profile: sessionProfile(s, b),
    cwd: cwdOf(b),
    hostile: !!s.hostile,
    terminalYes: b.terminal_yes === true,
  });
  if (!ok.ok) return [403, { error: `not approved: ${ok.why}`, ...(ok.terminal ? { kind: "needs-terminal" } : {}) }];
  const rt = await h.route(sessionProfile(s, b), s.site);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind }];
  h.inflightMint++;
  try {
    const r = await h.dispatch("webmcp-mint", {
      session: h.sessionArg(s),
      tool,
      label: s.label,
    }, { profile: rt.target, site: s.site, seconds: 60 });
    if (r.error) return [r.timeout ? 504 : 502, { error: r.error }];
    return [200, noKeys({ ...(r.data ?? {}), via: "webmcp", ...(ok.by ? { approval: ok.why } : {}) })];
  } finally {
    h.inflightMint--;
  }
}
