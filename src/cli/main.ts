// keystand: the Deno build of Keystand (docs/keystand-v2-plan.md). Phase 1 commands:
//   keystand --version | licenses | permissions
//   keystand recipe lint [files] [--user] [--strict] [--tier local|community|verified] [--json]
//   keystand recipe convert [files] [--out DIR] [--check]       v1 -> v2 (default: recipes/*.json -> recipes/v2/)
//   keystand recipe import <recording.json> --site S --mint N [--read-prefix P] [--env-var V] [--out FILE]
//   keystand recipe show <site> | recipe list [--json]
//   keystand list [--json] [--perm p] [--scope k=v] [--label glob] [--tag t]
// Phase 2 (src/cli/next.ts): serve | pair <code>|list|revoke | session start <site>|end | open <url> | snapshot |
//   look | click <ref> | fill <ref> <value> | rows | info [site] | check [id] | recipe test <site> [--v2] |
//   get <site> --dry-run | brief lint [files] | brief show <site> | feed pull | debug screenshot <file.png>
// Phase 3: learn start|mint|finish|test|undo|show | heal <site> | heal apply <ref> | mcp | webmcp mint <tool>
// Output matches the Python `keystand-py` for the shared commands (tests/deno/diff_test.ts, dryrun_test.ts).
import { cmdTerms } from "./terms.ts";
import { cmdSearch } from "./search.ts";
import * as fs from "../core/fs.ts";
import { basename, join, resolve, stem } from "../core/path.ts";
import { dataHome, DIRS, env, userHome } from "../core/compat.ts";
import { dumps, prettyRecipe } from "../core/pyjson.ts";
import { forAgent, human, result } from "../core/result.ts";
import { lintFiles } from "../core/recipe/lint_files.ts";
import type { Registry, Tier } from "../core/recipe/lint_v2.ts";
import { lintV2 } from "../core/recipe/lint_v2.ts";
import { roundTrips, v1ToV2 } from "../core/recipe/convert.ts";
import { planRecipe, toScript } from "../playwright/plan.ts";
import { importChrome } from "../core/recipe/chrome.ts";
import { isV2, type RecipeV2 } from "../core/recipe/types.ts";
import { ENGINE, listRecipes, type Places, resolveRecipe } from "../core/resolve.ts";
import { feedEnabled } from "../core/feed.ts";
import * as ledger from "../core/ledger.ts";
import * as perms from "../core/perms.ts";
import { STORES as STORE_TABLE } from "../core/config.ts";
import { PERMISSIONS, PERMISSIONS_WHY, PROFILE, VERSION } from "../generated/build_info.ts";
import { NOTICES } from "../generated/notices.ts";
import { REGISTRY_DOMAINS } from "../generated/sites.ts";
import { SKILL_MD } from "../generated/skill.ts";
import * as next from "./next.ts";
import * as p4 from "./phase4.ts";
import { ledgerFor } from "../core/db.ts";
import { keyFlags, recipePrefix } from "../helper/sitekeys.ts";
import { probeCheck } from "../helper/check.ts";
import * as lc from "./lifecycle.ts";
import * as initUp from "./init.ts";
import { cmdCopy } from "./copy.ts";
import * as pf from "./profiles.ts";
import * as pick from "./pick.ts";
import { cmdSettings } from "./settings.ts";
import { cmdPlan } from "./plan.ts";
import { renderAbout, START_HERE } from "./about.ts";
import { helpFor, helpJson, index, lookup, refFor, renderHelp, summaries } from "./help.ts";
import { usesBrowser } from "./browser.ts";
import * as screens from "./screens.ts";
import { detect } from "./ui.ts";
import { cmdAdd } from "./add.ts";
import { cmdSetup } from "./setup.ts";
import { cmdConsent } from "./consent.ts";
import { realTerm } from "./settings.ts";
import { cmdTour } from "./tour.ts";
import * as port from "./port.ts";
import { cmdAutostart, cmdStart, cmdStop } from "./autostart.ts";
import * as T from "../core/telemetry.ts";
import { cmdTelemetry, projectPolicy } from "./telemetry.ts";
import { cmdUpdate } from "./update.ts";
import { cmdTeardown } from "./teardown.ts";
import { cmdFeedBlocklist } from "./blocklist.ts";

// ---------- tiny argv parser ----------
interface Args {
  pos: string[];
  flags: Record<string, string | true>;
  multi: Record<string, string[]>;
}
const VALUED = new Set([
  "--session",
  "--out",
  "--tier",
  "--perm",
  "--scope",
  "--label",
  "--site",
  "--mint",
  "--read-prefix",
  "--env-var",
  "--tag",
  "--port",
  "--profile",
  "--epoch",
  "--var",
  "--env",
  "--to",
  "--id",
  "--start-url",
  "--prefix",
  // Phase 4
  "--account",
  "--grace",
  "--expiring",
  "--set",
  "--add",
  "--rm",
  "--unscope",
  "--known",
  "--in",
  "--format",
  "--preset",
  "--from",
  "--since",
  "--u",
  "--owner",
  "--owner-name",
  "--purpose",
  "--note",
  "--site-label",
  "--display",
  // the last keystand-py commands (src/cli/port.ts)
  "--snapshot",
  "--commit",
  "--feed-version",
  "--confirm",
  "--hosts",
  "--name", // rowclick: the key's name on the site (a row pinned by the id it shows as text)
  // init / copy (onboarding)
  "--store",
  "--wiring",
  "--op-vault",
  // signin (docs/agent-sign-in.md)
  "--route",
  "--replace",
  "--email-from",
  // session start / learn start for a site with no registry entry (docs/recipes.md)
  "--domains",
  // add --browser: how long to wait for the paste
  "--wait",
  // plan: a list of sites or env var names
  "--file",
  // tour: a city for the weather demo
  "--city",
  // pair playwright (docs/browser-backend.md): the checkout that runs it, and Chrome's user-data folder
  "--runner",
  "--chrome-dir",
  // setup --yes (no terminal): the 1/2/3 answer the user gave their agent
  "--autonomy",
]);
// flags whose value is optional (Python nargs="?"): `--repo` alone means the current repo
const OPTIONAL = new Set(["--repo"]);

