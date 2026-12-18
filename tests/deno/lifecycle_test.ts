// Phase 4 lifecycle rules (docs/key-lifecycle-ux.md §1, §3): the revoke decision table (§3.4) and the rotate start
// gate (§3.1) as pure functions; old entries read into origin/owner/management; discover's upsert (re-discover marks
// gone rows, an incomplete page never does, a reappearing row is a conflict); track findings; and `replace` (rotation
// without minting) through the Flow with the fake store CLIs. No browser, no network, temp HOMEs only.
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import {
  gradeOf,
  keyFlags,
  managementOf,
  originOf,
  ownerFromWhoami,
  revokeGate,
  rotateGate,
  validateKey,
} from "../../src/helper/sitekeys.ts";
import { trackFindings, upsertDiscovered } from "../../src/cli/lifecycle.ts";
import { Config } from "../../src/core/config.ts";
import { LedgerDb } from "../../src/core/db.ts";
import { Flow, Project } from "../../src/helper/flow.ts";
import { Secret } from "../../src/helper/stores/base.ts";

type Obj = Record<string, any>;
const NOW = Date.parse("2026-12-05T12:00:00Z");
const DAY = 86400000;
const minted = (o: Obj = {}): Obj => ({
  id: "aaaaaaaaaaaa",
  site: "openai",
  status: "active",
  label: "prod",
  sha256: "x".repeat(64),
  source: "extension",
  siteRecord: { confidence: "certain", display: "sk-…abcd", rowBy: "display" },
  pointers: [],
  ...o,
});
const gate = (e: Obj, c: Obj = {}) =>
  revokeGate(e, { driver: "agent", lastUsed: null, breaks: [], yes: true, now: NOW, ...c });

Deno.test("old entries read into the key model: origin, owner, grade, management (§1.1, §1.2, §1.8)", () => {
  assertEquals([originOf(minted()), managementOf(minted()), gradeOf(minted())], ["created", "managed", "EXACT"]);
  const strong = minted({ siteRecord: { confidence: "strong" } });
  assertEquals(managementOf(strong), "linked"); // minted, matched by mask later: linked, not managed
  assertEquals(managementOf(minted({ source: "import" })), "tracked"); // owner unknown
  assertEquals(managementOf(minted({ source: "import", owner: "yours" })), "linked");
  assertEquals(managementOf(minted({ valueKnown: false })), "tracked");
  assertEquals(managementOf(minted({ row: { grade: "CONFLICT" } })), "tracked");
  assertEquals(gradeOf({ siteRecord: { confidence: "weak" } }), "PROBABLE");
  assertEquals(keyFlags(minted()).origin, "created");
  assertEquals(ownerFromWhoami("me@x", ["me@x"]).owner, "yours");
  assertEquals(ownerFromWhoami("acme", ["me@x"]).owner, "external");
  assertEquals(ownerFromWhoami("acme", []).owner, "unknown"); // never external from absence alone
  assertEquals(validateKey("gsk_" + "ab12Cd".repeat(7), "gsk_")[1], null);
  assertEquals(validateKey("two words", "")[1], "not a single key (spaces or too long)");
});

