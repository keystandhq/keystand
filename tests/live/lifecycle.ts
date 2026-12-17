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
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { KeyCtx, now, Query, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { forms, runCli, type RunFn } from "../../src/helper/stores/runner.ts";
import { encodeCommand, type Op, script } from "../../src/helper/stores/wincred.ts";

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
        const [bin, args] = Deno.build.os === "windows"
          ? ["powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process).CommandLine"]]
          : ["ps", ["-axww", "-o", "args="]];
        const o = await new Deno.Command(bin, { args, stdout: "piped", stderr: "null" }).output();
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
    recovery: cls.caps.read && store !== "env" ? store : "secret-tool",
  };
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify(data));
  const cfg = await Config.load(home);
  // the rotation scenarios store two more fake keys; every one is watched in argv, env, ps and the home dir
  const [valB, valC] = await Promise.all([derived(value, "B"), derived(value, "C")]);
  const f = [...forms(value), ...forms(valB), ...forms(valC)];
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
      if (store === "env") {
        await envFile(run, secret, new Secret(valB), new Secret(valC), home);
      } else if (cls.caps.read) {
        await readWrite(run, flow, cfg, home, store, secret, audit.run);
        await rotation(run, flow, store, new Secret(valB), new Secret(valC));
        await foreignSafety(run, flow, store, new Secret(valB), new Secret(valC));
      } else if (store === "vercel" || store === "wrangler" || store === "supabase") {
        await deployTarget(run, flow, store, secret);
      } else if (store === "gh-secret") {
        await ghSecret(run, flow, store, secret, new Secret(valB));
      } else if (store === "onecli" || store === "authsome") {
        // authsome checks a provider key's shape (OpenAI: sk- and 20+ characters): an sk- form of the same fakes, which
        // still contain the whole kgtest_FAKE_ value the leak checks watch for
        const sk = (v: Uint8Array) => store === "authsome" ? new Uint8Array([...enc.encode("sk-"), ...v]) : v;
        await agentStore(run, flow, store, new Secret(sk(value)), new Secret(sk(valB)));
      } else await writeOnly(run, flow, store, secret);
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

/** Another fake key (kgtest_FAKE_ + 40 hex) derived from the first, so the parent's own value never changes. */
async function derived(value: Uint8Array, tag: string): Promise<Uint8Array> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...value, ...enc.encode(tag)])));
  return enc.encode("kgtest_FAKE_" + [...d.slice(0, 20)].map((x) => x.toString(16).padStart(2, "0")).join(""));
}
const enc = new TextEncoder();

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

/** `keystand rotate`'s store step: the new key is delivered to the same place the old one was in (recordNew with the
 * same var), then the old key's copies are cleared (cleanup). Passes when the new value reads back, the old value is
 * gone from the store (not readable at the old pointer, or the pointer now holds the NEW value because the store
 * updates in place), and a site search shows exactly the new key. */
