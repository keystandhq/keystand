// Two-part keys in the stores (docs/two-part-keys.md): the secret and its id part go into .env and the Keychain as two
// items each with its own marker and id; a store never keeps half; revoke deletes only what is ours; the ledger holds
// where the id is and never its value. Real store adapters over the fake CLIs, on both ledgers. Made-up values only.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { both, flowOf, git, sha256, type World, writeCfg } from "./_flowkit.ts";
import { Config } from "../../src/core/config.ts";
import { type Flow, partSite, Project, TWO_PART_STORES } from "../../src/helper/flow.ts";
import { Rotator } from "../../src/helper/rotate.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
// made up for each run: a base64-shaped secret (a `+` and a `/` in it, as Mux's are) and a UUID-shaped id
const KEY = "Zx9" + hexu() + "+/" + hexu().toUpperCase() + "q7";
const ID = crypto.randomUUID();
const LABEL = "keystand-proj-2026-12-19";
const VAR = "EXAMPLE_TOKEN_SECRET", ID_VAR = "EXAMPLE_TOKEN_ID";

interface FW extends World {
  env: string;
  minted: number;
}
const fw = (w: World): FW => Object.assign(w, { env: `${w.proj}/.env`, minted: 0 });

async function get(w: FW, o: Record<string, any> = {}, fl?: Flow) {
  const f = fl ?? (await flowOf(w));
  return await f.get("example", {
    varName: VAR,
    idVar: ID_VAR,
    envFile: w.env,
    recipe: null,
    check: null,
    mint: () => {
      w.minted++;
      return Promise.resolve({ key: KEY, idPart: ID, account: "user@example.com" });
    },
    label: LABEL,
    prefix: "",
    ...o,
  });
}

const rows = (w: World) => w.ledger.load();
const proj = async (w: World, start: string) => await Project.at(await Config.load(w.home), { start });
const items = async (w: World) => (await w.f.store("security")).items ?? {};
const envText = (w: FW) => Deno.readTextFile(w.env).catch(() => "");
const ids = async () => [(await sha256(KEY)).slice(0, 12), (await sha256(ID)).slice(0, 12)];

/** Neither value, nor a piece of one, in anything that is kept or printed. Says which, never the value. */
function clean(w: World, ...objs: unknown[]) {
  const t = JSON.stringify(objs);
  for (const [what, bad] of [["the secret", KEY], ["the id part", ID], ["a path", w.home]] as const) {
    assert(!t.includes(bad), `leak: ${what}`);
  }
}

both("two-part: both values go to .env and the Keychain, each item with its own marker and id", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "OTHER=1\n");
  const r = await get(w);
  assertEquals([r.status, r.action, w.minted], ["ok", "minted", 1], JSON.stringify(r));
  assertEquals(r.variables, [ID_VAR, VAR]);
  const text = await envText(w);
  assert(text.includes(`${ID_VAR}=${ID}\n`), "the id's line");
  assert(text.includes(`${VAR}='${KEY}'\n`) || text.includes(`${VAR}=${KEY}\n`), "the secret's line");
  assert(text.startsWith("OTHER=1\n"), "other lines kept");
  assertEquals((await Deno.stat(w.env)).mode! & 0o777, 0o600);
  const [kid, pid] = await ids();
  const it = await items(w);
  assertEquals(Object.keys(it).sort(), [`keystand|example:${kid}`, `keystand|${partSite("example")}:${pid}`].sort());
  assert(it[`keystand|example:${kid}`].value === KEY, "the Keychain's secret");
  assert(it[`keystand|example_id:${pid}`].value === ID, "the Keychain's id part");
  assertEquals(it[`keystand|example_id:${pid}`].comment, `keystand:${pid}`);
  // the ledger: a part count and where the id is, never its value
  const e = (await rows(w))[0];
  assertEquals([e.id, e.parts, e.var], [kid, 2, VAR]);
  assertEquals([e.idPart.var, e.idPart.id, e.idPart.sha256], [ID_VAR, pid, await sha256(ID)]);
  assertEquals(e.pointers.map((p: any) => p.store), ["keychain", "env"]);
  assertEquals(e.idPart.pointers.map((p: any) => [p.store, p.loc.split(":").pop()]), [["keychain", pid], [
    "env",
    ID_VAR,
  ]]);
  clean(w, e, r);
  for (const c of await w.f.calls()) {
    assert(!c.argv.join(" ").includes(KEY) && !c.argv.join(" ").includes(ID), "a value on a command line");
    assert(!JSON.stringify(c.env).includes(KEY) && !JSON.stringify(c.env).includes(ID), "a value in a child's env");
  }
}, { git: true });