export function parseArgs(argv: string[]): Args {
  const a: Args = { pos: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x.startsWith("--")) {
      const eq = x.indexOf("=");
      const k = eq > 0 ? x.slice(0, eq) : x;
      let v: string | true = true;
      if (eq > 0) v = x.slice(eq + 1);
      else if (OPTIONAL.has(k)) {
        if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) v = argv[++i];
      } else if (k === "--mint") {
        // `recipe import --mint 3` takes a step index; `click <ref> --mint` is a bare switch
        if (i + 1 < argv.length && /^\d+$/.test(argv[i + 1])) v = argv[++i];
      } else if (k === "--browser") {
        // `setup --yes --browser extension|playwright` names the way; `add <site> --browser` is a bare switch
        if (i + 1 < argv.length && /^(extension|keystand|playwright)$/.test(argv[i + 1])) v = argv[++i];
      } else if (VALUED.has(k)) {
        if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`);
        v = argv[++i];
      }
      a.flags[k] = v;
      if (typeof v === "string") (a.multi[k] ??= []).push(v);
    } else if (x === "-h") a.flags["--help"] = true; // never a site name: `get -h` is help
    else a.pos.push(x);
  }
  return a;
}

const UsageError = next.UsageError;

const out = (s = "") => console.log(s);
const err = (s: string) => console.error(s);

// ---------- where things are ----------
const SRC_ROOT = (() => {
  try {
    const u = new URL("../..", import.meta.url);
    // file:///C:/x on Windows has the pathname /C:/x: drop the slash before a drive letter.
    return u.protocol === "file:"
      ? decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, "$1").replace(/\/$/, "")
      : null;
  } catch {
    return null;
  }
})();

/** The checkout a compiled binary was built in (<checkout>/dist/keystand): without it a helper started from ~ finds no
 * dev recipes and every site says "no recipe". null for an installed binary (not next to a checkout). */
const EXEC_ROOT = (() => {
  try {
    const p = Deno.execPath();
    return /(^|\/)keystand(-helper)?$/.test(p) ? join(p, "..", "..") : null;
  } catch {
    return null;
  }
})();

interface World {
  home: string; // ~/.keystand (or an old ~/.keyrack / ~/.keygal this binary may not move)
  places: Places;
  repo: string | null; // a Keystand checkout (dev recipes, sites/registry.json)
}

async function isCheckout(dir: string | null): Promise<boolean> {
  if (!dir) return false;
  fs.allow(dir);
  // recipes/ is fetched from keystand-recipes (deno task recipes); a checkout that hasn't fetched it has the lock file
  return (await fs.exists(join(dir, "recipes")) || await fs.exists(join(dir, "recipes.lock.json"))) &&
    await fs.exists(join(dir, "sites", "registry.json"));
}

/** Dev mode (the checkout's fetched recipes/ as the "dev" tier) only with an explicit KEYSTAND_DEV=1: never just
 * because the command runs from, or the binary sits in, a git checkout (a cloned repo in the working folder could
 * otherwise shadow the signed recipes). The working folder counts as the checkout only in dev mode. */
async function world(): Promise<World> {
  const base = userHome();
  for (const d of DIRS) fs.allow(join(base, d)); // ~/.keystand, and the old ~/.keyrack and ~/.keygal
  fs.allow(Deno.cwd());
  const home = await dataHome(base, err);
  const dv = env("DEV");
  const dev = dv !== undefined && !["", "0", "false", "no", "off"].includes(dv.trim().toLowerCase());
  let repo: string | null = null;
  if (await isCheckout(SRC_ROOT)) repo = SRC_ROOT;
  else if (dev && await isCheckout(Deno.cwd())) repo = Deno.cwd();
  else if (await isCheckout(EXEC_ROOT)) repo = EXEC_ROOT;
  return {
    home,
    repo,
    places: {
      userRecipes: join(home, "recipes"),
      // not fetched yet (deno task recipes): no dev recipes, so the official ones (feed, bundled snapshot) are used
      devRecipes: dev && repo && await fs.exists(join(repo, "recipes")) ? join(repo, "recipes") : null,
      feedDir: join(home, "feed"),
      bundled: repo ? join(repo, "extension", "recipes.json") : null,
      warn: err,
    },
  };
}

/** The checkout's sites/registry.json, else the registry baked into this binary (the same data, compiled). */
async function registry(w: World): Promise<Registry | null> {
  const baked: Registry = {
    sites: Object.fromEntries(Object.entries(REGISTRY_DOMAINS).map(([s, d]) => [s, { domains: [...d] }])),
  };
  if (!w.repo) return baked;
  try {
    return JSON.parse(await fs.readText(join(w.repo, "sites", "registry.json")));
  } catch {
    return baked;
  }
}

// ---------- commands ----------
async function cmdLint(a: Args, w: World): Promise<number> {
  for (const p of a.pos) fs.allow(resolve(p));
  let paths = a.pos.map((p) => resolve(p));
  if (!paths.length) {
    const dir = a.flags["--user"] ? w.places.userRecipes : (w.repo ? join(w.repo, "recipes") : null);
    if (dir) paths = (await fs.list(dir, ".json")).map((f) => join(dir, f));
    if (dir && !a.flags["--user"] && !(await fs.exists(dir))) {
      err("keystand: recipes/ has not been fetched from keystand-recipes; run: deno task recipes");
      return 1;
    }
  }
  if (!paths.length) {
    out("keystand: no recipes to lint");
    return 0;
  }
  const tier = (typeof a.flags["--tier"] === "string" ? a.flags["--tier"] : "local") as Tier;
  if (!["local", "community", "verified"].includes(tier)) throw new UsageError("--tier: local, community or verified");
  const strict = !!a.flags["--strict"] || tier !== "local";
  const reg = await registry(w);
  const res = await lintFiles(paths, { strict, tier, ...(reg ? { registry: reg } : {}) });
  let bad = 0;
  if (a.flags["--json"]) {
    const files = [...res].map(([f, [e, wn]]) => ({ file: f, site: stem(f), errors: e, warnings: wn }));
    bad = files.filter((f) => f.errors.length).length;
    out(JSON.stringify({ schema: "keystand.lint/1", files, pass: files.length - bad, total: files.length }, null, 2));
    return bad ? 1 : 0;
  }
  for (const [f, [errs, warns]] of res) {
    out(
      `${errs.length ? "✗" : "✓"} ${stem(f)}` +
        (warns.length ? ` (${warns.length} warning${warns.length !== 1 ? "s" : ""})` : ""),
    );
    for (const m of errs) out(`    error: ${m}`);
    for (const m of warns) out(`    warn:  ${m}`);
    if (errs.length) bad++;
  }
  out(`${paths.length - bad}/${paths.length} recipes pass`);
  return bad ? 1 : 0;
}

async function cmdConvert(a: Args, w: World): Promise<number> {
  for (const p of a.pos) fs.allow(resolve(p));
  let paths = a.pos.map((p) => resolve(p));
  if (!paths.length && w.repo) {
    const dir = join(w.repo, "recipes");
    paths = (await fs.list(dir, ".json")).map((f) => join(dir, f));
  }
  const outDir = resolve(
    typeof a.flags["--out"] === "string" ? a.flags["--out"] : (w.repo ? join(w.repo, "recipes", "v2") : "v2"),
  );
  fs.allow(outDir);
  const reg = await registry(w);
  let bad = 0;
  for (const f of paths) {
    const r = JSON.parse(await fs.readText(f));
    if (isV2(r)) {
      out(`- ${stem(f)}: already v2`);
      continue;
    }
    const v2 = v1ToV2(r);
    const problems: string[] = [];
    if (!roundTrips(r)) problems.push("doesn't round-trip (v2 -> v1 differs from the original)");
    const [errs] = lintV2(v2, stem(f), reg ? { registry: reg } : {});
    problems.push(...errs.map((e) => `lint: ${e}`));
    const text = prettyRecipe(v2);
    const dst = join(outDir, basename(f));
    if (a.flags["--check"]) {
      const cur = (await fs.exists(dst)) ? await fs.readText(dst) : "";
      if (cur !== text) problems.push(`${dst} is out of date (run recipe convert)`);
    } else if (!problems.length) await fs.writeText(dst, text);
    out(
      `${problems.length ? "✗" : "✓"} ${stem(f)}${
        problems.length ? "" : a.flags["--check"] ? " (up to date, round-trips)" : ` -> ${dst}`
      }`,
    );
    for (const p of problems) out(`    ${p}`);
    if (problems.length) bad++;
  }
  out(`${paths.length - bad}/${paths.length} converted`);
  return bad ? 1 : 0;
}

async function cmdImport(a: Args, w: World): Promise<number> {
  const [file] = a.pos;
  const site = a.flags["--site"], mint = a.flags["--mint"];
  if (!file || typeof site !== "string" || typeof mint !== "string") {
    throw new UsageError(
      "recipe import <recording.json> --site <site> --mint <step index> [--read-prefix p] [--out file]",
    );
  }
  fs.allow(resolve(file));
  const rec = JSON.parse(await fs.readText(resolve(file)));
  const reg = await registry(w);
  const { recipe, dropped } = importChrome(rec, {
    site,
    mint: Number(mint),
    readPrefix: typeof a.flags["--read-prefix"] === "string" ? a.flags["--read-prefix"] : undefined,
    envVar: typeof a.flags["--env-var"] === "string" ? a.flags["--env-var"] : undefined,
    registry: reg,
  });
  for (const d of dropped) err(`keystand: note: ${d}`);
  const [errs, warns] = lintV2(recipe, site, reg ? { registry: reg } : {});
  for (const m of errs) err(`keystand: error: ${m}`);
  for (const m of warns) err(`keystand: warn: ${m}`);
  const text = prettyRecipe(recipe);
  if (typeof a.flags["--out"] === "string") {
    const dst = resolve(a.flags["--out"]);
    await fs.writeText(dst, text); // --allow-write=. : only under the current folder
    out(`wrote ${dst}`);
  } else out(text.trimEnd());
  return errs.length ? 1 : 0;
}

async function cmdShow(a: Args, w: World): Promise<number> {
  const site = a.pos[0];
  if (!site) throw new UsageError("recipe show <site>");
  const [r, meta] = await resolveRecipe(site, w.places);
  if (!r) {
    err(`keystand: no recipe for ${site}`);
    return 1;
  }
  out(dumps({ meta, recipe: r }, { indent: 2, ensureAscii: false }));
  return 0;
}

// `keystand recipe playwright <site>`: the recipe as Playwright calls (a readable script, or --json for the plan). Prints
// only; it opens no browser. The runner that executes a plan is src/playwright/run.ts.
async function cmdPlaywright(a: Args, w: World): Promise<number> {
  const site = a.pos[0];
  if (!site) throw new UsageError("recipe playwright <site>");
  const [r] = await resolveRecipe(site, w.places);
  if (!r) {
    err(`keystand: no recipe for ${site}`);
    return 1;
  }
  const v2 = isV2(r) ? r : v1ToV2(r);
  const plan = planRecipe(v2 as unknown as RecipeV2);
  if (a.flags["--json"]) out(JSON.stringify(plan, null, 2));
  else {
    out(toScript(plan).trimEnd());
    if (plan.unsupported.length) {
      err(
        `keystand: ${plan.unsupported.length} step(s) the Playwright runner cannot do yet: ${
          plan.unsupported.map((u) => u.what).join("; ")
        }`,
      );
    }
  }
  return plan.unsupported.length ? 3 : 0;
}

// `keystand recipe probe-check <site>`: call the recipe's check with a made-up key of its shape. It must answer 401/403
// (exit 0); a 2xx means the endpoint answers anyone and can't tell a dead key from a live one (exit 1); anything else
// is unclear (exit 3). No real key is ever sent.
async function cmdProbeCheck(a: Args, w: World): Promise<number> {
  const site = a.pos[0];
  if (!site) throw new UsageError("recipe probe-check <site>");
  const [r] = await resolveRecipe(site, w.places);
  if (!r) {
    err(`keystand: no recipe for ${site}`);
    return 1;
  }
  if (!r.check) {
    out(`${site}: no check in the recipe`);
    return 0;
  }
  const v = await probeCheck(r, recipePrefix(r));
  out(
    v === "rejects"
      ? `${site}: ok (a made-up key is refused with 401/403)`
      : v === "public"
      ? `${site}: PUBLIC (a made-up key gets 2xx: the check can't tell a dead key from a live one)`
      : `${site}: unclear (no 2xx/401/403 answer, or the host isn't reachable)`,
  );
  return v === "rejects" ? 0 : v === "public" ? 1 : 3;
}

async function cmdRecipeList(a: Args, w: World): Promise<number> {
  const rows = await listRecipes(w.places);
  if (a.flags["--json"]) {
    out(dumps(rows, { indent: 2 }));
    return 0;
  }
  if (!rows.length) out("(no recipes: teach one in the popup, or wait for the signed feed)");
  for (const x of rows) {
    const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - s.length));
    out(
      `${pad(x.site, 14)} ${pad(x.source, 8)} ${pad(String(x.version || "-"), 13)} ${pad(x.level || "-", 10)}` +
        (x.shadows.length ? ` shadows ${x.shadows.join(", ")}` : ""),
    );
  }
  if (!feedEnabled()) out("(signed feed disabled: no trusted key in TRUSTED_KEYS yet)");
  return 0;
}

