// Core pieces: old-name compat, config loading, the fs guard (and that nothing else touches the disk),
// zero dependencies, and generated files being up to date.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import { dataHome, env, projectFile, schemaIs } from "../../src/core/compat.ts";
import { canonicalStore, Config, ConfigError, parseTo, plan } from "../../src/core/config.ts";
import { dumps } from "../../src/core/pyjson.ts";
import { build, TARGETS } from "../../tools/build_extension.ts";

const REPLAY_NAMES = TARGETS.find(([src]) => src === "src/extension/replay.ts")![2];
import { generated } from "../../tools/compile.ts";
import * as ledger from "../../src/core/ledger.ts";

allowTestRoots();

Deno.test("compat: env() reads KEYSTAND_ first, then KEYRACK_, then KEYGAL_, then the default", () => {
  const e: Record<string, string> = {
    KEYSTAND_A: "s",
    KEYRACK_A: "r",
    KEYGAL_A: "g", // all three: KEYSTAND_ wins
    KEYRACK_B: "r",
    KEYGAL_B: "g", // KEYRACK_ wins over KEYGAL_
    KEYGAL_C: "g", // only the old name
    KEYSTAND_E: "", // an empty value still counts as set
    KEYRACK_E: "r",
  };
  const get = (k: string) => e[k];
  assertEquals(env("A", undefined, get), "s");
  assertEquals(env("B", undefined, get), "r");
  assertEquals(env("C", undefined, get), "g");
  assertEquals(env("D", "dflt", get), "dflt");
  assertEquals(env("D", undefined, get), undefined);
  assertEquals(env("E", undefined, get), "");
});

Deno.test("compat: KEYRACK_ wins over KEYGAL_; data dir and project file fall back to the old names; old schemas", async () => {
  const e: Record<string, string> = { KEYGAL_DEV: "1", KEYRACK_PROFILE: "a", KEYGAL_PROFILE: "b" };
  assertEquals(env("DEV", undefined, (k) => e[k]), "1");
  assertEquals(env("PROFILE", undefined, (k) => e[k]), "a");
  assertEquals(env("NOPE", "d", (k) => e[k]), "d");
  const h = await tempHome();
  assertEquals(await dataHome(h), `${h}/.keystand`);
  await Deno.mkdir(`${h}/.keygal`);
  assertEquals(await dataHome(h), `${h}/.keygal`);
  await Deno.mkdir(`${h}/.keyrack`);
  assertEquals(await dataHome(h), `${h}/.keystand`); // moved (compat_test.ts has the details)
  await Deno.writeTextFile(`${h}/.keygal.json`, "{}");
  assertEquals(await projectFile(h), `${h}/.keygal.json`);
  await Deno.writeTextFile(`${h}/.keyrack.json`, "{}");
  assertEquals(await projectFile(h), `${h}/.keyrack.json`);
  await Deno.writeTextFile(`${h}/.keystand.json`, "{}");
  assertEquals(await projectFile(h), `${h}/.keystand.json`);
  assert(schemaIs("keygal.sites/1", "keystand.sites/1") && !schemaIs("other.sites/1", "keystand.sites/1"));
});

Deno.test("config: a missing salt is created and saved 0600 (as Python does); sinks read as stores; both is an error", async () => {
  const h = `${await tempHome()}/.keyrack`;
  await Deno.mkdir(h);
  await Deno.writeTextFile(`${h}/config.json`, JSON.stringify({ version: 1, sinks: { op: { vault: "W" } } }));
  const c = await Config.load(h);
  assertEquals(c.salt.length, 32);
  assertEquals(c.data.stores, { op: { vault: "W" } });
  const saved = JSON.parse(await Deno.readTextFile(`${h}/config.json`));
  assertEquals(saved.install_salt, c.salt);
  assertEquals((await Deno.stat(`${h}/config.json`)).mode! & 0o777, 0o600);
  assertEquals(await Deno.readTextFile(`${h}/config.json`), dumps(saved, { indent: 2 }) + "\n");
  await Deno.writeTextFile(`${h}/config.json`, JSON.stringify({ install_salt: "x".repeat(16), sinks: {}, stores: {} }));
  await assertRejects(() => Config.load(h), "not both");
  await Deno.writeTextFile(`${h}/config.json`, "[1]");
  await assertRejects(() => Config.load(h), "JSON object");
  assert(ConfigError.prototype instanceof Error);
  const pid = await new Config(h, { install_salt: "s".repeat(16) }).projectId(ROOT);
  assert(/^p-[0-9a-f]{8}$/.test(pid));
});

Deno.test("config: --to 1password / Bitwarden are the op / bw stores (both builds), in --to and config lists", () => {
  assertEquals(parseTo("1password:vault=Work,Bitwarden,1Password"), [["op", { vault: "W" + "ork" }], ["bw", {}], [
    "op",
    {},
  ]]);
  assertEquals(canonicalStore("onepassword"), "op");
  assertEquals(canonicalStore("env"), "env");
  const c = new Config("/nonexistent", { install_salt: "s".repeat(16) });
  assertEquals(plan(c, "x", { to: "1Password" }).targets.map((t) => t[0]).at(-1), "op");
  assertEquals(plan(c, "x", { to: "bitwarden" }).targets.map((t) => t[0]).at(-1), "bw");
});

