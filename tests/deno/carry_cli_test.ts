// CLI rules carried over from tests/test_cli.py and tests/test_cli_stores.py when the Python build was removed:
// `revoke --json` envelopes (an ambiguous reference never reaches the helper, no --yes asks the human, an already
// revoked key is ok, no helper is helper_down), `recipe lint` exit codes, and get with no helper.
// The CLI runs from source with a temp HOME and a dead helper port; nothing reaches a browser or the network.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { deadPort, FIX, ROOT, tempHome, tsCli } from "./_helpers.ts";

const HINT = "ex_AbCdEfGh…wxyz";
const SEED = [
  {
    v: 2,
    id: "abcd11112222",
    site: "example",
    status: "active",
    label: "one",
    hint: HINT,
    account: "me@example.org",
    pointers: [],
    pending: [],
  },
  { v: 2, id: "abcd33334444", site: "example", status: "active", label: "two", hint: HINT, pointers: [], pending: [] },
  {
    v: 2,
    id: "beef55556666",
    site: "example",
    status: "revoked",
    label: "old",
    pointers: [{ store: "env", loc: "p-00000000:EXAMPLE_API_KEY", scope: {}, at: "" }],
    pending: [],
  },
];

async function home() {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand`);
  await Deno.writeTextFile(`${h}/.keystand/ledger.json`, JSON.stringify(SEED));
  const port = String(deadPort());
  const cli = async (...a: string[]) => {
    const r = await tsCli(a, h, h, { env: { KEYSTAND_NEXT_PORT: port } });
    let j: any = null;
    try {
      j = JSON.parse(r.stdout);
    } catch { /* text */ }
    return { ...r, j };
  };
  return { h, cli };
}

Deno.test("revoke --json: an ambiguous prefix is refused with candidates (exit 2) before any helper call", async () => {
  const { cli } = await home();
  const r = await cli("revoke", "abcd", "--yes", "--json");
  assertEquals([r.code, r.j.status, r.j.reason, r.j.schema], [2, "needs_human", "ambiguous", "keystand.result/1"]);
  assertEquals(r.j.candidates.map((c: any) => c.key_id).sort(), ["abcd11112222", "abcd33334444"]);
});

Deno.test("revoke --json: without --yes asks the human (exit 2) and names the exact command", async () => {
  const { cli } = await home();
  const r = await cli("revoke", "one", "--json");
  assertEquals([r.code, r.j.status, r.j.reason], [2, "needs_human", "needs_confirmation"]);
  assert(String(r.j.human.then).includes("revoke abcd11112222 --yes"), JSON.stringify(r.j.human));
  const t = await cli("revoke", "one");
  assert(t.code !== 0 && (t.stderr + t.stdout).includes("--yes"), t.stderr + t.stdout);
});

Deno.test("revoke --json: already revoked is ok without a helper; unknown is not_found; no helper is helper_down", async () => {
  const { cli } = await home();
  let r = await cli("revoke", "beef", "--yes", "--json");
  assertEquals([r.code, r.j.status, r.j.already], [0, "ok", true]);
  r = await cli("revoke", "nope", "--yes", "--json");
  assertEquals([r.code, r.j.reason], [1, "not_found"]);
  r = await cli("revoke", "one", "--yes", "--json");
  assertEquals([r.code, r.j.reason], [1, "helper_down"]);
});

Deno.test("get without a helper needs a human (exit 2), writes no .env and leaves the ledger as it was", async () => {
  const { cli, h } = await home();
  const before = await Deno.readTextFile(`${h}/.keystand/ledger.json`);
  const r = await cli("get", "groq", "--json", "--env", `${h}/.env`);
  assertEquals([r.code, r.j.status], [2, "needs_human"]);
  assert(!(await Deno.stat(`${h}/.env`).then(() => true, () => false)), "a .env was written");
  const after = JSON.parse(await Deno.readTextFile(`${h}/.keystand/ledger.json`));
  assertEquals(after.map((e: any) => e.id), JSON.parse(before).map((e: any) => e.id));
});

Deno.test("recipe lint: the repo passes (exit 0); an off-domain check fails (exit 1) naming check.url", async () => {
  const h = await tempHome();
  const ok = await tsCli(["recipe", "lint"], h, ROOT);
  assertEquals(ok.code, 0, ok.stdout + ok.stderr);
  const bad = await tsCli(["recipe", "lint", `${FIX}/bad/off-domain-check.json`], h, ROOT);
  assertEquals(bad.code, 1);
  assert(bad.stdout.includes("check.url"), bad.stdout);
});

Deno.test("get: only the global config's forward_env variables travel to the helper (never anything else)", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand`);
  await Deno.writeTextFile(
    `${h}/.keystand/config.json`,
    JSON.stringify({ install_salt: "ab".repeat(16), stores: { op: { forward_env: ["OP_SERVICE_ACCOUNT_TOKEN"] } } }),
  );
  await Deno.writeTextFile(`${h}/.keystand.json`, JSON.stringify({ stores: ["env"], store_options: {} }));
  const seen: any[] = [];
  const ac = new AbortController();
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, signal: ac.signal, onListen: () => {} }, async (r) => {
    if (new URL(r.url).pathname === "/p4/get") seen.push(await r.json());
    else await r.body?.cancel();
    return Response.json({ ok: true, result: { schema: "keystand.result/1", status: "ok", action: "reused" } });
  });
  try {
    await tsCli(["get", "groq", "--json", "--env", `${h}/.env`], h, h, {
      env: {
        KEYSTAND_NEXT_PORT: String(srv.addr.port),
        OP_SERVICE_ACCOUNT_TOKEN: "ops_placeholder",
        BW_SESSION: "not-forwarded",
      },
    });
  } finally {
    ac.abort();
    await srv.finished;
  }
  assertEquals(seen.length, 1);
  assertEquals(seen[0].fwd_env, { OP_SERVICE_ACCOUNT_TOKEN: "ops_placeholder" });
});
