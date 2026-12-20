// Sign-in settings (src/core/policy.ts, src/cli/settings.ts, src/helper/policy.ts): the rules of
// docs/agent-sign-in.md#settings, and the Python build's frozen answers (tests/fixtures/golden/policy_*.json).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, FIX } from "./_helpers.ts";
import * as P from "../../src/core/policy.ts";
import { AUTONOMY, cmdSettings, type Term } from "../../src/cli/settings.ts";
import { jobPolicy } from "../../src/helper/policy.ts";
import { gatedApprove } from "../../src/helper/phase3.ts";
import { revokeTrusted } from "../../src/helper/sitekeys.ts";
import * as fs from "../../src/core/fs.ts";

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
  assertEquals(P.effective()[0], P.SETTINGS_DEFAULTS);
  assertEquals(P.jobOnly(P.effective()[0]), P.DEFAULTS, "a job never carries the per-machine settings");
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

Deno.test("sso_popups: default off, only a human at a TTY turns it on, per profile, a project only turns it off", async () => {
  assertEquals([P.DEFAULTS.sso_popups, P.deny().sso_popups], ["off", "off"]);
  assertEquals(P.PRESETS["trusted-defaults"].sso_popups, "on");
  assertEquals(P.PRESETS.trusted, P.PRESETS["trusted-defaults"], "--all trusted is the same set");
  const { c, home, outs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "sso_popups", "on"], {}, term(false, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "sso_popups", "on"], { "--json": true }, term(true, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "sso_popups", "on"], {}, term(true, "yes")), 0);
  assert(outs.some((o) => o.includes("sign-in pop-up")), "the prompt says what it allows");
  assertEquals(await pol(home), { sso_popups: "on" });
  assertEquals(P.effective({ sso_popups: "on" }, { sso_popups: "off" })[0].sso_popups, "off");
  assertEquals(P.effective(null, { sso_popups: "on" })[0].sso_popups, "off", "a project can't turn it on");
  const cfg = { policy: { sso_popups: "on" }, profilePolicy: { "w@example.com": { sso_popups: "off" } } };
  assertEquals(P.forConfig(cfg, "w@example.com", null).sso_popups, "off");
  assertEquals(P.forConfig(cfg, "me@example.com", null).sso_popups, "on");
  assertEquals(P.forPuller(cfg, "unknown", null).sso_popups, "off", "an unknown puller: the strictest");
  const env = Deno.env.get("KEYSTAND_SSO_POPUPS");
  Deno.env.set("KEYSTAND_SSO_POPUPS", "on");
  try {
    assertEquals(P.effective()[0].sso_popups, "off", "no env var loosens");
  } finally {
    if (env === undefined) Deno.env.delete("KEYSTAND_SSO_POPUPS");
    else Deno.env.set("KEYSTAND_SSO_POPUPS", env);
  }
  assertEquals(await cmdSettings(c, ["set", "sso_popups", "off"], { "--json": true }, term(false)), 0);
});

Deno.test("settings set: at a TTY, loosening needs exactly 'yes'", async () => {
  const { c, home, outs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], {}, term(true, "y")), 1);
  assert(outs.some((o) => o.includes("Create accounts")), "the prompt says what it allows");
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
  assertEquals(await jobPolicy(home, proj), { ...P.deny(), age_confirmed: false });
});

/** x cut down to the keys the frozen answer has (settings added after the Python build are not in it); every one of
 * those keys must be there. */
// deno-lint-ignore no-explicit-any
function like(x: any, want: any): any {
  if (Array.isArray(want) && Array.isArray(x)) return x.map((v, i) => like(v, want[i]));
  if (want && typeof want === "object" && x && typeof x === "object" && !Array.isArray(want)) {
    for (const k of Object.keys(want)) assert(k in x, `missing ${k}`);
    return Object.fromEntries(Object.keys(want).map((k) => [k, like(x[k], want[k])]));
  }
  return x;
}
const golden = async (f: string) => JSON.parse(await Deno.readTextFile(`${FIX}/golden/${f}`));

Deno.test("policy: the Python build's answers (frozen) for every setting it knew", async () => {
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
  const py = (await golden("policy_for_job.json")).answers;
  assertEquals(py.length, cases.length);
  assertEquals(like(cases.map(([g, pp]) => P.forJob(g, pp)), py), py);
});

