// `keystand init` / `up` / `copy` against the Python build's frozen runs. Each scenario copies a fixture repo
// (tests/fixtures/repos/*) to a temp path, `git init`s it, runs keystand with a fresh temp HOME, the fake store CLIs
// first on PATH and the helper port dead, and requires the stdout, stderr, exit code, .keystand.json, .gitignore,
// wired files and store/ledger state the Python build gave for the same scenario (tests/fixtures/golden/
// init_up_test.json, recorded at commit 2ce80ba when it was removed; temp paths and times normalised). `up` against a
// fake helper (Deno.serve on a random port) checks the phases and exit codes. Nothing touches the real ~/.keystand,
// a real vault or a browser.
import { oldWords } from "./_oldwords.ts";
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, deadPort, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { frozenAll } from "./_frozen.ts";
import { FAKE_TOOLS, writeWrapper } from "./_fakes.ts";
import { lines, unifiedDiff } from "../../src/core/difflib.ts";
import { envHow, mergeAdditive } from "../../src/helper/projectplan.ts";
import { dropEnvWarning, dropOpVault } from "./_diff4kit.ts";

allowTestRoots();
const assertStringIncludes = (s: string, sub: string) => assert(s.includes(sub), `"${sub}" not in:\n${s}`);
const assertMatch = (s: string, re: RegExp) => assert(re.test(s), `${re} does not match:\n${s}`);
type Obj = Record<string, any>;

const REPOS = `${ROOT}/tests/fixtures/repos`;
const VALUE = "kgtest" + "Q9".repeat(15); // planted in a .env: must never be printed

// ---------------------------------------------------------------- sandbox
interface Box {
  base: string;
  home: string;
  kr: string;
  state: string;
  work: string;
  env: Record<string, string>;
}

