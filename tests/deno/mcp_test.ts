// MCP conformance for `keystand mcp` (spec 2025-11-25, docs/keystand-v2-plan.md §5): initialize and version
// negotiation, notifications, ping, tools/list (the plan's tool set and input schemas), tools/call (results,
// schema errors as tool errors), JSON-RPC errors (-32700, -32600, -32601, -32602), the stdio framing (stdout only
// protocol), and the rule that no tool result carries a key value. The helper is faked (no 8798, no network).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { ERR, LATEST, McpServer, validate } from "../../src/mcp/server.ts";
import { TOOLS } from "../../src/mcp/tools.ts";

allowTestRoots();
type Obj = Record<string, any>;
const KEY = "sk-" + "fake0".repeat(8);

async function server(answer: (m: string, p: string, b?: any) => [number, any] = () => [200, { ok: true }]) {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-mcp-" });
  allowTestRoots(home);
  const calls: [string, string, any][] = [];
  const s = new McpServer({
    home,
    places: { userRecipes: `${home}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${home}/feed`, bundled: null },
    repo: ROOT,
    call: (m, p, b) => {
      calls.push([m, p, b]);
      return Promise.resolve(answer(m, p, b));
    },
    brief: async (site) => site === "groq" ? JSON.parse(await Deno.readTextFile(`${ROOT}/briefs/groq.json`)) : null,
  }, () => {});
  const rpc = async (method: string, params?: unknown, id: unknown = 1) =>
    (await s.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) })))!;
  return { s, rpc, calls, home };
}

Deno.test("mcp: initialize negotiates the version and declares tools; notifications get no answer; ping", async () => {
  const { s, rpc } = await server();
  const r = await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "t", version: "1" },
  });
  assertEquals(r.jsonrpc, "2.0");
  assertEquals(r.id, 1);
  assertEquals(r.result.protocolVersion, "2025-11-25");
  assertEquals(r.result.capabilities, { tools: { listChanged: false } });
  assert(r.result.serverInfo.name === "keystand", "the MCP server is named keystand (assertEquals folds names)");
  assert(typeof r.result.serverInfo.version === "string" && typeof r.result.instructions === "string");
  const old = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} }, 2);
  assertEquals(old.result.protocolVersion, "2025-06-18", "a supported older version is echoed");
  const odd = await rpc("initialize", { protocolVersion: "1999-01-01", capabilities: {} }, 3);
  assertEquals(odd.result.protocolVersion, LATEST, "an unknown version gets our latest");
  assertEquals(await s.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })), null);
  assert(s.initialized);
  assertEquals(
    await s.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: {} })),
    null,
  );
  assertEquals(await rpc("ping", undefined, "p1"), { jsonrpc: "2.0", id: "p1", result: {} });
});

Deno.test("mcp: tools/list = the plan's tools, with strict input schemas and annotations", async () => {
  const { rpc } = await server();
  const r = await rpc("tools/list", {});
  const names = r.result.tools.map((t: Obj) => t.name).sort();
  for (
    const n of [
      "keystand_snapshot",
      "keystand_click",
      "keystand_fill",
      "keystand_learn_start",
      "keystand_learn_mint",
      "keystand_learn_finish",
      "keystand_heal",
      "keystand_get",
      "keystand_where",
      "keystand_list",
      "keystand_check",
      "keystand_info",
      "keystand_link",
      "keystand_revoke",
    ]
  ) assert(names.includes(n), n);
  assert(!names.some((n: string) => /screenshot/.test(n)), "no screenshot tool for agents");
  const by = Object.fromEntries(r.result.tools.map((t: Obj) => [t.name, t]));
  for (const t of r.result.tools) {
    assertEquals(t.inputSchema.type, "object", t.name);
    assertEquals(t.inputSchema.additionalProperties, false, t.name);
    assert(typeof t.description === "string" && t.description.length > 20, t.name);
    assert(typeof t.annotations.readOnlyHint === "boolean", t.name);
  }
  // the plan's §5 schemas
  assertEquals(by.keystand_snapshot.inputSchema.properties.profile.type, "string");
  assertEquals(by.keystand_click.inputSchema.required, ["ref"]);
  assertEquals(by.keystand_click.inputSchema.properties.ref.pattern, "^e\\d+$");
  assertEquals(by.keystand_click.inputSchema.properties.heal.type, "boolean");
  assertEquals(by.keystand_fill.inputSchema.required, ["ref", "value"]);
  assertEquals(by.keystand_fill.inputSchema.properties.value.maxLength, 200);
  assertEquals(by.keystand_learn_start.inputSchema.properties.site.pattern, "^[a-z0-9][a-z0-9_-]{0,63}$");
  assertEquals(by.keystand_learn_mint.inputSchema.required, ["ref"]);
  assertEquals(by.keystand_learn_finish.inputSchema.properties.test.default, true);
  assertEquals(Object.keys(by.keystand_get.inputSchema.properties).sort(), [
    "account",
    "dryRun",
    "id",
    "label",
    "new",
    "perm",
    "scope",
    "site",
    "to",
    "var",
  ]);
  assertEquals(by.keystand_where.inputSchema.required, undefined); // key, or repo: true (Phase 4)
  for (const n of ["keystand_rotate", "keystand_replace", "keystand_discover", "keystand_identify", "keystand_track"]) {
    assert(names.includes(n), n);
  }
  assertEquals(by.keystand_revoke.inputSchema.required, ["key", "confirm"]);
  assertEquals(by.keystand_link.inputSchema.required, ["key", "from"]);
  assertEquals(by.keystand_plan.inputSchema.required, ["sites"]); // keystand plan: read-only
  assertEquals(by.keystand_plan.annotations.readOnlyHint, true);
  assertEquals(by.keystand_revoke.annotations.destructiveHint, true);
  assertEquals(by.keystand_snapshot.annotations.readOnlyHint, true);
  assertEquals(by.keystand_rotate.inputSchema.properties.grace.pattern, "^\\d+[dhm]$");
});

