// keystand's helper: an HTTP server on 127.0.0.1:8798 (JobBox, /next /ack /result /health /recipes /profiles,
// feed pull, recipe resolution, profile routing, check, canary and probe jobs, gets, revokes) and the hardened drive
// surface:
//
//   - every extension call (/next /ack /result) carries the pairing token (X-Keystand-Token) the human confirmed
//     with `keystand pair <code>`; every CLI call carries the per-install CLI token (~/.keystand/next/cli.token,
//     0600). Anything else that reaches 127.0.0.1 gets 401 (403 for web origins, foreign Host, no X-Keystand: 1).
//   - drive commands (open/snapshot/look/click/fill/rows/info) run only inside a session bound to one site's
//     domains (registry first); open is https-only and never a sensitive or sign-in host; fill values follow the
//     recipe-lint fill rules; snapshots hide every input value except what Keystand typed from a template in this
//     session; there is no screenshot route (only the human-only /debug/screenshot, refused while a run is past
//     its mint click). The extension re-checks open, fill and the tab's domain itself.
//
// Nothing here writes profiles.json (manual and authoritative: only `keystand profiles set|unset` does); sites.json
// (what each Chrome profile is signed in to) is learned here: a poll, a probe, a canary, a mint, a revoke. `check`
// writes validity to the ledger under its flock.
import { MULTI_TENANT } from "../core/pyurl.ts";
import * as fs from "../core/fs.ts";
import { isAbsolute, join } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { maskDeep, pyMatch, SITE_RE, siteKeyMasker } from "../core/patterns.ts";
import { ENGINE, listRecipes, type Places, resolveRecipe } from "../core/resolve.ts";
import { mintGateMessage, mintLikeClick } from "../core/mintgate.ts";
import { jobMinEngine, revokeUnsupportedOf } from "./sitekeys.ts";
import { recipeMinEngine } from "../core/feed.ts";
import * as sites from "../core/siteprofiles.ts";
import { readDefaultProfile } from "../core/defaultprofile.ts";
import { jobPolicy } from "./policy.ts";
import { ledgerFor } from "../core/db.ts";
import * as labels from "../core/labels.ts";
import { fillProblem, renderFill } from "../core/fillrules.ts";
import { loginOnlyHost, sensitiveHost } from "../core/sensitive.ts";
import { isV2 } from "../core/recipe/types.ts";
import { v1ToV2, v2ToV1 } from "../core/recipe/convert.ts";
import type { Registry } from "../core/recipe/lint_v2.ts";
import type { Obj } from "../core/recipe/lint_v1.ts";
import { NEXT_PORT } from "../permissions.ts";
import { type CheckCtx, checkCtxOf, checkHostBaked, checkJobRecipe, checkKey, type Verdict } from "./check.ts";
import { checkUsesPart } from "../core/recipe/parts.ts";
import { readRecovery } from "./recovery.ts";
import { pullFeed, type PullResult } from "./feedpull.ts";
import { renderScope, scopeMissingError } from "../core/scope.ts";
import { sanitizePage } from "../learn/hooks.ts";
import { agentDeep } from "../core/injection.ts";
import { runErrorText } from "./runerror.ts";
import type { LearnState, RefInfo } from "../learn/learn.ts";
import * as p3 from "./phase3.ts";
import * as p4 from "./phase4.ts";
import { manualRoute } from "./manual.ts";
import { autonomyOf, consentRenewGap, consentRow, readConsents, recordConsent, terminalConsent } from "./consent.ts";
import * as facts from "../core/facts.ts";
import * as multi from "./multi.ts";
import * as drive from "./drive.ts";
import * as ext from "./extstate.ts";
import {
  loginAnswer,
  SENDER_RE,
  senderFitsSite,
  SIGNIN_DRIVE_ROUTES,
  SIGNIN_FILLS,
  signInOf,
  signinResult,
} from "./signindrive.ts";
import { deny } from "../core/policy.ts";
import { saveBrowser } from "../core/telemetry.ts";
import { cleanTrace } from "../core/telemetry_schema.ts";
import { VERSION } from "../generated/build_info.ts";
import { AUDIO_FILE, AUDIO_MAX, looksLikeMp3, readTour, TOUR_DIR } from "../core/tour.ts";
import { cleanEngine, cleanExtVersion } from "../core/update.ts";
import { localVersionReport } from "./versions.ts";
import { activeBlocklist, blockedBody, type BlockEntry, matchBlock } from "../core/blocklist.ts";
import { devCopy, extUpdateHow } from "../cli/chromes.ts";

/** Header names, newest first: X-Keystand<suffix>, else the Keyrack-era X-Keyrack<suffix>, else the KeyGal-era
 * X-KeyGal<suffix> (an extension or CLI from before the rename). The first one present wins. */
export const HEADER_PREFIXES = ["X-Keystand", "X-Keyrack", "X-KeyGal"] as const;
export function hdr(req: Request, suffix: string): string | null {
  for (const p of HEADER_PREFIXES) {
    const v = req.headers.get(p + suffix);
    if (v !== null) return v;
  }
  return null;
}

/** Most keepalive sockets open at once (one per Chrome profile is normal). */
const MAX_SOCKETS = 8;

export const ENGINE_NEXT = 6; // the extension engine keystand needs (native v2 replay, refs, pairing)
export const SESSION_SECONDS = 30 * 60;
export const PAIR_SECONDS = 10 * 60;
const MAX_PENDING = 8;
export const GMAIL_CODE_REMOVED =
  "Keystand doesn't hand emailed codes to callers. On a site's sign-in page, `keystand signin --route email` reads the code and types it itself.";
export const STRIKE_GAP_MS = p4.STRIKE_GAP_MS;

export interface HelperOpts {
  home: string; // ~/.keystand
  places: Places;
  registry: Registry | null;
  repo: string | null;
  port?: number; // 0 = any free port (tests)
  pollSeconds?: number; // /next long-poll
  ackSeconds?: number;
  jobSeconds?: number; // how long a drive command waits for the extension
  fetchFn?: typeof fetch; // check endpoints and feed (tests)
  pwSpawn?: import("./pwjob.ts").Spawn; // starts the Playwright runner (tests run it in-process)
  sleep?: (ms: number) => Promise<void>; // the waits between an expiry's proof checks (tests)
  trusted?: Record<string, string>; // feed keys (tests)
  feedEverySeconds?: number | null; // null = no background pulls (tests)
  approvalSeconds?: number; // how long a popup approval waits (default 120)
  /** Tests only: skip the once-per-site question before a drive session on a supported site. */
  askKnownSites?: boolean;
  log?: (m: string) => void;
}

export interface Session {
  id: string;
  site: string;
  domains: string[];
  addedDomains?: string[]; // --domains hosts added to a known site's for this session only (a redirect host)
  loginPatterns: string[];
  signIn?: Obj; // the recipe's signIn ({sso, emailCode}): which SSO counts as sign-in, the emailed-code sender
  label: string;
  /** The Chrome profile this session runs in, chosen once at `session start` and never re-routed: every drive command
   * in the session goes to it (null only when no extension was connected at start). */
  profile?: string | null;
  typed: string[]; // values Keystand typed from a template in this session (snapshot showValues)
  expires: number;
  learn?: LearnState; // Phase 3: a learning session records every successful action as a v2 step
  snap?: { epoch: string | null; url: string | null; refs: Record<string, RefInfo>; signin?: boolean }; // last snapshot's refs
  hostile?: string | null; // prompt-injection §5.2: hidden text addressed the agent (sticky); mint/finish need the popup
  mintAt?: number; // when this session's approved `click <ref> --mint` ran (readkey needs it; one key per mint)
  mintApproval?: string | null; // the mint_approval mode that approved that click without a person ("trusted")
  signinEvents?: Obj[];
  /** The folder the session was started in: its .keystand.json applies for the whole session, whatever a later call says. */
  cwd?: string | null;
  /** The site's own key regex (patterns/<site>.json via keyRegexFor): every string of agent-facing drive and learn
   * output that fully matches it is masked, however short (core/patterns.ts siteKeyMasker). Null: none known. */
  keyMask?: string | null;
}

interface Job {
  id: string;
  cmd: string;
  site?: string;
  profile?: string | null;
  minEngine: number;
  args: Obj;
  deadlineMs?: number; // how long the helper waits for the answer: the extension's watchdog is this plus a grace
}

interface Pending {
  extension: string; // the asking extension's id, from its Origin
  hash: string;
  profile: string;
  at: number;
  engine: number;
  version: string;
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const randomHex = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256(s: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
}
const tup = (status: number, body: Obj): [number, Obj] => [status, body];
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const multiTenantRoot = (d: string) => MULTI_TENANT.some((m) => d === m || d.endsWith("." + m));
export const tokenPath = (home: string) => join(home, "next", "cli.token");
const pairingsPath = (home: string) => join(home, "next", "pairings.json");

/** The CLI token: created by the helper on first start (0600), read by the CLI. */
export async function ensureCliToken(home: string): Promise<string> {
  const p = tokenPath(home);
  if (await fs.exists(p)) {
    const t = (await fs.readText(p)).trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  }
  await fs.mkdirp(join(home, "next"), 0o700);
  const t = randomHex(32);
  await fs.writeAtomic0600(p, t + "\n");
  return t;
}

export class JobBox {
  items: Job[] = [];
  private waiters: (() => void)[] = [];
  put(j: Job) {
    this.items.push(j);
    for (const w of this.waiters.splice(0)) w();
  }
  async get(profile: string, engine: number, timeoutMs: number): Promise<Job | null> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const i = this.items.findIndex((j) => (!j.profile || j.profile === profile) && j.minEngine <= engine);
      if (i >= 0) return this.items.splice(i, 1)[0];
      const left = end - Date.now();
      if (left <= 0) return null;
      await new Promise<void>((res) => {
        const t = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== wake);
          res();
        }, left);
        const wake = () => {
          clearTimeout(t);
          res();
        };
        this.waiters.push(wake);
      });
    }
  }
}

export class Helper {
  readonly jobs = new JobBox();
  readonly workers = new Map<string, number>(); // profile -> last poll (ms)
  readonly engines = new Map<string, number>();
  readonly versions = new Map<string, string>();
  readonly doing = new Map<string, ext.Doing>(); // profile -> the job handed out and not yet heard back from
  readonly pulses = new Map<string, ext.Pulse>(); // profile -> the extension's last pulse on the keepalive socket
  private socketOf = new Map<string, WebSocket>(); // profile -> its open keepalive socket
  private escalations = new Map<string, ext.Escalation>(); // profile -> where a stuck job's recovery stands
  readonly waiting = new Map<string, (b: Obj) => void>();
  readonly unacked = new Map<string, [Job, number]>();
  readonly sessions = new Map<string, Session>();
  readonly heals = new Map<string, p3.PendingHeal>(); // site -> the heal request waiting for the agent's ref
  current: string | null = null; // the session drive commands use when none is named
  pending = new Map<string, Pending>(); // pairing code -> request
  private sockets = new Set<WebSocket>(); // open keepalive sockets (GET /ws)
  paired: { hash: string; extension?: string; profile: string; at: string; engine: number; version: string }[] = [];
  cliToken = "";
  inflightMint = 0; // jobs at or past a mint click (none in Phase 2; the debug screenshot checks it)
  lastFeed: PullResult | null = null;
  server: Deno.HttpServer | null = null;
  port = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  readonly o: Required<Pick<HelperOpts, "pollSeconds" | "ackSeconds" | "jobSeconds">> & HelperOpts;

  constructor(o: HelperOpts) {
    this.o = { pollSeconds: 25, ackSeconds: 5, jobSeconds: 90, ...o };
  }