async function sh(cmd: string, args: string[], cwd?: string) {
  const o = await new Deno.Command(cmd, {
    args,
    cwd,
    env: { HOME: Deno.env.get("HOME") ?? "/", PATH: Deno.env.get("PATH") ?? "" },
    clearEnv: true,
    stdout: "null",
    stderr: "piped",
  }).output();
  if (o.code !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${new TextDecoder().decode(o.stderr)}`);
}

async function box(): Promise<Box> {
  const base = await Deno.realPath(await tempHome());
  const bin = `${base}/fakebin`, state = `${base}/fakestate`;
  await Deno.mkdir(bin, { recursive: true });
  await Deno.mkdir(state, { recursive: true });
  for (const t of FAKE_TOOLS) await writeWrapper(bin, state, t);
  return {
    base,
    home: `${base}/home`,
    kr: `${base}/home/.keyrack`,
    state,
    work: `${base}/work`,
    env: { PATH: `${bin}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`, KEYRACK_NEXT_PORT: String(deadPort()) },
  };
}

/** A fresh HOME (global config + fake state) and no repo yet. */
async function reset(b: Box, gcfg: Obj = {}, scenario: Obj | null = null) {
  await Deno.remove(b.home, { recursive: true }).catch(() => {});
  await Deno.remove(b.work, { recursive: true }).catch(() => {});
  await Deno.remove(b.state, { recursive: true }).catch(() => {});
  await Deno.mkdir(b.state, { recursive: true });
  await Deno.mkdir(b.kr, { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(
    `${b.kr}/config.json`,
    JSON.stringify({ version: 1, install_salt: "ab".repeat(16), recovery: "keychain", ...gcfg }),
  );
  await Deno.chmod(`${b.kr}/config.json`, 0o600);
  if (scenario) await Deno.writeTextFile(`${b.state}/scenario.json`, JSON.stringify(scenario));
  await Deno.mkdir(b.work, { recursive: true });
}

async function repo(b: Box, name: string, remote?: string): Promise<string> {
  const d = `${b.work}/${name}`;
  await sh("cp", ["-R", `${REPOS}/${name}`, d]);
  await sh("git", ["init", "-q", d]);
  if (remote) await sh("git", ["-C", d, "remote", "add", "origin", remote]);
  return d;
}

async function emptyGitDir(b: Box, name = "app"): Promise<string> {
  const d = `${b.work}/${name}`;
  await Deno.mkdir(d, { recursive: true });
  await sh("git", ["init", "-q", d]);
  return d;
}

const read = (p: string) => Deno.readTextFile(p).catch(() => "<missing>");

// ---------------------------------------------------------------- differential
interface Sc {
  name: string;
  repo?: string;
  remote?: string;
  gcfg?: Obj;
  scenario?: Obj;
  pre?: Obj | string; // an existing project file (.keystand.json)
  args: string[];
  cwd?: "repo" | "root";
  extra?: (dir: string) => Promise<void>; // more files in the repo
  sub?: string; // run in this folder below the repo (monorepo apps)
  files?: string[]; // more repo files to compare after the run (wiring)
  seed?: (b: Box, dir: string) => Promise<void>; // after the repo exists (a ledger.json, fake store state)
  check?: (b: Box, dir: string) => Promise<unknown>; // what to compare besides output (fake stores, the ledger)
}

async function side(b: Box, sc: Sc) {
  await reset(b, sc.gcfg, sc.scenario ?? null);
  const dir = sc.repo ? await repo(b, sc.repo, sc.remote) : await emptyGitDir(b);
  if (sc.pre !== undefined) {
    await Deno.writeTextFile(`${dir}/.keystand.json`, typeof sc.pre === "string" ? sc.pre : JSON.stringify(sc.pre));
  }
  await sc.extra?.(dir);
  await sc.seed?.(b, dir);
  const r = await tsCli(
    sc.args.map((a) => a.replace("{dir}", dir)),
    b.home,
    sc.cwd === "root" ? ROOT : sc.sub ? `${dir}/${sc.sub}` : dir,
    { env: { ...b.env, KEYSTAND_LEDGER: "json" } },
  );
  const files: Record<string, string> = {};
  for (const f of sc.files ?? []) files[f] = await read(`${dir}/${f}`);
  return {
    r,
    conf: await read(`${dir}/${sc.sub ? sc.sub + "/" : ""}.keystand.json`),
    ignore: await read(`${dir}/.gitignore`),
    files,
    checked: await sc.check?.(b, dir),
    dir,
  };
}

// How to load .env (2026-12-15): real commands per project kind (envHow) instead of the Python build's
// `dotenv run -- <cmd>`; both read as one placeholder, raw and inside JSON strings.
const ENV_HOWS = [null, "node", "deno", "python", "ruby", "go"].map((k) => envHow(".env", k as any));
const OLD_ENV_HOW =
  /load \.env into the environment first \(e\.g\. `dotenv run -- [^`]*`\), unless your framework already does/g;
function envHowWords(s: string): string {
  let t = s.replace(OLD_ENV_HOW, "<env how>");
  for (const h of ENV_HOWS) t = t.replaceAll(JSON.stringify(h).slice(1, -1), "<env how>").replaceAll(h, "<env how>");
  return t;
}

// the helper's name in the human texts (D10: "keystand serve" vs the Python build's "keystand-py serve")
const norm = (s: string) =>
  oldWords(dropOpVault(dropEnvWarning(envHowWords(s)))) // the .env caution line (D38), the 1Password vault proposal (D41)
    // `get --dry-run` counts a new key's lifetime from today; the goldens were frozen on another day
    .replace(/"validUntilIfMintedToday": "\d{4}-\d{2}-\d{2}"/g, '"validUntilIfMintedToday": "<date>"')
    .replace(/^keystand: first time on this machine\?.*\n/m, "") // keystand init's setup hint (D36)
    // op's sign-in hint no longer sends desktop users to config (D42)
    .replaceAll(
      "unlock 1Password (Touch ID or the desktop app), then rerun",
      "unlock 1Password (or set OP_SERVICE_ACCOUNT_TOKEN and list it in stores.op.forward_env)",
    )
    .replaceAll("Start the keystand helper", "Start the Keyrack helper")
    .replaceAll("open with the extension paired)", "open with the extension)")
    .replaceAll("keystand serve", "keyrack serve")
    // counts from today; the goldens were frozen on 2026-12-08
    .replace(/"validUntilIfMintedToday": "\d{4}-\d\d-\d\d"/g, '"validUntilIfMintedToday": "<date>"');

/** A run with this machine's paths and clock taken out, so it compares with the frozen one. */
function scrubbed(x: unknown, b: Box): unknown {
  let s = JSON.stringify(x);
  for (const p of [b.base, ROOT]) s = s.replaceAll(p, p === ROOT ? "<root>" : "<base>");
  s = s.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g, "<time>");
  s = s.replaceAll(new Date().toISOString().slice(0, 10), "<today>");
  return JSON.parse(s);
}
/** What a scenario's result depends on, besides the fixture repos (functions are left out). */
const scKey = (sc: Sc) => {
  const { name, repo, remote, gcfg, scenario, pre, args, cwd, sub, files } = sc;
  return { name, repo, remote, gcfg, scenario, pre, args, cwd, sub, files };
};
/** A repo recipe's hash changes whenever the recipe is re-learned; the dry run's other fields are what is frozen. */
const noRecipeHash = (s: string) =>
  s.replace(/sha256:[0-9a-f]{64}/g, "sha256:<recipe>")
    // levels renamed 2026-12-16; the goldens say lifecycle for what is now key or start-to-revoke
    .replace(/(level\\?"?:\s*\\?"?)(key|start-to-revoke)\b/g, "$1lifecycle");
async function same(sc: Sc, b: Box) {
  const tsRaw = await side(b, sc);
  const pick = (x: any) => ({ r: x.r, conf: x.conf, ignore: x.ignore, files: x.files, checked: x.checked ?? null });
  const ts = { ...tsRaw, ...(scrubbed(pick(tsRaw), b) as any) };
  const [py] = await frozenAll<any>("init_up_test", "same", [scKey(sc)]);
  const tag = `${sc.name}: ${sc.args.join(" ")}`;
  assertEquals(norm(noRecipeHash(ts.r.stdout)), norm(noRecipeHash(py.r.stdout)), `${tag}: stdout`);
  assertEquals(norm(ts.r.stderr), norm(py.r.stderr), `${tag}: stderr`);
  assertEquals(ts.r.code, py.r.code, `${tag}: exit code`);
  assertEquals(ts.conf, py.conf, `${tag}: .keyrack.json`);
  assertEquals(ts.ignore, py.ignore, `${tag}: .gitignore`);
  assertEquals(ts.files, py.files, `${tag}: wired files`);
  assertEquals(ts.checked, py.checked, `${tag}: stores and ledger`);
  return { py, ts };
}

Deno.test("init vs Python (frozen): every fixture repo, JSON and text, with and without --yes", async () => {
  const b = await box();
  const scs: Sc[] = [
    { name: "node", repo: "nodeapp", args: ["init", "--json"] },
    { name: "node text", repo: "nodeapp", args: ["init"] },
    { name: "node yes", repo: "nodeapp", args: ["init", "--yes", "--json"] },
    {
      name: "node doppler enabled",
      repo: "nodeapp",
      gcfg: { stores: { doppler: {} } },
      args: ["init", "--yes", "--json"],
    },
    { name: "node doppler text", repo: "nodeapp", gcfg: { stores: { doppler: {} } }, args: ["init", "--yes"] },
    {
      name: "py gh-secret",
      repo: "pyapp",
      remote: "https://github.com/example-owner/pyapp.git",
      gcfg: { stores: { "gh-secret": {} } },
      args: ["init", "--yes", "--json"],
    },
    {
      name: "py gh text",
      repo: "pyapp",
      remote: "git@github.com:example-owner/pyapp.git",
      gcfg: { stores: { "gh-secret": {} } },
      args: ["init", "--yes"],
    },
    {
      name: "py gh not enabled",
      repo: "pyapp",
      remote: "https://github.com/example-owner/pyapp.git",
      args: ["init", "--json"],
    },
    { name: "py no remote", repo: "pyapp", gcfg: { stores: { "gh-secret": {} } }, args: ["init", "--json"] },
    { name: "op", repo: "oprepo", gcfg: { default: ["env", "op"] }, args: ["init", "--json"] },
    {
      name: "op locked",
      repo: "oprepo",
      gcfg: { default: ["env", "op"] },
      scenario: { op: { mode: "locked" } },
      args: ["init", "--json"],
    },
    { name: "unknown", repo: "unknownrepo", args: ["init", "--json"] },
    { name: "unknown yes text", repo: "unknownrepo", args: ["init", "--yes"] },
    {
      name: "values never kept",
      repo: "nodeapp",
      args: ["init"],
      extra: (d) => Deno.writeTextFile(`${d}/.env`, `OPENAI_API_KEY=${VALUE}\n`),
    },
  ];
  for (const sc of scs) {
    const { ts } = await same(sc, b);
    assertEquals((ts.r.stdout + ts.r.stderr).includes(VALUE), false);
  }
});

Deno.test("init vs Python (frozen): an existing .keyrack.json is only added to (diff, kept, idempotent)", async () => {
  const b = await box();
  const old = { version: 1, stores: ["env", "op"], sites: { openai: {} }, strict: true };
  const g = { default: ["env", "op"] };
  const scs: Sc[] = [
    { name: "merge", repo: "nodeapp", gcfg: g, pre: old, args: ["init", "--json"] },
    { name: "merge text", repo: "nodeapp", gcfg: g, pre: old, args: ["init"] },
    { name: "merge yes", repo: "nodeapp", gcfg: g, pre: old, args: ["init", "--yes", "--json"] },
    {
      name: "kept",
      repo: "nodeapp",
      gcfg: { stores: { doppler: {} } },
      pre: { stores: ["env"] },
      args: ["init", "--yes", "--json"],
    },
    { name: "invalid json", repo: "nodeapp", pre: "{nope", args: ["init", "--yes"] },
    { name: "not an object", repo: "nodeapp", pre: "[1]", args: ["init", "--yes"] },
    { name: "store not enabled", repo: "nodeapp", pre: { stores: ["op"] }, args: ["init", "--yes"] },
    {
      name: "legacy sinks",
      repo: "nodeapp",
      pre: { sinks: ["env"], sites: { groq: {} } },
      args: ["init", "--yes", "--json"],
    },
    {
      name: "up to date",
      repo: "unknownrepo",
      pre: { version: 1, stores: ["env"], sites: {} },
      args: ["init", "--yes", "--json"],
    },
  ];
  for (const sc of scs) await same(sc, b);
});

Deno.test("init vs Python (frozen): a path argument, a bad path, a tracked .env", async () => {
  const b = await box();
  await same({ name: "path", repo: "nodeapp", args: ["init", "{dir}", "--json"], cwd: "root" }, b);
  await same({ name: "not a folder", args: ["init", "/no/such/folder/anywhere"] }, b);
  await same({
    name: "tracked .env",
    repo: "nodeapp",
    args: ["init", "--yes", "--json"],
    extra: async (d) => {
      await Deno.writeTextFile(`${d}/.env`, "A=1\n");
      await sh("git", ["-C", d, "add", "-f", ".env"]);
    },
  }, b);
  await same({
    name: "bad global config",
    repo: "nodeapp",
    gcfg: { nonsense: 1 },
    args: ["init", "--json"],
  }, b);
});

Deno.test("init: non-TTY without --yes writes nothing (exit 2); --yes writes and is idempotent", async () => {
  const b = await box();
  await reset(b);
  const d = await repo(b, "unknownrepo");
  const r1 = await tsCli(["init", "--json"], b.home, d, { env: b.env });
  assertEquals(r1.code, 2);
  assertEquals(await read(`${d}/.keystand.json`), "<missing>");
  assertEquals(JSON.parse(r1.stdout).write.written, false);
  const r2 = await tsCli(["init", "--json", "--yes"], b.home, d, { env: b.env });
  assertEquals(r2.code, 0);
  assertEquals(JSON.parse(r2.stdout).write.written, true);
  assertEquals(JSON.parse(await read(`${d}/.keystand.json`)), { version: 1, stores: ["env"], sites: {} });
  assertEquals(await read(`${d}/.keyrack.json`), "<missing>");
  const r3 = await tsCli(["init", "--json", "--yes"], b.home, d, { env: b.env });
  assertEquals([r3.code, JSON.parse(r3.stdout).write.changes], [0, false]);
});

Deno.test("init: an old .keyrack.json (or .keygal.json) is read, written back as .keystand.json, and left in place", async () => {
  for (const old of [".keyrack.json", ".keygal.json"]) {
    const b = await box();
    await reset(b);
    const d = await repo(b, "unknownrepo");
    const mine = { version: 1, stores: ["env"], sites: {}, strict: true };
    await Deno.writeTextFile(`${d}/${old}`, JSON.stringify(mine));
    const r = await tsCli(["init", "--yes"], b.home, d, { env: b.env });
    assertEquals(r.code, 0, r.stderr);
    assert(r.stdout.includes(`keystand: ${old} is no longer read now that .keystand.json exists`), r.stdout);
    assertEquals(JSON.parse(await read(`${d}/.keystand.json`)), mine); // the user's values kept
    assertEquals(JSON.parse(await read(`${d}/${old}`)), mine); // never deleted by init
    const j = JSON.parse((await tsCli(["init", "--yes", "--json"], b.home, d, { env: b.env })).stdout);
    assertEquals([j.write.changes, j.write.replaces ?? null], [false, null]); // .keystand.json now wins
  }
});

Deno.test("difflib.unifiedDiff matches Python difflib on small JSON edits", () => {
  // [a, b, what Python's difflib.unified_diff(a, b, "x (now)", "y (after)") gave]
  const cases: [string, string, string][] = [
    [
      '{\n  "a": 1\n}\n',
      '{\n  "a": 1,\n  "b": 2\n}\n',
      '--- x (now)\n+++ y (after)\n@@ -1,3 +1,4 @@\n {\n-  "a": 1\n+  "a": 1,\n+  "b": 2\n }\n',
    ],
    ["a\nb\nc\n", "a\nb\nc\n", ""],
    ["", "x\ny\n", "--- x (now)\n+++ y (after)\n@@ -0,0 +1,2 @@\n+x\n+y\n"],
    [
      "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n",
      "1\n2\n3\nX\n5\n6\n7\n8\n9\n10\n11\nY\n12\n",
      "--- x (now)\n+++ y (after)\n@@ -1,7 +1,7 @@\n 1\n 2\n 3\n-4\n+X\n 5\n 6\n 7\n@@ -9,4 +9,5 @@\n 9\n 10\n 11\n+Y\n 12\n",
    ],
    ["a\nb\n", "b\na\n", "--- x (now)\n+++ y (after)\n@@ -1,2 +1,2 @@\n+b\n a\n-b\n"],
  ];
  for (const [a, b, out] of cases) {
    assertEquals(unifiedDiff(a, b, "x (now)", "y (after)"), out, JSON.stringify([a, b]));
  }
  assertEquals(lines("a\nb"), ["a\n", "b"]);
});

Deno.test("mergeAdditive: old wins, new keys added, Python equality (True == 1)", () => {
  const [m, kept] = mergeAdditive({ a: 1, s: ["env"], d: { x: true } }, { a: 1, b: 2, s: ["op"], d: { x: 1, y: 3 } });
  assertEquals(m, { a: 1, s: ["env"], d: { x: true, y: 3 }, b: 2 });
  assertEquals(kept, [["s", ["env"], ["op"]]]);
});

// ---------------------------------------------------------------- up: differential (helper down, dry run)
Deno.test("up vs Python (frozen): no project file, helper down, --dry-run, text", async () => {
  const b = await box();
  const proj = (conf: Obj) => async (d: string) => {
    await Deno.writeTextFile(`${d}/.keyrack.json`, JSON.stringify(conf));
  };
  const conf = { stores: ["env"], sites: { openai: {}, groq: { var: "GROQ_KEY" } } };
  const scs: Sc[] = [
    { name: "missing", args: ["up", "--json"] },
    { name: "missing text", args: ["up"] },
    { name: "no sites", args: ["up", "--json"], pre: { version: 1, sites: {} } },
    { name: "invalid config", args: ["up", "--json"], pre: { stores: ["op"], sites: { openai: {} } } },
    { name: "down json", args: ["up", "--json"], pre: conf },
    { name: "down text", args: ["up"], pre: conf },
    { name: "dry run", args: ["up", "--dry-run"], pre: { stores: ["env"], sites: { openai: {}, nosuchsite: {} } } },
    { name: "dry run new", args: ["up", "--dry-run", "--new"], pre: conf },
    {
      name: "dry run perms/label",
      args: ["up", "--dry-run"],
      pre: { sites: { openai: { perms: ["chat:write"], scope: { project: "golf" } }, groq: { label: "ci" } } },
    },
    {
      name: "dry run op locked",
      args: ["up", "--dry-run"],
      gcfg: { default: ["env", "op"] },
      scenario: { op: { mode: "locked" } },
      pre: { stores: ["env"], sites: { openai: {}, groq: { stores: ["env", "op"] } } },
    },
    {
      name: "start script",
      args: ["up"],
      pre: conf,
      extra: (d) => Deno.writeTextFile(`${d}/package.json`, JSON.stringify({ scripts: { start: "node app.js" } })),
    },
  ];
  void proj;
  for (const sc of scs) await same(sc, b);
});

// ---------------------------------------------------------------- up: against a fake helper (TS side)
interface Script {
  [site: string]: { reuse?: Obj; mint?: [number, Obj] };
}

function okRes(action: string, site: string, v: string, stores = ["keychain", "env"]): Obj {
  return {
    schema: "keyrack.result/1",
    status: "ok",
    action,
    site,
    key_id: "a1".repeat(6),
    label: null,
    hint: "(36 chars)",
    var: v,
    delivered: stores.map((s) => ({ store: s, to: s })),
    pending: [],
    human: null,
    error: null,
    notes: [],
    exit: 0,
  };
}

function res(status: string, o: Obj): Obj {
  const exit = { ok: 0, needs_human: 2, partial: 3, error: 1 }[status];
  return {
    schema: "keyrack.result/1",
    status,
    action: "none",
    pending: [],
    delivered: [],
    human: null,
    error: null,
    notes: [],
    exit,
    ...o,
  };
}

async function withHelper<T>(script: Script, fn: (port: number, reqs: Obj[]) => Promise<T>): Promise<[T, Obj[]]> {
  const reqs: Obj[] = [];
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const u = new URL(req.url);
    if (u.pathname === "/health") return Response.json({ ok: true });
    const body = await req.json();
    reqs.push(body);
    const s = script[body.site];
    if (body.reuse_only) {
      if (s?.reuse) return Response.json({ ok: true, result: s.reuse });
      return Response.json({
        ok: false,
        result: res("needs_human", { action: "mint_needed", site: body.site, var: body.var }),
      });
    }
    const [code, r] = s.mint!;
    return Response.json(code === 200 ? { ok: true, result: r } : r, { status: code });
  });
  try {
    return [await fn((srv.addr as Deno.NetAddr).port, reqs), reqs];
  } finally {
    await srv.shutdown();
  }
}

