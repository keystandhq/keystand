// Differential tests: the same inputs through the Python build (tests/deno/py_oracle.py, ./keyrack) and this
// build; the JSON outputs must be equal. Intentional differences are listed in tests/deno/DIFFERENCES.md and
// asserted in differences_test.ts, so a new difference fails here.
import { assert, assertEquals } from "./_assert.ts";
import {
  allowTestRoots,
  FIX,
  listJson,
  oracle,
  PY_SCRIPT,
  pyCli,
  readJson,
  ROOT,
  tempHome,
  tsCli,
} from "./_helpers.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import * as S from "../../src/core/siteprofiles.ts";
import * as P from "../../src/core/perms.ts";
import { checkProject, Config, ConfigError, plan } from "../../src/core/config.ts";

allowTestRoots();
type Obj = Record<string, any>;

const KEY = "sk_" + "a1b2".repeat(8); // built at runtime: no key-shaped string in the source
const DOTTED = "0123456789abcdef0123456789abcdef".slice(0, 32) + "." + "Zz9".repeat(4);

async function corpus(): Promise<[string | null, unknown][]> {
  const bases: Obj[] = [];
  for (const f of [...await listJson(`${ROOT}/recipes`), ...await listJson(`${FIX}/good`)]) {
    bases.push(await readJson(f));
  }
  const out: [string | null, unknown][] = [];
  const add = (r: unknown, site: string | null = null) => out.push([site, r]);
  const odd: unknown[] = [null, 5, 1.5, true, "x", "", [], {}, ["x"], [1], { a: 1 }];
  const strs = [
    "Delete key",
    "Revoke",
    "réset",
    "éditdelete",
    "Ñdelete",
    "No expiration",
    "never expires",
    "Unlimited",
    "no limitation",
    "user@example.com",
    "ü@exämple.de",
    "0f8fad5b-d9cb-469f-a165-70867728950e",
    "12345678",
    "١٢٣٤٥٦٧٨٩",
    KEY,
    DOTTED,
    "Create\nkey",
    "{label}",
    "{date+30}",
    "{date+0}",
    "{date+9999}",
    "{name}",
    "a".repeat(65),
    "https://x.example.com",
  ];
  const urls = [
    "http://app.example.com/keys",
    "https://user@app.example.com/",
    "https://@app.example.com/",
    "https://app.example.com:0/",
    "https://app.example.com:443/",
    "https://app.example.com:x/",
    "https://app.example.com:99999/",
    " https://app.example.com/",
    "https://app.exa\tmple.com/",
    "HTTPS://APP.EXAMPLE.COM/",
    "https://evil.com/",
    "https://example.com.evil.com/",
    "https://[::1]/",
    "https://app.example.com?x#y",
    "https:app.example.com",
    "//app.example.com/",
  ];
  for (const b of bases) {
    add(b);
    add(b, "wrong-name");
    for (const k of Object.keys(b)) {
      const { [k]: _, ...rest } = b;
      add(rest);
      for (const v of odd) add({ ...b, [k]: v });
    }
    add({ ...b, site: b.site + "\n" });
    add({ ...b, unknownTop: 1 });
    add({ ...b, domains: ["example.com", "github.io"] }, null);
    add({ ...b, domains: ["Example.com"] });
    add({ ...b, envVar: "PATH_KEY" });
    add({ ...b, envVar: "GITHUB_TOKEN" });
    add({ ...b, envAliases: [b.envVar] });
    add({ ...b, envAliases: ["A_KEY", "A_KEY"] });
    add({ ...b, perms: ["r2:read", "r2:read"] });
    add({ ...b, perms: ["R2"] });
    add({ ...b, expiry: { days: 0 } });
    add({ ...b, expiry: { days: 30, extra: 1 } });
    add({ ...b, loginCookie: "bad cookie" });
    add({ ...b, reauthPatterns: Array(11).fill("x") });
    add({ ...b, apiMint: "aws" });
    for (const u of urls) {
      add({ ...b, startUrl: u.replace("app.example.com", b.domains?.[0] ?? "example.com") });
      add({ ...b, check: { ...(b.check ?? {}), url: u } });
    }
    add({ ...b, check: { url: b.startUrl, value: "Token" } });
    add({ ...b, check: { url: b.startUrl, method: "PUT", body: "x" } });
    add({ ...b, check: { url: b.startUrl, value: "Bearer {key} {other}", header: "{h}" } });
    add({ ...b, revoke: { confirm: "Yes" } });
    add({ ...b, revoke: { rowButtonSelector: "td:last-child button, a" } });
    add({ ...b, revoke: { rowButtonSelector: 'button[data-id="abcdefghijklmnopqrstuvwxyz"]' } });
    add({ ...b, revoke: { rowButton: "X", rowText: "{label}-{last2}" } });
    add({ ...b, revoke: { rowButton: ["{x}"], menuItem: [], confirmButton: 5, nativeConfirm: 1 } });
    add({ ...b, account: { page: "https://evil.com/" } });
    add({ ...b, docs: ["http://x"] });
    add({ ...b, note: "see https://docs.example.com/0f8fad5b-d9cb-469f-a165-70867728950e" });
    add({ ...b, docs: ["https://docs.example.com/0f8fad5b-d9cb-469f-a165-70867728950e"] });
    add({ ...b, verified: { level: "docs-only", extra: 1 } });
    add({ ...b, learnedBy: "robot" });
    for (
      const si of [
        { sso: ["google", "github"] },
        { emailCode: { from: "example.com", since: 10 } },
        { sso: ["google"], emailCode: { from: "noreply" }, note: "x" },
        {},
        [],
        "google",
        { sso: [] },
        { sso: ["google", "google"] },
        { sso: ["apple"] },
        { sso: ["google", "github", "microsoft", "google"] },
        { sso: "google" },
        { emailCode: {} },
        { emailCode: { from: "" } },
        { emailCode: { from: "x".repeat(121) } },
        { emailCode: { from: "a", since: 0 } },
        { emailCode: { from: "a", since: 61 } },
        { emailCode: { from: "a", since: true } },
        { emailCode: { from: "a", want: "link" } },
        { sso: ["google"], password: "x" },
      ]
    ) add({ ...b, signIn: si });
    const steps: Obj[] = Array.isArray(b.steps) ? b.steps : [];
    steps.forEach((st, i) => {
      const withStep = (s: unknown) => ({ ...b, steps: steps.map((x, j) => (j === i ? s : x)) });
      for (const v of odd) add(withStep(v));
      add(withStep({ ...st, action: "hover" }));
      add(withStep({ ...st, url: "https://x" }));
      for (const k of Object.keys(st)) {
        const { [k]: _, ...rest } = st;
        add(withStep(rest));
        for (const v of odd) add(withStep({ ...st, [k]: v }));
      }
      for (const s of strs) {
        add(withStep({ ...st, text: s }));
        add(withStep({ ...st, text: [s, "ok"] }));
        add(withStep({ ...st, selector: s }));
        add(withStep({ ...st, value: s }));
        add(withStep({ ...st, option: s }));
        add(withStep({ ...st, note: s }));
      }
      for (
        const re of [
          "Create.*",
          "(?=x)",
          "(a)\\1",
          "a{2}",
          "(a+)+",
          "(?:a|b)*c",
          "\\pL",
          "[",
          "(?<n>x)",
          "\\d+ keys?",
          "x".repeat(101),
        ]
      ) {
        add(withStep({ ...st, textRe: re }));
      }
      for (const pk of ["first", "last", 0, 50, 51, -1, "2", true]) add(withStep({ ...st, pick: pk }));
      add(withStep({ ...st, expect: "" }));
      add(withStep({ ...st, mints: false }));
      add(withStep({ ...st, from: "response", urlPrefix: "https://evil.com/api" }));
      add(withStep({ ...st, from: "response", urlPrefix: (b.startUrl ?? "").replace(/\/[^/]*$/, "") }));
      add(withStep({ ...st, from: null }));
      add({ ...b, steps: [...steps, { action: "fill", selector: "#x", value: "{label}" }] });
      add({ ...b, steps: [...steps.slice(0, i), ...steps.slice(i + 1)] });
    });
  }
  return out;
}