  log(m: string) {
    (this.o.log ?? ((x: string) => console.error(x)))(`keystand: ${m}`);
  }

  async start(): Promise<this> {
    fs.allow(this.o.home);
    this.cliToken = await ensureCliToken(this.o.home);
    await this.loadPairings();
    const port = this.o.port ?? NEXT_PORT;
    await new Promise<void>((res) => {
      this.server = Deno.serve({
        hostname: "127.0.0.1",
        port,
        onListen: (a) => {
          this.port = (a as Deno.NetAddr).port;
          res();
        },
      }, (req) =>
        this.handle(req).catch((e) => {
          this.log(`error: ${(e as Error).message}`);
          return json(500, { error: "internal error" });
        }));
    });
    this.timers.push(setInterval(() => this.requeue(), 1000));
    this.timers.push(setInterval(() => this.superviseExtensions(), 5000));
    if (this.o.feedEverySeconds !== null) {
      const pull = async () => {
        this.lastFeed = await pullFeed(this.o.places.feedDir, { fetchFn: this.o.fetchFn, trusted: this.o.trusted });
        if (!["current", "disabled"].includes(this.lastFeed.status)) {
          this.log(`feed ${this.lastFeed.status}${this.lastFeed.error ? `: ${this.lastFeed.error}` : ""}`);
        }
      };
      pull();
      this.timers.push(setInterval(pull, (this.o.feedEverySeconds ?? 3600) * 1000));
    }
    return this;
  }

  async stop() {
    for (const t of this.timers) clearInterval(t);
    for (const [, w] of this.waiting) w({ error: "helper stopped" });
    for (const ws of this.sockets) {
      try {
        ws.close(1001, "helper stopped");
      } catch { /* closed */ }
    }
    await this.server?.shutdown();
  }

  // ---------- pairing ----------
  private async loadPairings() {
    try {
      const d = JSON.parse(await fs.readText(pairingsPath(this.o.home)));
      this.paired = Array.isArray(d.paired) ? d.paired.filter((p: Obj) => /^[0-9a-f]{64}$/.test(p?.hash)) : [];
    } catch {
      this.paired = [];
    }
  }
  private async savePairings() {
    await fs.mkdirp(join(this.o.home, "next"), 0o700);
    await fs.writeAtomic0600(
      pairingsPath(this.o.home),
      JSON.stringify({ schema: "keystand.pairings/1", paired: this.paired }, null, 2) + "\n",
    );
  }
  private prunePending() {
    const now = Date.now();
    for (const [c, p] of this.pending) if (now - p.at > PAIR_SECONDS * 1000) this.pending.delete(c);
  }

  // ---------- jobs ----------
  connected(): string[] {
    const profiles = new Set([...this.workers.keys(), ...this.pulses.keys()]);
    return [...profiles].filter((p) => this.view(p).state !== "offline").sort();
  }

  /** One profile's extension state from the facts (docs/job-supervision.md); forgets a note the facts overrule. */
  view(profile: string, now = Date.now()): ext.ExtView {
    const v = ext.extView(now, this.workers.get(profile), this.pulses.get(profile), this.doing.get(profile));
    if (v.clearDoing) this.doing.delete(profile);
    return v;
  }

