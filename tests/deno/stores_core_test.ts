// Port of tests/test_store_core.py: the Secret wrapper, identifier validation, the CLI runner (argv/env refusal, env
// built from scratch, binary resolution, timeouts kill, redaction) and the Keychain `security -i` command builder.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { caught, fakeTest } from "./_fakes.ts";
import { ROOT } from "./_helpers.ts";
import { KeyCtx, Secret, StoreError, valid, validate } from "../../src/helper/stores/base.ts";
import { BASE_ENV, redact, resolveBin, runCli, withSecretFile } from "../../src/helper/stores/runner.ts";
import { KeychainStore } from "../../src/helper/stores/keychain.ts";
import { GhSecretStore } from "../../src/helper/stores/gh_secret.ts";
import "../../src/helper/stores/registry.ts";
import { readRecovery } from "../../src/helper/recovery.ts";

const hex = (s: string) => [...new TextEncoder().encode(s)].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const CANARY = "kgc_" + crypto.randomUUID().replaceAll("-", "") + '+/=$"\\!&;|<>()`#%^*~ [ ]{}?' + "Z".repeat(230);

/** A small seeded PRNG (the Python fuzz tests use random.Random(seed)). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
const pick = (r: () => number, chars: string) => chars[Math.floor(r() * chars.length)];

/** shlex.split for what `security -i` gets: whitespace-separated tokens, "double quoted" tokens. */
function shlexSplit(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

// ---------- Secret ----------
Deno.test("Secret: redacted everywhere", () => {
  const s = new Secret(CANARY);
  for (const text of [String(s), `${s}`, Deno.inspect(s), Deno.inspect([s]), Deno.inspect({ k: s })]) {
    assert(!text.includes(CANARY.slice(0, 20)), text);
  }
  assertEquals(s.revealStr(), CANARY);
});

Deno.test("Secret: not serialisable, immutable, sha and equality", async () => {
  let threw = false;
  try {
    JSON.stringify({ k: new Secret(CANARY) });
  } catch (e) {
    threw = e instanceof TypeError;
  }
  assert(threw, "JSON.stringify must refuse a Secret");
  assert(Object.isFrozen(new Secret("abc12345")));
  const want = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("abc12345")))]
    .map((x) => x.toString(16).padStart(2, "0")).join("");
  assertEquals(await new Secret("abc12345").sha256(), want);
  assertEquals(await new Secret("  'abc12345'\n").sha256(), want); // stripped like Python key_sha
  assert(new Secret("x1234").equals(new Secret(new TextEncoder().encode("x1234"))));
});

// ---------- identifiers ----------
Deno.test("validate: kinds", () => {
  assertEquals(validate("site", "virlo"), "virlo");
  assertEquals(validate("var", "VIRLO_API_KEY"), "VIRLO_API_KEY");
  assert(valid("vault", "Work Stuff"));
  assert(valid("repo", "me/app.js"));
  assert(valid("account", "user+tag@example.com"));
  const bad: [string, string][] = [
    ["site", "-rm"],
    ["site", "a b"],
    ["var", "PATH"],
    ["var", "LD_PRELOAD"],
    ["var", "KEYRACK_X"],
    ["var", "lower"],
    ["vault", " lead"],
    ["vault", "trail "],
    ["repo", "../x"],
    ["item", "a/../b"],
    ["name", "a;b"],
    ["account", "a\nb"],
    ["label", "x'y"],
    ["key_id", "ABCDEF123456"],
  ];
  for (const [kind, v] of bad) assert(!valid(kind, v), `${kind} ${JSON.stringify(v)}`);
});

Deno.test("validate: fuzz rejects shell and control characters", () => {
  const r = rng(7);
  const nasty = "\"'`$;|&<>\n\r\x00\\ (){}*?!#";
  for (let i = 0; i < 3000; i++) {
    let s = "";
    const n = 1 + Math.floor(r() * 20);
    for (let j = 0; j < n; j++) s += pick(r, "abcXYZ019_.-:/@ " + nasty);
    for (const kind of ["site", "var", "label", "name", "item", "repo", "key_id", "file"]) {
      if (valid(kind, s)) {
        assert(![...nasty].some((c) => s.includes(c)), `${kind} ${JSON.stringify(s)}`);
        assert(!s.startsWith("-"));
      }
    }
  }
});

// ---------- runner ----------
fakeTest("runner: a secret never reaches argv or env", async (f) => {
  const s = new Secret(CANARY);
  const e1 = await caught(() => runCli(["gh", "secret", "set", CANARY], { stdin: s }));
  assert(e1 instanceof StoreError && e1.kind === "refused", String(e1));
  const e2 = await caught(() => runCli(["gh", "x"], { stdin: s, env: { GH_TOKEN: CANARY } }));
  assert(e2 instanceof StoreError && e2.kind === "refused", String(e2));
  assertEquals(await f.calls(), []);
});

