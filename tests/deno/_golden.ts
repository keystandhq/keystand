// Golden fixtures (tests/fixtures/golden/): answers the Python build (keystand-py, removed 2026-12-08) gave on the same
// inputs, frozen while it still existed, so keystand keeps matching them. `subst` maps a placeholder to this run's
// value (a temp path, a project id); the files hold the placeholder.
//
// After an intentional behaviour change a golden is edited by hand (they are plain JSON), or, for the lint corpora
// (digests), rewritten from keystand's own answers with GOLDEN_UPDATE=1 (review the diff before committing).
import { ROOT } from "./_helpers.ts";

export const GOLDEN = `${ROOT}/tests/fixtures/golden`;

function withRoot(subst: Record<string, string>): Record<string, string> {
  return { ...subst, "<<ROOT>>": ROOT }; // the checkout (outputs that name a repo file)
}

export async function golden<T = any>(name: string, subst: Record<string, string> = {}): Promise<T> {
  let text = await Deno.readTextFile(`${GOLDEN}/${name}.json`);
  for (const [ph, real] of Object.entries(withRoot(subst))) text = text.replaceAll(ph, real);
  return JSON.parse(text);
}

/** Write a golden (GOLDEN_UPDATE=1 runs only). */
export async function writeGolden(name: string, value: unknown, subst: Record<string, string> = {}): Promise<void> {
  const path = `${GOLDEN}/${name}.json`;
  let text = JSON.stringify(value, null, 1);
  const longest = Object.entries(withRoot(subst)).sort((a, b) => b[1].length - a[1].length);
  for (const [ph, real] of longest) text = text.replaceAll(real, ph);
  await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  await Deno.writeTextFile(path, text + "\n");
}

export const UPDATE = !!Deno.env.get("GOLDEN_UPDATE");