  /** Tell a profile's extension something over its keepalive socket (abort, reload). False when there is no open socket, or
   * when the extension has not shown it understands control messages (an older one would ignore them in silence, and the
   * caller would think it was delivered): the caller then falls back to a job, or says it could not. */
  sendToExtension(profile: string, msg: Obj): boolean {
    const sock = this.socketOf.get(profile);
    if (!sock || sock.readyState !== 1 || !this.pulses.get(profile)?.controllable) return false;
    try {
      sock.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** Every few seconds: a job stuck past every deadline is aborted, then (30 s later) the extension is reloaded, then the
   * human is told. Nothing here waits on the extension's job loop: the socket reaches the service worker directly. */
  private superviseExtensions() {
    for (const p of new Set([...this.workers.keys(), ...this.pulses.keys(), ...this.escalations.keys()])) {
      const v = this.view(p);
      const { esc, step } = ext.escalate(this.escalations.get(p), v.state, Date.now());
      if (esc) this.escalations.set(p, esc);
      else this.escalations.delete(p);
      if (step === "abort" && v.job) {
        const sent = this.sendToExtension(p, { t: "abort", job: v.job.id, why: "the job ran past every deadline" });
        this.log(
          `${p}: ${v.job.cmd} ${v.job.site ?? ""} stuck for ${v.busyFor} s; abort ${
            sent ? "sent" : "NOT sent (no socket)"
          }`,
        );
      } else if (step === "reload") {
        const sent = this.sendToExtension(p, { t: "reload" });
        this.log(`${p}: the abort did not free the extension; reload ${sent ? "sent" : "NOT sent (no socket)"}`);
      } else if (step === "give-up") {
        this.log(`${p}: still stuck after a reload: restart Chrome (or keystand unstick)`);
      }
    }
  }

  /** `keystand unstick`: cancel the profile's STUCK job (past every deadline); if the extension stays busy, reload it.
   * A job that is merely busy is left alone unless `force` (a healthy job is someone's work in progress). */
  async unstick(profile: string, force = false): Promise<Obj> {
    const wait = async (ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (this.view(profile).state === "idle") return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return this.view(profile).state === "idle";
    };
    const v = this.view(profile);
    if (v.state === "idle" || v.state === "offline") return { profile, was: v.state, action: "none" };
    if (v.state === "busy" && !force) {
      return { profile, was: "busy", job: v.job?.cmd ?? null, busyFor: v.busyFor, action: "busy" };
    }
    if (v.job && this.sendToExtension(profile, { t: "abort", job: v.job.id, why: "cancelled with keystand unstick" })) {
      if (await wait(8_000)) return { profile, was: v.state, job: v.job.cmd, action: "aborted" };
    }
    if (this.sendToExtension(profile, { t: "reload" })) {
      await new Promise((r) => setTimeout(r, 2_000));
      if (await wait(25_000)) return { profile, was: v.state, job: v.job?.cmd ?? null, action: "reloaded" };
      return { profile, was: v.state, action: "failed", hint: "the extension did not come back: restart Chrome" };
    }
    return { profile, was: v.state, action: "failed", hint: "no keepalive socket to the extension: restart Chrome" };
  }

  /** The paired extension agreed only to an older consent text (before automation-4, 2026-12-21): say so instead of
   * waiting for a job it will never take (consent.ts consentRenewGap). */
  consentRenew(target: string | null) {
    return consentRenewGap(this.o.home, this.paired.map((p) => p.profile), this.connected(), target);
  }

  /** engine_error in keystand-py: refuse a job the extension that would run it is too old for (null = fine;
   * nobody connected yet: the job waits and JobBox filters by engine). */
  engineError(target: string | null, need: number): string | null {
    const who = target ? target : this.connected()[0];
    if (!who) return null;
    const have = this.engines.get(who) ?? 1;
    if (have < need) {
      return `this recipe needs Keystand engine ${need}, but the Keystand extension in ${who} has engine ${have}: ` +
        extUpdateHow(this.devExtension(who));
    }
    return null;
  }

  /** The block-list entry that switches off this site / the job's recipe / its url, or null. Fast when the list is
   * empty (no recipe is resolved then). */
  async blockedFor(site: string | null | undefined, args: Obj = {}): Promise<BlockEntry | null> {
    const list = await activeBlocklist(this.o.places, this.o.trusted);
    if (!list.entries.length) return null;
    let hash: string | null = null;
    let resolved: Obj | null = null;
    const hosts: string[] = [];
    if (typeof site === "string" && pyMatch(SITE_RE, site)) {
      const [r, m] = await resolveRecipe(site, { ...this.o.places, warn: () => {} });
      resolved = r;
      hash = m?.hash ?? null;
    }
    for (const u of [args.url, args.startUrl]) {
      try {
        if (typeof u === "string") hosts.push(new URL(u).hostname.toLowerCase());
      } catch { /* not a url */ }
    }
    // the resolved recipe (by its hash) and the recipe the job carries (it may be a rendered or a learned one)
    return await matchBlock(list.entries, { site, recipe: resolved, hash, hosts }) ??
      (args.recipe && typeof args.recipe === "object"
        ? await matchBlock(list.entries, { site, recipe: args.recipe, hosts })
        : null);
  }

  private requeue() {
    const now = Date.now();
    for (const [id, [job, t]] of this.unacked) {
      if (now - t > this.o.ackSeconds * 1000 && this.waiting.has(id)) {
        this.unacked.delete(id);
        if (job.cmd === "revoke") {
          // A revoke is never run twice: the first copy may be half-way through on the site (Python requeue_lost_jobs).
          this.waiting.get(id)!({
            id,
            error: "the extension took the revoke but didn't acknowledge it; not retried " +
              "(check the site, then `keystand match` and revoke again)",
            errorInfo: { kind: "revoke-not-acked", step: null, action: "revoke" },
          });
          this.log("revoke job not acked; not requeued");
          continue;
        }
        this.jobs.put(job);
        this.log(`job ${job.cmd} not acked, requeued`);
      }
    }
  }

  async dispatch(
    cmd: string,
    args: Obj,
    o: { profile?: string | null; site?: string; minEngine?: number; seconds?: number; policyStart?: string | null } =
      {},
  ) {
    // the signed block list (src/core/blocklist.ts): a blocked site, recipe or domain gets no job at all, whatever
    // asked for it (get, revoke, check, learn, drive); the extension never sees it
    const blk = await this.blockedFor(o.site ?? (typeof args.site === "string" ? args.site : null), args);
    if (blk) {
      this.log(`job ${cmd} refused: blocked (${blk.reason})`);
      return { ...blockedBody(o.site ?? args.site, blk), errorInfo: { kind: "blocked", step: null, action: cmd } };
    }
    const renew = await this.consentRenew(o.profile ?? null);
    if (renew) {
      this.log(`job ${cmd} refused: the Keystand extension's consent needs renewing (${renew.profiles.join(", ")})`);
      return { error: renew.error, errorInfo: { kind: "consent", step: null, action: cmd }, reason: renew.reason };
    }
    const id = randomHex(16);
    // a get job's sign-in policy is recomputed for the profile that pulls it (GET /next)
    if (o.policyStart !== undefined) this.policyStarts.set(id, o.policyStart);
    const job: Job = {
      id,
      cmd,
      site: o.site,
      profile: o.profile ?? null,
      minEngine: Math.max(ENGINE_NEXT, o.minEngine ?? 0),
      args,
      deadlineMs: (o.seconds ?? this.o.jobSeconds) * 1000,
    };
    const done = new Promise<Obj>((res) => this.waiting.set(id, res));
    this.jobs.put(job);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Obj>((res) => {
      timer = setTimeout(
        () =>
          res({ error: "The extension didn't answer. Is Chrome open with Keystand (engine 6) paired?", timeout: true }),
        (o.seconds ?? this.o.jobSeconds) * 1000,
      );
    });
    const r = await Promise.race([done, timeout]);
    clearTimeout(timer);
    if (r.timeout) {
      // nobody is waiting for this answer any more: if an extension is running the job, tell it to stop (a job that was
      // never handed out is simply withdrawn below)
      for (const [p, d] of this.doing) {
        if (d.id === id) {
          this.sendToExtension(p, {
            t: "abort",
            job: id,
            why: "the caller stopped waiting; the site may have processed it",
          });
        }
      }
    }
    this.waiting.delete(id);
    this.unacked.delete(id);
    this.owners.delete(id);
    this.policyStarts.delete(id);
    const i = this.jobs.items.findIndex((j) => j.id === id);
    if (i >= 0) this.jobs.items.splice(i, 1);
    // an extension older than this helper (2026-12-07): it answers a job it doesn't know with "Unknown
    // command"; say what to do instead
    if (typeof r.error === "string" && /^(Error: )?Unknown command\b/.test(r.error)) {
      const who = o.profile ?? this.connected()[0] ?? "that Chrome profile";
      r.error = this.staleNote(who, cmd) ?? r.error;
      r.errorInfo = { ...(r.errorInfo ?? {}), kind: "stale-extension" };
    }
    return r;
  }

  /** "reload the Keystand extension in <profile>": for an extension older than this helper (its engine, or a job it
   * doesn't know). null when it is up to date and no command was refused. */
  staleNote(profile: string, unknownCmd: string | null = null): string | null {
    const have = this.engines.get(profile);
    const old = have != null && have < ENGINE;
    if (!old && !unknownCmd) return null;
    return `the Keystand extension in ${profile} is older than this helper (` +
      (old ? `engine ${have}; the helper runs engine ${ENGINE}` : "an earlier copy") +
      (unknownCmd ? `, and it doesn't know \`${unknownCmd}\`` : "") +
      `): ${extUpdateHow(this.devExtension(profile))}`;
  }

  /** Is the extension paired for this profile a developer copy (KEYSTAND_DEV, or not the Web Store's id)? */
  devExtension(profile: string): boolean {
    return devCopy(this.paired.find((p) => p.profile === profile)?.extension ?? null);
  }

  // ---------- sites.json (learned; profiles.json is never written here) ----------
  private sitesChain: Promise<unknown> = Promise.resolve();
  /** get job id -> the project dir its policy is computed for: a job never carries a policy looser than the
   * effective policy of the profile that runs it (an unknown puller gets the strictest). */
  private policyStarts = new Map<string, string | null>();
  private touched = new Map<string, number>();
  /** The first-run tour's result, for the setup page (docs/cli.md): the CLI hands it over; nothing here is a secret.
   * The audio is one mp3 of one sentence (size-capped); the weather line is plain text. */
  private tourAudio: Uint8Array | null = null;
  private tourResult: { kind: "weather" | "audio"; line?: string } | null = null;
  private keysSeen: [number, number] = [0, 0]; // [active keys, when counted]
  /** Active keys in the ledger (a count only), at most every 3 seconds. */
  private async activeKeys(): Promise<number> {
    if (Date.now() - this.keysSeen[1] < 3000) return this.keysSeen[0];
    let n = 0;
    try {
      const lg = ledgerFor(this.o.home);
      n = (await lg.load()).filter((e: Obj) => e?.status === "active").length;
      (lg as any).close?.();
    } catch { /* an unreadable ledger counts as none */ }
    this.keysSeen = [n, Date.now()];
    return n;
  }
  /** The tour's mp3: memory, else the file the CLI saved (checked again: size and mp3 header). */
  private async tourAudioBytes(): Promise<Uint8Array | null> {
    if (this.tourAudio) return this.tourAudio;
    try {
      const b = await fs.readBytes(join(this.o.home, TOUR_DIR, AUDIO_FILE));
      return b.length <= AUDIO_MAX && looksLikeMp3(b) ? b : null;
    } catch {
      return null;
    }
  }

  /** Read-modify-write sites.json; `fn(doc)` returns true if it changed anything. Never throws: learning must not
   * fail a run (Python sites_update). */
  private updateSites(fn: (d: sites.SitesDoc) => boolean): Promise<void> {
    const run = async () => {
      try {
        const path = join(this.o.home, "sites.json");
        let raw: unknown = {};
        try {
          raw = JSON.parse(await fs.readText(path));
        } catch { /* missing or unreadable: start empty */ }
        const d = sites.normalize(raw);
        if (fn(d)) await fs.writeAtomic0600(path, dumps(d, { indent: 2 }) + "\n");
      } catch { /* ignore */ }
    };
    this.sitesChain = this.sitesChain.then(run, run);
    return this.sitesChain as Promise<void>;
  }

  /** The profile a job ran in: the routed one, else the single connected one (Python run_profile). */
  runProfile(target: string | null): string | null {
    return target ?? this.connected()[0] ?? null;
  }

  /** Remember that `profile` is (or isn't) signed in to `site` (Python learn_site). */
  learnSite(site: string, profile: string | null, account: unknown, state: string, source: string): Promise<void> {
    if (!site || !profile || profile === "unknown") return Promise.resolve();
    return this.updateSites((d) => !!sites.record(d, site, profile, account, state, source));
  }

  /** Which connected profile runs a site's job (the Python routing; sites.json/profiles.json read only). */
  async route(want: string | null, site: string | null, account: string | null = null) {
    const read = async (f: string) => {
      try {
        return JSON.parse(await fs.readText(join(this.o.home, f)));
      } catch {
        return {};
      }
    };
    return sites.route(
      sites.normalize(await read("sites.json")),
      await read("profiles.json"),
      want,
      site,
      account,
      this.connected(),
      await readDefaultProfile(this.o.home),
    );
  }

  // ---------- sessions ----------
  /** null when every host may be driven; otherwise why not. Asks in the Keystand popup, and remembers a yes. */
  async allowHosts(
    site: string,
    hosts: string[],
    profile: string | null,
    known: boolean,
    cwd: string | null,
  ): Promise<string | null> {
    const path = join(this.o.home, "next", "allowed-hosts.json");
    let allowed: string[] = [];
    try {
      const d = JSON.parse(await fs.readText(path));
      if (Array.isArray(d)) allowed = d.filter((x) => typeof x === "string");
    } catch { /* none yet */ }
    // a yes is for this site's sessions only: entries are "<site> <host>"
    const mine = allowed.filter((a) => a.startsWith(`${site} `)).map((a) => a.slice(site.length + 1));
    // after a page on this site hid instructions to an agent, neither the setting nor an earlier yes counts
    const hostile = !!this.hostileFor(site);
    const need = hostile ? hosts : hosts.filter((h) => !mine.some((a) => h === a || h.endsWith("." + a)));
    if (!need.length) return null;
    const ok = await p3.gatedApprove(this, {
      kind: "new-site",
      site,
      title: known
        ? `Your agent wants to browse ${site} with your account (not just get a key).`
        : `Your agent wants to use ${need.join(", ")} in your browser. Keystand has no recipe for it.`,
      detail: "It will be able to read and click on that site. Approve only if you asked for a key from it.",
    }, { setting: "site_approval", trusted: (m) => m === "trusted", profile, cwd, hostile });
    if (!ok.ok) return `${need.join(", ")} needs your OK first (${ok.why}); nothing was opened`;
    if (ok.by === "trusted") return null; // allowed by the setting: not remembered, so tightening it asks again
    await fs.mkdirp(join(this.o.home, "next"), 0o700);
    await fs.writeAtomic0600(path, JSON.stringify([...allowed, ...need.map((h) => `${site} ${h}`)], null, 2) + "\n");
    return null;
  }

  /** Sites where a page hid instructions to an agent, for a few hours: a new session on one starts out locked too. */
  private hostileSites = new Map<string, { why: string; until: number }>();
  private hostileFor(site: string): string | null {
    for (const s of this.sessions.values()) {
      if (s.hostile) this.hostileSites.set(s.site, { why: s.hostile, until: Date.now() + 6 * 3600_000 });
    }
    const h = this.hostileSites.get(site);
    if (h && h.until < Date.now()) this.hostileSites.delete(site);
    return this.hostileSites.get(site)?.why ?? null;
  }

  async startSession(
    site: string,
    label?: string,
    name?: string,
    given?: unknown,
    want?: string | null,
    cwd: string | null = null,
  ): Promise<Session | string> {
    if (!pyMatch(SITE_RE, site)) return "bad site name";
    if (name !== undefined) name = name.toLowerCase(); // --session Agent-1 is agent-1
    if (name !== undefined && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) {
      return "bad session name (a-z, 0-9, -; up to 32)";
    }
    const [recipe] = await resolveRecipe(site, { ...this.o.places, warn: () => {} });
    const reg = this.o.registry?.sites?.[site]?.domains;
    let domains: string[] = Array.isArray(reg) && reg.length
      ? reg
      : Array.isArray(recipe?.domains)
      ? recipe!.domains
      : [];
    if (!domains.length && this.o.repo) {
      try {
        const b = JSON.parse(await fs.readText(join(this.o.repo, "briefs", `${site}.json`)));
        domains = b?.domains?.value?.official ?? [];
      } catch { /* no brief */ }
    }
    domains = domains.filter((d) => typeof d === "string" && !sensitiveHost(`https://${d}/`));
    let added: string[] = [];
    if (given !== undefined) {
      // --domains: a new site's hosts, or hosts ADDED to a known site's (a key page that redirects to a host its
      // registry entry or recipe doesn't list yet); same validation either way, kept in this session only
      const v = drive.sessionDomains(given);
      if (typeof v === "string") return v;
      added = v.filter((d) => !domains.some((k) => d === k || d.endsWith("." + k)));
      domains = [...domains, ...added];
    }
    if (!domains.length) {
      return `no known domains for ${site} (no registry entry, recipe or brief); to learn a new site, name them: ` +
        `keystand session start ${site} --domains example.com[,other.com]`;
    }
    if (label !== undefined && fillProblem(label)) return `bad label: ${fillProblem(label)}`;
    // the Chrome profile is chosen here, once (--profile, else the routing that never guesses); an ambiguous or
    // unmatched choice stops the start with how to choose, instead of surfacing at some later command
    const rt = await this.route(want ?? null, site);
    if (rt.error) return rt.error;
    // a host no recipe, registry entry or brief gave us (a new site to learn, or one tacked on with --domains) is
    // used only after the human says so, once per host
    if (added.length) {
      const no = await this.allowHosts(site, added, rt.target ?? null, false, cwd);
      if (no) return no;
    }
    // a site we do support is still the user's logged-in account: the first session on it asks too, once
    const known = domains.filter((d) => !added.includes(d));
    if (known.length && this.o.askKnownSites !== false) {
      const no = await this.allowHosts(site, known, rt.target ?? null, true, cwd);
      if (no) return no;
    }
    const s: Session = {
      id: name ?? randomHex(12), // a named session (--session NAME) lets parallel agents keep their own tab
      site,
      profile: rt.target ?? null,
      domains,
      loginPatterns: Array.isArray(recipe?.loginPatterns) ? recipe!.loginPatterns : [],
      ...(signInOf(recipe?.signIn) ? { signIn: signInOf(recipe?.signIn)! } : {}),
      label: label ?? labels.defaultLabel(cwd ?? ""),
      typed: [],
      expires: Date.now() + SESSION_SECONDS * 1000,
      keyMask: await p4.keyRegexFor(this, site, null).catch(() => null),
    };
    if (added.length && s.domains.length > added.length) s.addedDomains = added;
    const locked = this.hostileFor(site); // before a session of the same name replaces the one that saw it
    if (locked) s.hostile = locked;
    this.sessions.set(s.id, s);
    if (!name) this.current = s.id; // a named session never becomes the shared default
    return s;
  }

  /** Tab hygiene (docs/tabs.md §6): ask the extension to close the session's work tab and the sign-in popups it
   * opened. Best effort and short: with no extension connected it returns at once, and the extension's own idle
   * reaper is the backstop. */
  async closeSessionTab(s: Session): Promise<void> {
    try {
      const rt = await this.route(s.profile ?? null, s.site);
      if (rt.error || !rt.target) return;
      await this.dispatch("endsession", { session: this.sessionArg(s) }, {
        profile: rt.target,
        site: s.site,
        seconds: 10,
      });
    } catch { /* best effort */ }
  }

  session(id: unknown): Session | null {
    const sid = typeof id === "string" && id ? id.toLowerCase() : this.current; // names are stored lowercase
    const s = sid ? this.sessions.get(sid) : undefined;
    if (!s) return null;
    if (Date.now() > s.expires) {
      void this.closeSessionTab(s); // an idle-expired session must not strand its tab (the extension also reaps idle ones)
      this.sessions.delete(s.id);
      if (this.current === s.id) this.current = null;
      return null;
    }
    s.expires = Date.now() + SESSION_SECONDS * 1000; // sliding
    return s;
  }

  // ---------- HTTP ----------
  private caller(req: Request): "ok" | "forbidden" {
    const host = req.headers.get("Host");
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return "forbidden";
    if (hdr(req, "") !== "1") return "forbidden";
    const origin = req.headers.get("Origin");
    if (origin !== null && !origin.startsWith("chrome-extension://")) return "forbidden";
    return "ok";
  }
  private async profileOfToken(t: string): Promise<string | null> {
    if (!/^[0-9a-f]{64}$/.test(t)) return null;
    const h = await sha256(t);
    const p = this.paired.find((x) => x.hash === h);
    return p ? p.profile : null;
  }
  private isExtension(req: Request): Promise<string | null> {
    return this.profileOfToken(hdr(req, "-Token") ?? "");
  }
  /** The pairing record the request's token proves (null: not paired). */
  private async pairingOf(req: Request) {
    const t = hdr(req, "-Token") ?? "";
    if (!/^[0-9a-f]{64}$/.test(t)) return null;
    const h = await sha256(t);
    return this.paired.find((x) => x.hash === h) ?? null;
  }
  /** job id -> the pairing (token hash) it was handed to: only that extension may ack it or send its result */
  private owners = new Map<string, string>();
  private mismatchSeen = new Set<string>();
  /**
   * The Chrome profile a /next poll speaks for: the one its pairing was made in, never just what the poll's
   * X-Keystand-Profile header says (one paired extension must not pull another profile's jobs). A pairing made while
   * Chrome had no signed-in profile ("unknown") takes the first profile its extension then names, once, if no other
   * pairing has it (saved); after that a different header is ignored (logged once): pair again to change it.
   */
  private async pollProfile(rec: { hash: string; profile: string }, said: string): Promise<string> {
    if (rec.profile === said) return said;
    const free = said !== "unknown" && said.length <= 200 && !this.paired.some((p) => p !== rec && p.profile === said);
    if (rec.profile === "unknown" && free) {
      rec.profile = said;
      await this.savePairings().catch(() => {});
      this.log(`the extension paired without a Chrome profile now runs in ${said}; its pairing says so from now on`);
      return said;
    }
    const k = `${rec.hash}\u0000${said}`;
    if (!this.mismatchSeen.has(k)) {
      this.mismatchSeen.add(k);
      this.log(
        `an extension paired in ${rec.profile} says it is ${said.slice(0, 80)}: it gets ${rec.profile}'s jobs ` +
          "only (to move it, pair it again: keystand pair)",
      );
    }
    return rec.profile;
  }

  /** The keepalive socket (GET /ws, upgrade). It carries NO jobs, results or secrets: only a hello with the pairing
   * token and then pings, so Chrome (116+) sees traffic and does not stop the extension's service worker after 30 s
   * idle. Jobs still travel over /next, /ack and /result. A browser WebSocket cannot send the X-Keystand header, so the
   * checks are: Host is ours, Origin is a chrome-extension:// page (a web page, or no Origin, is refused), the first
   * message (within 5 s, at most 512 bytes) proves the pairing token, and a socket whose pairing disappears is closed. */
  private wsKeepalive(req: Request): Response {
    const host = req.headers.get("Host");
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) {
      return json(403, { error: "forbidden" });
    }
    if (!(req.headers.get("Origin") ?? "").startsWith("chrome-extension://")) {
      return json(403, { error: "the Keystand extension only" });
    }
    if ((req.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") return json(426, { error: "websocket only" });
    if (this.sockets.size >= MAX_SOCKETS) return json(429, { error: "too many connections" });
    const { socket, response } = Deno.upgradeWebSocket(req, { idleTimeout: 60 });
    this.sockets.add(socket);
    let token = "";
    let who = "";
    let ping: ReturnType<typeof setInterval> | undefined;
    const shut = (code: number, why: string) => {
      try {
        socket.close(code, why);
      } catch { /* already closed */ }
    };
    const hello = setTimeout(() => shut(1008, "no hello"), 5000);
    socket.onmessage = async (ev) => {
      if (typeof ev.data !== "string" || ev.data.length > 512) return shut(1009, "bad message");
      if (ping !== undefined) { // authenticated: the extension's pulse says what its job loop is doing
        const pulse = who ? ext.parsePulse(ev.data, Date.now()) : null;
        if (pulse) this.pulses.set(who, pulse);
        return;
      }
      let m: Obj = {};
      try {
        m = JSON.parse(ev.data);
      } catch { /* not json */ }
      if (m?.t !== "hello" || typeof m.token !== "string" || !(await this.profileOfToken(m.token))) {
        return shut(1008, "not paired");
      }
      token = m.token;
      who = (await this.profileOfToken(m.token)) ?? "?";
      this.socketOf.set(who, socket);
      this.log(`keepalive socket open (${who}), ${this.sockets.size} open`);
      clearTimeout(hello);
      socket.send('{"t":"ready"}');
      ping = setInterval(async () => {
        if (!(await this.profileOfToken(token))) return shut(1008, "unpaired"); // the pairing was removed
        try {
          socket.send('{"t":"ping"}');
        } catch { /* closing */ }
      }, 20_000);
    };
    socket.onclose = () => {
      if (who) this.log(`keepalive socket closed (${who})`);
      if (who && this.socketOf.get(who) === socket) {
        this.socketOf.delete(who);
        this.pulses.delete(who); // no socket, no pulse: the profile ages out unless it still polls
      }
      clearTimeout(hello);
      if (ping !== undefined) clearInterval(ping);
      this.sockets.delete(socket);
    };
    socket.onerror = () => shut(1011, "error");
    return response;
  }
  private async isCli(req: Request): Promise<boolean> {
    if (req.headers.get("Origin")) return false;
    const t = hdr(req, "-Token") ?? "";
    return t.length === 64 && (await sha256(t)) === (await sha256(this.cliToken));
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === "/ws" && req.method === "GET") return this.wsKeepalive(req);
    if (this.caller(req) === "forbidden") {
      await req.body?.cancel();
      return json(403, { error: "forbidden" });
    }
    const body = async (): Promise<Obj> => {
      if (req.method !== "POST") return {};
      const t = await req.text();
      if (t.length > 1 << 20) throw new Error("too large");
      try {
        const v = t ? JSON.parse(t) : {};
        return v && typeof v === "object" && !Array.isArray(v) ? v : {};
      } catch {
        return {};
      }
    };
    // ---- open to any caller that passed the checks above ----
    if (path === "/health" && req.method === "GET") {
      return json(200, {
        ok: true,
        helper: "keystand",
        version: VERSION, // this helper's own version only (as `keystand --version` prints); latest: /version
        engine: ENGINE_NEXT,
        paired: this.paired.length,
        sockets: this.sockets.size,
      });
    }
    if (path === "/pair/request" && req.method === "POST") {
      const b = await body();
      if (!(req.headers.get("Origin") ?? "").startsWith("chrome-extension://")) {
        return json(403, { error: "the Keystand extension only" });
      }
      if (
        typeof b.code !== "string" || !/^\d{6}$/.test(b.code) || typeof b.token !== "string" ||
        !/^[0-9a-f]{64}$/.test(b.token)
      ) {
        return json(400, { error: "bad pairing request" });
      }
      const hash = await sha256(b.token);
      if (this.paired.some((p) => p.hash === hash)) return json(200, { paired: true });
      this.prunePending();
      const cur = this.pending.get(b.code);
      if (cur && cur.hash !== hash) return json(409, { error: "code in use; the extension will make a new one" });
      if (!cur && this.pending.size >= MAX_PENDING) return json(429, { error: "too many pairing requests; try later" });
      if (!cur) {
        const profile = typeof b.profile === "string" && b.profile.length <= 200 ? b.profile : "unknown";
        this.pending.set(b.code, {
          hash,
          // Chrome sets Origin itself, so this names which extension is asking
          extension: (req.headers.get("Origin") ?? "").slice("chrome-extension://".length).slice(0, 64),
          profile,
          at: Date.now(),
          engine: Number.isInteger(b.engine) ? b.engine : 0,
          version: typeof b.version === "string" ? b.version.slice(0, 32) : "?",
        });
        this.log(
          `pairing requested by the extension in ${
            profile === "unknown" ? "this Chrome (no Google account signed in)" : profile
          }: run \`keystand pair <the 6-digit code in the Keystand extension's popup>\``,
        );
      }
      return json(200, { paired: false });
    }
    // ---- the paired extension ----
    if (path === "/next" || path === "/ack" || path === "/result") {
      const rec = await this.pairingOf(req);
      if (!rec) {
        await req.body?.cancel();
        return json(401, { error: "not paired: the extension shows a code; run `keystand pair <code>`" });
      }
      if (path === "/next" && req.method === "GET") {
        // the profile comes from the pairing (the header only names it, see pollProfile)
        const prof = await this.pollProfile(rec, hdr(req, "-Profile") || "unknown");
        const eng = Number(hdr(req, "-Engine") || 1) || 1;
        this.workers.set(prof, Date.now());
        this.engines.set(prof, eng);
        this.versions.set(prof, (hdr(req, "-Version") || "?").slice(0, 32));
        this.doing.delete(prof);
        // a profile we haven't met is recorded (firstSeen/lastSeen); a known one at most every 5 minutes
        if (!this.touched.has(prof) || Date.now() - this.touched.get(prof)! > 300_000) {
          this.touched.set(prof, Date.now());
          await this.updateSites((d) => sites.touchProfile(d, prof));
          await saveBrowser(this.o.home, req.headers.get("User-Agent")); // one word for telemetry's browser field
        }
        let job = await this.jobs.get(prof, eng, this.o.pollSeconds * 1000);
        if (!job) return new Response(null, { status: 204 });
        if (this.policyStarts.has(job.id) && job.args && "policy" in job.args) {
          const policy = await jobPolicy(this.o.home, this.policyStarts.get(job.id) ?? null, prof, true);
          job = { ...job, args: { ...job.args, policy } };
        }
        this.doing.set(prof, {
          id: job.id,
          cmd: job.cmd,
          site: job.site ?? null,
          since: Date.now(),
          budgetMs: job.deadlineMs ?? 0,
        });
        this.unacked.set(job.id, [job, Date.now()]);
        this.owners.set(job.id, rec.hash);
        return json(200, job);
      }
      const b = await body();
      // a job is acked and answered only by the extension it was handed to (another pairing can't end, fake or
      // withdraw someone else's job)
      if (
        req.method === "POST" && (path === "/ack" || path === "/result") && this.owners.get(String(b.id)) !== rec.hash
      ) {
        return json(403, { error: "not a job this extension was given" });
      }
      if (path === "/ack") {
        this.unacked.delete(String(b.id));
        // a late ack (after the requeue): this extension has the job and runs it, so the requeued copy must not be
        // handed out a second time (a get job would click its mint twice)
        const dup = this.jobs.items.findIndex((j) => j.id === String(b.id));
        if (dup >= 0) {
          this.jobs.items.splice(dup, 1);
          this.log("late ack: the requeued copy was withdrawn");
        }
        return json(200, { ok: true });
      }
      if (path === "/result") {
        this.unacked.delete(String(b.id));
        this.owners.delete(String(b.id));
        for (const [p, d] of this.doing) if (d.id === String(b.id)) this.doing.delete(p); // answered: not busy any more
        this.waiting.get(String(b.id))?.(b);
        return json(200, { ok: true });
      }
      return json(405, { error: "method" });
    }
    // ---- finish by hand: the paired extension's popup only (the key is in the body; never logged) ----
    if (path === "/manual" && req.method === "POST") {
      const who = (req.headers.get("Origin") ?? "").startsWith("chrome-extension://")
        ? await this.isExtension(req)
        : null;
      if (!who) {
        await req.body?.cancel();
        return json(403, { error: "the Keystand popup only" });
      }
      return json(...(await manualRoute(this, await body())));
    }
    // ---- the paired extension's consent record (extension origin + pairing, like /manual) and the popup's read-only
    // autonomy line (pairing, like /next; web origins were refused above) ----
    if ((path === "/consent" && req.method === "POST") || (path === "/ext/settings" && req.method === "GET")) {
      const who = path === "/ext/settings" || (req.headers.get("Origin") ?? "").startsWith("chrome-extension://")
        ? await this.isExtension(req)
        : null;
      if (!who) {
        await req.body?.cancel();
        return json(403, { error: "the paired Keystand extension only" });
      }
      if (path === "/ext/settings") {
        const pol = await jobPolicy(this.o.home, null, who, true);
        const mine = (await readConsents(this.o.home)).filter((r) => r.profile === who);
        const tour = await readTour(this.o.home);
        return json(200, {
          autonomy: autonomyOf(pol),
          // the setup page's "Right now signing up is on/off" and "you also agreed in your terminal on <date>"
          signUp: pol.sign_up === true,
          terminalAgreedAt: (await terminalConsent(this.o.home))?.agreedAt.slice(0, 10) ?? null,
          consent: mine[mine.length - 1] ?? null,
          tour, // {state, stage, site, at}: the same record `keystand tour` keeps in setup.json
          keys: await this.activeKeys(),
          tourResult: this.tourResult
            ? { ...this.tourResult, audio: this.tourResult.kind === "audio" && !!(await this.tourAudioBytes()) }
            : tour.state === "done" && tour.site === "deepgram" && (await this.tourAudioBytes())
            ? { kind: "audio", audio: true }
            : null,
        });
      }
      const row = consentRow(who, await body());
      if (typeof row === "string") return json(400, { error: row });
      await recordConsent(this.o.home, row);
      this.log(`consent ${row.version} recorded for ${row.profile} (agreed ${row.agreedAt})`);
      return json(200, { ok: true, recorded: row });
    }
    // ---- the paired extension's update card (pairing, like /ext/settings): this helper's version and engine, the
    // verified feed's latest released versions, and the fixed update command for how this binary was installed.
    // The extension's own manifest version and engine come from its headers (validated; anything else is unknown).
    if (path === "/ext/version" && req.method === "GET") {
      const who = await this.isExtension(req);
      if (!who) return json(403, { error: "the paired Keystand extension only" });
      const ext = { version: cleanExtVersion(hdr(req, "-Version")), engine: cleanEngine(hdr(req, "-Engine")) };
      return json(200, await localVersionReport(this.o.places, ext, { trusted: this.o.trusted }));
    }
    // ---- the tour's audio for the setup page: the paired extension's own page only (extension origin + pairing) ----
    if (path === "/ext/tour/audio" && req.method === "GET") {
      const who = (req.headers.get("Origin") ?? "").startsWith("chrome-extension://")
        ? await this.isExtension(req)
        : null;
      if (!who) return json(403, { error: "the paired Keystand extension only" });
      const b = await this.tourAudioBytes();
      if (!b) return json(404, { error: "no tour audio yet: keystand tour deepgram" });
      let bin = "";
      for (let i = 0; i < b.length; i += 8192) bin += String.fromCharCode(...b.subarray(i, i + 8192));
      return json(200, { type: "audio/mpeg", audio: btoa(bin) });
    }
    // ---- everything else: the CLI (or the paired extension for recipe reads) ----
    const cli = await this.isCli(req);
    if (!cli) {
      const ext = path.startsWith("/recipes") && req.method === "GET" ? await this.isExtension(req) : null;
      if (!ext) {
        await req.body?.cancel();
        return json(401, { error: "unauthorized (keystand CLI token or a paired extension required)" });
      }
    }
    return await this.cliRoute(req, path, url, body);
  }

  private async cliRoute(req: Request, path: string, url: URL, body: () => Promise<Obj>): Promise<Response> {
    const places = { ...this.o.places, warn: (m: string) => this.log(m) };
    if (req.method === "GET") {
      if (path === "/recipes") return json(200, await listRecipes(places));
      const m = path.match(/^\/recipes\/([^/]+)$/);
      if (m) {
        const site = decodeURIComponent(m[1]);
        const engine = Number(url.searchParams.get("engine") || ENGINE_NEXT);
        const [r] = await resolveRecipe(site, places);
        if (!r) return json(404, { error: "no recipe" });
        const blk = await this.blockedFor(site); // a popup run: no recipe for a blocked site (the extension stops)
        if (blk) return json(403, blockedBody(site, blk));
        let served: unknown = r;
        if (isV2(r) && engine < ENGINE_NEXT) {
          const v1 = v2ToV1(r);
          if (v1 === null) {
            return json(409, { error: "this recipe needs Keystand engine 6: update the extension" });
          }
          served = v1;
        }
        // Gate on the served form's content features, not just the v2 format: an older engine
        // would silently drop fields like readKey.reveal (and then capture a masked display as
        // a real key). The same rule the job path enforces via jobMinEngine (one derivation:
        // src/core/recipe/features.ts).
        const need = served === r ? jobMinEngine(r) : recipeMinEngine(served as Obj);
        if (engine < need) {
          return json(409, {
            error: `this recipe needs Keystand engine ${need}: update the extension`,
            kind: "engine",
            need,
          });
        }
        return json(200, served);
      }
      if (path === "/profiles") {
        return json(
          200,
          this.connected().map((p) => {
            const v = this.view(p); // the poll and the pulse reconciled (a job named even when only the pulse knows it)
            return {
              profile: p,
              lastPoll: Math.round((Date.now() - (this.workers.get(p) ?? 0)) / 1000),
              doing: v.job,
              state: v.state, // idle | busy | stuck
              busyFor: v.busyFor,
              pulseAge: v.pulseAge,
              engine: this.engines.get(p) ?? null,
              version: this.versions.get(p) ?? null,
            };
          }),
        );
      }
      if (path === "/pair/list") {
        this.prunePending();
        return json(200, {
          paired: this.paired.map(({ hash: _h, ...p }) => p),
          pending: [...this.pending.values()].map((p) => ({
            profile: p.profile,
            engine: p.engine,
            version: p.version,
          })),
        });
      }
      if (path === "/session") {
        const s = this.session(url.searchParams.get("id"));
        return s ? json(200, this.sessionView(s)) : json(404, { error: "no session (keystand session start <site>)" });
      }
      if (path === "/feed") return json(200, this.lastFeed ?? { status: "not pulled yet" });
      if (path === "/version") { // `keystand update`: the same report, plus every connected extension
        const live = this.connected().map((p) => ({
          profile: p,
          version: cleanExtVersion(this.versions.get(p)),
          engine: cleanEngine(this.engines.get(p)),
        }));
        const first = live[0] ?? null, o = { trusted: this.o.trusted };
        const rep = await localVersionReport(
          this.o.places,
          first && { version: first.version, engine: first.engine },
          o,
        );
        return json(200, {
          ...rep,
          extensions: await Promise.all(live.map(async (x) => {
            const r = await localVersionReport(this.o.places, { version: x.version, engine: x.engine }, o);
            return { profile: x.profile, ...r.extension, engine: x.engine, incompatible: r.incompatible };
          })),
        });
      }
      if (path === "/learn") {
        const s = this.session(url.searchParams.get("id"));
        return s?.learn
          ? json(200, maskDeep(p3.learnView(s), siteKeyMasker(s.keyMask)))
          : json(404, { error: "no learn session (keystand learn start <site>)" });
      }
      return json(404, { error: "not found" });
    }
    const b = await body();
    switch (path) {
      case "/pair/confirm": {
        this.prunePending();
        const code = String(b.code ?? "");
        const p = /^\d{6}$/.test(code) ? this.pending.get(code) : undefined;
        if (!p) {
          return json(404, {
            error: "no Keystand extension is waiting with that code (it shows a new one every few minutes)",
          });
        }
        // another extension must not take over a profile's pairing (it would get its jobs, approvals included)
        const held = this.paired.find((x) => x.profile === p.profile && p.profile !== "unknown");
        if (held?.extension && p.extension && held.extension !== p.extension && b.replace !== true) {
          return json(409, {
            error: `this code is from a different extension (${p.extension}) than the one paired for ${p.profile} ` +
              `(${held.extension}). If you did not just move or reinstall Keystand's extension, do not pair it. ` +
              "If you did: keystand pair <code> --replace",
            kind: "other-extension",
          });
        }
        const extension = p.extension;
        this.pending.delete(code);
        this.paired = this.paired.filter((x) => x.profile !== p.profile || p.profile === "unknown");
        this.paired.push({
          hash: p.hash,
          extension: p.extension,
          profile: p.profile,
          at: new Date().toISOString(),
          engine: p.engine,
          version: p.version,
        });
        await this.savePairings();
        return json(200, { extension, ok: true, profile: p.profile, engine: p.engine, version: p.version });
      }
      case "/pair/revoke": {
        const before = this.paired.length;
        this.paired = b.all === true ? [] : this.paired.filter((x) => x.profile !== b.profile);
        await this.savePairings();
        return json(200, { ok: true, removed: before - this.paired.length });
      }
      case "/feed/pull": {
        this.lastFeed = await pullFeed(this.o.places.feedDir, { fetchFn: this.o.fetchFn, trusted: this.o.trusted });
        return json(200, this.lastFeed);
      }
      case "/session/start": {
        const s = await this.startSession(
          String(b.site ?? ""),
          typeof b.label === "string" ? b.label : undefined,
          typeof b.session === "string" && b.session ? b.session : undefined,
          b.domains === undefined ? undefined : b.domains,
          typeof b.profile === "string" ? b.profile : null,
          typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null,
        );
        if (typeof s !== "string" && typeof b.cwd === "string" && isAbsolute(b.cwd)) s.cwd = b.cwd;
        return typeof s === "string" ? json(400, { error: s }) : json(200, this.sessionView(s));
      }
      case "/session/end": {
        const s = this.session(b.session);
        if (s?.hostile) this.hostileFor(s.site); // the site stays locked for the next session
        if (s) await this.closeSessionTab(s); // tab hygiene: the work tab goes with the session (docs/tabs.md §6)
        if (s) this.sessions.delete(s.id);
        if (s && this.current === s.id) this.current = null;
        return json(200, { ok: true, ended: s ? s.id : null });
      }
      case "/check": {
        // one key: exact id, unique prefix or label (G13); several -> needs_human with candidates, never "all"
        let only: string | null = null;
        if (typeof b.id === "string" && b.id) {
          const lg0 = ledgerFor(this.o.home);
          const all = await lg0.load();
          (lg0 as any).close?.();
          const [e, prob, hits] = labels.resolve(all, b.id);
          if (!e && !hits.length && pyMatch(SITE_RE, b.id)) { // a site this ledger has no key for, but a vault does
            this.checkCwd = typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null;
            try {
              const vrows = await this.checkVaultRows(b.id);
              if (vrows.length) return json(200, { schema: "keystand.check/1", checks: vrows });
            } finally {
              this.checkCwd = null;
            }
          }
          if (!e) {
            return json(200, {
              schema: "keystand.check/1",
              status: hits.length > 1 ? "needs_human" : "error",
              error: prob,
              checks: [],
              candidates: hits.length > 1 ? hits.map(labels.candidate) : [],
            });
          }
          only = String(e.id);
        }
        this.checkCwd = typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null;
        try {
          const checks = await this.check(only);
          if (!only) checks.push(...await this.checkVaultRows());
          return json(200, { schema: "keystand.check/1", checks });
        } finally {
          this.checkCwd = null;
        }
      }
      case "/request":
        return await this.request(b);
      case "/tour/audio": { // the tour's mp3 (CLI only): JSON {type: "audio/mpeg", audio: base64}, mp3 only, capped
        if (b.type !== "audio/mpeg") return json(415, { error: "the tour takes audio/mpeg (mp3) only" });
        if (typeof b.audio !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.audio)) {
          return json(400, { error: "audio must be base64" });
        }
        if (b.audio.length > Math.ceil(AUDIO_MAX / 3) * 4) return json(413, { error: `audio over ${AUDIO_MAX} bytes` });
        const bytes = Uint8Array.from(atob(b.audio), (ch) => ch.charCodeAt(0));
        if (bytes.length > AUDIO_MAX) return json(413, { error: `audio over ${AUDIO_MAX} bytes` });
        if (!looksLikeMp3(bytes)) return json(415, { error: "that isn't an mp3" });
        this.tourAudio = bytes;
        this.tourResult = { kind: "audio" };
        return json(200, { ok: true, bytes: bytes.length });
      }
      case "/tour/result": { // the weather line, or {kind: "none"} (tour --reset)
        if (b.kind === "none") {
          this.tourAudio = null;
          this.tourResult = null;
          return json(200, { ok: true });
        }
        if (b.kind !== "weather" || typeof b.line !== "string" || !b.line.trim()) {
          return json(400, { error: "kind weather with a line, or none" });
        }
        // deno-lint-ignore no-control-regex
        const line = b.line.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 300);
        this.tourResult = { kind: "weather", line };
        return json(200, { ok: true });
      }
      case "/debug/screenshot": {
        if (b.confirm !== "human") {
          return json(400, { error: "human-only: run `keystand debug screenshot` in a terminal" });
        }
        if (this.inflightMint > 0) {
          return json(409, { error: "a key is being made right now: no screenshots until the run ends" });
        }
        const target = await this.route(typeof b.profile === "string" ? b.profile : null, null);
        if (target.error) return json(409, { error: target.error, kind: target.kind });
        // "confirm: human" is only a field in the request: the person says yes in the popup
        const ok = await p3.approve(this, {
          kind: "drive-grant",
          site: "debug",
          title: "A screenshot of Keystand's work tab was requested.",
          detail: "Approve only if you just ran `keystand debug screenshot` yourself.",
        }, target.target ?? null);
        if (!ok.ok) return json(403, { error: `screenshot not approved: ${ok.why}`, kind: "needs-approval" });
        const r = await this.dispatch("debug-screenshot", {}, { profile: target.target, seconds: 30 });
        return r.error ? json(502, { error: r.error }) : json(200, r.data ?? {});
      }
      case "/gmail/code":
        // Removed: it handed the newest code from a caller-named sender to the caller, so an agent steered by a hostile
        // page could read any account's sign-in code. A code is only ever typed by the extension, into the sign-in page.
        return json(410, { error: GMAIL_CODE_REMOVED, kind: "removed" });
    }
    const dm = path.match(
      /^\/drive\/(open|snapshot|look|click|fill|rows|info|clear|rowclick|openlink|readkey|tabs|closetabs|tidytabs|signin|tab)$/,
    );
    if (dm) return json(...(await this.siteMasked(b, () => this.driveRoute(dm[1], b))));
    if (path === "/reload") return json(...(await drive.reloadRoute(this, b)));
    if (path === "/extension/unstick") return json(...(await drive.unstickRoute(this, b)));
    const P3: Record<string, (h: Helper, b: Obj) => Promise<[number, Obj]>> = {
      "/learn/start": p3.learnStart,
      "/learn/mint": p3.learnMint,
      "/learn/finish": p3.learnFinish,
      "/learn/undo": p3.learnUndo,
      "/learn/test": p3.learnTest,
      "/heal/run": p3.healRun,
      "/heal/apply": p3.healApply,
      "/revoke": p3.revokeRoute,
      "/webmcp/mint": p3.webmcpMint,
    };
    if (P3[path]) return json(...(await this.siteMasked(b, () => P3[path](this, b))));
    if (path === "/p4/get" || path === "/p4/checkvalue") {
      // refused before anything runs: no reuse check, no key sent to the site's check, no pending row, no job
      const site = typeof b.site === "string" ? b.site : "";
      const blk = pyMatch(SITE_RE, site) ? await this.blockedFor(site) : null;
      if (blk) return json(403, blockedBody(site, blk));
    }
    if (p4.P4_ROUTES[path]) return json(...(await p4.P4_ROUTES[path](this, b)));
    return json(404, { error: "not found" });
  }

