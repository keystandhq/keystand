// keyrack rotate (tests/test_rotate.py): the Rotator state machine in src/helper/rotate.ts with fake mint / check /
// revoke / lastUsed and the fake CLIs, on both ledgers. Success, failure at each step, resume (after an interrupted
// mint or write), grace, still-in-use, unconfirmed and by-hand places, dry run, the G9 preflight (a locked store
// refuses before anything is minted) and the G11 usage-aware finish; no value anywhere in the output or the ledger.
// kgstores/rotate.py is the oracle for the finish rows over a G11 matrix with a fixed clock.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertThrows } from "./_assert.ts";
import { both, flowOf, git, py, type World } from "./_flowkit.ts";
import { type Flow, Project, result } from "../../src/helper/flow.ts";
import { DAY, expiring, parseDuration, Rotator, type RotatorInit } from "../../src/helper/rotate.ts";
import { Secret } from "../../src/helper/stores/base.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "kgr_" + hexu() + "M3" + hexu().slice(0, 10);
const KEY2 = "kgr_" + hexu() + "N4" + hexu().slice(0, 10);
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);
const MIN = 60_000;

interface RW extends World {
  fl: Flow;
  oldId: string;
  calls: { mint: number; revoke: string[]; check: number };
  mintValue: string;
  mintError: string | null;
  checkResult: boolean | null;
  revokeOk: boolean;
  usedAt: number | null;
  t: number;
}

async function setup(w0: World, to = "env,gh-secret:repo=me/app,fly:app=app1"): Promise<RW> {
  const fl = await flowOf(w0);
  const r = await fl.get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${w0.proj}/.env`,
    to,
    mint: () => Promise.resolve({ key: KEY }),
    label: "svc",
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  return Object.assign(w0, {
    fl,
    oldId: r.key_id,
    calls: { mint: 0, revoke: [] as string[], check: 0 },
    mintValue: KEY2,
    mintError: null,
    checkResult: true,
    revokeOk: true,
    usedAt: null,
    t: T0,
  });
}

function hooks(w: RW): RotatorInit {
  return {
    mint: async (old, label) => {
      w.calls.mint++;
      if (w.mintError === "raise") throw new Error("extension went away");
      if (w.mintError) return result("error", { site: old.site, error: w.mintError });
      return await w.fl.importKey(old.site, new Secret(w.mintValue), { varName: old.var, label });
    },
    check: () => {
      w.calls.check++;
      return Promise.resolve(w.checkResult);
    },
    revoke: async (e) => {
      w.calls.revoke.push(e.id);
      if (!w.revokeOk) return result("error", { site: e.site, error: "site said no" });
      const [deleted, pending] = await w.fl.cleanup(e.id, await Project.at(w.fl.cfg, { start: w.proj }));
      return result(pending.length ? "partial" : "ok", {
        action: "revoked",
        site: e.site,
        entry: e,
        delivered: deleted,
        pending,
      });
    },
    lastUsed: () => Promise.resolve(w.usedAt),
    recipes: { example: { envVar: "EXAMPLE_API_KEY" } },
    clock: () => w.t,
  };
}

const rt = (w: RW, o: Partial<RotatorInit> = {}) => new Rotator(w.fl, { ...hooks(w), ...o });
const old = async (w: RW) => (await w.fl.ledger.get(w.oldId))!;
const entry = async (w: RW, id: string) => (await w.fl.ledger.get(id))!;
const ledgerText = async (w: RW) => JSON.stringify(await w.ledger.load());

async function clean(w: RW, ...texts: string[]) {
  let file = "";
  try {
    file = await Deno.readTextFile(`${w.home}/ledger.json`);
  } catch { /* none yet */ }
  for (const t of [...texts, file, await ledgerText(w)]) {
    for (const k of [KEY, KEY2]) {
      assert(!t.includes(k), "a key leaked");
      assert(!t.includes(k.slice(6, -6)), "a key piece leaked");
    }
  }
}

async function rotate(w: RW, o: Record<string, any> = {}) {
  const res = await rt(w).rotate(await old(w), { repo: w.proj, grace: 3 * DAY, ...o });
  await clean(w, JSON.stringify(res));
  return res;
}

const envText = (w: RW) => Deno.readTextFile(`${w.proj}/.env`);
const ghValue = async (w: RW) => (await w.f.store("gh")).secrets["me/app|EXAMPLE_API_KEY"].value;
const fly = async (w: RW) => await w.f.store("fly");

// ---------------- rotate ----------------
both("rotate: success writes every confirmed place and retires the old key", async (w0) => {
  const w = await setup(w0);
  const res = await rotate(w);
  assertEquals(res.status, "ok", JSON.stringify(res));
  const nw = await entry(w, res.new_key_id);
  assertEquals([nw.label, nw.rotatedFrom, nw.status], ["svc", w.oldId, "active"]);
  assert(String(nw.fingerprint).startsWith("h1:"));
  assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY2}`));
  assertEquals(await ghValue(w), KEY2);
  assertEquals((await fly(w))["app1|EXAMPLE_API_KEY"], KEY2);
  const o = await old(w);
  assertEquals([o.status, o.rotation.state, o.rotation.graceUntil], [
    "retiring",
    "retiring",
    "2026-12-08T12:00:00+00:00",
  ]);
  assertEquals(o.rotation.targets.map((t: any) => t.store).sort(), ["env", "fly", "gh-secret"]);
  assert(o.rotation.targets.every((t: any) => t.state === "done"));
  assertEquals(res.after.filter((a: any) => a.store === "fly").map((a: any) => a.command), [
    "fly secrets deploy -a app1",
  ]);
  assertEquals(w.calls.revoke, []); // never revoked right away
});

