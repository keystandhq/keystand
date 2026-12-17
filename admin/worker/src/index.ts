// keystand-admin (admin.keystand.dev): the maintainer's private dashboard. Sections: the launch board (D1 `DB`),
// the anonymous telemetry aggregates (D1 `TELE`, read only), website traffic (Cloudflare analytics) and free
// signals (GitHub downloads, npm downloads). Every request must carry a valid Cloudflare Access token for the one
// allowed email (auth.ts). Nothing here logs, and nothing raw leaves the telemetry database: totals only.
import { verify } from "./auth.ts";
import { PAGE } from "./page.ts";

// The slice of D1's API this Worker uses (the Workers types aren't part of the Deno build).
interface D1Database {
  prepare(sql: string): {
    bind(...a: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<{ meta: { changes: number } }>;
    };
  };
}

interface Env {
  DB: D1Database;
  TELE: D1Database;
  TEAM_DOMAIN: string;
  POLICY_AUD: string;
  ALLOWED_EMAIL: string;
  ZONE_ID: string;
  CF_API_TOKEN?: string; // a read-only analytics token (secret); the traffic section says "not connected" without it
  // A GitHub fine-grained token, keystandhq/keystand only, "Administration: read-only" (what GitHub's traffic API
  // needs), delivered by Keystand straight into this secret. Without it the GitHub traffic panel says "not connected".
  GH_TRAFFIC_TOKEN?: string;
}

const STATUS = ["todo", "doing", "done", "decide", "blocked"];
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const SEC = {
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

async function q<T>(db: D1Database, sql: string, ...a: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...a).all<T>()).results;
}

async function usage(env: Env) {
  const since = "date('now','-13 day')";
  const daily = await q<{ day: string; installs: number; events: number }>(
    env.TELE,
    `SELECT received_day AS day, COUNT(*) AS installs, SUM(events) AS events FROM batches WHERE received_day >= ${since} GROUP BY received_day ORDER BY day`,
  );
  const outcomes = await q<{ outcome: string; n: number }>(
    env.TELE,
    `SELECT outcome, COUNT(*) AS n FROM events WHERE action <> 'dry-run' AND received_day >= ${since} GROUP BY outcome ORDER BY n DESC`,
  );
  const actions = await q<{ action: string; n: number; ok: number }>(
    env.TELE,
    `SELECT action, COUNT(*) AS n, SUM(outcome='ok') AS ok FROM events WHERE received_day >= ${since} GROUP BY action ORDER BY n DESC LIMIT 12`,
  );
  const firstKey = await q<{ n: number; ok: number }>(
    env.TELE,
    `SELECT COUNT(*) AS n, SUM(outcome='ok') AS ok FROM events WHERE first_key = 1 AND action = 'get' AND received_day >= ${since}`,
  );
  const failures = await q<{ site: string; kind: string; step: string; n: number }>(
    env.TELE,
    `SELECT COALESCE(site,'-') AS site, COALESCE(kind,'-') AS kind, COALESCE(step,'-') AS step, COUNT(*) AS n FROM events WHERE outcome <> 'ok' AND action <> 'dry-run' AND received_day >= ${since} GROUP BY 1,2,3 ORDER BY n DESC LIMIT 10`,
  );
  const sites = await q<{ site: string; n: number; ok: number }>(
    env.TELE,
    `SELECT site, COUNT(*) AS n, SUM(outcome='ok') AS ok FROM events WHERE site IS NOT NULL AND action = 'get' AND received_day >= ${since} GROUP BY site ORDER BY n DESC LIMIT 10`,
  );
  const versions = await q<{ version: string; n: number }>(
    env.TELE,
    `SELECT version, COUNT(*) AS n FROM batches WHERE received_day >= ${since} GROUP BY version ORDER BY n DESC LIMIT 6`,
  );
  const os = await q<{ os: string; n: number }>(
    env.TELE,
    `SELECT os, COUNT(*) AS n FROM batches WHERE received_day >= ${since} GROUP BY os ORDER BY n DESC`,
  );
  const stores = await q<{ store: string; n: number }>(
    env.TELE,
    `SELECT store, COUNT(*) AS n FROM events WHERE store IS NOT NULL AND received_day >= ${since} GROUP BY store ORDER BY n DESC LIMIT 8`,
  );
  // installer downloads and website search counts (telemetry migration 0005); empty until those tables exist
  const installs = await q<{ day: string; sh: number; ps1: number }>(
    env.TELE,
    `SELECT day, SUM(CASE WHEN file = 'install.sh' THEN n ELSE 0 END) AS sh, SUM(CASE WHEN file = 'install.ps1' THEN n ELSE 0 END) AS ps1 FROM install_counts WHERE day >= ${since} GROUP BY day ORDER BY day DESC`,
  ).catch(() => []);
  // recipe requests (counted by the server, telemetry on or off) beside what was reported back (telemetry on)
  const requests = await q<{ site: string; get: number; tour: number; search: number; dry: number }>(
    env.TELE,
    `SELECT site, SUM(CASE WHEN command = 'get' THEN n ELSE 0 END) AS get, SUM(CASE WHEN command = 'tour' THEN n ELSE 0 END) AS tour, SUM(CASE WHEN command = 'search' THEN n ELSE 0 END) AS search, SUM(CASE WHEN command = 'dry-run' THEN n ELSE 0 END) AS dry FROM recipe_requests WHERE day >= ${since} GROUP BY site ORDER BY SUM(n) DESC LIMIT 30`,
  ).catch(() => []);
  const reported = await q<{ site: string; n: number; ok: number }>(
    env.TELE,
    `SELECT site, COUNT(*) AS n, SUM(outcome='ok') AS ok FROM events WHERE site IS NOT NULL AND action = 'get' AND received_day >= ${since} GROUP BY site`,
  ).catch(() => []);
  const back = new Map(reported.map((r) => [r.site, r]));
  const recipes = requests.map((r) => ({ ...r, reported: back.get(r.site)?.n ?? 0, ok: back.get(r.site)?.ok ?? 0 }));
  const terms = await q<{ term: string; n: number }>(
    env.TELE,
    `SELECT term, SUM(n) AS n FROM search_terms WHERE day >= ${since} GROUP BY term ORDER BY n DESC LIMIT 15`,
  ).catch(() => []);
  const noResult = await q<{ term: string; n: number }>(
    env.TELE,
    `SELECT term, SUM(n) AS n FROM search_terms WHERE day >= ${since} AND target = 'no-result' GROUP BY term ORDER BY n DESC LIMIT 15`,
  ).catch(() => []);
  return {
    days: 14,
    installs,
    recipes,
    terms,
    noResult,
    daily,
    outcomes,
    actions,
    firstKey: firstKey[0] ?? { n: 0, ok: 0 },
    failures,
    sites,
    versions,
    os,
    stores,
  };
}

