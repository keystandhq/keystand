// admin.keystand.dev's traffic-over-time fields: release dates for the chart markers, the hourly heat strip, and
// that a failing hourly query never takes the rest of the traffic panel down.
import { signals, traffic } from "../../admin/worker/src/index.ts";

const eq = (a: unknown, b: unknown, m: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
};
const TOKEN = "placeholder-token-not-real";

async function withFetch(fake: (url: string, body: string) => unknown, fn: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = ((u: string, init?: RequestInit) => {
    const v = fake(String(u), String(init?.body ?? ""));
    return Promise.resolve(v instanceof Response ? v : new Response(JSON.stringify(v)));
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test("signals: each release carries its publish day (null for a draft)", async () => {
  await withFetch((u) =>
    u.includes("/releases")
      ? [
        {
          tag_name: "v1.0.11",
          published_at: "2026-12-16T09:30:00Z",
          assets: [{ download_count: 3 }, { download_count: 4 }],
        },
        { tag_name: "v1.1.0", published_at: null, assets: [] },
        { tag_name: "v1.0.10", published_at: "<b>not a date</b>", assets: [] },
      ]
      : {}, async () => {
    const s = await signals();
    eq(s.releases, [
      { tag: "v1.0.11", downloads: 7, published: "2026-12-16" },
      { tag: "v1.1.0", downloads: 0, published: null },
      { tag: "v1.0.10", downloads: 0, published: null },
    ], "releases");
  });
});

const zone = (g: unknown[]) => ({ data: { viewer: { zones: [{ g }] } } });
function cf(hourly: unknown) {
  return (_u: string, body: string) => {
    const q = JSON.parse(body).query as string;
    if (q.includes("datetimeHour")) return hourly;
    if (q.includes("httpRequests1dGroups")) {
      return zone([{ dimensions: { date: "2026-12-16" }, sum: { pageViews: 9 } }]);
    }
    if (q.includes("userAgent")) return zone([]);
    if (q.includes("clientRequestPath")) return zone([]);
    return zone([{ count: 9, sum: { visits: 4 } }]);
  };
}
// deno-lint-ignore no-explicit-any
const env = { CF_API_TOKEN: TOKEN, ZONE_ID: "zone" } as any;

Deno.test("traffic: hourly page requests for the heat strip; the token is not in the output", async () => {
  await withFetch(cf(zone([{ count: 5, dimensions: { datetimeHour: "2026-12-16T15:00:00Z" } }])), async () => {
    const t = await traffic(env) as { connected: boolean; hours: unknown };
    eq(t.connected, true, "connected");
    eq(t.hours, [{ hour: "2026-12-16T15:00:00Z", pages: 5 }], "hours");
    if (JSON.stringify(t).includes(TOKEN)) throw new Error("token leaked");
  });
});

Deno.test("traffic: a failing hourly query leaves hours empty and the rest connected", async () => {
  await withFetch(cf({ errors: [{ message: "no access to datetimeHour" }] }), async () => {
    const t = await traffic(env) as { connected: boolean; hours: unknown; days: unknown };
    eq(t.connected, true, "connected");
    eq(t.hours, [], "hours");
    eq(t.days, [{ day: "2026-12-16", pageViews: 9 }], "days");
  });
});
