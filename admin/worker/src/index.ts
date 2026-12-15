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
    `SELECT outcome, COUNT(*) AS n FROM events WHERE received_day >= ${since} GROUP BY outcome ORDER BY n DESC`,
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
    `SELECT COALESCE(site,'-') AS site, COALESCE(kind,'-') AS kind, COALESCE(step,'-') AS step, COUNT(*) AS n FROM events WHERE outcome <> 'ok' AND received_day >= ${since} GROUP BY 1,2,3 ORDER BY n DESC LIMIT 10`,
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
  return {
    days: 14,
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

async function traffic(env: Env) {
  if (!env.CF_API_TOKEN) return { connected: false, why: "no analytics token yet" };
  const from = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
  const query =
    `query($z:String!,$from:Date!){viewer{zones(filter:{zoneTag:$z}){httpRequests1dGroups(limit:20,orderBy:[date_ASC],filter:{date_geq:$from}){dimensions{date} sum{requests pageViews} uniq{uniques}}}}}`;
  const r = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { z: env.ZONE_ID, from } }),
  });
  const j = await r.json() as {
    data?: {
      viewer: {
        zones: {
          httpRequests1dGroups: {
            dimensions: { date: string };
            sum: { requests: number; pageViews: number };
            uniq: { uniques: number };
          }[];
        }[];
      };
    };
    errors?: unknown[];
  };
  if (j.errors?.length || !j.data) return { connected: false, why: "the token can't read zone analytics" };
  const g = j.data.viewer.zones[0]?.httpRequests1dGroups ?? [];
  return {
    connected: true,
    days: g.map((x) => ({
      day: x.dimensions.date,
      requests: x.sum.requests,
      pageViews: x.sum.pageViews,
      visitors: x.uniq.uniques,
    })),
  };
}

async function signals() {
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
    ? (rels as unknown as { tag_name: string; assets: { download_count: number }[] }[]).map((r) => ({
      tag: r.tag_name,
      downloads: r.assets.reduce((a, x) => a + x.download_count, 0),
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
