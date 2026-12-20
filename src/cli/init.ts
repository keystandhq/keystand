// keystand `init` and `up`: the ports of `cmd_init` / `cmd_up` in the Python `keystand-py` (plan §9 Phase 4). Both run in
// this process like the Python CLI; `up` asks the helper (8798) only for the browser part of `get`. The scan and plan
// live in src/helper/projectscan.ts + projectplan.ts. Output shapes (keystand.init/1, a list of keystand.result/1, the
// keystand.dryrun/1 `up` report) and exit codes (0 ok, 2 needs a human, 3 partial, 1 error) match Python.
// deno-lint-ignore-file no-explicit-any
import { setupRecord } from "./setup.ts";
import * as fs from "../core/fs.ts";
import { join, resolve } from "../core/path.ts";
import { env, projectFile, userHome } from "../core/compat.ts";
import { dumps } from "../core/pyjson.ts";
import { checkProject, Config, ConfigError, loadProject, normalize, plan as deliveryPlan } from "../core/config.ts";
import { InvalidIdent, valid } from "../core/idents.ts";
import { forAgent, human, result } from "../core/result.ts";
import { listRecipes, resolveRecipe } from "../core/resolve.ts";
import { type Flow, Project, projectRoot, storeEnv } from "../helper/flow.ts";
import { closeFlow, flowFor } from "../helper/phase4.ts";
import { ensureGitignored } from "../helper/stores/env_file.ts";
import { StoreError, StoreStatus } from "../helper/stores/base.ts";
import { STORES } from "../helper/stores/registry.ts";
import { envFileNames, isFile, opVaults, type ProjectScan, readSmall, scan } from "../helper/projectscan.ts";
import * as ob from "../helper/onboard.ts";
import { UsageError } from "./next.ts";
import * as pp from "../helper/projectplan.ts";
import { dryGetReport } from "./dryrun.ts";
import { call, type Ctx, HelperDown } from "./next.ts";
import { describeCandidate, requestGet } from "./phase4.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);
const pyJson = (x: unknown) => dumps(x);

/** A vault name for a command line (quoted when it has a space). */
const qv = (v: string) => (/^[A-Za-z0-9_.@-]+$/.test(v) ? v : `"${v}"`);

/** Python's _probe: a store's status, never raising (a probe must not take the command down). `opVaults`: the vaults
 * the repo's op:// references name, mentioned when 1Password isn't ready for want of a vault. */
function probe(home: string, opVaults: string[] = []): pp.Probe {
  const env = storeEnv(STORES); // a compiled binary may only read its allowlisted variables
  return async (name, opts) => {
    try {
      const cls = STORES[name];
      const st = await new cls(opts, { env, home }).status();
      if (name === "op" && !st.ready && opVaults.length && /no vault named/.test(st.detail)) {
        st.fix = `${st.fix ?? ""}; this repo's op:// references use vault ${opVaults.join(", ")}: ` +
          `keystand init --op-vault ${qv(opVaults[0])} --yes saves new keys there`;
      }
      return st;
    } catch (x) {
      return new StoreStatus(false, false, `probe failed (${(x as Error)?.constructor?.name ?? "Error"})`);
    }
  };
}

async function initPlan(c: Ctx, root: string, cfg: Config): Promise<[Obj, ProjectScan]> {
  const recipes: Obj = {};
  for (const x of await listRecipes(c.places)) {
    const [r] = await resolveRecipe(x.site, { ...c.places, warn: () => {} } as any);
    if (r && typeof r === "object" && !Array.isArray(r)) recipes[x.site] = r;
  }
  const sc = await scan(root);
  sc.start = await pp.startCommand(root);
  sc.op_vaults = await opVaults(root, sc.op_files);
  return [await pp.build(root, sc, recipes, cfg, probe(c.home, sc.op_vaults)), sc];
}

/** docs/onboarding-init.md (Python init_onboard): how the folder stores and reads secrets, the recommendation, the
 * run-script wiring for the chosen (or recommended) store, coverage and next steps. Names and files only. */