Deno.test("fs guard: refuses paths outside the allowed roots, including via ..", async () => {
  fs.resetForTests();
  const h = await tempHome();
  fs.allow(`${h}/.keyrack`);
  await Deno.mkdir(`${h}/.keyrack`);
  await Deno.writeTextFile(`${h}/.keyrack/a.json`, "{}");
  await Deno.writeTextFile(`${h}/secret.txt`, "x");
  assertEquals(await fs.readText(`${h}/.keyrack/a.json`), "{}");
  await assertRejects(() => fs.readText(`${h}/secret.txt`), "refusing");
  await assertRejects(() => fs.readText(`${h}/.keyrack/../secret.txt`), "refusing");
  await assertRejects(() => fs.writeText("/etc/keyrack-test", "x"), "refusing");
  await assertRejects(() => fs.exists("/etc/hosts"), "refusing");
  allowTestRoots();
});

async function* srcFiles(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory) yield* srcFiles(p);
    else if (p.endsWith(".ts")) yield p;
  }
}

// Phase 2: processes and sockets only where the plan puts them: the helper (server, feed pull, check, recovery-store
// read), the CLI's helper client and the dry-run's recovery-store readiness probe. Everything else stays pure.
const NET_OK = [
  "/src/helper/server.ts",
  "/src/helper/feedpull.ts",
  "/src/helper/check.ts",
  "/src/helper/recovery.ts",
  "/src/cli/next.ts",
  "/src/cli/dryrun.ts",
  "/src/core/telemetry.ts", // the one anonymous-telemetry POST (docs/telemetry.md; its host is baked, CLI only)
];

Deno.test("only src/core/fs.ts touches the file system; only the helper and its client spawn or connect", async () => {
  const FS =
    /Deno\.(readTextFile|readFile|writeTextFile|writeFile|open|create|mkdir|remove|rename|readDir|stat|lstat|chmod|realPath|makeTemp|copyFile|symlink|truncate)\b/;
  const NET = /Deno\.(Command|run|connect|listen|serve)\b|\bfetch\(|WebSocket/;
  for await (const f of srcFiles(`${ROOT}/src`)) {
    const text = await Deno.readTextFile(f);
    if (!f.endsWith("/src/core/fs.ts")) assert(!FS.test(text), `${f} uses the file system directly`);
    // Phase 4: the helper's stores, where/scan, rotate and API mints spawn CLIs or call REST APIs
    const helperSide = f.includes("/src/helper/");
    if (!helperSide && !NET_OK.some((ok) => f.endsWith(ok))) assert(!NET.test(text), `${f} spawns or connects`);
  }
});

Deno.test("zero dependencies: no imports map, no lockfile, every import is relative", async () => {
  const cfg = JSON.parse(await Deno.readTextFile(`${ROOT}/deno.json`));
  assert(!("imports" in cfg) && !("importMap" in cfg) && cfg.lock === false);
  await assertRejects(() => Deno.stat(`${ROOT}/deno.lock`));
  const IMPORT = /^\s*(?:import|export)[^"']*from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;
  for (const dir of ["src", "tests/deno", "tools"]) {
    for await (const f of srcFiles(`${ROOT}/${dir}`)) {
      for (const m of (await Deno.readTextFile(f)).matchAll(IMPORT)) {
        const spec = m[1] ?? m[2];
        // node:sqlite is part of Deno itself (the Phase 4 ledger database; plan §8.2), not a dependency
        assert(
          spec.startsWith("./") || spec.startsWith("../") || spec === "node:sqlite",
          `${f}: non-relative import ${spec}`,
        );
      }
    }
  }
});

Deno.test("generated files are up to date (extension/snapshot.js, src/generated/*)", async () => {
  assertEquals(
    await Deno.readTextFile(`${ROOT}/extension/snapshot.js`),
    await build("src/extension/snapshot.ts", ["snapshotPage"]),
    "run deno task build",
  );
  assertEquals(
    await Deno.readTextFile(`${ROOT}/extension/replay.js`),
    await build("src/extension/replay.ts", REPLAY_NAMES, "KR6"),
    "run deno task build",
  );
  const g = generated("phase4-cli"); // tools/compile.ts builds the helper first, then the CLI (whose info stays)
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/build_info.ts`), g.buildInfo, "run deno task compile");
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/notices.ts`), g.notices, "run deno task compile");
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/skill.ts`), g.skill, "run deno task compile");
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/sites.ts`), g.sites, "run deno task compile");
});

Deno.test("ledger: tags derivation, human formatting, and tag filtering", () => {
  const e1 = {
    id: "test1",
    site: "polar",
    origin: "created",
    source: "api",
  };
  const e2 = {
    id: "test2",
    site: "linear",
    origin: "created",
    history: [
      ["signin", "sso ok google"],
      ["terms accepted", "terms ok"],
    ],
  };
  const e3 = {
    id: "test3",
    site: "somewhere",
    origin: "imported",
  };

  const tags1 = ledger.tagsOf(e1);
  assertEquals(tags1.includes("autonomous"), true);
  assertEquals(ledger.humanTag("autonomous"), "api-created");

  const tags2 = ledger.tagsOf(e2);
  assertEquals(tags2.includes("sign_in"), true);
  assertEquals(tags2.includes("sso_google"), true);
  assertEquals(tags2.includes("accept_terms"), true);
  assertEquals(ledger.humanTag("accept_terms"), "terms accepted");
  assertEquals(ledger.humanTag("sso_google"), "google sso");

  // Filter testing
  const all = [e1, e2, e3];
  assertEquals(ledger.filterEntries(all, { tag: "autonomous" }).length, 1);
  assertEquals(ledger.filterEntries(all, { tag: "api-created" }).length, 1);
  assertEquals(ledger.filterEntries(all, { tag: "accept_terms" }).length, 1);
  assertEquals(ledger.filterEntries(all, { tag: "terms accepted" }).length, 1);
  assertEquals(ledger.filterEntries(all, { tag: "nonexistent" }).length, 0);
});
