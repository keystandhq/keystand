// Differential: `keyrack-next get <site> --dry-run` vs the Python dry_get_report, for all 21 first-party recipes and
// for the ledger cases (reuse, ambiguity, --label, --id, --perm, --new, --to). Same temp HOME, same ledger, same
// fake `security`; the helper port is a dead one on both sides (the live Python helper is never contacted).
// Intentional differences (tests/deno/DIFFERENCES.md D10) are normalised here and asserted, nothing else.
import { assert, assertEquals } from "./_assert.ts";
import { deadPort, fakeTools, ROOT, runEnv } from "./_helpers.ts";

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

// D10: the helper the report tells you to start is the one that would run the job.
const normalise = (x: any) =>
  JSON.parse(
    JSON.stringify(x).replaceAll(
      "Start the keyrack-next helper: keyrack-next serve",
      "Start the Keyrack helper: keyrack serve",
    ),
  );

Deno.test("get --dry-run: keyrack.dryrun/1 matches Python for every recipe (21+) and the ledger cases", async () => {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-dryrun-" });
  const project = await Deno.makeTempDir({ prefix: "keyrack-deno-dryrun-proj-" });
  await Deno.mkdir(`${home}/.keyrack`, { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(`${home}/.keyrack/ledger.json`, JSON.stringify(LEDGER, null, 2) + "\n");
  const fake = await fakeTools(home);
  const port = deadPort();
  const base = { HOME: home, PATH: fake.path, LANG: "C.UTF-8" };
  const py = await runEnv(
    "python3",
    [`${ROOT}/tests/deno/py_oracle.py`, "dryrun"],
    { ...base, KEYRACK_ORACLE_HOME: home },
    project,
    JSON.stringify({ port, cwd: project, cases: CASES }),
  );
  assert(py.code === 0, py.stderr);
  const want: any[] = JSON.parse(py.stdout);
  assertEquals(want.length, CASES.length);
  let i = 0, compared = 0;
  for (const c of CASES) {
    const r = await runEnv(Deno.execPath(), ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, ...tsArgs(c as any)], {
      ...base,
      KEYRACK_NEXT_PORT: String(port),
      KEYRACK_DEV: "1",
    }, project);
    const got = JSON.parse(r.stdout);
    const exp = want[i++];
    assertEquals(normalise(got), exp, `case ${JSON.stringify(c)}`);
    assertEquals(
      r.code,
      ({ ok: 0, needs_human: 2, error: 1 } as Record<string, number>)[exp.status],
      `exit code ${JSON.stringify(c)}`,
    );
    compared++;
  }
  assertEquals(compared, SITES.length + 12);
  assert(SITES.length >= 21);
  // the cases really exercise the branches
  const statuses = new Set(want.map((w) => `${w.status}:${w.wouldDo ?? "-"}`));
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
