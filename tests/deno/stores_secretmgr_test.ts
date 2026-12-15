// Secret managers (doppler, vault, infisical, aws-sm, gcp-sm, azure-kv) against what the real tools answer.
// The canned outputs below were taken from the real CLIs where one is installed (doppler 3.77.1, aws-cli 2.43.2,
// vault 2.2.2 dev server; see the notes on each test) and from the vendors' docs otherwise (az, infisical).
import { assert, assertEquals } from "./_assert.ts";
import { caught, FakeRest, fakeTest, infisicalHandler, vaultHandler } from "./_fakes.ts";
import { KeyCtx, Query, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { make } from "../../src/helper/stores/registry.ts";
import { Result, type RunFn } from "../../src/helper/stores/runner.ts";
import { cmFacts } from "../../src/helper/stores/vault.ts";

const VALUE = "ks_test_FAKE_0000";
const enc = new TextEncoder();

async function ctxFor(facts: Record<string, any> | null = null) {
  const sha = await new Secret(VALUE).sha256();
  return new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: "EXAMPLE_API_KEY", sha256: sha, facts });
}

/** A runner that answers each argv with [rc, stdout, stderr] and records the argvs. */
function canned(answer: (argv: string[]) => [number, string, string]): { run: RunFn; calls: string[][] } {
  const calls: string[][] = [];
  const run: RunFn = (argv) => {
    calls.push(argv.slice(1));
    const [rc, out, err] = answer(argv.slice(1));
    return Promise.resolve(new Result(rc, enc.encode(out), enc.encode(err), false));
  };
  return { run, calls };
}

// ---------------- vault (real Vault 2.2.2 dev server) ----------------