Deno.test("mcp: tools/call returns content + structuredContent; bad arguments are tool errors, nothing called", async () => {
  const { rpc, calls } = await server((_m, p) =>
    p === "/drive/snapshot" ? [200, { status: "ok", text: '- button "Create" [ref=e3]', refs: {} }] : [200, {}]
  );
  const r = await rpc("tools/call", { name: "keystand_snapshot", arguments: {} });
  assertEquals(r.result.isError, false);
  assertEquals(r.result.structuredContent.status, "ok");
  assertEquals(r.result.content[0].type, "text");
  assertEquals(JSON.parse(r.result.content[0].text), r.result.structuredContent);
  assertEquals(calls.map((c) => c[1]), ["/drive/snapshot"]);
  for (
    const [name, args] of [
      ["keystand_click", { ref: "button" }],
      ["keystand_click", { ref: "e1", extra: 1 }],
      ["keystand_fill", { ref: "e1" }],
      ["keystand_fill", { ref: "e1", value: "x".repeat(201) }],
      ["keystand_learn_start", { site: "Bad Site" }],
      ["keystand_get", { site: "groq", perm: "read" }],
    ] as [string, Obj][]
  ) {
    const x = await rpc("tools/call", { name, arguments: args });
    assertEquals(x.result.isError, true, `${name} ${JSON.stringify(args)}`);
    assert(String(x.result.structuredContent.error).startsWith("invalid arguments"), JSON.stringify(x));
  }
  assertEquals(calls.length, 1, "nothing reached the helper for bad arguments");
});

Deno.test("mcp: JSON-RPC errors: parse, invalid request, unknown method, unknown tool, bad params", async () => {
  const { s, rpc } = await server();
  assertEquals((await s.handleLine("{not json"))!.error.code, ERR.parse);
  assertEquals((await s.handleLine("{not json"))!.id, null);
  assertEquals(
    (await s.handleLine(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }])))!.error.code,
    ERR.invalidRequest,
  );
  assertEquals(
    (await s.handleLine(JSON.stringify({ jsonrpc: "1.0", id: 1, method: "ping" })))!.error.code,
    ERR.invalidRequest,
  );
  assertEquals(
    (await s.handleLine(JSON.stringify({ jsonrpc: "2.0", id: { x: 1 }, method: "ping" })))!.error.code,
    ERR.invalidRequest,
  );
  const nm = await rpc("resources/list", {});
  assertEquals(nm.error.code, ERR.method);
  assertEquals(nm.id, 1);
  assertEquals((await rpc("tools/call", { name: "keystand_nope", arguments: {} })).error.code, ERR.params);
  assertEquals((await rpc("tools/call", { arguments: {} })).error.code, ERR.params);
  assertEquals((await rpc("tools/call", [1, 2])).error.code, ERR.params);
  assertEquals((await rpc("initialize", {})).error.code, ERR.params);
  // a response object sent to us (we never send requests) is ignored
  assertEquals(await s.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 9, result: {} })), null);
});

