// `keystand init` / `up` against the Python build (tests/test_init_up.py's cases, plus differential runs).
// Differential: each scenario copies a fixture repo (tests/fixtures/repos/*) to the same temp path, `git init`s it,
// runs ./keyrack (Python) then keystand (TS) with a fresh temp HOME, the fake store CLIs first on PATH and both
// helper ports dead, and requires identical stdout, stderr, exit code, .keyrack.json and .gitignore. `up` against a
// fake helper (Deno.serve on a random port) checks the phases and exit codes on the TS side only (Python's FakeHelper
// test does the same for Python). Nothing touches the real ~/.keyrack, a real vault or a browser.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, deadPort, PY_SCRIPT, pyCli, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { FAKE_TOOLS, writeWrapper } from "./_fakes.ts";
import { lines, unifiedDiff } from "../../src/core/difflib.ts";
import { mergeAdditive } from "../../src/helper/projectplan.ts";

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
  pyPort: number;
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
    pyPort: deadPort(),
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
  pre?: Obj | string; // an existing project file (projName)
  args: string[];
  cwd?: "repo" | "root";
  extra?: (dir: string) => Promise<void>; // more files in the repo
}

// Each side's project file under the name that build reads first and writes (.keystand.json; .keyrack.json for a
// Python build from before its rename), so neither side moves it; the move itself: "init: an old .keyrack.json ..."
// below.
const PY_NAME = PY_SCRIPT.endsWith("/keystand-py") ? ".keystand.json" : ".keyrack.json";
const projName = (py: boolean) => py ? PY_NAME : ".keystand.json";

async function side(b: Box, sc: Sc, py: boolean) {
  await reset(b, sc.gcfg, sc.scenario ?? null);
  const dir = sc.repo ? await repo(b, sc.repo, sc.remote) : await emptyGitDir(b);
  if (sc.pre !== undefined) {
    await Deno.writeTextFile(`${dir}/${projName(py)}`, typeof sc.pre === "string" ? sc.pre : JSON.stringify(sc.pre));
  }
  await sc.extra?.(dir);
  const cli = py ? pyCli : tsCli;
  const r = await cli(
    sc.args.map((a) => a.replace("{dir}", dir)),
    b.home,
    sc.cwd === "root" ? ROOT : dir,
    py ? { env: b.env, pyPort: b.pyPort } : { env: b.env },
  );
  return {
    r,
    conf: await read(`${dir}/${projName(py)}`),
    ignore: await read(`${dir}/.gitignore`),
    dir,
  };
}

// the helper's name in the human texts (D10: "keystand serve" vs "keyrack serve", 8798 vs 8799)
const norm = (s: string) =>
  s.replaceAll("Start the keystand helper", "Start the Keyrack helper")
    .replaceAll("open with the extension paired)", "open with the extension)")
    .replaceAll("keystand serve", "keyrack serve");

async function same(sc: Sc, b: Box) {
  const py = await side(b, sc, true);
  const ts = await side(b, sc, false);
  const tag = `${sc.name}: ${sc.args.join(" ")}`;
  assertEquals(norm(ts.r.stdout), norm(py.r.stdout), `${tag}: stdout`);
  assertEquals(norm(ts.r.stderr), norm(py.r.stderr), `${tag}: stderr`);
  assertEquals(ts.r.code, py.r.code, `${tag}: exit code`);
  assertEquals(ts.conf, py.conf, `${tag}: .keyrack.json`);
  assertEquals(ts.ignore, py.ignore, `${tag}: .gitignore`);
  return { py, ts };
}

Deno.test("init vs Python: every fixture repo, JSON and text, with and without --yes", async () => {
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

Deno.test("init vs Python: an existing .keyrack.json is only added to (diff, kept, idempotent)", async () => {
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

Deno.test("init vs Python: a path argument, a bad path, a tracked .env", async () => {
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

Deno.test("difflib.unifiedDiff matches Python difflib on small JSON edits", async () => {
  const cases: [string, string][] = [
    ['{\n  "a": 1\n}\n', '{\n  "a": 1,\n  "b": 2\n}\n'],
    ["a\nb\nc\n", "a\nb\nc\n"],
    ["", "x\ny\n"],
    ["1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n", "1\n2\n3\nX\n5\n6\n7\n8\n9\n10\n11\nY\n12\n"],
    ["a\nb\n", "b\na\n"],
  ];
  for (const [a, b] of cases) {
    const py = await new Deno.Command("python3", {
      args: [
        "-c",
        "import sys,json,difflib\na,b=json.load(sys.stdin)\n" +
        "sys.stdout.write(''.join(difflib.unified_diff(a.splitlines(True),b.splitlines(True),'x (now)','y (after)')))",
      ],
      stdin: "piped",
      stdout: "piped",
    }).spawn();
    const w = py.stdin.getWriter();
    await w.write(new TextEncoder().encode(JSON.stringify([a, b])));
    await w.close();
    const out = new TextDecoder().decode((await py.output()).stdout);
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
Deno.test("up vs Python: no project file, helper down, --dry-run, text", async () => {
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
  assertStringIncludes(JSON.parse(r.stdout)[0].human.action, "keystand serve");
});
