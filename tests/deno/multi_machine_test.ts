// Several machines (docs/multi-machine.md) in the Deno build, mirroring tests/test_multi_machine.py: facts written on
// mint/adopt/rename/state change/revoke, failed facts writes -> pending -> sync, the minting marker, adopt from facts
// (same site AND account), the row gate (facts never authorise a revoke), list/check from vault facts, adopt --from,
// facts export/import and the match --pick pre-selection. Fake op CLI only; no real vault, no real key.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { both, flowOf, sha256, type World, writeCfg } from "./_flowkit.ts";
import * as KF from "../../src/core/facts.ts";
import * as ledger from "../../src/core/ledger.ts";
import { Config } from "../../src/core/config.ts";
import { Flow, Project } from "../../src/helper/flow.ts";
import * as multi from "../../src/helper/multi.ts";
import { Rotator } from "../../src/helper/rotate.ts";
import { revokeGate, revokeIdentity } from "../../src/helper/sitekeys.ts";
import { KeyCtx, Secret } from "../../src/helper/stores/base.ts";
import { STORES } from "../../src/helper/stores/registry.ts";
import { preselect } from "../../src/cli/pick.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
// fake keys only (placeholder shapes)
const KEY = "ex_" + hexu() + "Ab" + hexu().slice(0, 20);
const KEY2 = "ex_" + hexu() + "Cd" + hexu().slice(0, 20);

interface MW extends World {
  env: string;
  minted: Array<string | null>;
}

async function setup(w: World, machine = "laptop", extra: Record<string, unknown> = {}): Promise<MW> {
  await writeCfg(w.home, { machine_label: machine, stores: { op: { vault: "Keystand" } }, ...extra });
  return Object.assign(w, { env: `${w.proj}/.env`, minted: [] as Array<string | null> });
}

function mint(w: MW, key = KEY) {
  return (label: string | null) => {
    w.minted.push(label);
    return Promise.resolve({ key, account: "me@example.com" });
  };
}

async function get(w: MW, o: Record<string, any> = {}, fl?: Flow) {
  return await (fl ?? (await flowOf(w))).get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: w.env,
    recipe: null,
    check: null,
    mint: mint(w),
    label: "bot",
    prefix: "ex_",
    to: "env,op",
    ...o,
  });
}

/** {title: {field: value}} of every op item's keystand_* fields. */
async function opFacts(w: World, part?: string): Promise<Record<string, Record<string, string>>> {
  const out: Record<string, Record<string, string>> = {};
  for (const it of Object.values((await w.f.store("op")).items ?? {}) as any[]) {
    if (part && !it.title.includes(part)) continue;
    out[it.title] = Object.fromEntries(
      it.fields.filter((f: any) => String(f.label).startsWith("keystand_")).map((f: any) => [f.label, f.value]),
    );
  }
  return out;
}
const one = async (w: World, part?: string) => Object.values(await opFacts(w, part))[0];

async function assertClean(w: World, ...objs: unknown[]) {
  const sha = await new Secret(KEY).sha256();
  for (const o of objs) {
    const t = JSON.stringify(o);
    for (const bad of [KEY, KEY.slice(0, 14), KEY.slice(-14), KEY2, KEY2.slice(0, 14), w.home, sha]) {
      assert(!t.includes(bad), `leak: ${bad.slice(0, 5)}…`);
    }
  }
}

async function putOp(key: string, facts: Record<string, any>, site = "example") {
  const sha = await new Secret(key).sha256();
  const ctx = new KeyCtx({ key_id: sha.slice(0, 12), site, var: "EXAMPLE_API_KEY", sha256: sha, facts });
  return await new STORES.op({ vault: "Keystand" }, {}).store(ctx, new Secret(key));
}

/** Facts as another machine (desk) wrote them for a key it made. */
async function deskFacts(key = KEY, over: Record<string, any> = {}) {
  const sha = await new Secret(key).sha256();
  return KF.build({
    id: sha.slice(0, 12),
    site: "example",
    status: "active",
    label: "bot",
    account: "me@example.com",
    createdAt: "2026-12-01T09:00:00+00:00",
    source: "extension",
    madeOn: "desk",
    siteRecord: { siteKeyId: "key_77", display: "ex_ab....wxyz" },
    pointers: [{ store: "op", name: "EXAMPLE_API_KEY" }],
    history: [{ at: "2026-12-01T09:00:00Z", machine: "desk", event: "minted", detail: "from example -> op" }],
    ...over,
  });
}

