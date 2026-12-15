// What the helper knows about one Chrome profile's extension, and what to do when it is stuck (docs/job-supervision.md).
// Pure functions, no I/O: the Helper feeds them the facts (last poll, last pulse, the job it handed out) and applies the
// answers. Two signals, deliberately separate:
//   * the POLL (GET /next): the extension's job loop asks for work. It does NOT ask while it runs a job.
//   * the PULSE (a "ka" message on the keepalive socket, every 20 s and at each job start and end): the extension's
//     service worker says what its job loop is doing (the job's id, command, site and start, or none).
// "busy" is only the helper's note that it handed out a job; the pulse is what says whether that is still true.

export const POLL_FRESH_MS = 40_000; // a poll this recent: the job loop is alive and idle
export const PULSE_FRESH_MS = 45_000; // a pulse this recent: the extension's process is alive (it pulses every 20 s)
export const STUCK_GRACE_MS = 60_000; // the extension's own backstop is the helper's wait plus the same grace
export const STUCK_MIN_MS = 90_000; // never call a job stuck sooner than this
export const RELOAD_AFTER_MS = 30_000; // an abort that did not free the loop: reload the extension
export const GIVE_UP_AFTER_MS = 90_000; // a reload that did not help either: say so (restart Chrome)

/** The job the helper handed to a profile's extension and has not heard back from. */
export interface Doing {
  id: string;
  cmd: string;
  site: string | null;
  since: number;
  budgetMs: number; // how long the helper itself waits for this job (0 = unknown)
}

/** The last pulse from a profile's extension. */
export interface Pulse {
  at: number; // when the helper received it
  job: { id: string; cmd: string; site: string | null; at: number } | null; // what the extension says it is running
  loopMs: number; // ms since the extension's job loop last turned
  controllable: boolean; // the extension understands abort and reload: its pulse carries the loop timer (an older one's does not)
}

export type ExtState = "offline" | "idle" | "busy" | "stuck";

export interface ExtView {
  state: ExtState;
  job: Doing | null;
  busyFor: number | null; // seconds the job has run (busy or stuck)
  pollAge: number | null; // seconds since the last poll
  pulseAge: number | null; // seconds since the last pulse
  clearDoing: boolean; // the caller should forget its note: the extension says it is idle, or the job was lost
}

const secs = (ms: number) => Math.round(ms / 1000);
/** An idle pulse is believed only this long after the job was handed out: a pulse sent before the extension took the
 * job can still be in flight (the extension's own "job started" pulse follows within milliseconds). */
export const IDLE_PULSE_TRUST_MS = 500;

/** One profile's state from the facts. `now` and the timestamps are ms. The job comes from two sources that are
 * reconciled: the helper's note (what it handed out, with its own wait) and the extension's pulse (what it says it is
 * running). The pulse wins when they differ, and stands alone when there is no note (a helper restarted mid-job). */
export function extView(
  now: number,
  poll: number | undefined,
  pulse: Pulse | undefined,
  doing: Doing | undefined,
): ExtView {
  const pollAge = poll ? now - poll : Infinity;
  const pulseAge = pulse ? now - pulse.at : Infinity;
  const pulseFresh = pulseAge < PULSE_FRESH_MS;
  const alive = pollAge < POLL_FRESH_MS || pulseFresh;
  const ages = {
    pollAge: Number.isFinite(pollAge) ? secs(pollAge) : null,
    pulseAge: Number.isFinite(pulseAge) ? secs(pulseAge) : null,
  };
  let job: Doing | null = doing ?? null;
  let clearDoing = false;
  if (pulseFresh && pulse!.job) {
    const pj = pulse!.job;
    if (doing && doing.id === pj.id) job = doing;
    else {
      job = { id: pj.id, cmd: pj.cmd, site: pj.site, since: pj.at, budgetMs: 0 }; // no note, or a stale one for another job
      clearDoing = !!doing;
    }
  } else if (doing && pulseFresh && now - doing.since > IDLE_PULSE_TRUST_MS) {
    // a fresh pulse that says "no job" overrules the helper's note (the answer was sent, the next poll just has not come)
    return { state: "idle", job: null, busyFor: null, ...ages, clearDoing: true };
  }
  if (job) {
    const age = now - job.since;
    const limit = Math.max(job.budgetMs + STUCK_GRACE_MS, STUCK_MIN_MS);
    if (age <= limit) return { state: "busy", job, busyFor: secs(age), ...ages, clearDoing };
    // past every deadline: stuck while the extension still shows signs of life; gone otherwise (the job is lost)
    if (alive) return { state: "stuck", job, busyFor: secs(age), ...ages, clearDoing };
    return { state: "offline", job: null, busyFor: null, ...ages, clearDoing: true };
  }
  return { state: alive ? "idle" : "offline", job: null, busyFor: null, ...ages, clearDoing };
}

/** The extension's "ka" message, validated; null for anything else. Bounded: the socket drops anything over 512 bytes. */
export function parsePulse(data: string, now: number): Pulse | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(data);
  } catch {
    return null;
  }
  if (!m || m.t !== "ka") return null;
  let job: Pulse["job"] = null;
  const j = m.j as Record<string, unknown> | null | undefined;
  if (j && typeof j === "object" && typeof j.id === "string" && j.id.length <= 64) {
    job = {
      id: j.id,
      cmd: typeof j.c === "string" ? j.c.slice(0, 24) : "?",
      site: typeof j.s === "string" && j.s ? j.s.slice(0, 40) : null,
      at: typeof j.at === "number" ? j.at : now,
    };
  }
  return {
    at: now,
    job,
    loopMs: typeof m.lp === "number" && m.lp >= 0 ? m.lp : 0,
    controllable: typeof m.lp === "number",
  };
}

/** Escalation record for a stuck profile. */
export interface Escalation {
  since: number;
  reloaded: boolean;
  gaveUp: boolean;
}
export type Step = "abort" | "reload" | "give-up";

/** The next step for a profile: abort the job at once, reload the extension if that did not free it, say so if even that
 * did not. null = nothing to do (not stuck, or waiting for the last step to work). */
export function escalate(
  esc: Escalation | undefined,
  state: ExtState,
  now: number,
): { esc: Escalation | undefined; step: Step | null } {
  if (state !== "stuck") return { esc: undefined, step: null };
  if (!esc) return { esc: { since: now, reloaded: false, gaveUp: false }, step: "abort" };
  if (!esc.reloaded && now - esc.since >= RELOAD_AFTER_MS) return { esc: { ...esc, reloaded: true }, step: "reload" };
  if (esc.reloaded && !esc.gaveUp && now - esc.since >= RELOAD_AFTER_MS + GIVE_UP_AFTER_MS) {
    return { esc: { ...esc, gaveUp: true }, step: "give-up" };
  }
  return { esc, step: null };
}
