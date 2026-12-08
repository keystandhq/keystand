// `match --pick`, `resolve` and `forget` (docs/key-lifecycle-ux.md §1.4, §4.5, §6.8, decisions 1 and 2 of §8):
// the pure rules (candidates, pinning, the one allowed upgrade, conflict evidence) and the three commands against a
// temp ledger with the keys page's rows and the keyboard replaced (ui seams). No browser, no helper, no ~/.keyrack.
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import { LedgerDb } from "../../src/core/db.ts";
import { gradeOf, managementOf } from "../../src/helper/sitekeys.ts";
import {
  applyPick,
  cmdForget,
  cmdMatchPick,
  cmdResolve,
  conflictEvidence,
  otherClaimants,
  pickCandidates,
  releaseRow,
  revokedOnSite,
  rowIdentity,
  ui,
} from "../../src/cli/pick.ts";

type Obj = Record<string, any>;
const E = (id: string, o: Obj = {}): Obj => ({
  id,
  site: "mockdash",
  account: "me@example.com",
  status: "active",
  label: `key-${id.slice(-2)}`,
  hint: "mk_abcd…77qq",
  createdAt: "2026-12-01T00:00:00+00:00",
  source: "import",
  owner: "yours",
  valueKnown: true,
  sha256: id.repeat(6).slice(0, 64).replace(/[^0-9a-f]/g, "a"),
  pointers: [],
  pending: [],
  v: 2,
  siteRecord: { display: "mk_ab12••••77qq", confidence: "weak", matchedBy: "mask-fits-one-row", rowBy: null },
  ...o,
});
const ROWS = [
  { display: "mk_ab12••••77qq", siteKeyId: "key_aaa111", siteLabel: "laptop" },
  { display: "mk_ab12••••88rr", siteKeyId: "key_bbb222", siteLabel: "ci" },
  { display: "mk_zz99••••00dd", siteKeyId: null, siteLabel: "old" },
  { display: "mk_zz99••••00dd", siteKeyId: null, siteLabel: "older" }, // same text as the row above: not pinnable
];

Deno.test("pick rules: candidates skip rows other keys hold; a row needs an id or a unique display to be pinned", () => {
  const e = E("a00000000001", { siteRecord: { confidence: "ambiguous" } });
  const other = E("a00000000002", { siteRecord: { siteKeyId: "key_aaa111", confidence: "certain" } });
  const c = pickCandidates([e, other], e, ROWS);
  assertEquals(c.map((r) => r.siteKeyId), ["key_bbb222", null, null]);
  assertEquals(otherClaimants([e, other], e, ROWS[0]).map((x) => x.id), ["a00000000002"]);
  assertEquals(otherClaimants([e, { ...other, status: "revoked" }], e, ROWS[0]), []); // dead rows don't claim
  // narrowed to the ids the last match listed
  const e2 = E("a00000000003", { row: { grade: "AMBIGUOUS", candidates: ["key_bbb222"] } });
  assertEquals(pickCandidates([e2], e2, ROWS).map((r) => r.siteKeyId), ["key_bbb222"]);
  // identity
  assertEquals(rowIdentity(ROWS[0], ROWS), "siteKeyId");
  assertEquals(rowIdentity(ROWS[2], ROWS), null);
  const solo = { display: "mk_only••••1234", siteKeyId: null, siteLabel: null };
  assertEquals(rowIdentity(solo, [...ROWS, solo]), "display");
});

Deno.test("applyPick: STRONG with human-pick evidence, never EXACT; management follows the evidence", () => {
  const x = E("a00000000004", { row: { grade: "PROBABLE", evidence: ["mask:head4"] } });
  assertEquals([gradeOf(x), managementOf(x)], ["PROBABLE", "tracked"]);
  applyPick(x, ROWS[1], "siteKeyId", "2026-12-05T12:00:00+00:00");
  assertEquals(gradeOf(x), "STRONG");
  assertEquals(x.row.evidence, ["mask:head4", "human-pick"]);
  assertEquals(x.row.humanPickAt, "2026-12-05T12:00:00+00:00");
  assertEquals([x.siteRecord.confidence, x.siteRecord.siteKeyId, x.siteRecord.rowBy], [
    "strong",
    "key_bbb222",
    "siteKeyId",
  ]);
  assertEquals([x.management, managementOf(x)], ["linked", "linked"]);
  assert(gradeOf(x) !== "EXACT" && x.siteRecord.confidence !== "certain");
});