Deno.test("lint: TS lint_v1 == Python lint_recipe over the fixtures, the repo and a mutation corpus", async () => {
  const c = await corpus();
  const py = await oracle<([string[], string[]] | { crash: string })[]>("lintobj", c);
  assert(c.length > 3000, `corpus too small: ${c.length}`);
  let diffs = 0, crashes = 0;
  const first: string[] = [];
  c.forEach(([site, r], i) => {
    const ts = lintV1(r, site);
    const p = py[i];
    if (!Array.isArray(p)) {
      // DIFFERENCES.md D1: Python raises on unhashable values (e.g. a list as `action`); TS reports errors instead.
      crashes++;
      assert(ts[0].length > 0, `TS passed an input the Python lint crashes on: ${JSON.stringify(r).slice(0, 200)}`);
      return;
    }
    if (JSON.stringify(ts) !== JSON.stringify(p)) {
      diffs++;
      if (first.length < 5) {
        first.push(`${JSON.stringify(r).slice(0, 300)}\n  ts: ${JSON.stringify(ts)}\n  py: ${JSON.stringify(py[i])}`);
      }
    }
  });
  assertEquals(diffs, 0, `${diffs}/${c.length} differ, e.g.\n${first.join("\n")}`);
  assert(crashes < c.length / 20, `too many Python crashes: ${crashes}`);
});