async function rotation(run: Run, flow: Flow, store: string, oldKey: Secret, newKey: Secret) {
  try {
    const pl = await flow.plan(SITE, store);
    const ro = await flow.recordNew(SITE, oldKey, pl, new Project(), VAR, { source: "live-test" });
    const oid: string = ro.key_id;
    if (!run.step("rotate_old_placed", ro.status === "ok" && oid, pick(ro, ["status", "delivered", "pending"]))) return;
    const oe = (await flow.ledger.get(oid))!;
    const optr = oe.pointers.find((p: any) => p.store === store);
    const rn = await flow.recordNew(SITE, newKey, pl, new Project(), VAR, { source: "live-test" });
    const nid: string = rn.key_id;
    if (
      !run.step(
        "rotate_new_placed",
        rn.status === "ok" && nid && nid !== oid,
        pick(rn, ["status", "delivered", "pending"]),
      )
    ) return;
    const nptr = (await flow.ledger.get(nid))!.pointers.find((p: any) => p.store === store);
    const inPlace = nptr.loc === optr.loc;
    const [deleted, pending] = await flow.cleanup(oid);
    run.step(
      "rotate_old_cleared",
      !pending.length && deleted.length === 1 && ["deleted", "superseded"].includes(deleted[0].result),
      { inPlace, deleted, pending },
    );
    const got = await flow.readKey(nid);
    run.step(
      "rotate_new_reads_back",
      got !== null && got.equals(newKey),
      got?.equals(newKey) ? "value matches" : "mismatch or unreadable",
    );
    const s = flow.openStore(store, null, nptr.scope);
    let oldGone = true, why = inPlace ? "item updated in place" : "old item deleted";
    try {
      if ((await s.read(optr)).equals(oldKey)) {
        oldGone = false;
        why = "the OLD value is still readable at the old pointer";
      }
    } catch (x) {
      if (!(x instanceof StoreError && x.kind === "not_found")) {
        oldGone = false;
        why = String(x);
      }
    }
    run.step("rotate_old_value_gone", oldGone, why);
    if (cls_caps(store).find) {
      const found = (await s.find(new Query(SITE))).map((p) => p.key_id);
      run.step(
        "rotate_find_only_new",
        found.includes(nid) && !found.includes(oid),
        `${found.length} Keystand item(s) for ${SITE}`,
      );
    }
    const [d2, p2] = await flow.cleanup(nid);
    run.step("rotate_new_cleared", !p2.length && d2.length === 1 && d2[0].result === "deleted", {
      deleted: d2,
      pending: p2,
    });
  } catch (x) {
    run.step("rotate", false, String(x));
  }
}

/** What a user's own item (no Keystand marker, same place, or a look-alike name) must survive: a delete for a key
 * that doesn't own the item refuses or reports absent and leaves it. Planted with the store's own tool, never through
 * Keystand's writers. */
async function foreignSafety(run: Run, flow: Flow, store: string, mine: Secret, other: Secret) {
  const FOREIGN = "foreign-item-" + crypto.randomUUID().replaceAll("-", "");
  try {
    const pl = await flow.plan(SITE, store);
    const r = await flow.recordNew(SITE, mine, pl, new Project(), VAR, { source: "live-test" });
    const kid: string = r.key_id;
    if (!run.step("foreign_setup", r.status === "ok" && kid, pick(r, ["status", "pending"]))) return;
    const e = (await flow.ledger.get(kid))!;
    const ptr = e.pointers.find((p: any) => p.store === store);
    const s = flow.openStore(store, null, ptr.scope) as any;
    const stillOurs = async () => {
      try {
        return (await s.read(ptr)).equals(mine);
      } catch {
        return false;
      }
    };
    // 1. our item, but the delete is for a different ledger id: left alone
    const otherEntry = { ...e, id: "0".repeat(12), sha256: await other.sha256() };
    let res = "";
    try {
      res = await s.delete(ptr, flow.ctx(otherEntry));
    } catch (x) {
      res = x instanceof StoreError ? x.kind : String(x);
    }
    const intact = await stillOurs();
    run.step(
      "foreign_other_id_left_alone",
      res !== "deleted" && intact,
      `delete for another id -> ${res}; item ${intact ? "still ours" : "CHANGED"}`,
    );
    // 2. a user's own item (no marker) in the place the pointer names, or a look-alike for secret-tool
    const planted = await plantForeign(store, s, ptr, FOREIGN);
    if (!run.step("foreign_planted", planted.ok, planted.how)) return;
    // name-addressed stores (the secret is named after the env var): a get must see the name is taken before a mint,
    // and a write must refuse to replace what is there now
    if (["doppler", "infisical"].includes(store)) {
      let where: string | null = null;
      try {
        where = await s.nameTaken(VAR, []);
      } catch (x) {
        where = "ERROR " + String(x);
      }
      run.step("foreign_name_taken", !!where && !where.startsWith("ERROR"), where ?? "name reported free");
      let wrote = "";
      try {
        await s.store(flow.ctx({ ...e, id: "1".repeat(12), sha256: await other.sha256() }), other);
        wrote = "written";
      } catch (x) {
        wrote = x instanceof StoreError ? x.kind : String(x);
      }
      const after = await planted.survives();
      run.step(
        "foreign_store_refused",
        wrote !== "written" && after,
        `store over it -> ${wrote}; item ${after ? "intact" : "CHANGED"}`,
      );
    }
    res = "";
    try {
      res = await s.delete(ptr, flow.ctx(e));
    } catch (x) {
      res = x instanceof StoreError ? x.kind : String(x);
    }
    const kept = await planted.survives();
    run.step(
      "foreign_item_left_alone",
      kept && (planted.lookAlike ? res === "deleted" : res !== "deleted"),
      `delete -> ${res}; foreign item ${kept ? "intact" : "GONE OR CHANGED"} (${planted.how})`,
    );
    await planted.clean();
    if (planted.lookAlike) { // ours is gone now: deleting again says absent
      let again = "";
      try {
        again = await s.delete(ptr, flow.ctx(e));
      } catch (x) {
        again = String(x);
      }
      run.step("foreign_delete_again_absent", again === "absent", again);
    }
  } catch (x) {
    run.step("foreign", false, String(x));
  }
}