both("two-part: revoke's cleanup deletes both parts by their own marker and id, and nothing else", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "OTHER=1\n");
  const r = await get(w);
  // a one-value key of another site beside it: its copies are not ours to touch
  const other = "ex_" + hexu() + "9z";
  const fl = await flowOf(w);
  const r2 = await fl.get("other", {
    varName: "OTHER_API_KEY",
    envFile: w.env,
    recipe: null,
    check: null,
    mint: () => Promise.resolve({ key: other }),
    label: "keystand-other",
    prefix: "ex_",
  });
  assertEquals(r2.status, "ok", JSON.stringify(r2));
  const [deleted, pending] = await (await flowOf(w)).cleanup(r.key_id, await proj(w, w.proj));
  assertEquals(pending, []);
  assertEquals(deleted.map((d: any) => [d.store, d.part ?? "secret", d.result]), [
    ["env", "secret", "deleted"],
    ["keychain", "secret", "deleted"],
    ["keychain", "id", "deleted"],
    ["env", "id", "deleted"],
  ]);
  const text = await envText(w);
  assert(!text.includes(VAR) && !text.includes(ID_VAR), "both lines gone");
  assert(text.includes("OTHER=1\n") && text.includes("OTHER_API_KEY="), "every other line kept");
  assertEquals(Object.keys(await items(w)), [`keystand|other:${(await sha256(other)).slice(0, 12)}`]);
  const e = (await rows(w)).find((x) => x.id === r.key_id)!;
  assertEquals([e.status, e.pointers, e.idPart.pointers], ["revoked", [], []]);
  clean(w, await rows(w));
}, { git: true });

both("two-part: a .env line that no longer holds our id is left alone at cleanup", async (w0) => {
  const w = fw(w0);
  const r = await get(w);
  const text = (await envText(w)).replace(`${ID_VAR}=${ID}`, `${ID_VAR}=someone-elses-value`);
  await Deno.writeTextFile(w.env, text);
  const [deleted] = await (await flowOf(w)).cleanup(r.key_id, await proj(w, w.proj));
  assertEquals(deleted.find((d: any) => d.store === "env" && d.part === "id").result, "left_alone");
  assert((await envText(w)).includes(`${ID_VAR}=someone-elses-value`));
  assertEquals(await items(w), {});
}, { git: true });

both("two-part: a store that can't take the id keeps no half: the secret it just wrote is taken back", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "OTHER=1\n");
  // an id no .env line can hold (both quote characters): the Keychain takes the pair, .env takes neither
  const oddId = `ab'cd"ef$gh-0123`;
  const r = await get(w, { mint: () => Promise.resolve({ key: KEY, idPart: oddId }) });
  assertEquals(r.status, "partial", JSON.stringify(r));
  assertEquals(r.pending.map((p: any) => p.store), ["env"]);
  assert(/id part/.test(r.pending[0].message), r.pending[0].message);
  assertEquals(await envText(w), "OTHER=1\n"); // neither line, and the line that was there untouched
  const e = (await rows(w))[0];
  assertEquals(e.pointers.map((p: any) => p.store), ["keychain"]);
  assertEquals(e.idPart.pointers.map((p: any) => p.store), ["keychain"]);
  assertEquals(Object.keys(await items(w)).length, 2);
  assert(!JSON.stringify([e, r]).includes(oddId) && !JSON.stringify([e, r]).includes(KEY), "leak");
}, { git: true });

both(
  "two-part: nothing chosen could take the pair -> both parts wait in the Keychain; sync delivers both",
  async (w0) => {
    const w = fw(w0);
    await writeCfg(w.home, { keychain: false });
    await Deno.writeTextFile(w.env, "X=1\n");
    await git(w.proj, "add", "-f", ".env"); // a tracked .env is refused
    const r = await get(w, { to: "env" });
    assertEquals([r.status, w.minted], ["partial", 1], JSON.stringify(r));
    let e = (await rows(w))[0];
    assertEquals(e.pointers.map((p: any) => [p.store, p.temp]), [["keychain", true]]);
    assertEquals(e.idPart.pointers.map((p: any) => [p.store, p.temp]), [["keychain", true]]);
    assertEquals(Object.keys(await items(w)).length, 2);
    assertEquals(await envText(w), "X=1\n");
    await git(w.proj, "rm", "-q", "--cached", ".env");
    const s = await (await flowOf(w)).sync(await proj(w, w.proj));
    assertEquals(s.status, "ok", JSON.stringify(s));
    const text = await envText(w);
    assert(text.includes(`${ID_VAR}=${ID}\n`) && text.includes(KEY), "both lines delivered");
    e = (await rows(w))[0];
    assertEquals([e.pointers.map((p: any) => p.store), e.idPart.pointers.map((p: any) => p.store)], [["env"], ["env"]]);
    assertEquals(await items(w), {}); // both temporary copies are gone
    assertEquals(w.minted, 1); // never minted again
    clean(w, e, r, s);
  },
  { git: true },
);

both("two-part: refused before anything is made: a store that can't hold a pair; the id's name taken", async (w0) => {
  const w = fw(w0);
  let r = await get(w, { to: "env,op" });
  assertEquals([r.status, r.action, r.store, r.nothing_created, w.minted], [
    "needs_human",
    "store_not_ready",
    "op",
    true,
    0,
  ]);
  assert(!TWO_PART_STORES.includes("op"));
  await Deno.writeTextFile(w.env, `${ID_VAR}=someone-elses-value\n`);
  r = await get(w);
  assertEquals([r.status, r.action, r.reason, r.nothing_created, w.minted], [
    "needs_human",
    "name_taken",
    "name_taken",
    true,
    0,
  ]);
  assertEquals(await envText(w), `${ID_VAR}=someone-elses-value\n`);
  assertEquals((await rows(w)).length, 0);
  assertEquals(await items(w), {});
}, { git: true });