  /** What a drive job carries about its session (the extension's tab guard and sign-in rules). */
  sessionArg(s: Session): Obj {
    return {
      id: s.id, // the extension keeps one work tab per session id (docs/tabs.md §2)
      site: s.site,
      domains: s.domains,
      loginPatterns: s.loginPatterns,
      ...(s.signIn ? { signIn: s.signIn } : {}),
    };
  }

  private sessionView(s: Session) {
    return {
      session: s.id,
      site: s.site,
      domains: s.domains,
      ...(s.addedDomains ? { addedDomains: s.addedDomains } : {}),
      label: s.label,
      profile: s.profile ?? null,
      ...(s.profile && this.staleNote(s.profile) ? { warning: this.staleNote(s.profile) } : {}),
      expiresIn: Math.round((s.expires - Date.now()) / 1000),
    };
  }

  /** The last guard on a session's drive/learn answer: strings that fully match the session site's own key shape are
   * masked (a key under the generic 24-character scan, like MapTiler's 20). The session is looked up after the route
   * ran (learn start makes it). */
  async siteMasked(b: Obj, run: () => Promise<[number, Obj]>): Promise<[number, Obj]> {
    const [st, out] = await run();
    const s = this.session(b?.session);
    return [st, maskDeep(out, siteKeyMasker(s?.keyMask))];
  }

