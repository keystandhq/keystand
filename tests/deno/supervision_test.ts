// Job supervision, helper side (docs/job-supervision.md). Part 1: the pure rules in src/helper/extstate.ts. Part 2: the
// Helper with a fake extension that really polls over HTTP and holds a real keepalive WebSocket: the caller giving up
// cancels the job in the extension, a stuck job is aborted then reloaded, `unstick`, reload over the socket, and the
// pulse overruling a stale "busy". Temp HOME, random port; nothing here touches 8798 or the real ~/.keystand.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { reloadRoute } from "../../src/helper/drive.ts";
import { profileStateText } from "../../src/cli/profiles.ts";
import {
  escalate,
  extView,
  GIVE_UP_AFTER_MS,
  parsePulse,
  POLL_FRESH_MS,
  PULSE_FRESH_MS,
  RELOAD_AFTER_MS,
  STUCK_GRACE_MS,
  STUCK_MIN_MS,
} from "../../src/helper/extstate.ts";

allowTestRoots();
type Obj = Record<string, any>;
const only = { sanitizeOps: false, sanitizeResources: false };
const NOW = 1_000_000_000_000;
const doing = (since: number, budgetMs = 10_000) => ({ id: "j1", cmd: "revoke", site: "maptiler", since, budgetMs });
const pulse = (at: number, job: boolean) => ({
  controllable: true,
  at,
  job: job ? { id: "j1", cmd: "revoke", site: "maptiler", at: NOW } : null,
  loopMs: 0,
});

// ---------- the pure rules ----------

Deno.test("extView: idle while it polls, offline when nothing is heard", () => {
  assertEquals(extView(NOW, NOW - 5_000, undefined, undefined).state, "idle");
  assertEquals(extView(NOW, undefined, pulse(NOW - 10_000, false), undefined).state, "idle", "a pulse alone is life");
  assertEquals(
    extView(NOW, NOW - POLL_FRESH_MS - 1, pulse(NOW - PULSE_FRESH_MS - 1, false), undefined).state,
    "offline",
  );
  assertEquals(extView(NOW, undefined, undefined, undefined).state, "offline");
});

Deno.test("extView: busy within the job's own wait plus the grace; stuck past it while the extension still pulses", () => {
  const d = doing(NOW - 20_000, 120_000);
  const busy = extView(NOW, NOW - 25_000, pulse(NOW - 5_000, true), d);
  assertEquals([busy.state, busy.busyFor], ["busy", 20]);
  const late = doing(NOW - (120_000 + STUCK_GRACE_MS + 5_000), 120_000);
  const stuck = extView(NOW, undefined, pulse(NOW - 5_000, true), late);
  assertEquals([stuck.state, stuck.busyFor, stuck.job?.cmd], ["stuck", 185, "revoke"]);
  // an unknown wait (0) is still never called stuck sooner than STUCK_MIN_MS
  assertEquals(extView(NOW, undefined, pulse(NOW - 5_000, true), doing(NOW - (STUCK_MIN_MS - 1_000), 0)).state, "busy");
  assertEquals(
    extView(NOW, undefined, pulse(NOW - 5_000, true), doing(NOW - (STUCK_MIN_MS + 1_000), 0)).state,
    "stuck",
  );
});

Deno.test("extView: a fresh pulse that says 'no job' overrules the helper's note; a job nobody has heard of is lost, not busy forever", () => {
  const v = extView(NOW, NOW - 30_000, pulse(NOW - 2_000, false), doing(NOW - 60_000));
  assertEquals([v.state, v.clearDoing, v.job], ["idle", true, null]);
  // the old behaviour: no poll, no pulse, a note from long ago -> "busy" and "connected" forever
  const lost = extView(NOW, NOW - 600_000, undefined, doing(NOW - 600_000, 10_000));
  assertEquals([lost.state, lost.clearDoing], ["offline", true]);
  // too soon to trust an idle pulse (it may have been sent before the extension took the job)
  assertEquals(extView(NOW, NOW - 3_000, pulse(NOW - 100, false), doing(NOW - 300)).state, "busy");
  assertEquals(extView(NOW, NOW - 3_000, pulse(NOW - 100, false), doing(NOW - 800)).state, "idle");
});

