// `deno task deploy:admin --email ADDRESS [--seed board.json] [--dry-run]`: set up and deploy admin.keystand.dev.
// Run it with the Keystand Cloudflare token: doppler run -p keystand -c dev --only-secrets CLOUDFLARE_API_TOKEN,
// CLOUDFLARE_ACCOUNT_ID -- deno task deploy:admin --email you@example.com
// Order matters: (1) the D1 database, (2) the Cloudflare Access app and its one-email policy, (3) the Worker. The
// Worker goes live only after the gate exists, and it checks Access's signed token itself as well (admin/worker).
// The email and every id live only in a temporary wrangler config, never in the repo. `--seed` loads the launch
// board (a JSON array of {id, data}) into an empty table once.
const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const args = Deno.args;
const flag = (n: string) => args.includes(n);
const opt = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const email = opt("--email"), seed = opt("--seed"), dry = flag("--dry-run");
const HOST = "admin.keystand.dev", ZONE = "keystand.dev";
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("usage: deno task deploy:admin --email ADDRESS [--seed board.json] [--dry-run]");
  Deno.exit(2);
}
const token = Deno.env.get("CLOUDFLARE_API_TOKEN"), account = Deno.env.get("CLOUDFLARE_ACCOUNT_ID");
if (!token || !account) {
  console.error("deploy:admin: needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (run it under doppler run).");
  Deno.exit(2);
}
const say = (s: string) => console.log(`deploy:admin: ${s}`);

async function cf<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json() as {
    success: boolean;
    result: T;
    errors?: { code: number; message?: string; error?: string }[];
  };
  if (!j.success) {
    throw new Error(
      `${method} ${path.split("?")[0]}: ${j.errors?.map((e) => e.message ?? e.error ?? e.code).join("; ")}`,
    );
  }
  return j.result;
}
async function run(cmd: string, a: string[], cwd: string, env: Record<string, string> = {}): Promise<string> {
  const r = await new Deno.Command(cmd, { args: a, cwd, env, stdout: "piped", stderr: "piped" }).output();
  const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
  if (!r.success) throw new Error(`${cmd} ${a.join(" ")} failed:\n${out.slice(-600)}`);
  return out;
}

const zones = await cf<{ id: string }[]>("GET", `/zones?name=${ZONE}`);
if (!zones[0]) throw new Error(`zone ${ZONE} not found`);
const zoneId = zones[0].id;

// 1. databases
const dbs = await cf<{ uuid: string; name: string }[]>("GET", `/accounts/${account}/d1/database?per_page=100`);
let adminDb = dbs.find((d) => d.name === "keystand_admin")?.uuid;
const teleDb = dbs.find((d) => d.name === "keystand_telemetry")?.uuid;
if (!teleDb) throw new Error("keystand_telemetry database not found");
if (!adminDb) {
  say("creating the keystand_admin database");
  if (!dry) {
    adminDb = (await cf<{ uuid: string }>("POST", `/accounts/${account}/d1/database`, { name: "keystand_admin" })).uuid;
  }
} else say("keystand_admin database exists");

// 2. the gate
type App = { id: string; aud: string; domain: string };
const apps = await cf<App[]>("GET", `/accounts/${account}/access/apps?per_page=100`);
let app = apps.find((a) => a.domain === HOST);
// A token without Access read sees no apps at all. When the gate already exists, name it instead of making a second:
// ACCESS_AUD (the app's AUD tag) and ACCESS_TEAM_DOMAIN (e.g. team.cloudflareaccess.com); its policy is then not checked.
const knownAud = Deno.env.get("ACCESS_AUD");
if (!app && knownAud) {
  if (!/^[0-9a-f]{64}$/.test(knownAud)) throw new Error("ACCESS_AUD is not a 64-character AUD tag");
  say(`using the existing Access app (AUD from ACCESS_AUD); its one-email policy is not re-checked`);
  app = { id: "", aud: knownAud, domain: HOST };
} else if (!app) {
  say(`creating the Access app for ${HOST}, allowing only ${email}`);
  if (!dry) {
    app = await cf<App>("POST", `/accounts/${account}/access/apps`, {
      name: "Keystand admin",
      domain: HOST,
      type: "self_hosted",
      session_duration: "24h",
      app_launcher_visible: false,
      policies: [{ name: "owner only", decision: "allow", include: [{ email: { email } }] }],
    });
  }
} else {
  say(`the Access app for ${HOST} exists`);
  const pols = await cf<{ id: string; include: { email?: { email: string } }[]; decision: string }[]>(
    "GET",
    `/accounts/${account}/access/apps/${app.id}/policies`,
  );
  const ok = pols.length === 1 && pols[0].decision === "allow" && pols[0].include.length === 1 &&
    pols[0].include[0].email?.email.toLowerCase() === email.toLowerCase();
  if (!ok) {
    throw new Error(`the Access app's policies are not exactly "allow ${email}"; fix them in the dashboard first`);
  }
}
const org = await cf<{ auth_domain: string }>("GET", `/accounts/${account}/access/organizations`).catch(() => null);
const teamDomain = org?.auth_domain ?? Deno.env.get("ACCESS_TEAM_DOMAIN");
if (dry) {
  say("dry run: nothing deployed");
  Deno.exit(0);
}
if (!app || !adminDb) throw new Error("setup incomplete");
if (!teamDomain) {
  throw new Error("can't read the Access team domain (token lacks Access read?); set ACCESS_TEAM_DOMAIN");
}

