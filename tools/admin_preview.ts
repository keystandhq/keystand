// A local preview of the admin dashboard (admin/worker) with made-up fixture data: no network calls, no secrets,
// no Access check. For designing the page only; nothing here is deployed.
//   deno run --allow-net=127.0.0.1 tools/admin_preview.ts [--port 8790]
// Then open http://127.0.0.1:8790/#traffic. Query options: ?theme=dark|light (forces the theme), ?empty=1 (nothing
// connected: the empty states), ?quiet=1 (connected, but almost no traffic).
import { PAGE } from "../admin/worker/src/page.ts";

const port = Number(Deno.args[Deno.args.indexOf("--port") + 1]) || 8790;
const DAY = 864e5;

// A small seeded generator so every reload shows the same fixture.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

function fixtures(quiet: boolean) {
  const r = rng(7);
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  const hourNow = new Date().getUTCHours() + new Date().getUTCMinutes() / 60;
  const day = (i: number) => new Date(today - (13 - i) * DAY).toISOString().slice(0, 10);
  const rel = [
    { tag: "v1.0.11", ago: 1, downloads: 212 },
    { tag: "v1.0.10", ago: 5, downloads: 388 },
    { tag: "v1.0.9", ago: 10, downloads: 301 },
    { tag: "v1.0.8", ago: 19, downloads: 260 },
  ];
  const relDays = new Set(rel.map((x) => x.ago));
  // Growth, weekend dips, a bump on and after each release; today only partly counted.
  const series = (base: number, growth: number, bump: number) =>
    Array.from({ length: 14 }, (_, i) => {
      const ago = 13 - i, wd = new Date(today - ago * DAY).getUTCDay();
      let v = base * (1 + growth * i) * (wd === 0 || wd === 6 ? 0.55 : 1) * (0.85 + 0.3 * r());
      if (relDays.has(ago)) v *= bump;
      if (relDays.has(ago + 1)) v *= 1 + (bump - 1) / 2;
      if (ago === 0) v *= hourNow / 24;
      return Math.round(quiet ? v / 40 : v);
    });
  const site = series(90, 0.09, 2.1), ghv = series(40, 0.07, 1.8), clones = series(9, 0.05, 1.6);
  const installs = series(4, 0.12, 1.4);
  const hours = [];
  for (let k = 7 * 24; k >= 0; k--) {
    const t = new Date(Date.now() - k * 3600e3);
    t.setUTCMinutes(0, 0, 0);
    const hr = t.getUTCHours(), wd = t.getUTCDay();
    const curve = Math.max(0.05, Math.sin(((hr - 9) / 24) * 2 * Math.PI) + 0.6); // most around 15:00-18:00 UTC
    const n = Math.round(curve * 6 * (wd === 0 || wd === 6 ? 0.5 : 1) * (0.5 + r()) * (quiet ? 0.05 : 1));
    if (n) hours.push({ hour: t.toISOString().slice(0, 19) + "Z", pages: n });
  }
  const traffic = {
    connected: true,
    total: { pages: sum(site), visits: Math.round(sum(site) * 0.7) },
    buckets: {
      people: { pages: Math.round(sum(site) * 0.46), visits: Math.round(sum(site) * 0.38) },
      suspect: { pages: Math.round(sum(site) * 0.12), visits: Math.round(sum(site) * 0.1) },
      bot: { pages: Math.round(sum(site) * 0.34), visits: Math.round(sum(site) * 0.18) },
      other: { pages: Math.round(sum(site) * 0.08), visits: Math.round(sum(site) * 0.04) },
    },
    topAgents: [
      { ua: "Chrome 143 · Mac", bucket: "people", pages: 412, visits: 301 },
      { ua: "Googlebot", bucket: "bot", pages: 260, visits: 90 },
      { ua: "Safari 19 · iOS", bucket: "people", pages: 188, visits: 150 },
      { ua: "ClaudeBot", bucket: "bot", pages: 120, visits: 40 },
      { ua: "Chrome 120 · Windows", bucket: "suspect", pages: 64, visits: 50 },
    ],
    topPaths: [
      { path: "/", pages: 520 },
      { path: "/get/openai/", pages: 140 },
      { path: "/docs/", pages: 98 },
      { path: "/pricing/", pages: 61 },
    ],
    days: site.map((pageViews, i) => ({ day: day(i), pageViews })).filter((_, i) => i !== 3), // a missing day
    hours,
  };
  const gh = (vals: number[]) => vals.map((count, i) => ({ day: day(i), count, uniques: Math.ceil(count * 0.4) }));
  const ghtraffic = {
    connected: true,
    views: { count: sum(ghv), uniques: Math.round(sum(ghv) * 0.4), days: gh(ghv) },
    clones: { count: sum(clones), uniques: Math.round(sum(clones) * 0.5), days: gh(clones) },
    referrers: [
      { referrer: "news.ycombinator.com", count: 210, uniques: 160 },
      { referrer: "keystand.dev", count: 120, uniques: 80 },
      { referrer: "github.com", count: 44, uniques: 30 },
    ],
    paths: [
      { path: "/keystandhq/keystand", count: 400, uniques: 220 },
      { path: "/keystandhq/keystand/releases", count: 60, uniques: 40 },
    ],
  };
  const signals = {
    stars: quiet ? 3 : 184,
    forks: 9,
    issues: 4,
    recipeStars: 21,
    npmWeek: 342,
    releases: rel.map((x) => ({
      tag: x.tag,
      downloads: x.downloads,
      published: new Date(today - x.ago * DAY).toISOString().slice(0, 10),
    })),
  };
  const usage = {
    days: 14,
    daily: installs.map((n, i) => ({ day: day(i), installs: n, events: n * 6 })).filter((x) => x.installs > 0),
    outcomes: [{ outcome: "ok", n: 140 }, { outcome: "error", n: 12 }],
    actions: [{ action: "get", n: 90, ok: 82 }, { action: "revoke", n: 20, ok: 19 }],
    firstKey: { n: 30, ok: 26 },
    failures: [{ site: "openai", kind: "selector", step: "4", n: 3 }],
    sites: [{ site: "openai", n: 30, ok: 27 }, { site: "resend", n: 18, ok: 18 }],
    versions: [{ version: "1.0.11", n: 40 }, { version: "1.0.10", n: 22 }],
    os: [{ os: "darwin", n: 50 }, { os: "linux", n: 12 }],
    stores: [{ store: "env", n: 60 }, { store: "keychain", n: 30 }],
    installs: installs.map((n, i) => ({ day: day(i), sh: n * 3, ps1: n })).reverse(),
    recipes: [
      { site: "openai", get: 120, tour: 14, search: 40, dry: 6, reported: 30, ok: 27 },
      { site: "resend", get: 61, tour: 3, search: 12, dry: 2, reported: 18, ok: 18 },
      { site: "anthropic", get: 44, tour: 0, search: 9, dry: 0, reported: 0, ok: 0 },
    ],
    terms: [{ term: "openai", n: 40 }, { term: "stripe", n: 12 }, { term: "supabase", n: 7 }],
    noResult: [{ term: "twilio", n: 5 }, { term: "mailgun", n: 2 }],
  };
  return { traffic, ghtraffic, signals, usage };
}
const board = [
  { id: "t1", kind: "task", area: "dev", title: "Ship 1.0.12", status: "doing", owner: "Claude", ord: 1 },
  { id: "t2", kind: "task", area: "dev", title: "Fix the Windows installer path", status: "done", owner: "You" },
  { id: "t3", kind: "task", area: "test", title: "Prove ten more recipes from sign-up", status: "todo", owner: "You + Claude", day: "2026-12-20" },
  { id: "t4", kind: "task", area: "marketing", title: "Post the launch video", status: "todo", owner: "You", day: "2026-12-10" },
  { id: "t5", kind: "task", area: "visibility", title: "Show HN post", status: "done", owner: "You" },
  { id: "t6", kind: "task", area: "legal", title: "Trademark screen", status: "blocked", owner: "Taylor" },
  { id: "d1", kind: "decision", title: "Price the team plan", status: "decide", rec: "Free until 50 users" },
  { id: "r1", kind: "risk", title: "A site changes its sign-up page", status: "todo", mitigation: "Nightly recipe sweep" },
];
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

Deno.serve({ hostname: "127.0.0.1", port }, (req) => {
  const u = new URL(req.url), ref = new URL(req.headers.get("referer") ?? req.url);
  const opt = (k: string) => u.searchParams.get(k) ?? ref.searchParams.get(k);
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  if (u.pathname === "/") {
    const theme = opt("theme");
    const html = theme
      ? PAGE.replace('<html lang="en">', `<html lang="en" data-theme="${theme === "dark" ? "dark" : "light"}">`)
      : PAGE;
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const empty = opt("empty") === "1", f = fixtures(opt("quiet") === "1");
  const off = { connected: false, why: "no analytics token yet" };
  switch (u.pathname) {
    case "/api/traffic":
      return json(empty ? off : f.traffic);
    case "/api/ghtraffic":
      return json(empty ? { connected: false, why: "no GH_TRAFFIC_TOKEN secret on the Worker" } : f.ghtraffic);
    case "/api/signals":
      return json(empty ? { ...f.signals, releases: [] } : f.signals);
    case "/api/usage":
      return json(empty ? { ...f.usage, daily: [] } : f.usage);
    case "/api/board":
      return json({ items: empty ? [] : board, email: "preview@example.invalid" });
  }
  return json({ error: "not found" });
});
