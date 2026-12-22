// Opt-in live tests: each store's real lifecycle against the real tool, with a fake key.
//
// Never run by default CI (tests/live is outside `deno task test`, and every test is gated behind KEYSTAND_LIVE=1 plus
// the tool/service being set up). Run them with tools/live_stores.sh, which brings up throwaway local services (dev
// Vault/OpenBao, LocalStack, Vaultwarden, a Linux keyring container), exports their env and tears everything down
// after:
//
//     tools/live_stores.sh               # all available
//     tools/live_stores.sh pass vault    # some
//
// Each case runs tests/live/lifecycle.ts in a child process with the fake key on stdin, then checks the child passed
// every step and that the value never appears in its stdout/stderr.

const HERE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
const env = (name: string) =>
  ["KEYSTAND_", "KEYRACK_", "KEYGAL_"].map((p) => Deno.env.get(p + name)).find((v) => v !== undefined);
const LIVE = env("LIVE") === "1";
const has = (n: string) => !!Deno.env.get(n);

async function which(bin: string): Promise<boolean> {
  for (const d of (Deno.env.get("PATH") ?? "").split(":")) {
    try {
      if ((await Deno.stat(`${d}/${bin}`)).isFile) return true;
    } catch { /* next */ }
  }
  return false;
}

function fakeValue(): string {
  const b = crypto.getRandomValues(new Uint8Array(20));
  return "kgtest_FAKE_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

interface How {
  opts?: Record<string, unknown>;
  env?: Record<string, string>;
  container?: string; // run inside the Linux container (repo mounted read-only at /src)
}

function fail(msg: string): never {
  throw new Error(msg);
}

async function runLifecycle(store: string, h: How = {}, readCapable = true) {
  const value = fakeValue();
  const args = [store, JSON.stringify(h.opts ?? {})];
  const [cmd, argv] = h.container
    ? ["docker", ["exec", "-i", h.container, "/src/tests/live/in_linux.sh", "/src/tests/live/lifecycle.ts", ...args]]
    : [Deno.execPath(), ["run", "-A", "--quiet", `${HERE}/lifecycle.ts`, ...args]];
  const p = new Deno.Command(cmd, {
    args: argv,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
    ...(h.env ? { env: h.env, clearEnv: true } : {}),
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(value));
  await w.close();
  const o = await p.output();
  const out = new TextDecoder().decode(o.stdout), err = new TextDecoder().decode(o.stderr);
  if ((out + err).includes(value)) fail("the key value reached the child's output");
  const steps = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  if (!steps.length) fail(`no steps; stderr: ${err.slice(-800)}`);
  console.log(`  ${store}: ` + steps.map((s) => `${s.step}=${s.ok ? "ok" : "FAIL"}`).join(" "));
  const bad = steps.filter((s) => !s.ok);
  if (bad.length) fail(`failed steps: ${JSON.stringify(bad)}\nstderr: ${err.slice(-800)}`);
  if (o.code !== 0) fail(err.slice(-800));
  const names = new Set(steps.map((s) => s.step));
  const need = ["status", "store", "delete", "argv_clean", "env_clean", "home_clean"];
  // OneCLI and authsome also prove their own guards: a foreign item is seen before a mint, refused and left alone
  if (["onecli", "authsome"].includes(store)) need.push("ready_for", "foreign_name_taken", "foreign_store_refused");
  // read-capable stores also run rotation (new key in, old cleared) and the foreign-item checks
  if (readCapable) {
    need.push("rotate_new_cleared", "rotate_old_value_gone", "foreign_other_id_left_alone", "foreign_item_left_alone");
  }
  for (const n of need) if (!names.has(n)) fail(`no ${n} step`);
}

const envWithout = (...prefixes: string[]) =>
  Object.fromEntries(Object.entries(Deno.env.toObject()).filter(([k]) => !prefixes.some((p) => k.startsWith(p))));

function live(name: string, fn: (t: Deno.TestContext) => Promise<void | "skip">) {
  Deno.test({ name, ignore: !LIVE, fn: async (t) => void (await fn(t)) });
}
const skip = (why: string): "skip" => {
  console.log(`  skipped: ${why}`);
  return "skip";
};

live("pass", async () => {
  if ((await which("pass")) && has("PASSWORD_STORE_DIR") && has("GNUPGHOME")) return await runLifecycle("pass");
  const ctr = env("LIVE_LINUX_CONTAINER");
  if (!ctr) return skip("no pass with a throwaway PASSWORD_STORE_DIR/GNUPGHOME, and no Linux container");
  await runLifecycle("pass", { container: ctr });
});

live("vault", async () => {
  if (!(has("VAULT_ADDR") && has("VAULT_TOKEN"))) return skip("no dev Vault (VAULT_ADDR/VAULT_TOKEN)");
  await runLifecycle("vault", { env: envWithout("BAO_") });
});

live("openbao", async () => {
  if (!(has("BAO_ADDR") && has("BAO_TOKEN"))) return skip("no dev OpenBao (BAO_ADDR/BAO_TOKEN)");
  await runLifecycle("vault", { env: envWithout("VAULT_") });
});

live("aws_sm", async () => {
  const ep = env("LIVE_AWS_ENDPOINT");
  if (!((await which("aws")) && ep && has("AWS_CONFIG_FILE"))) return skip("no LocalStack endpoint / temp AWS config");
  await runLifecycle("aws-sm", { opts: { endpoint: ep, region: "us-east-1", recovery_window_days: 0 } });
});

live("bw", async () => {
  if (!((await which("bw")) && has("BW_SESSION") && has("BITWARDENCLI_APPDATA_DIR"))) {
    return skip("no unlocked throwaway Bitwarden session (Vaultwarden)");
  }
  await runLifecycle("bw", { opts: {} }); // default: delete moves the item to the trash
  await runLifecycle("bw", { opts: { permanent: true } });
});

live("infisical", async () => {
  const dom = env("LIVE_INFISICAL_DOMAIN"), pid = env("LIVE_INFISICAL_PROJECT");
  if (!(dom && pid && has("INFISICAL_TOKEN"))) return skip("no self-hosted Infisical (domain/project/token)");
  await runLifecycle("infisical", { opts: { domain: dom, project_id: pid, environment: "dev" } });
});

// Real cloud accounts (no emulator): a throwaway Doppler project through a 30-minute token tools/live_stores.sh made,
// and a throwaway GCP project through gcloud's own login. Both hold only kgtest_FAKE_ keys.
live("doppler", async () => {
  const proj = env("LIVE_DOPPLER_PROJECT");
  if (!(proj && has("DOPPLER_TOKEN") && (await which("doppler")))) return skip("no throwaway Doppler project/token");
  await runLifecycle("doppler", { opts: { project: proj, config: "dev" } });
});

live("gcp_sm", async () => {
  const proj = env("LIVE_GCP_PROJECT");
  if (!(proj && has("CLOUDSDK_CONFIG") && (await which("gcloud")))) return skip("no throwaway GCP project");
  await runLifecycle("gcp-sm", { opts: { project: proj } });
});

live("secret_tool_linux", async () => {
  const ctr = env("LIVE_LINUX_CONTAINER");
  if (!ctr) return skip("no Linux keyring container");
  await runLifecycle("secret-tool", { container: ctr });
});

// The .env file, in a throwaway git repo.
live("env_file", async () => {
  await runLifecycle("env");
});

// The real login Keychain, under its own service name (keystand-live-test), only fake keys, all deleted by the run.
live("keychain", async () => {
  if (Deno.build.os !== "darwin") return skip("not a Mac");
  await runLifecycle("keychain", { opts: { service: "keystand-live-test" } });
});

live("latchkey", async () => {
  if (!((await which("latchkey")) && has("LATCHKEY_DIRECTORY") && has("LATCHKEY_ENCRYPTION_KEY"))) {
    return skip("latchkey + a throwaway LATCHKEY_DIRECTORY/LATCHKEY_ENCRYPTION_KEY not set up");
  }
  await runLifecycle("latchkey", { opts: { service: "openrouter" } }, false); // must be a built-in service; write-only
});

// OneCLI: a throwaway vault in the human's account (KEYSTAND_LIVE_ONECLI_VAULT) through their `onecli login`; the fake
// key goes to a service for a host under the reserved .example TLD, so the gateway never sends it anywhere real.
live("onecli", async () => {
  const vault = env("LIVE_ONECLI_VAULT");
  if (!(vault && (await which("onecli")))) return skip("no onecli, or KEYSTAND_LIVE_ONECLI_VAULT (a throwaway vault)");
  await runLifecycle("onecli", { opts: { vault } }, false);
});

// Vercel: a throwaway project (KEYSTAND_LIVE_VERCEL_PROJECT) through vercel's own login.
live("vercel", async () => {
  const project = env("LIVE_VERCEL_PROJECT");
  if (!(project && (await which("vercel")))) return skip("no vercel or KEYSTAND_LIVE_VERCEL_PROJECT");
  await runLifecycle("vercel", { opts: { project, environment: "development" } }, false);
});

// Cloudflare Worker secrets: a throwaway Worker (KEYSTAND_LIVE_WORKER) with the maintainer's Cloudflare token.
live("wrangler", async () => {
  const worker = env("LIVE_WORKER");
  if (!(worker && (await which("wrangler")) && has("CLOUDFLARE_API_TOKEN"))) {
    return skip("no wrangler, KEYSTAND_LIVE_WORKER or CLOUDFLARE_API_TOKEN");
  }
  await runLifecycle("wrangler", { opts: { worker } }, false);
});

// Supabase Edge Function secrets: one project (KEYSTAND_LIVE_SUPABASE_REF) with a short-lived token scoped to it.
live("supabase", async () => {
  const ref = env("LIVE_SUPABASE_REF");
  if (!(ref && (await which("supabase")) && has("SUPABASE_ACCESS_TOKEN"))) {
    return skip("no supabase, KEYSTAND_LIVE_SUPABASE_REF or SUPABASE_ACCESS_TOKEN");
  }
  await runLifecycle("supabase", { opts: { project_ref: ref } }, false);
});

// GitHub Actions secrets: a throwaway private repo (KEYSTAND_LIVE_GH_REPO) through gh's own login.
live("gh_secret", async () => {
  const repo = env("LIVE_GH_REPO");
  if (!(repo && (await which("gh")) && has("GH_TOKEN"))) return skip("no gh, KEYSTAND_LIVE_GH_REPO or GH_TOKEN");
  await runLifecycle("gh-secret", { opts: { repo } }, false);
});

// authsome: a throwaway AUTHSOME_HOME and its own daemon port (tools/live_stores.sh), never the user's authsome.
live("authsome", async () => {
  if (!((await which("authsome")) && has("AUTHSOME_HOME") && has("AUTHSOME_BASE_URL"))) {
    return skip("no authsome, or no throwaway AUTHSOME_HOME/AUTHSOME_BASE_URL");
  }
  await runLifecycle("authsome", { opts: {} }, false);
});