async function initOnboard(
  c: Ctx,
  root: string,
  cfg: Config,
  plan: Obj,
  sc: ProjectScan,
  store: string | null,
  wiringMode: string | null,
  entries: Obj[],
): Promise<Obj> {
  const pr = probe(c.home, sc.op_vaults ?? []);
  const det = await ob.detect(root, sc);
  const status = (n: string) => {
    const opts: Obj = { ...cfg.storeOpts(n), ...((sc.markers[n] ?? {}).opts ?? {}) };
    return pr(n, Object.fromEntries(Object.entries(opts).filter(([k]) => !k.startsWith("_"))));
  };
  const tools: Obj = {};
  for (const n of ["op", "doppler", "infisical"]) {
    const st = await status(n);
    tools[n] = { installed: !!st.installed, ready: !!st.ready, fix: st.ready ? null : (st.fix || st.detail || null) };
  }
  const rec = ob.recommend(det, tools);
  const vault = plan.vault.store;
  const wStore: string = store || (vault !== "env" ? vault : rec.store);
  let mode: string = wiringMode || (wStore === rec.store ? rec.wiring : ob.defaultWiring(det, wStore));
  if (wStore === "env") mode = "env";
  const wire = await ob.wiring(root, det, wStore, mode, sc.start, entries, "keystand");
  let ready: boolean, fix: string | null, installed: boolean;
  if (wStore === "env") [ready, fix, installed] = [true, null, true];
  else if (wStore in tools) [ready, fix, installed] = [tools[wStore].ready, tools[wStore].fix, tools[wStore].installed];
  else {
    const st = await status(wStore);
    [ready, fix, installed] = [!!st.ready, st.ready ? null : (st.fix || st.detail || null), !!st.installed];
  }
  let tpl: string | null = wire.files[".env.tpl"] ?? null;
  if (tpl === null && await isFile(join(root, ".env.tpl"))) tpl = (await readSmall(join(root, ".env.tpl"))) ?? "";
  const cov = ob.coverage(det, wStore, wire.mode, entries, tpl);
  const title = ob.TITLES[wStore] ?? wStore;
  const steps: Obj[] = [];
  if (wStore !== "env") {
    const cls: any = STORES[wStore];
    if (!installed) steps.push({ do: `install ${title}`, command: cls?.installHint ?? null });
    else if (!ready) steps.push({ do: `set up ${title}: ${fix}`, command: null });
    if (!cfg.enabled().has(wStore)) {
      steps.push({
        do: `enable ${wStore} in ~/.keystand/config.json: add "${wStore}" to "default" ` +
          "(init never edits the global config)",
        command: null,
      });
    }
    if ((plan.config.stores ?? [null])[0] !== wStore) {
      steps.push({ do: `choose ${title} for this project`, command: `keystand init --store ${wStore} --yes` });
    }
  }
  if (cov.copy.length) {
    steps.push({
      do: `copy ${cov.copy.length} key(s) from .env to ${title} (shows the plan first)`,
      command: `keystand copy --all --from env --to ${wStore}`,
    });
  }
  if (wire.changes.length) {
    steps.push({
      do: "run the dev scripts under the vault's runner",
      command: `keystand init --store ${wStore} --wiring ${wire.mode} --apply-wiring --yes`,
    });
  }
  if (plan.needed.length) steps.push({ do: "get the keys the code needs (reuse first)", command: "keystand up" });
  const { files, ...wireOut } = wire;
  return {
    detected: det,
    recommendation: rec,
    chosen: store,
    wiring: { ...wireOut, ready, fix, applied: false },
    coverage: cov,
    steps,
    _files: files,
  };
}

/** The folder is set up and nothing would change: a few lines, not the whole first-time report (--json has that). */
function configuredText(c: Ctx, root: string, store: string, plan: Obj) {
  const title = ob.TITLES[store] ?? store, wire = plan.onboard.wiring;
  c.out(`keystand init: ${root}\n`);
  c.out(`This folder saves keys to ${title} (set in .keystand.json).`);
  c.out(wire.ready ? `${title} is ready.` : `${title} isn't ready: ${wire.fix}`);
  c.out(`Run your app: ${wire.run}`);
  const need = (plan.needed ?? []).map((n: Obj) => n.var);
  if (need.length) c.out(`Keys the code reads: ${need.join(", ")} (keystand up gets them)`);
  c.out("Nothing to change.");
}

