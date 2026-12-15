// Rotate keeps a project's .env.tpl working (src/helper/oprefs.ts): `init` writes op://<vault>/<item id>/credential
// references, rotate makes a new 1Password item and `rotate --finish` deletes the old one. In the project the rotation
// runs in, .env.tpl lines naming the old item follow the new item (atomic, mode kept); a dry run shows the plan; a
// reference elsewhere (.env) or one that can't follow is an `after` row; finish and one-key rotations do the same.
// Fake `op`; names and ids only, no value anywhere.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { both, flowOf, type World } from "./_flowkit.ts";
import { type Flow, Project, result } from "../../src/helper/flow.ts";
import { DAY, Rotator, type RotatorInit } from "../../src/helper/rotate.ts";
import { Secret } from "../../src/helper/stores/base.ts";
import * as ob from "../../src/helper/onboard.ts";
import { findRefs } from "../../src/helper/oprefs.ts";
import { refVaults } from "../../src/helper/projectscan.ts";
import { staleOpRefs } from "../../src/cli/phase4.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "kgr_" + hexu() + "M3" + hexu().slice(0, 10);
const KEY2 = "kgr_" + hexu() + "N4" + hexu().slice(0, 10);
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

interface W extends World {
  fl: Flow;
  oldId: string;
  t: number;
  revoked: string[];
}

async function setup(w0: World): Promise<W> {
  const fl = await flowOf(w0);
  const r = await fl.get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${w0.proj}/.env`,
    to: "op",
    mint: () => Promise.resolve({ key: KEY }),
    label: "svc",
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  return Object.assign(w0, { fl, oldId: r.key_id, t: T0, revoked: [] as string[] });
}

function hooks(w: W, o: { oneKey?: boolean } = {}): RotatorInit {
  return {
    mint: async (old, label) => await w.fl.importKey(old.site, new Secret(KEY2), { varName: old.var, label }),
    check: () => Promise.resolve(true),
    revoke: async (e) => {
      w.revoked.push(e.id);
      const [deleted, pending] = await w.fl.cleanup(e.id, await Project.at(w.fl.cfg, { start: w.proj }));
      return result(pending.length ? "partial" : "ok", {
        action: "revoked",
        site: e.site,
        delivered: deleted,
        pending,
      });
    },
    revokeSite: () => Promise.resolve(result("ok", { action: "revoked-on-site", site: "example" })),
    lastUsed: () => Promise.resolve(0),
    recipes: { example: { envVar: "EXAMPLE_API_KEY", ...(o.oneKey ? { oneKey: true } : {}) } },
    clock: () => w.t,
  };
}

const opItem = (e: any) => e.pointers.find((p: any) => p.store === "op").loc as string;
const tplPath = (w: W) => `${w.proj}/.env.tpl`;

async function writeTpl(w: W, item: string, extra = "") {
  await Deno.writeTextFile(
    tplPath(w),
    `# refs\nEXAMPLE_API_KEY=op://Keystand/${item}/credential\nOTHER=op://Dev/zzz111/credential\n${extra}`,
  );
  await Deno.chmod(tplPath(w), 0o640);
}

function clean(...texts: string[]) {
  for (const t of texts) for (const k of [KEY, KEY2]) assert(!t.includes(k.slice(6, -6)), "a key piece leaked");
}

