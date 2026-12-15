// `keystand rotate` for a one-key site (engine 12; recipe.oneKey + create): the order is the pending ledger row, the old key
// revoked ON THE SITE only (every store copy stays), the new key made through the create flow, checked, delivered to the
// same places, and only then the old key's copies cleared. A failed revoke stops before any key is made; a failed create
// after the revoke is reported and never retried; a new key that fails its check is kept and nothing more is done.
// Same fakes as rotate_test.ts (fake mint / check / revoke, fake store CLIs); no value in any output or the ledger.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { both, flowOf, type World } from "./_flowkit.ts";
import { type Flow, Project, result } from "../../src/helper/flow.ts";
import { DAY, Rotator, type RotatorInit } from "../../src/helper/rotate.ts";
import { Secret } from "../../src/helper/stores/base.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "kgr_" + hexu() + "M3" + hexu().slice(0, 10);
const KEY2 = "kgr_" + hexu() + "N4" + hexu().slice(0, 10);
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

interface RW extends World {
  fl: Flow;
  oldId: string;
  log: string[];
  snaps: Record<string, any>;
  mintCalls: { create?: boolean }[];
  revokeSiteOk: boolean | "raise";
  mintError: string | null;
  checkResult: boolean | null;
  fullRevokes: string[];
}

async function setup(w0: World): Promise<RW> {
  const fl = await flowOf(w0);
  const r = await fl.get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${w0.proj}/.env`,
    to: "env",
    mint: () => Promise.resolve({ key: KEY }),
    label: "svc",
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  return Object.assign(w0, {
    fl,
    oldId: r.key_id,
    log: [] as string[],
    snaps: {},
    mintCalls: [],
    revokeSiteOk: true as boolean | "raise",
    mintError: null,
    checkResult: null as boolean | null,
    fullRevokes: [] as string[],
  });
}

const envText = (w: RW) => Deno.readTextFile(`${w.proj}/.env`);
const old = async (w: RW) => (await w.fl.ledger.get(w.oldId))!;

function hooks(w: RW): RotatorInit {
  return {
    // the site's row is gone: the old key's copies must still be exactly where they were, and its ledger row says why
    revokeSite: async (e) => {
      w.log.push("revokeSite");
      const o = await old(w);
      w.snaps.atRevoke = {
        status: o.status,
        state: o.rotation?.state,
        oneKey: o.rotation?.oneKey,
        env: await envText(w),
        pointers: o.pointers.length,
      };
      if (w.revokeSiteOk === "raise") throw new Error("extension went away");
      if (!w.revokeSiteOk) return result("error", { site: e.site, error: "row not found" });
      return result("ok", { action: "revoked-on-site", site: e.site, entry: e });
    },
    mint: async (o, label, mo) => {
      w.log.push("mint");
      w.mintCalls.push({ create: mo?.create });
      const x = await old(w);
      w.snaps.atMint = {
        status: x.status,
        state: x.rotation?.state,
        env: await envText(w),
        pointers: x.pointers.length,
      };
      if (w.mintError) return result("error", { site: o.site, error: w.mintError });
      return await w.fl.importKey(o.site, new Secret(KEY2), { varName: o.var, label });
    },
    check: () => {
      w.log.push("check");
      w.snaps.envAtCheck = envText(w);
      return Promise.resolve(w.checkResult);
    },
    revoke: async (e) => { // the full revoke (site + every copy) is never part of a one-key rotation
      w.fullRevokes.push(e.id);
      const [deleted, pending] = await w.fl.cleanup(e.id, await Project.at(w.fl.cfg, { start: w.proj }));
      return result(pending.length ? "partial" : "ok", {
        action: "revoked",
        site: e.site,
        entry: e,
        delivered: deleted,
        pending,
      });
    },
    lastUsed: () => Promise.resolve(null),
    recipes: { example: { envVar: "EXAMPLE_API_KEY", oneKey: true } },
    clock: () => T0,
  };
}
const rt = (w: RW, o: Partial<RotatorInit> = {}) => new Rotator(w.fl, { ...hooks(w), ...o });
async function rotate(w: RW, o: Record<string, any> = {}) {
  const res = await rt(w).rotate(await old(w), { repo: w.proj, grace: 3 * DAY, ...o });
  for (const t of [JSON.stringify(res), JSON.stringify(await w.ledger.load())]) {
    for (const k of [KEY, KEY2]) assert(!t.includes(k) && !t.includes(k.slice(6, -6)), "a key leaked");
  }
  return res;
}

both(
  "one-key rotate: pending row, then the old key revoked on the site only, then create, check, deliver, then clean up",
  async (w0) => {
    const w = await setup(w0);
    const res = await rotate(w);
    assertEquals(res.status, "ok", JSON.stringify(res));
    assertEquals(w.log, ["revokeSite", "mint", "check"]);
    // when the site row was revoked: the pending row was already in the ledger and no copy had been touched
    assertEquals([w.snaps.atRevoke.status, w.snaps.atRevoke.state, w.snaps.atRevoke.oneKey], [
      "retiring",
      "replacing",
      true,
    ]);
    assert(w.snaps.atRevoke.env.includes(`EXAMPLE_API_KEY=${KEY}`));
    // when the new key was made: still the old key's copy everywhere, state says the site row is gone
    assertEquals(w.snaps.atMint.state, "creating");
    assert(w.snaps.atMint.env.includes(`EXAMPLE_API_KEY=${KEY}`));
    assertEquals(w.snaps.atMint.pointers, w.snaps.atRevoke.pointers);
    assertEquals(w.mintCalls, [{ create: true }], "made through the create flow, once");
    // the new key is delivered where the old one was; only then is the old key's ledger row finished and revoked
    assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY2}`));
    assert(!(await envText(w)).includes(KEY));
    const o = await old(w);
    assertEquals([o.status, o.rotation.state], ["revoked", "finished"]);
    const nw = (await w.fl.ledger.get(res.new_key_id))!;
    assertEquals([nw.rotatedFrom, nw.status], [w.oldId, "active"]);
    assertEquals(
      w.fullRevokes,
      [],
      "never a full revoke: the site row went first, the copies are replaced by the delivery",
    );
  },
);

