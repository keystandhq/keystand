// `keystand info --session X` (src/cli/next.ts cmdDrive): with several Chrome profiles connected, info asks about the
// session's own profile (GET /session) instead of asking for --profile; an explicit --profile still wins, and a
// session that doesn't exist is an error, not routed around. A fake helper on a random port answers.
import { assert, assertEquals } from "./_assert.ts";
import { cmdDrive } from "../../src/cli/next.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

async function fakeHelper(sessions: Record<string, Obj>) {
  const seen: { path: string; body: Obj | null }[] = [];
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const u = new URL(req.url);
    const body = req.method === "POST" ? await req.json() : null;
    seen.push({ path: u.pathname + u.search, body });
    if (u.pathname === "/session") {
      const s = sessions[u.searchParams.get("id") ?? ""];
      return Response.json(s ?? { error: "no session (keystand session start <site>)" }, { status: s ? 200 : 404 });
    }
    if (u.pathname === "/drive/info") {
      return body?.profile
        ? Response.json({ profile: body.profile, version: "1.0.1", engine: 12 })
        : Response.json({ error: "several Chrome profiles are connected: pass --profile", kind: "ambiguous" }, {
          status: 409,
        });
    }
    return Response.json({ error: "nope" }, { status: 404 });
  });
  return { seen, port: (srv.addr as Deno.NetAddr).port, stop: () => srv.shutdown() };
}

function ctx() {
  const outs: string[] = [], errs: string[] = [];
  const home = Deno.makeTempDirSync();
  return {
    c: {
      home,
      places: null,
      repo: null,
      registry: null,
      out: (s = "") => outs.push(s),
      err: (s: string) => errs.push(s),
    } as Obj,
    outs,
    errs,
  };
}

Deno.test("info --session uses the session's Chrome profile; --profile wins; an unknown session is an error", async () => {
  const h = await fakeHelper({ s1: { session: "s1", site: "groq", profile: "work@example.com" } });
  const old = Deno.env.get("KEYSTAND_NEXT_PORT");
  Deno.env.set("KEYSTAND_NEXT_PORT", String(h.port));
  try {
    let x = ctx();
    assertEquals(await cmdDrive(x.c as never, "info", [], { "--session": "s1" }), 0, x.errs.join("\n"));
    assert(x.outs[0].includes("work@example.com"), x.outs.join("\n"));
    assertEquals(h.seen.find((r) => r.path === "/drive/info")?.body?.profile, "work@example.com");

    h.seen.length = 0;
    x = ctx();
    assertEquals(await cmdDrive(x.c as never, "info", [], { "--session": "s1", "--profile": "me@example.com" }), 0);
    assert(!h.seen.some((r) => r.path.startsWith("/session")), "an explicit --profile needs no lookup");
    assertEquals(h.seen.find((r) => r.path === "/drive/info")?.body?.profile, "me@example.com");

    h.seen.length = 0;
    x = ctx();
    assertEquals(await cmdDrive(x.c as never, "info", [], { "--session": "nope" }), 1);
    assert(x.errs.join("\n").includes("no session"), x.errs.join("\n"));
    assert(!h.seen.some((r) => r.path === "/drive/info"), "no info call for a session that doesn't exist");
  } finally {
    if (old === undefined) Deno.env.delete("KEYSTAND_NEXT_PORT");
    else Deno.env.set("KEYSTAND_NEXT_PORT", old);
    await h.stop();
  }
});