// ---------- per Chrome profile: config.json "profilePolicy" (global config only) ----------
const WORK = "work@corp.example", ME = "me@example.com";
async function pctx(config: unknown = { version: 1 }) {
  const t = await ctx();
  await Deno.writeTextFile(
    `${t.home}/sites.json`,
    JSON.stringify({
      schema: "keystand.sites/1",
      profiles: { [WORK]: { firstSeen: "2026-12-01T00:00:00Z", lastSeen: "2026-12-01T00:00:00Z" } },
      sites: { example: [{ profile: ME, state: "signed-in", source: "scan" }] },
    }),
  );
  await Deno.writeTextFile(`${t.home}/config.json`, JSON.stringify(config));
  const conf = async () => JSON.parse(await Deno.readTextFile(`${t.home}/config.json`));
  return { ...t, conf };
}

Deno.test("profilePolicy: global < profile (looser or tighter) < project (tightens only)", () => {
  const g = { sign_up: true, sso_providers: ["google"] };
  const prof = { sign_up: false, magic_links: true, sso_providers: ["google", "github"] };
  let [v, src] = P.effective(g, null, prof);
  assertEquals([v.sign_up, v.magic_links, v.sso_providers], [false, true, ["google", "github"]]);
  assertEquals([src.sign_up, src.sign_in], ["profile config", "default"]);
  [v, src] = P.effective(g, { magic_links: false, sign_up: true, sso_providers: ["github", "microsoft"] }, prof);
  assertEquals([v.magic_links, v.sign_up, v.sso_providers], [false, false, ["github"]]);
  assertEquals(src.magic_links, "project (.keystand.json)");
  assert(src.sign_up.includes("ignored"));
  const cfg = { policy: { sign_up: true }, profilePolicy: { [WORK]: { sign_up: false, sign_in: false } } };
  assertEquals(P.forConfig(cfg, WORK, null).sign_in, false);
  assertEquals(P.forConfig(cfg, "WORK@corp.example", null).sign_up, false, "the email's case doesn't matter");
  assertEquals(P.forConfig(cfg, ME, null).sign_up, true, "another profile gets the global values");
  assertEquals(P.forConfig(cfg, null, null).sign_up, true, "an unrouted job gets the global values");
  const bads = [{ profilePolicy: { [WORK]: { sign_in: "on" } } }, { profilePolicy: ["x"] }, {
    profilePolicy: { "": {} },
  }];
  for (const bad of [...bads, []]) assertEquals(P.forConfig(bad, null, null), P.deny());
});

Deno.test("settings set --profile: loosening refused without a TTY or with --json; tightening anywhere", async () => {
  const { c, conf, errs, outs } = await pctx();
  assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], { "--profile": WORK }, term(false, "yes")), 2);
  assertEquals(
    await cmdSettings(c, ["set", "sign_up", "on"], { "--profile": WORK, "--json": true }, term(true, "yes")),
    2,
  );
  assert(errs.every((e) => e.includes("needs you at a terminal")));
  assertEquals((await conf()).profilePolicy, undefined);
  assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], { "--profile": WORK }, term(true, "yes")), 0);
  assert(outs.some((o) => o.includes(WORK)), "the prompt names the profile");
  assertEquals((await conf()).profilePolicy, { [WORK]: { sign_up: true } });
  assertEquals((await conf()).policy, undefined);
  assertEquals(await cmdSettings(c, ["set", "sign_in", "off"], { "--profile": ME, "--json": true }, term(false)), 0);
  assertEquals(
    await cmdSettings(c, ["set", "sso_providers", "google"], { "--profile": "ME@example.com" }, term(false)),
    0,
  );
  assertEquals((await conf()).profilePolicy[ME], { sign_in: false, sso_providers: ["google"] }, "the known spelling");
  assertEquals(await cmdSettings(c, ["set", "sign_in", "on"], { "--profile": ME }, term(false)), 2);
  assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], {}, term(false)), 2, "global: loosens for ME");
  assertEquals(await cmdSettings(c, ["set", "sign_up", "off"], {}, term(false)), 0);
});

Deno.test("settings unset: --profile or --all-profiles; removing a tighter override is loosening", async () => {
  const { c, conf } = await pctx({
    version: 1,
    policy: { sign_up: true },
    profilePolicy: { [WORK]: { sign_up: false, email_codes: false }, [ME]: { sign_up: false } },
  });
  const all = { "--all-profiles": true } as const;
  assertEquals(await cmdSettings(c, ["unset", "sign_up"], {}, term(false)), 2);
  assertEquals(await cmdSettings(c, ["unset", "sign_up"], { "--profile": WORK, ...all }, term(false)), 2);
  assertEquals(await cmdSettings(c, ["unset", "sign_up"], { "--profile": WORK }, term(false)), 2);
  assertEquals(await cmdSettings(c, ["unset", "sign_up"], { ...all, "--json": true }, term(false)), 2);
  assertEquals(await cmdSettings(c, ["unset", "email_codes"], { "--profile": WORK }, term(false)), 2);
  assertEquals((await conf()).profilePolicy[WORK], { sign_up: false, email_codes: false });
  await Deno.writeTextFile(
    `${c.home}/config.json`,
    JSON.stringify({
      version: 1,
      policy: { sign_up: false },
      profilePolicy: { [WORK]: { sign_up: false, email_codes: false }, [ME]: { sign_up: true } },
    }),
  );
  assertEquals(await cmdSettings(c, ["unset", "sign_up"], all, term(false)), 0);
  assertEquals((await conf()).profilePolicy, { [WORK]: { email_codes: false } });
  assertEquals(await cmdSettings(c, ["unset", "sign_up"], { "--profile": WORK }, term(false)), 0, "nothing to remove");
  assertEquals(await cmdSettings(c, ["unset", "email_codes"], { "--profile": WORK }, term(true, "yes")), 0);
  assertEquals((await conf()).profilePolicy, undefined, "an empty profilePolicy is removed");
});

