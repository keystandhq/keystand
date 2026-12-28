// keystand Phase 4 commands: get (real), revoke, match, sync, import, label, perms, stores, where, rotate,
// ledger. As in the Python build, everything that needs no browser runs in this process (the stores, the ledger,
// the scan); `get`, the site revoke and `match` go through the helper (127.0.0.1:8798), which drives the paired
// extension. Output mirrors the Python CLI (emit / emit_rotate) so the differential suite compares them; nothing
// printed ever holds a key value.
// deno-lint-ignore-file no-explicit-any
import { isRevokeWhy } from "../core/revoke_why.ts";
/** How long the CLI waits for a revoke: the usual 5 minutes plus the longest recipe `revoke.checkLag` (600 s, since 1.1.8:
 * the helper asks the check again that long after the delete). */
const REVOKE_CALL_MS = 300_000 + 600_000;
import { NOTICE_LINES, noticesOf } from "../core/notices.ts";
import * as fs from "../core/fs.ts";
import { dirname, join, resolve } from "../core/path.ts";
import { env } from "../core/compat.ts";
import { dumps } from "../core/pyjson.ts";
import * as perms from "../core/perms.ts";
import * as labels from "../core/labels.ts";
import { pyRepr } from "../core/pyrepr.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { ConfigError } from "../core/config.ts";
import { InvalidIdent } from "../core/idents.ts";
import { forAgent, human, result } from "../core/result.ts";
import { pairNext } from "./chromes.ts";
import { exportJson, importJson, ledgerStatus } from "../core/db.ts";
import { resolveRecipe, userRecipeProblem } from "../core/resolve.ts";
import { browserIsPlaywright, closeFlow, flowFor } from "../helper/phase4.ts";
import { type Flow, Project, projectRoot, setOn, storeEnv } from "../helper/flow.ts";
import { Secret, StoreError, StoreStatus } from "../helper/stores/base.ts";
import { STORES } from "../helper/stores/registry.ts";
import { checkKeyUnlessBlocked } from "../helper/blockguard.ts";
import { checkCtxOf } from "../helper/check.ts";
import { parseDuration, Rotator } from "../helper/rotate.ts";
import { describeRewired, findRefs } from "../helper/oprefs.ts";
import * as facts from "../core/facts.ts";
import * as multi from "../helper/multi.ts";
import { foundKeyCard, isFoundKey, keyFlags, recipePrefix, rotateGate } from "../helper/sitekeys.ts";
import * as where from "../helper/where.ts";
import { call, type Ctx, HelperDown, UsageError } from "./next.ts";
import * as screens from "./screens.ts";
import { storeLabel } from "../helper/stores/verified.ts";
import { wrap } from "./ui.ts";
import { freshen } from "../core/latest.ts";
import * as T from "../core/telemetry.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;
type Multi = Record<string, string[]>;

const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);

/** H (a human at a terminal) or A (an agent: --json, or no TTY). key-lifecycle-ux §2. */
export function driverOf(f: Flags): "human" | "agent" {
  if (f["--json"]) return "agent";
  try {
    return Deno.stdin.isTerminal() && Deno.stdout.isTerminal() ? "human" : "agent";
  } catch {
    return "agent";
  }
}

export function describeCandidate(c: Obj): string {
  const p = c.perms !== null && c.perms !== undefined || c.scope !== null && c.scope !== undefined
    ? perms.describe(c)
    : "perms ?";
  return `${c.key_id}  ${String(c.label || "(no label)").padEnd(28)} ${String(c.account || "-").padEnd(24)} [${p}]`;
}

/** A browser job's trace (fixed page kinds, route, stop reason, time buckets, counts; the helper put it on the answer's
 * top level) goes to this command's anonymous usage event only, and is taken off the answer before anything prints. */
export function noteTrace(r: unknown): void {
  if (!r || typeof r !== "object" || !("trace" in r)) return;
  T.note({ trace: (r as Obj).trace });
  delete (r as Obj).trace;
}

/** Print a keystand.result/1 (the Python `emit`). */
export function emit(c: Ctx, res: Obj, asJson: boolean): number {
  T.noteResult(res);
  if (asJson) {
    c.out(dumps(forAgent(res), { indent: 2 }));
    return res.exit;
  }
  plainOut(c, res);
  plainErr(c, res);
  return res.exit;
}

/** `get`'s result: `emit`, but a stream that is a terminal gets the screen a person reads. */
export function emitGet(c: Ctx, res: Obj, asJson: boolean): number {
  if (asJson || (!c.ui && !c.uiErr)) return emit(c, res, asJson);
  T.noteResult(res);
  const out = () => c.ui ? screens.getOut(c.ui, res, !!c.uiErr).forEach((l) => c.out(l)) : plainOut(c, res);
  const err = () =>
    c.uiErr ? screens.getErr(c.uiErr, res, describeCandidate).forEach((l) => c.err(l)) : plainErr(c, res);
  // when nothing went through, say what to do first and the extra notes after
  if (res.status === "needs_human" || res.status === "error") {
    err();
    out();
  } else {
    out();
    err();
  }
  return res.exit;
}

function plainOut(c: Ctx, res: Obj) {
  const acts: Obj = {
    minted: "created new key",
    reused: "reused existing key",
    adopted: "adopted existing key",
    revoked: "revoked",
    synced: "synced",
    added: "added your key",
  };
  const act = acts[res.action] ?? res.action;
  if (res.key_id) c.out(`keystand: ${act} ${res.hint || ""} (id ${res.key_id})` + (res.var ? ` -> ${res.var}` : ""));
  if (res.key_id && (res.perms != null || res.scope != null)) c.out(`keystand:   perms: ${perms.describe(res)}`);
  for (const d of res.delivered ?? []) {
    if (d.result === "left_alone") { // a revoke found another value there: nothing deleted, not a ✓
      c.out(`keystand:   - ${d.to || d.store} (left alone: ${d.why || "not this key's copy"})`);
      continue;
    }
    c.out(
      `keystand:   ✓ ${d.to || d.store}` + (d.path ? ` at ${d.path}` : "") + (d.result ? ` (${d.result})` : "") +
        (d.note ? `: ${d.note}` : ""),
    );
  }
  const rw: Obj[] = res.read_with ?? []; // how the app reads it (src/helper/readwith.ts)
  for (const r of rw) {
    if (r.kind === "runner") c.out(`keystand:   app reads it with: ${r.command}`);
    else if (r.kind === "deploy") c.out(`keystand:   ${r.store}: ${r.note}`);
  }
  if (rw.length && !rw.some((r) => r.app_reads)) { // nothing reaches the app: say so, once per store
    for (const r of rw) c.err(`keystand:   ! ${r.store}: ${r.note}`);
  }
  for (const n of res.notes ?? []) c.out(`keystand: ${n}`);
  for (const k of noticesOf(res.notices)) c.out(`keystand: Note: ${NOTICE_LINES[k]}`); // once, after the success lines
}

function plainErr(c: Ctx, res: Obj) {
  for (const x of res.pending ?? []) {
    c.err(`keystand:   ✗ ${x.store}: ${x.message || x.error}` + (x.fix ? `  -> ${x.fix}` : ""));
  }
  if (res.error) c.err(`keystand: failed: ${res.error}`);
  if (res.candidates?.length) {
    c.err(`keystand: ${res.candidates.length} candidate key(s) (id, label, account, perms):`);
    for (const x of res.candidates) c.err(`keystand:   ${describeCandidate(x)}`);
  }
  const h = res.human;
  if (h) {
    c.err(`keystand: needs a human: ${h.action}` + (h.then ? `\nkeystand: then: ${h.then}` : ""));
    c.err("keystand: (agents: don't ask the user to paste a key; tell them the step above)");
  }
  if (res.status === "partial") c.err("keystand: some destinations are pending; `keystand sync` retries them");
}

async function withFlow<T>(c: Ctx, fn: (fl: Flow) => Promise<T>): Promise<T> {
  const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  try {
    return await fn(fl);
  } finally {
    closeFlow(fl);
  }
}

export function forwardedEnv(fl: Flow): Obj {
  const out: Obj = {};
  for (const name of Object.keys(STORES)) {
    for (const v of fl.cfg.forwardEnv(name)) {
      const x = Deno.env.get(v);
      if (x !== undefined) out[v] = x;
    }
  }
  return out;
}

/** revoke / match: only a --profile typed for this command names a Chrome (never the environment's). */
const namedProfile = (f: Flags) => (str(f, "--profile") ? { profile: str(f, "--profile") } : {});

const profile = (f: Flags) => str(f, "--profile") ?? env("PROFILE") ?? null;

// ---------------------------------------------------------------- get
/** How often a get still waiting on the helper says so on stderr (tests shorten it). */
export const progress = { everyMs: 30_000 };

/** "1 min 30 s" */
export function elapsedText(ms: number): string {
  const s = Math.round(ms / 1000), m = Math.floor(s / 60);
  return m ? `${m} min${s % 60 ? ` ${s % 60} s` : ""}` : `${s} s`;
}

/** Run `fn` (a helper call that can take minutes: a sign-in, a site's questions) and, every `progress.everyMs` while it
 * runs, say one honest line on stderr: still waiting, for how long, and what usually holds it up. Also with --json
 * (stdout stays the one JSON document): an agent's harness and a person both see it isn't hung. */
export async function withProgress<T>(c: Ctx, site: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  const id = setInterval(() => {
    c.err(
      `keystand: still working on the ${site} key in Chrome (${elapsedText(Date.now() - t0)}); a sign-in or the ` +
        "site's own questions in the open Chrome tab can hold it up",
    );
  }, progress.everyMs);
  try {
    return await fn();
  } finally {
    clearInterval(id);
  }
}

/** How long the CLI waits for a get's answer: the browser's 6 minutes, what follows the mint in the helper (90 s) and
 * a margin, so the helper's own answer comes first (tests shorten it). */
export const getWait = { ms: 480_000 };

