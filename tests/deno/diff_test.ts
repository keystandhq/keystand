// Golden tests: the same inputs the Python build (removed 2026-12-08) answered, through this build; the answers must
// equal the Python ones, frozen in tests/fixtures/golden/diff/ (a digest per answer for the big corpora). The inputs
// are fixtures or the recipes frozen with the goldens (_diffcorpus.ts), so they don't drift with recipes/. Intentional
// differences are listed in tests/deno/DIFFERENCES.md and asserted in differences_test.ts.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, FIX, listJson, readJson, ROOT, type Run, tempHome, tsCli } from "./_helpers.ts";
import { golden, UPDATE, writeGolden } from "./_golden.ts";
import { bases, CHUNK, chunked, corpus, type CorpusGolden, digest, hardeningCorpus, KEY } from "./_diffcorpus.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import * as S from "../../src/core/siteprofiles.ts";
import * as P from "../../src/core/perms.ts";
import { checkProject, Config, ConfigError, plan } from "../../src/core/config.ts";

allowTestRoots();
type Obj = Record<string, any>;

/** What lint learnt after the goldens were frozen, taken back out to compare the rest: the levels key and
 * start-to-revoke, and the warning about a first-time-setup note with no optional step (both 2026-12-16). */
const asFrozen = <T>(x: T): T =>
  JSON.parse(JSON.stringify(x), (_k, v) => {
    if (Array.isArray(v)) {
      return v.filter((e) =>
        typeof e !== "string" || !e.includes("describes first-time setup but no step is optional")
      );
    }
    return typeof v === "string"
      ? v.replaceAll("'minted', 'key', 'start-to-revoke', 'lifecycle'", "'minted', 'lifecycle'")
      : v;
  });

/** lintV1 over a corpus against its golden: the inputs the Python lint crashed on (D1: unhashable values, e.g. a list
 * as `action`) must get errors; every other answer's digest goes into the chunk digests, which must match.
 * GOLDEN_UPDATE=1 rewrites the digests from keystand's answers. Returns [answers, crashes, flagged]. */
async function checkLintCorpus(name: string, c: [string | null, unknown][]): Promise<[number, number, number]> {
  const g = await golden<CorpusGolden>(name);
  const crash = new Set(g.crashes);
  const items: string[] = [];
  const answers: [string[], string[]][] = [];
  let flagged = 0;
  for (const [i, [site, r]] of c.entries()) {
    const ts = asFrozen(lintV1(r, site));
    answers.push(ts);
    if (ts[0].some((e) => /invisible|risky area|destructive/.test(e))) flagged++;
    if (crash.has(i)) {
      assert(ts[0].length > 0, `passed an input the Python lint crashed on: ${JSON.stringify(r).slice(0, 200)}`);
      items.push("crash");
    } else items.push(await digest(ts));
  }
  const got = await chunked(items);
  if (UPDATE) await writeGolden(name, { crashes: g.crashes, digests: got });
  assertEquals(got.length, g.digests.length, `${c.length} answers`);
  const bad = got.flatMap((d, j) => d === g.digests[j] ? [] : [j]);
  const show = bad.slice(0, 2).map((j) =>
    `answers ${j * CHUNK}..${j * CHUNK + CHUNK - 1}, e.g. ${JSON.stringify(c[j * CHUNK][1]).slice(0, 200)}\n  ts: ${
      JSON.stringify(answers[j * CHUNK])
    }`
  );
  assertEquals(bad, [], `${bad.length} chunks of ${CHUNK} answers differ:\n${show.join("\n")}`);
  return [c.length, crash.size, flagged];
}

Deno.test("lint: lint_v1 == the Python lint_recipe over the frozen fixtures, recipes and a mutation corpus", async () => {
  const c = await corpus();
  assert(c.length > 3000, `corpus too small: ${c.length}`);
  const [, crashes] = await checkLintCorpus("diff/lint-corpus", c);
  assert(crashes < c.length / 20, `too many Python crashes: ${crashes}`);
});

Deno.test("lint: `recipe lint` on the bad and good fixtures matches lint_files incl. cross-file envVar", async () => {
  const files = [...await listJson(`${FIX}/bad`), ...await listJson(`${FIX}/good`)]
    .filter((f) => !f.endsWith("expected.json"));
  const py = await golden<Record<string, [string[], string[]]>>("diff/lint-files");
  const { lintFiles } = await import("../../src/core/recipe/lint_files.ts");
  const ts = await lintFiles(files);
  for (const f of files) assertEquals(asFrozen(ts.get(f)), py[f], f);
});

