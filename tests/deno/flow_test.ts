// get / revoke / sync over the real store adapters and the fake CLIs (tests/test_flow.py), on both ledgers (LedgerDb
// and the JSON Ledger): mint -> recovery store + .env, reuse, adopt, fan-out with pending + sync, cleanup recovery
// last, import_key label uniqueness, reuse ambiguity, get --id / --label. The Python build's answers (a golden) are
// the get envelopes that don't depend on a store (ambiguous, label_taken, not_found, errors).
// No browser, no network, no real vaults.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { caught } from "./_fakes.ts";
import { both, flowOf, git, seed, sha256, type World, writeCfg } from "./_flowkit.ts";
import { golden } from "./_golden.ts";
import { Config } from "../../src/core/config.ts";
import { Flow, MintFailed, Project } from "../../src/helper/flow.ts";
import { KeyCtx, Secret } from "../../src/helper/stores/base.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "ex_" + hexu() + "+/=Ab" + "z".repeat(40);
const LABEL = "keyrack-proj-2026-12-04";

interface FW extends World {
  env: string;
  minted: Array<string | null>;
}

function fw(w: World): FW {
  return Object.assign(w, { env: `${w.proj}/.env`, minted: [] as Array<string | null> });
}

function mint(w: FW, key = KEY, extra: Record<string, unknown> = {}) {
  return async (label: string | null) => {
    const rows = await w.ledger.load();
    assert(rows.some((e) => e.status === "pending"), "pending row must exist before the mint");
    w.minted.push(label);
    return { key, account: "user@example.com", ...extra };
  };
}

async function get(w: FW, o: Record<string, any> = {}, fl?: Flow) {
  const f = fl ?? (await flowOf(w));
  return await f.get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: w.env,
    recipe: null,
    check: null,
    mint: mint(w),
    label: LABEL,
    prefix: "ex_",
    ...o,
  });
}

const rows = (w: World) => w.ledger.load();
const proj = async (w: World, start: string) => await Project.at(await Config.load(w.home), { start });

function clean(w: World, ...objs: unknown[]) {
  for (const o of objs) {
    const t = JSON.stringify(o);
    for (const bad of [KEY, KEY.slice(3, 20), w.home, "/Users/", "/home/"]) assert(!t.includes(bad), `leak: ${bad}`);
  }
}

// ---------------- default behaviour ----------------
both("flow: mint writes .env and the Keychain", async (w0) => {
  const w = fw(w0);
  const r = await get(w);
  assertEquals([r.status, r.action, r.exit], ["ok", "minted", 0]);
  assertEquals(w.minted.length, 1);
  assertEquals(await Deno.readTextFile(w.env), `EXAMPLE_API_KEY=${KEY}\n`);
  assertEquals((await Deno.stat(w.env)).mode! & 0o777, 0o600);
  assert((await Deno.readTextFile(`${w.proj}/.gitignore`)).includes(".env"));
  const e = (await rows(w))[0];
  assertEquals(e.id, (await sha256(KEY)).slice(0, 12));
  assertEquals(e.pointers.map((p: any) => p.store), ["keychain", "env"]);
  assertEquals(e.pointers[0].loc, `example:${e.id}`);
  assert(e.pointers[0].verified);
  // Phase 4 lifecycle fields (intentional: the Python build doesn't write them)
  assertEquals([e.origin, e.owner, e.management, e.valueKnown], ["created", "yours", "managed", true]);
  const items = (await w.f.store("security")).items;
  assertEquals(items[`keystand|example:${e.id}`].value, KEY);
  assertEquals(items[`keystand|example:${e.id}`].comment, `keystand:${e.id}`);
  clean(w, e, r);
  for (const c of await w.f.calls()) {
    assert(!c.argv.join(" ").includes(KEY));
    assert(!JSON.stringify(c.env).includes(KEY));
  }
}, { git: true });

both("flow: reuse does not mint again", async (w0) => {
  const w = fw(w0);
  await get(w);
  await Deno.remove(w.env);
  const r = await get(w);
  assertEquals([r.action, w.minted.length], ["reused", 1]);
  assert((await Deno.readTextFile(w.env)).includes(KEY));
}, { git: true });

both("flow: reuse skips (and marks) a key that fails the check", async (w0) => {
  const w = fw(w0);
  await get(w);
  const r = await get(w, { check: () => false, mint: mint(w, "ex_" + "b".repeat(40)) });
  assertEquals(r.action, "minted");
  assertEquals((await rows(w)).map((e) => e.status).sort(), ["active", "invalid"]);
}, { git: true });