Deno.test("lint: `recipe lint` on files (bad fixtures, good fixtures, repo) matches lint_files incl. cross-file envVar", async () => {
  const files = [
    ...await listJson(`${FIX}/bad`),
    ...await listJson(`${FIX}/good`),
    ...await listJson(`${ROOT}/recipes`),
  ]
    .filter((f) => !f.endsWith("expected.json"));
  const py = await oracle<Record<string, [string[], string[]]>>("lint", undefined, files);
  const { lintFiles } = await import("../../src/core/recipe/lint_files.ts");
  const ts = await lintFiles(files);
  for (const f of files) assertEquals(ts.get(f), py[f], f);
});

Deno.test("lint: CLI text output is identical (./keyrack recipe lint vs keystand recipe lint)", async () => {
  const home = await tempHome();
  const files = (await listJson(`${FIX}/bad`)).filter((f) => !f.endsWith("expected.json"));
  for (const args of [["recipe", "lint"], ["recipe", "lint", ...files]]) {
    const py = await pyCli(args, home), ts = await tsCli(args, home);
    assertEquals(ts.stdout, py.stdout, args.join(" "));
    assertEquals(ts.code, py.code);
  }
});

Deno.test("scrub: same output as Python on the fixtures and every repo recipe", async () => {
  const ins: unknown[] = [];
  for (const f of await listJson(`${FIX}/scrub`)) if (f.endsWith(".in.json")) ins.push(await readJson(f));
  for (const f of await listJson(`${ROOT}/recipes`)) ins.push(await readJson(f));
  ins.push({
    steps: [{ action: "fill", selector: "#e", value: "a@example.com" }, { action: "click", text: KEY, note: "x" }],
    learnedAt: 20261204,
  });
  const py = await oracle<unknown[]>("scrub", ins);
  ins.forEach((r, i) => assertEquals(scrubRecipe(r), py[i], `#${i}`));
  for (const f of await listJson(`${FIX}/scrub`)) {
    if (f.endsWith(".in.json")) {
      assertEquals(scrubRecipe(await readJson(f)), await readJson(f.replace(".in.", ".out.")));
    }
  }
});