async function cmdList(a: Args, w: World, c: next.Ctx): Promise<number> {
  if (a.flags["--check"]) { // check every key against its site first (quietly), then list
    try {
      const [st, d] = await next.call(w.home, "POST", "/check", { cwd: Deno.cwd() });
      if (st >= 400) err(`keystand: check: ${d?.error ?? st}`);
    } catch (x) {
      if (!(x instanceof next.HelperDown)) throw x;
      c.err("keystand: Keystand isn't running (keystand start), so the list shows the last check");
    }
  }
  const lg = ledgerFor(w.home); // SQLite (keystand.db) + the ledger.json export the Python build reads
  let entries: ledger.Entry[];
  try {
    entries = await lg.load();
  } finally {
    (lg as any).close?.();
  }
  let p: string[] = [], s: perms.Scope = {};
  try {
    p = perms.parsePerms(a.multi["--perm"]);
    s = perms.parseScope(a.multi["--scope"]);
  } catch (x) {
    if (x instanceof perms.PermsError) {
      err(`keystand: ${x.message}`);
      return 1;
    }
    throw x;
  }
  const label = typeof a.flags["--label"] === "string" ? a.flags["--label"] : null;
  const tag = typeof a.flags["--tag"] === "string" ? a.flags["--tag"] : null;
  entries = ledger.filterEntries(entries, { perms: p, scope: s, label, tag });
  const filtered = p.length > 0 || Object.keys(s).length > 0 || label !== null || tag !== null;
  // docs/multi-machine.md: keys this machine knows only from vault facts (--local: this ledger only)
  const vault = a.flags["--local"] || filtered ? null : await p4.vaultListRows(w.home);
  if (a.flags["--json"]) {
    // keystand.list/1 = the Python build's, byte for byte (differential tests); --long (keystand.list/2) adds the
    // lifecycle flags of docs/key-lifecycle-ux.md §1 under `lifecycle` (never a value)
    const doc = ledger.listJson(entries);
    if (a.flags["--long"]) {
      doc.schema = "keystand.list/2";
      doc.keys = doc.keys.map((k: any, i: number) => ({ ...k, lifecycle: keyFlags(entries[i]) }));
    }
    if (vault) {
      doc.fromVaults = vault.rows;
      doc.vaultErrors = vault.errors;
    }
    out(dumps(doc, { indent: 2 }));
    return 0;
  }
  const titles = Object.fromEntries(Object.entries(STORE_TABLE).map(([n, x]) => [n, x.title]));
  const view = vault ? { ...vault, titles } : { rows: null, errors: [], titles };
  if (c.ui) {
    for (const l of screens.list(c.ui, entries, filtered, view)) out(l);
  } else {
    for (const l of ledger.listText(entries, filtered, undefined, view)) out(l);
  }
  for (const x of vault?.errors ?? []) err(`keystand: couldn't read ${x.store}: ${x.message}`);
  return 0;
}