async function ledgerRows(fl: Flow): Promise<Obj[] | null> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fl.ledger.load(),
      new Promise<null>((r) => t = setTimeout(() => r(null), 5000)),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** A get the helper never answered. What the ledger gained for the site since the get began says whether a key was
 * made; the advice never is to run the get again as it was, which could make a second key. */
export function getTimedOut(
  site: string,
  label: string | null,
  before: Obj[] | null,
  after: Obj[] | null,
): Obj {
  const had = new Set((before ?? []).map((e) => e?.id));
  const mine = before && after
    ? after.filter((e) => e?.site === site && !had.has(e?.id) && (label === null || e?.label === label))
    : [];
  const made = mine.filter((e) => e?.status === "active");
  const lead = `Keystand didn't answer in ${elapsedText(getWait.ms)}`;
  let text: string, then: string, fields: Obj;
  if (made.length === 1) {
    const id = made[0].id;
    text = `${lead}, but a new ${site} key was made (id ${id}). Don't make another one: see where it is with ` +
      `\`keystand where ${id}\`, and if a place is missing run \`keystand sync\``;
    then = `keystand where ${id}`;
    fields = { key_id: id, label: made[0].label ?? null, key_exists: true, nothing_created: false };
  } else if (mine.length) {
    text = `${lead}, and a ${site} key may have been made. Don't run the get again yet: look at \`keystand list\` ` +
      `and the keys page on ${site} first`;
    then = "keystand list";
    fields = { key_exists: null, nothing_created: false };
  } else {
    text = `${lead}. No new ${site} key is recorded so far, but the run may still be going in Chrome: wait a few ` +
      `minutes and check \`keystand list\` and the keys page on ${site} before running a get again`;
    then = "keystand list";
    fields = { key_exists: null };
  }
  return {
    ...result("needs_human", { action: "timeout", site, human: human(text, then) }),
    ...fields,
    safe_to_rerun: false,
  };
}

const isTimeout = (x: unknown) => (x as Error)?.name === "TimeoutError";

export async function requestGet(c: Ctx, fl: Flow, site: string, o: Obj, quiet: boolean): Promise<Obj> {
  // is this site's official recipe still the newest? (also the count of recipe requests; the tour asked already)
  if (o.nameAs !== "tour") await freshen({ command: "get", site }, c.places);
  const before = await ledgerRows(fl);
  const timedOut = async () => {
    T.note({ kind: "timeout" });
    return getTimedOut(site, o.label ?? null, before, await ledgerRows(fl));
  };
  const body: Obj = {
    site,
    env: resolve(o.env ?? ".env"),
    var: o.var ?? null,
    new: !!o.isNew,
    to: o.to ?? null,
    cwd: o.cwd ?? Deno.cwd(),
    fwd_env: forwardedEnv(fl),
    ...(o.reuseOnly ? { reuse_only: true } : {}),
    ...(o.create ? { create: true } : {}), // engine 12: a one-key site's rotation makes the key through the recipe's create flow
    ...(o.perms?.length ? { perms: [...o.perms] } : {}),
    ...(o.scope && Object.keys(o.scope).length ? { scope: { ...o.scope } } : {}),
    ...(o.label != null ? { label: o.label } : {}),
    ...(o.nameAs ? { name_as: o.nameAs } : {}), // names a new key after this word, not the folder
    ...(o.keyId != null ? { key_id: o.keyId } : {}),
    ...(o.profile ? { profile: o.profile } : {}),
    ...(o.account ? { account: o.account } : {}),
  };
  let st: number, r: any;
  try {
    [st, r] = await withProgress(c, site, () => call(c.home, "POST", "/p4/get", body, getWait.ms));
  } catch (x) {
    if (isTimeout(x)) return await timedOut();
    if (!(x instanceof HelperDown)) throw x;
    T.note({ kind: "helper-down" });
    return result("needs_human", {
      site,
      human: human(
        "Start Keystand: keystand start (and keep Chrome open)",
        `keystand get ${site}`,
      ),
    });
  }
  r = r ?? {};
  // mint_approval terminal (or Playwright with no extension to ask in): the helper made no key and asked for a yes.
  // `get --yes` is that yes given in advance: the user's, or their agent's for them when the user asked for this key
  // (decided 2026-12-20, docs/invariants.md "Human in the loop"); recorded as answered_by "flag", never as a person.
  // Without it, at a real TTY (never with --json) ask here, as before. Either way the same request goes once more.
  let answer: "terminal" | "flag" | null = null;
  if (st === 403 && r.kind === "needs-terminal") {
    if (o.yes === true) answer = "flag";
    else if (!quiet && Deno.stdin.isTerminal() && Deno.stdout.isTerminal()) {
      answer = (prompt(`Create a new ${site} key now? Type yes:`) ?? "").trim() === "yes" ? "terminal" : null;
    }
  }
  if (answer) {
    try {
      [st, r] = await withProgress(
        c,
        site,
        () => call(c.home, "POST", "/p4/get", { ...body, terminal_yes: true, answered_by: answer }, getWait.ms),
      );
    } catch (x) {
      if (isTimeout(x)) return await timedOut();
      if (!(x instanceof HelperDown)) throw x;
      [st, r] = [503, { error: "the helper stopped answering" }];
    }
    r = r ?? {};
  }
  noteTrace(r);
  // a run that stopped for the person (sign in, finish by hand) answers 200 with its errorInfo beside the result
  const info = r.errorInfo ?? r.result?.errorInfo ?? null;
  T.note({
    failedStep: info?.step,
    kind: info?.kind ?? r.kind ??
      (st === 504
        ? "timeout"
        : st === 404
        ? "no-recipe"
        : st === 403 && r.approved === false
        ? "needs-approval"
        : null),
  });
  if (st === 200 && r.result) return withEnvPath(r.result, body.env);
  let res: Obj = result("error", { site, error: String(r.error ?? st) });
  if (st === 409 || st === 504) {
    res = result("needs_human", { site, human: human(String(r.error ?? st), `keystand get ${site}`) });
  }
  // Keystand isn't set up here yet: the step is setup or pairing, never an approval (reason says which)
  if (st === 409 && (r.reason === "no_consent" || r.reason === "not_paired")) {
    res = result("needs_human", {
      site,
      human: human(
        String(r.error),
        r.reason === "no_consent" ? "keystand setup" : pairNext(Deno.build.os),
      ),
    });
    res.reason = r.reason;
  }
  // the Keystand extension's consent is older than its current text (automation-4): agree again in Chrome first
  if (st === 409 && r.reason === "consent_renew") {
    res = result("needs_human", {
      site,
      human: human(String(r.error), "click the Keystand icon in Chrome, Open setup, Allow automation"),
    });
    res.reason = r.reason;
  }
  if (st === 403 && r.approved === false) { // a new key waits for the human (mint_approval); nothing was made
    res = result("needs_human", {
      site,
      human: human(
        r.kind === "needs-terminal"
          ? `A new ${site} key needs a yes: ask the user, then run \`keystand get ${site} --yes\` (or they run ` +
            `\`keystand get ${site}\` at a terminal and type yes)`
          : `Approve the new ${site} key in the Keystand popup (Chrome toolbar) when asked, then run the same ` +
            `command again (or let agents make keys: keystand settings set mint_approval trusted)`,
        r.kind === "needs-terminal" ? `keystand get ${site} --yes` : `keystand get ${site}`,
      ),
    });
    res.error = String(r.error ?? st);
  }
  // a refusal before the run began (409: engine, browser or profile; 403 not approved; 400/404): nothing was pressed
  if ([400, 403, 404, 409].includes(st)) res.unstarted = true;
  if (st === 409 && r.profiles) res.profiles = r.profiles;
  if (r.kind === "blocked") Object.assign(res, { reason: "blocked", blocked: r.blocked ?? null }); // signed block list
  // adding the key by hand is the way out only when Keystand can't make it: the recipe is known broken (a step it
  // couldn't do, a create click with no key, the signed block list) or there is no recipe. A sign-in, a store that
  // timed out, an approval or a choice is fixed and rerun instead (the Windows run offered pasting for all of them).
  if (
    BROKEN_KINDS.has(String(r.errorInfo?.kind ?? "")) || r.kind === "blocked" ||
    (st === 404 && /^no recipe/.test(String(r.error ?? "")))
  ) byHandFits.add(res);
  res.hints = r.hints ?? [];
  if (!quiet) {
    for (const h of res.hints) {
      if (c.uiErr) wrap(c.uiErr, String(h), { first: "  " }).forEach((l) => c.err(l));
      else c.err(`keystand: ${h}`);
    }
  }
  return res;
}

/** The .env delivery's absolute path, in this command's output only (the ledger keeps a project id, never a path):
 * "your key is in its .env" says which .env. */
export function withEnvPath(res: Obj, envFile: string): Obj {
  for (const d of res?.delivered ?? []) if (d && d.store === "env" && !d.path) d.path = envFile;
  return res;
}