both("two-part: a mint that brings back no id part stores nothing and is not tried again", async (w0) => {
  const w = fw(w0);
  const r = await get(w, {
    mint: () => {
      w.minted++;
      return Promise.resolve({ key: KEY });
    },
  });
  assertEquals([r.status, w.minted], ["error", 1]);
  assert(/id part/.test(r.error), r.error);
  assertEquals(await envText(w), "");
  assertEquals(await items(w), {});
  assert(!JSON.stringify([r, await rows(w)]).includes(KEY), "leak");
}, { git: true });

both(
  "two-part: reuse hands out the pair, checked with both parts; a row with only a secret is not the key",
  async (w0) => {
    const w = fw(w0);
    await get(w);
    await Deno.remove(w.env);
    let asked: { id?: string } | null | undefined;
    const r = await get(w, {
      check: (_rc: unknown, value: string, parts?: { id: string } | null) => {
        asked = parts;
        return value === KEY;
      },
    });
    assertEquals([r.action, w.minted], ["reused", 1], JSON.stringify(r));
    assert(asked?.id === ID, "the check got the id part");
    const text = await envText(w);
    assert(text.includes(`${ID_VAR}=${ID}\n`) && text.includes(KEY), "both lines written again");
    // the same row without its id part (as a pasted key is): a get for a two-part key does not reuse it
    await w.ledger.edit((es) => {
      delete es[0].idPart;
      delete es[0].parts;
    });
    const r2 = await get(w, { reuseOnly: true });
    assertEquals([r2.status, r2.action], ["needs_human", "mint_needed"]);
  },
  { git: true },
);

both("two-part: two live keys with the same id share its Keychain item until the last is revoked", async (w0) => {
  const w = fw(w0);
  const r1 = await get(w);
  const second = "Yw8" + hexu() + "+/" + hexu().toUpperCase() + "k3";
  const r2 = await get(w, {
    isNew: true,
    label: "keystand-proj-second",
    mint: () => Promise.resolve({ key: second, idPart: ID }),
  });
  assertEquals(r2.status, "ok", JSON.stringify(r2));
  const [, pid] = await ids();
  const pj = await proj(w, w.proj);
  const [d1] = await (await flowOf(w)).cleanup(r1.key_id, pj);
  assertEquals(d1.find((d: any) => d.store === "keychain" && d.part === "id").result, "shared");
  assert(`keystand|example_id:${pid}` in (await items(w)), "the id the live key still needs is kept");
  await (await flowOf(w)).cleanup(r2.key_id, pj);
  assertEquals(await items(w), {});
  const text = await envText(w);
  assert(!text.includes(ID_VAR) && !text.includes(VAR), "both lines gone");
}, { git: true });

both("one-value keys are as before: no part fields in the row or the result", async (w0) => {
  const w = fw(w0);
  const plain = "ex_" + hexu() + "9z";
  const r = await get(w, { idVar: undefined, mint: () => Promise.resolve({ key: plain, idPart: ID }) });
  assertEquals(r.status, "ok", JSON.stringify(r));
  const e = (await rows(w))[0];
  assert(!("parts" in e) && !("idPart" in e) && !("variables" in r));
  assertEquals(await envText(w), `${VAR}=${plain}\n`);
  assertEquals(Object.keys(await items(w)), [`keystand|example:${e.id}`]);
}, { git: true });

both("two-part: rotate refuses before anything is made (a new secret beside the old id is no key)", async (w0) => {
  const w = fw(w0);
  const r = await get(w);
  const fl = await flowOf(w);
  let made = 0;
  const never = () => {
    made++;
    return Promise.reject(new Error("not reached"));
  };
  const before = [await envText(w), Object.keys(await items(w)).sort()];
  for (const recipes of [{}, { example: { envVar: VAR, keyParts: [] } }]) {
    const rot = new Rotator(fl, { mint: never, check: never, revoke: never, recipes });
    const out = await rot.rotate(await fl.ledger.get(r.key_id));
    assertEquals(out.status, "error");
    assert(/two-part key/.test(out.error) && /keystand get example --new/.test(out.error), out.error);
    clean(w, out);
  }
  // a row with only a secret, on a site whose recipe is two-part: refused the same way
  await fl.ledger.edit((es) => {
    delete es[0].idPart;
    delete es[0].parts;
  });
  const rot = new Rotator(fl, {
    mint: never,
    check: never,
    revoke: never,
    recipes: { example: { envVar: VAR, keyParts: [{ name: "id" }, { name: "secret" }] } },
  });
  assertEquals((await rot.rotate(await fl.ledger.get(r.key_id))).status, "error");
  assertEquals(made, 0);
  assertEquals([await envText(w), Object.keys(await items(w)).sort()], before);
  assertEquals((await rows(w))[0].status, "active");
}, { git: true });