both("flow: other .env lines kept, written atomically at 0600", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "OTHER=1\n# comment\nEXAMPLE_API_KEY=\n"); // an empty placeholder line is replaced
  await Deno.chmod(w.env, 0o644);
  await get(w);
  assertEquals(await Deno.readTextFile(w.env), `OTHER=1\n# comment\nEXAMPLE_API_KEY=${KEY}\n`);
  assertEquals((await Deno.stat(w.env)).mode! & 0o777, 0o600);
  const names: string[] = [];
  for await (const d of Deno.readDir(w.proj)) if (/keystand|keyrack/.test(d.name)) names.push(d.name);
  assertEquals(names, []);
}, { git: true });

both("flow: a git-tracked .env is refused (pending)", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "X=1\n");
  await git(w.proj, "add", "-f", ".env");
  const r = await get(w);
  assertEquals(r.status, "partial");
  assertEquals(r.pending[0].store, "env");
  assert(!(await Deno.readTextFile(w.env)).includes(KEY));
}, { git: true });

both("flow: a symlinked .env is refused", async (w0) => {
  const w = fw(w0);
  const target = `${w.proj}/elsewhere`;
  await Deno.writeTextFile(target, "");
  await Deno.symlink(target, w.env);
  const r = await get(w);
  assertEquals(r.pending[0].store, "env");
  assertEquals(await Deno.readTextFile(target), "");
}, { git: true });

both("flow: .env in a subfolder: the pointer holds no path; cleanup finds it", async (w0) => {
  const w = fw(w0);
  const sub = `${w.proj}/apps/web`;
  await Deno.mkdir(sub, { recursive: true });
  w.env = `${sub}/.env.local`;
  const r = await get(w);
  const e = (await rows(w))[0];
  const ptr = e.pointers.find((p: any) => p.store === "env");
  assert("file_h" in ptr.scope, JSON.stringify(ptr));
  clean(w, e);
  assert(!JSON.stringify(e).includes("apps"));
  await (await flowOf(w)).cleanup(r.key_id, await proj(w, w.proj));
  assert(!(await Deno.readTextFile(w.env)).includes("EXAMPLE_API_KEY"));
}, { git: true });

// ---------------- recovery store ----------------
both("flow: a target store that isn't ready refuses before the mint", async (w0) => {
  const w = fw(w0);
  await w.f.scenario({ op: { mode: "logged_out" } });
  const r = await get(w, { to: "env,op" });
  assertEquals(r.status, "needs_human");
  assert(r.human.action.includes("op:"), r.human.action);
  assertEquals(w.minted, []);
}, { git: true });

both("flow: mint failure before the click drops the pending row", async (w0) => {
  const w = fw(w0);
  const x = await caught(() =>
    get(w, { mint: () => Promise.reject(new MintFailed(502, { error: "login needed" }, false)) })
  );
  assert(x instanceof MintFailed);
  assert(x.rowId?.startsWith("pending-"));
  assertEquals(await rows(w), []);
}, { git: true });

both("flow: mint failure after the click keeps the row; sync flags it", async (w0) => {
  const w = fw(w0);
  const x = await caught(() => get(w, { mint: () => Promise.reject(new MintFailed(504, { error: "timeout" }, true)) }));
  assert(x instanceof MintFailed);
  assertEquals((await rows(w))[0].status, "pending");
  const s = await (await flowOf(w)).sync(new Project());
  assertEquals(s.status, "needs_human");
  assert(s.human.action.includes("interrupted"));
  // a non-MintFailed error is treated as "may have minted" too
  await w.ledger.edit((es) => {
    es.splice(0);
  });
  await caught(() => get(w, { mint: () => Promise.reject(new TypeError("socket closed")) }));
  assertEquals((await rows(w)).map((e) => e.status), ["pending"]);
}, { git: true });

both("flow: no key from the extension -> error, pending row dropped", async (w0) => {
  const w = fw(w0);
  const r = await get(w, { mint: () => Promise.resolve({ key: "" }) });
  assertEquals([r.status, r.error], ["error", "the extension returned no key"]);
  assertEquals(await rows(w), []);
}, { git: true });

// ---------------- fan-out ----------------
both("flow: a partial failure goes pending, then sync delivers it (never re-mints)", async (w0) => {
  const w = fw(w0);
  await w.f.scenario({ op: { mode: "locked", match: "item create" } });
  const r = await get(w, { to: "env,op,gh-secret:repo=me/app" });
  assertEquals([r.status, r.exit], ["partial", 3]);
  assertEquals(r.pending.map((p: any) => p.store), ["op"]);
  assertEquals(r.delivered.map((d: any) => d.store), ["keychain", "env", "gh-secret"]);
  let e = (await rows(w))[0];
  assertEquals(e.pending.map((x: any) => x.store), ["op"]);
  assertEquals((await w.f.store("gh")).secrets["me/app|EXAMPLE_API_KEY"].value, KEY);
  clean(w, e, r);
  await w.f.scenario({});
  const s = await (await flowOf(w)).sync(await proj(w, w.proj));
  assertEquals(s.status, "ok", JSON.stringify(s));
  assertEquals(s.delivered.map((d: any) => [d.store, d.op]), [["op", "store"]]);
  e = (await rows(w))[0];
  assertEquals(e.pending, []);
  assert(e.pointers.some((p: any) => p.store === "op"));
  assertEquals(w.minted.length, 1);
}, { git: true });