function cmdPermissions(): number {
  out(`keystand ${VERSION}: permissions baked into this binary (profile ${PROFILE})`);
  out(`  ${PERMISSIONS.join(" ")}`);
  out(`  ${PERMISSIONS_WHY}`);
  return 0;
}

const HELP = `keystand ${VERSION} (engine ${ENGINE})
${START_HERE.join("\n")}
usage:
  keystand get <site> [--var V] [--env F] [--to T] [--new] [--label L|--id ID] [--json]   reuse a working key or make one in your Chrome; it goes to your stores (.env by default), never to the screen
  keystand start | stop               run Keystand in the background, now and at every login
  keystand serve                      the same, in this terminal (from a checkout)
  keystand pair <code> | pair playwright [--profile Default] [--to keychain|doppler:…|file:…] (default: ~/.keystand/playwright.json) [--stdin] [--runner <checkout>] [--chrome-dir <folder>] [--keep] | pair list | pair revoke <profile|playwright|--all>
  keystand session start <site> [--label L] [--domains a.com,b.com] [--profile EMAIL] | session [status] | session end   [--session NAME]
  keystand open <url> | snapshot | look | click <ref> [--mint] | fill <ref> <value> | rows | info   (in a session)
  keystand signin [--route sso|email|autofill|auto] [--email-from S]   sign in on the session tab (policy-gated; keystand settings)
  keystand readkey [--prefix P] [--var V] [--env F] [--to T] [--label L]   the key the --mint click made -> stores
  keystand rowclick <site key id> <text> [--confirm T] [--name KEYNAME] | openlink <text> | tabs | closetabs [hosts] | tidytabs | clear
  keystand save <site> [--var V]      write the user recipe from the learn session (= learn finish)
  keystand search [words] [--json]    which API to use: sites by what they do (search text to speech); no words: the categories
  keystand info <site> [--json]       what a key from the site can do (its brief)
  keystand terms <site> [--full] [--json]   what signing up for the site means agreeing to, in brief (--full: the site's own wording and links)
  keystand brief lint [files] [--json] | brief show <site>
  keystand get <site> --dry-run [--var V] [--env F] [--to T] [--new] [--perm p] [--scope k=v] [--label L|--id ID]
  keystand plan <site|VAR>...|--all [--file list.txt] [--profile EMAIL] [--json]   before a batch of gets: what is ready, what needs a sign-up, payment or you (no names: this project's env vars; read-only)
  keystand add <site> [--label L] [--account A] [--var V] [--to T] [--from-clipboard [--clear-clipboard] | --stdin | --browser [--wait SEC]] [--json]
                                      a key you have, typed at a prompt that shows nothing (never on the command line); --browser: the popup's paste box (safest)
  keystand check [<id>] [--json]      validity via each recipe's check endpoint
  keystand recipe test <site> [--v2] [--json]   replay up to (not including) the mint click
  keystand recipe playwright <site> [--json]   the recipe as Playwright calls (prints only)
  keystand match <id> [--pick] | resolve <id> | forget <id|label> [--yes] [--revoked-by-hand] [--json]
  keystand feed pull | feed blocklist [--json] | debug screenshot <file.png> (human only) | reload (the extension, after code changes)
  keystand unstick [--now] [--profile EMAIL]   free an extension stuck on a job (reloads it if needed); --now also cancels a job that is only busy
  keystand recipes | sites [test <site>|--all] | recipe test --all
  keystand recipe rm <site> | recipe submit <site> | recipe pull [--snapshot DIR]
  keystand recipe bundle [--out dist] [--include-drafts] [--version YYYYMMDDHHMM] [--commit SHA]
  keystand get <site> --creator [--paste]   step 1 for a site minted through its own API (recipe apiMint; today: cloudflare):
                          make or check its master key (the browser; --paste: a person at a terminal), kept in the project's stores
  keystand get cloudflare --creator [--account LOGIN] [--profile P] [--paste]   step 1: the token creator (one per login; label ks-cf-N), as CLOUDFLARE_TOKEN_CREATOR
  keystand get cloudflare [--preset wrangler | --perm p] [--scope k=v] [--account LOGIN]   step 2, through the API (no browser);
                          no --perm: the wrangler preset (+ CLOUDFLARE_ACCOUNT_ID); no creator yet: needs_human with step 1
  keystand cloudflare ids [--account LOGIN] [--json]   the account ids Keystand can find; what the creator can read; pass ids with --scope account=ID zone=ID
  keystand gmail          the Python build's Gmail-API commands are not ported: it points to signin --route email
  keystand learn start <site> [--start-url U] [--domains D] | learn mint <ref> [--prefix P] | learn finish [--env-var V]
  keystand learn test <site> [--done] | learn undo | learn show      (learning by recording)
  keystand heal <site> [--scope k=v] | heal apply <ref>              (replay up to the mint; fix a broken step)
  keystand mcp                        the MCP server on stdio (claude mcp add keystand -- keystand mcp)
  keystand webmcp mint <tool>         a site's own WebMCP create-key tool (KEYSTAND_WEBMCP=1; approval)
  keystand recipe lint [files] [--user] [--strict] [--tier local|community|verified] [--json]
  keystand recipe convert [files] [--out DIR] [--check]
  keystand recipe import <recording.json> --site S --mint N [--read-prefix P] [--env-var V] [--out FILE]
  keystand recipe show <site>
  keystand recipe probe-check <site>   (its check must refuse a made-up key: 401/403)
  keystand recipe list [--json]
  keystand list [--check] [--json] [--perm p] [--scope k=v] [--label glob] [--tag t] [--local]   (+ keys known only from vault facts)
  keystand adopt --from <store> [--json]   track the keys a vault holds, from their key facts (no row identity)
  keystand facts export <file> | facts import <file> [--json]   key facts + history between machines (no values)
  keystand consent [--json]             allow Keystand to automate Chrome (a human at a terminal; Playwright needs it)
  keystand setup [--json] [--yes [--autonomy 1|2|3] [--browser extension|playwright]]   once per machine: allow Keystand to use your Chrome, choose what agents may do without asking and which way drives Chrome, let your coding agent run keystand (a person at a terminal, or their agent with --yes after explaining each step)
  keystand tour [deepgram|weather] [--city NAME] [--profile EMAIL] [--json] [--reset]   first run: get a first key and use it once (Deepgram says a line, WeatherAPI gives the weather); an agent gets the steps
  keystand init [path] [--yes] [--json] [--store S] [--wiring runner|env] [--apply-wiring] [--op-vault V]   (a repo or app folder)
  keystand get [--dry-run] [--json] [--new] [--account A]   (no site: every key this project needs; up is the same, for scripts)
  keystand up [--dry-run] [--json] [--new] [--account A]   (get every key .keystand.json lists)
  keystand copy <id|label|VAR|--all> --from S --to T [--migrate] [--include-untracked] [--site S] [--yes] [--json]
  keystand doctor [--json]            is Keystand running, is Chrome paired, are your stores ready
  keystand autostart on|off|status [--json] [--helper PATH]   start Keystand when you sign in (LaunchAgent, systemd user unit, or a Windows Scheduled Task)
  keystand teardown [--revoke-keys] [--remove-data] [--json]   a dry run that lists what Keystand made and what would go; --revoke-keys revokes its keys on their sites, --remove-data removes its files (each needs you to type yes at a terminal)
  keystand update [--check] [--json]  update Keystand (install-script installs); --check/--json: only report
  keystand settings [--json] [--profile EMAIL] | settings set <name> <value> [--profile EMAIL] | settings set --all trusted-defaults | settings unset <name> --profile EMAIL|--all-profiles   sign-in and approval settings (mint_approval, revoke_approval, ...), globally or per Chrome profile (only you can loosen one); settings set default_profile <email>: the Chrome profile used when none is named
  keystand profiles [<email>] [--site NAME] [--json] | profiles scan [site...] [--json] | profiles set <site> <profile> | profiles unset <site> [profile]
  keystand telemetry show [--json] | telemetry status [--json]   the anonymous usage events queued here and the exact JSON sent next; on/off and why (off: keystand settings set anonymous_telemetry off)
  keystand help [<command>|--all] [--json]   the reference for a command (flags, examples, exit codes); <command> --help is the same
  keystand about [--json]             what an agent needs first: where to start, exit codes, commands by purpose
  keystand skill-md                   print the agent skill (skills/keystand/SKILL.md)
  keystand licenses | permissions | --version`;

