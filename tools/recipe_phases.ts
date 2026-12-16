// Recipes written in phases -> the flat recipes the engines run.
//   deno task recipe-phases            compile every recipes/phases/*.json into recipes/<site>.json
//   deno task recipe-phases --check    change nothing; fail if one is invalid or its flat recipe is out of date
//   deno task recipe-phases --new SITE start recipes/phases/SITE.json from the existing flat recipe
//   deno task recipe-phases --terms SITE FILE   write what sign-up asked for (a learn-muse .jsonl) into SITE's signUp
import { compilePhases, lintPhases, splitPhases, termsFrom } from "../src/core/recipe/phases.ts";
import { summarize } from "./muse/asks.ts";
import { canonical } from "../src/core/pyjson.ts";

const root = new URL("../recipes/", import.meta.url), dir = new URL("phases/", root);
const read = async (u: URL) => JSON.parse(await Deno.readTextFile(u));
const write = (u: URL, x: unknown) => Deno.writeTextFile(u, JSON.stringify(x, null, 2) + "\n");

const [flag, arg, file] = Deno.args;
if (flag === "--terms") {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(arg ?? "") || !file) throw new Error("usage: --terms <site> <recording.jsonl>");
  const events = (await Deno.readTextFile(file)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const run = events.find((e) => e.kind === "run");
  const seen = new Date(run?.ts ?? Date.now()).toISOString().slice(0, 10);
  const terms = termsFrom(summarize(run?.domain ?? "", events), seen);
  if (!terms) {
    console.error(`${arg}: this recording saw no sign-up terms (already signed up?). Nothing written.`);
    Deno.exit(1);
  }
  await Deno.mkdir(dir, { recursive: true });
  const out = new URL(`${arg}.json`, dir);
  const p = await read(out).catch(async () => splitPhases(await read(new URL(`${arg}.json`, root))));
  p.phases.signUp.terms = terms;
  await write(out, p);
  console.log(`recipes/phases/${arg}.json: sign-up terms written (keystand terms ${arg})`);
} else if (flag === "--new") {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(arg ?? "")) throw new Error("usage: --new <site>");
  await Deno.mkdir(dir, { recursive: true });
  const out = new URL(`${arg}.json`, dir);
  if (await Deno.stat(out).then(() => true, () => false)) throw new Error(`phases/${arg}.json already exists`);
  await write(out, splitPhases(await read(new URL(`${arg}.json`, root))));
  console.log(`recipes/phases/${arg}.json: fill in signUp and deleteAccount`);
} else {
  let bad = 0, n = 0;
  for await (const f of Deno.readDir(dir)) {
    if (!f.name.endsWith(".json")) continue;
    n++;
    const site = f.name.slice(0, -5), p = await read(new URL(f.name, dir));
    const problems = lintPhases(p, site);
    if (problems.length) {
      bad++;
      for (const e of problems) console.error(`${site}: ${e}`);
      continue;
    }
    const flat = new URL(f.name, root), want = compilePhases(p);
    const have = await read(flat).catch(() => null);
    if (have && canonical(have) === canonical(want)) continue;
    if (flag === "--check") {
      bad++;
      console.error(`${site}: recipes/${f.name} is not what its phases compile to (deno task recipe-phases)`);
    } else {
      await write(flat, want);
      console.log(`${site}: wrote recipes/${f.name}`);
    }
  }
  console.log(`${n} recipes in phases, ${bad} with problems`);
  if (bad) Deno.exit(1);
}