both("flow: sync leaves an env delivery for another project pending", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "X=1\n");
  await git(w.proj, "add", "-f", ".env");
  await get(w);
  await git(w.proj, "rm", "-q", "--cached", ".env");
  let s = await (await flowOf(w)).sync(await proj(w, w.home));
  assertEquals([s.status, s.pending[0].error], ["partial", "unreachable"]);
  s = await (await flowOf(w)).sync(await proj(w, w.proj));
  assertEquals(s.status, "ok", JSON.stringify(s));
  assert((await Deno.readTextFile(w.env)).includes(KEY));
}, { git: true });

both("flow: reuse promotes the key to a new store", async (w0) => {
  const w = fw(w0);
  await get(w);
  const r = await get(w, { to: "env,op:vault=Work" });
  assertEquals([r.action, w.minted.length], ["reused", 1]);
  const ptr = (await rows(w))[0].pointers.find((p: any) => p.store === "op");
  assertEquals(ptr.scope.vault, "Work");
}, { git: true });

both("flow: reuse to another vault stores it again", async (w0) => {
  const w = fw(w0);
  await get(w, { to: "env,op:vault=Work" });
  await get(w, { to: "env,op:vault=Home" });
  const vaults = (await rows(w))[0].pointers.filter((p: any) => p.store === "op").map((p: any) => p.scope.vault);
  assertEquals(vaults.sort(), ["Home", "Work"]);
  await get(w, { to: "env,op:vault=Home" });
  assertEquals(Object.keys((await w.f.store("op")).items).length, 2);
  assertEquals(w.minted.length, 1);
}, { git: true });

both("flow: reuse blocked by a locked store never mints a duplicate", async (w0) => {
  const w = fw(w0);
  await get(w);
  // the .env copy is gone too (keystand reads a .env pointer from the caller's project; Python never does)
  await Deno.remove(w.env);
  await w.f.scenario({ security: { mode: "locked", match: "find-generic-password" } });
  const r = await get(w, { to: "keychain" });
  assertEquals(r.status, "needs_human");
  assert(r.human.action.includes("won't mint a duplicate"), r.human.action);
  assertEquals(w.minted.length, 1);
}, { git: true });

both("flow: adopt a Keyrack-tagged item found in a vault", async (w0) => {
  const w = fw(w0);
  const sha = await sha256(KEY);
  const fl = await flowOf(w);
  await fl.openStore("op").store(
    new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: "EXAMPLE_API_KEY", sha256: sha }),
    new Secret(KEY),
  );
  await writeCfg(w.home, { reuse_from: ["op"] });
  const r = await get(w);
  assertEquals([r.action, w.minted], ["adopted", []]);
  const e = (await rows(w))[0];
  assertEquals(e.source, "adopted:op");
  assertEquals(e.pointers.map((p: any) => p.store).sort(), ["env", "keychain", "op"]);
  assertEquals([e.origin, e.management], ["imported", "tracked"]);
}, { git: true });

both("flow: adopt refuses an item whose id doesn't match its value", async (w0) => {
  const w = fw(w0);
  await (await flowOf(w)).openStore("op").store(
    new KeyCtx({ key_id: "0".repeat(12), site: "example", var: "EXAMPLE_API_KEY", sha256: "x" }),
    new Secret(KEY),
  );
  await writeCfg(w.home, { reuse_from: ["op"] });
  assertEquals((await get(w)).action, "minted");
}, { git: true });

// ---------------- revoke / cleanup ----------------
async function revokeWorld(w0: World) {
  const w = fw(w0);
  const r = await get(w, { to: "env,op,gh-secret:repo=me/app" });
  assertEquals(r.status, "ok", JSON.stringify(r));
  return { w, eid: r.key_id as string, pj: await proj(w, w.proj) };
}

both("flow: cleanup deletes everything, recovery store last", async (w0) => {
  const { w, eid, pj } = await revokeWorld(w0);
  const [deleted, pending] = await (await flowOf(w)).cleanup(eid, pj);
  assertEquals(pending, []);
  assertEquals(deleted.map((d: any) => d.store), ["env", "op", "gh-secret", "keychain"]);
  const e = (await rows(w))[0];
  assertEquals([e.status, e.pointers], ["revoked", []]);
  assert(e.revokedAt);
  assert(!(await Deno.readTextFile(w.env)).includes("EXAMPLE_API_KEY"));
  assertEquals((await w.f.store("security")).items, {});
  assertEquals((await w.f.store("op")).items, {});
  assertEquals((await w.f.store("gh")).secrets, {});
}, { git: true });

