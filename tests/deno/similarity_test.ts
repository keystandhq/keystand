// The similarity rule (docs/invariants.md "Revoke", decided 2026-12-18): scoring, the decision, and that the page side
// (extension/engine.js, between the ks-similarity markers) scores exactly as src/core/similarity.ts does.
import { assert, assertEquals } from "./_assert.ts";
import {
  decideMatch,
  fingerprint,
  FLOOR,
  HIGH,
  type Known,
  MARGIN,
  type RowFacts,
  scoreRows,
  similarityMarker,
} from "../../src/core/similarity.ts";

const known: Known = {
  name: "ks-ours",
  labelGenerated: true,
  rehearsalFound: true,
  mintedAt: Date.UTC(2026, 11, 18, 12),
};
const ours: RowFacts = { index: 0, nameExact: true, nameWhole: true, nameDrawn: true, createdAt: known.mintedAt };
const look = (index: number, more: Partial<RowFacts> = {}): RowFacts => ({
  index,
  nameWhole: false,
  nameDrawn: false,
  ...more,
});
const top = (rows: RowFacts[], k: Known = known) => decideMatch(scoreRows(rows, k));

Deno.test("thresholds are the documented ones", () => {
  assertEquals([HIGH, MARGIN, FLOOR], [0.85, 0.25, 0.15]);
});

Deno.test("the site's own id, one row, is decisive; another row's id caps the score", () => {
  const k = { ...known, siteKeyId: "key_abc123" };
  const s = scoreRows([{ index: 0, siteId: "key_abc123" }, { ...ours, index: 1, siteId: "key_zzz999" }], k);
  assertEquals(s[0], { index: 0, score: 1, signals: ["site-id"] });
  assert(s[1].score <= 0.3, "another key's id is never above 0.3");
  // the same id on two rows describes the markup: not decisive
  const two = scoreRows([{ index: 0, siteId: "key_abc123" }, { index: 1, siteId: "key_abc123" }], k);
  assert(two.every((x) => x.score < 1));
});

Deno.test("the site's id on a row whose mask is another key's is not decisive: capped at 0.3", () => {
  const k = { ...known, siteKeyId: "key_abc123", display: "sk-ab••••cd34" };
  const [s] = scoreRows([{ index: 0, siteId: "key_abc123", display: "sk-zz••••yy99" }], k);
  assert(s.score <= 0.3 && !s.signals.includes("site-id"), JSON.stringify(s));
});

Deno.test("a mask the site shows: equal adds, different caps, half adds less", () => {
  const k = { ...known, display: "sk-ab••••cd34" };
  const [a, b, c] = scoreRows([
    { index: 0, display: "sk-ab••••cd34" },
    { index: 1, display: "sk-zz••••yy99" },
    { index: 2, display: "sk-ab••••...cd34", displayHalf: true },
  ], k);
  assert(a.signals.includes("display") && a.score === 0.5);
  assert(b.signals.includes("display-differs") && b.score === 0);
  assert(c.signals.includes("display-half") && c.score === 0.3);
});

Deno.test("our name alone, random and rehearsed, is high; with a near mint date it is higher", () => {
  const [s] = scoreRows([{ ...ours, createdAt: null }], known);
  assertEquals(s.score, 0.85);
  assertEquals(top([{ ...ours, createdAt: null }]).action, "delete");
  assert(scoreRows([ours], known)[0].score >= 0.95);
});

Deno.test("a name chosen by the user or an agent (--label) is a normal signal: with dates it deletes, without it asks", () => {
  // decided 2026-12-18: no longer a veto; the same scoring as a generated name, minus the generated/rehearsal bonuses
  const k: Known = { name: "prod-key", mintedAt: Date.UTC(2026, 11, 18, 12) };
  const row: RowFacts = {
    index: 0,
    nameExact: true,
    nameWhole: true,
    nameDrawn: true,
    createdAt: k.mintedAt,
    lastUsed: 0,
  };
  const d = top([row], k);
  assertEquals([d.action, d.top!.score], ["delete", 0.88]);
  assertEquals(top([{ ...row, lastUsed: null }], k).top!.score, 0.85);
  assertEquals(top([{ ...row, createdAt: null, lastUsed: null }], k).action, "ask");
});

Deno.test("a name the user chose and nothing else: asks, not deletes", () => {
  const k = { name: "prod" };
  const d = top([{ index: 0, nameExact: true, nameWhole: true, nameDrawn: true }], k);
  assertEquals(d.action, "ask");
  assertEquals(d.top!.score, 0.7);
});

Deno.test("a name glued to a badge (whole as drawn) scores high and deletes with the mint date", () => {
  const glued: RowFacts = { index: 0, nameWhole: false, nameDrawn: true, createdAt: known.mintedAt };
  const d = top([glued]);
  assertEquals(d.action, "delete");
  assert(d.top!.signals.includes("name-glued"));
});