export async function cmdGet(c: Ctx, pos: string[], f: Flags, m: Multi): Promise<number> {
  const site = pos[0];
  if (!site) {
    throw new UsageError(
      "get <site> [--env F] [--var V] [--to T] [--new] [--perm p] [--scope k=v] [--label L|--id ID]",
    );
  }
  const asJson = !!f["--json"];
  const label = str(f, "--label"), kid = str(f, "--id");
  let P: string[] = [], S: perms.Scope = {};
  try {
    if (site !== "cloudflare") { // Cloudflare's own parser checks its --perm/--scope (account and zone ids are 32 hex)
      P = perms.parsePerms(m["--perm"]);
      S = perms.parseScope(m["--scope"]);
    }
    if (label !== null && kid !== null) throw new Error("give --label or --id, not both");
    if (kid !== null && f["--new"]) throw new Error("--id picks an existing key; it can't be combined with --new");
    if (label !== null && !labels.shapeOk(label)) {
      throw new Error(`invalid label ${pyRepr(label)}: letters, digits, . _ - (max 128 chars)`);
    }
    if (kid !== null && !labels.ID_REF_RE.test(kid)) {
      throw new Error(`invalid key id ${pyRepr(kid)}: 4-12 hex characters (keystand list)`);
    }
  } catch (x) {
    return emitGet(c, result("error", { site, error: (x as Error).message }), asJson);
  }
  let fl: Flow;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      return emitGet(c, result("error", { site, error: `~/.keystand/config.json: ${x.message}` }), asJson);
    }
    throw x;
  }
  try {
    // sites whose keys are minted through their own API from a master key (recipe apiMint): always two explicit steps,
    // `get <site> --creator` (make or check the master key) then `get <site> ...` (docs/cli.md, docs/stores.md)
    const apiGet = API_MINT_GETS[site];
    if (f["--creator"] && !apiGet) {
      return emitGet(
        c,
        result("error", {
          site,
          error: `--creator makes the master key of a site whose keys are minted through its own API (recipe ` +
            `apiMint); ${site} has none. Sites with one: ${Object.keys(API_MINT_GETS).join(", ")}`,
        }),
        asJson,
      );
    }
    if (apiGet) {
      await freshen({ command: "get", site }, c.places);
      return emitGet(c, await apiGet(c, fl, f, m, { label, keyId: kid, creator: !!f["--creator"] }), asJson);
    }
    if (!asJson) {
      const doing = `getting a ${site} key (checks the ledger first, then the browser; log in if Chrome asks)…`;
      if (c.uiErr) wrap(c.uiErr, `Getting a ${doing.slice("getting a ".length)}`).forEach((l) => c.err(l));
      else c.err(`keystand: ${doing}`);
    }
    const res = await requestGet(c, fl, site, {
      env: str(f, "--env") ?? ".env",
      var: str(f, "--var"),
      isNew: !!f["--new"],
      to: str(f, "--to"),
      perms: P,
      scope: S,
      label,
      keyId: kid,
      profile: profile(f),
      account: str(f, "--account"),
      // the yes for a new key when there is no popup to ask in: given for the user (docs/invariants.md)
      ...(f["--yes"] ? { yes: true } : {}),
    }, asJson);
    if (!asJson) await envNoticeOnce(c.home, res, fl.cfg.recovery());
    return emitGet(c, withByHand(res, site), asJson);
  } finally {
    closeFlow(fl);
  }
}

/** The first key that lands only in `.env` (no vault chosen: the default stores are `.env` and the recovery store)
 * says once, in the human text, what that means. Remembered in ~/.keystand/notices.json; `--json` never gets it. */
export const ENV_NOTICE = "Your key is in .env, which any agent can read. To use a vault instead: keystand init";
export function wantsEnvNotice(res: Obj, recovery: string | null): boolean {
  if (!["ok", "partial"].includes(res.status) || !res.key_id) return false;
  const stores = (res.delivered ?? []).map((d: Obj) => d.store);
  return stores.includes("env") && stores.every((s: string) => s === "env" || s === recovery);
}
async function envNoticeOnce(home: string, res: Obj, recovery: string | null): Promise<void> {
  if (!wantsEnvNotice(res, recovery)) return;
  const p = join(home, "notices.json");
  try {
    let seen: Obj = {};
    if (await fs.exists(p)) seen = JSON.parse(await fs.readText(p));
    if (seen.envDefault) return;
    await fs.writeAtomic0600(p, JSON.stringify({ ...seen, envDefault: new Date().toISOString() }) + "\n");
  } catch {
    return; // a notice is never worth failing a get over
  }
  res.notes = [...(res.notes ?? []), ENV_NOTICE];
}

/** Run error kinds (extension RunError) that say the recipe can't make this key now, whatever the person does in Chrome
 * (a step or reveal it couldn't do, a create click that changed nothing or answered nothing, a key that didn't fit). */
export const BROKEN_KINDS = new Set([
  "step-failed",
  "expect-missing",
  "bad-recipe",
  "no-recipe",
  "mint-no-effect",
  "no-key",
  "reveal-failed",
  "key-rejected",
  "key-refused",
  "page-timeout",
]);
/** get results (from requestGet) where adding the key by hand is the way out (see requestGet). */
const byHandFits = new WeakSet<Obj>();

/** A get that failed because Keystand can't make the key (a broken or blocked recipe, no recipe: `fits`) names both ways
 * for the human to add the key themselves: the popup paste box (safest) or `keystand add` in their own terminal. Not on
 * failures a rerun fixes (a sign-in, a store that timed out, an approval: safe_to_rerun), nor a choice between
 * candidates. The finish-by-hand result (action "manual", a run that stopped at or after the create click) already
 * says both. */
export const byHand = (site: string) =>
  `If Keystand can't get it, the human adds the key themselves: run \`keystand add ${site}\` in their own terminal ` +
  `(with the Keystand extension, \`keystand add ${site} --browser\` opens a paste box in its popup). ` +
  "Never paste a key into an AI chat.";

export function withByHand(res: Obj, site: string, fits = byHandFits.has(res)): Obj {
  if (!["needs_human", "error"].includes(res.status) || res.candidates?.length || res.action === "manual") return res;
  if (!fits || res.safe_to_rerun) return res;
  res.byHand = { popup: `keystand add ${site} --browser`, terminal: `keystand add ${site}` };
  res.notes = [
    ...(res.notes ?? []),
    byHand(site),
    `Next time, \`keystand plan ${site}\` (read-only) says what needs the human before a get starts.`,
  ];
  return res;
}

/** detectAccounts for the Cloudflare module: ask the helper to read the account id(s) from dash.cloudflare.com in
 * the creator's Chrome profile (its recorded profile, else its login). [] when the helper is down or found none. */
export function cloudflareDetector(c: Ctx, fallbackProfile: string | null = null) {
  return async (e: Obj): Promise<unknown> => {
    const login = typeof e.account === "string" && e.account.includes("@") ? e.account : null;
    const prof = typeof e.profile === "string" && e.profile ? e.profile : fallbackProfile;
    try {
      const [st, r] = await call(c.home, "POST", "/p4/cloudflare-accounts", {
        ...(prof ? { profile: prof } : {}),
        ...(login ? { account: login } : {}),
      }, 90_000);
      if (st !== 200) {
        if (r?.error) c.err(`keystand: couldn't read the Cloudflare account id from Chrome (${r.error})`);
        return [];
      }
      return Array.isArray(r?.accounts) ? r.accounts : [];
    } catch (x) {
      if (x instanceof HelperDown) return [];
      throw x;
    }
  };
}

/** `get <site>` for sites minted through their own API from a master key (recipe apiMint). Each takes `creator`:
 * step 1 (`--creator`) makes or checks the master key; without it, step 2 mints through the API. */
type ApiMintGet = (
  c: Ctx,
  fl: Flow,
  f: Flags,
  m: Multi,
  o: { label: string | null; keyId: string | null; creator: boolean },
) => Promise<Obj>;
/** The Cloudflare API module (src/helper/apimint/cloudflare.ts), when present. */
async function loadCloudflare(): Promise<any | null> {
  try {
    return await import("../helper/apimint/cloudflare.ts");
  } catch {
    return null;
  }
}
export const API_MINT_GETS: Record<string, ApiMintGet> = {
  cloudflare: async (c, fl, f, m, o) => await (await import("./port.ts")).cloudflareGet(c, fl, f, m, o),
};

// ---------------------------------------------------------------- revoke
/** A revoked key's 1Password item named in this project's .env.tpl (or another env file): where, names only. */
export async function staleOpRefs(e: Obj, dir = Deno.cwd()): Promise<string[]> {
  const items = (e.pointers ?? []).filter((p: Obj) => p?.store === "op").map((p: Obj) => String(p.loc ?? ""));
  if (!items.length) return [];
  try {
    const root = await projectRoot(dir);
    return (await findRefs(root, items)).map((x) =>
      `${x.file} in ${root} line ${x.line}` + (x.var ? ` (${x.var})` : "") + ` still points at 1Password item ` +
      `${x.item}, deleted with this key: edit line ${x.line}, or get a new key and run \`keystand init --apply-wiring\``
    );
  } catch (x) {
    if (x instanceof fs.FsDenied) return [];
    throw x;
  }
}

/** The seam a test replaces: the question put to a person at a terminal (a found key's revoke). */
export const revokeUi = { ask: (q: string): string | null => prompt(q) };

/** opts.confirmedAtTty: the caller (`revoke --site S --discovered`) already asked this person about this key at a real
 * terminal. Not reachable from the command line. */
/** The line `revoke --yes` prints before the run. Not on Playwright, which has no popup, except for a key `discover`
 * found: that one is only ever approved in the popup (or by a typed yes). Words only; the helper decides who asks. */
export async function revokePopupAdvice(home: string, cwd: string, e: Obj): Promise<string | null> {
  if (!isFoundKey(e) && await browserIsPlaywright(home, cwd)) return null;
  return "keystand: if Keystand asks, approve it in the Keystand popup (Chrome toolbar)";
}

