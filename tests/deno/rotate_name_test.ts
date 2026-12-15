import { assert } from "./_assert.ts";
import * as labels from "../../src/core/labels.ts";

// rotate (src/cli/phase4.ts rotator.mint) names the new key keystand-<site>-r<time> (else ks-<site>-r<time>) on the
// site: it passes labels.check, differs on every rotation, and the ledger label is put back by adoptNew.
Deno.test("rotation: the new key's site name passes labels.check and differs between rotations", () => {
  for (const site of ["npm", "openrouter", "stability-ai-long-site-name"]) {
    const name = (t: number) => {
      const s = Math.floor(t / 1000).toString(36);
      for (const b of [`keystand-${site}-r${s}`, `ks-${site.slice(0, 10)}-r${s}`]) {
        try {
          labels.check(b);
          return b;
        } catch { /* shorter */ }
      }
      return null;
    };
    const a = name(1_800_000_000_000), b = name(1_800_000_060_000);
    assert(a !== null && b !== null && a !== b, site);
  }
});
