// Split the seed key pattern catalog (tests/fixtures/masks/patterns.seed.json, docs/research/key-masks.md §7.2)
// into one reviewed file per provider, patterns/<site>.json (docs/keystand-v2-plan.md §8.2). Deterministic and
// re-runnable: key types keep their seed order and fields, files are 2-space JSON with a trailing newline.
//   deno run -A tools/patterns_split.ts            write patterns/*.json
//   deno run -A tools/patterns_split.ts --check    exit 1 if patterns/ differs from what the seed produces
// The seed stays where it is (reference.py and the mask vectors read it).
import * as fs from "../src/core/fs.ts";
import type { KeyType, PatternFile } from "../src/core/catalog.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const SEED = `${ROOT}/tests/fixtures/masks/patterns.seed.json`;
const OUT = `${ROOT}/patterns`;

interface Seed {
  about?: string;
  attribution?: Record<string, string>;
  keyTypes: KeyType[];
}

export function split(seed: Seed): Map<string, string> {
  const bySite = new Map<string, KeyType[]>();
  for (const kt of seed.keyTypes) {
    if (!bySite.has(kt.site)) bySite.set(kt.site, []);
    bySite.get(kt.site)!.push(kt);
  }
  const files = new Map<string, string>();
  for (const site of [...bySite.keys()].sort()) {
    const kts = bySite.get(site)!;
    // keep the gitleaks attribution next to the regexes it covers
    const gl = kts.some((k) => String(k.regexFrom ?? "").includes("gitleaks")) && seed.attribution?.gitleaks;
    const file: PatternFile = {
      format: 1,
      site,
      about: "Key pattern catalog for one provider (docs/research/key-masks.md §7). Regexes are full-matched. " +
        "No key values: selfTest entries are specs expanded into obviously fake values at test time.",
      ...(gl ? { attribution: { gitleaks: seed.attribution!.gitleaks } } : {}),
      keyTypes: kts,
    };
    files.set(`${site}.json`, JSON.stringify(file, null, 2) + "\n");
  }
  return files;
}

if (import.meta.main) {
  fs.allow(ROOT);
  const check = Deno.args.includes("--check");
  const files = split(JSON.parse(await fs.readText(SEED)));
  let stale = 0;
  for (const [name, text] of files) {
    const path = `${OUT}/${name}`;
    const cur = (await fs.exists(path)) ? await fs.readText(path) : null;
    if (cur === text) continue;
    stale++;
    if (check) console.error(`patterns/${name} is not what the seed produces`);
    else await fs.writeText(path, text);
  }
  const extra = (await fs.list(OUT, ".json")).filter((n) => !files.has(n));
  for (const n of extra) console.error(`note: patterns/${n} is not in the seed (left as is)`);
  console.log(`${files.size} provider files, ${check ? `${stale} stale` : `${stale} written`}`);
  if (check && stale) Deno.exit(1);
}