Deno.test("settings --profile: unknown profiles refused with the list; --force-unknown-profile only at a TTY", async () => {
  const { c, conf, errs } = await pctx();
  assertEquals(await cmdSettings(c, ["set", "sign_in", "off"], { "--profile": "who@else.example" }, term(false)), 1);
  assert(errs.some((e) => e.includes(WORK) && e.includes(ME)), "the known profiles are listed");
  const forced = { "--profile": "who@else.example", "--force-unknown-profile": true } as const;
  assertEquals(await cmdSettings(c, ["set", "sign_in", "off"], forced, term(false)), 2);
  assertEquals((await conf()).profilePolicy, undefined);
  assertEquals(await cmdSettings(c, ["set", "sign_in", "off"], forced, term(true)), 0);
  assertEquals((await conf()).profilePolicy, { "who@else.example": { sign_in: false } });
});

Deno.test("settings --json [--profile]: global with per-profile overrides; one profile's values and sources", async () => {
  const { c, outs } = await pctx({
    version: 1,
    policy: { sign_up: true },
    profilePolicy: { [WORK]: { sign_up: false } },
  });
  assertEquals(await cmdSettings(c, [], { "--json": true }, term(false)), 0);
  let d = JSON.parse(outs.splice(0).join("\n"));
  assertEquals([d.profile, d.profiles, d.settings.sign_up.source], [
    null,
    { [WORK]: { sign_up: false } },
    "global config",
  ]);
  assertEquals(await cmdSettings(c, [], { "--json": true, "--profile": WORK }, term(false)), 0);
  d = JSON.parse(outs.splice(0).join("\n"));
  assertEquals([d.profile, d.settings.sign_up.value, d.settings.sign_up.source, d.settings.sign_in.source], [
    WORK,
    false,
    "profile config",
    "default",
  ]);
  assertEquals(await cmdSettings(c, [], {}, term(false)), 0);
  assert(outs.some((o) => o.includes("Per Chrome profile")));
});

Deno.test("jobPolicy: the routed profile's values, then the project tightens", async () => {
  const { home } = await pctx({
    version: 1,
    policy: { email_codes: true },
    profilePolicy: { [WORK]: { email_codes: false, sign_up: true } },
  });
  const proj = await Deno.makeTempDir();
  await Deno.mkdir(`${proj}/.git`);
  assertEquals((await jobPolicy(home, proj, WORK)).email_codes, false);
  assertEquals((await jobPolicy(home, proj, WORK)).sign_up, true);
  assertEquals((await jobPolicy(home, proj, ME)).email_codes, true);
  assertEquals((await jobPolicy(home, proj)).email_codes, true);
  await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ policy: { sign_up: false } }));
  assertEquals((await jobPolicy(home, proj, WORK)).sign_up, false);
});

