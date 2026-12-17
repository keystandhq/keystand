// admin.keystand.dev's GitHub traffic panel: shape, failures and that the token never comes back out.
import { ghTraffic } from "../../admin/worker/src/index.ts";

const eq = (a: unknown, b: unknown, m: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
};
const TOKEN = "placeholder-token-not-real";
// deno-lint-ignore no-explicit-any
const env = (t?: string) => ({ GH_TRAFFIC_TOKEN: t }) as any;

async function withFetch(status: number, fn: () => Promise<void>) {
  const real = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = ((u: string, init?: RequestInit) => {
    seen.push(String(u));
    const auth = (init?.headers as Record<string, string>).authorization;
    if (auth !== `Bearer ${TOKEN}`) throw new Error("token not sent as a Bearer header");
    const p = String(u).split("/traffic/")[1];
    const day = { timestamp: "2026-12-16T00:00:00Z", count: 5, uniques: 2 };
    const body = p === "views"
      ? { count: 5, uniques: 2, views: [day] }
      : p === "clones"
      ? { count: 3, uniques: 1, clones: [day] }
      : p === "popular/referrers"
      ? Array.from({ length: 12 }, (_, i) => ({ referrer: `r${i}.com`, count: 12 - i, uniques: 1 }))
      : [{ path: "/keystandhq/keystand", title: "x", count: 4, uniques: 2 }];
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  if (seen.some((u) => !u.startsWith("https://api.github.com/repos/keystandhq/keystand/traffic/"))) {
    throw new Error("asked something other than the repo's traffic API");
  }
}

Deno.test("ghtraffic: no secret = not connected, and nothing is fetched", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("fetched");
  }) as typeof fetch;
  try {
    eq((await ghTraffic(env())).connected, false, "connected");
  } finally {
    globalThis.fetch = real;
  }
});

Deno.test("ghtraffic: totals, days, top 10 referrers and paths; the token is not in the output", async () => {
  await withFetch(200, async () => {
    const r = await ghTraffic(env(TOKEN)) as Record<string, unknown> & {
      views: { days: unknown[] };
      referrers: unknown[];
    };
    eq(r.connected, true, "connected");
    eq(r.views.days, [{ day: "2026-12-16", count: 5, uniques: 2 }], "days");
    eq(r.referrers.length, 10, "referrers capped");
    eq((r as unknown as { paths: unknown[] }).paths, [{ path: "/keystandhq/keystand", count: 4, uniques: 2 }], "paths");
    if (JSON.stringify(r).includes(TOKEN)) throw new Error("token leaked");
  });
});

Deno.test("ghtraffic: GitHub's refusals become fixed reasons", async () => {
  for (const [status, word] of [[401, "refused"], [403, "Administration"], [500, "500"]] as const) {
    await withFetch(status, async () => {
      const r = await ghTraffic(env(TOKEN)) as { connected: boolean; why: string };
      eq(r.connected, false, `${status} connected`);
      if (!r.why.includes(word)) throw new Error(`${status}: ${r.why}`);
      if (r.why.includes(TOKEN)) throw new Error("token leaked");
    });
  }
});