both("one-key rotate: a revoke that fails stops before any key is made; the old key is active again", async (w0) => {
  const w = await setup(w0);
  for (const how of [false, "raise"] as const) {
    w.revokeSiteOk = how;
    const res = await rotate(w);
    assertEquals([res.status, res.exit], ["error", 1], JSON.stringify(res));
    const o = await old(w);
    assertEquals([o.status, o.rotation.state], ["active", "aborted"]);
    assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY}`));
  }
  assertEquals(w.mintCalls, [], "no key was made");
  assertEquals(w.log, ["revokeSite", "revokeSite"]);
});

both(
  "one-key rotate: a create that fails after the revoke is reported, never retried; the pending row stays",
  async (w0) => {
    const w = await setup(w0);
    w.mintError = "the create button did nothing";
    const res = await rotate(w);
    assertEquals([res.status, res.exit], ["error", 1]);
    assertEquals(w.mintCalls.length, 1, "the create is not retried");
    assert(res.human?.action?.includes("keystand add example") || res.error, JSON.stringify(res));
    const o = await old(w);
    assertEquals([o.status, o.rotation.state], ["retiring", "create-failed"]);
    assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY}`), "the old key's copy is still there");
    // --resume never mints and never revokes again: it needs a human
    const again = await rt(w).resume(o, { cwd: w.proj });
    assertEquals(again.status, "needs_human");
    assertEquals(w.mintCalls.length, 1);
    assertEquals(w.log.filter((x) => x === "revokeSite").length, 1);
  },
);

both(
  "one-key rotate: a new key that fails its check is kept and reported; nothing is overwritten, nothing retried",
  async (w0) => {
    const w = await setup(w0);
    w.checkResult = false;
    const res = await rotate(w);
    assertEquals(res.status, "error");
    assertEquals(w.mintCalls.length, 1);
    const o = await old(w);
    assertEquals([o.status, o.rotation.state], ["retiring", "create-failed"]);
    assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY}`), "the check failed before delivery");
    assertEquals(w.fullRevokes, []);
  },
);

both("one-key rotate: --resume after a create that did succeed delivers that key (no second create)", async (w0) => {
  const w = await setup(w0);
  w.checkResult = false;
  await rotate(w); // the key exists in the ledger, undelivered
  w.checkResult = true;
  const res = await rt(w).resume(await old(w), { cwd: w.proj });
  assertEquals(res.status, "ok", JSON.stringify(res));
  assertEquals(w.mintCalls.length, 1);
  assert((await envText(w)).includes(`EXAMPLE_API_KEY=${KEY2}`));
  assertEquals([(await old(w)).status, (await old(w)).rotation.state], ["revoked", "finished"]);
});

both("one-key rotate: a dry run says the old key goes first and changes nothing", async (w0) => {
  const w = await setup(w0);
  const before = JSON.stringify(await w.ledger.load());
  const res = await rotate(w, { dryRun: true });
  assertEquals(res.action, "dry-run");
  assert(res.notes.some((n: string) => n.includes("revoked on the site first")));
  assertEquals(JSON.stringify(await w.ledger.load()), before);
  assertEquals(w.log, []);
});

both("one-key rotate: a rotator without a site revoke refuses before anything is changed", async (w0) => {
  const w = await setup(w0);
  const res = await rt(w, { revokeSite: undefined }).rotate(await old(w), { repo: w.proj });
  assertEquals(res.status, "error");
  assertEquals((await old(w)).status, "active");
  assertEquals(w.log, []);
});
