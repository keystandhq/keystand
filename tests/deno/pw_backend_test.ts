import { flagsFor, PROFILES } from "../../src/permissions.ts";
// `keystand get` follows the pairing: the last pairing (browser.json) or a project's .keystand.json "browser" picks the
// browser; Playwright runs as a child (tools/pw_job.ts under deno) that is given one job and answers one JSON line.
import { assert, assertEquals } from "./_assert.ts";
import { type BrowserConfig, pickBackend, readBrowser, setBackend } from "../../src/cli/browser.ts";
import { checkProject, ConfigError } from "../../src/core/config.ts";
import { childEnv, pwMint, pwRevoke, pwRows, realSpawn, type Spawn } from "../../src/helper/pwjob.ts";
import { errorFor } from "../../tools/pw_job.ts";
import * as fs from "../../src/core/fs.ts";

const PW = { profile: "Default", at: "2026-12-15T00:00:00Z", where: "environment" as const };

Deno.test("pickBackend: the pairing decides; a project may choose between the two; Playwright only with a pairing", () => {
  const pw: BrowserConfig = { backend: "playwright", playwright: PW };
  const both: BrowserConfig = { backend: "both", playwright: PW };
  const none: BrowserConfig = { backend: "keystand" };
  assertEquals(pickBackend(pw), "playwright");
  assertEquals(pickBackend(both), "keystand"); // paired but not chosen
  assertEquals(pickBackend(none), "keystand");
  assertEquals(pickBackend(pw, "keystand"), "keystand"); // the project goes back to the extension
  assertEquals(pickBackend(both, "playwright"), "playwright"); // or picks the paired Playwright
  assertEquals(pickBackend(none, "playwright"), "keystand"); // never without a pairing
  assertEquals(pickBackend(pw, "firefox"), "playwright"); // nonsense is ignored
});

Deno.test("a project file may say browser: keystand or playwright, nothing else", () => {
  assertEquals(checkProject({ browser: "playwright" }).browser, "playwright");
  assertEquals(checkProject({ browser: "keystand" }).browser, "keystand");
  for (const bad of ["chrome", "", 1, null, true]) {
    let threw = false;
    try {
      checkProject({ browser: bad });
    } catch (e) {
      threw = e instanceof ConfigError;
    }
    assert(threw, `browser: ${JSON.stringify(bad)} must be refused`);
  }
});

Deno.test("setBackend: the Keystand extension's pairing switches back and keeps the Playwright record", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-pwbe-" });
  fs.allow(home);
  await Deno.writeTextFile(`${home}/browser.json`, JSON.stringify({ backend: "playwright", playwright: PW }));
  await setBackend(home, "keystand");
  const b = await readBrowser(home);
  assertEquals(b.backend, "keystand");
  assertEquals(b.playwright?.profile, "Default");
  assertEquals(pickBackend(b), "keystand");
  assertEquals(pickBackend(b, "playwright"), "playwright"); // the project can still choose the paired Playwright
});

