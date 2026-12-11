// One store's real lifecycle against a real tool, through Keystand's own code paths (src/helper/flow.ts).
//
// Run by tests/live/live_stores_test.ts (never by default CI). Usage:
//
//     deno run -A tests/live/lifecycle.ts <store> '<global store options JSON>' < value
//
// The fake key value arrives on stdin (the parent generated it, so it can grep our output and the process table for
// it). Everything happens in a throwaway Keystand home: config, ledger and the `run/` temp dir; the real ~/.keystand is
// never read. Steps (read-capable stores):
//
//   status ready -> plan(--to <store>) -> recordNew (what `get` does after a mint) -> find -> read back (compared
//   in-process) -> get on an empty ledger (adopt via find+read) -> get again (reuse via the ledger pointer) ->
//   cleanup (what `revoke` does after the site said yes) -> find/read show it gone -> second delete is 'absent' ->
//   neither ledger holds the value.
//
// Write-only stores: status -> deliver (the same call `get` makes) -> cleanup.
//
// A sampler polls `ps` the whole time and fails the run if the value (or its hex/base64 forms) shows up in any
// process's argv (no store is exempt). Prints one JSON line per step; never prints the value.
// Exit 0 only if every step passed.
import * as fs from "../../src/core/fs.ts";
import { Config } from "../../src/core/config.ts";
import { Ledger } from "../../src/core/ledger.ts";
import { Flow, keyHint, Project } from "../../src/helper/flow.ts";
import { STORES } from "../../src/helper/stores/registry.ts";
import { now, Query, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { forms, runCli, type RunFn } from "../../src/helper/stores/runner.ts";

const SITE = "kgtest";
const VAR = "KGTEST_API_KEY";
const dec = new TextDecoder();

class Sampler {
  hits = 0;
  samples = 0;
  stopped = false;
  done: Promise<void>;
  constructor(readonly forms: string[]) {
    this.done = this.loop();
  }
  async loop() {
    while (!this.stopped) {
      try {
        const o = await new Deno.Command("ps", { args: ["-axww", "-o", "args="], stdout: "piped", stderr: "null" })
          .output();
        const text = dec.decode(o.stdout);
        this.samples++;
        if (this.forms.some((f) => text.includes(f))) this.hits++;
      } catch { /* try again */ }
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  async stop() {
    this.stopped = true;
    await this.done;
  }
}

/** Wraps the real runner and records every argv and child env, so a value on a command line is caught even when a
 * short-lived child slips between ps samples. */
function audited(f: string[]) {
  const a = { calls: 0, argvHits: 0, envHits: 0, run: null as unknown as RunFn };
  a.run = (argv, o = {}) => {
    a.calls++;
    if (argv.some((x) => f.some((s) => x.includes(s)))) a.argvHits++;
    if (Object.values(o.env ?? {}).some((v) => f.some((s) => String(v).includes(s)))) a.envHits++;
    return runCli(argv, o);
  };
  return a;
}

class Run {
  failed = false;
  step(name: string, ok: unknown, detail: unknown = ""): boolean {
    this.failed ||= !ok;
    const d = typeof detail === "string" ? detail : JSON.stringify(detail);
    console.log(JSON.stringify({ step: name, ok: !!ok, detail: Array.from(d ?? "").slice(0, 300).join("") }));
    return !!ok;
  }
}

const pick = (o: Record<string, any>, ks: string[]) => Object.fromEntries(ks.map((k) => [k, o[k] ?? null]));

async function lifecycle(store: string, opts: Record<string, any>, value: Uint8Array) {
  const run = new Run();
  const home = await Deno.makeTempDir({ prefix: "kg-live-home-" });
  fs.allow(home);
  const cls = STORES[store];
  const data: Record<string, any> = {
    version: 1,
    install_salt: crypto.randomUUID().replaceAll("-", ""),
    stores: { [store]: { ...opts } },
    // never the user's Keychain: the store under test is the recovery store (write-only runs bypass plan())
    recovery: cls.caps.read ? store : "secret-tool",
  };
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify(data));
  const cfg = await Config.load(home);
  const f = forms(value);
  const audit = audited(f);
  const flow = new Flow(home, { cfg, ledger: new Ledger(`${home}/ledger.json`), runner: audit.run });
  const secret = new Secret(value);
  const sampler = new Sampler(f);
  try {
    try {
      const st = await flow.openStore(store).status();
      run.step("status", st.ready, st.detail);
    } catch (e) {
      run.step("status", false, String(e));
    }
    if (!run.failed) {
      if (cls.caps.read) await readWrite(run, flow, cfg, home, store, secret, audit.run);
      else await writeOnly(run, flow, store, secret);
    }
  } finally {
    await sampler.stop();
    run.step(
      "argv_clean",
      sampler.hits === 0 && audit.argvHits === 0,
      `${audit.calls} CLI calls, ${audit.argvHits} with the value in argv; ${sampler.samples} ps samples, ` +
        `${sampler.hits} with the value`,
    );
    run.step("env_clean", audit.envHits === 0, `${audit.envHits} CLI calls with the value in the child env`);
    const leaked: string[] = [];
    for await (const p of walk(home)) {
      const text = dec.decode(await Deno.readFile(p));
      if (f.some((x) => text.includes(x))) leaked.push(p.slice(p.lastIndexOf("/") + 1));
    }
    run.step(
      "home_clean",
      !leaked.length,
      leaked.length ? `value found in ${leaked}` : "no value in config/ledger/run dir",
    );
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
  return run;
}

const cls_caps = (store: string) => STORES[store].caps;

async function* walk(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory) yield* walk(p);
    else if (e.isFile) yield p;
  }
}

async function readWrite(
  run: Run,
  flow: Flow,
  cfg: Config,
  home: string,
  store: string,
  secret: Secret,
  runner: RunFn,
) {
  const pl = await flow.plan(SITE, store);
  const names = pl.targets.map(([n]) => n);
  run.step("plan", pl.recovery === store && names.length === 1 && names[0] === store, names);
  const r = await flow.recordNew(SITE, secret, pl, new Project(), VAR, { source: "live-test" });
  const kid: string | undefined = r.key_id ?? undefined;
  if (!run.step("store", r.status === "ok" && kid, pick(r, ["status", "delivered", "pending"]))) return;
  const e = (await flow.ledger.get(kid))!;
  const ptr = e.pointers.find((p: any) => p.store === store);
  const s = flow.openStore(store, null, ptr.scope);
  const canFind = cls_caps(store).find; // the Keychain can't search: no find / adopt steps
  if (canFind) {
    try {
      const found = await s.find(new Query(SITE));
      run.step("find", found.some((p) => p.key_id === kid), `${found.length} Keystand item(s) for ${SITE}`);
    } catch (x) {
      run.step("find", false, String(x));
    }
  }
  const got = await flow.readKey(kid!);
  run.step(
    "read",
    got !== null && got.equals(secret),
    got?.equals(secret) ? "value matches" : "mismatch or unreadable",
  );
  // `keystand get` on a machine whose ledger doesn't know the key: find + read + adopt
  if (canFind) {
    const flow2 = new Flow(home, { cfg, ledger: new Ledger(`${home}/ledger-adopt.json`), runner });
    const r2 = await flow2.get(SITE, { varName: VAR, to: store });
    run.step(
      "get_adopt",
      r2.status === "ok" && r2.action === "adopted" && r2.key_id === kid,
      pick(r2, ["status", "action", "error", "delivered", "pending", "notes"]),
    );
  }
  // `keystand get` again: reuse through the ledger pointer
  const r3 = await flow.get(SITE, { varName: VAR, to: store });
  run.step(
    "get_reuse",
    r3.status === "ok" && r3.action === "reused" && r3.key_id === kid,
    pick(r3, ["status", "action", "error"]),
  );
  const [deleted, pending] = await flow.cleanup(kid!);
  run.step(
    "delete",
    !pending.length && deleted.length === 1 && deleted[0].result === "deleted",
    { deleted, pending },
  );
  if (canFind) {
    try {
      const found = await s.find(new Query(SITE));
      run.step("gone_find", !found.some((p) => p.key_id === kid), `${found.length} Keystand item(s) left for ${SITE}`);
    } catch (x) {
      run.step("gone_find", x instanceof StoreError && x.kind === "not_found", String(x));
    }
  }
  try {
    await s.read(ptr);
    run.step("gone_read", false, "still readable");
  } catch (x) {
    run.step("gone_read", x instanceof StoreError && x.kind === "not_found", String(x));
  }
  try {
    const again = await s.delete(ptr, flow.ctx(e));
    run.step("delete_again", again === "absent", again);
  } catch (x) {
    run.step("delete_again", false, String(x));
  }
}

async function writeOnly(run: Run, flow: Flow, store: string, secret: Secret) {
  const sha = await secret.sha256();
  const e: Record<string, any> = {
    id: sha.slice(0, 12),
    site: SITE,
    status: "active",
    sha256: sha,
    hint: keyHint(secret.revealStr()),
    createdAt: now(),
    source: "live-test",
    v: 2,
    pointers: [],
    pending: [],
    var: VAR,
  };
  await flow.ledger.inner.edit((entries: any[]) => entries.push(e));
  const [, delivered, pending] = await flow.deliver(
    e,
    secret,
    [[store, flow.cfg.storeOpts(store)]],
    new Project(),
    VAR,
  );
  run.step("store", delivered.length && !pending.length, { delivered, pending });
  const svc = flow.cfg.storeOpts(store).service || SITE;
  const held = store === "latchkey" ? await latchkeyServices(flow) : null;
  if (held) run.step("find", held.has(svc), `latchkey auth list: ${[...held].sort()}`);
  const [deleted, pend] = await flow.cleanup(e.id);
  run.step("delete", !pend.length && deleted.length === 1, { deleted, pending: pend });
  if (held) { // Keystand leaves it (no marker to check); the test clears its own fake key
    await flow.openStore(store).cli(["auth", "clear", svc], { timeout: 20 });
    run.step("gone_find", !(await latchkeyServices(flow)).has(svc), "cleared with `latchkey auth clear`");
  }
}

async function latchkeyServices(flow: Flow): Promise<Set<string>> {
  const r = await flow.openStore("latchkey").cli(["auth", "list", "--offline"], { timeout: 20 });
  return new Set(Object.keys(r.json() ?? {}));
}

if (import.meta.main) {
  const [store, optsText] = Deno.args;
  const opts = JSON.parse(optsText ?? "{}");
  const chunks: Uint8Array[] = [];
  for await (const c of Deno.stdin.readable) chunks.push(c);
  const value = new TextEncoder().encode(dec.decode(new Uint8Array(chunks.flatMap((c) => [...c]))).trim());
  if (!dec.decode(value).startsWith("kgtest_FAKE_")) {
    console.log(JSON.stringify({ step: "input", ok: false, detail: "refusing: value must be a kgtest_FAKE_ key" }));
    Deno.exit(2);
  }
  const run = await lifecycle(store, opts, value);
  Deno.exit(run.failed ? 1 : 0);
}