export async function cmdRevoke(
  c: Ctx,
  pos: string[],
  f: Flags,
  opts: { confirmedAtTty?: boolean } = {},
): Promise<number> {
  const asJson = !!f["--json"];
  const ref = pos[0];
  if (!ref) throw new UsageError("revoke <id|prefix|label> --yes [--json]");
  const out = (status: string, o: Obj = {}) => {
    const { entry, action, reason, error, human: h, notes, candidates, ...extra } = o;
    const res = result(status as any, {
      action: action ?? "refused",
      site: entry?.site ?? null,
      entry,
      error,
      human: h ?? null,
      notes: notes ?? [],
      candidates: candidates ?? null,
    });
    Object.assign(res, { reason: reason ?? null, ...extra });
    return emit(c, res, asJson);
  };
  const entries = await withFlow(c, (fl) => fl.ledger.load());
  // a pending row (an interrupted mint): Keystand never stored its key; explained, nothing runs (labels.pendingAnswer)
  const pend = labels.pendingRow(entries, ref);
  if (pend) {
    const pa = labels.pendingAnswer(entries, pend, "revoke");
    return out("needs_human", {
      entry: pend,
      reason: pa.reason,
      error: pa.error,
      human: human(pa.human.say, pa.human.run),
      ...(pa.candidates.length ? { candidates: pa.candidates } : {}),
    });
  }
  const [e, why, hits] = where.resolve(entries, ref);
  if (!e) {
    if (hits.length > 1) {
      return out("needs_human", {
        reason: "ambiguous",
        error: why,
        candidates: hits.map(labels.candidate),
        human: human("Say which key to revoke (by its full id)", "keystand revoke <key_id> --yes"),
      });
    }
    return out("error", { reason: "not_found", error: why });
  }
  const name = `${e.label || e.id} on ${e.site}` + (e.account ? ` (${e.account})` : "");
  if (e.status === "revoked") {
    return out("ok", { entry: e, action: "revoked", already: true, notes: [`${name} was already revoked`] });
  }
  if (!f["--yes"] && typeof e.revokeUnsupported === "string" && e.revokeUnsupported) {
    // the recipe said so at the last check or revoke: no need to ask for a yes to hear that nothing can be revoked
    // (with --yes the helper decides from the recipe itself)
    return out("needs_human", { entry: e, reason: "revoke_unsupported", notes: [e.revokeUnsupported] });
  }
  if (!f["--yes"]) {
    if (asJson) {
      // a key Keystand didn't make: the card (name, the site's mask, last used, "apps will stop working") is what the
      // user says yes to for this one key, so the agent asking for them gets it word for word
      const card = isFoundKey(e) ? foundKeyCard(e) : null;
      return out("needs_human", {
        entry: e,
        reason: "needs_confirmation",
        error: "revoking can't be undone; it needs --yes",
        human: human(
          card
            ? `Ask the user whether to revoke this key Keystand didn't make: ${card.title}. ${card.detail}`
            : `Ask the user whether to revoke ${name} (${e.hint || "no hint"}); ` +
              "it can't be undone and anything still using it will break",
          `keystand revoke ${e.id} --yes --json`,
        ),
      });
    }
    c.err("keystand: revoking can't be undone; re-run with --yes");
    return 1;
  }
  if (e.apiMinted === "cloudflare" || e.derivedFrom) {
    const cf = await loadCloudflare();
    if (cf) {
      return await withFlow(
        c,
        async (fl) =>
          emit(c, await new cf.Cloudflare(fl).revoke(e, await Project.at(fl.cfg, { start: Deno.cwd() })), asJson),
      );
    }
  }
  // The helper never takes "a human is here" from the request: anything beyond --yes (a key Keystand didn't make,
  // in use, would break) needs a click in the Keystand popup, which the helper asks for itself.
  // A key `discover` found (Keystand never held it): a person at a real terminal says yes to this one key, after the
  // card (name, the site's mask, last used, "apps using it will stop working"). Decided by the maintainer 2026-12-17.
  // Never with --json or without a terminal: those take the popup path (the helper asks in the Keystand popup).
  let ttyYes = false;
  if (isFoundKey(e) && driverOf(f) === "human" && !asJson) {
    if (opts.confirmedAtTty) ttyYes = true;
    else {
      const card = foundKeyCard(e);
      c.out(card.title);
      c.out(`  ${card.detail}`);
      ttyYes = (revokeUi.ask("Type yes to revoke this key on the site: ") ?? "").trim() === "yes";
      if (!ttyYes) {
        return out("needs_human", {
          entry: e,
          reason: "declined",
          error: "nothing was revoked (you didn't type yes)",
        });
      }
    }
  }
  if (driverOf(f) === "human" && !ttyYes) {
    const advice = await revokePopupAdvice(c.home, Deno.cwd(), e);
    if (advice) c.err(advice);
  }
  let st: number, r: any;
  try {
    [st, r] = await call(
      c.home,
      "POST",
      "/p4/revoke",
      {
        id: e.id,
        cwd: Deno.cwd(),
        yes: true,
        ...namedProfile(f),
        ...(ttyYes ? { terminal_yes: true } : {}),
        ...(f["--sure"] ? { sure: true, sure_by: "flag" } : {}),
        // a real terminal on both streams, a human driver, no --json: only then does the helper hand over what a yes needs
        ...(!asJson && driverOf(f) === "human" && Deno.stdin.isTerminal() && Deno.stdout.isTerminal()
          ? { tty: true }
          : {}),
      },
      REVOKE_CALL_MS,
    );
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    return out("error", {
      entry: e,
      reason: "helper_down",
      error: "Keystand isn't running",
      human: human("Start Keystand: keystand start", `keystand revoke ${e.id} --yes`),
    });
  }
  r = r && typeof r === "object" ? r : {};
  // no extension to show a popup in (Playwright): the approval's yes. At a real terminal (no --json) it is asked here,
  // as before. With no terminal or with --json, the --yes this command already carries is that yes: the user's own
  // agent answers for them (decided 2026-12-20, docs/invariants.md "Human in the loop"), recorded as answered_by
  // "flag", never as a person. Either way the same request goes once more, never more.
  if (st === 200 && r.reason === "needs-terminal") {
    const atTty = !asJson && Deno.stdin.isTerminal() && Deno.stdout.isTerminal();
    const answer = atTty
      ? ((prompt(`Revoke ${name}? Anything still using it will stop working. Type yes:`) ?? "").trim() === "yes"
        ? "terminal"
        : null)
      : f["--yes"]
      ? "flag"
      : null;
    if (answer) {
      [st, r] = await call(
        c.home,
        "POST",
        "/p4/revoke",
        {
          id: e.id,
          cwd: Deno.cwd(),
          yes: true,
          ...namedProfile(f),
          terminal_yes: true,
          answered_by: answer,
          ...(f["--sure"] ? { sure: true, sure_by: "flag" } : {}),
        },
        REVOKE_CALL_MS,
      );
      r = r && typeof r === "object" ? r : {};
    }
  }
  // The one "are you sure" (docs/revoke-simple.md): only when the best row is a low-probability match, and nothing was
  // deleted. A person at a terminal answers it here; --sure answers it in advance; an agent or --json gets the command.
  if (
    st === 200 && r.reason === "confirm_match" && !asJson && driverOf(f) === "human" && Deno.stdin.isTerminal() &&
    Deno.stdout.isTerminal()
  ) {
    c.out(
      `The best match for this key on ${e.site} is a low-probability one (${
        (r.found?.tools ?? []).join(", ") || "no tool agreed"
      }).`,
    );
    if ((revokeUi.ask("Are you sure you want to revoke it? Type yes: ") ?? "").trim() === "yes") {
      [st, r] = await call(
        c.home,
        "POST",
        "/p4/revoke",
        { id: e.id, cwd: Deno.cwd(), yes: true, ...namedProfile(f), sure: true, sure_by: "person" },
        REVOKE_CALL_MS,
      );
      r = r && typeof r === "object" ? r : {};
    } else {
      return out("needs_human", { entry: e, reason: "declined", error: "nothing was revoked (you didn't type yes)" });
    }
  }
  noteTrace(r);
  if (st !== 200) {
    T.note({ kind: r.errorInfo?.kind ?? r.kind, failedStep: r.errorInfo?.step });
    return out("error", {
      entry: e,
      reason: { 504: "no_extension", 409: "engine" }[st as 504 | 409] ?? "site_failed",
      error: String(r.error ?? st),
      notes: [...(r.hints ?? []), "nothing was deleted locally"],
      ...(isRevokeWhy(r.why) ? { why: r.why } : {}),
    });
  }
  if (["ok", "partial"].includes(r.status)) r.notes = [...(r.notes ?? []), ...(await staleOpRefs(e))];
  // why it stopped, as one fixed code (src/core/revoke_why.ts): `why` in --json, a last line for a person
  if (!asJson && isRevokeWhy(r.why) && r.status !== "ok") r.notes = [...(r.notes ?? []), `reason code: ${r.why}`];
  return emit(c, r, asJson);
}

// ---------------------------------------------------------------- match
export async function cmdMatch(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (!pos[0]) throw new UsageError("match <id>");
  let st: number, r: any;
  try {
    [st, r] = await call(c.home, "POST", "/p4/match", { id: pos[0], cwd: Deno.cwd(), ...namedProfile(f) }, 200_000);
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    c.err("keystand: Keystand isn't running (keystand start)");
    return 1;
  }
  if (f["--json"]) {
    c.out(dumps(r ?? {}, { indent: 2 }));
    return st === 200 ? 0 : 1;
  }
  if (st !== 200) {
    c.err(`keystand: ${r?.error ?? st}`);
    return 1;
  }
  const d = r.data;
  c.out(
    `keystand: ${d.rows} rows; ${d.matchedBy} (${d.confidence})` + (d.row ? `: ${d.row.display ?? d.row.text}` : ""),
  );
  const fd = d.finder;
  if (fd?.action === "delete" || fd?.action === "ask") {
    c.out(
      `  finder: ${fd.action}; by ${fd.tools.join(", ")} (score ${Number(fd.score).toFixed(2)})` +
        (fd.action === "ask"
          ? ". A low-probability match: revoke asks once."
          : ". A clear match: revoke asks nothing."),
    );
  } else if (fd?.action === "tie") {
    c.out(`  finder: ${fd.candidates.length} rows match equally well; pick one with --pick`);
  } else if (fd) c.out("  finder: no row looks like this key");
  return 0;
}