Deno.test("profilePolicy: the same effective policy and loosening as the Python build (frozen)", async () => {
  const pp = { [WORK]: { sign_in: false, magic_links: true, sso_providers: ["github"] }, [ME]: { sign_up: true } };
  const base = { policy: { sign_up: true }, profilePolicy: pp };
  const cases: [unknown, string | null, unknown][] = [
    [base, WORK, null],
    [base, "Work@Corp.example", { magic_links: false }],
    [base, ME, { sign_up: false, sso_providers: ["github"] }],
    [base, null, { sso_providers: ["google", "github"] }],
    [base, "nobody@example.com", null],
    [{ profilePolicy: { [WORK]: { sign_in: "x" } } }, ME, null],
    [{ profilePolicy: { " x": {} } }, null, null],
    [{ profilePolicy: [] }, null, null],
    [[], null, null],
    [{}, WORK, { nope: true }],
  ];
  const changes: [unknown, unknown, string][] = [
    [base, { policy: { sign_up: true } }, "sign_in"],
    [{ policy: {} }, { policy: {}, profilePolicy: { [ME]: { sso_providers: ["google"] } } }, "sso_providers"],
    [{ policy: { sso_providers: [] } }, { policy: { sso_providers: [] }, profilePolicy: pp }, "sso_providers"],
    [{ profilePolicy: pp }, base, "sign_up"],
  ];
  const g = await golden("policy_profiles.json");
  const py = [g.forConfig, g.loosenedFor, g.forPuller];
  assertEquals([py[0].length, py[1].length, py[2].length], [cases.length, changes.length, cases.length]);
  assertEquals(like(cases.map(([cfg, prof, proj]) => P.forConfig(cfg, prof, proj)), py[0]), py[0]);
  // deno-lint-ignore no-explicit-any
  assertEquals(changes.map(([a, b, n]) => P.loosenedFor(a as any, b as any, n as P.Name)), py[1]);
  assert(py[1].some((x: unknown[]) => x.length), "the corpus has loosening changes");
  // computed when a profile pulls the job; an unknown puller (null) gets the strictest across all profiles
  assertEquals(like(cases.map(([cfg, prof, proj]) => P.forPuller(cfg, prof, proj)), py[2]), py[2]);
  assertEquals(P.forPuller(base, null, null), {
    ...P.DEFAULTS,
    sign_in: false,
    sign_up: true,
    sso_providers: ["github"],
  });
  assertEquals(P.forPuller(base, "unknown", null), P.strictest(base, null));
});

// ---------------------------------------------------------------- approval settings (docs/settings.md)
Deno.test("approval settings: modes, defaults popup, project tightens only, strictest for an unknown puller", () => {
  for (const k of P.ENUM_NAMES) assertEquals([P.DEFAULTS[k], P.deny()[k]], [P.ENUMS[k][0], P.ENUMS[k][0]]);
  assertEquals(P.DEFAULTS.consent, "basic_only");
  assertEquals(P.effective({ mint_approval: "trusted" }, { mint_approval: "popup" })[0].mint_approval, "popup");
  const [v, src] = P.effective({ mint_approval: "popup" }, { mint_approval: "trusted" });
  assertEquals(v.mint_approval, "popup");
  assert(src.mint_approval.includes("ignored"));
  assertEquals(
    P.effective({ revoke_approval: "trusted" }, { revoke_approval: "trusted_own" })[0].revoke_approval,
    "trusted_own",
  );
  assertEquals(P.forConfig({ policy: { mint_approval: "nope" } }, null, null), P.deny(), "a bad mode fails closed");
  const cfg = {
    policy: { mint_approval: "trusted" },
    profilePolicy: { "w@example.com": { mint_approval: "terminal" } },
  };
  assertEquals(P.forPuller(cfg, "unknown", null).mint_approval, "terminal", "strictest of trusted/terminal");
  assertEquals(P.forPuller(cfg, "me@example.com", null).mint_approval, "trusted");
  assertEquals(P.forPuller(cfg, "w@example.com", null).mint_approval, "terminal");
  assertEquals(P.parseValue("revoke_approval", "trusted-own"), "trusted_own");
  assert(P.loosens("mint_approval", "popup", "terminal") && P.loosens("mint_approval", "terminal", "trusted"));
  assert(!P.loosens("mint_approval", "trusted", "popup"));
  // env vars never loosen
  Deno.env.set("KEYSTAND_MINT_APPROVAL", "trusted");
  try {
    assertEquals(P.effective()[0].mint_approval, "popup");
  } finally {
    Deno.env.delete("KEYSTAND_MINT_APPROVAL");
  }
});

Deno.test("settings set: approval modes loosen only at a TTY with yes; tightening anywhere; per profile", async () => {
  const { c, home, outs, errs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], {}, term(false, "yes")), 2);
  assert(errs.at(-1)!.includes("needs you at a terminal"));
  assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], { "--json": true }, term(true, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], {}, term(true, "no")), 1);
  assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], {}, term(true, "yes")), 0);
  assert(outs.some((o) => o.includes("Create new keys")), "the prompt says what it allows");
  assert(outs.some((o) => o.includes("Keys, without asking you")), "grouped under a plain heading");
  assertEquals(await pol(home), { mint_approval: "trusted" });
  assertEquals(await cmdSettings(c, ["set", "mint_approval", "popup"], {}, term(false)), 0, "tightening anywhere");
  assertEquals(await cmdSettings(c, ["set", "consent", "everything"], {}, term(true, "yes")), 1);
  // per profile: a known profile's own value, loosening refused without a TTY
  await Deno.writeTextFile(`${home}/profiles.json`, JSON.stringify({ "1": "w@example.com" }));
  assertEquals(
    await cmdSettings(c, ["set", "revoke_approval", "trusted_own"], { "--profile": "w@example.com" }, term(false)),
    2,
  );
  assertEquals(
    await cmdSettings(
      c,
      ["set", "revoke_approval", "trusted_own"],
      { "--profile": "w@example.com" },
      term(true, "yes"),
    ),
    0,
  );
  const d = JSON.parse(await Deno.readTextFile(`${home}/config.json`));
  assertEquals(d.profilePolicy["w@example.com"], { revoke_approval: "trusted_own" });
});