both("flow: a failed delete is recorded, then sync retries it", async (w0) => {
  const { w, eid, pj } = await revokeWorld(w0);
  await w.f.scenario({ op: { mode: "error", match: "item delete" } });
  const [, pending] = await (await flowOf(w)).cleanup(eid, pj);
  assertEquals(pending.map((p) => p.store), ["op"]);
  let e = (await rows(w))[0];
  assertEquals(e.pointers.map((p: any) => p.store), ["op"]);
  assertEquals(e.pending[0].op, "delete");
  await w.f.scenario({});
  const s = await (await flowOf(w)).sync(pj);
  assertEquals(s.status, "ok");
  assertEquals(s.delivered.map((d: any) => [d.store, d.op, d.result]), [["op", "delete", "deleted"]]);
  e = (await rows(w))[0];
  assertEquals([e.pointers, e.pending], [[], []]);
}, { git: true });

both("flow: sync drops a delete whose pointer is already gone", async (w0) => {
  const { w, eid, pj } = await revokeWorld(w0);
  await w.f.scenario({ op: { mode: "error", match: "item delete" } });
  await (await flowOf(w)).cleanup(eid, pj);
  await w.ledger.edit((es) => {
    es[0].pointers = [];
  });
  const s = await (await flowOf(w)).sync(pj);
  assertEquals([s.status, s.delivered, (await rows(w))[0].pending], ["ok", [], []]);
}, { git: true });

both("flow: an env line whose value changed is left alone", async (w0) => {
  const { w, eid, pj } = await revokeWorld(w0);
  await Deno.writeTextFile(w.env, "EXAMPLE_API_KEY=someone-elses-value\n");
  const [deleted] = await (await flowOf(w)).cleanup(eid, pj);
  assert((await Deno.readTextFile(w.env)).includes("someone-elses-value"));
  assertEquals(deleted.find((d: any) => d.store === "env").result, "left_alone");
}, { git: true });

both("flow: env is unreachable from another project", async (w0) => {
  const { w, eid } = await revokeWorld(w0);
  const [, pending] = await (await flowOf(w)).cleanup(eid, await proj(w, w.home));
  assertEquals(pending.map((p) => p.store), ["env"]);
  assert((await Deno.readTextFile(w.env)).includes("EXAMPLE_API_KEY"));
}, { git: true });

both("flow: an untagged vault item is left alone", async (w0) => {
  const { w, eid, pj } = await revokeWorld(w0);
  const d = await w.f.store("op");
  for (const it of Object.values<any>(d.items)) it.tags = [];
  await Deno.writeTextFile(`${w.f.state}/op.json`, JSON.stringify(d));
  const [, pending] = await (await flowOf(w)).cleanup(eid, pj);
  assertEquals(pending[0].error, "refused");
  assertEquals(Object.keys((await w.f.store("op")).items).length, 1);
}, { git: true });

both("flow: a write-only place a newer key took over is not deleted", async (w0) => {
  const { w, eid, pj } = await revokeWorld(w0);
  const r2 = await get(w, { to: "gh-secret:repo=me/app", isNew: true, mint: mint(w, "ex_" + "c".repeat(40)) });
  assertEquals(r2.action, "minted");
  const [deleted] = await (await flowOf(w)).cleanup(eid, pj);
  assertEquals(deleted.find((d: any) => d.store === "gh-secret").result, "superseded");
  assert("me/app|EXAMPLE_API_KEY" in (await w.f.store("gh")).secrets);
}, { git: true });