/** `keystand help` (not a terminal): one screen, grouped by what you want to do. Every command and flag is in HELP
 * above (`keystand help --all`) and in `keystand help <command>`. */
const SHORT_HELP =
  `keystand ${VERSION}: gets an API key from a website in your Chrome and puts it where your app reads it. The key is never printed.
${START_HERE.join("\n")}
usage:
  keystand get <site> [--to T] [--json]   reuse a working key or make a new one (.env by default)

first time
  keystand setup                  once on this computer (a person at a terminal, or their agent: setup --yes)
  keystand pair <code>            connect Chrome, one of two ways: the Keystand extension (recommended), the 6-digit code in its popup
  keystand pair playwright        or Microsoft's Playwright Extension (macOS, Windows): click Copy in Chrome
  keystand doctor                 is everything working? if not, what to do

get keys
  keystand plan [<site|VAR>...]   what is ready and what needs you first (no names: this project's env vars)
  keystand get <site> --dry-run   what a get would do, without doing it
  keystand terms <site>           what signing up for the site means agreeing to
  keystand add <site>             save a key you already have, typed where nothing shows
  keystand get                    every key this project's code needs

your keys
  keystand list                   every key Keystand knows
  keystand check [<id>]           do they still work?
  keystand where <id>             every place a key is
  keystand rotate <id>            swap it for a new one, everywhere
  keystand revoke <id> --yes [--sure]  delete it on the site, then every stored copy (--sure answers the one "are you sure" for a low-probability row)
  keystand revoke --site <site> --discovered   walk through the keys Keystand didn't make, asking y/N for each (at a terminal)
  keystand sync                   finish copies that didn't go through

settings
  keystand settings               what agents may do without asking
  keystand consent                allow Keystand to automate Chrome
  keystand start | stop           run Keystand in the background, or stop it
  keystand update                 install the newest version

keystand help <command>   flags and examples for one command (or: keystand <command> --help)
keystand help --all       every command, including sessions, recipes and working on Keystand itself`;