Deno.test("extView: the pulse stands alone when there is no note (a helper restarted mid-job), and wins over a stale one", () => {
  const solo = extView(NOW, undefined, pulse(NOW - 2_000, true), undefined);
  assertEquals([solo.state, solo.job?.cmd, solo.job?.site, solo.clearDoing], ["busy", "revoke", "maptiler", false]);
  const old = extView(NOW, undefined, {
    ...pulse(NOW - 2_000, true),
    job: { id: "j2", cmd: "get", site: "x", at: NOW - 30_000 },
  }, doing(NOW - 600_000));
  assertEquals([old.state, old.job?.id, old.clearDoing], ["busy", "j2", true], "the stale note is for another job");
  const stuckSolo = extView(NOW, undefined, {
    ...pulse(NOW - 2_000, true),
    job: { id: "j3", cmd: "revoke", site: "x", at: NOW - 10 * 60_000 },
  }, undefined);
  assertEquals(stuckSolo.state, "stuck", "an unknown wait: stuck after the minimum");
});

Deno.test("an older extension's pulse (no loop timer) is not controllable, so abort and reload fall back instead of vanishing", () => {
  assertEquals(parsePulse('{"t":"ka"}', NOW)!.controllable, false);
  assertEquals(parsePulse('{"t":"ka","j":null,"lp":0}', NOW)!.controllable, true);
});

Deno.test("parsePulse: the extension's ka, validated and bounded; anything else is null", () => {
  const p = parsePulse(
    JSON.stringify({ t: "ka", j: { id: "a".repeat(32), c: "revoke", s: "maptiler", at: 5 }, lp: 1234 }),
    NOW,
  )!;
  assertEquals([p.job?.id, p.job?.cmd, p.job?.site, p.job?.at, p.loopMs, p.at], [
    "a".repeat(32),
    "revoke",
    "maptiler",
    5,
    1234,
    NOW,
  ]);
  assertEquals(parsePulse('{"t":"ka","j":null,"lp":0}', NOW)!.job, null);
  assertEquals(parsePulse('{"t":"ka"}', NOW)!.job, null, "no job field is idle");
  assertEquals(parsePulse('{"t":"ping"}', NOW), null);
  assertEquals(parsePulse("not json", NOW), null);
  assertEquals(
    parsePulse(JSON.stringify({ t: "ka", j: { id: "x".repeat(200) } }), NOW)!.job,
    null,
    "an oversized id is dropped",
  );
  assertEquals(parsePulse(JSON.stringify({ t: "ka", j: { id: "a", c: "x".repeat(99) } }), NOW)!.job!.cmd.length, 24);
});

Deno.test("escalate: abort at once, reload 30 s later, say so after 90 s more; recovering clears it", () => {
  let esc;
  let r = escalate(esc, "stuck", NOW);
  assertEquals(r.step, "abort");
  esc = r.esc;
  assertEquals(escalate(esc, "stuck", NOW + RELOAD_AFTER_MS - 1).step, null, "give the abort time to work");
  r = escalate(esc, "stuck", NOW + RELOAD_AFTER_MS);
  assertEquals(r.step, "reload");
  esc = r.esc;
  assertEquals(escalate(esc, "stuck", NOW + RELOAD_AFTER_MS + 1).step, null, "the reload is sent once");
  r = escalate(esc, "stuck", NOW + RELOAD_AFTER_MS + GIVE_UP_AFTER_MS);
  assertEquals(r.step, "give-up");
  assertEquals(escalate(r.esc, "stuck", NOW + 10 * RELOAD_AFTER_MS).step, null, "and said once");
  assertEquals(escalate(esc, "idle", NOW + 5_000), { esc: undefined, step: null }, "freed: the record is forgotten");
  assertEquals(escalate(esc, "busy", NOW + 5_000), { esc: undefined, step: null });
});