interface Planted {
  ok: boolean;
  how: string;
  lookAlike: boolean;
  survives: () => Promise<boolean>;
  clean: () => Promise<void>;
}

async function plantForeign(store: string, s: any, ptr: any, value: string): Promise<Planted> {
  const none = async () => {};
  const mk = (how: string, survives: () => Promise<boolean>, clean = none, lookAlike = false): Planted => ({
    ok: true,
    how,
    lookAlike,
    survives,
    clean,
  });
  const readIs = async () => {
    try {
      return (await s.read(ptr)).revealStr() === value;
    } catch {
      return false;
    }
  };
  switch (store) {
    case "pass":
      await s.cli(["insert", "-m", "-f", "--", ptr.loc], { stdin: new Secret(enc.encode(value + "\nuser: me\n")) });
      return mk("pass entry rewritten without the marker", readIs);
    case "vault": {
      const i = ptr.loc.indexOf("/"), mount = ptr.loc.slice(0, i), rest = ptr.loc.slice(i + 1);
      await s.call("DELETE", `${mount}/metadata/${rest}`);
      await s.call("POST", `${mount}/data/${rest}`, enc.encode(JSON.stringify({ data: { value } })), []);
      return mk("KV secret re-created without custom_metadata", readIs);
    }
    case "aws-sm": {
      await s.cli([
        "secretsmanager",
        "delete-secret",
        "--secret-id",
        ptr.loc,
        "--force-delete-without-recovery",
        ...s.common(),
      ]);
      await s.cli(["secretsmanager", "create-secret", "--name", ptr.loc, "--secret-string", value, ...s.common()]);
      return mk("secret re-created without tags", readIs);
    }
    case "bw": {
      const it = await s.getItem(ptr.loc);
      it.fields = [];
      it.login.password = value;
      await s.cli(["edit", "item", ptr.loc, "--nointeraction"], {
        stdin: new Secret(enc.encode(btoa(JSON.stringify(it)))),
      });
      return mk("item edited: custom fields removed", readIs);
    }
    case "infisical": {
      const [q, variable] = s.parse(ptr);
      const body = enc.encode(JSON.stringify({ ...q, secretValue: value, secretMetadata: [], type: "shared" }));
      await s.call("PATCH", `/api/v4/secrets/${variable}`, body, null, []);
      return mk("secret rewritten with empty metadata", readIs);
    }
    case "doppler": {
      // a teammate's own value at the same name: Doppler has no marker, so only the value tells it isn't ours
      const [args, variable] = s.parse(ptr);
      await s.cli(["secrets", "set", variable, "--silent", "--no-interactive", ...args], {
        stdin: new Secret(enc.encode(value)),
      });
      return mk(
        "a teammate's value set at the same name",
        readIs,
        async () => void await s.cli(["secrets", "delete", variable, "--yes", ...args], { ok: [0, 1] }),
      );
    }
    case "gcp-sm": {
      const sid = s.sidOf(ptr);
      await s.cli(["secrets", "delete", sid, "--quiet", ...s.common()]);
      await s.cli(["secrets", "create", sid, "--replication-policy=automatic", "--data-file=-", ...s.common()], {
        stdin: new Secret(enc.encode(value)),
      });
      return mk(
        "secret re-created without labels",
        readIs,
        async () => void await s.cli(["secrets", "delete", sid, "--quiet", ...s.common()], { ok: [0, 1] }),
      );
    }
    case "secret-tool": {
      const attrs = ["service", "other-app", "account", ptr.loc];
      await s.cli(["store", "--label=foreign", ...attrs], { stdin: new Secret(enc.encode(value)) });
      const there = async () => {
        const r = await s.cli(["lookup", ...attrs], { ok: [0, 1] });
        return r.rc === 0 && dec.decode(r.out).trim() === value;
      };
      return mk(
        "look-alike item under another service",
        there,
        async () => void await s.cli(["clear", ...attrs], { ok: [0, 1] }),
        true,
      );
    }
    case "keychain": {
      // the service name is the Keychain's marker: the same account under another app's service must survive
      const svc = "keystand-live-test-other-app";
      const h = [...enc.encode(value)].map((x) => x.toString(16).padStart(2, "0")).join("");
      await s.cli(["-i"], {
        stdin: new Secret(enc.encode(`add-generic-password -U -s "${svc}" -a "${ptr.loc}" -X ${h}\n`)),
      });
      const there = async () => {
        const r = await s.cli(["find-generic-password", "-s", svc, "-a", ptr.loc, "-w"], { ok: [0, 44] });
        return r.rc === 0 && dec.decode(r.out).trim() === value;
      };
      return mk(
        "look-alike item under another service",
        there,
        async () => void await s.cli(["delete-generic-password", "-s", svc, "-a", ptr.loc], { ok: [0, 44] }),
        true,
      );
    }
    case "wincred": {
      // the adapter's own script with another comment: a credential at the same target that isn't marked as Keystand's
      const THEIRS = "someone-elses";
      const ps = async (op: Op, stdin: Secret | null = null) => {
        const text = script(op, ptr.loc).replace(/^\$Comment = .*$/m, `$Comment = '${THEIRS}'`)
          .replace(/^\$Markers = .*$/m, `$Markers = @('${THEIRS}')`);
        const argv = ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodeCommand(text)];
        return await s.cli(argv, { exe: s.exe(), stdin, ok: [0, 44], timeout: 30 });
      };
      await ps("write", new Secret(enc.encode(value)));
      const there = async () => {
        const r = await ps("read");
        const [comment, b64] = dec.decode(r.out).split(/\r?\n/);
        return r.rc === 0 && comment === THEIRS && b64 === btoa(value);
      };
      if (!(await there())) return { ...mk("could not plant a foreign credential", there), ok: false };
      return mk("credential at the same target, not marked as Keystand's", there, async () => {
        await ps("delete");
        if ((await ps("probe")).rc !== 44) throw new Error("the planted credential is still there after cleanup");
      });
    }
    default:
      return {
        ok: false,
        how: `no foreign-item planter for ${store}`,
        lookAlike: false,
        survives: () => Promise.resolve(false),
        clean: none,
      };
  }
}