function onboardText(o: Obj, p: (s?: string) => void) {
  const det = o.detected, rec = o.recommendation, wire = o.wiring, cov = o.coverage;
  p("\nHow this folder handles secrets:");
  if (det.kinds.length) p(`  project: ${det.kinds.join(", ")}`);
  p(`  now: ${rec.current}`);
  if (det.apps.length) {
    p(`  apps below this folder: ${det.apps.join(", ")} (run \`keystand init <folder>\` in each)`);
  }
  for (const x of rec.warnings) p(`  warning: ${x}`);
  p(`Recommended: ${rec.title}`);
  for (const x of rec.reasons) p(`  - ${x}`);
  for (const x of rec.alternatives) p(`  also good: ${x.title}: ${x.why}`);
  for (const x of rec.deploy) p(`  deploy: ${x.title}: ${x.why}`);
  const title = ob.TITLES[wire.store] ?? wire.store;
  p(`Wiring (${wire.mode}) for ${title}: ${wire.run}`);
  if (wire.changes.length) p("  changes: " + wire.changes.map((ch: Obj) => `${ch.file} ${ch.what}`).join(", "));
  for (const x of wire.skipped) p(`  skipped: ${x.file} ${x.what} (${x.why})`);
  for (const x of wire.notes) p(`  ${x}`);
  if (wire.diff) p(wire.diff.replace(/\n+$/, ""));
  if (wire.changes.length && !wire.ready) {
    p(`  ${title} isn't ready here, so the wiring can't be applied yet: ${wire.fix}`);
  }
  const n = cov.used.length;
  const parts = cov.store === "env" ? [`${Object.keys(cov.provided).length} in .env`] : [
    `${Object.values(cov.provided).filter((v) => v !== "env").length} in ${cov.store}`,
    `${cov.copy.length} only in .env`,
  ];
  p(`Names the code reads: ${n}` + (n ? ` (${[...parts, `${cov.gaps.length} missing`].join(", ")})` : ""));
  if (cov.copy.length) p(`  only in .env: ${cov.copy.join(", ")}`);
  if (cov.gaps.length) p(`  missing: ${cov.gaps.join(", ")}`);
  if (o.steps.length) {
    p("Next:");
    for (const s of o.steps) p(`  - ${s.do}` + (s.command ? `: ${s.command}` : ""));
  }
}

/** Apply the run-script wiring only on --apply-wiring or a yes at a terminal, and only when its store is ready. */
async function initWiring(
  c: Ctx,
  root: string,
  o: Obj,
  files: Record<string, string>,
  applyW: boolean,
  asJson: boolean,
  code: number,
): Promise<number> {
  const wire = o.wiring;
  if (!wire.changes.length) return code;
  const title = ob.TITLES[wire.store] ?? wire.store;
  let go = false;
  if (!wire.ready) {
    if (applyW) {
      if (!asJson) c.err(`keystand: wiring not applied: ${title} isn't ready here (${wire.fix})`);
      return code === 0 ? 2 : code;
    }
    return code;
  }
  if (applyW) go = true;
  else if (!asJson && Deno.stdin.isTerminal()) {
    const a = prompt(`\nApply the wiring changes above (run scripts under ${title})? [y/N]`);
    go = ["y", "yes"].includes((a ?? "").trim().toLowerCase());
  }
  if (go) {
    wire.written = await ob.applyWiring(root, files);
    wire.applied = true;
    o.steps = o.steps.filter((s: Obj) => !(s.command ?? "").includes("--apply-wiring"));
    if (!asJson) {
      c.out(`keystand: wiring applied: ${wire.written.join(", ")}; run the app with \`${wire.run}\``);
    }
  }
  return code;
}

/** The command that starts the app with the keys Keystand placed (same logic as init). */
async function projectRun(root: string, proj: Obj, cfg: Config, names: string[]): Promise<Obj> {
  let tpl: string | null = null;
  for (const n of [".env.tpl", ".env.template"]) {
    if (await pp_isFile(join(root, n))) {
      tpl = n;
      break;
    }
  }
  if (tpl && !(await envHasOp(join(root, tpl)))) tpl = null;
  const infEnv = ((proj.store_options ?? {}).infisical ?? {}).environment || cfg.storeOpts("infisical").environment ||
    null;
  return pp.runCommand(
    names,
    await pp.startCommand(root),
    proj.env_file || ".env",
    tpl,
    infEnv,
    await pp.projectKind(root),
  );
}

const pp_isFile = isFile;
async function envHasOp(p: string): Promise<boolean> {
  return envFileNames((await readSmall(p)) ?? "")[1];
}

// ---------------------------------------------------------------- init
/** stores.op.vault from the vaults the repo's op:// references name: PROPOSED, never chosen silently. A key saved in a
 * shared vault is shared with everyone who can open it, so the vault goes into .keystand.json only when the human
 * named it (--op-vault) or, at a terminal, confirms the write that shows it; otherwise `choices` (docs/stores.md). */