async function up(b: Box, dir: string, port: number, ...args: string[]) {
  const r = await tsCli(["up", ...args], b.home, dir, { env: { ...b.env, KEYSTAND_NEXT_PORT: String(port) } });
  return r;
}

Deno.test("up (fake helper): reuse, then mint; a needs_human site doesn't stop the others", async () => {
  const b = await box();
  await reset(b);
  const d = await emptyGitDir(b);
  await Deno.writeTextFile(
    `${d}/.keyrack.json`,
    JSON.stringify({ stores: ["env"], sites: { openai: {}, groq: {}, exa: {}, tavily: {} } }),
  );
  const script: Script = {
    openai: { reuse: okRes("reused", "openai", "OPENAI_API_KEY") },
    groq: { mint: [200, okRes("minted", "groq", "GROQ_API_KEY")] },
    exa: { mint: [504, { error: "The extension didn't answer. Is Chrome open with Keyrack installed?" }] },
    tavily: { mint: [200, okRes("minted", "tavily", "TAVILY_API_KEY")] },
  };
  const [r, reqs] = await withHelper(script, (port) => up(b, d, port, "--json"));
  assertEquals(r.code, 2);
  const out = JSON.parse(r.stdout);
  assertEquals(out.map((x: Obj) => x.site), ["openai", "groq", "exa", "tavily"]);
  assertEquals(out.map((x: Obj) => x.status), ["ok", "ok", "needs_human", "ok"]);
  assertEquals(reqs.map((x) => [x.site, !!x.reuse_only]), [
    ["openai", true],
    ["groq", true],
    ["exa", true],
    ["tavily", true],
    ["groq", false],
    ["exa", false],
    ["tavily", false],
  ]);
  assertEquals(reqs.every((x) => x.env.endsWith("/app/.env") && x.cwd.endsWith("/app")), true);
  assertEquals(reqs[0].var, "OPENAI_API_KEY");
});