Deno.test("revoke decision table (§3.4): managed, in use, would break, linked, discovered, probable, conflict", () => {
  // managed, quiet, every place a confirmed store: --yes (H or A)
  assertEquals(gate(minted()).allow, true);
  assertEquals(gate(minted(), { yes: false, driver: "human" }).need, "yes");
  // used in the last 7 days: H types "revoke", A needs the popup
  const used = { lastUsed: NOW - 2 * DAY };
  assertEquals([gate(minted(), used).reason, gate(minted(), used).need], ["in_use", "approval"]);
  assertEquals(gate(minted(), { ...used, approved: true }).allow, true);
  assertEquals(gate(minted(), { ...used, driver: "human" }).need, "typed:revoke");
  assertEquals(gate(minted(), { ...used, driver: "human", typed: "revoke" }).allow, true);
  assertEquals(gate(minted(), { breaks: ["vercel:X"] }).reason, "would_break");
  assertEquals(gate(minted(), { lastUsed: NOW - 30 * DAY }).allow, true);
  // linked: popup for agents, the key's site name for humans; --yes alone never
  const linked = minted({
    source: "import",
    owner: "yours",
    siteRecord: { confidence: "strong" },
    siteLabel: "staging",
  });
  assertEquals([gate(linked).allow, gate(linked).need], [false, "approval"]);
  assertEquals(gate(linked, { driver: "human" }).need, "typed:staging");
  assertEquals(gate(linked, { driver: "human", typed: "staging" }).allow, true);
  // a discovered row Keyrack never held (decision 5): pinned by its id, unused 30+ days, a human (or popup click)
  const disc = minted({
    origin: "discovered",
    valueKnown: false,
    owner: "yours",
    siteRecord: { siteKeyId: "key_1", confidence: "strong" },
    siteLabel: "old laptop",
  });
  // used in the last 30 days (or undated) is a warning, not a refusal (maintainer, 2026-12-17), but only a person's
  // explicit yes covers it: a popup click on this key, or a typed yes; a setting standing in never does
  assertEquals([gate(disc).reason, gate(disc).need], ["unknown_usage", "approval"]);
  assertEquals([gate(disc, { lastUsed: NOW - 3 * DAY }).reason, gate(disc, { lastUsed: NOW - 3 * DAY }).need], [
    "in_use",
    "approval",
  ]);
  assertEquals(gate(disc, { lastUsed: NOW - 3 * DAY, approved: true }).allow, true);
  assertEquals(gate(disc, { lastUsed: NOW - 3 * DAY, approved: true, bySetting: true }).allow, false);
  assertEquals(gate(disc, { lastUsed: NOW - 40 * DAY, approved: true, bySetting: true }).allow, true); // D30 quiet
  assert(gate(disc, { lastUsed: NOW - 3 * DAY }).message.includes("used 3 days ago; apps using it will stop working"));
  assertEquals(gate(disc, { lastUsed: NOW - 3 * DAY, driver: "human" }).need, "typed:old laptop");
  assertEquals(gate(disc, { lastUsed: NOW - 3 * DAY, driver: "human", typed: "old laptop" }).allow, true);
  assertEquals(
    // 2026-12-18 (docs/revoke-simple.md): no "must have a site id" gate; the person's yes still covers a used key
    gate({ ...disc, siteRecord: { display: "x" } }, { lastUsed: NOW - 3 * DAY, approved: true }).allow,
    true,
  );
  assertEquals(gate(disc, { lastUsed: NOW - 40 * DAY }).need, "approval");
  assertEquals(gate(disc, { lastUsed: 0, driver: "human", typed: "old laptop" }).allow, true);
  assertEquals(gate({ ...disc, siteRecord: { display: "x" } }, { lastUsed: 0 }).need, "approval");
  // the expired/orphan shortcuts never apply to a discovered row: --yes alone is not consent for a key the user made
  assertEquals(gate({ ...disc, status: "expired" }, { lastUsed: 0 }).need, "approval");
  assertEquals(gate({ ...disc, status: "orphan" }, { lastUsed: 0, yes: true }).allow, false);
  assertEquals(gate({ ...disc, status: "expired" }).reason, "unknown_usage");
  assertEquals(gate({ ...disc, status: "expired" }, { approved: true }).allow, true); // a person's click, undated
  // a client claiming to be a human gets nothing: typed text is only read for the human driver
  assertEquals(gate(disc, { lastUsed: 0, typed: "old laptop" }).allow, false);
  // PROBABLE / AMBIGUOUS / NONE / CONFLICT / not ours / unattended: never
  // (2026-12-18: a made key with a weak or ambiguous record is found by similarity in the page; the gate asks for the
  // ordinary yes, and a tie or an unsure match is refused or asked there. A key Keystand didn't make stays refused.)
  assertEquals(gate(minted({ siteRecord: { confidence: "weak" } })).allow, true);
  assertEquals(gate(minted({ siteRecord: { confidence: "weak" } }), { yes: false }).reason, "needs_confirmation");
  assertEquals(gate(minted({ siteRecord: { confidence: "ambiguous" } })).allow, true);
  assertEquals(gate(minted({ siteRecord: { confidence: "weak" }, origin: "imported" })).allow, true);
  // 2026-12-18: a conflict or an unknown owner no longer refuses by itself; the ordinary yes is asked
  assertEquals(gate(minted({ row: { grade: "CONFLICT" } })).allow, true);
  assertEquals(gate(minted({ source: "import" })).allow, true);
  assertEquals(gate(minted(), { driver: "unattended" }).allow, false);
  // already revoked / expired / orphan
  assertEquals(gate(minted({ status: "revoked" })).already, true);
  assertEquals(gate(minted({ status: "expired" })).allow, true);
  assertEquals(gate(minted({ status: "orphan" }), { yes: false, driver: "human" }).need, "yes");
});