const rows = (w: World) => w.ledger.load();

// ---------------------------------------------------------------- facts on mint
both("multi: mint writes facts with the value in one create; the marker is gone after", async (w0) => {
  const w = await setup(w0);
  const r = await get(w);
  assertEquals([r.status, r.action], ["ok", "minted"]);
  const e = (await rows(w))[0];
  assertEquals([e.madeOn, e.via], ["laptop", "site"]);
  assertEquals(e.history.map((h: any) => h.event), ["minted"]);
  const facts = await opFacts(w, `/${e.id}`);
  assertEquals(Object.keys(facts).length, 1);
  const f = Object.values(facts)[0];
  assertEquals(
    [f.keystand_state, f.keystand_made_on, f.keystand_source, f.keystand_account],
    ["live", "laptop", "site", "me@example.com"],
  );
  assert(f.keystand_delivered.includes("op:EXAMPLE_API_KEY"));
  assert(f.keystand_delivered.includes("env:EXAMPLE_API_KEY"));
  assert(f.keystand_history.includes("laptop  minted from example (account me@example.com) -> keychain, env, op"));
  await assertClean(w, facts);
  // one write: the create carried the facts, no item edit afterwards
  assertEquals((await w.f.calls("op")).filter((c) => c.argv[0] === "item" && c.argv[1] === "edit").length, 0);
  assertEquals(Object.keys(await opFacts(w)).filter((t) => t.endsWith(KF.MARKER_ID)), []);
}, { git: true });

both("multi: rename and state change reach the vault", async (w0) => {
  const w = await setup(w0);
  await get(w);
  const fl = await flowOf(w);
  const eid = (await rows(w))[0].id;
  await fl.ledger.update(eid, (x) => {
    x.label = "renamed";
  });
  await fl.refreshFacts(eid, { event: "label renamed", detail: "bot -> renamed" });
  let f = await one(w, eid);
  assertEquals(f.keystand_label, "renamed");
  assert(f.keystand_history.endsWith("laptop  label renamed bot -> renamed"));
  await fl.ledger.update(eid, (x) => {
    x.status = "invalid";
  });
  await fl.refreshFacts(eid, { event: "state changed", detail: "live -> invalid" });
  f = await one(w, eid);
  assertEquals(f.keystand_state, "invalid");
  assertEquals((await rows(w))[0].history.length, 3);
}, { git: true });

both("multi: a failed facts write goes pending, then sync writes it", async (w0) => {
  const w = await setup(w0);
  await get(w);
  const eid = (await rows(w))[0].id;
  await w.f.scenario({ op: { mode: "locked", match: "item edit" } });
  const [written, pending] = await (await flowOf(w)).refreshFacts(eid, {
    event: "state changed",
    detail: "live -> expiring",
  });
  assertEquals(written, []);
  assertEquals(pending.map((p) => p.store), ["op"]);
  assertEquals((await rows(w))[0].pending.map((x: any) => [x.op, x.store]), [["facts", "op"]]);
  await w.f.scenario({});
  const s = await (await flowOf(w)).sync(await Project.at(await Config.load(w.home), { start: w.proj }));
  assertEquals(s.status, "ok");
  assertEquals(s.delivered.map((d: any) => d.op), ["facts"]);
  assertEquals((await rows(w))[0].pending, []);
  assert((await one(w, eid)).keystand_history.includes("state changed live -> expiring"));
}, { git: true });

both("multi: revoke marks every item revoked before deleting", async (w0) => {
  const w = await setup(w0);
  await get(w);
  const eid = (await rows(w))[0].id;
  await w.f.scenario({ op: { mode: "error", match: "item delete" } });
  const [, pending] = await (await flowOf(w)).cleanup(
    eid,
    await Project.at(await Config.load(w.home), { start: w.proj }),
  );
  assertEquals(pending.map((p) => p.store), ["op"]);
  const f = await one(w, eid); // the item stayed, and says so
  assertEquals(f.keystand_state, "revoked");
  assert(f.keystand_history.includes("laptop  revoked on example"));
}, { git: true });

both("multi: write-only and local stores get no facts", async (w0) => {
  const w = await setup(w0);
  await get(w, { to: "env,gh-secret:repo=me/app" });
  assert(!JSON.stringify(await w.f.store("gh")).includes("keystand_"));
  assert(!(await Deno.readTextFile(w.env)).includes("keystand_history"));
}, { git: true });