Deno.test("up (fake helper): the readiness gate blocks every mint", async () => {
  const b = await box();
  await reset(b, { default: ["env", "op"] }, { op: { mode: "locked" } });
  const d = await emptyGitDir(b);
  await Deno.writeTextFile(
    `${d}/.keyrack.json`,
    JSON.stringify({ stores: ["env"], sites: { openai: {}, groq: { stores: ["env", "op"] } } }),
  );
  const script: Script = {
    openai: { mint: [200, okRes("minted", "openai", "OPENAI_API_KEY")] },
    groq: { mint: [200, okRes("minted", "groq", "GROQ_API_KEY")] },
  };
  const [r, reqs] = await withHelper(script, (port) => up(b, d, port, "--json"));
  assertEquals(r.code, 2);
  assertEquals(reqs.filter((x) => !x.reuse_only).length, 0);
  assertEquals(JSON.parse(r.stdout).every((x: Obj) => x.human.action.includes("op")), true);
});

Deno.test("up (fake helper): exit codes 0/3/1, --new skips reuse, text output and run command", async () => {
  const b = await box();
  await reset(b);
  const d = await emptyGitDir(b);
  await Deno.writeTextFile(`${d}/.keyrack.json`, JSON.stringify({ sites: { openai: {} } }));
  const cases: [Obj, number][] = [
    [okRes("reused", "openai", "OPENAI_API_KEY"), 0],
    [
      res("partial", {
        action: "reused",
        site: "openai",
        var: "OPENAI_API_KEY",
        pending: [{ store: "op", error: "locked", message: "op: locked" }],
      }),
      3,
    ],
    [res("error", { site: "openai", error: "boom" }), 1],
  ];
  for (const [r0, want] of cases) {
    const [r] = await withHelper({ openai: { reuse: r0 } }, (port) => up(b, d, port, "--json"));
    assertEquals([r.code, JSON.parse(r.stdout)[0].status], [want, r0.status]);
  }
  await Deno.writeTextFile(`${d}/.keyrack.json`, JSON.stringify({ sites: { openai: { var: "OPENAI_KEY" } } }));
  const [r, reqs] = await withHelper(
    { openai: { mint: [200, okRes("minted", "openai", "OPENAI_KEY")] } },
    (port) => up(b, d, port, "--json", "--new"),
  );
  assertEquals(r.code, 0);
  assertEquals(reqs.map((x) => [x.reuse_only, x.new, x.var]), [[undefined, true, "OPENAI_KEY"]]);
  await Deno.writeTextFile(`${d}/package.json`, JSON.stringify({ scripts: { start: "node app.js" } }));
  await Deno.writeTextFile(`${d}/.keyrack.json`, JSON.stringify({ stores: ["env"], sites: { openai: {} } }));
  const [t] = await withHelper(
    { openai: { reuse: okRes("reused", "openai", "OPENAI_API_KEY") } },
    (port) => up(b, d, port),
  );
  assertEquals(t.code, 0);
  assertMatch(t.stdout, /openai\s+reused\s+OPENAI_API_KEY -> keychain, env/);
  assertStringIncludes(t.stdout, "keystand up: 1 reused");
  assertStringIncludes(t.stdout, "Run your app: npm start");
  assert(t.stderr !== "");
});