fakeTest("runner: env built from scratch, stdin closed", async (f) => {
  Deno.env.set("SOME_RANDOM_PARENT_VAR", "leak-me");
  Deno.env.set("GH_TOKEN", "parent-token");
  const r = await runCli(["gh", "auth", "status"], { env: { GH_TOKEN: "t0k" } });
  assertEquals(r.rc, 0);
  const call = (await f.calls("gh"))[0];
  assert(!("SOME_RANDOM_PARENT_VAR" in call.env));
  assertEquals(call.env.GH_TOKEN, "t0k");
  assertEquals(call.stdin, "");
  const okKeys = new Set([...BASE_ENV, "GH_TOKEN", "PWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"]);
  for (const k of Object.keys(call.env)) assert(okKeys.has(k), `unexpected child env ${k}`);
});

fakeTest("runner: absolute binary resolved at call time", async (f) => {
  assertEquals(await resolveBin("gh"), `${f.bin}/gh`);
  assertEquals(await resolveBin("gh", "/nonexistent/gh"), null);
  const e = await caught(() => runCli(["gh", "auth", "status"], { binary: "/nonexistent/gh" }));
  assert(e instanceof StoreError && e.kind === "unavailable", String(e));
});

fakeTest("runner: a timeout kills the child", async (f) => {
  const marker = "m" + crypto.randomUUID().replaceAll("-", "");
  await f.scenario({ gh: { mode: "timeout" } });
  const t = Date.now();
  const r = await runCli(["gh", "auth", marker], { timeout: 1 });
  assert(r.timedOut);
  assert(Date.now() - t < 10_000);
  await new Promise((res) => setTimeout(res, 200));
  const left = await new Deno.Command("pgrep", { args: ["-f", marker], stdout: "piped" }).output();
  assertEquals(new TextDecoder().decode(left.stdout), "");
});

Deno.test("runner: redact covers raw, base64, hex, url and JSON forms", () => {
  const text = [
    CANARY,
    b64(CANARY),
    b64(CANARY).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
    hex(CANARY),
    encodeURIComponent(CANARY).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()),
    JSON.stringify(CANARY),
  ].join(" ");
  const out = redact(text, [new Secret(CANARY)]);
  assert(!out.includes(CANARY.slice(0, 24)));
  assert(!out.includes(b64(CANARY).slice(0, 24)));
  assert(!out.includes(hex(CANARY).slice(0, 24)));
  assert(out.includes("<redacted>"));
});

fakeTest("runner: a leaky tool's output is redacted in errors", async (f) => {
  await f.scenario({ gh: { mode: "leak" } });
  const ctx = new KeyCtx({ key_id: "a".repeat(12), site: "example", var: "EXAMPLE_API_KEY", sha256: "x" });
  const e = await caught(() => new GhSecretStore({ repo: "me/app" }).store(ctx, new Secret(CANARY)));
  assert(e instanceof StoreError, String(e));
  assert(!e.message.includes(CANARY.slice(0, 20)), e.message);
  assert(e.message.includes("<redacted>"), e.message);
});

fakeTest("runner: the secret file is 0600 in a 0700 folder and removed", async (f) => {
  let path = "";
  await withSecretFile(new Secret(CANARY), f.home, async (p) => {
    path = p;
    assertEquals((await Deno.stat(p)).mode! & 0o777, 0o600);
    assertEquals((await Deno.stat(p.slice(0, p.lastIndexOf("/")))).mode! & 0o777, 0o700);
    assertEquals(await Deno.readTextFile(p), CANARY);
  });
  assert(path.startsWith(`${f.home}/run/`));
  await assertRejects(() => Deno.stat(path));
});