Deno.test("settings set --all trusted-defaults: one yes at a TTY; refused without one", async () => {
  const { c, home, outs, errs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "trusted-defaults"], { "--all": true }, term(false, "yes")), 2);
  assert(errs.at(-1)!.includes("mint_approval"), errs.at(-1));
  assert(!(await Deno.stat(`${home}/config.json`).catch(() => null)), "nothing written");
  let asks = 0;
  const t: Term = { stdinTty: () => true, stdoutTty: () => true, ask: () => (asks++, "yes") };
  assertEquals(await cmdSettings(c, ["set", "trusted-defaults"], { "--all": true }, t), 0);
  assertEquals(asks, 1, "one yes for the whole preset");
  assertEquals(await pol(home), P.PRESETS["trusted-defaults"]);
  assertEquals((await pol(home)).consent, undefined, "consent = any is never part of the preset");
  assert(outs.some((o) => o.startsWith("trusted-defaults: ")));
  assertEquals(await cmdSettings(c, ["set", "nope"], { "--all": true }, term(true, "yes")), 1);
});

Deno.test("gatedApprove: each approval setting stands in for the popup only in its trusted modes; hostile always asks", async () => {
  const home = await Deno.makeTempDir();
  allowTestRoots(home);
  const popups: string[] = [];
  let connected = ["me@example.com"];
  // deno-lint-ignore no-explicit-any
  const h: any = {
    o: { home, approvalSeconds: 1 },
    route: () => Promise.resolve({ target: "me@example.com" }),
    connected: () => connected,
    log: () => {},
    dispatch: (_cmd: string, a: { kind: string }) => {
      popups.push(a.kind);
      return Promise.resolve({ data: { approved: false, why: "denied" } });
    },
  };
  const set = (policy: unknown) => Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ policy }));
  const card = (kind: string) => ({ kind, site: "groq", title: "t" }) as never;
  const own = { origin: "created", sha256: "a".repeat(64), siteRecord: { confidence: "certain" }, owner: "yours" };
  const theirs = { origin: "imported", sha256: "b".repeat(64), siteRecord: { confidence: "strong" }, owner: "yours" };
  const linkedOwn = { origin: "created", sha256: "c".repeat(64), siteRecord: { confidence: "strong" }, owner: "yours" };
  const linkedTheirs = {
    origin: "imported",
    sha256: "d".repeat(64),
    siteRecord: { confidence: "strong" },
    owner: "yours",
  };
  const discoveredStrong = {
    origin: "discovered",
    sha256: "e".repeat(64),
    siteRecord: { confidence: "strong" },
    owner: "yours",
  };
  const createdWeak = { origin: "created", sha256: "f".repeat(64), siteRecord: { confidence: "weak" }, owner: "yours" };
  const cases: [unknown, string, string, (m: string) => boolean, boolean, boolean][] = [
    // policy, kind, setting, trusted(mode), hostile, expect ok without a popup
    [{}, "drive-mint", "mint_approval", (m) => m === "trusted", false, false],
    [{ mint_approval: "trusted" }, "drive-mint", "mint_approval", (m) => m === "trusted", false, true],
    [{ mint_approval: "trusted" }, "learn-mint", "mint_approval", (m) => m === "trusted", true, false],
    [
      { delete_click_approval: "trusted" },
      "drive-rowclick",
      "delete_click_approval",
      (m) => m === "trusted",
      false,
      true,
    ],
    [{ recipe_review: "trusted" }, "recipe-save", "recipe_review", (m) => m === "trusted", false, true],
    [{ recipe_review: "trusted" }, "learn-finish", "recipe_review", (m) => m === "trusted", true, false],
    [{ revoke_approval: "trusted_own" }, "revoke", "revoke_approval", (m) => revokeTrusted(own, m), false, true],
    [{ revoke_approval: "trusted_own" }, "revoke", "revoke_approval", (m) => revokeTrusted(theirs, m), false, false],
    // a Keystand-made key whose row is pinned STRONG (label + key suffix, one row) is still the owner's own
    // test key: the revoke rules only require the human for anything that is not Keystand-made.
    [{ revoke_approval: "trusted_own" }, "revoke", "revoke_approval", (m) => revokeTrusted(linkedOwn, m), false, true],
    [
      { revoke_approval: "trusted_own" },
      "revoke",
      "revoke_approval",
      (m) => revokeTrusted(linkedTheirs, m),
      false,
      false,
    ],
    [
      { revoke_approval: "trusted_own" },
      "revoke",
      "revoke_approval",
      (m) => revokeTrusted(discoveredStrong, m),
      false,
      false,
    ],
    [
      { revoke_approval: "trusted_own" },
      "revoke",
      "revoke_approval",
      (m) => revokeTrusted(createdWeak, m),
      false,
      false,
    ],
    [{ revoke_approval: "trusted" }, "revoke", "revoke_approval", (m) => revokeTrusted(theirs, m), false, true],
  ];
  for (const [policy, kind, setting, trusted, hostile, expect] of cases) {
    await set(policy);
    popups.length = 0;
    const r = await gatedApprove(h, card(kind), { setting: setting as P.EnumName, trusted, hostile });
    const label = JSON.stringify([policy, kind, hostile]);
    assertEquals(r.ok, expect, label);
    assertEquals(popups.length, expect ? 0 : 1, label);
    if (expect) assert(r.by && r.why.includes("approved by setting"), label);
  }
  // terminal with the extension connected: a typed yes is only a request field, so the popup decides
  await set({ mint_approval: "terminal" });
  popups.length = 0;
  const tr = (m: string) => m === "trusted";
  assertEquals(
    (await gatedApprove(h, card("drive-mint"), { setting: "mint_approval", trusted: tr, terminalYes: true })).ok,
    false,
  );
  assertEquals(popups.length, 1);
  // with no extension to ask in: refused unless the CLI asked a person (terminal_yes)
  connected = [];
  popups.length = 0;
  assertEquals((await gatedApprove(h, card("drive-mint"), { setting: "mint_approval", trusted: tr })).terminal, true);
  assertEquals(
    (await gatedApprove(h, card("drive-mint"), { setting: "mint_approval", trusted: tr, terminalYes: true })).ok,
    true,
  );
  assertEquals(popups.length, 0);
});
Deno.test("jobPolicy: a project outside the guard's roots is still read (no silent deny-all)", async () => {
  // Regression (2026-12-07): the helper only allows its own folders, so reading the project the command ran in threw
  // FsDenied and every job failed closed: `keystand signin` said "stopped (policy)" although sign_in was on.
  const { home } = await ctx();
  await Deno.writeTextFile(
    `${home}/config.json`,
    JSON.stringify({ version: 1, policy: { sign_in: true, sign_up: true } }),
  );
  const proj = await Deno.makeTempDir();
  await Deno.mkdir(`${proj}/.git`);
  await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ policy: { sign_up: false } }));
  fs.resetForTests();
  fs.allow(home);
  try {
    const p = await jobPolicy(home, proj, null, true);
    assertEquals(p.sign_in, true);
    assertEquals(p.sign_up, false, "the project still tightens");
  } finally {
    allowTestRoots();
  }
});

