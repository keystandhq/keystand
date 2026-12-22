// Core pieces: old-name compat, config loading, the fs guard (and that nothing else touches the disk),
// zero dependencies, and generated files being up to date.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import { dataHome, env, projectFile, schemaIs } from "../../src/core/compat.ts";
import { canonicalStore, Config, ConfigError, parseTo, plan } from "../../src/core/config.ts";
import { dumps } from "../../src/core/pyjson.ts";
import { build, INLINE, inline, TARGETS } from "../../tools/build_extension.ts";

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
  "/src/core/latest.ts", // "has this recipe changed?" before a get, tour or search (docs/telemetry.md)
  "/src/helper/server.ts",
  "/src/helper/feedpull.ts",
  "/src/helper/check.ts",
  "/src/helper/recovery.ts",
  "/src/cli/next.ts",
  "/src/cli/dryrun.ts",
  "/src/core/telemetry.ts", // the one anonymous-telemetry POST (docs/telemetry.md; its host is baked, CLI only)
  "/src/cli/setup.ts", // keystand setup opens the extension's page (`open`)
  "/src/cli/browser.ts", // keystand pair playwright pings Chrome through the Playwright runner
  "/src/core/self_update.ts", // keystand update: GETs one signed release from GitHub (CLI only)
];

Deno.test("only src/core/fs.ts touches the file system; only the helper and its client spawn or connect", async () => {
  const FS =
    /Deno\.(readTextFile|readFile|writeTextFile|writeFile|open|create|mkdir|remove|rename|readDir|stat|lstat|chmod|realPath|makeTemp|copyFile|symlink|truncate)\b/;
  const NET = /Deno\.(Command|run|connect|listen|serve)\b|\bfetch\(|WebSocket/;
  for await (const f of srcFiles(`${ROOT}/src`)) {
    const text = await Deno.readTextFile(f);
    // rows.ts reads the extension engine source; it runs in keystand-playwright, which has no sandboxed fs
    if (!f.endsWith("/src/core/fs.ts") && !f.endsWith("/src/playwright/rows.ts")) {
      assert(!FS.test(text), `${f} uses the file system directly`);
    }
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
          spec.startsWith("./") || spec.startsWith("../") || spec === "node:sqlite" ||
            // keystand-playwright is the one binary with a dependency compiled in (docs/browser-backend.md)
            (f.endsWith("/tools/pw_bin.ts") && /^npm:playwright-core@/.test(spec)) ||
            // and its Linux shim patches the node:fs that playwright-core sees (part of Deno itself)
            (f.endsWith("/tools/pw_linux.ts") && spec === "node:fs"),
          `${f}: non-relative import ${spec}`,
        );
      }
    }
  }
});

Deno.test("generated files are up to date (extension/snapshot.js, replay.js, signin.js's captcha copy, src/generated/*)", async () => {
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
  // the one CAPTCHA decision (src/core/captcha.ts), copied into signInPage
  for (const [src, dst, first, last] of INLINE) {
    const cur = await Deno.readTextFile(`${ROOT}/${dst}`);
    assertEquals(cur, await inline(cur, src, first, last), "run deno task build");
  }
  const g = generated("phase4-cli"); // tools/compile.ts builds the helper first, then the CLI (whose info stays)
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/build_info.ts`), g.buildInfo, "run deno task compile");
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/notices.ts`), g.notices, "run deno task compile");
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/skill.ts`), g.skill, "run deno task compile");
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/sites.ts`), g.sites, "run deno task compile");
});

Deno.test("ledger: tags come from the key's own history and source, never the site's name; display and filter", () => {
  const ev = (event: string, detail?: string) => ({ at: "2026-12-09T00:00:00+00:00", machine: "m", event, detail });
  const e1 = { id: "test1", site: "polar", origin: "created", source: "api" };
  const e2 = {
    id: "test2",
    site: "linear",
    origin: "created",
    history: [
      ev("minted"),
      ev("signin", "sso ok"),
      ev("consent accepted", "(basic identity) linear google"),
      ev("terms accepted", "linear https://linear.app/terms"),
      ev("mint approved by setting", "(trusted)"),
    ],
  };
  // a created key on a site that often uses SSO, with no sign-in in its history: no sign-in tags
  const e3 = { id: "test3", site: "linear", origin: "created" };
  // a stopped sign-in signed nobody in; malformed events and explicit junk tags are ignored
  const e4 = {
    id: "test4",
    site: "x",
    tags: ["pinned", "Bad Tag", 7, "x".repeat(40)],
    history: [ev("signin", "email-code stopped (captcha)"), ["signin", "sso ok"], null],
  };

  assertEquals(ledger.tagsOf(e1), ["autonomous"]);
  assertEquals(ledger.humanTag("autonomous"), "api-created");
  assertEquals(ledger.tagsOf(e2), ["accept_terms", "auto_approved", "basic_consent", "sign_in", "sso", "sso_google"]);
  assertEquals(ledger.tagsOf(e3), []);
  assertEquals(ledger.tagsOf(e4), ["pinned"]);
  assertEquals(ledger.tagsOf({ history: [ev("signin", "email-code ok")] }), ["email_code", "sign_in"]);
  assertEquals(ledger.humanTag("accept_terms"), "terms accepted");
  assertEquals(ledger.humanTag("sso_google"), "google sso");
  assertEquals(ledger.humanTag("some_tag"), "some tag");
  // the text list says the sign-in once (the Windows run: "signed in, provider sign-in, google sso")
  assertEquals(
    ledger.historyText(ledger.tagsOf(e2)),
    "signed in with Google; terms accepted; approved by your settings",
  );
  assertEquals(ledger.historyText(["email_code", "sign_in"]), "signed in with an email code");
  assertEquals(ledger.historyText(["autonomous", "pinned"]), "api-created; pinned");
  assertEquals(
    ledger.historyText(["broad_consent", "sso", "sign_in"]),
    "signed in with a provider; broad consent accepted",
  );

  const all = [e1, e2, e3, e4];
  const ids = (tag: string) => ledger.filterEntries(all, { tag }).map((e) => e.id);
  assertEquals(ids("autonomous"), ["test1"]);
  assertEquals(ids("api-created"), ["test1"]);
  assertEquals(ids("accept_terms"), ["test2"]);
  assertEquals(ids("terms accepted"), ["test2"]);
  assertEquals(ids("sign_in"), ["test2"]);
  assertEquals(ids("nonexistent"), []);
  // a view only: the rows are not changed (the ledger stores no derived tags)
  assertEquals("tags" in e2, false);
  const listed = ledger.listJson(all).keys as Record<string, unknown>[];
  assertEquals(listed.find((k) => k.id === "test3")!.tags, undefined);
  assertEquals(listed.find((k) => k.id === "test1")!.displayTags, ["api-created"]);
});
