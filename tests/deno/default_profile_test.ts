// The default Chrome profile (settings default_profile): resolution order, a default that isn't connected, and
// settings set/show/unset (setting it needs a human at a terminal typing yes; clearing works anywhere).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import * as S from "../../src/core/siteprofiles.ts";
import { readDefaultProfile } from "../../src/core/defaultprofile.ts";
import { cmdSettings, type Term } from "../../src/cli/settings.ts";
import { allowTestRoots, tempHome } from "./_helpers.ts";
import { Config } from "../../src/core/config.ts";

allowTestRoots();
const A = "alice@example.com", B = "bob@example.com";
const doc = (...rows: [string, string, string | null, string][]) => {
  const d = S.empty();
  for (const [site, profile, account, state] of rows) {
    S.record(d, site, profile, account, state, "scan", "2026-12-01T10:00:00Z");
  }
  return d;
};
const go = (
  o: {
    dflt?: string | null;
    want?: string | null;
    live?: string[];
    site?: string | null;
    d?: S.SitesDoc;
    manual?: S.Manual;
  },
) =>
  S.route(
    o.d ?? S.empty(),
    o.manual ?? {},
    o.want ?? null,
    o.site === undefined ? null : o.site,
    null,
    o.live ?? [A, B],
    o.dflt ?? null,
  );

Deno.test("route order: --profile > default > the single connected > needs a human", () => {
  // flag wins over the default
  assertEquals(go({ want: B, dflt: A }).target, B);
  // the default picks when several are connected and nothing is named (with and without a site)
  assertEquals(go({ dflt: A }).target, A);
  assertEquals(go({ dflt: B, site: "example" }).target, B);
  // case-insensitive, like --profile
  assertEquals(go({ dflt: "ALICE@example.com" }).target, A);
  // a per-site default (profiles set) is the more specific choice and still wins
  assertEquals(go({ dflt: A, site: "example", manual: { example: B } }).target, B);
  // one connected profile: used, the default is not consulted
  assertEquals(go({ dflt: B, live: [A] }).target, A);
  // no default: several connected still stop and say how to choose
  const r = go({});
  assertEquals([r.target, r.kind], [null, "none-signed-in"]);
  assert(r.error!.includes("--profile"));
});

Deno.test("route: a default that isn't connected is said, never replaced by another profile", () => {
  const r = go({ dflt: "carol@example.net", site: "example", d: doc(["example", A, null, "signed-in"]) });
  assertEquals([r.target, r.kind], [null, "default-not-connected"]);
  assert(r.error!.includes("carol@example.net") && r.error!.includes("not connected"));
  assertEquals(r.candidates.map((x) => x.profile), [A, B]);
  // an explicit --profile still works around it
  assertEquals(go({ dflt: "carol@example.net", want: A }).target, A);
});

const term = (tty: boolean, answer: string | null = null): Term => ({
  stdinTty: () => tty,
  stdoutTty: () => tty,
  ask: () => answer,
});
async function ctx() {
  const home = await tempHome();
  const outs: string[] = [], errs: string[] = [];
  const c: any = {
    home,
    places: null,
    repo: null,
    registry: null,
    out: (s = "") => outs.push(s),
    err: (s: string) => errs.push(s),
  };
  // a known profile, as the helper records one
  await Deno.writeTextFile(`${home}/profiles.json`, JSON.stringify({ example: A, other: B }));
  return { c, home, outs, errs };
}

Deno.test("settings set default_profile: needs a human typing yes; unset works anywhere; shown in --json", async () => {
  const { c, home, outs, errs } = await ctx();
  assertEquals(await readDefaultProfile(home), null);
  // an agent (no TTY, or --json) cannot choose it
  assertEquals(await cmdSettings(c, ["set", "default_profile", A], {}, term(false)), 2);
  assert(errs.join("\n").includes("needs you at a terminal"));
  assertEquals(await cmdSettings(c, ["set", "default_profile", A], { "--json": true }, term(true, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "default_profile", A], {}, term(true, "y")), 1, "only yes");
  assertEquals(await readDefaultProfile(home), null);
  assertEquals(await cmdSettings(c, ["set", "default_profile", A.toUpperCase()], {}, term(true, "yes")), 0);
  assertEquals(await readDefaultProfile(home), A, "stored in the known spelling");
  // unknown profiles are refused (typo guard); per-profile is refused; garbage is refused
  assertEquals(await cmdSettings(c, ["set", "default_profile", "nobody@example.org"], {}, term(true, "yes")), 1);
  assertEquals(await cmdSettings(c, ["set", "default_profile", B], { "--profile": A }, term(true, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "default_profile", "a b@c"], {}, term(true, "yes")), 2);
  // shown, text and JSON
  outs.length = 0;
  assertEquals(await cmdSettings(c, [], { "--json": true }), 0);
  const j = JSON.parse(outs.join("\n"));
  assertEquals(j.settings.default_profile, { value: A, source: "config" });
  outs.length = 0;
  assertEquals(await cmdSettings(c, [], {}), 0);
  assert(outs.join("\n").includes(`default_profile ${A}`));
  // config.json still loads (the key is a known global key)
  await Config.load(home);
  // clearing is a tightening: anyone, no TTY
  assertEquals(await cmdSettings(c, ["unset", "default_profile"], { "--json": true }, term(false)), 0);
  assertEquals(await readDefaultProfile(home), null);
  outs.length = 0;
  await cmdSettings(c, [], { "--json": true });
  assertEquals(JSON.parse(outs.join("\n")).settings.default_profile, { value: null, source: "default" });
});

Deno.test("settings set background_tabs: off by default, on and off without a terminal, shown in --json", async () => {
  const { c, home, outs } = await ctx();
  const shown = async () => {
    outs.length = 0;
    assertEquals(await cmdSettings(c, [], { "--json": true }), 0);
    return JSON.parse(outs.join("\n")).settings.background_tabs;
  };
  assertEquals(await shown(), { value: false, source: "default" });
  assertEquals(await cmdSettings(c, ["set", "background_tabs", "on"], {}, term(false)), 0);
  assertEquals(await shown(), { value: true, source: "config" });
  await Config.load(home);
  assertEquals(await cmdSettings(c, ["set", "background_tabs", "maybe"], {}, term(false)), 2);
  assertEquals(await cmdSettings(c, ["unset", "background_tabs"], {}, term(false)), 0);
  assertEquals(await shown(), { value: false, source: "default" });
});

Deno.test("settings set default_profile --yes with no terminal: the user's agent sets it, checklist first, recorded", async () => {
  const { c, home, outs } = await ctx();
  assertEquals(await cmdSettings(c, ["set", "default_profile", A], {}, term(false)), 2);
  assert(outs.some((o) => o.includes(`settings set default_profile ${A} --yes`)), outs.join("\n"));
  assertEquals(await readDefaultProfile(home), null);
  outs.length = 0;
  assertEquals(await cmdSettings(c, ["set", "default_profile", A], { "--yes": true }, term(false)), 0);
  assert(outs[0].includes("first tell them"), outs.join("\n"));
  assertEquals(await readDefaultProfile(home), A);
  const cfg = JSON.parse(await Deno.readTextFile(`${home}/config.json`));
  assertEquals(cfg.answers.map((a: Record<string, string>) => a.answered_by), ["agent"]);
});