// ---------------------------------------------------------------- sync
export async function cmdSync(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const asJson = !!f["--json"];
  let fl: Flow;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      return emit(c, result("error", { error: `~/.keystand/config.json: ${x.message}` }), asJson);
    }
    throw x;
  }
  try {
    let only: string | null = null;
    if (pos[0]) {
      const [e, prob, hits] = where.resolve(await fl.ledger.load(), pos[0]);
      if (!e) {
        return emit(
          c,
          result(hits.length > 1 ? "needs_human" : "error", {
            error: prob,
            candidates: hits.length > 1 ? hits.map(labels.candidate) : null,
          }),
          asJson,
        );
      }
      only = e.id;
    }
    // a copy may belong to the folder above (the mint's project root), or to one named with --repo (maybe gone)
    const alts = [
      ...(await Project.candidates(fl.cfg, Deno.cwd()).catch(() => [])),
      ...(str(f, "--repo") ? await Project.named(fl.cfg, str(f, "--repo")!).catch(() => []) : []),
    ];
    const res = await fl.sync(await Project.at(fl.cfg, { start: Deno.cwd() }), only, alts);
    if (!asJson && !res.delivered.length && !res.pending.length && !res.notes.length) {
      c.out("keystand: nothing pending");
      return 0;
    }
    return emit(c, res, asJson);
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- import
/** The value of VAR in an env file (last assignment wins), or null. In memory only. */
export async function envValue(path: string, varName: string): Promise<string | null> {
  fs.allow(dirname(path));
  const text = await fs.readText(path);
  const re = new RegExp(`^\\s*(export\\s+)?${varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=`);
  const vals = text.split(/\r\n|\n|\r/).filter((l) => re.test(l)).map((l) =>
    l.slice(l.indexOf("=") + 1).trim().replace(/^['"]+|['"]+$/g, "")
  );
  return vals.length ? vals[vals.length - 1] : null;
}

export async function cmdImport(c: Ctx, pos: string[], f: Flags, m: Multi): Promise<number> {
  const site = pos[0], varName = str(f, "--var");
  if (!site || !varName) {
    throw new UsageError("import <site> --var VAR [--env .env] [--label L] [--account A] [--perm p] [--scope k=v]");
  }
  const envPath = resolve(str(f, "--env") ?? ".env");
  let v: string | null;
  try {
    v = await envValue(envPath, varName);
  } catch {
    v = null;
  }
  if (v === null) {
    c.err(`keystand: ${varName} not found in ${envPath.slice(envPath.lastIndexOf("/") + 1)}`);
    return 1;
  }
  let res: Obj;
  try {
    const P = perms.parsePerms(m["--perm"]), S = perms.parseScope(m["--scope"]);
    const given = !!(m["--perm"]?.length || m["--scope"]?.length);
    res = await withFlow(c, (fl) =>
      fl.importKey(site, new Secret(v!), {
        start: Deno.cwd(),
        envFile: envPath,
        varName,
        label: str(f, "--label"),
        account: str(f, "--account"),
        prefix: str(f, "--prefix") ?? "",
        perms: given ? P : null,
        scope: given ? S : null,
      }));
  } catch (x) {
    if (!(x instanceof InvalidIdent || x instanceof ConfigError || x instanceof perms.PermsError)) throw x;
    res = result("error", { site, error: (x as Error).message });
  }
  v = null;
  return emit(c, res, false);
}

// ---------------------------------------------------------------- label
export async function cmdLabel(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const asJson = !!f["--json"];
  const [target, newLabel] = pos;
  if (!target || !newLabel) throw new UsageError("label <id|prefix> NEW");
  const out = (code: number, status: string, msg: string, extra: Obj = {}) => {
    if (asJson) c.out(dumps({ schema: "keystand.label/1", status, message: msg, ...extra }, { indent: 2 }));
    else {
      (code === 0 ? c.out : c.err)(`keystand: ${msg}`);
      for (const x of extra.candidates ?? []) c.err(`  ${describeCandidate(x)}`);
    }
    return code;
  };
  try {
    labels.check(newLabel);
  } catch (x) {
    return out(1, "error", (x as Error).message);
  }
  return await withFlow(c, async (fl) => {
    let ret: number | null = null;
    let done: Obj | null = null;
    await fl.ledger.edit((entries) => {
      const [e, prob, hits] = labels.resolveId(entries, target);
      if (prob || !e) {
        ret = out(hits.length > 1 ? 2 : 1, hits.length > 1 ? "ambiguous" : "error", prob ?? "not found", {
          candidates: hits.length > 1 ? hits.map(labels.candidate) : [],
        });
        return;
      }
      const old = e.label ?? null;
      if (old === newLabel) {
        ret = out(0, "ok", `${e.id} is already named ${old}`, {
          key_id: e.id,
          site: e.site ?? null,
          label: old,
          previous: old,
          siteLabel: labels.siteLabel(e),
        });
        return;
      }
      const other = labels.isLive(e)
        ? entries.find((x) =>
          labels.isLive(x) && x.site === e.site && x.label === newLabel && x.id !== e.id &&
          (x.account == null || e.account == null || x.account === e.account)
        )
        : null;
      if (other) {
        ret = out(
          2,
          "taken",
          `${newLabel} is already the name of live ${e.site} key ${other.id}; ` +
            "labels are unique per site and account (rename that one first)",
          { candidates: [labels.candidate(other)] },
        );
        return;
      }
      if (old && !("siteLabel" in e)) e.siteLabel = old;
      e.label = newLabel;
      e.labelAt = new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
      done = { e, old };
    });
    if (ret !== null) return ret;
    const { e, old } = done!;
    try { // docs/multi-machine.md: the new name and a history line go to every vault item that carries facts
      await fl.refreshFacts(e.id, { event: "label renamed", detail: facts.detail(old || "(none)", "->", newLabel) });
    } catch (x) {
      if (!(x instanceof StoreError || x instanceof InvalidIdent)) throw x;
    }
    const siteName = labels.siteLabel(e);
    const note = "ledger only" + (siteName !== newLabel ? `; on ${e.site} it is still called ${siteName}` : "");
    return out(0, "ok", `${e.id} renamed ${old || "(no label)"} -> ${newLabel} (${note})`, {
      key_id: e.id,
      site: e.site ?? null,
      label: newLabel,
      previous: old,
      siteLabel: siteName,
    });
  });
}

// ---------------------------------------------------------------- perms
function permsFields(e: Obj): Obj {
  const k = perms.known(e);
  return {
    perms: k ? (e.perms ?? null) : null,
    scope: k ? (e.scope ?? null) : null,
    permsSource: e.permsSource ?? null,
    permsAt: e.permsAt ?? null,
  };
}

export async function cmdPerms(c: Ctx, pos: string[], f: Flags, m: Multi): Promise<number> {
  const asJson = !!f["--json"];
  const known = str(f, "--known");
  if (known) {
    const cf = known === "cloudflare" ? await loadCloudflare() : null;
    if (!cf) {
      c.err(`keystand: no permission list for ${known} (only cloudflare has one)`);
      return 1;
    }
    const k = await withFlow(c, (fl) => new cf.Cloudflare(fl).known());
    c.out(asJson ? dumps(k, { indent: 2 }) : cf.knownText(k));
    return 0;
  }
  const target = pos[0];
  if (!target) {
    c.err("keystand: give a key id or site (or --known cloudflare)");
    return 1;
  }
  return await withFlow(c, async (fl) => {
    if (f["--verify"]) {
      const e = where.resolve(await fl.ledger.load(), target)[0];
      const cf = await loadCloudflare();
      if (!e || e.apiMinted !== "cloudflare" || !cf) {
        c.err("keystand: --verify needs the id of a key made through the Cloudflare API");
        return 1;
      }
      try {
        await new cf.Cloudflare(fl).refresh(e);
      } catch (x: any) {
        c.err(`keystand: ${x.message}`);
        return x.kind === "needs_human" ? 2 : 1;
      }
    }
    const entries = await fl.ledger.load();
    let hits: Obj[];
    if (/^[0-9a-f]{4,12}$/.test(target) && entries.some((x) => String(x.id ?? "").startsWith(target))) {
      hits = entries.filter((x) => String(x.id ?? "").startsWith(target));
    } else if (pyMatch(SITE_RE, target)) {
      hits = entries.filter((x) => x.site === target && ["active", "invalid"].includes(x.status));
    } else hits = [];
    if (!hits.length) {
      c.err(`keystand: no key or site ${pyRepr(target)} in the ledger (keystand list)`);
      return 1;
    }
    if (hits.length > 1) {
      const o = {
        schema: "keystand.perms/1",
        status: "ambiguous",
        target,
        keys: hits.map((x) => ({
          key_id: x.id,
          site: x.site ?? null,
          hint: x.hint ?? null,
          label: x.label ?? null,
          ...permsFields(x),
        })),
      };
      if (asJson) c.out(dumps(o, { indent: 2 }));
      else {
        c.err(`keystand: ${hits.length} keys match ${pyRepr(target)}; say which one (keystand perms <key_id> ...):`);
        for (const x of hits) {
          c.err(
            `  ${x.id}  ${String(x.site ?? "?").padEnd(10)} ${String(x.hint || "-").padEnd(24)} ${
              String(x.label || "-").padEnd(28)
            } [${perms.describe(x)}]`,
          );
        }
      }
      return 2;
    }
    let e = hits[0];
    const edit = typeof f["--set"] === "string" || m["--add"]?.length || m["--rm"]?.length || m["--scope"]?.length ||
      m["--unscope"]?.length;
    if (edit) {
      try {
        let [cur, scope] = perms.of(e);
        scope = { ...scope };
        let p = typeof f["--set"] === "string" ? perms.parsePerms([f["--set"] as string]) : cur;
        const add = perms.parsePerms(m["--add"]), rm = new Set(perms.parsePerms(m["--rm"]));
        p = [...new Set([...p, ...add])].filter((x) => !rm.has(x)).sort();
        for (const k of m["--unscope"] ?? []) for (const k2 of String(k).split(",")) delete scope[k2.trim()];
        Object.assign(scope, perms.parseScope(m["--scope"]));
        const fields: Obj = {};
        setOn(fields, p, scope, "user", new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"));
        e = await fl.ledger.update(e.id, (x) => Object.assign(x, fields));
      } catch (x) {
        if (!(x instanceof perms.PermsError)) throw x;
        c.err(`keystand: ${x.message}`);
        return 1;
      }
    }
    const o = {
      schema: "keystand.perms/1",
      status: "ok",
      key_id: e.id,
      site: e.site ?? null,
      hint: e.hint ?? null,
      ...permsFields(e),
    };
    if (asJson) {
      c.out(dumps(o, { indent: 2 }));
      return 0;
    }
    const [p, scope] = perms.of(e);
    c.out(`${e.id}  ${e.site}  ${e.hint || ""}` + (edit ? "  (updated)" : ""));
    if (!perms.known(e)) {
      c.out(`  perms: unknown (none recorded; set them: keystand perms ${e.id} --set p1,p2 --scope k=v)`);
      return 0;
    }
    c.out(`  perms: ${p.join(", ") || "(none)"}`);
    c.out(`  scope: ${Object.entries(scope).map(([k, v]) => `${k}=${v}`).join(", ") || "(none)"}`);
    c.out(`  recorded by: ${e.permsSource || "?"} ${e.permsAt || ""}`.trimEnd());
    c.out("  (what was recorded, not checked with the site)");
    return 0;
  });
}

// ---------------------------------------------------------------- stores
/** How many store CLIs are probed at once. All of them at once (30-odd CLIs, several heavy Node ones) starved each
 * other on a slow Mac until a probe hit its own timeout and a logged-in store read "not logged in (timeout)" (diff4
 * `stores --json`, fly's 15 s `auth whoami`, 1.1.5 and 1.1.6 gates). */
export const STORE_PROBES_AT_ONCE = 6;

export async function storeStatuses(fl: Flow, names?: string[]): Promise<[any, StoreStatus][]> {
  const list = names ?? Object.keys(STORES);
  const out: [any, StoreStatus][] = new Array(list.length);
  const probe = async (n: string): Promise<[any, StoreStatus]> => {
    const cls = STORES[n];
    try {
      const opts = fl.cfg.storeOpts(n);
      return [cls, await new cls(opts, { env: storeEnv(STORES), home: fl.home }).status()];
    } catch (x) {
      return [cls, new StoreStatus(false, false, `probe failed (${(x as Error)?.constructor?.name ?? "Error"})`)];
    }
  };
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await probe(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(STORE_PROBES_AT_ONCE, list.length) }, worker));
  return out;
}

export async function cmdStores(c: Ctx, f: Flags): Promise<number> {
  let fl: Flow;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      c.err(`keystand: ~/.keystand/config.json: ${x.message}`);
      return 1;
    }
    throw x;
  }
  try {
    const cfg = fl.cfg;
    const dflt: string[] = cfg.data.default || cfg.builtinDefault();
    const rows = (await storeStatuses(fl)).map(([cls, st]) => {
      const k = cls.caps;
      return {
        store: cls.storeName,
        title: cls.title,
        installed: st.installed,
        ready: st.ready,
        detail: st.detail,
        ...(cls.warning ? { warning: cls.warning } : {}),
        next: st.fix,
        mode: k.detect_only ? "detect-only" : k.write_only ? "write-only" : "read-write",
        verified_docs: cls.verifiedDocs,
        experimental: cls.experimental,
        label: storeLabel(cls.storeName),
        enabled: cfg.listed().has(cls.storeName) || dflt.includes(cls.storeName),
        default: dflt.includes(cls.storeName),
        recovery: cls.storeName === cfg.recovery(),
        consumes: cls.consumes,
      };
    });
    if (f["--json"]) {
      c.out(
        dumps({ schema: "keystand.stores/1", recovery: cfg.recovery(), default: dflt, stores: rows }, { indent: 2 }),
      );
      return 0;
    }
    if (c.ui) {
      for (const l of screens.stores(c.ui, rows, !!f["--all"])) c.out(l);
      return 0;
    }
    c.out(`${"STORE".padEnd(12)} ${"INSTALLED".padEnd(9)} ${"READY".padEnd(5)} ${"MODE".padEnd(11)} NEXT`);
    for (const r of rows) {
      const tags = (r.default ? " [default]" : "") + (r.recovery ? " [recovery]" : "") +
        (r.experimental ? " [experimental]" : "") + ` [${r.label}]`;
      const nxt = r.next || (r.consumes || (r.ready ? r.detail : "")) || "";
      c.out(
        `${r.store.padEnd(12)} ${(r.installed ? "yes" : "no").padEnd(9)} ${(r.ready ? "yes" : "no").padEnd(5)} ${
          r.mode.padEnd(11)
        } ${nxt}${tags}`,
      );
      if ((r as Obj).warning) c.out(`${"".padEnd(12)} ${(r as Obj).warning}`);
    }
    return 0;
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- where
async function ledgerRecipes(c: Ctx, entries: Obj[]): Promise<Obj> {
  const out: Obj = {};
  for (const s of new Set(entries.map((e) => e.site).filter((s) => typeof s === "string" && pyMatch(SITE_RE, s)))) {
    const [r] = await resolveRecipe(s, { ...c.places, warn: () => {} });
    if (r) out[s] = r;
  }
  return out;
}

async function repoRoot(path: string = Deno.cwd()): Promise<string | null> {
  const r = await projectRoot(path);
  return (await fs.exists(join(r, ".git"))) ? r : null;
}

/** Python where_scan_opts: config `where.paths` + --in, `where.exclude`, git history unless --no-git. */
function whereScanOpts(fl: Flow, f: Flags, m: Multi): { extra: string[]; exclude: string[]; git: boolean } {
  const w = (fl.cfg.data as Obj).where ?? {};
  return {
    extra: [...(w.paths ?? []), ...(m["--in"] ?? [])],
    exclude: [...(w.exclude ?? [])],
    git: !f["--no-git"],
  };
}

export async function cmdWhere(c: Ctx, pos: string[], f: Flags, m: Multi): Promise<number> {
  const asJson = !!f["--json"];
  return await withFlow(c, async (fl) => {
    const entries = await fl.ledger.load();
    const doScan = !f["--no-scan"];
    const so = whereScanOpts(fl, f, m);
    const target = pos[0] ?? null;
    const repoGiven = f["--repo"] !== undefined;
    if (f["--backfill"] && !target && !repoGiven) {
      const r = await where.backfill(fl as any);
      c.out(
        asJson
          ? dumps({ schema: "keystand.backfill/1", ...r }, { indent: 2 })
          : `keystand: fingerprints added: ${r.done}, not recoverable: ${r.failed}, skipped (revoked): ${r.skipped}` +
            (r.error ? ` (${r.error})` : ""),
      );
      return r.error ? 1 : 0;
    }
    if (!target && !repoGiven) {
      c.err("keystand: give a key id or label, or --repo [path]");
      return 1;
    }
    const recipes = await ledgerRecipes(c, entries);
    const arg = str(f, "--repo") ?? (repoGiven ? "." : null);
    if (!target) {
      const root = arg !== "." ? resolve(arg!) : ((await repoRoot()) ?? Deno.cwd());
      fs.allow(root);
      if (!(await fs.isDir(root))) {
        c.err(`keystand: ${arg} isn't a folder`);
        return 1;
      }
      await where.backfill(fl as any, entries.filter((e) => where.LIVE.includes(e.status)));
      const r = await where.whereRepo(fl as any, root, { recipes, scan: doScan, ...so });
      c.out(asJson ? dumps(r, { indent: 2 }) : where.textRepo(r).join("\n"));
      return 0;
    }
    const [e0, prob, hits] = where.resolve(entries, target);
    if (!e0) {
      if (asJson) {
        c.out(
          dumps({
            schema: where.SCHEMA,
            status: hits.length ? "ambiguous" : "not_found",
            error: prob,
            candidates: hits.map(labels.candidate),
          }, { indent: 2 }),
        );
      } else {
        c.err(`keystand: ${prob}`);
        for (const x of hits) c.err(`  ${describeCandidate(labels.candidate(x))}`);
      }
      return hits.length ? 2 : 1;
    }
    await where.backfill(fl as any, [e0]);
    const e = (await fl.ledger.get(e0.id)) ?? e0;
    const repo = arg ? (arg !== "." ? resolve(arg) : ((await repoRoot()) ?? Deno.cwd())) : null;
    if (repo) fs.allow(repo);
    const r: Obj = await where.whereKey(fl as any, e, { repo, recipes, scan: false } as any);
    if (doScan) {
      const scanRepo = repo ?? (await repoRoot());
      if (scanRepo) fs.allow(scanRepo);
      r.scan = await where.localScan(fl as any, [e], { repo: scanRepo, ...so });
    }
    r.pointers = (r.places ?? []).filter((p: Obj) => p.source === "ledger").map((p: Obj) => ({
      store: p.store,
      where: p.where ?? null,
      at: p.at ?? null,
    }));
    Object.assign(r, permsFields(e));
    if (asJson) {
      c.out(dumps(r, { indent: 2 }));
      return 0;
    }
    const lines = where.textKey(r);
    lines[0] += `  [${perms.describe(e)}]`;
    c.out(lines.join("\n"));
    return 0;
  });
}

// ---------------------------------------------------------------- rotate
function rotator(c: Ctx, fl: Flow, f: Flags, recipes: Obj): Rotator {
  const driver = driverOf(f);
  return new Rotator(fl, {
    recipes,
    // a regenerate-only site presses its button through Playwright or an engine-20 Keystand extension (the helper tells an
    // older extension to update, unstarted): nothing to refuse here
    regenerateReady: () => Promise.resolve(null),
    mint: async (old, label, mo) => {
      // The new key gets its own name on the site, decided here, before anything is made (labels.rotatedLabel). The
      // rotation puts the old key's label back on the ledger row (adoptNew keeps this name as siteLabel, which a
      // revoke finds the row by).
      const recipe = recipes[old.site] ?? (await resolveRecipe(old.site, { ...c.places, warn: () => {} }))[0];
      const lbl = labels.rotatedLabel(await fl.ledger.load(), old, Deno.cwd(), recipe);
      void label;
      const [p, s] = perms.known(old) ? perms.of(old) : [[], {}];
      if (old.apiMinted === "cloudflare") {
        const cf = await loadCloudflare();
        if (!cf) return result("error", { site: "cloudflare", error: "Cloudflare API module not available" });
        const cfo = old.cloudflare ?? {};
        const sv = cfo.accountId ? [`account=${cfo.accountId}`] : [];
        if (cfo.zoneId) sv.push(`zone=${cfo.zoneId}`);
        for (const k of ["bucket", "jurisdiction"]) if (old.scope?.[k]) sv.push(`${k}=${old.scope[k]}`);
        for (const x of cfo.ip ?? []) sv.push(`ip=${x}`);
        return await cf.runGet(fl, {
          perms: [...p],
          scope: sv,
          env: null,
          varName: old.var,
          isNew: true,
          to: fl.cfg.recovery(),
          label: lbl,
          hints: [cfo.creatorId ?? null], // the creator that made the old token (one per Cloudflare login)
        });
      }
      return await requestGet(c, fl, old.site, {
        env: join(Deno.cwd(), ".env"),
        var: old.var ?? null,
        isNew: true,
        to: fl.cfg.recovery(),
        perms: p,
        scope: s,
        label: lbl,
        profile: profile(f) ?? old.profile ?? null,
        ...(mo?.create ? { create: true } : {}),
      }, true);
    },
    revokeSite: async (e) => {
      // a one-key site's rotation (engine 12): the old key's row on the site only; the helper checks the ledger row is
      // this rotation's ("retiring", state "replacing") and leaves every store copy alone
      try {
        const [st, r] = await call(c.home, "POST", "/p4/revoke", {
          id: e.id,
          cwd: Deno.cwd(),
          yes: true,
          driver,
          replace: true,
          siteOnly: true,
          approve: false,
        }, REVOKE_CALL_MS);
        noteTrace(r);
        if (st === 200 && r && ["ok", "partial"].includes(r.status)) return r;
        return result(r?.status === "needs_human" ? "needs_human" : "error", {
          site: e.site,
          entry: e,
          error: String(r?.error ?? st),
          human: r?.human ?? null,
        });
      } catch (x) {
        if (!(x instanceof HelperDown)) throw x;
        return result("error", { site: e.site, entry: e, error: "Keystand isn't running (keystand start)" });
      }
    },
    check: async (e) => {
      if (e.apiMinted === "cloudflare") {
        const cf = await loadCloudflare();
        return cf ? (await new cf.Cloudflare(fl).checkEntry(e))[0] : null;
      }
      const recipe = recipes[e.site] ?? (await resolveRecipe(e.site, { ...c.places, warn: () => {} }))[0];
      if (!recipe?.check) return null;
      const s = await fl.readKey(e.id);
      // a two-part key is asked with both parts (the id part from a stored copy, for this call only)
      const parts = s && e.idPart ? await fl.partsFor(e) : null;
      return s
        ? await checkKeyUnlessBlocked(c.places, e.site, recipe, s.revealStr(), undefined, {
          ...checkCtxOf(e),
          ...(parts ? { parts } : {}),
        })
        : null;
    },
    revoke: async (e) => {
      if (e.apiMinted === "cloudflare") {
        const cf = await loadCloudflare();
        if (cf) return await new cf.Cloudflare(fl).revoke(e, await Project.at(fl.cfg, { start: Deno.cwd() }));
      }
      try {
        const [st, r] = await call(c.home, "POST", "/p4/revoke", {
          id: e.id,
          cwd: Deno.cwd(),
          yes: true,
          driver,
          finish: true,
          approve: false,
        }, REVOKE_CALL_MS);
        noteTrace(r);
        if (st === 200 && r && ["ok", "partial"].includes(r.status)) return r;
        return result(r?.status === "needs_human" ? "needs_human" : "error", {
          site: e.site,
          entry: e,
          error: String(r?.error ?? st),
          human: r?.human ?? null,
        });
      } catch (x) {
        if (!(x instanceof HelperDown)) throw x;
        return result("error", { site: e.site, entry: e, error: "Keystand isn't running (keystand start)" });
      }
    },
    lastUsed: async (e) => {
      if (e.apiMinted === "cloudflare" && e.cloudflare?.tokenId) {
        const cf = await loadCloudflare();
        if (!cf) return null;
        try {
          // rotation_last_used: no last_used_on from Cloudflare means "checked: never used" (0)
          const t = await (await new cf.Cloudflare(fl).creatorFor(e)).call(
            "GET",
            `/user/tokens/${e.cloudflare.tokenId}`,
            null,
            { ok404: true },
          );
          if (!t || typeof t !== "object") return null;
          const lu = Date.parse(String(t.last_used_on ?? ""));
          return Number.isFinite(lu) ? lu : 0;
        } catch {
          return null;
        }
      }
      // Phase 4: the site's own last-used column, recorded by `discover` (G4). Python: Cloudflare only.
      const lu = e.row?.lastUsed;
      if (!lu) return null;
      const at = typeof lu === "string" ? lu : lu.at;
      if (at === null) return 0;
      const t = Date.parse(at);
      return Number.isFinite(t) ? t : null;
    },
  });
}

export function emitRotate(c: Ctx, res: Obj, asJson: boolean): number {
  T.noteResult(res);
  if (asJson) {
    c.out(dumps(res, { indent: 2 }));
    return res.exit;
  }
  if (res.action === "finish") {
    if (!res.keys.length) c.out("keystand: no keys are retiring");
    for (const k of res.keys) {
      c.out(
        `keystand: ${k.key_id} (${k.label || k.site}): ${k.result}` + (k.why ? `: ${k.why}` : "") +
          (k.usage ? ` [last use: ${k.usage}]` : ""),
      );
      if (k.stale) c.out(`keystand:   stale copies of the old key to delete: ${Rotator.describeLeft(k.stale)}`);
      for (const x of k.rewired ?? []) c.out(`keystand:   ✓ ${describeRewired(x)}`);
      for (const x of k.after ?? []) c.err(`keystand:   then (${x.kind}): ${x.note}`);
    }
    return res.exit;
  }
  const heads: Obj = {
    "dry-run": "would rotate",
    rotated: "rotated",
    aborted: "rotation aborted",
    "nothing-to-resume": "nothing to resume",
  };
  c.out(
    `keystand: ${heads[res.action] ?? res.action} ${res.key_id} (${res.label || res.site})` +
      (res.new_key_id ? ` -> new key ${res.new_key_id} (${res.new_hint})` : ""),
  );
  const p = res.plan ?? {};
  for (const t of p.write ?? []) {
    c.out(
      `keystand:   ${res.action === "dry-run" ? "write" : "target"}: ${t.where || t.store} ${t.name} [${t.certainty}]`,
    );
  }
  for (const t of p.unconfirmed ?? []) {
    c.out(
      `keystand:   unconfirmed (left alone; --include-unconfirmed): ${t.where || t.store} ${t.name} [${t.certainty}]`,
    );
  }
  for (const t of p.unwritable ?? []) c.out(`keystand:   can't write: ${t.where || t.store} ${t.name} (${t.why})`);
  for (const m of p.manual ?? []) c.out(`keystand:   update by hand: ${m.path}:${m.line}` + (m.var ? ` ${m.var}` : ""));
  for (const x of res.notReady ?? []) {
    c.err(
      `keystand:   not ready: ${x.store}` + (x.name ? ` ${x.name}` : "") + (x.detail ? ` (${x.detail})` : "") +
        (x.fix ? ` -> ${x.fix}` : ""),
    );
  }
  for (const x of res.candidates ?? []) c.err(`keystand:   ${describeCandidate(x)}`);
  for (const d of res.written ?? []) c.out(`keystand:   ✓ ${d.to || d.store}`);
  for (const x of res.rewired ?? []) c.out(`keystand:   ${x.state === "planned" ? "edit" : "✓"} ${describeRewired(x)}`);
  for (const x of res.failed ?? []) c.err(`keystand:   ✗ ${x.store} ${x.name}: ${x.error}`);
  for (const x of res.after ?? []) {
    c.out(
      `keystand:   then (${x.kind}): ` + (x.command || x.note || "") + (x.redeployed ? " [done]" : "") +
        (x.redeploy_error ? ` [redeploy failed: ${x.redeploy_error}]` : ""),
    );
  }
  for (const n of res.notes ?? []) c.out(`keystand: ${n}`);
  if (res.error) c.err(`keystand: failed: ${res.error}`);
  const h = res.human;
  if (h) c.err(`keystand: needs a human: ${h.action}` + (h.then ? `\nkeystand: then: ${h.then}` : ""));
  return res.exit;
}

/** rotation states `rotate --resume` looks at (a one-key rotation adds replacing / creating / create-failed) */
const ROTATION_OPEN = ["minting", "writing", "replacing", "creating", "create-failed"];

const rank = (code: number) => ({ 0: 0, 2: 1, 3: 2, 1: 3 } as Record<number, number>)[code] ?? 3;

export async function cmdRotate(c: Ctx, pos: string[], f: Flags, m: Multi): Promise<number> {
  const asJson = !!f["--json"];
  let fl: Flow, grace: number | null = null;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
    if (typeof f["--grace"] === "string") grace = parseDuration(f["--grace"]);
  } catch (x) {
    if (x instanceof ConfigError || x instanceof Error) {
      c.err(`keystand: ${(x as Error).message}`);
      return 1;
    }
    throw x;
  }
  try {
    const entries = await fl.ledger.load();
    const rt = rotator(c, fl, f, await ledgerRecipes(c, entries));
    let only: string | null = null;
    const target = pos[0] ?? null;
    if ((f["--finish"] || f["--resume"]) && target) {
      const pool = entries.filter((x) =>
        f["--finish"] ? x.status === "retiring" : ROTATION_OPEN.includes(x.rotation?.state)
      );
      let [e, prob, hits] = where.resolve(pool, target);
      if (!e && hits.length <= 1) e = { id: "-" };
      if (!e) {
        return emitRotate(
          c,
          rt.result("needs_human", {
            action: "none",
            reason: "ambiguous",
            error: prob,
            candidates: hits.map(labels.candidate),
          }),
          asJson,
        );
      }
      only = e.id;
    }
    if (f["--finish"]) return emitRotate(c, await rt.finish(only, Deno.cwd()), asJson);
    if (f["--resume"]) {
      const rows = entries.filter((e) => ROTATION_OPEN.includes(e.rotation?.state) && (!only || e.id === only));
      if (!rows.length) {
        return emitRotate(
          c,
          rt.result("ok", { action: "nothing-to-resume", notes: ["no rotation to resume"] }),
          asJson,
        );
      }
      let worst = 0;
      for (const e of rows) {
        const code = emitRotate(
          c,
          await rt.resume(e, { cwd: Deno.cwd(), here: Deno.cwd(), redeploy: !!f["--redeploy"] }),
          asJson,
        );
        worst = Math.max(worst, code);
      }
      return worst;
    }
    let olds: Obj[];
    if (typeof f["--expiring"] === "string") {
      let within: number;
      try {
        within = parseDuration(f["--expiring"]);
      } catch (x) {
        c.err(`keystand: ${(x as Error).message}`);
        return 1;
      }
      const { expiring } = await import("../helper/rotate.ts");
      olds = expiring(entries, within);
      if (!olds.length) {
        if (asJson) c.out(JSON.stringify({ schema: "keystand.rotate/1", action: "expiring", status: "ok", keys: [] }));
        else c.out(`keystand: no active key expires within ${f["--expiring"]}`);
        return 0;
      }
    } else {
      if (!target) {
        c.err("keystand: give a key id or label, --expiring 14d, --finish or --resume");
        return 1;
      }
      const [e, prob, hits] = where.resolve(entries, target);
      if (!e) {
        c.err(`keystand: ${prob}`);
        return hits.length ? 2 : 1;
      }
      olds = [e];
    }
    const repoArg = str(f, "--repo");
    const repo = repoArg ? resolve(repoArg) : await repoRoot();
    if (repo) fs.allow(repo);
    let worst = 0;
    for (let old of olds) {
      // a one-key site revokes before it mints: a broken recipe of the user's own stops here, not after the revoke
      const own = await userRecipeProblem(String(old.site), c.places);
      if (own) {
        worst = emitRotate(c, rt.result("error", { old, action: "refused", reason: "recipe", error: own }), asJson);
        continue;
      }
      // §3.1: may it start? (agents need a popup approval for keys Keystand didn't make)
      // the driver is never taken on trust: keys Keystand didn't make always need the popup (as an agent would)
      let gate = rotateGate(old, { driver: "agent", yes: true, replaceOnly: !!f["--replace-only"] });
      // decision 2: --grace 0 from an agent needs a click in the popup too (the old key dies at finish right away)
      if (!gate && grace === 0 && !f["--dry-run"]) {
        gate = { allow: false, status: "needs_human", reason: "needs_approval", need: "approval", message: "grace 0" };
      }
      if (gate && gate.need === "approval") {
        let approved = false;
        try {
          const [st, r] = await call(c.home, "POST", "/p4/approve", {
            id: old.id,
            action: "rotate",
            cwd: Deno.cwd(), // the project's .keystand.json may tighten revoke_approval
          }, 200_000);
          approved = st === 200 && r?.approved === true;
        } catch { /* helper down: not approved */ }
        if (!approved) {
          worst = rank(worst) >= rank(2) ? worst : 2;
          emitRotate(
            c,
            rt.result("needs_human", {
              old,
              action: "refused",
              reason: gate.reason,
              key: keyFlags(old),
              human: human(gate.message + ": approve it in the Keystand popup", `keystand rotate ${old.id}`),
            }),
            asJson,
          );
          continue;
        }
      } else if (gate) {
        const code = emitRotate(
          c,
          rt.result("needs_human", {
            old,
            action: "refused",
            reason: gate.reason,
            key: keyFlags(old),
            human: human(gate.message),
          }),
          asJson,
        );
        worst = rank(code) > rank(worst) ? code : worst;
        continue;
      }
      await where.backfill(fl as any, [old]);
      old = (await fl.ledger.get(old.id)) ?? old;
      let hits: Obj[] = [];
      if (!f["--no-scan"]) {
        hits = (await where.localScan(fl as any, [old], { repo, ...whereScanOpts(fl, f, m) })).hits as any;
      }
      const res = await rt.rotate(old, {
        grace,
        includeUnconfirmed: !!f["--include-unconfirmed"],
        dryRun: !!f["--dry-run"],
        repo,
        scanHits: hits,
        redeploy: !!f["--redeploy"],
        here: Deno.cwd(),
      });
      const code = emitRotate(c, res, asJson);
      worst = rank(code) > rank(worst) ? code : worst;
    }
    return worst;
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- ledger (SQLite <-> JSON)
export async function cmdLedger(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const sub = pos[0] ?? "status";
  const show = (o: unknown) => c.out(f["--json"] ? dumps(o, { indent: 2 }) : dumps(o, { indent: 2 }));
  if (sub === "status") show({ schema: "keystand.ledger/1", ...(await ledgerStatus(c.home)) });
  else if (sub === "export") show({ schema: "keystand.ledger/1", action: "export", ...(await exportJson(c.home)) });
  else if (sub === "import") {
    show({
      schema: "keystand.ledger/1",
      action: "import",
      ...((await importJson(c.home)) ?? { imported: 0, kept: 0 }),
    });
  } else throw new UsageError("ledger status | export | import");
  return 0;
}

// ---------------------------------------------------------------- several machines (docs/multi-machine.md)
/** Keys known only from vault facts (not in this ledger), for `list`: null when no vault that carries facts is
 * configured. No value is read. */
export async function vaultListRows(home: string): Promise<{ rows: Obj[]; errors: Obj[] } | null> {
  let fl: Flow;
  try {
    fl = await flowFor(home, { cwd: Deno.cwd() });
  } catch (x) {
    if (x instanceof ConfigError) return null;
    throw x;
  }
  try {
    if (!multi.vaultSources(fl).length) return null;
    const [found, errors] = await multi.vaultKeys(fl);
    return { rows: found.map(multi.listRow), errors };
  } catch (x) {
    if (x instanceof StoreError || x instanceof InvalidIdent) return null;
    throw x;
  } finally {
    closeFlow(fl);
  }
}

/** `keystand adopt --from <store>`: ledger rows from a vault's key facts (no row identity). */
export async function cmdAdopt(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const name = str(f, "--from") ?? pos[0];
  if (!name) throw new UsageError("adopt --from <store> [--json]");
  if (!(name in STORES)) {
    c.err(`keystand: unknown store ${name}`);
    return 1;
  }
  let fl: Flow;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      c.err(`keystand: ~/.keystand/config.json: ${x.message}`);
      return 1;
    }
    throw x;
  }
  let res: Obj;
  try {
    res = await multi.adoptFrom(
      fl,
      name,
      async (s) =>
        pyMatch(SITE_RE, s) ? recipePrefix((await resolveRecipe(s, { ...c.places, warn: () => {} }))[0]) : "",
    );
  } finally {
    closeFlow(fl);
  }
  if (f["--json"]) c.out(dumps(res, { indent: 2 }));
  else {
    if (res.error) c.err(`keystand: ${res.error}`);
    for (const k of res.adopted) {
      c.out(
        `keystand: adopted ${k.key_id}  ${k.site}  ${k.label || "(no label)"}` + (k.account ? `  (${k.account})` : "") +
          (k.madeOn ? `  made on ${k.madeOn}` : ""),
      );
    }
    for (const k of res.skipped) c.err(`keystand: skipped ${k.key_id} (${k.site}): ${k.why}`);
    for (const x of res.errors) c.err(`keystand: ${x.store}: ${x.message}`);
    if (!res.adopted.length && !res.error) c.out(`keystand: nothing new to adopt from ${name}`);
    for (const n of res.notes ?? []) c.out(`keystand: ${n}`);
  }
  return ({ ok: 0, partial: 3 } as Obj)[res.status] ?? 1;
}

/** `keystand facts export <file>` / `facts import <file>`: key facts and history only, for machines without a shared
 * vault. Never values, hints, hashes, paths or row identity. */
export async function cmdFacts(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const [sub, file] = pos;
  if (!["export", "import"].includes(sub) || !file) throw new UsageError("facts export <file> | facts import <file>");
  const asJson = !!f["--json"];
  if (sub === "export") {
    let n: number;
    try {
      n = await withFlow(c, async (fl) => {
        const data = multi.exportFacts(await fl.ledger.load(), fl.cfg.machineLabel());
        await multi.writeExport(file, data);
        return data.keys.length;
      });
    } catch (x) {
      c.err(`keystand: couldn't write the export: ${(x as Error)?.message ?? x}`);
      return 1;
    }
    c.out(
      asJson
        ? dumps({ schema: "keystand.facts/1", action: "export", keys: n }, { indent: 2 })
        : `keystand: exported ${n} key(s): facts and history only (0600; no values)`,
    );
    return 0;
  }
  let res: Obj;
  try {
    const data = await multi.readExport(file);
    res = await withFlow(c, (fl) => multi.importFacts(fl, data));
  } catch (x) {
    c.err(`keystand: couldn't import: ${(x as Error).message}`);
    return 1;
  }
  if (asJson) c.out(dumps({ schema: "keystand.facts/1", action: "import", ...res }, { indent: 2 }));
  else {
    c.out(
      `keystand: imported ${res.imported.length} key(s) as \`elsewhere\` (listed only; never used, checked or ` +
        `revoked here), added history to ${res.merged.length}, skipped ${res.skipped.length}`,
    );
  }
  return 0;
}

export const _unused = { StoreError };