// ---------------------------------------------------------------- minting marker
async function putMarker(machine: string, minutesAgo: number) {
  const t = new Date(Date.now() - minutesAgo * 60000);
  const ctx = new KeyCtx({
    key_id: KF.MARKER_ID,
    site: "example",
    var: "EXAMPLE_API_KEY",
    sha256: await new Secret(KF.MARKER_VALUE).sha256(),
    facts: { keystand_id: KF.MARKER_ID, keystand_site: "example", keystand_minting: `${machine} ${KF.iso(t)}` },
  });
  await new STORES.op({ vault: "Keystand" }, {}).store(ctx, new Secret(KF.MARKER_VALUE));
}

both("multi: another machine's fresh marker stops the mint", async (w0) => {
  const w = await setup(w0);
  await putMarker("desk", 3);
  const r = await get(w);
  assertEquals([r.status, r.action, r.exit], ["needs_human", "minting_elsewhere", 2]);
  assert(r.human.action.includes("being made on desk"));
  assertEquals(w.minted, []);
  assertEquals((await rows(w)).filter((e) => e.status === "pending"), []);
}, { git: true });

both("multi: a stale marker or our own marker is ignored", async (w0) => {
  const w = await setup(w0);
  await putMarker("desk", 11);
  assertEquals((await get(w)).action, "minted");
  await w.f.reset();
  await putMarker("laptop", 1);
  assertEquals((await get(w, { isNew: true, mint: mint(w, KEY2) })).action, "minted");
}, { git: true });

both("multi: the marker is set during the mint and cleared after", async (w0) => {
  const w = await setup(w0);
  const seen: any[] = [];
  await get(w, {
    mint: async (label: string | null) => {
      seen.push(await opFacts(w, KF.MARKER_ID));
      w.minted.push(label);
      return { key: KEY };
    },
  });
  assert((Object.values(seen[0])[0] as any).keystand_minting.startsWith("laptop "));
  assertEquals(await opFacts(w, KF.MARKER_ID), {});
}, { git: true });

both("multi: a marker item is never adopted", async (w0) => {
  const w = await setup(w0, "laptop", { reuse_from: ["op"] });
  await putMarker("desk", 30);
  assertEquals((await get(w)).action, "minted");
}, { git: true });

// ---------------------------------------------------------------- adopt from facts
both("multi: get adopts with facts and records where the copy came from", async (w0) => {
  const w = await setup(w0, "laptop", { reuse_from: ["op"] });
  await putOp(KEY, await deskFacts());
  const r = await get(w, { to: "env" });
  assertEquals([r.action, w.minted], ["adopted", []]);
  const e = (await rows(w))[0];
  assertEquals(
    [e.via, e.madeOn, e.sharedSource, e.account, e.label],
    ["vault:op", "desk", "site", "me@example.com", "bot"],
  );
  assertEquals(e.siteKeyIdHint, "key_77");
  assert(!("siteRecord" in e));
  assertEquals(e.history.map((h: any) => h.event), ["minted", "adopted"]);
  const f = await one(w, e.id);
  assert(f.keystand_history.includes("laptop  adopted from op"));
  assert(!JSON.stringify(await w.f.store("op")).includes("ex_ab....wxyz")); // the display never went to the vault
  await assertClean(w, f);
  assert(!JSON.stringify(e).includes(KEY));
}, { git: true });

both("multi: --account must match; revoked facts are never adopted", async (w0) => {
  const w = await setup(w0, "laptop", { reuse_from: ["op"] });
  await putOp(KEY, await deskFacts());
  assertEquals((await get(w, { to: "env", account: "other@example.com", mint: mint(w, KEY2) })).action, "minted");
  assertEquals(w.minted.length, 1);
  await w.f.reset();
  await w.ledger.edit((es) => {
    es.splice(0, es.length);
  });
  await Deno.remove(w.env); // another machine: its own .env (this one holds KEY2, which the emptied ledger forgot)
  await putOp(KEY, await deskFacts(KEY, { status: "revoked" }));
  assertEquals((await get(w, { to: "env", mint: mint(w, KEY2) })).action, "minted");
}, { git: true });