  // ---------- drive (session-bound) ----------
  async driveRoute(cmd: string, b: Obj): Promise<[number, Obj]> {
    const want = typeof b.profile === "string" ? b.profile : null;
    if (cmd === "info") {
      const rt = await this.route(want, null);
      if (rt.error) return tup(409, { error: rt.error, kind: rt.kind, profiles: rt.candidates });
      if (!rt.target) return tup(409, { error: "no paired Keystand extension is connected" });
      const r = await this.dispatch("info", {}, { profile: rt.target, seconds: 20 });
      return r.error ? tup(502, { error: runErrorText(r.error) }) : tup(200, agentDeep(r.data ?? {}));
    }
    const s = this.session(b.session);
    if (!s) return tup(409, { error: "no drive session: run `keystand session start <site>` first" });
    const args: Obj = { session: this.sessionArg(s) };
    if (cmd === "open") {
      const u = String(b.url ?? "");
      let why: string | null = null;
      try {
        const p = new URL(u);
        if (p.protocol !== "https:") why = "https only";
        else if (p.username || p.password || p.port) why = "no user info or port in the URL";
        else if (loginOnlyHost(u)) {
          why =
            `${p.hostname} is a provider sign-in page: never an open target (it comes as the site's own redirect; ` +
            "then `keystand signin` acts there)";
        } else if (sensitiveHost(u)) why = `${p.hostname} is a sensitive site (mail, calendar, banking, passwords)`;
        else if (!s.domains.some((d) => p.hostname === d || (p.hostname.endsWith("." + d) && !multiTenantRoot(d)))) {
          why = `${p.hostname} is not one of ${s.site}'s domains (${s.domains.join(", ")})`;
        }
      } catch {
        why = "not a URL";
      }
      if (why) return tup(403, { error: `open refused: ${why}` });
      args.url = u;
    }
    if (cmd === "click" && b.heal === true) return await p3.healApply(this, b); // MCP keystand_click {heal: true}
    if (cmd === "click" || cmd === "fill") {
      if (typeof b.ref !== "string" || !/^e\d{1,5}$/.test(b.ref)) return tup(400, { error: "ref must look like e12" });
      args.ref = b.ref;
      if (typeof b.epoch === "string" && /^[a-z0-9]{1,40}$/.test(b.epoch)) args.epoch = b.epoch;
    }
    if (cmd === "click") {
      // the mint gate (CLAUDE.md): a plain click on a create-key control is refused here on the snapshot ref, and
      // again in the extension on the element (which also sees links, the keys page and key dialogs)
      const ref: RefInfo & { opener?: boolean } | undefined = s.snap?.refs?.[String(b.ref)];
      args.refInfo = { role: ref?.role ?? null, name: ref?.name ?? null };
      const why = b.mint === true
        ? null
        : mintLikeClick({ role: ref?.role ?? null, name: ref?.name ?? null, opener: !!ref?.opener });
      if (why) return tup(409, { error: mintGateMessage(String(b.ref), why, !!s.learn), kind: "needs-mint" });
    }
    // {email} / {code}: only on a sign-in page, only into an email / code field, rendered by the extension
    // (docs/agent-sign-in.md "Driving sign-in pages"); never recorded into a recipe
    const signinFill = cmd === "fill" && SIGNIN_FILLS.includes(b.value);
    if (cmd === "fill") {
      const why = signinFill ? null : fillProblem(b.value);
      if (why) return tup(403, { error: `fill refused: ${why}` });
      args.raw = b.value;
      args.label = s.label;
    }
    if (cmd === "signin") {
      const route = b.route ?? "auto";
      if (!SIGNIN_DRIVE_ROUTES.includes(route)) {
        return tup(400, { error: `route must be one of ${SIGNIN_DRIVE_ROUTES.join(", ")}` });
      }
      args.route = route;
      if (b.emailFrom !== undefined) {
        if (typeof b.emailFrom !== "string" || !SENDER_RE.test(b.emailFrom)) {
          return tup(400, { error: "--email-from: a sender address (noreply@example.com) or domain (example.com)" });
        }
        if (!senderFitsSite(b.emailFrom, s.domains)) {
          return tup(403, {
            error: "--email-from: the sender must be on this site's own domain; another service's mail is never read",
            kind: "signin-refused",
          });
        }
        const sig = { ...(args.session.signIn ?? {}) };
        sig.emailCode = { ...(sig.emailCode ?? {}), from: b.emailFrom.toLowerCase() };
        args.session = { ...args.session, signIn: sig };
      }
    }
    if (drive.EXTRA_DRIVE.includes(cmd)) {
      const no = await drive.driveExtraPre(this, s, cmd, b, args);
      if (no) return no;
    }
    // prompt-injection §5.4, every drive action (learning or not): refused before acting, and before a mint asks
    const pre = signinFill ? null : p3.learnPrecheck(this, s, cmd, b, args);
    if (pre) return pre;
    if (cmd === "click" && b.mint === true) {
      if (typeof b.ref !== "string" || !/^e\d{1,5}$/.test(b.ref)) return tup(400, { error: "ref must look like e12" });
      const no = await drive.mintClickPre(this, s, b, args);
      if (no) return no;
    }
    if (cmd === "click" && b.mint !== true) {
      const name = String(s.snap?.refs?.[String(b.ref)]?.name ?? "");
      if (drive.GRANT.test(name)) {
        const ok = await p3.approve(this, {
          kind: "drive-grant",
          site: s.site,
          title: `Your agent wants to click "${name.slice(0, 80)}" on ${s.site}.`,
          detail: "A button like this can give another app access to your account. Approve only if you asked for it.",
        }, s.profile ?? null);
        if (!ok.ok) return tup(403, { error: `click not approved: ${ok.why}`, kind: "needs-approval" });
      }
    }
    if (s.hostile) this.hostileFor(s.site); // remembered even if this session is ended next
    if ((cmd === "signin" || signinFill) && s.hostile) {
      const ok = await p3.approve(this, {
        kind: "drive-grant",
        site: s.site,
        title: `A page tried to give your agent instructions. Let it sign in to ${s.site} anyway?`,
        detail: "Keystand saw hidden text addressed to AI agents in this session. Deny unless you know why.",
      }, s.profile ?? null);
      if (!ok.ok) return tup(403, { error: `sign-in not approved: ${ok.why}`, kind: "needs-approval" });
    }
    if ((cmd === "snapshot" || cmd === "look") && s.keyMask) {
      args.maskRegex = s.keyMask; // masked in the page too, so a recorded selector never carries a key
    }
    if (cmd === "snapshot") {
      args.showValues = [...s.typed];
      if (p3.WEBMCP()) args.webmcp = true; // report the site's own "create key" tools (KEYSTAND_WEBMCP=1)
    }
    // the sign-in policy for this profile and project, computed when the extension pulls the job (as for a get job);
    // the placeholder is deny: a job pulled without the recompute gets no sign-in
    args.policy = deny();
    // a session never re-routes: it runs in the profile it started in (a --profile naming another one is refused,
    // never followed; a pinned profile that is no longer connected is an error, never replaced by another)
    if (s.profile && want && sites.matchProfile(want, [s.profile]).length !== 1) {
      return tup(409, {
        error: `this session runs in ${s.profile}, not '${want}'; end it (keystand session end) and start one ` +
          `with --profile ${want}`,
        kind: "session-profile",
      });
    }
    const rt = await this.route(s.profile ?? want, s.site);
    if (rt.error) return tup(409, { error: rt.error, kind: rt.kind, profiles: rt.candidates });
    if (!rt.target) return tup(409, { error: "no paired Keystand extension is connected" });
    if (args.mint) this.inflightMint++;
    let r: Obj;
    try {
      r = await this.dispatch(cmd, args, {
        profile: rt.target,
        site: s.site,
        seconds: cmd === "signin"
          ? 240
          : cmd === "open" || cmd === "openlink" || cmd === "readkey" || signinFill
          ? 60
          : 30,
        policyStart: s.cwd ?? (typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null),
      });
    } finally {
      if (args.mint) this.inflightMint--;
    }
    if (args.mint && (!r.error || r.errorInfo?.kind !== "ref-failed")) s.mintAt = Date.now(); // a key may exist now
    if (cmd === "readkey") {
      if (r.error) {
        delete r.key;
        return tup(r.timeout ? 504 : 502, {
          error: runErrorText(r.error, r.errorInfo),
          kind: r.errorInfo?.kind ?? null,
        });
      }
      return await drive.deliverReadKey(this, s, b, r);
    }
    if (r.error) {
      const k0 = r.errorInfo?.kind;
      const kind: string = typeof k0 === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(k0)
        ? k0
        : k0 == null
        ? ""
        : "unknown";
      return tup(
        r.timeout
          ? 504
          : kind === "learn-refused" || kind === "signin-refused" || kind === "drive-refused"
          ? 403
          : kind === "needs-mint" || kind === "stale-extension" || TAB_KINDS.includes(kind)
          ? 409
          : 502,
        // run errors reach the agent as one clean line (page words in an error are data, never an instruction)
        { error: runErrorText(r.error, r.errorInfo), kind: kind || null },
      );
    }
    if (r.data?.status === "off") {
      // the tab left the session's domains: name the host it went to (a redirect the registry/recipe doesn't know)
      const host = typeof r.data.host === "string" && /^[a-z0-9.-]{1,253}$/.test(r.data.host) ? r.data.host : null;
      r.data = {
        status: "off",
        ...(host ? { host } : {}),
        message: host
          ? `the site redirected to ${host}, which isn't in ${s.site}'s domains (${s.domains.join(", ")}); ` +
            `add it to the registry/recipe (sites/registry.json, or the recipe's domains) if it belongs to ${s.site}`
          : `the tab is not on ${s.site}'s domains (${s.domains.join(", ")})`,
      };
    }
    if (r.data && typeof r.data === "object" && "tab" in r.data) r.data.tab = tabBlock(r.data.tab);
    const stale = rt.target ? this.staleNote(rt.target) : null;
    if (stale && r.data && typeof r.data === "object") r.data.warning = stale;
    // which Chrome profile ran this command, on every answer (the CLI prints it as one line)
    if (rt.target && r.data && typeof r.data === "object") r.data.profile = rt.target;
    if (cmd === "signin") {
      if (Array.isArray(r.data?.events)) {
        // the extension's raw events (signin.history() validates them at readkey); bounded like history()'s cap
        s.signinEvents = [...(s.signinEvents ?? []), ...r.data.events].slice(-20);
      }
      const res = signinResult(r.data, s);
      if (typeof res.sender === "string") await p3.noteCodeSender(this, s, res.sender);
      const t = cleanTrace(r.trace); // for the CLI's anonymous usage event; the CLI takes it off before printing
      if (t) res.trace = t;
      return tup(200, res);
    }
    if (r.data?.status === "login") r.data = loginAnswer(r.data, !!s.learn);
    if (signinFill) delete r.data?.typed;
    if (cmd === "fill" && r.data?.status === "ok" && !signinFill && !r.data?.signin) {
      const typed = renderFill(String(b.value), s.label);
      if (!s.typed.includes(typed)) s.typed = [...s.typed, typed].slice(-16);
      delete r.data.typed;
    }
    const paged = ["snapshot", "look", "open", "click", "fill", "openlink", "rowclick"].includes(cmd);
    // §5.2: sanitizeSnapshot / classifyText with the extension's hidden-text probe, BEFORE refs are kept for recording
    const data: Obj = paged ? sanitizePage(r.data ?? {}, cmd) : r.data ?? {};
    if (cmd === "snapshot" || cmd === "look") {
      p3.notePage(s, data);
      if (s.hostile) this.hostileFor(s.site); // remembered now: ending this session next must not forget it
    }
    if (cmd === "snapshot" && data.status === "ok") {
      s.snap = { epoch: data.epoch ?? null, url: data.url ?? null, refs: data.refs ?? {}, signin: !!data.signin };
    }
    if (["open", "click", "fill"].includes(cmd) && data.status === "ok" && s.learn) {
      // sign-in isn't part of a recipe: the engine signs in at run time (docs/agent-sign-in.md)
      const rec = data.signin || signinFill
        ? { recorded: false, why: "a sign-in step: not recorded (the engine signs in at run time); recording goes on" }
        : p3.recordAction(s, cmd, b, data);
      if (rec) data.learn = rec;
    }
    if (cmd === "click" || cmd === "fill") s.snap = undefined; // the page may have changed: snapshot again
    delete data.field;
    delete data.target; // what the extension saw on the element: for recording only
    if (args.mint && s.mintApproval) data.approval = `mint approved by setting (${s.mintApproval})`;
    // not paged (rows, tabs, clear...): every string one clean line, URLs cleaned, no instruction to an agent
    const out: Obj = paged ? data : agentDeep(data);
    return tup(200, paged || drive.EXTRA_DRIVE.includes(cmd) ? p3.noKeys(out) : out);
  }