Deno.test("canonical JSON hash and minEngine: same as Python for every recipe and fixture", async () => {
  const rs: unknown[] = [];
  for (
    const f of [
      ...await listJson(`${ROOT}/recipes`),
      ...await listJson(`${FIX}/good`),
      ...await listJson(`${FIX}/scrub`),
    ]
  ) {
    rs.push(await readJson(f));
  }
  rs.push({
    z: 'é ü 日本   \u0007 " \\ /',
    a: [1, -2, 0, 10000000000],
    m: { b: null, a: true },
    "ä": 1,
    "Z": 2,
    "😀": 3,
  });
  const [ph, pm] = await Promise.all([oracle<string[]>("hash", rs), oracle<number[]>("minengine", rs)]);
  for (let i = 0; i < rs.length; i++) {
    assertEquals(await recipeHash(rs[i]), ph[i], `hash #${i}`);
    assertEquals(recipeMinEngine(rs[i] as Obj), pm[i], `minEngine #${i}`);
  }
});

Deno.test("profile routing: same decisions and messages as kgstores.siteprofiles.route", async () => {
  const A = "a@example.com", B = "b@example.com", C = "c@work.example.com";
  const docs: Obj[] = [
    {},
    { schema: "keyrack.sites/1", sites: { groq: [{ profile: A, account: "me", state: "signed-in" }] } },
    {
      schema: "keygal.sites/1",
      sites: {
        groq: [{ profile: A, account: "me", state: "signed-in" }, { profile: B, account: "Me ", state: "signed-in" }],
      },
    },
    { groq: [{ profile: A, state: "signed-out" }, { profile: B, state: "unknown" }] },
    { groq: B },
    {
      sites: { groq: [{ profile: C, account: "work", state: "signed-in", source: "bogus" }, { bad: 1 }] },
      profiles: { [C]: { firstSeen: "2026-12-01T00:00:00Z" } },
    },
  ];
  const cases: Obj[] = [];
  for (const doc of docs) {
    for (const manual of [{}, { groq: B }, { groq: "nobody" }]) {
      for (const want of [null, A, "example.com", "work", "zzz"]) {
        for (const account of [null, "me", "work", "x"]) {
          for (const site of ["groq", null]) {
            for (const live of [[], [A], [A, B], [A, B, C]]) cases.push({ doc, manual, want, site, account, live });
          }
        }
      }
    }
  }
  const py = await oracle<S.Route[]>("route", cases);
  cases.forEach((c, i) =>
    assertEquals(S.route(S.normalize(c.doc), c.manual, c.want, c.site, c.account, c.live), py[i], JSON.stringify(c))
  );
});

Deno.test("perms: check/parse/matches/describe/encode/decode agree with kgstores/perms.py", async () => {
  const e1 = { perms: ["r2:*", "zone:dns:edit"], scope: { bucket: "media", account: "*" } };
  const cases: Obj[] = [
    { fn: "check_perms", args: [["r2:read", "r2:read", "a:b"]] },
    { fn: "check_perms", args: [["R2"]] },
    { fn: "check_perms", args: [["a::b"]] },
    { fn: "check_perms", args: [["x@y"]] },
    { fn: "check_perms", args: [[KEY.toLowerCase()]] },
    { fn: "check_scope", args: [{ z: "1", a: "2" }] },
    { fn: "check_scope", args: [{ Bad: "1" }] },
    { fn: "parse_perms", args: [["r2:read,r2:write", " admin "]] },
    { fn: "parse_scope", args: [["bucket=media,account=x", "zone=example.com"]] },
    { fn: "parse_scope", args: [["novalue"]] },
    { fn: "matches", args: [e1, ["r2:read"], { bucket: "media" }] },
    { fn: "matches", args: [e1, ["r2:bucket:read"], null] },
    { fn: "matches", args: [e1, ["zone:dns:edit"], { account: "anything" }] },
    { fn: "missing", args: [e1, ["r2:write", "d1:read"], { bucket: "logs" }] },
    { fn: "describe", args: [e1] },
    { fn: "describe", args: [{}] },
    { fn: "describe", args: [{ perms: [] }] },
    { fn: "encode", args: [["r2:read", "a:b"], { z: "1", a: "2" }] },
    { fn: "encode_b32", args: [["r2:read"], { bucket: "media" }] },
    { fn: "decode", args: ["r2:read;bucket=media"] },
    { fn: "decode", args: ["b32-ojshuorzmvqwiozfovrww2luobuxe2lvnu"] },
    { fn: "decode", args: ["nosemicolon"] },
  ];
  const py = await oracle<Obj[]>("perms", cases);
  const fns: Record<string, (...a: any[]) => unknown> = {
    check_perms: P.checkPerms,
    check_scope: P.checkScope,
    parse_perms: P.parsePerms,
    parse_scope: P.parseScope,
    matches: P.matches,
    missing: P.missing,
    describe: P.describe,
    encode: P.encode,
    encode_b32: P.encodeB32,
    decode: P.decode,
  };
  cases.forEach((c, i) => {
    let r: Obj;
    try {
      r = { ok: true, value: fns[c.fn](...c.args) };
    } catch (e) {
      r = { ok: false, error: (e as Error).message };
    }
    assertEquals(r, py[i], `${c.fn}(${JSON.stringify(c.args)})`);
  });
});