Deno.test("D25: up with no helper names keystand's helper (Python names its own)", async () => {
  const b = await box();
  await reset(b);
  const d = await emptyGitDir(b);
  await Deno.writeTextFile(`${d}/.keyrack.json`, JSON.stringify({ sites: { openai: {} } }));
  const r = await tsCli(["up", "--json"], b.home, d, { env: b.env });
  assertEquals(r.code, 2);
  assertStringIncludes(JSON.parse(r.stdout)[0].human.action, "keystand start");
});

// ---------------------------------------------------------------- onboarding (docs/onboarding-init.md)
const DOPPLER = {
  default: ["env", "doppler"],
  stores: { doppler: { project: "p", config: "dev" }, op: { vault: "Keystand" } },
};

Deno.test("init vs Python (frozen): onboarding per project type (detection, recommendation, wiring diff, coverage)", async () => {
  const b = await box();
  const scs: Sc[] = [
    { name: "dotenv text", repo: "dotenvapp", args: ["init"] },
    { name: "dotenv json", repo: "dotenvapp", args: ["init", "--json"] },
    { name: "vite json", repo: "viteapp", args: ["init", "--json"] },
    { name: "vite text", repo: "viteapp", args: ["init"] },
    { name: "flutter text", repo: "flutterapp", args: ["init"] },
    { name: "flutter json", repo: "flutterapp", args: ["init", "--json"] },
    { name: "python text", repo: "pyapp", args: ["init"] },
    { name: "monorepo root", repo: "monorepo", args: ["init"] },
    { name: "monorepo app (cwd)", repo: "monorepo", sub: "apps/web", args: ["init", "--json", "--yes"] },
    { name: "monorepo app (path)", repo: "monorepo", args: ["init", "{dir}/apps/api"], cwd: "root" },
    { name: "next + doppler.yaml", repo: "nodeapp", gcfg: DOPPLER, args: ["init"] },
    { name: "op .env.tpl", repo: "oprepo", gcfg: { default: ["env", "op"] }, args: ["init", "--store", "op"] },
    {
      name: "a .env and vercel",
      repo: "dotenvapp",
      args: ["init", "--json"],
      extra: async (d) => {
        await Deno.writeTextFile(`${d}/.env`, `OPENAI_API_KEY=${VALUE}\nPORT=3000\n`);
        await Deno.writeTextFile(`${d}/vercel.json`, '{"name": "dotenvapp"}');
      },
    },
    {
      name: "inline value in a dev script is skipped, never printed",
      repo: "viteapp",
      gcfg: DOPPLER,
      args: ["init", "--store", "doppler"],
      extra: (d) =>
        Deno.writeTextFile(
          `${d}/package.json`,
          JSON.stringify({ scripts: { dev: `OPENAI_API_KEY=${VALUE} vite` }, devDependencies: { vite: "5" } }),
        ),
    },
  ];
  for (const sc of scs) {
    const { ts } = await same(sc, b);
    assertEquals((ts.r.stdout + ts.r.stderr).includes(VALUE), false, sc.name);
  }
});