both(
  "rotate: .env.tpl follows the new 1Password item (dry run plans it, rotate rewrites it, mode kept)",
  async (w0) => {
    const w = await setup(w0);
    const old = (await w.fl.ledger.get(w.oldId))!;
    const oldItem = opItem(old);
    await writeTpl(w, oldItem);
    const rt = new Rotator(w.fl, hooks(w));
    const dry = await rt.rotate(old, { repo: w.proj, grace: 3 * DAY, dryRun: true });
    assertEquals(dry.rewired, [{
      file: ".env.tpl",
      line: 2,
      var: "EXAMPLE_API_KEY",
      from: oldItem,
      to: null,
      state: "planned",
    }]);
    assert((await Deno.readTextFile(tplPath(w))).includes(oldItem), "a dry run writes nothing");
    const res = await rt.rotate((await w.fl.ledger.get(w.oldId))!, { repo: w.proj, grace: 3 * DAY });
    assertEquals(res.status, "ok", JSON.stringify(res));
    const newItem = opItem((await w.fl.ledger.get(res.new_key_id))!);
    assert(newItem !== oldItem);
    assertEquals(res.rewired, [{
      file: ".env.tpl",
      line: 2,
      var: "EXAMPLE_API_KEY",
      from: oldItem,
      to: newItem,
      state: "rewritten",
    }]);
    assertEquals(
      await Deno.readTextFile(tplPath(w)),
      `# refs\nEXAMPLE_API_KEY=op://Keystand/${newItem}/credential\nOTHER=op://Dev/zzz111/credential\n`,
    );
    assertEquals((await Deno.stat(tplPath(w))).mode! & 0o777, 0o640);
    assertEquals(res.after.filter((a: any) => a.kind === "edit"), []);
    clean(JSON.stringify(dry), JSON.stringify(res), await Deno.readTextFile(tplPath(w)));
    // finish: nothing points at the old item any more, so nothing to say
    w.t += 4 * DAY;
    const fin = await rt.finish(null, w.proj);
    assertEquals(fin.keys[0].result, "revoked");
    assertEquals([fin.keys[0].rewired, fin.keys[0].after], [undefined, undefined]);
  },
);

both("rotate: a reference in .env (not .env.tpl) is an after[] warning with its line, never rewritten", async (w0) => {
  const w = await setup(w0);
  const old = (await w.fl.ledger.get(w.oldId))!;
  const oldItem = opItem(old);
  const envBefore = await Deno.readTextFile(`${w.proj}/.env`).catch(() => "");
  await Deno.writeTextFile(`${w.proj}/.env.local`, `X=1\nEXAMPLE_API_KEY="op://Keystand/${oldItem}/credential"\n`);
  const res = await new Rotator(w.fl, hooks(w)).rotate(old, { repo: w.proj, grace: 3 * DAY });
  assertEquals(res.new_key_id !== null, true, JSON.stringify(res)); // needs_human: .env.local is an unconfirmed place
  assertEquals(res.rewired, undefined);
  const a = res.after.find((x: any) => x.kind === "edit");
  assertEquals([a.file, a.line, a.name, a.store], [".env.local", 2, "EXAMPLE_API_KEY", "op"]);
  assert(a.note.includes(`still points at the old 1Password item ${oldItem}`), a.note);
  assert(a.note.includes("keystand init --apply-wiring` or edit line 2"), a.note);
  assert((await Deno.readTextFile(`${w.proj}/.env.local`)).includes(oldItem));
  assertEquals(await Deno.readTextFile(`${w.proj}/.env`).catch(() => ""), envBefore);
  clean(JSON.stringify(res));
});

both(
  "rotate --finish: a .env.tpl still naming the old item follows the new one before the old is deleted",
  async (w0) => {
    const w = await setup(w0);
    const old = (await w.fl.ledger.get(w.oldId))!;
    const oldItem = opItem(old);
    const rt = new Rotator(w.fl, hooks(w));
    const res = await rt.rotate(old, { repo: w.proj, grace: 3 * DAY }); // no .env.tpl yet
    assertEquals(res.status, "ok");
    await writeTpl(w, oldItem); // e.g. written from another checkout, or rotate ran elsewhere
    w.t += 4 * DAY;
    const fin = await rt.finish(null, w.proj);
    const newItem = opItem((await w.fl.ledger.get(res.new_key_id))!);
    assertEquals(fin.keys[0].result, "revoked");
    assertEquals(fin.keys[0].rewired?.[0]?.to, newItem);
    assert((await Deno.readTextFile(tplPath(w))).includes(`/${newItem}/`));
    assertEquals(await findRefs(w.proj, [oldItem]), []);
  },
);