Deno.test("partial and prefix names are no feature: ab inside ab12 scores nothing for the name", () => {
  const [s] = scoreRows([{ index: 0, nameExact: false, nameWhole: false, nameDrawn: false }], { name: "ks-test-ab" });
  assertEquals(s, { index: 0, score: 0, signals: [] });
  assertEquals(top([{ index: 0, nameWhole: false, nameDrawn: false }], { name: "ks-test-ab" }).action, "none");
});

Deno.test("our row beside lookalikes: ours wins by the margin, the others stay far below", () => {
  const rows = [ours, look(1), look(2, { nameWhole: true, nameDrawn: false }), look(3)];
  const d = top(rows.map((r, i) => ({ ...r, index: i })));
  assertEquals([d.action, d.top!.index], ["delete", 0]);
  assert(d.top!.score - d.second!.score >= MARGIN);
});

Deno.test("two rows about as likely: a tie, never a pick", () => {
  const d = top([{ ...ours, index: 0 }, { ...ours, index: 1 }]);
  assertEquals(d.action, "tie");
  // near-tie: within the margin
  const k = { name: "prod", display: "x••••1" };
  const near = top([
    { index: 0, nameExact: true, nameWhole: true, nameDrawn: true, display: "x••••1" },
    { index: 1, nameExact: true, nameWhole: true, nameDrawn: true, display: "x••••2" },
  ], k);
  assert(near.action === "ask" || near.action === "delete", "a different mask caps the second row; not a tie");
  assertEquals(near.top!.index, 0);
});

Deno.test("a lookalike alone (our row gone) is below the threshold: asks if anything resembles, else nothing", () => {
  const lonely = look(0, { createdAt: known.mintedAt, lastUsed: 0 });
  assertEquals(top([lonely]).action, "ask");
  assert(top([lonely]).top!.score < HIGH);
  assertEquals(top([look(0)]).action, "none");
});

Deno.test("no rows: nothing", () => {
  assertEquals(top([]).action, "none");
});

Deno.test("nothing raises a score past what the facts give; the marker shows score and signals, never a key", () => {
  const s = scoreRows([ours], known)[0];
  assertEquals(s.score, scoreRows([ours], known)[0].score);
  assert(/^matched by similarity [01]\.\d\d \(signals: .*\)$/.test(similarityMarker(s)));
});

Deno.test("fingerprint ignores ticking times and whitespace, not the words", () => {
  assertEquals(
    fingerprint("ours  Created 5 minutes ago", "sk-••1"),
    fingerprint("ours Created 6 minutes ago", "sk-••1"),
  );
  assert(fingerprint("ours", null) !== fingerprint("ours2", null));
  assert(/^[0-9a-f]{8}$/.test(fingerprint("x", null)));
});

Deno.test("the page side (engine.js) scores and decides exactly as the core does", async () => {
  const src = await Deno.readTextFile(new URL("../../extension/engine.js", import.meta.url));
  const a = src.indexOf("/* ks-similarity:begin */"), b = src.indexOf("/* ks-similarity:end */");
  assert(a > 0 && b > a, "markers in engine.js");
  const page = new Function(`${src.slice(a, b)}\nreturn { scoreRows, decideMatch };`)() as {
    scoreRows: typeof scoreRows;
    decideMatch: typeof decideMatch;
  };
  const rowSets: RowFacts[][] = [
    [],
    [ours],
    [ours, look(1), look(2, { nameWhole: true, nameDrawn: false })],
    [{ ...ours, index: 0 }, { ...ours, index: 1 }],
    [look(0, { createdAt: known.mintedAt, lastUsed: 0 })],
    [{ index: 0, siteId: "key_abc123" }, { ...ours, index: 1, siteId: "key_zzz999" }],
    [{ index: 0, nameWhole: false, nameDrawn: true, createdAt: known.mintedAt }, look(1, { display: "x" })],
    [{ index: 0, display: "sk-ab••••cd34", rowTextFits: true }, { index: 1, display: "q", displayHalf: true }],
  ];
  const ks: Known[] = [
    known,
    { ...known, siteKeyId: "key_abc123", display: "sk-ab••••cd34" },
    { name: "prod", position: { index: 0, count: 3 } },
    { ...known, labelGenerated: false, rehearsalFound: false, mintedAt: null },
  ];
  for (const rows of rowSets) {
    for (const k of ks) {
      const x = scoreRows(rows, k), y = page.scoreRows(rows, k);
      assertEquals(y, x);
      assertEquals(page.decideMatch(y), decideMatch(x));
    }
  }
});