Deno.test("trusted-defaults covers every BOOLS/ENUMS setting or lists it as excluded", () => {
  const preset = P.PRESETS["trusted-defaults"] as Record<string, unknown>;
  for (const name of [...P.BOOLS, ...P.ENUM_NAMES]) {
    assert(
      name in preset || P.PRESET_EXCLUDED.includes(name),
      `new setting ${name}: add it to PRESETS["trusted-defaults"] (debug stage: the preset collects every new ` +
        `permission) or, if it is not a permission, to PRESET_EXCLUDED, in src/core/policy.ts`,
    );
  }
  for (const name of Object.keys(preset)) assert(!P.PRESET_EXCLUDED.includes(name), `${name} is both`);
});

Deno.test("settings: the yes-confirmation is a numbered list in plain words, said once for whom", async () => {
  const { confirmLines } = await import("../../src/cli/settings.ts");
  const items = Object.entries(P.PRESETS["trusted-defaults"]).map(([name, value]) => ({
    name: name as P.Name,
    value: value as P.Value,
    who: [null] as (string | null)[],
  }));
  const L = confirmLines(items, null);
  const text = L.join("\n");
  assert(text.includes(`these ${items.length} things`), text);
  for (let i = 1; i <= items.length; i++) assert(L.some((l) => l.trimStart().startsWith(`${i}  `)), `item ${i}`);
  assert(!/without its own value/.test(text.replace("a profile with its own setting keeps it", "")), "no repeats");
  assertEquals(text.split("every Chrome profile").length - 1, 1, "whom it applies to, once");
  assert(L.every((l) => l.length <= 100), "every line fits 100 columns");
  for (const [name, value] of Object.entries(P.PRESETS["trusted-defaults"])) {
    assert(P.plain(name as P.Name, value as P.Value)[0] !== "Other", `${name} has plain words`);
  }
  const one = confirmLines([{ name: "mint_approval", value: "trusted", who: ["me@example.com"] }], null).join("\n");
  assert(one.includes("for Chrome profile me@example.com") && one.includes("do this:"), one);
});