// 3. the Worker, from a temporary copy with the real ids
const tmp = await Deno.makeTempDir({ prefix: "keystand-admin-" });
try {
  await run("cp", ["-R", `${ROOT}/admin/worker/.`, tmp], ROOT);
  let toml = await Deno.readTextFile(`${tmp}/wrangler.toml`);
  const ids = [adminDb, teleDb];
  toml = toml.replace(/database_id = "0{8}-0{4}-0{4}-0{4}-0{12}"/g, () => `database_id = "${ids.shift()}"`);
  toml = toml.replace("REPLACE.cloudflareaccess.com", teamDomain).replace(
    'POLICY_AUD = "REPLACE"',
    `POLICY_AUD = "${app.aud}"`,
  )
    .replace('ALLOWED_EMAIL = "REPLACE"', `ALLOWED_EMAIL = "${email}"`).replace(
      'ZONE_ID = "REPLACE"',
      `ZONE_ID = "${zoneId}"`,
    );
  await Deno.writeTextFile(`${tmp}/wrangler.local.toml`, toml);
  const env = {
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: account,
    PATH: Deno.env.get("PATH") ?? "",
    HOME: Deno.env.get("HOME") ?? "",
  };
  say("applying migrations");
  await run(
    "npx",
    ["-y", "wrangler@4", "d1", "migrations", "apply", "keystand_admin", "--remote", "-c", "wrangler.local.toml"],
    tmp,
    env,
  );
  if (seed) {
    const have = await cf<{ results: { n: number }[] }[]>("POST", `/accounts/${account}/d1/database/${adminDb}/query`, {
      sql: "SELECT COUNT(*) AS n FROM items",
    });
    if (have[0].results[0].n === 0) {
      const rows = JSON.parse(await Deno.readTextFile(seed)) as { id: string; data: Record<string, unknown> }[];
      const now = new Date().toISOString();
      const q = (v: unknown) => v === null || v === undefined ? "NULL" : `'${String(v).replaceAll("'", "''")}'`;
      const sql = rows.map((r) =>
        `INSERT INTO items (id,kind,area,day,title,owner,status,note,ord,rec,answer,mitigation,updated_at) VALUES (${
          [
            r.id,
            r.data.kind,
            r.data.area,
            r.data.day,
            r.data.title,
            r.data.owner,
            r.data.status,
            r.data.note ?? "",
            r.data.order ?? 0,
            r.data.rec,
            r.data.answer,
            r.data.mitigation,
            now,
          ].map((v, i) => i === 8 ? Number(v) : q(v)).join(",")
        });`
      ).join("\n");
      await Deno.writeTextFile(`${tmp}/seed.sql`, sql);
      await run(
        "npx",
        [
          "-y",
          "wrangler@4",
          "d1",
          "execute",
          "keystand_admin",
          "--remote",
          "--file",
          "seed.sql",
          "-c",
          "wrangler.local.toml",
        ],
        tmp,
        env,
      );
      say(`seeded ${rows.length} board rows`);
    } else say("board already has rows: not seeding");
  }
  say("deploying the Worker");
  await run("npx", ["-y", "wrangler@4", "deploy", "-c", "wrangler.local.toml"], tmp, env);
} finally {
  await Deno.remove(tmp, { recursive: true }).catch(() => {});
}

// 4. check the gate from outside: no token must never see the page
await new Promise((r) => setTimeout(r, 8000));
const res = await fetch(`https://${HOST}/`, { redirect: "manual" });
const loc = res.headers.get("location") ?? "";
if (res.status === 200) {
  throw new Error(`${HOST} answered 200 without a login: the gate is NOT working. Remove the route now.`);
}
say(
  `${HOST} without a login: ${res.status}${loc.includes("cloudflareaccess.com") ? " (sent to the Access login)" : ""}`,
);