Deno.test("only runner.ts spawns processes in src/helper/stores (no shell anywhere)", async () => {
  const dir = `${ROOT}/src/helper/stores`;
  const users: string[] = [];
  for await (const e of Deno.readDir(dir)) {
    if (!e.name.endsWith(".ts")) continue;
    const text = await Deno.readTextFile(`${dir}/${e.name}`);
    if (/Deno\.Command|Deno\.run\b/.test(text)) users.push(e.name);
    assert(!/["'](?:\/bin\/)?(?:ba|z)?sh["']\s*,\s*\[?\s*["']-c["']/.test(text), `${e.name} runs a shell`);
  }
  assertEquals(users, ["runner.ts"]);
});

// ---------- Keychain command ----------
Deno.test("keychain: hex value and strict tokens", () => {
  const kc = new KeychainStore();
  const cmd = new TextDecoder().decode(kc.storeCmd("example:" + "a".repeat(12), new Secret(CANARY)));
  const tok = shlexSplit(cmd);
  assertEquals(tok[0], "add-generic-password");
  assertEquals(tok.length, 12);
  assert(!cmd.includes(CANARY));
  const last = tok[tok.length - 1];
  assertEquals(new TextDecoder().decode(new Uint8Array(last.match(/../g)!.map((h) => parseInt(h, 16)))), CANARY);
  assertEquals(cmd.split("\n").length - 1, 1);
});

Deno.test("keychain: injection fuzz is refused", () => {
  const r = rng(11);
  const kc = new KeychainStore();
  for (let i = 0; i < 500; i++) {
    let evil = "";
    const n = 1 + Math.floor(r() * 12);
    for (let j = 0; j < n; j++) evil += pick(r, "ab\"'\\\n; -$`");
    for (const [site, kid] of [[evil, "a".repeat(12)], ["example", evil]]) {
      let cmd: string;
      try {
        cmd = new TextDecoder().decode(kc.storeCmd(`${site}:${kid}`, new Secret("v")));
      } catch {
        continue;
      }
      assertEquals(shlexSplit(cmd).length, 12, cmd);
      assertEquals(cmd.split("\n").length - 1, 1);
    }
  }
  for (const svc of ['x" -A "', "a\nadd-generic-password", "-T"]) {
    let threw = false;
    try {
      new KeychainStore({ service: svc }).storeCmd("example:" + "a".repeat(12), new Secret("v"));
    } catch {
      threw = true;
    }
    assert(threw, svc);
  }
});

// ---------- the recovery read (check) across the renames ----------
for (const svc of ["keystand", "keyrack", "keygal"]) {
  fakeTest(`recovery: a Keychain item under service "${svc}" is read for check`, async (f) => {
    await Deno.writeTextFile(
      `${f.state}/security.json`,
      JSON.stringify({ items: { [`${svc}|groq:c3d4e5f6a1b2`]: { value: "gsk_" + svc } } }),
    );
    const e = { pointers: [{ store: "keychain", loc: "groq:c3d4e5f6a1b2" }] } as any;
    assertEquals(await readRecovery(e), ["gsk_" + svc, null]);
  });

  fakeTest(`recovery: a secret-tool item with the ${svc} attributes is read for check`, async (f) => {
    const attrs = {
      service: svc,
      account: "groq:c3d4e5f6a1b2",
      [`${svc}_id`]: "c3d4e5f6a1b2",
      [`${svc}_site`]: "groq",
      managed_by: svc,
    };
    await Deno.writeTextFile(
      `${f.state}/secret-tool.json`,
      JSON.stringify({ items: [{ label: "x", attrs, secret: "gsk_" + svc }] }),
    );
    const e = { pointers: [{ store: "secret-tool", loc: "groq:c3d4e5f6a1b2" }] } as any;
    assertEquals(await readRecovery(e), ["gsk_" + svc, null]);
  });
}

fakeTest(
  "keychain: new items use service keystand only; old services are read and deleted, never written",
  async (f) => {
    const s = new KeychainStore({}, { home: f.home });
    const val = "kc_" + "a1".repeat(16);
    const sha = await new Secret(val).sha256();
    const ctx = new KeyCtx({ key_id: sha.slice(0, 12), site: "groq", var: "GROQ_API_KEY", sha256: sha });
    const p = await s.store(ctx, new Secret(val));
    let items = JSON.parse(await Deno.readTextFile(`${f.state}/security.json`)).items;
    assertEquals(Object.keys(items), [`keystand|${p.loc}`]);
    assertEquals([items[`keystand|${p.loc}`].label, items[`keystand|${p.loc}`].comment], [
      `keystand ${p.loc}`,
      `keystand:${ctx.key_id}`,
    ]);
    // move it under an old service, as a pre-rename build wrote it
    for (const old of ["keyrack", "keygal"]) {
      items = { [`${old}|${p.loc}`]: items[Object.keys(items)[0]] };
      await Deno.writeTextFile(`${f.state}/security.json`, JSON.stringify({ items }));
      assertEquals((await s.read(p)).revealStr(), val);
      assert(await s.exists("groq", ctx.key_id));
    }
    assertEquals(await s.delete(p, ctx), "deleted");
    assertEquals(JSON.parse(await Deno.readTextFile(`${f.state}/security.json`)).items, {});
    assertEquals(await s.delete(p, ctx), "absent");
  },
);