Deno.test("lint: CLI text output is the Python CLI's (bad fixtures); the repo's recipes all pass", async () => {
  const home = await tempHome();
  const files = (await listJson(`${FIX}/bad`)).filter((f) => !f.endsWith("expected.json"));
  const args = ["recipe", "lint", ...files];
  const py = await golden<Run>("diff/lint-cli-bad");
  const ts = await tsCli(args, home);
  assertEquals(asFrozen(ts.stdout), py.stdout);
  assertEquals(ts.code, py.code);
  const all = await tsCli(["recipe", "lint"], home);
  assertEquals(all.code, 0, all.stdout);
  assert(/^(\d+)\/\1 recipes pass$/m.test(all.stdout), all.stdout);
});

Deno.test("scrub: the Python build's output on the fixtures and every frozen recipe", async () => {
  const ins: unknown[] = [];
  for (const f of await listJson(`${FIX}/scrub`)) if (f.endsWith(".in.json")) ins.push(await readJson(f));
  for (const [, r] of await bases()) ins.push(r);
  ins.push({
    steps: [{ action: "fill", selector: "#e", value: "a@example.com" }, { action: "click", text: KEY, note: "x" }],
    learnedAt: 20261204,
  });
  const py = await golden<string[]>("diff/scrub");
  assertEquals(py.length, ins.length);
  for (const [i, r] of ins.entries()) {
    const out = scrubRecipe(r) as Obj;
    // D37: the Python scrubber kept check.headers; keystand's (and extension/scrub.js) allowlist drops them
    if ((r as Obj).check?.headers) assertEquals(out.check.headers, undefined, `#${i}`);
    else assertEquals(await digest(out), py[i], `#${i}`);
  }
  for (const f of await listJson(`${FIX}/scrub`)) {
    if (f.endsWith(".in.json")) {
      assertEquals(scrubRecipe(await readJson(f)), await readJson(f.replace(".in.", ".out.")));
    }
  }
});

Deno.test("canonical JSON hash and minEngine: the Python build's for every frozen recipe and fixture", async () => {
  const rs: unknown[] = (await bases()).map(([, r]) => r);
  for (const f of await listJson(`${FIX}/scrub`)) rs.push(await readJson(f));
  rs.push({
    z: 'é ü 日本   \u0007 " \\ /',
    a: [1, -2, 0, 10000000000],
    m: { b: null, a: true },
    "ä": 1,
    "Z": 2,
    "😀": 3,
  });
  const [ph, pm] = await golden<[string[], number[]]>("diff/hash-minengine");
  assertEquals(ph.length, rs.length);
  for (let i = 0; i < rs.length; i++) {
    assertEquals(await recipeHash(rs[i]), ph[i], `hash #${i}`);
    assertEquals(recipeMinEngine(rs[i] as Obj), pm[i], `minEngine #${i}`);
  }
});

Deno.test("profile routing: the Python build's decisions and messages", async () => {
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
  const py = await golden<string[]>("diff/route");
  assertEquals(py.length, cases.length);
  for (const [i, c] of cases.entries()) {
    const got = S.route(S.normalize(c.doc), c.manual, c.want, c.site, c.account, c.live);
    assertEquals(await digest(got), py[i], `${JSON.stringify(c)} -> ${JSON.stringify(got)}`);
  }
});