/** Who is asking, from the user agent alone. An estimate: user agents can lie, so "people" means "nothing says it isn't". */
function classify(ua: string): "bot" | "suspect" | "people" {
  if (
    /bot|crawl|spider|slurp|preview|monitor|uptime|curl|wget|python|node-fetch|axios|go-http|java\/|okhttp|headless|phantom|scrapy|facebookexternalhit|embedly|lighthouse|gtmetrix|pingdom|httrack|compatible;|Nexus 5X Build\/MMB29P/i
      .test(ua)
  ) return "bot";
  if (!ua || ua === "Mozilla/5.0" || !/Mozilla\/5\.0 \(/.test(ua)) return "suspect";
  const chrome = /Chrome\/(\d+)/.exec(ua);
  if (chrome && Number(chrome[1]) <= 135) return "suspect"; // Chrome updates itself; people rarely run old ones
  const ios = /iPhone OS (\d+)_/.exec(ua);
  if (ios && Number(ios[1]) <= 14) return "suspect";
  return "people";
}
function shortUA(ua: string): string {
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
    ? "Android"
    : /Mac OS X/.test(ua)
    ? "Mac"
    : /Linux|X11/.test(ua)
    ? "Linux"
    : "";
  const named =
    /(Googlebot|bingbot|Amazonbot|Applebot|DuckDuckBot|YandexBot|Baiduspider|GPTBot|ClaudeBot|facebookexternalhit)/i
      .exec(ua);
  if (named) return named[1];
  const br = /Edg\/(\d+)/.exec(ua)
    ? "Edge " + /Edg\/(\d+)/.exec(ua)![1]
    : /Firefox\/(\d+)/.exec(ua)
    ? "Firefox " + /Firefox\/(\d+)/.exec(ua)![1]
    : /Chrome\/(\d+)/.exec(ua)
    ? "Chrome " + /Chrome\/(\d+)/.exec(ua)![1]
    : /Version\/(\d+).*Safari/.exec(ua)
    ? "Safari " + /Version\/(\d+)/.exec(ua)![1]
    : "";
  if (/Nexus 5X Build\/MMB29P/.test(ua)) return "Googlebot-style (Android 6)";
  return [br || ua.slice(0, 24), os].filter(Boolean).join(" · ");
}

export async function traffic(env: Env) {
  if (!env.CF_API_TOKEN) return { connected: false, why: "no analytics token yet" };
  const now = new Date(), from = new Date(Date.now() - 13 * 864e5);
  const gql = async (query: string, variables: Record<string, unknown>) => {
    const r = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { z: env.ZONE_ID, ...variables } }),
    });
    return await r.json() as { data?: { viewer: { zones: Record<string, unknown[]>[] } }; errors?: unknown[] };
  };
  const F = `filter:{datetime_geq:$a,datetime_leq:$b,edgeResponseContentTypeName:"html",requestSource:"eyeball"}`;
  const vars = { a: from.toISOString().slice(0, 10) + "T00:00:00Z", b: now.toISOString() };
  const hdr = "query($z:String!,$a:Time!,$b:Time!){viewer{zones(filter:{zoneTag:$z}){";
  // Page requests per hour for the last 7 days (the heat strip). Optional: if this one query fails the rest still shows.
  const hourVars = { a: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 13) + ":00:00Z", b: now.toISOString() };
  const [tot, uas, paths, daily, hourly] = await Promise.all([
    gql(`${hdr}g:httpRequestsAdaptiveGroups(limit:1,${F}){count sum{visits}}}}}`, vars),
    gql(
      `${hdr}g:httpRequestsAdaptiveGroups(limit:300,orderBy:[count_DESC],${F}){count sum{visits} dimensions{userAgent}}}}}`,
      vars,
    ),
    gql(
      `${hdr}g:httpRequestsAdaptiveGroups(limit:8,orderBy:[count_DESC],${F}){count dimensions{clientRequestPath}}}}}`,
      vars,
    ),
    gql(
      `query($z:String!,$from:Date!){viewer{zones(filter:{zoneTag:$z}){g:httpRequests1dGroups(limit:20,orderBy:[date_ASC],filter:{date_geq:$from}){dimensions{date} sum{pageViews}}}}}`,
      { from: from.toISOString().slice(0, 10) },
    ),
    gql(
      `${hdr}g:httpRequestsAdaptiveGroups(limit:200,orderBy:[datetimeHour_ASC],${F}){count dimensions{datetimeHour}}}}}`,
      hourVars,
    ).catch(() => ({ errors: ["failed"] }) as Awaited<ReturnType<typeof gql>>),
  ]);
  if ([tot, uas, paths, daily].some((x) => x.errors?.length || !x.data)) {
    return { connected: false, why: "the token can't read zone analytics" };
  }
  const g = <T>(x: typeof tot) => (x.data!.viewer.zones[0]?.g ?? []) as T[];
  const total = g<{ count: number; sum: { visits: number } }>(tot)[0] ?? { count: 0, sum: { visits: 0 } };
  const rows = g<{ count: number; sum: { visits: number }; dimensions: { userAgent: string } }>(uas);
  const buckets = {
    people: { pages: 0, visits: 0 },
    suspect: { pages: 0, visits: 0 },
    bot: { pages: 0, visits: 0 },
    other: { pages: 0, visits: 0 },
  };
  const merged = new Map<string, { ua: string; bucket: string; pages: number; visits: number }>();
  let seenPages = 0, seenVisits = 0;
  for (const r of rows) {
    const b = classify(r.dimensions.userAgent);
    buckets[b].pages += r.count, buckets[b].visits += r.sum.visits, seenPages += r.count, seenVisits += r.sum.visits;
    const k = shortUA(r.dimensions.userAgent) + "|" + b;
    const m = merged.get(k) ?? { ua: shortUA(r.dimensions.userAgent), bucket: b, pages: 0, visits: 0 };
    m.pages += r.count, m.visits += r.sum.visits, merged.set(k, m);
  }
  buckets.other.pages = Math.max(0, total.count - seenPages),
    buckets.other.visits = Math.max(0, total.sum.visits - seenVisits);
  return {
    connected: true,
    total: { pages: total.count, visits: total.sum.visits },
    buckets,
    topAgents: [...merged.values()].sort((a, b) => b.pages - a.pages).slice(0, 10),
    topPaths: g<{ count: number; dimensions: { clientRequestPath: string } }>(paths).map((x) => ({
      path: x.dimensions.clientRequestPath,
      pages: x.count,
    })),
    days: g<{ dimensions: { date: string }; sum: { pageViews: number } }>(daily).map((x) => ({
      day: x.dimensions.date,
      pageViews: x.sum.pageViews,
    })),
    hours: hourly.errors?.length || !hourly.data
      ? []
      : g<{ count: number; dimensions: { datetimeHour: string } }>(hourly).map((x) => ({
        hour: x.dimensions.datetimeHour,
        pages: x.count,
      })),
  };
}