Deno.test("conflict evidence: reappeared rows, two entries on one row, invalid-but-listed", () => {
  const a = E("a00000000005", {
    status: "gone",
    goneAt: "2026-12-01T00:00:00Z",
    row: { grade: "CONFLICT", evidence: ["reappeared"], lastSeenAt: "2026-12-05T00:00:00Z" },
  });
  assertEquals(conflictEvidence([a], a).map((v) => v.kind), ["reappeared"]);
  const b = E("a00000000006", { siteRecord: { siteKeyId: "key_aaa111", confidence: "strong" } });
  const c = E("a00000000007", { siteRecord: { siteKeyId: "key_aaa111", confidence: "strong" } });
  const ev = conflictEvidence([b, c], b);
  assertEquals(ev.map((v) => v.kind), ["two-entries-claim-row"]);
  assertEquals(ev[0].entries, ["a00000000006", "a00000000007"]);
  const d = E("a00000000008", { validity: "invalid", row: { lastSeenAt: "2026-12-05T00:00:00Z" } });
  assertEquals(conflictEvidence([d], d).map((v) => v.kind), ["invalid-but-listed"]);
  assertEquals(conflictEvidence([E("a00000000009")], E("a00000000009")), []);
  const lost = E("a0000000000a", { siteRecord: { siteKeyId: "key_x", confidence: "strong" } });
  releaseRow(lost, "t");
  assertEquals([gradeOf(lost), lost.siteRecord.siteKeyId, lost.siteRecord.confidence], ["NONE", null, "weak"]);
});

// ---------------------------------------------------------------- the commands
async function rig(f: { home: string }, entries: Obj[]) {
  const home = `${f.home}/.keyrack`;
  await Deno.mkdir(home, { recursive: true });
  const lg = new LedgerDb(home);
  await lg.save(entries);
  lg.close();
  const lines: string[] = [], errs: string[] = [];
  const ctx = {
    home,
    places: { userRecipes: `${home}/recipes`, devRecipes: null, feedDir: `${home}/feed`, bundled: null },
    repo: null,
    registry: null,
    out: (s = "") => lines.push(s),
    err: (s: string) => errs.push(s),
  };
  const load = async () => {
    const l = new LedgerDb(home);
    try {
      return await l.load();
    } finally {
      l.close();
    }
  };
  /** run a command as a human (answers = the typed lines, in order) or as an agent (--json / no TTY). */
  const run = async (
    fn: (c: any, p: string[], fl: any) => Promise<number>,
    pos: string[],
    flags: Obj,
    o: { human?: boolean; answers?: string[]; rows?: Obj | null } = {},
  ) => {
    const asked: string[] = [];
    const saved = { ...ui };
    ui.isHuman = () => !!o.human;
    ui.ask = (q) => (asked.push(q), (o.answers ?? []).shift() ?? null);
    ui.fetchRows = () => Promise.resolve(o.rows ?? { rows: ROWS });
    lines.length = 0;
    errs.length = 0;
    try {
      const code = await fn(ctx, pos, flags);
      const text = lines.join("\n");
      let json: Obj | null = null;
      try {
        json = JSON.parse(text);
      } catch { /* text */ }
      return { code, text, err: errs.join("\n"), json, asked };
    } finally {
      Object.assign(ui, saved);
    }
  };
  return { run, load, home };
}