Deno.test("mcp: no tool result ever carries a key value (helper answers are masked on the way out)", async () => {
  const { rpc } = await server(() => [200, { status: "ok", text: `your key ${KEY}`, nested: [{ v: KEY }] }]);
  for (const name of ["keystand_snapshot", "keystand_check"]) {
    const r = await rpc("tools/call", { name, arguments: {} });
    assert(!JSON.stringify(r).includes(KEY), name);
    assert(JSON.stringify(r).includes("[KEY-LIKE sk-… 43 chars]"), name);
  }
});

Deno.test("mcp: helper down -> a tool error with the human step; Phase 4 stubs say so; revoke needs the exact confirm", async () => {
  const { rpc } = await server(() => [0, null]);
  const r = await rpc("tools/call", { name: "keystand_snapshot", arguments: {} });
  assertEquals(r.result.isError, true);
  assert(r.result.structuredContent.human.action.includes("keystand start"));
  const l = await rpc("tools/call", { name: "keystand_link", arguments: { key: "abcd", from: "env:.env:X_KEY" } });
  assertEquals([l.result.isError, l.result.structuredContent.reason], [true, "phase_4"]);
  const v = await rpc("tools/call", { name: "keystand_revoke", arguments: { key: "abcd", confirm: "revoke abcde" } });
  assertEquals([v.result.isError, v.result.structuredContent.reason], [true, "needs_confirmation"]);
});

Deno.test("mcp: keystand_get is a dry run; keystand_info reads the brief; list/where read the ledger (no values)", async () => {
  const { rpc, home } = await server(() => [200, []]);
  const g = await rpc("tools/call", { name: "keystand_get", arguments: { site: "groq" } });
  assertEquals(g.result.structuredContent.schema, "keyrack.dryrun/1");
  assertEquals(g.result.structuredContent.dryRun, true);
  const i = await rpc("tools/call", { name: "keystand_info", arguments: { site: "groq" } });
  assertEquals(i.result.structuredContent.envVar, "GROQ_API_KEY");
  await Deno.writeTextFile(
    `${home}/ledger.json`,
    JSON.stringify([{
      v: 2,
      id: "c3d4e5f6a1b2",
      site: "groq",
      label: "ci",
      status: "active",
      hint: "gsk_…",
      sha256: "2".repeat(64),
      pointers: [{ store: "keychain", loc: "groq:c3d4e5f6a1b2", scope: {}, at: "2026-12-03T00:00:00+00:00" }],
    }]),
  );
  const ls = await rpc("tools/call", { name: "keystand_list", arguments: { site: "groq" } });
  assertEquals(ls.result.isError, false, JSON.stringify(ls));
  const w = await rpc("tools/call", { name: "keystand_where", arguments: { key: "ci" } });
  assertEquals(w.result.structuredContent.places[0].store, "keychain");
  const w2 = await rpc("tools/call", { name: "keystand_where", arguments: { key: "nope" } });
  assertEquals(w2.result.isError, true);
});

Deno.test("mcp: the schema validator", () => {
  const sch = TOOLS.find((t) => t.name === "keystand_heal")!.inputSchema;
  assertEquals(validate(sch, { site: "groq" }), null);
  assertEquals(validate(sch, { site: "groq", scope: { project: "x" } }), null);
  assert(validate(sch, { site: "groq", scope: { project: 1 } }));
  assert(validate(sch, { ref: "e1" })?.includes("site: required"));
});

Deno.test({
  name: "mcp: stdio framing - newline-delimited JSON on stdout only, one answer per request, none for notifications",
  sanitizeResources: false,
  fn: async () => {
    const home = await Deno.makeTempDir({ prefix: "keyrack-deno-mcpio-" });
    const msgs = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {} } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "ping" },
      { jsonrpc: "2.0", id: 4, method: "nope" },
    ];
    const p = new Deno.Command("deno", {
      args: ["run", "--no-prompt", "-A", `${ROOT}/src/cli/main.ts`, "mcp"],
      env: { HOME: home, KEYRACK_NEXT_PORT: "1", KEYRACK_DEV: "0" },
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n"));
    await w.close();
    const out = await p.output();
    const lines = new TextDecoder().decode(out.stdout).trim().split("\n");
    assertEquals(lines.length, 4, lines.join("\n"));
    const by = Object.fromEntries(lines.map((l) => JSON.parse(l)).map((m) => [m.id, m]));
    assertEquals(by[1].result.protocolVersion, "2025-11-25");
    assert(by[2].result.tools.length >= 14);
    assertEquals(by[3].result, {});
    assertEquals(by[4].error.code, -32601);
  },
});