// ---------------------------------------------------------------- the row gate
both("multi: an adopted row needs a human pick before revoke or rotate", async (w0) => {
  const w = await setup(w0, "laptop", { reuse_from: ["op"] });
  await putOp(KEY, await deskFacts());
  await get(w, { to: "env" });
  const e = (await rows(w))[0];
  const [ident, prob] = revokeIdentity(e, { revoke: {}, keysPage: "https://example.com/keys" });
  assertEquals(ident, null);
  assert(prob!.includes(`match ${e.id} --pick`));
  const gate = revokeGate(e, { driver: "human", lastUsed: null, breaks: [], yes: true, typed: "revoke" });
  // 2026-12-18 (docs/revoke-simple.md): revoke no longer waits for a human pick; rotate still does (below)
  assertEquals(gate.allow, true);
  const rot = new Rotator(await flowOf(w), {
    mint: () => {
      throw new Error("no mint");
    },
    check: () => Promise.resolve(null),
    revoke: () => Promise.resolve(null),
  } as any);
  const res = await rot.rotate(e);
  assertEquals([res.status, res.reason], ["needs_human", "confirm_row"]);
  assert(res.human.action.includes("key_77"));
  // a human pick pins the row; then the gate is open again (the in-page checks still run)
  const picked = {
    ...e,
    siteRecord: { matchedBy: "human-pick", confidence: "strong", rowBy: "siteKeyId", siteKeyId: "key_77" },
  };
  assertEquals(revokeIdentity(picked, { revoke: {}, keysPage: "https://example.com/keys" })[0], {
    siteKeyId: "key_77",
  });
}, { git: true });

// ---------------------------------------------------------------- keys known only from vault facts
both("multi: list reads facts and marks where they came from; no vault = unchanged", async (w0) => {
  const w = await setup(w0);
  await putOp(KEY, await deskFacts());
  const fl = await flowOf(w);
  assertEquals(multi.vaultSources(fl), ["op"]);
  const [found, errors] = await multi.vaultKeys(fl);
  assertEquals(errors, []);
  const v = multi.listRow(found[0]);
  assertEquals(
    [v.site, v.state, v.madeOn, v.readFrom, v.readFromTitle],
    ["example", "live", "desk", "op", "1Password"],
  );
  const text = ledger.listText([], false, undefined, { rows: [v], errors: [], titles: {} }).join("\n");
  assert(text.includes("read from 1Password; made on desk from the site"));
  assert(text.includes("keystand adopt --from op"));
  await assertClean(w, v, text);
  await writeCfg(w.home, { machine_label: "laptop" });
  assertEquals(multi.vaultSources(await flowOf(w)), []);
}, { git: true });

both("multi: check of a vault-only key writes back only a recovery", async (w0) => {
  const w = await setup(w0);
  await putOp(KEY, await deskFacts());
  const recipeFor = () => ({ check: { url: "https://example.com/v" } });
  let [checks] = await multi.checkVault(await flowOf(w), () => true, recipeFor, "example");
  assertEquals(checks.map((r) => [r.site, r.validity, r.readFrom]), [["example", "valid", "op"]]);
  assert(!("written" in checks[0])); // live already: nothing to write
  await w.f.reset();
  await putOp(KEY, await deskFacts(KEY, { status: "invalid" }));
  [checks] = await multi.checkVault(await flowOf(w), () => true, recipeFor, "example");
  assert(checks[0].written);
  const f = await one(w);
  assertEquals(f.keystand_state, "live");
  assert(f.keystand_history.includes("laptop  state changed invalid -> live"));
  await w.f.reset();
  await putOp(KEY, await deskFacts());
  [checks] = await multi.checkVault(await flowOf(w), () => false, recipeFor, "example");
  assertEquals(checks[0].validity, "unknown"); // one answer never makes it invalid
  assertEquals((await one(w)).keystand_state, "live");
  await assertClean(w, checks);
}, { git: true });

both("multi: adopt --from rebuilds rows without row identity (idempotent)", async (w0) => {
  const w = await setup(w0);
  await putOp(KEY, await deskFacts());
  const r = await multi.adoptFrom(await flowOf(w), "op");
  assertEquals([r.status, r.adopted.length], ["ok", 1]);
  const e = (await rows(w))[0];
  assert(!("siteRecord" in e));
  assertEquals([e.via, e.sharedSource, e.madeOn, e.status], ["vault:op", "site", "desk", "active"]);
  assertEquals(e.history.map((h: any) => h.event), ["minted", "adopted"]);
  assertEquals(e.sha256, await sha256(KEY));
  assertEquals(e.pointers[0].store, "op");
  await assertClean(w, r);
  assert((await one(w)).keystand_history.includes("laptop  adopted from op (made on desk)"));
  assertEquals((await multi.adoptFrom(await flowOf(w), "op")).adopted, []);
  assert(KF.needsRowConfirm(e));
}, { git: true });

