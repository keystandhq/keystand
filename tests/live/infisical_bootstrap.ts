// Bootstrap a throwaway LOCAL self-hosted Infisical for the live tests (tools/live_stores.sh only).
//
//     deno run -A tests/live/infisical_bootstrap.ts http://127.0.0.1:<port> <out dir>
//
// POST /api/v1/admin/bootstrap (admin user + org + an instance machine identity with a token), then
// POST /api/v1/projects (default envs dev/staging/prod). Writes <out>/token (0600) and <out>/project.
// The generated admin email/password are used once and never printed or stored.

async function call(base: string, method: string, path: string, body?: unknown, token?: string) {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = "Bearer " + token;
  const r = await fetch(base + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const text = await r.text();
  return [r.status, r.ok ? JSON.parse(text || "null") : null] as const;
}

const hex = (n: number) =>
  [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function main() {
  const base = Deno.args[0].replace(/\/+$/, ""), out = Deno.args[1];
  if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw new Error("refusing: only a local Infisical");
  const [code, d] = await call(base, "POST", "/api/v1/admin/bootstrap", {
    email: `keystand-test-${hex(3)}@example.com`,
    password: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))) + "Aa1!",
    organization: "kgtest",
  });
  if (code !== 200) throw new Error(`bootstrap failed: HTTP ${code}`);
  const token: string = d.identity.credentials.token;
  const [c2, p] = await call(base, "POST", "/api/v1/projects", {
    projectName: "kgtest",
    slug: "kgtest-live",
    type: "secret-manager",
  }, token);
  if (c2 !== 200) throw new Error(`project create failed: HTTP ${c2}`);
  await Deno.writeTextFile(`${out}/token`, token, { mode: 0o600 });
  await Deno.writeTextFile(`${out}/project`, p.project.id);
  console.log("environments:", (p.project.environments ?? []).map((e: { slug: string }) => e.slug).join(","));
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error((e as Error).message);
    Deno.exit(1);
  }
}