// The .env store is scoped to a project, so it gets a throwaway git repo instead of the recovery-store flow.
async function envFile(run: Run, a: Secret, b: Secret, theirs: Secret, home: string) {
  const made = await Deno.makeTempDir({ prefix: "kg-live-project-" });
  fs.allow(made);
  const root = await Deno.realPath(made);
  fs.allow(root);
  const path = `${root}/.env`;
  const s = new STORES.env();
  const ctx = async (k: Secret, owners: any[] = []) =>
    new KeyCtx({
      key_id: (await k.sha256()).slice(0, 12),
      site: SITE,
      var: VAR,
      sha256: await k.sha256(),
      env_file: path,
      project_id: "p-12345678",
      project_root: root,
      owners,
    } as any);
  const kindOf = (x: unknown) => (x instanceof StoreError ? x.kind : String(x));
  const read = async (p: any, k: Secret) => {
    try {
      return (await s.read(p, await ctx(k))).equals(k);
    } catch {
      return false;
    }
  };
  try {
    const git = (...args: string[]) => new Deno.Command("git", { args: ["-C", root, ...args] }).output();
    await git("init", "-q");
    await Deno.writeTextFile(path, "MINE=keep\n");
    const p = await s.store(await ctx(a), a);
    run.step("store", p.loc === `env:p-12345678:${VAR}`);
    run.step("gitignored", (await git("check-ignore", "-q", ".env")).code === 0);
    run.step("mode_0600", Deno.build.os === "windows" || ((await Deno.stat(path)).mode! & 0o777) === 0o600);
    run.step("read", await read(p, a));
    run.step("other_lines_kept", (await Deno.readTextFile(path)).includes("MINE=keep"));
    const owners = [{ loc: p.loc, sha256: await a.sha256() }];
    const p2 = await s.store(await ctx(b, owners), b);
    run.step("rotate_new_reads_back", await read(p2, b));
    run.step("rotate_old_value_gone", !(await Deno.readTextFile(path)).includes(a.revealStr()));
    const old = await s.delete(p, await ctx(a));
    run.step("foreign_other_id_left_alone", old === "left_alone" && (await read(p2, b)), old);
    run.step("delete", (await s.delete(p2, await ctx(b))) === "deleted");
    run.step("rotate_new_cleared", !(await Deno.readTextFile(path)).includes(b.revealStr()));
    run.step("delete_again", (await s.delete(p2, await ctx(b))) === "absent");
    await Deno.writeTextFile(path, `MINE=keep\n${VAR}=someone-elses-value\n`);
    run.step("foreign_name_taken", !!(await s.nameTaken(VAR, [], path)));
    let wrote = "written";
    try {
      await s.store(await ctx(theirs), theirs);
    } catch (x) {
      wrote = kindOf(x);
    }
    run.step("foreign_store_refused", wrote === "refused", wrote);
    const res = await s.delete(p2, await ctx(b));
    run.step(
      "foreign_item_left_alone",
      res === "left_alone" && (await Deno.readTextFile(path)) === `MINE=keep\n${VAR}=someone-elses-value\n`,
      res,
    );
    const inHome: string[] = [];
    for await (const f of walk(home)) inHome.push(f);
    run.step("nothing_else_written", inHome.every((f) => !f.includes(".env")));
  } catch (x) {
    run.step("env", false, String(x));
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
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

// ---- Deploy targets (write-only, no marker): Vercel env vars, Cloudflare Worker secrets, each in a throwaway project.
// What revoke's store step does: the name is deleted, it is gone, and a second delete finds nothing.
async function deployTarget(run: Run, flow: Flow, store: string, secret: Secret) {
  const s = flow.openStore(store);
  const listed = async (): Promise<Set<unknown> | null> => { // null: the store can't list (NotSupported)
    try {
      return new Set((await s.listHeld()).map((r: any) => r.name));
    } catch (e) {
      if (e instanceof Error && /can.t list/.test(e.message)) return null;
      throw e;
    }
  };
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
  run.step("store", delivered.length === 1 && !pending.length, { delivered, pending });
  const before = await listed();
  if (before) run.step("find", before.has(VAR), "the store's own list");
  const ptr = (await flow.ledger.inner.load()).find((x: any) => x.id === e.id)?.pointers?.[0];
  const [d, p] = await flow.cleanup(e.id);
  run.step("delete", !p.length && d[0]?.result === "deleted", d);
  const after = await listed();
  if (after) run.step("gone_find", !after.has(VAR), "the store's own list");
  run.step("delete_again", !!ptr && (await s.delete(ptr, null)) === "absent", "a second delete finds nothing");
}

// ---- GitHub Actions secrets (write-only; the "marker" is the ledger plus the secret's updatedAt), in a throwaway
// private repo (KEYSTAND_LIVE_GH_REPO). The secret is named after the test's VAR, so nothing real is touched.
async function ghSecret(run: Run, flow: Flow, store: string, secret: Secret, other: Secret) {
  const s = flow.openStore(store);
  const repo = String(flow.cfg.storeOpts(store).repo);
  const names = async () =>
    new Set(((await s.cli(["secret", "list", "--repo", repo, "--json", "name"])).json() as any[]).map((r) => r.name));
  const entry = async (secret: Secret) => {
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
    return { e, ok: delivered.length === 1 && !pending.length, delivered, pending };
  };
  // 1. place it; GitHub lists the name (it never returns a value)
  const a = await entry(secret);
  run.step("store", a.ok, { delivered: a.delivered, pending: a.pending });
  run.step("find", (await names()).has(VAR), "gh secret list");
  // 2. someone else sets the same name later (here: Keystand's write is backdated 10 minutes in the ledger, then the
  //    test overwrites the secret through gh itself): revoke's store step must leave it alone
  await flow.ledger.inner.edit((entries: any[]) => {
    const x = entries.find((y) => y.id === a.e.id);
    for (const p of x?.pointers ?? []) p.at = new Date(Date.now() - 10 * 60_000).toISOString();
  });
  await s.cli(["secret", "set", VAR, "--repo", repo], { stdin: other, secrets: [other] });
  run.step("foreign_planted", (await names()).has(VAR), "overwritten through gh");
  const [d1, p1] = await flow.cleanup(a.e.id);
  run.step("foreign_item_left_alone", !p1.length && d1[0]?.result === "left_alone" && (await names()).has(VAR), d1);
  await s.cli(["secret", "delete", VAR, "--repo", repo]); // the test clears its own stand-in
  // 3. a fresh key, then revoke's store step deletes it, and it is gone; a second delete finds nothing
  const b = await entry(new Secret(new Uint8Array([...secret.reveal(), ...enc.encode("_2")])));
  run.step("store_again", b.ok && (await names()).has(VAR), b.delivered);
  const [d2, p2] = await flow.cleanup(b.e.id);
  run.step("delete", !p2.length && d2[0]?.result === "deleted", d2);
  run.step("gone_find", !(await names()).has(VAR), "gh secret list");
}

// ---- OneCLI and authsome (write-only, nothing to read back): what `get` and `revoke` do, plus their own checks.
// OneCLI: the key goes to a service for a host no one uses (a synthetic kgtest recipe whose check host is under the
// reserved .example TLD), so nothing real is ever sent the fake key. authsome: VAR must be one a bundled provider reads
// (OPENAI_API_KEY -> openai), inside a throwaway AUTHSOME_HOME and daemon (tools/live_stores.sh).
const ONECLI_HOST = "api.keystand-live-test.example";
const AUTHSOME_VAR = "OPENAI_API_KEY";

async function agentStore(run: Run, flow: Flow, store: string, secret: Secret, other: Secret) {
  const variable = store === "authsome" ? AUTHSOME_VAR : VAR;
  if (store === "onecli") {
    ceilingForTests(SITE, ["keystand-live-test.example", ONECLI_HOST]);
    flow.recipeFor = (site) =>
      Promise.resolve(
        site === SITE
          ? {
            site: SITE,
            domains: ["keystand-live-test.example", ONECLI_HOST],
            check: { url: `https://${ONECLI_HOST}/v1/me`, header: "Authorization", value: "Bearer {key}" },
          }
          : null,
      );
  }
  const s: any = flow.openStore(store);
  let why: string | null = null;
  try {
    why = await s.readyFor(SITE, variable);
  } catch (x) {
    why = "ERROR " + String(x);
  }
  if (!run.step("ready_for", why === null, why ?? "ready for this site/var")) return;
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
    var: variable,
  };
  await flow.ledger.inner.edit((entries: any[]) => entries.push(e));
  const [e2, delivered, pending] = await flow.deliver(
    e,
    secret,
    [[store, flow.cfg.storeOpts(store)]],
    new Project(),
    variable,
  );
  if (!run.step("store", delivered.length && !pending.length, { delivered, pending })) return;
  const ptr = (e2.pointers ?? []).find((p: any) => p.store === store);
  if (store === "onecli") {
    const svcs = await s.services(ptr.scope.vault);
    run.step("find", svcs.some((x: any) => x.name === ptr.scope.service && x.hosts.includes(ONECLI_HOST)), ptr.scope);
  } else {
    const row = await s.scan(variable, secret);
    run.step("find", row?.status === "env_and_authsome_match", row);
  }
  // a second delivery of the same key changes nothing
  const [, again, pend2] = await flow.deliver(
    e2,
    secret,
    [[store, flow.cfg.storeOpts(store)]],
    new Project(),
    variable,
  );
  run.step("store_again", again.length && !pend2.length, again);
  // revoke: OneCLI deletes the service named for this key; authsome with no readable copy left names the command,
  // then (as Flow does when the Keychain still holds the key) the adapter given the value logs out
  const [deleted, pend] = await flow.cleanup(e.id);
  if (store === "onecli") {
    run.step("delete", !pend.length && deleted[0]?.result === "deleted", { deleted, pending: pend });
    run.step("gone_find", !(await s.services(ptr.scope.vault)).some((x: any) => x.name === ptr.scope.service));
  } else {
    run.step(
      "delete_without_value_left",
      !pend.length && /authsome logout openai/.test(deleted[0]?.result ?? ""),
      deleted,
    );
    const ctx = new KeyCtx({ key_id: e.id, site: SITE, var: variable, sha256: sha });
    run.step("delete", (await s.delete(ptr, ctx, secret)) === "deleted");
    run.step("gone_find", (await s.scan(variable, secret))?.status === "env_only");
    run.step("delete_absent", (await s.delete(ptr, ctx, secret)) === "absent");
  }
  await agentForeign(run, flow, store, s, ptr, secret, other, variable);
}

/** Someone else's item where ours would go: the pre-mint guard sees it, store() refuses it, delete leaves it. */
async function agentForeign(
  run: Run,
  flow: Flow,
  store: string,
  s: any,
  ptr: any,
  mine: Secret,
  theirs: Secret,
  variable: string,
) {
  let cleanup = async () => {};
  try {
    if (store === "onecli") {
      const v = ptr.scope.vault;
      await s.cli([
        "vaults",
        "services",
        "add",
        "--vault",
        v,
        "--name",
        "kgtest-foreign",
        "--host",
        ONECLI_HOST,
        "--json",
      ], {
        stdin: theirs,
        secrets: [theirs],
      });
      cleanup = async () => {
        const f = (await s.services(v)).find((x: any) => x.name === "kgtest-foreign");
        if (f) await s.cli(["vaults", "services", "delete", f.id, "--yes", "--json"]);
      };
    } else {
      await s.onboard(variable, theirs, false); // a teammate's own key, imported the way a person would
      cleanup = async () => void await s.cli(["logout", "openai"]);
    }
    run.step("foreign_planted", true);
    let where: string | null = null;
    try {
      where = await s.nameTaken(variable, [], null, SITE);
    } catch (x) {
      where = "ERROR " + String(x);
    }
    run.step("foreign_name_taken", !!where && !where.startsWith("ERROR"), where ?? "reported free");
    const sha = await mine.sha256();
    let wrote = "";
    try {
      await s.store(new KeyCtx({ key_id: sha.slice(0, 12), site: SITE, var: variable, sha256: sha }), mine);
      wrote = "written";
    } catch (x) {
      wrote = x instanceof StoreError ? x.kind : String(x);
    }
    const intact = store === "onecli"
      ? (await s.services(ptr.scope.vault)).filter((x: any) => x.hosts.includes(ONECLI_HOST)).length === 1
      : (await s.scan(variable, theirs))?.status === "env_and_authsome_match";
    run.step("foreign_store_refused", wrote === "refused" && intact, `store over it -> ${wrote}; intact ${intact}`);
    const ctx = new KeyCtx({ key_id: sha.slice(0, 12), site: SITE, var: variable, sha256: sha });
    const res = store === "onecli"
      ? await s.delete({ ...ptr, scope: { ...ptr.scope, service: "kgtest-foreign" } }, ctx)
      : await s.delete(ptr, ctx, mine);
    run.step("foreign_item_left_alone", res === "left_alone", res);
  } catch (x) {
    run.step("foreign_planted", false, String(x));
  } finally {
    await cleanup().catch(() => {});
    void flow;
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
