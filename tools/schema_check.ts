// Validate recipes, site briefs, sites/access.json and the plan fixtures against the reference JSON schemas in
// schema/ (draft 2020-12, through tools/jsonschema.ts; zero dependencies). The authoritative rules are
// `keystand recipe lint` and `keystand brief lint`; this keeps schema/ honest.
//   deno task schema [recipe files...]
import { checkSchema, type Schema, Validator } from "./jsonschema.ts";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

const readJson = async (p: string) => JSON.parse(await Deno.readTextFile(p));
const exists = async (p: string) => {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
};
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const cut = (s: string) => Array.from(s).slice(0, 160).join("");
async function jsonFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(dir)) if (e.isFile && e.name.endsWith(".json")) out.push(`${dir}/${e.name}`);
  return out.sort();
}
async function validator(name: string): Promise<Validator> {
  const s: Schema = await readJson(`${ROOT}/schema/${name}`);
  checkSchema(s);
  return new Validator(s);
}

export async function main(args: string[], print = console.log): Promise<number> {
  const v = await validator("recipe.schema.json");
  const files = args.length ? args : await jsonFiles(`${ROOT}/recipes`);
  let bad = 0;
  for (const f of files) {
    const errs = v.errors(await readJson(f));
    for (const e of errs) print(`${base(f)}: ${e.path.join("/") || "(top)"}: ${cut(e.message)}`);
    if (errs.length) bad++;
  }
  print(`schema: ${files.length - bad}/${files.length} recipes valid`);
  // site briefs (keystand.brief/1; old keyrack.brief/1) against schema/brief.v1.schema.json (`keystand brief lint` is authoritative)
  const bv = await validator("brief.v1.schema.json");
  const briefs = args.length ? [] : await jsonFiles(`${ROOT}/briefs`);
  let bbad = 0;
  for (const f of briefs) {
    const errs = bv.errors(await readJson(f));
    for (const e of errs) print(`briefs/${base(f)}: ${e.path.join("/") || "(top)"}: ${cut(e.message)}`);
    if (errs.length) bbad++;
  }
  if (briefs.length) print(`schema: ${briefs.length - bbad}/${briefs.length} briefs valid`);
  // sites/access.json (when there is one) and the plan fixtures: schema/access.v1 and schema/plan.v1 (keystand plan)
  let obad = 0;
  if (!args.length) {
    const checks: [string, string][] = [
      ["access.v1", "sites/access.json"],
      ["access.v1", "tests/fixtures/plan/access.json"],
      ["plan.v1", "tests/fixtures/plan/expected.json"],
    ];
    for (const [name, rel] of checks) {
      if (!(await exists(`${ROOT}/${rel}`))) continue;
      const errs = (await validator(`${name}.schema.json`)).errors(await readJson(`${ROOT}/${rel}`));
      for (const e of errs) print(`${rel}: ${e.path.join("/") || "(top)"}: ${cut(e.message)}`);
      if (errs.length) obad++;
      print(`schema: ${rel} ${errs.length ? "invalid" : "valid"} (${name})`);
    }
  }
  return bad || bbad || obad ? 1 : 0;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
