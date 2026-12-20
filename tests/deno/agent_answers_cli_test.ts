// The user's own agent answers an approval for them (decided 2026-12-20 by the maintainer, docs/invariants.md "Human
// in the loop"): with no terminal, `get --yes` and `revoke --yes` are the yes a person would type when there is no
// popup to ask in (Playwright, no Keystand extension). The CLI sends terminal_yes with answered_by "flag" (recorded as
// --yes, never as a person); without --yes nothing is answered and the next step names the command. Each answer goes
// once: the request is sent at most twice. The CLI runs from source with no terminal against a fake helper on a random
// port that records each request body; nothing reaches a browser or the network.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { tempHome, tsCli } from "./_helpers.ts";

const TOKEN = "ab".repeat(32);
const SEED = [
  { v: 2, id: "abcd11112222", site: "example", status: "active", label: "one", pointers: [], pending: [] },
];

async function rig(answer: (path: string, body: any, n: number) => [number, any]) {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand/next`, { recursive: true });
  await Deno.writeTextFile(`${h}/.keystand/ledger.json`, JSON.stringify(SEED));
  await Deno.writeTextFile(`${h}/.keystand/next/cli.token`, TOKEN + "\n");
  const seen: { path: string; body: any }[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const path = new URL(req.url).pathname;
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    if (req.headers.get("X-Keystand-Token") !== TOKEN) return Response.json({ error: "unauthorized" }, { status: 401 });
    if (!path.startsWith("/p4/")) return Response.json({ error: "not here" }, { status: 404 });
    seen.push({ path, body });
    const [st, b] = answer(path, body, seen.filter((s) => s.path === path).length);
    return Response.json(b, { status: st });
  });
  const port = String((server.addr as Deno.NetAddr).port);
  const cli = async (...a: string[]) => {
    const r = await tsCli(a, h, h, { env: { KEYSTAND_NEXT_PORT: port, KEYSTAND_DEV: "1", DO_NOT_TRACK: "1" } });
    let j: any = null;
    try {
      j = JSON.parse(r.stdout);
    } catch { /* text */ }
    return { ...r, j };
  };
  return { h, cli, seen, stop: () => server.shutdown() };
}

const needsTerminal = {
  schema: "keystand.result/1",
  status: "needs_human",
  reason: "needs-terminal",
  error: "not approved: this needs your yes",
};
const revokedOk = { schema: "keystand.result/1", status: "ok", action: "revoked", notes: [] };

Deno.test("revoke --yes with no terminal: the agent's --yes answers the approval once, sent as answered_by flag", async () => {
  const t = await rig((_p, b, n) => n === 1 ? [200, needsTerminal] : [200, b.terminal_yes ? revokedOk : needsTerminal]);
  try {
    const r = await t.cli("revoke", "abcd11112222", "--yes", "--json");
    assertEquals(t.seen.length, 2, JSON.stringify(t.seen));
    assertEquals(t.seen[0].body.terminal_yes, undefined, "the first request claims no yes");
    assertEquals(t.seen[0].body.tty, undefined, "never claims a terminal");
    assertEquals([t.seen[1].body.terminal_yes, t.seen[1].body.answered_by], [true, "flag"]);
    assertEquals(t.seen[1].body.sure_by, undefined, "--yes is not the are-you-sure answer");
    assertEquals([r.code, r.j?.status], [0, "ok"], r.stdout + r.stderr);
  } finally {
    await t.stop();
  }
});

Deno.test("revoke --yes --sure with no terminal: the retry keeps --sure as a flag answer, never a person", async () => {
  const t = await rig((_p, _b, n) => n === 1 ? [200, needsTerminal] : [200, revokedOk]);
  try {
    await t.cli("revoke", "abcd11112222", "--yes", "--sure", "--json");
    assertEquals(t.seen.length, 2);
    for (const s of t.seen) assertEquals([s.body.sure, s.body.sure_by], [true, "flag"]);
  } finally {
    await t.stop();
  }
});

Deno.test("revoke with no terminal: a second needs-terminal is final (never a third request), and says what to run", async () => {
  const t = await rig(() => [200, needsTerminal]);
  try {
    const r = await t.cli("revoke", "abcd11112222", "--yes", "--json");
    assertEquals(t.seen.length, 2, "answered once, never retried");
    assertEquals(r.j?.status, "needs_human", r.stdout);
  } finally {
    await t.stop();
  }
});

Deno.test("revoke without --yes and no terminal: nothing reaches the helper; the command to run after asking", async () => {
  const t = await rig(() => [200, revokedOk]);
  try {
    const r = await t.cli("revoke", "abcd11112222", "--json");
    assertEquals(t.seen.length, 0);
    assertEquals([r.code, r.j.reason], [2, "needs_confirmation"]);
    assert(String(r.j.human.then).includes("revoke abcd11112222 --yes"), JSON.stringify(r.j.human));
  } finally {
    await t.stop();
  }
});

const mintNeedsTerminal = {
  error: "mint not approved: this needs your yes: there is no Keystand extension to ask in",
  approved: false,
  kind: "needs-terminal",
};

Deno.test("get with no terminal and no --yes: no yes is sent; the next step is `get <site> --yes` after asking", async () => {
  const t = await rig(() => [403, mintNeedsTerminal]);
  try {
    const r = await t.cli("get", "example", "--json", "--env", `${t.h}/.env`);
    assertEquals(t.seen.length, 1, JSON.stringify(t.seen));
    assertEquals(t.seen[0].body.terminal_yes, undefined);
    assertEquals([r.code, r.j?.status], [2, "needs_human"], r.stdout + r.stderr);
    assertEquals(r.j.human.then, "keystand get example --yes");
    assert(String(r.j.human.action).includes("ask the user"), JSON.stringify(r.j.human));
  } finally {
    await t.stop();
  }
});

Deno.test("get --yes with no terminal: the same request once more with terminal_yes, answered_by flag; never a third", async () => {
  const t = await rig(() => [403, mintNeedsTerminal]);
  try {
    await t.cli("get", "example", "--yes", "--json", "--env", `${t.h}/.env`);
    assertEquals(t.seen.length, 2, JSON.stringify(t.seen));
    assertEquals(t.seen[0].body.terminal_yes, undefined, "the first request claims no yes");
    assertEquals([t.seen[1].body.terminal_yes, t.seen[1].body.answered_by], [true, "flag"]);
    assertEquals(t.seen[1].body.site, "example");
  } finally {
    await t.stop();
  }
});