both("rotate: dry run changes nothing", async (w0) => {
  const w = await setup(w0);
  const before = await ledgerText(w);
  const res = await rotate(w, { dryRun: true });
  assertEquals(res.action, "dry-run");
  assertEquals(res.plan.write.map((t: any) => t.store).sort(), ["env", "fly", "gh-secret"]);
  assertEquals(await ledgerText(w), before);
  assertEquals(w.calls.mint, 0);
});

both("rotate: a failed mint puts the old key back", async (w0) => {
  const w = await setup(w0);
  for (const err of ["raise", "no account"]) {
    w.mintError = err;
    const res = await rotate(w);
    assertEquals([res.status, res.exit], ["error", 1]);
    const o = await old(w);
    assertEquals([o.status, o.rotation.state], ["active", "aborted"]);
    assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY}`));
  }
  assertEquals(w.calls.mint, 2);
});

both("rotate: a failed check revokes the new key and keeps the old", async (w0) => {
  const w = await setup(w0);
  w.checkResult = false;
  const res = await rotate(w);
  assertEquals(res.status, "error");
  assertEquals(w.calls.revoke, [res.new_key_id]);
  assertEquals((await old(w)).status, "active");
  assertEquals((await entry(w, res.new_key_id)).status, "revoked");
  assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY}`));
});

both("rotate: a failed check whose revoke fails leaves an orphan", async (w0) => {
  const w = await setup(w0);
  w.checkResult = false;
  w.revokeOk = false;
  const res = await rotate(w);
  const nw = await entry(w, res.new_key_id);
  assertEquals([nw.status, nw.label, nw.siteLabel], ["orphan", `orphan-${nw.id}`, "svc"]);
  assertEquals((await old(w)).status, "active");
  assert(res.notes.some((n: string) => n.includes("orphan")));
  // an orphan is never reused
  const r = await w.fl.get("example", { varName: "EXAMPLE_API_KEY", to: "keychain", reuseOnly: true });
  assertEquals([r.action, r.key_id], ["reused", w.oldId]);
});

both("rotate: a check that can't run is 'unknown', not a failure", async (w0) => {
  const w = await setup(w0);
  w.checkResult = null;
  let res = await rotate(w);
  assertEquals(res.status, "ok");
  assert(res.notes.includes("the site has no check endpoint: the new key wasn't tested"));
  // a check that throws: the same
  const w2 = w;
  w2.mintValue = "kgr_" + hexu() + "P5" + hexu().slice(0, 10);
  const nid = res.new_key_id;
  res = await rt(w2, { check: () => Promise.reject(new Error("no network")) }).rotate(await entry(w2, nid), {
    repo: w2.proj,
    grace: 0,
  });
  assertEquals(res.status, "ok", JSON.stringify(res));
});

both("rotate: a failure midway is partial and resumable", async (w0) => {
  const w = await setup(w0);
  await w.f.scenario({ gh: { mode: "logged_out", match: "secret set" } });
  const res = await rotate(w);
  assertEquals([res.status, res.exit], ["partial", 3]);
  assertEquals(res.failed.map((f: any) => f.store), ["gh-secret"]);
  assertEquals(res.human.then, `keyrack rotate --resume ${w.oldId}`);
  const o = await old(w);
  assertEquals(o.rotation.state, "writing");
  const st = Object.fromEntries(o.rotation.targets.map((t: any) => [t.store, t.state]));
  assertEquals(st, { env: "done", fly: "done", "gh-secret": "failed" });
  assert((await entry(w, res.new_key_id)).pending.some((p: any) => p.store === "gh-secret"));
  // finish must not revoke a key whose rotation isn't written everywhere
  w.t = T0 + 10 * DAY;
  const fin = await rt(w).finish();
  assertEquals([fin.keys[0].result, fin.status], ["waiting", "needs_human"]);
  assertEquals(w.calls.revoke, []);
  await w.f.scenario({});
  const res2 = await rt(w).resume(await old(w), { cwd: w.proj });
  assertEquals(res2.status, "ok", JSON.stringify(res2));
  assertEquals(res2.notes[0], "resumed");
  assertEquals(await ghValue(w), KEY2);
  assertEquals((await old(w)).rotation.state, "retiring");
  // nothing left to resume
  const res3 = await rt(w).resume(await old(w), { cwd: w.proj });
  assertEquals([res3.action, res3.notes], ["nothing-to-resume", ["rotation state is retiring; nothing to resume"]]);
});