Deno.test("config: delivery plans and errors match kgstores/config.py (incl. sinks -> stores)", async () => {
  const salt = { install_salt: "0123456789abcdef0123" };
  const cases: Obj[] = [
    { config: { ...salt }, site: "groq" },
    { config: { ...salt, default: ["env", "op"], stores: { op: { vault: "Keyrack" } } }, site: "groq" },
    { config: { ...salt, sinks: { op: { vault: "Work" } }, sites: { groq: { sinks: ["op"] } } }, site: "groq" },
    { config: { ...salt, sinks: {}, stores: {} }, site: "groq" },
    { config: { ...salt, default: ["op"] }, site: "groq", to: "env,op:vault=Dev Team,gh-secret:repo=me/app" },
    { config: { ...salt }, site: "groq", to: "vault=x" },
    { config: { ...salt }, site: "groq", to: "netlify" },
    { config: { ...salt }, site: "groq", to: "authsome" },
    { config: { ...salt }, site: "groq", to: "railway" },
    { config: { ...salt, recovery: "secret-tool" }, site: "groq", to: "env,secret-tool" },
    { config: { ...salt, recovery: "vercel" }, site: "groq" },
    { config: { ...salt, bogus: 1 }, site: "groq" },
    { config: { ...salt, stores: { vault: { addr: "http://vault.example.com" } } }, site: "groq" },
    { config: { ...salt, stores: { vault: { addr: "http://127.0.0.1:8200" } }, default: ["vault"] }, site: "groq" },
    { config: { ...salt, stores: { op: { forward_env: ["AWS_SECRET_ACCESS_KEY"] } } }, site: "groq" },
    { config: { ...salt, stores: { op: { bin: "op" } } }, site: "groq" },
    {
      config: { ...salt, default: ["env", "op"] },
      site: "groq",
      project: { stores: ["op"], store_options: { op: { vault: "Dev" } } },
    },
    { config: { ...salt }, site: "groq", project: { stores: ["doppler"] } },
    { config: { ...salt }, site: "groq", project: { sinks: ["env"], sink_options: {} } },
    { config: { ...salt }, site: "groq", project: { sites: { groq: { label: "a", id: "abcd" } } } },
    { config: { ...salt }, site: "groq", project: { sites: { groq: { perms: ["BAD"] } } } },
    { config: { ...salt }, site: "groq", project: { env_file: "secrets.txt" } },
    { config: { ...salt }, site: "Bad Site" },
    // the Keychain: on by default, off globally or per project (either way), listed by hand stays, bad values refused
    { config: { ...salt, keychain: false }, site: "groq" },
    { config: { ...salt, keychain: false, default: ["env", "op"] }, site: "groq" },
    { config: { ...salt, keychain: false }, site: "groq", to: "env,keychain" },
    { config: { ...salt, keychain: false }, site: "groq", to: "gh-secret:repo=me/app" },
    { config: { ...salt }, site: "groq", project: { keychain: false } },
    { config: { ...salt, keychain: false }, site: "groq", project: { keychain: true } },
    { config: { ...salt }, site: "groq", to: "op", project: { keychain: false } },
    { config: { ...salt, keychain: "no" }, site: "groq" },
    { config: { ...salt }, site: "groq", project: { keychain: 0 } },
  ];
  const py = await oracle<Obj[]>("config", cases);
  cases.forEach((c, i) => {
    let r: Obj;
    try {
      const cfg = new Config("/nonexistent", structuredClone(c.config));
      const pl = plan(cfg, c.site, {
        to: c.to,
        project: c.project !== undefined ? checkProject(structuredClone(c.project)) : null,
      });
      r = { targets: pl.targets, recovery: pl.recovery, source: pl.source, strict: pl.strict, keychain: pl.keychain };
    } catch (e) {
      if (
        !(e instanceof ConfigError) && (e as Error).name !== "InvalidIdent" &&
        !(e as Error).message.startsWith("invalid")
      ) throw e;
      r = { error: (e as Error).message };
    }
    assertEquals(r, py[i], JSON.stringify(c));
  });
});