fakeTest("vault: a mount with cas_required takes the write with the version it replaces", async (f) => {
  const rest = new FakeRest(vaultHandler);
  rest.mode = "cas";
  try {
    const s = make("vault", { addr: rest.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const ctx = await ctxFor();
    const p = await s.store(ctx, new Secret(VALUE));
    assertEquals((await s.read(p)).revealStr(), VALUE);
    await s.store(ctx, new Secret(VALUE)); // a retry (sync) replaces version 1
    assertEquals(rest.versions.get(`keystand/example/${ctx.key_id}`), 2);
    assertEquals(await s.delete(p, ctx), "deleted");
    assertEquals(rest.store.size, 0);
  } finally {
    await rest.close();
  }
});

fakeTest("vault: a KV v1 mount is not ready, and a write there leaves nothing behind", async (f) => {
  const rest = new FakeRest(vaultHandler);
  rest.mode = "kv1";
  try {
    const s = make("vault", { addr: rest.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const st = await s.status();
    assert(!st.ready && st.detail.includes("isn't a KV version 2"), st.detail);
    assert(st.fix?.includes("kv enable-versioning"), String(st.fix));
    const e = await caught(async () => await s.store(await ctxFor(), new Secret(VALUE)));
    assert(e instanceof StoreError && e.kind === "not_ready", String(e));
    assertEquals(rest.store.size, 0); // the v1 secret the write made was taken back
  } finally {
    await rest.close();
  }
});

fakeTest("vault: a mount that isn't there says so", async (f) => {
  const rest = new FakeRest(vaultHandler);
  try {
    const s = make("vault", { addr: rest.url, mount: "nomount" }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const st = await s.status();
    assert(!st.ready && st.detail.includes("no secrets engine at nomount/"), st.detail);
  } finally {
    await rest.close();
  }
});

fakeTest(
  "vault: the history goes in custom_metadata on one printable line (a newline is a 400 on a real Vault)",
  async (f) => {
    const rest = new FakeRest(vaultHandler);
    try {
      const s = make("vault", { addr: rest.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
      const history = ["2026-12-12T10:00:00Z minted", "2026-12-12T10:00:05Z delivered vault"];
      const ctx = await ctxFor({ keystand_history: history, keystand_state: "live" });
      const p = await s.store(ctx, new Secret(VALUE)); // the fake refuses an unprintable value like the real one
      const back = await s.readFacts(p);
      assertEquals(back?.keystand_history, history.join("\n"));
      const long = Array.from({ length: 40 }, (_, i) => `2026-12-12T10:00:${String(i).padStart(2, "0")}Z step ${i}`);
      const cm = cmFacts({ keystand_history: long });
      assert(enc.encode(cm.keystand_history).length <= 512 && !/[\n\r]/.test(cm.keystand_history));
      assert(cm.keystand_history.endsWith("step 39"), "the oldest lines go first");
    } finally {
      await rest.close();
    }
  },
);

fakeTest("vault: a failed call carries Vault's own reason, and an expired token says to log in", async (f) => {
  const rest = new FakeRest((_s, _m, raw) =>
    raw.startsWith("/v1/auth/token/lookup-self") ? [200, {}] : [400, { errors: ["something specific happened"] }]
  );
  try {
    const s = make("vault", { addr: rest.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const e = await caught(async () => await s.store(await ctxFor(), new Secret(VALUE)));
    assert(e instanceof StoreError && e.message.includes("HTTP 400 (something specific happened)"), String(e));
    assert(!e.message.includes(VALUE));
  } finally {
    await rest.close();
  }
  const denied = new FakeRest(vaultHandler);
  denied.mode = "denied";
  try {
    const st = await make("vault", { addr: denied.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home }).status();
    assert(!st.ready && st.detail.includes("token is expired") && st.fix?.includes("vault login"), st.detail);
  } finally {
    await denied.close();
  }
});

// ---------------- infisical (docs: POST/PATCH/DELETE /api/v4/secrets/{name}) ----------------

fakeTest("infisical: only a name that is taken becomes an update; any other 400 says why", async (f) => {
  const rest = new FakeRest(infisicalHandler);
  try {
    const env = { INFISICAL_TOKEN: "tok" };
    const s = make("infisical", { project_id: "proj-1", environment: "dev", domain: rest.url }, { env, home: f.home });
    const ctx = await ctxFor();
    await s.store(ctx, new Secret(VALUE));
    await s.store(ctx, new Secret(VALUE)); // taken: PATCH
    assertEquals(rest.requests.map((r) => r.method), ["POST", "POST", "PATCH"]);
    rest.mode = "badname";
    rest.requests.length = 0;
    const e = await caught(async () => await s.store(ctx, new Secret(VALUE)));
    assert(e instanceof StoreError && e.message.includes("HTTP 400 (Secret name is invalid)"), String(e));
    assertEquals(rest.requests.map((r) => r.method), ["POST"]); // not retried as a PATCH
  } finally {
    await rest.close();
  }
});

fakeTest("infisical: a delete that secret protection only requests is not reported as done", async (f) => {
  const rest = new FakeRest(infisicalHandler);
  try {
    const env = { INFISICAL_TOKEN: "tok" };
    const s = make("infisical", { project_id: "proj-1", environment: "dev", domain: rest.url }, { env, home: f.home });
    const ctx = await ctxFor();
    const p = await s.store(ctx, new Secret(VALUE));
    rest.mode = "approval";
    const e = await caught(() => s.delete(p, ctx));
    assert(e instanceof StoreError && e.message.includes("needs approval"), String(e));
    assertEquals((await s.find(new Query("example"))).length, 1);
  } finally {
    await rest.close();
  }
});

// ---------------- doppler 3.77.1 ----------------

fakeTest("doppler: an invalid DOPPLER_TOKEN (exit 0, {error}) and a missing login are not ready", async (f) => {
  const bad = canned((a) => a[0] === "me" ? [0, '{"error":"Invalid Auth token"}\n', ""] : [1, "", "?"]);
  const s = make("doppler", { project: "app", config: "dev" }, { env: {}, home: f.home, runner: bad.run });
  const st = await s.status();
  assert(!st.ready && st.detail.includes("Invalid Auth token") && st.fix?.includes("doppler login"), st.detail);
  const none = canned(() => [1, "", "\x1b[31mDoppler Error:\x1b[0m you must provide a token\n"]);
  const s2 = make("doppler", { project: "app", config: "dev" }, { env: {}, home: f.home, runner: none.run });
  const e = await caught(() =>
    s2.read({
      store: "doppler",
      loc: "doppler:app/dev/EXAMPLE_API_KEY",
      scope: { project: "app", config: "dev" },
      at: "",
    })
  );
  assert(e instanceof StoreError && e.kind === "not_ready" && e.fix?.includes("doppler login"), String(e));
});

fakeTest("doppler: status checks the project and config are reachable; reads are raw", async (f) => {
  const denied = canned((a) =>
    a[0] === "me"
      ? [0, '{"workplace":{"name":"w"}}', ""]
      : [1, "", "\x1b[31mDoppler Error:\x1b[0m This token does not have access to requested project 'nope'\n"]
  );
  const s = make("doppler", { project: "nope", config: "dev" }, { env: {}, home: f.home, runner: denied.run });
  const st = await s.status();
  assert(!st.ready && st.detail.includes("denied"), st.detail);
  const ok = canned((a) =>
    a[0] === "me"
      ? [0, "{}", ""]
      : a.includes("KEYSTAND_PROBE")
      ? [1, "", "Doppler Error: Could not find requested secret: KEYSTAND_PROBE\n"]
      : [0, VALUE + "\n", ""]
  );
  const s2 = make("doppler", { project: "app", config: "dev" }, { env: {}, home: f.home, runner: ok.run });
  assertEquals((await s2.status()).ready, true);
  const v = await s2.read({
    store: "doppler",
    loc: "doppler:app/dev/EXAMPLE_API_KEY",
    scope: { project: "app", config: "dev" },
    at: "",
  });
  assertEquals(v.revealStr(), VALUE);
  const get = ok.calls.filter((c) => c[1] === "get" && !c.includes("KEYSTAND_PROBE"));
  assert(get.length === 1 && get[0].includes("--raw"), "a read is raw (no ${REF} expansion)");
});

// ---------------- aws-sm (aws-cli 2.43.2) ----------------

const NO_REGION =
  '\naws: [ERROR]: An error occurred (NoRegion): You must specify a region. You can also configure your region by running "aws configure".\n';

fakeTest("aws-sm: no region is a config error (rc 253) with its own fix, not a login problem", async (f) => {
  const r = canned((a) => a[0] === "sts" ? [0, '{"Account":"000000000000"}', ""] : [253, "", NO_REGION]);
  const s = make("aws-sm", {}, { env: {}, home: f.home, runner: r.run });
  const st = await s.status();
  assert(!st.ready && st.fix?.includes("stores.aws-sm.region") && !st.fix.includes("sso login"), JSON.stringify(st));
});

fakeTest("aws-sm: expired SSO, bad keys, a missing profile and a denied policy each get their own kind", async (f) => {
  const kinds = async (rc: number, err: string) => {
    const r = canned(() => [rc, "", err]);
    const s = make("aws-sm", { region: "us-east-1" }, { env: {}, home: f.home, runner: r.run });
    const e = await caught(() => s.read({ store: "aws-sm", loc: "keystand/example/0123456789ab", scope: {}, at: "" }));
    return [(e as StoreError).kind, (e as StoreError).fix];
  };
  const sso = await kinds(
    255,
    "aws: [ERROR]: Error loading SSO Token: Token for https://x.awsapps.com/start does not exist\n",
  );
  assertEquals(sso[0], "not_ready");
  assert(String(sso[1]).includes("aws sso login"));
  assertEquals(
    (await kinds(
      254,
      "An error occurred (InvalidClientTokenId) when calling the X operation: The security token included in the request is invalid.\n",
    ))[0],
    "not_ready",
  );
  assertEquals((await kinds(255, "aws: [ERROR]: The config profile (nonexist) could not be found\n"))[0], "invalid");
  const denied = await kinds(
    254,
    "An error occurred (AccessDeniedException) when calling the GetSecretValue operation: User is not authorized\n",
  );
  assertEquals(denied[0], "denied");
  assert(String(denied[1]).includes("secretsmanager:"));
  // a word that merely contains "sso" is not a login problem
  assertEquals(
    (await kinds(254, "An error occurred (InvalidRequestException): the secret is associated with a replica\n"))[0],
    "error",
  );
});

fakeTest("aws-sm: status asks Secrets Manager for a secret that is never there", async (f) => {
  const r = canned((a) =>
    a[0] === "sts" ? [0, '{"Account":"000000000000"}', ""] : [
      254,
      "",
      "An error occurred (ResourceNotFoundException) when calling the DescribeSecret operation: Secrets Manager can't find the specified secret.\n",
    ]
  );
  const s = make("aws-sm", { region: "us-east-1" }, { env: {}, home: f.home, runner: r.run });
  assertEquals((await s.status()).ready, true);
  const probe = r.calls.find((c) => c[1] === "describe-secret")!;
  assert(probe.includes("keystand/probe/000000000000"));
});

// ---------------- gcp-sm (gcloud 594.0.0) ----------------

fakeTest("gcp-sm: the API switched off, an expired login and a missing permission each say what to run", async (f) => {
  const outcome = async (err: string) => {
    const r = canned((a) => a[0] === "auth" ? [0, "ya29.x\n", ""] : [1, "", err]);
    const s = make("gcp-sm", { project: "proj" }, { env: {}, home: f.home, runner: r.run });
    return await s.status();
  };
  const off = await outcome(
    "ERROR: (gcloud.secrets.describe) PERMISSION_DENIED: Secret Manager API has not been used in project 123 before or it is disabled.\n  reason: SERVICE_DISABLED\n",
  );
  assert(
    !off.ready && off.fix === "gcloud services enable secretmanager.googleapis.com --project proj",
    JSON.stringify(off),
  );
  const reauth = await outcome(
    "ERROR: (gcloud.secrets.describe) There was a problem refreshing your current auth tokens: Reauthentication failed.\n",
  );
  assert(!reauth.ready && reauth.fix?.includes("gcloud auth login"), JSON.stringify(reauth));
  const denied = await outcome(
    "ERROR: (gcloud.secrets.describe) PERMISSION_DENIED: Permission 'secretmanager.secrets.get' denied for resource\n",
  );
  assert(!denied.ready && denied.fix?.includes("roles/secretmanager"), JSON.stringify(denied));
  const good = await outcome(
    "ERROR: (gcloud.secrets.describe) NOT_FOUND: Secret [projects/123/secrets/keystand-probe-000000000000] not found.\n",
  );
  assertEquals(good.ready, true);
});

// ---------------- azure-kv (docs; az not installed) ----------------

fakeTest("azure-kv: a stale login, an unresolvable vault and a forbidden caller each say what to do", async (f) => {
  const outcome = async (err: string) => {
    const r = canned((a) => a[0] === "account" ? [0, "{}", ""] : [1, "", err]);
    const s = make("azure-kv", { vault: "kv" }, { env: {}, home: f.home, runner: r.run });
    return await s.status();
  };
  const stale = await outcome("ERROR: AADSTS70043: The refresh token has expired.\n");
  assert(!stale.ready && stale.fix === "run `az login`", JSON.stringify(stale));
  const dns = await outcome(
    "HTTPSConnectionPool(host='kv.vault.azure.net', port=443): Max retries exceeded (Failed to resolve 'kv.vault.azure.net')\n",
  );
  assert(!dns.ready && dns.fix?.includes("stores.azure-kv.vault"), JSON.stringify(dns));
  const forbidden = await outcome("ERROR: (Forbidden) Caller is not authorized to perform action on resource.\n");
  assert(!forbidden.ready && forbidden.fix?.includes("Key Vault Secrets Officer"), JSON.stringify(forbidden));
  const good = await outcome(
    "ERROR: (SecretNotFound) A secret with (name/id) keystand-probe-000000000000 was not found in this key vault.\n",
  );
  assertEquals(good.ready, true);
});

fakeTest("azure-kv: a show that leaves the value out is read again with --as-plain-text", async (f) => {
  const r = canned((a) =>
    a.includes("--as-plain-text")
      ? [0, VALUE + "\n", ""]
      : [0, '{"id":"https://kv.vault.azure.net/secrets/x/1","tags":{}}', ""]
  );
  const s = make("azure-kv", { vault: "kv" }, { env: {}, home: f.home, runner: r.run });
  const ctx = await ctxFor();
  const v = await s.read({ store: "azure-kv", loc: `keystand-example-${ctx.key_id}`, scope: { vault: "kv" }, at: "" });
  assertEquals(v.revealStr(), VALUE);
});

fakeTest(
  "azure-kv and aws-sm: a name held by a soft-deleted secret is a conflict that says how to free it",
  async (f) => {
    const az = canned(
      () => [
        1,
        "",
        "ERROR: (Conflict) Secret x is currently in a deleted but recoverable state, and its name cannot be reused\n",
      ],
    );
    const s = make("azure-kv", { vault: "kv" }, { env: {}, home: f.home, runner: az.run });
    const e = await caught(async () => await s.store(await ctxFor(), new Secret(VALUE)));
    assert(e instanceof StoreError && e.kind === "conflict" && e.fix?.includes("purge"), String(e));
    const aws = canned((a) =>
      a[1] === "describe-secret" ? [254, "", "An error occurred (ResourceNotFoundException): x\n"] : [
        254,
        "",
        "An error occurred (InvalidRequestException) when calling the CreateSecret operation: You can't create this secret because a secret with this name is already scheduled for deletion.\n",
      ]
    );
    const s2 = make("aws-sm", { region: "us-east-1" }, { env: {}, home: f.home, runner: aws.run });
    const e2 = await caught(async () => await s2.store(await ctxFor(), new Secret(VALUE)));
    assert(e2 instanceof StoreError && e2.kind === "conflict" && e2.fix?.includes("restore-secret"), String(e2));
  },
);

// ---------------- honest status messages (UX review, 2026-12-15) ----------------

fakeTest(
  "doppler: a service token is not ready before any write; the scope and a shared config are named",
  async (f) => {
    const r = canned((a) =>
      a[0] === "me"
        ? [0, "{}", ""]
        : a.includes("KEYSTAND_PROBE")
        ? [1, "", "Doppler Error: Could not find requested secret: KEYSTAND_PROBE\n"]
        : [0, "", ""]
    );
    const env = { DOPPLER_TOKEN: "dp.st.dev.FAKEFAKEFAKE" };
    const st = await make("doppler", { project: "app", config: "dev" }, { env, home: f.home, runner: r.run }).status();
    assert(!st.ready && st.detail.includes("service token") && st.fix?.includes("doppler login"), JSON.stringify(st));
    assert(!JSON.stringify(st).includes("FAKEFAKE"), "the token is never shown");
    assertEquals(r.calls.length, 0, "nothing asked of Doppler with a read-only token");
    const ok = await make("doppler", { project: "app", config: "dev" }, { env: {}, home: f.home, runner: r.run })
      .status();
    assert(ok.ready && ok.detail.includes("app/dev") && ok.detail.includes("root config"), ok.detail);
    const prd = await make("doppler", { project: "app", config: "prd" }, { env: {}, home: f.home, runner: r.run })
      .status();
    assert(prd.ready && prd.detail.includes("production"), prd.detail);
    const mine = await make("doppler", { project: "app", config: "dev_me" }, { env: {}, home: f.home, runner: r.run })
      .status();
    assertEquals([mine.ready, mine.detail], [true, "logged in; app/dev_me"]);
    // a write to a shared config says so in the result's note
    const s = make("doppler", { project: "app", config: "prd" }, { env: {}, home: f.home, runner: r.run });
    const p = await s.store(await ctxFor(), new Secret(VALUE));
    assert(String(p._note).includes("production"), String(p._note));
  },
);

fakeTest("doppler and infisical: a name holding another value is left_alone on delete, nothing deleted", async (f) => {
  const r = canned((a) => a[1] === "get" ? [0, "someone-elses-value\n", ""] : [0, "", ""]);
  const s = make("doppler", { project: "app", config: "dev" }, { env: {}, home: f.home, runner: r.run });
  const ptr = { store: "doppler", loc: "doppler:app/dev/EXAMPLE_API_KEY", scope: { project: "app", config: "dev" } };
  assertEquals(await s.delete(ptr as any, await ctxFor()), "left_alone");
  assert(!r.calls.some((c) => c[1] === "delete"), "no delete ran");
  const rest = new FakeRest(infisicalHandler);
  try {
    const env = { INFISICAL_TOKEN: "tok" };
    const opts = { project_id: "proj-1", environment: "dev", domain: rest.url };
    const i = make("infisical", opts, { env, home: f.home });
    const ip = await i.store(await ctxFor(), new Secret(VALUE));
    const other = new KeyCtx({
      key_id: "0123456789ab",
      site: "example",
      var: "EXAMPLE_API_KEY",
      sha256: "0".repeat(64),
    });
    assertEquals(await i.delete(ip, other), "left_alone");
    assert(!rest.requests.some((q) => q.method === "DELETE"), "no DELETE sent");
  } finally {
    await rest.close();
  }
});

fakeTest("infisical: no token says a plain `infisical login` isn't used and names the environment", async (f) => {
  const st = await make("infisical", { project_id: "proj-1", environment: "staging" }, { env: {}, home: f.home })
    .status();
  assert(!st.ready && st.fix?.includes("infisical login") && st.fix.includes("write access on staging"), st.fix!);
});

fakeTest("vault: an expired token and a policy denial say different things", async (f) => {
  const policy = new FakeRest((_s, _m, raw) =>
    raw.startsWith("/v1/auth/token/lookup-self") ? [200, { data: {} }] : [403, { errors: ["permission denied"] }]
  );
  try {
    const s = make("vault", { addr: policy.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const e = await caught(async () => await s.store(await ctxFor(), new Secret(VALUE)));
    assert(e instanceof StoreError && e.message.includes("policy") && !e.message.includes("expired"), String(e));
    assert(e.fix?.includes("secret/data/keystand/*"), String(e.fix));
  } finally {
    await policy.close();
  }
  const expired = new FakeRest(
    () => [403, { errors: ["2 errors occurred:\n\t* permission denied\n\t* invalid token"] }],
  );
  try {
    const s = make("vault", { addr: expired.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const e = await caught(async () => await s.store(await ctxFor(), new Secret(VALUE)));
    assert(e instanceof StoreError && e.message.includes("expired") && e.fix?.includes("vault login"), String(e));
  } finally {
    await expired.close();
  }
});

fakeTest("aws-sm: status names the profile and region and the sso login for that profile", async (f) => {
  const r = canned(() => [255, "", "aws: [ERROR]: Error loading SSO Token: Token for x does not exist\n"]);
  const s = make("aws-sm", { region: "eu-west-1" }, { env: { AWS_PROFILE: "work" }, home: f.home, runner: r.run });
  const st = await s.status();
  assert(!st.ready && st.detail.includes("profile work, region eu-west-1"), st.detail);
  assert(st.fix?.includes("aws sso login --profile work"), String(st.fix));
  assert(s.deletedNote()!.includes("7 days"), String(s.deletedNote()));
  const now = make("aws-sm", { recovery_window_days: 0 }, { env: {}, home: f.home });
  assert(now.deletedNote()!.includes("no recovery window"));
});

fakeTest("gcp-sm and bw: the denied fix doesn't ask for admin first; bw says where to unlock", async (f) => {
  const r = canned((a) =>
    a[0] === "auth" ? [0, "ya29.x\n", ""] : [1, "", "ERROR: (gcloud.secrets.describe) PERMISSION_DENIED: no\n"]
  );
  const st = await make("gcp-sm", { project: "proj" }, { env: {}, home: f.home, runner: r.run }).status();
  assert(st.fix?.startsWith("grant your gcloud account") && st.fix.includes("custom role"), String(st.fix));
  const g = make("gcp-sm", { project: "proj" }, { env: {}, home: f.home });
  assert(String(g.cls.loginHint).includes("application-default"), String(g.cls.loginHint));
  const b = canned(() => [0, '{"status":"locked"}', ""]);
  const bs = await make("bw", {}, { env: {}, home: f.home, runner: b.run }).status();
  assert(bs.fix?.includes("In the terminal where your agent runs") && bs.detail.includes("personal vault"), bs.fix!);
});