fakeTest(
  "match --pick: an agent never raises a grade (not even with --yes); a human's pick makes it STRONG",
  async (f) => {
    const a = E("a00000000001", { siteRecord: { display: "mk_ab12••••77qq", confidence: "weak", matchedBy: "mask" } });
    const other = E("a00000000002", { siteRecord: { siteKeyId: "key_aaa111", confidence: "certain" } });
    const t = await rig(f, [a, other]);
    // agent: --json, --yes: exit 2, human_only, nothing changed
    const ag = await t.run(cmdMatchPick, [a.id], { "--pick": true, "--json": true, "--yes": true });
    assertEquals([ag.code, ag.json?.reason, ag.json?.status], [2, "human_only", "needs_human"], ag.text);
    assertEquals(gradeOf((await t.load()).find((x) => x.id === a.id)!), "PROBABLE");
    // human: asked which row, then to confirm; the row `other` holds is not offered; chosen by number
    const h = await t.run(cmdMatchPick, [a.id], { "--pick": true }, { human: true, answers: ["1", "y"] });
    assertEquals(h.code, 0, h.text + h.err);
    const shown = h.text.split("\n").filter((l) => /^\s+\d+\./.test(l));
    assertEquals(shown.length, 3, h.text); // key_bbb222 + the two unpinnable-text rows; key_aaa111 is another key's
    const after = (await t.load()).find((x) => x.id === a.id)!;
    assertEquals([gradeOf(after), after.siteRecord.siteKeyId, after.row.evidence.includes("human-pick")], [
      "STRONG",
      "key_bbb222",
      true,
    ]);
    assertEquals(after.siteRecord.confidence, "strong");
    // already STRONG: nothing to do
    const again = await t.run(cmdMatchPick, [a.id], { "--pick": true, "--json": true });
    assertEquals([again.code, again.json?.already], [0, true]);
  },
);

fakeTest("match --pick: declined, unpinnable, conflict, none and not-live rows change nothing", async (f) => {
  const p = E("a00000000011");
  const conflict = E("a00000000012", { row: { grade: "CONFLICT", evidence: ["reappeared"] } });
  const none = E("a00000000013", { siteRecord: { confidence: "none" }, row: { grade: "NONE" } });
  const dead = E("a00000000014", { status: "revoked" });
  const t = await rig(f, [p, conflict, none, dead]);
  const before = JSON.stringify(await t.load());
  const decl = await t.run(cmdMatchPick, [p.id], { "--pick": true }, { human: true, answers: ["0"] });
  assertEquals(decl.code, 2, decl.text + decl.err);
  const no = await t.run(cmdMatchPick, [p.id], { "--pick": true }, { human: true, answers: ["1", "n"] });
  assertEquals(no.code, 2);
  // rows 3 and 4 share their text and have no id: picking one is refused
  const un = await t.run(cmdMatchPick, [p.id], { "--pick": true }, {
    human: true,
    answers: ["2"],
    rows: { rows: [ROWS[2], ROWS[3]] },
  });
  assertEquals(un.code, 2);
  assert(un.err.includes("can't find it again"), un.err);
  assertEquals((await t.run(cmdMatchPick, [conflict.id], { "--pick": true, "--json": true })).json?.reason, "conflict");
  assertEquals((await t.run(cmdMatchPick, [none.id], { "--pick": true, "--json": true })).json?.reason, "no_candidate");
  assertEquals((await t.run(cmdMatchPick, [dead.id], { "--pick": true, "--json": true })).json?.reason, "not_live");
  assertEquals((await t.run(cmdMatchPick, ["ffff"], { "--pick": true, "--json": true })).json?.reason, "not_found");
  // the helper being down / a wrong account are reported, not guessed around
  const down = await t.run(cmdMatchPick, [p.id], { "--pick": true }, {
    human: true,
    rows: { error: "the helper isn't running", reason: "helper_down" },
  });
  assertEquals(down.code, 1);
  assertEquals(JSON.stringify(await t.load()), before);
});

