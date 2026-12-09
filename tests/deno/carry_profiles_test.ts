// Which Chrome profile runs a job, carried over from tests/test_profiles.py (RouteTest, StoreTest) when the Python
// build was removed: never a guess; manual > account > the one signed in; sites.json shapes. Pure functions.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import * as S from "../../src/core/siteprofiles.ts";
import * as P from "../../src/core/policy.ts";

const A = "alice@example.com", B = "bob@example.com", C = "carol@example.net";
type R = [string, string, string | null, string, string];

function doc(...rows: R[]): S.SitesDoc {
  const d = S.empty();
  for (const [site, profile, account, state, source] of rows) {
    S.record(d, site, profile, account, state, source, "2026-12-01T10:00:00Z");
  }
  return d;
}
const go = (
  d: S.SitesDoc,
  o: { manual?: S.Manual; want?: string | null; site?: string | null; account?: string | null; live?: string[] } = {},
) =>
  S.route(
    d,
    o.manual ?? {},
    o.want ?? null,
    o.site === undefined ? "example" : o.site,
    o.account ?? null,
    o.live ?? [A, B],
  );

Deno.test("route: a manual mapping wins over scans, but only for a connected profile", () => {
  let r = go(doc(["example", A, "a@site.example.com", "signed-in", "scan"]), { manual: { example: B } });
  assertEquals([r.target, r.error], [B, null]);
  r = go(doc(["example", A, null, "signed-in", "scan"]), { manual: { example: C } });
  assertEquals(r.target, A);
});

Deno.test("route: exactly one signed in is used; several refuse and say how to choose", () => {
  assertEquals(
    go(doc(["example", A, null, "signed-out", "scan"], ["example", B, "b@site.example.com", "signed-in", "scan"]))
      .target,
    B,
  );
  const r = go(doc(
    ["example", A, "work@site.example.com", "signed-in", "scan"],
    ["example", B, "home@site.example.com", "signed-in", "mint"],
  ));
  assertEquals([r.target, r.kind], [null, "ambiguous"]);
  for (
    const want of [
      `${A} (as work@site.example.com)`,
      `${B} (as home@site.example.com)`,
      "--profile",
      "--account",
      "keystand profiles set example",
    ]
  ) assert(r.error!.includes(want), want);
  assertEquals(r.candidates.map((c) => c.profile), [A, B]);
});

Deno.test("route: --account picks the profile signed in as it; nobody has it -> refused, not guessed", () => {
  const two = doc(
    ["example", A, "work@site.example.com", "signed-in", "scan"],
    ["example", B, "home@site.example.com", "signed-in", "scan"],
  );
  assertEquals(go(two, { account: "HOME@site.example.com" }).target, B);
  const r = go(doc(["example", A, "work@site.example.com", "signed-in", "scan"]), { account: "who@site.example.com" });
  assertEquals([r.target, r.kind], [null, "no-account"]);
  assert(r.error!.includes("keystand profiles scan example"), r.error!);
  assertEquals(
    go(doc(["example", A, "work@site.example.com", "signed-out", "scan"]), { account: "work@site.example.com" }).kind,
    "no-account",
  );
});

Deno.test("route: --profile with --account; an explicit profile beats everything; no match is refused", () => {
  const d = doc(
    ["example", A, "x@site.example.com", "signed-in", "scan"],
    ["example", B, "x@site.example.com", "signed-in", "scan"],
  );
  assertEquals(go(d, { want: "bob", account: "x@site.example.com" }).target, B);
  assertEquals(go(d, { account: "x@site.example.com" }).kind, "ambiguous");
  const one = doc(["example", A, null, "signed-in", "scan"]);
  assertEquals(go(one, { manual: { example: A }, want: "bob" }).target, B);
  assertEquals(go(one, { want: "nobody" }).kind, "no-match");
});

Deno.test("route: nobody signed in with several connected refuses; one connected or one possible is used", () => {
  const r = go(doc(["example", A, null, "signed-out", "scan"], ["example", B, null, "signed-out", "scan"]));
  assert(r.target === null && r.error!.includes("several Chrome profiles") && r.error!.includes(A));
  assert(r.error!.includes("keystand profiles set example"), r.error!);
  assert(go(S.empty()).error!.includes("several Chrome profiles"));
  assertEquals(go(doc(["example", A, null, "signed-out", "scan"]), { live: [A] }).target, A);
  assertEquals(go(doc(["example", A, null, "signed-out", "scan"])).target, B);
  assertEquals(go(doc(["example", C, null, "signed-in", "scan"], ["example", A, null, "signed-in", "scan"])).target, A);
  const none = go(S.empty(), { live: [] });
  assertEquals([none.target, none.error], [null, null]);
  assert(go(S.empty(), { site: null }).error!.includes("--profile"));
  assertEquals(go(S.empty(), { site: null, live: [A] }).target, A);
});

