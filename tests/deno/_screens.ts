// The screen fixtures (tests/fixtures/screens): words-only synthetic pages, one file per screen kind, written in the
// snapshot's own line form. `screens/` is the set the classifier was tuned on; `screens/holdout/` was written blind (by
// someone who had not seen the classifier) and first run after the classifier was frozen.
import { ROOT } from "./_helpers.ts";
import { parseLines, type Snap } from "../../src/playwright/snapshot.ts";
import type { ScreenKind } from "../../src/playwright/screen.ts";

export interface Fixture {
  set: "tuned" | "holdout";
  kind: ScreenKind;
  name: string;
  lines: string[];
  snap: Snap;
}

export function loadScreens(set: "tuned" | "holdout"): Fixture[] {
  const dir = `${ROOT}/tests/fixtures/screens${set === "holdout" ? "/holdout" : ""}`;
  const out: Fixture[] = [];
  for (const e of [...Deno.readDirSync(dir)].filter((e) => e.isFile && e.name.endsWith(".json"))) {
    const f = JSON.parse(Deno.readTextFileSync(`${dir}/${e.name}`));
    for (const v of f.variants) {
      out.push({ set, kind: f.kind, name: v.name, lines: v.lines, snap: parseLines(v.lines, v) });
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind));
}