function opVault(sc: ProjectScan, cfg: Config, neu: Obj, chosen: string | null, ask: boolean): Obj | null {
  const found: string[] = sc.markers.op ? sc.op_vaults ?? [] : [];
  if (!(neu.stores ?? []).includes("op") || (!found.length && !chosen)) return null;
  const set: string | null = neu.store_options?.op?.vault ?? null;
  const current: string | null = set ?? cfg.storeOpts("op").vault ?? null;
  const proposed = chosen ?? (found.length === 1 ? found[0] : null);
  const out: Obj = {
    found,
    current,
    proposed,
    in_plan: false,
    pending: false,
    sentence: null,
    choices: found.map((v) => ({ vault: v, command: `keystand init --op-vault ${qv(v)} --yes` })),
  };
  if (proposed && proposed !== current && (chosen || (ask && !set))) {
    neu.store_options = { ...(neu.store_options ?? {}), op: { ...(neu.store_options?.op ?? {}), vault: proposed } };
    out.in_plan = true;
  }
  const saves = out.in_plan ? proposed : current;
  if (saves) {
    out.sentence =
      `New keys will be saved in 1Password vault ${saves}; everyone with access to that vault can see them.`;
  }
  out.pending = !out.in_plan && !chosen && !(current && found.includes(current));
  return out;
}

function opVaultText(p: (s?: string) => void, o: Obj) {
  if (o.in_plan) p(`\n1Password vault: ${o.proposed} (named by the op:// references in this repo)`);
  else if (o.pending) {
    p(`\n1Password: this repo's op:// references use vault ${o.found.join(", ")}; Keystand doesn't pick one for you.`);
    for (const x of o.choices) p(`  save new keys in ${x.vault}: ${x.command}`);
  }
  if (o.sentence && (o.in_plan || !o.pending)) p(`  ${o.sentence}`);
}

function initText(c: Ctx, plan: Obj, w: Obj) {
  const p = (s = "") => c.out(s);
  p(`keystand init: ${plan.root}`);
  if (plan.scan.truncated) p(`  (stopped after ${plan.scan.files} files; big repos may need a second look)`);
  const needed: Obj[] = plan.needed;
  p(
    needed.length ? `\nKeys this repo needs (${needed.length}):` : "\nNo keys Keystand knows how to get were found.",
  );
  for (const n of needed) {
    const extra = n.workflow ? " [GitHub Actions]" : "";
    p(`  ${n.var.padEnd(28)} -> ${n.site.padEnd(12)} from ${n.sources.slice(0, 3).join(", ")}${extra}`);
  }
  if (plan.unknown.length) {
    p("\nNo recipe yet (not written; `keystand recipe list` shows what Keystand can get):");
    for (const u of plan.unknown) p(`  ${u.var.padEnd(28)}    from ${u.sources.slice(0, 3).join(", ")}`);
  }
  p(`\nVault: ${plan.vault.store} (${plan.vault.why})`);
  if (plan.vault.warning) p(`  ${plan.vault.warning}`);
  if (plan.deploy.length) p(`Deploy targets: ${plan.deploy.join(", ")}`);
  for (const d of plan.detected) {
    if (d.state === "use") {
      if (!(d.ready ?? true)) p(`  ${d.store} isn't ready yet: ${d.next}  (keystand up will stop until it is)`);
    } else if (d.state === "suggested") p(`Suggested: ${d.store} (${d.why}): ${d.next}`);
    else p(`Detected but not set up: ${d.store} (${d.why}): ${d.next}`);
  }
  p(`\nRun your app: ${plan.run.command}\n  (${plan.run.how})`);
  for (const n of plan.notes) p(`  ${n}`);
  p("Keystand only places the keys; your vault, framework or CI hands them to the app.");
  if (plan.op_vault) opVaultText(p, plan.op_vault);
  if (plan.onboard) onboardText(plan.onboard, p);
  const gi = w.gitignore;
  if (gi === "missing") p(`\n.gitignore: will add ${w.env_file} (the env store writes keys there)`);
  else if (gi === "tracked") {
    p(
      `\nwarning: ${w.env_file} is tracked by git; Keystand will refuse to write keys into it ` +
        `(git rm --cached ${w.env_file})`,
    );
  }
  for (const [path, old, neu] of w.kept) {
    p(`kept your ${path} = ${pyJson(old)} (init would pick ${pyJson(neu)})`);
  }
  if (!w.changes && gi !== "missing") p("\n.keystand.json is up to date.");
  else if (w.exists) p("\nChanges to .keystand.json (additive only):\n" + (w.diff || "  (none)"));
  else p("\n.keystand.json (new):\n" + pp.dumps(w.config).trimEnd());
}

