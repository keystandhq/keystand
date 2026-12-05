// Shared by masks_test.ts and catalog_test.ts: the Python reference oracle (tests/deno/masks_oracle.py over
// tests/fixtures/masks/reference.py), the catalog loaded from patterns/, and a seeded PRNG. Every value here is
// obviously fake (expanded selfTest/vector specs) or random noise generated at run time.
import { type Catalog, type KeyType, loadCatalog } from "../../src/core/catalog.ts";
import { allowTestRoots, FIX, ROOT } from "./_helpers.ts";

export { FIX, ROOT };

export async function pyOracle<T = any>(req: unknown): Promise<T> {
  const p = new Deno.Command("python3", {
    args: ["-I", `${ROOT}/tests/deno/masks_oracle.py`],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(JSON.stringify(req)));
  await w.close();
  const r = await p.output();
  if (!r.success) throw new Error(`masks_oracle.py failed:\n${new TextDecoder().decode(r.stderr)}`);
  return JSON.parse(new TextDecoder().decode(r.stdout));
}

let cat: Catalog | null = null;
export async function catalog(): Promise<Catalog> {
  if (!cat) {
    allowTestRoots();
    cat = await loadCatalog(`${ROOT}/patterns`);
  }
  return cat;
}

export async function seedTypes(): Promise<KeyType[]> {
  return JSON.parse(await Deno.readTextFile(`${FIX}/masks/patterns.seed.json`)).keyTypes;
}

/** mulberry32: deterministic runs. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)];
  return { next, int, pick };
}