fakeTest(
  "resolve: an agent sees the evidence and nothing changes; a human picks the owner (others release the row)",
  async (f) => {
    const b = E("a00000000021", {
      siteRecord: { siteKeyId: "key_aaa111", confidence: "strong", display: "mk_ab12••••77qq" },
    });
    const c = E("a00000000022", {
      siteRecord: { siteKeyId: "key_aaa111", confidence: "strong", display: "mk_ab12••••77qq" },
    });
    const g = E("a00000000023", {
      status: "gone",
      origin: "discovered",
      valueKnown: false,
      goneAt: "2026-12-01T00:00:00Z",
      siteRecord: { siteKeyId: "key_ggg333", confidence: "strong", display: "mk_gg33••••44hh" },
      row: { grade: "CONFLICT", evidence: ["reappeared"], lastSeenAt: "2026-12-05T00:00:00Z" },
    });
    const t = await rig(f, [
      b,
      c,
      g,
      E("a00000000024", { siteRecord: { display: "mk_qq00••••11zz", confidence: "strong" } }),
    ]);
    const before = JSON.stringify(await t.load());
    const ag = await t.run(cmdResolve, [b.id], { "--json": true });
    assertEquals(
      [ag.code, ag.json?.reason, ag.json?.evidence?.[0]?.kind],
      [2, "human_only", "two-entries-claim-row"],
      ag.text,
    );
    assertEquals(JSON.stringify(await t.load()), before);
    // nothing to resolve
    assertEquals((await t.run(cmdResolve, ["a00000000024"], { "--json": true })).json?.action, "nothing");
    // human: 1 = an entry owns the row; the second listed (c) owns it; confirm
    const h = await t.run(cmdResolve, [b.id], {}, { human: true, answers: ["1", "2", "y"] });
    assertEquals(h.code, 0, h.text + h.err);
    const es = await t.load();
    const nb = es.find((x) => x.id === b.id)!, nc = es.find((x) => x.id === c.id)!;
    assertEquals([gradeOf(nc), nc.row.evidence.includes("human-pick"), nc.siteRecord.siteKeyId], [
      "STRONG",
      true,
      "key_aaa111",
    ]);
    assertEquals([gradeOf(nb), nb.siteRecord.siteKeyId], ["NONE", null]);
    assertEquals(conflictEvidence(es, nc), []);
    // a gone row that reappeared: the human says it is the same key -> active again, STRONG
    const r = await t.run(cmdResolve, [g.id], {}, { human: true, answers: ["1", "1", "y"] });
    assertEquals(r.code, 0, r.text + r.err);
    const ng = (await t.load()).find((x) => x.id === g.id)!;
    assertEquals([ng.status, gradeOf(ng), ng.goneAt], ["active", "STRONG", undefined]);
    // leaving it, and a declined pick, change nothing
    const keep = JSON.stringify(await t.load());
    assertEquals((await t.run(cmdResolve, [nb.id], {}, { human: true, answers: ["0"] })).code, 0); // nothing left to resolve
    assertEquals(JSON.stringify(await t.load()), keep);
  },
);

fakeTest("resolve: a human can mark a place as holding another key, or forget the entry", async (f) => {
  const ptr = { store: "env", loc: "env:p-1:MOCKDASH_API_KEY", scope: {}, at: "2026-12-01T00:00:00+00:00" };
  const g = E("a00000000031", {
    pointers: [ptr, { store: "keychain", loc: "mockdash:a00000000031", scope: {}, at: "2026-12-01T00:00:00+00:00" }],
    row: { grade: "CONFLICT", evidence: ["reappeared"] },
  });
  const t = await rig(f, [g]);
  const r = await t.run(cmdResolve, [g.id], {}, { human: true, answers: ["2", "1", "y"] });
  assertEquals(r.code, 0, r.text + r.err);
  const e = (await t.load())[0];
  assertEquals(e.pointers.map((p: Obj) => p.store), ["keychain"]);
  assertEquals(gradeOf(e), "CONFLICT"); // still has to be resolved; the output says how
  assert(r.text.includes("still CONFLICT"), r.text);
  const fo = await t.run(cmdResolve, [g.id], {}, { human: true, answers: ["3", "y"] });
  assertEquals(fo.code, 0, fo.text + fo.err);
  assertEquals((await t.load()).length, 0);
});