Deno.test("rotate start gate (§3.1)", () => {
  assertEquals(rotateGate(minted(), { driver: "agent", yes: true }), null);
  const linked = minted({ source: "import", owner: "yours", siteRecord: { confidence: "strong" } });
  assertEquals(rotateGate(linked, { driver: "agent", yes: true })?.need, "approval");
  assertEquals(rotateGate(linked, { driver: "agent", yes: true, approved: true }), null);
  assertEquals(rotateGate(minted({ valueKnown: false }), { driver: "agent", yes: true })?.reason, "not_linked");
  assertEquals(rotateGate(minted({ source: "import" }), { driver: "agent", yes: true })?.reason, "not_owner");
  assertEquals(
    rotateGate(minted({ siteRecord: { confidence: "weak" } }), { driver: "human", yes: true })?.reason,
    "not_linked",
  );
  assertEquals(rotateGate(minted(), { driver: "unattended", yes: true })?.reason, "unattended");
});

Deno.test("discover upsert: new rows tracked with no value; re-discover marks vanished rows gone; partial pages never do", async () => {
  const at = "2026-12-05T10:00:00+00:00";
  const opts = { complete: true, via: "page" as const, at, owner: "yours", ownerEvidence: ["row-match"] };
  const entries: Obj[] = [minted({ site: "mock", siteRecord: { confidence: "certain", display: "mk_ab••••zz" } })];
  const [rows] = await upsertDiscovered(entries, "mock", null, [
    { display: "mk_ab••••zz", siteKeyId: null, siteLabel: "prod" }, // Keyrack's own key: linked, not duplicated
    { display: "mk_cd••••yy", siteKeyId: "key_2", siteLabel: "old laptop" },
    { display: "mk_ef••••xx", siteKeyId: null, siteLabel: "ci" },
  ], opts);
  assertEquals(entries.length, 3);
  assertEquals(rows.map((r) => r.linked !== null), [true, false, false]);
  const disc = entries.filter((e) => e.origin === "discovered");
  assert(disc.every((e) => e.valueKnown === false && !("sha256" in e) && e.management === "tracked"));
  assertEquals(disc[0].siteRecord.rowBy, "siteKeyId");
  // the same rows again: no duplicates (matched by siteKeyId, else display + name)
  await upsertDiscovered(entries, "mock", null, [
    { display: "mk_cd••••yy", siteKeyId: "key_2", siteLabel: "renamed" },
    { display: "mk_ef••••xx", siteKeyId: null, siteLabel: "ci" },
  ], opts);
  assertEquals(entries.length, 3);
  // a partial page: absent rows are counted, never gone
  await upsertDiscovered(entries, "mock", null, [], { ...opts, complete: false });
  assert(disc.every((e) => e.status === "active" && e.row.notSeen === 1));
  // a complete page without key_2: gone
  const [, gone] = await upsertDiscovered(entries, "mock", null, [{
    display: "mk_ef••••xx",
    siteKeyId: null,
    siteLabel: "ci",
  }], opts);
  assertEquals(gone, [disc[0].id]);
  assertEquals(disc[0].status, "gone");
  assertEquals(entries[0].status, "active", "Keyrack's own key isn't marked gone by discover");
  // it comes back with the same site id: conflict, a human looks
  await upsertDiscovered(entries, "mock", null, [{ display: "mk_cd••••yy", siteKeyId: "key_2", siteLabel: "x" }], opts);
  assertEquals(disc[0].row.grade, "CONFLICT");
  assert(!JSON.stringify(entries).match(/\/Users\/|\/home\//), "no paths");
});

Deno.test("track findings: expiring, expired in places, unused (site says), no local copy, stale check", () => {
  const items = trackFindings([
    minted({ id: "a00000000001", validUntil: "2026-12-10", checkedAt: "2026-12-04T00:00:00Z" }),
    minted({
      id: "a00000000002",
      validUntil: "2026-11-01",
      pointers: [{ store: "env", loc: "x" }],
      checkedAt: "2026-12-04T00:00:00Z",
    }),
    minted({ id: "a00000000003", row: { lastUsed: { at: "2026-06-01" } }, checkedAt: "2026-12-04T00:00:00Z" }),
    minted({ id: "a00000000004", origin: "discovered", valueKnown: false }),
    minted({ id: "a00000000005", checkedAt: "2026-09-01T00:00:00Z" }),
    minted({ id: "a00000000006", status: "revoked" }),
  ], NOW);
  const kinds = items.map((i) => `${i.key_id.slice(-1)}:${i.kind}`);
  assertEquals(items[0].severity, "red");
  for (const k of ["1:expiring", "2:expired-in-places", "3:unused", "4:no-local-copy", "5:stale-check"]) {
    assert(kinds.includes(k), `${k} in ${kinds}`);
  }
  assert(!kinds.some((k) => k.startsWith("6:")), "revoked keys have no findings");
});

fakeTest(
  "replace: an owner-supplied value goes to every confirmed place of the old key; the old one is gone",
  async (f) => {
    const home = `${f.home}/.keyrack`;
    await Deno.mkdir(home, { recursive: true });
    const proj = `${f.home}/proj`;
    await Deno.mkdir(proj);
    await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
    const cfg = await Config.load(home);
    const lg = new LedgerDb(home);
    const fl = new Flow(home, { cfg, ledger: lg, env: {} });
    const oldVal = "zz_" + "fake0".repeat(8), newVal = "zz_" + "feed0".repeat(8);
    const proj0 = await Project.at(cfg, { envFile: `${proj}/.env` });
    const pl = await fl.plan("mysite", "env", proj0);
    const r = await fl.recordNew("mysite", new Secret(oldVal), pl, proj0, "MYSITE_API_KEY", {
      label: "prod",
      source: "import",
    });
    assertEquals(r.status, "ok", JSON.stringify(r));
    await lg.edit((es) => {
      for (const e of es) e.owner = "external"; // someone else's key: replace works for any owner
    });
    await Deno.writeTextFile(`${f.home}/from-owner.env`, `MYSITE_API_KEY=${newVal}\n`); // outside the project
    lg.close();
    const { cmdReplace } = await import("../../src/cli/lifecycle.ts");
    const lines: string[] = [];
    const cwd = Deno.cwd();
    Deno.chdir(proj);
    let code: number;
    try {
      code = await cmdReplace(
        {
          home,
          places: { userRecipes: `${home}/recipes`, devRecipes: null, feedDir: `${home}/feed`, bundled: null },
          repo: null,
          registry: null,
          out: (s = "") => lines.push(s),
          err: () => {},
        },
        [r.key_id],
        { "--from": `${f.home}/from-owner.env:MYSITE_API_KEY`, "--json": true },
      );
    } finally {
      Deno.chdir(cwd);
    }
    const out = JSON.parse(lines.join("\n"));
    assertEquals([code, out.status, out.action], [0, "ok", "replaced"], lines.join("\n"));
    assert(
      (await Deno.readTextFile(`${proj}/.env`)).includes(`MYSITE_API_KEY=${newVal}`),
      ".env now holds the new value",
    );
    const ledger = await Deno.readTextFile(`${home}/ledger.json`);
    assert(!ledger.includes(newVal) && !ledger.includes(oldVal), "no values in the ledger");
    const es = JSON.parse(ledger);
    const old = es.find((e: Obj) => e.id === r.key_id), nw = es.find((e: Obj) => e.id === out.key_id);
    assertEquals([old.status, old.replacedBy], ["gone", out.key_id]);
    assertEquals([nw.status, nw.owner, nw.label, nw.replaces], ["active", "external", "prod", r.key_id]);
  },
);