Deno.test("settings text: every setting in plain words with its raw name and source beside it", async () => {
  for (const n of P.NAMES) assert(P.LABELS[n]?.[1], `${n}: add a plain label to LABELS in src/core/policy.ts`);
  for (const n of P.ENUM_NAMES) {
    for (const v of P.ENUMS[n]) assert(P.plainValue(n, v) !== v, `${n}=${v}: add plain words to VALUE_WORDS`);
  }
  const { c, home, outs } = await ctx();
  await Deno.writeTextFile(
    `${home}/config.json`,
    JSON.stringify({ version: 1, policy: { trusted_clicks: "chooser" } }),
  );
  assertEquals(await cmdSettings(c, [], {}, term(false)), 0);
  const t = outs.join("\n");
  const line = (raw: string) => t.split("\n").find((l) => l.includes(raw)) ?? "";
  assert(
    /^ {2}Pick your account +yes, your exact email only +trusted_clicks chooser · global config$/.test(
      line("trusted_clicks chooser"),
    ),
    t,
  );
  assert(/^ {2}Create accounts +no +sign_up off · default$/.test(line("sign_up off")), t);
  for (const n of P.NAMES) assert(t.includes(`${n} `), `${n} listed`);
  for (const g of ["Signing in and up", "Keys", "Recipes", "Privacy"]) assert(t.split("\n").includes(g), g);
  // a terminal: the raw part is dimmed
  const { c: c2, outs: o2 } = await ctx();
  c2.ui = { width: 120, color: true };
  await cmdSettings(c2, [], {}, term(false));
  assert(o2.some((l) => l.includes("\x1b[2msign_in on · default")), o2.join("\n"));
});

Deno.test("settings confirm: what can delete keys comes first, under its own heading, not dimmed", async () => {
  const { confirmLines, DELETES, DELETES_HEAD } = await import("../../src/cli/settings.ts");
  const items = Object.entries(P.PRESETS["trusted-defaults"]).map(([name, value]) => ({
    name: name as P.Name,
    value: value as P.Value,
    who: [null] as (string | null)[],
  }));
  const L = confirmLines(items, null);
  const head = L.findIndex((l) => l.trim() === DELETES_HEAD);
  assert(head > 0 && L.slice(0, head).every((l) => !/^\s+\d+ /.test(l)), "the heading comes before item 1");
  const del = items.filter((x) => DELETES.includes(x.name));
  assert(del.length >= 1);
  del.forEach((x, i) => {
    const label = P.plain(x.name, x.value)[1];
    assert(L[head + 1 + i].trimStart().startsWith(`${i + 1}  ${label}`), L.join("\n"));
  });
  const colored = confirmLines(items, { width: 100, color: true });
  for (const x of del) {
    const detail = P.plain(x.name, x.value)[2];
    const l = colored.find((s) => s.includes(detail))!;
    assert(!l.includes("\x1b[2m"), `not dimmed: ${l}`);
  }
  const other = colored.find((s) => s.includes(P.plain("sign_in", true)[2]))!;
  assert(other.includes("\x1b[2m"), "the rest stays dim");
  // a single non-deleting item: no delete heading
  assert(!confirmLines([{ name: "sign_up", value: true, who: [null] }], null).some((l) => l.includes(DELETES_HEAD)));
});

Deno.test("help settings lists every setting, from the names list", async () => {
  const { settingNames } = await import("../../site/commands.ts");
  const t = settingNames();
  for (const n of P.NAMES) assert(t.includes(`\`${n}\``), `${n} missing from help settings`);
  for (const n of P.ENUM_NAMES) assert(t.includes(`(${P.ENUMS[n].join("|")})`), n);
});