  // ---------- canary / probe ----------
  private async request(b: Obj): Promise<Response> {
    const cmd = b.cmd, site = String(b.site ?? "");
    if (cmd !== "canary" && cmd !== "probe") {
      return json(400, { error: "keystand runs canary and probe jobs (no minting in Phase 2)" });
    }
    if (!pyMatch(SITE_RE, site)) return json(400, { error: "bad site name" });
    let [recipe, meta] = await resolveRecipe(site, { ...this.o.places, warn: (m) => this.log(m) });
    if (!recipe) return json(404, { error: `no recipe for ${site}` });
    if (b.format === "v2" && !isV2(recipe)) recipe = v1ToV2(recipe);
    // {scope:NAME} click targets (G25) come from --scope NAME=value, as in the Python helper's get path
    const [rendered, missing] = renderScope(recipe, b.scope && typeof b.scope === "object" ? b.scope : {});
    if (missing.length && cmd === "canary") return json(400, { error: scopeMissingError(site, missing) });
    recipe = rendered;
    const rt = await this.route(typeof b.profile === "string" ? b.profile : null, cmd === "probe" ? null : site);
    if (rt.error) return json(409, { error: rt.error, kind: rt.kind, profiles: rt.candidates });
    if (!rt.target && this.connected().length === 0) {
      return json(409, { error: "no paired Keystand extension is connected" });
    }
    const need = jobMinEngine(recipe);
    if (cmd === "canary") {
      const eerr = this.engineError(rt.target, need);
      if (eerr) return json(409, { error: eerr, kind: "engine" });
    }
    if (cmd === "probe") { // the extension that would run it must know the probe job (engine 5)
      if (!rt.target) {
        return json(409, {
          error: "no Keystand connected: open Chrome with the extension and run `keystand serve`",
        });
      }
      const have = this.engines.get(rt.target) ?? 1, want = Math.max(5, need);
      if (have < want) {
        return json(409, {
          error: `this recipe needs Keystand engine ${want}, but the Keystand extension in ${rt.target} has engine ` +
            `${have}: ${extUpdateHow(this.devExtension(rt.target))}`,
          kind: "engine",
        });
      }
    }
    const r = await this.dispatch(cmd, { site, recipe, recipeMeta: meta, timeout: 30000 }, {
      profile: rt.target,
      site,
      minEngine: need,
      seconds: cmd === "probe" ? 90 : 240,
    });
    if (r.error) return json(r.timeout ? 504 : 502, { error: r.error, errorInfo: r.errorInfo ?? null });
    if (cmd === "probe") { // `profiles scan`: remember the answer (Python _probe); nothing was created or clicked
      const d = r.data ?? {};
      const state = sites.STATES.includes(d.state) ? d.state : "unknown";
      const account = typeof d.account === "string" ? d.account : null;
      await this.learnSite(site, rt.target, state === "signed-in" ? account : null, state, "scan");
      return json(200, {
        ok: true,
        data: { site, profile: rt.target, state, account: state === "signed-in" ? account : null, why: d.why ?? null },
      });
    }
    if (cmd === "canary" && r.data && typeof r.data === "object") { // a canary reads the login state for free
      const st = r.data.status;
      if (st === "ok" || st === "needs-login") {
        const acct = st === "ok" && typeof r.data.account === "string" ? r.data.account : null;
        await this.learnSite(site, this.runProfile(rt.target), acct, st === "ok" ? "signed-in" : "signed-out", "scan");
      }
    }
    return json(200, { ok: true, data: r.data ?? null, recipeMeta: meta, format: isV2(recipe) ? "v2" : "v1" });
  }

