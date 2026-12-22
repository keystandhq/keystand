// The installer download counter (telemetry/installs/): it counts real downloads and can never break or change one.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import worker, * as all from "../../telemetry/installs/src/index.ts";

type Args = Parameters<typeof worker.fetch>;

async function run(
  path: string,
  init: RequestInit = {},
  o: { status?: number; db?: "ok" | "rejects" | "throws"; origin?: () => Promise<Response> } = {},
) {
  const origin = new Response("#!/bin/sh\necho hi\n", {
    status: o.status ?? 200,
    headers: { "content-type": "text/x-sh", etag: '"abc"' },
  });
  const counted: unknown[][] = [];
  const later: Promise<unknown>[] = [];
  let passThrough = false;
  const env = {
    DB: {
      prepare() {
        if (o.db === "throws") throw new Error("no binding");
        return {
          bind: (...v: unknown[]) => ({
            run: () =>
              o.db === "rejects" ? Promise.reject(new Error("no such table")) : Promise.resolve(counted.push(v)),
          }),
        };
      },
    },
  } as unknown as Args[1];
  const ctx: Args[2] = {
    waitUntil: (p) => void later.push(p),
    passThroughOnException: () => void (passThrough = true),
  };
  const real = globalThis.fetch;
  globalThis.fetch = o.origin ?? (() => Promise.resolve(origin));
  try {
    const res = await worker.fetch(new Request(`https://keystand.dev${path}`, init), env, ctx);
    await Promise.all(later);
    return { res, origin, counted: counted.map((x) => x[1]), passThrough };
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test("installs: a GET of install.sh or install.ps1 is counted, each under its own name", async () => {
  assertEquals((await run("/install.sh")).counted, ["install.sh"]);
  assertEquals((await run("/install.ps1")).counted, ["install.ps1"]);
  assertEquals((await run("/install.sh?x=1")).counted, ["install.sh"]);
});

Deno.test("installs: HEAD, other methods, errors, partial downloads and reading it in a browser don't count", async () => {
  for (const method of ["HEAD", "OPTIONS", "POST"]) assertEquals((await run("/install.sh", { method })).counted, []);
  for (const status of [206, 304, 404, 500]) {
    if (status === 304) continue; // a Response with a body can't be a 304
    assertEquals((await run("/install.sh", {}, { status })).counted, [], String(status));
  }
  assertEquals((await run("/install.sh", { headers: { range: "bytes=0-9" } })).counted, []);
  assertEquals((await run("/install.sh", { headers: { "sec-fetch-dest": "document" } })).counted, []);
  assertEquals((await run("/install.sh.sig")).counted, []);
});

Deno.test("installs: the answer is the origin's own response, whether counting works, rejects or throws", async () => {
  for (const db of ["ok", "rejects", "throws"] as const) {
    const r = await run("/install.sh", {}, { db });
    assert(r.res === r.origin, db);
    assertEquals(await r.res.text(), "#!/bin/sh\necho hi\n");
    assertEquals(r.res.headers.get("etag"), '"abc"');
    assert(r.passThrough);
  }
});

Deno.test("installs: if the Worker itself fails, the request was already marked to go to the origin", async () => {
  let marked = false;
  const real = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error("boom"));
  try {
    await worker.fetch(new Request("https://keystand.dev/install.sh"), {} as Args[1], {
      waitUntil() {},
      passThroughOnException: () => void (marked = true),
    }).catch(() => {});
  } finally {
    globalThis.fetch = real;
  }
  assert(marked);
});

Deno.test("installs: only the two paths are routed, nothing is logged, and no id is committed", async () => {
  const toml = (await Deno.readTextFile(`${ROOT}/telemetry/installs/wrangler.toml`)).replace(/^#.*$/gm, "");
  assertEquals([...toml.matchAll(/pattern = "([^"]+)"/g)].map((m) => m[1]), [
    "keystand.dev/install.sh",
    "keystand.dev/install.ps1",
  ]);
  assert(toml.includes('database_id = "00000000-0000-0000-0000-000000000000"'));
  const src = (await Deno.readTextFile(`${ROOT}/telemetry/installs/src/index.ts`)).replace(/^\s*\/\/.*$/gm, "");
  assert(!/console\.|user-agent|cf-connecting-ip|x-forwarded-for|\.cf\b/i.test(src));
  assertEquals(Object.keys(all), ["default"], "the Workers runtime refuses any other export");
});