// ---------------- labels, --id, ambiguity ----------------
both("flow: import_key keeps labels unique per site and account", async (w0) => {
  const w = fw(w0);
  const r = await get(w);
  const fl = await flowOf(w);
  const K2 = "ex_" + hexu() + "Q".repeat(30);
  let x = await fl.importKey("example", new Secret(K2), { varName: "EXAMPLE_API_KEY", label: LABEL });
  assertEquals(x.status, "error");
  assertEquals(
    x.error,
    `label ${LABEL} is already used by live example key ${r.key_id}; labels are unique per site and account ` +
      "(keyrack label <id> NEW renames)",
  );
  // the same key again: not a clash with itself
  x = await fl.importKey("example", new Secret(KEY), { varName: "EXAMPLE_API_KEY", label: LABEL });
  assertEquals([x.status, x.key_id, x.label], ["ok", r.key_id, LABEL]);
  // another account may use the same label
  x = await fl.importKey("example", new Secret(K2), {
    varName: "EXAMPLE_API_KEY",
    label: LABEL,
    account: "other@example.com",
  });
  assertEquals(x.status, "ok", JSON.stringify(x));
  const e = (await rows(w)).find((y) => y.id === x.key_id)!;
  assertEquals([e.source, e.origin, e.management, e.account], ["import", "imported", "tracked", "other@example.com"]);
  // a bad label, a bad perm
  x = await fl.importKey("example", new Secret(K2), { varName: "EXAMPLE_API_KEY", label: "no spaces" });
  assertEquals(x.status, "error");
  x = await fl.importKey("example", new Secret(K2), { varName: "EXAMPLE_API_KEY", perms: ["Bad Perm!"] });
  assertEquals(x.status, "error");
  // a revoked key frees its label (for its account; an unknown account clashes with every account)
  await fl.cleanup(r.key_id, await proj(w, w.proj));
  const K3 = "ex_" + hexu() + "R".repeat(30);
  x = await fl.importKey("example", new Secret(K3), { varName: "EXAMPLE_API_KEY", label: LABEL });
  assertEquals([x.status, x.error.includes(e.id)], ["error", true]);
  x = await fl.importKey("example", new Secret(K3), {
    varName: "EXAMPLE_API_KEY",
    label: LABEL,
    account: "user@example.com",
  });
  assertEquals(x.status, "ok", JSON.stringify(x));
}, { git: true });

both("flow: a named profile never gets another profile's key; each profile can hold its own", async (w0) => {
  const w = fw(w0);
  const A = "alice@example.com", B = "bob@example.com";
  const a = await get(w, { label: "a", profile: A, mint: mint(w, KEY, { profile: A }) });
  // asking for bob: alice's key is not bob's, so a key is made there
  const b = await get(w, { label: "b", profile: B, mint: mint(w, "ex_" + "d".repeat(40), { profile: B }) });
  assertEquals([a.status, b.status, w.minted.length], ["ok", "ok", 2], JSON.stringify(b));
  assert(a.key_id !== b.key_id);
  // each profile then reuses its own
  for (const [p, k] of [[A, a.key_id], [B, b.key_id]]) {
    const r = await get(w, { profile: p });
    assertEquals([r.action, r.key_id], ["reused", k]);
  }
  // with no profile named, both are candidates, and say which profile they came from
  const x = await get(w);
  assertEquals([x.status, x.action], ["needs_human", "ambiguous"]);
  assertEquals(x.candidates.map((c: any) => c.profile).sort(), [A, B]);
  assertEquals(w.minted.length, 2);
});

both("flow: two live keys -> ambiguous with candidates, nothing minted", async (w0) => {
  const w = fw(w0);
  await get(w, { label: "one" });
  const r2 = await get(w, { isNew: true, label: "two", mint: mint(w, "ex_" + "d".repeat(40)) });
  const r = await get(w);
  assertEquals([r.status, r.action, r.exit], ["needs_human", "ambiguous", 2]);
  assertEquals(r.candidates.map((c: any) => c.label).sort(), ["one", "two"]);
  assert(r.human.then.startsWith("keystand get example --id "));
  assertEquals(w.minted.length, 2);
  // --label picks one; --id picks one
  let x = await get(w, { pickLabel: "two" });
  assertEquals([x.action, x.key_id], ["reused", r2.key_id]);
  x = await get(w, { pickId: r2.key_id.slice(0, 6) });
  assertEquals([x.action, x.key_id], ["reused", r2.key_id]);
  clean(w, r, x);
}, { git: true });

both("flow: get --label mints a key with that name, then reuses it", async (w0) => {
  const w = fw(w0);
  let r = await get(w, { pickLabel: "svc", label: null });
  assertEquals([r.action, r.label, w.minted], ["minted", "svc", ["svc"]]);
  r = await get(w, { pickLabel: "svc" });
  assertEquals([r.action, r.label, w.minted.length], ["reused", "svc", 1]);
  r = await get(w, { pickLabel: "svc", isNew: true });
  assertEquals([r.status, r.action], ["needs_human", "label_taken"]);
  assert(r.human.action.includes("already has that name"), r.human.action);
  r = await get(w, { pickLabel: "svc", perms: ["write"] });
  assertEquals(r.action, "label_taken");
  assert(r.human.action.includes("doesn't have write"), r.human.action);
}, { git: true });

both("flow: get --id never mints", async (w0) => {
  const w = fw(w0);
  const r0 = await get(w);
  let r = await get(w, { pickId: r0.key_id, check: () => false });
  assertEquals([r.action, (await rows(w))[0].status], ["not_found", "invalid"]);
  assert(r.human.action.includes("failed the site's check"));
  r = await get(w, { pickId: r0.key_id });
  assert(r.human.action.includes("is invalid"), r.human.action);
  r = await get(w, { pickId: r0.key_id, isNew: true });
  assertEquals(r.status, "error");
  assertEquals(w.minted.length, 1);
}, { git: true });