both("multi: adopt --from skips tampered and rotating items; refuses a store without facts", async (w0) => {
  const w = await setup(w0);
  await putOp(KEY, await deskFacts(KEY, { status: "retiring" }));
  const sha2 = await sha256(KEY2);
  await putOp(KEY2, await deskFacts(KEY2));
  const items = await w.f.store("op");
  for (const it of Object.values(items.items) as any[]) { // swap KEY2's value: its id no longer matches
    if (it.title.endsWith(sha2.slice(0, 12))) {
      for (const f of it.fields) if (f.label === "credential") f.value = "ex_" + "q".repeat(40);
    }
  }
  await Deno.writeTextFile(`${w.f.state}/op.json`, JSON.stringify(items));
  const r = await multi.adoptFrom(await flowOf(w), "op");
  assertEquals(r.adopted, []);
  assertEquals(
    r.skipped.map((x: any) => x.why.slice(0, 20)).sort(),
    ["being rotated on des", "the item's id doesn'"].sort(),
  );
  const bad = await multi.adoptFrom(await flowOf(w), "gh-secret");
  assertEquals(bad.status, "error");
}, { git: true });

// ---------------------------------------------------------------- facts export / import
both("multi: facts export holds facts and history only; import rows are elsewhere and never used", async (w0) => {
  const w = await setup(w0);
  await get(w);
  const e = (await rows(w))[0];
  const file = `${w.home}/export.json`;
  await multi.writeExport(file, multi.exportFacts(await rows(w), "laptop"));
  assertEquals((await Deno.stat(file)).mode! & 0o777, 0o600);
  const text = await Deno.readTextFile(file);
  for (const bad of [KEY, KEY.slice(0, 12), e.sha256, e.hint, w.home, '"loc"', "siteRecord", "pointers"]) {
    assert(!text.includes(bad), `export leaks ${String(bad).slice(0, 6)}`);
  }
  const d = JSON.parse(text);
  assertEquals(d.schema, "keystand.facts-export/1");
  assertEquals(d.keys[0].keystand_id, e.id);
  // another machine imports it
  await w.ledger.edit((es) => {
    es.splice(0, es.length);
  });
  await writeCfg(w.home, { machine_label: "desk" });
  const fl = await flowOf(w);
  const r = await multi.importFacts(fl, await multi.readExport(file));
  assertEquals(r.imported.length, 1);
  const x = (await rows(w))[0];
  assertEquals([x.status, x.sharedState, x.via], ["elsewhere", "live", "import"]);
  assert(!("sha256" in x) && !("siteRecord" in x));
  assertEquals(x.history.map((h: any) => h.event), ["minted", "imported"]);
  assertEquals((await multi.importFacts(fl, d)).imported, []); // merged, not duplicated
  assertEquals((await rows(w)).length, 1);
  assert(KF.needsRowConfirm(x));
  // an `elsewhere` row is never reused: get mints (into this machine's own .env)
  await Deno.remove(w.env).catch(() => {});
  const g = await get(w, { to: "env", mint: mint(w, KEY2) });
  assertEquals(g.action, "minted");
  // other files are refused; the pre-rename schema is still read
  let threw = false;
  try {
    await multi.importFacts(fl, [{ id: "abc" }]);
  } catch {
    threw = true;
  }
  assert(threw);
  assertEquals((await multi.importFacts(fl, { ...d, schema: "keystand.ledger-export/1" })).merged.length, 1);
}, { git: true });

// ---------------------------------------------------------------- match --pick pre-selection
Deno.test("multi: match --pick pre-selects the vault's site key id only when exactly one row has it", () => {
  const r = (id: string | null) => ({ display: null, siteKeyId: id, siteLabel: null });
  assertEquals(preselect([r("key_11"), r("key_77")], "key_77"), 2);
  assertEquals(preselect([r("key_77"), r("key_77")], "key_77"), null);
  assertEquals(preselect([r("key_11")], "key_77"), null);
  assertEquals(preselect([r("key_11")], null), null);
});
