// A store the folder is linked to by its own CLI (`doppler setup`) gets that link, not ~/.keystand/config.json's
// project: a key made in a folder lands where that folder's app reads it. .keystand.json and --to still win.
// The canned `doppler configure get ... --json` answers are what doppler 3.77.1 prints (a linked folder, then /tmp).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, tempHome } from "./_helpers.ts";
import { Config } from "../../src/core/config.ts";
import { Ledger } from "../../src/core/ledger.ts";
import { Flow, Project } from "../../src/helper/flow.ts";
import { resolverRef } from "../../src/helper/stores/base.ts";
import { make } from "../../src/helper/stores/registry.ts";
import { Result, type RunFn } from "../../src/helper/stores/runner.ts";

allowTestRoots();
const enc = new TextEncoder();
const LINKED = '{"enclave.config":"dev","enclave.project":"app-tour"}';
const UNLINKED = '{"enclave.config":"","enclave.project":""}';

function canned(answer: (argv: string[]) => [number, string, string]): { run: RunFn; calls: string[][] } {
  const calls: string[][] = [];
  const run: RunFn = (argv) => {
    calls.push(argv.slice(1));
    const [rc, out, err] = answer(argv.slice(1));
    return Promise.resolve(new Result(rc, enc.encode(out), enc.encode(err), false));
  };
  return { run, calls };
}

async function withDoppler<T>(fn: () => Promise<T>): Promise<T> {
  const saved = resolverRef.fn;
  resolverRef.fn = (name) => Promise.resolve(name === "doppler" ? "/usr/local/bin/doppler" : null);
  try {
    return await fn();
  } finally {
    resolverRef.fn = saved;
  }
}

async function setup(project: Record<string, unknown> | null, link: string) {
  const home = await tempHome();
  const kr = `${home}/.keystand`, proj = `${home}/proj`;
  await Deno.mkdir(kr, { recursive: true });
  await Deno.mkdir(proj);
  await Deno.writeTextFile(
    `${kr}/config.json`,
    JSON.stringify({ version: 1, stores: { doppler: { project: "app-test", config: "dev" } }, keychain: false }),
  );
  if (project) await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ version: 1, ...project }));
  const r = canned((a) =>
    a[0] === "configure" ? [0, link + "\n", ""] : a[0] === "secrets" && a[1] === "get" // nothing at that name yet (store() looks before it writes)
      ? [1, "", "Doppler Error: Could not find requested secret: EXAMPLE_API_KEY\n"]
      : [0, "", ""]
  );
  const fl = new Flow(kr, {
    cfg: await Config.load(kr),
    ledger: new Ledger(`${kr}/ledger.json`),
    env: {},
    runner: r.run,
  });
  return { fl, proj: new Project(proj, "p-test", `${proj}/.env`), calls: r.calls };
}

const dopplerOpts = (targets: [string, Record<string, any>][]) => targets.find(([n]) => n === "doppler")![1];

Deno.test("folder link: a folder linked with `doppler setup` gets its own project, with a note", async () => {
  await withDoppler(async () => {
    const w = await setup({ stores: ["doppler"] }, LINKED);
    const o = dopplerOpts((await w.fl.plan("example", null, w.proj)).targets);
    assertEquals([o.project, o.config], ["app-tour", "dev"]);
    assert(String(o._note).includes("app-test -> app-tour"), String(o._note));
    const q = w.calls.find((c) => c[0] === "configure")!;
    assertEquals(q.slice(q.indexOf("--scope") + 1)[0], w.proj.root, "asks about the project folder");
  });
});

Deno.test("folder link: an unlinked folder keeps the global project, with a note saying so", async () => {
  await withDoppler(async () => {
    const w = await setup({ stores: ["doppler"] }, UNLINKED);
    const o = dopplerOpts((await w.fl.plan("example", null, w.proj)).targets);
    assertEquals([o.project, o.config], ["app-test", "dev"]);
    assert(String(o._note).includes("no `doppler setup` link; used app-test/dev"), String(o._note));
  });
});

Deno.test("folder link: .keystand.json store_options and --to win over the folder's link", async () => {
  await withDoppler(async () => {
    const w = await setup(
      { stores: ["doppler"], store_options: { doppler: { project: "app-pinned", config: "prd" } } },
      LINKED,
    );
    const o = dopplerOpts((await w.fl.plan("example", null, w.proj)).targets);
    assertEquals([o.project, o.config, o._note], ["app-pinned", "prd", undefined]);
    const w2 = await setup({ stores: ["doppler"] }, LINKED);
    const o2 = dopplerOpts((await w2.fl.plan("example", "doppler:project=app-cli", w2.proj)).targets);
    assertEquals([o2.project, o2.config], ["app-cli", "dev"], "--to pins project; config comes from the link");
  });
});

Deno.test("folder link: with a DOPPLER_TOKEN service token the token decides; the folder is not asked", async () => {
  await withDoppler(async () => {
    const r = canned(() => [0, LINKED, ""]);
    const s = make("doppler", { project: "app-test", config: "dev" }, {
      env: { DOPPLER_TOKEN: "dp.st.fake" },
      runner: r.run,
    });
    assertEquals(await s.folderScope("/somewhere"), null);
    assertEquals(r.calls.length, 0);
  });
});

Deno.test("folder link: the key is stored in the linked project and the note reaches the result", async () => {
  await withDoppler(async () => {
    const w = await setup({ stores: ["doppler"] }, LINKED);
    const r = await w.fl.get("example", {
      varName: "EXAMPLE_API_KEY",
      envFile: w.proj.envFile,
      mint: () => Promise.resolve({ key: "ks_test_FAKE_0000" }),
      label: "svc-a",
      start: w.proj.root,
    });
    const set = w.calls.find((c) => c[0] === "secrets" && c[1] === "set")!;
    assert(set && set.includes("app-tour") && !set.includes("app-test"), JSON.stringify(set));
    const notes: string[] = (r as any).body?.notes ?? (r as any).notes ?? [];
    assert(notes.some((n) => n.includes("app-tour")), JSON.stringify(r));
  });
});
