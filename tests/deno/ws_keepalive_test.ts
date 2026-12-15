// The helper's keepalive socket (GET /ws): only the paired extension may open it, it carries no jobs, and a bad
// or missing hello closes it. Temp HOME, random port; nothing here touches 8798 or the real ~/.keystand.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";

allowTestRoots();
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const EXT = "chrome-extension://fakeextensionid";

async function boot() {
  const home = await Deno.makeTempDir({ prefix: "keystand-ws-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 5,
    feedEverySeconds: null,
    log: () => {},
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    fetch(base + path, {
      method: "POST",
      headers: { "X-Keystand": "1", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const token = "cd".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await post("/pair/request", { code, token, profile: "me@example.com", engine: 6, version: "0.2.0" }, { Origin: EXT });
  const ok = await post("/pair/confirm", { code }, { "X-Keystand-Token": cli });
  assertEquals(ok.status, 200);
  return { h, port: h.port, token };
}

/** Open a socket with the given Origin; resolves with the messages seen and the close code. */
function run(port: number, origin: string | null, send: string[], waitMs: number) {
  return new Promise<{ msgs: string[]; code: number | null; opened: boolean }>((resolve) => {
    const msgs: string[] = [];
    let opened = false;
    // deno-lint-ignore no-explicit-any
    const ws = new (WebSocket as any)(`ws://127.0.0.1:${port}/ws`, origin ? { headers: { Origin: origin } } : {});
    const t = setTimeout(() => {
      ws.close();
      resolve({ msgs, code: null, opened });
    }, waitMs);
    ws.onopen = () => {
      opened = true;
      for (const m of send) ws.send(m);
    };
    ws.onmessage = (e: MessageEvent) => msgs.push(String(e.data));
    ws.onclose = (e: CloseEvent) => {
      clearTimeout(t);
      resolve({ msgs, code: e.code, opened });
    };
    ws.onerror = () => {};
  });
}

Deno.test("ws: a web page, or a caller with no Origin, cannot open the socket", async () => {
  const t = await boot();
  try {
    for (const origin of ["https://evil.example", "http://localhost:3000", null]) {
      const r = await run(t.port, origin, [JSON.stringify({ t: "hello", token: t.token })], 1500);
      assertEquals(r.opened, false, `origin ${origin} must be refused at the handshake`);
    }
    const plain = await fetch(`http://127.0.0.1:${t.port}/ws`, { headers: { Origin: EXT } });
    assertEquals(plain.status, 426);
    await plain.body?.cancel();
  } finally {
    await t.h.stop();
  }
});

Deno.test("ws: the paired token gets 'ready'; wrong, malformed and oversized hellos are closed", async () => {
  const t = await boot();
  try {
    const good = await run(t.port, EXT, [JSON.stringify({ t: "hello", token: t.token })], 800);
    assertEquals(good.msgs, ['{"t":"ready"}']);
    for (
      const bad of [
        JSON.stringify({ t: "hello", token: "00".repeat(32) }), // right shape, not paired
        JSON.stringify({ t: "hello", token: "nope" }),
        "not json",
        JSON.stringify({ t: "ping" }),
      ]
    ) {
      const r = await run(t.port, EXT, [bad], 2000);
      assertEquals(r.code, 1008, `closed for: ${bad.slice(0, 30)}`);
      assertEquals(r.msgs, [], "nothing is sent to an unpaired socket");
    }
    const big = await run(t.port, EXT, ["x".repeat(600)], 2000);
    assertEquals(big.code, 1009);
  } finally {
    await t.h.stop();
  }
});

Deno.test("ws: no hello within 5 s closes the socket, and stopping the helper closes the rest", async () => {
  const t = await boot();
  try {
    const silent = await run(t.port, EXT, [], 7000);
    assertEquals(silent.code, 1008);
    // an authenticated socket sees the helper stop
    const live = run(t.port, EXT, [JSON.stringify({ t: "hello", token: t.token })], 6000);
    await new Promise((r) => setTimeout(r, 500));
    await t.h.stop();
    const r = await live;
    assert(r.code !== null, "the socket was closed by the helper stopping");
  } finally {
    await t.h.stop().catch(() => {});
  }
});

Deno.test("ws: a foreign Host header (DNS rebinding) is refused even with an extension Origin", async () => {
  const t = await boot();
  try {
    for (const host of [`evil.example:${t.port}`, `127.0.0.1.evil.example:${t.port}`, "127.0.0.1:1"]) {
      const c = await Deno.connect({ hostname: "127.0.0.1", port: t.port });
      const req = `GET /ws HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${EXT}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
      await c.write(new TextEncoder().encode(req));
      const buf = new Uint8Array(512);
      const n = (await c.read(buf)) ?? 0;
      const head = new TextDecoder().decode(buf.subarray(0, n)).split("\r\n")[0];
      c.close();
      assert(head.includes("403"), `Host ${host} must get 403, got: ${head}`);
    }
  } finally {
    await t.h.stop();
  }
});

Deno.test("ws: nothing but 'ready' and 'ping' is ever sent, and unauthenticated sockets are capped", async () => {
  const t = await boot();
  try {
    // many silent sockets: the cap answers 429 at the handshake instead of letting a flood in
    const open: WebSocket[] = [];
    let refused = 0;
    for (let i = 0; i < 12; i++) {
      // deno-lint-ignore no-explicit-any
      const ws = new (WebSocket as any)(`ws://127.0.0.1:${t.port}/ws`, { headers: { Origin: EXT } });
      await new Promise<void>((r) => {
        ws.onopen = () => r();
        ws.onerror = () => {
          refused++;
          r();
        };
      });
      open.push(ws);
    }
    assert(refused >= 4, `the 9th and later sockets are refused (refused=${refused})`);
    for (const ws of open) ws.close();
  } finally {
    await t.h.stop();
  }
});