both("rotate: resume of an env write outside its project fails, inside it works", async (w0) => {
  const w = await setup(w0);
  await w.f.scenario({ gh: { mode: "logged_out", match: "secret set" } });
  await rotate(w);
  await w.f.scenario({});
  // mark env as not done: it must be written from inside the project
  await w.fl.ledger.update(w.oldId, (x) => {
    for (const t of x.rotation.targets) if (t.store === "env") t.state = "todo";
  });
  let res = await rt(w).resume(await old(w), { cwd: w.home });
  assertEquals(res.status, "partial");
  assertEquals(res.failed, [{
    store: "env",
    name: "EXAMPLE_API_KEY",
    error: "run `keyrack rotate --resume` inside that project (its .env is there)",
  }]);
  res = await rt(w).resume(await old(w), { cwd: w.proj });
  assertEquals(res.status, "ok", JSON.stringify(res));
  assertEquals(res.written.map((x: any) => x.store), ["env"]);
});

both("rotate: resume after an interrupted mint with no new key aborts", async (w0) => {
  const w = await setup(w0);
  await w.fl.ledger.update(w.oldId, (x) => {
    x.status = "retiring";
    x.rotation = { id: "r1", state: "minting", startedAt: new Date().toISOString(), targets: [], graceSeconds: 0 };
  });
  const res = await rt(w).resume(await old(w));
  assertEquals([res.status, res.action], ["needs_human", "aborted"]);
  assertEquals((await old(w)).status, "active");
  assertEquals((await old(w)).rotation.state, "aborted");
});

both("rotate: resume after an interrupted mint finds the new key and writes it", async (w0) => {
  const w = await setup(w0);
  const plan = await rt(w).plan(await old(w), w.proj);
  await w.fl.ledger.update(w.oldId, (x) => {
    x.status = "retiring";
    x.perms = ["read"];
    x.scope = { project: "p1" };
    x.permsSource = "user";
    x.rotation = {
      id: "r1",
      state: "minting",
      startedAt: "2000-01-01T00:00:00+00:00",
      targets: plan.targets.map(({ where: _w, ...t }: any) => t),
      graceSeconds: 0,
    };
  });
  // the mint went through (the new key is in the ledger, under the same label) but the rotation never heard back
  const nr = await w.fl.importKey("example", new Secret(KEY2), { varName: "EXAMPLE_API_KEY", label: "svc" });
  assertEquals(nr.status, "ok");
  const res = await rt(w).resume(await old(w), { cwd: w.proj });
  assertEquals(res.status, "ok", JSON.stringify(res));
  assertEquals(res.new_key_id, nr.key_id);
  assertEquals(res.notes[0], "resumed after an interrupted mint (the new key was found in the ledger)");
  const nw = await entry(w, nr.key_id);
  // label / perms / scope carried over
  assertEquals([nw.rotatedFrom, nw.label, nw.perms, nw.scope, nw.permsSource], [
    w.oldId,
    "svc",
    ["read"],
    { project: "p1" },
    "user",
  ]);
  assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY2}`));
  assertEquals(await ghValue(w), KEY2);
  assertEquals((await old(w)).rotation.state, "retiring");
  await clean(w, JSON.stringify(res));
});

both("rotate: the new key takes the old one's label, perms and profile", async (w0) => {
  const w = await setup(w0);
  await w.fl.ledger.update(w.oldId, (x) => {
    x.perms = ["read", "write"];
    x.scope = {};
    x.permsSource = "recipe";
    x.permsAt = "2026-12-01T00:00:00+00:00";
    x.profile = "work";
  });
  // the mint records the new key under a site label of its own
  const res = await rt(w, {
    mint: (o) => w.fl.importKey(o.site, new Secret(KEY2), { varName: o.var, label: "site-given" }),
  }).rotate(await old(w), { repo: w.proj, grace: 0 });
  assertEquals(res.status, "ok", JSON.stringify(res));
  const nw = await entry(w, res.new_key_id);
  assertEquals(
    [nw.label, nw.siteLabel, nw.perms, nw.permsSource, nw.permsAt, nw.profile, nw.var],
    ["svc", "site-given", ["read", "write"], "recipe", "2026-12-01T00:00:00+00:00", "work", "EXAMPLE_API_KEY"],
  );
});

both("rotate: finish respects grace and usage", async (w0) => {
  const w = await setup(w0);
  const res = await rotate(w);
  const r = rt(w);
  let fin = await r.finish();
  assertEquals([fin.keys[0].result, fin.keys[0].why], ["waiting", "grace period until 2026-12-08T12:00:00+00:00"]);
  w.t = T0 + 4 * DAY;
  w.usedAt = T0 + DAY; // used after the rotation (writtenAt is the injected clock's now): something still has it
  fin = await r.finish();
  assertEquals([fin.keys[0].result, fin.exit], ["still-used", 2]);
  assert(fin.keys[0].why.includes(`keystand where ${w.oldId}`));
  assertEquals(w.calls.revoke, []);
  w.usedAt = T0 - DAY; // last used before the rotation (deterministic; Date.now() passed T0 + DAY on 2026-12-06 evening)
  fin = await r.finish();
  assertEquals([fin.keys[0].result, fin.exit, fin.keys[0].usage], [
    "revoked",
    0,
    "checked: not used since the rotation",
  ]);
  assertEquals(w.calls.revoke, [w.oldId]);
  assertEquals((await old(w)).status, "revoked");
  // places the new key took over stay (superseded), with the new value
  assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY2}`));
  assertEquals(await ghValue(w), KEY2);
  assertEquals((await entry(w, res.new_key_id)).status, "active");
  assertEquals((await rt(w).finish()).keys, []);
});

