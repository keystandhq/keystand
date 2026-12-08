// keyrack where (src/helper/where.ts, storeview.ts, projectscan.ts; tests/test_where.py WhereCliTest and the where
// parts of tests/test_cli_stores.py). Temp HOMEs, temp project folders and the fake CLIs (tests/fakes/fakecli.py)
// only; Python is the oracle for detection, certainty and the small helpers. The rule checked everywhere: no key value
// (or a long piece of one) in any output.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, runEnv, tempHome } from "./_helpers.ts";
import { assertClean, gitIn, KEY, KEY2 } from "./_wherekit.ts";
import { Config } from "../../src/core/config.ts";
import { Ledger } from "../../src/core/ledger.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import { Flow } from "../../src/helper/flow.ts";
import * as P from "../../src/helper/projectscan.ts";
import * as SV from "../../src/helper/storeview.ts";
import * as W from "../../src/helper/where.ts";
import { Caps, type HeldRow, NotSupported, Secret, Store } from "../../src/helper/stores/base.ts";
import { runCli, type RunFn } from "../../src/helper/stores/runner.ts";

allowTestRoots();
FP.settings.defaultBackend = "file";

const TOOLS = [
  "security",
  "secret-tool",
  "gh",
  "op",
  "vercel",
  "fly",
  "flyctl",
  "wrangler",
  "doppler",
  "supabase",
  "firebase",
];

/** Deno.test that restores PATH afterwards: makeFakes puts the test's fake CLIs first on PATH, because a store's
 * readiness check looks its binary up on PATH (gh, fly, ...) before any call. With the fakes there, the test passes on
 * a machine without the real tools and never finds them when they are installed. */
function fakePathTest(name: string, fn: () => Promise<void>) {
  Deno.test(name, async () => {
    const saved = Deno.env.get("PATH");
    try {
      await fn();
    } finally {
      if (saved === undefined) Deno.env.delete("PATH");
      else Deno.env.set("PATH", saved);
    }
  });
}

/** Fake CLI wrappers in <home>/fakebin (as tests/_kg.py), first on PATH for this test, and a runner that only ever
 * runs those. */
async function makeFakes(home: string): Promise<{ run: RunFn; state: string }> {
  const bin = `${home}/fakebin`, state = `${home}/fakestate`;
  await Deno.mkdir(bin, { recursive: true });
  await Deno.mkdir(state, { recursive: true });
  for (const t of TOOLS) {
    await Deno.writeTextFile(
      `${bin}/${t}`,
      `#!/bin/sh\nexec python3 "${ROOT}/tests/fakes/fakecli.py" "${state}" "${t}" "$@"\n`,
    );
    await Deno.chmod(`${bin}/${t}`, 0o755);
  }
  Deno.env.set("PATH", `${bin}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`); // restored by fakePathTest
  const run: RunFn = (argv, o = {}) => {
    const name = argv[0].slice(argv[0].lastIndexOf("/") + 1);
    if (!TOOLS.includes(name)) return Promise.reject(new Error(`test runner: ${name} isn't faked`));
    return runCli(argv, { ...o, binary: `${bin}/${name}` });
  };
  return { run, state };
}