async function homeWith(runner = true) {
  const home = await Deno.makeTempDir({ prefix: "keystand-pwjob-" });
  fs.allow(home);
  await Deno.writeTextFile(
    `${home}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: {
        ...PW,
        chromeDir: "C:\\chrome-data",
        ...(runner ? { runner: { dir: "/opt/ks", deno: "/usr/bin/deno" } } : {}),
      },
    }),
  );
  return home;
}
const spawnWith =
  (line: string, seen: { args?: string[]; cwd?: string; env?: Record<string, string>; stdin?: string } = {}): Spawn =>
  (cmd, args, o) => {
    seen.args = [cmd, ...args];
    seen.cwd = o.cwd;
    seen.env = o.env;
    seen.stdin = o.stdin;
    return Promise.resolve({ out: line + "\n", err: "", code: 0, timedOut: false });
  };

const R = { site: "groq", domains: ["groq.com"], startUrl: "https://console.groq.com/keys", steps: [] };

Deno.test("pwMint: the job goes in on stdin, the key comes back once, the child gets a clean environment", async () => {
  const home = await homeWith();
  const seen: { args?: string[]; cwd?: string; env?: Record<string, string>; stdin?: string } = {};
  const KEY = "sk_live_FAKEFAKEFAKEFAKE";
  const r = await pwMint(home, {
    site: "groq",
    label: "keystand-app-2026-12-15",
    recipe: R,
    perms: ["a"],
    profileEmail: "jane.doe@example.com",
    keyRegex: "SG_[0-9a-f]{16}",
    policy: {
      sign_in: true,
      sign_up: false,
      accept_terms: false,
      email_codes: true,
      magic_links: false,
      consent: "basic_only",
      mint_approval: "trusted",
      sso_providers: ["google"],
    },
  }, {
    spawn: spawnWith(JSON.stringify({ ok: true, key: KEY, check: "valid", steps: 5 }), seen),
    env: (n) =>
      ({ PATH: "/bin", PLAYWRIGHT_MCP_EXTENSION_TOKEN: "TOKENVALUE", SOME_OTHER_KEY: KEY, HOME: "/h" } as Record<
        string,
        string
      >)[n],
  });
  assertEquals(r.key, KEY);
  assertEquals(r.pwCheck, "valid");
  assertEquals(seen.args, ["/usr/bin/deno", "run", "-A", "--no-prompt", "tools/pw_job.ts"]);
  assertEquals(seen.cwd, "/opt/ks");
  const job = JSON.parse(seen.stdin!);
  assertEquals(job.site, "groq");
  // only the sign-in part of the policy goes to the runner (no approvals). `sso_providers` goes too since 2026-12-19: the
  // runner now tries GitHub and Microsoft for a recipe that names no provider, and the person's list must narrow that
  assertEquals(Object.keys(job.policy).sort(), [
    "accept_terms",
    "age_confirmed",
    "consent",
    "email_codes",
    "magic_links",
    "sign_in",
    "sign_up",
    "sso_providers",
  ]);
  assertEquals(job.policy.sign_in, true);
  assertEquals(job.policy.sign_up, false);
  assertEquals(job.chromeDir, "C:\\chrome-data");
  assertEquals(job.profileEmail, "jane.doe@example.com");
  assertEquals(job.keyRegex, "SG_[0-9a-f]{16}"); // a short key's own regex (Segmind), so the runner can read it
  assert(!seen.args!.join(" ").includes(KEY) && !seen.stdin!.includes(KEY), "no key on a command line or in the job");
  assertEquals(Object.keys(seen.env!).sort(), ["HOME", "PATH", "PLAYWRIGHT_MCP_EXTENSION_TOKEN"]); // nothing else of ours
});

// A pairing made from a dev checkout records `runner`; the installed helper has no --allow-run for that deno.
Deno.test("a recorded checkout runner this helper can't start: the bundled keystand-playwright runs the job", async () => {
  const home = await homeWith();
  const BIN = "/opt/keystand/bin/keystand-playwright";
  const why: Record<string, Spawn> = {
    "not allowed": () => Promise.reject(new Deno.errors.NotCapable('Requires run access to "/usr/bin/deno"')),
    "not there": (_cmd, args, o) => realSpawn(`${home}/no-such-deno`, args, { ...o, cwd: home }),
    "checkout gone": (_cmd, args, o) => realSpawn(Deno.execPath(), args, { ...o, cwd: `${home}/no-such-checkout` }),
  };
  for (const [name, broken] of Object.entries(why)) {
    const ran: string[][] = [];
    const spawn: Spawn = (cmd, args, o) => {
      if (cmd !== BIN) return broken(cmd, args, o);
      ran.push([cmd, ...args, o.cwd]);
      return Promise.resolve({
        out: JSON.stringify({ ok: true, key: "sk_live_FAKEFAKEFAKEFAKE" }),
        err: "",
        code: 0,
        timedOut: false,
      });
    };
    const r = await pwMint(home, { site: "groq", label: "l", recipe: R }, {
      spawn,
      findBin: () => Promise.resolve(BIN),
    });
    assertEquals(r.error, undefined, name);
    assertEquals(r.key, "sk_live_FAKEFAKEFAKEFAKE", name);
    assertEquals(ran, [[BIN, home]], name);
  }
});

Deno.test("neither the checkout runner nor keystand-playwright can start: one clear line with the fix", async () => {
  const home = await homeWith();
  const denied: Spawn = () => Promise.reject(new Deno.errors.NotCapable("Requires run access"));
  for (const bin of [null, "/opt/keystand/bin/keystand-playwright"]) {
    const o = { spawn: denied, findBin: () => Promise.resolve(bin) };
    for (
      const r of [
        await pwMint(home, { site: "groq", label: "l", recipe: R }, o),
        await pwRevoke(home, {}, o),
        await pwRows(home, { url: "https://x.example", domains: [] }, o),
      ]
    ) {
      assertEquals(r.errorInfo.kind, "no-runner");
      assert(r.error.includes("reinstall Keystand") && !r.error.includes("\n"), r.error);
      assert(!r.error.includes("/usr/bin/deno") && !r.error.includes("Requires run access"), r.error);
    }
  }
});

Deno.test("a runner that started and then failed is not run again by the other one", async () => {
  const home = await homeWith();
  let calls = 0;
  let threw = false;
  try {
    await pwMint(home, { site: "groq", label: "l", recipe: R }, {
      findBin: () => Promise.resolve("/opt/keystand/bin/keystand-playwright"),
      spawn: () => {
        calls++;
        return Promise.reject(new Error("lost the child after it started"));
      },
    });
  } catch {
    threw = true;
  }
  assertEquals([calls, threw], [1, true]);
});

Deno.test("pwMint: failures come back in the helper's own error kinds, never a key", async () => {
  const home = await homeWith();
  const run = (line: string, over: Partial<Awaited<ReturnType<Spawn>>> = {}) =>
    pwMint(home, { site: "groq", label: "l", recipe: R }, {
      spawn: () => Promise.resolve({ out: line, err: "boom", code: 1, timedOut: false, ...over }),
    });
  let r = await run(JSON.stringify({ error: "sign in", errorInfo: { kind: "needs-login", step: null, action: null } }));
  assertEquals([r.key, r.errorInfo.kind], [undefined, "needs-login"]);
  r = await run("not json");
  assertEquals(r.errorInfo.kind, "step-failed");
  assert(r.error.includes("no answer"));
  r = await run("", { timedOut: true });
  assertEquals([r.timeout, r.errorInfo.kind], [true, "page-timeout"]);
  const none = await pwMint(await homeWith(false), { site: "groq", label: "l", recipe: R }, {
    findBin: () => Promise.resolve(null),
    spawn: () => Promise.reject(new Error("never")),
  });
  assertEquals(none.errorInfo.kind, "no-runner");
  assert(none.error.includes("keystand-playwright was not found"));
});

Deno.test("childEnv passes only the allowlist (the extension token and OS basics)", () => {
  const e = childEnv((n) =>
    ({
      PATH: "p",
      LOCALAPPDATA: "l",
      PLAYWRIGHT_MCP_EXTENSION_TOKEN: "t",
      AWS_SECRET_ACCESS_KEY: "x",
      GROQ_API_KEY: "y",
    } as Record<string, string>)[n]
  );
  assertEquals(Object.keys(e).sort(), ["LOCALAPPDATA", "PATH", "PLAYWRIGHT_MCP_EXTENSION_TOKEN"]);
});

Deno.test("pw_job errorFor: a signed-out page and a stopped sign-in are the human's; a failed step is the recipe's; after a mint, no-key", () => {
  assertEquals(errorFor("needs-login", undefined, 2, false).errorInfo.kind, "needs-login");
  assertEquals(errorFor("signin-stopped", "captcha", 0, false).errorInfo.kind, "needs-login");
  const s = errorFor("error", "click not found", 3, false);
  assertEquals([s.errorInfo.kind, s.errorInfo.step], ["step-failed", 2]);
  assertEquals(errorFor("error", "no key", 5, true).errorInfo.kind, "no-key");
});

Deno.test("the CLI parser gives pair playwright's --runner and --chrome-dir their values", async () => {
  const { parseArgs } = await import("../../src/cli/main.ts");
  const a = parseArgs(["pair", "playwright", "--runner", "C:\\k\\keystand", "--chrome-dir", "C:\\k\\chrome", "--keep"]);
  assertEquals(a.pos, ["pair", "playwright"]);
  assertEquals(a.flags["--runner"], "C:\\k\\keystand");
  assertEquals(a.flags["--chrome-dir"], "C:\\k\\chrome");
  assertEquals(a.flags["--keep"], true);
});

Deno.test("pwMint: the new key's row comes back as the fields the ledger pins a revoke with", async () => {
  const home = await homeWith();
  const pin = {
    newRows: [{ ids: [], display: "sk_live_abcd...wxyz", text: "the new key" }],
    sawBefore: true,
    rowDisplays: ["sk_live_abcd...older", "sk_live_abcd...wxyz", 7],
    listUrl: "https://app.example.test/settings/api-keys",
  };
  const r = await pwMint(home, { site: "groq", label: "l", recipe: R }, {
    spawn: spawnWith(JSON.stringify({ ok: true, key: "sk_live_FAKEFAKEFAKEFAKE", check: "valid", steps: 5, pin }), {}),
    env: () => undefined,
  });
  assertEquals(r.sawBefore, true);
  assertEquals(r.newRows, pin.newRows);
  assertEquals(r.rowDisplays, ["sk_live_abcd...older", "sk_live_abcd...wxyz"]); // only strings
  assertEquals(r.listUrl, pin.listUrl);
  const bare = await pwMint(home, { site: "groq", label: "l", recipe: R }, {
    spawn: spawnWith(JSON.stringify({ ok: true, key: "sk_live_FAKEFAKEFAKEFAKE", steps: 5 }), {}),
    env: () => undefined,
  });
  assertEquals(bare.newRows, undefined); // no row seen: nothing is pinned
});

Deno.test('a helper get reads the project\'s .keystand.json "browser" in the folder the CLI ran in', async () => {
  const { browserIsPlaywright } = await import("../../src/helper/phase4.ts");
  const home = await Deno.makeTempDir({ prefix: "keystand-home-" });
  const proj = await Deno.makeTempDir({ prefix: "keystand-proj-" });
  try {
    fs.allow(home);
    await fs.writeAtomic0600(`${home}/browser.json`, JSON.stringify({ backend: "playwright", playwright: PW }));
    assertEquals(await browserIsPlaywright(home, proj), true); // no project file: the pairing decides
    await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ browser: "keystand" }));
    assertEquals(await browserIsPlaywright(home, proj), false); // the project chose the Keystand extension
    await Deno.writeTextFile(`${proj}/.keystand.json`, "{ not json");
    assertEquals(await browserIsPlaywright(home, proj), true); // a broken file never blocks a get
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
    await Deno.remove(proj, { recursive: true }).catch(() => {});
  }
});

Deno.test("pwRevoke: the job goes in on stdin as a revoke, the answer is the extension's shape, a failure keeps its kind", async () => {
  const home = await homeWith();
  const seen: { stdin?: string } = {};
  const args = { url: "https://example.com/keys", display: "sk_...wxyz", domains: ["example.com"], name: "ks-test-a" };
  const ok = await pwRevoke(home, args, {
    spawn: spawnWith(JSON.stringify({ ok: true, data: { revoked: true, display: "sk_...wxyz", rowText: null } }), seen),
  });
  assertEquals(ok.data, { revoked: true, display: "sk_...wxyz", rowText: null, confirmLost: false });
  const job = JSON.parse(seen.stdin!);
  assertEquals(job.cmd, "revoke");
  assertEquals(job.args, args);
  assertEquals(job.chromeDir, "C:\\chrome-data");
  const refused = await pwRevoke(home, args, {
    spawn: spawnWith(
      JSON.stringify({
        error: "Refused to revoke: 2 rows match",
        errorInfo: { kind: "revoke-refused", step: null, action: "revoke" },
      }),
    ),
  });
  assertEquals([refused.data, refused.errorInfo.kind], [undefined, "revoke-refused"]);
  const none = await pwRevoke(await homeWith(false), args, {
    spawn: () => Promise.reject(new Error("never")),
    findBin: () => Promise.resolve(null), // not the keystand-playwright installed on this machine
  });
  assertEquals(none.errorInfo.kind, "no-runner");
});

Deno.test("pwRows: `keystand match` reads the keys list through the runner, in the extension's keyrows shape", async () => {
  const home = await homeWith();
  const seen: { stdin?: string } = {};
  const args = { url: "https://example.com/keys", domains: ["example.com"] };
  const rows = [{ display: "abc123******", text: "ks-test-a abc123 ******", ids: [] }];
  const ok = await pwRows(home, args, {
    spawn: spawnWith(JSON.stringify({ ok: true, data: { status: "ok", complete: true, rows } }), seen),
  });
  assertEquals(ok.data, { status: "ok", complete: true, rows });
  const job = JSON.parse(seen.stdin!);
  assertEquals([job.cmd, job.url, job.domains], ["rows", args.url, args.domains]);
  const bad = await pwRows(home, args, {
    spawn: spawnWith(
      JSON.stringify({
        error: "the Playwright rows read failed",
        errorInfo: { kind: "step-failed", step: null, action: "rows" },
      }),
    ),
  });
  assertEquals([bad.data, bad.errorInfo.kind], [undefined, "step-failed"]);
});

Deno.test("pairedProfileEmail: the paired profile's Google account comes from Chrome's own profile list, nothing else", async () => {
  const { pairedProfileEmail } = await import("../../tools/pw_job.ts");
  const home = await Deno.makeTempDir({ prefix: "keystand-pwemail-" });
  const chrome = await Deno.makeTempDir({ prefix: "keystand-pwchrome-" });
  const old = Deno.env.get("KEYSTAND_HOME");
  Deno.env.set("KEYSTAND_HOME", home);
  try {
    await Deno.writeTextFile(
      `${home}/browser.json`,
      JSON.stringify({ backend: "playwright", playwright: { profile: "Profile 7", chromeDir: chrome } }),
    );
    await Deno.writeTextFile(
      `${chrome}/Local State`,
      JSON.stringify({
        profile: {
          info_cache: {
            "Profile 7": { user_name: "someone@example.com" },
            "Profile 8": { user_name: "other@example.com" },
          },
        },
      }),
    );
    assertEquals(await pairedProfileEmail(), "someone@example.com");
    assertEquals(await pairedProfileEmail(undefined, "Profile 8"), "other@example.com");
    assertEquals(await pairedProfileEmail(undefined, "Profile 99"), undefined);
    await Deno.writeTextFile(`${chrome}/Local State`, "not json");
    assertEquals(await pairedProfileEmail(), undefined); // a broken file never blocks a get
  } finally {
    if (old === undefined) Deno.env.delete("KEYSTAND_HOME");
    else Deno.env.set("KEYSTAND_HOME", old);
    await Deno.remove(home, { recursive: true }).catch(() => {});
    await Deno.remove(chrome, { recursive: true }).catch(() => {});
  }
});

Deno.test("childEnv keeps the desktop session, so the runner can start a closed Chrome on Linux", () => {
  const session = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
  const helper = flagsFor(PROFILES["phase4-helper"]).find((f) => f.startsWith("--allow-env=")) ?? "";
  for (const n of session) {
    const e = childEnv((k) => (k === n ? "x" : undefined));
    if (e[n] !== "x") throw new Error(`${n} is not passed to the runner`);
    // the compiled helper must also be allowed to read it, or it reads as absent
    if (!helper.slice(12).split(",").includes(n)) throw new Error(`the helper may not read ${n}`);
  }
});