Deno.test("perms: check/parse/matches/describe/encode/decode agree with the Python build", async () => {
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
  const py = await golden<Obj[]>("diff/perms");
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

Deno.test("config: delivery plans and errors match the Python build (incl. sinks -> stores)", async () => {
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
  const py = await golden<Obj[]>("diff/config");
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
    if (c.to === "authsome") { // D43: authsome is a write-only store now (experimental: listed in the config first)
      assert(/^authsome is experimental/.test(r.error ?? ""), JSON.stringify(r));
      return;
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

/** --json carries hint: null for agents since 2026-12-15 (src/core/result.ts forAgent): the frozen hints, nulled. */
// deno-lint-ignore no-explicit-any
function noHints(x: any): any {
  if (Array.isArray(x)) return x.map(noHints);
  if (x && typeof x === "object") {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "hint" ? null : noHints(v)]));
  }
  return x;
}

Deno.test("ledger: `list --json` (and its filters) equal the Python CLI's on the fixture ledger", async () => {
  const home = await homeWithLedger();
  const EXTRAS = [[], ["--perm", "inference:read"], ["--scope", "bucket=media"], ["--label", "*"], [
    "--label",
    "c?-*",
  ], ["--perm", "BAD"]];
  const g = await golden<Run[]>("diff/list-fixture-ledger", { "<<HOME>>": home });
  for (const [i, extra] of EXTRAS.entries()) {
    const py = g[i], ts = await tsCli(["list", "--json", ...extra], home);
    assertEquals(ts.code, py.code, extra.join(" "));
    // --json carries hint: null for agents (2026-12-15); the frozen answer's hints are nulled to compare the rest
    if (py.code === 0) assertEquals(JSON.parse(ts.stdout), noHints(JSON.parse(py.stdout)), extra.join(" "));
    else assertEquals(ts.stderr.trim(), py.stderr.trim());
  }
  // and the text form, line for line (expiry notes count days from today: the golden was made 2026-12-08)
  const exp = (s: string) => s.replace(/\[(?:expires in \d+d|EXPIRED)\]/g, "[<expiry>]");
  // the perms bracket says what it is since 2026-12-15 ("[perms: ...]", "not recorded" for the old "perms ?")
  const permsWord = (s: string) =>
    s.replace(/(-> \S+ {2})\[([^\]]*)\]/g, (_m, a, p) => `${a}[perms: ${p === "perms ?" ? "not recorded" : p}]`);
  const ts = await tsCli(["list"], home);
  assertEquals(exp(ts.stdout), permsWord(exp(g[EXTRAS.length].stdout)));
  // the ledger file is not rewritten by either
  assertEquals(
    await Deno.readTextFile(`${home}/.keyrack/ledger.json`),
    await Deno.readTextFile(`${FIX}/deno/ledger.json`),
  );
});

Deno.test("ledger: an empty or missing ledger lists the same way", async () => {
  const home = await tempHome();
  const CMDS = [["list"], ["list", "--json"], ["list", "--label", "x"]];
  const g = await golden<string[]>("diff/list-empty");
  for (const [i, args] of CMDS.entries()) assertEquals((await tsCli(args, home)).stdout, g[i], args.join(" "));
});

Deno.test("recipes: `recipe list --json`, `recipe list` and `recipe show` match (user recipe shadowing dev)", async () => {
  const home = await homeWithLedger();
  // the user's groq: the frozen base recipe (the golden's dev recipes are whatever recipes/ held then, so only the
  // rows for the user's recipes, and the texts about them, are compared)
  const groq = (await bases()).find(([n]) => n === "recipes/groq.json")![1];
  groq.verified.level = "canary";
  await Deno.writeTextFile(`${home}/.keyrack/recipes/groq.json`, JSON.stringify(groq));
  await Deno.writeTextFile(`${home}/.keyrack/recipes/broken.json`, JSON.stringify({ site: "broken" })); // refused by lint
  const mine = (r: Run, args: string[]): Run => {
    if (args[1] !== "list") return r;
    if (args.includes("--json")) {
      const rows = JSON.parse(r.stdout).filter((x: Obj) => ["groq", "broken"].includes(x.site));
      return { ...r, stdout: JSON.stringify(rows) };
    }
    return { ...r, stdout: r.stdout.split("\n").filter((l) => /^(groq|broken|\()/.test(l)).join("\n") };
  };
  const CMDS = [["recipe", "list", "--json"], ["recipe", "list"], ["recipe", "show", "groq"], [
    "recipe",
    "show",
    "nope",
  ]];
  const g = await golden<Run[]>("diff/recipes-user-shadowing", { "<<HOME>>": home });
  for (const [i, args] of CMDS.entries()) {
    const ts = mine(await tsCli(args, home), args), py = g[i];
    assertEquals(ts.code, py.code, args.join(" "));
    assertEquals(ts.stdout, py.stdout, args.join(" "));
    assertEquals(ts.stderr, py.stderr, args.join(" "));
  }
  const openai = JSON.parse((await tsCli(["recipe", "show", "openai"], home)).stdout);
  assertEquals(openai.meta.source, "dev");
  for (const dev of ["0", "1"]) {
    const rows = JSON.parse(await tsCliEnv(["recipe", "list", "--json"], home, dev));
    assertEquals(rows.find((x: Obj) => x.site === "groq").source, "user", `KEYRACK_DEV=${dev}`);
    assertEquals(rows.some((x: Obj) => x.source === "dev"), dev === "1", `KEYRACK_DEV=${dev}`);
  }
});
async function tsCliEnv(args: string[], home: string, dev: string): Promise<string> {
  const o = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, ...args],
    // a clean env: the test tiers set KEYSTAND_DEV=1, which would outrank the old name under test
    env: { HOME: home, PATH: Deno.env.get("PATH") ?? "", TMPDIR: Deno.env.get("TMPDIR") ?? "/tmp", KEYGAL_DEV: dev },
    clearEnv: true,
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(o.stdout); // KEYGAL_DEV: the old env name works too
}

Deno.test("lint: invisible/look-alike/risky-area mutations - lint_v1 == the Python lint_recipe", async () => {
  const c = await hardeningCorpus();
  const [n, , flagged] = await checkLintCorpus("diff/lint-hardening", c);
  assert(n > 5000 && flagged > n / 4, `corpus ${n}, flagged ${flagged}`);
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