export function shortHelp(): string {
  return SHORT_HELP;
}

/** The command, then its anonymous usage event (src/core/telemetry.ts; never throws, never changes the exit code). */
export async function main(argv: string[]): Promise<number> {
  const started = Date.now();
  let code = 1;
  try {
    code = await dispatch(argv);
    return code;
  } catch (e) {
    T.note({ kind: "exception" });
    throw e;
  } finally {
    await T.end(telemetryCtx, code, Date.now() - started);
    T.unwatchStop();
  }
}

async function telemetryCtx(): Promise<T.Ctx | null> {
  if (!telemetryHome) return null;
  return { home: telemetryHome, version: VERSION, projectPolicy: await projectPolicy(), places: telemetryPlaces };
}

let telemetryHome: string | null = null;
let telemetryPlaces: Places | null = null; // the verified official recipe set: which site names an event may carry

async function dispatch(argv: string[]): Promise<number> {
  try {
    // `recipe bundle --version N` is the feed version, not this binary's
    if (argv[0] === "recipe" && argv[1] === "bundle") {
      argv = argv.map((x) => x === "--version" ? "--feed-version" : x.replace(/^--version=/, "--feed-version="));
    }
    const a = parseArgs(argv);
    const [cmd, sub] = a.pos;
    if (a.flags["--version"] || cmd === "version") {
      out(`keystand ${VERSION} (deno ${Deno.version.deno}, engine ${ENGINE})`);
      return 0;
    }
    // how to draw on a terminal; null for pipes, agents and --json, which get the plain text
    const ui = a.flags["--json"] ? null : detect("stdout");
    const uiErr = a.flags["--json"] ? null : detect("stderr");
    const show = (lines: string[]) => lines.forEach((l) => out(l));
    if (!cmd || a.flags["--help"] || cmd === "help") {
      const words = cmd === "help" ? a.pos.slice(1) : a.pos; // `help get`, `get --help`, `recipe test --help`
      const two = words.slice(0, 2).join(" ");
      const word = lookup(two) ? two : words[0];
      if (cmd === "help" && a.flags["--all"]) {
        if (ui) show(screens.helpIndex(ui, summaries()));
        else out(`${HELP}\n\nEvery command (keystand help <command> for one):\n${index()}`);
        return 0;
      }
      // what a person reads about pairing and updates depends on which way they paired
      const uses = a.flags["--json"] ? null : await world().then((x) => usesBrowser(x.home)).catch(() => null);
      let r = word ? lookup(word) : null;
      if (r) {
        r = refFor(word!, r, uses);
        if (ui) show(screens.commandHelp(ui, word!, r));
        else out(a.flags["--json"] ? helpJson(word!, r) : renderHelp(word!, r));
        return 0;
      }
      if (cmd === "help" && word) {
        err(`keystand: no help for '${word}'. All commands: keystand help --all`);
        return 1;
      }
      if (ui) show(screens.home(ui, VERSION, uses));
      else out(helpFor(shortHelp(), uses));
      return cmd ? 0 : 2;
    }
    if (cmd === "licenses") {
      out(NOTICES.trimEnd());
      return 0;
    }
    if (cmd === "permissions") return cmdPermissions();
    if (cmd === "about") {
      out(renderAbout(VERSION, ENGINE, !!a.flags["--json"]));
      return 0;
    }
    if (cmd === "skill-md") {
      out(SKILL_MD.trimEnd());
      return 0;
    }
    // a dry run changes nothing: its event is its own action, never a get, up, revoke or rotate
    T.begin(a.flags["--dry-run"] && ["get", "up", "revoke", "rotate"].includes(cmd) ? "dry-run" : cmd);
    const w = await world();
    telemetryHome = w.home;
    telemetryPlaces = w.places;
    if (T.active()) {
      // the event goes out as the command finishes: the first-run notice comes before it starts
      try {
        await T.announce({ home: w.home, version: VERSION, projectPolicy: await projectPolicy() });
      } catch { /* never */ }
      T.watchStop(telemetryCtx, Date.now());
    }
    const c: next.Ctx = {
      home: w.home,
      places: w.places,
      repo: w.repo,
      registry: await registry(w),
      out,
      err,
      ui,
      uiErr,
    };
    const rest1 = a.pos.slice(1);
    if (["get", "info", "heal"].includes(cmd) && rest1[0] && rest1[0] !== "apply") T.note({ site: rest1[0] });
    switch (cmd) {
      case "start":
        return await cmdStart(c);
      case "stop":
        return await cmdStop(c);
      case "serve":
        return await next.cmdServe(c, a.flags);
      case "pair":
        return await next.cmdPair(c, rest1, a.flags);
      case "session":
        return await next.cmdSession(c, rest1, a.flags);
      case "open":
      case "snapshot":
      case "look":
      case "click":
      case "fill":
      case "rows":
      case "signin":
        return await next.cmdDrive(c, cmd, rest1, a.flags);
      case "screenshot":
        err(
          "keystand: there is no screenshot for agents (use snapshot); a human can run `keystand debug screenshot`",
        );
        return 2;
      case "gmail-code":
        return next.cmdGmailCode(c);
      case "info":
        return rest1.length
          ? await next.cmdInfoSite(c, rest1[0], a.flags)
          : await next.cmdDrive(c, "info", [], a.flags);
      case "terms":
        return await cmdTerms(
          rest1,
          !!a.flags["--json"],
          [w.places.userRecipes, w.repo ? join(w.repo, "recipes") : null],
          out,
          err,
          w.places.feedDir,
          undefined,
          !!a.flags["--full"],
        );
      case "search":
        return await cmdSearch(a.pos.slice(1), !!a.flags["--json"], { places: w.places, out, ui });
      case "check":
        return await next.cmdCheck(c, rest1, a.flags);
      case "get":
        if (!rest1.length) return await (await import("./get_all.ts")).cmdGetAll(c, a.flags);
        return a.flags["--dry-run"]
          ? await next.cmdGetDry(c, rest1, a.flags, a.multi)
          : await p4.cmdGet(c, rest1, a.flags, a.multi);
      case "plan":
        return await cmdPlan(c, rest1, a.flags);
      case "revoke":
        return a.flags["--discovered"]
          ? await (await import("./revoke_found.ts")).cmdRevokeFound(c, rest1, a.flags)
          : await p4.cmdRevoke(c, rest1, a.flags);
      case "match":
        return a.flags["--pick"] ? await pick.cmdMatchPick(c, rest1, a.flags) : await p4.cmdMatch(c, rest1, a.flags);
      case "resolve":
        return await pick.cmdResolve(c, rest1, a.flags);
      case "forget":
        return await pick.cmdForget(c, rest1, a.flags);
      case "sync":
        return await p4.cmdSync(c, rest1, a.flags);
      case "import":
        return await p4.cmdImport(c, rest1, a.flags, a.multi);
      case "add":
        return await cmdAdd(c, rest1, a.flags);
      case "label":
        return await p4.cmdLabel(c, rest1, a.flags);
      case "perms":
        return await p4.cmdPerms(c, rest1, a.flags, a.multi);
      case "settings":
        return await cmdSettings(c, rest1, a.flags);
      case "telemetry":
        return await cmdTelemetry(c, rest1, a.flags);
      case "stores":
        return await p4.cmdStores(c, a.flags);
      case "where":
        return await p4.cmdWhere(c, rest1, a.flags, a.multi);
      case "rotate":
        return await p4.cmdRotate(c, rest1, a.flags, a.multi);
      case "ledger":
        return await p4.cmdLedger(c, rest1, a.flags);
      case "adopt":
        return await p4.cmdAdopt(c, rest1, a.flags);
      case "facts":
        return await p4.cmdFacts(c, rest1, a.flags);
      case "setup":
        return await cmdSetup(c, rest1, a.flags);
      case "consent":
        return await cmdConsent(c, rest1, a.flags, realTerm);
      case "tour":
        return await cmdTour(c, rest1, a.flags);
      case "init":
        return await initUp.cmdInit(c, rest1, a.flags);
      case "copy":
        return await cmdCopy(c, rest1, a.flags);
      case "up":
        return await initUp.cmdUp(c, a.flags);
      case "profiles":
        return await pf.cmdProfiles(c, rest1, a.flags);
      case "doctor":
        return await pf.cmdDoctor(c, a.flags);
      case "autostart":
        return await cmdAutostart(c, rest1, a.flags);
      case "teardown":
        return await cmdTeardown(c, rest1, a.flags);
      case "update":
        return await cmdUpdate(c, a.flags);
      case "discover":
        return await lc.cmdDiscover(c, rest1, a.flags);
      case "link":
        return await lc.cmdLink(c, rest1, a.flags);
      case "track":
        return await lc.cmdTrack(c, rest1, a.flags);
      case "replace":
        return await lc.cmdReplace(c, rest1, a.flags);
      case "identify":
        return await lc.cmdIdentify(c, rest1, a.flags);
      case "feed":
        if (sub === "pull") return await next.cmdFeedPull(c, a.flags);
        if (sub === "blocklist") return await cmdFeedBlocklist(c, a.flags); // read-only: no local override
        break;
      case "debug":
        if (sub === "screenshot") return await next.cmdDebugScreenshot(c, a.pos.slice(2));
        break;
      case "learn":
        return await next.cmdLearn(c, rest1, a.flags);
      case "heal":
        return await next.cmdHeal(c, rest1, a.flags, a.multi);
      case "mcp":
        return await next.cmdMcp(c, a.flags);
      case "webmcp":
        return await next.cmdWebmcp(c, rest1, a.flags);
      case "readkey":
      case "rowclick":
      case "openlink":
      case "tabs":
      case "closetabs":
      case "tidytabs":
      case "clear":
        return await port.cmdDriveExtra(c, cmd, rest1, a.flags);
      case "save":
        return await port.cmdSave(c, rest1, a.flags);
      case "recipes":
        return await port.cmdRecipes(c);
      case "sites":
        return await port.cmdSites(c, rest1, a.flags, a.multi);
      case "cloudflare":
        return await port.cmdCloudflare(c, rest1, a.flags);
      case "gmail":
        return port.cmdGmail(c);
      case "reload":
        return await port.cmdReload(c, a.flags);
      case "unstick":
        return await port.cmdUnstick(c, a.flags);
      case "brief":
        if (sub === "lint") return await next.cmdBriefLint(c, a.pos.slice(2), a.flags);
        if (sub === "show") return await next.cmdBriefShow(c, a.pos.slice(2));
        break;
    }
    if (cmd === "list") return await cmdList({ ...a, pos: a.pos.slice(1) }, w, c);
    if (cmd === "recipe") {
      const rest = { ...a, pos: a.pos.slice(2) };
      switch (sub) {
        case "lint":
          return await cmdLint(rest, w);
        case "convert":
          return await cmdConvert(rest, w);
        case "import":
          return await cmdImport(rest, w);
        case "show":
          return await cmdShow(rest, w);
        case "playwright":
          return await cmdPlaywright(rest, w);
        case "probe-check":
          return await cmdProbeCheck(rest, w);
        case "list":
          return await cmdRecipeList(rest, w);
        case "test":
          return await port.cmdRecipeTestAll(c, rest.pos, a.flags, a.multi);
        case "rm":
          return await port.cmdRecipeRm(c, rest.pos);
        case "submit":
          return await port.cmdRecipeSubmit(c, rest.pos);
        case "pull":
          return await port.cmdRecipePull(c, a.flags);
        case "bundle":
          return await port.cmdRecipeBundle(c, a.flags);
      }
    }
    if (uiErr) screens.unknownCommand(uiErr, a.pos.join(" ")).forEach((l) => err(l));
    else err(`keystand: unknown command: ${a.pos.join(" ")}\n${shortHelp()}`);
    return 2;
  } catch (e) {
    if (e instanceof UsageError) {
      T.note({ kind: "usage" });
      err(`keystand: ${e.message}`);
      return 2;
    }
    if (e instanceof fs.FsDenied) {
      err(e.message);
      return 1;
    }
    if ((e as Error)?.name === "TimeoutError") { // any command that waited for the helper: never a stack trace
      T.note({ kind: "timeout" });
      return timedOutCommand(argv.includes("--json"), out, err);
    }
    const denied = (Deno.errors as Record<string, unknown>).NotCapable ?? Deno.errors.PermissionDenied;
    if (e instanceof (denied as typeof Error) || e instanceof Deno.errors.PermissionDenied) {
      err(
        `keystand: not allowed by this binary's baked permissions: ${(e as Error).message.split("\n")[0]}` +
          " (see `keystand permissions`)",
      );
      return 1;
    }
    throw e;
  }
}

if (import.meta.main) Deno.exit(await main(Deno.args));

/** A command whose wait for the helper ran out (revoke, match, ...): the helper may still be doing it. */
export function timedOutCommand(json: boolean, out: (s: string) => void, err: (s: string) => void): number {
  const text = "Keystand didn't answer in time and may still be working: check `keystand list` (and the site's keys " +
    "page) before running this again";
  const res = result("needs_human", { action: "timeout", human: human(text, "keystand list") });
  if (json) out(dumps(forAgent({ ...res, safe_to_rerun: false }), { indent: 2 }));
  else err(`keystand: ${text}`);
  return res.exit;
}