fakeTest(
  "forget: ledger row only; an agent needs --yes, a human confirms; --revoked-by-hand needs an invalid check",
  async (f) => {
    const copy = `${f.home}/.env`;
    await Deno.writeTextFile(copy, "MOCKDASH_API_KEY=mk_stays_here_untouched_0123456789\n");
    const a = E("a00000000041", { pointers: [{ store: "env", loc: "env:p-1:MOCKDASH_API_KEY", scope: {}, at: "t" }] });
    const b = E("a00000000042");
    const r = E("a00000000043", { status: "retiring", rotation: { state: "retiring" } });
    const inv = E("a00000000044", { validity: "invalid", label: "dead-key" });
    const t = await rig(f, [a, b, r, inv]);
    // agent without --yes: exit 2, the plan, nothing changed
    const ag = await t.run(cmdForget, [a.id], { "--json": true });
    assertEquals([ag.code, ag.json?.reason], [2, "needs_yes"], ag.text);
    assertEquals((await t.load()).length, 4);
    // agent with --yes: dropped; the site is untouched and the copy stays where it is
    const y = await t.run(cmdForget, [a.id], { "--json": true, "--yes": true });
    assertEquals([y.code, y.json?.action, y.json?.site_untouched, y.json?.left_in_place], [0, "forgotten", true, [
      "env",
    ]], y.text);
    assert(!(await t.load()).some((x) => x.id === a.id));
    assert((await Deno.readTextFile(copy)).includes("stays_here"));
    assert(!y.text.includes("sha256"), "no hash in the output");
    // human: declined then accepted
    const no = await t.run(cmdForget, [b.id], {}, { human: true, answers: ["n"] });
    assertEquals(no.code, 2);
    assert((await t.load()).some((x) => x.id === b.id));
    const yes = await t.run(cmdForget, [b.id], {}, { human: true, answers: ["y"] });
    assertEquals(yes.code, 0, yes.text + yes.err);
    assert(!(await t.load()).some((x) => x.id === b.id));
    // a rotation in progress blocks it
    assertEquals((await t.run(cmdForget, [r.id], { "--json": true, "--yes": true })).json?.reason, "rotating");
    // --revoked-by-hand: refused while the key still checks valid (unknown), allowed once check said invalid
    const keep = E("a00000000045");
    const t2 = await rig(f, [keep, inv]);
    assertEquals(
      (await t2.run(cmdForget, [keep.id], { "--json": true, "--yes": true, "--revoked-by-hand": true })).json?.reason,
      "still_valid",
    );
    const rb = await t2.run(cmdForget, [inv.id], { "--json": true, "--yes": true, "--revoked-by-hand": true });
    assertEquals([rb.code, rb.json?.action], [0, "revoked-by-hand"], rb.text);
    const kept = (await t2.load()).find((x) => x.id === inv.id)!;
    assertEquals([kept.status, kept.revokedBy], ["revoked", "hand"]);
    assertEquals(rb.json?.proof, "check");
    assert(
      (kept.history ?? []).some((h: Obj) => h.event === "revoked" && h.detail === "by hand on mockdash (proof: check)"),
      JSON.stringify(kept.history),
    );
    // by label; unknown id; ambiguous prefix
    assertEquals(
      (await t2.run(cmdForget, ["nope-label"], { "--json": true, "--yes": true })).json?.reason,
      "not_found",
    );
  },
);

// ---------------------------------------------------------------- forget --revoked-by-hand without a check
const PINNED = (id: string, o: Obj = {}) =>
  E(id, {
    label: "runway-laptop",
    siteRecord: { siteKeyId: "key_ddd444", display: "mk_dd44••••44dd", confidence: "strong", rowBy: "siteKeyId" },
    ...o,
  });
const OTHERS: Obj[] = [
  { display: "mk_ab12••••88rr", siteKeyId: "key_bbb222", siteLabel: "ci", text: "ci mk_ab12••••88rr Active" },
];
const OURS = (text: string): Obj => ({
  display: "mk_dd44••••44dd",
  siteKeyId: "key_ddd444",
  siteLabel: "runway-laptop",
  text,
});

Deno.test("revokedOnSite: absent or marked revoked, by the revoke's row identity; anything else proves nothing", () => {
  const e = PINNED("a00000000051");
  assertEquals(revokedOnSite(e, OTHERS as any), { proof: "site-absent" });
  assertEquals(revokedOnSite(e, [...OTHERS, OURS("runway-laptop mk_dd44••••44dd Deleted")] as any), {
    proof: "site-status",
    word: "deleted",
  });
  for (const w of ["Revoked", "disabled"]) {
    assert("proof" in revokedOnSite(e, [OURS(`runway-laptop mk_dd44••••44dd ${w}`)] as any), w);
  }
  const no = (rows: Obj[], x: Obj = e, complete = true) => "problem" in revokedOnSite(x, rows as any, complete);
  assert(no([OURS("runway-laptop mk_dd44••••44dd Active Delete")]), "still listed, not marked");
  assert(no([]), "an empty list proves nothing");
  assert(no(OTHERS, e, false), "a page that didn't settle");
  assert(no(OTHERS, E("a00000000052")), "not pinned (weak): match first");
  assert(
    no([...OTHERS, { display: null, siteKeyId: "key_eee555", siteLabel: "runway-laptop", text: "runway-laptop" }]),
    "our name still listed",
  );
  assert(
    no([...OTHERS, { display: "mk_dd44••••44dd", siteKeyId: "key_zzz999", siteLabel: "x", text: "x" }]),
    "our display still listed",
  );
  assert(no([OURS("Deleted"), OURS("Deleted")]), "two rows with our id");
  assert(no([{ ...OURS("Deleted"), display: "mk_ff00••••00ff" }]), "the row's display isn't ours");
  // a label that says "deleted" is not the row's state
  assert(no([OURS("old-deleted-key mk_dd44••••44dd Active")], PINNED("a00000000053", { label: "old-deleted-key" })));
  // pinned by its unique display (no site id)
  const d = PINNED("a00000000054", {
    siteRecord: { display: "mk_dd44••••44dd", confidence: "certain", rowBy: "display" },
  });
  const dRow = { display: "mk_dd44••••44dd", siteKeyId: null, siteLabel: null, text: "mk_dd44••••44dd revoked" };
  assertEquals(revokedOnSite(d, [dRow] as any), { proof: "site-status", word: "revoked" });
});