both("flow: a discovered row (valueKnown false) is never reused", async (w0) => {
  const w = fw(w0);
  // intentional difference: Python would try to reuse it (it has no pointers) and then mint
  await seed(w, [{
    id: "abcdefabcdef",
    site: "example",
    status: "active",
    v: 2,
    createdAt: "2026-12-01T00:00:00+00:00",
    pointers: [],
    pending: [],
    origin: "discovered",
    valueKnown: false,
    management: "tracked",
  }]);
  await get(w, { label: "one" });
  const r = await get(w);
  assertEquals([r.action, w.minted.length], ["reused", 1]);
}, { git: true });

// ---------------- the Python oracle: get envelopes that touch no store ----------------
const T = (d: number) => `2026-12-0${d}T00:00:00+00:00`;
const row = (id: string, o: Record<string, any> = {}) => ({
  id,
  site: "example",
  status: "active",
  label: null,
  account: null,
  hint: `ex_${id.slice(0, 5)}…zzzz`,
  sha256: id + "0".repeat(52),
  createdAt: T(1),
  source: "extension",
  v: 2,
  pointers: [],
  pending: [],
  var: "EXAMPLE_API_KEY",
  ...o,
});
const SEED = [
  row("aaaa11111111", { label: "svc", createdAt: T(1) }),
  row("aaaa22222222", { label: "web", createdAt: T(3), perms: ["read"], scope: {}, permsSource: "user" }),
  row("bbbb33333333", { label: "dup", createdAt: T(2), account: "a@example.com" }),
  row("bbbb44444444", { label: "dup", createdAt: T(2), account: "b@example.com" }),
  row("cccc55555555", { site: "other", label: "svc" }),
  row("dddd66666666", { status: "revoked", label: "old" }),
];
// [python kwargs] for fl.get("example" | site, ...); mint/check None, to the recovery store only
const CASES: Array<[string, Record<string, any>]> = [
  ["example", {}],
  ["example", { pick_label: "svc", perms: ["write"] }],
  ["example", { pick_label: "svc", new: true }],
  ["example", { pick_label: "dup" }],
  ["example", { pick_label: "bad label!" }],
  ["example", { pick_id: "ffff" }],
  ["example", { pick_id: "aaaa" }],
  ["example", { pick_id: "cccc55555555" }],
  ["example", { pick_id: "dddd66666666" }],
  ["example", { pick_id: "aaaa11111111", perms: ["admin"] }],
  ["example", { pick_id: "aaaa11111111", pick_label: "svc" }],
  ["example", { pick_id: "aaaa11111111", new: true }],
  ["example", { perms: ["bad perm!"] }],
  ["example", { perms: ["write"], recipe: { perms: ["read"] } }],
  // engine 8: a recipe that ticks perms itself (permsAllowed + checkPerms) only from its list
  ["example", { perms: ["admin"], recipe: { perms: ["read"], permsAllowed: ["read", "write"] } }],
  ["example", { perms: ["write"], recipe: { perms: ["read"], permsAllowed: ["read", "write"] } }],
  ["example", { perms: ["read"], scope: { project: "p1" } }],
  ["fresh", { reuse_only: true }],
  ["fresh", {}],
];

const tsKw = (k: Record<string, any>) => ({
  ...(k.pick_label !== undefined ? { pickLabel: k.pick_label } : {}),
  ...(k.pick_id !== undefined ? { pickId: k.pick_id } : {}),
  ...(k.new !== undefined ? { isNew: k.new } : {}),
  ...(k.reuse_only !== undefined ? { reuseOnly: k.reuse_only } : {}),
  ...(k.perms !== undefined ? { perms: k.perms } : {}),
  ...(k.scope !== undefined ? { scope: k.scope } : {}),
  ...(k.recipe !== undefined ? { recipe: k.recipe } : {}),
});

both("flow: get envelopes match the Python build (goldens) (ambiguous, label_taken, not_found, errors)", async (w) => {
  const want = await golden("flow/get-envelopes");
  const got = [];
  for (const [site, kw] of CASES) {
    await w.ledger.edit((es) => {
      es.splice(0, es.length, ...structuredClone(SEED));
    });
    got.push(await (await flowOf(w)).get(site, { varName: "EXAMPLE_API_KEY", to: "keychain", ...tsKw(kw) }));
  }
  for (let i = 0; i < CASES.length; i++) assertEquals(got[i], want[i], `case ${JSON.stringify(CASES[i])}`);
});

// ---------------- the Keychain: on by default, can be turned off, always the safety net (both builds) ----------------
const keychainItems = async (w: World) => (await w.f.store("security")).items ?? {};

