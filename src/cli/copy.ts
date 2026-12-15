// `keystand copy <id|label|VAR|--all> --from S --to T [--migrate]`: the port of `cmd_copy` in keystand-py. Through the
// store adapters, never printing a value; a plan unless confirmed (TTY or --yes); untracked keys need a TTY yes or
// --include-untracked --yes. Output keystand.copy/1; exit 0 ok, 2 needs a human, 3 partial, 1 error.
// deno-lint-ignore-file no-explicit-any
import { join } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { ConfigError, loadProject } from "../core/config.ts";
import { valid } from "../core/idents.ts";
import { result } from "../core/result.ts";
import { listRecipes, resolveRecipe } from "../core/resolve.ts";
import { closeFlow, flowFor } from "../helper/phase4.ts";
import { type Flow, Project, projectRoot } from "../helper/flow.ts";
import { recipeVars } from "../helper/projectplan.ts";
import { recipePrefix } from "../helper/sitekeys.ts";
import * as tr from "../helper/transfer.ts";
import { type Ctx, UsageError } from "./next.ts";
import { emit } from "./phase4.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;
const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);

function ask(q: string): boolean {
  const a = prompt(q);
  return ["y", "yes"].includes((a ?? "").trim().toLowerCase());
}

export async function cmdCopy(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const asJson = !!f["--json"], all = !!f["--all"], migrate = !!f["--migrate"], yes = !!f["--yes"];
  const src = str(f, "--from"), dstSpec = str(f, "--to"), ref = pos[0] ?? null, site = str(f, "--site");
  if (!src || !dstSpec) {
    throw new UsageError("copy <id|label|VAR|--all> --from <store> --to <store> [--migrate] [--yes] [--json]");
  }
  let fl: Flow;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      return emit(c, result("error", { error: `~/.keystand/config.json: ${x.message}` }), asJson);
    }
    throw x;
  }
  try {
    if (!ref && !all) return emit(c, result("error", { error: "name a key (id, label or VAR) or pass --all" }), asJson);
    const dst = dstSpec.split(":", 1)[0];
    if (migrate && src === fl.cfg.recovery()) {
      return emit(
        c,
        result("error", {
          error: `${src} is the recovery store: it always keeps its copy, so it ` +
            "can't be a --migrate source (copy without --migrate)",
        }),
        asJson,
      );
    }
    const root = await projectRoot(Deno.cwd());
    let projCfg: Obj;
    try {
      projCfg = await loadProject(root);
    } catch (x) {
      if (x instanceof ConfigError) return emit(c, result("error", { error: x.message }), asJson);
      throw x;
    }
    const proj = await Project.at(fl.cfg, { envFile: join(root, projCfg.env_file || ".env") });
    fl.here = proj;
    const recipes: Obj = {};
    for (const x of await listRecipes(c.places)) {
      const [r] = await resolveRecipe(x.site, { ...c.places, warn: () => {} } as any);
      if (r && typeof r === "object" && !Array.isArray(r)) recipes[x.site] = r;
    }
    if (site && !valid("site", site)) return emit(c, result("error", { error: "invalid --site" }), asJson);
    const pl = await tr.plan(fl, {
      src,
      dst,
      proj,
      ref,
      all,
      varSites: recipeVars(recipes),
      site,
      to: dstSpec !== dst ? dstSpec : null,
      projectCfg: projCfg,
    });
    if (pl.error) return emit(c, result("error", { error: pl.error }), asJson);
    const { items, skipped } = pl;
    const work = items.filter((i) => i.action !== "already" || migrate);
    const untracked = work.filter((i) => !i.tracked);
    const tty = !asJson && Deno.stdin.isTerminal();
    if (!asJson) {
      c.out(
        `keystand: ${migrate ? "Move" : "Copy"} from ${src} to ${dstSpec} (${
          migrate ? "migrate: the source copy is removed once the target is verified" : "the source is left as it is"
        }):`,
      );
      for (const i of items) {
        const tag = i.tracked ? "tracked " + i.key_id : "NOT made by Keystand (imported if you confirm)";
        c.out(
          `  ${String(i.var).padEnd(28)} ${String(i.site || "?").padEnd(12)} ${tag}` + (i.file ? `  [${i.file}]` : "") +
            (i.action === "already" ? "  (already there)" : ""),
        );
      }
      for (const s of skipped) c.out(`  skipped ${s.var || ""}: ${s.why}`.replace("skipped : ", "skipped: "));
      if (!items.length) c.out("  nothing to copy");
    }
    let go = yes;
    if (work.length && !go && tty) go = ask(`\n${migrate ? "Move" : "Copy"} ${work.length} key(s)? [y/N]`);
    let untrackedOk = !!(f["--include-untracked"] && yes);
    if (go && untracked.length && !untrackedOk && tty) {
      untrackedOk = ask(
        `${untracked.length} of them weren't made by Keystand; import them into the ledger ` +
          "(as imported) and copy them? [y/N]",
      );
    }
    if (!go || !work.length) {
      const res = tr.summarize(src, dstSpec, migrate, true, tr.publicItems(work), skipped);
      if (!work.length) Object.assign(res, { status: "ok", exit: 0, human: null });
      return out(c, res, asJson);
    }
    const done = await tr.run(fl, work, {
      src,
      dst,
      proj,
      to: dstSpec,
      migrate,
      untrackedOk,
      prefixFor: async (s) => recipePrefix((await resolveRecipe(s, { ...c.places, warn: () => {} } as any))[0]),
    });
    return out(c, tr.summarize(src, dstSpec, migrate, false, done, skipped), asJson);
  } finally {
    closeFlow(fl);
  }
}

function out(c: Ctx, res: Obj, asJson: boolean): number {
  if (asJson) {
    c.out(dumps(res, { indent: 2 }));
    return res.exit;
  }
  if (!res.dry_run) {
    for (const i of res.items) {
      let line = `keystand: ${i.var}: ${i.result}`;
      if (i.verified) line += `, verified by ${i.verified}`;
      if ("removed" in i) line += i.removed ? ", source removed" : ", source left";
      if (i.why) line += ` (${i.why})`;
      c.out(line);
    }
  }
  if (res.human) c.err(`keystand: ${res.human.action}` + (res.human.then ? `: ${res.human.then}` : ""));
  return res.exit;
}
