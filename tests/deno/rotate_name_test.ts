import { assert, assertEquals } from "./_assert.ts";
import * as labels from "../../src/core/labels.ts";

// rotate (src/cli/phase4.ts rotator.mint) names the new key `<label>-r<base36 seconds>` on the site: still a valid label,
// different on every rotation, and the ledger label is put back by adoptNew.
Deno.test("rotation: the new key's site name is a valid label that differs from the old one and between rotations", () => {
  const mk = (t: number, lbl: string) => `${lbl}-r${Math.floor(t / 1000).toString(36)}`;
  const a = mk(1_800_000_000_000, "keystand-keystand-2026-12-15");
  const b = mk(1_800_000_060_000, "keystand-keystand-2026-12-15");
  assert(labels.shapeOk(a));
  assert(a !== "keystand-keystand-2026-12-15" && a !== b);
  assertEquals(a.startsWith("keystand-keystand-2026-12-15-r"), true);
});