/** Scan a repo, show what it needs and where keys would go, write .keystand.json on confirmation. */
export async function cmdInit(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const path = pos[0] ?? null;
  const asJson = !!f["--json"], yes = !!f["--yes"];
  const startRaw = path ? (path === "~" || path.startsWith("~/") ? userHome() + path.slice(1) : path) : Deno.cwd();
  const start = resolve(startRaw);
  fs.allow(start);
  if (!(await fs.isDir(start))) {
    c.err(`keystand: ${path ? startRaw : start} is not a folder`);
    return 1;
  }
  const root = path ? await fs.realPath(start) : await ob.initRoot(start);
  fs.allow(root);
  let cfg: Config;
  try {
    cfg = await Config.load(c.home);
  } catch (x) {
    if (x instanceof ConfigError) {
      c.err(`keystand: ~/.keystand/config.json: ${x.message}`);
      return 1;
    }
    throw x;
  }
  const store = str(f, "--store"), wmode = str(f, "--wiring"), applyW = !!f["--apply-wiring"];
  const chosenVault = str(f, "--op-vault");
  if (wmode !== null && !["runner", "env"].includes(wmode)) throw new UsageError("--wiring runner|env");
  if (chosenVault !== null && !valid("vault", chosenVault)) throw new UsageError("--op-vault NAME (a 1Password vault)");
  if (store && !(store in STORES)) {
    c.err(`keystand: unknown store ${store} (keystand stores lists them)`);
    return 1;
  }
  if (store && store !== "env" && !cfg.enabled().has(store)) {
    const msg = `${store} isn't enabled in ~/.keystand/config.json, and a project file can't enable a store: add ` +
      `"${store}" to "default" (or "stores": {"${store}": {}}) there, then rerun keystand init --store ${store}`;
    if (asJson) c.out(dumps(result("needs_human", { human: human(msg) }), { indent: 2 }));
    else c.err(`keystand: ${msg}`);
    return 2;
  }
  const [plan, sc] = await initPlan(c, root, cfg);
  if (store || wmode === "env") { // the human (or an agent with --store) chose: this replaces the stores list
    const conf = plan.config;
    const first: string = store || conf.stores[0];
    const base = [
      first,
      ...(wmode === "env" && first !== "env" ? ["env"] : []),
      ...plan.deploy.filter((d: string) => d !== first),
    ];
    conf.stores = base;
    for (const e of Object.values(conf.sites) as Obj[]) if ("stores" in e) e.stores = [...base, "gh-secret"];
  }
  let entries: Obj[] = [];
  try {
    const fl = await flowFor(c.home);
    try {
      entries = await fl.ledger.load();
    } finally {
      closeFlow(fl);
    }
  } catch { /* no ledger yet */ }
  // A store this folder already chose (.keystand.json) is the answer, not something to recommend over.
  let saved: string | null = null, savedEnv = false;
  if (!store && !wmode) {
    try {
      const stores: unknown[] = (await loadProject(root)).stores ?? [];
      const first = stores[0];
      savedEnv = stores.includes("env");
      if (typeof first === "string" && first !== "env" && first in STORES) saved = first;
    } catch { /* none yet, or unreadable: reported below */ }
  }
  if (saved) plan.vault = { store: saved, why: ".keystand.json says so" };
  const runner = saved && !savedEnv && ["doppler", "op", "infisical"].includes(saved) ? "runner" : wmode;
  const onb = await initOnboard(c, root, cfg, plan, sc, store ?? saved, runner, entries);
  const files: Record<string, string> = onb._files;
  delete onb._files;
  plan.onboard = onb;
  const file = join(root, ".keystand.json");
  const src = await projectFile(root); // an old .keygal.json is read, and written back as .keystand.json
  const moving = src !== file;
  let old: Obj | null = null;
  if (await fs.exists(src)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readText(src));
    } catch {
      c.err("keystand: .keystand.json is not valid JSON; fix or remove it first");
      return 1;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      c.err("keystand: .keystand.json must be a JSON object; fix or remove it first");
      return 1;
    }
    try { // old key names ("sinks", "sink_options") are read as the new ones and written back renamed
      old = normalize(parsed as Obj, ".keystand.json");
    } catch (x) {
      if (x instanceof ConfigError) {
        c.err(`keystand: ${x.message}`);
        return 1;
      }
      throw x;
    }
  }
  let [neu, kept] = old !== null ? pp.mergeAdditive(old, plan.config) : [plan.config as Obj, []];
  if (old !== null && (store || wmode === "env")) { // an explicit choice replaces the stores list (shown as a diff)
    neu.stores = [...plan.config.stores];
    kept = kept.filter((k) => k[0] !== "stores");
  }
  if (chosenVault !== null) kept = kept.filter((k) => !String(k[0]).startsWith("store_options.op"));
  const ov = opVault(sc, cfg, neu, chosenVault, !asJson && Deno.stdin.isTerminal());
  if (ov) plan.op_vault = ov;
  const names = new Set<string>();
  try { // the same rules `get` applies: shape, then every site's delivery plan
    checkProject(neu);
    for (const site of Object.keys(neu.sites ?? {})) {
      for (const [n] of deliveryPlan(cfg, site, { project: neu }).targets) names.add(n);
    }
  } catch (x) {
    if (x instanceof ConfigError || x instanceof InvalidIdent) {
      c.err(`keystand: the resulting .keystand.json wouldn't be valid: ${x.message}`);
      return 1;
    }
    throw x;
  }
  const envFile = neu.env_file || ".env";
  const w: Obj = {
    path: file,
    exists: old !== null,
    config: neu,
    changes: !pp.pyEq(neu, old) || moving,
    kept,
    diff: old !== null ? pp.diff(pp.dumps(old), pp.dumps(neu)) : null,
    env_file: envFile,
    gitignore: names.has("env") ? await pp.gitignoreState(root, envFile) : "n/a",
    written: false,
  };
  if (!asJson && !(await setupRecord(c.home))) {
    c.err(
      "keystand: first time on this machine? Run keystand setup once (Chrome: the Keystand extension or the Playwright Extension; approvals; your coding agent).",
    );
  }
  const todo = w.changes || w.gitignore === "missing";
  if (!asJson) {
    if (saved && !todo) {
      configuredText(c, root, saved, plan);
      if (plan.op_vault?.pending) opVaultText((s = "") => c.out(s), plan.op_vault);
    } else initText(c, plan, w);
  }
  let code = 0;
  if (todo) {
    let go: boolean;
    if (yes) go = true;
    else if (!asJson && Deno.stdin.isTerminal()) {
      const a = prompt(
        "\nWrite .keystand.json" + (w.gitignore === "missing" ? ` and add ${envFile} to .gitignore` : "") + "? [y/N]",
      );
      go = ["y", "yes"].includes((a ?? "").trim().toLowerCase());
      code = go ? 0 : 1;
    } else {
      go = false;
      code = 2;
      if (!asJson) {
        c.err("\nkeystand: not written (no terminal to confirm); re-run with --yes to write additive changes");
      }
    }
    if (go) {
      if (w.changes) await fs.writeAtomic(file, pp.dumps(neu));
      let note: string | null = null;
      if (w.gitignore === "missing") {
        try {
          note = await ensureGitignored(join(root, envFile));
        } catch (x) {
          if (!(x instanceof StoreError)) throw x;
          note = x.message;
        }
      }
      try { // load it back through the real loader
        const back = await loadProject(root);
        for (const site of Object.keys(back.sites ?? {})) deliveryPlan(cfg, site, { project: back });
      } catch (x) {
        if (x instanceof ConfigError || x instanceof InvalidIdent) {
          c.err(`keystand: wrote .keystand.json but it doesn't load: ${x.message}`);
          return 1;
        }
        throw x;
      }
      w.written = true;
      const srcName = src.slice(src.lastIndexOf("/") + 1);
      if (moving) w.replaces = srcName;
      if (!asJson) {
        c.out(`keystand: wrote ${file}` + (note ? `; ${note}` : "") + "\nkeystand: next: keystand up");
        if (moving) {
          c.out(
            `keystand: ${srcName} is no longer read now that ${
              file.slice(file.lastIndexOf("/") + 1)
            } exists; delete it ` +
              `(git rm ${srcName}) when you're ready`,
          );
        }
      }
    } else if (!asJson && code === 1) c.out("keystand: nothing written");
  }
  code = await initWiring(c, root, onb, files, applyW, asJson, code);
  if (ov) {
    ov.saved = ov.in_plan && w.written;
    if (ov.pending && code === 0) code = 2; // a vault to choose: the human's (choices)
  }
  plan.write = Object.fromEntries(Object.entries(w).filter(([k]) => k !== "config"));
  plan.write.kept = kept.map(([p, o, n]) => ({ path: p, yours: o, init: n }));
  plan.config = neu;
  if (asJson) c.out(dumps(plan, { indent: 2 }));
  return code;
}

