// `keystand get <site> --dry-run` vs the Python dry_get_report's frozen answers (tests/deno/_frozen.ts), for every
// first-party recipe and for the ledger cases (reuse, ambiguity, --label, --id, --perm, --new, --to). A temp HOME,
// the ledger below, the fake `security`; the helper port is a dead one. A case whose recipe changed since the freeze
// is checked for its schema and exit code only. The one intentional difference (D10: the report names the helper
// that would run the job) is normalised here, nothing else.
import { assert, assertEquals } from "./_assert.ts";
import { deadPort, fakeTools, ROOT, runEnv } from "./_helpers.ts";
import { frozenEach } from "./_frozen.ts";

const SITES = [...Deno.readDirSync(`${ROOT}/recipes`)].filter((e) => e.isFile && e.name.endsWith(".json"))
  .map((e) => e.name.slice(0, -5)).sort();

const LEDGER = [
  {
    v: 2,
    id: "a1b2c3d4e5f6",
    site: "openrouter",
    status: "active",
    label: "ci-runner",
    hint: "sk-or-v1-…abc",
    sha256: "0".repeat(64),
    createdAt: "2026-12-01T00:00:00+00:00",
    account: "acct-one",
    perms: ["inference:*"],
    scope: {},
    permsSource: "user",
    pointers: [{ store: "keychain", loc: "openrouter:a1b2c3d4e5f6", scope: {}, at: "2026-12-01T00:00:00+00:00" }],
  },
  {
    v: 2,
    id: "b2c3d4e5f6a1",
    site: "openrouter",
    status: "active",
    label: "prod",
    hint: "sk-or-v1-…def",
    sha256: "1".repeat(64),
    createdAt: "2026-12-02T00:00:00+00:00",
    account: "acct-one",
    pointers: [],
  },
  {
    v: 2,
    id: "c3d4e5f6a1b2",
    site: "groq",
    status: "active",
    label: "agent",
    hint: "gsk_…123",
    sha256: "2".repeat(64),
    createdAt: "2026-12-03T00:00:00+00:00",
    validUntil: "2027-03-01",
    validity: "valid",
    perms: ["chat"],
    scope: { project: "p1" },
    permsSource: "user",
    pointers: [{ store: "keychain", loc: "groq:c3d4e5f6a1b2", scope: {}, at: "2026-12-03T00:00:00+00:00" }],
  },
  {
    v: 2,
    id: "d4e5f6a1b2c3",
    site: "groq",
    status: "revoked",
    label: "old",
    hint: "gsk_…999",
    sha256: "3".repeat(64),
    pointers: [],
  },
];

const CASES: Record<string, unknown>[] = [
  ...SITES.map((site) => ({ site })),
  { site: "openrouter", label: "ci-runner" },
  { site: "openrouter", label: "fresh-one" },
  { site: "openrouter", label: "prod", new: true },
  { site: "openrouter", key_id: "a1b2" },
  { site: "openrouter", key_id: "ffff" },
  { site: "openrouter", perms: ["inference:chat"] },
  { site: "groq", perms: ["chat"], scope: { project: "p1" } },
  { site: "groq", perms: ["admin"] },
  { site: "groq", new: true, to: "env" },
  { site: "groq", var: "MY_GROQ_KEY", env: ".env.local" },
  { site: "groq", to: "nosuchstore" },
  { site: "nosuchsite" },
];

const REGISTRY = JSON.parse(Deno.readTextFileSync(`${ROOT}/sites/registry.json`)).sites;
/** What a case's report depends on: the case, the site's recipe and registry entry, the ledger. */
async function dryInput(c: Record<string, any>) {
  const recipe = await Deno.readTextFile(`${ROOT}/recipes/${c.site}.json`).then(JSON.parse, () => null);
  // levels renamed 2026-12-16: the freeze knew key and start-to-revoke as lifecycle
  if (["key", "start-to-revoke"].includes(recipe?.verified?.level)) recipe.verified.level = "lifecycle";
  return { case: c, recipe, registry: REGISTRY[c.site] ?? null, ledger: LEDGER };
}

function tsArgs(c: Record<string, any>): string[] {
  const a = ["get", c.site, "--dry-run"];
  if (c.var) a.push("--var", c.var);
  if (c.env) a.push("--env", c.env);
  if (c.to) a.push("--to", c.to);
  if (c.new) a.push("--new");
  for (const p of c.perms ?? []) a.push("--perm", p);
  for (const [k, v] of Object.entries(c.scope ?? {})) a.push("--scope", `${k}=${v}`);
  if (c.label) a.push("--label", c.label);
  if (c.key_id) a.push("--id", c.key_id);
  return a;
}

// D10: the helper the report tells you to start is the one that would run the job. A new key's lifetime is counted
// from today, and the goldens were frozen on another day: validUntilIfMintedToday compares as "<date>" on both sides.
const DATE_FIELD = /"validUntilIfMintedToday":"\d{4}-\d{2}-\d{2}"/g;
const undated = (x: any) => JSON.parse(JSON.stringify(x).replace(DATE_FIELD, '"validUntilIfMintedToday":"<date>"'));
const normalise = (x: any) =>
  undated(JSON.parse(
    JSON.stringify(x).replaceAll(
      "Start Keystand: keystand start",
      "Start the Keyrack helper: keyrack serve",
    ),
  ));