both("rotate: grace 0 with no usage signal revokes on the grace alone", async (w0) => {
  const w = await setup(w0);
  await rotate(w, { grace: 0 });
  const fin = await rt(w).finish();
  assertEquals([fin.keys[0].result, fin.keys[0].usage], ["revoked", "unknown (grace period only)"]);
});

both("rotate: a revoke failure at finish keeps the key retiring", async (w0) => {
  const w = await setup(w0);
  await rotate(w, { grace: 0 });
  w.revokeOk = false;
  const fin = await rt(w).finish();
  assertEquals([fin.keys[0].result, fin.exit, fin.keys[0].why], ["error", 1, "site said no"]);
  assertEquals((await old(w)).status, "retiring");
});

both("rotate: finish(only) touches one key", async (w0) => {
  const w = await setup(w0);
  await rotate(w, { grace: 0 });
  let fin = await rt(w).finish("no-such");
  assertEquals([fin.exit, fin.keys], [0, []]);
  fin = await rt(w).finish(w.oldId.slice(0, 4)); // an exact id only (the CLI resolves prefixes)
  assertEquals(fin.keys, []);
  fin = await rt(w).finish(w.oldId);
  assertEquals(fin.keys.map((k: any) => k.key_id), [w.oldId]);
  assertEquals(w.calls.revoke, [w.oldId]);
});

both("rotate: refusals", async (w0) => {
  const w = await setup(w0);
  const r = rt(w);
  await w.fl.ledger.update(w.oldId, (x) => {
    x.label = "keyrack-token-creator";
  });
  assert((await r.rotate(await old(w))).error.includes("token creator"));
  await w.fl.ledger.update(w.oldId, (x) => {
    x.label = "svc";
    x.derivedFrom = "abcabcabcabc";
  });
  assert((await r.rotate(await old(w))).error.includes("derived from abcabcabcabc"));
  await w.fl.ledger.update(w.oldId, (x) => {
    delete x.derivedFrom;
    x.status = "revoked";
  });
  assert((await r.rotate(await old(w))).error.includes("not active"));
  assertEquals((await r.rotate(null)).error, "no such key");
  assertEquals(w.calls.mint, 0);
});

// ---------------- unconfirmed / by-hand places ----------------
async function unknownFlyCopy(w: RW, clock = false) {
  await Deno.writeTextFile(`${w.proj}/fly.toml`, 'app = "app9"\n');
  await Deno.writeTextFile(
    `${w.f.state}/fly.json`,
    JSON.stringify({ "app9|EXAMPLE_API_KEY": "someone-else-value-1234567" }),
  );
  if (clock) {
    await Deno.writeTextFile(
      `${w.f.state}/clock.json`,
      JSON.stringify({ fly: { "app9|EXAMPLE_API_KEY": "2020-01-01T00:00:00Z" } }),
    );
  }
}