// GitHub's own traffic numbers for the repo (last 14 days; GitHub keeps no more). Only counts, paths and referrer
// domains leave this function; a failure is reported by HTTP status, never with GitHub's response text.
export async function ghTraffic(env: Env) {
  if (!env.GH_TRAFFIC_TOKEN) return { connected: false, why: "no GH_TRAFFIC_TOKEN secret on the Worker" };
  const base = "https://api.github.com/repos/keystandhq/keystand/traffic/";
  const h = {
    authorization: `Bearer ${env.GH_TRAFFIC_TOKEN}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "keystand-admin",
  };
  const res = await Promise.all(
    ["views", "clones", "popular/referrers", "popular/paths"].map((p) => fetch(base + p, { headers: h })),
  );
  const bad = res.find((r) => !r.ok);
  if (bad) {
    const why = bad.status === 401
      ? "GitHub refused the token (expired or revoked)"
      : bad.status === 403
      ? "the token lacks Administration: read-only on keystandhq/keystand"
      : `GitHub answered ${bad.status}`;
    return { connected: false, why };
  }
  type Day = { timestamp: string; count: number; uniques: number };
  const [views, clones, refs, paths] = await Promise.all(res.map((r) => r.json())) as [
    { count: number; uniques: number; views: Day[] },
    { count: number; uniques: number; clones: Day[] },
    { referrer: string; count: number; uniques: number }[],
    { path: string; count: number; uniques: number }[],
  ];
  const day = (d: Day) => ({ day: String(d.timestamp).slice(0, 10), count: d.count, uniques: d.uniques });
  return {
    connected: true,
    views: { count: views.count, uniques: views.uniques, days: views.views.map(day) },
    clones: { count: clones.count, uniques: clones.uniques, days: clones.clones.map(day) },
    referrers: refs.slice(0, 10).map((r) => ({ referrer: r.referrer, count: r.count, uniques: r.uniques })),
    paths: paths.slice(0, 10).map((p) => ({ path: p.path, count: p.count, uniques: p.uniques })),
  };
}

export async function signals() {
  const h = { "user-agent": "keystand-admin", accept: "application/json" };
  const get = async (u: string) => {
    try {
      const r = await fetch(u, { headers: h });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const [repo, rels, npm, recipes] = await Promise.all([
    get("https://api.github.com/repos/keystandhq/keystand"),
    get("https://api.github.com/repos/keystandhq/keystand/releases?per_page=10"),
    get("https://api.npmjs.org/downloads/point/last-week/keystand"),
    get("https://api.github.com/repos/keystandhq/keystand-recipes"),
  ]) as Record<string, unknown>[];
  const downloads = Array.isArray(rels)
    ? (rels as unknown as {
      tag_name: string;
      published_at?: string | null;
      assets: { download_count: number }[];
    }[]).map((r) => ({
      tag: r.tag_name,
      downloads: r.assets.reduce((a, x) => a + x.download_count, 0),
      // The day it was published (UTC), for the release markers on the traffic chart; null for a draft.
      published: /^\d{4}-\d{2}-\d{2}/.test(String(r.published_at ?? "")) ? String(r.published_at).slice(0, 10) : null,
    }))
    : [];
  return {
    stars: (repo as { stargazers_count?: number } | null)?.stargazers_count ?? null,
    forks: (repo as { forks_count?: number } | null)?.forks_count ?? null,
    issues: (repo as { open_issues_count?: number } | null)?.open_issues_count ?? null,
    recipeStars: (recipes as { stargazers_count?: number } | null)?.stargazers_count ?? null,
    npmWeek: (npm as { downloads?: number } | null)?.downloads ?? null,
    releases: downloads,
  };
}

const clean = (s: unknown, n: number) => String(s ?? "").slice(0, n);

async function patchItem(env: Env, id: string, b: Record<string, unknown>): Promise<Response> {
  const sets: string[] = [], vals: unknown[] = [];
  if ("status" in b) {
    if (!STATUS.includes(String(b.status))) return json({ error: "bad status" }, 400);
    sets.push("status = ?"), vals.push(b.status);
  }
  if ("note" in b) sets.push("note = ?"), vals.push(clean(b.note, 2000));
  if ("owner" in b) sets.push("owner = ?"), vals.push(clean(b.owner, 40));
  if ("answer" in b) sets.push("answer = ?"), vals.push(clean(b.answer, 300));
  if ("title" in b) sets.push("title = ?"), vals.push(clean(b.title, 200));
  if ("day" in b) {
    const d = b.day === null || b.day === "" ? null : String(b.day);
    if (d !== null && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ error: "bad day" }, 400);
    sets.push("day = ?"), vals.push(d);
  }
  if (!sets.length) return json({ error: "nothing to change" }, 400);
  sets.push("updated_at = ?"), vals.push(new Date().toISOString());
  const r = await env.DB.prepare(`UPDATE items SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id).run();
  return r.meta.changes ? json({ ok: true }) : json({ error: "not found" }, 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const email = await verify(req, env);
    if (!email) return new Response("Forbidden", { status: 403, headers: SEC });
    const url = new URL(req.url);
    if (req.method !== "GET") {
      // The Access cookie rides along on cross-site requests, so refuse anything not made by our own page.
      const site = req.headers.get("sec-fetch-site");
      if ((site && site !== "same-origin") || req.headers.get("x-admin") !== "1") {
        return json({ error: "refused" }, 403);
      }
    }
    const p = url.pathname;
    try {
      if (req.method === "GET" && p === "/") {
        return new Response(PAGE, { headers: { ...SEC, "content-type": "text/html; charset=utf-8" } });
      }
      if (req.method === "GET" && p === "/api/board") {
        return json({ items: await q(env.DB, "SELECT * FROM items ORDER BY kind, area, ord"), email });
      }
      if (req.method === "GET" && p === "/api/usage") return json(await usage(env));
      if (req.method === "GET" && p === "/api/traffic") return json(await traffic(env));
      if (req.method === "GET" && p === "/api/signals") return json(await signals());
      if (req.method === "GET" && p === "/api/ghtraffic") return json(await ghTraffic(env));
      if (req.method === "PATCH" && p.startsWith("/api/items/")) {
        return await patchItem(
          env,
          decodeURIComponent(p.slice(11)).slice(0, 40),
          await req.json() as Record<string, unknown>,
        );
      }
      if (req.method === "POST" && p === "/api/items") {
        const b = await req.json() as Record<string, unknown>;
        const title = clean(b.title, 200).trim(), area = clean(b.area, 20);
        if (!title || !area) return json({ error: "title and area needed" }, 400);
        const id = "n" + crypto.randomUUID().slice(0, 8);
        const max =
          (await q<{ m: number }>(env.DB, "SELECT COALESCE(MAX(ord),0) AS m FROM items WHERE area = ?", area))[0].m;
        await env.DB.prepare(
          "INSERT INTO items (id, kind, area, day, title, owner, status, note, ord, updated_at) VALUES (?, 'task', ?, NULL, ?, ?, 'todo', '', ?, ?)",
        ).bind(id, area, title, clean(b.owner, 40) || "You", max + 1, new Date().toISOString()).run();
        return json({ ok: true, id });
      }
      return json({ error: "not found" }, 404);
    } catch {
      return json({ error: "failed" }, 500);
    }
  },
};