async function py(code: string, input: unknown, home: string): Promise<any> {
  const r = await runEnv(
    "python3",
    ["-c", `import sys, json\nsys.path.insert(0, ${JSON.stringify(ROOT)})\n${code}`],
    { PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin", HOME: home },
    home,
    JSON.stringify(input),
  );
  if (r.code !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

// ---------------- pure parts, against Python ----------------

fakePathTest("storeview: ts, rank, ptr_name, ptr_matches_target, recipe_names match Python", async () => {
  const home = await tempHome();
  const times = [
    "2026-12-05T10:00:00Z",
    "2026-12-05T10:00:00+00:00",
    "2026-12-05T10:00:00",
    "2026-12-05T10:00:00.123456+05:30",
    "2026-12-05 10:00",
    "2026-12-05",
    "2026-02-30T00:00:00Z",
    "nope",
    null,
    "2026-12-05T10:00:00-08:00",
  ];
  const ptrs = [
    [{ store: "env", loc: "p-12345678:.env:EXAMPLE_API_KEY", scope: { project: "p-12345678" } }, "env", {
      project: "p-12345678",
    }],
    [{ store: "gh-secret", loc: "me/app:X", name: "X", scope: { repo: "me/app" } }, "gh-secret", { repo: "me/app" }],
    [{ store: "gh-secret", loc: "me/app:X", scope: { repo: "me/app" } }, "gh-secret", { repo: "other/app" }],
    [{ store: "gh-secret", loc: "me/app:X", scope: {} }, "gh-secret", { repo: "other/app", _root: "/x" }],
    [{ store: "fly", loc: "Y" }, "fly", { app: "a" }],
    [{ store: "fly", loc: "Y" }, "vercel", {}],
  ];
  const recipes = { a: { envVar: "A_KEY", envAliases: ["A_TOKEN", 3] }, b: {} };
  const want = await py(
    `from kgstores import stores as H
d = json.load(sys.stdin)
ts = [H.ts(t) for t in d["times"]]
print(json.dumps({"ts": [t.timestamp() * 1000 if t else None for t in ts],
  "rank": [H.rank(c) for c in d["certs"]], "confirmed": [H.confirmed(c) for c in d["certs"]],
  "name": [H.ptr_name(p) for p, _, _ in d["ptrs"]], "match": [H.ptr_matches_target(p, s, o) for p, s, o in d["ptrs"]],
  "recipes": [sorted(H.recipe_names(d["recipes"], s)) for s in ("a", "b", "c")]}))`,
    { times, certs: [...SV.CERTAINTY, "mask", null], ptrs, recipes },
    home,
  );
  assertEquals({
    ts: times.map((t) => SV.ts(t)),
    rank: [...SV.CERTAINTY, "mask", null].map(SV.rank),
    confirmed: [...SV.CERTAINTY, "mask", null].map(SV.confirmed),
    name: ptrs.map(([p]) => SV.ptrName(p as any)),
    match: ptrs.map(([p, s, o]) => SV.ptrMatchesTarget(p as any, s as string, o as any)),
    recipes: ["a", "b", "c"].map((s) => [...SV.recipeNames(recipes, s)].sort()),
  }, want);
});

/** A store for certainty() tests: lists rows, reads values only when listBy = "value". */
function fakeStore(listBy: any, o: { values?: Record<string, string>; digestVerified?: boolean } = {}): Store {
  class F extends Store {
    static override storeName = "fake";
    static override caps = new Caps({ write_only: true });
    static override listBy = listBy;
    static override digestVerified = o.digestVerified ?? false;
    override heldSecret(row: HeldRow): Promise<Secret> {
      const v = o.values?.[row.name];
      return v === undefined ? Promise.reject(new NotSupported()) : Promise.resolve(new Secret(v));
    }
    override async digest(s: Secret): Promise<string> {
      return (await s.sha256()).toUpperCase();
    }
  }
  return new F({});
}

fakePathTest("storeview: certainty matches Python (value, digest, delivery, name+date, none)", async () => {
  const home = await tempHome();
  const sha = await new Secret(KEY).sha256();
  const sha2 = await new Secret(KEY2).sha256();
  const created = "2026-12-05T10:00:00+00:00";
  const entry = { id: sha.slice(0, 12), sha256: sha, createdAt: created, pointers: [{ at: "2026-12-05T11:00:00Z" }] };
  const cases: any[] = [
    // [listBy, digestVerified, row, ptr, known (secret_of returns the key?)]
    ["value", false, { name: "A" }, null, true],
    ["value", false, { name: "B" }, null, true],
    ["value", false, { name: "C", updated: "2026-12-05T10:05:00Z" }, null, true], // unreadable -> falls through
    ["digest", true, { name: "D", digest: sha.toUpperCase() }, null, true],
    ["digest", true, { name: "D", digest: sha2 }, null, true],
    ["digest", false, { name: "D", digest: sha }, null, true],
    ["digest", true, { name: "D", digest: sha, updated: "2026-12-05T10:01:00Z" }, null, false],
    ["date", false, { name: "E", updated: "2026-12-05T10:01:59Z" }, { at: "2026-12-05T10:00:00Z" }, true],
    ["date", false, { name: "E", updated: "2026-12-05T10:02:01Z" }, { at: "2026-12-05T10:00:00Z" }, true],
    ["date", false, { name: "E" }, { at: "2026-12-05T10:00:00Z" }, true],
    ["date", false, { name: "E", updated: "2026-12-05T10:09:59Z" }, null, true],
    ["date", false, { name: "E", updated: "2026-12-05T11:09:00Z" }, null, true],
    ["date", false, { name: "E", updated: "2026-12-05T10:30:00Z" }, null, true],
    ["name", false, { name: "F" }, null, true],
    ["name", false, { name: "F", updated: "garbage" }, null, true],
  ];
  const values = { A: KEY, B: KEY2 };
  const want = await py(
    `from kgstores import stores as H
from kgstores.base import Secret, NotSupported
d = json.load(sys.stdin)
out = []
for lb, dv, row, ptr, known in d["cases"]:
    class F:
        list_by = lb
        digest_verified = dv
        def held_secret(self, row):
            v = d["values"].get(row["name"])
            if v is None:
                raise NotSupported()
            return Secret(v)
        def digest(self, s):
            return s.sha256().upper()
    out.append(H.certainty(F(), row, d["entry"], ptr, (lambda e: Secret(d["key"])) if known else (lambda e: None)))
print(json.dumps(out))`,
    { cases, values, entry, key: KEY },
    home,
  );
  const got = [];
  for (const [lb, dv, row, ptr, known] of cases) {
    got.push(
      await SV.certainty(
        fakeStore(lb, { values, digestVerified: dv }),
        row,
        entry,
        ptr,
        (_e) => Promise.resolve(known ? new Secret(KEY) : null),
      ),
    );
  }
  assertEquals(got, want);
});

/** A repo with every kind of marker Python's project.scan / stores.detect know about. */
async function markerRepo(root: string) {
  const w = (p: string, t: string) =>
    Deno.mkdir(`${root}/${p}`.replace(/\/[^/]*$/, ""), { recursive: true }).then(() =>
      Deno.writeTextFile(`${root}/${p}`, t)
    );
  await w(".env", "EXAMPLE_API_KEY=x\nPORT=3000\nexport OTHER_TOKEN='y'\n");
  await w(".env.tpl", "OPENAI_API_KEY=op://Private/openai/credential\n");
  await w("src/app.ts", "const k = process.env.STRIPE_SECRET; const h = import.meta.env.VITE_HOST;\n");
  await w("srv/main.py", "import os\nos.environ['RESEND_API_KEY']\nos.getenv('DB_URL')\n");
  await w("node_modules/x/index.js", "process.env.IGNORED_KEY\n");
  await w(".hidden/x.js", "process.env.HIDDEN_KEY\n");
  await w(
    ".github/workflows/ci.yml",
    "jobs:\n  deploy:\n    environment: production\n    steps:\n      - run: x\n        env:\n          K: ${{ secrets.DEPLOY_TOKEN }}\n          J: ${{ secrets.GITHUB_TOKEN }}\n",
  );
  await w(
    ".github/workflows/b.yaml",
    "jobs:\n  t:\n    environment:\n      name: staging\n    steps: [{env: {A: '${{ secrets.OTHER_KEY }}'}}]\n",
  );
  await w(".github/dependabot.yml", "registries:\n  npm:\n    token: ${{ secrets.NPM_REG_TOKEN }}\n");
  await w("fly.toml", "app = 'my-fly-app'\n");
  await w("wrangler.toml", 'name = "my-worker"\n');
  await w(".vercel/project.json", JSON.stringify({ projectName: "my-vercel" }));
  await w("doppler.yaml", "setup:\n  - project: dp\n    config: dev\n");
  await w(".infisical.json", JSON.stringify({ workspaceId: "ws-123", defaultEnvironment: "dev" }));
  await w("supabase/config.toml", "[api]\n");
  await w("supabase/.temp/project-ref", "abcdefghijklmnopqrst\n");
  await w("firebase.json", "{}");
  await w(".firebaserc", '{\n  // c\n  "projects": {"default": "fb-proj"}\n}');
  await w("netlify.toml", "[build]\n");
  await w("render.yaml", "services: []\n");
  await w("railway.json", "{}");
  await w(
    "docker-compose.yml",
    "services:\n  web:\n    env_file:\n      - .env\n      - ./config/app.env\n      - ../up.env\n",
  );
  await w("serverless.yml", "x: ${ssm:/my/param}\ny: '{{resolve:secretsmanager:my-secret}}'\n");
  await gitIn(root, "init", "-q");
  await gitIn(root, "remote", "add", "origin", "git@github.com:me/app.git");
}

fakePathTest("projectscan + detect: same as Python project.scan and stores.detect on a fixture repo", async () => {
  const home = await tempHome();
  const root = `${home}/repo`;
  await Deno.mkdir(root);
  await markerRepo(root);
  const want = await py(
    `from kgstores import project as P, stores as H
root = json.load(sys.stdin)
sc = P.scan(root)
print(json.dumps({"scan": {k: v for k, v in sc.items() if k != "start"}, "detect": H.detect(root, sc),
  "table": H.detect_table(root), "github": H.detect_github(root, "me/app"), "misc": H.detect_misc(root),
  "repo": P.github_repo(root)}))`,
    root,
    home,
  );
  const sc = await P.scan(root);
  const got = {
    scan: sc,
    detect: await SV.detect(root, sc),
    table: await SV.detectTable(root),
    github: await SV.detectGithub(root, "me/app"),
    misc: await SV.detectMisc(root),
    repo: await P.githubRepo(root),
  };
  // Python's scan resolves the root; compare the store tables row by row for a readable failure
  assertEquals(got.table.map((r) => r.store), want.table.map((r: any) => r.store), "detect_table stores");
  assertEquals(got, want);
  assert(got.detect.length >= 15 && got.table.length >= 6 && got.github.length === 4 && got.repo === "me/app");
  assertEquals(P.envFileNames("A=1\n#B=2\nexport C='op://x'\n"), [["A", "C"], true]);
});

// ---------------- the Flow-backed parts (WhereCliTest) ----------------

interface World {
  home: string;
  kr: string;
  fakehome: string;
  proj: string;
  fl: Flow;
  r: any;
  ledgerPath: string;
}

/** Flow.get: every new key also gets a Keychain copy (the default, as in the Python build). */
async function getWithBackup(fl: Flow, site: string, o: Parameters<Flow["get"]>[1]) {
  return await fl.get(site, o);
}

async function world(): Promise<World> {
  const home = await tempHome();
  const kr = `${home}/.keyrack`;
  const fakehome = `${home}/h`;
  const proj = `${home}/proj`;
  await Deno.mkdir(kr, { recursive: true });
  await Deno.mkdir(fakehome);
  await Deno.mkdir(proj);
  const { run } = await makeFakes(home);
  const ledgerPath = `${kr}/ledger.json`;
  const fl = new Flow(kr, { cfg: await Config.load(kr), ledger: new Ledger(ledgerPath), env: {}, runner: run });
  const r = await getWithBackup(fl, "example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${proj}/.env`,
    to: "env,gh-secret:repo=me/app",
    mint: () => Promise.resolve({ key: KEY }),
    label: "svc-a",
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  return { home, kr, fakehome, proj, fl, r, ledgerPath };
}

const opts = (w: World, o: Record<string, any> = {}) => ({
  home: w.fakehome,
  git: false,
  extra: [w.proj],
  cwd: w.proj,
  ...o,
});

async function entry(w: World, ref: string) {
  const [e, prob] = W.resolve(await w.fl.ledger.load(), ref);
  assert(e, String(prob));
  return e!;
}

fakePathTest("where: one key, JSON and text (live checks, scan, fingerprint)", async () => {
  const w = await world();
  const e = await entry(w, "svc-a");
  const d = await W.whereKey(w.fl, e, opts(w));
  assertEquals(d.schema, "keyrack.where/2");
  const by: Record<string, any> = Object.fromEntries(d.places.map((p: any) => [p.store, p]));
  assertEquals(by.env.certainty, "fingerprint"); // read back live and hashed
  assertEquals(by["gh-secret"].certainty, "delivery");
  assertEquals(by[w.fl.cfg.recovery()!].certainty, "fingerprint");
  assert(d.places.every((p: any) => !("pointer" in p)));
  const hits = d.scan.hits.filter((h: any) => h.path.endsWith("/.env"));
  assertEquals(hits[0].var, "EXAMPLE_API_KEY");
  assert(d.fingerprint);
  const out = JSON.stringify(d);
  assertClean(out);
  const text = W.textKey(d).join("\n");
  assert(text.includes("[fingerprint]") && text.includes("found"), text);
  assertClean(text);
  // an id prefix resolves to the same key
  assertEquals((await entry(w, w.r.key_id.slice(0, 6))).id, e.id);
});

fakePathTest("where: a changed copy is 'holds a different value now'", async () => {
  const w = await world();
  await Deno.writeTextFile(`${w.proj}/.env`, `EXAMPLE_API_KEY=${KEY2}\n`);
  const d = await W.whereKey(w.fl, await entry(w, "svc-a"), opts(w, { scan: false }));
  const env = d.places.find((p: any) => p.store === "env");
  assertEquals([env.certainty, env.note], ["none", "holds a different value now"]);
  assert(!("scan" in d));
  assertClean(JSON.stringify(d));
});

fakePathTest("where: unknown and ambiguous references", async () => {
  const w = await world();
  const [e, prob, hits] = W.resolve(await w.fl.ledger.load(), "nope-label");
  assertEquals([e, hits.length], [null, 0]);
  assertEquals(prob, "no key 'nope-label' in the ledger (an id, a unique id prefix, or a label: keyrack list)");
  await w.fl.importKey("example", new Secret(KEY2), { varName: "EXAMPLE_API_KEY" });
  const id2 = (await new Secret(KEY2).sha256()).slice(0, 12);
  await w.fl.ledger.update(id2, (x) => {
    x.label = "svc-a";
  });
  const [e2, prob2, hits2] = W.resolve(await w.fl.ledger.load(), "svc-a");
  assertEquals([e2, hits2.length], [null, 2]);
  assertEquals(prob2, "2 keys are labelled svc-a; give the key id (keyrack list --label svc-a)");
  // the Python resolve on the same entries agrees
  const want = await py(
    `from kgstores import where as W
d = json.load(sys.stdin)
out = []
for ref in d["refs"]:
    e, prob, hits = W.resolve(d["entries"], ref)
    out.append([e["id"] if e else None, prob, [h["id"] for h in hits]])
print(json.dumps(out))`,
    { entries: await w.fl.ledger.load(), refs: ["svc-a", "nope", id2, id2.slice(0, 4), "abcd", w.r.key_id] },
    w.home,
  );
  const entries = await w.fl.ledger.load();
  assertEquals(
    ["svc-a", "nope", id2, id2.slice(0, 4), "abcd", w.r.key_id].map((ref) => {
      const [x, p, hs] = W.resolve(entries, ref);
      return [x ? x.id : null, p, hs.map((h) => h.id)];
    }),
    want,
  );
});

fakePathTest("where --repo: names -> stores -> ledger keys, plus scan hits; text", async () => {
  const w = await world();
  await Deno.writeTextFile(`${w.proj}/main.py`, "import os\nos.environ['EXAMPLE_API_KEY']\n");
  const d = await W.whereRepo(w.fl, w.proj, opts(w));
  const items = d.names.EXAMPLE_API_KEY;
  assert(
    items.some((i: any) => i.key_id === w.r.key_id && i.certainty === "fingerprint"),
    JSON.stringify(items),
  );
  assert(d.needed.includes("EXAMPLE_API_KEY"));
  assertClean(JSON.stringify(d));
  const text = W.textRepo(d).join("\n");
  assert(text.includes("EXAMPLE_API_KEY"));
  assertClean(text);
});

fakePathTest("where: backfill adds missing fingerprints (counts only)", async () => {
  const w = await world();
  await w.fl.ledger.update(w.r.key_id, (x) => {
    delete x.fingerprint;
  });
  assertEquals(await W.backfill(w.fl), { done: 1, skipped: 0, failed: 0 });
  const e = await w.fl.ledger.get(w.r.key_id);
  assertEquals(e!.fingerprint, await FP.storeFor(w.kr).fingerprint(KEY));
  assert(!(await Deno.readTextFile(w.ledgerPath)).includes(KEY));
});

fakePathTest("where: the ledger holds no paths and no value after where", async () => {
  const w = await world();
  await W.whereKey(w.fl, await entry(w, "svc-a"), opts(w));
  await W.whereRepo(w.fl, w.proj, opts(w));
  const text = await Deno.readTextFile(w.ledgerPath);
  assert(!text.includes(w.proj) && !text.includes(KEY));
});

fakePathTest("where: text helpers (summary, text_scan) match Python on the same report", async () => {
  const home = await tempHome();
  const r = {
    key_id: "abcdef012345",
    label: null,
    site: "example",
    status: "active",
    hint: null,
    places: [
      { store: "env", where: ".env (proj)", certainty: "fingerprint", checked: true },
      { store: "gh-secret", where: null, certainty: "name+date", checked: false, note: "n" },
      { store: "fly", certainty: "none", error: "boom", source: "listing" },
    ],
    pending: [{ op: "store", store: "op", error: null }],
    scan: {
      hits: [{ path: "/p/.env", line: 2, var: "A", key_id: "abcdef012345", kind: "repo" }],
      unreadable: [{ path: "/x", error: S_UNREADABLE, why: "w" }],
      findings: [{ finding: "key in shell history", path: "/h", line: 1, key_id: "abcdef012345", advice: "a" }],
      files: 3,
    },
  };
  const repo = {
    root: "/p",
    stores: [{ store: "fly", state: "listed", count: 2, why: "fly.toml" }, { store: "x", next: "do", error: "e" }],
    names: {
      A: [{ store: "fly", target: "app=a", key_id: "abcdef012345", site: "s", certainty: "delivery" }],
      B: [],
      C: [{ store: "file", path: "/p/.env", line: 1, key_id: null, certainty: "none" }],
    },
    scan: null,
  };
  const want = await py(
    `from kgstores import where as W
d = json.load(sys.stdin)
print(json.dumps([W.text_key(d["r"]), W.text_repo(d["repo"]), W.summary(d["r"]["places"])]))`,
    { r, repo },
    home,
  );
  assertEquals([W.textKey(r), W.textRepo(repo), W.summary(r.places)], want);
});

const S_UNREADABLE = "couldn't read: grant access";

// tests/test_stores.py WhereRepoTest: storeview.whereRepo straight (no scan): env by fingerprint, fly by delivery,
// a key the ledger doesn't know is an unknown copy.
fakePathTest("storeview.whereRepo: env fingerprint, fly delivery, unknown copy", async () => {
  const home = await tempHome();
  const kr = `${home}/.keyrack`, root = `${home}/repo`;
  await Deno.mkdir(kr);
  await Deno.mkdir(root);
  await Deno.writeTextFile(`${root}/app.js`, "process.env.EXAMPLE_API_KEY; process.env.UNKNOWN_SERVICE_KEY\n");
  await Deno.writeTextFile(`${root}/fly.toml`, 'app = "app1"\n');
  await Deno.writeTextFile(`${root}/.env`, `EXAMPLE_API_KEY=${KEY}\nUNKNOWN_SERVICE_KEY=zzzzzzzzzzzzzzzzzzzz1\n`);
  const { run } = await makeFakes(home);
  const fl = new Flow(kr, {
    cfg: await Config.load(kr),
    ledger: new Ledger(`${kr}/ledger.json`),
    env: {},
    runner: run,
  });
  const r = await getWithBackup(fl, "example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${root}/.env`,
    to: "env,fly:app=app1",
    mint: () => Promise.resolve({ key: KEY }),
    label: "l",
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  const cx = new SV.Ctx(fl, await fl.ledger.load());
  const out = await SV.whereRepo(cx, root, { example: { envVar: "EXAMPLE_API_KEY" } }, null, "");
  const by: Record<string, any> = Object.fromEntries(out.names.EXAMPLE_API_KEY.map((i: any) => [i.store, i]));
  assertEquals([by.env.certainty, by.env.key_id], ["fingerprint", r.key_id]);
  assertEquals(by.fly.certainty, "delivery");
  const unk = out.names.UNKNOWN_SERVICE_KEY;
  assertEquals(unk[0].certainty, "none");
  assert(!("key_id" in unk[0]));
  assertEquals(out.needed, ["EXAMPLE_API_KEY", "UNKNOWN_SERVICE_KEY"]);
  assertEquals(out.stores.map((s: any) => [s.store, s.state]), [["fly", "listed"], ["env", "listed"]]);
  assertClean(JSON.stringify(out));
});

// tests/test_cli_stores.py test_where_shows_pointers_not_values: a failed delivery shows as pending, values never.
fakePathTest("where: pending deliveries and store descriptions in the text, no values", async () => {
  const home = await tempHome();
  const kr = `${home}/.keyrack`, proj = `${home}/proj`;
  await Deno.mkdir(kr);
  await Deno.mkdir(proj);
  const { run, state } = await makeFakes(home);
  const fl = new Flow(kr, {
    cfg: await Config.load(kr),
    ledger: new Ledger(`${kr}/ledger.json`),
    env: {},
    runner: run,
  });
  await Deno.writeTextFile(`${state}/scenario.json`, JSON.stringify({ op: { mode: "locked", match: "item create" } }));
  const r = await getWithBackup(fl, "example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${proj}/.env`,
    to: "env,op",
    mint: () => Promise.resolve({ key: KEY }),
    label: "l",
  });
  await Deno.writeTextFile(`${state}/scenario.json`, "{}");
  const [e] = W.resolve(await fl.ledger.load(), r.key_id.slice(0, 6));
  const d = await W.whereKey(fl, e!, { scan: false, cwd: proj });
  const text = W.textKey(d).join("\n");
  assert(text.includes(".env: EXAMPLE_API_KEY"), text);
  assert(text.includes("pending store -> op"), text);
  assertEquals(d.places.filter((p: any) => p.source === "ledger").length, 2);
  assertClean(text, JSON.stringify(d));
});
