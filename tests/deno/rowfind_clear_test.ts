// When a revoke may delete with no question (decided 2026-12-20 by the maintainer, after the 2026-12-20 security review,
// finding 4): a clear match needs the site's id, or our name (whole, cut, or its unique random part) in exactly one row.
// The mask only agrees, never decides alone. Placeholder names and masks only; no key.
import { assert, assertEquals } from "./_assert.ts";
import { decide, type Known, randIn, randPart, type RowEvidence, stillOurs, toolsFor } from "../../src/core/rowfind.ts";

const NAME = "ks-k7f2-myapp";
const MASK = "sk-proj-••••••••"; // what a same-prefix-and-bullets site shows for EVERY key
const row = (index: number, pieces: string[], display: string | null = MASK): RowEvidence => ({
  index,
  pieces,
  display,
});

Deno.test("clear: a same-prefix-and-bullets list whose only row is the user's own key is not clear (asks)", () => {
  // our key is already gone; the user's own key shows the same mask as ours did
  const d = decide([row(0, ["my laptop key", MASK])], { name: NAME, display: MASK });
  assert(d.action === "pick" && !d.clear, JSON.stringify(d));
  assertEquals(d.action === "pick" && d.pick.tools, ["mask", "only-row"]);
});

Deno.test("clear: the user's key and ours look identical except the name: ours by name, clear; theirs never", () => {
  const rows = [row(0, ["my laptop key", MASK]), row(1, [NAME, MASK])];
  const d = decide(rows, { name: NAME, display: MASK });
  assert(d.action === "pick" && d.pick.index === 1 && d.clear, JSON.stringify(d));
  // with our name nowhere (a site that hides names), the mask fits both: a tie, never a pick
  const blind = decide([row(0, ["a", MASK]), row(1, ["b", MASK])], { name: NAME, display: MASK });
  assertEquals(blind.action, "tie");
});

Deno.test("clear: a mask-only single row asks, even a mask that shows real characters", () => {
  const d = decide([row(0, ["production"], "sk-ab••••cd34")], { display: "sk-ab••••cd34" });
  assert(d.action === "pick" && !d.clear && d.pick.by === "mask", JSON.stringify(d));
  // a mask fitting one of several rows still only agrees: asks
  const two = decide([row(0, ["a"], "sk-ab••••cd34"), row(1, ["b"], "sk-zz••••yy99")], { display: "sk-ab••••cd34" });
  assert(two.action === "pick" && two.pick.index === 0 && !two.clear, JSON.stringify(two));
});

Deno.test("clear: mask + id, mask + name: clear", () => {
  const k: Known = { name: NAME, siteKeyId: "key_abc123", display: MASK };
  const byId = decide([row(0, ["id key_abc123", MASK]), row(1, ["other", MASK])], {
    siteKeyId: "key_abc123",
    display: MASK,
  });
  assert(
    byId.action === "pick" && byId.pick.index === 0 && byId.clear && byId.pick.tools.includes("mask"),
    JSON.stringify(byId),
  );
  const byName = decide([row(0, ["other", MASK]), row(1, [NAME, MASK])], k);
  assert(byName.action === "pick" && byName.pick.index === 1 && byName.clear, JSON.stringify(byName));
});

Deno.test("clear: our name in two rows, told apart only by the mask, asks", () => {
  const rows = [row(0, [NAME], "sk-ab••••cd34"), row(1, [NAME], "sk-zz••••yy99")];
  const d = decide(rows, { name: NAME, display: "sk-ab••••cd34" });
  assert(d.action === "pick" && d.pick.index === 0 && !d.clear, JSON.stringify(d));
});

Deno.test("clear: name only, whole or cut, is clear", () => {
  const whole = decide([row(0, ["other"], null), row(1, [NAME], null)], { name: NAME });
  assert(whole.action === "pick" && whole.pick.index === 1 && whole.clear, JSON.stringify(whole));
  const cut = decide([row(0, ["other"], null), row(1, ["ks-k7f2-my…"], null)], { name: NAME });
  assert(cut.action === "pick" && cut.pick.index === 1 && cut.clear, JSON.stringify(cut));
  // a longer name around an old-style name of ours is a partial name: asks (a new-style name's random part still
  // finds it: that part is unique to our key on the site)
  const longer = decide([row(0, ["keystand-myapp-w5dtx"], null)], { name: "keystand-myapp-w5dt" });
  assert(longer.action === "pick" && !longer.clear, JSON.stringify(longer));
});