both("rotate --finish: a stale reference that can't follow (no new 1Password item) is a warning", async (w0) => {
  const w = await setup(w0);
  const old = (await w.fl.ledger.get(w.oldId))!;
  const oldItem = opItem(old);
  const rt = new Rotator(w.fl, hooks(w));
  const res = await rt.rotate(old, { repo: w.proj, grace: 3 * DAY });
  // the new key lost its 1Password copy (say, removed by hand): nothing to point at
  await w.fl.ledger.update(res.new_key_id, (x: any) => {
    x.pointers = x.pointers.filter((p: any) => p.store !== "op");
  });
  await writeTpl(w, oldItem);
  w.t += 4 * DAY;
  const fin = await rt.finish(null, w.proj);
  assertEquals(fin.keys[0].rewired, undefined);
  assertEquals(fin.keys[0].after[0].line, 2);
  assert(fin.keys[0].after[0].note.includes("being deleted now"), fin.keys[0].after[0].note);
  assert((await Deno.readTextFile(tplPath(w))).includes(oldItem), "left alone");
});

both("rotate (one-key site): .env.tpl is rewritten before the old item is cleared", async (w0) => {
  const w = await setup(w0);
  const old = (await w.fl.ledger.get(w.oldId))!;
  const oldItem = opItem(old);
  await writeTpl(w, oldItem);
  const rt = new Rotator(w.fl, hooks(w, { oneKey: true }));
  const dry = await rt.rotate(old, { repo: w.proj, dryRun: true });
  assertEquals(dry.rewired?.[0]?.state, "planned");
  const res = await rt.rotate((await w.fl.ledger.get(w.oldId))!, { repo: w.proj });
  assertEquals(res.status, "ok", JSON.stringify(res));
  const newItem = opItem((await w.fl.ledger.get(res.new_key_id))!);
  assertEquals(res.rewired?.[0]?.to, newItem);
  assert((await Deno.readTextFile(tplPath(w))).includes(`/${newItem}/`));
  assertEquals((await w.fl.ledger.get(w.oldId))!.status, "revoked");
});

Deno.test("init's .env.tpl: a line naming a rotated key's 1Password item follows the newest key", () => {
  const entries = [
    {
      id: "a".repeat(12),
      status: "revoked",
      var: "X_API_KEY",
      pointers: [{ store: "op", loc: "old111", scope: { vault: "Dev" } }],
    },
    {
      id: "b".repeat(12),
      status: "active",
      var: "X_API_KEY",
      createdAt: "2026-12-10",
      pointers: [{ store: "op", loc: "new222", scope: { vault: "Dev" } }],
    },
  ];
  const [t, changed] = ob.envTpl("# refs\nX_API_KEY=op://Dev/old111/credential\nY=op://Dev/mine/credential\n", [
    "X_API_KEY",
  ], entries);
  assertEquals(t, "# refs\nX_API_KEY=op://Dev/new222/credential\nY=op://Dev/mine/credential\n");
  assertEquals(changed, ["X_API_KEY=op://Dev/new222/credential"]);
});

Deno.test("op:// references: the vaults they name (by name or id), comments skipped", () => {
  assertEquals(
    refVaults(
      'A=op://Dev/x/credential\nB="op://Team Vault/y/password"\n# C=op://Old/z/f\nD=op://abcdefghijklmnopqrstuvwxyz/i/f\nE=op://Dev/q/f\n',
    ),
    ["Dev", "Team Vault", "abcdefghijklmnopqrstuvwxyz"],
  );
});

both("revoke: a .env.tpl still naming the revoked key's 1Password item is a note with its line", async (w0) => {
  const w = await setup(w0);
  const e = (await w.fl.ledger.get(w.oldId))!;
  await writeTpl(w, opItem(e));
  const notes = await staleOpRefs(e, w.proj);
  assertEquals(notes.length, 1);
  assert(
    notes[0].startsWith(`.env.tpl in ${await Deno.realPath(w.proj)} line 2 (EXAMPLE_API_KEY) still points`),
    notes[0],
  );
  assertEquals(await staleOpRefs({ ...e, pointers: [] }, w.proj), []);
});