both("flow: no Keychain and no store that can read a key back -> refuse to mint", async (w0) => {
  const w = fw(w0);
  w.recovery = null;
  const r = await get(w, { to: "gh-secret:repo=me/app" });
  assertEquals([r.status, r.exit], ["needs_human", 2]);
  assert(r.human.action.includes("No Keychain"), r.human.action);
  assertEquals(w.minted, []);
  assertEquals(await rows(w), []);
  // with a store that can read it back (.env), the mint goes ahead without a Keychain
  const ok = await get(w);
  assertEquals([ok.status, ok.action], ["ok", "minted"]);
  assertEquals((await rows(w))[0].pointers.map((p: any) => p.store), ["env"]);
}, { git: true });

both("flow: a locked Keychain refuses before the mint", async (w0) => {
  const w = fw(w0);
  await w.f.scenario({ security: { mode: "locked" } });
  const r = await get(w);
  assertEquals(r.status, "needs_human");
  assert(r.human.action.includes("Keychain unavailable"), r.human.action);
  assertEquals(w.minted, []);
}, { git: true });

both("flow: Keychain off (globally or per project) -> the key goes only to the chosen store", async (w0) => {
  const w = fw(w0);
  await writeCfg(w.home, { keychain: false });
  let r = await get(w);
  assertEquals([r.status, r.delivered.map((d: any) => d.store)], ["ok", ["env"]]);
  assertEquals((await rows(w))[0].pointers.map((p: any) => p.store), ["env"]);
  assertEquals(await keychainItems(w), {});
  // a project turns it off for itself while the global default stays on
  await writeCfg(w.home, {});
  await Deno.writeTextFile(`${w.proj}/.keystand.json`, JSON.stringify({ keychain: false }));
  r = await get(w, { isNew: true, start: w.proj, mint: mint(w, "ex_" + hexu() + "Q".repeat(30)) });
  assertEquals(r.delivered.map((d: any) => d.store), ["env"]);
  assertEquals(await keychainItems(w), {});
  // on again (the default): the Keychain is one of the chosen stores, first
  await Deno.writeTextFile(`${w.proj}/.keystand.json`, JSON.stringify({}));
  r = await get(w, { isNew: true, start: w.proj, mint: mint(w, "ex_" + hexu() + "R".repeat(30)) });
  assertEquals(r.delivered.map((d: any) => d.store), ["keychain", "env"]);
}, { git: true });

both(
  "flow: chosen store fails after the mint -> temporary Keychain copy + pending; sync delivers and removes it",
  async (w0) => {
    const w = fw(w0);
    await writeCfg(w.home, { keychain: false });
    await w.f.scenario({ op: { mode: "locked", match: "item create" } });
    const r = await get(w, { to: "op" });
    assertEquals([r.status, r.exit, w.minted.length], ["partial", 3, 1], JSON.stringify(r));
    assertEquals(r.pending.map((p: any) => p.store), ["op"]);
    assert(r.notes.some((n: string) => n.includes("for now")), JSON.stringify(r.notes));
    let e = (await rows(w))[0];
    assertEquals(e.pointers.map((p: any) => [p.store, p.temp]), [["keychain", true]]);
    assertEquals(e.pending.map((x: any) => x.store), ["op"]);
    assertEquals(Object.keys(await keychainItems(w)).length, 1); // the key is safe while op is down
    clean(w, e, r);
    await w.f.scenario({});
    const s = await (await flowOf(w)).sync(await proj(w, w.proj));
    assertEquals(s.status, "ok", JSON.stringify(s));
    assertEquals(s.delivered.map((d: any) => d.op), ["store", "temp-removed"]);
    e = (await rows(w))[0];
    assertEquals([e.pointers.map((p: any) => p.store), e.pending], [["op"], []]);
    assertEquals(await keychainItems(w), {}); // the temporary copy is gone
    assertEquals(w.minted.length, 1); // never re-minted
  },
  { git: true },
);

both("flow: every chosen store fails and there is no Keychain -> a human revokes", async (w0) => {
  const w = fw(w0);
  w.recovery = null;
  await w.f.scenario({ op: { mode: "locked", match: "item create" } });
  const r = await get(w, { to: "op" });
  assertEquals([r.status, r.exit], ["needs_human", 2]);
  assert(r.human.action.includes("couldn't be saved anywhere it can be read back"), r.human.action);
}, { git: true });