Deno.test("names: the random part survives what sites do to names (cut, case, separators, snake)", () => {
  const part = randPart(NAME)!;
  assertEquals(part, "ks-k7f2");
  for (
    const shown of [
      "ks-k7f2-my…",
      "KS-K7F2-MYAPP",
      "ks_k7f2_myapp",
      "ks k7f2 myapp",
      "ks.k7f2.myapp",
      "ksk7f2myapp",
      "ks-k7f…2",
    ]
  ) {
    const want = shown !== "ks-k7f…2";
    assertEquals(randIn(shown, part), want, shown);
  }
  // never inside a longer token, never a different random part
  for (const other of ["xks-k7f2", "ks-k7f2a", "ks-k7f3-myapp", "ks--k7f2", "ksk7f"]) {
    assertEquals(randIn(other, part), false, other);
  }
  // a cut too short for the whole-name tools still finds the row by the random part, alone: clear
  const d = decide([row(0, ["prod"], null), row(1, ["KS K7F2 M…"], null)], { name: NAME });
  assert(d.action === "pick" && d.pick.index === 1 && d.pick.by === "name-rand" && d.clear, JSON.stringify(d));
  // snake labels (supabase) carry the same part
  assertEquals(randPart("ks_k7f2_myapp"), "ks_k7f2");
  assertEquals(randIn("KS-K7F2-MYAPP", "ks_k7f2"), true);
});

Deno.test("names: old-style names (keystand-<project>-<rand>) keep matching by the whole and cut name tools", () => {
  const old = "keystand-myapp-w5dt";
  assertEquals(randPart(old), null);
  const d = decide([row(0, ["prod"], null), row(1, [old], null)], { name: old });
  assert(d.action === "pick" && d.pick.index === 1 && d.clear, JSON.stringify(d));
  const cut = decide([row(0, ["prod"], null), row(1, ["keystand-mya…"], null)], { name: old });
  assert(cut.action === "pick" && cut.pick.index === 1 && cut.clear, JSON.stringify(cut));
});

Deno.test("still ours after a delete: the mask still counts (it only keeps a delete from being called proven)", () => {
  assertEquals(stillOurs([row(0, ["my laptop key", MASK])], { name: NAME, display: MASK }), true);
  assertEquals([...toolsFor([row(0, ["x"], null)], { name: NAME }).values()][0], ["only-row"]);
});

// The only row left that is not ours (decided 2026-12-21 by the maintainer): a loaded list with one row that shows
// neither our site id, nor our name or its random part, nor our mask is the user's own key. Ours is not found: assumed
// already gone, never deleted by position (before, `only-row` picked it and `--sure` or a trusted setting deleted it).
Deno.test("only row: a single row with another name, or another site id, is never ours", () => {
  // another name
  assertEquals(decide([row(0, ["my laptop key"], null)], { name: NAME }).action, "none");
  // another site id (ours is key_abc123), with our name unknown on the page
  assertEquals(decide([row(0, ["prod", "key_zzz999"], null)], { siteKeyId: "key_abc123" }).action, "none");
  // another mask
  assertEquals(decide([row(0, ["prod"], "sk-zz••••yy99")], { display: "sk-ab••••cd34" }).action, "none");
  // the position tools say nothing about whose key it is: one row then, one row now is still not ours
  assertEquals(decide([row(0, ["prod"], null)], { name: NAME, position: { index: 0, count: 1 } }).action, "none");
});

Deno.test("only row: our name, id or mask on the one row still picks it", () => {
  const byName = decide([row(0, [NAME], null)], { name: NAME });
  assert(byName.action === "pick" && byName.clear, JSON.stringify(byName));
  const byId = decide([row(0, ["prod", "key_abc123"], null)], { name: NAME, siteKeyId: "key_abc123" });
  assert(byId.action === "pick" && byId.pick.by === "id" && byId.clear, JSON.stringify(byId));
  // the mask alone agrees but never decides: a pick that asks
  const byMask = decide([row(0, ["prod"])], { name: NAME, display: MASK });
  assert(byMask.action === "pick" && !byMask.clear, JSON.stringify(byMask));
});

Deno.test("only row: a ledger row with no name, id or mask at all still lets the only row be asked about", () => {
  const d = decide([row(0, ["prod"], null)], {});
  assert(d.action === "pick" && !d.clear && d.pick.by === "only-row", JSON.stringify(d));
  // too short to be evidence (the tools ignore them too)
  const short = decide([row(0, ["prod"], null)], { siteKeyId: "k1", display: "sk-1" });
  assert(short.action === "pick" && short.pick.by === "only-row", JSON.stringify(short));
});