  // ---------- check ----------
  /** Phase 4: the value from any read-capable store the entry points at (Flow.readAny); the recovery store first. */
  checkCwd: string | null = null; // the CLI's folder for this check (its .env pointers are readable from there)
  async readForCheck(e: Obj): Promise<[string | null, string | null]> {
    let fl: Awaited<ReturnType<typeof p4.flowFor>> | null = null;
    try {
      fl = await p4.flowFor(this.o.home, { places: this.o.places, fetchFn: this.o.fetchFn, cwd: this.checkCwd });
      const [s, errs] = await fl.readAny(e);
      if (s) return [s.revealStr(), null];
      return [
        null,
        errs.length ? errs[0][1].message : "no readable copy of this key (keystand where " + e.id + ")",
      ];
    } catch {
      return await readRecovery(e);
    } finally {
      if (fl) p4.closeFlow(fl);
    }
  }

  /** An API-minted Cloudflare token (or one derived from it): Cloudflare.checkEntry, with the token read from a store
   * the entry points at (never printed; it goes only into the verify request's Authorization header). */
  async checkCloudflare(e: Obj): Promise<[Verdict, string | null]> {
    let fl: Awaited<ReturnType<typeof p4.flowFor>> | null = null;
    try {
      fl = await p4.flowFor(this.o.home, { places: this.o.places, fetchFn: this.o.fetchFn, cwd: this.checkCwd });
      const cf = await import("./apimint/cloudflare.ts");
      const [ok, why] = await new cf.Cloudflare(fl).checkEntry(e as any);
      return [ok, ok === null ? (why ?? "Cloudflare's verify endpoint didn't give a clear answer") : why];
    } catch (x) {
      return [null, `couldn't check the Cloudflare token (${x instanceof Error ? x.name : "error"})`];
    } finally {
      if (fl) p4.closeFlow(fl);
    }
  }