both("flow: import respects the Keychain setting (no safety net for an imported value)", async (w0) => {
  const w = fw(w0);
  const imp = async (key: string, envFile: string | null = null) =>
    await (await flowOf(w)).importKey("example", new Secret(key), {
      varName: "EXAMPLE_API_KEY",
      start: w.proj,
      envFile,
    });
  // on (the default): the Keychain, as before
  let r = await imp(KEY);
  assertEquals(r.delivered.map((d: any) => d.store), ["keychain"]);
  assertEquals(Object.keys(await keychainItems(w)).length, 1);
  // off, and no chosen store that can read it back (.env needs --env): refused, stored nowhere
  await w.f.reset();
  await w.ledger.edit((es) => {
    es.splice(0);
  });
  await writeCfg(w.home, { keychain: false });
  const k2 = "ex_" + hexu() + "S".repeat(30);
  r = await imp(k2);
  assertEquals([r.status, r.exit], ["needs_human", 2]);
  assert(r.human.action.includes("Keychain is off"), r.human.action);
  assertEquals(await keychainItems(w), {});
  assertEquals(await rows(w), []);
  // off, with the .env it came from: that .env is where it lives; no Keychain copy
  await Deno.writeTextFile(w.env, `EXAMPLE_API_KEY=${k2}\n`);
  r = await imp(k2, w.env);
  assertEquals([r.status, r.delivered.map((d: any) => d.store)], ["ok", ["env"]]);
  assertEquals(await keychainItems(w), {});
  // off for one project only (.keystand.json), global on
  await writeCfg(w.home, {});
  await Deno.writeTextFile(`${w.proj}/.keystand.json`, JSON.stringify({ keychain: false }));
  r = await imp("ex_" + hexu() + "T".repeat(30));
  assertEquals(r.status, "needs_human");
  assertEquals(await keychainItems(w), {});
}, { git: true });

both("flow: Keychain off, write-only stores that succeed leave no Keychain copy", async (w0) => {
  const w = fw(w0);
  await writeCfg(w.home, { keychain: false });
  const r = await get(w, { to: "gh-secret:repo=me/app" });
  assertEquals([r.status, (await rows(w))[0].pointers.map((p: any) => p.store)], ["ok", ["gh-secret"]]);
  assertEquals(await keychainItems(w), {});
}, { git: true });

both("flow: a plain reuse does not rewrite the vault's facts, a new store does", async (w0) => {
  const w = fw(w0);
  const to = "env,op:vault=Work";
  await get(w, { to });
  const writes = async () => (await w.f.calls("op")).length;
  assert((await writes()) > 0, "the mint writes the facts");
  await get(w, { to }); // the first reuse may settle the facts once
  const n0 = await writes();
  await get(w, { to });
  await get(w, { to });
  assertEquals(await writes(), n0, "same key, same places: no vault write");
  await get(w, { to: "env,op:vault=Home" });
  assert((await writes()) > n0, "a new vault gets its facts");
}, { git: true });

// ---------------- revoke leaves an env copy in a project folder: sync finds it ----------------
async function revokedElsewhere(w: FW) {
  await Deno.writeTextFile(w.env, "X=1\n");
  const r = await get(w, { to: "env,keychain" });
  assertEquals(r.status, "ok", JSON.stringify(r));
  // revoke runs from somewhere else: the .env copy can't be reached, so it stays pending
  const [, pending] = await (await flowOf(w)).cleanup(r.key_id, await proj(w, w.home));
  assert(pending.some((p: any) => p.store === "env" && p.error === "unreachable"), JSON.stringify(pending));
  return r;
}

both("flow: sync inside a sub-folder with its own project file still reaches the parent project's .env", async (w0) => {
  const w = fw(w0);
  await revokedElsewhere(w);
  const sub = `${w.proj}/sub`;
  await Deno.mkdir(sub);
  await Deno.writeTextFile(`${sub}/.keystand.json`, "{}");
  let s = await (await flowOf(w)).sync(await proj(w, sub));
  assertEquals(s.status, "partial"); // without the folders above, the id doesn't match
  const fl = await flowOf(w), cfg = await Config.load(w.home);
  s = await fl.sync(await proj(w, sub), null, await Project.candidates(cfg, sub));
  assertEquals(s.status, "ok", JSON.stringify(s));
  assert(!(await Deno.readTextFile(w.env)).includes(KEY));
  assert((await Deno.readTextFile(w.env)).includes("X=1"));
  assertEquals((await rows(w))[0].pending, []);
}, { git: true });

both("flow: sync --repo on a folder that is gone says so and clears the pending copy", async (w0) => {
  const w = fw(w0);
  const r = await revokedElsewhere(w);
  const cfg = await Config.load(w.home);
  const real = await Deno.realPath(w.proj);
  const hidden = `${w.proj}.moved`;
  await Deno.rename(w.proj, hidden);
  const alts = await Project.named(cfg, real);
  assertEquals(alts.length, 1);
  assert(alts[0].gone);
  const s = await (await flowOf(w)).sync(new Project(), null, alts);
  assertEquals(s.status, "ok", JSON.stringify(s));
  assert(s.delivered.some((d: any) => d.store === "env" && String(d.note).includes("no longer exists")));
  const e = (await rows(w)).find((x) => x.id === r.key_id)!;
  assert(!e.pointers.some((p: any) => p.store === "env"));
  assertEquals(e.pending, []);
  clean(w, e, s);
}, { git: true });
