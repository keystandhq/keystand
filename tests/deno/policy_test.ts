// Sign-in settings (src/core/policy.ts, src/cli/settings.ts, src/helper/policy.ts): the rules of
// docs/agent-sign-in.md#settings, and parity with kgstores/policy.py.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import * as P from "../../src/core/policy.ts";
import { cmdSettings, type Term } from "../../src/cli/settings.ts";
import { jobPolicy } from "../../src/helper/policy.ts";

allowTestRoots();

async function ctx() {
  const home = await Deno.makeTempDir();
  const outs: string[] = [], errs: string[] = [];
  // deno-lint-ignore no-explicit-any
  const c: any = {
    home,
    places: null,
    repo: null,
    registry: null,
    out: (s = "") => outs.push(s),
    err: (s: string) => errs.push(s),
  };
  return { c, home, outs, errs };
}
const term = (tty: boolean, answer: string | null = null, outTty = tty): Term => ({
  stdinTty: () => tty,
  stdoutTty: () => outTty,
  ask: () => answer,
});
const pol = async (home: string) => JSON.parse(await Deno.readTextFile(`${home}/config.json`)).policy ?? {};

Deno.test("policy: defaults, project tightens only, broken fails closed", () => {
  assertEquals(P.effective()[0], P.DEFAULTS);
  const [v, src] = P.effective({ sign_up: true }, { sign_in: false, accept_terms: true, sso_providers: ["google"] });
  assertEquals([v.sign_in, v.sign_up, v.accept_terms, v.sso_providers], [false, true, false, ["google"]]);
  assertEquals(src.sign_in, "project (.keystand.json)");
  assert(src.accept_terms.includes("ignored"));
  assertEquals(P.effective({ sso_providers: ["github"] }, { sso_providers: ["github", "google"] })[0].sso_providers, [
    "github",
  ]);
  for (const bad of [{ sign_in: "yes" }, { surprise: true }, { sso_providers: ["apple"] }, ["x"]]) {
    assertEquals(P.forJob(bad, null), P.deny());
    assertEquals(P.forJob(null, bad), P.deny());
  }
});

Deno.test("policy: env vars never loosen", () => {
  Deno.env.set("KEYSTAND_SIGN_UP", "1");
  Deno.env.set("KEYSTAND_POLICY", JSON.stringify({ sign_up: true }));
  try {
    assertEquals(P.effective()[0].sign_up, false);
    assertEquals(P.forJob(null, null).accept_terms, false);
  } finally {
    Deno.env.delete("KEYSTAND_SIGN_UP");
    Deno.env.delete("KEYSTAND_POLICY");
  }
});

Deno.test("settings set: tightening works anywhere (no TTY, --json)", async () => {
  const { c, home } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "sign_in", "off"], {}, term(false)), 0);
  assertEquals(await cmdSettings(c, ["set", "sso_providers", "google"], { "--json": true }, term(false)), 0);
  assertEquals(await pol(home), { sign_in: false, sso_providers: ["google"] });
  assertEquals((await Deno.stat(`${home}/config.json`)).mode! & 0o777, 0o600);
});

Deno.test("settings set: loosening refused without a TTY (either side) or with --json; adding a provider is loosening", async () => {
  const { c, home, errs } = await ctx();
  for (
    const [t, flags] of [[term(false, "yes"), {}], [term(true, "yes", false), {}], [term(true, "yes"), {
      "--json": true,
    }]] as const
  ) {
    assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], flags, t), 2);
  }
  assert(errs.every((e) => e.includes("needs you at a terminal")));
  assert(!(await Deno.stat(`${home}/config.json`).catch(() => null)), "nothing written");
  await Deno.writeTextFile(
    `${home}/config.json`,
    JSON.stringify({ version: 1, policy: { sso_providers: ["google"] } }),
  );
  assertEquals(await cmdSettings(c, ["set", "sso_providers", "google,github"], {}, term(false)), 2);
});

Deno.test("magic_links: default off, only a human at a TTY turns it on, a project can only turn it off", async () => {
  assertEquals([P.DEFAULTS.magic_links, P.deny().magic_links], [false, false]);
  const { c, home, outs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "magic_links", "on"], {}, term(false, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "magic_links", "on"], {}, term(true, "yes")), 0);
  assert(outs.some((o) => o.includes("sign-in link")), "the prompt says what it allows");
  assertEquals(await pol(home), { magic_links: true });
  assertEquals(P.effective({ magic_links: true }, { magic_links: false })[0].magic_links, false);
  const [v, src] = P.effective(null, { magic_links: true });
  assertEquals(v.magic_links, false);
  assert(src.magic_links.includes("ignored"));
  assertEquals(await cmdSettings(c, ["set", "magic_links", "off"], { "--json": true }, term(false)), 0);
});

Deno.test("settings set: at a TTY, loosening needs exactly 'yes'", async () => {
  const { c, home, outs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], {}, term(true, "y")), 1);
  assert(outs.some((o) => o.includes("create an account")), "the prompt says what it allows");
  assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], {}, term(true, "yes")), 0);
  assertEquals(await pol(home), { sign_up: true });
});

Deno.test("settings --json shows values and sources", async () => {
  const { c, home, outs } = await ctx();
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ version: 1, policy: { sign_up: true } }));
  assertEquals(await cmdSettings(c, [], { "--json": true }, term(false)), 0);
  const d = JSON.parse(outs.join("\n"));
  assertEquals(d.schema, "keystand.settings/1");
  assertEquals(d.settings.sign_up, { value: true, source: "global config" });
});

Deno.test("jobPolicy: global + project; a broken project file fails closed", async () => {
  const { home } = await ctx();
  const proj = await Deno.makeTempDir();
  await Deno.mkdir(`${proj}/.git`);
  await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ policy: { email_codes: false } }));
  assertEquals((await jobPolicy(home, proj)).email_codes, false);
  assertEquals((await jobPolicy(home, proj)).sign_in, true);
  await Deno.writeTextFile(`${proj}/.keystand.json`, "{bad");
  assertEquals(await jobPolicy(home, proj), P.deny());
});

Deno.test("policy: same answers as kgstores/policy.py", async () => {
  const cases: [unknown, unknown][] = [
    [null, null],
    [{ sign_up: true, accept_terms: true }, { accept_terms: false }],
    [{ sso_providers: ["github", "google"] }, { sso_providers: ["google", "microsoft"] }],
    [{ sign_in: false }, { sign_in: true }],
    [{ magic_links: true }, null],
    [null, { magic_links: true }],
    [{ sign_in: "x" }, null],
    [null, { nope: 1 }],
  ];
  const script = "import json,sys\nsys.path.insert(0, sys.argv[1])\nfrom kgstores import policy as P\n" +
    "print(json.dumps([P.for_job(g, p) for g, p in json.loads(sys.stdin.read())]))";
  const p = new Deno.Command("python3", { args: ["-c", script, ROOT], stdin: "piped", stdout: "piped" }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(JSON.stringify(cases)));
  await w.close();
  const py = JSON.parse(new TextDecoder().decode((await p.output()).stdout));
  assertEquals(cases.map(([g, pp]) => P.forJob(g, pp)), py);
});