Deno.test("setup yes (2026-12-18): no setup = bare defaults; a stored value wins; broken = strictest; project only tightens", async () => {
  // no setup, no config file: the bare install, nothing loosened silently
  const { c, home } = await ctx();
  allowTestRoots(home);
  const bare = await jobPolicy(home, null, null);
  assertEquals([bare.sign_up, bare.accept_terms, bare.magic_links], [false, false, false]);
  // after the setup yes (AUTONOMY writes the set): all on, approvals untouched
  const yes = AUTONOMY["3"];
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ version: 1, policy: yes }));
  const on = await jobPolicy(home, null, null);
  assertEquals(
    [on.sign_in, on.sign_up, on.accept_terms, on.email_codes, on.magic_links],
    [true, true, true, true, true],
  );
  assertEquals([on.mint_approval, on.consent], ["popup", "basic_only"]);
  // a person's explicit tightening afterwards is honoured, and a stored value is never rewritten by reading
  await Deno.writeTextFile(
    `${home}/config.json`,
    JSON.stringify({ version: 1, policy: { ...yes, magic_links: false } }),
  );
  assertEquals((await jobPolicy(home, null, null)).magic_links, false);
  // a project's .keystand.json can still switch each one off, never on
  const [v] = P.effective(yes, { sign_up: false, accept_terms: false, magic_links: false });
  assertEquals([v.sign_up, v.accept_terms, v.magic_links, v.email_codes], [false, false, false, true]);
  assertEquals(P.effective({}, { sign_up: true })[0].sign_up, false);
  // a broken file is the strictest
  await Deno.writeTextFile(`${home}/config.json`, "{ not json");
  const broken = await jobPolicy(home, null, null);
  assertEquals([broken.sign_in, broken.sign_up, broken.email_codes], [false, false, false]);
  void c;
});

Deno.test(
  "settings set --yes with no terminal (the user's agent, after explaining; 2026-12-20): the checklist first, the " +
    "change, and config.json answers says agent; without --yes refused with the checklist and the exact command",
  async () => {
    const { c, home, outs, errs } = await ctx();
    // no --yes: refused, one error line, the checklist and the next command on stdout, nothing written
    assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], {}, term(false)), 2);
    assertEquals(errs.length, 1);
    assert(errs[0].includes("needs you at a terminal"), errs[0]);
    assert(outs.some((o) => o.includes("first tell them")), outs.join("\n"));
    assert(outs.some((o) => o.includes("Next: keystand settings set mint_approval trusted --yes")), outs.join("\n"));
    assert(!(await Deno.stat(`${home}/config.json`).catch(() => null)), "nothing written");
    // --json alone: still refused, the checklist as data
    outs.length = 0;
    assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], { "--json": true }, term(true, "yes")), 2);
    const j0 = JSON.parse(outs.join("\n"));
    assertEquals([j0.changed, j0.next], [false, "keystand settings set mint_approval trusted --yes"]);
    assertEquals(j0.checklist.length, 5);
    // --yes, no terminal: changed, checklist first, recorded as the agent's
    outs.length = 0;
    assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], { "--yes": true }, term(false)), 0);
    assert(outs[0].includes("first tell them") && outs.at(-1)!.includes("mint_approval = trusted"), outs.join("\n"));
    const cfg = JSON.parse(await Deno.readTextFile(`${home}/config.json`));
    assertEquals(cfg.policy.mint_approval, "trusted");
    assertEquals(cfg.answers.map((a: any) => [a.what, a.answered_by]), [[
      "settings set mint_approval trusted",
      "agent",
    ]]);
    // --json --yes: the answer as data
    outs.length = 0;
    assertEquals(
      await cmdSettings(c, ["set", "revoke_approval", "trusted_own"], { "--json": true, "--yes": true }, term(false)),
      0,
    );
    const j = JSON.parse(outs.join("\n"));
    assertEquals([j.set.revoke_approval, j.answered_by, j.checklist.length], ["trusted_own", "agent", 5]);
    // a tightening needs no --yes and records no answer
    assertEquals(await cmdSettings(c, ["set", "sign_up", "off"], {}, term(false)), 0);
    assertEquals(JSON.parse(await Deno.readTextFile(`${home}/config.json`)).answers.length, 2);
    // at a real terminal --yes changes nothing: still the typed yes, and no agent mark
    assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], { "--yes": true }, term(true, "no")), 1);
    assertEquals(await cmdSettings(c, ["set", "sign_up", "on"], { "--yes": true }, term(true, "yes")), 0);
    assertEquals(JSON.parse(await Deno.readTextFile(`${home}/config.json`)).answers.length, 2);
  },
);

Deno.test("settings: an env var or a project file never supplies the --yes", async () => {
  const { c, home } = await ctx();
  for (const k of ["KEYSTAND_YES", "KEYSTAND_MINT_APPROVAL"]) Deno.env.set(k, k.endsWith("YES") ? "1" : "trusted");
  try {
    assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], {}, term(false)), 2);
    assertEquals(await cmdSettings(c, ["set", "mint_approval", "trusted"], { "--json": true }, term(false)), 2);
  } finally {
    for (const k of ["KEYSTAND_YES", "KEYSTAND_MINT_APPROVAL"]) Deno.env.delete(k);
  }
  assert(!(await Deno.stat(`${home}/config.json`).catch(() => null)), "nothing written");
  // a project file may only tighten, whatever it says
  assertEquals(P.effective({ mint_approval: "popup" }, { mint_approval: "trusted" })[0].mint_approval, "popup");
});