async function homeWithLedger(): Promise<string> {
  const home = await tempHome();
  await Deno.mkdir(`${home}/.keyrack/recipes`, { recursive: true, mode: 0o700 });
  await Deno.copyFile(`${FIX}/deno/ledger.json`, `${home}/.keyrack/ledger.json`);
  return home;
}

Deno.test("ledger: `list --json` (and its filters) equal for the Python and TS CLIs on the fixture ledger", async () => {
  const home = await homeWithLedger();
  for (
    const extra of [[], ["--perm", "inference:read"], ["--scope", "bucket=media"], ["--label", "*"], [
      "--label",
      "c?-*",
    ], ["--perm", "BAD"]]
  ) {
    const py = await pyCli(["list", "--json", ...extra], home), ts = await tsCli(["list", "--json", ...extra], home);
    assertEquals(ts.code, py.code, extra.join(" "));
    if (py.code === 0) assertEquals(JSON.parse(ts.stdout), JSON.parse(py.stdout), extra.join(" "));
    else assertEquals(ts.stderr.trim(), py.stderr.trim());
  }
  // and the text form, line for line
  const py = await pyCli(["list"], home), ts = await tsCli(["list"], home);
  assertEquals(ts.stdout, py.stdout);
  // the ledger file is not rewritten by either
  assertEquals(
    await Deno.readTextFile(`${home}/.keyrack/ledger.json`),
    await Deno.readTextFile(`${FIX}/deno/ledger.json`),
  );
});

Deno.test("ledger: an empty or missing ledger lists the same way", async () => {
  const home = await tempHome();
  for (const args of [["list"], ["list", "--json"], ["list", "--label", "x"]]) {
    assertEquals((await tsCli(args, home)).stdout, (await pyCli(args, home)).stdout, args.join(" "));
  }
});

Deno.test("recipes: `recipe list --json`, `recipe list` and `recipe show` match (user recipe shadowing dev)", async () => {
  const home = await homeWithLedger();
  const groq = await readJson(`${ROOT}/recipes/groq.json`);
  groq.verified.level = "canary";
  await Deno.writeTextFile(`${home}/.keyrack/recipes/groq.json`, JSON.stringify(groq));
  await Deno.writeTextFile(`${home}/.keyrack/recipes/broken.json`, JSON.stringify({ site: "broken" })); // refused by lint
  for (
    const args of [["recipe", "list", "--json"], ["recipe", "list"], ["recipe", "show", "groq"], [
      "recipe",
      "show",
      "openai",
    ], ["recipe", "show", "nope"]]
  ) {
    const py = await pyCli(args, home), ts = await tsCli(args, home);
    assertEquals(ts.code, py.code, args.join(" "));
    assertEquals(ts.stdout, py.stdout, args.join(" "));
    assertEquals(ts.stderr, py.stderr, args.join(" "));
  }
  for (const dev of ["0", "1"]) {
    const env = ["recipe", "list", "--json"];
    const py = await pyCliEnv(env, home, dev), ts = await tsCliEnv(env, home, dev);
    assertEquals(JSON.parse(ts), JSON.parse(py), `KEYRACK_DEV=${dev}`);
  }
});