// ---------------------------------------------------------------- up
const upLabel = (res: Obj): string => {
  if (res.status === "ok") {
    return ({ minted: "minted", reused: "reused", adopted: "reused" } as Obj)[res.action] ?? "ok";
  }
  return ({ partial: "partial", needs_human: "needs human", error: "error" } as Obj)[res.status];
};

async function loadCloudflare(): Promise<any | null> {
  try {
    return await import("../helper/apimint/cloudflare.ts");
  } catch {
    return null;
  }
}

/** Python request_get: Cloudflare goes through its API in this process, everything else through the helper. */
async function requestSite(c: Ctx, fl: Flow, site: string, o: Obj): Promise<Obj> {
  const cf = site === "cloudflare" ? await loadCloudflare() : null;
  if (cf?.routesToApi(site, null, o.label ?? null)) {
    return await cf.runGet(fl, {
      perms: o.perms ?? [],
      scope: o.scope ?? {},
      env: o.env,
      varName: o.var,
      isNew: !!o.isNew,
      to: null,
      cwd: o.cwd,
      label: o.label ?? null,
      keyId: o.keyId ?? null,
      reuseOnly: !!o.reuseOnly,
    });
  }
  return await requestGet(c, fl, site, o, true);
}

/** Every site in .keystand.json: reuse first, one readiness gate, then mint what's missing. */
export async function cmdUp(c: Ctx, f: Flags): Promise<number> {
  const asJson = !!f["--json"], dry = !!f["--dry-run"], isNew = !!f["--new"];
  const root = await projectRoot(Deno.cwd());
  fs.allow(root);
  const fail = (msg: string, status: "error" | "needs_human" = "error") => {
    const res = result(status, status === "error" ? { error: msg } : { human: human(msg) });
    if (asJson) c.out(dumps([res], { indent: 2 }));
    else c.err(`keystand: ${msg}`);
    return res.exit as number;
  };
  if (!(await fs.exists(await projectFile(root)))) {
    return fail(`no .keystand.json in ${root}: run \`keystand init\` first`);
  }
  let fl: Flow, projCfg: Obj;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
    try {
      projCfg = await loadProject(root);
    } catch (x) {
      closeFlow(fl);
      throw x;
    }
  } catch (x) {
    if (x instanceof ConfigError) return fail(x.message);
    throw x;
  }
  try {
    const cfg = fl.cfg;
    const sites = Object.keys(projCfg.sites ?? {});
    if (!sites.length) return fail(".keystand.json lists no sites: run `keystand init`");
    const envPath = join(root, projCfg.env_file || ".env");
    const proj = await Project.at(cfg, { envFile: envPath });
    const rows: [string, string | null][] = [];
    const targets = new Map<string, [string, Obj]>();
    const errors: Record<string, Obj> = {};
    const want: Record<string, Obj> = {};
    for (const site of sites) {
      const e = projCfg.sites[site] ?? {};
      const [recipe] = await resolveRecipe(site, { ...c.places, warn: () => {} } as any);
      const v: string | null = e.var || recipe?.envVar || null;
      rows.push([site, v]);
      want[site] = {
        perms: e.perms?.length ? e.perms : null,
        scope: e.scope && Object.keys(e.scope).length ? e.scope : null,
        label: e.label ?? null,
        keyId: e.id ?? null,
      };
      if (!recipe) {
        errors[site] = result("error", { site, variable: v, error: `no recipe for ${site}` });
        continue;
      }
      let pl;
      try {
        pl = await fl.plan(site, null, proj);
      } catch (x) {
        if (x instanceof ConfigError || x instanceof InvalidIdent) {
          errors[site] = result("error", { site, variable: v, error: x.message });
          continue;
        }
        throw x;
      }
      for (const [n, o] of pl.targets) {
        const k = n + "\u0000" + dumps(o, { sortKeys: true });
        if (!targets.has(k)) targets.set(k, [n, o]);
      }
    }
    const names = [...new Set([...targets.values()].map(([n]) => n))].sort();
    const run = await projectRun(root, projCfg, cfg, names);
    if (dry) { // the get dry-run for each site; nothing is contacted (not even the helper)
      const reps: Obj[] = [];
      for (const [site, v] of rows) {
        reps.push(
          errors[site]
            ? { schema: "keystand.dryrun/1", cmd: "get", site, status: "error", problems: [errors[site].error] }
            : await dryGetReport({
              home: c.home,
              places: c.places,
              site,
              variable: v,
              env: envPath,
              isNew,
              perms: want[site].perms ?? [],
              scope: want[site].scope ?? {},
              label: want[site].label,
              id: want[site].keyId,
              contact: false,
              storeStatus: probe(c.home), // every store is ported: the same readiness Python reports (not D11)
            }),
        );
      }
      const bad = await fl.notReady([...targets.values()]);
      const rep: Obj = {
        schema: "keystand.dryrun/1",
        cmd: "up",
        root,
        status: "ok",
        problems: [],
        sites: reps,
        readiness: bad.map(([n, d, x]) => ({ store: n, detail: d, next: x })),
        run,
      };
      if (reps.some((r) => r.status === "error")) rep.status = "error";
      else if (bad.length || reps.some((r) => r.status === "needs_human")) {
        rep.status = "needs_human";
        for (const [n, d, x] of bad) rep.problems.push(`${n}: ${x || d}`);
      }
      c.out(dumps(rep, { indent: 2 }));
      return ({ ok: 0, needs_human: 2, error: 1 } as Obj)[rep.status];
    }
    if (!asJson) c.err(`keystand up: ${sites.length} site(s) from ${join(root, ".keystand.json")}`);
    const results: Record<string, Obj> = { ...errors };
    let down = false;
    try {
      await call(c.home, "GET", "/health", undefined, 3000);
    } catch (x) {
      if (!(x instanceof HelperDown)) throw x;
      down = true;
    }
    if (down) {
      const h = human(
        "Start Keystand: keystand start (and keep Chrome open)",
        "keystand up",
      );
      for (const [site, v] of rows) results[site] ??= result("needs_human", { site, variable: v, human: h });
    }
    let need: [string, string | null][] = [];
    const common = (site: string, v: string | null, extra: Obj) => ({
      env: envPath,
      var: v,
      cwd: root,
      profile: str(f, "--profile") ?? env("PROFILE") ?? null,
      account: str(f, "--account"),
      ...want[site],
      ...extra,
    });
    if (!down) {
      for (const [site, v] of rows) { // phase 1: reuse only (ledger -> stores find); never mints
        if (site in results) continue;
        if (isNew) {
          need.push([site, v]);
          continue;
        }
        const res = await requestSite(c, fl, site, common(site, v, { reuseOnly: true }));
        if (res.action === "mint_needed") need.push([site, v]);
        else results[site] = res;
      }
    }
    if (need.length) { // phase 2: one readiness check of every target store across all sites, before any mint
      const bad = await fl.notReady([...targets.values()]);
      if (bad.length) {
        const msg = bad.map(([n, d, x]) => `${n}: ${x || d}`).join("; ");
        for (const [site, v] of need) {
          results[site] = {
            ...result("needs_human", {
              site,
              variable: v,
              human: human(`not ready, so nothing was minted: ${msg}`, "keystand up"),
            }),
            // before any mint: nothing was made, so rerunning `keystand up` after the fix is safe
            action: "store_not_ready",
            store: bad[0][0],
            reason: bad[0][3],
            nothing_created: true,
            safe_to_rerun: true,
          };
        }
        need = [];
      }
    }
    for (const [site, v] of need) { // phase 3: mint what's missing, one site at a time
      if (!asJson) c.err(`keystand: ${site}: no reusable key; creating one in the browser (log in if Chrome asks)…`);
      results[site] = await requestSite(c, fl, site, common(site, v, { isNew }));
    }
    const out = rows.map(([s]) => results[s]);
    const st = new Set(out.map((r) => r.status));
    const code = st.has("error") ? 1 : st.has("needs_human") ? 2 : st.has("partial") ? 3 : 0;
    if (asJson) {
      c.out(dumps(out.map(forAgent), { indent: 2 }));
      c.err(`keystand: run your app: ${run.command}`);
      return code;
    }
    for (const r of out) {
      const lab = upLabel(r);
      const where = (r.delivered ?? []).map((d: Obj) => d.to || d.store).join(", ");
      c.out(`  ${String(r.site).padEnd(14)} ${lab.padEnd(12)} ${r.var || ""}` + (where ? ` -> ${where}` : ""));
      for (const x of r.pending ?? []) c.out(`      ✗ ${x.store}: ${x.fix || x.message || x.error}`);
      if (r.error) c.out(`      ${r.error}`);
      if (r.human && r.status !== "ok") c.out(`      needs a human: ${r.human.action}`);
      for (const cand of r.candidates ?? []) c.out(`        ${describeCandidate(cand)}`);
    }
    const counts = new Map<string, number>();
    for (const r of out) counts.set(upLabel(r), (counts.get(upLabel(r)) ?? 0) + 1);
    c.out("keystand up: " + [...counts].map(([k, v]) => `${v} ${k}`).join(", "));
    if (counts.has("partial")) c.out("keystand: `keystand sync` retries the pending destinations");
    c.out(`Run your app: ${run.command}\n  (${run.how})`);
    return code;
  } finally {
    closeFlow(fl);
  }
}