Deno.test("sites.json: legacy shapes migrate, garbage gives an empty document", () => {
  const d = S.normalize({
    openai: B,
    stripe: [{ profile: A, account: "me@site.example.com", state: "signed-in", source: "scan" }],
  });
  assertEquals(d.schema, S.SCHEMA);
  assertEquals([d.sites.openai[0].source, d.sites.openai[0].state], ["manual", "unknown"]);
  assertEquals(d.sites.stripe[0].account, "me@site.example.com");
  for (const raw of [null, [], "x", { sites: 5 }, { schema: S.SCHEMA, sites: { a: [{ nope: 1 }, 3] } }]) {
    const e = S.normalize(raw);
    assertEquals([e.profiles, e.sites], [{}, {}], JSON.stringify(raw));
  }
});

Deno.test("sites.json: one row per site and profile; a mint keeps the account it didn't re-read", () => {
  const d = S.empty();
  S.record(d, "example", A, "a@site.example.com", "signed-in", "scan", "2026-12-01T10:00:00Z");
  S.record(d, "example", A, null, "signed-out", "scan", "2026-12-02T10:00:00Z");
  assertEquals([d.sites.example.length, d.sites.example[0].state], [1, "signed-out"]);
  const m = doc(["example", A, "a@site.example.com", "signed-in", "scan"]);
  S.record(m, "example", A, null, "signed-in", "mint");
  assertEquals([m.sites.example[0].account, m.sites.example[0].source], ["a@site.example.com", "mint"]);
});

Deno.test("sites.json: rowsFor marks manual rows and adds missing pairs; touchProfile records first and throttles", () => {
  const rows = S.rowsFor(doc(["example", A, "a@site.example.com", "signed-in", "scan"]), { example: A, other: B });
  const by: Record<string, any> = Object.fromEntries(rows.map((r: any) => [`${r.site}|${r.profile}`, r]));
  const ea = by[`example|${A}`], ob = by[`other|${B}`];
  assertEquals([ea.source, ea.via, ea.state], ["manual", "scan", "signed-in"]);
  assertEquals([ob.source, ob.state], ["manual", "unknown"]);
  const d = S.empty();
  assert(S.touchProfile(d, A, "2026-12-01T10:00:00Z"));
  assert(!S.touchProfile(d, A, "2026-12-01T10:01:00Z"));
  assert(S.touchProfile(d, A, "2026-12-01T10:10:00Z"));
  assertEquals(d.profiles[A], { firstSeen: "2026-12-01T10:00:00Z", lastSeen: "2026-12-01T10:10:00Z" });
  assert(!S.touchProfile(d, "unknown", "2026-12-01T10:10:00Z"));
});

// tests/test_policy.py PresetCoverageTest.test_preset_values_are_loosening
Deno.test("settings: every trusted-defaults value loosens its setting (never the default)", () => {
  for (const [name, v] of Object.entries(P.PRESETS["trusted-defaults"] as Record<string, unknown>)) {
    const en = (P.ENUMS as Record<string, readonly string[]>)[name];
    if (en) assert(en.indexOf(v as string) > 0, `${name}: ${v}`);
    else if (name !== "sso_providers") assertEquals(v, name === "sso_popups" ? "on" : true, name);
  }
});

Deno.test("route: --account naming a profile whose site login the site never shows (Cloudflare) picks that signed-in profile", () => {
  const d = doc(["cloudflare", A, null, "signed-in", "scan"], ["cloudflare", B, null, "signed-out", "scan"]);
  assertEquals(go(d, { site: "cloudflare", account: A }).target, A);
  // never a guess: the other profile is signed out; a name that matches nobody is still refused
  assertEquals(go(d, { site: "cloudflare", account: B }).target, null);
  assertEquals(go(d, { site: "cloudflare", account: C }).target, null);
  // two signed-in profiles with unknown accounts: only the one the name matches
  const d2 = doc(["cloudflare", A, null, "signed-in", "scan"], ["cloudflare", B, null, "signed-in", "scan"]);
  assertEquals(go(d2, { site: "cloudflare", account: B }).target, B);
});