Deno.test("init vs Python (frozen): --store, --wiring and --apply-wiring (only when the store is ready)", async () => {
  const b = await box();
  const wired = ["package.json", "Makefile", "README.md", ".env.tpl"];
  const scs: Sc[] = [
    { name: "store not enabled", repo: "dotenvapp", args: ["init", "--store", "doppler"] },
    { name: "store not enabled json", repo: "dotenvapp", args: ["init", "--store", "doppler", "--json"] },
    { name: "unknown store", repo: "dotenvapp", args: ["init", "--store", "nope"] },
    {
      name: "doppler not ready (no project/config)",
      repo: "dotenvapp",
      gcfg: { default: ["env", "doppler"] },
      args: ["init", "--store", "doppler", "--apply-wiring", "--yes"],
      files: wired,
    },
    {
      name: "doppler ready: applied",
      repo: "dotenvapp",
      gcfg: DOPPLER,
      args: ["init", "--store", "doppler", "--apply-wiring", "--yes"],
      files: wired,
    },
    {
      name: "doppler ready: json, applied",
      repo: "dotenvapp",
      gcfg: DOPPLER,
      args: ["init", "--store", "doppler", "--apply-wiring", "--yes", "--json"],
      files: wired,
    },
    {
      name: "env wiring keeps a synced .env",
      repo: "dotenvapp",
      gcfg: DOPPLER,
      args: ["init", "--store", "doppler", "--wiring", "env", "--yes"],
      files: wired,
    },
    {
      name: "op: .env.tpl references",
      repo: "dotenvapp",
      gcfg: DOPPLER,
      args: ["init", "--store", "op", "--apply-wiring", "--yes"],
      files: wired,
    },
    {
      name: "an existing stores list is replaced only by an explicit choice",
      repo: "dotenvapp",
      gcfg: DOPPLER,
      pre: { version: 1, stores: ["env"], sites: {} },
      args: ["init", "--store", "doppler", "--yes"],
    },
  ];
  for (const sc of scs) await same(sc, b);
  // what the applied wiring looks like (the Python side's run matched it above)
  await reset(b, DOPPLER);
  const d = await repo(b, "dotenvapp");
  const r = await tsCli(["init", "--store", "doppler", "--apply-wiring", "--yes", "--json"], b.home, d, { env: b.env });
  assertEquals(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assertEquals(j.onboard.wiring.applied, true);
  assertEquals(j.onboard.wiring.written, ["package.json", "Makefile", "README.md"]);
  const pkg = JSON.parse(await read(`${d}/package.json`));
  assertEquals(pkg.scripts.start, "node index.js"); // production start untouched
  assertEquals(pkg.scripts["start:local"], "doppler run -- npm start");
  assertStringIncludes(await read(`${d}/Makefile`), "\t@doppler run -- node index.js");
  assertEquals(await read(`${d}/index.js`), await read(`${REPOS}/dotenvapp/index.js`)); // never application code
  assertEquals(JSON.parse(await read(`${d}/.keystand.json`)).stores, ["doppler"]);
  // a plain `init` afterwards keeps to that choice: a few lines, no recommendation to use what is already used
  const again = await tsCli(["init"], b.home, d, { env: b.env });
  assertStringIncludes(again.stdout, "saves keys to Doppler (set in .keystand.json)");
  assertStringIncludes(again.stdout, "doppler run -- ");
  assert(!again.stdout.includes("Recommended"), again.stdout);
});

// ---------------------------------------------------------------- copy / migrate
const PLACE_A = "exampleplaceholder" + "A1".repeat(12); // fake values only
const PLACE_B = "exampleplaceholder" + "B2".repeat(12);
const PLACE_C = "exampleplaceholder" + "C3".repeat(12);

async function sha256hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function ledgerRow(value: string, site: string, v: string, pointers: Obj[] = []) {
  const sha = await sha256hex(value);
  return {
    id: sha.slice(0, 12),
    site,
    status: "active",
    label: null,
    account: null,
    hint: `(${value.length} chars)`,
    sha256: sha,
    createdAt: "2026-12-01T00:00:00+00:00",
    source: "import",
    v: 2,
    pointers,
    pending: [],
    var: v,
  };
}

async function seedCopy(b: Box, d: string, o: { doppler?: Record<string, string>; rows?: Obj[] } = {}) {
  await Deno.writeTextFile(`${d}/.env`, `OPENAI_API_KEY=${PLACE_A}\nGROQ_API_KEY=${PLACE_B}\nPORT=3000\n`);
  await Deno.writeTextFile(`${d}/.gitignore`, ".env\n");
  const rows = o.rows ?? [await ledgerRow(PLACE_A, "openai", "OPENAI_API_KEY")];
  await Deno.writeTextFile(`${b.kr}/ledger.json`, JSON.stringify(rows, null, 2));
  if (o.doppler) await Deno.writeTextFile(`${b.state}/doppler.json`, JSON.stringify(o.doppler));
}

const mask = (s: string) => s.replaceAll(PLACE_A, "<A>").replaceAll(PLACE_B, "<B>").replaceAll(PLACE_C, "<C>");

/** The fake stores, the .env and the ledger after a copy: values masked, timestamps and facts left out. */
async function copyState(b: Box, d: string) {
  const fake = async (t: string) => {
    const x = await read(`${b.state}/${t}.json`);
    return JSON.parse(x === "<missing>" ? "{}" : x);
  };
  const dop = await fake("doppler");
  const op = await fake("op");
  let led: Obj[] = [];
  for (const dirName of [".keystand", ".keyrack"]) {
    const t = await read(`${b.home}/${dirName}/ledger.json`);
    if (t !== "<missing>") {
      led = JSON.parse(t);
      break;
    }
  }
  return {
    doppler: Object.fromEntries(
      Object.entries(dop).filter(([k]) => !k.includes("KEYSTAND_META")).map(([k, v]) => [k, mask(String(v))]),
    ),
    dopplerMeta: Object.keys(dop).filter((k) => k.includes("KEYSTAND_META")).sort(),
    op: Object.values(op.items ?? {}).map((it: any) => it.title).sort(),
    env: mask(await read(`${d}/.env`)),
    ledger: led.map((e) => ({
      id: e.id,
      site: e.site,
      source: e.source,
      ptrs: (e.pointers ?? []).map((p: Obj) => `${p.store}:${p.name}`).sort(),
      events: (e.history ?? []).map((h: Obj) => `${h.event} ${h.detail ?? ""}`),
    })),
  };
}

Deno.test("copy vs Python (frozen): env -> doppler (plan, copy, untracked confirmation, migrate) and doppler -> op", async () => {
  const b = await box();
  const dopPtr = {
    store: "doppler",
    loc: "doppler:p/dev/OPENAI_API_KEY",
    scope: { project: "p", config: "dev" },
    at: "2026-12-01T00:00:00+00:00",
    name: "OPENAI_API_KEY",
  };
  const gh = { ...DOPPLER, stores: { ...DOPPLER.stores, "gh-secret": { repo: "example-owner/app" } } };
  const base = { repo: "dotenvapp", gcfg: DOPPLER, check: copyState };
  const env2dop = ["copy", "--all", "--from", "env", "--to", "doppler"];
  const scs: Sc[] = [
    { ...base, name: "plan (json)", args: [...env2dop, "--json"], seed: seedCopy },
    { ...base, name: "plan (text)", args: env2dop, seed: seedCopy },
    { ...base, name: "--yes copies tracked keys only", args: [...env2dop, "--yes"], seed: seedCopy },
    {
      ...base,
      name: "untracked with --include-untracked, migrate",
      args: [...env2dop, "--yes", "--include-untracked", "--migrate", "--json"],
      seed: seedCopy,
    },
    {
      ...base,
      name: "one name, migrate",
      args: ["copy", "OPENAI_API_KEY", "--from", "env", "--to", "doppler", "--yes", "--migrate"],
      seed: seedCopy,
    },
    { ...base, name: "by key id", args: ["copy", "{id}", "--from", "env", "--to", "doppler", "--yes"], seed: seedCopy },
    {
      ...base,
      name: "recovery store is never a migrate source",
      args: ["copy", "--all", "--from", "keychain", "--to", "doppler", "--migrate"],
      seed: seedCopy,
    },
    {
      ...base,
      name: "doppler -> op, migrate (verified by value, doppler copy removed)",
      args: ["copy", "OPENAI_API_KEY", "--from", "doppler", "--to", "op", "--migrate", "--yes", "--json"],
      seed: async (b2, d) =>
        seedCopy(b2, d, {
          doppler: { "p/dev/OPENAI_API_KEY": PLACE_A },
          rows: [await ledgerRow(PLACE_A, "openai", "OPENAI_API_KEY", [dopPtr])],
        }),
    },
    {
      ...base,
      name: "doppler holds another value now: nothing read, nothing removed",
      args: ["copy", "OPENAI_API_KEY", "--from", "doppler", "--to", "op", "--migrate", "--yes", "--json"],
      seed: async (b2, d) =>
        seedCopy(b2, d, {
          doppler: { "p/dev/OPENAI_API_KEY": PLACE_C },
          rows: [await ledgerRow(PLACE_A, "openai", "OPENAI_API_KEY", [dopPtr])],
        }),
    },
    {
      ...base,
      gcfg: gh,
      name: "a write-only target can't be verified: the source is left",
      args: ["copy", "OPENAI_API_KEY", "--from", "env", "--to", "gh-secret", "--migrate", "--yes", "--json"],
      seed: seedCopy,
    },
  ];
  const idA = (await sha256hex(PLACE_A)).slice(0, 12);
  const got: Record<string, any> = {};
  for (const sc of scs) {
    sc.args = sc.args.map((a) => (a === "{id}" ? idA : a));
    const { ts } = await same(sc, b);
    const all = ts.r.stdout + ts.r.stderr + JSON.stringify(ts.checked);
    for (const v of [PLACE_A, PLACE_B, PLACE_C]) assertEquals(all.includes(v), false, `${sc.name}: a value leaked`);
    got[sc.name] = { code: ts.r.code, state: ts.checked as Obj };
  }
  const envAll = "OPENAI_API_KEY=<A>\nGROQ_API_KEY=<B>\nPORT=3000\n";
  // a plan changes nothing and asks the human (exit 2)
  assertEquals(got["plan (json)"].code, 2);
  assertEquals(got["plan (json)"].state.doppler, {});
  assertEquals(got["plan (json)"].state.env, envAll);
  // --yes alone: the tracked key only; the untracked one waits for a human (exit 2)
  assertEquals(got["--yes copies tracked keys only"].code, 2);
  assertEquals(got["--yes copies tracked keys only"].state.doppler, { "p/dev/OPENAI_API_KEY": "<A>" });
  assertEquals(got["--yes copies tracked keys only"].state.env, envAll);
  // --include-untracked --yes --migrate: both moved, the untracked one imported, .env keeps only non-keys
  const m = got["untracked with --include-untracked, migrate"];
  assertEquals(m.code, 0);
  assertEquals(m.state.doppler, { "p/dev/OPENAI_API_KEY": "<A>", "p/dev/GROQ_API_KEY": "<B>" });
  assertEquals(m.state.env, "PORT=3000\n");
  const groq = m.state.ledger.find((e: Obj) => e.site === "groq");
  assertEquals([groq.source, groq.events[0].split(" ")[0]], ["import", "imported"]);
  assertEquals(groq.ptrs, ["doppler:GROQ_API_KEY", "keychain:GROQ_API_KEY"]);
  // doppler -> op: verified by value, the doppler copy (value still ours) removed
  const o = got["doppler -> op, migrate (verified by value, doppler copy removed)"];
  assertEquals([o.code, o.state.op.length, o.state.doppler], [0, 1, {}]);
  assertEquals(o.state.ledger[0].ptrs, ["op:OPENAI_API_KEY"]);
  // doppler holds another value: unreadable as this key, nothing copied or removed
  const c = got["doppler holds another value now: nothing read, nothing removed"];
  assertEquals([c.state.op.length, c.state.doppler], [0, { "p/dev/OPENAI_API_KEY": "<C>" }]);
  // a write-only target: copied, the .env line left
  assertEquals(got["a write-only target can't be verified: the source is left"].state.env, envAll);
  assertEquals(got["recovery store is never a migrate source"].code, 1);
});