fakeTest(
  "forget --revoked-by-hand: a human's typed yes, or the keys page itself; never an agent's word alone",
  async (f) => {
    const a = PINNED("a00000000061"), b = PINNED("a00000000062"), u = E("a00000000063"), h = PINNED("a00000000064");
    const t = await rig(f, [a, b, u, h]);
    const flags = { "--json": true, "--yes": true, "--revoked-by-hand": true };
    // agent without --yes: asked for it first
    const r0 = await t.run(cmdForget, [a.id], { "--json": true, "--revoked-by-hand": true }, {
      rows: { rows: OTHERS },
    });
    assertEquals([r0.code, r0.json?.reason], [2, "needs_yes"], r0.text);
    // the row is still listed and active: refused, nothing changed
    const r1 = await t.run(cmdForget, [b.id], flags, { rows: { rows: [...OTHERS, OURS("runway-laptop Active")] } });
    assertEquals([r1.code, r1.json?.reason], [2, "still_valid"], r1.text);
    assert(r1.text.includes("doesn't say it is revoked"), r1.text);
    assertEquals((await t.load()).find((x) => x.id === b.id)!.status, "active");
    // not pinned: refused even with the row gone (match first)
    const r2 = await t.run(cmdForget, [u.id], flags, { rows: { rows: OTHERS } });
    assertEquals([r2.code, r2.json?.reason], [2, "still_valid"], r2.text);
    // the keys page can't be read: refused
    const r3 = await t.run(cmdForget, [a.id], flags, { rows: { error: "the helper isn't running (keystand serve)" } });
    assertEquals([r3.code, r3.json?.reason], [2, "still_valid"], r3.text);
    // gone from a fresh load of the keys page: recorded, with the proof in the history
    const r4 = await t.run(cmdForget, [a.id], flags, { rows: { rows: OTHERS } });
    assertEquals([r4.code, r4.json?.action, r4.json?.proof], [0, "revoked-by-hand", "site-absent"], r4.text);
    let x = (await t.load()).find((y) => y.id === a.id)!;
    assertEquals([x.status, x.revokedBy], ["revoked", "hand"]);
    assert(
      x.history.some((ev: Obj) => ev.detail === "by hand on mockdash (proof: site-absent)"),
      JSON.stringify(x.history),
    );
    // still listed but marked Deleted (Runway keeps the row)
    const r5 = await t.run(cmdForget, [b.id], flags, { rows: { rows: [...OTHERS, OURS("runway-laptop Deleted")] } });
    assertEquals([r5.code, r5.json?.proof], [0, "site-status deleted"], r5.text);
    // a human at a terminal: "y" is not enough, "yes" is; the page is not needed
    const n = await t.run(cmdForget, [h.id], { "--revoked-by-hand": true }, {
      human: true,
      answers: ["y"],
      rows: { error: "unused" },
    });
    assertEquals(n.code, 2);
    assertEquals((await t.load()).find((y) => y.id === h.id)!.status, "active");
    const ok = await t.run(cmdForget, [h.id], { "--revoked-by-hand": true }, {
      human: true,
      answers: ["yes"],
      rows: { error: "unused" },
    });
    assertEquals(ok.code, 0, ok.text + ok.err);
    assertEquals(ok.asked.length, 1, "one question: the typed yes");
    x = (await t.load()).find((y) => y.id === h.id)!;
    assertEquals(x.status, "revoked");
    assert(x.history.some((ev: Obj) => ev.detail === "by hand on mockdash (proof: human)"), JSON.stringify(x.history));
  },
);