both("rotate: an unknown copy is left alone without --include-unconfirmed", async (w0) => {
  const w = await setup(w0, "env");
  await unknownFlyCopy(w, true);
  const res = await rotate(w);
  assertEquals(res.status, "needs_human", JSON.stringify(res));
  assertEquals(res.plan.unconfirmed.map((t: any) => [t.store, t.name]), [["fly", "EXAMPLE_API_KEY"]]);
  assertEquals((await fly(w))["app9|EXAMPLE_API_KEY"], "someone-else-value-1234567");
  assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY2}`));
});

both("rotate: --include-unconfirmed overwrites it", async (w0) => {
  const w = await setup(w0, "env");
  await unknownFlyCopy(w);
  const res = await rotate(w, { includeUnconfirmed: true });
  assertEquals(res.status, "ok", JSON.stringify(res));
  assertEquals((await fly(w))["app9|EXAMPLE_API_KEY"], KEY2);
});

both("rotate: by-hand places are listed, not written, and no path is stored", async (w0) => {
  const w = await setup(w0, "env");
  const hits = [
    { path: `${w.home}/notes.txt`, line: 3, var: null, kind: "extra", key_id: w.oldId },
    { path: `${w.home}/.zsh_history`, line: 9, var: "EXAMPLE_API_KEY", kind: "shell-history", key_id: w.oldId },
  ];
  const res = await rotate(w, { scanHits: hits });
  assertEquals(res.status, "needs_human");
  assertEquals(res.plan.manual.length, 2);
  assert(!(await ledgerText(w)).includes(w.home));
});

// ---------------- G9 preflight ----------------
both("rotate: a signed-out store refuses before minting (G9)", async (w0) => {
  const w = await setup(w0);
  const before = await ledgerText(w);
  const envBefore = await envText(w);
  await w.f.scenario({ gh: { mode: "logged_out" } });
  let res = await rotate(w);
  assertEquals([res.status, res.exit, res.reason, res.action], ["needs_human", 2, "locked_store", "refused"]);
  assertEquals(res.notReady.map((x: any) => x.store), ["gh-secret"]);
  assert(res.notes.join(" ").includes("Nothing was changed"));
  assert(res.notes.join(" ").includes("no key was made"));
  assertEquals(res.human.then, `keyrack rotate ${w.oldId}`);
  assertEquals(w.calls.mint, 0);
  assertEquals(await ledgerText(w), before); // old key untouched, still active
  assertEquals(await envText(w), envBefore);
  assertEquals((await fly(w))["app1|EXAMPLE_API_KEY"], KEY);
  // the dry run says the same, and also changes nothing
  res = await rotate(w, { dryRun: true });
  assertEquals([res.status, res.exit, res.action], ["needs_human", 2, "dry-run"]);
  assert(!res.notes.join(" ").includes("no key was made"));
  await w.f.scenario({});
  assertEquals((await rotate(w)).status, "ok");
});

both("rotate: a locked recovery store refuses (G9)", async (w0) => {
  const w = await setup(w0);
  const rec = w.fl.cfg.recovery();
  const seen: string[] = [];
  const res = await rt(w, {
    ready: (store) => {
      seen.push(store);
      return Promise.resolve([store !== rec, "locked", "unlock it"]);
    },
  }).rotate(await old(w), { repo: w.proj });
  assertEquals([res.exit, res.notReady.map((x: any) => x.store)], [2, [rec]]);
  assertEquals(res.human.action, "unlock it");
  assertEquals([...new Set(seen)].sort(), ["env", "fly", "gh-secret", rec!].sort());
  assertEquals([w.calls.mint, (await old(w)).status], [0, "active"]);
});

both("rotate: a probe that throws is 'not ready' (G9)", async (w0) => {
  const w = await setup(w0);
  const res = await rt(w, { ready: () => Promise.reject(new Error("boom")) }).rotate(await old(w), { repo: w.proj });
  assertEquals([res.exit, w.calls.mint], [2, 0]);
  assertEquals(res.notReady[0].detail, "couldn't check it (Error)");
  assert(res.human.action.includes("(and 3 more: see notReady)"), res.human.action);
});

// ---------------- G11 finish ----------------
both("rotate: unconfirmed place + no usage signal -> held (G11)", async (w0) => {
  const w = await setup(w0, "env");
  await unknownFlyCopy(w);
  await rotate(w, { grace: 0 });
  w.t = T0 + 30 * DAY;
  const fin = await rt(w).finish();
  const k = fin.keys[0];
  assertEquals([k.result, k.reason, fin.exit], ["held", "unknown_usage", 2]);
  assertEquals(k.left, [{ place: "unconfirmed", store: "fly", name: "EXAMPLE_API_KEY" }]);
  assert(k.why.includes("fly EXAMPLE_API_KEY (unconfirmed)"), k.why);
  assertEquals(w.calls.revoke, []);
  assertEquals((await old(w)).status, "retiring");
});

both("rotate: by-hand copy + no usage signal -> held (G11)", async (w0) => {
  const w = await setup(w0, "env");
  const hits = [{
    path: `${w.home}/.zsh_history`,
    line: 9,
    var: "EXAMPLE_API_KEY",
    kind: "shell-history",
    key_id: w.oldId,
  }];
  await rotate(w, { scanHits: hits, grace: 0 });
  assertEquals((await old(w)).rotation.manual, [{ kind: "shell-history", var: "EXAMPLE_API_KEY" }]);
  assert(!(await ledgerText(w)).includes(w.home));
  const fin = await rt(w).finish();
  assertEquals([fin.keys[0].result, fin.exit], ["held", 2]);
  assert(fin.keys[0].why.includes("local copy (shell-history EXAMPLE_API_KEY)"), fin.keys[0].why);
  assertEquals(w.calls.revoke, []);
});

both("rotate: places left + a quiet usage signal -> revoked, copies listed stale (G11)", async (w0) => {
  const w = await setup(w0, "env");
  await unknownFlyCopy(w);
  await rotate(w, { grace: 0 });
  w.usedAt = T0 - 2 * DAY; // the site shows last use, before the rotation
  const fin = await rt(w).finish();
  const k = fin.keys[0];
  assertEquals([k.result, fin.exit], ["revoked", 0]);
  assertEquals(k.stale, [{ place: "unconfirmed", store: "fly", name: "EXAMPLE_API_KEY" }]);
});

both("rotate: no signal + default grace waits 7 days, --grace given does not (G11)", async (w0) => {
  const w = await setup(w0);
  // writtenAt is the real now(); the injected clock drives the waits
  w.t = Date.now();
  await rotate(w, { grace: null });
  const rot = (await old(w)).rotation;
  assertEquals([rot.graceSeconds, rot.graceSet], [3 * 86400, false]);
  const written = Date.parse(rot.writtenAt);
  w.t = written + 4 * DAY; // past the 3-day grace, inside the 7 days
  let fin = await rt(w).finish();
  assertEquals([fin.keys[0].result, fin.exit], ["waiting", 0]);
  assert(fin.keys[0].why.includes("7 days after the rotation"), fin.keys[0].why);
  assertEquals(w.calls.revoke, []);
  w.t = written + 7 * DAY + MIN;
  fin = await rt(w).finish();
  assertEquals(fin.keys[0].result, "revoked");
});

both("rotate: an old rotation without the new fields still holds on unconfirmed (G11)", async (w0) => {
  const w = await setup(w0, "env");
  await unknownFlyCopy(w);
  await rotate(w, { grace: 0 });
  await w.fl.ledger.update(w.oldId, (x) => {
    for (const k of ["manual", "unwritable", "graceSet"]) delete x.rotation[k];
  });
  w.t = T0 + 30 * DAY;
  assertEquals((await rt(w).finish()).keys[0].result, "held");
});

// ---------------- helpers ----------------
Deno.test("rotate: parseDuration", () => {
  assertEquals(parseDuration("3d"), 3 * DAY);
  assertEquals(parseDuration("12h"), 12 * 3600_000);
  assertEquals(parseDuration("30m"), 30 * MIN);
  assertEquals(parseDuration("0"), 0);
  assertEquals(parseDuration("7"), 7 * DAY);
  for (const bad of ["x", "-1d", "3w", ""]) assertThrows(() => parseDuration(bad));
});

Deno.test("rotate: expiring", () => {
  const today = new Date(Date.UTC(2026, 11, 5));
  const es = [
    { id: "a", status: "active", validUntil: "2026-12-10" },
    { id: "b", status: "active", validUntil: "2027-03-01" },
    { id: "c", status: "revoked", validUntil: "2026-12-06" },
    { id: "d", status: "active" },
    { id: "e", status: "active", validUntil: "2026-11-01T00:00:00Z" },
    { id: "f", status: "active", validUntil: "soon" },
  ];
  assertEquals(expiring(es, 14 * DAY, today).map((e) => e.id), ["a", "e"]);
});

// ---------------- the Python oracle: finish rows over the G11 matrix ----------------
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00");
const H = 3600_000;
let n = 0;
function retiring(rotation: any, o: Record<string, any> = {}) {
  n++;
  return {
    id: n.toString(16).padStart(12, "a"),
    site: "example",
    status: "retiring",
    label: `k${n}`,
    hint: "x",
    sha256: n.toString(16).padStart(64, "0"),
    createdAt: "2026-11-01T00:00:00+00:00",
    v: 2,
    pointers: [],
    pending: [],
    rotation,
    ...o,
  };
}
const done = (o: Record<string, any> = {}) => ({
  id: "r",
  state: "retiring",
  startedAt: iso(T0 - 9 * DAY),
  writtenAt: iso(T0 - 2 * DAY),
  graceUntil: iso(T0 - DAY),
  graceSeconds: 86400,
  graceSet: true,
  targets: [],
  unconfirmed: [],
  manual: [],
  unwritable: [],
  ...o,
});
const U = { store: "fly", name: "EXAMPLE_API_KEY", certainty: "name" };
const MATRIX: Array<[any, string | null, any]> = [
  // [entry, lastUsed (iso | "never" | null), revoke reply ({status...} | "raise")]
  [retiring({ id: "r", state: "writing", newId: "bbbbbbbbbbbb" }), null, null],
  [retiring({ id: "r", state: "minting" }), null, null],
  [retiring(null), null, null],
  [retiring(done({ graceUntil: iso(T0 + DAY) })), null, null],
  [retiring(done({ unconfirmed: [U] })), null, null],
  [retiring(done({ manual: [{ kind: "shell-history", var: "EXAMPLE_API_KEY" }] })), null, null],
  [retiring(done({ manual: [{ kind: "extra" }] })), null, null],
  [retiring(done({ unwritable: [{ store: "vercel", name: "X_KEY", why: "can't" }] })), null, null],
  [
    retiring(done({
      unconfirmed: [U, { ...U, name: "OTHER" }],
      manual: [{ kind: "extra" }, { kind: "shell-history", var: "A" }],
      unwritable: [{ store: "vercel", name: "X_KEY" }],
    })),
    null,
    null,
  ],
  [retiring(done({ graceSet: false, writtenAt: iso(T0 - 3 * DAY) })), null, null],
  [retiring(done({ graceSet: false, writtenAt: iso(T0 - 8 * DAY) })), null, null],
  [retiring(done({ graceSet: false, writtenAt: undefined, startedAt: iso(T0 - 8 * DAY) })), null, null],
  [retiring(done({ graceSet: false, writtenAt: undefined, startedAt: iso(T0 - 2 * DAY) })), null, null],
  [retiring(done()), null, null],
  [retiring(done()), iso(T0 - H), null],
  [retiring(done({ unconfirmed: [U] })), iso(T0 - 3 * DAY), null],
  [retiring(done({ unconfirmed: [U], graceSet: false })), "never", null],
  [retiring(done()), "never", null],
  [retiring(done()), iso(T0 - 3 * DAY), { status: "error", error: "site said no" }],
  [retiring(done()), null, { status: "error" }],
  [retiring(done()), null, { status: "needs_human", human: { who: "human", action: "sign in" } }],
  [retiring(done()), null, { status: "partial", pending: [{ store: "op", error: "locked" }] }],
  [retiring(done()), null, "raise"],
  [retiring(done({ graceUntil: "soon" })), null, null],
  [retiring(done(), { status: "active" }), null, null],
];
for (const m of MATRIX) if (m[0].rotation && m[0].rotation.writtenAt === undefined) delete m[0].rotation.writtenAt;

both("rotate: finish rows match kgstores/rotate.py over the G11 matrix", async (w) => {
  const entries = MATRIX.map((m) => m[0]);
  const lu: Record<string, string | null> = Object.fromEntries(MATRIX.map((m) => [m[0].id, m[1]]));
  const rev: Record<string, any> = Object.fromEntries(MATRIX.map((m) => [m[0].id, m[2]]));
  const only = entries[14].id;
  const want = await py(
    `
T0 = datetime.datetime(2026, 12, 5, 12, 0, tzinfo=datetime.timezone.utc)
def last_used(e):
    v = DATA["lu"][e["id"]]
    return None if v is None else R.NEVER if v == "never" else datetime.datetime.fromisoformat(v)
def revoke(e):
    r = DATA["rev"][e["id"]]
    if r == "raise":
        raise RuntimeError("revoke blew up")
    return r or {"status": "ok"}
out = []
for i, only in enumerate((DATA["only"], None, None)):
    if i < 2:   # the third run is a second finish over the second's result
        (HOME / "ledger.json").write_text(json.dumps(DATA["entries"]))
    fl = F.Flow(HOME, HOME / "ledger.json", env={})
    rt = R.Rotator(fl, mint=None, check=None, revoke=revoke, last_used=last_used, clock=lambda: T0)
    out.append(rt.finish(only))
print(json.dumps(out))
`,
    { entries, lu, rev, only },
  );
  const got = [];
  for (const [i, o] of [only, null, null].entries()) {
    if (i < 2) {
      await w.ledger.edit((es) => {
        es.splice(0, es.length, ...structuredClone(entries));
      });
    }
    const fl = await flowOf(w);
    const r = new Rotator(fl, {
      mint: () => Promise.reject(new Error("no mint here")),
      check: () => Promise.resolve(null),
      revoke: (e) => {
        const x = rev[e.id];
        return x === "raise" ? Promise.reject(new Error("revoke blew up")) : Promise.resolve(x ?? { status: "ok" });
      },
      lastUsed: (e) => {
        const v = lu[e.id];
        return Promise.resolve(v === null ? null : v === "never" ? 0 : Date.parse(v));
      },
      clock: () => T0,
    });
    got.push(await r.finish(o));
  }
  assertEquals(
    [...new Set(got[1].keys.map((k: any) => k.result))].sort(),
    ["error", "held", "revoked", "still-used", "waiting"],
  );
  assertEquals(got[0], want[0], "finish(only)");
  for (let i = 0; i < got[1].keys.length; i++) {
    assertEquals(got[1].keys[i], want[1].keys[i], `row ${i}: ${JSON.stringify(entries[i].rotation)}`);
  }
  assertEquals(got[1], want[1]);
  assertEquals(got[2], want[2], "a second finish (rotations now finished)");
});

both("rotate: dry run, G9 refusal, rotation and finish match kgstores/rotate.py", async (w0) => {
  const TO = "env,gh-secret:repo=me/app,fly:app=app1";
  const want = await py(
    `
T0 = datetime.datetime(2026, 12, 5, 12, 0, tzinfo=datetime.timezone.utc)
proj = HOME.parent / "proj"
proj.mkdir()
fl = F.Flow(HOME, HOME / "ledger.json", env={})
r = fl.get("example", var="EXAMPLE_API_KEY", env_file=proj / ".env", to=DATA["to"], mint=lambda l: {"key": DATA["key"]},
           label="svc")
assert r["status"] == "ok", r
def mint(old, label):
    raise AssertionError("no mint")
out = []
for sc, dry in (({}, True), ({"gh": {"mode": "logged_out"}}, False), ({"gh": {"mode": "logged_out"}}, True)):
    (Path(DATA["state"]) / "scenario.json").write_text(json.dumps(sc))
    rt = R.Rotator(fl, mint=mint, check=lambda e: True, revoke=lambda e: None,
                   recipes={"example": {"envVar": "EXAMPLE_API_KEY"}}, clock=lambda: T0)
    out.append(rt.rotate(fl.ledger.get(r["key_id"]), repo=proj, grace=datetime.timedelta(days=3), dry_run=dry))
(Path(DATA["state"]) / "scenario.json").write_text("{}")
def revoke(e):
    deleted, pending = fl.cleanup(e["id"], F.Project.at(fl.cfg, start=proj))
    return F.result("partial" if pending else "ok", action="revoked", site=e["site"], entry=e, delivered=deleted,
                    pending=pending)
rt = R.Rotator(fl, mint=lambda old, label: fl.import_key(old["site"], Secret(DATA["key2"]), var=old["var"], label=label),
               check=lambda e: True, revoke=revoke, recipes={"example": {"envVar": "EXAMPLE_API_KEY"}}, clock=lambda: T0)
out.append(rt.rotate(fl.ledger.get(r["key_id"]), repo=proj, grace=datetime.timedelta(0)))
out.append(rt.finish())
print(json.dumps(out))
`,
    { to: TO, key: KEY, key2: KEY2, state: w0.f.state },
  );
  await w0.f.reset();
  const w = await setup(w0, TO);
  const got: any[] = [];
  for (
    const [sc, dry] of [[{}, true], [{ gh: { mode: "logged_out" } }, false], [{ gh: { mode: "logged_out" } }, true]]
  ) {
    await w.f.scenario(sc);
    got.push(await rotate(w, { dryRun: dry }));
  }
  await w.f.scenario({});
  got.push(await rotate(w, { grace: 0 }));
  got.push(await rt(w).finish());
  assertEquals([got[3].status, got[4].keys[0].result], ["ok", "revoked"]);
  // the project id differs (another install salt, another folder); everything else is the same
  const norm = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/project p-[0-9a-f]{8}/g, "project p-X"));
  for (let i = 0; i < got.length; i++) assertEquals(norm(got[i]), norm(want[i]), `run ${i}`);
  assertEquals([got[1].action, got[1].reason, got[2].action], ["refused", "locked_store", "dry-run"]);
  assertEquals(w.calls.mint, 1); // only the last, real rotation minted
});

both("rotate: a repo .env scan hit in a subfolder of a git repo becomes a write target", async (w0) => {
  const w = await setup(w0, "env");
  // Python compares the hit's folder with Path(repo).resolve() (the folder given), not the git toplevel
  await git(w.proj, "init", "-q");
  const sub = `${w.proj}/apps/web`;
  await Deno.mkdir(sub, { recursive: true });
  const real = await Deno.realPath(sub);
  const hits = [{ path: `${real}/.env.local`, line: 1, var: "EXAMPLE_API_KEY", kind: "repo", key_id: w.oldId }];
  const plan = await rt(w).plan(await old(w), sub, hits);
  assertEquals(plan.manual, []);
  const t = plan.targets.find((x: any) => x.file === ".env.local");
  assertEquals(
    [t?.store, t?.name, t?.certainty, t?.where],
    ["env", "EXAMPLE_API_KEY", "fingerprint", ".env: EXAMPLE_API_KEY (.env.local)"],
  );
});