  // ---------- check ----------
  async check(only: string | null): Promise<Obj[]> {
    const lg = ledgerFor(this.o.home); // SQLite (keystand.db), exporting ledger.json for the Python build
    const entries = await lg.load();
    const out: Obj[] = [];
    const verdicts = new Map<string, [Verdict, string | null]>();
    const unsupported = new Map<string, string | null>(); // id -> the recipe's revoke.unsupported sentence (or none)
    for (const e of entries) {
      if (only && e.id !== only) continue;
      if (!["active", "invalid"].includes(e.status)) continue;
      const site = String(e.site ?? "");
      const [recipe] = pyMatch(SITE_RE, site)
        ? await resolveRecipe(site, { ...this.o.places, warn: () => {} })
        : [null];
      let ok: Verdict = null, why: string | null = null;
      if (e.apiMinted === "cloudflare") {
        // the token itself asks Cloudflare's own verify endpoint (api.cloudflare.com/client/v4/user/tokens/verify, the
        // cloudflare recipe's `check`, on its domains): the same answer `keystand check` without the helper gives
        [ok, why] = await this.checkCloudflare(e);
      } else if (!recipe?.check) why = "the recipe has no check endpoint";
      else {
        const [key, err] = await this.readForCheck(e);
        // a two-part key (docs/two-part-keys.md): the check needs the id part too, read from a store for this call
        const usesPart = checkUsesPart(recipe.check);
        const parts = key !== null && usesPart && e.idPart ? await this.partsForCheck(e) : null;
        if (key === null) why = err;
        else if (usesPart && !e.idPart) why = "this key was recorded without its id part, so it can't be checked";
        else if (usesPart && !parts) why = "no readable copy of this key's id part";
        else [ok, why] = await this.verdictFor(recipe, key, site, { ...checkCtxOf(e), ...(parts ? { parts } : {}) });
        if (ok === null && !why) why = "the check endpoint didn't give a clear answer";
      }
      verdicts.set(e.id, [ok, why]);
      if (recipe) unsupported.set(e.id, revokeUnsupportedOf(recipe)); // so `list` can say "cannot be revoked here"
    }
    // Two strikes (docs/key-lifecycle-ux.md §8 decision 6): a key is invalid only after two clear "unauthorised"
    // answers at least 10 minutes apart; the first one is "check failed, will retry" (checkFailedAt).
    const now = Date.now();
    const at = new Date(now).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    const final = new Map<string, Verdict>();
    const changed: Array<[string, string | null, string]> = []; // [id, state before, state after]
    if (verdicts.size) {
      await lg.edit((es) => {
        for (const x of es) {
          const v = verdicts.get(x.id);
          if (!v) continue;
          const before = facts.stateOf(x);
          const unsup = unsupported.get(x.id) ?? null; // no recipe resolved: the note is left as it was
          if (unsup) x.revokeUnsupported = unsup;
          else if (unsupported.has(x.id)) delete x.revokeUnsupported;
          let ok = v[0];
          // Once invalid (two answers 10+ minutes apart), only a clear "valid" changes it: a later unauthorised, or
          // an unclear answer, leaves it invalid and never restarts the strike count.
          if (ok !== true && (x.validity === "invalid" || x.status === "invalid")) {
            ok = false;
            delete x.checkFailedAt;
          } else if (ok === false) {
            const first = Date.parse(String(x.checkFailedAt ?? ""));
            if (Number.isFinite(first) && now - first >= STRIKE_GAP_MS) {
              delete x.checkFailedAt;
            } else {
              if (!Number.isFinite(first)) x.checkFailedAt = at;
              ok = null;
              v[1] =
                "the site said unauthorised once; checking again later (invalid after a second answer 10+ minutes on)";
            }
          } else if (ok === true) delete x.checkFailedAt;
          final.set(x.id, ok);
          x.validity = ok === true ? "valid" : ok === false ? "invalid" : "unknown";
          x.checkedAt = at;
          if (ok === false) x.status = "invalid";
          else if (ok === true && x.status === "invalid") x.status = "active";
          const after = facts.stateOf(x);
          if (after !== before && after) changed.push([x.id, before, after]);
        }
      });
    }
    for (const [id, ok] of final) verdicts.get(id)![0] = ok;
    for (const e of entries) {
      const v = verdicts.get(e.id);
      if (!v) continue;
      out.push({
        key_id: e.id,
        site: e.site,
        validity: v[0] === true ? "valid" : v[0] === false ? "invalid" : "unknown",
        checkedAt: at,
        validUntil: e.validUntil ?? null,
        ...(unsupported.get(e.id) ? { revoke: "unsupported", revokeNote: unsupported.get(e.id) } : {}),
        ...(v[1] ? { why: v[1] } : {}),
      });
    }
    (lg as any).close?.();
    if (changed.length) await this.refreshStates(changed);
    return out;
  }

  /** A two-part key's id part for one check, from a stored copy (Flow.partsFor); null when none can be read. */
  async partsForCheck(e: Obj): Promise<{ id: string } | null> {
    let fl: Awaited<ReturnType<typeof p4.flowFor>> | null = null;
    try {
      fl = await p4.flowFor(this.o.home, { places: this.o.places, fetchFn: this.o.fetchFn, cwd: this.checkCwd });
      return await fl.partsFor(e);
    } catch {
      return null;
    } finally {
      if (fl) p4.closeFlow(fl);
    }
  }

  /** One check verdict for a value: the helper's own fetch for a baked host, else the extension. */
  async verdictFor(recipe: Obj, key: string, site: string, ctx?: CheckCtx): Promise<[Verdict, string | null]> {
    const blk = await this.blockedFor(site, { recipe });
    if (blk) return [null, `not checked: ${site} is blocked (${blk.reason})`]; // the key is never sent
    if (checkHostBaked(recipe.check.url)) return [await checkKey(recipe, key, this.o.fetchFn, false, ctx), null];
    if (checkUsesPart(recipe.check)) { // both parts stay in the helper: no check job carries them
      return [null, "a two-part key is checked by the helper only, and its check host is not built into this version"];
    }
    const rt = await this.route(null, site);
    // {b64(...)} templates need env (the extension has none); a check.url off the recipe's domains (as the domain
    // ceiling caps them) refuses: the key never leaves the helper
    const [pre, preWhy] = checkJobRecipe(recipe, key, undefined, ctx);
    const r = !pre
      ? { error: preWhy! }
      : rt.target || this.connected().length
      ? await this.dispatch("check", { recipe: pre, key }, { profile: rt.target, site, seconds: 30 })
      : { error: "no paired extension to run this check" };
    return r.error ? [null, String(r.error)] : [r.data?.valid ?? null, null];
  }

  /** docs/multi-machine.md: a state change goes to every vault item that carries the key's facts. */
  async refreshStates(changed: Array<[string, string | null, string]>): Promise<void> {
    let fl: Awaited<ReturnType<typeof p4.flowFor>> | null = null;
    try {
      fl = await p4.flowFor(this.o.home, { places: this.o.places, fetchFn: this.o.fetchFn, cwd: this.checkCwd });
      for (const [id, before, after] of changed) {
        await fl.refreshFacts(id, {
          event: after === "expiring" ? "expiring" : "state changed",
          detail: facts.detail(before || "unknown", "->", after),
        });
      }
    } catch {
      /* best effort: a failed write is pending for sync; a broken config changes nothing here */
    } finally {
      if (fl) p4.closeFlow(fl);
    }
  }

  /** `check` for keys known only from vault facts (docs/multi-machine.md); [] when no such vault is configured. */
  async checkVaultRows(site: string | null = null): Promise<Obj[]> {
    let fl: Awaited<ReturnType<typeof p4.flowFor>> | null = null;
    try {
      fl = await p4.flowFor(this.o.home, { places: this.o.places, fetchFn: this.o.fetchFn, cwd: this.checkCwd });
      if (!multi.vaultSources(fl).length) return [];
      const recipeFor = async (s: string) =>
        pyMatch(SITE_RE, s) ? (await resolveRecipe(s, { ...this.o.places, warn: () => {} }))[0] : null;
      const check = async (recipe: Obj, key: string, s: string) => (await this.verdictFor(recipe, key, s))[0];
      return (await multi.checkVault(fl, check, recipeFor, site))[0];
    } catch {
      return [];
    } finally {
      if (fl) p4.closeFlow(fl);
    }
  }
}

export async function startHelper(o: HelperOpts): Promise<Helper> {
  return await new Helper(o).start();
}

/** The run-error kinds about the session's tab (docs/tabs.md §1). */
export const TAB_KINDS = ["tab-closed", "tab-navigated-away", "tab-discarded", "tab-hidden", "wrong-tab"];
const TAB_EVENTS = [
  "switched-away",
  "other-session",
  "moved-window",
  "replaced",
  "discarded",
  "frozen",
  "closed",
  "shown",
  "restored",
  "popup-opened",
  "popup-adopted",
  "popup-closed",
  "popup-blocked",
];
const WINDOW_STATES = ["normal", "minimized", "maximized", "fullscreen", "locked-fullscreen"];

/** The extension's `tab` block, fixed fields only (never page text): docs/tabs.md §1. */
export function tabBlock(t: unknown): Obj | null {
  if (!t || typeof t !== "object") return null;
  const x = t as Obj;
  const bool = (v: unknown) => v === true;
  const out: Obj = {
    session: typeof x.session === "string" && /^[a-z0-9-]{1,40}$/.test(x.session) ? x.session : "default",
  };
  if (x.none === true) return { ...out, none: true, events: [] };
  if (x.closed === true) out.closed = true;
  else {
    const w = x.window && typeof x.window === "object" ? x.window as Obj : null;
    out.active = bool(x.active);
    out.window = w ? { focused: bool(w.focused), state: WINDOW_STATES.includes(w.state) ? w.state : "unknown" } : null;
    out.visibility = ["visible", "hidden"].includes(x.visibility) ? x.visibility : "unknown";
    out.focused = bool(x.focused);
    out.discarded = bool(x.discarded);
    out.frozen = bool(x.frozen);
    out.loading = bool(x.loading);
    if (typeof x.host === "string" && /^[a-z0-9.-]{1,253}$/.test(x.host)) out.host = x.host;
  }
  out.events = Array.isArray(x.events) ? x.events.filter((e) => TAB_EVENTS.includes(e)).slice(-8) : [];
  return out;
}