Deno.test("keystand profiles words: idle, busy with its age, STUCK with what to do, not connected; an older helper's entry still reads", () => {
  const on = { connected: true, lastPoll: 6 };
  assertEquals(profileStateText({ ...on, state: "idle" }), "idle (polled 6s ago)");
  assertEquals(
    profileStateText({ ...on, state: "busy", doing: { cmd: "revoke", site: "maptiler" }, busyFor: 12 }),
    "busy: revoke maptiler (12 s)",
  );
  assertEquals(
    profileStateText({ ...on, state: "stuck", doing: { cmd: "revoke", site: "maptiler" }, busyFor: 2040 }),
    "STUCK: revoke maptiler (34 min)",
  );
  assertEquals(profileStateText({ connected: false }), "not connected");
  assertEquals(
    profileStateText({ ...on, doing: { cmd: "get", site: "groq" } }),
    "busy: get groq",
    "no state field (an older helper)",
  );
  assertEquals(profileStateText(on), "idle (polled 6s ago)");
});

// ---------- the Helper with a fake extension ----------

const PROFILE = "me@example.com";
const EXT = "chrome-extension://fakeextensionid";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  const home = await Deno.makeTempDir({ prefix: "keystand-sup-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  const reg = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: reg,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 30,
    jobSeconds: 30,
    feedEverySeconds: null,
    log: () => {},
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    fetch(base + path, {
      method: "POST",
      headers: { "X-Keystand": "1", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const token = "ab".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await post("/pair/request", { code, token, profile: PROFILE, engine: ENGINE, version: "0.2.0" }, { Origin: EXT });
  await post("/pair/confirm", { code }, { "X-Keystand-Token": cli });
  const hdr = { "X-Keystand": "1", "X-Keystand-Token": token, Origin: EXT };
  const msgs: Obj[] = [];
  let ws: WebSocket | null = null;
  const openSocket = async () => {
    // deno-lint-ignore no-explicit-any
    ws = new (WebSocket as any)(`ws://127.0.0.1:${h.port}/ws`, { headers: { Origin: EXT } }) as WebSocket;
    ws.onopen = () => ws!.send(JSON.stringify({ t: "hello", token }));
    ws.onmessage = (e) => {
      try {
        msgs.push(JSON.parse(String(e.data)));
      } catch { /* not json */ }
    };
    for (let i = 0; i < 40 && !msgs.some((m) => m.t === "ready"); i++) await sleep(50);
    assert(msgs.some((m) => m.t === "ready"), "the socket was accepted");
  };
  await openSocket();
  ws!.send(JSON.stringify({ t: "ka", j: null, lp: 0 })); // a current extension pulses as soon as the helper says "ready"
  await sleep(100);
  return {
    h,
    cli,
    base,
    msgs,
    /** the fake extension asks for work (a long-poll of ~1 s); returns the job or null */
    poll: async (): Promise<Obj | null> => {
      const r = await fetch(`${base}/next`, {
        headers: { ...hdr, "X-Keystand-Profile": PROFILE, "X-Keystand-Engine": String(ENGINE) },
      });
      if (r.status !== 200) {
        await r.body?.cancel();
        return null;
      }
      const job = await r.json();
      await (await fetch(`${base}/ack`, {
        method: "POST",
        headers: { ...hdr, "Content-Type": "application/json" },
        body: JSON.stringify({ id: job.id }),
      })).body?.cancel();
      return job;
    },
    send: (m: Obj) => ws!.send(JSON.stringify(m)),
    waitMsg: async (pred: (m: Obj) => boolean, ms = 4_000): Promise<Obj | null> => {
      for (let t = 0; t < ms; t += 50) {
        const m = msgs.find(pred);
        if (m) return m;
        await sleep(50);
      }
      return null;
    },
    closeSocket: async () => {
      ws!.close();
      await sleep(300);
    },
    stop: async () => {
      try {
        ws?.close();
      } catch { /* closed */ }
      await h.stop();
    },
  };
}

Deno.test({
  name:
    "the caller giving up cancels the job in the extension over the socket; an idle pulse then clears the helper's note",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      const p = t.h.dispatch("check", {}, { profile: PROFILE, seconds: 1 });
      let job = null;
      for (let i = 0; i < 5 && !job; i++) job = await t.poll();
      assert(job, "the fake extension took the job");
      assertEquals(job.deadlineMs, 1000, "the helper tells the extension how long it will wait");
      assertEquals(t.h.view(PROFILE).state, "busy");
      assertEquals(t.h.view(PROFILE).job?.id, job.id);
      const r = await p;
      assert(r.timeout, "the caller gave up");
      const abort = await t.waitMsg((m) => m.t === "abort");
      assert(abort, "the helper told the extension to stop");
      assertEquals(abort.job, job.id);
      t.send({ t: "ka", j: null, lp: 0 }); // the extension: stopped, idle
      await sleep(150);
      assertEquals(t.h.view(PROFILE).state, "idle");
      assertEquals(t.h.doing.size, 0, "the stale note is gone");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "an answered job clears 'busy' at once (the result, not the next poll)",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      const p = t.h.dispatch("check", {}, { profile: PROFILE, seconds: 20 });
      let job = null;
      for (let i = 0; i < 5 && !job; i++) job = await t.poll();
      assert(job);
      assertEquals(t.h.view(PROFILE).state, "busy");
      const res = await fetch(`${t.base}/result`, {
        method: "POST",
        headers: {
          "X-Keystand": "1",
          "X-Keystand-Token": "ab".repeat(32),
          Origin: EXT,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: job.id, data: { ok: true } }),
      });
      await res.body?.cancel();
      assertEquals((await p).data, { ok: true });
      assertEquals(t.h.view(PROFILE).state, "idle", "no waiting for the extension's next poll");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "a job stuck past every deadline is aborted, then the extension is reloaded, over the socket",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      // the helper handed out a job long ago (its own wait was 10 s) and the extension still reports it as running
      t.h.doing.set(PROFILE, {
        id: "stuck1",
        cmd: "revoke",
        site: "maptiler",
        since: Date.now() - 10 * 60_000,
        budgetMs: 10_000,
      });
      t.send({ t: "ka", j: { id: "stuck1", c: "revoke", s: "maptiler", at: Date.now() - 10 * 60_000 }, lp: 600_000 });
      await sleep(150);
      assertEquals(t.h.view(PROFILE).state, "stuck");
      // deno-lint-ignore no-explicit-any
      (t.h as any).superviseExtensions();
      const abort = await t.waitMsg((m) => m.t === "abort");
      assert(abort && abort.job === "stuck1", "first step: cancel the job");
      assert(!t.msgs.some((m) => m.t === "reload"), "not reloaded yet");
      // the abort did not help: 31 s later the next supervision pass reloads it
      // deno-lint-ignore no-explicit-any
      (t.h as any).escalations.get(PROFILE).since -= RELOAD_AFTER_MS + 1_000;
      // deno-lint-ignore no-explicit-any
      (t.h as any).superviseExtensions();
      assert(await t.waitMsg((m) => m.t === "reload"), "second step: reload");
      // once it is free again the record is forgotten
      t.send({ t: "ka", j: null, lp: 0 });
      await sleep(150);
      // deno-lint-ignore no-explicit-any
      (t.h as any).superviseExtensions();
      // deno-lint-ignore no-explicit-any
      assertEquals((t.h as any).escalations.size, 0);
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "keystand unstick: aborts a running job and returns when the extension reports idle",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      const p = t.h.dispatch("check", {}, { profile: PROFILE, seconds: 30 });
      let job = null;
      for (let i = 0; i < 5 && !job; i++) job = await t.poll();
      assert(job);
      t.send({ t: "ka", j: { id: job.id, c: "check", s: "", at: Date.now() }, lp: 0 });
      const u = t.h.unstick(PROFILE, true); // --now: it is only busy, not stuck
      const abort = await t.waitMsg((m) => m.t === "abort");
      assert(abort && abort.job === job.id);
      t.send({ t: "ka", j: null, lp: 0 }); // the extension obeyed
      const r = await u;
      assertEquals([r.action, r.job], ["aborted", "check"]);
      t.h.jobs.items.length = 0;
      p.catch(() => {});
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name:
    "keystand unstick leaves a merely busy job alone (someone's work in progress); a stuck one it frees without --now",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      const p = t.h.dispatch("check", {}, { profile: PROFILE, seconds: 30 });
      let job = null;
      for (let i = 0; i < 5 && !job; i++) job = await t.poll();
      assert(job);
      t.send({ t: "ka", j: { id: job.id, c: "check", s: "", at: Date.now() }, lp: 0 });
      await sleep(100);
      const r = await t.h.unstick(PROFILE);
      assertEquals([r.action, r.job], ["busy", "check"]);
      assert(!t.msgs.some((m) => m.t === "abort"), "nothing was cancelled");
      t.h.jobs.items.length = 0;
      p.catch(() => {});
      // the same call frees a stuck one: handed out 10 minutes ago with a 10 s wait
      t.h.doing.set(PROFILE, {
        id: "stuck2",
        cmd: "revoke",
        site: "maptiler",
        since: Date.now() - 10 * 60_000,
        budgetMs: 10_000,
      });
      t.send({ t: "ka", j: { id: "stuck2", c: "revoke", s: "maptiler", at: Date.now() - 10 * 60_000 }, lp: 600_000 });
      await sleep(100);
      assertEquals(t.h.view(PROFILE).state, "stuck");
      const u = t.h.unstick(PROFILE);
      const abort = await t.waitMsg((m) => m.t === "abort" && m.job === "stuck2");
      assert(abort, "a stuck job is cancelled without --now");
      t.send({ t: "ka", j: null, lp: 0 });
      assertEquals((await u).action, "aborted");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "keystand unstick with no socket says so; an idle extension needs nothing",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      assertEquals((await t.h.unstick(PROFILE)).action, "none");
      const p = t.h.dispatch("check", {}, { profile: PROFILE, seconds: 30 });
      let job = null;
      for (let i = 0; i < 5 && !job; i++) job = await t.poll();
      assert(job);
      await t.closeSocket();
      const r = await t.h.unstick(PROFILE, true);
      assertEquals(r.action, "failed");
      assert(String(r.hint).includes("restart Chrome"));
      p.catch(() => {});
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "keystand reload goes over the socket when there is one (it works even while the job loop is busy)",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      t.send({ t: "ka", j: null, lp: 0 }); // the extension's first pulse: the helper now knows the profile
      await sleep(150);
      const [code, body] = await reloadRoute(t.h, { profile: PROFILE });
      assertEquals([code, body.reloading, body.via], [200, true, "socket"]);
      assert(await t.waitMsg((m) => m.t === "reload"), "the extension was told to reload");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name:
    "with an older extension (its pulse has no loop timer) reload falls back to a job instead of vanishing into the socket",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      t.send({ t: "ka" }); // what an older extension sends: no job field, no loop timer
      await sleep(150);
      assertEquals(t.h.sendToExtension(PROFILE, { t: "reload" }), false, "not controllable: nothing is sent");
      const p = reloadRoute(t.h, { profile: PROFILE });
      let job = null;
      for (let i = 0; i < 5 && !job; i++) job = await t.poll();
      assert(job, "the reload went out as a job");
      assertEquals(job.cmd, "reload");
      const res = await fetch(`${t.base}/result`, {
        method: "POST",
        headers: {
          "X-Keystand": "1",
          "X-Keystand-Token": "ab".repeat(32),
          Origin: EXT,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: job.id, data: { reloading: true } }),
      });
      await res.body?.cancel();
      const [code, body] = await p;
      assertEquals([code, body.reloading, body.via], [200, true, undefined]);
      assert(!t.msgs.some((m) => m.t === "reload"), "nothing went over the socket");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name:
    "a profile that only pulses (its job loop is busy on a long job) still counts as connected; /profiles reports the state",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      t.h.workers.delete(PROFILE); // no poll for a long while: the loop is inside a job
      t.send({ t: "ka", j: { id: "j9", c: "get", s: "maptiler", at: Date.now() }, lp: 5_000 });
      await sleep(150);
      assertEquals(t.h.connected(), [PROFILE]);
      assertEquals(t.h.view(PROFILE).job?.cmd, "get", "the pulse alone says what it is doing (the helper has no note)");
      const r = await fetch(`${t.base}/profiles`, { headers: { "X-Keystand": "1", "X-Keystand-Token": t.cli } });
      const rows = await r.json();
      assertEquals(rows.length, 1);
      assertEquals(rows[0].profile, PROFILE);
      assertEquals(rows[0].state, "busy");
      assert(typeof rows[0].pulseAge === "number");
    } finally {
      await t.stop();
    }
  },
});