// the recipe's hash and level name changed with the rename; everything else is compared
const unlevelled = (x: any) =>
  JSON.parse(
    JSON.stringify(x).replace(/sha256:[0-9a-f]{64}/g, "sha256:<recipe>").replace(
      /"level":"(key|start-to-revoke)"/g,
      '"level":"lifecycle"',
    ),
  );

Deno.test("get --dry-run: keyrack.dryrun/1 matches Python (frozen) for every recipe (21+) and the ledger cases", async () => {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-dryrun-" });
  const project = await Deno.makeTempDir({ prefix: "keyrack-deno-dryrun-proj-" });
  await Deno.mkdir(`${home}/.keyrack`, { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(`${home}/.keyrack/ledger.json`, JSON.stringify(LEDGER, null, 2) + "\n");
  const fake = await fakeTools(home);
  const port = deadPort();
  const base = { HOME: home, PATH: fake.path, LANG: "C.UTF-8" };
  const want: any[] = await frozenEach("dryrun_test", "dryrun", await Promise.all(CASES.map(dryInput)));
  assertEquals(want.length, CASES.length);
  let i = 0, compared = 0;
  const statuses = new Set<string>();
  for (const c of CASES) {
    const r = await runEnv(Deno.execPath(), ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, ...tsArgs(c as any)], {
      ...base,
      KEYRACK_NEXT_PORT: String(port),
      KEYRACK_DEV: "1",
    }, project);
    const got = JSON.parse(r.stdout);
    statuses.add(`${got.status}:${got.wouldDo ?? "-"}`);
    const exp = want[i++];
    if (exp === undefined) { // the recipe changed since the freeze: the shape and exit code only
      assertEquals(got.schema, "keystand.dryrun/1");
      assertEquals(r.code, ({ ok: 0, needs_human: 2, error: 1 } as Record<string, number>)[got.status], `${c.site}`);
      continue;
    }
    assertEquals(unlevelled(normalise(got)), unlevelled(undated(exp)), `case ${JSON.stringify(c)}`);
    assertEquals(
      r.code,
      ({ ok: 0, needs_human: 2, error: 1 } as Record<string, number>)[exp.status],
      `exit code ${JSON.stringify(c)}`,
    );
    compared++;
  }
  assert(compared >= 12, `compared ${compared}`);
  assert(SITES.length >= 21);
  // the cases really exercise the branches
  for (
    const s of [
      "needs_human:refuse: several keys match (ambiguous)",
      "needs_human:refuse: --id never mints",
      "needs_human:refuse: the label is taken by a live key",
    ]
  ) assert(statuses.has(s), s);
  await Deno.remove(home, { recursive: true });
  await Deno.remove(project, { recursive: true });
});

Deno.test("get cloudflare --dry-run: --preset, 32-hex ids and Cloudflare permission names are not rejected or mis-matched", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-dryrun-cf-" });
  await Deno.mkdir(`${home}/.keystand`, { recursive: true, mode: 0o700 });
  const mk = (id: string, label: string) => ({
    v: 2,
    id,
    site: "cloudflare",
    status: "active",
    label,
    hint: "cfut_abc…wxyz",
    sha256: id[0].repeat(64),
    createdAt: "2026-12-01T00:00:00+00:00",
    account: "someone@example.com",
    perms: ["dns:edit"],
    scope: { account: "e850db89" },
    permsSource: "cloudflare-api",
    pointers: [{ store: "keychain", loc: `cloudflare:${id}`, scope: {}, at: "2026-12-01T00:00:00+00:00" }],
  });
  await Deno.writeTextFile(
    `${home}/.keystand/ledger.json`,
    JSON.stringify([mk("a1a1a1a1a1a1", "one"), mk("b2b2b2b2b2b2", "two")]) + "\n",
  );
  const fake = await fakeTools(home);
  const env = {
    HOME: home,
    PATH: fake.path,
    LANG: "C.UTF-8",
    KEYSTAND_NEXT_PORT: String(deadPort()),
    KEYSTAND_DEV: "1",
  };
  const run = async (...a: string[]) => {
    const r = await runEnv(
      Deno.execPath(),
      ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, "get", "cloudflare", "--dry-run", ...a],
      env,
      home,
    );
    return JSON.parse(r.stdout);
  };
  const id32 = "e850db897305224a050187c5bce43dce";
  const a = await run("--preset", "master", "--scope", `account=${id32}`);
  assert(!a.problems.some((p: string) => p.includes("scope") || p.includes("invalid")), JSON.stringify(a)); // (the dead port only says: start the helper)
  assert(String(a.wouldDo).startsWith("mint a new key"), a.wouldDo);
  assertEquals(a.want.asked, [`account=${id32}`, "preset=master"]);
  const b = await run("--perm", "Workers R2 Storage Read", "--scope", "ttl=1d");
  assert(!b.problems.some((p: string) => p.includes("scope") || p.includes("invalid")), JSON.stringify(b));
  assert(String(b.wouldDo).startsWith("mint a new key"), b.wouldDo);
  await Deno.remove(home, { recursive: true });
});