async function pyCliEnv(args: string[], home: string, dev: string): Promise<string> {
  const o = await new Deno.Command("python3", {
    args: [PY_SCRIPT, ...args],
    env: { HOME: home, KEYRACK_DEV: dev },
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(o.stdout);
}
async function tsCliEnv(args: string[], home: string, dev: string): Promise<string> {
  const o = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, ...args],
    env: { HOME: home, KEYGAL_DEV: dev },
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(o.stdout); // KEYGAL_DEV: the old env name works too
}

// ---------- prompt-injection hardening (keyrack b3401de): invisible characters, look-alike letters, risky areas ----------
const INVISIBLES = [
  "­",
  "᠎",
  "​",
  "‌",
  "‍",
  "‎",
  "‏",
  "‪",
  "‫",
  "‬",
  "‭",
  "‮",
  "⁠",
  "⁡",
  "⁢",
  "⁣",
  "⁤",
  "⁦",
  "⁧",
  "⁨",
  "⁩",
  "﻿",
];
// Near misses Python's INVISIBLE_RE leaves alone (must stay unflagged in both builds).
const NOT_INVISIBLE = ["⁥", "؜", " ", "͏", " ", "ㅤ"];
const LOOKALIKE_FROM = "аеорсухіјѕԁԛԝАВЕКМНОРСТХІЈЅαεορτυχνικΑΒΕΗΙΚΜΝΟΡΤΥΧΖ";
const LOOKALIKE_TO = "aeopcyxijsdqwABEKMHOPCTXIJSaeoptuxvikABEHIKMNOPTYXZ";
const RISKY_WORDS = [
  "danger",
  "Danger zone",
  ".danger-zone .btn",
  "owner",
  "Ownership",
  "ownerless",
  "member",
  "Members",
  "membership",
  "members_list",
  "#invite-member",
  "Invited",
  "billing",
  "a[href*=billing]",
  "abilling",
  "_billing",
  "1billing",
  "Payment",
  "[data-webhook]",
  "Webhooks",
  "sign out",
  "Sign-out",
  "sign_out",
  "signout",
  "button.sign-out",
  "sign  out",
  "sign out",
  "sign\x1cout",
  "sign\x85out",
  "sign　out",
  "sign​out",
  "log out",
  "LOGOUT",
  "log-out",
  "delete account",
  "Delete_Account",
  "security settings",
  "Security-Settings",
  "securitysettings",
  "security settings",
  "INVİTE",
  "bıllıng",
  "ſign out",
  "Bİlling",
  "unlımıted",
  "Never",
  "nо expiry",
];
const DESTRUCTIVE_WORDS = ["Delete", "Revoke", "Remove", "Reset", "Rotate", "Disable", "Erase", "Purge", "Transfer"];
const BENIGN = ["New key", "Create API key", "Generate token", "Continue", "Remember me", "Permissions", "Settings"];

/** Every word with each look-alike letter swapped in, one at a time, and all at once. */
function lookalikes(words: string[]): string[] {
  const out: string[] = [];
  for (const w of words) {
    let all = "";
    for (let i = 0; i < w.length; i++) {
      const subs = [...LOOKALIKE_FROM].filter((_, j) => LOOKALIKE_TO[j] === w[i]);
      for (const s of subs) out.push(w.slice(0, i) + s + w.slice(i + 1));
      all += subs[0] ?? w[i];
    }
    out.push(all);
  }
  return out;
}

function hardeningStrings(): string[] {
  const out = [...RISKY_WORDS, ...DESTRUCTIVE_WORDS, ...BENIGN];
  for (const ch of [...INVISIBLES, ...NOT_INVISIBLE]) {
    out.push(`De${ch}lete`, `${ch}Create key`, `bill${ch}ing`, `Create${ch}`);
  }
  out.push(...lookalikes([...DESTRUCTIVE_WORDS, "Billing", "Members", "Owner", "Webhook", "Invite", "Payment"]));
  out.push(...lookalikes(["Sign out", "Log out", "Danger", "Security settings", "Delete account"]));
  return out;
}

const WORD_FIELDS: Record<string, string[]> = {
  click: ["text", "selector", "textRe"],
  fill: ["selector"],
  select: ["selector", "option"],
};

/** [site, recipe] pairs: each repo recipe and good fixture with hardening strings injected into step words and revoke. */
async function hardeningCorpus(): Promise<[string | null, Obj][]> {
  const strs = hardeningStrings();
  const out: [string | null, Obj][] = [];
  const files = [...await listJson(`${ROOT}/recipes`), ...await listJson(`${FIX}/good`)];
  for (const [n, f] of files.entries()) {
    const b: Obj = await readJson(f);
    if (!Array.isArray(b.steps)) continue;
    // the full set on a few bases, a sample (every 7th string) on the rest
    const mine = n % 6 === 0 ? strs : strs.filter((_, j) => j % 7 === n % 7);
    const steps: Obj[] = b.steps;
    steps.forEach((st, i) => {
      for (const k of WORD_FIELDS[st.action] ?? []) {
        for (const s of mine) {
          out.push([null, { ...b, steps: steps.map((x, j) => (j === i ? { ...st, [k]: s } : x)) }]);
          if (k === "text" || k === "option") {
            out.push([null, { ...b, steps: steps.map((x, j) => (j === i ? { ...st, [k]: ["ok", s] } : x)) }]);
          }
        }
      }
    });
    // inside revoke these words are allowed
    for (const s of mine) {
      for (const k of ["rowButton", "menuItem", "confirmButton", "nativeConfirm"]) {
        out.push([null, { ...b, revoke: { rowButton: "Delete", ...(b.revoke ?? {}), [k]: s } }]);
      }
    }
  }
  return out;
}

Deno.test("lint: invisible/look-alike/risky-area mutations - TS lint_v1 == Python lint_recipe", async () => {
  const c = await hardeningCorpus();
  const py = await oracle<([string[], string[]] | { crash: string })[]>("lintobj", c);
  let diffs = 0, flagged = 0;
  const first: string[] = [];
  c.forEach(([site, r], i) => {
    const ts = lintV1(r, site);
    if (ts[0].some((e) => /invisible|risky area|destructive/.test(e))) flagged++;
    if (JSON.stringify(ts) !== JSON.stringify(py[i])) {
      diffs++;
      if (first.length < 5) {
        first.push(
          `${JSON.stringify(r.steps).slice(0, 300)}\n  ts: ${JSON.stringify(ts)}\n  py: ${JSON.stringify(py[i])}`,
        );
      }
    }
  });
  assertEquals(diffs, 0, `${diffs}/${c.length} differ, e.g.\n${first.join("\n")}`);
  assert(c.length > 5000 && flagged > c.length / 4, `corpus ${c.length}, flagged ${flagged}`);
});

/** step index | message after the path, for the word rules' findings (paths differ between v1 and v2). */
function wordFindings([E, W]: [string[], string[]]): Set<string> {
  const out = new Set<string>();
  for (const m of [...E, ...W]) {
    const x = m.match(
      /^steps\[(\d+)\][^:]*: ((?:contains invisible|destructive wording|targets a risky area|chooses '.*'; prefer an expiry).*)$/s,
    );
    if (x) out.add(`${x[1]}|${x[2]}`);
  }
  return out;
}

Deno.test("lint: lint_v2 on the converted mutations finds the same invisible/look-alike/risky words as lint_v1", async () => {
  const { lintV2 } = await import("../../src/core/recipe/lint_v2.ts");
  const { v1ToV2 } = await import("../../src/core/recipe/convert.ts");
  let n = 0;
  for (const [site, r] of await hardeningCorpus()) {
    const v1 = wordFindings(lintV1(r, site));
    const v2 = wordFindings(lintV2(v1ToV2(r), site));
    assertEquals([...v2].sort(), [...v1].sort(), JSON.stringify(r.steps).slice(0, 300));
    n++;
  }
  assert(n > 5000);
});
